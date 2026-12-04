// Injects mouse and keyboard input into Windows from the phone (touch, remote touchpad, remote keyboard).
// Uses one long-lived PowerShell process hosting a tiny C# class (SetCursorPos / mouse_event),
// so no native Node module has to be compiled. Commands are written line by line to stdin.

const { spawn } = require("node:child_process");

const CSHARP = `
using System;
using System.Runtime.InteropServices;
public static class HsInput {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, int data, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr SetProcessDpiAwarenessContext(IntPtr value);
  public static void Init() { try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch {} }
  public static void Move(int x, int y) { SetCursorPos(x, y); }
  public static void Down(int b) { mouse_event(b == 2 ? 0x0008u : b == 1 ? 0x0020u : 0x0002u, 0, 0, 0, UIntPtr.Zero); }
  public static void Up(int b) { mouse_event(b == 2 ? 0x0010u : b == 1 ? 0x0040u : 0x0004u, 0, 0, 0, UIntPtr.Zero); }
  public static void Wheel(int d) { mouse_event(0x0800u, 0, 0, d, UIntPtr.Zero); }
  public static void HWheel(int d) { mouse_event(0x1000u, 0, 0, d, UIntPtr.Zero); }

  // Remote touchpad: move relative to wherever the cursor is, across all screens
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X, Y; }
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  public static void Rel(int dx, int dy) { POINT p; if (GetCursorPos(out p)) SetCursorPos(p.X + dx, p.Y + dy); }

  // One captured window instead of a display: touch coordinates are fractions of the window's
  // visible frame (DWM extended bounds, without the invisible resize border), read on every
  // call so moving or resizing the window while streaming keeps the mapping right
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out RECT rect, int size);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

  static bool Frame(long h, out RECT r) {
    var hwnd = new IntPtr(h);
    if (!IsWindow(hwnd)) { r = new RECT(); return false; }
    if (DwmGetWindowAttribute(hwnd, 9, out r, Marshal.SizeOf(typeof(RECT))) == 0) return true;
    return GetWindowRect(hwnd, out r);
  }

  public static void MoveIn(long h, double nx, double ny) {
    RECT r;
    if (!Frame(h, out r)) return;
    SetCursorPos(r.Left + (int)(nx * (r.Right - r.Left - 1)), r.Top + (int)(ny * (r.Bottom - r.Top - 1)));
  }

  // Trackpad mode: dx/dy are fractions of the window size, and the cursor stays inside it
  public static void RelIn(long h, double fx, double fy) {
    RECT r; POINT p;
    if (!Frame(h, out r) || !GetCursorPos(out p)) return;
    int x = p.X + (int)(fx * (r.Right - r.Left));
    int y = p.Y + (int)(fy * (r.Bottom - r.Top));
    SetCursorPos(Math.Max(r.Left, Math.Min(r.Right - 1, x)), Math.Max(r.Top, Math.Min(r.Bottom - 1, y)));
  }

  // Bring the window up so clicks land on it rather than on whatever covers it
  public static void Focus(long h) {
    var hwnd = new IntPtr(h);
    if (!IsWindow(hwnd)) return;
    if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
    if (GetForegroundWindow() != hwnd) SetForegroundWindow(hwnd);
  }

  // Keyboard through SendInput: virtual keys for shortcuts, KEYEVENTF_UNICODE for typed text
  [StructLayout(LayoutKind.Sequential)] struct KEYBDINPUT { public ushort Vk, Scan; public uint Flags, Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Sequential)] struct MOUSEINPUT { public int Dx, Dy; public uint Data, Flags, Time; public IntPtr Extra; }
  [StructLayout(LayoutKind.Explicit)] struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT Mi; [FieldOffset(0)] public KEYBDINPUT Ki; }
  [StructLayout(LayoutKind.Sequential)] struct INPUT { public uint Type; public INPUTUNION U; }
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, INPUT[] inputs, int size);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint type);

  static INPUT KeyInput(ushort vk, ushort scan, uint flags) {
    var i = new INPUT();
    i.Type = 1;
    i.U.Ki.Vk = vk;
    i.U.Ki.Scan = scan;
    i.U.Ki.Flags = flags;
    return i;
  }

  static bool Extended(int vk) {
    return (vk >= 0x21 && vk <= 0x2E) || vk == 0x5B || vk == 0x5C || vk == 0x5D || vk == 0x6F || vk == 0x90 || vk == 0xA3 || vk == 0xA5;
  }

  public static void Key(int vk, bool down) {
    uint flags = (down ? 0u : 0x0002u) | (Extended(vk) ? 0x0001u : 0u);
    var inputs = new INPUT[] { KeyInput((ushort)vk, (ushort)MapVirtualKey((uint)vk, 0), flags) };
    SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void Text(string base64) {
    var text = System.Text.Encoding.UTF8.GetString(Convert.FromBase64String(base64));
    var list = new System.Collections.Generic.List<INPUT>();
    foreach (char c in text) {
      if (c == (char)13) continue;
      if (c == (char)10 || c == (char)9) {
        ushort vk = (ushort)(c == (char)10 ? 0x0D : 0x09);
        list.Add(KeyInput(vk, 0, 0));
        list.Add(KeyInput(vk, 0, 0x0002u));
        continue;
      }
      list.Add(KeyInput(0, c, 0x0004u));
      list.Add(KeyInput(0, c, 0x0004u | 0x0002u));
    }
    if (list.Count > 0) SendInput((uint)list.Count, list.ToArray(), Marshal.SizeOf(typeof(INPUT)));
  }
}`;

const LOOP = `
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
${CSHARP}
'@
[HsInput]::Init()
[Console]::Out.WriteLine('ready')
while ($true) {
  $l = [Console]::In.ReadLine()
  if ($l -eq $null) { break }
  $p = $l.Split(' ')
  switch ($p[0]) {
    'm' { [HsInput]::Move([int]$p[1], [int]$p[2]) }
    'd' { [HsInput]::Down([int]$p[1]) }
    'u' { [HsInput]::Up([int]$p[1]) }
    'w' { [HsInput]::Wheel([int]$p[1]) }
    'h' { [HsInput]::HWheel([int]$p[1]) }
    'r' { [HsInput]::Rel([int]$p[1], [int]$p[2]) }
    'k' { [HsInput]::Key([int]$p[1], $p[2] -eq '1') }
    't' { [HsInput]::Text($p[1]) }
    'M' { [HsInput]::MoveIn([long]$p[1], [double]$p[2], [double]$p[3]) }
    'R' { [HsInput]::RelIn([long]$p[1], [double]$p[2], [double]$p[3]) }
    'f' { [HsInput]::Focus([long]$p[1]) }
  }
}`;

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

class InputInjector {
  constructor() {
    this.proc = null;
    this.ready = false;
    this.queue = [];
  }

  start() {
    if (process.platform !== "win32" || this.proc) return;
    const encoded = Buffer.from(LOOP, "utf16le").toString("base64");
    this.proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.on("data", (d) => {
      if (!this.ready && d.toString().includes("ready")) {
        this.ready = true;
        for (const line of this.queue.splice(0)) this.proc.stdin.write(line);
      }
    });
    this.proc.stderr.on("data", (d) => {
      const text = d.toString().trim();
      if (text && !text.startsWith("#< CLIXML")) console.error("[input]", text);
    });
    this.proc.on("exit", () => {
      this.proc = null;
      this.ready = false;
    });
  }

  write(line) {
    if (!this.proc) this.start();
    if (!this.proc) return;
    if (this.ready) this.proc.stdin.write(line + "\n");
    else this.queue.push(line + "\n");
  }

  move(x, y) {
    this.write(`m ${Math.round(x)} ${Math.round(y)}`);
  }

  down(button = 0) {
    this.write(`d ${button}`);
  }

  up(button = 0) {
    this.write(`u ${button}`);
  }

  wheel(delta) {
    this.write(`w ${Math.round(delta)}`);
  }

  hwheel(delta) {
    this.write(`h ${Math.round(delta)}`);
  }

  rel(dx, dy) {
    this.write(`r ${Math.round(dx)} ${Math.round(dy)}`);
  }

  // hwnd: window handle (number) of a single captured window; nx/ny/fx/fy: fractions of its size
  moveIn(hwnd, nx, ny) {
    this.write(`M ${hwnd} ${clamp01(nx).toFixed(5)} ${clamp01(ny).toFixed(5)}`);
  }

  relIn(hwnd, fx, fy) {
    if (Number.isFinite(fx) && Number.isFinite(fy)) this.write(`R ${hwnd} ${fx.toFixed(5)} ${fy.toFixed(5)}`);
  }

  focus(hwnd) {
    this.write(`f ${hwnd}`);
  }

  key(vk, down) {
    this.write(`k ${vk & 0xff} ${down ? 1 : 0}`);
  }

  text(str) {
    if (str) this.write(`t ${Buffer.from(str, "utf8").toString("base64")}`);
  }

  stop() {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
  }
}

module.exports = { InputInjector };
