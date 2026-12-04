namespace DoubleTaskbar.Shell;

/// <summary>
/// The "proximity pairing" message AirPods and Beats keep advertising over BLE (Apple manufacturer data, type 0x07):
/// the only place Windows can see a level per bud and for the case. Levels come in steps of 10%.
/// Layout as decoded by OpenPods and AirPodsDesktop.
/// </summary>
public sealed record AppleProximity(ushort Model, int? Left, int? Right, int? Case, bool LeftCharging, bool RightCharging, bool CaseCharging)
{
    public const ushort AppleCompanyId = 0x004C;

    public string ModelName => Model switch
    {
        0x2002 => "AirPods",
        0x200F => "AirPods 2",
        0x2013 => "AirPods 3",
        0x2019 => "AirPods 4",
        0x201B => "AirPods 4 (ANC)",
        0x200E => "AirPods Pro",
        0x2014 or 0x2024 => "AirPods Pro 2",
        0x2027 => "AirPods Pro 3",
        0x200A or 0x201F => "AirPods Max",
        0x2003 => "Powerbeats3",
        0x200B => "Powerbeats Pro",
        0x201D => "Powerbeats Pro 2",
        0x2005 => "BeatsX",
        0x2006 => "Beats Solo3",
        0x2009 => "Beats Studio3",
        0x200C => "Beats Solo Pro",
        0x2010 => "Beats Flex",
        0x2011 => "Beats Studio Buds",
        0x2012 => "Beats Fit Pro",
        0x2016 => "Beats Studio Buds+",
        0x2017 => "Beats Studio Pro",
        _ => "AirPods",
    };

    /// <summary>Over-ear models report a single level.</summary>
    public bool IsHeadphones => Model is 0x200A or 0x201F or 0x2006 or 0x2009 or 0x200C or 0x2017 or 0x2010 or 0x2005;

    /// <param name="data">Manufacturer data for company 0x004C, without the company id.</param>
    public static AppleProximity? Parse(ReadOnlySpan<byte> data)
    {
        if (data.Length < 9 || data[0] != 0x07 || data[1] < 0x09 || data[2] != 0x01)
        {
            return null;
        }

        var model = (ushort)(data[3] | data[4] << 8);
        // Bit 5 of the status byte says which bud is broadcasting, which swaps the two nibbles below.
        var flipped = (data[5] & 0x20) == 0;
        var pods = data[6];
        var high = pods >> 4;
        var low = pods & 0x0F;
        var flags = data[7] >> 4;
        var caseLevel = data[7] & 0x0F;

        return new AppleProximity(
            model,
            Level(flipped ? high : low),
            Level(flipped ? low : high),
            Level(caseLevel),
            (flags & (flipped ? 0b010 : 0b001)) != 0,
            (flags & (flipped ? 0b001 : 0b010)) != 0,
            (flags & 0b100) != 0);
    }

    // 0..10 in tens; 15 means that part is not around.
    private static int? Level(int nibble) => nibble <= 10 ? nibble * 10 : null;
}
