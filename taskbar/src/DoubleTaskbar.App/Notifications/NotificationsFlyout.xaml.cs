using System.Windows;
using System.Windows.Controls;
using DoubleTaskbar.App.Flyouts;

namespace DoubleTaskbar.App.Notifications;

/// <summary>The notification center's list, opened from the bar's bell: open the sender, dismiss one, or clear all.</summary>
public partial class NotificationsFlyout : FlyoutWindow
{
    private readonly NotificationFeed _feed;

    public NotificationsFlyout(NotificationFeed feed, bool quiet)
    {
        InitializeComponent();
        _feed = feed;
        QuietText.Visibility = quiet ? Visibility.Visible : Visibility.Collapsed;
        ClearButton.Click += (_, _) => feed.Clear();
        SettingsButton.Click += (_, _) =>
        {
            NotificationFeed.OpenSettings();
            Close();
        };
        ShowItems(feed.Items);
        feed.Changed += ShowItems;
        Closed += (_, _) => feed.Changed -= ShowItems;
    }

    /// <summary>"vừa xong", "5 phút trước", "3 giờ trước", then the date.</summary>
    public static string Ago(DateTimeOffset time)
    {
        var age = DateTimeOffset.Now - time;
        return age.TotalMinutes < 1 ? "vừa xong"
            : age.TotalHours < 1 ? $"{(int)age.TotalMinutes} phút trước"
            : age.TotalDays < 1 ? $"{(int)age.TotalHours} giờ trước"
            : time.LocalDateTime.ToString("HH:mm dd/MM");
    }

    private void ShowItems(IReadOnlyList<NotificationItem> items)
    {
        var allowed = _feed.Access == "allowed";
        AccessPanel.Visibility = allowed ? Visibility.Collapsed : Visibility.Visible;
        EmptyText.Visibility = allowed && items.Count == 0 ? Visibility.Visible : Visibility.Collapsed;
        ClearButton.IsEnabled = items.Count > 0;
        List.ItemsSource = items.Select(item => new
        {
            Item = item,
            Header = string.IsNullOrEmpty(item.App) ? Ago(item.Time) : $"{item.App} · {Ago(item.Time)}",
            BodyVisibility = item.Body.Length == 0 ? Visibility.Collapsed : Visibility.Visible,
        }).ToList();
    }

    private void OnOpen(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: NotificationItem item })
        {
            NotificationFeed.OpenApp(item);
            _feed.Remove(item.Id);
            Close();
        }
    }

    private void OnDismiss(object sender, RoutedEventArgs e)
    {
        e.Handled = true;
        if (sender is Button { Tag: NotificationItem item })
        {
            _feed.Remove(item.Id);
        }
    }
}
