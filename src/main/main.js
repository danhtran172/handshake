// Electron main process: window, hub server, display enumeration, screen-capture source
// selection, touch-to-mouse injection and the cast window that shows the phone's screen in
// mirror mode.

const { app, BrowserWindow, ipcMain, screen, session, desktopCapturer, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const QRCode = require("qrcode");
const { HandshakeServer } = require("./server.js");
const { InputInjector } = require("./input.js");
const { Engine } = require("./engine.js");
const { validateSetting } = require("../shared/state.js");

const args = process.argv.slice(1);
const argValue = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=").slice(1).join("=");
const DEV = args.includes("--dev");
const VERBOSE = DEV || args.includes("--verbose");
const SNAPSHOT = argValue("snapshot");
const PAGE = argValue("page");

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
let server = null;
let pendingDisplayId = null;
const input = new InputInjector();
const engine = new Engine();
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

function handleInput(msg) {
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

// ------------------------------------------------------------------ window

async function infoPayload() {
  const st = server.state;
  return {
    port: st.pc.port,
    token: st.pc.token,
    url: st.pc.url,
    wsUrl: `ws://127.0.0.1:${st.pc.port}/ws`,
    qr: await QRCode.toDataURL(st.pc.url, { margin: 1, width: 360, color: { dark: "#2a2723", light: "#00000000" } }),
    addresses: st.pc.addresses,
    platform: process.platform,
    page: PAGE || null,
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
    backgroundColor: "#f5efe1",
    autoHideMenuBar: true,
    show: !SNAPSHOT,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.loadFile(path.join(__dirname, "..", "renderer", "index.html"));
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
    backgroundColor: "#f5efe1",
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

  // getDisplayMedia() in the renderer captures the display chosen via hs:select-display
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
      const source = sources.find((s) => s.display_id === pendingDisplayId) || sources[0];
      if (VERBOSE) console.log("[capture]", pendingDisplayId, "->", source?.id, source?.name);
      callback(source ? { video: source } : {});
    } catch (err) {
      console.error("[capture] failed", err);
      callback({});
    }
  });

  ipcMain.handle("hs:info", () => infoPayload());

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
  ipcMain.handle("hs:select-display", (_e, displayId) => {
    pendingDisplayId = String(displayId);
    return true;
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

  createWindow();
  console.log(`Handshake listening on ${server.state.pc.url}`);
});

app.on("second-instance", () => {
  if (win) {
    if (win.isMinimized()) win.restore();
    win.focus();
  }
});

app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  input.stop();
  engine.stopAll();
  server?.stop();
});
