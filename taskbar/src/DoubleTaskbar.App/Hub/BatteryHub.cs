using System.Windows.Threading;
using DoubleTaskbar.Shell;
using Windows.Devices.Bluetooth;
using Windows.Devices.Enumeration;
using Windows.Devices.Enumeration.Pnp;
using Windows.Gaming.Input;

namespace DoubleTaskbar.App.Hub;

/// <summary>
/// Battery of this PC and of every wireless device connected to it, for the battery hub popup:
/// <list type="bullet">
/// <item>Bluetooth devices (classic and LE) through the level Windows keeps on their device node, the same one the
/// Settings app shows. Only devices connected now count: Windows keeps the last level of a gone device.</item>
/// <item>Galaxy Buds: a level per bud and for the case, read from the buds themselves (<see cref="GalaxyBudsLink"/>).</item>
/// <item>AirPods and Beats: per bud and case from their BLE advertisement (<see cref="AirPodsScanner"/>).</item>
/// <item>Mice on a 2.4 GHz receiver that reports their level (<see cref="ReceiverReader"/>).</item>
/// <item>Game controllers through Windows.Gaming.Input (Xbox controllers, also on the Xbox Wireless adapter).</item>
/// </list>
/// Create on the UI thread; <see cref="Changed"/> is raised there.
/// </summary>
public sealed class BatteryHub : IDisposable
{
    private static readonly TimeSpan PollInterval = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan FreshEnough = TimeSpan.FromSeconds(5);

    private const string BatteryKey = "{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2";
    private const string AepIdKey = "{3B2CE006-5E61-4FDE-BAB8-9B8AAC9B26DF} 8";
    private const string AddressKey = "{2BD67D8B-8BEB-48D5-87E0-6CDA3428040A} 1";
    private const string ClassOfDeviceKey = "{2BD67D8B-8BEB-48D5-87E0-6CDA3428040A} 10";
    private const string CategoryKey = "{78C34FC8-104A-4ACA-9EA4-524D52996E57} 90";
    private const string HardwareIdsKey = "System.Devices.HardwareIds";
    private const string PresentFilter = "System.Devices.Present:=System.StructuredQueryType.Boolean#True";

    private readonly Dispatcher _dispatcher = Dispatcher.CurrentDispatcher;
    private readonly DispatcherTimer _timer;
    private readonly Dictionary<ulong, GalaxyBudsLink> _buds = [];
    private readonly AirPodsScanner _airPods = new();
    private readonly ReceiverReader _receivers = new();
    private bool _refreshing;
    private DateTime _lastRefresh;

    public BatteryHub()
    {
        _timer = new DispatcherTimer(PollInterval, DispatcherPriority.Background, (_, _) => Refresh(), _dispatcher);
        _airPods.Changed += () => _dispatcher.InvokeAsync(Publish);
        _receivers.Changed += () => _dispatcher.InvokeAsync(Publish);
        try
        {
            // The list fills in asynchronously after the first access, so touch it early.
            _ = RawGameController.RawGameControllers;
            RawGameController.RawGameControllerAdded += (_, _) => _dispatcher.InvokeAsync(Refresh);
            RawGameController.RawGameControllerRemoved += (_, _) => _dispatcher.InvokeAsync(Refresh);
        }
        catch (Exception)
        {
            // No Windows.Gaming.Input (N editions without the media pack): no controllers.
        }

        Refresh();
    }

    /// <summary>This PC first (when it has a battery), then the devices, by name.</summary>
    public IReadOnlyList<DeviceBattery> Devices { get; private set; } = [];

    /// <summary>Wireless devices only, without this PC.</summary>
    public IEnumerable<DeviceBattery> Wireless => Devices.Where(device => device.Kind != DeviceKind.Laptop);

    public event Action? Changed;

    private IReadOnlyList<DeviceBattery> _scanned = [];

    public void Dispose()
    {
        _timer.Stop();
        _airPods.Dispose();
        _receivers.Dispose();
        foreach (var link in _buds.Values)
        {
            link.Dispose();
        }
    }

    /// <summary>Reads again now unless a read just finished (the popup opening calls this).</summary>
    public void RefreshSoon()
    {
        if (DateTime.UtcNow - _lastRefresh > FreshEnough)
        {
            Refresh();
        }
    }

    private async void Refresh()
    {
        if (_refreshing)
        {
            return;
        }

        _refreshing = true;
        try
        {
            var bluetooth = await Task.Run(ReadBluetoothAsync);
            await Task.Run(_receivers.ScanAsync);
            _scanned = bluetooth.Concat(ReadControllers()).ToList();
            _lastRefresh = DateTime.UtcNow;
            UpdateLinks(bluetooth);
            Publish();
        }
        catch (Exception e)
        {
            Console.Error.WriteLine($"battery hub: {e.Message}");
        }
        finally
        {
            _refreshing = false;
        }
    }

    // Puts the per-bud levels over what Windows reports, and this PC in front.
    private void Publish()
    {
        var devices = new List<DeviceBattery>();
        if (BatteryState.Read() is { } pc)
        {
            devices.Add(new DeviceBattery("pc", "Máy này", DeviceKind.Laptop, pc.Percent, pc.IsCharging || pc.IsPluggedIn));
        }

        var airPodsUsed = false;
        foreach (var device in _scanned.Concat(_receivers.Devices).OrderBy(device => device.Name, StringComparer.CurrentCultureIgnoreCase))
        {
            var shown = device;
            if (ulong.TryParse(device.Id, System.Globalization.NumberStyles.HexNumber, null, out var address)
                && _buds.GetValueOrDefault(address)?.Latest is { } status)
            {
                shown = device with { Left = status.Left, Right = status.Right, Case = status.Case };
            }
            else if (!airPodsUsed && IsApple(device.Name) && _airPods.Latest is { } pods)
            {
                airPodsUsed = true;
                shown = pods.IsHeadphones
                    ? device with { Percent = pods.Left ?? pods.Right ?? device.Percent }
                    : device with
                    {
                        Kind = DeviceKind.Earbuds,
                        Left = pods.Left,
                        Right = pods.Right,
                        Case = pods.Case,
                        LeftCharging = pods.LeftCharging,
                        RightCharging = pods.RightCharging,
                        CaseCharging = pods.CaseCharging,
                    };
            }

            devices.Add(shown);
        }

        if (!devices.SequenceEqual(Devices))
        {
            Devices = devices;
            Changed?.Invoke();
        }
    }

    // One link per connected pair of Galaxy Buds, one scanner while Apple earbuds are connected.
    private void UpdateLinks(IReadOnlyList<DeviceBattery> bluetooth)
    {
        var wanted = new HashSet<ulong>();
        foreach (var device in bluetooth.Where(device => _samsung.Contains(device.Id)))
        {
            if (ulong.TryParse(device.Id, System.Globalization.NumberStyles.HexNumber, null, out var address))
            {
                wanted.Add(address);
            }
        }

        foreach (var gone in _buds.Keys.Where(address => !wanted.Contains(address)).ToList())
        {
            _buds[gone].Dispose();
            _buds.Remove(gone);
        }

        foreach (var address in wanted.Where(address => !_buds.ContainsKey(address)))
        {
            var link = new GalaxyBudsLink(address);
            link.Changed += () => _dispatcher.InvokeAsync(Publish);
            _buds[address] = link;
        }

        _airPods.Enabled = bluetooth.Any(device => IsApple(device.Name));
    }

    private static bool IsApple(string name) =>
        name.Contains("AirPods", StringComparison.OrdinalIgnoreCase) || name.Contains("Beats", StringComparison.OrdinalIgnoreCase);

    // Ids (Bluetooth addresses) of connected Samsung earbuds, filled by ReadBluetoothAsync on the worker thread and read
    // on the UI thread once it is done.
    private HashSet<string> _samsung = [];

    private async Task<IReadOnlyList<DeviceBattery>> ReadBluetoothAsync()
    {
        // Connected endpoints, classic and LE: their id is what the device node keeps in AepIdKey.
        var connected = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var selector in new[]
        {
            BluetoothDevice.GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus.Connected),
            BluetoothLEDevice.GetDeviceSelectorFromConnectionStatus(BluetoothConnectionStatus.Connected),
        })
        {
            foreach (var endpoint in await DeviceInformation.FindAllAsync(selector))
            {
                connected[endpoint.Id] = endpoint.Name;
            }
        }

        var samsung = new HashSet<string>();
        var devices = new Dictionary<string, DeviceBattery>();
        if (connected.Count > 0)
        {
            var nodes = await PnpObject.FindAllAsync(
                PnpObjectType.Device,
                [BatteryKey, AepIdKey, AddressKey, ClassOfDeviceKey, CategoryKey, HardwareIdsKey, "System.ItemNameDisplay"],
                PresentFilter);
            foreach (var node in nodes)
            {
                var p = node.Properties;
                if (p.GetValueOrDefault(BatteryKey) is not byte level || level > 100
                    || p.GetValueOrDefault(AepIdKey) is not string aep || !connected.TryGetValue(aep, out var endpointName))
                {
                    continue;
                }

                var address = p.GetValueOrDefault(AddressKey) as string ?? aep;
                var name = BatteryLevels.CleanName(
                    !string.IsNullOrWhiteSpace(endpointName) ? endpointName : p.GetValueOrDefault("System.ItemNameDisplay") as string ?? "Thiết bị");
                var kind = BatteryLevels.KindOf(name, p.GetValueOrDefault(CategoryKey) as string[], p.GetValueOrDefault(ClassOfDeviceKey) as uint?);
                // A device has several nodes (one per profile); keep the first with a level.
                if (devices.TryAdd(address, new DeviceBattery(address, name, kind, level))
                    && kind == DeviceKind.Earbuds
                    && p.GetValueOrDefault(HardwareIdsKey) is string[] ids
                    && ids.Any(id => id.Contains($"VID&0001{GalaxyBudsProtocol.SamsungVendorId:X4}", StringComparison.OrdinalIgnoreCase)))
                {
                    samsung.Add(address);
                }
            }

            // Apple earbuds often report no level to Windows at all: list them anyway, the advertisement fills them in.
            foreach (var (aep, name) in connected)
            {
                if (IsApple(name) && !devices.Values.Any(device => device.Name == name))
                {
                    devices[aep] = new DeviceBattery(aep, name, BatteryLevels.KindOf(name, null, null), null);
                }
            }
        }

        _samsung = samsung;
        return devices.Values.ToList();
    }

    private static IEnumerable<DeviceBattery> ReadControllers()
    {
        IReadOnlyList<RawGameController> controllers;
        try
        {
            controllers = RawGameController.RawGameControllers;
        }
        catch (Exception)
        {
            yield break;
        }

        foreach (var controller in controllers)
        {
            if (!controller.IsWireless || controller.TryGetBatteryReport() is not { } report
                || report.RemainingCapacityInMilliwattHours is not { } left || report.FullChargeCapacityInMilliwattHours is not { } full || full <= 0)
            {
                continue;
            }

            var name = string.IsNullOrWhiteSpace(controller.DisplayName) ? "Tay cầm" : controller.DisplayName;
            yield return new DeviceBattery(
                $"pad:{controller.NonRoamableId}", name, DeviceKind.Gamepad, Math.Clamp(left * 100 / full, 0, 100),
                report.Status == Windows.System.Power.BatteryStatus.Charging);
        }
    }
}
