using System.ComponentModel;
using System.Windows.Threading;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Tray;

/// <summary>
/// Moves popups that Explorer or a tray app opens on the primary taskbar over to a secondary one: the context menu a
/// tray app shows for <see cref="TrayMirror.ShowMenuAsync"/>, and Explorer's own overflow of hidden icons. Moving
/// the real overflow, rather than copying it, keeps every icon fully native there: left and right click, and the
/// menus they open, which Windows anchors to the icon's new position.
/// Arm it just before triggering the popup; it moves the first matching popup within <see cref="ArmedFor"/>.
/// Create and use on the UI thread (the WinEvent callbacks arrive through its message loop).
/// </summary>
public sealed class PopupRelocator : IDisposable
{
    private static readonly TimeSpan ArmedFor = TimeSpan.FromSeconds(2);

    private readonly Native.WinEventProc _callback;
    private readonly DispatcherTimer _expire;
    private nint _hook;
    private Target? _target;

    private enum Kind
    {
        Menu,
        Overflow,
    }

    private sealed record Target(Kind Kind, TaskbarInfo Taskbar, PixelRect Anchor);

    public PopupRelocator()
    {
        // Kept in a field: the native hook calls it long after this constructor returns.
        _callback = OnEvent;
        _expire = new DispatcherTimer(ArmedFor, DispatcherPriority.Normal, (_, _) => Disarm(), Dispatcher.CurrentDispatcher);
        _expire.Stop();
    }

    public void Dispose() => Disarm();

    public void ArmMenu(TaskbarInfo taskbar, PixelRect anchor) => Arm(new Target(Kind.Menu, taskbar, anchor));

    public void ArmOverflow(TaskbarInfo taskbar, PixelRect anchor) => Arm(new Target(Kind.Overflow, taskbar, anchor));

    /// <summary>The overflow when it is open, or 0.</summary>
    public static nint OpenOverflow()
    {
        var hwnd = Native.FindWindow(TrayMirror.OverflowWindowClass, null);
        return hwnd != 0 && Native.IsWindowVisible(hwnd) ? hwnd : 0;
    }

    /// <summary>For when the show event was missed (the overflow was already open, or showed before the hook).</summary>
    public void MoveOverflowNow()
    {
        if (_target is { Kind: Kind.Overflow } target && OpenOverflow() is var hwnd and not 0)
        {
            MoveOverflow(hwnd, target);
        }
    }

    private void Arm(Target target)
    {
        Disarm();
        _target = target;
        var (first, last) = target.Kind == Kind.Menu
            ? (Native.EVENT_SYSTEM_MENUPOPUPSTART, Native.EVENT_SYSTEM_MENUPOPUPSTART)
            : (Native.EVENT_OBJECT_SHOW, Native.EVENT_OBJECT_SHOW);
        _hook = Native.SetWinEventHook(first, last, 0, _callback, 0, 0, Native.WINEVENT_OUTOFCONTEXT | Native.WINEVENT_SKIPOWNPROCESS);
        _expire.Start();
    }

    private void Disarm()
    {
        _expire.Stop();
        _target = null;
        if (_hook != 0)
        {
            Native.UnhookWinEvent(_hook);
            _hook = 0;
        }
    }

    private void OnEvent(nint hook, uint eventType, nint hwnd, int idObject, int idChild, uint thread, uint time)
    {
        if (_target is not { } target || hwnd == 0)
        {
            return;
        }

        if (target.Kind == Kind.Menu && eventType == Native.EVENT_SYSTEM_MENUPOPUPSTART)
        {
            // Only the top-level menu; its submenus open next to it wherever it is.
            Disarm();
            MoveMenu(hwnd, target);
        }
        else if (target.Kind == Kind.Overflow && eventType == Native.EVENT_OBJECT_SHOW && idObject == Native.OBJID_WINDOW
            && Native.ClassName(hwnd) == TrayMirror.OverflowWindowClass)
        {
            MoveOverflow(hwnd, target);
            Disarm();
        }
    }

    // Menus keep the size they were drawn at: they do not rescale for the new monitor's DPI.
    private static void MoveMenu(nint hwnd, Target target)
    {
        if (!Native.GetWindowRect(hwnd, out var rect))
        {
            return;
        }

        var bounds = Place(target, rect.Width / target.Taskbar.Scale, rect.Height / target.Taskbar.Scale);
        if (bounds is { } b)
        {
            Native.SetWindowPos(hwnd, 0, b.Left, b.Top, 0, 0, Native.SWP_NOSIZE | Native.SWP_NOZORDER | Native.SWP_NOACTIVATE);
        }
    }

    // The overflow is a per-monitor-aware XAML window: its content rescales on the new monitor, but Explorer keeps
    // the pixel size it chose for the primary's DPI, which clips it. Size it for the target DPI ourselves.
    private static void MoveOverflow(nint hwnd, Target target)
    {
        var dpi = Native.GetDpiForWindow(hwnd);
        if (!Native.GetWindowRect(hwnd, out var rect) || dpi == 0)
        {
            return;
        }

        var monitor = target.Taskbar.MonitorRect;
        if (rect.Left >= monitor.Left && rect.Right <= monitor.Right && rect.Top >= monitor.Top && rect.Bottom <= monitor.Bottom)
        {
            return; // Already moved.
        }

        var scale = dpi / 96.0;
        if (Place(target, rect.Width / scale, rect.Height / scale) is { } bounds)
        {
            try
            {
                FlyoutPlacer.Apply(hwnd, bounds);
            }
            catch (Win32Exception)
            {
                // Explorer closed it meanwhile.
            }
        }
    }

    private static PixelRect? Place(Target target, double widthDip, double heightDip)
    {
        try
        {
            return FlyoutPlacer.Place(target.Taskbar, widthDip, heightDip, target.Anchor, marginDip: 4);
        }
        catch (Win32Exception)
        {
            return null;
        }
    }
}
