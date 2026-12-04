// Battery saver for the display stream (PC -> phone), on when settings.saver is true:
//   - Standing still: a small copy of the picture is compared 4 times a second. After 3 s
//     without a change the stream drops to IDLE_FPS (WebRTC) or stops sending (JPEG); the next
//     change, or a touch from the phone, brings full frame rate back right away.
//   - Weak network: each second of transport stats is rated good or bad. 3 bad seconds in a
//     row lower the quality one level (bitrate, resolution, frame rate), 15 good seconds
//     raise it again.

(function (root) {
  const IDLE_FPS = 5;
  const IDLE_AFTER_MS = 3000;
  const SAMPLE_MS = 250;
  const BAD_TO_DROP = 3;
  const GOOD_TO_RAISE = 15;
  // Bitrate share, WebRTC downscale, frame-rate cap, JPEG quality share and size share per level
  const LEVELS = [
    { kbps: 1, scale: 1, fps: 120, jpeg: 1, jpegScale: 1 },
    { kbps: 0.6, scale: 1.25, fps: 30, jpeg: 0.85, jpegScale: 0.8 },
    { kbps: 0.35, scale: 1.6, fps: 30, jpeg: 0.7, jpegScale: 0.65 },
    { kbps: 0.2, scale: 2, fps: 20, jpeg: 0.6, jpegScale: 0.5 },
  ];

  // enabled(): reads the live setting; onChange(): idle or level changed, re-apply limits
  function create(stream, { enabled, onChange }) {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    video.play().catch(() => {});
    const W = 320;
    const H = 180;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
    let prev = null;
    let lastChange = performance.now();
    let bad = 0;
    let good = 0;
    let settleUntil = performance.now() + 6000;

    const saver = {
      idle: false,
      level: 0,
      wake() {
        lastChange = performance.now();
        if (saver.idle) {
          saver.idle = false;
          settleUntil = lastChange + 3000;
          onChange();
        }
      },
      // sample: "good" | "bad" | null (not enough data)
      rate(sample) {
        if (!enabled()) {
          bad = good = 0;
          if (saver.level) {
            saver.level = 0;
            onChange();
          }
          return;
        }
        // Bandwidth estimation ramps up again at the start and after a still spell; still pictures send too little to judge
        if (!sample || saver.idle || performance.now() < settleUntil) return;
        if (sample === "bad") {
          good = 0;
          if (++bad >= BAD_TO_DROP && saver.level < LEVELS.length - 1) {
            saver.level++;
            bad = 0;
            onChange();
          }
        } else {
          bad = 0;
          if (++good >= GOOD_TO_RAISE && saver.level > 0) {
            saver.level--;
            good = 0;
            onChange();
          }
        }
      },
      stop() {
        clearInterval(timer);
        video.srcObject = null;
      },
    };

    function sample() {
      if (!video.videoWidth) return;
      ctx.drawImage(video, 0, 0, W, H);
      const data = ctx.getImageData(0, 0, W, H).data;
      let changed = !prev;
      if (prev) {
        // Any pixel moving more than a little counts (a typed letter, the caret, a cursor move)
        for (let i = 0; i < data.length; i += 4) {
          if (Math.abs(data[i] - prev[i]) + Math.abs(data[i + 1] - prev[i + 1]) + Math.abs(data[i + 2] - prev[i + 2]) > 24) {
            changed = true;
            break;
          }
        }
      }
      prev = data;
      if (changed) return saver.wake();
      if (!saver.idle && enabled() && performance.now() - lastChange > IDLE_AFTER_MS) {
        saver.idle = true;
        onChange();
      }
      if (saver.idle && !enabled()) saver.wake();
    }
    const timer = setInterval(sample, SAMPLE_MS);
    return saver;
  }

  // One second of WebRTC sender stats ({ lost, rttMs, limited }) -> "good" | "bad" | null
  function rateRtc(st) {
    if (!st) return null;
    if (st.lost > 0.04 || st.rttMs > 250 || st.limited === "bandwidth") return "bad";
    if (st.lost < 0.01 && st.rttMs < 120) return "good";
    return null;
  }

  // One second of JPEG flow: average time until the phone acknowledged a frame, socket backlog
  function rateJpeg(avgAckMs, buffered) {
    if (avgAckMs > 250 || buffered > 1_000_000) return "bad";
    if (avgAckMs && avgAckMs < 100) return "good";
    return null;
  }

  root.HandshakeSaver = { create, rateRtc, rateJpeg, LEVELS, IDLE_FPS };
})(typeof self !== "undefined" ? self : this);
