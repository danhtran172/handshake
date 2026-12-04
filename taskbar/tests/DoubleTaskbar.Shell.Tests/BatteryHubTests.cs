namespace DoubleTaskbar.Shell.Tests;

public class BatteryHubTests
{
    [Theory]
    [InlineData(100, BatteryColor.Green)]
    [InlineData(50, BatteryColor.Green)]
    [InlineData(49, BatteryColor.Yellow)]
    [InlineData(20, BatteryColor.Yellow)]
    [InlineData(19, BatteryColor.Red)]
    [InlineData(0, BatteryColor.Red)]
    public void ColorFor_GreenYellowRed(int percent, BatteryColor expected)
    {
        Assert.Equal(expected, BatteryLevels.ColorFor(percent));
    }

    [Theory]
    [InlineData("Akko3084B-1", "Input.Keyboard", null, DeviceKind.Keyboard)]
    [InlineData("MX Master 3", "Input.Mouse", null, DeviceKind.Mouse)]
    [InlineData("Buds2", null, 0x240404u, DeviceKind.Earbuds)] // wearable headset, named like earbuds
    [InlineData("WH-1000XM5", null, 0x240404u, DeviceKind.Headphones)]
    [InlineData("A32 của Danh", null, 0x5A020Cu, DeviceKind.Phone)]
    [InlineData("Xbox Wireless Controller", null, 0x002508u, DeviceKind.Gamepad)]
    [InlineData("JBL Flip 6", null, 0x240414u, DeviceKind.Speaker)]
    [InlineData("Thing", null, null, DeviceKind.Other)]
    public void KindOf_UsesCategoryThenClassThenName(string name, string? category, uint? cod, DeviceKind expected)
    {
        Assert.Equal(expected, BatteryLevels.KindOf(name, category is null ? null : [category], cod));
    }

    [Theory]
    [InlineData("Buds2 Hands-Free AG", "Buds2")]
    [InlineData("WH-1000XM4 Avrcp Transport", "WH-1000XM4")]
    [InlineData("Akko3084B-1", "Akko3084B-1")]
    public void CleanName_DropsProfileSuffix(string raw, string expected)
    {
        Assert.Equal(expected, BatteryLevels.CleanName(raw));
    }

    [Fact]
    public void Lowest_IsTheEmptierBud()
    {
        Assert.Equal(40, new DeviceBattery("a", "Buds", DeviceKind.Earbuds, 90, Left: 70, Right: 40, Case: 10).Lowest);
        Assert.Equal(70, new DeviceBattery("a", "Buds", DeviceKind.Earbuds, null, Left: 70).Lowest);
        Assert.Equal(55, new DeviceBattery("a", "Kb", DeviceKind.Keyboard, 55).Lowest);
    }

    [Fact]
    public void AppleProximity_ReadsBudsAndCase()
    {
        // AirPods Pro, status bit 5 set (not flipped): left = low nibble, right = high nibble.
        // Pods 0x87 → right 80%, left 70%; flags 0x5 → left and case charging; case 0x6 → 60%.
        byte[] data = [0x07, 0x19, 0x01, 0x0E, 0x20, 0x20, 0x87, 0x56, 0x00, 0x00];
        var parsed = AppleProximity.Parse(data);
        Assert.NotNull(parsed);
        Assert.Equal("AirPods Pro", parsed.ModelName);
        Assert.Equal(70, parsed.Left);
        Assert.Equal(80, parsed.Right);
        Assert.Equal(60, parsed.Case);
        Assert.True(parsed.LeftCharging);
        Assert.False(parsed.RightCharging);
        Assert.True(parsed.CaseCharging);
    }

    [Fact]
    public void AppleProximity_FlippedSwapsSides_AndFifteenIsUnknown()
    {
        byte[] data = [0x07, 0x19, 0x01, 0x14, 0x20, 0x00, 0xA5, 0x0F, 0x00, 0x00];
        var parsed = AppleProximity.Parse(data)!;
        Assert.Equal(100, parsed.Left);
        Assert.Equal(50, parsed.Right);
        Assert.Null(parsed.Case);
    }

    [Fact]
    public void AppleProximity_IgnoresOtherMessages()
    {
        Assert.Null(AppleProximity.Parse([0x10, 0x05, 0x01, 0x18, 0x44, 0x00, 0x00, 0x00, 0x00]));
        Assert.Null(AppleProximity.Parse([0x07, 0x19]));
    }

    [Fact]
    public void GalaxyBuds_DrainsFramesAcrossChunks()
    {
        // Extended status: revision 1, ear type 0, left 85, right 60, coupled, main 0, placement 0x11, case 40.
        byte[] payload = [0x01, 0x00, 85, 60, 0x01, 0x00, 0x11, 40];
        var frame = Frame(0x61, payload);
        var buffer = new List<byte> { 0x00, 0x42 }; // noise before the start byte
        buffer.AddRange(frame[..5]);
        Assert.Empty(GalaxyBudsProtocol.Drain(buffer));
        buffer.AddRange(frame[5..]);
        var frames = GalaxyBudsProtocol.Drain(buffer);

        var single = Assert.Single(frames);
        Assert.Empty(buffer);
        Assert.Equal(new GalaxyBudsProtocol.Status(85, 60, 40), GalaxyBudsProtocol.ParseStatus(single));
    }

    [Fact]
    public void GalaxyBuds_UncoupledBudAtZeroIsUnknown()
    {
        var status = GalaxyBudsProtocol.ParseStatus(new GalaxyBudsProtocol.Frame(0x60, [0x01, 0x00, 0, 72, 0x00, 0x01, 0x30, 0]));
        Assert.Equal(new GalaxyBudsProtocol.Status(null, 72, null), status);
    }

    [Fact]
    public void GalaxyBuds_OtherMessagesHaveNoStatus()
    {
        Assert.Null(GalaxyBudsProtocol.ParseStatus(new GalaxyBudsProtocol.Frame(0x88, [1, 2, 3, 4, 5, 6])));
    }

    private static byte[] Frame(byte id, byte[] payload)
    {
        var size = payload.Length + 3; // id + payload + CRC
        return [0xFD, (byte)size, (byte)(size >> 8), id, .. payload, 0x12, 0x34, 0xDD];
    }
}

public class ReceiverBatteryTests
{
    private static readonly ReceiverBattery Xenta = ReceiverBattery.Known.Single(r => r.VendorId == 0x1D57);

    [Fact]
    public void Parse_ReadsTheLevelReport()
    {
        Assert.Equal(80, Xenta.Parse([0x03, 0x50, 0x41, 0x01, 0x30]));
    }

    [Fact]
    public void Parse_IgnoresOtherReportsAndBadLevels()
    {
        Assert.Null(Xenta.Parse([0x02, 0x50, 0x41, 0x01, 0x30]));
        Assert.Null(Xenta.Parse([0x03, 0xC8, 0x41, 0x01, 0x30]));
        Assert.Null(Xenta.Parse([0x03, 0x50]));
    }
}

public class LowBatteryWatchTests
{
    [Fact]
    public void WarnsOnceBelowTwenty_AndAgainOnlyAfterRecharge()
    {
        var watch = new LowBatteryWatch();
        DeviceBattery Mouse(int level, bool charging = false) => new("m", "Chuột", DeviceKind.Mouse, level, charging);

        Assert.Empty(watch.Check([Mouse(21)]));
        Assert.Equal([new LowBatteryWatch.Alert("Chuột", null, 19)], watch.Check([Mouse(19)]));
        Assert.Empty(watch.Check([Mouse(12)]));          // already warned
        Assert.Empty(watch.Check([Mouse(22)]));          // not back to 25: still warned
        Assert.Empty(watch.Check([Mouse(18)]));
        Assert.Empty(watch.Check([Mouse(18, charging: true)])); // on charge re-arms
        Assert.Single(watch.Check([Mouse(17)]));
    }

    [Fact]
    public void EarbudsWarnPerBud_AndIgnoreTheCaseAndThisPc()
    {
        var watch = new LowBatteryWatch();
        var alerts = watch.Check(
        [
            new DeviceBattery("b", "Buds2", DeviceKind.Earbuds, 15, Left: 15, Right: 60, Case: 5),
            new DeviceBattery("pc", "Máy này", DeviceKind.Laptop, 5),
        ]);
        Assert.Equal([new LowBatteryWatch.Alert("Buds2", "tai trái", 15)], alerts);
        // A bud going into the case (level unknown) does not re-arm it.
        Assert.Empty(watch.Check([new DeviceBattery("b", "Buds2", DeviceKind.Earbuds, 60, Right: 60)]));
        Assert.Empty(watch.Check([new DeviceBattery("b", "Buds2", DeviceKind.Earbuds, 14, Left: 14, Right: 60)]));
    }
}
