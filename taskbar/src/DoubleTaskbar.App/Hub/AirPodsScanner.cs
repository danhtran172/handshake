using DoubleTaskbar.Shell;
using Windows.Devices.Bluetooth.Advertisement;

namespace DoubleTaskbar.App.Hub;

/// <summary>
/// Listens (passively) for the proximity message AirPods and Beats advertise, while Apple earbuds are connected.
/// Only strong signals count, so a neighbour's AirPods do not show: the earbuds connected to this PC are close to it.
/// <see cref="Changed"/> is raised on a worker thread.
/// </summary>
public sealed class AirPodsScanner : IDisposable
{
    private const short MinSignal = -65;
    private static readonly TimeSpan Stale = TimeSpan.FromSeconds(20);

    private readonly BluetoothLEAdvertisementWatcher _watcher = new() { ScanningMode = BluetoothLEScanningMode.Passive };
    private (AppleProximity Data, short Signal, DateTime At)? _latest;
    private bool _enabled;

    public AirPodsScanner()
    {
        _watcher.Received += OnAdvertisement;
    }

    public AppleProximity? Latest => _latest is { } latest && DateTime.UtcNow - latest.At < Stale ? latest.Data : null;

    public event Action? Changed;

    public bool Enabled
    {
        get => _enabled;
        set
        {
            if (value == _enabled)
            {
                return;
            }

            _enabled = value;
            try
            {
                if (value)
                {
                    _watcher.Start();
                }
                else
                {
                    _watcher.Stop();
                    _latest = null;
                }
            }
            catch (Exception)
            {
                // Bluetooth off or no LE radio.
            }
        }
    }

    public void Dispose()
    {
        _watcher.Received -= OnAdvertisement;
        Enabled = false;
    }

    private void OnAdvertisement(BluetoothLEAdvertisementWatcher sender, BluetoothLEAdvertisementReceivedEventArgs args)
    {
        if (args.RawSignalStrengthInDBm < MinSignal)
        {
            return;
        }

        foreach (var section in args.Advertisement.GetManufacturerDataByCompanyId(AppleProximity.AppleCompanyId))
        {
            var bytes = new byte[section.Data.Length];
            using (var reader = Windows.Storage.Streams.DataReader.FromBuffer(section.Data))
            {
                reader.ReadBytes(bytes);
            }

            if (AppleProximity.Parse(bytes) is not { } data)
            {
                continue;
            }

            // The strongest nearby pair wins; an older reading gives way after a few seconds.
            var now = DateTime.UtcNow;
            if (_latest is { } old && old.Data == data)
            {
                _latest = (data, args.RawSignalStrengthInDBm, now);
                continue;
            }

            if (_latest is not { } prev || args.RawSignalStrengthInDBm >= prev.Signal - 5 || now - prev.At > TimeSpan.FromSeconds(5))
            {
                _latest = (data, args.RawSignalStrengthInDBm, now);
                Changed?.Invoke();
            }
        }
    }
}
