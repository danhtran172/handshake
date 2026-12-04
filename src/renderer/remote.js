// Remote page: which phones are using the remote right now, and what they are controlling
// (volume, brightness of each screen, now playing). Values come from the main process,
// which only polls Windows while at least one phone has the remote open.

(function () {
  const { el } = HandshakeUI;
  const $ = (id) => document.getElementById(id);
  const sys = { volume: null, media: null, monitors: [] };

  function render() {
    const phones = (window.__hsState?.devices || []).filter((d) => d.remote);
    $("remoteCount").textContent = phones.length ? `${phones.length} máy` : "";
    $("remoteLive").textContent = phones.length ? "đang cập nhật" : "";
    const list = $("remoteDevices");
    list.textContent = "";
    if (!phones.length) {
      list.append(el("p", { class: "faint", text: "Chưa có điện thoại nào" }));
    }
    for (const d of phones) {
      list.append(
        el("div", { class: "row" }, [
          el("div", { class: "device-icon live" }),
          el("div", { class: "grow" }, [
            el("div", { class: "title", text: d.name }),
            el("div", { class: "sub", text: [d.platform === "android" ? "Android" : d.platform === "ios" ? "iPhone" : "", d.ip].filter(Boolean).join(" · ") }),
          ]),
        ])
      );
    }

    const m = sys.media;
    $("pcNpTitle").textContent = m?.title || (phones.length ? "Không có gì đang phát" : "Chưa có thông tin");
    $("pcNpSub").textContent = m ? [m.artist, m.app, m.status === "playing" ? "đang phát" : "tạm dừng"].filter(Boolean).join(" · ") : "";
    if (m?.thumb) $("pcNpArt").style.backgroundImage = `url("${m.thumb}")`;
    else if (!m) $("pcNpArt").style.backgroundImage = "";
    $("pcNpArt").classList.toggle("empty", !$("pcNpArt").style.backgroundImage);

    const v = sys.volume;
    $("pcVol").textContent = v ? (v.muted ? "tắt tiếng" : `${v.volume}%`) : "–";
    $("pcVolFill").style.width = v && !v.muted ? `${v.volume}%` : "0";

    const box = $("pcBrightness");
    box.textContent = "";
    for (const mon of sys.monitors) {
      box.append(
        el("div", { class: "level-row" }, [
          el("span", { class: "title", text: mon.id === "wmi" ? mon.label : `Độ sáng · ${mon.label}` }),
          el("div", { class: "level" }, [Object.assign(el("div", { class: "level-fill sun" }), { style: `width:${mon.brightness}%` })]),
          el("span", { class: "mono", text: `${mon.brightness}%` }),
        ])
      );
    }
  }

  function apply(update) {
    if ("volume" in update) sys.volume = update.volume;
    if ("monitors" in update) sys.monitors = update.monitors || [];
    if ("media" in update) {
      const m = update.media;
      if (m && !m.thumb && sys.media?.thumbKey === m.thumbKey) m.thumb = sys.media.thumb;
      sys.media = m;
    }
    render();
  }

  hs.onRemote(apply);
  hs.remoteSnapshot().then(apply);
  // app.js calls this on every state change (phones opening or closing the remote)
  window.renderRemotePage = render;
})();
