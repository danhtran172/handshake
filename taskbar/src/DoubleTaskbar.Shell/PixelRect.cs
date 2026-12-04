using System.Runtime.InteropServices;

namespace DoubleTaskbar.Shell;

/// <summary>A rectangle in physical screen pixels. Layout-compatible with Win32 <c>RECT</c>.</summary>
[StructLayout(LayoutKind.Sequential)]
public readonly record struct PixelRect(int Left, int Top, int Right, int Bottom)
{
    public int Width => Right - Left;
    public int Height => Bottom - Top;
    public int CenterX => Left + Width / 2;
    public int CenterY => Top + Height / 2;

    public PixelRect Inflate(int by) => new(Left - by, Top - by, Right + by, Bottom + by);

    public override string ToString() => $"({Left},{Top})-({Right},{Bottom}) {Width}x{Height}";
}
