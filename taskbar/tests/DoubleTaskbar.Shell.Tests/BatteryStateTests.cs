namespace DoubleTaskbar.Shell.Tests;

public class BatteryStateTests
{
    [Theory]
    [InlineData(80, false, false, BatteryColor.Neutral)]
    [InlineData(30, false, false, BatteryColor.Neutral)]
    [InlineData(29, false, false, BatteryColor.Yellow)]
    [InlineData(15, false, false, BatteryColor.Yellow)]
    [InlineData(14, false, false, BatteryColor.Red)]
    [InlineData(0, false, false, BatteryColor.Red)]
    [InlineData(100, false, false, BatteryColor.Green)]
    [InlineData(80, true, true, BatteryColor.Green)]
    [InlineData(80, false, true, BatteryColor.Green)] // held at a charge limit
    [InlineData(10, true, true, BatteryColor.Green)]  // plugged in wins over low charge
    public void Color_FollowsChargeAndPower(int percent, bool charging, bool pluggedIn, BatteryColor expected)
    {
        Assert.Equal(expected, new BatteryState(percent, charging, pluggedIn).Color);
    }

    [Fact]
    public void Tooltip_ShowsPercentAndPowerState()
    {
        Assert.Equal("Battery 80% (charging)", new BatteryState(80, IsCharging: true, IsPluggedIn: true).Tooltip);
        Assert.Equal("Battery 80% (plugged in)", new BatteryState(80, IsCharging: false, IsPluggedIn: true).Tooltip);
        Assert.Equal("Battery 12%", new BatteryState(12, IsCharging: false, IsPluggedIn: false).Tooltip);
    }

    [Theory]
    [InlineData(0, 1, 80, 80, false, false)] // on battery, high
    [InlineData(1, 9, 80, 80, true, true)]   // charging
    [InlineData(1, 1, 80, 80, false, true)]  // plugged in, not charging
    [InlineData(0, 4, 5, 5, false, false)]   // critical
    public void FromPowerStatus_ReadsChargeAndPower(
        byte acLine, byte flag, byte percent, int expectedPercent, bool expectedCharging, bool expectedPluggedIn)
    {
        Assert.Equal(
            new BatteryState(expectedPercent, expectedCharging, expectedPluggedIn),
            BatteryState.FromPowerStatus(acLine, flag, percent));
    }

    [Theory]
    [InlineData(1, 128, 255)] // no system battery (desktop)
    [InlineData(255, 255, 255)] // status unknown
    [InlineData(0, 1, 255)]   // percent unknown
    public void FromPowerStatus_ReturnsNull_WhenNoUsableBattery(byte acLine, byte flag, byte percent)
    {
        Assert.Null(BatteryState.FromPowerStatus(acLine, flag, percent));
    }
}
