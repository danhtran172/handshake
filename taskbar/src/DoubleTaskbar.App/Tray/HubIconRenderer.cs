using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Windows.Media.Imaging;

namespace DoubleTaskbar.App.Tray;

/// <summary>
/// The battery hub's icon: an empty battery with a controller over its corner, in the taskbar's text color. It shows no level;
/// the levels are in the popup. The battery is drawn, the controller comes from the system icon font, with a gap cut around the controller so the two read apart.
/// </summary>
public static partial class HubIconRenderer
{
    private const string Controller = ""; // Game

    /// <param name="size">Edge in physical pixels (16 at 100% scale).</param>
    public static Bitmap Render(int size, bool lightTaskbar)
    {
        var color = lightTaskbar ? Color.Black : Color.White;
        var bitmap = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using var graphics = Graphics.FromImage(bitmap);
        graphics.SmoothingMode = SmoothingMode.AntiAlias;
        using var family = IconFont();
        using var brush = new SolidBrush(color);

        // A drawn battery (body + nub) in the upper half, the controller glyph over its lower right corner, nub left clear.
        var stroke = Math.Max(1.2f, size / 11f);
        var half = stroke / 2;
        var body = new RectangleF(half, size * 0.06f + half, size * 0.86f - stroke, size * 0.46f - stroke);
        using var battery = RoundedRect(body, size * 0.12f);
        using var outline = new Pen(color, stroke) { LineJoin = LineJoin.Round };
        var nubHeight = body.Height * 0.42f;
        graphics.DrawPath(outline, battery);
        graphics.FillRectangle(brush, body.Right + half, body.Top + (body.Height - nubHeight) / 2, Math.Max(1f, size * 0.08f), nubHeight);

        // The controller glyph is wide: give it a wide box in the lower right.
        var controllerWidth = size * 0.72f;
        var controllerHeight = size * 0.52f;
        using var controller = Glyph(family, Controller, new RectangleF(size - controllerWidth, size - controllerHeight, controllerWidth, controllerHeight));
        using var controllerPen = new Pen(color, stroke * 0.45f) { LineJoin = LineJoin.Round };
        using (var gap = (GraphicsPath)controller.Clone())
        using (var pen = new Pen(Color.Black, stroke * 1.7f) { LineJoin = LineJoin.Round })
        using (var clear = new SolidBrush(Color.Transparent))
        {
            gap.Widen(pen);
            graphics.CompositingMode = CompositingMode.SourceCopy;
            graphics.FillPath(clear, gap);
            graphics.FillPath(clear, controller);
            graphics.CompositingMode = CompositingMode.SourceOver;
        }

        graphics.FillPath(brush, controller);
        graphics.DrawPath(controllerPen, controller);
        return bitmap;
    }

    /// <summary>An icon that owns its handle, so disposing it is enough.</summary>
    public static Icon RenderIcon(int size, bool lightTaskbar)
    {
        using var bitmap = Render(size, lightTaskbar);
        var handle = bitmap.GetHicon();
        try
        {
            return (Icon)Icon.FromHandle(handle).Clone();
        }
        finally
        {
            DestroyIcon(handle);
        }
    }

    /// <summary>The same picture for WPF (the cell on a secondary taskbar).</summary>
    public static BitmapSource RenderImage(int size, bool lightTaskbar)
    {
        using var bitmap = Render(size, lightTaskbar);
        var data = bitmap.LockBits(new Rectangle(0, 0, size, size), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            var image = BitmapSource.Create(size, size, 96, 96, System.Windows.Media.PixelFormats.Bgra32, null, data.Scan0, data.Stride * size, data.Stride);
            image.Freeze();
            return image;
        }
        finally
        {
            bitmap.UnlockBits(data);
        }
    }

    private static FontFamily IconFont()
    {
        try
        {
            return new FontFamily("Segoe Fluent Icons");
        }
        catch (ArgumentException)
        {
            return new FontFamily("Segoe MDL2 Assets"); // Windows 10
        }
    }

    private static GraphicsPath RoundedRect(RectangleF r, float radius)
    {
        var d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
        var path = new GraphicsPath();
        path.AddArc(r.Left, r.Top, d, d, 180, 90);
        path.AddArc(r.Right - d, r.Top, d, d, 270, 90);
        path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
        path.AddArc(r.Left, r.Bottom - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    // The glyph's outline, scaled to fit the box (keeping its proportions) and centered in it.
    private static GraphicsPath Glyph(FontFamily family, string glyph, RectangleF box)
    {
        var path = new GraphicsPath();
        path.AddString(glyph, family, (int)FontStyle.Regular, 100, PointF.Empty, StringFormat.GenericTypographic);
        var bounds = path.GetBounds();
        if (bounds.Width <= 0 || bounds.Height <= 0)
        {
            return path;
        }

        var scale = Math.Min(box.Width / bounds.Width, box.Height / bounds.Height);
        using var matrix = new Matrix();
        matrix.Translate(box.X + (box.Width - bounds.Width * scale) / 2, box.Y + (box.Height - bounds.Height * scale) / 2);
        matrix.Scale(scale, scale);
        matrix.Translate(-bounds.X, -bounds.Y);
        path.Transform(matrix);
        return path;
    }

    [LibraryImport("user32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool DestroyIcon(nint hIcon);
}
