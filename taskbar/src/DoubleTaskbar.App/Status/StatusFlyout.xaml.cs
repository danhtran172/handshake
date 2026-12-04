using System.Diagnostics;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Threading;
using DoubleTaskbar.App.Flyouts;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Status;

/// <summary>Machine status opened from the bar's status block: live meters, battery, volume and the busiest apps.</summary>
public partial class StatusFlyout : FlyoutWindow
{
    private readonly SystemMonitor _monitor;
    private readonly DispatcherTimer _slowTimer;
    private bool _settingVolume;
    private bool _loadingTop;

    public StatusFlyout(SystemMonitor monitor)
    {
        InitializeComponent();
        _monitor = monitor;
        ShowSnapshot(monitor.Latest);
        ShowDisk();
        ShowVolume();
        monitor.Updated += ShowSnapshot;

        VolumeSlider.ValueChanged += (_, e) =>
        {
            if (!_settingVolume)
            {
                AudioVolume.SetLevel((float)(e.NewValue / 100));
                ShowVolume();
            }
        };
        MuteButton.Click += (_, _) =>
        {
            if (AudioVolume.Read() is { } volume)
            {
                AudioVolume.SetMuted(!volume.Muted);
                ShowVolume();
            }
        };

        // Process times need two samples: the first call only sets the baseline.
        _ = LoadTopAsync();
        _slowTimer = new DispatcherTimer(TimeSpan.FromSeconds(2), DispatcherPriority.Background, async (_, _) =>
        {
            await LoadTopAsync();
            if (!VolumeSlider.IsMouseCaptureWithin)
            {
                ShowVolume();
            }
        }, Dispatcher);
        Closed += (_, _) =>
        {
            monitor.Updated -= ShowSnapshot;
            _slowTimer.Stop();
        };
    }

    private void ShowSnapshot(SystemSnapshot? s)
    {
        if (s is null)
        {
            return;
        }

        CpuText.Text = $"{s.CpuPercent:0}%";
        CpuMeter.Value = s.CpuPercent;
        RamText.Text = $"{Units.Size(s.MemoryUsed)} / {Units.Size(s.MemoryTotal)}";
        RamMeter.Value = s.MemoryPercent;
        NetText.Text = $"↓ {Units.Rate(s.DownBytesPerSecond)}   ↑ {Units.Rate(s.UpBytesPerSecond)}";
        Uptime.Text = $"Đã chạy {Units.Duration(s.Uptime)}";

        BatteryRow.Visibility = s.Battery is null ? Visibility.Collapsed : Visibility.Visible;
        if (s.Battery is { } battery)
        {
            BatteryGlyph.Text = BatteryGlyphFor(battery);
            BatteryGlyph.Foreground = battery.Color switch
            {
                BatteryColor.Red => (System.Windows.Media.Brush)Resources["Critical"],
                BatteryColor.Yellow => (System.Windows.Media.Brush)Resources["Caution"],
                _ => Foreground,
            };
            BatteryText.Text = battery.IsCharging ? $"Pin {battery.Percent}% · đang sạc"
                : battery.IsPluggedIn ? $"Pin {battery.Percent}% · đã cắm sạc"
                : s.BatteryTimeLeft is { } left ? $"Pin {battery.Percent}% · còn khoảng {Units.Duration(left)}"
                : $"Pin {battery.Percent}% · đang dùng pin";
        }
    }

    private void ShowDisk()
    {
        DiskLabel.Text = $"Ổ {System.IO.Path.GetPathRoot(Environment.SystemDirectory)?.TrimEnd('\\')}";
        if (SystemMonitor.SystemDrive() is { } drive && drive.Total > 0)
        {
            DiskText.Text = $"trống {Units.Size(drive.Free)}";
            DiskMeter.Value = 100.0 * (drive.Total - drive.Free) / drive.Total;
        }
    }

    private void ShowVolume()
    {
        var volume = AudioVolume.Read();
        MuteButton.IsEnabled = VolumeSlider.IsEnabled = volume is not null;
        var level = (int)Math.Round((volume?.Level ?? 0) * 100);
        _settingVolume = true;
        VolumeSlider.Value = level;
        _settingVolume = false;
        VolumeText.Text = volume is null ? "–" : $"{level}%";
        VolumeGlyph.Text = VolumeGlyphFor(volume);
    }

    private async Task LoadTopAsync()
    {
        if (_loadingTop)
        {
            return;
        }

        _loadingTop = true;
        try
        {
            var top = await Task.Run(() => _monitor.TopProcesses(5));
            TopList.ItemsSource = top.Select(p => new { p.Name, Cpu = $"{p.CpuPercent:0.0}%", Memory = Units.Size(p.WorkingSet) }).ToList();
        }
        finally
        {
            _loadingTop = false;
        }
    }

    private void OnLink(object sender, RoutedEventArgs e)
    {
        if (sender is Button { Tag: string target })
        {
            try
            {
                Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
            }
            catch (System.ComponentModel.Win32Exception)
            {
                // Not available on this edition of Windows.
            }

            Close();
        }
    }

    /// <summary>Segoe Fluent Icons battery: Battery0..9 at E850, Battery10 at E83F, the charging set at E85A / E83E.</summary>
    public static string BatteryGlyphFor(BatteryState battery)
    {
        var tenth = Math.Clamp(battery.Percent / 10, 0, 10);
        var charging = battery.IsCharging || battery.IsPluggedIn;
        var code = tenth == 10 ? (charging ? 0xE83E : 0xE83F) : (charging ? 0xE85A : 0xE850) + tenth;
        return char.ConvertFromUtf32(code);
    }

    public static string VolumeGlyphFor((float Level, bool Muted)? volume) => volume switch
    {
        null or { Muted: true } => "",
        { Level: < 0.01f } => "",
        { Level: < 0.34f } => "",
        { Level: < 0.67f } => "",
        _ => "",
    };
}
