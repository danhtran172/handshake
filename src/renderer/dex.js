// Butz page: whether the Butz app is there for the phones (butz-link.js), a box to try a command
// by typing it, and the last commands phones (or this box) gave, with what Butz answered.

(function () {
  const { el } = HandshakeUI;
  const $ = (id) => document.getElementById(id);
  const STATUS = {
    ready: ["Đã kết nối", "ok", "App Butz đang chạy, điện thoại ra lệnh được."],
    absent: ["Chưa chạy", "", "App Butz chưa chạy. Điện thoại gọi Butz thì Handshake tự mở Butz (ẩn)."],
    starting: ["Đang mở…", "warn", "Đang mở app Butz…"],
    missing: ["Chưa có", "bad", "Chưa thấy app Butz trên PC này. Cài Butz (Butz_Assistant) và mở nó một lần, Handshake sẽ tự tìm thấy."],
  };
  const WHISPER = { missing: "Butz chưa có model nhận diện giọng nói: trong thư mục Butz chạy npm run setup.", error: "Nhận diện giọng nói của Butz đang lỗi." };

  function renderStatus(st) {
    const [label, cls, text] = STATUS[st?.state] || STATUS.absent;
    $("dexPill").textContent = label;
    $("dexPill").className = "pill" + (cls ? ` ${cls}` : "");
    const extra = st?.state === "ready" ? WHISPER[st.whisper] || "" : "";
    $("dexStatus").textContent = [text, st?.version ? `Butz ${st.version}.` : "", extra].filter(Boolean).join(" ");
  }

  $("btnButzOpen").addEventListener("click", async () => {
    const res = await hs.butzOpen();
    if (!res?.ok) $("dexStatus").textContent = res?.error || "Không mở được Butz.";
  });

  function addLine(evt) {
    const log = $("dexLog");
    const time = new Date().toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" });
    const via = { model: "model ngôn ngữ", agent: "agent" }[evt.via] || "";
    const meta = [evt.device, evt.ms ? `${evt.ms} ms` : "", via, time].filter(Boolean).join(" · ");
    log.prepend(
      el("div", { class: "dex-line" + (evt.ok ? "" : " failed") }, [
        el("div", { class: "heard", text: evt.text ? `“${evt.text}”` : "(không nghe rõ)" }),
        el("div", { class: "said", text: evt.say || (evt.typed ? "Đã gõ lên PC." : "Xong.") }),
        el("div", { class: "meta", text: meta }),
      ])
    );
    while (log.children.length > 6) log.lastChild.remove();
  }

  $("dexForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const text = $("dexInput").value.trim();
    if (!text) return;
    $("dexInput").value = "";
    const res = await hs.dexText(text);
    if (res) addLine({ ...res, device: "PC" });
  });

  hs.onDex((evt) => {
    if (evt.status) renderStatus(evt.status);
    if (evt.stage === "done") addLine(evt);
  });
  hs.dexStatus().then(renderStatus);
})();
