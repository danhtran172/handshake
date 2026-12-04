namespace DoubleTaskbar.Shell;

/// <summary>
/// Recovers a transparent icon from a screen capture of it. Tray icons can only be read off the screen, where they
/// are already blended onto the taskbar; drawn as-is on another taskbar they would bring a square of the first
/// taskbar's backdrop with them. The backdrop behind a tray button is close to one flat color, so the blend can be
/// undone against that color ("color to alpha").
/// </summary>
public static class IconMatte
{
    /// <summary>Alpha below this is backdrop texture (acrylic noise), not icon.</summary>
    public const double NoiseAlpha = 0.07;

    /// <summary>Median color of the pixels outside <paramref name="icon"/>: the button's padding, which is pure backdrop.</summary>
    /// <param name="bgra">32bpp pixels, top-down, <paramref name="width"/> pixels per row with no padding.</param>
    public static (byte B, byte G, byte R) EstimateBackdrop(ReadOnlySpan<byte> bgra, int width, int height, PixelRect icon)
    {
        var blue = new List<byte>();
        var green = new List<byte>();
        var red = new List<byte>();
        for (var y = 0; y < height; y++)
        {
            for (var x = 0; x < width; x++)
            {
                if (x >= icon.Left && x < icon.Right && y >= icon.Top && y < icon.Bottom)
                {
                    continue;
                }

                var i = (y * width + x) * 4;
                blue.Add(bgra[i]);
                green.Add(bgra[i + 1]);
                red.Add(bgra[i + 2]);
            }
        }

        return blue.Count == 0 ? ((byte)0, (byte)0, (byte)0) : (Median(blue), Median(green), Median(red));
    }

    /// <summary>Turns opaque captured pixels into straight (not premultiplied) BGRA with the backdrop taken out, in place.</summary>
    public static void Unblend(Span<byte> bgra, (byte B, byte G, byte R) backdrop)
    {
        for (var i = 0; i + 3 < bgra.Length; i += 4)
        {
            var alpha = Math.Max(Channel(bgra[i], backdrop.B), Math.Max(Channel(bgra[i + 1], backdrop.G), Channel(bgra[i + 2], backdrop.R)));
            if (alpha < NoiseAlpha)
            {
                bgra[i] = bgra[i + 1] = bgra[i + 2] = bgra[i + 3] = 0;
                continue;
            }

            bgra[i] = Recover(bgra[i], backdrop.B, alpha);
            bgra[i + 1] = Recover(bgra[i + 1], backdrop.G, alpha);
            bgra[i + 2] = Recover(bgra[i + 2], backdrop.R, alpha);
            bgra[i + 3] = (byte)Math.Round(alpha * 255);
        }
    }

    // The least opacity that explains the pixel with any foreground value in 0..255.
    private static double Channel(byte pixel, byte backdrop) =>
        pixel > backdrop ? (pixel - backdrop) / (255.0 - backdrop)
        : pixel < backdrop ? (backdrop - pixel) / (double)backdrop
        : 0;

    private static byte Recover(byte pixel, byte backdrop, double alpha) =>
        (byte)Math.Clamp(Math.Round((pixel - backdrop) / alpha + backdrop), 0, 255);

    private static byte Median(List<byte> values)
    {
        values.Sort();
        return values[values.Count / 2];
    }
}
