using System.Windows;
using System.Windows.Threading;
using DoubleTaskbar.App.Flyouts;

namespace DoubleTaskbar.App.Notifications;

/// <summary>
/// A copy of a new toast shown above a secondary taskbar: Windows only shows toasts on the primary monitor, out of
/// sight while working on another one. Never takes focus; closes itself unless the pointer rests on it.
/// </summary>
public partial class ToastWindow : FlyoutWindow
{
    private static readonly TimeSpan ShownFor = TimeSpan.FromSeconds(7);

    private readonly DispatcherTimer _timer;

    public ToastWindow(NotificationItem item, NotificationFeed feed)
    {
        InitializeComponent();
        ActivateOnShow = false;
        Logo.Source = item.Logo;
        Logo.Visibility = item.Logo is null ? Visibility.Collapsed : Visibility.Visible;
        AppText.Text = string.IsNullOrEmpty(item.App) ? "Thông báo" : item.App;
        TitleText.Text = item.Title;
        BodyText.Text = item.Body;
        BodyText.Visibility = item.Body.Length == 0 ? Visibility.Collapsed : Visibility.Visible;

        _timer = new DispatcherTimer(ShownFor, DispatcherPriority.Normal, (_, _) => Close(), Dispatcher);
        MouseEnter += (_, _) => _timer.Stop();
        MouseLeave += (_, _) => _timer.Start();
        Closed += (_, _) => _timer.Stop();
        CloseButton.Click += (_, e) =>
        {
            e.Handled = true;
            Close();
        };
        Body.Click += (_, _) =>
        {
            NotificationFeed.OpenApp(item);
            feed.Remove(item.Id);
            Close();
        };
    }
}
