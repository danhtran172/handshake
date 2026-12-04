using System.Windows.Threading;
using DoubleTaskbar.App.Hub;
using DoubleTaskbar.App.Notifications;
using DoubleTaskbar.App.Status;
using DoubleTaskbar.App.Tray;
using DoubleTaskbar.Shell;
using Microsoft.Win32;

namespace DoubleTaskbar.App.Bar;

/// <summary>
/// What the bars show, item by item. Handshake sends it over stdin (<c>options {json}</c>, camelCase names);
/// standalone runs show everything.
/// </summary>
/// <param name="Tray">The primary taskbar's app icons.</param>
/// <param name="Overflow">The chevron that brings the hidden icons over.</param>
/// <param name="Toasts">Copies of new toasts on the secondary taskbar the user is working on.</param>
/// <param name="Hub">The battery hub cell (connected wireless devices' battery on hover).</param>
/// <param name="LowBattery">A Windows notification when a wireless device drops below 20%.</param>
public sealed record BarOptions(
    bool Tray = true,
    bool Overflow = true,
    bool Cpu = true,
    bool Ram = true,
    bool Net = true,
    bool Battery = true,
    bool Volume = true,
    bool Notifications = true,
    bool Toasts = true,
    bool Hub = true,
    bool LowBattery = true)
{
    /// <summary>Anything that needs <see cref="SystemMonitor"/> (volume is refreshed on its tick too).</summary>
    public bool AnyStatus => Cpu || Ram || Net || Battery || Volume;
}

/// <summary>
/// Keeps one <see cref="SubBar"/> on every secondary taskbar and feeds them: taskbar changes from
/// <see cref="TaskbarWatcher"/>, tray icons and taskbar layout from <see cref="TrayMirror"/>, machine status from
/// <see cref="SystemMonitor"/> and notifications from <see cref="NotificationFeed"/>. Create on the UI thread.
/// </summary>
public sealed class BarManager : IDisposable
{
    // Explorer exposes no event for its own layout changing (task buttons added, clock widening), so poll it.
    private static readonly TimeSpan RefreshInterval = TimeSpan.FromSeconds(2);

    private readonly Dispatcher _dispatcher = Dispatcher.CurrentDispatcher;
    private readonly TaskbarWatcher _watcher = new();
    private readonly DispatcherTimer _timer;
    private readonly Dictionary<nint, SubBar> _bars = [];
    private readonly Dictionary<nint, TaskbarLayout> _layouts = [];
    private readonly Native.WinEventProc _winEvent;
    private readonly nint _foregroundHook;
    private nint _locationHook;
    private IReadOnlyList<TaskbarInfo> _taskbars = [];
    private BarOptions _options = new();
    private ToastWindow? _toast;
    private bool _refreshing;
    private int _visibleBars = -1;
    private bool _shellQuiet;
    private string? _bell;
    private bool _hubOnBars;

    public BarManager(BatteryHub hub, HubHover hover)
    {
        BatteryHub = hub;
        Hover = hover;
        hub.Changed += ShowHub;
        Monitor = new SystemMonitor();
        Feed = new NotificationFeed();
        Tray = new TrayMirror();
        Relocator = new PopupRelocator();

        _watcher.Changed += taskbars => _dispatcher.InvokeAsync(() => SetTaskbars(taskbars));
        Monitor.Updated += OnStatus;
        Feed.Changed += _ => ShowNotifications();
        Feed.AccessChanged += access =>
        {
            ShowNotifications();
            NotificationAccessChanged?.Invoke(access);
        };
        Feed.Arrived += ShowToast;
        SystemEvents.UserPreferenceChanged += OnPreferenceChanged;

        _winEvent = OnWinEvent;
        _foregroundHook = Native.SetWinEventHook(
            Native.EVENT_SYSTEM_FOREGROUND, Native.EVENT_SYSTEM_FOREGROUND, 0, _winEvent, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
        _timer = new DispatcherTimer(RefreshInterval, DispatcherPriority.Background, async (_, _) => await RefreshAsync(), _dispatcher);
        SetTaskbars(TaskbarDetector.DetectAll());
    }

    public SystemMonitor Monitor { get; }

    public BatteryHub BatteryHub { get; }

    public HubHover Hover { get; }

    public NotificationFeed Feed { get; }

    public TrayMirror Tray { get; }

    public PopupRelocator Relocator { get; }

    /// <summary>Number of bars on screen, raised when it changes.</summary>
    public event Action<int>? VisibleBarsChanged;

    /// <summary>Bars on screen now. The first count is taken in the constructor, before anyone can subscribe.</summary>
    public int VisibleBars => Math.Max(_visibleBars, 0);

    public event Action<string>? NotificationAccessChanged;

    /// <summary>
    /// The battery hub is on the secondary taskbars' bars: there is at least one and its cell is switched on. The hub's
    /// icon on the primary taskbar is shown only otherwise, so it appears in one place.
    /// </summary>
    public bool HubOnBars => _bars.Count > 0 && _options.Hub;

    /// <summary>Raised when <see cref="HubOnBars"/> changes.</summary>
    public event Action? HubOnBarsChanged;

    public BarOptions Options
    {
        get => _options;
        set
        {
            _options = value;
            UpdateActivity();
            CheckHubPlace();
            PlaceAll();
            _ = RefreshAsync();
        }
    }

    /// <summary>Windows is holding toasts back: Do not disturb, a full-screen app, a presentation...</summary>
    public bool IsQuiet =>
        _shellQuiet || (Native.SHQueryUserNotificationState(out var state) == 0 && state != Native.QUNS_ACCEPTS_NOTIFICATIONS);

    public void Dispose()
    {
        _timer.Stop();
        BatteryHub.Changed -= ShowHub;
        SystemEvents.UserPreferenceChanged -= OnPreferenceChanged;
        Native.UnhookWinEvent(_foregroundHook);
        if (_locationHook != 0)
        {
            Native.UnhookWinEvent(_locationHook);
        }

        // A copy: each bar removes itself as it closes.
        foreach (var bar in _bars.Values.ToList())
        {
            bar.Close();
        }

        _toast?.Close();
        _watcher.Dispose();
        Relocator.Dispose();
        Tray.Dispose();
        Feed.Dispose();
        Monitor.Dispose();
    }

    public async void TrayClick(TrayIconItem icon)
    {
        try
        {
            await Tray.InvokeAsync(icon);
        }
        catch (Exception)
        {
            // The icon went away.
        }
    }

    public async void TrayMenu(TrayIconItem icon, TaskbarInfo taskbar, PixelRect anchor)
    {
        Relocator.ArmMenu(taskbar, anchor);
        try
        {
            await Tray.ShowMenuAsync(icon);
        }
        catch (Exception)
        {
            // The icon went away; nothing to show.
        }
    }

    public async void ToggleOverflow(TaskbarInfo taskbar, PixelRect anchor)
    {
        var open = PopupRelocator.OpenOverflow();
        if (open == 0)
        {
            Relocator.ArmOverflow(taskbar, anchor);
        }

        try
        {
            await Tray.ToggleOverflowAsync();
        }
        catch (Exception)
        {
            return;
        }

        // The show event can come before the hook is in place; check once it has had time to open.
        if (open == 0)
        {
            await Task.Delay(250);
            Relocator.MoveOverflowNow();
        }
    }

    public void StepVolume(int percent)
    {
        if (AudioVolume.Read() is { } volume)
        {
            AudioVolume.SetLevel(volume.Level + percent / 100f);
            if (volume.Muted && percent > 0)
            {
                AudioVolume.SetMuted(false);
            }

            ShowVolume();
        }
    }

    public void ToggleMute()
    {
        if (AudioVolume.Read() is { } volume)
        {
            AudioVolume.SetMuted(!volume.Muted);
            ShowVolume();
        }
    }

    private void SetTaskbars(IReadOnlyList<TaskbarInfo> taskbars)
    {
        _taskbars = taskbars;
        var secondaries = taskbars.Where(taskbar => !taskbar.IsPrimary).ToList();
        foreach (var gone in _bars.Keys.Where(handle => secondaries.All(taskbar => taskbar.Handle != handle)).ToList())
        {
            var old = _bars[gone];
            _bars.Remove(gone);
            _layouts.Remove(gone);
            old.Close();
        }

        foreach (var taskbar in secondaries.Where(taskbar => !_bars.ContainsKey(taskbar.Handle)))
        {
            var bar = new SubBar(this, taskbar);
            _bars[taskbar.Handle] = bar;
            // Windows destroys owned windows with their owner, so an Explorer restart closes the bar under us. Forget it;
            // the watcher reports the new taskbars and they get new bars.
            var handle = taskbar.Handle;
            bar.Closed += (_, _) =>
            {
                if (_bars.GetValueOrDefault(handle) == bar)
                {
                    _bars.Remove(handle);
                    _layouts.Remove(handle);
                    UpdateActivity();
                    CheckHubPlace();
                }
            };
            if (Monitor.Latest is { } snapshot)
            {
                bar.ShowStatus(snapshot);
            }
        }

        WatchTaskbarMoves();
        UpdateActivity();
        CheckHubPlace();
        ShowHub();
        ShowNotifications();
        ShowVolume();
        PlaceAll();
        _ = RefreshAsync();
    }

    // Nothing samples or polls for a feature that is off, or when there is no secondary taskbar at all.
    private void UpdateActivity()
    {
        Monitor.Enabled = _bars.Count > 0 && _options.AnyStatus;
        Feed.Enabled = _bars.Count > 0 && _options.Notifications;
    }

    private void CheckHubPlace()
    {
        if (HubOnBars != _hubOnBars)
        {
            _hubOnBars = HubOnBars;
            HubOnBarsChanged?.Invoke();
        }
    }

    // An auto-hide taskbar slides without any setting changing; follow its window instead.
    private void WatchTaskbarMoves()
    {
        if (_locationHook != 0)
        {
            Native.UnhookWinEvent(_locationHook);
            _locationHook = 0;
        }

        if (_bars.Count == 0)
        {
            return;
        }

        Native.GetWindowThreadProcessId(_bars.Keys.First(), out var explorer);
        _locationHook = Native.SetWinEventHook(
            Native.EVENT_OBJECT_LOCATIONCHANGE, Native.EVENT_OBJECT_LOCATIONCHANGE, 0, _winEvent, explorer, 0, Native.WINEVENT_OUTOFCONTEXT);
    }

    private void OnWinEvent(nint hook, uint eventType, nint hwnd, int idObject, int idChild, uint thread, uint time)
    {
        if (eventType == Native.EVENT_SYSTEM_FOREGROUND)
        {
            PlaceAll();
        }
        else if (eventType == Native.EVENT_OBJECT_LOCATIONCHANGE && idObject == Native.OBJID_WINDOW && _bars.ContainsKey(hwnd))
        {
            PlaceAll();
        }
    }

    private async Task RefreshAsync()
    {
        if (_refreshing || _bars.Count == 0)
        {
            return;
        }

        _refreshing = true;
        try
        {
            var scan = await Tray.ScanAsync(_taskbars.FirstOrDefault(taskbar => taskbar.IsPrimary), CurrentSecondaries(), _options.Tray);
            foreach (var (handle, layout) in scan.Layouts)
            {
                _layouts[handle] = layout;
            }

            // The bell's text changes as notifications come and go: a cheap signal to re-read the list.
            var bell = scan.Layouts.Values.Select(layout => layout.Bell).FirstOrDefault(name => name is not null);
            if (bell is not null && bell != _bell)
            {
                _bell = bell;
                Feed.Poke();
            }

            var shellQuiet = scan.Layouts.Values.Select(layout => layout.Quiet).FirstOrDefault(quiet => quiet is not null) ?? false;
            if (shellQuiet != _shellQuiet)
            {
                _shellQuiet = shellQuiet;
                ShowNotifications();
            }

            foreach (var bar in _bars.Values)
            {
                bar.ShowTray(scan.Icons);
            }

            PlaceAll();
        }
        catch (Exception)
        {
            // Explorer is restarting; the watcher will hand over the new taskbars.
        }
        finally
        {
            _refreshing = false;
        }
    }

    // Taskbars with their window rect read now, so a sliding auto-hide taskbar takes its bar along.
    private List<TaskbarInfo> CurrentSecondaries() => _taskbars
        .Where(taskbar => !taskbar.IsPrimary && _bars.ContainsKey(taskbar.Handle))
        .Select(taskbar => Native.GetWindowRect(taskbar.Handle, out var rect) ? taskbar with { WindowRect = rect } : taskbar)
        .ToList();

    private void PlaceAll()
    {
        var foreground = Native.GetForegroundWindow();
        var fullScreenMonitor = Native.IsFullScreen(foreground) ? Native.MonitorFromWindow(foreground, Native.MONITOR_DEFAULTTONEAREST) : 0;
        var visible = 0;
        foreach (var taskbar in CurrentSecondaries())
        {
            var bar = _bars[taskbar.Handle];
            var hide = fullScreenMonitor != 0 && Native.MonitorFromWindow(taskbar.Handle, Native.MONITOR_DEFAULTTONEAREST) == fullScreenMonitor;
            bar.Place(taskbar, _layouts.GetValueOrDefault(taskbar.Handle), _options, hide);
            visible += bar.IsVisible ? 1 : 0;
        }

        if (visible != _visibleBars)
        {
            _visibleBars = visible;
            VisibleBarsChanged?.Invoke(visible);
        }
    }

    private void OnStatus(SystemSnapshot snapshot)
    {
        if (!_options.AnyStatus)
        {
            return;
        }

        foreach (var bar in _bars.Values)
        {
            bar.ShowStatus(snapshot);
        }

        ShowVolume();
    }

    private void ShowVolume()
    {
        var volume = _bars.Count == 0 ? null : AudioVolume.Read();
        foreach (var bar in _bars.Values)
        {
            bar.ShowVolume(volume);
        }
    }

    private void ShowHub()
    {
        foreach (var bar in _bars.Values)
        {
            bar.ShowHub(BatteryHub);
        }
    }

    private void ShowNotifications()
    {
        var quiet = IsQuiet;
        foreach (var bar in _bars.Values)
        {
            bar.ShowNotifications(Feed.Items.Count, quiet, Feed.Access);
        }
    }

    // Windows shows toasts on the primary monitor only. When the user is working on a secondary one, show a copy there.
    private void ShowToast(NotificationItem item)
    {
        if (!_options.Notifications || !_options.Toasts || IsQuiet)
        {
            return;
        }

        var monitor = Native.MonitorFromWindow(Native.GetForegroundWindow(), Native.MONITOR_DEFAULTTONEAREST);
        var target = CurrentSecondaries().FirstOrDefault(taskbar =>
            Native.MonitorFromWindow(taskbar.Handle, Native.MONITOR_DEFAULTTONEAREST) == monitor);
        if (target is not null)
        {
            ShowToastOn(target, item);
        }
    }

    /// <summary>A sample popup on the first secondary taskbar, whatever the notification settings, to see where it goes.</summary>
    public void ShowTestToast()
    {
        if (CurrentSecondaries().FirstOrDefault() is { } taskbar)
        {
            var sample = new NotificationItem(0, "Double Taskbar", "", "Thông báo mới hiện ở đây",
                "Khi bạn đang làm việc ở màn hình này, thông báo mới của Windows hiện thêm một bản ngay trên taskbar này.",
                DateTimeOffset.Now, null);
            ShowToastOn(taskbar, sample);
        }
    }

    private void ShowToastOn(TaskbarInfo target, NotificationItem item)
    {
        _toast?.Close();
        var toast = new ToastWindow(item, Feed);
        toast.Closed += (_, _) =>
        {
            if (_toast == toast)
            {
                _toast = null;
            }
        };
        _toast = toast;
        toast.ShowAt(target);
    }

    private void OnPreferenceChanged(object? sender, UserPreferenceChangedEventArgs e) => _dispatcher.InvokeAsync(() =>
    {
        foreach (var bar in _bars.Values)
        {
            bar.ApplyTheme();
        }

        ShowHub();
    });
}
