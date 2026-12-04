// DoubleTaskbar feature (taskbar/, C#/WPF). Runs hs-taskbar.exe --hosted in the background, which puts a bar on
// every secondary taskbar (tray icons, machine status, notifications), and relays its JSON-lines stdout. The
// process exits on its own when its stdin closes.

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const ROOT = path.join(__dirname, "..", "..");
const APP_BIN = path.join(ROOT, "taskbar", "src", "DoubleTaskbar.App", "bin");
/** What the bars show, item by item; the defaults match hs-taskbar's own BarOptions. */
const DEFAULT_OPTIONS = {
  tray: true,
  overflow: true,
  cpu: true,
  ram: true,
  net: true,
  battery: true,
  volume: true,
  notifications: true,
  toasts: true,
  hub: true,
  lowBattery: true,
};
/** Covered by the old single "status" switch. */
const STATUS_KEYS = ["cpu", "ram", "net", "battery", "volume"];

const CANDIDATES = [
  path.join(ROOT, "taskbar", "bin", "hs-taskbar.exe"), // published build
  // The TFM names the Windows SDK version the WinRT notification listener needs.
  path.join(APP_BIN, "Release", "net10.0-windows10.0.19041.0", "hs-taskbar.exe"),
  path.join(APP_BIN, "Debug", "net10.0-windows10.0.19041.0", "hs-taskbar.exe"),
];

class Taskbar extends EventEmitter {
  constructor() {
    super();
    this.exe = CANDIDATES.find((p) => fs.existsSync(p)) || null;
    this.proc = null;
    this.last = null; // latest "taskbars" event, so a reloaded window can catch up
    this.bars = null; // latest "bars" count
    this.access = null; // notification access: "allowed", "denied" or "unspecified"
    this.notes = null; // newest notifications [{ app, title, body, time }], for Butz ("đọc thông báo")
    this.devices = null; // battery hub: connected wireless devices [{ name, kind, percent, charging, left, right, case }]
    this.options = { ...DEFAULT_OPTIONS };
  }

  get available() {
    return !!this.exe;
  }

  get running() {
    return !!this.proc;
  }

  status() {
    const running = this.running;
    return {
      available: this.available,
      running,
      last: running ? this.last : null,
      bars: running ? this.bars : null,
      access: running ? this.access : null,
      options: this.options,
    };
  }

  start() {
    if (!this.exe || this.proc) return !!this.proc;
    const proc = spawn(this.exe, ["--hosted"], { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;
    let buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let evt;
        try {
          evt = JSON.parse(line);
        } catch {
          evt = { event: "text", text: line };
        }
        if (evt.event === "taskbars") this.last = evt;
        if (evt.event === "bars") this.bars = evt.count;
        if (evt.event === "notifications") this.access = evt.access;
        if (evt.event === "notification-list") this.notes = evt.items;
        if (evt.event === "devices") this.devices = evt.items;
        this.emit("event", evt);
      }
    });
    this.send(`options ${JSON.stringify(this.options)}`);
    proc.stderr.on("data", (d) => this.emit("event", { event: "stderr", text: d.toString().trim() }));
    proc.on("error", (err) => this.emit("event", { event: "error", message: err.message }));
    proc.stdin.on("error", () => {}); // it may exit before reading everything
    proc.on("close", (code) => {
      if (this.proc === proc) {
        this.proc = null;
        this.bars = this.access = this.notes = this.devices = null;
      }
      this.emit("event", { event: "exit", code });
    });
    return true;
  }

  stop() {
    const proc = this.proc;
    if (!proc) return;
    proc.stdin.end();
    setTimeout(() => proc.exitCode == null && proc.kill(), 2000);
  }

  /** Sets what the bars show; kept for the next start when not running. */
  setOptions(options) {
    const next = { ...DEFAULT_OPTIONS };
    for (const key of Object.keys(DEFAULT_OPTIONS)) {
      for (const source of [this.options, options]) if (typeof source[key] === "boolean") next[key] = source[key];
    }
    // Settings saved before each item had its own switch.
    if (options.status === false) for (const key of STATUS_KEYS) next[key] = false;
    this.options = next;
    this.send(`options ${JSON.stringify(this.options)}`);
    return this.options;
  }

  /** Opens DoubleTaskbar's own window (taskbar list and flyouts). */
  show() {
    return this.send("show");
  }

  /** Shows a sample low-battery notification (Windows toast from the tray battery icon). */
  testBattery() {
    return this.send("test-battery");
  }

  /** Shows a sample of the new-notification popup above a secondary taskbar. */
  testToast() {
    return this.send("test-toast");
  }

  send(line) {
    if (!this.proc) return false;
    this.proc.stdin.write(line + "\n");
    return true;
  }
}

module.exports = { Taskbar };
