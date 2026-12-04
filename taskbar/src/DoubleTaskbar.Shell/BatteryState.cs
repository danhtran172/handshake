using DoubleTaskbar.Shell.Interop;

namespace DoubleTaskbar.Shell;

public enum BatteryColor
{
    Neutral,
    Green,
    Yellow,
    Red,
}

/// <summary>Battery charge as Windows reports it.</summary>
/// <param name="IsPluggedIn">
/// On AC power. Can be true while <paramref name="IsCharging"/> is false, e.g. when a charge limit holds the battery at 80%.
/// </param>
public readonly record struct BatteryState(int Percent, bool IsCharging, bool IsPluggedIn)
{
    public const int LowPercent = 30;
    public const int CriticalPercent = 15;

    /// <summary>
    /// Green when charging, plugged in (a charge limit counts as full) or at 100%; this wins over the
    /// low-charge colors, so plugged in at 10% shows green.
    /// </summary>
    public BatteryColor Color =>
        IsCharging || IsPluggedIn || Percent >= 100 ? BatteryColor.Green
        : Percent < CriticalPercent ? BatteryColor.Red
        : Percent < LowPercent ? BatteryColor.Yellow
        : BatteryColor.Neutral;

    public string Tooltip =>
        IsCharging ? $"Battery {Percent}% (charging)"
        : IsPluggedIn ? $"Battery {Percent}% (plugged in)"
        : $"Battery {Percent}%";

    /// <summary>Null on machines without a battery, or while Windows does not know the charge.</summary>
    public static BatteryState? Read() =>
        Win32.GetSystemPowerStatus(out var status)
            ? FromPowerStatus(status.ACLineStatus, status.BatteryFlag, status.BatteryLifePercent)
            : null;

    internal static BatteryState? FromPowerStatus(byte acLineStatus, byte batteryFlag, byte lifePercent)
    {
        const byte Online = 1;
        const byte Charging = 8;
        const byte NoBattery = 128;
        const byte Unknown = 255;

        if (batteryFlag == Unknown || (batteryFlag & NoBattery) != 0 || lifePercent > 100)
        {
            return null;
        }

        return new BatteryState(lifePercent, (batteryFlag & Charging) != 0, acLineStatus == Online);
    }
}
