namespace DoubleTaskbar.Shell;

/// <summary>
/// 2.4 GHz receivers (not Bluetooth, so Windows knows no level) that report their mouse's battery on their own HID
/// collection. Each entry says which collection to listen to and where the level sits in the report.
/// </summary>
/// <param name="UsagePage">The collection's usage page.</param>
/// <param name="ReportId">First byte of the report that carries the level.</param>
/// <param name="LevelIndex">Byte of that report holding the level in percent.</param>
public sealed record ReceiverBattery(ushort VendorId, ushort UsagePage, byte ReportId, int LevelIndex, int ReportLength, string Name, DeviceKind Kind)
{
    /// <summary>
    /// Known receivers. 1D57 ("2.4G 8K HS Receiver"): the mouse sends <c>03 PP 41 01 30</c> every 2 s on the
    /// usage page 0x000A collection while it is awake, PP being the level.
    /// </summary>
    public static readonly IReadOnlyList<ReceiverBattery> Known =
    [
        new(0x1D57, 0x000A, 0x03, 1, 5, "Chuột không dây", DeviceKind.Mouse),
    ];

    /// <summary>The level in <paramref name="report"/>, or null when it is another report or out of range.</summary>
    public int? Parse(ReadOnlySpan<byte> report) =>
        report.Length >= ReportLength && report[0] == ReportId && report[LevelIndex] <= 100 ? report[LevelIndex] : null;
}
