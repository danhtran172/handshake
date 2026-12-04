using System.Windows;
using System.Windows.Media;
using Microsoft.Win32;

namespace DoubleTaskbar.App;

/// <summary>Windows 11 fill colors as DynamicResources (see App.xaml), for the dark or the light theme.</summary>
public static class Theme
{
    private const string PersonalizeKey = @"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

    /// <summary>Theme of the taskbar and Start ("Windows mode"), which can differ from the apps' one.</summary>
    public static bool TaskbarDark => ReadFlag("SystemUsesLightTheme") is not 1;

    public static void Apply(ResourceDictionary resources, bool dark)
    {
        resources["Hover"] = Brush(dark ? 0x15FFFFFFu : 0x0C000000u);
        resources["Pressed"] = Brush(dark ? 0x0BFFFFFFu : 0x06000000u);
        resources["Card"] = Brush(dark ? 0x0FFFFFFFu : 0xA0FFFFFFu);
        resources["Stroke"] = Brush(dark ? 0x1CFFFFFFu : 0x14000000u);
        resources["Secondary"] = Brush(dark ? 0xC5FFFFFFu : 0x9E000000u);
        resources["Track"] = Brush(dark ? 0x40FFFFFFu : 0x30000000u);
        resources["ThumbOuter"] = Brush(dark ? 0xFF454545u : 0xFFFFFFFFu);
        resources["Accent"] = Brush(dark ? 0xFF60CDFFu : 0xFF005FB8u);
        resources["AccentText"] = Brush(dark ? 0xFF000000u : 0xFFFFFFFFu);
        resources["Critical"] = Brush(dark ? 0xFFFF99A4u : 0xFFC42B1Cu);
        resources["Caution"] = Brush(dark ? 0xFFFCE100u : 0xFF9D5D00u);
        resources["Success"] = Brush(dark ? 0xFF6CCB5Fu : 0xFF0F7B0Fu);
    }

    private static SolidColorBrush Brush(uint argb)
    {
        var brush = new SolidColorBrush(Color.FromArgb((byte)(argb >> 24), (byte)(argb >> 16), (byte)(argb >> 8), (byte)argb));
        brush.Freeze();
        return brush;
    }

    private static object? ReadFlag(string name)
    {
        using var key = Registry.CurrentUser.OpenSubKey(PersonalizeKey);
        return key?.GetValue(name);
    }
}
