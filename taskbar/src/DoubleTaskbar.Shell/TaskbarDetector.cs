using System.Runtime.InteropServices;
using DoubleTaskbar.Shell.Interop;

namespace DoubleTaskbar.Shell;

/// <summary>
/// Finds every Windows taskbar by asking its window where it is. Deliberately avoids the
/// monitor-bounds-minus-work-area guess (other app bars, including our own, shrink the work area too)
/// and the StuckRects3 registry blob (undocumented, and observed to be stale).
/// </summary>
public static class TaskbarDetector
{
    private const string PrimaryClass = "Shell_TrayWnd";
    private const string SecondaryClass = "Shell_SecondaryTrayWnd";

    /// <summary>The primary taskbar first, then one per secondary monitor that shows a taskbar.</summary>
    public static IReadOnlyList<TaskbarInfo> DetectAll()
    {
        DpiAwareness.ThrowIfNotPerMonitorV2();

        var taskbars = new List<TaskbarInfo>();
        var primary = Win32.FindWindowEx(0, 0, PrimaryClass, null);
        if (primary != 0 && TryDescribe(primary, isPrimary: true) is { } primaryInfo)
        {
            taskbars.Add(primaryInfo);
        }

        for (nint hwnd = 0; (hwnd = Win32.FindWindowEx(0, hwnd, SecondaryClass, null)) != 0;)
        {
            if (TryDescribe(hwnd, isPrimary: false) is { } info)
            {
                taskbars.Add(info);
            }
        }

        return taskbars;
    }

    /// <summary>A docked bar is thinner across its edge than along it; which half of the monitor it sits in gives the side.</summary>
    public static TaskbarEdge InferEdge(PixelRect window, PixelRect monitor)
    {
        if (window.Width >= window.Height)
        {
            return window.CenterY < monitor.CenterY ? TaskbarEdge.Top : TaskbarEdge.Bottom;
        }

        return window.CenterX < monitor.CenterX ? TaskbarEdge.Left : TaskbarEdge.Right;
    }

    // Returns null when the window or its monitor disappears mid-query (Explorer restarting, display unplugged).
    private static TaskbarInfo? TryDescribe(nint hwnd, bool isPrimary)
    {
        if (!Win32.GetWindowRect(hwnd, out var windowRect))
        {
            return null;
        }

        var monitor = Win32.MonitorFromWindow(hwnd, Win32.MONITOR_DEFAULTTONEAREST);
        var monitorInfo = new Win32.MONITORINFO { cbSize = (uint)Marshal.SizeOf<Win32.MONITORINFO>() };
        if (!Win32.GetMonitorInfo(monitor, ref monitorInfo)
            || Win32.GetDpiForMonitor(monitor, Win32.MDT_EFFECTIVE_DPI, out var dpi, out _) != 0)
        {
            return null;
        }

        var edge = isPrimary && TryGetPrimaryEdge() is { } primaryEdge
            ? primaryEdge
            : InferEdge(windowRect, monitorInfo.rcMonitor);

        var appBar = new Win32.APPBARDATA
        {
            cbSize = (uint)Marshal.SizeOf<Win32.APPBARDATA>(),
            uEdge = (uint)edge,
            rc = monitorInfo.rcMonitor,
        };
        var autoHide = (nint)Win32.SHAppBarMessage(Win32.ABM_GETAUTOHIDEBAREX, ref appBar) == hwnd;

        return new TaskbarInfo(hwnd, isPrimary, edge, windowRect, monitorInfo.rcMonitor, monitorInfo.rcWork, autoHide, dpi);
    }

    private static TaskbarEdge? TryGetPrimaryEdge()
    {
        var appBar = new Win32.APPBARDATA { cbSize = (uint)Marshal.SizeOf<Win32.APPBARDATA>() };
        return Win32.SHAppBarMessage(Win32.ABM_GETTASKBARPOS, ref appBar) != 0 ? (TaskbarEdge)appBar.uEdge : null;
    }
}
