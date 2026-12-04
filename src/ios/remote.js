// Phone remote for the PC: touchpad (with the keyboard as a drawer under it) and media (volume knob, brightness sliders, now playing).
// The Butz mic button in the header lives in dex.js.
// Sends { t: "remote", kind, ... } to the hub; the PC pushes { t: "remote.state" } back while
// this screen is open. Loaded before ios.js and uses its `client` and `toast` at call time.

const remote = (() => {
  const $ = (id) => document.getElementById(id);
  const VK = { back: 8, tab: 9, enter: 13, shift: 16, ctrl: 17, alt: 18, esc: 27, win: 91, del: 46, f4: 115 };
  const letter = (c) => c.toUpperCase().charCodeAt(0);
  const store = {
    get: (k, d) => {
      try {
        return localStorage.getItem(k) ?? d;
      } catch {
        return d;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {}
    },
  };

  let active = false;
  let tab = store.get("hs.remoteTab", "control");
  // Buttons + media share the "control" tab: "split" (60/40), or one of them full ("deck"/"media").
  // Not remembered: the controller always opens on the split.
  let view = "split";

  function send(kind, extra = {}) {
    client.send({ t: "remote", kind, ...extra });
  }

  function buzz(ms = 8) {
    if (window.HandshakeAndroid?.vibrate) window.HandshakeAndroid.vibrate(ms);
    else navigator.vibrate?.(ms);
  }

  // ================================================================ screen

  function open() {
    active = true;
    client.send({ t: "remote.open" });
    view = "split";
    selectTab(tab);
    startTilt();
    HandshakeWake.set("remote", true);
    window.HandshakeAndroid?.setCaptureVolumeKeys?.(true);
    mediaTicker = setInterval(renderProgress, 500);
  }

  function close() {
    if (!active) return;
    active = false;
    client.send({ t: "remote.close" });
    releaseLocks();
    stopTilt();
    HandshakeWake.set("remote", false);
    window.HandshakeAndroid?.setCaptureVolumeKeys?.(false);
    clearInterval(mediaTicker);
    $("kbInput").blur();
    closeSheet();
    phoneDex.cancel();
  }

  // Reconnected while the remote is open: the server forgot that this phone is a remote
  function onConnection(st) {
    $("remoteDot").className = "status-dot " + (st === "open" ? "on" : "wait");
    if (st === "open" && active) client.send({ t: "remote.open" });
  }

  function selectTab(name) {
    // The keyboard used to be a tab of its own; it now opens inside the touchpad
    if (name === "keyboard") {
      name = "touchpad";
      setKeyboard(true, false);
    }
    // Buttons and media used to be two tabs; they now share one
    if (name === "deck" || name === "media") name = "control";
    if (!document.querySelector(`.remote-pane[data-pane="${name}"]`)) name = "touchpad";
    tab = name;
    store.set("hs.remoteTab", name);
    for (const b of $("remoteTabs").children) b.setAttribute("aria-pressed", String(b.dataset.tab === name));
    for (const p of document.querySelectorAll(".remote-pane")) p.hidden = p.dataset.pane !== name;
    if (name !== "touchpad") $("kbInput").blur();
    if (name === "control") setView(view);
  }

  for (const b of $("remoteTabs").children) b.addEventListener("click", () => selectTab(b.dataset.tab));

  // Split 60/40, or one part full. The corner button of a part opens it full, and in full closes
  // it back to the split.
  function setView(v) {
    view = v === "deck" || v === "media" ? v : "split";
    $("ctl").dataset.view = view;
    for (const p of $("ctl").querySelectorAll(".ctl-part")) p.hidden = view !== "split" && p.dataset.part !== view;
    for (const b of $("ctl").querySelectorAll(".ctl-toggle")) {
      const full = view === b.dataset.part;
      const name = b.dataset.part === "deck" ? "Nút" : "Media";
      b.setAttribute("aria-pressed", String(full));
      b.setAttribute("aria-label", full ? `Thu nhỏ ${name}, chia đôi màn hình` : `Mở toàn màn hình ${name}`);
    }
    if (mediaShown()) {
      renderKnob();
      if (level === "brightness") for (const s of bright.values()) drawBright(s); // heights changed
    }
  }

  const mediaShown = () => tab === "control" && view !== "deck";

  for (const b of $("ctl").querySelectorAll(".ctl-toggle")) {
    b.addEventListener("click", () => {
      setView(view === b.dataset.part ? "split" : b.dataset.part);
      buzz(6);
    });
  }

  // ================================================================ touchpad

  const pad = $("pad");
  let speed = Number(store.get("hs.padSpeed", "1")) || 1;
  // The PC's own touchpad settings (Windows > Touchpad), pushed when the remote opens. These are
  // the defaults for a PC without a precision touchpad. Three/four-finger taps and swipes are only
  // reported; the PC decides what they do.
  const TP_DEFAULT = { taps: true, twoFingerTap: true, tapDrag: true, pan: true, zoom: false, invertScroll: false, speed: 1 };
  let tp = { ...TP_DEFAULT };
  const SWIPE_START = 36; // px of travel before three/four fingers count as a swipe
  const SWIPE_STEP = 48; // then one more step (volume, Alt+Tab) for every this much
  const g = {
    fingers: 0, // most fingers seen during this gesture
    start: 0,
    moved: 0,
    last: null, // { x, y } of the tracked point (one finger) or midpoint (two)
    lastTapEnd: 0,
    dragging: false,
    two: null, // two fingers: "scroll" or "zoom" once it is clear which, with the spread at the start
    zooming: false, // Ctrl is held on the PC for the pinch
    swipe: null, // three/four fingers: { x, y } travel, then { axis, at, step } once it is a swipe
    pending: { dx: 0, dy: 0, sx: 0, sy: 0 },
    raf: 0,
    rest: { x: 0, y: 0 }, // sub-pixel remainders so slow moves are not lost
  };

  function spread(touches) {
    if (touches.length < 2) return 0;
    return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  }

  function endZoom() {
    if (!g.zooming) return;
    g.zooming = false;
    send("key", { vk: VK.ctrl, action: "up" });
  }

  // Three/four fingers sliding: the first step picks the direction (and the axis for the rest)
  function trackSwipe(dx, dy) {
    const s = g.swipe;
    s.x += dx;
    s.y += dy;
    if (!s.axis) {
      if (Math.hypot(s.x, s.y) < SWIPE_START) return;
      s.axis = Math.abs(s.x) > Math.abs(s.y) ? "x" : "y";
      s.at = s[s.axis];
      s.step = 0;
    } else {
      const d = s[s.axis] - s.at;
      if (Math.abs(d) < SWIPE_STEP) return;
      s.at += Math.sign(d) * SWIPE_STEP;
      s.step++;
      s.dirSign = Math.sign(d);
    }
    const sign = s.step === 0 ? Math.sign(s[s.axis]) : s.dirSign;
    const dir = s.axis === "x" ? (sign < 0 ? "left" : "right") : sign < 0 ? "up" : "down";
    send("gesture", { type: "swipe", fingers: g.fingers, dir, step: s.step });
    buzz(s.step === 0 ? 10 : 5);
  }

  function midpoint(touches) {
    let x = 0;
    let y = 0;
    for (const t of touches) {
      x += t.clientX;
      y += t.clientY;
    }
    return { x: x / touches.length, y: y / touches.length };
  }

  function flushPad() {
    g.raf = 0;
    const p = g.pending;
    if (p.dx || p.dy) {
      const x = p.dx + g.rest.x;
      const y = p.dy + g.rest.y;
      const ix = Math.trunc(x);
      const iy = Math.trunc(y);
      g.rest = { x: x - ix, y: y - iy };
      if (ix || iy) send("move", { dx: ix, dy: iy });
    }
    if (p.sx || p.sy) send("scroll", { dx: Math.round(p.sx), dy: Math.round(p.sy) });
    g.pending = { dx: 0, dy: 0, sx: 0, sy: 0 };
  }

  function queuePad() {
    if (!g.raf) g.raf = requestAnimationFrame(flushPad);
  }

  pad.addEventListener("touchstart", (e) => {
    e.preventDefault();
    if (e.target === $("padScroll")) return;
    const n = e.touches.length;
    if (g.fingers === 0) {
      g.start = Date.now();
      g.moved = 0;
      // Second tap right after a tap, then hold: drag (select text, move windows)
      if (n === 1 && tp.tapDrag && Date.now() - g.lastTapEnd < 280) {
        g.dragging = true;
        send("button", { button: 0, action: "down" });
        buzz(12);
      }
    }
    g.fingers = Math.max(g.fingers, n);
    g.last = midpoint(e.touches);
    if (n === 2 && !g.two) g.two = { spread: spread(e.touches), mode: null, travel: 0 };
    if (g.fingers >= 3) {
      endZoom();
      g.swipe ||= { x: 0, y: 0 };
    }
  }, { passive: false });

  pad.addEventListener("touchmove", (e) => {
    e.preventDefault();
    if (!g.last || e.target === $("padScroll")) return;
    const now = midpoint(e.touches);
    const [dx, dy] = toStage(now.x - g.last.x, now.y - g.last.y);
    g.last = now;
    g.moved += Math.abs(dx) + Math.abs(dy);
    if (g.fingers >= 3) {
      // Three/four fingers never move the pointer or scroll: they are taps and swipes
      if (e.touches.length >= 3) trackSwipe(dx, dy);
    } else if (e.touches.length >= 2) {
      const two = g.two || (g.two = { spread: spread(e.touches), mode: null, travel: 0 });
      const s = spread(e.touches);
      if (!two.mode) {
        // Pinch or slide: whichever the fingers clearly do first
        two.travel += Math.hypot(dx, dy);
        if (tp.zoom && Math.abs(s - two.spread) > 24 && Math.abs(s - two.spread) > two.travel) {
          two.mode = "zoom";
          two.spread = s;
          g.zooming = true;
          send("key", { vk: VK.ctrl, action: "down" });
        } else if (two.travel > 10) two.mode = "scroll";
      }
      if (two.mode === "zoom") {
        // Ctrl + wheel, as a laptop touchpad pinch does: fingers apart = zoom in
        g.pending.sy += (s - two.spread) * 6;
        two.spread = s;
      } else if (two.mode === "scroll" && tp.pan) {
        // Natural scrolling, like the phone itself: fingers up = page moves up. Windows'
        // "Down motion scrolls down" turns it around.
        const k = tp.invertScroll ? -4 : 4;
        g.pending.sy += dy * k;
        g.pending.sx -= dx * k;
      }
    } else {
      // Pointer acceleration: precise when slow, crosses the screen when flicked
      const v = Math.hypot(dx, dy);
      const gain = speed * tp.speed * (1.3 + Math.min(3.2, v / 7));
      g.pending.dx += dx * gain;
      g.pending.dy += dy * gain;
    }
    queuePad();
  }, { passive: false });

  pad.addEventListener("touchend", (e) => {
    e.preventDefault();
    if (e.touches.length) {
      g.last = midpoint(e.touches);
      return;
    }
    flushPad();
    endZoom();
    askTilt();
    const tap = Date.now() - g.start < 260 && g.moved < 12;
    if (g.dragging) {
      send("button", { button: 0, action: "up" });
      // Double tap without moving: the first tap clicked, this completes a double click
      g.dragging = false;
      g.lastTapEnd = 0;
    } else if (g.fingers >= 3) {
      // Lets go of Alt after Alt+Tab; a short still touch is a three/four-finger tap
      if (g.swipe?.axis) send("gesture", { type: "end" });
      else if (Date.now() - g.start < 350 && g.moved < 30) {
        send("gesture", { type: "tap", fingers: g.fingers });
        buzz(6);
      }
      g.lastTapEnd = 0;
    } else if (tap && (g.fingers === 2 ? tp.twoFingerTap : tp.taps)) {
      const button = g.fingers === 2 ? 2 : 0;
      send("button", { button, action: "click" });
      buzz(6);
      g.lastTapEnd = button === 0 ? Date.now() : 0;
    }
    resetGesture();
  }, { passive: false });

  function resetGesture() {
    g.fingers = 0;
    g.last = null;
    g.two = null;
    g.swipe = null;
  }

  pad.addEventListener("touchcancel", () => {
    if (g.dragging) send("button", { button: 0, action: "up" });
    if (g.swipe?.axis) send("gesture", { type: "end" });
    endZoom();
    g.dragging = false;
    resetGesture();
  });

  // Edge strip: one finger scrolls
  let stripAt = null;
  const strip = $("padScroll");
  strip.addEventListener("touchstart", (e) => {
    e.preventDefault();
    stripAt = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  }, { passive: false });
  strip.addEventListener("touchmove", (e) => {
    e.preventDefault();
    const t = e.touches[0];
    const [, dy] = toStage(t.clientX - stripAt.x, t.clientY - stripAt.y);
    g.pending.sy += dy * 5;
    stripAt = { x: t.clientX, y: t.clientY };
    queuePad();
  }, { passive: false });

  // Mouse, for trying the remote from a desktop browser
  let mouseLast = null;
  pad.addEventListener("mousedown", (e) => (mouseLast = { x: e.clientX, y: e.clientY, t: Date.now(), moved: 0 }));
  window.addEventListener("mouseup", () => {
    if (mouseLast && Date.now() - mouseLast.t < 250 && mouseLast.moved < 6) send("button", { button: 0, action: "click" });
    mouseLast = null;
  });
  pad.addEventListener("mousemove", (e) => {
    if (!mouseLast) return;
    const [dx, dy] = toStage(e.clientX - mouseLast.x, e.clientY - mouseLast.y);
    mouseLast.x = e.clientX;
    mouseLast.y = e.clientY;
    mouseLast.moved += Math.abs(dx) + Math.abs(dy);
    g.pending.dx += dx * speed * 2;
    g.pending.dy += dy * speed * 2;
    queuePad();
  });
  pad.addEventListener("wheel", (e) => {
    e.preventDefault();
    g.pending.sy -= e.deltaY;
    g.pending.sx += e.deltaX;
    queuePad();
  }, { passive: false });

  // Physical-style buttons: press and hold works, so another finger can drag on the pad
  for (const b of document.querySelectorAll(".pad-btn")) {
    const button = Number(b.dataset.button);
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      b.classList.add("down");
      send("button", { button, action: "down" });
      buzz(6);
    });
    const up = () => {
      if (!b.classList.contains("down")) return;
      b.classList.remove("down");
      send("button", { button, action: "up" });
    };
    b.addEventListener("pointerup", up);
    b.addEventListener("pointercancel", up);
    b.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  function renderSpeed() {
    for (const b of $("padSpeed").children) b.setAttribute("aria-pressed", String(Number(b.dataset.value) === speed));
  }
  for (const b of $("padSpeed").children) {
    b.addEventListener("pointerdown", (e) => e.preventDefault()); // keep the soft keyboard open
    b.addEventListener("click", () => {
      speed = Number(b.dataset.value);
      store.set("hs.padSpeed", String(speed));
      renderSpeed();
    });
  }
  renderSpeed();

  // ================================================================ touchpad: turning with the phone

  // With rotation lock on, the page stays upright while the phone is held sideways. The stage is
  // then turned to face the user and finger travel is turned back, so right on the pad is always
  // right on the PC. When the screen rotates by itself the two agree and the stage stays put.
  const pane = $("padPane");
  const stage = $("padStage");
  let follow = store.get("hs.padRotate", "1") === "1";
  let turn = 0; // degrees the stage is turned clockwise on screen: 0, 90, 180 or 270
  let held = null; // how the phone is held, same convention as screen.orientation.angle
  let turnTimer = null;
  let askedTilt = false;

  function screenAngle() {
    const a = screen.orientation?.angle ?? window.orientation ?? 0;
    return ((a % 360) + 360) % 360;
  }

  // Travel on screen -> travel along the stage's own axes
  function toStage(dx, dy) {
    if (turn === 90) return [dy, -dx];
    if (turn === 180) return [-dx, -dy];
    if (turn === 270) return [-dy, dx];
    return [dx, dy];
  }

  function layoutStage() {
    const side = turn % 180 !== 0;
    stage.style.width = side ? `${pane.clientHeight}px` : "";
    stage.style.height = side ? `${pane.clientWidth}px` : "";
    stage.style.setProperty("--turn", `${turn}deg`);
  }
  new ResizeObserver(layoutStage).observe(pane);

  function updateTurn() {
    const want = follow && held != null ? (held - screenAngle() + 360) % 360 : 0;
    clearTimeout(turnTimer);
    if (want === turn) return;
    // Give the screen time to rotate by itself first; if it does, the stage never turns
    turnTimer = setTimeout(() => {
      turn = want;
      onRotate();
      layoutStage();
      buzz(10);
    }, want === 0 ? 0 : 800);
  }

  // deg: how far the phone is turned counterclockwise from upright; upright: 0 (flat) to 1 (standing)
  function setHeld(deg, upright = 1) {
    // Lying flat says nothing about which way the user is facing: keep the last answer
    if (upright < 0.35) return;
    deg = ((deg % 360) + 360) % 360;
    const q = (Math.round(deg / 90) % 4) * 90;
    // Only switch well inside the new quarter, so holding it near 45° does not flip back and forth
    const off = Math.abs(((deg - q + 540) % 360) - 180);
    if (q === held || off > 30) return;
    held = q;
    updateTurn();
  }

  function onTilt(e) {
    if (e.beta == null || e.gamma == null) return;
    const b = (e.beta * Math.PI) / 180;
    const c = (e.gamma * Math.PI) / 180;
    // "Up" in the phone's own axes: x towards the right edge of the screen, y towards its top
    const ux = -Math.cos(b) * Math.sin(c);
    const uy = Math.sin(b);
    setHeld((Math.atan2(ux, uy) * 180) / Math.PI, Math.hypot(ux, uy));
  }

  // Android app: the WebView page is plain http, where Chrome gives no orientation events, so the
  // app reads the sensor itself. It reports degrees clockwise (Android's convention).
  window.hsPhoneTurn = (deg) => setHeld(360 - deg);

  function startTilt() {
    if (window.HandshakeAndroid?.setPhoneTurn) window.HandshakeAndroid.setPhoneTurn(true);
    else window.addEventListener("deviceorientation", onTilt);
  }

  function stopTilt() {
    if (window.HandshakeAndroid?.setPhoneTurn) window.HandshakeAndroid.setPhoneTurn(false);
    else window.removeEventListener("deviceorientation", onTilt);
  }

  // Safari on iPhone only gives orientation after asking, and only from a tap (and only over https)
  function askTilt() {
    if (askedTilt || !follow || typeof window.DeviceOrientationEvent?.requestPermission !== "function") return;
    askedTilt = true;
    DeviceOrientationEvent.requestPermission().catch(() => {});
  }

  function renderFollow() {
    $("padRotate").setAttribute("aria-pressed", String(follow));
  }
  $("padRotate").addEventListener("pointerdown", (e) => e.preventDefault()); // keep the soft keyboard open
  $("padRotate").addEventListener("click", () => {
    follow = !follow;
    store.set("hs.padRotate", follow ? "1" : "0");
    renderFollow();
    askTilt();
    updateTurn();
    toast(follow ? "Touchpad xoay theo điện thoại" : "Touchpad đứng yên");
  });
  renderFollow();

  // ================================================================ keyboard (drawer in the touchpad)

  const kb = $("kbInput");
  const mods = new Map(); // vk -> "once" | "lock"
  let prevChars = [];
  let composing = false;
  let kbOpen = store.get("hs.padKb", "0") === "1";

  function setKeyboard(open, focus = open) {
    kbOpen = open;
    store.set("hs.padKb", open ? "1" : "0");
    $("padKb").hidden = !open;
    $("padLayout").classList.toggle("kb-open", open);
    $("kbToggle").setAttribute("aria-pressed", String(open));
    // Locked modifiers would stay held on the PC with nothing on screen to let go of them
    if (!open) releaseLocks();
    if (focus) kb.focus();
    else kb.blur();
  }
  $("kbToggle").addEventListener("click", () => setKeyboard(!kbOpen));

  function renderMods() {
    for (const b of $("kbMods").children) {
      const m = mods.get(Number(b.dataset.vk));
      b.setAttribute("aria-pressed", String(!!m));
      b.classList.toggle("locked", m === "lock");
    }
  }

  // One-shot modifiers apply to the next key; locked ones are held down on the PC
  function press(vk) {
    const once = [...mods].filter(([, m]) => m === "once").map(([v]) => v);
    send("key", { vk, mods: once });
    if (once.length) {
      for (const v of once) mods.delete(v);
      renderMods();
    }
    buzz(5);
  }

  function releaseLocks() {
    for (const [vk, m] of mods) if (m === "lock") send("key", { vk, action: "up" });
    mods.clear();
    renderMods();
  }

  setKeyboard(kbOpen, false);

  for (const b of $("kbMods").children) {
    const vk = Number(b.dataset.vk);
    let timer = null;
    let longPressed = false;
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault(); // keep the soft keyboard open
      longPressed = false;
      timer = setTimeout(() => {
        // Long press: lock (e.g. hold Alt, then tap Tab several times)
        longPressed = true;
        if (mods.get(vk) !== "lock") {
          mods.set(vk, "lock");
          send("key", { vk, action: "down" });
          buzz(20);
          renderMods();
        }
      }, 450);
    });
    b.addEventListener("pointerup", () => {
      clearTimeout(timer);
      if (longPressed) return;
      const m = mods.get(vk);
      if (m === "lock") send("key", { vk, action: "up" });
      if (m) mods.delete(vk);
      else mods.set(vk, "once");
      buzz(5);
      renderMods();
    });
    b.addEventListener("pointercancel", () => clearTimeout(timer));
    b.addEventListener("contextmenu", (e) => e.preventDefault());
  }

  for (const b of $("kbKeys").children) {
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => press(Number(b.dataset.vk)));
  }

  for (let i = 1; i <= 12; i++) {
    const b = document.createElement("button");
    b.className = "key";
    b.textContent = `F${i}`;
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => press(111 + i));
    $("kbFkeys").append(b);
  }

  const SHORTCUTS = [
    ["Sao chép", "Ctrl C", letter("c"), [VK.ctrl]],
    ["Dán", "Ctrl V", letter("v"), [VK.ctrl]],
    ["Cắt", "Ctrl X", letter("x"), [VK.ctrl]],
    ["Hoàn tác", "Ctrl Z", letter("z"), [VK.ctrl]],
    ["Làm lại", "Ctrl Y", letter("y"), [VK.ctrl]],
    ["Chọn hết", "Ctrl A", letter("a"), [VK.ctrl]],
    ["Lưu", "Ctrl S", letter("s"), [VK.ctrl]],
    ["Tìm", "Ctrl F", letter("f"), [VK.ctrl]],
    ["Đổi cửa sổ", "Alt Tab", VK.tab, [VK.alt]],
    ["Đóng cửa sổ", "Alt F4", VK.f4, [VK.alt]],
    ["Ra desktop", "Win D", letter("d"), [VK.win]],
    ["Chụp vùng", "Win ⇧ S", letter("s"), [VK.win, VK.shift]],
    ["Tab mới", "Ctrl T", letter("t"), [VK.ctrl]],
    ["Đóng tab", "Ctrl W", letter("w"), [VK.ctrl]],
    ["Task Manager", "Ctrl ⇧ Esc", VK.esc, [VK.ctrl, VK.shift]],
    ["Emoji", "Win .", 0xbe, [VK.win]],
  ];
  for (const [label, keys, vk, m] of SHORTCUTS) {
    const b = document.createElement("button");
    b.className = "shortcut";
    b.innerHTML = `<span class="serif"></span><span class="faint mono"></span>`;
    b.children[0].textContent = label;
    b.children[1].textContent = keys;
    b.addEventListener("pointerdown", (e) => e.preventDefault());
    b.addEventListener("click", () => {
      send("key", { vk, mods: m });
      buzz(8);
    });
    $("kbShortcuts").append(b);
  }

  // Typed text: diff the textarea against what was already sent, then send backspaces and the
  // new characters. Works with autocorrect, suggestions and Vietnamese input methods, which
  // rewrite whole words instead of producing key events.
  kb.addEventListener("compositionstart", () => (composing = true));
  kb.addEventListener("compositionend", () => {
    composing = false;
    trimBuffer();
  });
  kb.addEventListener("input", () => {
    const chars = Array.from(kb.value);
    let i = 0;
    while (i < prevChars.length && i < chars.length && prevChars[i] === chars[i]) i++;
    const removed = prevChars.length - i;
    const added = chars.slice(i).join("");
    // A shortcut letter while Ctrl/Alt/Win is armed: send the combination, keep the text out
    const armed = [...mods.keys()].some((v) => v !== VK.shift);
    if (armed && !removed && /^[a-z0-9]$/i.test(added)) {
      kb.value = prevChars.join("");
      press(letter(added));
      return;
    }
    for (let n = 0; n < removed; n++) send("key", { vk: VK.back });
    if (added) send("text", { text: added });
    prevChars = chars;
    if (added.includes("\n")) resetBuffer();
    else trimBuffer();
  });

  function resetBuffer() {
    kb.value = "";
    prevChars = [];
  }

  // Keep the buffer short so diffs stay cheap; never while a word is being composed
  function trimBuffer() {
    if (composing || prevChars.length < 400) return;
    resetBuffer();
  }

  const KEYMAP = {
    Escape: 27, Tab: 9, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39,
    Delete: 46, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45,
  };
  kb.addEventListener("keydown", (e) => {
    if (e.isComposing) return;
    let vk = KEYMAP[e.key] || (/^F([1-9]|1[0-2])$/.test(e.key) ? 111 + Number(e.key.slice(1)) : 0);
    // Backspace on an empty box produces no input event; forward it as a key
    if (!vk && e.key === "Backspace" && !kb.value) vk = VK.back;
    // Hardware keyboard shortcuts (Ctrl+C on a tablet keyboard)
    if (!vk && (e.ctrlKey || e.altKey || e.metaKey) && /^[a-z0-9]$/i.test(e.key)) vk = letter(e.key);
    if (!vk) return;
    e.preventDefault();
    const m = [];
    if (e.ctrlKey) m.push(VK.ctrl);
    if (e.altKey) m.push(VK.alt);
    if (e.shiftKey && vk !== VK.back) m.push(VK.shift);
    if (e.metaKey) m.push(VK.win);
    if (m.length) send("key", { vk, mods: m });
    else press(vk);
  });

  // ================================================================ media: knob

  const sys = { volume: null, media: null, monitors: [], mediaAt: 0 };
  let level = store.get("hs.levelTab", "volume");
  let knobValue = 0;
  let knobBusyUntil = 0; // ignore PC echoes right after a local change
  let mediaTicker = null;

  const C = 120;
  const R = 100;
  const SWEEP = 270;
  const polar = (deg, r) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  };
  const arc = (from, to, r) => {
    const [x1, y1] = polar(from, r);
    const [x2, y2] = polar(to, r);
    return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 ${to - from > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  };

  // Haptic detents, like a stepped hardware knob: a light tick every DETENT %, a firmer one
  // every MAJOR %, and an end stop at 0 and 100. Ticks are rate-limited so a fast spin
  // does not turn into one continuous buzz.
  const DETENT = 2;
  const MAJOR = 10;
  let lastDetent = 0;

  // Safari on iPhone has no vibrate(); toggling a native switch plays the system haptic (iOS 18+)
  const iosHaptic = (() => {
    if (!/iPhone|iPad/.test(navigator.userAgent) || navigator.vibrate) return null;
    const label = document.createElement("label");
    label.className = "haptic-switch";
    label.setAttribute("aria-hidden", "true");
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("switch", "");
    input.tabIndex = -1;
    label.append(input);
    document.body.append(label);
    return label;
  })();

  function detent(kind) {
    const now = performance.now();
    if (kind === "tick" && now - lastDetent < 28) return;
    lastDetent = now;
    if (window.HandshakeAndroid?.haptic) window.HandshakeAndroid.haptic(kind);
    else if (navigator.vibrate) navigator.vibrate(kind === "stop" ? 18 : kind === "major" ? 9 : 4);
    else iosHaptic?.click();
  }

  function detentsBetween(from, to) {
    if (from === to) return;
    if (to === 0 || to === 100) return detent("stop");
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    if (Math.floor(hi / DETENT) === Math.floor(lo / DETENT)) return;
    detent(Math.floor(hi / MAJOR) !== Math.floor(lo / MAJOR) ? "major" : "tick");
  }

  (function drawTicks() {
    const ticks = $("knobTicks");
    let html = "";
    // One mark per haptic detent; the firmer detents get the long marks
    const n = 100 / DETENT;
    for (let i = 0; i <= n; i++) {
      const deg = -SWEEP / 2 + (SWEEP * i) / n;
      const long = (i * DETENT) % MAJOR === 0;
      const [x1, y1] = polar(deg, 108);
      const [x2, y2] = polar(deg, long ? 119 : 113);
      html += `<path d="M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}" class="knob-tick${long ? " long" : ""}"/>`;
    }
    ticks.innerHTML = html;
    $("knobTrack").setAttribute("d", arc(-SWEEP / 2, SWEEP / 2, R));
  })();

  // Two small tabs under now playing: the volume knob, or the brightness sliders
  function selectLevel(name) {
    level = name === "brightness" ? name : "volume";
    store.set("hs.levelTab", level);
    for (const b of $("levelTabs").children) b.setAttribute("aria-pressed", String(b.dataset.level === level));
    for (const p of document.querySelectorAll(".level-pane")) p.hidden = p.dataset.levelPane !== level;
    if (level === "brightness") for (const s of bright.values()) drawBright(s); // heights are known now
  }
  for (const b of $("levelTabs").children) b.addEventListener("click", () => selectLevel(b.dataset.level));

  function drawKnob(value, label, dim) {
    const v = Math.max(0, Math.min(100, value));
    const deg = -SWEEP / 2 + (SWEEP * v) / 100;
    $("knobArc").setAttribute("d", v > 0.5 ? arc(-SWEEP / 2, deg, R) : "");
    $("knobPointer").setAttribute("transform", `rotate(${deg.toFixed(1)} ${C} ${C})`);
    $("knobValue").textContent = Math.round(v);
    $("knobLabel").textContent = label;
    $("knob").classList.toggle("dim", !!dim);
    $("knob").setAttribute("aria-valuenow", String(Math.round(v)));
    $("knob").setAttribute("aria-label", label);
  }

  function renderKnob() {
    const value = sys.volume?.volume ?? null;
    if (Date.now() > knobBusyUntil) knobValue = value ?? 0;
    const muted = !!sys.volume?.muted;
    if (value == null) drawKnob(0, "Không có loa", true);
    else drawKnob(knobValue, muted ? "Đang tắt tiếng" : "Âm lượng", muted);
    $("btnMute").textContent = muted ? "Bật tiếng" : "Tắt tiếng";
    $("btnMute").classList.toggle("mark", muted);
  }

  let sendTimer = null;
  function setKnob(value, immediate) {
    if (sys.volume?.volume == null) return;
    const before = knobValue;
    knobValue = Math.max(0, Math.min(100, value));
    knobBusyUntil = Date.now() + 1500;
    detentsBetween(before, knobValue);
    const muted = sys.volume.muted && knobValue === 0;
    drawKnob(knobValue, muted ? "Đang tắt tiếng" : "Âm lượng", muted);
    const flush = () => {
      sendTimer = null;
      const v = Math.round(knobValue);
      send("volume", { value: v });
      if (sys.volume) Object.assign(sys.volume, { volume: v, muted: v === 0 ? sys.volume.muted : false });
    };
    if (immediate) {
      clearTimeout(sendTimer);
      flush();
    } else if (!sendTimer) sendTimer = setTimeout(flush, 40);
  }

  // Drag around the dial like a real knob: value follows the change in angle, not the touch point
  const knob = $("knob");
  let knobDrag = null;
  function angleOf(e) {
    const r = knob.getBoundingClientRect();
    return (Math.atan2(e.clientY - (r.top + r.height / 2), e.clientX - (r.left + r.width / 2)) * 180) / Math.PI;
  }
  knob.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    knob.setPointerCapture(e.pointerId);
    knobDrag = { angle: angleOf(e) };
    knob.classList.add("turning");
  });
  knob.addEventListener("pointermove", (e) => {
    if (!knobDrag) return;
    const a = angleOf(e);
    let d = a - knobDrag.angle;
    if (d > 180) d -= 360;
    if (d < -180) d += 360;
    knobDrag.angle = a;
    setKnob(knobValue + (d / SWEEP) * 100);
  });
  const endKnob = () => {
    if (!knobDrag) return;
    knobDrag = null;
    knob.classList.remove("turning");
    setKnob(knobValue, true);
  };
  knob.addEventListener("pointerup", endKnob);
  knob.addEventListener("pointercancel", endKnob);
  knob.addEventListener("wheel", (e) => {
    e.preventDefault();
    setKnob(knobValue - Math.sign(e.deltaY) * 2, true);
  }, { passive: false });
  knob.addEventListener("keydown", (e) => {
    const step = { ArrowUp: 2, ArrowRight: 2, ArrowDown: -2, ArrowLeft: -2 }[e.key];
    if (step) {
      e.preventDefault();
      setKnob(knobValue + step, true);
    }
  });
  $("knobMinus").addEventListener("click", () => setKnob(Math.round(knobValue) - 2, true));
  $("knobPlus").addEventListener("click", () => setKnob(Math.round(knobValue) + 2, true));
  $("btnMute").addEventListener("click", () => {
    const muted = !sys.volume?.muted;
    send("mute", { muted });
    if (sys.volume) sys.volume.muted = muted;
    renderKnob();
  });

  // Phone volume buttons (Android app): turn the PC volume instead
  function hardwareKey(name) {
    if (!active) return false;
    const step = name === "volume_up" ? 2 : name === "volume_down" ? -2 : 0;
    if (!step) return false;
    if (!sys.volume) return true;
    const from = Math.round(sys.volume.volume);
    const v = Math.max(0, Math.min(100, from + step));
    Object.assign(sys.volume, { volume: v, muted: false });
    send("volume", { value: v });
    detentsBetween(from, v);
    knobValue = v;
    knobBusyUntil = Date.now() + 1500;
    renderKnob();
    if (!mediaShown() || level !== "volume") toast(`Âm lượng PC: ${v}`);
    return true;
  }

  // ================================================================ media: brightness

  // One slider per monitor, like Control Center: the level follows the finger's travel instead of
  // jumping to where it touched, so grabbing the slider anywhere never flashes the screen.
  const bright = new Map(); // monitor id -> { id, el, value, busyUntil, timer, drag }
  const SUN = `<svg viewBox="0 0 24 24" class="sk bright-sun" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path class="bright-rays" d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5"/></svg>`;

  function monitorName(m) {
    return m.id === "wmi" ? m.label : m.index ? `Màn hình ${m.index}` : m.label;
  }

  function drawBright(s) {
    const v = s.value ?? 0;
    s.el.style.setProperty("--l", (v / 100).toFixed(3));
    s.el.classList.toggle("dim", s.value == null);
    // Ink flips once the white fill passes the middle of the sun / of the number
    const h = s.el.clientHeight || 300;
    s.el.classList.toggle("lit-sun", (v / 100) * h > 37);
    s.el.classList.toggle("lit-top", (v / 100) * h > h - 22);
    s.el.querySelector(".bright-value").textContent = s.value == null ? "–" : `${Math.round(v)}%`;
    s.el.setAttribute("aria-valuenow", String(Math.round(v)));
  }

  function setBright(s, value, immediate) {
    if (s.value == null) return;
    const before = s.value;
    s.value = Math.max(0, Math.min(100, value));
    s.busyUntil = Date.now() + 1500;
    detentsBetween(before, s.value);
    drawBright(s);
    const flush = () => {
      s.timer = null;
      const v = Math.round(s.value);
      send("brightness", { id: s.id, value: v });
      const m = sys.monitors.find((x) => x.id === s.id);
      if (m) m.brightness = v;
    };
    if (immediate) {
      clearTimeout(s.timer);
      flush();
    } else if (!s.timer) s.timer = setTimeout(flush, 60);
  }

  function makeBright(m) {
    const item = document.createElement("div");
    item.className = "bright";
    const el = document.createElement("div");
    el.className = "bright-slider";
    el.tabIndex = 0;
    el.setAttribute("role", "slider");
    el.setAttribute("aria-valuemin", "0");
    el.setAttribute("aria-valuemax", "100");
    el.setAttribute("aria-label", `Độ sáng ${monitorName(m)}`);
    el.innerHTML = `<div class="bright-fill"></div><span class="bright-value"></span>${SUN}`;
    const name = Object.assign(document.createElement("div"), { className: "bright-name", textContent: monitorName(m) });
    if (m.label !== name.textContent) name.title = m.label;
    item.append(el, name);
    const s = { id: m.id, el, item, value: m.brightness, busyUntil: 0, timer: null, drag: null };

    el.addEventListener("pointerdown", (e) => {
      if (s.value == null) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      s.drag = { y: e.clientY };
      el.classList.add("active");
    });
    el.addEventListener("pointermove", (e) => {
      if (!s.drag) return;
      const h = el.getBoundingClientRect().height || 1;
      const d = ((s.drag.y - e.clientY) / h) * 100;
      s.drag.y = e.clientY;
      setBright(s, s.value + d);
    });
    const end = () => {
      if (!s.drag) return;
      s.drag = null;
      el.classList.remove("active");
      setBright(s, s.value, true);
    };
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      setBright(s, s.value - Math.sign(e.deltaY) * 5, true);
    }, { passive: false });
    el.addEventListener("keydown", (e) => {
      const step = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5 }[e.key];
      if (!step) return;
      e.preventDefault();
      setBright(s, s.value + step, true);
    });
    return s;
  }

  // Rebuilt only when the set of monitors changes, so a PC update never interrupts a drag
  function renderBright() {
    const box = $("brightList");
    const ids = sys.monitors.map((m) => m.id).join("|");
    if (box.dataset.ids !== ids) {
      box.dataset.ids = ids;
      box.textContent = "";
      bright.clear();
      for (const m of sys.monitors) {
        const s = makeBright(m);
        bright.set(m.id, s);
        box.append(s.item);
      }
    }
    for (const m of sys.monitors) {
      const s = bright.get(m.id);
      if (s.drag || Date.now() < s.busyUntil) continue;
      s.value = m.brightness ?? null;
      drawBright(s);
    }
    $("brightEmpty").hidden = sys.monitors.length > 0;
  }

  // ================================================================ media: now playing

  const fmt = (s) => {
    s = Math.max(0, Math.floor(s || 0));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  };

  function mediaPosition() {
    const m = sys.media;
    if (!m) return 0;
    const p = m.position + (m.status === "playing" ? (Date.now() - sys.mediaAt) / 1000 : 0);
    return m.duration ? Math.min(p, m.duration) : p;
  }

  let seeking = false;
  function renderProgress() {
    const m = sys.media;
    $("npProgress").hidden = !m || !m.duration;
    if (!m || !m.duration || seeking) return;
    const p = mediaPosition();
    $("npPos").textContent = fmt(p);
    $("npDur").textContent = fmt(m.duration);
    $("npFill").style.width = `${(100 * p) / m.duration}%`;
    $("npSeek").value = String(Math.round((1000 * p) / m.duration));
  }

  function renderMedia() {
    const m = sys.media;
    $("npTitle").textContent = m?.title || "Không có gì đang phát";
    $("npSub").textContent = m ? [m.artist, m.app].filter(Boolean).join(" · ") : "";
    const art = $("npArt");
    art.style.backgroundImage = m?.thumb ? `url("${m.thumb}")` : "";
    art.classList.toggle("empty", !m?.thumb);
    const playing = m?.status === "playing";
    $("npPlayIcon").innerHTML = playing ? `<path d="M8 5v14M16 5v14"/>` : `<path d="M8 5l11 7-11 7z"/>`;
    $("npPlay").setAttribute("aria-label", playing ? "Tạm dừng" : "Phát");
    $("npPrev").disabled = !!m && !m.canPrev;
    $("npNext").disabled = !!m && !m.canNext;
    $("npSeek").disabled = !m?.canSeek;
    renderProgress();
  }

  // No media session (nothing registered with Windows): fall back to the media keys
  function mediaCmd(cmd, arg) {
    if (sys.media) send("media", { cmd, arg });
    else send("key", { vk: { toggle: 0xb3, next: 0xb0, prev: 0xb1 }[cmd] });
    buzz(8);
  }

  $("npPlay").addEventListener("click", () => {
    mediaCmd("toggle");
    if (sys.media) {
      sys.media.position = mediaPosition();
      sys.mediaAt = Date.now();
      sys.media.status = sys.media.status === "playing" ? "paused" : "playing";
      renderMedia();
    }
  });
  $("npPrev").addEventListener("click", () => mediaCmd("prev"));
  $("npNext").addEventListener("click", () => mediaCmd("next"));

  // Swipe the art/title row like Spotify: left = next, right = previous. The row
  // follows the finger, flies out past the threshold and slides back in from the other side.
  const npRow = document.querySelector(".np-row");
  let swipe = null;
  npRow.addEventListener("pointerdown", (e) => {
    if (swipe || (e.pointerType === "mouse" && e.button !== 0)) return;
    swipe = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, dx: 0, locked: false };
  });
  npRow.addEventListener("pointermove", (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x;
    const dy = e.clientY - swipe.y;
    if (!swipe.locked) {
      if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) { swipe = null; return; } // vertical: let it scroll
      if (Math.abs(dx) < 8) return;
      swipe.locked = true;
      npRow.setPointerCapture(e.pointerId);
      npRow.classList.add("dragging");
    }
    // Rubber-band when there is nowhere to go in that direction
    const blocked = dx < 0 ? $("npNext").disabled : $("npPrev").disabled;
    swipe.dx = blocked ? dx / 4 : dx;
    npRow.style.transform = `translateX(${swipe.dx}px)`;
    npRow.style.opacity = String(1 - Math.min(Math.abs(swipe.dx) / npRow.offsetWidth, 1) * 0.6);
  });
  const endSwipe = (e) => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const s = swipe;
    swipe = null;
    if (!s.locked) return;
    npRow.classList.remove("dragging");
    const dir = s.dx < 0 ? "next" : "prev";
    const w = npRow.offsetWidth;
    const fast = Math.abs(s.dx) / Math.max(e.timeStamp - s.t, 1) > 0.5; // px/ms flick
    const go = e.type === "pointerup" && !$(dir === "next" ? "npNext" : "npPrev").disabled &&
      (Math.abs(s.dx) > w * 0.3 || (fast && Math.abs(s.dx) > 30));
    if (!go) {
      npRow.style.transform = "";
      npRow.style.opacity = "";
      return;
    }
    mediaCmd(dir);
    const out = dir === "next" ? -w : w;
    npRow.style.transform = `translateX(${out}px)`;
    npRow.style.opacity = "0";
    setTimeout(() => {
      npRow.classList.add("dragging"); // jump to the far side without animating
      npRow.style.transform = `translateX(${-out}px)`;
      void npRow.offsetWidth;
      npRow.classList.remove("dragging");
      npRow.style.transform = "";
      npRow.style.opacity = "";
    }, 180);
  };
  npRow.addEventListener("pointerup", endSwipe);
  npRow.addEventListener("pointercancel", endSwipe);
  // Seek slider: the same detents as the knob, in % of the track
  let seekFrom = null;
  $("npSeek").addEventListener("pointerdown", () => {
    seekFrom = Number($("npSeek").value) / 10;
  });
  $("npSeek").addEventListener("input", () => {
    seeking = true;
    const pct = Number($("npSeek").value) / 10;
    if (seekFrom != null) detentsBetween(seekFrom, pct);
    seekFrom = pct;
    const m = sys.media;
    if (!m?.duration) return;
    const p = (Number($("npSeek").value) / 1000) * m.duration;
    $("npPos").textContent = fmt(p);
    $("npFill").style.width = `${Number($("npSeek").value) / 10}%`;
  });
  $("npSeek").addEventListener("change", () => {
    seeking = false;
    seekFrom = null;
    const m = sys.media;
    if (!m?.duration) return;
    const p = (Number($("npSeek").value) / 1000) * m.duration;
    send("media", { cmd: "seek", arg: p });
    m.position = p;
    sys.mediaAt = Date.now();
    renderProgress();
  });

  // ================================================================ media: Spotify popup

  // Hold the Spotify icon (the ring fills) to open a sheet that grows out of it. Every action
  // goes to the PC, which plays on the Spotify app there and starts it first when needed.
  const HOLD_MS = 450;
  const sp = { status: null, playlists: null, loadingLists: false, busy: false, req: 0, pending: new Map() };
  const fold = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/gi, "d").toLowerCase().trim();
  const launch = $("spLaunch");
  const sheet = $("spSheet");
  const panel = sheet.querySelector(".sp-panel");

  function spRequest(op, extra = {}) {
    const req = ++sp.req;
    send("spotify", { op, req, ...extra });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sp.pending.delete(req);
        reject(new Error("PC không trả lời"));
      }, 45000);
      sp.pending.set(req, { resolve, reject, timer });
    });
  }

  function onSpotify(msg) {
    if (msg.status) setSpStatus(msg.status);
    const p = sp.pending.get(msg.req);
    if (msg.progress) {
      if (p) spSay(msg.progress, "busy");
      return;
    }
    if (!p) {
      if (msg.ok === false && msg.error) spSay(msg.error, "bad");
      return;
    }
    sp.pending.delete(msg.req);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg.result);
    else p.reject(new Error(msg.error || "Lỗi Spotify"));
  }

  function spSay(text, kind = "") {
    $("spStatus").textContent = text || "";
    $("spStatus").className = "sp-status " + kind;
  }

  function setSpStatus(st) {
    const was = sp.status;
    sp.status = st;
    if (was?.loggingIn && !st.loggingIn) spSay(st.connected ? "Đã kết nối Spotify" : "Chưa đăng nhập xong", st.connected ? "ok" : "bad");
    renderSp();
  }

  function renderSp() {
    const st = sp.status;
    const connected = !!st?.connected;
    $("spSetup").hidden = connected;
    $("spMain").hidden = !connected;
    $("spUser").textContent = !st
      ? "Đang hỏi PC…"
      : connected
        ? `${st.user || "Đã kết nối"} · phát trên PC${st.premium === false ? " · cần Premium" : ""}`
        : "Chưa kết nối";
    if (st?.redirectUri) $("spRedirect").textContent = st.redirectUri;
    if (st?.clientId && !$("spClientId").value) $("spClientId").value = st.clientId;
    $("spLoginBtn").textContent = st?.loggingIn ? "Mở lại" : "Kết nối";
    if (st?.loggingIn) spSay("Đăng nhập Spotify trong trình duyệt trên PC…", "busy");
    if (connected && !sp.playlists && !sheet.hidden) loadPlaylists();
  }

  // ---- hold to open

  launch.style.setProperty("--hold", `${HOLD_MS}ms`);
  let hold = null;
  launch.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    launch.setPointerCapture(e.pointerId);
    launch.classList.remove("fired", "nudge");
    void launch.offsetWidth; // restart the ring transition
    launch.classList.add("holding");
    buzz(6);
    hold = setTimeout(() => {
      hold = null;
      launch.classList.remove("holding");
      launch.classList.add("fired");
      detent("major");
      openSheet();
    }, HOLD_MS);
  });
  const endHold = () => {
    if (!hold) return;
    clearTimeout(hold);
    hold = null;
    launch.classList.remove("holding");
    launch.classList.add("nudge");
    toast("Giữ icon Spotify để mở");
  };
  launch.addEventListener("pointerup", endHold);
  launch.addEventListener("pointercancel", endHold);
  launch.addEventListener("contextmenu", (e) => e.preventDefault());
  launch.addEventListener("animationend", () => launch.classList.remove("fired", "nudge"));
  launch.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    openSheet();
  });

  // The sheet's clip circle is centred on the icon, its open radius reaches the panel's farthest corner
  function aimReveal() {
    const pr = panel.getBoundingClientRect();
    const lr = launch.getBoundingClientRect();
    const ox = lr.left + lr.width / 2 - pr.left;
    const oy = lr.top + lr.height / 2 - pr.top;
    const or = Math.hypot(Math.max(ox, pr.width - ox), Math.max(oy, pr.height - oy));
    panel.style.setProperty("--ox", `${Math.round(ox)}px`);
    panel.style.setProperty("--oy", `${Math.round(oy)}px`);
    panel.style.setProperty("--or", `${Math.ceil(or) + 4}px`);
  }

  function openSheet() {
    sheet.hidden = false;
    sheet.classList.remove("closing", "settled");
    if (!sp.busy && !sp.status?.loggingIn) spSay("");
    renderSp();
    aimReveal();
    void panel.offsetWidth; // commit the closed state so the reveal transitions
    sheet.classList.add("open");
    // transitionend never comes with reduced motion
    setTimeout(() => sheet.classList.contains("open") && sheet.classList.add("settled"), 600);
    spRequest("status").catch(() => {});
  }

  // Once revealed the clip is dropped, so the panel can grow (playlists arriving) without being cut
  panel.addEventListener("transitionend", (e) => {
    if (e.target === panel && e.propertyName === "clip-path" && sheet.classList.contains("open")) sheet.classList.add("settled");
  });

  function closeSheet() {
    if (sheet.hidden || !sheet.classList.contains("open")) return;
    aimReveal();
    sheet.classList.remove("settled");
    void panel.offsetWidth;
    sheet.classList.add("closing");
    sheet.classList.remove("open");
    if (sheet.contains(document.activeElement)) document.activeElement.blur();
    setTimeout(() => {
      if (!sheet.classList.contains("open")) sheet.hidden = true;
    }, 340);
  }

  $("spBackdrop").addEventListener("click", closeSheet);
  $("spClose").addEventListener("click", closeSheet);
  sheet.addEventListener("keydown", (e) => e.key === "Escape" && closeSheet());

  // ---- setup

  $("spLoginForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const clientId = $("spClientId").value.trim();
    if (!clientId) return $("spClientId").focus();
    $("spClientId").blur();
    spRequest("login", { clientId }).catch((err) => spSay(err.message, "bad"));
  });
  $("spRedirect").addEventListener("click", () => {
    navigator.clipboard?.writeText($("spRedirect").textContent).then(() => toast("Đã copy Redirect URI"), () => {});
  });
  $("spLogout").addEventListener("click", () => {
    spRequest("logout").then(() => {
      sp.playlists = null;
      $("spList").textContent = "";
      spSay("Đã ngắt kết nối Spotify");
    });
  });

  // ---- actions

  async function spPlay(op, extra, label) {
    if (sp.busy) return;
    sp.busy = true;
    for (const b of $("spMain").querySelectorAll("button")) b.disabled = true;
    spSay(label, "busy");
    try {
      const r = await spRequest(op, extra);
      spSay(`▶ ${r.title}${r.sub ? " — " + r.sub : ""}`, "ok");
      detent("major");
      setTimeout(closeSheet, 900);
    } catch (err) {
      spSay(err.message, "bad");
      detent("stop");
    } finally {
      sp.busy = false;
      for (const b of $("spMain").querySelectorAll("button")) b.disabled = false;
    }
  }

  $("spTrackForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("spTrack").value.trim();
    if (!q) return $("spTrack").focus();
    $("spTrack").blur();
    spPlay("track", { query: q }, `Đang tìm "${q}"…`);
  });
  $("spPlaylistForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("spPlaylist").value.trim();
    if (!q) return $("spPlaylist").focus();
    $("spPlaylist").blur();
    spPlay("playlist", { query: q }, `Đang tìm playlist "${q}"…`);
  });
  $("spPlaylist").addEventListener("input", renderPlaylists);
  $("spRandom").addEventListener("click", () => spPlay("random", {}, "Đang chọn bài ngẫu nhiên…"));

  async function loadPlaylists() {
    if (sp.loadingLists) return;
    sp.loadingLists = true;
    if (!sp.playlists) $("spList").innerHTML = `<div class="sp-empty">Đang tải playlist…</div>`;
    try {
      sp.playlists = await spRequest("playlists");
    } catch (err) {
      if (!sp.playlists) $("spList").innerHTML = "";
      if (!sp.playlists) $("spList").append(Object.assign(document.createElement("div"), { className: "sp-empty", textContent: err.message }));
    } finally {
      sp.loadingLists = false;
    }
    renderPlaylists();
  }

  function renderPlaylists() {
    const box = $("spList");
    if (!sp.playlists) return;
    const q = fold($("spPlaylist").value);
    const list = q ? sp.playlists.filter((p) => fold(p.name).includes(q)) : sp.playlists;
    box.textContent = "";
    if (!list.length) {
      const text = q ? "Không có trong playlist của bạn, bấm ▶ để tìm trên Spotify" : "Bạn chưa có playlist nào";
      box.append(Object.assign(document.createElement("div"), { className: "sp-empty", textContent: text }));
      return;
    }
    for (const p of list.slice(0, 100)) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "sp-item";
      b.setAttribute("role", "listitem");
      b.disabled = sp.busy;
      const art = p.image ? Object.assign(document.createElement("img"), { src: p.image, alt: "" }) : Object.assign(document.createElement("div"), { className: "sp-noart" });
      const text = document.createElement("div");
      text.className = "grow";
      const meta = [p.count != null ? `${p.count} bài` : "", p.owner].filter(Boolean).join(" · ");
      text.append(Object.assign(document.createElement("b"), { textContent: p.name }), Object.assign(document.createElement("span"), { textContent: meta }));
      b.append(art, text);
      b.addEventListener("click", () => spPlay("playlist", { uri: p.uri }, `Đang mở "${p.name}"…`));
      box.append(b);
    }
  }

  // Turning the phone mid-gesture: let go of anything held so the PC is not left mid-drag
  function onRotate() {
    if (g.dragging) send("button", { button: 0, action: "up" });
    if (g.swipe?.axis) send("gesture", { type: "end" });
    endZoom();
    g.dragging = false;
    resetGesture();
    if (knobDrag) endKnob();
  }
  function onScreenRotate() {
    onRotate();
    updateTurn();
  }
  if (screen.orientation) screen.orientation.addEventListener("change", onScreenRotate);
  else window.addEventListener("orientationchange", onScreenRotate);

  // ================================================================ deck

  // Buttons and the grid are set up on the PC: columns × rows (phone upright) and the button in
  // each cell, null for an empty one. The phone only knows labels/icons/colours and presses by id.
  const deck = { layout: { cols: 2, rows: 4, slots: [] }, live: { mic: null, obs: {} } };

  function deckOn(b) {
    if (b.type === "mic") return !!deck.live.mic?.muted;
    const o = deck.live.obs || {};
    if (b.type !== "obs" || o.status !== "connected") return false;
    if (b.obs === "scene") return o.scene === b.scene;
    return b.obs === "record" ? !!o.recording : !!o.streaming;
  }

  function renderDeck() {
    const pad = $("deckPad");
    const { cols, rows, slots } = deck.layout;
    pad.textContent = "";
    // Turned sideways the grid lies down (more columns than rows), same order
    pad.style.setProperty("--cols", cols);
    pad.style.setProperty("--rows", rows);
    pad.style.setProperty("--wide-cols", Math.max(cols, rows));
    pad.style.setProperty("--wide-rows", Math.min(cols, rows));
    const any = slots.some(Boolean);
    pad.hidden = !any;
    $("deckEmpty").hidden = any;
    for (const b of slots) {
      if (!b) {
        const gap = document.createElement("div");
        gap.className = "deck-gap";
        pad.append(gap);
        continue;
      }
      const t = document.createElement("button");
      t.type = "button";
      t.className = "deck-tile" + (deckOn(b) ? " on" : "");
      t.dataset.color = b.color || "default";
      t.dataset.id = b.id;
      const icon = document.createElement("span");
      icon.className = "deck-icon";
      DeckIcons.fill(icon, b.icon);
      const label = document.createElement("span");
      label.className = "deck-label";
      label.textContent = b.type === "mic" && deckOn(b) ? "Mic đang tắt" : b.label;
      t.append(icon, label);
      t.addEventListener("click", () => {
        send("deck", { id: b.id });
        buzz(10);
      });
      pad.append(t);
    }
  }

  // The PC answers every press: flash the tile, and say what happened when it is worth reading
  function onDeckResult(msg) {
    const t = $("deckPad").querySelector(`[data-id="${CSS.escape(String(msg.id))}"]`);
    if (t) {
      t.classList.remove("done", "failed");
      void t.offsetWidth;
      t.classList.add(msg.ok ? "done" : "failed");
    }
    if (!msg.ok) buzz(30);
    if (msg.message && !(msg.ok && /mic$/.test(msg.message))) toast(msg.ok ? msg.message : `Lỗi: ${msg.message}`);
  }

  // ================================================================ PC -> phone

  function onState(msg) {
    if ("deckLayout" in msg) deck.layout = msg.deckLayout || { cols: 2, rows: 4, slots: [] };
    if ("deckLive" in msg) deck.live = msg.deckLive || { mic: null, obs: {} };
    if ("deckLayout" in msg || "deckLive" in msg) renderDeck();
    if (msg.spotify) setSpStatus(msg.spotify);
    if ("dex" in msg) phoneDex.onStatus(msg.dex);
    if ("touchpad" in msg) tp = { ...TP_DEFAULT, ...(msg.touchpad || {}) };
    if ("volume" in msg) sys.volume = msg.volume;
    if ("media" in msg) {
      const m = msg.media;
      if (m && !m.thumb && sys.media?.thumbKey === m.thumbKey) m.thumb = sys.media.thumb;
      sys.media = m;
      sys.mediaAt = Date.now();
      renderMedia();
    }
    if ("monitors" in msg) sys.monitors = msg.monitors || [];
    if ("volume" in msg) renderKnob();
    if ("monitors" in msg) renderBright();
  }

  selectLevel(level);
  renderKnob();
  renderBright();
  renderMedia();
  renderDeck();

  return {
    open, close, onState, onSpotify, onDeckResult, onConnection, hardwareKey,
    currentTab: () => tab,
    typing: () => tab === "touchpad" && kbOpen,
  };
})();

// Called by the Android app when a volume button is pressed while the remote is open
window.hsHardwareKey = (name) => remote.hardwareKey(name);
