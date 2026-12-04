// System controls for the phone remote (volume, microphone mute, monitor brightness, now playing), backed by
// one long-lived PowerShell process running system.ps1. Commands are answered strictly in
// order, one JSON line each; while one is in flight, newer commands with the same key replace
// older queued ones, so turning a knob quickly never builds up a backlog (DDC/CI is slow).

const { spawn } = require("node:child_process");
const path = require("node:path");
const { EventEmitter } = require("node:events");

const SCRIPT = path.join(__dirname, "system.ps1");

class SystemControls extends EventEmitter {
  constructor() {
    super();
    this.proc = null;
    this.ready = false;
    this.busy = false;
    this.queue = []; // [{ key, line }]
    this.volume = null;
    this.mic = null; // { muted } or null without a microphone
    this.media = null; // latest "playing" object, thumb included
    this.monitors = [];
  }

  start() {
    if (process.platform !== "win32" || this.proc) return;
    const proc = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", SCRIPT], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc = proc;
    let buffer = "";
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) this.onLine(line);
      }
    });
    proc.stdin.on("error", () => {});
    proc.stderr.on("data", (d) => {
      const text = d.toString().trim();
      if (text && !text.startsWith("#< CLIXML")) console.error("[system]", text);
    });
    proc.on("exit", () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.ready = false;
      this.busy = false;
    });
  }

  stop() {
    this.proc?.stdin.end();
    this.proc?.kill();
    this.proc = null;
    this.ready = false;
  }

  onLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.ev === "ready") {
      this.ready = true;
      return this.next();
    }
    this.busy = false;
    switch (msg.ev) {
      case "volume":
        this.volume = msg.available ? { volume: msg.volume, muted: msg.muted } : null;
        this.emit("volume", this.volume);
        break;
      case "mic":
        this.mic = msg.available ? { muted: msg.muted } : null;
        this.emit("mic", this.mic);
        break;
      case "media": {
        const p = msg.playing;
        if (p && !("thumb" in p) && this.media?.thumbKey === p.thumbKey) p.thumb = this.media.thumb;
        const changedTrack = (p?.thumbKey ?? null) !== (this.media?.thumbKey ?? null);
        this.media = p || null;
        this.emit("media", this.media, changedTrack);
        break;
      }
      case "brightness":
        this.monitors = msg.monitors || [];
        this.emit("brightness", this.monitors);
        break;
      case "setbright": {
        const m = this.monitors.find((x) => x.id === msg.id);
        if (m && msg.ok) m.brightness = msg.brightness;
        this.emit("brightness", this.monitors);
        break;
      }
      case "mediacmd":
        // Read the new state right away so the phone does not wait for the next poll
        this.request("media", "media");
        break;
      case "error":
        console.error("[system]", msg.cmd || "", msg.message);
        break;
    }
    this.next();
  }

  request(key, line) {
    this.start();
    if (!this.proc) return;
    const queued = this.queue.find((q) => q.key === key);
    if (queued) queued.line = line;
    else this.queue.push({ key, line });
    this.next();
  }

  next() {
    if (!this.ready || this.busy || !this.queue.length) return;
    const { line } = this.queue.shift();
    this.busy = true;
    this.proc.stdin.write(line + "\n");
  }

  // ---- public API

  poll() {
    this.request("volume", "volume");
    this.request("mic", "mic");
    this.request("media", "media");
  }

  scanBrightness() {
    this.request("brightness", "brightness");
  }

  setVolume(percent) {
    if (this.volume) this.volume.volume = percent;
    this.request("volume-set", `setvol ${Math.max(0, Math.min(100, Math.round(percent)))}`);
  }

  setMute(muted) {
    this.request("volume-set", `mute ${muted ? 1 : 0}`);
  }

  pollMic() {
    this.request("mic", "mic");
  }

  setMicMute(muted) {
    if (this.mic) this.mic.muted = muted;
    this.request("mic-set", `micmute ${muted ? 1 : 0}`);
  }

  setBrightness(id, percent) {
    if (!/^(wmi|ddc:[\d,:-]+)$/.test(id)) return;
    this.request(`bright-${id}`, `setbright ${id} ${Math.max(0, Math.min(100, Math.round(percent)))}`);
  }

  mediaCommand(cmd, arg) {
    if (!["toggle", "play", "pause", "next", "prev", "seek"].includes(cmd)) return;
    const extra = cmd === "seek" && Number.isFinite(arg) ? ` ${Math.max(0, arg).toFixed(1)}` : "";
    this.request(`media-${cmd}`, `mediacmd ${cmd}${extra}`);
  }
}

module.exports = { SystemControls };
