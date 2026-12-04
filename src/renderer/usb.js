// "Cắm cáp USB" card on the home page: Android phones on a cable (adb, driven by src/main/usb.js) and
// iPhones running the native app (usbmux, src/main/usbmux.js),
// whether each one is tunnelled, and buttons to open Handshake on it or install the app.

(function () {
  const { el, toast } = HandshakeUI;
  const $ = (id) => document.getElementById(id);
  const toggle = $("usbAutoOpen");

  const STATE = {
    unauthorized: "Mở khoá điện thoại và bấm “Cho phép gỡ lỗi USB”",
    offline: "Đang kết nối…",
    authorizing: "Đang chờ cho phép…",
    connecting: "Đang kết nối…",
    "no permissions": "Windows chưa cho dùng thiết bị này (thiếu driver USB của hãng?)",
  };

  function describe(d) {
    if (d.error) return d.error;
    if (d.state !== "device") return STATE[d.state] || d.state;
    if (!d.linked) return "Đang nối qua cáp…";
    return d.app ? "Đã nối qua cáp · app Handshake" : "Đã nối qua cáp · chưa có app, mở bằng trình duyệt";
  }

  async function act(fn, done) {
    try {
      await fn();
      if (done) toast(done);
    } catch (err) {
      toast(String(err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""));
    }
  }

  // iPhones on the cable (usbmux): the native app's links to hs-engine on this PC
  function iphoneRow(d) {
    const linked = Object.keys(d.links);
    const text = linked.length
      ? `Đã nối qua cáp · ${linked.map((l) => (l === "host" ? "màn hình phụ" : "phát lên PC")).join(", ")}`
      : "Đã cắm cáp · mở app Handshake trên iPhone (cần bật engine host ở trang Hiệu năng)";
    return el("div", { class: "row" }, [
      el("div", { class: "device-icon" + (linked.length ? " live" : "") }),
      el("div", { class: "grow" }, [el("div", { class: "title", text: "iPhone" }), el("div", { class: "sub", text })]),
    ]);
  }

  function render(st) {
    toggle.checked = st.autoOpen;
    toggle.disabled = !st.adb;
    const status = $("usbStatus");
    const list = $("usbList");
    list.textContent = "";
    status.hidden = false;
    const iphones = st.ios?.devices || [];
    for (const d of iphones) list.append(iphoneRow(d));
    if (!st.adb) {
      status.innerHTML = 'Android: chưa có adb trên máy này. Chạy <span class="mono">npm run usb:setup</span> (tải Android platform-tools, khoảng 15 MB) rồi cắm lại cáp.';
      return;
    }
    status.textContent = st.devices.length || iphones.length ? "" : "Chưa có điện thoại nào cắm cáp · Android cần bật Gỡ lỗi USB";
    status.hidden = !!(st.devices.length || iphones.length);
    for (const d of st.devices) {
      const ready = d.state === "device" && d.linked;
      const actions = [];
      if (ready) actions.push(el("button", { class: "btn small", text: "Mở trên điện thoại", onclick: () => act(() => hs.usbOpen(d.serial)) }));
      if (ready && !d.app && st.apk) {
        actions.push(el("button", { class: "btn small ghost", text: "Cài app", onclick: () => act(() => hs.usbInstall(d.serial), "Đã cài app Handshake") }));
      }
      list.append(
        el("div", { class: "row" }, [
          el("div", { class: "device-icon" + (ready ? " live" : "") }),
          el("div", { class: "grow" }, [el("div", { class: "title", text: d.model || d.serial }), el("div", { class: "sub", text: describe(d) })]),
          el("div", { class: "row-actions" }, actions),
        ])
      );
    }
  }

  toggle.addEventListener("change", () => hs.usbAutoOpen(toggle.checked));
  hs.onUsb(render);
  hs.usbStatus().then(render);
})();
