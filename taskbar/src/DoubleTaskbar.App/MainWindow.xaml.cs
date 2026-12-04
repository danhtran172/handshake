using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using DoubleTaskbar.App.Flyouts;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App;

/// <summary>Stand-in host until DoubleTaskbar has its own bar: one button per detected taskbar.</summary>
public partial class MainWindow : Window
{
    private static readonly TimeSpan ReopenGuard = TimeSpan.FromMilliseconds(300);

    private readonly TaskbarWatcher _watcher = new();
    private IReadOnlyList<TaskbarInfo> _taskbars = [];
    private SampleFlyout? _flyout;
    private (nint Taskbar, DateTime At) _lastClosed;

    public MainWindow()
    {
        InitializeComponent();
        _watcher.Changed += taskbars => Dispatcher.InvokeAsync(() => ShowTaskbars(taskbars));
        ShowTaskbars(TaskbarDetector.DetectAll());
        // Wait until the main window has finished activating, or that activation steals focus and closes the flyout.
        ContentRendered += (_, _) => Dispatcher.InvokeAsync(OpenFromCommandLine, DispatcherPriority.ApplicationIdle);
    }

    protected override void OnClosed(EventArgs e)
    {
        _watcher.Dispose();
        base.OnClosed(e);
    }

    private void ShowTaskbars(IReadOnlyList<TaskbarInfo> taskbars)
    {
        // An open flyout was placed against the old layout.
        _flyout?.Close();

        _taskbars = taskbars;
        TaskbarList.Children.Clear();
        foreach (var taskbar in taskbars)
        {
            var button = new Button
            {
                Content = $"{(taskbar.IsPrimary ? "Primary" : "Secondary")} taskbar ({taskbar.Edge}, {taskbar.Dpi * 100 / 96}%)",
                Margin = new Thickness(0, 0, 0, 6),
                Padding = new Thickness(8, 4, 8, 4),
            };
            button.Click += (_, _) => OpenFlyout(taskbar);
            TaskbarList.Children.Add(button);
        }
    }

    private void OpenFlyout(TaskbarInfo taskbar)
    {
        // Pressing the button deactivates, and so closes, the open flyout before Click arrives. Without this
        // guard a second click on the same button would reopen it instead of toggling it off.
        if (_lastClosed.Taskbar == taskbar.Handle && DateTime.UtcNow - _lastClosed.At < ReopenGuard)
        {
            return;
        }

        var flyout = new SampleFlyout(taskbar);
        flyout.Closed += (_, _) =>
        {
            _lastClosed = (taskbar.Handle, DateTime.UtcNow);
            if (_flyout == flyout)
            {
                _flyout = null;
            }
        };
        _flyout = flyout;
        flyout.ShowAt(taskbar);
    }

    // `--open <index>` opens a flyout at startup, for scripted checks.
    private void OpenFromCommandLine()
    {
        var args = Environment.GetCommandLineArgs();
        var at = Array.IndexOf(args, "--open");
        if (at >= 0 && at + 1 < args.Length && int.TryParse(args[at + 1], out var index) && index < _taskbars.Count)
        {
            OpenFlyout(_taskbars[index]);
        }
    }
}
