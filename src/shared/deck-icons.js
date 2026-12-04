// Hand Deck icons: line drawings for the buttons, in the same stroke style as the PC app's
// sidebar icons. A button's icon is either text (an emoji the user typed) or "@name" for one of
// these. Grouped like an emoji keyboard for the picker on the PC page. Loaded by the PC page
// (renderer/deck.js) and the phone remote (ios/remote.js).
// Names are saved in the config: rename one and buttons that use it fall back to "●".

(function () {
  const NS = "http://www.w3.org/2000/svg";
  const speaker = '<path d="M4 9.5h3.5l4-4v13l-4-4H4z"/>';
  const board = '<path d="M9 5H7.5A2.5 2.5 0 0 0 5 7.5v11A2.5 2.5 0 0 0 7.5 21h9a2.5 2.5 0 0 0 2.5-2.5v-11A2.5 2.5 0 0 0 16.5 5H15"/><rect x="9" y="3" width="6" height="4" rx="1.3"/>';

  // [group id, group name, { name: [Vietnamese name, SVG body on a 24 × 24 grid] }]
  const GROUPS = [
    ["system", "Hệ thống", {
      desktop: ["Màn hình", '<rect x="3" y="4" width="18" height="12" rx="2.5"/><path d="M12 16v4M8.5 20h7"/>'],
      lock: ["Khoá", '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5M12 14.5V17"/>'],
      power: ["Nguồn", '<path d="M12 3v8"/><path d="M7.1 6.6a7.5 7.5 0 1 0 9.8 0"/>'],
      moon: ["Ngủ", '<path d="M20.5 13.5A8.5 8.5 0 1 1 10.5 3.5a6.6 6.6 0 0 0 10 10z"/>'],
      sun: ["Độ sáng", '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/>'],
      gear: ["Bánh răng", '<path d="M9.9 5.3l.3-2.4h3.6l.3 2.4 1.2.5 1.8-1.6 2.7 2.7-1.6 1.8.5 1.2 2.4.3v3.6l-2.4.3-.5 1.2 1.6 1.8-2.7 2.7-1.8-1.6-1.2.5-.3 2.4h-3.6l-.3-2.4-1.2-.5-1.8 1.6-2.7-2.7 1.6-1.8-.5-1.2-2.4-.3v-3.6l2.4-.3.5-1.2-1.6-1.8 2.7-2.7 1.8 1.6z"/><circle cx="12" cy="12" r="3"/>'],
      folder: ["Thư mục", '<path d="M3 7.5A2.5 2.5 0 0 1 5.5 5H9l2 2.2h7.5A2.5 2.5 0 0 1 21 9.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5z"/><path d="M3 10.5h18"/>'],
      search: ["Tìm", '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5"/>'],
      download: ["Tải về", '<path d="M12 3.5v11M7.5 10l4.5 4.5 4.5-4.5"/><path d="M4 16.5V18a2.5 2.5 0 0 0 2.5 2.5h11A2.5 2.5 0 0 0 20 18v-1.5"/>'],
      windows: ["Các cửa sổ", '<rect x="3" y="8" width="13" height="12" rx="2"/><path d="M7.5 8V5.5A1.5 1.5 0 0 1 9 4h10.5A1.5 1.5 0 0 1 21 5.5v9a1.5 1.5 0 0 1-1.5 1.5H16"/>'],
      close: ["Đóng", '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>'],
      pulse: ["Hoạt động", '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M6.5 12.5H9l1.8-3.5 2.6 6.5 1.8-3H17.5"/>'],
      calc: ["Máy tính", '<rect x="5" y="3" width="14" height="18" rx="2.5"/><rect x="8" y="6" width="8" height="3.5" rx="1"/><path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01"/>'],
      wifi: ["Wi-Fi", '<path d="M2.5 9a14 14 0 0 1 19 0M5.5 12.5a9.5 9.5 0 0 1 13 0M8.6 15.8a5 5 0 0 1 6.8 0M12 19.5h.01"/>'],
      bluetooth: ["Bluetooth", '<path d="M7 7.5l10 9-5 4.5V3l5 4.5-10 9"/>'],
      battery: ["Pin", '<rect x="2.5" y="7" width="17" height="10" rx="2.5"/><path d="M21.7 10.5v3M6 10.5v3M9.5 10.5v3"/>'],
    }],
    ["media", "Media", {
      playpause: ["Phát / Dừng", '<path d="M5 6.5v11l7-5.5z"/><path d="M15.5 6.5v11M19.5 6.5v11"/>'],
      prev: ["Bài trước", '<path d="M18 6.5v11L10 12z"/><path d="M6.5 6v12"/>'],
      next: ["Bài sau", '<path d="M6 6.5v11l8-5.5z"/><path d="M17.5 6v12"/>'],
      voldown: ["Nhỏ tiếng", speaker + '<path d="M15 9.5a3.5 3.5 0 0 1 0 5"/>'],
      volup: ["To tiếng", speaker + '<path d="M15 9.5a3.5 3.5 0 0 1 0 5M17.5 7a7 7 0 0 1 0 10"/>'],
      mute: ["Tắt tiếng", speaker + '<path d="M15.5 9.5l5 5M20.5 9.5l-5 5"/>'],
      mic: ["Micro", '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6"/>'],
      headphones: ["Tai nghe", '<path d="M4 15v-3a8 8 0 0 1 16 0v3"/><rect x="3.5" y="14" width="4.5" height="6.5" rx="1.8"/><rect x="16" y="14" width="4.5" height="6.5" rx="1.8"/>'],
      music: ["Nhạc", '<path d="M9 18V5.5l11-2V16"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/>'],
      camera: ["Máy ảnh", '<path d="M4.5 7.5h3L9 5h6l1.5 2.5h3A1.5 1.5 0 0 1 21 9v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18V9a1.5 1.5 0 0 1 1.5-1.5z"/><circle cx="12" cy="13.3" r="3.5"/>'],
      video: ["Video", '<rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="M16 10.5l5-3v9l-5-3"/>'],
      record: ["Ghi hình", '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.8" fill="currentColor"/>'],
      live: ["Phát trực tiếp", '<circle cx="12" cy="12" r="1.8" fill="currentColor"/><path d="M8.6 8.5a5 5 0 0 0 0 7M15.4 8.5a5 5 0 0 1 0 7M5.7 5.6a9 9 0 0 0 0 12.8M18.3 5.6a9 9 0 0 1 0 12.8"/>'],
    }],
    ["edit", "Chỉnh sửa", {
      copy: ["Sao chép", '<rect x="8.5" y="8.5" width="12" height="12.5" rx="2.2"/><path d="M15.5 8.5V5.2A2.2 2.2 0 0 0 13.3 3H5.7A2.2 2.2 0 0 0 3.5 5.2v9.1a2.2 2.2 0 0 0 2.2 2.2h2.8"/>'],
      paste: ["Dán", board + '<path d="M9 12h6M9 15.5h4"/>'],
      history: ["Lịch sử", board + '<circle cx="12" cy="14" r="3.6"/><path d="M12 12.2V14l1.3 1"/>'],
      snip: ["Cắt", '<circle cx="6.5" cy="17.5" r="3"/><circle cx="17.5" cy="17.5" r="3"/><path d="M8.6 15.4 17 4M15.4 15.4 7 4"/>'],
      undo: ["Hoàn tác", '<path d="M9 6.5 5 10.5l4 4"/><path d="M5 10.5h9.5a4.5 4.5 0 0 1 0 9H11"/>'],
      redo: ["Làm lại", '<path d="M15 6.5l4 4-4 4"/><path d="M19 10.5H9.5a4.5 4.5 0 0 0 0 9H13"/>'],
      save: ["Lưu", '<path d="M5.5 3.5H16l4.5 4.5v10.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2z"/><path d="M7.5 3.5v5h7v-5M7.5 20.5V14h9v6.5"/>'],
      pencil: ["Bút", '<path d="M15.5 4.5l4 4L8.5 19.5l-5 1 1-5z"/><path d="M13 7l4 4"/>'],
      trash: ["Thùng rác", '<path d="M4 6.5h16M9.5 6.5v-2h5v2"/><path d="M6 6.5l1 13a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5l1-13M10 10.5V17M14 10.5V17"/>'],
      link: ["Liên kết", '<path d="M10 14a4 4 0 0 0 5.7 0l3.3-3.3a4 4 0 0 0-5.7-5.7l-1.5 1.5"/><path d="M14 10a4 4 0 0 0-5.7 0L5 13.3a4 4 0 0 0 5.7 5.7l1.5-1.5"/>'],
    }],
    ["apps", "Ứng dụng", {
      globe: ["Trình duyệt", '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.6 2.5 3.8 5.6 3.8 9s-1.2 6.5-3.8 9c-2.6-2.5-3.8-5.6-3.8-9S9.4 5.5 12 3z"/>'],
      mail: ["Thư", '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M3.5 7.5l8.5 6 8.5-6"/>'],
      chat: ["Tin nhắn", '<path d="M6.5 3.5h11A2.5 2.5 0 0 1 20 6v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 4v-4A1.5 1.5 0 0 1 4 15V6a2.5 2.5 0 0 1 2.5-2.5z"/><path d="M8.5 10h.01M12 10h.01M15.5 10h.01"/>'],
      code: ["Code", '<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 4.5l-3 15"/>'],
      terminal: ["Dòng lệnh", '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M7 9l3 3-3 3M12.5 15.5H17"/>'],
      gamepad: ["Tay cầm", '<path d="M7 7h10a4.5 4.5 0 0 1 4.4 5.5l-.9 4.2a2.4 2.4 0 0 1-4.2 1L14.5 16h-5l-1.8 1.7a2.4 2.4 0 0 1-4.2-1l-.9-4.2A4.5 4.5 0 0 1 7 7z"/><path d="M8 10v3M6.5 11.5h3M15.5 10.5h.01M17.5 12.5h.01"/>'],
      cart: ["Mua sắm", '<path d="M3 4h2.5l2.2 11h10.5l2-8H6.3"/><circle cx="9" cy="19.5" r="1.5"/><circle cx="17" cy="19.5" r="1.5"/>'],
      home: ["Nhà", '<path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5H15v-6H9v6H5.5A1.5 1.5 0 0 1 4 19z"/>'],
      user: ["Người", '<circle cx="12" cy="8" r="4"/><path d="M4.5 20.5a7.5 7.5 0 0 1 15 0"/>'],
    }],
    ["symbols", "Biểu tượng", {
      smile: ["Mặt cười", '<circle cx="12" cy="12" r="9"/><path d="M8.3 14.2a4.6 4.6 0 0 0 7.4 0M9 9.6v.6M15 9.6v.6"/>'],
      star: ["Ngôi sao", '<path d="M12 3.3l2.3 6.1 6.5.3-5.1 4.1 1.8 6.3-5.5-3.6-5.5 3.6 1.8-6.3-5.1-4.1 6.5-.3z"/>'],
      heart: ["Trái tim", '<path d="M12 20s-8-4.8-8-10.4A4.4 4.4 0 0 1 12 7a4.4 4.4 0 0 1 8 2.6C20 15.2 12 20 12 20z"/>'],
      bolt: ["Tia sét", '<path d="M13 2.5 4.5 13.5H12l-1 8 8.5-11H12z"/>'],
      bell: ["Chuông", '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 21h4"/>'],
      flag: ["Cờ", '<path d="M5 21V4M5 4.5h11.5l-2 4 2 4H5"/>'],
      rocket: ["Tên lửa", '<path d="M12 2.5c3 2.2 4.5 5.4 4.5 9.5L15 16H9l-1.5-4c0-4.1 1.5-7.3 4.5-9.5z"/><circle cx="12" cy="9.5" r="1.8"/><path d="M7.5 12 4.5 15v3.5l4-2M16.5 12l3 3v3.5l-4-2M10.5 19.5l1.5 2 1.5-2"/>'],
      coffee: ["Cà phê", '<path d="M4.5 9h12v6a4.5 4.5 0 0 1-4.5 4.5H9A4.5 4.5 0 0 1 4.5 15z"/><path d="M16.5 10.5H18a2.5 2.5 0 0 1 0 5h-1.5M8 3.5V6M11.5 3.5V6"/>'],
    }],
  ];

  const ICONS = {};
  for (const [, , icons] of GROUPS) Object.assign(ICONS, icons);

  const name = (icon) => (typeof icon === "string" && icon[0] === "@" && ICONS[icon.slice(1)] ? icon.slice(1) : null);

  function svg(key) {
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24");
    s.setAttribute("class", "sk deck-svg");
    s.setAttribute("aria-hidden", "true");
    s.innerHTML = ICONS[key][1];
    return s;
  }

  // Fills a .deck-icon span: a drawing for "@name", the text otherwise
  function fill(span, icon, fallback = "●") {
    span.textContent = "";
    const key = name(icon);
    if (key) span.append(svg(key));
    else span.textContent = icon && icon[0] !== "@" ? icon : fallback;
    return span;
  }

  const entry = (key) => ({ id: "@" + key, title: ICONS[key][0] });

  window.DeckIcons = {
    // For the picker: [{ id, title, icons: [{ id: "@name", title }] }]
    groups: GROUPS.map(([id, title, icons]) => ({ id, title, icons: Object.keys(icons).map(entry) })),
    list: Object.keys(ICONS).map(entry),
    groupOf: (icon) => GROUPS.find(([, , icons]) => name(icon) in icons)?.[0] || null,
    isDrawn: (icon) => !!name(icon),
    svg: (icon) => (name(icon) ? svg(name(icon)) : null),
    fill,
  };
})();
