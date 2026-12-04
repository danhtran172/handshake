namespace DoubleTaskbar.Shell.Tests;

public class UnitsTests
{
    [Theory]
    [InlineData(0, "0 KB/s")]
    [InlineData(-5, "0 KB/s")]
    [InlineData(300, "0 KB/s")]
    [InlineData(640 * 1024, "640 KB/s")]
    [InlineData(999 * 1024, "999 KB/s")]
    [InlineData(1000 * 1024, "1.0 MB/s")]
    [InlineData(1.24 * 1024 * 1024, "1.2 MB/s")]
    [InlineData(35.4 * 1024 * 1024, "35 MB/s")]
    public void Rate(double bytesPerSecond, string expected) => Assert.Equal(expected, Units.Rate(bytesPerSecond));

    [Theory]
    [InlineData(512.0 * 1024 * 1024, "512 MB")]
    [InlineData(7.8 * 1024 * 1024 * 1024, "7.8 GB")]
    [InlineData(476.0 * 1024 * 1024 * 1024, "476 GB")]
    [InlineData(1.8 * 1024 * 1024 * 1024 * 1024, "1.8 TB")]
    public void Size(double bytes, string expected) => Assert.Equal(expected, Units.Size(bytes));

    [Theory]
    [InlineData(0, 45, "45 phút")]
    [InlineData(3, 5, "3 giờ 05 phút")]
    [InlineData(52, 0, "2 ngày 4 giờ")]
    public void Duration(int hours, int minutes, string expected) =>
        Assert.Equal(expected, Units.Duration(new TimeSpan(hours, minutes, 0)));
}
