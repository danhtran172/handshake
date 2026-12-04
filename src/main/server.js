// HTTP + WebSocket hub running inside the Electron main process.
//
//  - Serves the iPhone web client (src/ios) and shared assets (src/shared).
//  - Owns the canonical shared state and broadcasts it to every client on change,
//    so the PC window and the iPhone always show the same thing.
//  - Relays WebRTC signaling between the PC window and the iPhone.
//  - Forwards binary video between the PC window, the phone and the cast window: JPEG frames (fallback
//    transport) and their ACKs, and H.264 frames of the "stream" transport (src/shared/wsvideo.js), whose
//    acks travel as signals. Over a USB cable that is the only way, `adb reverse` carries TCP only.
//  - Remote control: phones with the remote screen open send keyboard/touchpad/media/deck
//    commands, and get the PC's volume, brightness, now-playing and deck buttons pushed back.
//  - Answers UDP discovery on the same port, so the Android app finds PCs on the LAN.
//  - Butz (voice assistant): phones stream microphone PCM as binary frames while the remote is open.
//  - Optional HTTPS twin (self-signed) on another port: browsers only give a page the microphone
//    in a secure context, so web clients open that one to talk to Butz.
//  - Optional USB listener on 127.0.0.1: `adb reverse` (usb.js) tunnels phones on a cable to it. Its clients
//    are tagged via "usb", and never count as local (no "pc" role, no debug endpoints).
//
// Phones of every platform use the role "ios" (the protocol name predates Android support);
// hello.platform tells them apart. The role "cast" is the PC's separate cast window: in mirror
// mode it receives the phone's stream, so the phone's signals addressed to "pc" go to it.
// The role "feed" is a second socket of a phone that is already connected (hello.device = its id): the
// Android app's native screen capture sends its H.264 frames on it, and gets the signals sent to the phone.

const http = require("node:http");
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const dgram = require("node:dgram");
const { EventEmitter } = require("node:events");
const { WebSocketServer } = require("ws");
const { createState, emptyStats, validateSetting } = require("../shared/state.js");

const ROOT = path.join(__dirname, "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
};
const ROUTES = [
  ["/ios/", path.join(ROOT, "ios")],
  ["/shared/", path.join(ROOT, "shared")],
];

class HandshakeServer extends EventEmitter {
  constructor({ port = 7420, name = "PC", token } = {}) {
    super();
    this.preferredPort = port;
    this.state = createState();
    this.state.pc.name = name;
    this.state.pc.token = token || crypto.randomBytes(4).toString("hex");
    this.clients = new Map(); // id -> { ws, role, name, model, ip }
    this.statsTimer = null;
    this.castQueue = []; // mirror signals that arrived before the cast window connected
  }

  async start() {
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
    this.http = this.attach(http.createServer());
    const port = await listenFrom(this.http, this.preferredPort);
    this.state.pc.port = port;
    this.startDiscovery(port);
    this.startHeartbeat();
    return port;
  }

  // Same pages and hub over TLS. cert: { pfx, passphrase } (self-signed, made by main.js)
  async startSecure(cert, preferredPort = 7443) {
    this.https = this.attach(https.createServer(cert));
    this.securePort = await listenFrom(this.https, preferredPort);
    this.setAddresses(this.state.pc.addresses);
    return this.securePort;
  }

  // Phones on a USB cable reach this through `adb reverse`; loopback only, the cable is the way in
  // (7425: 7430 and 7432 belong to hs-engine host and mirror, which the iPhone app reaches over usbmux)
  async startUsb(preferredPort = 7425) {
    this.usb = this.attach(http.createServer(), "usb");
    this.state.pc.usbPort = await listenFrom(this.usb, preferredPort, "127.0.0.1");
    return this.state.pc.usbPort;
  }

  attach(server, via = "lan") {
    server.on("request", (req, res) => this.onHttp(req, res, via));
    server.on("upgrade", (req, socket, head) => {
      if (new URL(req.url, "http://x").pathname !== "/ws") return socket.destroy();
      this.wss.handleUpgrade(req, socket, head, (ws) => this.onConnection(ws, req, via));
    });
    return server;
  }

  // Android app broadcasts "HANDSHAKE?" to UDP <port>; reply with how to reach this PC.
  // The pairing code is not included: the phone still needs it from the QR or the PC screen.
  startDiscovery(port) {
    this.udp = dgram.createSocket({ type: "udp4", reuseAddr: true });
    this.udp.on("error", (err) => console.error("[discovery]", err.message));
    this.udp.on("message", (buf, rinfo) => {
      if (buf.toString("utf8", 0, 10) !== "HANDSHAKE?") return;
      const reply = JSON.stringify({ handshake: 1, name: this.state.pc.name, port, addresses: this.state.pc.addresses });
      this.udp.send(reply, rinfo.port, rinfo.address);
    });
    this.udp.bind(port);
  }

  // A phone that walks out of Wi-Fi never sends a close frame: ping every socket and drop the
  // ones that stay silent, so the PC sees the device leave within seconds
  startHeartbeat() {
    this.heartbeat = setInterval(() => {
      const now = Date.now();
      for (const c of this.clients.values()) {
        // A phone casting from its native capture may have its page frozen in the background: the feed vouches for it
        if (now - c.lastSeen > 4000 && !this.feedsOf(c.id).some((f) => now - f.lastSeen < 4000)) c.ws.terminate();
        else if (c.ws.readyState === 1) c.ws.ping();
      }
    }, 1000);
  }

  stop() {
    clearInterval(this.heartbeat);
    this.udp?.close();
    for (const c of this.clients.values()) c.ws.close(1001);
    this.wss?.close();
    this.http?.close();
    this.https?.close();
    this.usb?.close();
  }

  // ------------------------------------------------------------------ HTTP

  onHttp(req, res, via) {
    const url = new URL(req.url, "http://x");
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === "/") {
      res.writeHead(302, { Location: "/ios/" + url.search });
      return res.end();
    }
    if (pathname === "/mockup" || pathname === "/mockup/") {
      res.writeHead(302, { Location: "/ios/mockup.html" });
      return res.end();
    }
    // Name only, like the UDP discovery reply: lets the Android app see a PC behind the cable
    if (pathname === "/hello.json") {
      res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ handshake: 1, name: this.state.pc.name, usb: via === "usb" }));
    }
    const local = via !== "usb" && ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(req.socket.remoteAddress);
    if (pathname === "/debug/snapshot" && this.debugSnapshot && local) return this.debugSnapshot(url.searchParams, res);
    for (const [prefix, dir] of ROUTES) {
      if (!pathname.startsWith(prefix)) continue;
      let rel = pathname.slice(prefix.length) || "index.html";
      if (rel.endsWith("/")) rel += "index.html";
      const file = path.normalize(path.join(dir, rel));
      if (!file.startsWith(dir)) break;
      return fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          return res.end("Không tìm thấy");
        }
        res.writeHead(200, {
          "Content-Type": MIME[path.extname(file)] || "application/octet-stream",
          "Cache-Control": "no-store",
        });
        res.end(data);
      });
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Không tìm thấy");
  }

  // ------------------------------------------------------------------ WebSocket

  onConnection(ws, req, via) {
    const id = crypto.randomBytes(4).toString("hex");
    const ip = via === "usb" ? "USB" : (req.socket.remoteAddress || "").replace(/^::ffff:/, "");
    const client = { id, ws, role: null, name: "", model: "", ip, via, lastSeen: Date.now() };
    this.clients.set(id, client);

    ws.on("pong", () => (client.lastSeen = Date.now()));
    ws.on("message", (data, isBinary) => {
      client.lastSeen = Date.now();
      if (isBinary) return this.onBinary(client, data);
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!client.role && msg.t !== "hello") return;
      this.onMessage(client, msg);
    });
    ws.on("close", () => this.onClose(client));
    ws.on("error", () => {});
  }

  onMessage(client, msg) {
    if (client.role === "feed" && msg.t !== "signal" && msg.t !== "ping") return;
    switch (msg.t) {
      case "hello":
        return this.onHello(client, msg);
      case "ping":
        return this.sendTo(client, { t: "pong" });
      case "set":
        return this.onSet(msg);
      case "session.start":
        return this.onSessionStart(client, msg);
      case "session.stop":
        return this.endSession("Đã dừng");
      case "display.select":
        if (this.state.displays.some((d) => d.id === msg.displayId)) {
          Object.assign(this.state.session, { displayId: msg.displayId, windowId: null, windowTitle: null });
          this.broadcastState();
        }
        return;
      case "window.select":
        // Only the PC window lists windows (with thumbnails), so only it picks one
        if (client.role !== "pc") return;
        if (msg.windowId === null || /^window:\d+:\d+$/.test(msg.windowId)) {
          this.state.session.windowId = msg.windowId;
          this.state.session.windowTitle = msg.windowId ? String(msg.title || "").slice(0, 120) : null;
          this.broadcastState();
        }
        return;
      case "session.status":
        return this.onSessionStatus(client, msg);
      case "stats":
        return this.onStats(msg);
      case "signal":
        return this.onSignal(client, msg);
      case "input":
        if (this.state.session.mode === "display" && this.state.session.deviceId === client.id) this.emit("input", msg);
        return;
      case "ack":
        return this.sendTo(this.pcClient(), { t: "ack" });
      case "remote.open":
      case "remote.close":
        if (client.role !== "ios") return;
        client.remote = msg.t === "remote.open";
        this.syncDevices();
        this.emit(client.remote ? "remote-open" : "remote-close", client);
        return;
      case "remote":
        if (client.role === "ios" && client.remote) this.emit("remote", msg, client);
        return;
      case "rename":
        if (client.role === "ios" && typeof msg.name === "string") {
          client.name = msg.name.slice(0, 40);
          this.syncDevices();
        }
        return;
      default:
        return;
    }
  }

  onHello(client, msg) {
    const isLocal = client.ip === "127.0.0.1" || client.ip === "::1";
    if (msg.role === "pc") {
      if (!isLocal) return client.ws.close(4003, "pc role is local only");
      // Only one PC window at a time
      const old = this.pcClient();
      if (old && old !== client) old.ws.close(4000, "replaced");
      client.role = "pc";
    } else if (msg.role === "cast") {
      if (!isLocal) return client.ws.close(4003, "cast role is local only");
      const old = this.castClient();
      if (old && old !== client) old.ws.close(4000, "replaced");
      client.role = "cast";
    } else if (msg.role === "feed") {
      const device = this.clients.get(msg.device);
      if (msg.token !== this.state.pc.token) return client.ws.close(4001, "bad token");
      if (device?.role !== "ios") return client.ws.close(4004, "unknown device");
      client.role = "feed";
      client.feedOf = device.id;
      client.name = device.name;
      // No state: the feed only carries video and its signals
      return this.sendTo(client, { t: "welcome", id: client.id });
    } else if (msg.role === "ios") {
      if (msg.token !== this.state.pc.token) return client.ws.close(4001, "bad token");
      client.role = "ios";
      client.name = String(msg.name || "iPhone").slice(0, 40);
      client.model = String(msg.model || "").slice(0, 60);
      // Stable id the page keeps in localStorage (the socket id changes on every reconnect)
      client.uid = typeof msg.uid === "string" && /^[a-z0-9]{8,32}$/.test(msg.uid) ? msg.uid : null;
      client.platform = ["ios", "android"].includes(msg.platform) ? msg.platform : "web";
      client.remote = false;
      client.caps = {
        webrtc: !!msg.caps?.webrtc,
        captureStream: !!msg.caps?.captureStream,
        webcodecs: !!msg.caps?.webcodecs, // can decode the "stream" transport
        encoder: !!msg.caps?.encoder, // can send it (mirror mode)
        nativeCast: !!msg.caps?.nativeCast, // Android app: the real screen, not the web demo
        screen: { w: Number(msg.caps?.screen?.w) || 0, h: Number(msg.caps?.screen?.h) || 0, dpr: Number(msg.caps?.screen?.dpr) || 1 },
      };
    } else {
      return client.ws.close(4002, "unknown role");
    }
    this.sendTo(client, { t: "welcome", id: client.id, state: this.state });
    if (client.role === "cast") for (const m of this.castQueue.splice(0)) this.sendTo(client, m);
    this.syncDevices();
    this.emit("client", client);
  }

  onSet(msg) {
    const [scope, key] = String(msg.path || "").split(".");
    if (scope !== "settings" || !validateSetting(key, msg.value)) return;
    this.state.settings[key] = msg.value;
    this.broadcastState();
  }

  onSessionStart(client, msg) {
    const mode = msg.mode === "mirror" ? "mirror" : msg.mode === "display" ? "display" : null;
    if (!mode) return;
    const deviceId = client.role === "ios" ? client.id : msg.deviceId;
    const device = this.clients.get(deviceId);
    if (!device || device.role !== "ios") return this.sendTo(client, { t: "error", message: "Chưa có iPhone nào kết nối" });
    if (!this.pcClient()) return this.sendTo(client, { t: "error", message: "Cửa sổ PC chưa sẵn sàng" });
    const displayId = msg.displayId ?? this.state.session.displayId ?? this.state.displays[0]?.id ?? null;
    const { windowId, windowTitle } = this.state.session;
    this.state.session = {
      mode,
      deviceId,
      displayId,
      windowId: mode === "display" ? windowId : null,
      windowTitle: mode === "display" ? windowTitle : null,
      status: "connecting",
      transport: null,
      startedAt: Date.now(),
      error: null,
    };
    this.state.stats = emptyStats();
    this.castQueue = [];
    this.broadcastState();
  }

  onSessionStatus(client, msg) {
    const s = this.state.session;
    if (!s.mode) return;
    if (msg.status === "live" || msg.status === "connecting") s.status = msg.status;
    if (msg.status === "error") {
      s.status = "error";
      s.error = String(msg.error || "Lỗi kết nối").slice(0, 200);
    }
    if (["webrtc", "stream", "jpeg"].includes(msg.transport)) s.transport = msg.transport;
    this.broadcastState();
  }

  onStats(msg) {
    const st = this.state.stats;
    for (const k of ["fps", "kbps", "rttMs", "width", "height", "idle", "level"]) {
      if (Number.isFinite(msg[k])) st[k] = Math.round(msg[k]);
    }
    // Stats change often; coalesce broadcasts to at most 2 per second
    if (!this.statsTimer) {
      this.statsTimer = setTimeout(() => {
        this.statsTimer = null;
        this.broadcastState();
      }, 500);
    }
  }

  onSignal(client, msg) {
    const from = client.role === "pc" || client.role === "cast" ? "pc" : client.role === "feed" ? client.feedOf : client.id;
    const out = { t: "signal", from, data: msg.data };
    if (msg.to === "pc" && this.state.session.mode === "mirror") {
      // The phone sends its offer right away; hold it until the cast window has connected
      const cast = this.castClient();
      if (cast) this.sendTo(cast, out);
      else if (this.castQueue.length < 200) this.castQueue.push(out);
      return;
    }
    const target = msg.to === "pc" ? this.pcClient() : this.clients.get(msg.to);
    if (!target) return;
    this.sendTo(target, out);
    // A phone's native capture gets them too (stream acks, key frame requests)
    if (target.role === "ios") for (const f of this.feedsOf(target.id)) this.sendTo(f, out);
  }

  onBinary(client, data) {
    const s = this.state.session;
    // Butz: microphone PCM from a phone with the remote open (the remote and casting are separate screens)
    if (client.role === "ios" && client.remote) return this.emit("remote-audio", data, client);
    // Mirror mode, "stream" transport: H.264 from the phone (its page or its native capture) -> cast window
    if (client.role === "ios" || client.role === "feed") {
      const id = client.feedOf || client.id;
      const cast = this.castClient();
      if (s.mode === "mirror" && s.deviceId === id && cast?.ws.readyState === 1) cast.ws.send(data, { binary: true });
      return;
    }
    // Display mode: JPEG or H.264 frames, PC window -> phone of the current session
    if (client.role !== "pc") return;
    const device = this.clients.get(this.state.session.deviceId);
    if (device && device.ws.readyState === 1) device.ws.send(data, { binary: true });
  }

  onClose(client) {
    this.clients.delete(client.id);
    if (client.role === "feed") return;
    for (const f of this.feedsOf(client.id)) f.ws.close(1001, "device left");
    if (client.remote) this.emit("remote-close", client);
    if (client.role === "ios" && this.state.session.deviceId === client.id) this.endSession(`Mất kết nối với ${client.name || "điện thoại"}`);
    else if (client.role === "pc" && this.state.session.mode) this.endSession("Mất kết nối với cửa sổ PC");
    else if (client.role === "cast" && this.state.session.mode === "mirror" && !this.castClient()) this.endSession("Đã dừng");
    this.syncDevices();
    this.emit("client-left", client);
  }

  endSession(reason) {
    this.state.session = {
      mode: null,
      deviceId: null,
      displayId: this.state.session.displayId,
      windowId: this.state.session.windowId,
      windowTitle: this.state.session.windowTitle,
      status: "idle",
      transport: null,
      startedAt: null,
      error: reason && reason !== "Đã dừng" ? reason : null,
    };
    this.state.stats = emptyStats();
    this.castQueue = [];
    this.broadcastState();
  }

  // ------------------------------------------------------------------ helpers

  pcClient() {
    for (const c of this.clients.values()) if (c.role === "pc") return c;
    return null;
  }

  feedsOf(id) {
    const out = [];
    for (const c of this.clients.values()) if (c.role === "feed" && c.feedOf === id) out.push(c);
    return out;
  }

  castClient() {
    for (const c of this.clients.values()) if (c.role === "cast") return c;
    return null;
  }

  syncDevices() {
    this.state.devices = [...this.clients.values()]
      .filter((c) => c.role === "ios")
      .map((c) => ({ id: c.id, uid: c.uid, name: c.name, model: c.model, ip: c.ip, via: c.via, platform: c.platform, remote: c.remote, caps: c.caps }));
    this.broadcastState();
  }

  setDisplays(displays) {
    this.state.displays = displays;
    if (!displays.some((d) => d.id === this.state.session.displayId)) {
      this.state.session.displayId = displays[0]?.id ?? null;
    }
    this.broadcastState();
  }

  setAddresses(addresses) {
    this.state.pc.addresses = addresses;
    const ip = addresses[0] || "127.0.0.1";
    this.state.pc.url = `http://${ip}:${this.state.pc.port}/?k=${this.state.pc.token}`;
    this.state.pc.secureUrl = this.securePort ? `https://${ip}:${this.securePort}/?k=${this.state.pc.token}` : "";
    this.broadcastState();
  }

  sendTo(client, msg) {
    if (client && client.ws.readyState === 1) client.ws.send(JSON.stringify(msg));
  }

  remoteClients() {
    return [...this.clients.values()].filter((c) => c.role === "ios" && c.remote);
  }

  // Remote-only messages (volume, media, brightness): only to phones with the remote screen open
  sendRemote(msg, only) {
    const payload = JSON.stringify(msg);
    for (const c of only ? [only] : this.remoteClients()) if (c.ws.readyState === 1) c.ws.send(payload);
  }

  phones() {
    return [...this.clients.values()].filter((c) => c.role === "ios");
  }

  // Butz to every phone, whichever screen it is on (a timer due, "tìm điện thoại", text sent over)
  sendPhones(msg) {
    const payload = JSON.stringify(msg);
    for (const c of this.phones()) if (c.ws.readyState === 1) c.ws.send(payload);
  }

  broadcastState() {
    this.state.updatedAt = Date.now();
    const payload = JSON.stringify({ t: "state", state: this.state });
    for (const c of this.clients.values()) if (c.role && c.role !== "feed" && c.ws.readyState === 1) c.ws.send(payload);
    this.emit("state", this.state);
  }
}

// Listens on the first free port from `from` (20 tries), on every interface unless `host` is given
async function listenFrom(server, from, host = "0.0.0.0") {
  for (let port = from; port < from + 20; port++) {
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          resolve();
        });
      });
      return port;
    } catch (err) {
      if (err.code !== "EADDRINUSE") throw err;
    }
  }
  throw new Error(`No free port from ${from}`);
}

module.exports = { HandshakeServer };
