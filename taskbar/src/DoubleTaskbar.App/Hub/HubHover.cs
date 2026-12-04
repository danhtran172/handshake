using System.Windows.Threading;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Hub;

/// <summary>
/// Opens the battery hub while the pointer rests on a battery cell (the one on a secondary taskbar, or the battery
/// icon in the tray) and closes it once the pointer has left both the cell and the popup. A click opens it as a normal
/// flyout instead, which stays until the user clicks elsewhere. One popup at a time. Use on the UI thread.
/// </summary>
public sealed class HubHover
{
    private static readonly TimeSpan ShowDelay = TimeSpan.FromMilliseconds(250);
    private static readonly TimeSpan HideDelay = TimeSpan.FromMilliseconds(350);

    private readonly BatteryHub _hub;
    private readonly DispatcherTimer _show;
    private readonly DispatcherTimer _hide;
    private Func<(TaskbarInfo Taskbar, PixelRect Anchor)?>? _target;
    private HubPopup? _popup;
    private bool _pinned;
    private DateTime _pinnedClosedAt;

    public HubHover(BatteryHub hub)
    {
        _hub = hub;
        _show = new DispatcherTimer(ShowDelay, DispatcherPriority.Normal, (_, _) => ShowNow(), Dispatcher.CurrentDispatcher) { IsEnabled = false };
        _hide = new DispatcherTimer(HideDelay, DispatcherPriority.Normal, (_, _) => HideNow(), Dispatcher.CurrentDispatcher) { IsEnabled = false };
    }

    /// <summary>The pointer reached a cell. <paramref name="target"/> says where it is, read when the popup opens.</summary>
    public void Enter(Func<(TaskbarInfo Taskbar, PixelRect Anchor)?> target)
    {
        _hide.Stop();
        if (_popup is not null)
        {
            return;
        }

        _target = target;
        _hub.RefreshSoon();
        _show.Stop();
        _show.Start();
    }

    public void Leave()
    {
        _show.Stop();
        if (_popup is not null && !_pinned)
        {
            _hide.Stop();
            _hide.Start();
        }
    }

    /// <summary>Click on a cell: open as a flyout that takes focus, or close it when it already is one.</summary>
    public void Toggle(Func<(TaskbarInfo Taskbar, PixelRect Anchor)?> target)
    {
        _show.Stop();
        _hide.Stop();
        // Pressing the cell deactivates, and so closes, an open flyout before the click arrives: that click closes it.
        var wasPinned = (_pinned && _popup is not null) || DateTime.UtcNow - _pinnedClosedAt < TimeSpan.FromMilliseconds(300);
        Close();
        if (!wasPinned && target() is { } where)
        {
            Open(where, pinned: true);
        }
    }

    public void Close()
    {
        _popup?.Close();
        _popup = null;
    }

    private void ShowNow()
    {
        _show.Stop();
        if (_popup is null && _target?.Invoke() is { } where)
        {
            Open(where, pinned: false);
        }
    }

    private void HideNow()
    {
        _hide.Stop();
        if (_popup is { IsMouseOver: false } && !_pinned)
        {
            Close();
        }
    }

    private void Open((TaskbarInfo Taskbar, PixelRect Anchor) where, bool pinned)
    {
        var popup = new HubPopup(_hub, pinned);
        popup.MouseEnter += (_, _) => _hide.Stop();
        popup.MouseLeave += (_, _) => Leave();
        popup.Closed += (_, _) =>
        {
            if (pinned)
            {
                _pinnedClosedAt = DateTime.UtcNow;
            }

            if (_popup == popup)
            {
                _popup = null;
            }
        };
        _popup = popup;
        _pinned = pinned;
        popup.Open(where.Taskbar, where.Anchor);
    }
}
