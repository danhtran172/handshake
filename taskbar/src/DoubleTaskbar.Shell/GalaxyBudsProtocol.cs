namespace DoubleTaskbar.Shell;

/// <summary>
/// The Samsung Galaxy Buds serial protocol (RFCOMM), just enough to read the battery of each bud and the case, which
/// Windows does not show. Frames from Buds+ onwards: 0xFD, a little-endian header whose low 10 bits are the size of
/// id + payload + CRC16, the message id, the payload, the CRC, 0xDD. The buds send a status message on connect and
/// again on every change. Layout as decoded by GalaxyBudsClient.
/// </summary>
public static class GalaxyBudsProtocol
{
    /// <summary>The SPP service the buds' own app talks to (Buds+, Live, Pro, Buds2, Buds2 Pro, FE, Buds3...).</summary>
    public static readonly Guid ServiceId = new("2e73a4ad-332d-41fc-90e2-16bef06523f2");

    public const ushort SamsungVendorId = 0x0075;

    private const byte Start = 0xFD;
    private const byte End = 0xDD;
    private const byte StatusUpdated = 0x60;
    private const byte ExtendedStatusUpdated = 0x61;

    public readonly record struct Frame(byte Id, byte[] Payload);

    public readonly record struct Status(int? Left, int? Right, int? Case);

    /// <summary>Takes every complete frame off the front of <paramref name="buffer"/>; a partial one stays for later.</summary>
    public static List<Frame> Drain(List<byte> buffer)
    {
        var frames = new List<Frame>();
        while (true)
        {
            var start = buffer.IndexOf(Start);
            if (start < 0)
            {
                buffer.Clear();
                return frames;
            }

            if (start > 0)
            {
                buffer.RemoveRange(0, start);
            }

            if (buffer.Count < 4)
            {
                return frames;
            }

            var size = (buffer[1] | buffer[2] << 8) & 0x3FF;
            var total = 3 + size + 1;
            if (size < 3)
            {
                buffer.RemoveAt(0);
                continue;
            }

            if (buffer.Count < total)
            {
                return frames;
            }

            if (buffer[total - 1] != End)
            {
                // Not a frame after all: look for the next start byte.
                buffer.RemoveAt(0);
                continue;
            }

            frames.Add(new Frame(buffer[3], buffer.GetRange(4, size - 3).ToArray()));
            buffer.RemoveRange(0, total);
        }
    }

    /// <summary>The battery levels in a status message; null for any other message.</summary>
    public static Status? ParseStatus(Frame frame)
    {
        if (frame.Id is not (StatusUpdated or ExtendedStatusUpdated) || frame.Payload.Length < 5)
        {
            return null;
        }

        var p = frame.Payload;
        var coupled = p[4] != 0;
        // A bud that is not with the other one reports 0; the case is only known on newer models.
        int? Bud(byte level) => level > 100 || (level == 0 && !coupled) ? null : level;
        int? caseLevel = p.Length > 7 && p[7] is > 0 and <= 100 ? p[7] : null;
        return new Status(Bud(p[2]), Bud(p[3]), caseLevel);
    }
}
