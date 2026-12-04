using DoubleTaskbar.Shell.Interop;

namespace DoubleTaskbar.Shell;

public static unsafe class WindowStyling
{
    /// <summary>
    /// Gives a borderless top-level window the Windows 11 flyout look: transient (acrylic) system backdrop,
    /// rounded corners, light or dark tint, and no Alt+Tab entry. Call once the HWND exists, before showing it.
    /// </summary>
    /// <returns>
    /// False when the system backdrop is unsupported (before Windows 11 22H2); draw an opaque background instead.
    /// </returns>
    public static bool ApplyFlyoutStyle(nint hwnd, bool darkMode)
    {
        var exStyle = Win32.GetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE);
        Win32.SetWindowLongPtr(hwnd, Win32.GWL_EXSTYLE, (exStyle | (nint)Win32.WS_EX_TOOLWINDOW) & ~(nint)Win32.WS_EX_APPWINDOW);

        // The backdrop only shows where DWM draws the frame, so extend the frame over the whole client area.
        Win32.DwmExtendFrameIntoClientArea(hwnd, new Win32.MARGINS(-1, -1, -1, -1));

        SetAttribute(hwnd, Win32.DWMWA_USE_IMMERSIVE_DARK_MODE, darkMode ? 1 : 0);
        SetAttribute(hwnd, Win32.DWMWA_WINDOW_CORNER_PREFERENCE, Win32.DWMWCP_ROUND);
        return SetAttribute(hwnd, Win32.DWMWA_SYSTEMBACKDROP_TYPE, Win32.DWMSBT_TRANSIENTWINDOW);
    }

    private static bool SetAttribute(nint hwnd, int attribute, int value) =>
        Win32.DwmSetWindowAttribute(hwnd, attribute, &value, sizeof(int)) >= 0;
}
