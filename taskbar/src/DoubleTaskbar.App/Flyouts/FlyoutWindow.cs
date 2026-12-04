using System.ComponentModel;
using System.Windows;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Flyouts;

/// <summary>
/// Base for taskbar flyouts: borderless, Windows 11 transient backdrop with rounded corners, placed by
/// <see cref="FlyoutPlacer"/> in physical pixels, and closed as soon as it loses activation or Esc is pressed.
/// Set <see cref="FrameworkElement.Width"/> and <see cref="FrameworkElement.Height"/> in DIPs; they are scaled
/// for the taskbar's monitor. Leave Height unset to fit the content.
/// </summary>
public class FlyoutWindow : Window
{
    private bool _isClosing;

    /// <summary>False for popups that only inform (toasts): shown without focus, so they never close on deactivation.</summary>
    protected bool ActivateOnShow { get; set; } = true;

    public FlyoutWindow()
    {
        WindowStyle = WindowStyle.None;
        ResizeMode = ResizeMode.NoResize;
        ShowInTaskbar = false;
        Topmost = true;
        // Layered windows (AllowsTransparency) get no system backdrop, so transparency comes from DWM instead.
        Background = Brushes.Transparent;
    }

    /// <param name="anchor">The element that opened the flyout, in physical pixels; null for the taskbar's tray end.</param>
    public void ShowAt(TaskbarInfo taskbar, PixelRect? anchor = null)
    {
        // Read before EnsureHandle, which gives the window a default size (and Height a value).
        var fitHeight = double.IsNaN(Height);
        var hwnd = new WindowInteropHelper(this).EnsureHandle();
        // Without a Height, size to the content (measured after EnsureHandle, which applies the theme resources).
        if (fitHeight && Content is UIElement content)
        {
            content.Measure(new Size(Width, double.PositiveInfinity));
            Height = Math.Ceiling(content.DesiredSize.Height);
        }

        FlyoutPlacer.Apply(hwnd, FlyoutPlacer.Place(taskbar, Width, Height, anchor));
        ShowActivated = ActivateOnShow;
        Show();
        if (!ActivateOnShow)
        {
            return;
        }

        // Only succeeds while this app may take the foreground (true when the user just clicked one of our windows).
        // Without activation there is no deactivation either, so the flyout would stay open until Esc or Close.
        Activate();
    }

    protected override void OnSourceInitialized(EventArgs e)
    {
        base.OnSourceInitialized(e);

        // Not PresentationSource.FromVisual: the visual isn't connected yet when EnsureHandle raises this.
        var source = HwndSource.FromHwnd(new WindowInteropHelper(this).Handle);
        source.CompositionTarget.BackgroundColor = Colors.Transparent;

        // Like the shell's own flyouts (Quick Settings, notification center), follow the Windows mode, not the apps' one.
        var darkMode = Theme.TaskbarDark;
        Foreground = darkMode ? Brushes.White : Brushes.Black;
        Theme.Apply(Resources, darkMode);
        if (!ActivateOnShow)
        {
            var exStyle = Native.GetWindowLongPtr(source.Handle, Native.GWL_EXSTYLE);
            Native.SetWindowLongPtr(source.Handle, Native.GWL_EXSTYLE, exStyle | Native.WS_EX_NOACTIVATE);
        }

        if (!WindowStyling.ApplyFlyoutStyle(source.Handle, darkMode))
        {
            Background = darkMode ? new SolidColorBrush(Color.FromRgb(0x2C, 0x2C, 0x2C)) : Brushes.White;
        }
    }

    protected override void OnDeactivated(EventArgs e)
    {
        base.OnDeactivated(e);
        // Deactivation also fires while closing; Close() from inside a closing window throws.
        Dispatcher.InvokeAsync(() =>
        {
            if (!_isClosing)
            {
                Close();
            }
        });
    }

    protected override void OnClosing(CancelEventArgs e)
    {
        _isClosing = true;
        base.OnClosing(e);
    }

    protected override void OnKeyDown(KeyEventArgs e)
    {
        base.OnKeyDown(e);
        if (e.Key == Key.Escape)
        {
            Close();
        }
    }
}
