// Electron main process: window, hub server, display enumeration, screen-capture source
// selection (a whole display or one window), touch-to-mouse injection, the phone remote
// (keyboard, touchpad, media, deck buttons, and Butz: the voice assistant app, reached through
// butz-link.js) and the cast window that shows the phone's screen in mirror mode.

// Installed build (tools/release.ps1): Setup/Update.exe start Handshake.exe with --veloapp-* hooks
// while installing, updating and uninstalling. run() answers those and exits; in a normal launch
// (or from source, `npm start`) it returns at once.
// Uninstall also removes the "start with Windows" entry (see setAutostart), so Windows does not
// keep trying to launch a deleted Handshake.exe at sign-in.
require("velopack")
  .VelopackApp.build()
  .onBeforeUninstallFastCallback(() => {
    try {
      require("node:child_process").execFileSync("reg", ["delete", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", "Handshake", "/f"], { stdio: "ignore" });
    } catch {}
  })
  .run();

const { app, BrowserWindow, ipcMain, screen, session, desktopCapturer, shell, Tray, Menu } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const QRCode = require("qrcode");
const { HandshakeServer } = require("./server.js");
const { InputInjector } = require("./input.js");
const { SystemControls } = require("./system.js");
const { Engine } = require("./engine.js");
const { Taskbar } = require("./taskbar.js");
const { ObsClient } = require("./obs.js");
const { Deck, PRESETS, SIZES } = require("./deck.js");
const { Spotify } = require("./spotify.js");
const { ButzLink } = require("./butz-link.js");
const { loadCert } = require("./cert.js");
const { UsbLink } = require("./usb.js");
const { UsbMux } = require("./usbmux.js");
const { validateSetting } = require("../shared/state.js");
const { TouchpadSettings } = require("./touchpad.js");

const args = process.argv.slice(1);
const argValue = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DEV = args.includes("--dev");
const VERBOSE = DEV || args.includes("--verbose");
const SNAPSHOT = argValue("snapshot");
const PAGE = argValue("page");
// Started by Windows at sign-in (the "start with Windows" entry): start in the tray, no window
const MINIMIZED = args.includes("--minimized");

// Show real LAN IPs in ICE candidates instead of mDNS ".local" names, so the iPhone
// can connect without resolving Chromium's random mDNS hostnames.
app.commandLine.appendSwitch("disable-features", "WebRtcHideLocalIpsWithMdns");

// A second launch (e.g. the shortcut clicked again) only focuses the running window
const GOT_LOCK = !!SNAPSHOT || app.requestSingleInstanceLock();
if (!GOT_LOCK) app.exit(0);

// Own taskbar identity + icon, so the window shows as Handshake instead of Electron
const ICON = path.join(__dirname, "..", "..", "assets", process.platform === "win32" ? "icon.ico" : "icon.png");
app.setAppUserModelId("Handshake.PC");

let win = null;
let castWin = null;
let tray = null;
let quitting = false; // set once the app is really quitting: closing the window then closes it
let trayHintShown = false;
let server = null;
let pendingDisplayId = null;
let pendingWindowId = null;
const input = new InputInjector();
const system = new SystemControls();
const engine = new Engine();
const taskbar = new Taskbar();
const obs = new ObsClient();
const deck = new Deck({ input, system, obs });
const touchpad = new TouchpadSettings();
let spotify = null; // created with the remote, once userData is known
// The Butz app (Butz_Assistant, now named Alfred) writes where it listens into its own data folder
// Butz is a separate personal app: left out of the official build (packaged), on when run from source
const BUTZ = !app.isPackaged;
const butz = new ButzLink({ file: path.join(app.getPath("appData"), "Alfred", "remote.json") });
const usb = new UsbLink({
  target: () => {
    const pc = server.state.pc;
    return { usbPort: pc.usbPort, token: pc.token, lan: pc.addresses[0] ? `${pc.addresses[0]}:${pc.port}` : "" };
  },
  apk: path.join(__dirname, "..", "..", "dist", "Handshake-android.apk"),
});
// The iPhone app's second screen only while hs-engine host runs; the broadcast whenever it is on
const usbmux = new UsbMux({ wanted: () => (engine.host ? ["host", "mirror"] : ["mirror"]) });
const pointer = { x: 0, y: 0, down: false };

// ------------------------------------------------------------------ network & displays

function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== "IPv4" || a.internal || a.address.startsWith("169.254.")) continue;
      // Rank: home LAN ranges first, VPN/virtual adapters last
      const virtual = /tailscale|vpn|virtual|vethernet|hyper-v|wsl|vmware|virtualbox|loopback/i.test(name);
      const home = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      out.push({ address: a.address, score: (home ? 0 : 2) + (virtual ? 4 : 0) });
    }
  }
  return out.sort((a, b) => a.score - b.score).map((a) => a.address);
}

function displayList() {
  const primary = screen.getPrimaryDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: String(d.id),
    label: d.label || `Màn hình ${i + 1}`,
    bounds: d.bounds,
    scaleFactor: d.scaleFactor,
    pixels: { width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor) },
    primary: d.id === primary,
    internal: !!d.internal,
    rotation: d.rotation,
  }));
}

function refreshDisplays() {
  server?.setDisplays(displayList());
}

// ------------------------------------------------------------------ touch -> mouse

function targetDisplay() {
  const id = server.state.session.displayId;
  return screen.getAllDisplays().find((d) => String(d.id) === id) || screen.getPrimaryDisplay();
}

function toPhysical(nx, ny) {
  const b = targetDisplay().bounds;
  const dip = {
    x: b.x + Math.min(1, Math.max(0, nx)) * (b.width - 1),
    y: b.y + Math.min(1, Math.max(0, ny)) * (b.height - 1),
  };
  return process.platform === "win32" ? screen.dipToScreenPoint(dip) : dip;
}

// Single-window session: the HWND inside the capture source id "window:<hwnd>:0"
function targetWindow() {
  const id = server.state.session.windowId;
  return id ? Number(id.split(":")[1]) || null : null;
}

// Tells the window the phone is being used, so the battery saver goes back to full frame rate
let lastActivity = 0;
function signalActivity() {
  const now = Date.now();
  if (now - lastActivity < 150) return;
  lastActivity = now;
  win?.webContents.send("hs:activity");
}

function handleInput(msg) {
  signalActivity();
  const hwnd = targetWindow();
  if (hwnd) return handleWindowInput(hwnd, msg);
  const button = msg.button === 2 ? 2 : msg.button === 1 ? 1 : 0;
  switch (msg.action) {
    case "down": {
      const p = toPhysical(msg.x, msg.y);
      Object.assign(pointer, p);
      input.move(p.x, p.y);
      input.down(button);
      pointer.down = true;
      break;
    }
    case "move": {
      const p = toPhysical(msg.x, msg.y);
      Object.assign(pointer, p);
      input.move(p.x, p.y);
      break;
    }
    case "up":
      if (Number.isFinite(msg.x)) {
        const p = toPhysical(msg.x, msg.y);
        input.move(p.x, p.y);
      }
      input.up(button);
      pointer.down = false;
      break;
    case "rel": {
      // Trackpad mode: dx/dy are fractions of the target display size
      const d = targetDisplay();
      const scale = d.scaleFactor;
      if (!pointer.init) {
        Object.assign(pointer, screen.dipToScreenPoint(screen.getCursorScreenPoint()), { init: true });
      }
      const b = d.bounds;
      const min = screen.dipToScreenPoint({ x: b.x, y: b.y });
      const max = screen.dipToScreenPoint({ x: b.x + b.width - 1, y: b.y + b.height - 1 });
      pointer.x = Math.min(max.x, Math.max(min.x, pointer.x + msg.dx * b.width * scale));
      pointer.y = Math.min(max.y, Math.max(min.y, pointer.y + msg.dy * b.height * scale));
      input.move(pointer.x, pointer.y);
      break;
    }
    case "tap":
      if (Number.isFinite(msg.x)) {
        const p = toPhysical(msg.x, msg.y);
        Object.assign(pointer, p);
        input.move(p.x, p.y);
      }
      input.down(button);
      input.up(button);
      break;
    case "wheel":
      if (msg.dy) input.wheel(-msg.dy);
      if (msg.dx) input.hwheel(msg.dx);
      break;
    default:
      break;
  }
}

// Same gestures as handleInput, with coordinates relative to one window's frame
function handleWindowInput(hwnd, msg) {
  const button = msg.button === 2 ? 2 : msg.button === 1 ? 1 : 0;
  const at = () => Number.isFinite(msg.x) && input.moveIn(hwnd, msg.x, msg.y);
  switch (msg.action) {
    case "down":
      input.focus(hwnd);
      at();
      input.down(button);
      break;
    case "move":
      at();
      break;
    case "up":
      at();
      input.up(button);
      break;
    case "rel":
      input.relIn(hwnd, msg.dx, msg.dy);
      break;
    case "tap":
      input.focus(hwnd);
      at();
      input.down(button);
      input.up(button);
      break;
    case "wheel":
      if (msg.dy) input.wheel(-msg.dy);
      if (msg.dx) input.hwheel(msg.dx);
      break;
    default:
      break;
  }
}

// ------------------------------------------------------------------ phone remote

const MODIFIERS = new Set([0x10, 0x11, 0x12, 0x5b]); // Shift, Ctrl, Alt, Win
const held = new Map(); // client id -> Set of modifier VKs held down from that phone
const validVk = (vk) => Number.isInteger(vk) && vk >= 0x08 && vk <= 0xfe;
const clampNum = (v, lim) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);

function handleRemote(msg, client) {
  switch (msg.kind) {
    case "move":
      // Pixels on the PC; the phone applies its own sensitivity/acceleration
      input.rel(clampNum(msg.dx, 4000), clampNum(msg.dy, 4000));
      break;
    case "button": {
      const button = msg.button === 2 ? 2 : msg.button === 1 ? 1 : 0;
      if (msg.action === "down") input.down(button);
      else if (msg.action === "up") input.up(button);
      else {
        const times = msg.action === "dblclick" ? 2 : 1;
        for (let i = 0; i < times; i++) {
          input.down(button);
          input.up(button);
        }
      }
      break;
    }
    case "scroll":
      if (msg.dy) input.wheel(clampNum(msg.dy, 2400));
      if (msg.dx) input.hwheel(clampNum(msg.dx, 2400));
      break;
    case "key": {
      if (!validVk(msg.vk)) break;
      if (msg.action === "down" || msg.action === "up") {
        // Only modifiers can be held (Alt+Tab, Win+arrows); everything else is a press
        if (!MODIFIERS.has(msg.vk)) break;
        const set = held.get(client.id) || new Set();
        held.set(client.id, set);
        if (msg.action === "down" && !set.has(msg.vk)) set.add(msg.vk), input.key(msg.vk, true);
        if (msg.action === "up" && set.has(msg.vk)) set.delete(msg.vk), input.key(msg.vk, false);
        break;
      }
      const mods = (Array.isArray(msg.mods) ? msg.mods : []).filter((m) => MODIFIERS.has(m) && !held.get(client.id)?.has(m));
      for (const m of mods) input.key(m, true);
      input.key(msg.vk, true);
      input.key(msg.vk, false);
      for (const m of mods.reverse()) input.key(m, false);
      break;
    }
    case "text":
      if (typeof msg.text === "string") input.text(msg.text.slice(0, 2000));
      break;
    case "volume":
      if (Number.isFinite(msg.value)) system.setVolume(msg.value);
      break;
    case "mute":
      system.setMute(!!msg.muted);
      break;
    case "brightness":
      if (typeof msg.id === "string" && Number.isFinite(msg.value)) system.setBrightness(msg.id, msg.value);
      break;
    case "media":
      system.mediaCommand(msg.cmd, msg.arg);
      break;
    case "deck":
      if (typeof msg.id !== "string") break;
      deck.run(msg.id).then((res) => server.sendRemote({ t: "remote.deck", id: msg.id, ...res }, client));
      break;
    case "spotify":
      runSpotify(msg, client);
      break;
    case "dex":
      runDex(msg, client);
      break;
    case "gesture": {
      // In order per phone: a swipe's first step can wait on reading the registry, and its "end"
      // must not overtake it (Alt would stay down)
      const prev = gestureQueue.get(client.id) || Promise.resolve();
      const next = prev.then(() => runGesture(msg, client)).catch((e) => console.error("[gesture]", e));
      gestureQueue.set(client.id, next);
      break;
    }
    default:
      break;
  }
}

// ------------------------------------------------------------------ remote: 3/4-finger gestures
// The phone only says "three fingers tapped" or "four fingers swiped left"; what that does comes
// from this PC's touchpad settings (touchpad.js), the same as on the laptop's own touchpad.

const W = 0x5b;
const COMBOS = {
  search: [W, 0x53], // Win+S
  notifications: [W, 0x4e], // Win+N
  playPause: [0xb3],
  taskView: [W, 0x09],
  showDesktop: [W, 0x44],
  hideOthers: [W, 0x24], // Win+Home
  createDesktop: [0x11, W, 0x44],
  removeDesktop: [0x11, W, 0x73],
  forward: [0xa7],
  back: [0xa6],
  snapLeft: [W, 0x25],
  snapRight: [W, 0x27],
  maximize: [W, 0x26],
  minimize: [W, 0x28],
  nextTrack: [0xb0],
  prevTrack: [0xb1],
  volumeUp: [0xaf],
  volumeDown: [0xae],
  mute: [0xad],
};
// Keep going while the fingers keep sliding; everything else fires once per swipe
const REPEATS = new Set(["volumeUp", "volumeDown", "switchApps"]);
const gestureQueue = new Map(); // client id -> promise chain
const gestureState = new Map(); // client id -> { dir, alt } of the swipe in progress

function combo(vks) {
  for (const vk of vks) input.key(vk, true);
  for (const vk of [...vks].reverse()) input.key(vk, false);
}

function endGesture(client) {
  const st = gestureState.get(client.id);
  gestureState.delete(client.id);
  if (st?.alt && held.get(client.id)?.delete(0x12)) input.key(0x12, false);
}

async function runGesture(msg, client) {
  if (msg.type === "end") return endGesture(client);
  const fingers = msg.fingers >= 4 ? 4 : 3;
  const tp = await touchpad.get();
  if (msg.type === "tap") {
    // No precision touchpad on this PC: keep the old middle click
    const act = tp ? tp.tap[fingers] : "middleClick";
    if (act === "middleClick") {
      input.down(1);
      input.up(1);
    } else if (COMBOS[act]) combo(COMBOS[act]);
    return;
  }
  if (msg.type !== "swipe" || !tp || !["up", "down", "left", "right"].includes(msg.dir)) return;
  const act = tp.swipe[fingers][msg.dir];
  const step = Number.isInteger(msg.step) ? msg.step : 0;
  if (!act || act === "nothing" || (step > 0 && !REPEATS.has(act))) return;
  if (act === "switchApps") {
    // Alt+Tab with Alt held until the fingers lift; sliding back the other way steps back
    let st = gestureState.get(client.id);
    if (!st) gestureState.set(client.id, (st = { dir: msg.dir, alt: false }));
    const set = held.get(client.id) || new Set();
    held.set(client.id, set);
    if (!set.has(0x12)) {
      set.add(0x12);
      st.alt = true;
      input.key(0x12, true);
    }
    if (msg.dir === st.dir) combo([0x09]);
    else combo([0x10, 0x09]);
    return;
  }
  if (act === "switchDesktops") {
    // Fingers left = the desktop on the right slides in
    return combo([0x11, W, msg.dir === "left" || msg.dir === "up" ? 0x27 : 0x25]);
  }
  if (COMBOS[act]) combo(COMBOS[act]);
}

// Phone Spotify popup: one reply per request (matched by req), plus progress lines while
// Spotify is starting on the PC
async function runSpotify(msg, client) {
  const reply = (data) => server.sendRemote({ t: "remote.spotify", req: msg.req, ...data }, client);
  const progress = (text) => reply({ progress: text });
  try {
    let result = null;
    switch (msg.op) {
      case "status":
        if (spotify.status().connected) await spotify.loadProfile().catch(() => {});
        break;
      case "login":
        spotify.startLogin(msg.clientId);
        break;
      case "cancel-login":
        spotify.cancelLogin();
        break;
      case "logout":
        spotify.logout();
        break;
      case "playlists":
        result = await spotify.playlists(!!msg.force);
        break;
      case "track":
        result = await spotify.playTrack(msg.query, progress);
        break;
      case "playlist":
        result = await spotify.playPlaylist({ uri: msg.uri, query: msg.query }, progress);
        break;
      case "random":
        result = await spotify.playRandom(progress);
        break;
      default:
        throw new Error("Lệnh không hợp lệ");
    }
    if (["track", "playlist", "random"].includes(msg.op)) setTimeout(() => system.poll(), 700);
    reply({ ok: true, result, status: spotify.status() });
  } catch (e) {
    reply({ ok: false, error: e.message, status: spotify.status() });
  }
}

// Butz: "start" -> binary PCM frames (server "remote-audio") -> "end"; or a typed sentence ("text").
// Both go to the Butz app; its answer comes back as one "done"
function runDex(msg, client) {
  if (!BUTZ) return;
  const reply = (data) => {
    server.sendRemote({ t: "remote.dex", req: msg.req, ...data }, client);
    if (data.stage === "done") win?.webContents.send("hs:dex", { device: client.name, ...data });
  };
  switch (msg.op) {
    case "start":
      butz.begin(client, msg.mode);
      break;
    case "end":
      butz.finish(client, reply);
      break;
    case "cancel":
      butz.cancel(client);
      break;
    case "text":
      if (typeof msg.text === "string" && msg.text.trim()) {
        const text = msg.text.trim().slice(0, 300);
        butz.command(text, client.id).then((res) => reply({ stage: "done", text, ...res }));
      }
      break;
  }
}

function releaseHeld(client) {
  for (const vk of held.get(client.id) || []) input.key(vk, false);
  held.delete(client.id);
}

// Brightness monitors come back as Win32 rectangles (physical pixels); name them like the Display page does
function labelMonitors(monitors) {
  const displays = displayList();
  return monitors.map((m) => {
    let d = null;
    if (m.id === "wmi") d = screen.getAllDisplays().find((x) => x.internal) || null;
    else if (m.rect && process.platform === "win32") {
      const dip = screen.screenToDipRect(null, m.rect);
      d = screen.getDisplayNearestPoint({ x: dip.x + dip.width / 2, y: dip.y + dip.height / 2 });
    }
    const info = d && displays.find((x) => x.id === String(d.id));
    const index = info ? displays.indexOf(info) + 1 : 0;
    const label = m.id === "wmi" ? "Màn hình laptop" : info?.label || m.name || "Màn hình";
    return { id: m.id, label, index, primary: !!info?.primary, brightness: m.brightness };
  });
}

// uid: the phone it is for (its own Hand Deck grid, if it has one)
function remoteSnapshot(uid) {
  return {
    volume: system.volume,
    media: system.media,
    monitors: labelMonitors(system.monitors),
    deckLayout: deck.forPhone(uid),
    deckLive: deck.live(),
    spotify: spotify?.status() || null,
    dex: BUTZ ? butz.status() : { state: "off" }, // "off": the phone hides its Butz button
  };
}

// Each phone with the remote open gets its own grid (or the shared one)
function pushDeckLayouts() {
  const deckLive = deck.live();
  for (const c of server.remoteClients()) server.sendRemote({ t: "remote.state", deckLayout: deck.forPhone(c.uid), deckLive }, c);
}

// Phones the Hand Deck page can set up: the ones connected now and the ones with a grid of their own
function deckPhones() {
  const list = new Map();
  for (const [uid, p] of Object.entries(deck.phones)) list.set(uid, { uid, name: p.name, online: false, own: true });
  for (const c of server?.phones() || []) {
    if (!c.uid) continue;
    list.set(c.uid, { uid: c.uid, name: c.name || "Điện thoại", online: true, own: !!deck.phones[c.uid], model: c.model });
  }
  return [...list.values()];
}

let lastDeckPhones = "";
function pushDeckPhones() {
  let renamed = false;
  for (const c of server.phones()) if (deck.renamePhone(c.uid, c.name)) renamed = true;
  if (renamed) {
    config.deck = deck.saved();
    saveConfig(config);
  }
  const phones = deckPhones();
  const json = JSON.stringify(phones);
  if (json === lastDeckPhones) return;
  lastDeckPhones = json;
  win?.webContents.send("hs:deck", { phones, ...(renamed ? { saved: deck.saved() } : {}) });
}

function pushDeckLive() {
  const deckLive = deck.live();
  server?.sendRemote({ t: "remote.state", deckLive });
  win?.webContents.send("hs:deck", { live: deckLive, obsStatus: obs.statusText() });
}

let remoteTimer = null;
let brightnessTimer = null;

function updateRemotePolling() {
  const active = server.remoteClients().length > 0;
  if (active && !remoteTimer) {
    system.poll();
    system.scanBrightness();
    remoteTimer = setInterval(() => system.poll(), 1000);
    // DDC/CI reads are slow and rarely change from elsewhere
    brightnessTimer = setInterval(() => system.scanBrightness(), 15000);
  } else if (!active && remoteTimer) {
    clearInterval(remoteTimer);
    clearInterval(brightnessTimer);
    remoteTimer = brightnessTimer = null;
  }
}

function setupRemote() {
  spotify = new Spotify({ file: path.join(app.getPath("userData"), "spotify.json"), openExternal: (url) => shell.openExternal(url) });
  spotify.on("status", (st) => server.sendRemote({ t: "remote.state", spotify: st }));
  spotify.on("error", (message) => server.sendRemote({ t: "remote.spotify", req: null, ok: false, error: message, status: spotify.status() }));
  server.on("remote", handleRemote);
  server.on("remote-audio", (data, client) => butz.audio(client, data));
  butz.on("status", (st) => {
    server.sendRemote({ t: "remote.state", dex: st });
    win?.webContents.send("hs:dex", { status: st });
  });
  // From the Butz app to every phone, whatever screen it is on: a timer, alarm or reminder due
  // (op "notify"; Butz shows the Windows notification itself), "tìm điện thoại" (op "ring"),
  // text or a link sent over (op "text"), a call or a message to make (op "call" / "sms")
  butz.on("phone", (msg) => {
    server.sendPhones({ t: "butz", ...msg });
    if (msg.op === "notify") win?.webContents.send("hs:dex", { device: "Butz", stage: "done", ok: true, text: "", ...msg });
  });
  // Butz needs to know whether there is a phone to ring or send things to
  server.on("state", () => {
    butz.setPhones(server.phones().length);
    pushDeckPhones();
  });
  if (BUTZ) butz.start();
  server.on("remote-open", (client) => {
    server.sendRemote({ t: "remote.state", ...remoteSnapshot(client.uid) }, client);
    updateRemotePolling();
    if (BUTZ) butz.warmUp();
    // Read fresh each time, so a change in Windows' touchpad settings shows up on the next open
    touchpad.get().then((tp) => server.sendRemote({ t: "remote.state", touchpad: tp?.phone || null }, client));
  });
  server.on("remote-close", (client) => {
    releaseHeld(client);
    gestureState.delete(client.id);
    butz.cancel(client);
    updateRemotePolling();
  });
  // Push only what changed; artwork only travels when the track changes
  let lastVolume = "";
  system.on("volume", (v) => {
    const key = JSON.stringify(v);
    if (key === lastVolume) return;
    lastVolume = key;
    server.sendRemote({ t: "remote.state", volume: v });
    win?.webContents.send("hs:remote", { volume: v });
  });
  system.on("media", (m, changedTrack) => {
    const media = m && !changedTrack ? { ...m, thumb: undefined } : m;
    server.sendRemote({ t: "remote.state", media });
    win?.webContents.send("hs:remote", { media });
  });
  let lastMic = "";
  system.on("mic", (m) => {
    const key = JSON.stringify(m);
    if (key === lastMic) return;
    lastMic = key;
    pushDeckLive();
  });
  obs.on("live", pushDeckLive);
  obs.on("status", pushDeckLive);
  system.on("brightness", () => {
    const monitors = labelMonitors(system.monitors);
    server.sendRemote({ t: "remote.state", monitors });
    win?.webContents.send("hs:remote", { monitors });
  });
}

// ------------------------------------------------------------------ window

async function infoPayload() {
  const st = server.state;
  return {
    port: st.pc.port,
    token: st.pc.token,
    url: st.pc.url,
    wsUrl: `ws://127.0.0.1:${st.pc.port}/ws`,
    qr: await QRCode.toDataURL(st.pc.url, { margin: 1, width: 360, color: { dark: "#1b1d22", light: "#00000000" } }),
    addresses: st.pc.addresses,
    platform: process.platform,
    page: PAGE || null,
    // Official build (packaged): no dev-only extras such as the iOS mockup
    packaged: app.isPackaged,
  };
}

function createWindow() {
  win = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 980,
    minHeight: 680,
    title: "Handshake",
    icon: ICON,
    backgroundColor: "#e8ecf2",
    autoHideMenuBar: true,
    show: !SNAPSHOT && !MINIMIZED,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
  // The close button hides the window to the tray (phones stay connected); "Thoát" in the tray
  // menu quits. Without a tray (snapshot runs) closing quits.
  win.on("close", (e) => {
    if (quitting || !tray) return;
    e.preventDefault();
    win.hide();
    if (!trayHintShown) {
      trayHintShown = true;
      tray.displayBalloon({ iconType: "info", title: "Handshake vẫn đang chạy", content: "Bấm biểu tượng ở khay hệ thống để mở lại, chuột phải › Thoát để tắt hẳn." });
    }
  });
  // Windows shutting down or signing out: let it close instead of hiding
  win.on("query-session-end", () => (quitting = true));
  win.on("session-end", () => {
    quitting = true;
    app.quit();
  });
  // The main window only goes away when quitting: take the Phone Cast and other windows with it
  win.on("closed", () => {
    win = null;
    app.quit();
  });
  if (DEV) win.webContents.openDevTools({ mode: "detach" });
  win.webContents.on("console-message", (e) => {
    if (VERBOSE || e.level === "warning" || e.level === "error") console.log(`[renderer:${e.level}] ${e.message}`);
  });

  if (SNAPSHOT) {
    // --click=<elementId> --delay=<ms>: press a button before capturing (used to snapshot a finished benchmark)
    const click = argValue("click");
    const delay = Number(argValue("delay")) || 2500;
    win.webContents.once("did-finish-load", () => {
      if (click && /^[A-Za-z]+$/.test(click)) {
        setTimeout(() => win.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(click)}).click()`), 1500);
      }
      setTimeout(async () => {
        const image = await win.webContents.capturePage();
        fs.mkdirSync(path.dirname(path.resolve(SNAPSHOT)), { recursive: true });
        fs.writeFileSync(path.resolve(SNAPSHOT), image.toPNG());
        console.log("snapshot saved", path.resolve(SNAPSHOT));
        app.quit();
      }, delay);
    });
  }
}

function openAuxWindow(url, opts) {
  const w = new BrowserWindow({
    icon: ICON,
    backgroundColor: "#e8ecf2",
    autoHideMenuBar: true,
    ...opts,
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  w.loadURL(url);
  return w;
}

// ------------------------------------------------------------------ cast window (phone -> PC)

// Only the phone's screen: frameless, transparent around the rounded corners, shaped to the
// stream's aspect ratio. It opens with a mirror session and closes when the session ends.
function syncCastWindow(st) {
  if (st.session.mode === "mirror" && !castWin) openCastWindow();
  else if (st.session.mode !== "mirror" && castWin) castWin.close();
}

// Width / height of the phone's screen, from what it reported on connecting. A browser on a
// computer ("web") reports the computer's screen, so it gets a typical phone shape instead.
function phoneRatio() {
  const device = server.state.devices.find((d) => d.id === server.state.session.deviceId);
  const sc = device?.caps?.screen;
  if (!sc || !(sc.w > 0 && sc.h > 0) || !["ios", "android"].includes(device.platform)) return 9 / 19.5;
  return sc.w / sc.h;
}

function openCastWindow() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const r = phoneRatio();
  // Portrait: 78% of the screen height; landscape: as wide as fits within 90% / 78%
  let height = area.height * 0.78;
  let width = height * r;
  if (width > area.width * 0.9) (width = area.width * 0.9), (height = width / r);
  width = Math.round(width);
  height = Math.round(height);
  if (VERBOSE) console.log("[cast] open", `${width}x${height}`, "ratio", r.toFixed(3));
  castWin = new BrowserWindow({
    x: Math.round(area.x + (area.width - width) / 2),
    y: Math.round(area.y + (area.height - height) / 2),
    width,
    height,
    title: "Phone Cast",
    icon: ICON,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    // Resizing is done by the page (aspect ratio kept), so Windows' own edges stay off
    resizable: false,
    maximizable: false,
    fullscreenable: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  // Its own taskbar button, not grouped under the Handshake window
  if (process.platform === "win32") castWin.setAppDetails({ appId: "Handshake.PhoneCast", appIconPath: ICON, relaunchDisplayName: "Phone Cast" });
  castWin.loadFile(path.join(__dirname, "..", "renderer", "cast.html"));
  castWin.webContents.on("console-message", (e) => {
    if (VERBOSE || e.level === "warning" || e.level === "error") console.log(`[cast:${e.level}] ${e.message}`);
  });
  castWin.on("closed", () => {
    castWin = null;
    // Closed by the user (Alt+F4, taskbar): stop the phone streaming as well
    if (server.state.session.mode === "mirror") server.endSession("Đã dừng");
  });
}

const CAST_MIN = 220; // shortest side, px
let castDrag = null; // { edge, bounds } while an edge is being dragged

// Fits the window to the stream (w x h): keeps the long side and the centre, stays on screen
function castFit(w, h) {
  if (!castWin || !(w > 0 && h > 0)) return;
  const b = castWin.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const r = w / h;
  // Already this shape (the video fires resize more than once): don't creep by rounding
  if (Math.abs(b.width - b.height * r) <= 1.5) return;
  let long = Math.max(b.width, b.height);
  long = Math.min(long, r >= 1 ? area.width * 0.9 : area.height * 0.92);
  let width = r >= 1 ? long : long * r;
  let height = r >= 1 ? long / r : long;
  if (r >= 1 && height > area.height * 0.92) (height = area.height * 0.92), (width = height * r);
  const cx = b.x + b.width / 2;
  const cy = b.y + b.height / 2;
  const x = Math.min(Math.max(area.x, cx - width / 2), area.x + area.width - width);
  const y = Math.min(Math.max(area.y, cy - height / 2), area.y + area.height - height);
  castWin.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
  if (VERBOSE) console.log("[cast] fit", `${w}x${h}`, "->", `${Math.round(width)}x${Math.round(height)}`);
}

// Drag from the page, dx/dy since it started: "move" shifts the window, an edge resizes it with
// the aspect ratio of the start bounds kept and the opposite edge (or corner) staying put.
function castResize(edge, dx, dy) {
  if (!castWin || !castDrag) return;
  const b = castDrag.bounds;
  if (edge === "move") return castWin.setBounds({ ...b, x: Math.round(b.x + dx), y: Math.round(b.y + dy) });
  const r = b.width / b.height;
  const sx = edge.includes("e") ? dx : edge.includes("w") ? -dx : 0;
  const sy = edge.includes("s") ? dy : edge.includes("n") ? -dy : 0;
  // Corners follow whichever axis moved more; plain edges follow their own axis
  let width = Math.abs(sx) >= Math.abs(sy * r) ? b.width + sx : (b.height + sy) * r;
  width = Math.max(width, r >= 1 ? CAST_MIN * r : CAST_MIN);
  const height = width / r;
  const x = edge.includes("w") ? b.x + b.width - width : edge === "n" || edge === "s" ? b.x + (b.width - width) / 2 : b.x;
  const y = edge.includes("n") ? b.y + b.height - height : edge === "e" || edge === "w" ? b.y + (b.height - height) / 2 : b.y;
  castWin.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
}

// ------------------------------------------------------------------ app lifecycle

// "Start with Windows": a Run entry in HKCU (no admin needed) that launches Handshake minimized.
// From source (npm start) the exe is electron.exe, so the app folder goes in front of the flag.
// Read back through executableWillLaunchAtLogin: openAtLogin misparses the saved args and stays
// false, while this one is right and also false when it is turned off in Task Manager > Startup.
function autostartOptions() {
  const flags = ["--minimized"];
  return { name: "Handshake", path: process.execPath, args: app.isPackaged ? flags : [app.getAppPath(), ...flags] };
}

function getAutostart() {
  return app.getLoginItemSettings(autostartOptions()).executableWillLaunchAtLogin;
}

function setAutostart(on) {
  app.setLoginItemSettings({ ...autostartOptions(), openAtLogin: !!on });
  return getAutostart();
}

// Pairing token survives restarts so an iPhone added to the Home Screen reconnects on its own
function loadConfig() {
  const file = path.join(app.getPath("userData"), "handshake.json");
  let config = {};
  try {
    config = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  if (!/^[0-9a-f]{8}$/.test(config.token || "")) {
    config.token = require("node:crypto").randomBytes(4).toString("hex");
    saveConfig(config);
  }
  return config;
}

function saveConfig(config) {
  const file = path.join(app.getPath("userData"), "handshake.json");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
}

app.whenReady().then(async () => {
  if (!GOT_LOCK) return;
  const config = loadConfig();
  server = new HandshakeServer({ port: 7420, name: os.hostname(), token: config.token });
  // Restore synced settings and persist them whenever either side changes one
  for (const [key, value] of Object.entries(config.settings || {})) {
    if (validateSetting(key, value)) server.state.settings[key] = value;
  }
  let saveTimer = null;
  server.on("state", (st) => {
    syncCastWindow(st);
    if (JSON.stringify(st.settings) === JSON.stringify(config.settings)) return;
    config.settings = { ...st.settings };
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => saveConfig(config), 500);
  });
  await server.start();
  server.setAddresses(lanAddresses());
  refreshDisplays();
  server.on("input", handleInput);
  obs.configure(config.obs);
  deck.load(config.deck);
  setupRemote();
  // HTTPS twin for Butz on web clients (microphone needs a secure context); optional
  loadCert(path.join(app.getPath("userData"), "https.pfx"), server.state.pc.addresses)
    .then((cert) => server.startSecure(cert))
    .then((port) => console.log(`Handshake HTTPS on port ${port}`))
    .catch((err) => console.error("[https]", err.message));
  if (VERBOSE) {
    // GET /debug/snapshot?page=mirror -> PNG of the PC window (local only), for automated checks
    server.debugSnapshot = async (params, res) => {
      const page = params.get("page");
      if (page && /^[a-z]+$/.test(page)) await win.webContents.executeJavaScript(`go(${JSON.stringify(page)})`);
      const click = params.get("click");
      if (click && /^[A-Za-z]+$/.test(click)) await win.webContents.executeJavaScript(`document.getElementById(${JSON.stringify(click)}).click()`);
      await new Promise((r) => setTimeout(r, Math.min(30000, Number(params.get("wait")) || 700)));
      const image = await win.webContents.capturePage();
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(image.toPNG());
    };
  }

  // getDisplayMedia() in the renderer captures the display or window chosen via hs:select-display.
  // A window that has closed in the meantime yields no source, so getDisplayMedia() fails.
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: [pendingWindowId ? "window" : "screen"], thumbnailSize: { width: 0, height: 0 } });
      const source = pendingWindowId
        ? sources.find((s) => s.id === pendingWindowId)
        : sources.find((s) => s.display_id === pendingDisplayId) || sources[0];
      if (VERBOSE) console.log("[capture]", pendingWindowId || pendingDisplayId, "->", source?.id, source?.name);
      callback(source ? { video: source } : {});
    } catch (err) {
      console.error("[capture] failed", err);
      callback({});
    }
  });

  ipcMain.handle("hs:info", () => infoPayload());
  ipcMain.handle("hs:remote-snapshot", () => remoteSnapshot());
  ipcMain.handle("hs:dex-status", () => butz.status());
  ipcMain.handle("hs:dex-text", async (_e, text) => {
    if (typeof text !== "string" || !text.trim()) return null;
    return { text: text.trim(), ...(await butz.command(text.trim().slice(0, 300))) };
  });
  // Butz page button: the Butz app's Console (started first when it is not running)
  ipcMain.handle("hs:butz-open", () => butz.open());

  // Native engine (120 fps pipeline)
  const toWindow = (evt) => win?.webContents.send("hs:engine", evt);
  engine.on("bench-line", (e) => toWindow({ kind: "bench", ...e }));
  engine.on("host-event", (e) => toWindow({ kind: "host", ...e }));
  ipcMain.handle("hs:engine-devices", () => engine.devices());
  ipcMain.handle("hs:engine-bench", async (_e, opts) => {
    try {
      return { ok: true, ...(await engine.runBench(opts)) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle("hs:engine-host", (_e, on, opts) => (on ? engine.startHost(opts || {}) : (engine.stopHost(), true)));

  ipcMain.handle("hs:autostart-get", () => getAutostart());
  ipcMain.handle("hs:autostart-set", (_e, on) => setAutostart(on));

  // DoubleTaskbar (one of the three main features). PC-only, so it lives in the config file rather than the synced settings.
  taskbar.on("event", (e) => win?.webContents.send("hs:taskbar", e));
  ipcMain.handle("hs:taskbar-status", () => ({ ...taskbar.status(), enabled: !!config.taskbar }));
  ipcMain.handle("hs:taskbar", (_e, on) => {
    config.taskbar = !!on;
    saveConfig(config);
    if (on) return taskbar.start();
    taskbar.stop();
    return true;
  });
  ipcMain.handle("hs:taskbar-show", () => taskbar.show());
  ipcMain.handle("hs:taskbar-test-toast", () => taskbar.testToast());
  ipcMain.handle("hs:taskbar-test-battery", () => taskbar.testBattery());
  ipcMain.handle("hs:taskbar-options", (_e, options) => {
    config.taskbarOptions = taskbar.setOptions(options || {});
    saveConfig(config);
    return config.taskbarOptions;
  });
  if (config.taskbarOptions) taskbar.setOptions(config.taskbarOptions);
  if (config.taskbar && !SNAPSHOT) taskbar.start();

  // USB cable. Android (adb): plugging a phone in tunnels the hub and opens Handshake on it.
  // iPhone (usbmux, native app): its listeners are bridged to hs-engine host / mirror on this PC.
  const usbStatus = () => ({ ...usb.status(), ios: usbmux.status() });
  usb.on("change", () => win?.webContents.send("hs:usb", usbStatus()));
  usbmux.on("change", () => win?.webContents.send("hs:usb", usbStatus()));
  if (!SNAPSHOT) usbmux.start();
  ipcMain.handle("hs:usb-status", () => usbStatus());
  ipcMain.handle("hs:usb-auto-open", (_e, on) => {
    config.usbAutoOpen = !!on;
    saveConfig(config);
    usb.setAutoOpen(on);
  });
  ipcMain.handle("hs:usb-open", (_e, serial) => usb.open(String(serial)));
  ipcMain.handle("hs:usb-install", (_e, serial) => usb.install(String(serial)));
  usb.setAutoOpen(config.usbAutoOpen !== false);
  server
    .startUsb()
    .then((port) => {
      console.log(`Handshake USB on 127.0.0.1:${port}`);
      if (!SNAPSHOT) usb.start();
    })
    .catch((err) => console.error("[usb]", err.message));

  ipcMain.handle("hs:select-display", (_e, displayId, windowId) => {
    pendingDisplayId = String(displayId);
    pendingWindowId = typeof windowId === "string" && /^window:\d+:\d+$/.test(windowId) ? windowId : null;
    // A minimized window captures as a frozen frame: bring it back before capturing
    if (pendingWindowId) input.focus(Number(pendingWindowId.split(":")[1]));
    return true;
  });
  // Windows to pick from on the Display page, with a small preview of each (not Handshake itself)
  ipcMain.handle("hs:list-windows", async () => {
    const own = new Set(BrowserWindow.getAllWindows().map((w) => w.getMediaSourceId()));
    const sources = await desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 320, height: 200 }, fetchWindowIcons: true });
    return sources
      .filter((s) => !own.has(s.id) && s.name && !s.thumbnail.isEmpty())
      .map((s) => ({ id: s.id, title: s.name, thumb: s.thumbnail.toDataURL(), icon: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : null }));
  });

  // Deck (Stream Deck–style grid on the phone remote). Set up here on the PC only.
  ipcMain.handle("hs:deck-get", () => ({
    ...deck.saved(),
    presets: PRESETS,
    sizes: SIZES,
    live: deck.live(),
    list: deckPhones(),
    obs: { host: obs.config.host, port: obs.config.port, hasPassword: !!obs.config.password },
    obsStatus: obs.statusText(),
  }));
  ipcMain.handle("hs:deck-save", (_e, saved) => {
    config.deck = deck.load(saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {});
    saveConfig(config);
    pushDeckLayouts();
    lastDeckPhones = JSON.stringify(deckPhones());
    return { ...config.deck, list: deckPhones() };
  });
  ipcMain.handle("hs:deck-run", (_e, id) => deck.run(String(id)));
  ipcMain.handle("hs:obs-config", (_e, cfg) => {
    const next = { host: cfg?.host, port: Number(cfg?.port), password: typeof cfg?.password === "string" ? cfg.password : obs.config.password };
    obs.configure(next);
    config.obs = { ...obs.config };
    saveConfig(config);
    if (obs.wanted && obs.status !== "connected") obs.reconnect();
    return obs.statusText();
  });
  // Scene names for the editor; connects for a moment if no button uses OBS yet
  ipcMain.handle("hs:obs-scenes", async () => {
    const wasWanted = obs.wanted;
    obs.setWanted(true);
    try {
      for (let i = 0; i < 20 && obs.status !== "connected" && obs.status !== "auth-failed"; i++) await new Promise((r) => setTimeout(r, 150));
      return { ok: true, scenes: await obs.scenes() };
    } catch (err) {
      return { ok: false, error: err.message };
    } finally {
      if (!wasWanted && !deck.usesObs()) obs.setWanted(false);
    }
  });
  ipcMain.handle("hs:open-mockup", () => {
    openAuxWindow(`http://127.0.0.1:${server.state.pc.port}/mockup`, { width: 1400, height: 900, title: "Handshake – Mockup iOS" });
  });
  ipcMain.handle("hs:open-phone-preview", () => {
    openAuxWindow(`http://127.0.0.1:${server.state.pc.port}/?k=${server.state.pc.token}&name=Xem%20th%E1%BB%AD`, {
      width: 410,
      height: 860,
      title: "Xem thử phía iPhone",
    });
  });
  ipcMain.handle("hs:cast-show", () => {
    if (!castWin) return false;
    if (castWin.isMinimized()) castWin.restore();
    castWin.focus();
    return true;
  });
  ipcMain.handle("hs:cast-fit", (_e, w, h) => castFit(Number(w), Number(h)));
  ipcMain.handle("hs:cast-resize", (_e, phase, edge, dx, dy) => {
    if (!castWin || !/^(move|n|s|e|w|ne|nw|se|sw)$/.test(edge)) return;
    if (phase === "start") castDrag = { edge, bounds: castWin.getBounds() };
    else if (phase === "move") castResize(edge, Number(dx) || 0, Number(dy) || 0);
    else castDrag = null;
  });
  ipcMain.handle("hs:cast-pin", (_e, on) => {
    if (!castWin) return false;
    castWin.setAlwaysOnTop(!!on, "floating");
    return castWin.isAlwaysOnTop();
  });
  ipcMain.handle("hs:cast-minimize", () => castWin?.minimize());
  ipcMain.handle("hs:save-screenshot", (_e, dataUrl) => {
    const dir = path.join(app.getPath("pictures"), "Handshake");
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `iphone-${new Date().toISOString().replace(/[:.]/g, "-")}.png`);
    fs.writeFileSync(file, Buffer.from(dataUrl.split(",")[1], "base64"));
    shell.showItemInFolder(file);
    return file;
  });

  for (const ev of ["display-added", "display-removed", "display-metrics-changed"]) screen.on(ev, refreshDisplays);

  // LAN address may change (Wi-Fi switch); refresh periodically
  setInterval(async () => {
    const addrs = lanAddresses();
    if (addrs.join() !== server.state.pc.addresses.join()) {
      server.setAddresses(addrs);
      win?.webContents.send("hs:info", await infoPayload());
    }
  }, 5000);

  if (!SNAPSHOT) createTray();
  createWindow();
  console.log(`Handshake listening on ${server.state.pc.url}`);
});

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// Icon in the notification area: click opens the window, right click has Mở / Thoát
function createTray() {
  tray = new Tray(ICON);
  tray.setToolTip("Handshake");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Mở Handshake", click: showWindow },
      { type: "separator" },
      { label: "Thoát", click: () => app.quit() },
    ]),
  );
  tray.on("click", showWindow);
  tray.on("double-click", showWindow);
}

app.on("second-instance", showWindow);

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  quitting = true;
  tray?.destroy();
  tray = null;
  input.stop();
  system.stop();
  engine.stopAll();
  taskbar.stop();
  usb.stop();
  usbmux.stop();
  obs.stop();
  butz.stop();
  server?.stop();
});
