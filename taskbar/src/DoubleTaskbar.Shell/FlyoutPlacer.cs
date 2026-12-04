using System.ComponentModel;
using System.Runtime.InteropServices;
using DoubleTaskbar.Shell.Interop;

namespace DoubleTaskbar.Shell;

/// <summary>
/// Places a flyout against a taskbar, aligned to whatever opened it, sized for that taskbar's monitor.
/// The flipping and clamping to the work area are done by <c>CalculatePopupWindowPosition</c>.
/// </summary>
public static class FlyoutPlacer
{
    /// <summary>Gap between the flyout and the taskbar and screen edges. A design choice, not a system metric.</summary>
    public const double DefaultMarginDip = 12;

    /// <param name="anchor">
    /// The element that opened the flyout, in physical pixels. When null, the flyout goes to the
    /// trailing end of the taskbar (where the notification area is), like the system flyouts.
    /// </param>
    /// <returns>The flyout's bounds in physical pixels.</returns>
    public static PixelRect Place(
        TaskbarInfo taskbar, double widthDip, double heightDip, PixelRect? anchor = null, double marginDip = DefaultMarginDip)
    {
        var request = BuildRequest(taskbar, widthDip, heightDip, anchor, marginDip);
        return Win32.CalculatePopupWindowPosition(request.Point, request.Size, request.Flags, request.Exclude, out var bounds)
            ? bounds
            : throw new Win32Exception(Marshal.GetLastPInvokeError());
    }

    /// <summary>Moves a window to <paramref name="bounds"/> as a topmost window without activating it.</summary>
    /// <remarks>
    /// Moving onto a monitor with a different scale sends WM_DPICHANGED, and UI frameworks answer it by
    /// resizing to the rectangle Windows suggests, which rescales a pixel size that was already right.
    /// (WPF moving 96 to 120 DPI: 450x525 became 563x656.) Once the window is on the target monitor a second
    /// move sticks, so this applies again when the first one did not.
    /// </remarks>
    public static void Apply(nint hwnd, PixelRect bounds)
    {
        for (var attempt = 0; attempt < 2; attempt++)
        {
            if (!Win32.SetWindowPos(hwnd, Win32.HWND_TOPMOST, bounds.Left, bounds.Top, bounds.Width, bounds.Height, Win32.SWP_NOACTIVATE))
            {
                throw new Win32Exception(Marshal.GetLastPInvokeError());
            }

            if (Win32.GetWindowRect(hwnd, out var actual) && actual == bounds)
            {
                return;
            }
        }
    }

    internal readonly record struct PopupRequest(Win32.POINT Point, Win32.SIZE Size, uint Flags, PixelRect Exclude);

    internal static PopupRequest BuildRequest(TaskbarInfo taskbar, double widthDip, double heightDip, PixelRect? anchor, double marginDip)
    {
        var size = new Win32.SIZE(ToPixels(widthDip), ToPixels(heightDip));
        var margin = ToPixels(marginDip);

        // Excluding the shown band (not the live window rect) keeps the flyout clear of an auto-hide
        // taskbar even while it is hidden; the work area does not reserve space for one.
        var exclude = taskbar.ShownBand.Inflate(margin);
        var alongX = anchor?.CenterX ?? taskbar.ShownBand.Right - margin - size.Cx / 2;
        var alongY = anchor?.CenterY ?? taskbar.ShownBand.Bottom - margin - size.Cy / 2;

        var (point, alignment) = taskbar.Edge switch
        {
            TaskbarEdge.Bottom => (new Win32.POINT(alongX, exclude.Top), Win32.TPM_CENTERALIGN | Win32.TPM_BOTTOMALIGN | Win32.TPM_VERTICAL),
            TaskbarEdge.Top => (new Win32.POINT(alongX, exclude.Bottom), Win32.TPM_CENTERALIGN | Win32.TPM_TOPALIGN | Win32.TPM_VERTICAL),
            TaskbarEdge.Left => (new Win32.POINT(exclude.Right, alongY), Win32.TPM_LEFTALIGN | Win32.TPM_VCENTERALIGN),
            _ => (new Win32.POINT(exclude.Left, alongY), Win32.TPM_RIGHTALIGN | Win32.TPM_VCENTERALIGN),
        };

        return new PopupRequest(point, size, alignment | Win32.TPM_WORKAREA, exclude);

        int ToPixels(double dip) => (int)Math.Round(dip * taskbar.Scale);
    }
}
