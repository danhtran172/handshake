using System.Diagnostics;
using System.IO;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using Windows.UI.Notifications;
using Windows.UI.Notifications.Management;

namespace DoubleTaskbar.App.Notifications;

/// <param name="AppId">App User Model ID, used to bring the app up; may be empty.</param>
public sealed record NotificationItem(uint Id, string App, string AppId, string Title, string Body, DateTimeOffset Time, ImageSource? Logo);

/// <summary>
/// The notifications in Windows' notification center, read with <see cref="UserNotificationListener"/>. Works for an
/// unpackaged app once "Notification access" is allowed in Settings > Privacy, but its change event does not (it
/// needs package identity), so the list is polled. Raises its events on the UI thread.
/// </summary>
public sealed class NotificationFeed : IDisposable
{
    /// <summary>Polling cost grows with the number of notifications; see <see cref="Poke"/> for the cheap trigger.</summary>
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(2.5);
    private static readonly TimeSpan TriggeredPollInterval = TimeSpan.FromSeconds(15);
    /// <summary>Anything older is not "just arrived", e.g. after the PC wakes up and the list catches up.</summary>
    private static readonly TimeSpan FreshFor = TimeSpan.FromSeconds(30);

    private readonly Dispatcher _dispatcher = Dispatcher.CurrentDispatcher;
    private readonly DispatcherTimer _timer;
    private readonly Dictionary<string, ImageSource?> _logos = [];
    private HashSet<uint>? _seen;
    private bool _polling;
    private string? _lastError;

    /// <summary>The whole list changed (newest first).</summary>
    public event Action<IReadOnlyList<NotificationItem>>? Changed;

    /// <summary>A notification that was not there on the previous poll.</summary>
    public event Action<NotificationItem>? Arrived;

    public event Action<string>? AccessChanged;

    public IReadOnlyList<NotificationItem> Items { get; private set; } = [];

    /// <summary>"allowed", "denied" or "unspecified" (the Windows privacy setting).</summary>
    public string Access { get; private set; } = "unspecified";

    public NotificationFeed()
    {
        _timer = new DispatcherTimer(PollInterval, DispatcherPriority.Background, async (_, _) => await PollAsync(), _dispatcher);
        _ = StartAsync();
    }

    /// <summary>Off while no bar shows notifications. Turning it back on polls right away.</summary>
    public bool Enabled
    {
        get => _timer.IsEnabled;
        set
        {
            if (value != _timer.IsEnabled)
            {
                _timer.IsEnabled = value;
                if (value)
                {
                    _ = PollAsync();
                }
            }
        }
    }

    /// <summary>
    /// Something says the list changed (the taskbar bell's text): read it now, and from then on rely on these hints
    /// with only a slow poll as a safety net.
    /// </summary>
    public void Poke()
    {
        _timer.Interval = TriggeredPollInterval;
        if (_timer.IsEnabled)
        {
            _ = PollAsync();
        }
    }

    public void Dispose() => _timer.Stop();

    public void Remove(uint id)
    {
        try
        {
            UserNotificationListener.Current.RemoveNotification(id);
        }
        catch (Exception e) when (e is UnauthorizedAccessException or ArgumentException or System.Runtime.InteropServices.COMException)
        {
            return;
        }

        Publish(Items.Where(item => item.Id != id).ToList());
    }

    public void Clear()
    {
        try
        {
            UserNotificationListener.Current.ClearNotifications();
        }
        catch (Exception e) when (e is UnauthorizedAccessException or System.Runtime.InteropServices.COMException)
        {
            return;
        }

        Publish([]);
    }

    /// <summary>Brings up the app that sent <paramref name="item"/> (like clicking its toast, minus the toast's own action).</summary>
    public static void OpenApp(NotificationItem item)
    {
        if (string.IsNullOrWhiteSpace(item.AppId))
        {
            return;
        }

        try
        {
            Process.Start(new ProcessStartInfo("explorer.exe", $"shell:AppsFolder\\{item.AppId}") { UseShellExecute = false });
        }
        catch (System.ComponentModel.Win32Exception)
        {
            // Nothing to bring up.
        }
    }

    public static void OpenSettings() => Process.Start(new ProcessStartInfo("ms-settings:privacy-notifications") { UseShellExecute = true });

    private async Task StartAsync()
    {
        var listener = UserNotificationListener.Current;
        var status = listener.GetAccessStatus();
        if (status == UserNotificationListenerAccessStatus.Unspecified)
        {
            try
            {
                status = await listener.RequestAccessAsync();
            }
            catch (Exception e) when (e is UnauthorizedAccessException or System.Runtime.InteropServices.COMException)
            {
                // Unpackaged apps cannot always ask; the setting decides.
            }
        }

        SetAccess(status);
        await PollAsync();
    }

    private void SetAccess(UserNotificationListenerAccessStatus status)
    {
        var access = status.ToString().ToLowerInvariant();
        if (access != Access)
        {
            Access = access;
            AccessChanged?.Invoke(access);
        }
    }

    private async Task PollAsync()
    {
        if (_polling)
        {
            return;
        }

        _polling = true;
        try
        {
            var listener = UserNotificationListener.Current;
            var status = listener.GetAccessStatus();
            SetAccess(status);
            if (status != UserNotificationListenerAccessStatus.Allowed)
            {
                Publish([]);
                return;
            }

            var raw = await listener.GetNotificationsAsync(NotificationKinds.Toast);
            // Reading a notification's content and logo is the slow part, and notifications never change: only read new ones.
            var known = Items.DistinctBy(item => item.Id).ToDictionary(item => item.Id);
            var items = new List<NotificationItem>();
            foreach (var notification in raw)
            {
                items.Add(known.TryGetValue(notification.Id, out var item) ? item : await DescribeAsync(notification));
            }

            items.Sort((a, b) => b.Time.CompareTo(a.Time));
            var firstPoll = _seen is null;
            var seen = _seen ?? [];
            var arrived = items.Where(item => !seen.Contains(item.Id) && DateTimeOffset.Now - item.Time < FreshFor).ToList();
            _seen = items.Select(item => item.Id).ToHashSet();
            Publish(items);
            if (!firstPoll)
            {
                // Oldest first, so the newest one ends up on top.
                foreach (var item in Enumerable.Reverse(arrived))
                {
                    Arrived?.Invoke(item);
                }
            }
        }
        catch (Exception e)
        {
            // Mostly the setting being turned off between the check and the read, or the platform being busy. A poll
            // must never take the app down; the next one tries again. Report each kind of failure once.
            if (_lastError != e.Message)
            {
                _lastError = e.Message;
                Console.Error.WriteLine($"notifications: {e}");
            }
        }
        finally
        {
            _polling = false;
        }
    }

    private void Publish(IReadOnlyList<NotificationItem> items)
    {
        var changed = items.Count != Items.Count || items.Where((item, i) => item.Id != Items[i].Id).Any();
        Items = items;
        if (changed)
        {
            Changed?.Invoke(items);
        }
    }

    private async Task<NotificationItem> DescribeAsync(UserNotification notification)
    {
        Windows.ApplicationModel.AppInfo? app = null;
        string name = "", appId = "";
        try
        {
            // Throws NotImplementedException for some senders (seen with system notifications).
            app = notification.AppInfo;
            name = app?.DisplayInfo?.DisplayName ?? "";
            appId = app?.AppUserModelId ?? "";
        }
        catch (Exception)
        {
            // Unknown sender: still list the notification, without a name or logo.
        }

        List<string> texts;
        try
        {
            texts = notification.Notification?.Visual?.GetBinding(KnownNotificationBindings.ToastGeneric)?.GetTextElements()
                .Select(text => text.Text?.Trim() ?? "")
                .Where(text => text.Length > 0)
                .ToList() ?? [];
        }
        catch (Exception)
        {
            texts = [];
        }
        return new NotificationItem(
            notification.Id,
            name,
            appId,
            texts.FirstOrDefault() ?? name,
            string.Join("\n", texts.Skip(1)),
            notification.CreationTime,
            await LogoAsync(app, appId));
    }

    private async Task<ImageSource?> LogoAsync(Windows.ApplicationModel.AppInfo? app, string appId)
    {
        if (app is null)
        {
            return null;
        }

        if (_logos.TryGetValue(appId, out var cached))
        {
            return cached;
        }

        ImageSource? logo = null;
        try
        {
            // Win32 senders often have no DisplayInfo or no logo: null rather than an exception.
            if (app.DisplayInfo?.GetLogo(new Windows.Foundation.Size(64, 64)) is not { } reference
                || await reference.OpenReadAsync() is not { } stream)
            {
                _logos[appId] = null;
                return null;
            }

            // Disposing the wrapper disposes the WinRT stream.
            using var input = stream.AsStreamForRead();
            using var memory = new MemoryStream();
            await input.CopyToAsync(memory);
            memory.Position = 0;
            var bitmap = new BitmapImage();
            bitmap.BeginInit();
            bitmap.CacheOption = BitmapCacheOption.OnLoad;
            bitmap.StreamSource = memory;
            bitmap.EndInit();
            bitmap.Freeze();
            logo = bitmap;
        }
        catch (Exception)
        {
            // No usable logo for this sender (missing file, unsupported format...).
        }

        _logos[appId] = logo;
        return logo;
    }
}
