// Minimal OBS Studio client (obs-websocket v5, built into OBS 28+) for the deck buttons:
// switch the program scene, toggle recording and streaming, and follow those three so the
// phone can light up the matching buttons. Connects only while a deck uses OBS, and retries
// quietly while OBS is closed.

const crypto = require("node:crypto");
const { EventEmitter } = require("node:events");
const WebSocket = require("ws");

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("base64");

// EventSubscription bits: General (1) | Scenes (4) | Outputs (64)
const EVENTS = 1 | 4 | 64;

class ObsClient extends EventEmitter {
  constructor() {
    super();
    this.config = { host: "127.0.0.1", port: 4455, password: "" };
    this.ws = null;
    this.wanted = false;
    this.status = "off"; // off | connecting | connected | auth-failed | unreachable
    this.pending = new Map(); // requestId -> { resolve, reject, timer }
    this.retryTimer = null;
    this.live = { scene: null, recording: false, streaming: false };
  }

  configure(config) {
    const next = {
      host: String(config?.host || "127.0.0.1").trim().slice(0, 100) || "127.0.0.1",
      port: Number.isInteger(config?.port) && config.port > 0 && config.port < 65536 ? config.port : 4455,
      password: typeof config?.password === "string" ? config.password.slice(0, 200) : "",
    };
    const changed = JSON.stringify(next) !== JSON.stringify(this.config);
    this.config = next;
    if (changed && this.wanted) this.reconnect();
  }

  // Keep a connection open while any deck button needs OBS
  setWanted(on) {
    if (on === this.wanted) return;
    this.wanted = on;
    if (on) this.connect();
    else this.disconnect("off");
  }

  setStatus(status) {
    if (status === this.status) return;
    this.status = status;
    this.emit("status", status);
  }

  connect() {
    clearTimeout(this.retryTimer);
    if (this.ws || !this.wanted) return;
    const { host, port } = this.config;
    this.setStatus("connecting");
    const ws = new WebSocket(`ws://${host}:${port}`, "obswebsocket.json");
    this.ws = ws;
    ws.on("message", (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      this.onMessage(msg);
    });
    ws.on("error", () => {});
    ws.on("close", (code) => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const p of this.pending.values()) clearTimeout(p.timer), p.reject(new Error("OBS đã ngắt kết nối"));
      this.pending.clear();
      if (!this.wanted) return this.setStatus("off");
      // 4009 = authentication failed: wait for a new password instead of hammering OBS
      if (code === 4009) return this.setStatus("auth-failed");
      this.setStatus("unreachable");
      this.retryTimer = setTimeout(() => this.connect(), 5000);
    });
  }

  disconnect(status) {
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    try {
      ws?.close();
    } catch {}
    this.setStatus(status);
  }

  reconnect() {
    this.disconnect("connecting");
    this.connect();
  }

  onMessage(msg) {
    const d = msg.d || {};
    switch (msg.op) {
      case 0: {
        // Hello: answer with Identify, authenticated when OBS asks for a password
        const identify = { rpcVersion: 1, eventSubscriptions: EVENTS };
        if (d.authentication) {
          const { salt, challenge } = d.authentication;
          identify.authentication = sha256(sha256(this.config.password + salt) + challenge);
        }
        this.ws.send(JSON.stringify({ op: 1, d: identify }));
        break;
      }
      case 2:
        this.setStatus("connected");
        this.refresh();
        break;
      case 5:
        this.onEvent(d.eventType, d.eventData || {});
        break;
      case 7: {
        const p = this.pending.get(d.requestId);
        if (!p) return;
        this.pending.delete(d.requestId);
        clearTimeout(p.timer);
        if (d.requestStatus?.result) p.resolve(d.responseData || {});
        else p.reject(new Error(d.requestStatus?.comment || `OBS từ chối (${d.requestStatus?.code})`));
        break;
      }
    }
  }

  onEvent(type, data) {
    if (type === "CurrentProgramSceneChanged") this.live.scene = data.sceneName;
    else if (type === "RecordStateChanged") this.live.recording = !!data.outputActive;
    else if (type === "StreamStateChanged") this.live.streaming = !!data.outputActive;
    else if (type === "SceneListChanged") return this.emit("scenes");
    else return;
    this.emit("live", this.live);
  }

  async refresh() {
    try {
      const [scene, rec, stream] = await Promise.all([
        this.request("GetCurrentProgramScene"),
        this.request("GetRecordStatus"),
        this.request("GetStreamStatus"),
      ]);
      this.live = { scene: scene.currentProgramSceneName ?? scene.sceneName ?? null, recording: !!rec.outputActive, streaming: !!stream.outputActive };
      this.emit("live", this.live);
    } catch {}
  }

  request(requestType, requestData) {
    if (!this.ws || this.status !== "connected") return Promise.reject(new Error(this.statusText()));
    const requestId = crypto.randomBytes(6).toString("hex");
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("OBS không trả lời"));
      }, 4000);
      this.pending.set(requestId, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ op: 6, d: { requestType, requestId, requestData } }));
    });
  }

  async scenes() {
    const res = await this.request("GetSceneList");
    // OBS lists scenes bottom-up; show them in the order of its Scenes dock
    return (res.scenes || []).map((s) => s.sceneName).reverse();
  }

  statusText() {
    return {
      off: "Chưa kết nối OBS",
      connecting: "Đang kết nối OBS…",
      connected: "Đã kết nối OBS",
      "auth-failed": "Sai mật khẩu OBS WebSocket",
      unreachable: "Không thấy OBS (mở OBS và bật Tools → WebSocket Server Settings)",
    }[this.status];
  }

  stop() {
    this.wanted = false;
    this.disconnect("off");
  }
}

module.exports = { ObsClient };
