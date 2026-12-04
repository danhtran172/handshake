namespace DoubleTaskbar.Shell.Tests;

public class TaskbarInfoTests
{
    private static readonly PixelRect Monitor = new(0, 0, 1920, 1080);

    [Theory]
    [InlineData(0, 1032, 1920, 1080, TaskbarEdge.Bottom)]
    [InlineData(0, 0, 1920, 48, TaskbarEdge.Top)]
    [InlineData(0, 0, 48, 1080, TaskbarEdge.Left)]
    [InlineData(1872, 0, 1920, 1080, TaskbarEdge.Right)]
    [InlineData(0, 1078, 1920, 1126, TaskbarEdge.Bottom)] // auto-hidden: pushed off the bottom edge
    public void InferEdge_FindsDockedSide(int left, int top, int right, int bottom, TaskbarEdge expected)
    {
        Assert.Equal(expected, TaskbarDetector.InferEdge(new PixelRect(left, top, right, bottom), Monitor));
    }

    [Fact]
    public void InferEdge_WorksOnMonitorAwayFromOrigin()
    {
        // Secondary taskbar observed on the development machine (125% monitor to the right of the primary).
        var window = new PixelRect(1920, 1020, 3840, 1080);
        var monitor = new PixelRect(1920, 0, 3840, 1080);

        Assert.Equal(TaskbarEdge.Bottom, TaskbarDetector.InferEdge(window, monitor));
    }

    [Fact]
    public void ShownBand_IsWindowRect_WhenNotAutoHide()
    {
        var taskbar = Taskbar(TaskbarEdge.Bottom, new PixelRect(0, 1032, 1920, 1080), autoHide: false);

        Assert.Equal(taskbar.WindowRect, taskbar.ShownBand);
        Assert.Equal(48, taskbar.Thickness);
    }

    [Theory]
    [InlineData(TaskbarEdge.Bottom, 0, 1078, 1920, 1126, 0, 1032, 1920, 1080)]
    [InlineData(TaskbarEdge.Top, 0, -46, 1920, 2, 0, 0, 1920, 48)]
    [InlineData(TaskbarEdge.Left, -46, 0, 2, 1080, 0, 0, 48, 1080)]
    [InlineData(TaskbarEdge.Right, 1918, 0, 1966, 1080, 1872, 0, 1920, 1080)]
    public void ShownBand_ReconstructsHiddenAutoHideTaskbar(
        TaskbarEdge edge, int wl, int wt, int wr, int wb, int bl, int bt, int br, int bb)
    {
        var taskbar = Taskbar(edge, new PixelRect(wl, wt, wr, wb), autoHide: true);

        Assert.Equal(new PixelRect(bl, bt, br, bb), taskbar.ShownBand);
    }

    internal static TaskbarInfo Taskbar(TaskbarEdge edge, PixelRect window, bool autoHide = false, uint dpi = 96) =>
        new(0, IsPrimary: true, edge, window, Monitor, Monitor, autoHide, dpi);
}
