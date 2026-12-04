// PC window. Renders everything from the synced state and runs the media side:
//   display mode: capture a PC display, or one window, and send it to the phone (WebRTC; H.264 over the
//                 hub socket on a USB cable or when WebRTC fails; JPEG last), with the battery saver
//                 (saver.js) adjusting frame rate and quality
//   mirror mode:  the phone's stream is received and shown by the separate cast window (cast.js);
//                 this page only starts/stops it
// The Remote, Hand Deck, Butz and Double Taskbar pages live in remote.js, deck.js, dex.js and taskbar.js.

const { el, settingsPanel, changedSettings, toast, applyTheme, sessionPill, formatStats } = HandshakeUI;
const { QUALITY, streamKbps } = HandshakeState;

const $ = (id) => document.getElementById(id);
const PAGES = {
  home: "Tổng quan",
  display: "Màn hình phụ",
  mirror: "Phone Cast",
  remote: "Controller",
  deck: "Hand Deck",
  dex: "Butz",
  taskbar: "Double Taskbar",
  settings: "Cài đặt",
  perf: "Hiệu năng",
};

let info = null;
let client = null;
let state = null;
let page = "home";
let selectedDevice = null; // device id chosen on the Display/Mirror pages
let settingsUi = null;
let sourceTab = null; // "display" | "window": what the Display page picks from
let windowList = null; // [{ id, title, thumb, icon }] once loaded

// ------------------------------------------------------------------ navigation

function go(name) {
  page = name;
  for (const s of document.querySelectorAll(".page")) s.hidden = s.dataset.page !== name;
  for (const b of document.querySelectorAll(".nav-item")) {
    if (b.dataset.go === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  $("pageTitle").innerHTML = `<span class="metal-text">${PAGES[name]}</span>`;
}

for (const b of document.querySelectorAll(".nav-item")) b.addEventListener("click", () => go(b.dataset.go));
// Links from one page to another inside the text
for (const a of document.querySelectorAll("a[data-go]")) {
  a.addEventListener("click", (e) => {
    e.preventDefault();
    go(a.dataset.go);
  });
}

// ------------------------------------------------------------------ rendering

function render(prev) {
  applyTheme(state.settings);
  settingsUi.update(state.settings, changedSettings(prev, state));

  const n = state.devices.length;
  const dp = $("devicePill");
  dp.className = "pill " + (n ? "ok" : "");
  dp.innerHTML = `<span class="dot"></span>${n} điện thoại`;
  sessionPill($("sessionPill"), state.session);

  if (!state.devices.some((d) => d.id === selectedDevice)) selectedDevice = state.devices[0]?.id ?? null;

  renderDevices();
  renderDisplayPage();
  renderMirrorPage();
  renderPcInfo();

  for (const b of document.querySelectorAll(".mode-card[data-mode]")) b.disabled = !n;
  window.renderRemotePage?.();
  for (const b of document.querySelectorAll(".nav-item .badge")) b.remove();
  if (state.session.mode) {
    const nav = document.querySelector(`.nav-item[data-go="${state.session.mode}"]`);
    nav.append(el("span", { class: "badge" }));
  }
}

function deviceLabel(d) {
  const where = d.via === "usb" ? "qua cáp" : d.ip;
  return d.model ? `${d.model} · ${where}` : where;
}

function deviceTitle(d) {
  const tags = [];
  if (d.platform === "android") tags.push(el("span", { class: "tag", text: "Android" }));
  if (d.platform === "ios") tags.push(el("span", { class: "tag", text: "iPhone" }));
  if (d.via === "usb") tags.push(el("span", { class: "tag", text: "Cáp USB" }));
  if (d.remote) tags.push(el("span", { class: "tag mark", text: "Controller" }));
  return el("div", { class: "title" }, [document.createTextNode(d.name), ...tags]);
}

function renderDevices() {
  const list = $("deviceList");
  list.textContent = "";
  $("deviceCount").textContent = state.devices.length ? `${state.devices.length} thiết bị` : "";
  if (!state.devices.length) {
    list.append(
      el("div", { class: "empty-list" }, [
        svg(`<svg viewBox="0 0 120 60"><rect x="44" y="6" width="30" height="48" rx="6" class="sk"/><path d="M14 30c8-10 16-10 24 0M82 30c8-10 16-10 24 0" class="sk" stroke-dasharray="3 5"/></svg>`),
        document.createTextNode("Chưa có điện thoại nào"),
      ])
    );
    return;
  }
  for (const d of state.devices) {
    const live = state.session.deviceId === d.id;
    list.append(
      el("div", { class: "row" }, [
        el("div", { class: "device-icon" + (live ? " live" : "") }),
        el("div", { class: "grow" }, [deviceTitle(d), el("div", { class: "sub", text: deviceLabel(d) })]),
        el("div", { class: "row-actions" }, live
          ? [el("button", { class: "btn small danger", text: "Dừng", onclick: stopSession })]
          : [
              el("button", { class: "btn small", text: "Màn hình phụ", onclick: () => startSession("display", d.id) }),
              el("button", { class: "btn small", text: "Nhận màn hình", onclick: () => startSession("mirror", d.id) }),
            ]),
      ])
    );
  }
}

function renderTargets(container, name) {
  container.textContent = "";
  if (!state.devices.length) {
    container.append(el("p", { class: "faint", text: "Chưa có điện thoại nào kết nối." }));
    return;
  }
  for (const d of state.devices) {
    const input = el("input", { type: "radio", name, value: d.id });
    input.checked = d.id === selectedDevice;
    input.addEventListener("change", () => {
      selectedDevice = d.id;
      render(state);
    });
    container.append(
      el("label", { class: "target-option" }, [
        input,
        el("div", { class: "grow" }, [el("div", { class: "serif", text: d.name }), el("div", { class: "faint", text: deviceLabel(d) })]),
      ])
    );
  }
}

function renderDisplayPage() {
  const s = state.session;
  if (!sourceTab) sourceTab = s.windowId ? "window" : "display";
  for (const b of $("sourceSeg").children) b.setAttribute("aria-pressed", String(b.dataset.value === sourceTab));
  $("displayMap").hidden = sourceTab !== "display";
  $("windowPicker").hidden = sourceTab !== "window";
  if (sourceTab === "window") renderWindows();
  const map = $("displayMap");
  map.textContent = "";
  const ds = state.displays;
  if (ds.length) {
    const minX = Math.min(...ds.map((d) => d.bounds.x));
    const minY = Math.min(...ds.map((d) => d.bounds.y));
    const maxX = Math.max(...ds.map((d) => d.bounds.x + d.bounds.width));
    const maxY = Math.max(...ds.map((d) => d.bounds.y + d.bounds.height));
    const W = map.clientWidth || 340;
    const H = map.clientHeight || 190;
    const scale = Math.min((W - 30) / (maxX - minX), (H - 30) / (maxY - minY));
    const offX = (W - (maxX - minX) * scale) / 2;
    const offY = (H - (maxY - minY) * scale) / 2;
    ds.forEach((d, i) => {
      const box = el("button", {
        class: "display-box",
        "aria-pressed": String(d.id === state.session.displayId),
        title: d.label,
        onclick: () => client.send({ t: "display.select", displayId: d.id }),
      }, [
        el("span", { class: "num", text: String(i + 1) }),
        document.createTextNode(d.primary ? "Chính" : `Màn ${i + 1}`),
        el("small", { text: `${d.pixels.width}×${d.pixels.height}` }),
      ]);
      Object.assign(box.style, {
        left: `${offX + (d.bounds.x - minX) * scale}px`,
        top: `${offY + (d.bounds.y - minY) * scale}px`,
        width: `${d.bounds.width * scale - 4}px`,
        height: `${d.bounds.height * scale - 4}px`,
      });
      map.append(box);
    });
  }
  const chosen = ds.find((d) => d.id === state.session.displayId);
  $("displayHint").textContent =
    sourceTab === "display" && chosen
      ? `${chosen.label} · ${chosen.pixels.width}×${chosen.pixels.height} · tỉ lệ ${Math.round(chosen.scaleFactor * 100)}%`
      : "";

  renderTargets($("displayTargets"), "displayTarget");
  const active = state.session.mode === "display";
  $("btnDisplayStart").hidden = active;
  $("btnDisplayStop").hidden = !active;
  $("btnDisplayStart").disabled = !selectedDevice || !!state.session.mode;
  $("displayStats").textContent = active ? formatStats(state.stats, state.session.transport) : "";
}

// Windows open on the PC, with a preview; picking one makes the session send only that window
function renderWindows() {
  const grid = $("windowGrid");
  grid.textContent = "";
  const s = state.session;
  if (!windowList) {
    grid.append(el("p", { class: "faint", text: "Đang tìm cửa sổ…" }));
    return;
  }
  const list = windowList.slice();
  // The chosen window stays listed even if the last refresh missed it (minimized, other desktop)
  if (s.windowId && !list.some((w) => w.id === s.windowId)) list.unshift({ id: s.windowId, title: s.windowTitle || "Cửa sổ đã chọn", thumb: null });
  if (!list.length) grid.append(el("p", { class: "faint", text: "Không thấy cửa sổ nào" }));
  for (const w of list) {
    const thumb = el("div", { class: "window-thumb" });
    if (w.thumb) thumb.style.backgroundImage = `url("${w.thumb}")`;
    const title = el("div", { class: "window-title" });
    if (w.icon) title.append(el("img", { src: w.icon, alt: "" }));
    title.append(el("span", { text: w.title }));
    grid.append(
      el("button", {
        class: "window-card",
        type: "button",
        title: w.title,
        "aria-pressed": String(w.id === s.windowId),
        onclick: () => client.send({ t: "window.select", windowId: w.id, title: w.title }),
      }, [thumb, title])
    );
  }
}

async function loadWindows() {
  $("btnWindowsRefresh").disabled = true;
  try {
    windowList = await hs.listWindows();
  } catch (err) {
    windowList = [];
    toast("Không lấy được danh sách cửa sổ: " + err.message);
  }
  $("btnWindowsRefresh").disabled = false;
  if (state) renderDisplayPage();
}

for (const b of $("sourceSeg").children) {
  b.addEventListener("click", () => {
    sourceTab = b.dataset.value;
    if (sourceTab === "window") loadWindows();
    // Back to whole displays: forget the window (the display stays the one picked before)
    else if (state.session.windowId) client.send({ t: "display.select", displayId: state.session.displayId });
    renderDisplayPage();
  });
}
$("btnWindowsRefresh").addEventListener("click", loadWindows);

function renderMirrorPage() {
  renderTargets($("mirrorTargets"), "mirrorTarget");
  const active = state.session.mode === "mirror";
  $("btnMirrorStart").disabled = !selectedDevice || !!state.session.mode;
  $("btnMirrorStop").hidden = !active;
  $("btnCastShow").hidden = !active;
  $("mirrorStats").textContent = active ? formatStats(state.stats, state.session.transport) : "";
  const device = state.devices.find((d) => d.id === (active ? state.session.deviceId : selectedDevice));
  $("mirrorEmptyTitle").textContent = active ? (state.session.status === "live" ? "Đang phát" : "Đang kết nối…") : "Chưa có hình";
  $("mirrorEmpty").querySelector(".faint").textContent = active
    ? `${device?.name || "Điện thoại"} hiện trong cửa sổ riêng`
    : device?.caps?.nativeCast
      ? "App Android phát màn hình thật của điện thoại"
      : device && !device.caps?.captureStream && !device.caps?.encoder
        ? "Trình duyệt của điện thoại này chưa hỗ trợ phát demo"
        : device
          ? "Trình duyệt chỉ phát được màn hình demo"
          : "";
}

function renderPcInfo() {
  $("pcName").textContent = state.pc.name;
  $("pcAddrs").textContent = state.pc.addresses.map((a) => `${a}:${state.pc.port}`).join(", ") || "Không thấy mạng LAN";
  $("pcDisplays").textContent = state.displays.map((d) => `${d.label} (${d.pixels.width}×${d.pixels.height})`).join(", ");
}

function svg(markup) {
  const t = document.createElement("template");
  t.innerHTML = markup.trim();
  return t.content.firstChild;
}

// ------------------------------------------------------------------ session control

function startSession(mode, deviceId = selectedDevice) {
  if (!deviceId) return toast("Chưa có điện thoại nào kết nối");
  client.send({ t: "session.start", mode, deviceId, displayId: state.session.displayId });
  go(mode);
}

function stopSession() {
  client.send({ t: "session.stop" });
}

$("btnDisplayStart").addEventListener("click", () => startSession("display"));
$("btnDisplayStop").addEventListener("click", stopSession);
$("btnMirrorStart").addEventListener("click", () => startSession("mirror"));
$("btnMirrorStop").addEventListener("click", stopSession);
$("btnCastShow").addEventListener("click", () => hs.castShow());
for (const b of document.querySelectorAll(".mode-card")) {
  if (b.dataset.go) b.addEventListener("click", () => go(b.dataset.go));
  else b.addEventListener("click", () => (state.devices.length > 1 ? go(b.dataset.mode) : startSession(b.dataset.mode)));
}

// ------------------------------------------------------------------ media engine

const media = {
  key: null, // `${mode}:${deviceId}:${displayId}:${transport}` of the running pipeline
  stream: null,
  peer: null,
  jpeg: null,
  statsTimer: null,
  fallbackTimer: null,
  saver: null, // HandshakeSaver while sending to the phone
  limitsKey: "",
};

function stopMedia() {
  clearInterval(media.statsTimer);
  clearTimeout(media.fallbackTimer);
  media.saver?.stop();
  media.jpeg?.stop();
  media.ws?.stop();
  media.peer?.close();
  media.stream?.getTracks().forEach((t) => t.stop());
  Object.assign(media, { key: null, stream: null, srcSize: null, peer: null, jpeg: null, ws: null, statsTimer: null, fallbackTimer: null, saver: null, limitsKey: "" });
  $("displayPreview").srcObject = null;
  $("displayPreview").closest(".phone-frame").classList.remove("has-video");
}

function syncMedia() {
  const s = state.session;
  // Mirror mode runs in the cast window (cast.js)
  if (s.mode !== "display") {
    if (media.key) stopMedia();
    return;
  }
  const key = `display:${s.deviceId}:${s.displayId}:${s.windowId}:${state.settings.transport}`;
  if (media.key !== key) {
    stopMedia();
    media.key = key;
    startDisplay().catch((err) => fail(err));
  } else {
    if (!state.settings.saver) media.saver?.wake();
    applyLimits();
  }
}

function fail(err) {
  console.error(err);
  client.send({ t: "session.status", status: "error", error: err?.message || String(err) });
  toast("Lỗi: " + (err?.message || err));
}

// ---- display mode: PC -> iPhone

// Never more pixels than the phone's screen has: a 2560×1440 display on a 2400×1080 phone is sent at
// the phone's size (less to encode, send and decode, same sharpness). Returns a divisor >= 1.
function screenCap() {
  const s = state.session;
  const caps = state.devices.find((d) => d.id === s.deviceId)?.caps?.screen;
  const src = media.srcSize;
  if (!caps?.w || !caps?.h || !src) return 1;
  const long = Math.max(caps.w, caps.h) * caps.dpr;
  const short = Math.min(caps.w, caps.h) * caps.dpr;
  return Math.max(1, Math.max(src.width, src.height) / Math.max(long, 1280), Math.min(src.width, src.height) / Math.max(short, 720));
}

// Encoder limits = quality preset and fps setting, lowered by the battery saver when the
// picture stands still (idle) or the network struggles (level). rateFps: the rate the H.264 stream
// plans its bitrate for (idle frames come slower, but must not get a bigger share each).
function currentLimits() {
  const q = QUALITY[state.settings.quality];
  const sv = media.saver;
  const L = HandshakeSaver.LEVELS[sv?.level || 0];
  const rateFps = Math.min(state.settings.fps, L.fps);
  const fps = sv?.idle ? HandshakeSaver.IDLE_FPS : rateFps;
  const cap = screenCap();
  return {
    kbps: streamKbps(Math.round(q.kbps * L.kbps), fps),
    streamKbps: streamKbps(Math.round(q.kbps * L.kbps), rateFps),
    fps,
    rateFps,
    scale: L.scale * cap,
    jpeg: q.jpeg * L.jpeg,
    jpegScale: (q.scale * L.jpegScale) / cap,
  };
}

function applyLimits() {
  const lim = currentLimits();
  const key = JSON.stringify(lim);
  if (key === media.limitsKey) return;
  media.limitsKey = key;
  media.peer?.setLimits(lim);
  media.ws?.setLimits(lim);
}

const saverStats = () => ({ idle: media.saver?.idle ? 1 : 0, level: media.saver?.level || 0 });

hs.onActivity(() => media.saver?.wake());

async function startDisplay() {
  const s = state.session;
  const key = media.key;
  await hs.selectDisplay(s.displayId, s.windowId);
  let stream;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: state.settings.fps, max: 120 }, cursor: state.settings.showCursor ? "always" : "never" },
      audio: false,
    });
  } catch (err) {
    throw s.windowId ? new Error(`Không chụp được cửa sổ “${s.windowTitle || ""}”, có thể nó đã đóng`) : err;
  }
  if (media.key !== key) return stream.getTracks().forEach((t) => t.stop());
  media.stream = stream;
  const { width, height } = stream.getVideoTracks()[0]?.getSettings() || {};
  media.srcSize = width && height ? { width, height } : null;
  // The captured window was closed (or the display unplugged) while streaming
  stream.getVideoTracks()[0]?.addEventListener("ended", () => {
    if (media.stream === stream) fail(new Error(s.windowId ? "Cửa sổ đang gửi đã đóng" : "Mất hình từ màn hình này"));
  });
  media.saver = HandshakeSaver.create(stream, { enabled: () => !!state.settings.saver, onChange: applyLimits });
  const preview = $("displayPreview");
  preview.srcObject = stream;
  preview.closest(".phone-frame").classList.add("has-video");

  const device = state.devices.find((d) => d.id === s.deviceId);
  const transport = state.settings.transport;
  const canRtc = device?.caps?.webrtc && HandshakeRTC.supported();
  // A USB cable carries TCP only (adb reverse): WebRTC's UDP has no way through, H.264 over the hub socket does
  if (transport === "jpeg") return startJpeg(stream, s.deviceId);
  if (transport === "stream" || (transport === "auto" && (device?.via === "usb" || !canRtc))) {
    if (canStream(device)) return startStream(stream, s.deviceId);
    if (transport === "stream") throw new Error("Điện thoại này không giải mã được H.264 (WebCodecs), hãy chọn đường truyền JPEG");
    return startJpeg(stream, s.deviceId);
  }
  if (!canRtc) throw new Error("Điện thoại này không hỗ trợ WebRTC, hãy chọn đường truyền khác");

  const peer = new HandshakeRTC.Peer({
    signal: (data) => client.signal(s.deviceId, data),
    onState: (st) => {
      if (st === "connected") {
        clearTimeout(media.fallbackTimer);
        client.send({ t: "session.status", status: "live", transport: "webrtc" });
      }
      if (st === "failed" && state.settings.transport === "auto") fallBack("WebRTC không kết nối được");
    },
  });
  media.peer = peer;
  client.signal(s.deviceId, { transport: "webrtc" });
  const lim = currentLimits();
  media.limitsKey = JSON.stringify(lim);
  await peer.sendStream(stream, lim);
  media.statsTimer = setInterval(async () => {
    const st = await peer.stats();
    media.saver?.rate(HandshakeSaver.rateRtc(st));
    if (st) client.send({ t: "stats", ...st, ...saverStats() });
  }, 1000);
  if (transport === "auto") media.fallbackTimer = setTimeout(() => fallBack("WebRTC không kết nối được"), 6000);
}

const canStream = (device) => !!device?.caps?.webcodecs && HandshakeWsVideo.senderSupported() && typeof MediaStreamTrackProcessor === "function";

// Auto transport, the current one gave up: WebRTC -> H.264 over the hub socket -> JPEG
function fallBack(why) {
  if (!media.stream || media.jpeg) return;
  clearInterval(media.statsTimer);
  clearTimeout(media.fallbackTimer);
  media.peer?.close();
  media.peer = null;
  const deviceId = state.session.deviceId;
  if (!media.ws && canStream(state.devices.find((d) => d.id === deviceId))) {
    toast(`${why}, chuyển sang H.264 qua TCP`);
    return startStream(media.stream, deviceId);
  }
  media.ws?.stop();
  media.ws = null;
  toast(`${why}, chuyển sang JPEG`);
  startJpeg(media.stream, deviceId);
}

// H.264 over the hub WebSocket (wsvideo.js). Frames come straight from the capture track, and the capture
// itself is scaled to the size that is sent, so nothing larger than needed is copied or encoded.
function startStream(stream, deviceId) {
  client.signal(deviceId, { transport: "stream" });
  const track = stream.getVideoTracks()[0];
  let running = true;
  let live = false;
  let last = 0;
  let sizeKey = "";
  const sender = new HandshakeWsVideo.Sender({
    send: (buf) => client.sendBinary(buf),
    signal: (data) => client.signal(deviceId, data),
    buffered: () => client.bufferedAmount,
    onError: (err) => (state.settings.transport === "auto" ? fallBack(err.message) : fail(err)),
  });

  const fit = (lim) => {
    sender.setLimits({ kbps: lim.streamKbps, fps: lim.rateFps });
    const src = media.srcSize;
    if (!src) return;
    const width = Math.round(src.width / lim.scale);
    const height = Math.round(src.height / lim.scale);
    const key = `${width}x${height}@${state.settings.fps}`;
    if (key === sizeKey) return;
    sizeKey = key;
    track.applyConstraints({ width: { max: width }, height: { max: height }, frameRate: { max: state.settings.fps } }).catch(() => {});
  };
  const lim = currentLimits();
  media.limitsKey = JSON.stringify(lim);
  fit(lim);

  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  (async () => {
    while (running) {
      const { value: frame, done } = await reader.read();
      if (done) break;
      // Paced to the current frame rate (the saver's idle rate while the picture stands still)
      const now = performance.now();
      if (running && now - last >= 1000 / currentLimits().fps - 2 && sender.encode(frame)) last = now;
      frame.close();
    }
  })().catch((err) => running && fail(err));

  media.statsTimer = setInterval(() => {
    const st = sender.stats();
    media.saver?.rate(HandshakeSaver.rateJpeg(st.rttMs, client.bufferedAmount));
    client.send({ t: "stats", ...st, ...saverStats() });
  }, 1000);

  media.ws = {
    setLimits: fit,
    onSignal(data) {
      if (data.failed) return state.settings.transport === "auto" ? fallBack(data.failed) : fail(new Error(data.failed));
      sender.onSignal(data);
      if (data.ack && !live) {
        live = true;
        client.send({ t: "session.status", status: "live", transport: "stream" });
      }
    },
    stop() {
      running = false;
      reader.cancel().catch(() => {});
      sender.close();
    },
  };
}

// JPEG over the hub WebSocket, one frame in flight (same idea as spacedesk's ACK flow control)
function startJpeg(stream, deviceId) {
  client.signal(deviceId, { transport: "jpeg" });
  const video = document.createElement("video");
  video.muted = true;
  video.srcObject = stream;
  video.play();
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { alpha: false });
  let running = true;
  let waitingAck = false;
  let ackTimer = null;
  let frames = 0;
  let bytes = 0;
  let lastReport = performance.now();
  let sentAt = 0;
  let ackTotal = 0;
  let acks = 0;
  let maxBuffered = 0;

  const onAck = () => {
    if (waitingAck && sentAt) {
      ackTotal += performance.now() - sentAt;
      acks++;
    }
    waitingAck = false;
    clearTimeout(ackTimer);
  };
  client.on("ack", onAck);

  async function tick() {
    if (!running) return;
    const started = performance.now();
    const lim = currentLimits();
    maxBuffered = Math.max(maxBuffered, client.bufferedAmount);
    // Standing still: the phone already shows the last frame, send nothing until something changes
    const still = media.saver?.idle && canvas.width > 0;
    if (!waitingAck && !still && video.videoWidth && client.bufferedAmount < 2_000_000) {
      const scale = Math.min(lim.jpegScale, 1920 / video.videoWidth);
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", lim.jpeg));
      if (blob && running) {
        const buf = await blob.arrayBuffer();
        client.sendBinary(buf);
        sentAt = performance.now();
        waitingAck = true;
        ackTimer = setTimeout(() => (waitingAck = false), 1000);
        frames++;
        bytes += buf.byteLength;
        if (frames === 1) client.send({ t: "session.status", status: "live", transport: "jpeg" });
      }
    }
    const now = performance.now();
    if (now - lastReport >= 1000) {
      const sec = (now - lastReport) / 1000;
      const avgAck = acks ? ackTotal / acks : 0;
      media.saver?.rate(HandshakeSaver.rateJpeg(avgAck, maxBuffered));
      client.send({ t: "stats", fps: frames / sec, kbps: (bytes * 8) / 1000 / sec, width: canvas.width, height: canvas.height, rttMs: avgAck, ...saverStats() });
      frames = 0;
      bytes = 0;
      ackTotal = acks = maxBuffered = 0;
      lastReport = now;
    }
    const interval = 1000 / lim.fps;
    setTimeout(tick, Math.max(0, interval - (performance.now() - started)));
  }
  tick();

  media.jpeg = {
    stop() {
      running = false;
      clearTimeout(ackTimer);
      const list = client.handlers.ack || [];
      const i = list.indexOf(onAck);
      if (i >= 0) list.splice(i, 1);
    },
  };
}

// Display mode answers from the phone; mirror-mode signals go to the cast window
async function onSignal(msg) {
  const s = state?.session;
  if (s?.mode !== "display" || msg.from !== s.deviceId) return;
  if (media.ws) return media.ws.onSignal(msg.data);
  return media.peer?.handleSignal(msg.data);
}

// Shape the phone frame after the video it shows (orientation + exact aspect ratio, 12px bezel)
function fitFrame(video, frame) {
  if (!video.videoWidth) return;
  const bezel = 24; // 12px padding on each side
  const r = video.videoWidth / video.videoHeight;
  frame.classList.toggle("landscape", r > 1);
  frame.style.removeProperty("--ratio");
  const box = frame.getBoundingClientRect();
  // Portrait frames have a fixed height, landscape frames a fixed width
  const ratio = r > 1 ? box.width / ((box.width - bezel) / r + bezel) : ((box.height - bezel) * r + bezel) / box.height;
  frame.style.setProperty("--ratio", String(ratio));
}
$("displayPreview").addEventListener("resize", (e) => fitFrame(e.target, e.target.closest(".phone-frame")));

// ------------------------------------------------------------------ boot

function applyInfo(i) {
  info = i;
  $("qr").src = i.qr;
  $("url").textContent = i.url;
  $("token").textContent = i.token;
}

async function boot() {
  applyInfo(await hs.info());
  hs.onInfo(applyInfo);
  settingsUi = settingsPanel($("settingsPanel"), (path, value) => client.set(path, value));

  client = new HandshakeClient(info.wsUrl, { role: "pc" });
  client.on("connection", (st) => {
    $("serverDot").classList.toggle("on", st === "open");
    $("serverText").textContent = st === "open" ? `Đang mở cổng ${info.port}` : "Mất kết nối máy chủ";
  });
  client.on("state", (next, prev) => {
    state = next;
    window.__hsState = next; // read by perf.js
    // Follow a session started from the iPhone
    if (next.session.mode && next.session.mode !== prev?.session.mode && page !== next.session.mode) go(next.session.mode);
    if (prev && next.devices.length > prev.devices.length) {
      const d = next.devices.find((x) => !prev.devices.some((p) => p.id === x.id));
      if (d) toast(`${d.name} đã kết nối`);
    }
    // The device of a session that just ended is announced through session.error instead
    const gone = prev?.devices.find((p) => !next.devices.some((x) => x.id === p.id));
    if (gone && gone.id !== prev.session.deviceId) toast(`Mất kết nối với ${gone.name}`);
    if (next.session.error && next.session.error !== prev?.session.error) toast(next.session.error);
    render(prev);
    syncMedia();
  });
  client.on("signal", (msg) => onSignal(msg).catch(fail));
  client.on("error", (msg) => toast(msg.message));
  client.connect();

  $("btnCopy").addEventListener("click", () => {
    navigator.clipboard.writeText(info.url);
    toast("Đã chép địa chỉ");
  });
  // Settings > Máy tính này: "start with Windows" (a Run entry the main process reads back)
  const autostart = $("autostartToggle");
  hs.autostartGet().then((on) => (autostart.checked = on));
  autostart.addEventListener("change", async () => {
    const on = await hs.autostartSet(autostart.checked);
    autostart.checked = on;
    toast(on ? "Handshake sẽ tự mở khi đăng nhập Windows" : "Đã tắt khởi động cùng Windows");
  });
  // Official build: no iOS mockup and no Butz page (main.js leaves Butz off there too)
  $("btnMockup").hidden = info.packaged;
  document.querySelector('.nav-item[data-go="dex"]').hidden = info.packaged;
  $("btnMockup").addEventListener("click", () => hs.openMockup());
  $("btnPreview").addEventListener("click", () => hs.openPhonePreview());
  window.addEventListener("resize", () => state && renderDisplayPage());
  if (info.page && PAGES[info.page]) go(info.page);
}

boot();
