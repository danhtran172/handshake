namespace DoubleTaskbar.Shell.Tests;

public class IconMatteTests
{
    private static readonly (byte B, byte G, byte R) Dark = (0x20, 0x20, 0x20);

    [Fact]
    public void Unblend_MakesTheBackdropTransparent()
    {
        var pixels = new byte[] { 0x20, 0x20, 0x20, 0xFF, 0x22, 0x1F, 0x21, 0xFF };

        IconMatte.Unblend(pixels, Dark);

        Assert.Equal(new byte[8], pixels);
    }

    [Fact]
    public void Unblend_KeepsAnOpaqueIconPixel()
    {
        var pixels = new byte[] { 0xFF, 0xFF, 0xFF, 0xFF };

        IconMatte.Unblend(pixels, Dark);

        Assert.Equal(new byte[] { 0xFF, 0xFF, 0xFF, 0xFF }, pixels);
    }

    [Fact]
    public void Unblend_RecoversAHalfTransparentEdge()
    {
        // White at 50% over the dark backdrop.
        var blended = (byte)((0xFF + 0x20) / 2);
        var pixels = new byte[] { blended, blended, blended, 0xFF };

        IconMatte.Unblend(pixels, Dark);

        Assert.InRange(pixels[3], 126, 129);
        Assert.InRange(pixels[0], 0xFD, 0xFF);
    }

    [Fact]
    public void EstimateBackdrop_IgnoresTheIconArea()
    {
        // 4x4 capture, backdrop 0x30 except a bright 2x2 icon in the middle and one hover-bright padding pixel.
        var pixels = new byte[4 * 4 * 4];
        for (var i = 0; i < pixels.Length; i += 4)
        {
            pixels[i] = pixels[i + 1] = pixels[i + 2] = 0x30;
            pixels[i + 3] = 0xFF;
        }

        foreach (var (x, y) in new[] { (1, 1), (2, 1), (1, 2), (2, 2) })
        {
            pixels[(y * 4 + x) * 4] = 0xFF;
        }

        pixels[0] = 0x90;

        Assert.Equal(((byte)0x30, (byte)0x30, (byte)0x30), IconMatte.EstimateBackdrop(pixels, 4, 4, new PixelRect(1, 1, 3, 3)));
    }
}
