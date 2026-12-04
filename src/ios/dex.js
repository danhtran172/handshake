// Butz on the phone: hold the mic button in the remote header, talk, let go. The microphone is
// recorded at 16 kHz mono and streamed to the PC as binary frames between
// { kind: "dex", op: "start" } and { op: "end" }; the PC answers with { t: "remote.dex" } stages
// (heard -> done) and the phone reads the answer out loud. With the keyboard open Butz types instead.
// The PC hands it all to the Butz app (src/main/butz-link.js), which shows nothing on the PC.
//
// Where the microphone comes from:
//   - Android app: native recording (window.HandshakeAndroid.startMic), PCM comes back through
//     window.hsMicData, because a WebView page served over http may not use getUserMedia.
//   - Browsers: getUserMedia, which needs a secure context, i.e. the HTTPS address of the PC
//     (state.pc.secureUrl). Over plain http Butz explains how to open that one.
// Loaded after remote.js and before ios.js; uses their globals (client, toast, state) at call time.

const phoneDex = (() => {
  const $ = (id) => document.getElementById(id);
  const RATE = 16000;
  const android = window.HandshakeAndroid;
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

  let status = { state: "stopped" };
  let rec = null; // { mode, stop(), started }
  let hideTimer = null;
  let speak = store.get("hs.dexSpeak", "1") === "1";
  let req = 0;

  const btn = $("dexBtn");
  const bubble = $("dexBubble");

  // ================================================================ bubble

  function show(kind, main, sub = "") {
    clearTimeout(hideTimer);
    bubble.hidden = false;
    bubble.dataset.kind = kind; // listening | thinking | done | failed | info
    $("dexMain").textContent = main;
    $("dexSub").textContent = sub;
    $("dexSub").hidden = !sub;
    $("dexHelp").hidden = true;
  }

  function hideLater(ms = 4500) {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => (bubble.hidden = true), ms);
  }

  function level(v) {
    bubble.style.setProperty("--dex-level", Math.min(1, v * 6).toFixed(3));
  }

  bubble.addEventListener("click", (e) => {
    if (e.target.closest("a, button")) return;
    bubble.hidden = true;
  });
  $("dexSpeak").addEventListener("click", () => {
    speak = !speak;
    store.set("hs.dexSpeak", speak ? "1" : "0");
    renderSpeak();
    if (!speak) hush();
  });
  function renderSpeak() {
    $("dexSpeak").setAttribute("aria-pressed", String(speak));
    $("dexSpeak").textContent = speak ? "🔊 Đọc câu trả lời" : "🔇 Không đọc";
  }

  // Android's WebView has no speechSynthesis (the global is not even defined): the app speaks natively
  const tts = window.speechSynthesis || null;

  // lang: "vi" or "en", the language Butz answered in
  function say(text, lang = "vi") {
    if (!speak || !text) return;
    // Older Android apps only have speak(text), which always uses the Vietnamese voice
    if (android?.speakIn) return android.speakIn(text, lang);
    if (android?.speak) return android.speak(text);
    if (!tts) return;
    tts.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = lang === "en" ? "en-US" : "vi-VN";
    const voice = tts.getVoices().find((v) => (lang === "en" ? /^en/i : /^vi/i).test(v.lang));
    if (voice) u.voice = voice;
    u.rate = 1.05;
    tts.speak(u);
  }

  function hush() {
    if (android?.stopSpeaking) android.stopSpeaking();
    else tts?.cancel();
  }

  // ================================================================ recording

  // Float32 at the device rate -> Int16 at 16 kHz (linear interpolation; speech has nothing above 8 kHz worth keeping)
  function resample(input, fromRate, carry) {
    const ratio = fromRate / RATE;
    const out = new Int16Array(Math.floor((input.length - carry.pos) / ratio));
    let pos = carry.pos;
    let sum = 0;
    for (let i = 0; i < out.length; i++, pos += ratio) {
      const j = Math.floor(pos);
      const a = input[j];
      const b = input[j + 1] ?? a;
      const s = a + (b - a) * (pos - j);
      sum += s * s;
      out[i] = Math.max(-1, Math.min(1, s)) * 32767;
    }
    carry.pos = pos - input.length;
    level(out.length ? Math.sqrt(sum / out.length) : 0);
    return out;
  }

  async function startWeb() {
    if (!navigator.mediaDevices?.getUserMedia) return null;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    await ctx.resume();
    const src = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(4096, 1, 1);
    const carry = { pos: 0 };
    node.onaudioprocess = (e) => {
      const pcm = resample(e.inputBuffer.getChannelData(0), ctx.sampleRate, carry);
      if (pcm.length) client.sendBinary(pcm.buffer);
    };
    src.connect(node);
    node.connect(ctx.destination);
    return () => {
      node.disconnect();
      src.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      ctx.close();
    };
  }

  // Android app: PCM16 base64 chunks from the native recorder
  window.hsMicData = (b64) => {
    if (!rec) return;
    const bin = atob(b64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    const i16 = new Int16Array(u8.buffer);
    let sum = 0;
    for (let i = 0; i < i16.length; i++) sum += (i16[i] / 32768) ** 2;
    level(i16.length ? Math.sqrt(sum / i16.length) : 0);
    client.sendBinary(u8.buffer);
  };
  window.hsMicPermission = (granted) => {
    if (!granted) show("failed", "Chưa cho phép micro", "Mở Cài đặt → Ứng dụng → Handshake → Quyền → Micro.");
    else show("info", "Đã cho phép micro", "Giữ nút 🎙 lần nữa để nói.");
    if (granted) hideLater(2500);
  };

  function micUnavailable() {
    const url = state?.pc?.secureUrl;
    if (url && location.protocol !== "https:") {
      show("info", "Mở bản HTTPS để dùng micro");
      const a = $("dexHttps");
      a.href = url;
      a.hidden = false;
      $("dexHelp").hidden = false;
    } else {
      show("failed", "Không mở được micro", "Trình duyệt này không cho trang dùng micro.");
    }
  }

  async function begin() {
    if (rec) return;
    if (status.state === "missing") {
      show("failed", "Chưa có app Butz trên PC", "Cài Butz trên PC và mở nó một lần.");
      return hideLater(6000);
    }
    const mode = remote.typing() ? "dictate" : "command";
    rec = { mode, stop: null, started: Date.now(), ended: false };
    hush();
    $("dexHttps").hidden = true;
    try {
      if (android?.startMic) {
        if (!android.startMic()) {
          rec = null;
          return show("info", "Cho phép micro");
        }
        rec.stop = () => android.stopMic();
      } else {
        const stop = await startWeb();
        if (!stop) {
          rec = null;
          return micUnavailable();
        }
        rec.stop = stop;
      }
    } catch (e) {
      rec = null;
      show("failed", "Không mở được micro", e.name === "NotAllowedError" ? "Bạn đã chặn micro cho trang này. Cho phép lại trong cài đặt trình duyệt." : e.message);
      return hideLater(6000);
    }
    client.send({ t: "remote", kind: "dex", op: "start", mode });
    btn.classList.add("on");
    buzz(12);
    show("listening", mode === "dictate" ? "Đang nghe… Butz sẽ gõ lại" : "Đang nghe…");
    // Released while the microphone was still opening
    if (rec.ended) finish();
  }

  function finish() {
    if (!rec) return;
    if (!rec.stop) return void (rec.ended = true);
    const r = rec;
    rec = null;
    r.stop();
    btn.classList.remove("on");
    level(0);
    if (Date.now() - r.started < 350) {
      client.send({ t: "remote", kind: "dex", op: "cancel" });
      show("info", "Giữ nút 🎙 trong lúc nói");
      return hideLater(5000);
    }
    req++;
    client.send({ t: "remote", kind: "dex", op: "end", req });
    show("thinking", "Đang hiểu…");
  }

  function cancel() {
    if (!rec) return;
    rec.stop?.();
    rec = null;
    btn.classList.remove("on");
    client.send({ t: "remote", kind: "dex", op: "cancel" });
    bubble.hidden = true;
  }

  function buzz(ms) {
    if (android?.vibrate) android.vibrate(ms);
    else navigator.vibrate?.(ms);
  }

  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    btn.setPointerCapture?.(e.pointerId);
    begin();
  });
  btn.addEventListener("pointerup", finish);
  btn.addEventListener("pointercancel", cancel);
  btn.addEventListener("contextmenu", (e) => e.preventDefault());

  // ================================================================ PC -> phone

  function onReply(msg) {
    if (msg.stage === "heard") return show("thinking", `“${msg.text}”`, "Đang làm…");
    // A timer, alarm or reminder on the PC is due
    if (msg.stage === "notify") {
      show("done", msg.say, "⏰ Butz");
      buzz(600);
      say(msg.say, msg.lang);
      return hideLater(20000);
    }
    if (msg.stage !== "done") return;
    const heard = msg.text ? `“${msg.text}”` : "";
    if (msg.typed) show("done", heard || "Đã gõ", "Đã gõ lên PC");
    else show(msg.ok ? "done" : "failed", heard || msg.say || "", heard ? msg.say || "Xong." : "");
    if (!msg.ok) buzz(30);
    say(msg.say, msg.lang);
    // Asked something back ("Mở gì?") or waiting for "xác nhận": leave it up while the user answers
    const long = msg.say && msg.say.length > 120;
    hideLater(msg.confirm || msg.followup ? 15000 : long ? 12000 : msg.ok ? 4500 : 6500);
  }

  function onStatus(st) {
    if (!st) return;
    status = st;
    btn.dataset.state = st.state;
    btn.hidden = st.state === "off"; // official PC build: no Butz
  }

  // ================================================================ PC -> phone, on any screen

  // { t: "butz", op: "notify" | "ring" | "text" }: a timer due on the PC, "tìm điện thoại", and
  // text or a link sent over. Shown above everything, whether or not the remote is open.
  let alertEl = null;
  let ringTimer = null;
  let audio = null;

  function alertBox() {
    if (alertEl) return alertEl;
    alertEl = document.createElement("div");
    alertEl.className = "card dex-bubble butz-alert";
    alertEl.hidden = true;
    alertEl.setAttribute("role", "alert");
    alertEl.innerHTML = '<div class="dex-orb"></div><div class="grow"><div class="dex-main"></div><div class="dex-sub faint"></div><div class="butz-actions"></div></div>';
    alertEl.addEventListener("click", (e) => {
      if (!e.target.closest("button")) closeAlert();
    });
    document.body.append(alertEl);
    return alertEl;
  }

  // buttons: [[label, onClick], …]
  function openAlert(kind, main, sub, buttons = []) {
    const box = alertBox();
    box.dataset.kind = kind;
    box.querySelector(".dex-main").textContent = main;
    box.querySelector(".dex-sub").textContent = sub || "";
    const row = box.querySelector(".butz-actions");
    row.textContent = "";
    for (const [label, onClick] of buttons) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "btn small";
      b.textContent = label;
      b.addEventListener("click", onClick);
      row.append(b);
    }
    row.hidden = !buttons.length;
    box.hidden = false;
  }

  function closeAlert() {
    if (alertEl) alertEl.hidden = true;
    clearInterval(ringTimer);
    ringTimer = null;
  }

  // Three quick high beeps (Web Audio; the Android app lets it play without a tap)
  function beep() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      audio.resume?.();
      const t0 = audio.currentTime;
      for (const [at, freq] of [[0, 1320], [0.18, 1760], [0.36, 1320]]) {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = "square";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t0 + at);
        gain.gain.exponentialRampToValueAtTime(0.4, t0 + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.16);
        osc.connect(gain).connect(audio.destination);
        osc.start(t0 + at);
        osc.stop(t0 + at + 0.17);
      }
    } catch {}
    buzz(200);
  }

  function copyText(text) {
    if (android?.copyText) return android.copyText(text), toast("Đã chép");
    const done = () => toast("Đã chép");
    if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).then(done, () => copyOld(text));
    copyOld(text);
  }
  // Pages served over http have no navigator.clipboard
  function copyOld(text) {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.cssText = "position:fixed;opacity:0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    toast(ok ? "Đã chép" : "Không chép được");
  }

  function openLink(url) {
    const href = /^www\./i.test(url) ? `https://${url}` : url;
    if (android?.openUrl) android.openUrl(href);
    else window.open(href, "_blank", "noopener");
  }

  // The dialer or the messaging app, filled in; the user still taps Call or Send there
  function dial(number, body) {
    const to = String(number).replace(/[^\d+]/g, "");
    // iOS reads the body after "&", Android after "?"
    const url = body === undefined ? `tel:${to}` : `sms:${to}${/iPhone|iPad|iPod/.test(navigator.userAgent) ? "&" : "?"}body=${encodeURIComponent(body)}`;
    if (android?.openUrl) android.openUrl(url);
    else location.href = url;
    closeAlert();
  }

  function onButz(msg) {
    const en = msg.lang === "en";
    if (msg.op === "call" && msg.number) {
      openAlert("done", `📞 ${msg.name}`, msg.name === msg.number ? "" : msg.number, [
        [en ? "Call" : "Gọi", () => dial(msg.number)],
        [en ? "Close" : "Đóng", closeAlert],
      ]);
      buzz(60);
      return;
    }
    if (msg.op === "sms" && msg.number) {
      openAlert("done", msg.text, `💬 ${en ? "To" : "Gửi"} ${msg.name}`, [
        [en ? "Write message" : "Soạn tin", () => dial(msg.number, msg.text)],
        [en ? "Copy" : "Chép", () => copyText(msg.text)],
        [en ? "Close" : "Đóng", closeAlert],
      ]);
      buzz(60);
      return;
    }
    if (msg.op === "ring") {
      openAlert("listening", en ? "Here I am! 📱" : "Đây nè! 📱", en ? "Butz on your PC is looking for this phone. Tap to stop." : "Butz trên PC đang tìm điện thoại này. Chạm để tắt.");
      clearInterval(ringTimer);
      const started = Date.now();
      beep();
      ringTimer = setInterval(() => (Date.now() - started > 30000 ? closeAlert() : beep()), 900);
      return;
    }
    if (msg.op === "notify") {
      openAlert("done", msg.say, "⏰ Butz", [["OK", closeAlert]]);
      beep();
      setTimeout(beep, 1000);
      say(msg.say, msg.lang);
      return;
    }
    if (msg.op === "text" && msg.text) {
      const link = /^(?:https?:\/\/|www\.)\S+$/i.test(msg.text.trim());
      const buttons = [[en ? "Copy" : "Chép", () => copyText(msg.text)]];
      if (link) buttons.unshift([en ? "Open" : "Mở", () => (openLink(msg.text.trim()), closeAlert())]);
      buttons.push([en ? "Close" : "Đóng", closeAlert]);
      openAlert("done", msg.text.length > 600 ? `${msg.text.slice(0, 600)}…` : msg.text, en ? "From your PC" : "Từ PC", buttons);
      buzz(60);
    }
  }

  renderSpeak();
  // Some browsers load voices lazily
  tts?.addEventListener?.("voiceschanged", () => {});

  return { onReply, onStatus, onButz, cancel };
})();
