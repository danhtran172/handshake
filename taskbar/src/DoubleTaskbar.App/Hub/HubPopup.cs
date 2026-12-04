using System.Windows;
using System.Windows.Controls;
using System.Windows.Controls.Primitives;
using System.Windows.Interop;
using System.Windows.Media;
using DoubleTaskbar.App.Flyouts;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Hub;

/// <summary>
/// The battery hub: one row per device (this PC first), the level in green, yellow or red, and earbuds with a level per
/// bud and for the case. Shown without focus while hovering the battery cell, or as a normal flyout when clicked.
/// Follows <see cref="BatteryHub.Changed"/> while open.
/// </summary>
public sealed class HubPopup : FlyoutWindow
{
    private readonly BatteryHub _hub;
    private readonly StackPanel _rows = new();
    private TaskbarInfo? _taskbar;
    private PixelRect? _anchor;

    public HubPopup(BatteryHub hub, bool pinned)
    {
        _hub = hub;
        ActivateOnShow = pinned;
        Width = 320;
        FontFamily = new FontFamily("Segoe UI Variable Text, Segoe UI");
        FontSize = 13;

        var title = new TextBlock { Text = "Pin thiết bị", FontSize = 14, FontWeight = FontWeights.SemiBold, Margin = new Thickness(2, 0, 0, 10) };
        Content = new Border
        {
            Padding = new Thickness(14, 12, 14, 8),
            Child = new StackPanel { Children = { title, _rows } },
        };

        hub.Changed += Render;
        Closed += (_, _) => hub.Changed -= Render;
        Render();
    }

    public void Open(TaskbarInfo taskbar, PixelRect anchor)
    {
        _taskbar = taskbar;
        _anchor = anchor;
        ShowAt(taskbar, anchor);
    }

    private void Render()
    {
        _rows.Children.Clear();
        var devices = _hub.Devices;
        if (!devices.Any(device => device.Kind != DeviceKind.Laptop))
        {
            var empty = new TextBlock
            {
                Text = "Chưa có thiết bị không dây nào đang kết nối và báo pin cho Windows.",
                TextWrapping = TextWrapping.Wrap,
                Margin = new Thickness(2, devices.Count > 0 ? 4 : 0, 2, 8),
            };
            empty.SetResourceReference(TextBlock.ForegroundProperty, "Secondary");
            foreach (var device in devices)
            {
                _rows.Children.Add(Row(device));
            }

            _rows.Children.Add(empty);
        }
        else
        {
            foreach (var device in devices)
            {
                _rows.Children.Add(Row(device));
            }
        }

        Refit();
    }

    // The list can grow or shrink while open: fit the height again and stay against the taskbar.
    private void Refit()
    {
        if (!IsVisible || _taskbar is null || Content is not UIElement content)
        {
            return;
        }

        content.Measure(new Size(Width, double.PositiveInfinity));
        var height = Math.Ceiling(content.DesiredSize.Height);
        if (Math.Abs(height - Height) < 1)
        {
            return;
        }

        Height = height;
        FlyoutPlacer.Apply(new WindowInteropHelper(this).Handle, FlyoutPlacer.Place(_taskbar, Width, Height, _anchor));
    }

    private static UIElement Row(DeviceBattery device)
    {
        var grid = new Grid { Margin = new Thickness(0, 0, 0, 10) };
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(30) });
        grid.ColumnDefinitions.Add(new ColumnDefinition { Width = new GridLength(1, GridUnitType.Star) });

        var glyph = new TextBlock { Text = GlyphFor(device.Kind), FontSize = 18, VerticalAlignment = VerticalAlignment.Top, Margin = new Thickness(0, 2, 0, 0) };
        glyph.SetResourceReference(TextBlock.StyleProperty, "GlyphText");
        glyph.VerticalAlignment = VerticalAlignment.Top;
        grid.Children.Add(glyph);

        var body = new StackPanel();
        Grid.SetColumn(body, 1);
        grid.Children.Add(body);

        var head = new DockPanel { LastChildFill = true };
        body.Children.Add(head);
        if (!device.HasBuds)
        {
            var percent = Percent(device.Percent, device.Charging, 13);
            DockPanel.SetDock(percent, Dock.Right);
            head.Children.Add(percent);
        }

        head.Children.Add(new TextBlock { Text = device.Name, TextTrimming = TextTrimming.CharacterEllipsis, Margin = new Thickness(0, 0, 8, 0) });

        if (device.HasBuds)
        {
            // Left, right, case side by side, each with its own bar.
            var parts = new UniformGrid { Columns = device.Case is null ? 2 : 3, Margin = new Thickness(0, 5, 0, 0) };
            parts.Children.Add(Part("Trái", device.Left, device.LeftCharging));
            parts.Children.Add(Part("Phải", device.Right, device.RightCharging));
            if (device.Case is not null)
            {
                parts.Children.Add(Part("Hộp", device.Case, device.CaseCharging));
            }

            body.Children.Add(parts);
        }
        else
        {
            body.Children.Add(Meter(device.Percent, new Thickness(0, 5, 0, 0)));
        }

        return grid;
    }

    private static UIElement Part(string label, int? level, bool charging)
    {
        var panel = new StackPanel { Margin = new Thickness(0, 0, 10, 0) };
        var line = new DockPanel();
        var percent = Percent(level, charging, 12);
        DockPanel.SetDock(percent, Dock.Right);
        line.Children.Add(percent);
        var name = new TextBlock { Text = label, FontSize = 12 };
        name.SetResourceReference(TextBlock.ForegroundProperty, "Secondary");
        line.Children.Add(name);
        panel.Children.Add(line);
        panel.Children.Add(Meter(level, new Thickness(0, 3, 0, 0)));
        return panel;
    }

    private static FrameworkElement Percent(int? level, bool charging, double size)
    {
        var panel = new StackPanel { Orientation = Orientation.Horizontal };
        if (charging)
        {
            var bolt = new TextBlock { Text = "", FontSize = size - 2, Margin = new Thickness(0, 0, 3, 0) };
            bolt.SetResourceReference(TextBlock.StyleProperty, "GlyphText");
            bolt.SetResourceReference(TextBlock.ForegroundProperty, ColorKey(level));
            panel.Children.Add(bolt);
        }

        var text = new TextBlock { Text = level is { } l ? $"{l}%" : "–", FontSize = size, FontWeight = FontWeights.SemiBold };
        text.SetResourceReference(TextBlock.ForegroundProperty, ColorKey(level));
        panel.Children.Add(text);
        return panel;
    }

    private static ProgressBar Meter(int? level, Thickness margin)
    {
        var meter = new ProgressBar { Value = level ?? 0, Margin = margin };
        meter.SetResourceReference(StyleProperty, "Meter");
        meter.SetResourceReference(ForegroundProperty, ColorKey(level));
        return meter;
    }

    /// <summary>Theme resource for a level: Success, Caution or Critical; Secondary when unknown.</summary>
    public static string ColorKey(int? level) => level is not { } l ? "Secondary" : BatteryLevels.ColorFor(l) switch
    {
        BatteryColor.Red => "Critical",
        BatteryColor.Yellow => "Caution",
        _ => "Success",
    };

    private static string GlyphFor(DeviceKind kind) => kind switch
    {
        DeviceKind.Laptop => "",
        DeviceKind.Phone => "",
        DeviceKind.Headphones or DeviceKind.Earbuds => "",
        DeviceKind.Keyboard => "",
        DeviceKind.Mouse => "",
        DeviceKind.Gamepad => "",
        DeviceKind.Speaker => "",
        DeviceKind.Pen => "",
        _ => "",
    };
}
