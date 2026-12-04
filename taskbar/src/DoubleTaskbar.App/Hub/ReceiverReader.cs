using System.Runtime.InteropServices;
using DoubleTaskbar.Shell;
using Microsoft.Win32.SafeHandles;
using Windows.Devices.Enumeration;

namespace DoubleTaskbar.App.Hub;

/// <summary>
/// Listens to the battery reports of 2.4 GHz receivers (<see cref="ReceiverBattery.Known"/>) on a thread per plugged-in
/// receiver. A device that stopped reporting (mouse off or asleep) drops out after <see cref="Stale"/>.
/// <see cref="Changed"/> is raised on a worker thread.
/// </summary>
public sealed class ReceiverReader : IDisposable
{
    private static readonly TimeSpan Stale = TimeSpan.FromMinutes(2);

    private readonly Dictionary<string, Listener> _listeners = [];
    private readonly object _lock = new();
    private bool _disposed;

    public event Action? Changed;

    /// <summary>The devices heard from lately.</summary>
    public IReadOnlyList<DeviceBattery> Devices
    {
        get
        {
            lock (_lock)
            {
                return _listeners.Values
                    .Where(l => l.Level is not null && DateTime.UtcNow - l.At < Stale)
                    .Select(l => new DeviceBattery($"rx:{l.Path}", l.Spec.Name, l.Spec.Kind, l.Level))
                    .ToList();
            }
        }
    }

    /// <summary>Opens newly plugged receivers; listeners of unplugged ones end on their own.</summary>
    public async Task ScanAsync()
    {
        foreach (var spec in ReceiverBattery.Known)
        {
            // Any product of the vendor: one receiver chip ships under many product ids.
            var selector = "System.Devices.InterfaceClassGuid:=\"{4D1E55B2-F16F-11CF-88CB-001111000030}\""
                + " AND System.Devices.InterfaceEnabled:=System.StructuredQueryType.Boolean#True"
                + $" AND System.DeviceInterface.Hid.UsagePage:={spec.UsagePage} AND System.DeviceInterface.Hid.VendorId:={spec.VendorId}";
            foreach (var info in await DeviceInformation.FindAllAsync(selector))
            {
                lock (_lock)
                {
                    if (_disposed || _listeners.ContainsKey(info.Id))
                    {
                        continue;
                    }

                    var listener = new Listener(info.Id, spec, this);
                    _listeners[info.Id] = listener;
                    listener.Start();
                }
            }
        }
    }

    public void Dispose()
    {
        lock (_lock)
        {
            _disposed = true;
            foreach (var listener in _listeners.Values)
            {
                listener.Stop();
            }

            _listeners.Clear();
        }
    }

    private void Ended(Listener listener)
    {
        lock (_lock)
        {
            if (_listeners.GetValueOrDefault(listener.Path) == listener)
            {
                _listeners.Remove(listener.Path);
            }
        }

        Changed?.Invoke();
    }

    private sealed class Listener(string path, ReceiverBattery spec, ReceiverReader owner)
    {
        private SafeFileHandle? _handle;

        public string Path => path;

        public ReceiverBattery Spec => spec;

        public int? Level { get; private set; }

        public DateTime At { get; private set; }

        public void Start() => new Thread(Run) { IsBackground = true, Name = "receiver battery" }.Start();

        public void Stop() => _handle?.Dispose();

        private void Run()
        {
            try
            {
                // Read-only, shared: the vendor's own driver app keeps working alongside.
                _handle = CreateFile(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, 0, OPEN_EXISTING, 0, 0);
                if (_handle.IsInvalid)
                {
                    return;
                }

                using var stream = new System.IO.FileStream(_handle, System.IO.FileAccess.Read, 1, false);
                var buffer = new byte[Math.Max(64, spec.ReportLength)];
                while (true)
                {
                    var read = stream.Read(buffer, 0, buffer.Length);
                    if (read <= 0)
                    {
                        return;
                    }

                    if (spec.Parse(buffer.AsSpan(0, read)) is { } level)
                    {
                        var changed = level != Level || DateTime.UtcNow - At > Stale / 2;
                        Level = level;
                        At = DateTime.UtcNow;
                        if (changed)
                        {
                            owner.Changed?.Invoke();
                        }
                    }
                }
            }
            catch (Exception)
            {
                // Unplugged, or closed by Stop.
            }
            finally
            {
                owner.Ended(this);
            }
        }

        private const uint GENERIC_READ = 0x80000000;
        private const uint FILE_SHARE_READ = 1, FILE_SHARE_WRITE = 2, OPEN_EXISTING = 3;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern SafeFileHandle CreateFile(string name, uint access, uint share, nint security, uint creation, uint flags, nint template);
    }
}
