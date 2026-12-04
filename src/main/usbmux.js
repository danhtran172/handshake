// USB cable link for iPhones running the native app (ios-app/), no Wi-Fi or hotspot needed. usbmuxd (the
// "Apple Mobile Device Service" that iTunes / Apple Devices installs, 127.0.0.1:27015 on Windows) can open
// TCP connections to ports *on the phone* through the cable. The app and its broadcast extension listen on
// the phone; this bridges each one to the hs-engine port it belongs to on the PC:
//   phone :7440 (app, second screen)       <-> 127.0.0.1:7430 (hs-engine host)
//   phone :7441 (extension, screen to PC)  <-> 127.0.0.1:7432 (hs-engine mirror)
// Every couple of seconds each plugged-in iPhone is offered each wanted route; a phone with nothing listening
// refuses at once, so the app connects within ~2 s of opening (or of the broadcast starting).
//
// usbmux protocol (plist flavour): 16-byte little-endian header { length, version 1, type 8 (plist), tag },
// then an XML plist. "Listen" streams Attached/Detached events; "Connect" { DeviceID, PortNumber (network
// byte order) } turns the socket into a raw tunnel when the answer is { MessageType: "Result", Number: 0 }.

const net = require("node:net");
const { EventEmitter } = require("node:events");

const MUX = process.platform === "win32" ? { host: "127.0.0.1", port: 27015 } : { path: "/var/run/usbmuxd" };
const ROUTES = {
  host: { device: 7440, local: 7430 },
  mirror: { device: 7441, local: 7432 },
};
const TICK_MS = 2000;

class UsbMux extends EventEmitter {
  // wanted(): names from ROUTES to offer right now (e.g. "host" only while hs-engine host runs)
  constructor({ wanted }) {
    super();
    this.wanted = wanted;
    this.available = false; // usbmuxd answered
    this.devices = new Map(); // DeviceID -> { id, serial, links: { [route]: "linked" | "waiting" }, busy: Set, retryAt: {} }
    this.listener = null;
    this.timer = null;
    this.retryTimer = null;
    this.stopped = true;
    this.tag = 1;
  }

  start() {
    this.stopped = false;
    this.listen();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  stop() {
    this.stopped = true;
    clearInterval(this.timer);
    clearTimeout(this.retryTimer);
    this.listener?.destroy();
    for (const d of this.devices.values()) for (const s of d.sockets) s.destroy();
    this.devices.clear();
  }

  status() {
    return {
      available: this.available,
      devices: [...this.devices.values()].map((d) => ({ id: d.id, serial: d.serial, links: { ...d.links } })),
    };
  }

  changed() {
    this.emit("change", this.status());
  }

  // ------------------------------------------------------------------ device list

  listen() {
    const sock = net.connect(MUX);
    this.listener = sock;
    const reader = packetReader((msg) => this.onEvent(msg));
    sock.on("connect", () => {
      this.available = true;
      sock.write(packet({ MessageType: "Listen", ClientVersionString: "handshake", ProgName: "handshake" }, this.tag++));
      this.changed();
    });
    sock.on("data", reader);
    sock.on("error", () => {});
    sock.on("close", () => {
      if (this.listener !== sock) return;
      this.listener = null;
      const was = this.available;
      this.available = false;
      for (const d of this.devices.values()) for (const s of d.sockets) s.destroy();
      this.devices.clear();
      if (was) this.changed();
      // No Apple Mobile Device Service (yet), or it restarted: look again later
      if (!this.stopped) this.retryTimer = setTimeout(() => this.listen(), was ? 2000 : 15000);
    });
  }

  onEvent(msg) {
    if (msg.MessageType === "Attached" && msg.Properties?.ConnectionType === "USB") {
      const id = msg.DeviceID;
      if (!this.devices.has(id)) {
        this.devices.set(id, { id, serial: msg.Properties.SerialNumber || "", links: {}, busy: new Set(), retryAt: {}, sockets: new Set() });
        this.changed();
        this.tick();
      }
    } else if (msg.MessageType === "Detached") {
      const d = this.devices.get(msg.DeviceID);
      if (!d) return;
      for (const s of d.sockets) s.destroy();
      this.devices.delete(msg.DeviceID);
      this.changed();
    }
  }

  // ------------------------------------------------------------------ bridges

  tick() {
    if (this.stopped || !this.available) return;
    const now = Date.now();
    const wanted = this.wanted();
    for (const d of this.devices.values()) {
      for (const name of wanted) {
        if (d.busy.has(name) || (d.retryAt[name] || 0) > now) continue;
        this.bridge(d, name);
      }
    }
  }

  // Phone side first (refused at once when nothing listens there), then the engine on this PC
  bridge(d, name) {
    const route = ROUTES[name];
    d.busy.add(name);
    const phone = net.connect(MUX);
    let local = null;
    let linkedAt = 0;
    d.sockets.add(phone);
    const done = (retryMs) => {
      phone.destroy();
      local?.destroy();
      d.sockets.delete(phone);
      if (local) d.sockets.delete(local);
      if (!d.busy.delete(name)) return;
      d.retryAt[name] = Date.now() + retryMs;
      if (d.links[name]) {
        delete d.links[name];
        this.changed();
      }
    };
    // A link that ran for a while comes back quickly; one the phone turned down at once (the user closed it) waits
    const ended = () => done(linkedAt && Date.now() - linkedAt > 3000 ? 500 : TICK_MS);
    phone.setNoDelay(true);
    phone.on("error", () => done(TICK_MS));
    phone.on("close", ended);
    phone.on("connect", () => {
      phone.write(packet({ MessageType: "Connect", DeviceID: d.id, PortNumber: swap16(route.device), ClientVersionString: "handshake", ProgName: "handshake" }, this.tag++));
    });
    const reader = packetReader((msg, rest) => {
      phone.off("data", reader);
      if (msg.MessageType !== "Result" || msg.Number !== 0) return done(TICK_MS); // nothing listening on the phone
      phone.pause();
      local = net.connect(route.local, "127.0.0.1");
      d.sockets.add(local);
      local.setNoDelay(true);
      local.on("error", () => done(5000)); // engine not running on this PC
      local.on("close", ended);
      local.on("connect", () => {
        linkedAt = Date.now();
        if (rest.length) local.write(rest);
        phone.pipe(local);
        local.pipe(phone);
        phone.resume();
        d.links[name] = "linked";
        this.changed();
      });
    }, true);
    phone.on("data", reader);
  }
}

// ------------------------------------------------------------------ wire helpers

function packet(dict, tag) {
  const body = Buffer.from(plist(dict), "utf8");
  const head = Buffer.alloc(16);
  head.writeUInt32LE(16 + body.length, 0);
  head.writeUInt32LE(1, 4); // version: plist protocol
  head.writeUInt32LE(8, 8); // message: plist
  head.writeUInt32LE(tag, 12);
  return Buffer.concat([head, body]);
}

// onMessage(dict, rest): rest = bytes after the packet, when `once` (a Connect answer, then the tunnel)
function packetReader(onMessage, once = false) {
  let buf = Buffer.alloc(0);
  return function read(chunk) {
    buf = Buffer.concat([buf, chunk]);
    while (buf.length >= 16) {
      const len = buf.readUInt32LE(0);
      if (len < 16 || len > 1 << 20) return (buf = Buffer.alloc(0));
      if (buf.length < len) return;
      const msg = parsePlist(buf.subarray(16, len).toString("utf8")) || {};
      buf = buf.subarray(len);
      if (once) return onMessage(msg, buf);
      onMessage(msg, null);
    }
  };
}

const swap16 = (port) => ((port & 0xff) << 8) | ((port >> 8) & 0xff);

const xmlEscape = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const xmlUnescape = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

function plist(dict) {
  const value = (v) => (typeof v === "number" ? `<integer>${v}</integer>` : `<string>${xmlEscape(v)}</string>`);
  const items = Object.entries(dict).map(([k, v]) => `\t<key>${xmlEscape(k)}</key>\n\t${value(v)}\n`).join("");
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    `<plist version="1.0">\n<dict>\n${items}</dict>\n</plist>\n`
  );
}

// Enough of XML plists for usbmuxd's answers: dict, array, key, string, integer, real, true, false, data, date
function parsePlist(xml) {
  const tagRe = /<(\/?)([a-zA-Z]+)[^>]*?(\/?)>/g;
  let pos = 0;
  const next = () => {
    tagRe.lastIndex = pos;
    const m = tagRe.exec(xml);
    if (!m) return null;
    pos = tagRe.lastIndex;
    return { tag: m[2], close: !!m[1], self: !!m[3] };
  };
  const textOf = (tag) => {
    const end = xml.indexOf(`</${tag}>`, pos);
    if (end < 0) return "";
    const text = xml.slice(pos, end);
    pos = end + tag.length + 3;
    return text;
  };
  const value = (t) => {
    if (!t || t.close) return null;
    switch (t.tag) {
      case "dict": {
        const out = {};
        if (t.self) return out;
        for (let k = next(); k && !k.close; k = next()) out[xmlUnescape(textOf("key"))] = value(next());
        return out;
      }
      case "array": {
        const out = [];
        if (t.self) return out;
        for (let v = next(); v && !v.close; v = next()) out.push(value(v));
        return out;
      }
      case "string":
        return t.self ? "" : xmlUnescape(textOf("string"));
      case "integer":
      case "real":
        return Number(textOf(t.tag));
      case "true":
        return true;
      case "false":
        return false;
      case "data":
      case "date":
        return t.self ? "" : textOf(t.tag).trim();
      default:
        return null;
    }
  };
  for (let t = next(); t; t = next()) if (!t.close && t.tag !== "plist") return value(t);
  return null;
}

module.exports = { UsbMux, ROUTES, parsePlist, packet };
