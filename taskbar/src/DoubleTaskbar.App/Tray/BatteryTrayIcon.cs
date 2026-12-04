using System.Drawing;
using System.Windows.Threading;
using DoubleTaskbar.App.Hub;
using DoubleTaskbar.Shell;
using Microsoft.Win32;

namespace DoubleTaskbar.App.Tray;

/// <summary>
/// The battery hub's icon in the notification area of the primary taskbar (a battery with a wrench, no level on it):
/// resting the pointer on it shows this PC's and every connected wireless device's battery, clicking keeps that open.
/// It is the hub's home only while no secondary taskbar shows it: with a second taskbar the hub moves to the bar there
/// and this icon goes away. It also sends the low-battery notifications, showing itself for as long as one is on screen.
/// Create and dispose on the UI thread.
/// </summary>
public sealed class BatteryTrayIcon : IDisposable
{
    private readonly ShellTrayIcon _trayIcon = new();
    private readonly Dispatcher _dispatcher = Dispatcher.CurrentDispatcher;
    private readonly BatteryHub _hub;
    private readonly HubHover _hover;
    private readonly Func<bool> _alertsOn;
    private readonly Func<bool> _onBars;
    private readonly LowBatteryWatch _lowWatch = new();
    private readonly DispatcherTimer _alertTimer;
    private bool _alerting;
    private (int Size, bool LightTaskbar)? _shown;
    private Icon? _icon;

    /// <param name="alertsOn">Whether to warn when a wireless device drops below 20% (read at each change).</param>
    /// <param name="onBars">Whether a secondary taskbar's bar shows the hub, so this icon stays away.</param>
    public BatteryTrayIcon(BatteryHub hub, HubHover hover, Func<bool> alertsOn, Func<bool> onBars)
    {
        _hub = hub;
        _hover = hover;
        _alertsOn = alertsOn;
        _onBars = onBars;
        // Windows may not report the notification leaving the screen (Do not disturb holds it back): give up after a while.
        _alertTimer = new DispatcherTimer(TimeSpan.FromSeconds(30), DispatcherPriority.Background, (_, _) => EndAlert(), _dispatcher) { IsEnabled = false };
        _trayIcon.BalloonEnd += EndAlert;
        // Taskbar light/dark switches arrive as a preference change; a scale change resizes tray icons.
        SystemEvents.UserPreferenceChanged += OnSystemChanged;
        SystemEvents.DisplaySettingsChanged += OnSystemChanged;
        hub.Changed += Refresh;
        hub.Changed += WarnLow;
        _trayIcon.HoverStart += () => _hover.Enter(Target);
        _trayIcon.HoverEnd += _hover.Leave;
        _trayIcon.Click += () => _hover.Toggle(Target);
        Refresh();
    }

    public void Dispose()
    {
        _alertTimer.Stop();
        _hub.Changed -= Refresh;
        _hub.Changed -= WarnLow;
        SystemEvents.UserPreferenceChanged -= OnSystemChanged;
        SystemEvents.DisplaySettingsChanged -= OnSystemChanged;
        _trayIcon.Dispose();
        _icon?.Dispose();
    }

    // The popup goes above the icon on the primary taskbar (or above the overflow's corner when the icon is hidden there).
    private (TaskbarInfo, PixelRect)? Target()
    {
        var primary = TaskbarDetector.DetectAll().FirstOrDefault(taskbar => taskbar.IsPrimary);
        if (primary is null)
        {
            return null;
        }

        if (_trayIcon.Bounds is { Width: > 0 } bounds)
        {
            return (primary, bounds);
        }

        Native.GetCursorPos(out var cursor);
        return (primary, new PixelRect(cursor.X, cursor.Y, cursor.X + 1, cursor.Y + 1));
    }

    // One notification for everything that just went low. The watch keeps track even while alerts are off, so turning
    // them on does not replay old warnings.
    private void WarnLow()
    {
        var alerts = _lowWatch.Check(_hub.Devices);
        if (alerts.Count == 0 || !_alertsOn())
        {
            return;
        }

        var lines = alerts.Select(a => $"{a.Device}{(a.Part is null ? "" : $" ({a.Part})")}: còn {a.Level}%");
        var title = alerts.Count == 1 ? $"Pin yếu: {alerts[0].Device}" : $"{alerts.Count} thiết bị sắp hết pin";
        Alert(title, string.Join(Environment.NewLine, lines) + Environment.NewLine + "Nên sạc sớm.");
    }

    /// <summary>A sample low-battery notification, whatever the levels, to see what it looks like.</summary>
    public bool ShowTestAlert() => Alert("Pin yếu: Chuột không dây", "Chuột không dây: còn 18%" + Environment.NewLine + "Nên sạc sớm.");

    // The icon must be shown to send from it: bring it back while the notification is up, even when the hub lives on a
    // secondary taskbar.
    private bool Alert(string title, string text)
    {
        _alerting = true;
        Refresh();
        var shown = _trayIcon.ShowBalloon(title, text);
        _alertTimer.Stop();
        if (shown)
        {
            _alertTimer.Start();
        }
        else
        {
            EndAlert();
        }

        return shown;
    }

    private void EndAlert()
    {
        _alertTimer.Stop();
        if (_alerting)
        {
            _alerting = false;
            Refresh();
        }
    }

    // SystemEvents raises these on its own thread.
    private void OnSystemChanged(object? sender, EventArgs e) => _dispatcher.InvokeAsync(Refresh);

    /// <summary>Redraws the icon and shows or hides it (call when the hub moves to or from a secondary taskbar).</summary>
    public void Refresh()
    {
        if (!_alerting && _onBars())
        {
            _trayIcon.Visible = false;
            return;
        }

        var devices = _hub.Wireless.Count();
        _trayIcon.Tip = "Pin thiết bị" + (devices > 0 ? $" · {devices} thiết bị không dây" : "");
        var shown = (Size: IconSize(), LightTaskbar: TaskbarUsesLightTheme());
        if (_shown != shown)
        {
            var icon = HubIconRenderer.RenderIcon(shown.Size, shown.LightTaskbar);
            _trayIcon.Icon = icon;
            _icon?.Dispose();
            _icon = icon;
            _shown = shown;
        }

        _trayIcon.Visible = true;
    }

    // Notification icons live on the primary taskbar and are drawn at its scale.
    private static int IconSize()
    {
        var primary = TaskbarDetector.DetectAll().FirstOrDefault(taskbar => taskbar.IsPrimary);
        return (int)Math.Round(16 * (primary?.Scale ?? 1));
    }

    private static bool TaskbarUsesLightTheme()
    {
        using var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize");
        return key?.GetValue("SystemUsesLightTheme") is 1;
    }
}
