namespace DoubleTaskbar.Shell.Tests;

public class SubBarPlacerTests
{
    // Secondary taskbar observed on the development machine: 125% monitor right of the primary, clock at x=3708.
    private static readonly TaskbarInfo Secondary = new(
        0, IsPrimary: false, TaskbarEdge.Bottom, new PixelRect(1920, 1020, 3840, 1080),
        new PixelRect(1920, 0, 3840, 1080), new PixelRect(1920, 0, 3840, 1020), AutoHide: false, Dpi: 120);

    [Fact]
    public void FreeSpan_EndsAGapBeforeTheTray_AndStartsAGapAfterTheTaskButtons()
    {
        var span = SubBarPlacer.FreeSpan(Secondary, trayLeft: 3708, appsRight: 2935);

        // 6 dip at 125% = 8 px (rounded from 7.5).
        Assert.Equal((2943, 3700), span);
    }

    [Fact]
    public void FreeSpan_FallsBackToTheTrailingEnd_WithoutATray()
    {
        var span = SubBarPlacer.FreeSpan(Secondary, trayLeft: null, appsRight: null);

        // Show-desktop sliver 12 dip = 15 px, then the gap.
        Assert.Equal((1928, 3840 - 15 - 8), span);
    }

    [Theory]
    [InlineData(100)] // left of the taskbar: stale reading from another monitor
    [InlineData(5000)]
    public void FreeSpan_IgnoresATrayEdgeOutsideTheTaskbar(int trayLeft)
    {
        Assert.Equal(SubBarPlacer.FreeSpan(Secondary, null, null), SubBarPlacer.FreeSpan(Secondary, trayLeft, null));
    }

    [Fact]
    public void FreeSpan_IsNull_WhenTheTaskButtonsReachTheTray()
    {
        Assert.Null(SubBarPlacer.FreeSpan(Secondary, trayLeft: 3708, appsRight: 3699));
    }

    [Fact]
    public void FreeSpan_IsNull_OnAVerticalTaskbar()
    {
        var left = TaskbarInfoTests.Taskbar(TaskbarEdge.Left, new PixelRect(0, 0, 48, 1080));

        Assert.Null(SubBarPlacer.FreeSpan(left, null, null));
    }

    [Fact]
    public void Align_RightAlignsAndTakesTheTaskbarHeight()
    {
        var bounds = SubBarPlacer.Align(Secondary, (2943, 3700), 300);

        Assert.Equal(new PixelRect(3400, 1020, 3700, 1080), bounds);
    }

    [Fact]
    public void Align_ClampsToTheSpan()
    {
        Assert.Equal(new PixelRect(2943, 1020, 3700, 1080), SubBarPlacer.Align(Secondary, (2943, 3700), 5000));
    }

    [Fact]
    public void Align_FollowsAnAutoHideTaskbarOffScreen()
    {
        var hidden = Secondary with { WindowRect = new PixelRect(1920, 1078, 3840, 1138), AutoHide = true };

        Assert.Equal(new PixelRect(3400, 1078, 3700, 1138), SubBarPlacer.Align(hidden, (2943, 3700), 300));
    }
}
