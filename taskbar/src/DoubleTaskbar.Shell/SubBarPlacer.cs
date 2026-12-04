namespace DoubleTaskbar.Shell;

/// <summary>
/// Places DoubleTaskbar's own bar inside a horizontal taskbar: in the free stretch between the task buttons and the
/// taskbar's tray (the clock and bell on a secondary taskbar), right-aligned against the tray like the primary's
/// notification area. Windows has no API to reserve taskbar space, so the bar sits on top of the taskbar and has to
/// keep out of the way of what Explorer draws there.
/// </summary>
public static class SubBarPlacer
{
    /// <summary>Gap kept to the tray and to the task buttons. A design choice, not a system metric.</summary>
    public const double GapDip = 6;

    /// <summary>Width of the "show desktop" sliver at the trailing end, used when the taskbar reports no tray.</summary>
    public const double ShowDesktopDip = 12;

    /// <param name="trayLeft">Left edge of the taskbar's leftmost tray button, in physical pixels; null when it shows none.</param>
    /// <param name="appsRight">Right edge of the task buttons in physical pixels; null when unknown.</param>
    /// <returns>The free horizontal span in physical pixels, or null on a vertical taskbar (Windows 11 has none).</returns>
    public static (int Left, int Right)? FreeSpan(TaskbarInfo taskbar, int? trayLeft, int? appsRight)
    {
        if (taskbar.Edge is TaskbarEdge.Left or TaskbarEdge.Right)
        {
            return null;
        }

        var band = taskbar.WindowRect;
        var gap = ToPixels(taskbar, GapDip);
        var right = (trayLeft is { } tray && tray > band.Left && tray <= band.Right ? tray : band.Right - ToPixels(taskbar, ShowDesktopDip)) - gap;
        var left = (appsRight is { } apps && apps >= band.Left && apps < right ? apps : band.Left) + gap;
        return right > left ? (left, right) : null;
    }

    /// <summary>
    /// The bar's bounds: right-aligned in <paramref name="span"/>, as tall as the taskbar window right now, so an
    /// auto-hide taskbar takes the bar with it when it slides away.
    /// </summary>
    public static PixelRect Align(TaskbarInfo taskbar, (int Left, int Right) span, int widthPx)
    {
        var width = Math.Clamp(widthPx, 0, span.Right - span.Left);
        return new PixelRect(span.Right - width, taskbar.WindowRect.Top, span.Right, taskbar.WindowRect.Bottom);
    }

    private static int ToPixels(TaskbarInfo taskbar, double dip) => (int)Math.Round(dip * taskbar.Scale);
}
