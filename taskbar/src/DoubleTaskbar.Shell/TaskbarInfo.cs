namespace DoubleTaskbar.Shell;

/// <summary>Screen edge a taskbar is docked to. Values match the Win32 <c>ABE_*</c> constants.</summary>
public enum TaskbarEdge
{
    Left = 0,
    Top = 1,
    Right = 2,
    Bottom = 3,
}

/// <summary>A snapshot of one Windows taskbar. All rectangles are physical pixels.</summary>
/// <param name="Handle">The <c>Shell_TrayWnd</c> or <c>Shell_SecondaryTrayWnd</c> window.</param>
/// <param name="WindowRect">Where the taskbar window is right now; off-screen while an auto-hide taskbar is hidden.</param>
/// <param name="WorkArea">The monitor's work area; does not exclude an auto-hide taskbar.</param>
/// <param name="Dpi">Effective DPI of the taskbar's monitor (96 = 100%).</param>
public sealed record TaskbarInfo(
    nint Handle,
    bool IsPrimary,
    TaskbarEdge Edge,
    PixelRect WindowRect,
    PixelRect MonitorRect,
    PixelRect WorkArea,
    bool AutoHide,
    uint Dpi)
{
    public double Scale => Dpi / 96.0;

    /// <summary>Size across the docked edge. An auto-hide taskbar is moved, not resized, so this holds while hidden.</summary>
    public int Thickness => Edge is TaskbarEdge.Top or TaskbarEdge.Bottom ? WindowRect.Height : WindowRect.Width;

    /// <summary>The area the taskbar covers when shown, even if it is currently auto-hidden.</summary>
    public PixelRect ShownBand => !AutoHide ? WindowRect : Edge switch
    {
        TaskbarEdge.Left => MonitorRect with { Right = MonitorRect.Left + Thickness },
        TaskbarEdge.Top => MonitorRect with { Bottom = MonitorRect.Top + Thickness },
        TaskbarEdge.Right => MonitorRect with { Left = MonitorRect.Right - Thickness },
        _ => MonitorRect with { Top = MonitorRect.Bottom - Thickness },
    };
}
