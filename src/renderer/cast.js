// Cast window: receives the phone's stream in mirror mode (the phone sends the offer) and shows
// only the picture. The grabber at the top opens the options; the edges resize the window with
// the stream's aspect ratio (main.js does the maths).

const { applyTheme, formatStats, toast } = HandshakeUI;

const $ = (id) => document.getElementById(id);

let client = null;
let state = null;
const media = {
  key: null, // `${deviceId}:${startedAt}` of the session being shown
  peer: null,
  ws: null, // "stream" transport (wsvideo.js): H.264 over the hub socket, drawn on #canvas
  stream: null,
  pendingSignals: [],
  statsTimer: null,
  recorder: null,
};

// ------------------------------------------------------------------ stream

function stopMedia() {
  clearInterval(media.statsTimer);
  media.peer?.close();
  media.ws?.close();
  if (media.recorder?.state === "recording") media.recorder.stop();
  Object.assign(media, { key: null, peer: null, ws: null, stream: null, pendingSignals: [], statsTimer: null, recorder: null });
  $("video").srcObject = null;
  $("video").hidden = false;
  $("canvas").hidden = true;
  $("wait").hidden = false;
}

// The picture on screen: the canvas of the H.264 stream, else the WebRTC video
function picture() {
  if (media.ws) return { node: $("canvas"), width: $("canvas").width, height: $("canvas").height };
  const v = $("video");
  return { node: v, width: v.videoWidth, height: v.videoHeight };
}

// The phone sends H.264 over the hub socket (a USB cable, the Android app's native capture, or WebRTC failed)
function startWs(deviceId) {
  media.peer?.close();
  media.peer = null;
  clearInterval(media.statsTimer);
  let live = false;
  media.ws = new HandshakeWsVideo.Receiver({
    canvas: $("canvas"),
    signal: (data) => client.signal(deviceId, data),
    onFrame: (w, h) => {
      $("video").hidden = true;
      $("canvas").hidden = false;
      $("wait").hidden = true;
      hs.castFit(w, h);
      if (!live) client.send({ t: "session.status", status: "live", transport: "stream" });
      live = true;
    },
    onError: fail,
  });
  media.statsTimer = setInterval(() => {
    const st = media.ws?.stats();
    if (st) client.send({ t: "stats", ...st });
  }, 1000);
}

function fail(err) {
  console.error(err);
  client.send({ t: "session.status", status: "error", error: err?.message || String(err) });
}

async function onSignal(msg) {
  const s = state?.session;
  if (s?.mode !== "mirror" || msg.from !== s.deviceId) return;
  if (msg.data.stream && !media.ws) startWs(s.deviceId);
  if (media.ws) return media.ws.onSignal(msg.data);
  if (!media.peer) {
    // ICE candidates can race ahead of the offer
    if (!msg.data.sdp) return media.pendingSignals.push(msg.data);
    media.peer = new HandshakeRTC.Peer({
      signal: (data) => client.signal(s.deviceId, data),
      onTrack: (stream) => {
        media.stream = stream;
        $("video").srcObject = stream;
      },
      onState: (st) => {
        if (st === "connected") client.send({ t: "session.status", status: "live", transport: "webrtc" });
        if (st === "failed") fail(new Error("Không nhận được hình từ điện thoại"));
      },
    });
    media.statsTimer = setInterval(async () => {
      const st = await media.peer?.stats();
      if (st) client.send({ t: "stats", ...st });
    }, 1000);
  }
  await media.peer.handleSignal(msg.data);
  for (const d of media.pendingSignals.splice(0)) await media.peer.handleSignal(d);
}

$("video").addEventListener("resize", (e) => {
  const v = e.target;
  if (!v.videoWidth) return;
  $("wait").hidden = true;
  hs.castFit(v.videoWidth, v.videoHeight);
});

function render() {
  applyTheme(state.settings);
  const s = state.session;
  if (s.mode !== "mirror") {
    if (media.key) stopMedia();
    return;
  }
  const key = `${s.deviceId}:${s.startedAt}`;
  if (media.key !== key) {
    stopMedia();
    media.key = key;
  }
  const device = state.devices.find((d) => d.id === s.deviceId);
  const wait = $("wait");
  wait.classList.toggle("error", s.status === "error");
  $("waitText").textContent =
    s.status === "error" ? s.error || "Lỗi kết nối" : `Đang chờ hình từ ${device?.name || "điện thoại"}…`;
  $("stats").textContent = s.status === "live" ? formatStats(state.stats, s.transport) : "";
}

// ------------------------------------------------------------------ options

let menuTimer = null;

function setMenu(open) {
  $("menu").classList.toggle("show", open);
  $("grabber").setAttribute("aria-expanded", String(open));
  clearTimeout(menuTimer);
  if (open) menuTimer = setTimeout(() => setMenu(false), 4000);
}

$("grabber").addEventListener("click", () => setMenu(!$("menu").classList.contains("show")));
// Stays open while the pointer is on it, closes a moment after it leaves
$("menu").addEventListener("pointerenter", () => clearTimeout(menuTimer));
$("menu").addEventListener("pointerleave", () => {
  clearTimeout(menuTimer);
  menuTimer = setTimeout(() => setMenu(false), 1200);
});
addEventListener("keydown", (e) => e.key === "Escape" && setMenu(false));

$("btnPin").addEventListener("click", async () => {
  const on = $("btnPin").getAttribute("aria-pressed") !== "true";
  const pinned = await hs.castPin(on);
  $("btnPin").setAttribute("aria-pressed", String(pinned));
  toast(pinned ? "Luôn ở trên cùng" : "Bỏ ghim");
});

$("btnFull").addEventListener("click", () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else $("screen").requestFullscreen?.();
  setMenu(false);
});

$("btnShot").addEventListener("click", async () => {
  const p = picture();
  if (!p.width) return toast("Chưa có hình để chụp");
  const c = document.createElement("canvas");
  c.width = p.width;
  c.height = p.height;
  c.getContext("2d").drawImage(p.node, 0, 0);
  const file = await hs.saveScreenshot(c.toDataURL("image/png"));
  toast("Đã lưu " + file.split(/[\\/]/).pop());
});

$("btnRecord").addEventListener("click", () => {
  const btn = $("btnRecord");
  if (media.recorder?.state === "recording") return media.recorder.stop();
  const stream = media.ws ? $("canvas").captureStream(60) : media.stream;
  if (!stream || !picture().width) return toast("Chưa có hình để quay");
  const chunks = [];
  const rec = new MediaRecorder(stream, { mimeType: "video/webm;codecs=vp9" });
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    btn.setAttribute("aria-pressed", "false");
    btn.title = "Quay video";
    const url = URL.createObjectURL(new Blob(chunks, { type: "video/webm" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `phone-${Date.now()}.webm`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast("Đã lưu video");
  };
  rec.start(1000);
  media.recorder = rec;
  btn.setAttribute("aria-pressed", "true");
  btn.title = "Dừng quay";
});

$("btnMin").addEventListener("click", () => {
  setMenu(false);
  hs.castMinimize();
});

// The main process closes this window once the session has ended
$("btnStop").addEventListener("click", () => client.send({ t: "session.stop" }));

// ------------------------------------------------------------------ move & resize

// Drags on the picture move the window, drags on an edge resize it ("move" or an edge name).
// Done here rather than with -webkit-app-region, which does not drag this transparent window.
function dragArea(node, what) {
  let start = null;
  node.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target !== node) return;
    node.setPointerCapture(e.pointerId);
    start = { x: e.screenX, y: e.screenY };
    hs.castResize("start", what());
  });
  node.addEventListener("pointermove", (e) => {
    if (start) hs.castResize("move", what(), e.screenX - start.x, e.screenY - start.y);
  });
  const end = () => {
    if (!start) return;
    start = null;
    hs.castResize("end", what());
  };
  node.addEventListener("pointerup", end);
  node.addEventListener("lostpointercapture", end);
}

for (const edge of document.querySelectorAll(".edge")) dragArea(edge, () => edge.dataset.edge);
// The picture and the waiting screen under it; not in full screen
for (const node of [$("screen"), $("wait")]) {
  dragArea(node, () => (document.fullscreenElement ? "none" : "move"));
  node.addEventListener("pointerdown", (e) => e.target === node && setMenu(false));
}

// ------------------------------------------------------------------ boot

async function boot() {
  const info = await hs.info();
  client = new HandshakeClient(info.wsUrl, { role: "cast" });
  client.on("state", (next) => {
    state = next;
    render();
  });
  client.on("signal", (msg) => onSignal(msg).catch(fail));
  client.on("binary", (buf) => media.ws?.onBinary(buf));
  client.connect();
}

boot();
