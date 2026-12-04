// Keeps the phone screen on while it is in use (remote, second screen, streaming to the PC)
// and the synced "keepAwake" setting is on, so it can be switched from the PC too.
// Uses the best way this phone allows:
//   1. Android app: FLAG_KEEP_SCREEN_ON through window.HandshakeAndroid.setKeepScreenOn; with the
//      setting on, the app also stays on by itself like a Stream Deck (setAlwaysOn), dimmed when idle
//   2. Screen Wake Lock API: only in a secure context (HTTPS or localhost)
//   3. Otherwise, i.e. this page served over plain http on the LAN: a tiny muted video playing
//      in a loop, which browsers treat as "watching a video" and do not dim for (the NoSleep.js
//      trick). It sits on screen as a 2px dot, because browsers pause muted videos off screen.

const HandshakeWake = (() => {
  // 64×64 black, 2.4 s, H.264 baseline (plays on iPhone and Android), 1.5 KB.
  // Recorded with MediaRecorder from a canvas.
  const VIDEO =
    "data:video/mp4;base64,AAAAJGZ0eXBpc29tAAACAGlzb21pc282aXNvMmF2YzFtcDQxAAACym1vb3YAAAB4bXZoZAEAAAAAAAAA5wDgmgAAAADnAOCaAAAD6AAAAAAAAAlFAAEAAAEAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIAAAIidHJhawAAAGh0a2hkAQAAAwAAAADnAOCaAAAAAOcA4JoAAAABAAAAAAAAAAAAAAlFAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAABAAAAAQAAAAAABsm1kaWEAAAAsbWRoZAEAAAAAAAAA5wDgmgAAAADnAOCaAAB1MAAAAAAAAAlFVcQAAAAAAC1oZGxyAAAAAAAAAAB2aWRlAAAAAAAAAAAAAAAAVmlkZW9IYW5kbGVyAAAAAVFtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAlZGluZgAAAB1kcmVmAAAAAAAAAAEAAAANdXJsIAAAAAEAAAABEHN0YmwAAAAQc3RzYwAAAAAAAAAAAAAAEHN0dHMAAAAAAAAAAAAAABRzdHN6AAAAAAAAAAAAAAAAAAAAEHN0Y28AAAAAAAAAAAAAAMRzdHNkAAAAAAAAAAEAAAC0YXZjMQAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAABAAEAASAAAAEgAAAAAAAAAAQtBVkMxIENvZGluZwAAAAAAAAAAAAAAAAAAAAAAAAAAABj//wAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAAAAAAAAAAAAACdhdmNDAULACv/hABBnQsAKjGhCSagwMDA8IhGoAQAEaM48gAAAABNjb2xybmNseAAGAAYABgAAAAAobXZleAAAACB0cmV4AAAAAAAAAAEAAAABAAAAAAAAAAAAAAAAAAABKG1vb2YAAAAQbWZoZAAAAAAAAAABAAABEHRyYWYAAAAUdGZoZAACACAAAAABAQEAAAAAABR0ZmR0AQAAAAAAAAAAAAAAAAAA4HRydW4BAAMFAAAAGQAAATACAAAAAAAEqgAAAB4AAAw0AAAAHgAAC2QAAAAMAAALlwAAAAsAAAwdAAAACwAAC0kAAAAMAAAM8QAAAAwAAAqQAAAAKQAADIgAAAAMAAALXgAAAA4AAAtnAAAADAAADAAAAAAMAAAM6AAAAAwAAAquAAAADAAAC2oAAAAMAAALcwAAAAwAAAvyAAAADAAADS4AAAAMAAALpQAAAAwAAApYAAAADAAAC2QAAAAMAAALzwAAAAwAAAwlAAAADAAACzcAAAAMAAAD5wAAAAwAAAF1bWRhdAAAABpluAAEBD///h6KAAb8mpOTrVddddddddddeAAAABph4AB+QEOhPifE+e8/n8/nvP5/P55M/n8/gAAAAAhh4AC+QI4RgAAAAAdh4AD+QuEYAAAAB2HgAT5BeEYAAAAIYeABfkC+EYAAAAAIYeABvkBHhGAAAAAlYeAB/kBfrjLu7u7u7u7u7xPifNH//h6/n8/n8/n8/n88mfz+fwAAAAhh4AI+QG+EYAAAAAph4AJ+QHfhEbCEAAAACGHgAr5Ad4RgAAAACGHgAv5Ad4RgAAAACGHgAz5Ad4RgAAAACGHgA35Ad4RgAAAACGHgA75Ad4RgAAAACGHgA/5Ad4RgAAAACGHgBD5Ad4RgAAAACGHgBH5Ad4RgAAAACGHgBL5Ad4RgAAAACGHgBP5Ad4RgAAAACGHgBT5Ad4RgAAAACGHgBX5Ad4RgAAAACGHgBb5Ad4RgAAAACGHgBf5Ad4RgAAAACGHgBj5Ad4RgAAAATG1mcmEAAAA0dGZyYQEAAAAAAAABAAAAPwAAAAEAAAAAAAAAAAAAAAAAAALuAAAAAQAAAAEAAAABAAAAEG1mcm8AAAAAAAAATA==";

  const reasons = new Set(); // "remote" | "viewer" | "mirror"
  let enabled = true;
  let lock = null;
  let video = null;
  let method = null; // what holds the screen on right now: "android" | "wakelock" | "video" | null

  const wanted = () => enabled && reasons.size > 0;
  const android = () => typeof window.HandshakeAndroid?.setKeepScreenOn === "function";

  async function apply() {
    const on = wanted();
    if (android()) {
      // The app keeps itself on whenever it is in front (dimmed after a minute idle) unless this is off
      window.HandshakeAndroid.setAlwaysOn?.(enabled);
      window.HandshakeAndroid.setKeepScreenOn(on);
      method = on ? "android" : null;
      return;
    }
    if (!on) return release();
    if (navigator.wakeLock && window.isSecureContext) {
      if (lock && !lock.released) return;
      try {
        lock = await navigator.wakeLock.request("screen");
        method = "wakelock";
        // The browser drops the lock when the tab is hidden; visibilitychange takes it back
        lock.addEventListener("release", () => method === "wakelock" && (method = null));
        return;
      } catch {
        // Battery saver or policy refused it: fall through to the video
      }
    }
    playVideo();
  }

  function playVideo() {
    if (!video) {
      video = document.createElement("video");
      video.muted = true;
      video.loop = true;
      video.playsInline = true;
      video.setAttribute("playsinline", "");
      video.setAttribute("aria-hidden", "true");
      video.setAttribute("title", "");
      video.style.cssText = "position:fixed;left:0;bottom:0;width:2px;height:2px;opacity:.01;pointer-events:none;z-index:-1";
      video.src = VIDEO;
      // Some engines stop at the end of a fragmented file despite loop
      video.addEventListener("ended", () => wanted() && video.play().catch(() => {}));
      document.body.append(video);
    }
    if (!video.paused) return;
    video
      .play()
      .then(() => (method = "video"))
      .catch(() => {
        // Not allowed without a tap: the next tap anywhere starts it (see below)
        method = null;
      });
  }

  function release() {
    lock?.release().catch(() => {});
    lock = null;
    video?.pause();
    method = null;
  }

  // Browsers drop the wake lock and pause the video when the page is hidden
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && wanted()) apply();
  });
  // A tap is always allowed to start playback; use it if the screen is not held yet
  for (const ev of ["touchend", "click"]) {
    document.addEventListener(ev, () => wanted() && !method && apply(), { capture: true, passive: true });
  }

  return {
    // reason: which screen needs the phone awake
    set(reason, on) {
      if (on) reasons.add(reason);
      else reasons.delete(reason);
      apply();
    },
    // Synced setting, switchable from the PC
    setEnabled(on) {
      if (enabled === !!on) return;
      enabled = !!on;
      apply();
    },
    status: () => ({ method, enabled, reasons: [...reasons] }),
  };
})();
