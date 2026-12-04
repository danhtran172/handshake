namespace DoubleTaskbar.Shell;

public enum DeviceKind
{
    Other,
    Laptop,
    Phone,
    Headphones,
    Earbuds,
    Keyboard,
    Mouse,
    Gamepad,
    Speaker,
    Pen,
}

/// <summary>
/// Battery of one wireless device (or this PC) for the battery hub. Earbuds may carry a level per bud and for the case
/// instead of (or besides) <see cref="Percent"/>; every level is 0..100 or null when unknown.
/// </summary>
/// <param name="Id">Stable key: the Bluetooth address, or the controller id.</param>
public sealed record DeviceBattery(
    string Id,
    string Name,
    DeviceKind Kind,
    int? Percent,
    bool Charging = false,
    int? Left = null,
    int? Right = null,
    int? Case = null,
    bool LeftCharging = false,
    bool RightCharging = false,
    bool CaseCharging = false)
{
    public bool HasBuds => Left is not null || Right is not null;

    /// <summary>The level that matters for the icon: the emptier bud for earbuds (the case does not count).</summary>
    public int? Lowest =>
        HasBuds ? new[] { Left, Right }.Where(level => level is not null).Min()
        : Percent;
}

public static class BatteryLevels
{
    /// <summary>Green from 50%, yellow from 20%, red below: the hub's three colors.</summary>
    public static BatteryColor ColorFor(int percent) =>
        percent >= 50 ? BatteryColor.Green
        : percent >= 20 ? BatteryColor.Yellow
        : BatteryColor.Red;

    /// <summary>
    /// Kind from what Windows knows: the container category of a BLE device ("Input.Keyboard"...), the class of device of
    /// a classic one, then the name.
    /// </summary>
    public static DeviceKind KindOf(string? name, IEnumerable<string>? categories, uint? classOfDevice)
    {
        foreach (var category in categories ?? [])
        {
            var kind = category.ToLowerInvariant() switch
            {
                var c when c.Contains("keyboard") => DeviceKind.Keyboard,
                var c when c.Contains("mouse") || c.Contains("pointing") => DeviceKind.Mouse,
                var c when c.Contains("gaming") || c.Contains("gamepad") || c.Contains("joystick") => DeviceKind.Gamepad,
                var c when c.Contains("pen") => DeviceKind.Pen,
                var c when c.Contains("headset") || c.Contains("headphone") || c.Contains("audio") => DeviceKind.Headphones,
                var c when c.Contains("phone") => DeviceKind.Phone,
                _ => DeviceKind.Other,
            };
            if (kind != DeviceKind.Other)
            {
                return Refine(kind, name);
            }
        }

        if (classOfDevice is { } cod)
        {
            var major = (cod >> 8) & 0x1F;
            var minor = (cod >> 2) & 0x3F;
            var kind = major switch
            {
                0x02 => DeviceKind.Phone,
                // Audio/video: 1 wearable headset, 2 hands-free, 6 headphones; 5 loudspeaker.
                0x04 when minor is 0x05 => DeviceKind.Speaker,
                0x04 => DeviceKind.Headphones,
                // Peripheral: bits 4..5 of the minor say keyboard/pointer, bits 0..3 the rest.
                0x05 when (minor & 0x30) == 0x10 => DeviceKind.Keyboard,
                0x05 when (minor & 0x30) == 0x20 => DeviceKind.Mouse,
                0x05 when (minor & 0x30) == 0x30 => DeviceKind.Keyboard,
                0x05 when (minor & 0x0F) is 0x01 or 0x02 => DeviceKind.Gamepad,
                0x05 when (minor & 0x0F) is 0x05 => DeviceKind.Pen,
                _ => DeviceKind.Other,
            };
            if (kind != DeviceKind.Other)
            {
                return Refine(kind, name);
            }
        }

        return Refine(DeviceKind.Other, name);
    }

    // Earbuds report as a headset; tell them apart by name.
    private static DeviceKind Refine(DeviceKind kind, string? name)
    {
        var n = (name ?? "").ToLowerInvariant();
        if (kind is DeviceKind.Headphones or DeviceKind.Other
            && (n.Contains("buds") || n.Contains("airpods") && !n.Contains("max") || n.Contains("earbud") || n.Contains("pods")
                || n.Contains("wf-") || n.Contains("tws") || n.Contains("freebuds")))
        {
            return DeviceKind.Earbuds;
        }

        if (kind != DeviceKind.Other)
        {
            return kind;
        }

        return n switch
        {
            _ when n.Contains("keyboard") || n.Contains("keychron") || n.Contains("akko") => DeviceKind.Keyboard,
            _ when n.Contains("mouse") || n.Contains("mx master") => DeviceKind.Mouse,
            _ when n.Contains("controller") || n.Contains("gamepad") || n.Contains("xbox") || n.Contains("dualsense") => DeviceKind.Gamepad,
            _ when n.Contains("headphone") || n.Contains("headset") || n.Contains("wh-") || n.Contains("airpods max") => DeviceKind.Headphones,
            _ when n.Contains("speaker") || n.Contains("jbl") => DeviceKind.Speaker,
            _ when n.Contains("pen") || n.Contains("stylus") => DeviceKind.Pen,
            _ => DeviceKind.Other,
        };
    }

    /// <summary>"Buds2 Hands-Free AG" → "Buds2": Windows names the profile node, not the device.</summary>
    public static string CleanName(string name)
    {
        foreach (var suffix in new[] { " Hands-Free AG", " Hands-Free", " Avrcp Transport", " Stereo", " AG Audio" })
        {
            if (name.EndsWith(suffix, StringComparison.OrdinalIgnoreCase))
            {
                return name[..^suffix.Length];
            }
        }

        return name;
    }
}
