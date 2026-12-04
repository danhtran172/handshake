// Hand Deck page: the library of buttons (built-in ones and the user's own) and the fixed grid the
// phones show in the remote's "Nút" tab. Buttons are dragged from the library onto the grid. One grid
// is shared by every phone; a phone picked above the grid can have one of its own instead. All of it
// lives in the PC config (main/deck.js); phones only press buttons by id.

(function () {
  const { el, toast } = HandshakeUI;
  const $ = (id) => document.getElementById(id);
  const COLORS = [
    ["default", "Kính"],
    ["red", "Đỏ"],
    ["orange", "Cam"],
    ["green", "Xanh lá"],
    ["blue", "Xanh dương"],
    ["purple", "Tím"],
  ];
  const MOD_NAMES = { 17: "Ctrl", 18: "Alt", 16: "Shift", 91: "Win" };
  const KEY_NAMES = {
    8: "⌫", 9: "Tab", 13: "Enter", 19: "Pause", 20: "Caps Lock", 27: "Esc", 32: "Space", 33: "PgUp", 34: "PgDn",
    35: "End", 36: "Home", 37: "←", 38: "↑", 39: "→", 40: "↓", 44: "PrtSc", 45: "Insert", 46: "Delete",
    173: "Tắt tiếng", 174: "Giảm âm lượng", 175: "Tăng âm lượng", 176: "Bài sau", 177: "Bài trước", 179: "Phát/Dừng",
    186: ";", 187: "=", 188: ",", 189: "-", 190: ".", 191: "/", 192: "`", 219: "[", 220: "\\", 221: "]", 222: "'",
  };

  let buttons = []; // the user's own
  let presets = []; // built-in (main/deck.js PRESETS), not editable
  let sizes = []; // [cols, rows] the grid can have
  let base = { cols: 2, rows: 4, slots: [] }; // the shared grid; slots: button id or null per cell, row by row
  let phones = {}; // uid -> { name, layout }: phones with a grid of their own
  let phoneList = []; // [{ uid, name, online, own }] connected now or with a grid of their own
  let target = null; // uid of the phone whose grid is shown, null = the shared grid
  let layout = base; // the grid shown: the target phone's own, or the shared one
  let live = { mic: null, obs: {} };
  let editing = null; // working copy of the button in the editor
  let editingId = null; // the user button or preset in the editor; null = new button
  let dragging = null; // id of the button being dragged (dataTransfer can't be read during dragover)

  const find = (id) => buttons.find((b) => b.id === id) || presets.find((b) => b.id === id);
  const isPreset = (id) => presets.some((b) => b.id === id);
  const newId = () => crypto.randomUUID().replace(/-/g, "").slice(0, 8);

  const keyName = (vk) =>
    KEY_NAMES[vk] ||
    (vk >= 112 && vk <= 135 ? `F${vk - 111}` : vk >= 96 && vk <= 105 ? `Num ${vk - 96}` : vk >= 48 && vk <= 90 ? String.fromCharCode(vk) : `Phím ${vk}`);
  const comboText = (b) => [...(b.mods || []).map((m) => MOD_NAMES[m]), b.vk ? keyName(b.vk) : "…"].join(" + ");

  function describe(b) {
    switch (b.type) {
      case "keys":
        return comboText(b);
      case "app":
        return [b.target, b.args].filter(Boolean).join(" ");
      case "script":
        return (b.shell === "cmd" ? "CMD: " : "PowerShell: ") + b.command;
      case "mic":
        return "Tắt/bật mic";
      case "obs":
        return b.obs === "scene" ? `OBS scene: ${b.scene}` : b.obs === "record" ? "OBS: ghi hình" : "OBS: livestream";
      case "media":
        return { toggle: "Phát/Dừng", next: "Bài sau", prev: "Bài trước" }[b.cmd];
    }
    return "";
  }

  // Same rule as the phone: which buttons are lit right now
  function isOn(b) {
    if (b.type === "mic") return !!live.mic?.muted;
    if (b.type !== "obs" || live.obs?.status !== "connected") return false;
    if (b.obs === "scene") return live.obs.scene === b.scene;
    return b.obs === "record" ? !!live.obs.recording : !!live.obs.streaming;
  }

  function tile(b, extra = {}) {
    return el("button", { type: "button", class: "deck-tile" + (isOn(b) ? " on" : ""), "data-color": b.color || "default", title: describe(b), ...extra }, [
      DeckIcons.fill(el("span", { class: "deck-icon" }), b.icon),
      el("span", { class: "deck-label", text: b.label || "Nút mới" }),
    ]);
  }

  // ---------------------------------------------------------------- which phone

  function syncView() {
    if (target && !phoneList.some((p) => p.uid === target)) target = null;
    layout = (target && phones[target]?.layout) || base;
  }

  function renderTargets() {
    const box = $("deckTargets");
    box.textContent = "";
    const chip = (uid, name, extra = []) =>
      el("button", { type: "button", class: "deck-target", "aria-pressed": String(target === uid), onclick: () => pickTarget(uid) }, [...extra, el("span", { text: name })]);
    box.append(chip(null, "Lưới chung"));
    for (const p of phoneList) {
      const c = chip(p.uid, p.name, [el("i", { class: "dot" + (p.online ? " on" : "") })]);
      if (p.own) c.append(el("span", { class: "own", text: "riêng" }));
      c.title = `${p.name}${p.model ? ` · ${p.model}` : ""} · ${p.online ? "đang kết nối" : "không kết nối"} · ${p.own ? "lưới riêng" : "dùng lưới chung"}`;
      box.append(c);
    }
    box.hidden = !phoneList.length;
    const note = $("deckTargetNote");
    note.hidden = !target;
    if (target) {
      const own = !!phones[target];
      $("deckTargetText").textContent = own ? "Máy này có lưới riêng." : "Máy này đang dùng lưới chung. Sửa ở đây sẽ tạo lưới riêng cho máy.";
      $("btnDeckOwn").textContent = own ? "Dùng lại lưới chung" : "Tạo lưới riêng";
    }
  }

  function pickTarget(uid) {
    target = uid;
    render();
  }

  $("btnDeckOwn").addEventListener("click", () => {
    if (!target) return;
    const next = { ...phones };
    if (next[target]) delete next[target];
    else next[target] = { name: nameOf(target), layout: structuredClone(base) };
    savePhones(next);
  });

  const nameOf = (uid) => phoneList.find((p) => p.uid === uid)?.name || phones[uid]?.name || "Điện thoại";

  // ---------------------------------------------------------------- grid (what the phone shows)

  // Phones run landscape: the grid lies down (more columns than rows) in the same order, as the
  // phone remote draws it. Sizes are saved as columns × rows upright (main/deck.js SIZES).
  const wide = (cols, rows) => [Math.max(cols, rows), Math.min(cols, rows)];

  function renderSizes() {
    const seg = $("deckSize");
    seg.textContent = "";
    for (const [cols, rows] of sizes) {
      seg.append(
        el("button", {
          type: "button",
          text: String(cols * rows),
          title: `${wide(cols, rows)[0]} cột × ${wide(cols, rows)[1]} hàng (điện thoại nằm ngang)`,
          "aria-pressed": String(cols === layout.cols && rows === layout.rows),
          onclick: () => resize(cols, rows),
        })
      );
    }
  }

  function renderLayout() {
    const grid = $("deckLayout");
    grid.textContent = "";
    const [wideCols, wideRows] = wide(layout.cols, layout.rows);
    grid.style.setProperty("--cols", wideCols);
    grid.style.setProperty("--rows", wideRows);
    layout.slots.forEach((id, i) => {
      const b = id && find(id);
      const cell = el("div", { class: "deck-cell" + (b ? "" : " empty"), "data-slot": String(i) });
      if (b) {
        const t = tile(b, { onclick: () => edit(b.id) });
        if (b.id === editingId) t.classList.add("editing");
        draggable(t, b.id);
        cell.append(t, el("button", { type: "button", class: "deck-unplace", "aria-label": `Gỡ ${b.label} khỏi điện thoại`, title: "Gỡ khỏi điện thoại", text: "×", onclick: () => unplace(b.id) }));
      } else {
        // Without dragging: open a button, then click a free cell
        cell.addEventListener("click", () => {
          if (editingId) place(editingId, i);
          else toast("Kéo một nút từ thư viện vào ô này");
        });
      }
      dropZone(cell, () => true, (dragId) => place(dragId, i));
      grid.append(cell);
    });
    const placed = layout.slots.filter(Boolean).length;
    $("deckPlaced").textContent = `${placed}/${layout.slots.length} ô có nút`;
  }

  // Puts a button in a cell. The button that was there goes to the dragged one's old cell (a swap),
  // or back to the library when the dragged one came from the library.
  function place(id, to) {
    const slots = layout.slots.slice();
    const from = slots.indexOf(id);
    if (from === to) return;
    if (from >= 0) slots[from] = slots[to];
    slots[to] = id;
    save({ layout: { ...layout, slots } });
  }

  function unplace(id) {
    save({ layout: { ...layout, slots: layout.slots.map((x) => (x === id ? null : x)) } });
  }

  // Another size keeps each button in its row and column (as seen on the phone lying sideways)
  // while it still fits; the others move to the first free cells, and leave the grid (not the
  // library) only when there are none left
  function resize(cols, rows) {
    if (cols === layout.cols && rows === layout.rows) return;
    const slots = Array(cols * rows).fill(null);
    const moved = [];
    const [oldCols] = wide(layout.cols, layout.rows);
    const [newCols, newRows] = wide(cols, rows);
    layout.slots.forEach((id, i) => {
      if (!id) return;
      const r = Math.floor(i / oldCols);
      const c = i % oldCols;
      if (r < newRows && c < newCols) slots[r * newCols + c] = id;
      else moved.push(id);
    });
    let dropped = 0;
    for (const id of moved) {
      const free = slots.indexOf(null);
      if (free < 0) dropped++;
      else slots[free] = id;
    }
    save({ layout: { cols, rows, slots } });
    if (dropped) toast(`${dropped} nút không còn chỗ trên lưới, vẫn còn trong thư viện`);
  }

  // ---------------------------------------------------------------- drag and drop

  function draggable(node, id) {
    node.draggable = true;
    node.addEventListener("dragstart", (e) => {
      dragging = id;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", id);
      document.body.classList.add("deck-dragging");
    });
    node.addEventListener("dragend", () => {
      dragging = null;
      document.body.classList.remove("deck-dragging");
      for (const n of document.querySelectorAll(".drop-over")) n.classList.remove("drop-over");
    });
  }

  function dropZone(node, accepts, onDrop) {
    node.addEventListener("dragover", (e) => {
      if (!dragging || !accepts(dragging)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = "move";
      node.classList.add("drop-over");
    });
    node.addEventListener("dragleave", (e) => {
      if (!node.contains(e.relatedTarget)) node.classList.remove("drop-over");
    });
    node.addEventListener("drop", (e) => {
      if (!dragging || !accepts(dragging)) return;
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove("drop-over");
      onDrop(dragging);
    });
  }

  // A button from the grid dropped back on the library leaves the grid
  dropZone($("deckLibrary"), (id) => layout.slots.includes(id), unplace);

  // ---------------------------------------------------------------- library

  function libraryTile(b) {
    const t = tile(b, { onclick: () => edit(b.id) });
    const at = layout.slots.indexOf(b.id);
    if (at >= 0) {
      t.classList.add("placed");
      t.append(el("span", { class: "deck-badge", title: `Ở ô ${at + 1} trên điện thoại`, text: String(at + 1) }));
    }
    if (b.id === editingId) t.classList.add("editing");
    draggable(t, b.id);
    return t;
  }

  function renderLibrary() {
    $("deckCount").textContent = `${buttons.length} nút của bạn · ${presets.length} có sẵn`;
    const mine = $("deckMine");
    mine.textContent = "";
    for (const b of buttons) mine.append(libraryTile(b));
    mine.append(
      el("button", { type: "button", class: "deck-tile add" + (editing && !editingId ? " editing" : ""), onclick: () => edit(null) }, [
        el("span", { class: "deck-icon", text: "+" }),
        el("span", { class: "deck-label", text: "Tạo nút" }),
      ])
    );
    const pre = $("deckPresets");
    pre.textContent = "";
    for (const b of presets) pre.append(libraryTile(b));
  }

  function render() {
    syncView();
    renderTargets();
    renderSizes();
    renderLayout();
    renderLibrary();
    if (editing) renderPlace();
  }

  // next: the grid shown, changed. With a phone picked it becomes (or stays) that phone's own grid.
  async function save({ buttons: list = buttons, layout: next = layout }) {
    if (target) await store(list, base, { ...phones, [target]: { name: nameOf(target), layout: next } });
    else await store(list, next, phones);
  }

  const savePhones = (next) => store(buttons, base, next);

  async function store(list, shared, own) {
    applySaved(await hs.deckSave({ buttons: list, layout: shared, phones: own }));
    render();
  }

  function applySaved(saved) {
    buttons = saved.buttons;
    base = saved.layout;
    phones = saved.phones || {};
    if (saved.list) phoneList = saved.list;
  }

  // ---------------------------------------------------------------- editor

  const segValue = (seg) => seg.querySelector('[aria-pressed="true"]')?.dataset.value;
  const setSeg = (seg, value) => {
    for (const b of seg.children) b.setAttribute("aria-pressed", String(b.dataset.value === String(value)));
  };
  for (const id of ["deType", "deShell", "deObs", "deMedia"]) {
    for (const b of $(id).children) {
      b.addEventListener("click", () => {
        setSeg($(id), b.dataset.value);
        showType();
      });
    }
  }

  // Drawn icons, in tabs like an emoji keyboard: picking one clears the emoji box, typing an
  // emoji clears the pick
  const TAB_ICONS = { system: "@gear", media: "@music", edit: "@pencil", apps: "@globe", symbols: "@smile" };
  let drawnIcon = "";
  for (const g of DeckIcons.groups) {
    $("deIconTabs").append(
      el("button", { type: "button", role: "tab", "data-group": g.id, title: g.title, onclick: () => showIconGroup(g.id) }, [
        DeckIcons.svg(TAB_ICONS[g.id] || g.icons[0].id),
        el("span", { text: g.title }),
      ])
    );
    $("deIconPick").append(
      el(
        "div",
        { class: "deck-picks", role: "tabpanel", "data-group": g.id, "aria-label": g.title },
        g.icons.map(({ id, title }) =>
          el("button", { type: "button", class: "deck-pick", "data-icon": id, title, "aria-label": title, onclick: () => pickIcon(drawnIcon === id ? "" : id) }, [DeckIcons.svg(id)])
        )
      )
    );
  }
  function showIconGroup(group) {
    for (const t of $("deIconTabs").children) t.setAttribute("aria-selected", String(t.dataset.group === group));
    for (const p of $("deIconPick").children) p.hidden = p.dataset.group !== group;
  }
  showIconGroup(DeckIcons.groups[0].id);
  function pickIcon(id) {
    drawnIcon = id;
    if (id) $("deIcon").value = "";
    for (const b of $("deIconPick").querySelectorAll(".deck-pick")) b.setAttribute("aria-pressed", String(b.dataset.icon === id));
  }
  $("deIcon").addEventListener("input", () => {
    if ($("deIcon").value.trim()) pickIcon("");
  });

  for (const [value, name] of COLORS) {
    $("deColors").append(
      el("button", { type: "button", class: "deck-swatch", "data-color": value, title: name, "aria-label": name, onclick: () => setColor(value) })
    );
  }
  function setColor(value) {
    for (const s of $("deColors").children) s.setAttribute("aria-pressed", String(s.dataset.color === value));
  }

  // id: one of the user's buttons, a preset (saved as a copy), or null for a new button
  function edit(id) {
    const src = id ? find(id) : null;
    editingId = src ? id : null;
    editing = src ? structuredClone(src) : { type: "keys", label: "", icon: "", color: "default", mods: [], vk: 0 };
    const preset = !!src && isPreset(id);
    $("deText").value = editing.label || "";
    $("deIcon").value = DeckIcons.isDrawn(editing.icon) ? "" : editing.icon || "";
    pickIcon(DeckIcons.isDrawn(editing.icon) ? editing.icon : "");
    if (DeckIcons.isDrawn(editing.icon)) showIconGroup(DeckIcons.groupOf(editing.icon));
    setColor(editing.color || "default");
    setSeg($("deType"), editing.type);
    setSeg($("deShell"), editing.shell || "powershell");
    setSeg($("deObs"), editing.obs || "scene");
    setSeg($("deMedia"), editing.cmd || "toggle");
    $("deTarget").value = editing.target || "";
    $("deArgs").value = editing.args || "";
    $("deCommand").value = editing.command || "";
    $("deScene").value = editing.scene || "";
    renderKeys();
    showType();
    $("btnDeckSave").textContent = preset ? "Lưu thành nút của bạn" : "Lưu nút";
    $("btnDeckDelete").hidden = !editingId || preset;
    $("btnDeckTest").hidden = !editingId;
    $("deckEditor").hidden = false;
    render();
    $("deckEditor").scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (!preset) $("deText").focus({ preventScroll: true });
  }

  function closeEditor() {
    editing = null;
    editingId = null;
    $("deckEditor").hidden = true;
    render();
  }

  // "Đặt lên điện thoại" puts the button in the first free cell, "Gỡ" takes it off
  function renderPlace() {
    const btn = $("btnDeckPlace");
    const placed = !!editingId && layout.slots.includes(editingId);
    btn.hidden = !editingId;
    btn.textContent = placed ? "Gỡ khỏi điện thoại" : "Đặt lên điện thoại";
    btn.disabled = !placed && !layout.slots.includes(null);
    btn.title = btn.disabled ? "Lưới đã đầy: kéo nút vào một ô để thay" : "";
  }
  $("btnDeckPlace").addEventListener("click", () => {
    if (!editingId) return;
    if (layout.slots.includes(editingId)) unplace(editingId);
    else if (layout.slots.includes(null)) place(editingId, layout.slots.indexOf(null));
  });

  function showType() {
    const type = segValue($("deType"));
    for (const p of document.querySelectorAll(".deck-type")) p.hidden = p.dataset.type !== type;
    $("deSceneRow").hidden = segValue($("deObs")) !== "scene";
  }

  // Shortcut: modifier chips toggle, the key itself is captured from the keyboard. Win combos
  // are usually taken by Windows before the app sees them, hence the chips.
  function renderKeys() {
    const mods = editing.mods || [];
    for (const c of $("deMods").children) c.setAttribute("aria-pressed", String(mods.includes(Number(c.dataset.vk))));
    $("deKey").value = editing.vk ? keyName(editing.vk) : "";
    $("deCombo").textContent = editing.vk ? `Sẽ gửi: ${comboText(editing)}` : "";
  }
  for (const c of $("deMods").children) {
    c.addEventListener("click", () => {
      const vk = Number(c.dataset.vk);
      const mods = new Set(editing.mods || []);
      if (mods.has(vk)) mods.delete(vk);
      else mods.add(vk);
      editing.mods = [...mods];
      renderKeys();
    });
  }
  $("deKey").addEventListener("keydown", (e) => {
    if (e.key === "Tab" && !e.ctrlKey && !e.altKey) return;
    e.preventDefault();
    if ([16, 17, 18, 91, 92].includes(e.keyCode)) return;
    const mods = new Set(editing.mods || []);
    if (e.ctrlKey) mods.add(17);
    if (e.altKey) mods.add(18);
    if (e.shiftKey) mods.add(16);
    if (e.metaKey) mods.add(91);
    editing.vk = e.keyCode;
    editing.mods = [...mods];
    renderKeys();
  });

  function readEditor() {
    const type = segValue($("deType"));
    const b = { label: $("deText").value.trim(), icon: $("deIcon").value.trim() || drawnIcon, color: segColor(), type };
    if (type === "keys") Object.assign(b, { vk: editing.vk, mods: editing.mods || [] });
    if (type === "app") Object.assign(b, { target: $("deTarget").value.trim(), args: $("deArgs").value.trim() });
    if (type === "script") Object.assign(b, { command: $("deCommand").value.trim(), shell: segValue($("deShell")) });
    if (type === "obs") Object.assign(b, { obs: segValue($("deObs")), scene: $("deScene").value.trim() });
    if (type === "media") b.cmd = segValue($("deMedia"));
    return b;
  }
  const segColor = () => $("deColors").querySelector('[aria-pressed="true"]')?.dataset.color || "default";

  function problem(b) {
    if (b.type === "keys" && !b.vk) return "Bấm vào ô Phím rồi nhấn phím cần gửi";
    if (b.type === "app" && !b.target) return "Nhập ứng dụng, file hoặc link cần mở";
    if (b.type === "script" && !b.command) return "Nhập lệnh cần chạy";
    if (b.type === "obs" && b.obs === "scene" && !b.scene) return "Nhập tên scene";
    return null;
  }

  // Saving a preset makes a button of the user's own that takes the preset's cell; a new button
  // goes to the first free cell
  $("deckEditor").addEventListener("submit", async (e) => {
    e.preventDefault();
    const b = readEditor();
    const err = problem(b);
    if (err) return toast(err);
    const list = buttons.slice();
    const slots = layout.slots.slice();
    const at = list.findIndex((x) => x.id === editingId);
    let msg = "Đã lưu, điện thoại cập nhật ngay";
    if (at >= 0) {
      list[at] = { ...b, id: editingId };
    } else {
      b.id = newId();
      list.push(b);
      const cell = editingId ? slots.indexOf(editingId) : slots.indexOf(null);
      if (cell >= 0) slots[cell] = b.id;
      if (editingId) msg = cell >= 0 ? "Đã tạo nút của bạn, thay nút có sẵn trên lưới" : "Đã tạo nút của bạn trong thư viện";
      else msg = cell >= 0 ? `Đã lưu và đặt vào ô ${cell + 1}` : "Đã lưu vào thư viện. Lưới đầy: kéo nút vào một ô để thay";
    }
    await save({ buttons: list, layout: { ...layout, slots } });
    toast(msg);
    closeEditor();
  });
  $("btnDeckCancel").addEventListener("click", closeEditor);
  $("btnDeckDelete").addEventListener("click", async () => {
    if (!editingId || isPreset(editingId)) return;
    const id = editingId;
    await save({ buttons: buttons.filter((x) => x.id !== id), layout: { ...layout, slots: layout.slots.map((x) => (x === id ? null : x)) } });
    closeEditor();
  });
  // Runs the saved version, so save changes before trying them
  $("btnDeckTest").addEventListener("click", async () => {
    if (!editingId) return;
    const res = await hs.deckRun(editingId);
    toast(res.ok ? res.message || "Đã chạy" : `Lỗi: ${res.message}`);
  });

  // ---------------------------------------------------------------- OBS

  $("btnObsScenes").addEventListener("click", async () => {
    $("btnObsScenes").disabled = true;
    const res = await hs.obsScenes();
    $("btnObsScenes").disabled = false;
    if (!res.ok) return toast(res.error);
    $("deSceneList").textContent = "";
    for (const name of res.scenes) $("deSceneList").append(el("option", { value: name }));
    if (!$("deScene").value && res.scenes[0]) $("deScene").value = res.scenes[0];
    toast(`OBS có ${res.scenes.length} scene`);
  });
  $("btnObsSave").addEventListener("click", async () => {
    const cfg = { host: $("obsHost").value.trim(), port: Number($("obsPort").value) || 4455 };
    if ($("obsPassword").value) cfg.password = $("obsPassword").value;
    $("obsStatus").textContent = await hs.obsConfig(cfg);
    $("obsPassword").value = "";
  });

  hs.onDeck((evt) => {
    if (evt.live) live = evt.live;
    if (evt.obsStatus) $("obsStatus").textContent = evt.obsStatus;
    if (evt.phones) phoneList = evt.phones;
    if (evt.saved) applySaved(evt.saved);
    // Re-rendering would drop the tile being dragged
    if (!dragging) render();
  });

  hs.deckGet().then((d) => {
    applySaved(d);
    presets = d.presets;
    sizes = d.sizes;
    live = d.live;
    $("obsHost").value = d.obs.host;
    $("obsPort").value = String(d.obs.port);
    $("obsPassword").placeholder = d.obs.hasPassword ? "Đã lưu mật khẩu (nhập để đổi)" : "Để trống nếu OBS không đặt mật khẩu";
    $("obsStatus").textContent = d.obsStatus;
    render();
  });
})();
