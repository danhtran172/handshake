using System.Text.Json;
using DoubleTaskbar.App.Bar;
using DoubleTaskbar.App.Hub;
using DoubleTaskbar.App.Notifications;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App;

/// <summary>
/// Control channel when Handshake runs this app as a side feature (<c>--hosted</c>): one command per stdin line
/// ("show" opens the main window, "options {json}" sets what the bars show, "test-toast" shows a sample
/// new-notification popup), and stdin closing means Handshake is gone, so the app exits. Events go to stdout as one
/// JSON object per line, like hs-engine: "taskbars", "bars" (how many are on screen), "notifications" (access),
/// "notification-list" (the newest notifications as text, so Butz can read them out when asked), "devices" (the battery
/// hub's list: connected wireless devices and their levels).
/// </summary>
public sealed class HostChannel : IDisposable
{
    private static readonly JsonSerializerOptions Json = new() { PropertyNameCaseInsensitive = true };

    private readonly App _app;
    private readonly BarManager _bars;
    private readonly TaskbarWatcher _watcher = new();

    public HostChannel(App app, BarManager bars, BatteryHub hub)
    {
        hub.Changed += () => SendDevices(hub);
        SendDevices(hub);
        _app = app;
        _bars = bars;
        _watcher.Changed += Report;
        bars.VisibleBarsChanged += count => Send(new { @event = "bars", count });
        Send(new { @event = "bars", count = bars.VisibleBars });
        bars.NotificationAccessChanged += access => Send(new { @event = "notifications", access });
        Report(TaskbarDetector.DetectAll());
        Send(new { @event = "notifications", access = bars.Feed.Access });
        bars.Feed.Changed += SendNotifications;
        SendNotifications(bars.Feed.Items);
        new Thread(ReadCommands) { IsBackground = true, Name = nameof(HostChannel) }.Start();
    }

    public void Dispose() => _watcher.Dispose();

    private void ReadCommands()
    {
        while (Console.In.ReadLine() is { } line)
        {
            var command = line.Trim();
            if (command == "show")
            {
                _app.Dispatcher.InvokeAsync(_app.ShowMainWindow);
            }
            else if (command == "test-battery")
            {
                _app.Dispatcher.InvokeAsync(_app.TestBatteryAlert);
            }
            else if (command == "test-toast")
            {
                _app.Dispatcher.InvokeAsync(_bars.ShowTestToast);
            }
            else if (command.StartsWith("options ", StringComparison.Ordinal))
            {
                try
                {
                    var options = JsonSerializer.Deserialize<BarOptions>(command["options ".Length..], Json) ?? new BarOptions();
                    _app.Dispatcher.InvokeAsync(() => _bars.Options = options);
                }
                catch (JsonException e)
                {
                    Send(new { @event = "error", message = $"options: {e.Message}" });
                }
            }
        }

        _app.Dispatcher.InvokeAsync(_app.Shutdown);
    }

    // Called on the watcher thread as well as the UI thread; Console.Out is synchronized.
    private static void Report(IReadOnlyList<TaskbarInfo> taskbars) => Send(new
    {
        @event = "taskbars",
        battery = BatteryState.Read() is not null,
        taskbars = taskbars.Select(taskbar => new
        {
            primary = taskbar.IsPrimary,
            edge = taskbar.Edge.ToString().ToLowerInvariant(),
            scale = (int)(taskbar.Dpi * 100 / 96),
            autoHide = taskbar.AutoHide,
        }),
    });

    // Newest first, text only (no logos), a few at most
    private static void SendNotifications(IReadOnlyList<NotificationItem> items) => Send(new
    {
        @event = "notification-list",
        items = items.Take(8).Select(n => new { app = n.App, title = n.Title, body = n.Body, time = n.Time.ToUnixTimeMilliseconds() }),
    });

    private static void SendDevices(BatteryHub hub) => Send(new
    {
        @event = "devices",
        items = hub.Wireless.Select(d => new
        {
            name = d.Name,
            kind = d.Kind.ToString().ToLowerInvariant(),
            percent = d.Percent,
            charging = d.Charging,
            left = d.Left,
            right = d.Right,
            @case = d.Case,
        }),
    });

    private static void Send(object evt) => Console.Out.WriteLine(JsonSerializer.Serialize(evt));
}
