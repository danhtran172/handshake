// Hand Deck: the grid of buttons on the phone remote. The PC keeps a library of buttons (the built-in
// ones below plus the ones the user makes) and a fixed grid, e.g. 2 × 4, that says which of them
// the phone shows and where. That grid is shared by every phone, unless a phone has a grid of its
// own (phones are told apart by the uid they keep in localStorage and send in hello). All of it is
// set up on the PC only (Hand Deck page) and saved in the config file; phones get labels, icons and colours, and press a button by id. So a phone can never
// make the PC run a command it was not set up to run.
//
// Button types:
//   keys    shortcut: { vk, mods: [vk...] }
//   app     open an app, file, folder or link: { target, args }
//   script  run a command: { command, shell: "powershell" | "cmd" }
//   mic     mute / unmute the default microphone
//   obs     OBS Studio: { obs: "scene" | "record" | "stream", scene }
//   media   play/pause, next, previous: { cmd }

const { spawn } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { shell } = require("electron");

const TYPES = ["keys", "app", "script", "mic", "obs", "media"];
const COLORS = ["default", "red", "orange", "green", "blue", "purple"];
const MODS = [0x10, 0x11, 0x12, 0x5b]; // Shift, Ctrl, Alt, Win
const MAX_BUTTONS = 48;
const MAX_PHONES = 24; // phones with a grid of their own
const UID = /^[a-z0-9]{8,32}$/;
// Grid sizes the PC page offers, columns × rows on a phone held upright
const SIZES = [[2, 2], [2, 3], [2, 4], [3, 3], [3, 4], [3, 5]];

const str = (v, max) => (typeof v === "string" ? v.trim().slice(0, max) : "");

// Built-in buttons: always in the library, put on the grid like the user's own but not edited
// (the PC page copies one to change it). Their ids have a dash, which user button ids never have.
// The first eight are the grid of a new install.
const PRESETS = [
  { id: "p-mic", label: "Tắt mic", icon: "@mic", color: "red", type: "mic" },
  { id: "p-snip", label: "Chụp vùng", icon: "@snip", color: "blue", type: "keys", vk: 0x53, mods: [0x5b, 0x10] },
  { id: "p-desktop", label: "Ra desktop", icon: "@desktop", color: "default", type: "keys", vk: 0x44, mods: [0x5b] },
  { id: "p-lock", label: "Khoá máy", icon: "@lock", color: "default", type: "app", target: "rundll32.exe", args: "user32.dll,LockWorkStation" },
  { id: "p-explorer", label: "File Explorer", icon: "@folder", color: "orange", type: "app", target: "explorer.exe", args: "" },
  { id: "p-calc", label: "Máy tính", icon: "@calc", color: "default", type: "app", target: "calc.exe", args: "" },
  { id: "p-taskmgr", label: "Task Manager", icon: "@pulse", color: "green", type: "keys", vk: 0x1b, mods: [0x11, 0x10] },
  { id: "p-play", label: "Phát / Dừng", icon: "@playpause", color: "purple", type: "media", cmd: "toggle" },
  { id: "p-prev", label: "Bài trước", icon: "@prev", color: "purple", type: "media", cmd: "prev" },
  { id: "p-next", label: "Bài sau", icon: "@next", color: "purple", type: "media", cmd: "next" },
  { id: "p-voldown", label: "Giảm âm lượng", icon: "@voldown", type: "keys", vk: 0xae },
  { id: "p-volup", label: "Tăng âm lượng", icon: "@volup", type: "keys", vk: 0xaf },
  { id: "p-mute", label: "Tắt tiếng", icon: "@mute", type: "keys", vk: 0xad },
  { id: "p-taskview", label: "Các cửa sổ", icon: "@windows", type: "keys", vk: 0x09, mods: [0x5b] },
  { id: "p-close", label: "Đóng cửa sổ", icon: "@close", color: "red", type: "keys", vk: 0x73, mods: [0x12] },
  { id: "p-copy", label: "Sao chép", icon: "@copy", type: "keys", vk: 0x43, mods: [0x11] },
  { id: "p-paste", label: "Dán", icon: "@paste", type: "keys", vk: 0x56, mods: [0x11] },
  { id: "p-undo", label: "Hoàn tác", icon: "@undo", type: "keys", vk: 0x5a, mods: [0x11] },
  { id: "p-clipboard", label: "Lịch sử clipboard", icon: "@history", type: "keys", vk: 0x56, mods: [0x5b] },
  { id: "p-emoji", label: "Bảng emoji", icon: "@smile", type: "keys", vk: 0xbe, mods: [0x5b] },
  { id: "p-settings", label: "Cài đặt Windows", icon: "@gear", type: "app", target: "ms-settings:" },
  { id: "p-browser", label: "Trình duyệt", icon: "@globe", color: "blue", type: "app", target: "https://www.google.com" },
  { id: "p-record", label: "OBS ghi hình", icon: "@record", color: "red", type: "obs", obs: "record" },
  { id: "p-stream", label: "OBS livestream", icon: "@live", color: "purple", type: "obs", obs: "stream" },
].map((p) => ({ ...sanitizeButton(p), id: p.id }));

// Returns a clean copy of a button from the PC editor, or null when it cannot be used
function sanitizeButton(b) {
  if (!b || !TYPES.includes(b.type)) return null;
  const out = {
    id: typeof b.id === "string" && /^[a-z0-9]{6,16}$/.test(b.id) ? b.id : crypto.randomBytes(4).toString("hex"),
    label: str(b.label, 40),
    // "@name": a Hand Deck drawing (shared/deck-icons.js); anything else: up to 4 characters (emoji)
    icon: /^@[a-z]{1,15}$/.test(str(b.icon, 16)) ? str(b.icon, 16) : Array.from(str(b.icon, 16)).slice(0, 4).join(""),
    color: COLORS.includes(b.color) ? b.color : "default",
    type: b.type,
  };
  switch (b.type) {
    case "keys":
      if (!Number.isInteger(b.vk) || b.vk < 0x08 || b.vk > 0xfe) return null;
      out.vk = b.vk;
      out.mods = [...new Set(Array.isArray(b.mods) ? b.mods : [])].filter((m) => MODS.includes(m));
      break;
    case "app":
      out.target = str(b.target, 1000);
      out.args = str(b.args, 1000);
      if (!out.target) return null;
      break;
    case "script":
      out.command = str(b.command, 4000);
      out.shell = b.shell === "cmd" ? "cmd" : "powershell";
      if (!out.command) return null;
      break;
    case "obs":
      out.obs = ["scene", "record", "stream"].includes(b.obs) ? b.obs : "scene";
      out.scene = out.obs === "scene" ? str(b.scene, 200) : "";
      if (out.obs === "scene" && !out.scene) return null;
      break;
    case "media":
      out.cmd = ["toggle", "next", "prev"].includes(b.cmd) ? b.cmd : "toggle";
      break;
  }
  if (!out.label) out.label = { mic: "Mic", obs: out.scene || "OBS", media: "Media" }[b.type] || "Nút";
  return out;
}

// The grid as saved: a known size, and per cell the id of a library button or null. A button is
// on the grid at most once.
function sanitizeLayout(l, has) {
  const [cols, rows] = SIZES.find(([c, r]) => c === l?.cols && r === l?.rows) || SIZES[2];
  const seen = new Set();
  const slots = Array.from({ length: cols * rows }, (_, i) => {
    const id = Array.isArray(l?.slots) ? l.slots[i] : null;
    if (typeof id !== "string" || seen.has(id) || !has(id)) return null;
    seen.add(id);
    return id;
  });
  return { cols, rows, slots };
}

// Phones with a grid of their own: { [uid]: { name, layout } }
function sanitizePhones(p, has) {
  const out = {};
  if (!p || typeof p !== "object" || Array.isArray(p)) return out;
  for (const [uid, v] of Object.entries(p).slice(0, MAX_PHONES)) {
    if (!UID.test(uid) || !v || typeof v !== "object") continue;
    out[uid] = { name: str(v.name, 40) || "Điện thoại", layout: sanitizeLayout(v.layout, has) };
  }
  return out;
}

const sameButton = (a, b) => JSON.stringify({ ...a, id: "" }) === JSON.stringify({ ...b, id: "" });

// New install: the first built-in buttons. Configs from before the library were one list that
// the phone showed in full: buttons that are exactly a built-in one become it, the rest stay the
// user's own, and the grid gets them in the same order.
function migrate(list) {
  if (!Array.isArray(list)) return { buttons: [], layout: { cols: 2, rows: 4, slots: PRESETS.slice(0, 8).map((p) => p.id) } };
  const buttons = [];
  const slots = [];
  for (const raw of list) {
    const b = sanitizeButton(raw);
    if (!b) continue;
    const preset = PRESETS.find((p) => sameButton(p, b));
    if (!preset) buttons.push(b);
    slots.push(preset ? preset.id : b.id);
  }
  const [cols, rows] = SIZES.find(([c, r]) => c * r >= Math.max(8, slots.length)) || SIZES.at(-1);
  return { buttons, layout: { cols, rows, slots } };
}

class Deck extends EventEmitter {
  // input: InputInjector, system: SystemControls, obs: ObsClient
  constructor({ input, system, obs }) {
    super();
    this.input = input;
    this.system = system;
    this.obs = obs;
    this.buttons = []; // the user's own; the built-in ones are PRESETS
    this.layout = sanitizeLayout(null, () => false); // the shared grid
    this.phones = {}; // uid -> { name, layout }: phones with a grid of their own
  }

  // saved: { buttons, layout, phones } from the config or the PC page (an array: config from before the library)
  load(saved) {
    const { buttons, layout, phones } = saved && !Array.isArray(saved) ? saved : migrate(saved);
    this.buttons = (Array.isArray(buttons) ? buttons : []).map(sanitizeButton).filter(Boolean).slice(0, MAX_BUTTONS);
    const has = (id) => !!this.find(id);
    this.layout = sanitizeLayout(layout, has);
    this.phones = sanitizePhones(phones, has);
    this.obs.setWanted(this.usesObs());
    return this.saved();
  }

  saved() {
    return { buttons: this.buttons, layout: this.layout, phones: this.phones };
  }

  // A phone's own grid, or the shared one
  layoutFor(uid) {
    return (uid && this.phones[uid]?.layout) || this.layout;
  }

  // Keeps the saved name of a phone with its own grid up to date; true when it changed
  renamePhone(uid, name) {
    const p = uid && this.phones[uid];
    name = str(name, 40);
    if (!p || !name || p.name === name) return false;
    p.name = name;
    return true;
  }

  find(id) {
    return this.buttons.find((b) => b.id === id) || PRESETS.find((b) => b.id === id);
  }

  // The user's own buttons, and the built-in ones on any grid
  named() {
    const grids = [this.layout, ...Object.values(this.phones).map((p) => p.layout)];
    return [...this.buttons, ...PRESETS.filter((p) => grids.some((l) => l.slots.includes(p.id)))];
  }

  usesObs() {
    return this.named().some((b) => b.type === "obs");
  }

  // What phones see: the grid with no commands, paths or key codes, empty cells as null
  forPhone(uid) {
    const { cols, rows, slots } = this.layoutFor(uid);
    return {
      cols,
      rows,
      slots: slots.map((id) => {
        const b = id && this.find(id);
        if (!b) return null;
        return {
          id: b.id,
          label: b.label,
          icon: b.icon,
          color: b.color,
          type: b.type,
          ...(b.type === "obs" ? { obs: b.obs, scene: b.scene } : {}),
        };
      }),
    };
  }

  // Live state that lights buttons up on the phone (mic muted, OBS scene / recording / streaming)
  live() {
    return {
      mic: this.system.mic,
      obs: { status: this.obs.status, ...this.obs.live },
    };
  }

  async run(id) {
    const b = this.find(id);
    if (!b) return { ok: false, message: "Nút này không còn nữa" };
    try {
      return (await this.exec(b)) || { ok: true };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }

  async exec(b) {
    switch (b.type) {
      case "keys": {
        const mods = b.mods.slice();
        for (const m of mods) this.input.key(m, true);
        this.input.key(b.vk, true);
        this.input.key(b.vk, false);
        for (const m of mods.reverse()) this.input.key(m, false);
        return null;
      }
      case "mic": {
        if (!this.system.mic) {
          this.system.pollMic();
          return { ok: false, message: "Không thấy micro" };
        }
        const muted = !this.system.mic.muted;
        this.system.setMicMute(muted);
        return { ok: true, message: muted ? "Đã tắt mic" : "Đã bật mic" };
      }
      case "media":
        this.system.mediaCommand(b.cmd);
        return null;
      case "app":
        return openTarget(b.target, b.args);
      case "script":
        return runScript(b.command, b.shell);
      case "obs":
        if (b.obs === "scene") await this.obs.request("SetCurrentProgramScene", { sceneName: b.scene });
        else if (b.obs === "record") await this.obs.request("ToggleRecord");
        else await this.obs.request("ToggleStream");
        return null;
    }
    return null;
  }
}

// Links and protocols (https:, spotify:, ms-settings:) go to their handler, existing files and
// folders open like a double-click, anything else goes through `start` (apps on PATH, App Paths).
async function openTarget(target, args) {
  const isUrl = /^[a-z][a-z0-9+.-]+:/i.test(target) && !/^[a-z]:[\\/]/i.test(target);
  if (isUrl && !args) {
    await shell.openExternal(target);
    return null;
  }
  if (!args && path.isAbsolute(target) && fs.existsSync(target)) {
    const err = await shell.openPath(target);
    if (err) throw new Error(err);
    return null;
  }
  if (process.platform !== "win32") throw new Error("Chỉ chạy trên Windows");
  const quoted = `"${target.replace(/"/g, "")}"`;
  const child = spawn("cmd.exe", ["/d", "/c", "start", '""', quoted, args].filter(Boolean), {
    windowsVerbatimArguments: true,
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();
  return null;
}

// Runs hidden; the phone gets the exit status and the last line of output
function runScript(command, kind) {
  if (process.platform !== "win32") throw new Error("Chỉ chạy trên Windows");
  const child =
    kind === "cmd"
      ? spawn("cmd.exe", ["/d", "/s", "/c", `"${command}"`], { windowsVerbatimArguments: true, windowsHide: true })
      : spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], { windowsHide: true });
  let out = "";
  const collect = (d) => (out = (out + d.toString()).slice(-4000));
  child.stdout.on("data", collect);
  child.stderr.on("data", collect);
  return new Promise((resolve) => {
    const timer = setTimeout(() => child.kill(), 60000);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, message: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const last = out.replace(/#< CLIXML[\s\S]*/, "").trim().split(/\r?\n/).pop()?.slice(0, 120) || "";
      resolve(code === 0 ? { ok: true, message: last || "Đã chạy xong" } : { ok: false, message: last || `Lỗi (mã ${code ?? "dừng"})` });
    });
  });
}

module.exports = { Deck, sanitizeButton, openTarget, runScript, PRESETS, SIZES, COLORS, MAX_BUTTONS };
