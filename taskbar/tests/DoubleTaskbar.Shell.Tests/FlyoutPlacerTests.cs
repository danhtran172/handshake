using DoubleTaskbar.Shell.Interop;
using static DoubleTaskbar.Shell.Tests.TaskbarInfoTests;

namespace DoubleTaskbar.Shell.Tests;

public class FlyoutPlacerTests
{
    [Fact]
    public void Bottom_AnchorsAboveTaskbarWithMargin_CenteredOnAnchor()
    {
        var taskbar = Taskbar(TaskbarEdge.Bottom, new PixelRect(0, 1032, 1920, 1080));
        var button = new PixelRect(900, 1036, 940, 1076);

        var request = FlyoutPlacer.BuildRequest(taskbar, 360, 420, button, marginDip: 12);

        Assert.Equal(new Win32.POINT(920, 1032 - 12), request.Point);
        Assert.Equal(new Win32.SIZE(360, 420), request.Size);
        Assert.Equal(Win32.TPM_CENTERALIGN | Win32.TPM_BOTTOMALIGN | Win32.TPM_VERTICAL | Win32.TPM_WORKAREA, request.Flags);
        Assert.Equal(taskbar.WindowRect.Inflate(12), request.Exclude);
    }

    [Fact]
    public void ScalesSizeAndMarginWithTaskbarMonitorDpi()
    {
        var taskbar = Taskbar(TaskbarEdge.Bottom, new PixelRect(0, 1020, 1920, 1080), dpi: 120);

        var request = FlyoutPlacer.BuildRequest(taskbar, 360, 420, anchor: null, marginDip: 12);

        Assert.Equal(new Win32.SIZE(450, 525), request.Size);
        Assert.Equal(1020 - 15, request.Point.Y);
    }

    [Fact]
    public void NoAnchor_GoesToTrailingEndOfTaskbar()
    {
        var taskbar = Taskbar(TaskbarEdge.Bottom, new PixelRect(0, 1032, 1920, 1080));

        var request = FlyoutPlacer.BuildRequest(taskbar, 360, 420, anchor: null, marginDip: 12);

        // Flyout's right edge lands one margin in from the taskbar's right end.
        Assert.Equal(1920 - 12 - 180, request.Point.X);
    }

    [Fact]
    public void Left_AnchorsRightOfTaskbar()
    {
        var taskbar = Taskbar(TaskbarEdge.Left, new PixelRect(0, 0, 48, 1080));
        var button = new PixelRect(4, 500, 44, 540);

        var request = FlyoutPlacer.BuildRequest(taskbar, 360, 420, button, marginDip: 12);

        Assert.Equal(new Win32.POINT(48 + 12, 520), request.Point);
        Assert.Equal(Win32.TPM_LEFTALIGN | Win32.TPM_VCENTERALIGN | Win32.TPM_WORKAREA, request.Flags);
    }

    [Fact]
    public void AutoHide_ExcludesShownBandNotHiddenWindow()
    {
        var taskbar = Taskbar(TaskbarEdge.Bottom, new PixelRect(0, 1078, 1920, 1126), autoHide: true);

        var request = FlyoutPlacer.BuildRequest(taskbar, 360, 420, anchor: null, marginDip: 12);

        Assert.Equal(new PixelRect(0, 1032, 1920, 1080).Inflate(12), request.Exclude);
        Assert.Equal(1032 - 12, request.Point.Y);
    }
}
