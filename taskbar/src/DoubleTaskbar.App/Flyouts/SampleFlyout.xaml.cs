using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Flyouts;

public partial class SampleFlyout : FlyoutWindow
{
    public SampleFlyout(TaskbarInfo taskbar)
    {
        InitializeComponent();
        Details.Text =
            $"{(taskbar.IsPrimary ? "Primary" : "Secondary")} taskbar, {taskbar.Edge} edge, " +
            $"{taskbar.Dpi * 100 / 96}% scale{(taskbar.AutoHide ? ", auto-hide" : "")}.";
    }
}
