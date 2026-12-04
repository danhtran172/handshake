using System.Collections.Concurrent;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using DoubleTaskbar.Shell;
using Interop.UIAutomationClient;

namespace DoubleTaskbar.App.Tray;

/// <param name="Key">The button's UI Automation name (its tooltip), used to find it again.</param>
/// <param name="Index">Its position among the tray's app icons, the fallback when the tooltip changed meanwhile.</param>
/// <param name="Image">Read off the screen, backdrop removed; null until the icon has been seen on screen.</param>
public sealed record TrayIconItem(string Key, int Index, string Name, ImageSource? Image);

/// <summary>Where Explorer draws on a secondary taskbar, in physical pixels.</summary>
/// <param name="Quiet">
/// Do not disturb (or another quiet mode) is on, read off the taskbar's own bell: Windows 11 has no API for it, and
/// SHQueryUserNotificationState does not reflect it. Null when the taskbar shows no bell.
/// </param>
/// <param name="Bell">The bell's name ("Notifications 8 new notifications..."): it changes whenever notifications come or go.</param>
public sealed record TaskbarLayout(int? TrayLeft, int? AppsRight, bool? Quiet = null, string? Bell = null);

public sealed record TrayScan(IReadOnlyList<TrayIconItem> Icons, IReadOnlyDictionary<nint, TaskbarLayout> Layouts);

/// <summary>
/// Reads and drives the notification area of the primary taskbar through UI Automation, so its icons can be used
/// from a secondary taskbar. Windows 11 draws the tray in XAML inside Explorer: there is no API for other apps'
/// icons, but UI Automation exposes each one as a button (name = tooltip, Invoke = click). The icon pictures
/// themselves are not exposed, so they are cut out of a picture of the taskbar (see <see cref="Snapshot"/>).
/// All UI Automation calls run on one worker thread; the shell can take a while to answer them.
/// </summary>
public sealed class TrayMirror : IDisposable
{
    private const string AppIconId = "NotifyItemIcon";
    private const string SystemIconId = "SystemTrayIcon";
    private const string HiddenIconsClass = "SystemTray.NormalButton";
    private const string AppsRepeaterId = "TaskbarFrameRepeater";
    private const string BellClass = "SystemTray.OmniButtonRight";
    public const string OverflowWindowClass = "TopLevelWindowForOverflowXamlIsland";

    private static readonly TimeSpan ImageMaxAge = TimeSpan.FromSeconds(20);

    private readonly BlockingCollection<Action> _work = [];
    private readonly Thread _thread;
    private readonly Dictionary<string, (ImageSource Image, DateTime At)> _images = [];
    private CUIAutomation8? _uia;

    public TrayMirror()
    {
        _thread = new Thread(Run) { IsBackground = true, Name = nameof(TrayMirror) };
        _thread.SetApartmentState(ApartmentState.MTA);
        _thread.Start();
    }

    public void Dispose() => _work.CompleteAdding();

    /// <summary>Lists the app icons shown on the primary taskbar and measures each secondary taskbar.</summary>
    public Task<TrayScan> ScanAsync(TaskbarInfo? primary, IReadOnlyList<TaskbarInfo> secondaries, bool icons) => Queue(() =>
    {
        var layouts = secondaries.ToDictionary(taskbar => taskbar.Handle, Measure);
        return new TrayScan(icons && primary is not null ? ReadIcons(primary) : [], layouts);
    });

    /// <summary>Left click: tray buttons answer Invoke the way they answer a click.</summary>
    public Task InvokeAsync(TrayIconItem icon) => Queue(() =>
    {
        if (FindAppIcon(icon) is { } button)
        {
            ((IUIAutomationInvokePattern)button.GetCurrentPattern(UIA_PatternIds.UIA_InvokePatternId)).Invoke();
        }

        return true;
    });

    /// <summary>
    /// Right click. UI Automation has no right click and ShowContextMenu does nothing on these buttons, but the
    /// keyboard path works: focus the button, then Shift+F10, which Explorer forwards to the app as a context-menu
    /// request. The menu opens at the icon on the primary taskbar; <see cref="PopupRelocator"/> moves it.
    /// </summary>
    public Task<bool> ShowMenuAsync(TrayIconItem icon) => Queue(() =>
    {
        if (FindAppIcon(icon) is not { } button)
        {
            return false;
        }

        // The keys go to the foreground window: wait for the taskbar to take it, then a little longer for its focus.
        button.SetFocus();
        var tray = Native.FindWindow("Shell_TrayWnd", null);
        for (var waited = 0; waited < 300 && Native.GetForegroundWindow() != tray; waited += 10)
        {
            Thread.Sleep(10);
        }

        Thread.Sleep(120);
        Native.SendChord(Native.VK_SHIFT, Native.VK_F10);
        return true;
    });

    /// <summary>Clicks the primary taskbar's "show hidden icons" chevron, which opens or closes the overflow.</summary>
    public Task<bool> ToggleOverflowAsync() => Queue(() =>
    {
        if (Tray() is not { } tray)
        {
            return false;
        }

        var condition = _uia!.CreateAndCondition(
            _uia.CreatePropertyCondition(UIA_PropertyIds.UIA_AutomationIdPropertyId, SystemIconId),
            _uia.CreatePropertyCondition(UIA_PropertyIds.UIA_ClassNamePropertyId, HiddenIconsClass));
        if (tray.FindFirst(TreeScope.TreeScope_Descendants, condition) is not { } chevron)
        {
            return false;
        }

        ((IUIAutomationInvokePattern)chevron.GetCurrentPattern(UIA_PatternIds.UIA_InvokePatternId)).Invoke();
        return true;
    });

    private void Run()
    {
        _uia = new CUIAutomation8();
        foreach (var work in _work.GetConsumingEnumerable())
        {
            work();
        }
    }

    private Task<T> Queue<T>(Func<T> work)
    {
        var done = new TaskCompletionSource<T>(TaskCreationOptions.RunContinuationsAsynchronously);
        try
        {
            _work.Add(() =>
            {
                try
                {
                    done.SetResult(work());
                }
                catch (Exception e)
                {
                    // Mostly COMException: Explorer restarting, or the element vanished mid-call. Never kill the worker.
                    done.SetException(e);
                }
            });
        }
        catch (InvalidOperationException)
        {
            done.SetCanceled();
        }

        return done.Task;
    }

    private IUIAutomationElement? Tray()
    {
        var hwnd = Native.FindWindow("Shell_TrayWnd", null);
        return hwnd == 0 ? null : _uia!.ElementFromHandle(hwnd);
    }

    // By tooltip first; apps change theirs (UniKey's flips with the input mode, sometimes through a garbled mix of
    // both), so fall back to the same position.
    private IUIAutomationElement? FindAppIcon(TrayIconItem icon)
    {
        if (Tray() is not { } tray)
        {
            return null;
        }

        var isAppIcon = _uia!.CreatePropertyCondition(UIA_PropertyIds.UIA_AutomationIdPropertyId, AppIconId);
        var byName = tray.FindFirst(
            TreeScope.TreeScope_Descendants,
            _uia.CreateAndCondition(isAppIcon, _uia.CreatePropertyCondition(UIA_PropertyIds.UIA_NamePropertyId, icon.Key)));
        if (byName is not null)
        {
            return byName;
        }

        var all = tray.FindAll(TreeScope.TreeScope_Descendants, isAppIcon);
        return all is not null && icon.Index < all.Length ? all.GetElement(icon.Index) : null;
    }

    private IUIAutomationCacheRequest NameAndBounds()
    {
        var cache = _uia!.CreateCacheRequest();
        cache.AddProperty(UIA_PropertyIds.UIA_NamePropertyId);
        cache.AddProperty(UIA_PropertyIds.UIA_BoundingRectanglePropertyId);
        cache.AddProperty(UIA_PropertyIds.UIA_ClassNamePropertyId);
        return cache;
    }

    private List<TrayIconItem> ReadIcons(TaskbarInfo primary)
    {
        if (Tray() is not { } tray)
        {
            return [];
        }

        var buttons = tray.FindAllBuildCache(
            TreeScope.TreeScope_Descendants,
            _uia!.CreatePropertyCondition(UIA_PropertyIds.UIA_AutomationIdPropertyId, AppIconId),
            NameAndBounds());
        var items = new List<TrayIconItem>();
        Snapshot? snapshot = null;
        try
        {
            for (var i = 0; i < (buttons?.Length ?? 0); i++)
            {
                var button = buttons!.GetElement(i);
                var key = button.CachedName ?? "";
                var r = button.CachedBoundingRectangle;
                var bounds = new PixelRect(r.left, r.top, r.right, r.bottom);
                var cached = _images.TryGetValue(key, out var entry) ? entry.Image : null;
                if (cached is null || DateTime.UtcNow - entry.At >= ImageMaxAge)
                {
                    // One picture of the taskbar per scan, and only when an icon needs it.
                    snapshot ??= Snapshot.Take(primary.Handle);
                    if (snapshot?.Cut(bounds, (int)Math.Round(16 * primary.Scale)) is { } image)
                    {
                        _images[key] = (image, DateTime.UtcNow);
                        cached = image;
                    }
                }

                items.Add(new TrayIconItem(key, i, key.Trim(), cached));
            }
        }
        finally
        {
            snapshot?.Dispose();
        }

        return items;
    }

    /// <summary>
    /// The taskbar as it draws itself. PrintWindow with PW_RENDERFULLCONTENT renders its XAML content even while a
    /// full-screen video covers it or it is auto-hidden, where a screen capture would get whatever is on top.
    /// </summary>
    private sealed class Snapshot : IDisposable
    {
        private const uint PW_RENDERFULLCONTENT = 2;

        private readonly Bitmap _bitmap;
        private readonly PixelRect _window;

        private Snapshot(Bitmap bitmap, PixelRect window)
        {
            _bitmap = bitmap;
            _window = window;
        }

        public static Snapshot? Take(nint hwnd)
        {
            if (!Native.GetWindowRect(hwnd, out var window) || window.Width <= 0 || window.Height <= 0)
            {
                return null;
            }

            var bitmap = new Bitmap(window.Width, window.Height, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
            bool printed;
            using (var graphics = Graphics.FromImage(bitmap))
            {
                var hdc = graphics.GetHdc();
                printed = Native.PrintWindow(hwnd, hdc, PW_RENDERFULLCONTENT);
                graphics.ReleaseHdc(hdc);
            }

            if (printed)
            {
                return new Snapshot(bitmap, window);
            }

            bitmap.Dispose();
            return null;
        }

        public void Dispose() => _bitmap.Dispose();

        /// <summary>Cuts the icon (centered in <paramref name="button"/>, <paramref name="size"/> px) out of its backdrop.</summary>
        public BitmapSource? Cut(PixelRect button, int size)
        {
            var area = new Rectangle(button.Left - _window.Left, button.Top - _window.Top, button.Width, button.Height);
            if (button.Width < size || button.Height < size || !new Rectangle(0, 0, _bitmap.Width, _bitmap.Height).Contains(area))
            {
                return null;
            }

            var data = _bitmap.LockBits(area, ImageLockMode.ReadOnly, System.Drawing.Imaging.PixelFormat.Format32bppRgb);
            var pixels = new byte[area.Width * area.Height * 4];
            try
            {
                for (var row = 0; row < area.Height; row++)
                {
                    Marshal.Copy(data.Scan0 + row * data.Stride, pixels, row * area.Width * 4, area.Width * 4);
                }
            }
            finally
            {
                _bitmap.UnlockBits(data);
            }

            var icon = new PixelRect((area.Width - size) / 2, (area.Height - size) / 2, (area.Width - size) / 2 + size, (area.Height - size) / 2 + size);
            // Leave a pixel around the icon out of the estimate: its antialiased edge is not backdrop.
            var backdrop = IconMatte.EstimateBackdrop(pixels, area.Width, area.Height, icon.Inflate(1));
            var cut = new byte[size * size * 4];
            for (var row = 0; row < size; row++)
            {
                Array.Copy(pixels, ((icon.Top + row) * area.Width + icon.Left) * 4, cut, row * size * 4, size * 4);
            }

            IconMatte.Unblend(cut, backdrop);
            var source = BitmapSource.Create(size, size, 96, 96, PixelFormats.Bgra32, null, cut, size * 4);
            source.Freeze();
            return source;
        }
    }

    private TaskbarLayout Measure(TaskbarInfo taskbar)
    {
        var element = _uia!.ElementFromHandle(taskbar.Handle);
        var trayButtons = element.FindAllBuildCache(
            TreeScope.TreeScope_Descendants,
            _uia.CreatePropertyCondition(UIA_PropertyIds.UIA_AutomationIdPropertyId, SystemIconId),
            NameAndBounds());
        int? trayLeft = null;
        bool? quiet = null;
        string? bell = null;
        for (var i = 0; i < (trayButtons?.Length ?? 0); i++)
        {
            var button = trayButtons!.GetElement(i);
            if (button.CachedClassName == BellClass)
            {
                // "Notifications 8 new notifications (Do not disturb on)": the state is the part in parentheses.
                bell = button.CachedName;
                quiet = bell?.Contains('(') == true;
            }

            var r = button.CachedBoundingRectangle;
            if (r.right > r.left)
            {
                trayLeft = Math.Min(trayLeft ?? int.MaxValue, r.left);
            }
        }

        var apps = element.FindFirstBuildCache(
            TreeScope.TreeScope_Descendants,
            _uia.CreatePropertyCondition(UIA_PropertyIds.UIA_AutomationIdPropertyId, AppsRepeaterId),
            NameAndBounds());
        int? appsRight = apps?.CachedBoundingRectangle is { } a && a.right > a.left ? a.right : null;
        return new TaskbarLayout(trayLeft, appsRight, quiet, bell);
    }
}
