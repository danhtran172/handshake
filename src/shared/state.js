// Shared state model. Loaded by the Node main process (CommonJS) and by browsers (global).
// The server owns the canonical copy; every client receives the full state on change,
// and asks for changes with { t: "set", path, value }.

(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.HandshakeState = factory();
})(typeof self !== "undefined" ? self : this, function () {
  const SETTINGS_SCHEMA = {
    quality: { values: ["smooth", "balanced", "sharp"], default: "balanced" },
    fps: { values: [15, 30, 60, 90, 120], default: 30 },
    // stream: H.264 over the hub WebSocket (wsvideo.js); what "auto" picks on a USB cable
    transport: { values: ["auto", "webrtc", "stream", "jpeg"], default: "auto" },
    touchMode: { values: ["touch", "trackpad"], default: "touch" },
    showCursor: { values: [true, false], default: true },
    orientation: { values: ["auto", "landscape", "portrait"], default: "auto" },
    theme: { values: ["silver", "champagne", "titanium"], default: "silver" },
    // Fewer frames while the picture stands still, lower quality while the network struggles
    saver: { values: [true, false], default: true },
    // Phone screen stays on while it is a remote, a second screen or streaming to the PC
    keepAwake: { values: [true, false], default: true },
  };

  // Target bitrate (kbit/s) and JPEG quality for each quality preset
  const QUALITY = {
    smooth: { kbps: 2500, jpeg: 0.5, scale: 0.75 },
    balanced: { kbps: 6000, jpeg: 0.7, scale: 1 },
    sharp: { kbps: 12000, jpeg: 0.85, scale: 1 },
  };

  // Above 60 fps each frame would get a smaller share of the preset's bitrate, so the target
  // grows with the frame rate (120 fps = twice the bitrate)
  function streamKbps(kbps, fps) {
    return fps > 60 ? Math.round((kbps * fps) / 60) : kbps;
  }

  function defaultSettings() {
    const s = {};
    for (const [k, v] of Object.entries(SETTINGS_SCHEMA)) s[k] = v.default;
    return s;
  }

  // idle: 1 while the saver has dropped the frame rate; level: 0..3 steps of quality lowered for the network
  function emptyStats() {
    return { fps: 0, kbps: 0, rttMs: 0, width: 0, height: 0, idle: 0, level: 0 };
  }

  function createState() {
    return {
      pc: { name: "", addresses: [], port: 0, usbPort: 0, url: "", secureUrl: "", token: "" },
      devices: [],
      displays: [],
      session: {
        mode: null, // "display" (iPhone làm màn hình phụ) | "mirror" (iPhone phát lên PC)
        deviceId: null,
        displayId: null,
        windowId: null, // set: send only this window ("window:<hwnd>:0") instead of the whole display
        windowTitle: null,
        status: "idle", // idle | connecting | live | error
        transport: null,
        startedAt: null,
        error: null,
      },
      settings: defaultSettings(),
      stats: emptyStats(),
      updatedAt: 0,
    };
  }

  function validateSetting(key, value) {
    const schema = SETTINGS_SCHEMA[key];
    return !!schema && schema.values.includes(value);
  }

  return { SETTINGS_SCHEMA, QUALITY, streamKbps, createState, emptyStats, defaultSettings, validateSetting };
});
