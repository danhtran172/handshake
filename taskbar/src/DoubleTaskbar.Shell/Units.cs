using System.Globalization;

namespace DoubleTaskbar.Shell;

/// <summary>Short, fixed-width-ish readouts for the bar and its flyouts (binary units, like Task Manager).</summary>
public static class Units
{
    private const double Kilo = 1024;

    /// <summary>"0 KB/s", "640 KB/s", "1.2 MB/s", "35 MB/s".</summary>
    public static string Rate(double bytesPerSecond)
    {
        var kb = Math.Max(0, bytesPerSecond) / Kilo;
        if (kb < 999.5)
        {
            return Format("{0:0} KB/s", kb);
        }

        var mb = kb / Kilo;
        return mb < 9.95 ? Format("{0:0.0} MB/s", mb) : Format("{0:0} MB/s", mb);
    }

    /// <summary>"512 MB", "7.8 GB", "1.8 TB".</summary>
    public static string Size(double bytes)
    {
        var mb = Math.Max(0, bytes) / Kilo / Kilo;
        if (mb < 999.5)
        {
            return Format("{0:0} MB", mb);
        }

        var gb = mb / Kilo;
        if (gb < 999.5)
        {
            return gb < 99.95 ? Format("{0:0.0} GB", gb) : Format("{0:0} GB", gb);
        }

        return Format("{0:0.0} TB", gb / Kilo);
    }

    /// <summary>"45 phút", "3 giờ 05 phút", "2 ngày 4 giờ".</summary>
    public static string Duration(TimeSpan span)
    {
        if (span.TotalDays >= 1)
        {
            return $"{(int)span.TotalDays} ngày {span.Hours} giờ";
        }

        return span.TotalHours >= 1 ? $"{(int)span.TotalHours} giờ {span.Minutes:00} phút" : $"{Math.Max(0, span.Minutes)} phút";
    }

    private static string Format(string format, double value) => string.Format(CultureInfo.InvariantCulture, format, value);
}
