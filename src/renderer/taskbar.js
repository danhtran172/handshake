// Double Taskbar page (hs-taskbar.exe, driven by the main process): on/off toggle, live status, a picture of the bar
// on a secondary taskbar, and a switch for every item on it.

(function () {
  const { toast } = HandshakeUI;
  const $ = (id) => document.getElementById(id);
  const toggle = $("taskbarToggle");
  const status = $("taskbarStatus");
  const notice = $("taskbarNotice");
  const showBtn = $("btnTaskbarShow");
  const testBtn = $("btnTaskbarTestToast");
  const batteryTestBtn = $("btnTaskbarTestBattery");
  const preview = $("taskbarPreview");
  const chips = [...document.querySelectorAll("[data-taskbar-option]")];
  // Only the bar-option groups, each with its own "all" button.
  const groups = [...document.querySelectorAll(".tb-group[data-group]")];

  let options = {};
  let last = null; // latest "taskbars" event
  let bars = null; // bars on screen
  let access = null; // notification access

  function describe() {
    // "bars" and "notifications" can arrive before the first "taskbars" event
    if (!last) return "Đang khởi động…";
    const secondaries = last.taskbars.filter((t) => !t.primary).length;
    if (secondaries === 0) return "Đang chạy · chỉ có một màn hình";
    const shown = bars == null ? "" : bars === secondaries ? " · thanh đang hiện" : ` · thanh đang hiện trên ${bars}/${secondaries}`;
    return `Đang chạy · ${secondaries} taskbar phụ${shown}`;
  }

  function showNotice() {
    const text =
      access && access !== "allowed" && options.notifications
        ? "Windows chưa cho đọc thông báo: bật Notification access trong Cài đặt › Quyền riêng tư › Thông báo."
        : bars === 0 && last && last.taskbars.some((t) => !t.primary)
          ? "Thanh đang ẩn: taskbar phụ hết chỗ trống, có app toàn màn hình, hoặc mọi mục đều đang tắt."
          : "";
    notice.textContent = text;
    notice.hidden = !text;
  }

  function setRunning(running, text) {
    toggle.checked = running;
    showBtn.disabled = !running;
    testBtn.disabled = !running || !options.notifications || !options.toasts;
    batteryTestBtn.disabled = !running || !options.lowBattery;
    preview.classList.toggle("off", !running);
    status.textContent = text;
    if (!running) bars = access = null;
    showNotice();
  }

  // Only what can show: no battery on a desktop, no new-notification copies without the notifications feature.
  function available(key) {
    if (key === "battery") return !last || last.battery !== false;
    if (key === "toasts") return !!options.notifications;
    return true;
  }

  function showOptions(next) {
    options = next;
    for (const chip of chips) {
      const key = chip.dataset.taskbarOption;
      chip.setAttribute("aria-pressed", String(!!options[key]));
      chip.disabled = !available(key);
    }
    chips.find((c) => c.dataset.taskbarOption === "battery").title = available("battery") ? "" : "Máy này không có pin";
    for (const group of groups) {
      const keys = groupKeys(group);
      group.querySelector(".tb-all").textContent = keys.some((k) => options[k]) ? "Tắt hết" : "Bật hết";
    }
    testBtn.disabled = !toggle.checked || !options.notifications || !options.toasts;
    batteryTestBtn.disabled = !toggle.checked || !options.lowBattery;
    showPreview();
    showNotice();
  }

  function showPreview() {
    const on = (key) => !!options[key] && available(key);
    const visible = {
      ...Object.fromEntries(chips.map((c) => [c.dataset.taskbarOption, on(c.dataset.taskbarOption)])),
      load: on("cpu") || on("ram"),
      status: on("cpu") || on("ram") || on("net") || on("battery"),
      toasts: on("notifications") && on("toasts"),
    };
    for (const el of preview.querySelectorAll("[data-show]")) el.hidden = !visible[el.dataset.show];
  }

  function groupKeys(group) {
    return [...group.querySelectorAll("[data-taskbar-option]")].map((c) => c.dataset.taskbarOption).filter(available);
  }

  async function setOptions(changes) {
    showOptions(await hs.taskbarOptions(changes));
  }

  hs.onTaskbar((e) => {
    if (e.event === "taskbars") {
      last = e;
      showOptions(options); // battery availability may have changed
    }
    if (e.event === "bars") bars = e.count;
    if (e.event === "notifications") access = e.access;
    if (e.event === "taskbars" || e.event === "bars" || e.event === "notifications") setRunning(true, describe());
    if (e.event === "exit") setRunning(false, e.code ? `Đã dừng (mã ${e.code})` : "Tắt");
    if (e.event === "error") toast("Double Taskbar: " + e.message);
  });

  toggle.addEventListener("change", async () => {
    const on = toggle.checked;
    const ok = await hs.taskbar(on);
    if (on && !ok) {
      toggle.checked = false;
      return toast("Không bật được Double Taskbar");
    }
    if (on) status.textContent = "Đang khởi động…";
  });

  for (const chip of chips) {
    chip.addEventListener("click", () => {
      const key = chip.dataset.taskbarOption;
      setOptions({ [key]: !options[key] });
    });
  }

  for (const group of groups) {
    group.querySelector(".tb-all").addEventListener("click", () => {
      const keys = groupKeys(group);
      const on = !keys.some((k) => options[k]);
      setOptions(Object.fromEntries(keys.map((k) => [k, on])));
    });
  }

  showBtn.addEventListener("click", () => hs.taskbarShow());
  testBtn.addEventListener("click", () => hs.taskbarTestToast());
  batteryTestBtn.addEventListener("click", () => hs.taskbarTestBattery());

  hs.taskbarStatus().then((s) => {
    // Events may have come in while this was pending: keep what they brought
    last = s.last || last;
    bars = s.bars ?? bars;
    access = s.access ?? access;
    showOptions(s.options);
    if (!s.available) {
      toggle.disabled = true;
      status.textContent = "Chưa build (npm run taskbar:build)";
      preview.classList.add("off");
    } else if (last) setRunning(true, describe());
    else if (s.running) setRunning(true, "Đang khởi động…");
    else setRunning(false, "Tắt");
  });
})();
