namespace DoubleTaskbar.Shell;

/// <summary>
/// Decides when to warn about a wireless device running low: once when a level drops below <see cref="Threshold"/>
/// (each bud of earbuds on its own; the case and this PC do not count, Windows warns about the PC itself), and again
/// only after it has been charged back to <see cref="Rearm"/> or put on charge. Not thread-safe.
/// </summary>
public sealed class LowBatteryWatch
{
    public const int Threshold = 20;
    public const int Rearm = 25;

    // Parts already warned about: "id", "id:left", "id:right".
    private readonly HashSet<string> _warned = [];

    public readonly record struct Alert(string Device, string? Part, int Level);

    /// <summary>The new warnings for <paramref name="devices"/>, the current list.</summary>
    public List<Alert> Check(IEnumerable<DeviceBattery> devices)
    {
        var alerts = new List<Alert>();
        foreach (var device in devices.Where(device => device.Kind != DeviceKind.Laptop))
        {
            if (device.HasBuds)
            {
                Consider(device.Id + ":left", device.Name, "tai trái", device.Left, device.LeftCharging, alerts);
                Consider(device.Id + ":right", device.Name, "tai phải", device.Right, device.RightCharging, alerts);
            }
            else
            {
                Consider(device.Id, device.Name, null, device.Percent, device.Charging, alerts);
            }
        }

        return alerts;
    }

    private void Consider(string key, string name, string? part, int? level, bool charging, List<Alert> alerts)
    {
        if (level is not { } l)
        {
            return; // unknown (a bud in its case): keep whatever was decided before
        }

        if (charging || l >= Rearm)
        {
            _warned.Remove(key);
        }
        else if (l < Threshold && _warned.Add(key))
        {
            alerts.Add(new Alert(name, part, l));
        }
    }
}
