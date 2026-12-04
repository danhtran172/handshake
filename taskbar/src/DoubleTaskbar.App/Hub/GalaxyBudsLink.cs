using DoubleTaskbar.Shell;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Rfcomm;
using Windows.Networking.Sockets;
using Windows.Storage.Streams;

namespace DoubleTaskbar.App.Hub;

/// <summary>
/// Keeps an RFCOMM connection to one pair of connected Galaxy Buds and listens for their status messages, which carry
/// the level of each bud and of the case. Reconnects after a drop; gives up on buds that have no such service.
/// <see cref="Changed"/> is raised on a worker thread.
/// </summary>
public sealed class GalaxyBudsLink : IDisposable
{
    private static readonly TimeSpan RetryDelay = TimeSpan.FromSeconds(30);

    private readonly ulong _address;
    private readonly CancellationTokenSource _cancel = new();
    private StreamSocket? _socket;

    public GalaxyBudsLink(ulong address)
    {
        _address = address;
        _ = Task.Run(RunAsync);
    }

    public GalaxyBudsProtocol.Status? Latest { get; private set; }

    public event Action? Changed;

    public void Dispose()
    {
        _cancel.Cancel();
        _socket?.Dispose();
    }

    private async Task RunAsync()
    {
        var token = _cancel.Token;
        while (!token.IsCancellationRequested)
        {
            try
            {
                using var device = await BluetoothDevice.FromBluetoothAddressAsync(_address);
                if (device is null)
                {
                    return;
                }

                var services = await device.GetRfcommServicesForIdAsync(
                    RfcommServiceId.FromUuid(GalaxyBudsProtocol.ServiceId), BluetoothCacheMode.Uncached);
                if (services.Services.Count == 0)
                {
                    // Not a model that speaks this protocol: Windows' single level is all there is.
                    return;
                }

                var service = services.Services[0];
                using var socket = new StreamSocket();
                _socket = socket;
                await socket.ConnectAsync(service.ConnectionHostName, service.ConnectionServiceName);
                await ReadAsync(socket, token);
            }
            catch (Exception) when (!token.IsCancellationRequested)
            {
                // Out of range, connection refused (their own app holds it), buds in the case...
            }
            catch (Exception)
            {
                return;
            }
            finally
            {
                _socket = null;
            }

            try
            {
                await Task.Delay(RetryDelay, token);
            }
            catch (OperationCanceledException)
            {
                return;
            }
        }
    }

    private async Task ReadAsync(StreamSocket socket, CancellationToken token)
    {
        var buffer = new List<byte>();
        using var reader = new DataReader(socket.InputStream) { InputStreamOptions = InputStreamOptions.Partial };
        while (!token.IsCancellationRequested)
        {
            var read = await reader.LoadAsync(1024).AsTask(token);
            if (read == 0)
            {
                return; // closed by the buds
            }

            var bytes = new byte[read];
            reader.ReadBytes(bytes);
            buffer.AddRange(bytes);
            foreach (var frame in GalaxyBudsProtocol.Drain(buffer))
            {
                if (GalaxyBudsProtocol.ParseStatus(frame) is { } status && status != Latest)
                {
                    Latest = status;
                    Changed?.Invoke();
                }
            }
        }
    }
}
