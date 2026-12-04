using DoubleTaskbar.Shell;

// Prints what TaskbarDetector sees and where FlyoutPlacer would put a flyout on each taskbar.
// Pass --watch to keep printing whenever TaskbarWatcher reports a change.

const double FlyoutWidthDip = 360;
const double FlyoutHeightDip = 420;

Print(TaskbarDetector.DetectAll());

if (args.Contains("--watch"))
{
    using var watcher = new TaskbarWatcher();
    watcher.Changed += taskbars =>
    {
        Console.WriteLine($"--- changed at {DateTime.Now:T}");
        Print(taskbars);
    };
    Console.WriteLine("Watching for taskbar changes; press Enter to stop.");
    Console.ReadLine();
}

static void Print(IReadOnlyList<TaskbarInfo> taskbars)
{
    foreach (var taskbar in taskbars)
    {
        var flyout = FlyoutPlacer.Place(taskbar, FlyoutWidthDip, FlyoutHeightDip);
        Console.WriteLine(
            $"{(taskbar.IsPrimary ? "primary" : "secondary")}: edge={taskbar.Edge} thickness={taskbar.Thickness}px " +
            $"dpi={taskbar.Dpi} autoHide={taskbar.AutoHide}");
        Console.WriteLine($"  window  {taskbar.WindowRect}");
        Console.WriteLine($"  monitor {taskbar.MonitorRect}");
        Console.WriteLine($"  work    {taskbar.WorkArea}");
        Console.WriteLine($"  flyout  {flyout}  ({FlyoutWidthDip}x{FlyoutHeightDip} dip)");
    }
}
