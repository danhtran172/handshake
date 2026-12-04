// H.264 over the hub WebSocket (WebCodecs), the transport for links that only carry TCP: the USB cable
// (`adb reverse`), or a network that blocks WebRTC's UDP. Used both ways:
//   display mode: PC window -> phone   (Sender in app.js, Receiver in ios.js)
//   mirror mode:  phone -> cast window (Sender in ios.js or the Android app, Receiver in cast.js)
//
// Wire format, one binary WebSocket message per encoded frame (Annex B, SPS/PPS in every key frame):
//   0  u8   0x48 ("H")
//   1  u8   flags: 1 = key frame
//   2  u16  reserved
//   4  u32  frame number (little endian)
//   8  u32  sender clock in ms (little endian; only echoed back, never compared across devices)
//   12 ...  H.264 access unit
// The codec string and size go first as a signal { stream: { codec, width, height } }. The receiver
// answers every decoded frame with { ack: n } and asks for { key: 1 } when it has to start over.
// Flow control drops frames *before* they reach the encoder, so the stream never needs a key frame to
// recover from a slow link: a few frames are allowed in flight, the rest wait (latency stays flat).

(function (root) {
  const MAGIC = 0x48;
  const HEADER = 12;
  const KEY = 1;
  const MAX_BUFFERED = 1_500_000; // bytes queued in the socket before frames are skipped
  const ACK_TIMEOUT_MS = 2000; // nothing acknowledged for this long: assume the receiver started over
  // High, Main, then Constrained Baseline, all at level 5.2 (up to 4K at 60 fps)
  const CODECS = ["avc1.640034", "avc1.4d0034", "avc1.42e034"];

  function senderSupported() {
    return typeof VideoEncoder === "function" && typeof VideoFrame === "function";
  }

  function receiverSupported() {
    return typeof VideoDecoder === "function" && typeof EncodedVideoChunk === "function";
  }

  const even = (n) => Math.max(2, Math.floor(n / 2) * 2);

  // First H.264 setup the browser accepts for this size: hardware first, then software
  async function pickConfig(width, height, fps, kbps) {
    for (const hardwareAcceleration of ["prefer-hardware", "no-preference"]) {
      for (const codec of CODECS) {
        const config = {
          codec,
          width,
          height,
          bitrate: kbps * 1000,
          framerate: fps,
          latencyMode: "realtime",
          hardwareAcceleration,
          avc: { format: "annexb" },
        };
        try {
          if ((await VideoEncoder.isConfigSupported(config)).supported) return config;
        } catch {}
      }
    }
    return null;
  }

  class Sender {
    // send(ArrayBuffer): binary to the receiver; signal(data): JSON to the receiver;
    // buffered(): bytes still queued in the socket
    constructor({ send, signal, buffered, onError }) {
      this.sendBinary = send;
      this.signalOut = signal;
      this.buffered = buffered || (() => 0);
      this.onError = onError;
      this.encoder = null;
      this.config = null; // configured { width, height, fps, kbps }
      this.pending = null; // config being checked
      this.wantKey = true;
      this.seq = 0;
      this.acked = 0;
      this.sent = new Map(); // seq -> performance.now() at send
      this.lastAckAt = performance.now();
      this.fps = 30;
      this.kbps = 6000;
      this.window = { frames: 0, bytes: 0, rtt: 0, acks: 0, skipped: 0, start: performance.now() };
      this.closed = false;
    }

    // Bitrate and frame rate; the size follows the frames. Applied on the next frame.
    setLimits({ kbps, fps }) {
      this.kbps = Math.max(300, Math.round(kbps));
      this.fps = Math.max(1, Math.round(fps));
    }

    get inflight() {
      return this.seq - this.acked;
    }

    // At most ~60 ms of frames on the way (2 at 30 fps, 7 at 120 fps)
    get maxInflight() {
      return Math.min(7, Math.max(2, Math.round(this.fps / 16)));
    }

    // source: a VideoFrame (not closed here) or anything new VideoFrame() takes (canvas, video).
    // Returns false when the frame was skipped (link behind, encoder busy or being set up).
    encode(source, timestampUs = Math.round(performance.now() * 1000)) {
      if (this.closed) return false;
      const now = performance.now();
      if (this.inflight && now - this.lastAckAt > ACK_TIMEOUT_MS) {
        this.acked = this.seq;
        this.wantKey = true;
      }
      const width = even(source.displayWidth ?? source.videoWidth ?? source.width);
      const height = even(source.displayHeight ?? source.videoHeight ?? source.height);
      if (!width || !height) return false;
      const c = this.config;
      if (!c || c.width !== width || c.height !== height || c.fps !== this.fps || c.kbps !== this.kbps) {
        this.reconfigure({ width, height, fps: this.fps, kbps: this.kbps });
        if (!this.config || this.config.width !== width || this.config.height !== height) return this.skip();
      }
      if (this.encoder?.state !== "configured") return this.skip();
      if (this.encoder.encodeQueueSize > 2 || this.inflight >= this.maxInflight || this.buffered() > MAX_BUFFERED) return this.skip();
      let frame = source;
      if (typeof VideoFrame !== "function" || !(source instanceof VideoFrame)) frame = new VideoFrame(source, { timestamp: timestampUs });
      try {
        this.encoder.encode(frame, { keyFrame: this.wantKey });
        this.wantKey = false;
      } finally {
        if (frame !== source) frame.close();
      }
      return true;
    }

    skip() {
      this.window.skipped++;
      return false;
    }

    // Size, frame rate or bitrate changed. Only the bitrate: same encoder, new rate (Chrome keeps
    // going without a key frame). Anything else: checked first, then a new encoder with a key frame.
    reconfigure(next) {
      const c = this.config;
      if (c && this.encoder?.state === "configured" && c.width === next.width && c.height === next.height && c.fps === next.fps) {
        try {
          this.encoder.configure({ ...this.encoderConfig, bitrate: next.kbps * 1000 });
          this.encoderConfig.bitrate = next.kbps * 1000;
          this.config = next;
          this.wantKey = true;
          return;
        } catch {}
      }
      const key = JSON.stringify(next);
      if (this.pending === key) return;
      this.pending = key;
      pickConfig(next.width, next.height, next.fps, next.kbps).then((config) => {
        if (this.closed || this.pending !== key) return;
        this.pending = null;
        if (!config) return this.onError?.(new Error("Máy này không nén được H.264 (WebCodecs)"));
        this.encoder?.close?.();
        this.encoder = new VideoEncoder({ output: (chunk) => this.output(chunk), error: (err) => this.fail(err) });
        this.encoder.configure(config);
        this.encoderConfig = config;
        this.config = next;
        this.wantKey = true;
        this.signalOut({ stream: { codec: config.codec, width: next.width, height: next.height } });
      });
    }

    output(chunk) {
      if (this.closed) return;
      const buf = new ArrayBuffer(HEADER + chunk.byteLength);
      const view = new DataView(buf);
      const seq = ++this.seq;
      const now = performance.now();
      view.setUint8(0, MAGIC);
      view.setUint8(1, chunk.type === "key" ? KEY : 0);
      view.setUint32(4, seq, true);
      view.setUint32(8, Math.round(now) >>> 0, true);
      chunk.copyTo(new Uint8Array(buf, HEADER));
      this.sendBinary(buf);
      this.sent.set(seq, now);
      if (this.sent.size > 240) this.sent.delete(this.sent.keys().next().value);
      this.window.frames++;
      this.window.bytes += buf.byteLength;
    }

    fail(err) {
      console.error("[wsvideo] encoder", err);
      this.encoder = null;
      this.config = null;
      if (!this.closed) this.onError?.(err);
    }

    // Answers from the receiver: { ack: n } after a frame was drawn, { key: 1 } to start over
    onSignal(data) {
      if (Number.isFinite(data.ack)) {
        const at = this.sent.get(data.ack);
        if (at !== undefined) {
          this.window.rtt += performance.now() - at;
          this.window.acks++;
          this.sent.delete(data.ack);
        }
        if (data.ack > this.acked) this.acked = Math.min(data.ack, this.seq);
        this.lastAckAt = performance.now();
      }
      if (data.key) {
        this.wantKey = true;
        this.acked = this.seq;
      }
    }

    // Since the last call: { fps, kbps, rttMs (send -> drawn on the other side), width, height, skipped }
    stats() {
      const w = this.window;
      const sec = Math.max(0.001, (performance.now() - w.start) / 1000);
      this.window = { frames: 0, bytes: 0, rtt: 0, acks: 0, skipped: 0, start: performance.now() };
      return {
        fps: w.frames / sec,
        kbps: (w.bytes * 8) / 1000 / sec,
        rttMs: w.acks ? w.rtt / w.acks : 0,
        width: this.config?.width || 0,
        height: this.config?.height || 0,
        skipped: w.skipped,
      };
    }

    close() {
      this.closed = true;
      try {
        this.encoder?.close();
      } catch {}
      this.encoder = null;
    }
  }

  class Receiver {
    // canvas: where frames are drawn; signal(data): JSON back to the sender; onFrame(w, h): first frame
    // and every size change; onError(err): this device cannot decode the stream
    constructor({ canvas, signal, onFrame, onError }) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
      this.signalOut = signal;
      this.onFrame = onFrame;
      this.onError = onError;
      this.decoder = null;
      this.stream = null;
      this.held = null; // frames that came while the decoder was being set up
      this.size = "";
      this.waitingKey = true;
      this.lastKeyAsk = 0;
      this.window = { frames: 0, bytes: 0, start: performance.now() };
      this.closed = false;
    }

    async onSignal(data) {
      if (!data.stream || this.closed) return;
      const stream = { codec: String(data.stream.codec), width: data.stream.width | 0, height: data.stream.height | 0 };
      this.stream = stream;
      // The key frame follows the signal right away: hold frames until the decoder is set up for them
      this.held = [];
      const config = { codec: stream.codec, optimizeForLatency: true };
      let ok = false;
      try {
        ok = (await VideoDecoder.isConfigSupported(config)).supported;
      } catch {}
      if (this.stream !== stream || this.closed) return;
      if (!ok) {
        this.held = null;
        return this.onError?.(new Error(`Thiết bị này không giải mã được ${stream.codec}`));
      }
      this.open(config);
    }

    open(config) {
      try {
        this.decoder?.close();
      } catch {}
      this.decoder = new VideoDecoder({ output: (frame) => this.draw(frame), error: (err) => this.fail(err) });
      this.decoder.configure(config);
      this.config = config;
      this.waitingKey = true;
      const held = this.held || [];
      this.held = null;
      for (const buf of held) this.onBinary(buf);
    }

    fail(err) {
      console.error("[wsvideo] decoder", err);
      if (this.closed || !this.config) return;
      this.open(this.config);
      this.askKey();
    }

    askKey() {
      const now = performance.now();
      if (now - this.lastKeyAsk < 300) return;
      this.lastKeyAsk = now;
      this.signalOut({ key: 1 });
    }

    // true when the message was a video frame (so JPEG and other binaries can be told apart)
    onBinary(buf) {
      if (this.closed || buf.byteLength <= HEADER) return false;
      const view = new DataView(buf);
      if (view.getUint8(0) !== MAGIC) return false;
      const key = (view.getUint8(1) & KEY) !== 0;
      const seq = view.getUint32(4, true);
      if (this.held) {
        if (this.held.length < 60) this.held.push(buf);
        return true;
      }
      this.window.bytes += buf.byteLength;
      if (this.decoder?.state !== "configured") return true;
      if (this.waitingKey && !key) {
        // Still acknowledged, so the sender's window keeps moving while it gets to the key frame
        this.signalOut({ ack: seq });
        this.askKey();
        return true;
      }
      this.waitingKey = false;
      try {
        this.decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: seq, data: new Uint8Array(buf, HEADER) }));
      } catch (err) {
        this.fail(err);
      }
      return true;
    }

    draw(frame) {
      const seq = frame.timestamp;
      try {
        if (this.closed) return;
        const w = frame.displayWidth;
        const h = frame.displayHeight;
        if (this.size !== `${w}x${h}`) {
          this.size = `${w}x${h}`;
          this.canvas.width = w;
          this.canvas.height = h;
          this.onFrame?.(w, h);
        }
        this.ctx.drawImage(frame, 0, 0);
        this.window.frames++;
      } finally {
        frame.close();
      }
      this.signalOut({ ack: seq });
    }

    // Since the last call: { fps, kbps, width, height }
    stats() {
      const w = this.window;
      const sec = Math.max(0.001, (performance.now() - w.start) / 1000);
      this.window = { frames: 0, bytes: 0, start: performance.now() };
      return { fps: w.frames / sec, kbps: (w.bytes * 8) / 1000 / sec, width: this.canvas.width, height: this.canvas.height };
    }

    close() {
      this.closed = true;
      try {
        this.decoder?.close();
      } catch {}
      this.decoder = null;
    }
  }

  root.HandshakeWsVideo = { Sender, Receiver, senderSupported, receiverSupported, MAGIC, HEADER };
})(typeof self !== "undefined" ? self : this);
