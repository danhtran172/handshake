// WebSocket client for the Handshake hub. Used by the PC window and the iPhone web client.
// Keeps the latest shared state, reconnects automatically, exposes a tiny event API.
// A dead link (Wi-Fi gone, PC asleep) often never fires onclose, so the client pings the
// hub and drops the socket itself when nothing comes back in time.

(function (root) {
  const PING_MS = 1000;
  const DEAD_MS = 3000; // no message for this long = connection lost
  const CONNECT_MS = 5000; // no welcome for this long = attempt failed

  class HandshakeClient {
    constructor(url, hello) {
      this.url = url;
      this.hello = hello;
      this.ws = null;
      this.id = null;
      this.state = null;
      this.handlers = {};
      this.retry = 0;
      this.retryTimer = null;
      this.pingTimer = null;
      this.lastSeen = 0;
      this.lastTick = 0;
      this.closedByUser = false;
      this.watchNetwork();
    }

    on(event, fn) {
      (this.handlers[event] ||= []).push(fn);
      return this;
    }

    emit(event, ...args) {
      for (const fn of this.handlers[event] || []) {
        try {
          fn(...args);
        } catch (err) {
          console.error(err);
        }
      }
    }

    connect() {
      this.closedByUser = false;
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
      const ws = new WebSocket(this.url);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      this.id = null;
      this.lastSeen = this.lastTick = Date.now();
      this.emit("connection", "connecting");
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.checkAlive(ws), PING_MS);
      ws.onopen = () => {
        this.lastSeen = Date.now();
        ws.send(JSON.stringify({ t: "hello", ...this.hello }));
      };
      ws.onmessage = (ev) => {
        this.lastSeen = Date.now();
        if (typeof ev.data !== "string") return this.emit("binary", ev.data);
        let msg;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          return;
        }
        if (msg.t === "pong") return;
        if (msg.t === "welcome") {
          this.retry = 0;
          this.id = msg.id;
          const prev = this.state;
          this.state = msg.state;
          this.emit("connection", "open");
          this.emit("state", this.state, prev);
        } else if (msg.t === "state") {
          const prev = this.state;
          this.state = msg.state;
          this.emit("state", this.state, prev);
        } else {
          this.emit(msg.t, msg);
        }
      };
      ws.onclose = (ev) => this.lost(ws, ev.code);
    }

    checkAlive(ws) {
      if (this.ws !== ws) return;
      const now = Date.now();
      // A late tick means the page was suspended, not that the PC went quiet: start the window over
      if (now - this.lastTick > PING_MS * 2) this.lastSeen = now;
      this.lastTick = now;
      const limit = this.id ? DEAD_MS : CONNECT_MS;
      if (now - this.lastSeen > limit) return this.lost(ws, 1006);
      if (this.id) this.send({ t: "ping" });
    }

    // Called once per socket, from onclose or when the heartbeat gives up on it
    lost(ws, code) {
      if (this.ws !== ws) return;
      this.ws = null;
      this.id = null;
      clearInterval(this.pingTimer);
      ws.onopen = ws.onmessage = ws.onclose = null;
      try {
        ws.close();
      } catch {}
      this.emit("connection", "closed", code);
      if (this.closedByUser || code === 4001 || code === 4000) return;
      const delay = Math.min(5000, 400 * 2 ** this.retry++);
      this.retryTimer = setTimeout(() => this.connect(), delay);
    }

    // The browser knows about Wi-Fi going away before any timeout does
    watchNetwork() {
      if (typeof addEventListener !== "function") return;
      addEventListener("offline", () => this.ws && this.lost(this.ws, 1006));
      addEventListener("online", () => this.reconnectNow());
      document.addEventListener?.("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        // Timers were paused in the background: give the socket a fresh window, then check it
        if (this.ws) {
          this.lastSeen = Date.now();
          if (this.id) this.send({ t: "ping" });
        } else this.reconnectNow();
      });
    }

    reconnectNow() {
      if (this.ws || this.closedByUser || !this.retryTimer) return;
      this.retry = 0;
      this.connect();
    }

    close() {
      this.closedByUser = true;
      clearTimeout(this.retryTimer);
      if (this.ws) this.lost(this.ws, 1000);
    }

    get open() {
      return this.ws?.readyState === 1 && !!this.id;
    }

    send(msg) {
      if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(msg));
    }

    sendBinary(buf) {
      if (this.ws?.readyState === 1) this.ws.send(buf);
    }

    get bufferedAmount() {
      return this.ws?.bufferedAmount ?? 0;
    }

    set(path, value) {
      this.send({ t: "set", path, value });
    }

    signal(to, data) {
      this.send({ t: "signal", to, data });
    }
  }

  root.HandshakeClient = HandshakeClient;
})(typeof self !== "undefined" ? self : this);
