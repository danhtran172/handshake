// USB cable link for Android phones, detected on plug-in. Needs USB debugging on the phone and adb on the PC
// (npm run usb:setup, or an Android SDK that is already there).
//
//  - `adb track-devices` reports every phone that is plugged in, unplugged or authorized.
//  - For each authorized phone: `adb reverse tcp:7420 tcp:<usb port>` so 127.0.0.1:7420 on the phone reaches
//    the hub's USB listener through the cable (no Wi-Fi, no firewall prompt).
//  - Then, if allowed, open Handshake on the phone with the pairing code: the Android app when it is
//    installed (it also gets the LAN address, to fall back to Wi-Fi when the cable comes out), else the
//    browser. The cable is the trust: a phone only reaches here after the user allowed this PC to debug it.

const { spawn, execFile } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const PHONE_PORT = 7420; // port on the phone side of `adb reverse`
const APP_ID = "app.handshake.android";
const ROOT = path.join(__dirname, "..", "..");

function findAdb() {
  const local = process.env.LOCALAPPDATA || "";
  const candidates = [
    path.join(ROOT, "adb", "platform-tools", "adb.exe"),
    path.join(ROOT, "..", "android-toolchain", "sdk", "platform-tools", "adb.exe"),
    process.env.ANDROID_HOME && path.join(process.env.ANDROID_HOME, "platform-tools", "adb.exe"),
    process.env.ANDROID_SDK_ROOT && path.join(process.env.ANDROID_SDK_ROOT, "platform-tools", "adb.exe"),
    local && path.join(local, "Android", "Sdk", "platform-tools", "adb.exe"),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  if (found) return found;
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const p = path.join(dir, process.platform === "win32" ? "adb.exe" : "adb");
    if (dir && fs.existsSync(p)) return p;
  }
  return null;
}

class UsbLink extends EventEmitter {
  // target(): { usbPort, token, lan: "ip:port" | "" } of the running hub
  constructor({ target, apk }) {
    super();
    this.target = target;
    this.apk = apk; // dist/Handshake-android.apk, offered when the app is not on the phone
    this.adb = null;
    this.autoOpen = true;
    this.devices = new Map(); // serial -> { serial, state, model, linked, app, error }
    this.tracker = null;
    this.retryTimer = null;
    this.stopped = false;
  }

  start() {
    this.stopped = false;
    this.adb = findAdb();
    if (!this.adb) {
      // Check again later: npm run usb:setup may run while the app is open
      this.retryTimer = setTimeout(() => this.start(), 15000);
      return this.changed();
    }
    this.track();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.tracker?.kill();
    this.tracker = null;
  }

  status() {
    return {
      adb: !!this.adb,
      autoOpen: this.autoOpen,
      apk: !!(this.apk && fs.existsSync(this.apk)),
      devices: [...this.devices.values()],
    };
  }

  changed() {
    this.emit("change", this.status());
  }

  // `adb track-devices` streams the device list on every change: 4 hex digits of length, then "serial\tstate\n" lines
  track() {
    const proc = spawn(this.adb, ["track-devices"], { windowsHide: true });
    this.tracker = proc;
    let buf = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buf += chunk;
      while (buf.length >= 4) {
        const len = parseInt(buf.slice(0, 4), 16);
        if (!Number.isFinite(len) || buf.length < 4 + len) break;
        this.onList(buf.slice(4, 4 + len));
        buf = buf.slice(4 + len);
      }
    });
    proc.on("error", (err) => console.error("[usb]", err.message));
    proc.on("exit", () => {
      if (this.tracker !== proc) return;
      this.tracker = null;
      // adb server restarted (another tool with a different adb version kills it): follow it again
      if (!this.stopped) this.retryTimer = setTimeout(() => this.start(), 3000);
    });
  }

  onList(text) {
    const seen = new Set();
    for (const line of text.split("\n")) {
      const [serial, state] = line.trim().split(/\s+/);
      if (!serial || !state) continue;
      seen.add(serial);
      const old = this.devices.get(serial);
      if (old && old.state === state) continue;
      const dev = { serial, state, model: old?.model || "", linked: false, app: old?.app ?? null, error: null };
      this.devices.set(serial, dev);
      if (state === "device") this.link(dev, this.autoOpen).catch((err) => this.fail(dev, err));
    }
    for (const serial of this.devices.keys()) if (!seen.has(serial)) this.devices.delete(serial);
    this.changed();
  }

  fail(dev, err) {
    dev.error = String(err.message || err).split("\n")[0].slice(0, 160);
    console.error("[usb]", dev.serial, dev.error);
    this.changed();
  }

  run(serial, args, timeout = 15000) {
    return new Promise((resolve, reject) => {
      execFile(this.adb, ["-s", serial, ...args], { windowsHide: true, timeout }, (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message).trim()));
        resolve(stdout.trim());
      });
    });
  }

  // Tunnel the hub through the cable, then open Handshake on the phone when `open` is set
  async link(dev, open) {
    const { usbPort } = this.target();
    if (!usbPort) throw new Error("Cổng USB của Handshake chưa mở");
    await this.run(dev.serial, ["reverse", `tcp:${PHONE_PORT}`, `tcp:${usbPort}`]);
    dev.linked = true;
    dev.error = null;
    if (!dev.model) dev.model = await this.run(dev.serial, ["shell", "getprop", "ro.product.model"]).catch(() => "");
    dev.app = /package:/.test(await this.run(dev.serial, ["shell", "pm", "path", APP_ID]).catch(() => ""));
    this.changed();
    if (open) await this.open(dev.serial);
  }

  async open(serial) {
    const dev = this.devices.get(serial);
    if (!dev || dev.state !== "device") throw new Error("Điện thoại chưa sẵn sàng");
    if (!dev.linked) return this.link(dev, true);
    const { token, lan } = this.target();
    const base = `http://127.0.0.1:${PHONE_PORT}/?k=${token}`;
    // The device shell splits on spaces and treats & as a separator: quote the URL (hex token and ip:port only)
    if (dev.app) {
      const url = lan ? `${base}&lan=${lan}` : base;
      await this.run(serial, ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-n", `${APP_ID}/.MainActivity`, "-d", `'${url}'`]);
    } else {
      // No app: the default browser. 127.0.0.1 is a secure context there, so even Butz's microphone works
      await this.run(serial, ["shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", `'${base}'`]);
    }
  }

  async install(serial) {
    const dev = this.devices.get(serial);
    if (!dev || dev.state !== "device") throw new Error("Điện thoại chưa sẵn sàng");
    if (!this.apk || !fs.existsSync(this.apk)) throw new Error("Chưa có APK (npm run android:build)");
    await this.run(serial, ["install", "-r", this.apk], 120000);
    dev.app = true;
    this.changed();
    await this.open(serial);
  }

  setAutoOpen(on) {
    this.autoOpen = !!on;
    this.changed();
  }
}

module.exports = { UsbLink, PHONE_PORT };
