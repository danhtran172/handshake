using DoubleTaskbar.Shell.Interop;

namespace DoubleTaskbar.Shell;

public static class DpiAwareness
{
    public static bool IsPerMonitorV2 =>
        Win32.AreDpiAwarenessContextsEqual(Win32.GetThreadDpiAwarenessContext(), Win32.DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);

    /// <summary>
    /// Without per-monitor v2 awareness Windows hands back scaled (virtualized) coordinates,
    /// and placement on a monitor whose scale differs from the primary's comes out wrong.
    /// </summary>
    public static void ThrowIfNotPerMonitorV2()
    {
        if (!IsPerMonitorV2)
        {
            throw new InvalidOperationException(
                "The calling thread is not per-monitor DPI aware (v2). Declare <dpiAwareness>PerMonitorV2</dpiAwareness> " +
                "in the app manifest, or call SetThreadDpiAwarenessContext before using the taskbar APIs.");
        }
    }
}
