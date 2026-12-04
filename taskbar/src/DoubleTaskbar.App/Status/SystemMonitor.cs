using System.Diagnostics;
using System.IO;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Windows.Threading;
using DoubleTaskbar.Shell;

namespace DoubleTaskbar.App.Status;

/// <param name="BatteryTimeLeft">Windows' estimate while on battery; null when plugged in or unknown.</param>
public sealed record SystemSnapshot(
    double CpuPercent,
    double MemoryPercent,
    ulong MemoryUsed,
    ulong MemoryTotal,
    double DownBytesPerSecond,
    double UpBytesPerSecond,
    BatteryState? Battery,
    TimeSpan? BatteryTimeLeft,
    TimeSpan Uptime);

public sealed record ProcessUsage(string Name, double CpuPercent, long WorkingSet);

/// <summary>Samples CPU, memory, network and battery once a second on the UI thread (each read is a cheap system call).</summary>
public sealed class SystemMonitor : IDisposable
{
    // Listing the adapters is the expensive part of a sample (GetAdaptersAddresses); their counters are cheap to read.
    private static readonly TimeSpan AdapterListAge = TimeSpan.FromSeconds(30);

    private readonly DispatcherTimer _timer;
    private NetworkInterface[] _adapters = [];
    private long _adaptersAt;
    private volatile bool _adaptersChanged = true;
    private (long Idle, long Total)? _lastCpu;
    private (long Down, long Up, long At)? _lastNet;
    private Dictionary<int, TimeSpan> _lastProcessTimes = [];
    private long _lastProcessAt;

    public event Action<SystemSnapshot>? Updated;

    public SystemSnapshot? Latest { get; private set; }

    public SystemMonitor()
    {
        _timer = new DispatcherTimer(TimeSpan.FromSeconds(1), DispatcherPriority.Background, (_, _) => Sample(), Dispatcher.CurrentDispatcher);
        NetworkChange.NetworkAddressChanged += OnNetworkChanged;
        Sample();
    }

    /// <summary>Off while nothing shows the status, so sampling costs nothing.</summary>
    public bool Enabled
    {
        get => _timer.IsEnabled;
        set
        {
            if (value == _timer.IsEnabled)
            {
                return;
            }

            _timer.IsEnabled = value;
            if (value)
            {
                // The old baselines would average over the pause.
                _lastCpu = null;
                _lastNet = null;
                Sample();
            }
        }
    }

    public void Dispose()
    {
        _timer.Stop();
        NetworkChange.NetworkAddressChanged -= OnNetworkChanged;
    }

    private void OnNetworkChanged(object? sender, EventArgs e) => _adaptersChanged = true;

    private void Sample()
    {
        var memory = new Native.MEMORYSTATUSEX { dwLength = (uint)Marshal.SizeOf<Native.MEMORYSTATUSEX>() };
        Native.GlobalMemoryStatusEx(ref memory);
        var (down, up) = SampleNetwork();
        var battery = BatteryState.Read();
        TimeSpan? timeLeft = null;
        if (battery is { IsPluggedIn: false } && Native.GetSystemPowerStatus(out var power) && power.BatteryLifeTime > 0)
        {
            timeLeft = TimeSpan.FromSeconds(power.BatteryLifeTime);
        }

        Latest = new SystemSnapshot(
            SampleCpu(),
            memory.dwMemoryLoad,
            memory.ullTotalPhys - memory.ullAvailPhys,
            memory.ullTotalPhys,
            down,
            up,
            battery,
            timeLeft,
            TimeSpan.FromMilliseconds(Environment.TickCount64));
        Updated?.Invoke(Latest);
    }

    private double SampleCpu()
    {
        if (!Native.GetSystemTimes(out var idle, out var kernel, out var user))
        {
            return 0;
        }

        // Kernel time includes idle time.
        var now = (Idle: idle, Total: kernel + user);
        var last = _lastCpu;
        _lastCpu = now;
        if (last is not { } previous || now.Total <= previous.Total)
        {
            return 0;
        }

        var total = now.Total - previous.Total;
        return Math.Clamp(100.0 * (total - (now.Idle - previous.Idle)) / total, 0, 100);
    }

    private (double Down, double Up) SampleNetwork()
    {
        long received = 0, sent = 0;
        try
        {
            if (_adaptersChanged || Stopwatch.GetElapsedTime(_adaptersAt) > AdapterListAge)
            {
                _adaptersChanged = false;
                _adaptersAt = Stopwatch.GetTimestamp();
                _adapters = NetworkInterface.GetAllNetworkInterfaces();
            }

            foreach (var adapter in _adapters)
            {
                // Tunnels (VPNs) repeat the traffic of the adapter they run over.
                if (adapter.OperationalStatus != OperationalStatus.Up
                    || adapter.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel)
                {
                    continue;
                }

                var stats = adapter.GetIPStatistics();
                received += stats.BytesReceived;
                sent += stats.BytesSent;
            }
        }
        catch (NetworkInformationException)
        {
            return (0, 0);
        }

        var now = Stopwatch.GetTimestamp();
        var last = _lastNet;
        _lastNet = (received, sent, now);
        if (last is not { } previous || received < previous.Down || sent < previous.Up)
        {
            return (0, 0);
        }

        var seconds = Stopwatch.GetElapsedTime(previous.At, now).TotalSeconds;
        return seconds <= 0 ? (0, 0) : ((received - previous.Down) / seconds, (sent - previous.Up) / seconds);
    }

    /// <summary>Busiest processes since the previous call (the first call has no baseline and reports 0%). Slow: call off the UI thread.</summary>
    public IReadOnlyList<ProcessUsage> TopProcesses(int count)
    {
        var now = Stopwatch.GetTimestamp();
        var elapsed = _lastProcessAt == 0 ? TimeSpan.Zero : Stopwatch.GetElapsedTime(_lastProcessAt, now);
        var times = new Dictionary<int, TimeSpan>();
        var usage = new Dictionary<string, (double Cpu, long Memory)>(StringComparer.OrdinalIgnoreCase);
        foreach (var process in Process.GetProcesses())
        {
            using (process)
            {
                try
                {
                    var cpu = process.TotalProcessorTime;
                    times[process.Id] = cpu;
                    var percent = elapsed > TimeSpan.Zero && _lastProcessTimes.TryGetValue(process.Id, out var before)
                        ? (cpu - before) / elapsed / Environment.ProcessorCount * 100
                        : 0;
                    // One row per app: browsers and Electron apps run dozens of processes.
                    usage[process.ProcessName] = usage.TryGetValue(process.ProcessName, out var sum)
                        ? (sum.Cpu + percent, sum.Memory + process.WorkingSet64)
                        : (percent, process.WorkingSet64);
                }
                catch (Exception e) when (e is InvalidOperationException or System.ComponentModel.Win32Exception)
                {
                    // Exited, or a protected system process.
                }
            }
        }

        _lastProcessTimes = times;
        _lastProcessAt = now;
        return usage
            .Where(entry => entry.Key is not ("Idle" or "System"))
            .OrderByDescending(entry => entry.Value.Cpu)
            .ThenByDescending(entry => entry.Value.Memory)
            .Take(count)
            .Select(entry => new ProcessUsage(entry.Key, Math.Clamp(entry.Value.Cpu, 0, 100), entry.Value.Memory))
            .ToList();
    }

    /// <summary>Free and total bytes of the system drive.</summary>
    public static (long Free, long Total)? SystemDrive()
    {
        try
        {
            var drive = new DriveInfo(Path.GetPathRoot(Environment.SystemDirectory)!);
            return (drive.AvailableFreeSpace, drive.TotalSize);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return null;
        }
    }
}
