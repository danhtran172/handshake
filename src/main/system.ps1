# System controls for the phone remote: master volume (Core Audio), monitor brightness
# (DDC/CI for external screens, WMI for a laptop panel) and the media session that is
# playing right now (Windows GlobalSystemMediaTransportControls, same source as the
# Windows volume flyout), plus the default microphone's mute for the deck. Driven by src/main/system.js: one command per stdin line,
# exactly one JSON line back per command.

$ProgressPreference = 'SilentlyContinue'
$ErrorActionPreference = 'Stop'
# Song titles are UTF-8 both ways (redirected pipes default to the OEM code page)
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
[Console]::InputEncoding = New-Object System.Text.UTF8Encoding $false

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class HsSystem {
  // ------------------------------------------------------------------ volume

  [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}

  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IntPtr devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
  }

  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
  }

  [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IAudioEndpointVolume {
    [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
    [PreserveSig] int GetChannelCount(out uint count);
    [PreserveSig] int SetMasterVolumeLevel(float levelDb, ref Guid context);
    [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
    [PreserveSig] int GetMasterVolumeLevel(out float levelDb);
    [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
    [PreserveSig] int SetChannelVolumeLevel(uint channel, float levelDb, ref Guid context);
    [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
    [PreserveSig] int GetChannelVolumeLevel(uint channel, out float levelDb);
    [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
    [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
    [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
  }

  // Default render endpoint (or default microphone with capture = true), looked up on every
  // call so switching to headphones just works
  static IAudioEndpointVolume Endpoint(bool capture = false) {
    var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumerator();
    IMMDevice device;
    if (enumerator.GetDefaultAudioEndpoint(capture ? 1 : 0, capture ? 0 : 1, out device) != 0 || device == null) return null;
    var iid = typeof(IAudioEndpointVolume).GUID;
    object o;
    if (device.Activate(ref iid, 23, IntPtr.Zero, out o) != 0) return null;
    return o as IAudioEndpointVolume;
  }

  // Returns { volume 0..1, muted 0|1 } or null when there is no output device
  public static float[] GetVolume() {
    var ep = Endpoint();
    if (ep == null) return null;
    float level; bool mute;
    ep.GetMasterVolumeLevelScalar(out level);
    ep.GetMute(out mute);
    return new float[] { level, mute ? 1f : 0f };
  }

  public static void SetVolume(float level) {
    var ep = Endpoint();
    if (ep == null) return;
    var ctx = Guid.Empty;
    ep.SetMasterVolumeLevelScalar(Math.Max(0f, Math.Min(1f, level)), ref ctx);
    // Turning the knob up from silence should be audible
    if (level > 0) ep.SetMute(false, ref ctx);
  }

  public static void SetMute(bool mute) {
    var ep = Endpoint();
    if (ep == null) return;
    var ctx = Guid.Empty;
    ep.SetMute(mute, ref ctx);
  }

  // Microphone for the deck's mute button: -1 = no microphone, 0 = live, 1 = muted
  public static int GetMicMute() {
    var ep = Endpoint(true);
    if (ep == null) return -1;
    bool mute;
    ep.GetMute(out mute);
    return mute ? 1 : 0;
  }

  public static void SetMicMute(bool mute) {
    var ep = Endpoint(true);
    if (ep == null) return;
    var ctx = Guid.Empty;
    ep.SetMute(mute, ref ctx);
  }

  // ------------------------------------------------------------------ WinRT stream -> bytes

  // PowerShell 5.1 cannot see the interfaces of a WinRT stream, so read it as a classic COM IStream
  [DllImport("shcore.dll")]
  static extern int CreateStreamOverRandomAccessStream([MarshalAs(UnmanagedType.IUnknown)] object stream, ref Guid iid, out System.Runtime.InteropServices.ComTypes.IStream result);

  public static byte[] ReadStream(object randomAccessStream, int limit) {
    var iid = new Guid("0000000c-0000-0000-C000-000000000046");
    System.Runtime.InteropServices.ComTypes.IStream s;
    if (CreateStreamOverRandomAccessStream(randomAccessStream, ref iid, out s) != 0 || s == null) return null;
    var ms = new System.IO.MemoryStream();
    var buf = new byte[65536];
    var read = Marshal.AllocHGlobal(4);
    try {
      while (ms.Length < limit) {
        s.Read(buf, buf.Length, read);
        int n = Marshal.ReadInt32(read);
        if (n <= 0) break;
        ms.Write(buf, 0, n);
      }
    } finally {
      Marshal.FreeHGlobal(read);
      Marshal.ReleaseComObject(s);
    }
    return ms.Length < limit ? ms.ToArray() : null;
  }

  // ------------------------------------------------------------------ brightness (DDC/CI)

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct PHYSICAL_MONITOR {
    public IntPtr Handle;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 128)] public string Description;
  }

  delegate bool MonitorEnumProc(IntPtr hMonitor, IntPtr hdc, ref RECT rect, IntPtr data);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc proc, IntPtr data);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("dxva2.dll")] static extern bool GetNumberOfPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, out uint count);
  [DllImport("dxva2.dll")] static extern bool GetPhysicalMonitorsFromHMONITOR(IntPtr hMonitor, uint count, [Out] PHYSICAL_MONITOR[] monitors);
  [DllImport("dxva2.dll")] static extern bool DestroyPhysicalMonitors(uint count, PHYSICAL_MONITOR[] monitors);
  [DllImport("dxva2.dll")] static extern bool GetVCPFeatureAndVCPFeatureReply(IntPtr monitor, byte code, IntPtr type, out uint current, out uint max);
  [DllImport("dxva2.dll")] static extern bool SetVCPFeature(IntPtr monitor, byte code, uint value);

  public class Monitor {
    public string Id;
    public string Name;
    public RECT Rect;
    public int Brightness;
    public int Max;
    public IntPtr Handle;
  }

  static PHYSICAL_MONITOR[][] open = new PHYSICAL_MONITOR[0][];
  static readonly Dictionary<string, Monitor> monitors = new Dictionary<string, Monitor>();

  public static void Init() {
    try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {}
  }

  // Re-enumerates screens and reads brightness (VCP 0x10). Screens without DDC/CI are skipped.
  public static List<Monitor> ScanMonitors() {
    foreach (var arr in open) DestroyPhysicalMonitors((uint)arr.Length, arr);
    var opened = new List<PHYSICAL_MONITOR[]>();
    monitors.Clear();
    var result = new List<Monitor>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr h, IntPtr hdc, ref RECT r, IntPtr d) {
      uint n;
      if (!GetNumberOfPhysicalMonitorsFromHMONITOR(h, out n) || n == 0) return true;
      var arr = new PHYSICAL_MONITOR[n];
      if (!GetPhysicalMonitorsFromHMONITOR(h, n, arr)) return true;
      opened.Add(arr);
      for (int i = 0; i < arr.Length; i++) {
        uint cur, max;
        if (!GetVCPFeatureAndVCPFeatureReply(arr[i].Handle, 0x10, IntPtr.Zero, out cur, out max) || max == 0) continue;
        var m = new Monitor();
        m.Id = string.Format("ddc:{0},{1},{2},{3}:{4}", r.Left, r.Top, r.Right - r.Left, r.Bottom - r.Top, i);
        m.Name = arr[i].Description;
        m.Rect = r;
        m.Brightness = (int)cur;
        m.Max = (int)max;
        m.Handle = arr[i].Handle;
        monitors[m.Id] = m;
        result.Add(m);
      }
      return true;
    }, IntPtr.Zero);
    open = opened.ToArray();
    return result;
  }

  // percent 0..100; scaled to the monitor's own maximum
  public static bool SetBrightness(string id, int percent) {
    Monitor m;
    if (!monitors.TryGetValue(id, out m)) return false;
    var value = (uint)Math.Round(Math.Max(0, Math.Min(100, percent)) * m.Max / 100.0);
    if (!SetVCPFeature(m.Handle, 0x10, value)) return false;
    m.Brightness = (int)value;
    return true;
  }
}
'@

[HsSystem]::Init()

# ------------------------------------------------------------------ media session (WinRT)

$media = $null
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  } | Select-Object -First 1
  function Await($op, [Type]$type) {
    $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
    if (-not $task.Wait(3000)) { throw 'timeout' }
    $task.Result
  }
  $media = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
} catch {
  $media = $null
}

$lastThumbKey = $null

function App-Name([string]$aumid) {
  # "Spotify.exe" / "SpotifyAB.SpotifyMusic_zpdnekdrzrea0!Spotify" / "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"
  if (-not $aumid) { return '' }
  $n = ($aumid -split '!')[-1] -replace '\.exe$', ''
  if ($n -match '\.') { $n = ($n -split '\.')[-1] }
  if ($n -match '^(?i)msedge$') { return 'Edge' }
  if ($n -match '^(?i)chrome$') { return 'Chrome' }
  if ($n -match '^(?i)zunemusic$') { return 'Media Player' }
  return $n
}

function Media-State {
  if (-not $media) { return @{ ev = 'media'; available = $false } }
  $s = $media.GetCurrentSession()
  if (-not $s) { return @{ ev = 'media'; available = $true; playing = $null } }
  $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  $tl = $s.GetTimelineProperties()
  $pb = $s.GetPlaybackInfo()
  $status = [string]$pb.PlaybackStatus
  $position = $tl.Position.TotalSeconds
  # Position is a snapshot taken at LastUpdatedTime; advance it while playing
  if ($status -eq 'Playing' -and $tl.LastUpdatedTime.Year -gt 2000) {
    $position += ([DateTimeOffset]::Now - $tl.LastUpdatedTime).TotalSeconds
  }
  $duration = ($tl.EndTime - $tl.StartTime).TotalSeconds
  if ($duration -gt 0) { $position = [Math]::Min($position, $duration) }
  $c = $pb.Controls
  $out = @{
    ev = 'media'
    available = $true
    playing = @{
      app = App-Name $s.SourceAppUserModelId
      title = [string]$p.Title
      artist = [string]$p.Artist
      album = [string]$p.AlbumTitle
      status = $status.ToLower()
      position = [Math]::Round([Math]::Max(0, $position), 1)
      duration = [Math]::Round([Math]::Max(0, $duration), 1)
      canSeek = [bool]$c.IsPlaybackPositionEnabled
      canNext = [bool]$c.IsNextEnabled
      canPrev = [bool]$c.IsPreviousEnabled
    }
  }
  # Artwork only when the track changes (it is a few tens of KB)
  $key = "$($s.SourceAppUserModelId)|$($p.Title)|$($p.Artist)|$($p.AlbumTitle)"
  $out.playing.thumbKey = $key
  if ($key -ne $script:lastThumbKey) {
    $script:lastThumbKey = $key
    $out.playing.thumb = $null
    if ($p.Thumbnail) {
      try {
        $stream = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
        $bytes = [HsSystem]::ReadStream($stream, 600KB)
        if ($bytes -and $bytes.Length -gt 0) {
          # Content type is not visible either; sniff it (JPEG starts FF D8, PNG 89 50)
          $type = if ($bytes[0] -eq 0xFF) { 'image/jpeg' } else { 'image/png' }
          $out.playing.thumb = "data:$type;base64," + [Convert]::ToBase64String($bytes)
        }
      } catch {}
    }
  }
  return $out
}

function Media-Command([string]$cmd, [string]$arg) {
  $s = if ($media) { $media.GetCurrentSession() } else { $null }
  if (-not $s) { return $false }
  $op = switch ($cmd) {
    'toggle' { $s.TryTogglePlayPauseAsync() }
    'play' { $s.TryPlayAsync() }
    'pause' { $s.TryPauseAsync() }
    'next' { $s.TrySkipNextAsync() }
    'prev' { $s.TrySkipPreviousAsync() }
    'seek' { $s.TryChangePlaybackPositionAsync([long]([double]$arg * 10000000)) }
    default { $null }
  }
  if (-not $op) { return $false }
  return [bool](Await $op ([bool]))
}

# ------------------------------------------------------------------ brightness

function Brightness-State {
  $list = @()
  foreach ($m in [HsSystem]::ScanMonitors()) {
    $list += @{
      id = $m.Id
      name = $m.Name
      rect = @{ x = $m.Rect.Left; y = $m.Rect.Top; width = $m.Rect.Right - $m.Rect.Left; height = $m.Rect.Bottom - $m.Rect.Top }
      brightness = [int][Math]::Round(100.0 * $m.Brightness / $m.Max)
    }
  }
  # Laptop panel: no DDC/CI, brightness goes through WMI instead
  try {
    $w = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightness -ErrorAction Stop | Where-Object Active | Select-Object -First 1
    if ($w) { $list += @{ id = 'wmi'; name = ''; rect = $null; brightness = [int]$w.CurrentBrightness } }
  } catch {}
  return @{ ev = 'brightness'; monitors = @($list) }
}

function Set-Brightness([string]$id, [int]$value) {
  if ($id -eq 'wmi') {
    $m = Get-CimInstance -Namespace root/wmi -ClassName WmiMonitorBrightnessMethods -ErrorAction Stop | Select-Object -First 1
    $null = $m | Invoke-CimMethod -MethodName WmiSetBrightness -Arguments @{ Timeout = [uint32]1; Brightness = [byte]$value }
    return $true
  }
  return [HsSystem]::SetBrightness($id, $value)
}

function Volume-State {
  $v = [HsSystem]::GetVolume()
  if (-not $v) { return @{ ev = 'volume'; available = $false } }
  return @{ ev = 'volume'; available = $true; volume = [Math]::Round($v[0] * 100); muted = [bool]$v[1] }
}

function Mic-State {
  $m = [HsSystem]::GetMicMute()
  return @{ ev = 'mic'; available = ($m -ge 0); muted = ($m -eq 1) }
}

# ------------------------------------------------------------------ command loop

function Reply($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 5))
}

Reply @{ ev = 'ready'; media = [bool]$media }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  $p = $line.Split(' ', 3)
  try {
    switch ($p[0]) {
      'volume' { Reply (Volume-State) }
      'setvol' { [HsSystem]::SetVolume([float]$p[1] / 100); Reply (Volume-State) }
      'mute' { [HsSystem]::SetMute($p[1] -eq '1'); Reply (Volume-State) }
      'mic' { Reply (Mic-State) }
      'micmute' { [HsSystem]::SetMicMute($p[1] -eq '1'); Reply (Mic-State) }
      'media' { Reply (Media-State) }
      'mediacmd' { $ok = Media-Command $p[1] $p[2]; Reply @{ ev = 'mediacmd'; ok = $ok; cmd = $p[1] } }
      'resetthumb' { $script:lastThumbKey = $null; Reply @{ ev = 'ok' } }
      'brightness' { Reply (Brightness-State) }
      'setbright' { $ok = Set-Brightness $p[1] ([int]$p[2]); Reply @{ ev = 'setbright'; ok = $ok; id = $p[1]; brightness = [int]$p[2] } }
      default { Reply @{ ev = 'error'; message = "unknown command $($p[0])" } }
    }
  } catch {
    Reply @{ ev = 'error'; message = $_.Exception.Message; cmd = $p[0] }
  }
}
