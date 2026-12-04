// The PC's own touchpad settings (Settings > Bluetooth & devices > Touchpad), so the phone's remote
// touchpad behaves like the laptop's: tap to click, two-finger tap, tap-and-drag, scroll direction,
// pinch zoom, cursor speed, and what three- and four-finger taps and swipes do.
// Read from HKCU\...\PrecisionTouchPad. A PC with no precision touchpad has no key: null, and the
// phone keeps its own defaults.

const { execFile } = require("node:child_process");

const KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\PrecisionTouchPad";
const TTL = 3000;

// Three/four-finger tap (ThreeFingerTapEnabled / FourFingerTapEnabled)
const TAP = { 0: "nothing", 1: "search", 2: "notifications", 3: "playPause", 4: "middleClick" };

// One swipe direction under "Advanced gestures" (ThreeFingerUp, FourFingerLeft, ...). The order
// follows the Settings drop-down; a "Change audio and volume" swipe writes Left 14, Right 15,
// Up 16, Down 17, which pins the media part of it.
const ACTION = [
  "nothing", "switchApps", "taskView", "showDesktop", "switchDesktops", "hideOthers",
  "createDesktop", "removeDesktop", "forward", "back", "snapLeft", "snapRight",
  "maximize", "minimize", "nextTrack", "prevTrack", "volumeUp", "volumeDown", "mute",
];

// The swipe presets (ThreeFingerSlideEnabled / FourFingerSlideEnabled), per direction
const PRESET = {
  0: { up: "nothing", down: "nothing", left: "nothing", right: "nothing" },
  1: { up: "taskView", down: "showDesktop", left: "switchApps", right: "switchApps" },
  2: { up: "taskView", down: "showDesktop", left: "switchDesktops", right: "switchDesktops" },
  3: { up: "volumeUp", down: "volumeDown", left: "nextTrack", right: "prevTrack" },
};

function readKey() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(null);
    execFile("reg.exe", ["query", KEY], { windowsHide: true, timeout: 4000 }, (err, stdout) => {
      if (err) return resolve(null);
      const values = {};
      for (const line of String(stdout).split(/\r?\n/)) {
        const m = line.match(/^\s+(\S+)\s+REG_DWORD\s+0x([0-9a-f]+)/i);
        if (m) values[m[1]] = parseInt(m[2], 16) | 0;
      }
      resolve(Object.keys(values).length ? values : null);
    });
  });
}

function swipes(v, prefix, fallback) {
  const preset = v[`${prefix}SlideEnabled`] ?? fallback;
  if (PRESET[preset]) return PRESET[preset];
  // Custom: each direction set on its own
  const dir = (name) => ACTION[v[`${prefix}${name}`]] || "nothing";
  return { up: dir("Up"), down: dir("Down"), left: dir("Left"), right: dir("Right") };
}

function parse(v) {
  if (!v) return null;
  const on = (name, def = 1) => (v[name] ?? def) !== 0;
  const speed = v.CursorSpeed ?? 10; // 0..20, 10 is the middle
  return {
    // What the phone needs to know to read a gesture
    phone: {
      taps: on("TapsEnabled"),
      twoFingerTap: on("TwoFingerTapEnabled"),
      tapDrag: on("TapAndDrag"),
      pan: on("PanEnabled"),
      zoom: on("ZoomEnabled"),
      // 0 is the Windows default, "Down motion scrolls up": content follows the fingers
      invertScroll: (v.ScrollDirection ?? 0) !== 0,
      speed: Math.round((0.5 + Math.max(0, Math.min(20, speed)) / 20) * 100) / 100,
    },
    // What the PC does for three and four fingers
    tap: { 3: TAP[v.ThreeFingerTapEnabled ?? 1] || "nothing", 4: TAP[v.FourFingerTapEnabled ?? 2] || "nothing" },
    swipe: { 3: swipes(v, "ThreeFinger", 1), 4: swipes(v, "FourFinger", 2) },
  };
}

class TouchpadSettings {
  constructor() {
    this.value = null;
    this.at = 0;
    this.pending = null;
  }

  // Cached for a few seconds: read on every remote open and every multi-finger gesture
  async get() {
    if (Date.now() - this.at < TTL) return this.value;
    if (!this.pending) {
      this.pending = readKey().then((v) => {
        this.value = parse(v);
        this.at = Date.now();
        this.pending = null;
        return this.value;
      });
    }
    return this.pending;
  }
}

module.exports = { TouchpadSettings };
