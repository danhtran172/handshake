// Phone web client (iPhone Safari, Android Chrome, and the Android app's WebView).
// Screens are driven by the synced session state, except the remote which is local:
//   home    - choose a mode, synced settings
//   viewer  - PC display on the phone (display mode), touch -> mouse input
//   mirror  - mirror mode: the Android app casts the real screen (MediaProjection), browsers a demo
//             canvas; the native iOS app uses ReplayKit instead
//   remote  - keyboard, touchpad and media remote (remote.js)

const { settingsPanel, changedSettings, toast, applyTheme, sessionPill, formatStats } = HandshakeUI;
const { QUALITY, streamKbps } = HandshakeState;
const $ = (id) => document.getElementById(id);

const params = new URLSearchParams(location.search);
const token = params.get("k") || sessionStorage.getItem("hs.k") || "";
if (token) sessionStorage.setItem("hs.k", token);

const android = /Android/.test(navigator.userAgent);
const inAndroidApp = !!window.HandshakeAndroid;

function defaultName() {
  const ua = navigator.userAgent;
  if (inAndroidApp) return window.HandshakeAndroid.deviceName?.() || "Điện thoại Android";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Điện thoại Android";
  return "Trình duyệt";
}

function modelString() {
  const ua = navigator.userAgent;
  const ios = ua.match(/OS (\d+)_(\d+)/);
  if (/iPhone|iPad/.test(ua) && ios) return `${/iPad/.test(ua) ? "iPad" : "iPhone"} · iOS ${ios[1]}.${ios[2]}`;
  const droid = ua.match(/Android ([\d.]+)/);
  if (droid) return `Android ${droid[1]}${inAndroidApp ? " · app" : ""}`;
  if (/Edg\//.test(ua)) return "Edge";
  if (/Chrome\//.test(ua)) return "Chrome";
  if (/Safari\//.test(ua)) return "Safari";
  return "";
}

let deviceName = params.get("name") || localStorage.getItem("hs.name") || defaultName();
// Stable id of this phone, so the PC can give it its own Hand Deck grid
const deviceUid =
  localStorage.getItem("hs.uid") ||
  (() => {
    const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
    localStorage.setItem("hs.uid", id);
    return id;
  })();
let state = null;
let screenName = "home";
let settingsUi = null;

const client = new HandshakeClient(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`, {
  role: "ios",
  token,
  name: deviceName,
  uid: deviceUid,
  model: modelString(),
  platform: android ? "android" : /iPhone|iPad/.test(navigator.userAgent) ? "ios" : "web",
  caps: {
    webrtc: HandshakeRTC.supported(),
    captureStream: typeof HTMLCanvasElement !== "undefined" && "captureStream" in HTMLCanvasElement.prototype,
    webcodecs: HandshakeWsVideo.receiverSupported(),
    encoder: HandshakeWsVideo.senderSupported(),
    nativeCast: !!window.HandshakeAndroid?.startScreenCast,
    screen: { w: screen.width, h: screen.height, dpr: devicePixelRatio || 1 },
  },
});

// On a USB cable the page is served from 127.0.0.1 (adb reverse): TCP only, so no WebRTC
const cable = ["127.0.0.1", "localhost"].includes(location.hostname);

// ------------------------------------------------------------------ screens

function show(name) {
  if (screenName === name) return;
  const prev = screenName;
  screenName = name;
  for (const id of ["home", "viewer", "mirror", "remote"]) $(id).hidden = id !== name;
  if (prev === "viewer") viewer.stop();
  if (prev === "mirror") sender.stop();
  if (prev === "remote") remote.close();
  if (name === "viewer") viewer.start();
  if (name === "mirror") sender.start();
  if (name === "remote") remote.open();
}

function route() {
  const s = state.session;
  const mine = s.deviceId === client.id;
  if (mine && s.mode === "display") show("viewer");
  else if (mine && s.mode === "mirror") show("mirror");
  else if (screenName !== "remote") show("home");
}

function render(prev) {
  applyTheme(state.settings);
  HandshakeWake.setEnabled(state.settings.keepAwake !== false);
  settingsUi.update(state.settings, changedSettings(prev, state));
  $("pcName").textContent = state.pc.name || "PC";
  const s = state.session;
  const mine = s.deviceId === client.id;
  const busy = s.mode && !mine;
  if (!client.open) $("pcSub").textContent = connLost ? "Mất kết nối · đang thử lại…" : "Đang kết nối lại…";
  else $("pcSub").textContent = busy ? "PC đang bận với thiết bị khác" : `${state.pc.addresses[0] || location.hostname} · ${state.displays.length} màn hình`;
  sessionPill($("sessionPill"), mine ? s : { ...s, mode: null, status: "idle" });
  for (const b of document.querySelectorAll(".mode-card[data-mode]")) b.disabled = !client.open || busy;
  $("btnRemote").disabled = !client.open;
  for (const b of $("touchSeg").children) b.setAttribute("aria-pressed", String(b.dataset.value === state.settings.touchMode));
  $("viewerStats").textContent = mine && s.mode === "display" ? formatStats(state.stats, s.transport) : "";
  $("mirrorStats").textContent = mine && s.mode === "mirror" ? formatStats(state.stats, s.transport) : "";
  sessionPill($("mirrorPill"), s);
  if (mine && s.status === "error" && s.error) toast(s.error);
}

// ------------------------------------------------------------------ viewer: PC display -> iPhone

const viewer = {
  peer: null,
  ws: null, // "stream" transport: H.264 over the hub socket (wsvideo.js)
  transport: null,
  pending: [],

  start() {
    this.transport = null;
    $("viewerWait").hidden = false;
    $("viewerWaitSub").textContent = "Chờ PC bắt đầu phát";
    $("remoteVideo").hidden = false;
    $("jpegCanvas").hidden = true;
    showToolbar();
    HandshakeWake.set("viewer", true);
  },

  stop() {
    this.peer?.close();
    this.peer = null;
    this.ws?.close();
    this.ws = null;
    this.pending = [];
    $("remoteVideo").srcObject = null;
    HandshakeWake.set("viewer", false);
  },

  async onSignal(data) {
    if (data.transport) {
      this.transport = data.transport;
      this.ws?.close();
      this.ws = null;
      if (data.transport === "webrtc") {
        $("viewerWaitSub").textContent = "Đang kết nối WebRTC…";
        return;
      }
      // JPEG and H.264 over the socket both draw on the canvas
      this.peer?.close();
      this.peer = null;
      $("remoteVideo").hidden = true;
      $("jpegCanvas").hidden = false;
      $("viewerWaitSub").textContent = data.transport === "stream" ? "Đang nhận hình (H.264)…" : "Đang nhận hình (JPEG)…";
      if (data.transport === "stream") {
        this.ws = new HandshakeWsVideo.Receiver({
          canvas: $("jpegCanvas"),
          signal: (d) => client.signal("pc", d),
          onFrame: () => ($("viewerWait").hidden = true),
          onError: (err) => client.signal("pc", { failed: err.message }),
        });
      }
      return;
    }
    if (this.ws) return this.ws.onSignal(data);
    if (!this.peer) {
      if (!data.sdp) return this.pending.push(data);
      const video = $("remoteVideo");
      this.peer = new HandshakeRTC.Peer({
        signal: (d) => client.signal("pc", d),
        onTrack: (stream) => {
          video.srcObject = stream;
          video.play().catch(() => {});
        },
      });
    }
    await this.peer.handleSignal(data);
    for (const d of this.pending.splice(0)) await this.peer.handleSignal(d);
  },

  async onJpeg(buf) {
    if (screenName !== "viewer") return;
    if (this.ws) return this.ws.onBinary(buf);
    const canvas = $("jpegCanvas");
    const blob = new Blob([buf], { type: "image/jpeg" });
    try {
      let img;
      if (typeof createImageBitmap === "function") img = await createImageBitmap(blob);
      else {
        img = new Image();
        img.src = URL.createObjectURL(blob);
        await img.decode();
        URL.revokeObjectURL(img.src);
      }
      if (canvas.width !== img.width || canvas.height !== img.height) {
        canvas.width = img.width;
        canvas.height = img.height;
      }
      canvas.getContext("2d").drawImage(img, 0, 0);
      img.close?.();
      $("viewerWait").hidden = true;
    } finally {
      client.send({ t: "ack" });
    }
  },
};

$("remoteVideo").addEventListener("playing", () => ($("viewerWait").hidden = true));
$("btnExit").addEventListener("click", () => client.send({ t: "session.stop" }));
for (const b of $("touchSeg").children) b.addEventListener("click", () => client.set("settings.touchMode", b.dataset.value));

let toolbarTimer = null;
function showToolbar() {
  $("toolbar").classList.add("show");
  clearTimeout(toolbarTimer);
  toolbarTimer = setTimeout(() => $("toolbar").classList.remove("show"), 3500);
}
$("toolbarHandle").addEventListener("click", showToolbar);

// ------------------------------------------------------------------ touch -> PC mouse

// Rectangle where the picture is actually drawn inside the viewer (object-fit: contain)
function contentRect() {
  const layer = $("touchLayer").getBoundingClientRect();
  const video = $("remoteVideo");
  const canvas = $("jpegCanvas");
  const w = !video.hidden && video.videoWidth ? video.videoWidth : canvas.width;
  const h = !video.hidden && video.videoHeight ? video.videoHeight : canvas.height;
  if (!w || !h) return layer;
  const scale = Math.min(layer.width / w, layer.height / h);
  const cw = w * scale;
  const ch = h * scale;
  return { left: layer.left + (layer.width - cw) / 2, top: layer.top + (layer.height - ch) / 2, width: cw, height: ch };
}

function norm(t) {
  const r = contentRect();
  return { x: (t.clientX - r.left) / r.width, y: (t.clientY - r.top) / r.height };
}

function sendInput(msg) {
  client.send({ t: "input", kind: "pointer", ...msg });
}

const gesture = { kind: "none", start: null, last: null, startTime: 0, timer: null, moved: 0, mid: null };
let moveQueued = null;

function flushMove() {
  if (moveQueued) sendInput(moveQueued);
  moveQueued = null;
}

function queueMove(msg) {
  if (msg.action === "rel" && moveQueued?.action === "rel") {
    moveQueued.dx += msg.dx;
    moveQueued.dy += msg.dy;
    return;
  }
  if (!moveQueued) requestAnimationFrame(flushMove);
  moveQueued = msg;
}

const layer = $("touchLayer");

layer.addEventListener("touchstart", (e) => {
  e.preventDefault();
  const trackpad = state?.settings.touchMode === "trackpad";
  if (e.touches.length === 1) {
    const t = e.touches[0];
    Object.assign(gesture, { kind: "pending", start: t, last: { x: t.clientX, y: t.clientY }, startTime: Date.now(), moved: 0 });
    clearTimeout(gesture.timer);
    if (!trackpad) {
      // Holding still starts a drag (select text, move windows)
      gesture.timer = setTimeout(() => {
        if (gesture.kind !== "pending") return;
        gesture.kind = "drag";
        sendInput({ action: "down", ...norm(gesture.start) });
        navigator.vibrate?.(10);
      }, 450);
    }
  } else if (e.touches.length === 2) {
    clearTimeout(gesture.timer);
    if (gesture.kind === "drag") sendInput({ action: "up" });
    const [a, b] = e.touches;
    Object.assign(gesture, {
      kind: "two",
      startTime: Date.now(),
      moved: 0,
      mid: { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 },
      start: a,
    });
  }
}, { passive: false });

layer.addEventListener("touchmove", (e) => {
  e.preventDefault();
  const trackpad = state?.settings.touchMode === "trackpad";
  if (gesture.kind === "two" && e.touches.length >= 2) {
    const [a, b] = e.touches;
    const mid = { x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    const dx = mid.x - gesture.mid.x;
    const dy = mid.y - gesture.mid.y;
    gesture.moved += Math.abs(dx) + Math.abs(dy);
    gesture.mid = mid;
    // Natural scrolling: fingers down = content down = wheel up
    sendInput({ action: "wheel", dy: -dy * 3, dx: -dx * 3 });
    return;
  }
  const t = e.touches[0];
  if (!t || gesture.kind === "none") return;
  const dx = t.clientX - gesture.last.x;
  const dy = t.clientY - gesture.last.y;
  gesture.last = { x: t.clientX, y: t.clientY };
  gesture.moved += Math.abs(dx) + Math.abs(dy);
  if (trackpad) {
    const r = contentRect();
    const accel = 1.2 + Math.min(1.6, Math.hypot(dx, dy) / 12);
    queueMove({ action: "rel", dx: (dx * accel) / r.width, dy: (dy * accel) / r.height });
    return;
  }
  if (gesture.kind === "pending" && gesture.moved > 8) {
    clearTimeout(gesture.timer);
    gesture.kind = "drag";
    sendInput({ action: "down", ...norm(gesture.start) });
  }
  if (gesture.kind === "drag") queueMove({ action: "move", ...norm(t) });
}, { passive: false });

layer.addEventListener("touchend", (e) => {
  e.preventDefault();
  clearTimeout(gesture.timer);
  const trackpad = state?.settings.touchMode === "trackpad";
  const quick = Date.now() - gesture.startTime < 300;
  if (gesture.kind === "two") {
    if (e.touches.length === 0) {
      if (quick && gesture.moved < 12) sendInput(trackpad ? { action: "tap", button: 2 } : { action: "tap", button: 2, ...norm(gesture.start) });
      gesture.kind = "none";
    }
    return;
  }
  const t = e.changedTouches[0];
  if (gesture.kind === "pending") {
    if (trackpad) {
      if (quick && gesture.moved < 10) sendInput({ action: "tap" });
    } else {
      sendInput({ action: "tap", ...norm(t) });
    }
  } else if (gesture.kind === "drag") {
    flushMove();
    sendInput({ action: "up", ...norm(t) });
  }
  if (e.touches.length === 0) gesture.kind = "none";
}, { passive: false });

layer.addEventListener("touchcancel", () => {
  if (gesture.kind === "drag") sendInput({ action: "up" });
  gesture.kind = "none";
});

// Mouse support, for testing the client in a desktop browser
let mouseDown = false;
layer.addEventListener("mousedown", (e) => {
  mouseDown = true;
  sendInput({ action: "down", button: e.button, ...norm(e) });
});
layer.addEventListener("mousemove", (e) => mouseDown && queueMove({ action: "move", ...norm(e) }));
layer.addEventListener("mouseup", (e) => {
  mouseDown = false;
  sendInput({ action: "up", button: e.button, ...norm(e) });
});
layer.addEventListener("wheel", (e) => sendInput({ action: "wheel", dy: -e.deltaY, dx: e.deltaX }), { passive: true });
layer.addEventListener("contextmenu", (e) => e.preventDefault());

// ------------------------------------------------------------------ mirror: demo sender (iPhone -> PC)

// Android app: the real screen (MediaProjection), encoded natively and sent on its own socket.
// Elsewhere a demo canvas: WebRTC on Wi-Fi, H.264 over the hub socket on a cable or when WebRTC fails.
const sender = {
  peer: null,
  ws: null, // HandshakeWsVideo.Sender of the demo canvas
  native: false,
  stream: null,
  raf: 0,
  frame: 0,

  async start() {
    HandshakeWake.set("mirror", true);
    const canvas = $("demoCanvas");
    const native = !!window.HandshakeAndroid?.startScreenCast;
    canvas.hidden = native;
    $("nativeCast").hidden = !native;
    if (native) return this.startNative();
    const canRtc = "captureStream" in canvas && HandshakeRTC.supported();
    const canStream = HandshakeWsVideo.senderSupported();
    const transport = state.settings.transport;
    if (!canRtc && !canStream) {
      client.send({ t: "session.status", status: "error", error: "Trình duyệt trên máy này chưa hỗ trợ phát demo (cần iOS 16.4 / Chrome 94 trở lên)" });
      return;
    }
    this.draw();
    if (canStream && (!canRtc || transport === "stream" || transport === "jpeg" || (transport === "auto" && cable))) return this.startStream();
    const fps = state.settings.fps;
    this.stream = canvas.captureStream(fps);
    const q = QUALITY[state.settings.quality];
    this.peer = new HandshakeRTC.Peer({
      signal: (d) => client.signal("pc", d),
      onState: (st) => {
        if (st !== "failed") return;
        if (canStream && transport === "auto") return this.startStream();
        client.send({ t: "session.status", status: "error", error: "PC không nhận được hình" });
      },
    });
    try {
      await this.peer.sendStream(this.stream, { kbps: streamKbps(q.kbps, fps), fps });
    } catch (err) {
      client.send({ t: "session.status", status: "error", error: err.message });
    }
  },

  startStream() {
    this.peer?.close();
    this.peer = null;
    const q = QUALITY[state.settings.quality];
    const fps = state.settings.fps;
    this.ws = new HandshakeWsVideo.Sender({
      send: (buf) => client.sendBinary(buf),
      signal: (d) => client.signal("pc", d),
      buffered: () => client.bufferedAmount,
      onError: (err) => client.send({ t: "session.status", status: "error", error: err.message }),
    });
    this.ws.setLimits({ kbps: streamKbps(q.kbps, fps), fps });
  },

  startNative() {
    const q = QUALITY[state.settings.quality];
    const fps = Math.min(60, state.settings.fps);
    $("nativeCastText").textContent = "Đang chờ cho phép ghi màn hình…";
    window.HandshakeAndroid.startScreenCast(
      JSON.stringify({
        // The app's socket speaks plain ws: on the HTTPS twin it goes to the hub's http port instead
        url: `ws://${location.hostname}:${location.protocol === "https:" ? state.pc.port : location.port || 80}/ws`,
        token,
        device: client.id,
        fps,
        kbps: streamKbps(Math.max(4000, q.kbps), fps),
      })
    );
    this.native = true;
  },

  // From the Android app: "live", "stopped" (from its notification), "denied" or "error"
  onNative(status, text) {
    if (!this.native) return;
    if (status === "live") {
      $("nativeCastText").textContent = "Màn hình điện thoại đang hiện trên PC. Bạn có thể chuyển sang app khác.";
    } else if (status === "denied" || status === "stopped") {
      this.native = false;
      if (status === "denied") toast("Chưa cho phép ghi màn hình");
      if (screenName === "mirror") client.send({ t: "session.stop" });
    } else if (status === "error") {
      client.send({ t: "session.status", status: "error", error: text || "Không phát được màn hình" });
    }
  },

  onSignal(data) {
    if (this.native) return; // the app's own socket gets these too
    if (this.ws) return this.ws.onSignal(data);
    return this.peer?.handleSignal(data);
  },

  stop() {
    HandshakeWake.set("mirror", false);
    clearTimeout(this.raf);
    if (this.native) window.HandshakeAndroid.stopScreenCast();
    this.native = false;
    this.peer?.close();
    this.peer = null;
    this.ws?.close();
    this.ws = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  },

  // Glass-style demo "home screen" so the PC has something moving to show
  draw() {
    const started = performance.now();
    const c = $("demoCanvas");
    const g = c.getContext("2d");
    const css = getComputedStyle(document.documentElement);
    const text = css.getPropertyValue("--text").trim() || "#1b1d22";
    const accent = css.getPropertyValue("--accent").trim() || "#0a7aff";
    const font = css.getPropertyValue("--font-display").trim();
    const dark = document.documentElement.dataset.theme === "titanium";
    this.frame++;
    // Wall-clock time, so the animation runs at the same speed at any frame rate
    const t = started / 1000;
    // Wallpaper: two slowly drifting colour blobs
    g.fillStyle = dark ? "#0c0e12" : "#e8ecf2";
    g.fillRect(0, 0, c.width, c.height);
    const blob = (x, y, r, color) => {
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, color);
      grad.addColorStop(1, color + "00");
      g.fillStyle = grad;
      g.fillRect(0, 0, c.width, c.height);
    };
    blob(80 + Math.sin(t * 0.7) * 40, 160, 320, dark ? "#1f3f78" : "#bcd5ff");
    blob(320, 640 + Math.cos(t * 0.5) * 60, 340, dark ? "#3d2468" : "#e2d6ff");
    g.fillStyle = text;
    g.font = `600 17px ${font}`;
    const now = new Date();
    g.fillText(now.toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" }), 28, 40);
    g.font = `200 64px ${font}`;
    g.fillText(now.toLocaleTimeString("vi-VN"), 36, 160);
    g.font = `500 18px ${font}`;
    g.globalAlpha = 0.7;
    g.fillText(`Demo từ ${deviceName}`, 40, 196);
    g.globalAlpha = 1;
    // App icons: glass tiles, the "active" one lit with the accent colour
    const icons = ["Ảnh", "Ghi chú", "Lịch", "Bản đồ", "Nhạc", "Thư", "Camera", "Cài đặt"];
    icons.forEach((label, i) => {
      const x = 40 + (i % 4) * 82;
      const y = 250 + Math.floor(i / 4) * 110;
      const lift = Math.sin(t * 2 + i) * 2;
      g.save();
      g.translate(x + 30, y + 30 + lift);
      g.fillStyle = i === Math.floor(t) % icons.length ? accent : dark ? "rgba(255,255,255,.14)" : "rgba(255,255,255,.62)";
      g.strokeStyle = dark ? "rgba(255,255,255,.28)" : "rgba(255,255,255,.95)";
      g.lineWidth = 1.5;
      roundRect(g, -30, -30, 60, 60, 17);
      g.fill();
      g.stroke();
      g.restore();
      g.fillStyle = text;
      g.font = `500 13px ${font}`;
      g.textAlign = "center";
      g.fillText(label, x + 30, y + 82);
      g.textAlign = "left";
    });
    // Moving accent wave
    g.strokeStyle = accent;
    g.lineWidth = 3;
    g.lineCap = "round";
    g.beginPath();
    for (let x = 30; x <= c.width - 30; x += 4) {
      const y = 560 + Math.sin(x / 26 + t * 3) * 18 + Math.sin(x / 9 - t * 5) * 4;
      if (x === 30) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    // Glass dock
    g.fillStyle = dark ? "rgba(255,255,255,.1)" : "rgba(255,255,255,.55)";
    g.strokeStyle = dark ? "rgba(255,255,255,.25)" : "rgba(255,255,255,.95)";
    g.lineWidth = 1.5;
    roundRect(g, 20, 700, c.width - 40, 96, 30);
    g.fill();
    g.stroke();
    g.fillStyle = text;
    g.font = `500 16px ${font}`;
    g.fillText(`khung #${this.frame}`, 40, 755);
    this.ws?.encode(c);
    // Timer instead of requestAnimationFrame: keeps frames flowing while the tab is not painted
    // (the time spent drawing comes off the wait, so 120 fps is not stretched to ~100)
    this.raf = setTimeout(() => this.draw(), Math.max(0, 1000 / (state?.settings.fps || 30) - (performance.now() - started)));
  },
};

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

$("btnMirrorStop").addEventListener("click", () => client.send({ t: "session.stop" }));

// ------------------------------------------------------------------ boot

settingsUi = settingsPanel($("settingsPanel"), (path, value) => client.set(path, value));
$("deviceName").value = deviceName;
$("deviceName").addEventListener("change", (e) => {
  deviceName = e.target.value.trim() || defaultName();
  localStorage.setItem("hs.name", deviceName);
  client.hello.name = deviceName;
  client.send({ t: "rename", name: deviceName });
});
for (const b of document.querySelectorAll(".mode-card[data-mode]")) {
  b.addEventListener("click", () => client.send({ t: "session.start", mode: b.dataset.mode }));
}
$("btnRemote").addEventListener("click", () => show("remote"));
$("btnRemoteBack").addEventListener("click", () => show("home"));
$("btnSwitchPc").hidden = !inAndroidApp;
$("btnSwitchPc").addEventListener("click", () => window.HandshakeAndroid.chooseServer());
// Android back button (app): leave the current screen before leaving the app
window.hsBack = () => {
  if (screenName === "remote") show("home");
  else if (screenName === "viewer" || screenName === "mirror") client.send({ t: "session.stop" });
  else return false;
  return true;
};

// connLost: the link dropped (or the first attempt failed) and is not back yet
let connLost = false;
client.on("connection", (st, code) => {
  if (st === "open") {
    if (connLost) toast("Đã kết nối lại với PC");
    connLost = false;
  } else if (st === "closed" && !connLost) {
    connLost = true;
    navigator.vibrate?.(200);
  }
  $("connDot").className = "status-dot " + (st === "open" ? "on" : connLost ? "off" : "wait");
  remote.onConnection(st);
  $("connBanner").hidden = !connLost;
  if (state) render(state);
  if (st === "closed" && code === 4001) {
    $("pcName").textContent = "Mã kết nối không đúng";
    $("pcSub").textContent = inAndroidApp ? "Bấm “Đổi PC” để nhập lại mã" : "Quét lại mã QR trên PC";
    $("connTitle").textContent = "Mã kết nối không đúng";
    $("connSub").textContent = $("pcSub").textContent;
  } else if (connLost) {
    $("connTitle").textContent = "Mất kết nối với PC";
    $("connSub").textContent = navigator.onLine === false ? "Điện thoại đang mất mạng · chờ Wi‑Fi…" : "Đang kết nối lại…";
  }
});
client.on("state", (next, prev) => {
  state = next;
  render(prev);
  route();
});
client.on("signal", (msg) => {
  if (msg.from !== "pc") return;
  if (screenName === "viewer") viewer.onSignal(msg.data).catch((e) => toast(e.message));
  else if (screenName === "mirror") Promise.resolve(sender.onSignal(msg.data)).catch((e) => toast(e.message));
});
window.hsCast = (status, text) => sender.onNative(status, text);
client.on("binary", (buf) => viewer.onJpeg(buf));
client.on("remote.state", (msg) => remote.onState(msg));
client.on("remote.spotify", (msg) => remote.onSpotify(msg));
client.on("remote.deck", (msg) => remote.onDeckResult(msg));
client.on("remote.dex", (msg) => phoneDex.onReply(msg));
client.on("butz", (msg) => phoneDex.onButz(msg));
client.on("error", (msg) => toast(msg.message));

// Handshake runs landscape on phones. The Android app is locked sideways natively; elsewhere
// the page asks to be locked (works once installed or in fullscreen) and, where that is not
// possible (Safari on iPhone), shows a hint while the phone is upright. A tap hides it.
if (!inAndroidApp) {
  const lockLandscape = () => screen.orientation?.lock?.("landscape").catch(() => {});
  lockLandscape();
  document.addEventListener("pointerdown", lockLandscape, { once: true });
  const hint = $("rotateHint");
  const upright = matchMedia("(orientation: portrait) and (max-width: 600px)");
  const showHint = () => (hint.hidden = !upright.matches || sessionStorage.getItem("hs.rotateHint") === "off");
  upright.addEventListener("change", showHint);
  hint.addEventListener("click", () => {
    sessionStorage.setItem("hs.rotateHint", "off");
    showHint();
  });
  showHint();
}

if (!token) {
  $("pcName").textContent = "Thiếu mã kết nối";
  $("pcSub").textContent = "Mở lại bằng cách quét mã QR trên PC";
} else {
  client.connect();
}
