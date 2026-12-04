using System.Windows;
using DoubleTaskbar.App.Bar;
using DoubleTaskbar.App.Hub;
using DoubleTaskbar.App.Tray;

namespace DoubleTaskbar.App;

public partial class App : Application
{
    private BatteryTrayIcon? _batteryIcon;
    private BatteryHub? _hub;
    private HubHover? _hover;
    private BarManager? _bars;
    private HostChannel? _host;
    private MainWindow? _mainWindow;

    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e);
        // A background helper on the user's taskbar: one failed refresh must not take every bar down. Report it on
        // stderr instead, which Handshake relays as a "stderr" event.
        DispatcherUnhandledException += (_, args) =>
        {
            Console.Error.WriteLine(args.Exception);
            args.Handled = true;
        };
        _hub = new BatteryHub();
        _hover = new HubHover(_hub);
        _bars = new BarManager(_hub, _hover);
        // The hub shows on the primary taskbar by default, and on the secondary taskbar's bar when there is one.
        var bars = _bars;
        _batteryIcon = new BatteryTrayIcon(_hub, _hover, () => bars.Options.LowBattery, () => bars.HubOnBars);
        bars.HubOnBarsChanged += _batteryIcon.Refresh;

        if (e.Args.Contains("--hosted"))
        {
            // Started by Handshake: keep running with the bars and no window until asked for one.
            ShutdownMode = ShutdownMode.OnExplicitShutdown;
            _host = new HostChannel(this, _bars, _hub);
        }
        else
        {
            ShowMainWindow();
        }
    }

    protected override void OnExit(ExitEventArgs e)
    {
        _host?.Dispose();
        _bars?.Dispose();
        _hover?.Close();
        _batteryIcon?.Dispose();
        _hub?.Dispose();
        base.OnExit(e);
    }

    public void TestBatteryAlert() => Console.Out.WriteLine($"{{\"event\":\"battery-test\",\"shown\":{(_batteryIcon?.ShowTestAlert() == true ? "true" : "false")}}}");

    public void ShowMainWindow()
    {
        if (_mainWindow is null)
        {
            // A closed window cannot be shown again.
            _mainWindow = new MainWindow();
            _mainWindow.Closed += (_, _) => _mainWindow = null;
        }

        // The bars are windows too, and the first window created would otherwise count as the main one.
        MainWindow = _mainWindow;
        _mainWindow.Show();
        if (_mainWindow.WindowState == WindowState.Minimized)
        {
            _mainWindow.WindowState = WindowState.Normal;
        }

        _mainWindow.Activate();
    }
}
