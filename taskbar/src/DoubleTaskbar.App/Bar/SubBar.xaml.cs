using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using DoubleTaskbar.App.Flyouts;
using DoubleTaskbar.App.Hub;
using DoubleTaskbar.App.Notifications;
using DoubleTaskbar.App.Status;
using DoubleTaskbar.App.Tray;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Bar;

/// <summary>
/// DoubleTaskbar's bar on one secondary taskbar, in the free stretch left of its clock: the primary taskbar's tray
/// icons, the hidden-icons chevron, machine status, volume and notifications, all missing from a Windows 11
/// secondary taskbar. Owned by the taskbar window, so Windows keeps it above the taskbar and hides it along with
/// it, and never activated, so clicking it leaves the user's window focused.
/// </summary>
public partial class SubBar : Window
{
    private static readonly TimeSpan ReopenGuard = TimeSpan.FromMilliseconds(300);

    private readonly BarManager _manager;
    private PixelRect? _bounds;
    private FlyoutWindow? _flyout;
    private (string Kind, DateTime At) _lastClosed;
    private BarOptions _options = new();
    private bool _hasBattery;

    public SubBar(BarManager manager, TaskbarInfo taskbar)
    {
        InitializeComponent();
        _manager = manager;
        Taskbar = taskbar;
        new WindowInteropHelper(this) { Owner = taskbar.Handle }.EnsureHandle();
        ApplyTheme();

        OverflowButton.Click += (_, _) => manager.ToggleOverflow(Taskbar, ScreenRect(OverflowButton));
        StatusButton.Click += (_, _) => Toggle("status", () => new StatusFlyout(manager.Monitor), StatusButton);
        VolumeButton.Click += (_, _) => Toggle("status", () => new StatusFlyout(manager.Monitor), VolumeButton);
        VolumeButton.MouseWheel += (_, e) => manager.StepVolume(e.Delta > 0 ? 2 : -2);
        VolumeButton.MouseDown += (_, e) =>
        {
            if (e.ChangedButton == MouseButton.Middle)
            {
                manager.ToggleMute();
            }
        };
        BellButton.Click += (_, _) => Toggle("notifications", () => new NotificationsFlyout(manager.Feed, manager.IsQuiet), BellButton);
        HubButton.MouseEnter += (_, _) => manager.Hover.Enter(HubTarget);
        HubButton.MouseLeave += (_, _) => manager.Hover.Leave();
        HubButton.Click += (_, _) =>
        {
            _flyout?.Close();
            manager.Hover.Toggle(HubTarget);
        };
    }

    private (TaskbarInfo, PixelRect)? HubTarget() => IsVisible ? (Taskbar, ScreenRect(HubButton)) : null;

    public TaskbarInfo Taskbar { get; private set; }

    /// <summary>Re-lays the bar out on its taskbar; hides it when it does not fit or should not show.</summary>
    public void Place(TaskbarInfo taskbar, TaskbarLayout? layout, BarOptions options, bool hide)
    {
        Taskbar = taskbar;
        _options = options;
        ApplyOptions();
        var span = layout is null || hide ? null : SubBarPlacer.FreeSpan(taskbar, layout.TrayLeft, layout.AppsRight);
        if (span is not { } free)
        {
            Hide();
            return;
        }

        // Too little room (many task buttons): drop the mirrored icons first (the chevron stays), then the network
        // numbers, then CPU and RAM.
        var width = MeasureWidth(taskbar);
        foreach (var droppable in new FrameworkElement[] { TrayIcons, NetColumn, LoadColumn })
        {
            if (width <= free.Right - free.Left)
            {
                break;
            }

            if (droppable.Visibility == Visibility.Visible)
            {
                droppable.Visibility = Visibility.Collapsed;
                FitStatusButton();
                width = MeasureWidth(taskbar);
            }
        }

        if (width > free.Right - free.Left || width == 0)
        {
            Hide();
            return;
        }

        var bounds = SubBarPlacer.Align(taskbar, free, width);
        if (bounds != _bounds || !IsVisible)
        {
            Move(bounds);
            _bounds = bounds;
        }

        if (!IsVisible)
        {
            Show();
        }
    }

    // Each item of the bar has its own switch on Handshake's Double Taskbar page.
    private void ApplyOptions()
    {
        var o = _options;
        TrayIcons.Visibility = Show(o.Tray);
        OverflowButton.Visibility = Show(o.Overflow);
        CpuText.Visibility = Show(o.Cpu);
        RamText.Visibility = Show(o.Ram);
        LoadColumn.Visibility = Show(o.Cpu || o.Ram);
        NetColumn.Visibility = Show(o.Net);
        BatteryPanel.Visibility = Show(o.Battery && _hasBattery);
        VolumeButton.Visibility = Show(o.Volume);
        BellButton.Visibility = Show(o.Notifications);
        HubButton.Visibility = Show(o.Hub);
        FitStatusButton();
    }

    // The status button holds whichever of CPU/RAM, network and battery are on; without any, it goes.
    private void FitStatusButton()
    {
        var load = LoadColumn.Visibility == Visibility.Visible;
        var net = NetColumn.Visibility == Visibility.Visible;
        var battery = BatteryPanel.Visibility == Visibility.Visible;
        NetColumn.Margin = new Thickness(load ? 6 : 0, 0, 0, 0);
        BatteryPanel.Margin = new Thickness(load || net ? 8 : 0, 0, 0, 0);
        StatusButton.Visibility = Show(load || net || battery);
    }

    public void ShowTray(IReadOnlyList<TrayIconItem> icons)
    {
        TrayIcons.ItemsSource = icons.Select(icon => new TrayIconView(icon)).ToList();
    }

    public void ShowStatus(SystemSnapshot s)
    {
        CpuText.Text = $"CPU {s.CpuPercent:0}%";
        RamText.Text = $"RAM {s.MemoryPercent:0}%";
        DownText.Text = $"↓ {Units.Rate(s.DownBytesPerSecond).Replace("/s", "")}";
        UpText.Text = $"↑ {Units.Rate(s.UpBytesPerSecond).Replace("/s", "")}";
        StatusButton.ToolTip = $"CPU {s.CpuPercent:0}% · RAM {Units.Size(s.MemoryUsed)} / {Units.Size(s.MemoryTotal)}\n"
            + $"Mạng ↓ {Units.Rate(s.DownBytesPerSecond)}  ↑ {Units.Rate(s.UpBytesPerSecond)}"
            + (s.Battery is { } b ? $"\n{b.Tooltip}" + (s.BatteryTimeLeft is { } left ? $", còn khoảng {Units.Duration(left)}" : "") : "")
            + "\nBấm để xem chi tiết";

        if (_hasBattery != s.Battery is not null)
        {
            _hasBattery = s.Battery is not null;
            ApplyOptions();
        }

        if (s.Battery is { } battery)
        {
            BatteryGlyph.Text = StatusFlyout.BatteryGlyphFor(battery);
            BatteryGlyph.Foreground = battery.Color switch
            {
                BatteryColor.Red => (Brush)Resources["Critical"],
                BatteryColor.Yellow => (Brush)Resources["Caution"],
                _ => Foreground,
            };
            BatteryText.Text = $"{battery.Percent}%";
        }
    }

    /// <summary>The hub cell keeps its icon; it only dims while no wireless device reports a battery.</summary>
    public void ShowHub(BatteryHub hub)
    {
        HubButton.Opacity = hub.Wireless.Any() ? 1 : 0.55;
    }

    public void ShowVolume((float Level, bool Muted)? volume)
    {
        VolumeGlyph.Text = StatusFlyout.VolumeGlyphFor(volume);
        VolumeButton.ToolTip = volume is { } v
            ? $"Âm lượng {(int)Math.Round(v.Level * 100)}%{(v.Muted ? " (tắt tiếng)" : "")}\nLăn chuột để chỉnh, bấm giữa để tắt tiếng"
            : "Không có thiết bị phát âm thanh";
    }

    public void ShowNotifications(int count, bool quiet, string access)
    {
        // Moon while Do not disturb holds toasts back, like the system tray.
        BellGlyph.Text = quiet ? "" : "";
        Badge.Visibility = count > 0 ? Visibility.Visible : Visibility.Collapsed;
        BadgeText.Text = count > 99 ? "99+" : count.ToString();
        BellButton.ToolTip = access != "allowed" ? "Thông báo: chưa được Windows cho phép đọc (bấm để xem cách bật)"
            : (count == 0 ? "Không có thông báo mới" : $"{count} thông báo") + (quiet ? " · Không làm phiền đang bật" : "");
    }

    public void ApplyTheme()
    {
        var dark = Theme.TaskbarDark;
        Theme.Apply(Resources, dark);
        Foreground = dark ? Brushes.White : Brushes.Black;
        // Drawn at the taskbar's scale so it stays sharp: 16 DIPs.
        HubIcon.Source = HubIconRenderer.RenderImage((int)Math.Round(16 * Taskbar.Scale), lightTaskbar: !dark);
    }

    public void CloseFlyout() => _flyout?.Close();

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);
        var hwnd = new WindowInteropHelper(this).Handle;
        var exStyle = Native.GetWindowLongPtr(hwnd, Native.GWL_EXSTYLE);
        Native.SetWindowLongPtr(hwnd, Native.GWL_EXSTYLE, (exStyle | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE) & ~Native.WS_EX_APPWINDOW);
    }

    protected override void OnClosed(EventArgs e)
    {
        _flyout?.Close();
        base.OnClosed(e);
    }

    private static Visibility Show(bool on) => on ? Visibility.Visible : Visibility.Collapsed;

    private int MeasureWidth(TaskbarInfo taskbar)
    {
        Root.Measure(new Size(double.PositiveInfinity, double.PositiveInfinity));
        return (int)Math.Ceiling(Root.DesiredSize.Width * taskbar.Scale);
    }

    // Moving onto a monitor with another DPI makes WPF resize to the size Windows suggests; the second move sticks.
    private void Move(PixelRect bounds)
    {
        var hwnd = new WindowInteropHelper(this).Handle;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            Native.SetWindowPos(hwnd, 0, bounds.Left, bounds.Top, bounds.Width, bounds.Height, Native.SWP_NOZORDER | Native.SWP_NOACTIVATE | Native.SWP_NOOWNERZORDER);
            if (Native.GetWindowRect(hwnd, out var actual) && actual == bounds)
            {
                return;
            }
        }
    }

    private static PixelRect ScreenRect(FrameworkElement element)
    {
        // PointToScreen returns physical pixels.
        var topLeft = element.PointToScreen(new Point(0, 0));
        var bottomRight = element.PointToScreen(new Point(element.ActualWidth, element.ActualHeight));
        return new PixelRect((int)topLeft.X, (int)topLeft.Y, (int)bottomRight.X, (int)bottomRight.Y);
    }

    private void Toggle(string kind, Func<FlyoutWindow> create, FrameworkElement anchor)
    {
        // Pressing the button deactivates, and so closes, the open flyout before Click arrives: a second click on the
        // same button should leave it closed, not reopen it.
        if (_lastClosed.Kind == kind && DateTime.UtcNow - _lastClosed.At < ReopenGuard)
        {
            return;
        }

        _flyout?.Close();
        var flyout = create();
        flyout.Closed += (_, _) =>
        {
            _lastClosed = (kind, DateTime.UtcNow);
            if (_flyout == flyout)
            {
                _flyout = null;
            }
        };
        _flyout = flyout;
        flyout.ShowAt(Taskbar, ScreenRect(anchor));
    }

    private void OnTrayClick(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: TrayIconView view })
        {
            _manager.TrayClick(view.Icon);
        }
    }

    private void OnTrayRightClick(object sender, MouseButtonEventArgs e)
    {
        if (sender is Button { Tag: TrayIconView view } button)
        {
            e.Handled = true;
            _manager.TrayMenu(view.Icon, Taskbar, ScreenRect(button));
        }
    }

    private sealed record TrayIconView(TrayIconItem Icon)
    {
        public string Name => Icon.Name;

        public ImageSource? Image => Icon.Image;

        public string Initial => Icon.Name.Length > 0 ? Icon.Name[..1].ToUpperInvariant() : "?";

        public Visibility FallbackVisibility => Icon.Image is null ? Visibility.Visible : Visibility.Collapsed;
    }
}
