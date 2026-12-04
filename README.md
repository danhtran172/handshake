# Handshake – PC ⇄ điện thoại

Bản PC (Windows, Electron), kèm web client cho điện thoại (iPhone Safari, Android Chrome), app Android, và khung app iOS native.

Ba tính năng chính, ngang hàng nhau, mỗi tính năng một trang trên thanh bên của app PC:

| Tính năng | Trạng thái bản này |
|---|---|
| **1. Màn hình điện thoại ⇄ PC** | |
| · Điện thoại làm màn hình phụ (PC → điện thoại, chạm để điều khiển) | ✅ Chạy: WebRTC H.264, tự chuyển sang JPEG nếu cần, cảm ứng → chuột Windows |
| · Phát màn hình điện thoại lên PC (điện thoại → PC) | ✅ Phía PC nhận/hiển thị/chụp/quay xong. **App Android phát màn hình thật** (MediaProjection, H.264 phần cứng), qua Wi‑Fi hoặc cáp. Trình duyệt chỉ phát được **màn hình demo** (không cho quay màn hình). iPhone: app iOS dùng ReplayKit |
| · Đường truyền | ✅ Wi‑Fi: WebRTC (H.264, bỏ bộ đệm chống giật để trễ thấp). Cáp USB hoặc mạng chặn WebRTC: **H.264 qua TCP** (WebCodecs trên socket của hub), cả hai chiều. JPEG là đường cuối. Không gửi nhiều điểm ảnh hơn màn hình điện thoại có |
| · Chỉ gửi một cửa sổ | ✅ Trang **Màn hình phụ** → **Một cửa sổ**: chọn cửa sổ (có ảnh xem trước), điện thoại chỉ thấy cửa sổ đó kể cả khi bị che. Chạm trên điện thoại tính theo khung cửa sổ, cửa sổ tự được đưa lên trước khi bấm |
| · Tiết kiệm pin | ✅ Cài đặt **Tiết kiệm pin** (bật sẵn): màn hình đứng yên 3 giây thì giảm còn 5 fps (JPEG: ngừng gửi), chạm hoặc hình đổi là về lại ngay. Mạng yếu (mất gói, trễ, thiếu băng thông) thì tự hạ 1–3 mức bitrate/độ phân giải/fps, mạng ổn lại thì tự nâng |
| **2. Double Taskbar** (chỉ PC) | 🧪 Thử nghiệm: icon pin đổi màu ở khay hệ thống, bảng mở trên taskbar của từng màn hình. Bật/tắt ở trang **Double Taskbar** |
| **3. Controller** (điện thoại điều khiển PC) | ✅ Bốn chế độ: **Touchpad**, **Bàn phím** (gõ được tiếng Việt), **Nút** (lưới cố định kiểu Stream Deck, 4–15 ô: mở app/file/link, phím tắt, tắt/bật mic, đổi scene/ghi hình/livestream OBS, chạy script PowerShell/CMD, media; ở trang **Hand Deck** trên PC chọn từ thư viện 24 nút có sẵn hoặc tự tạo, rồi kéo vào ô), **Media** (núm xoay âm lượng và độ sáng từng màn hình, phát/dừng/chuyển bài/tua, bài đang phát kèm ảnh bìa) |
| **Butz** (trợ lý giọng nói trong Controller) | ✅ Giữ nút 🎙 trên điện thoại rồi nói (hoặc gõ): Handshake chuyển lệnh cho **app Butz** chạy riêng trên PC qua MCP (`/remote`), Butz làm mà không mở cửa sổ nào trên PC rồi trả lời về điện thoại. Xem [Butz](#butz-trợ-lý-giọng-nói) |
| **Cắm cáp USB** | ✅ Android: cắm cáp là tự kết nối, không cần Wi‑Fi hay mã ghép nối: PC thấy điện thoại qua `adb`, nối đường hầm qua cáp và tự mở Handshake trên điện thoại. Màn hình phụ và phát lên PC đều chạy qua cáp (H.264 qua TCP). Rút cáp thì app Android tự về Wi‑Fi. Cần bật Gỡ lỗi USB, cài adb một lần: `npm run usb:setup`. iPhone (app native): qua usbmux của iTunes/Apple Devices, không cần điểm truy cập cá nhân |
| Android | ✅ Web client chạy trên Chrome Android. App Android (`android-app/`) tự tìm PC trong Wi‑Fi, nút âm lượng của máy chỉnh âm lượng PC. Build bằng GitHub Actions |
| Giao diện kính (kiểu Apple) giống nhau hai bên | ✅ Một design system `src/shared/glass.css` cho PC, web điện thoại và mockup: kính mờ, viền kim loại cắt kim cương, 3 theme Bạc / Champagne / Titan |
| Đồng bộ hai bên | ✅ State chung: cài đặt, phiên, thống kê. Đổi ở đâu cũng cập nhật ngay ở bên kia. Cài đặt và mã ghép nối được lưu lại |

## Chạy

```bash
npm install
```

```bash
npm start
```

- Trên PC: trang **Tổng quan** có mã QR.
- Trên iPhone (cùng Wi‑Fi): mở Camera, quét QR, mở bằng Safari.
  - Nên chọn Chia sẻ → **Thêm vào MH chính** để chạy toàn màn hình như một app.
  - Mã ghép nối được lưu, nên lần sau iPhone tự kết nối lại.
- Trên Android: quét QR bằng Camera/Google Lens, mở bằng Chrome. Hoặc cài app Android (xem bên dưới): app tự tìm PC, chỉ cần nhập mã ghép nối.
- Android qua cáp USB: xem [Cắm cáp USB](#cắm-cáp-usb-android).
- Thử không cần điện thoại: bấm **Xem thử phía điện thoại** ở góc dưới bên trái, app mở một cửa sổ giả lập.
- Xem mockup app iOS: bấm **Mockup app iOS**, hoặc mở `http://<ip-pc>:7420/mockup`.
- Lần đầu chạy, Windows Firewall sẽ hỏi quyền mạng: chọn **Private network** (cần cho cả việc app Android tìm thấy PC).

Tạo shortcut **Handshake** trên Desktop và Start Menu (icon riêng, mở thẳng app, không hiện cửa sổ console):

```bash
npm run shortcut
```

Nếu đổi `src/ios/icon.svg`, chạy `npm run icon` để tạo lại `assets/icon.ico` rồi tạo lại shortcut. Nếu chuyển thư mục project thì cũng chạy lại `npm run shortcut`.

Tuỳ chọn khi chạy:

- `npm run dev`: mở DevTools.
- `npx electron . --verbose`: in log renderer, bật `GET /debug/snapshot?page=home|display|mirror|settings` (chỉ localhost) để chụp cửa sổ.
- `npm run snapshot`: chụp trang Tổng quan ra `captures/ui-pc.png` rồi thoát.

## Build bản cài đặt (Windows)

Làm theo cách đóng gói của QuestLog: Velopack (`vpk`) + bộ cài chọn thư mục `Handshake-Setup.exe`.

```bash
npm run release                 # version lấy từ package.json
npm run release -- -Upload      # đóng gói + phát hành lên github.com/danhtran172/handshake-releases
```

Cần: `vpk` (`dotnet tool install -g vpk`), .NET SDK 10. Kết quả ở `.artifacts/release/releases/`:

- `Handshake-Setup.exe`: bộ cài cho người dùng, hỏi thư mục cài (mặc định `%LOCALAPPDATA%\Handshake`), tự cài .NET 10 Desktop Runtime nếu thiếu, tạo shortcut Desktop + Start Menu.
- `Handshake-win-Setup.exe` (cài thẳng, không hỏi), `Handshake-win-Portable.zip`, `*.nupkg` + `releases.win.json` (cho cập nhật).

Script (`tools/release.ps1`) đóng gói Electron bằng `tools/package-app.js`, publish `hs-engine` và `hs-taskbar` vào `resources/app/engine/bin` và `resources/app/taskbar/bin`, kèm `dist/Handshake-android.apk` và `adb/` nếu có (chạy `npm run android:build` / `npm run usb:setup` trước), rồi chặn nếu gói lẫn file `.pdb` hay giá trị bí mật từ `%APPDATA%\Handshake`. Đổi version: `npm version 0.2.0 --no-git-tag-version`. Bộ cài nằm ở `installer/` (WPF, .NET Framework 4.8).

## Hai tính năng hoạt động thế nào

```
                        ┌──────────── PC (Electron) ─────────────┐
 iPhone Safari          │ main: HTTP + WebSocket hub :7420        │
 ───────────────        │   - phục vụ src/ios + src/shared        │
 ws /ws  ◄──────────────┤   - state chung (settings/session/...)  │
   state, signal        │   - chuyển tiếp tín hiệu WebRTC          │
   input (chạm)  ──────►│   - input → SendInput (PowerShell)      │
                        │ renderer (cửa sổ PC):                   │
 WebRTC media  ◄═══════►│   - getDisplayMedia → WebRTC/JPEG       │
                        │   - nhận WebRTC từ iPhone → <video>     │
                        └─────────────────────────────────────────┘
```

**Màn hình phụ (`session.mode = "display"`)**
1. Một trong hai bên gửi `session.start`. Server phát state mới cho cả hai.
2. Cửa sổ PC chụp màn hình đã chọn (`setDisplayMediaRequestHandler` chọn đúng màn hình, không hiện hộp chọn), rồi tạo **offer WebRTC** gửi sang iPhone. Ưu tiên H.264 vì iPhone giải mã bằng phần cứng.
3. Điện thoại nối qua cáp USB thì bỏ qua WebRTC (cáp chỉ chở TCP), dùng ngay **H.264 qua TCP**: cửa sổ PC nén bằng WebCodecs (phần cứng, chế độ realtime), gửi từng khung qua WebSocket của hub, điện thoại giải mã bằng `VideoDecoder` rồi vẽ lên canvas. Trên Wi‑Fi, nếu sau 6 giây WebRTC chưa kết nối thì cũng chuyển sang đường này. Thiết bị không có WebCodecs thì dùng **JPEG qua WebSocket**, mỗi lần chỉ một khung đang bay (kiểu ACK của spacedesk).
   - Điều tiết của H.264 qua TCP: điện thoại báo `ack` cho mỗi khung đã vẽ; tối đa khoảng 60 ms khung được đang bay, khung thừa bị bỏ **trước khi nén**, nên luồng không bao giờ cần khung khoá để hồi lại và độ trễ không dồn.
   - Mọi đường đều không gửi lớn hơn màn hình điện thoại (màn PC 2560×1440 sang máy 2400×1080 thì gửi cỡ máy).
4. Chạm trên iPhone gửi `{ t: "input", action, x, y }` với toạ độ chuẩn hoá 0..1. Main đổi sang pixel vật lý của màn hình đích rồi bơm chuột qua `SetCursorPos`/`mouse_event`.
   - 1 ngón chạm = click.
   - Giữ rồi kéo = kéo thả.
   - 2 ngón = cuộn.
   - 2 ngón chạm = chuột phải.
   - Chế độ **Bàn di**: điều khiển con trỏ tương đối như trackpad.

**Phát lên PC (`session.mode = "mirror"`)**
- iPhone tạo offer WebRTC, PC trả answer và hiện video trong khung điện thoại. Khung tự theo tỉ lệ và hướng của video.
- PC có các nút: Xoay, Chụp màn hình (lưu vào `Ảnh\Handshake`), Quay video (`.webm`), Toàn màn hình.
- Bản web phát một canvas demo: WebRTC trên Wi‑Fi, H.264 qua TCP khi nối qua cáp hoặc WebRTC hỏng.
- **App Android phát màn hình thật**: Android hỏi quyền ghi màn hình, app nén bằng MediaCodec (H.264 phần cứng, tối đa 1920 px cạnh dài, 60 fps) trong một foreground service, gửi trên socket riêng (`feed`) tới hub, cửa sổ Phone Cast hiện như mọi luồng H.264 qua TCP. Chuyển sang app khác vẫn phát; dừng ở thông báo hoặc trên PC. Xoay máy thì hình xoay theo.
- App iOS dùng **ReplayKit Broadcast Upload Extension** với `hs-engine mirror`.

## Cắm cáp USB (Android)

Cắm cáp là dùng được, không cần chung Wi‑Fi, không quét QR, không nhập mã. Qua cáp thì độ trễ thấp và ổn định hơn Wi‑Fi.

Làm một lần:

1. Trên PC, tải adb (Android platform-tools, khoảng 15 MB, vào thư mục `adb/`, không cài gì vào hệ thống). Bỏ qua nếu máy đã có Android SDK: Handshake tự tìm trong `..\android-toolchain`, `ANDROID_HOME`, `%LOCALAPPDATA%\Android\Sdk` và `PATH`.

   ```bash
   npm run usb:setup
   ```

2. Trên điện thoại bật **Tuỳ chọn cho nhà phát triển** (Cài đặt › Thông tin điện thoại › bấm 7 lần vào *Số hiệu bản tạo*), rồi bật **Gỡ lỗi USB**.
3. Cắm cáp, mở khoá điện thoại, bấm **Cho phép** ở hộp thoại *Cho phép gỡ lỗi USB?* (nên tích *Luôn cho phép từ máy tính này*).

Từ đó, mỗi lần cắm cáp:

- PC thấy điện thoại ngay (`adb track-devices`), chạy `adb reverse tcp:7420 tcp:<cổng USB>` để `127.0.0.1:7420` trên điện thoại đi thẳng qua cáp tới PC.
- Bật **Tự mở trên điện thoại** (thẻ *Cắm cáp USB* ở trang Tổng quan, bật sẵn) thì PC mở Handshake trên điện thoại kèm mã ghép nối: app Android nếu đã cài, không thì trình duyệt. Trên trình duyệt, `127.0.0.1` được tính là trang an toàn nên micro cho Butz dùng được mà không cần bản HTTPS.
- App Android nhớ địa chỉ Wi‑Fi của PC riêng: rút cáp thì tự chuyển về Wi‑Fi, cắm lại thì tự chuyển sang cáp. Mở app khi đang cắm cáp thì app thử cáp trước.
- Thẻ *Cắm cáp USB* có nút **Mở trên điện thoại**, và **Cài app** (cài `dist\Handshake-android.apk` qua cáp) khi điện thoại chưa có app.
- Trong danh sách điện thoại, máy nối qua cáp có nhãn **Cáp USB**.

- Qua cáp, **cả hai chiều** đều chạy: màn hình phụ (PC → điện thoại) và Phone Cast (điện thoại → PC), bằng H.264 qua TCP (WebRTC cần UDP, cáp không chở được). Trên trang điện thoại, số liệu ghi `H.264 TCP`.

Phía PC: `src/main/usb.js` (theo dõi adb, `adb reverse`, mở app). Hub nghe thêm một cổng chỉ trên `127.0.0.1` (7425) cho đường cáp; client từ cổng này không bao giờ được coi là cửa sổ PC.

### iPhone qua cáp (app native)

Safari không đi qua cáp được, nhưng app iOS native thì được, không cần bật Điểm truy cập cá nhân:

- PC cần **iTunes** hoặc **Apple Devices** (có sẵn dịch vụ Apple Mobile Device, `127.0.0.1:27015`). Cắm cáp, chọn **Tin cậy** trên iPhone.
- App iOS nghe cổng 7440 (màn hình phụ), extension phát màn hình nghe cổng 7441, chỉ trên loopback của iPhone. `src/main/usbmux.js` mở kết nối tới các cổng đó qua cáp và nối với `hs-engine host` (7430) / `hs-engine mirror` (7432) trên PC.
- Màn hình phụ: bật engine host ở trang **Hiệu năng**, mở app trên iPhone là hình hiện ngay (PC thử lại mỗi 2 giây). Đóng hình trên iPhone thì app không tự mở lại; bấm **PC qua cáp USB** để nối lại.
- Phát lên PC: chạy `npm run engine:mirror`, bấm nút phát trong app.
- Thẻ *Cắm cáp USB* trên PC hiện iPhone đang cắm và đường nào đang nối.

## Controller

Trên điện thoại chọn **Controller**. Màn hình này không cần cửa sổ PC phát hình, nên dùng song song được với phiên màn hình phụ của máy khác.

Xoay máy thoải mái: khi xoay ngang, touchpad chiếm cả chiều cao với cột nút Trái/Giữa/Phải bên phải, còn Bàn phím và Media chia hai cột (núm xoay tự co theo chiều cao còn lại). Máy tính bảng cũng dùng bố cục hai cột. Xoay giữa lúc đang kéo thả hay đang vặn núm thì app tự nhả ra, để PC không bị kẹt chuột.

| Chế độ | Làm gì |
|---|---|
| Touchpad | 1 ngón di chuột (có gia tốc), chạm = click, 2 ngón cuộn, chạm 2 ngón = chuột phải, chạm 3 ngón = chuột giữa, chạm 2 lần rồi giữ = kéo thả. Nút Trái/Giữa/Phải giữ được, thanh cuộn ở mép, chỉnh tốc độ. PC có touchpad chính xác (Precision Touchpad) thì làm theo cài đặt Touchpad của Windows: chạm/vuốt 3-4 ngón, chụm 2 ngón để zoom, chiều cuộn, tắt chạm, tốc độ con trỏ |
| Bàn phím | Gõ bằng bàn phím của điện thoại: ô nhập được so với phần đã gửi, nên gợi ý, tự sửa và bộ gõ tiếng Việt đều đúng (PC nhận ký tự Unicode qua `SendInput`). Ctrl/Alt/Shift/Win bấm 1 lần cho phím kế tiếp, giữ lâu để khoá (vd. giữ Alt rồi bấm Tab nhiều lần). Mũi tên, Home/End, F1–F12, các phím tắt hay dùng |
| Media | Núm xoay: âm lượng loa mặc định (Core Audio), độ sáng từng màn hình (DDC/CI cho màn hình rời, WMI cho màn hình laptop). Bài đang phát lấy từ bảng điều khiển media của Windows (Spotify, YouTube trên trình duyệt, Media Player…): tên, ca sĩ, app, ảnh bìa, thời gian; phát/dừng, bài trước/sau, kéo để tua |

### Butz (trợ lý giọng nói)

Butz là app riêng trên PC (thư mục `Butz_Assistant`): nghe hiểu, chạy lệnh, model, agent đều nằm ở đó. Handshake không còn bản Butz nhúng; điện thoại ra lệnh **thẳng cho app Butz** qua Handshake, và Butz làm mà **không mở cửa sổ nào trên PC** (không orb, không khung chat, không đọc to trên PC).

Trên điện thoại, ở bất kỳ tab nào của Controller: **giữ nút 🎙** ở góc trên, nói, rồi buông tay. Ở tab Bàn phím thì Butz gõ lại đúng câu bạn nói (đọc chính tả), còn ở các tab khác thì Butz hiểu câu đó thành lệnh. Điện thoại hiện và đọc to câu trả lời; tắt đọc bằng nút 🔊 trong bong bóng. Câu nào Butz giao cho agent (OpenClaw) thì điện thoại chờ và hiện luôn câu trả lời của agent.

Cách nối:

- App Butz bật MCP server `butz-pc` trên `127.0.0.1` (cổng trong Butz Console, mặc định 18790). Ngoài `/mcp` cho agent, nó có thêm endpoint **Butz Remote** `/remote` với token riêng, đổi mỗi lần Butz mở, ghi vào `%APPDATA%\Butz\remote.json`.
- Handshake (`src/main/butz-link.js`) đọc file đó rồi gọi tool MCP: `command {text}` cho lệnh gõ, `hear {audio, mode}` cho đoạn ghi âm 16 kHz (tối đa 30 giây), `link {phones}` để Butz biết có điện thoại nào đang nối (cho “tìm điện thoại”, gửi chữ sang điện thoại).
- Những gì Butz gửi điện thoại sau đó (hẹn giờ đến hạn, “tìm điện thoại”, gọi điện, nhắn tin, gửi chữ/link) đi qua luồng sự kiện của cùng endpoint (`GET /remote`, SSE), rồi Handshake chuyển tới mọi điện thoại.
- Butz chưa chạy mà điện thoại gọi thì Handshake tự mở Butz bằng `--hidden` (không mở Console), chờ tối đa 30 giây. Cần mở app Butz ít nhất một lần để có `remote.json`.
- Lệnh từ điện thoại hiện trong lịch sử của Butz Console với dấu 📱.

Cài đặt Butz (model Whisper, Gemma, OpenClaw, “Butz ơi” trên micro PC, phím tắt, giọng đọc) nằm trong Butz Console, xem README của Butz. Thư mục `dex/` cũ (khoảng 5 GB model) không còn dùng; Butz có thể hard-link model từ đó (`tools/setup-models.ps1 -From ..\Handshake_Project\dex`), sau đó xoá được.

- Micro trên điện thoại: **app Android** thu âm native (lần đầu xin quyền Micro). **Trình duyệt** (Safari, Chrome) chỉ cho dùng micro trên trang HTTPS, nên PC chạy thêm bản HTTPS ở cổng 7443 với chứng chỉ tự ký. Mở trang http rồi bấm 🎙, Butz sẽ đưa link sang bản HTTPS. Trình duyệt báo “không riêng tư” thì chọn *Hiển thị chi tiết → Truy cập trang web* (Safari) hoặc *Nâng cao → Tiếp tục* (Chrome), chỉ cần làm một lần.
- Trang **Butz** trên PC: Butz đã kết nối chưa, nút mở Butz Console, ô gõ thử lệnh, và các lệnh gần nhất.

Phía PC:
- `src/main/butz-link.js`: nối tới app Butz (MCP `/remote`, luồng sự kiện SSE, tự mở Butz ẩn). `src/main/cert.js`: chứng chỉ HTTPS tự ký.
- `src/main/input.js`: chuột tương đối, phím ảo, gõ Unicode (một tiến trình PowerShell + C#, như phần chạm).
- `src/main/system.js` + `system.ps1`: âm lượng, độ sáng, phiên media. Chỉ hỏi Windows khi có điện thoại đang mở Controller (âm lượng và nhạc mỗi giây, độ sáng mỗi 15 giây). Lệnh xoay núm được gộp lại khi lệnh trước chưa xong, nên DDC/CI chậm cũng không bị dồn.
- Trang **Controller** trên PC: điện thoại nào đang làm remote, âm lượng, độ sáng và bài đang phát.

## Giới hạn hiện tại

- **Màn hình mở rộng thật** cần driver màn hình ảo trên Windows, ví dụ *Virtual Display Driver* (mã nguồn mở). Khi đó màn hình mới hiện trong sơ đồ ở trang Màn hình phụ. Không có driver thì iPhone hiển thị bản sao một màn hình đang có.
- **Máy khoá màn hình thì Windows trả khung đen** cho mọi cách chụp. Đây là hành vi của hệ điều hành.
- Safari chỉ cho WebRTC/WebSocket không mã hoá (`http`/`ws`) trong LAN. Các API cần HTTPS (micro cho Butz) dùng bản HTTPS tự ký ở cổng 7443. Clipboard và camera chưa dùng.
- Chưa có xác thực ngoài mã 8 ký tự trong QR. Chỉ nên dùng trong mạng tin cậy. Controller điều khiển được bàn phím và chuột của PC, nên càng cần giữ kín mã này.
- Cắm cáp USB với Android cần bật Gỡ lỗi USB; với iPhone chỉ app native dùng được (web không đi qua cáp). Một số hãng (Samsung, Xiaomi…) cần driver USB của hãng trên Windows thì adb mới thấy máy. Công cụ khác dùng adb bản khác (scrcpy, Android Studio) có thể khởi động lại adb server, Handshake tự theo lại sau vài giây.
- Windows không cho phần mềm thường bơm phím/chuột vào cửa sổ chạy quyền Administrator (UIPI) và màn hình khoá, kể cả Win+L.
- Độ sáng màn hình rời cần màn hình hỗ trợ DDC/CI (thường bật trong menu của màn hình). Một số dock/cáp chuyển không chuyển tiếp DDC/CI.

## Cấu trúc

```
src/
  main/      main.js (Electron), server.js (HTTP+WS hub, tìm PC qua UDP), usb.js (cắm cáp Android: adb), usbmux.js (cắm cáp iPhone),
             input.js (SendInput), system.js + system.ps1
             (âm lượng, độ sáng, media), butz-link.js (nối tới app Butz), cert.js, engine.js, taskbar.js, preload.js
  renderer/  cửa sổ PC: index.html, app.js, remote.js, taskbar.js, pc.css
  ios/       web client điện thoại (iPhone + Android): index.html, ios.js, remote.js, dex.js, ios.css, manifest; mockup.html
  shared/    glass.css (design system), ui.js (cài đặt dùng chung), state.js, client.js, rtc.js, wsvideo.js (H.264 qua TCP)
docs/        spacedesk-protocol.md, airserver-analysis.md (tài liệu reverse)
taskbar/     Double Taskbar (C#/WPF): xem taskbar/README.md
android-app/ app Android (Kotlin, WebView): xem android-app/README.md
installer/   bộ cài Handshake-Setup.exe (WPF, chọn thư mục cài)
tools/       release.ps1, package-app.js, setup-adb.ps1, build-android.ps1, create-shortcut.ps1
captures/    ảnh chụp giao diện
```

### Message WebSocket (`/ws`, JSON)

| Hướng | Message |
|---|---|
| client → server | `hello {role:"pc"\|"ios", platform:"ios"\|"android"\|"web", token, name, model, caps {webrtc, captureStream, webcodecs, encoder, nativeCast, screen}}` (mọi điện thoại dùng role `ios`; `hello {role:"feed", token, device}` là socket thứ hai của một điện thoại, app Android gửi màn hình thật trên đó), `remote.open`, `remote.close`, `remote {kind:"move"\|"button"\|"scroll"\|"key"\|"text"\|"volume"\|"mute"\|"brightness"\|"media"\|"deck"\|"spotify"\|"dex", ...}` (Butz: `op:"start" {mode:"command"\|"dictate"}`, `"end"`, `"cancel"`, `"text" {text}`), `set {path:"settings.x", value}`, `session.start {mode, deviceId?, displayId?}`, `session.stop`, `session.status {status, transport, error}`, `display.select {displayId}`, `stats {...}`, `signal {to, data}`, `input {...}`, `ack`, `rename {name}` |
| server → client | `welcome {id, state}`, `state {state}`, `signal {from, data}`, `ack`, `error {message}`, `remote.state {volume?, monitors?, media?, dex?}` (chỉ gửi cho máy đang mở Controller; ảnh bìa chỉ gửi khi đổi bài), `remote.dex {stage:"heard"\|"done", text, ok, say, lang, followup?, confirm?}`, `butz {op:"notify", kind, label, say, lang}` / `{op:"ring"}` / `{op:"text", text}` / `{op:"call", name, number}` / `{op:"sms", name, number, text}` (Butz tới mọi điện thoại, màn nào cũng hiện) |
| UDP cùng cổng | điện thoại gửi `HANDSHAKE?`, PC trả `{handshake:1, name, port, addresses}` (không kèm mã ghép nối) |
| binary | khung JPEG: PC → server → iPhone của phiên; khung H.264 (`src/shared/wsvideo.js`: 12 byte đầu `0x48`, cờ khoá, số khung, giờ gửi, rồi Annex B): PC → điện thoại (màn hình phụ) hoặc điện thoại/feed → cửa sổ Phone Cast; PCM 16 kHz mono Int16: điện thoại đang giữ nút Butz → server |
| signal của H.264 qua TCP | bên gửi: `{transport:"stream"}`, `{stream:{codec, width, height}}`; bên nhận: `{ack:n}` mỗi khung đã vẽ, `{key:1}` xin khung khoá, `{failed}` không giải mã được |

## Engine native (120 fps)

`engine/` là engine stream viết bằng C# (.NET 10): chụp màn hình bằng GPU, nén phần cứng chế độ độ trễ thấp, chạy nhiều đường truyền và tự chuyển đường khi một đường chết. Có kèm client test trên Windows để đo fps và độ trễ thật. Trang **Hiệu năng** trong app chạy đo bằng một nút bấm.

```bash
npm run engine:build
```

```bash
npm run engine:bench
```

Kết quả, kiến trúc và giao thức nằm trong [engine/README.md](engine/README.md). Tóm tắt:
- Đạt 118–119 fps ở 2556×1179, độ trễ p50 khoảng 7 ms khi GPU AMD chạy đủ xung.
- Rút cáp giữa chừng thì hình chỉ khựng khoảng 30–40 ms.
- Muốn 120 fps *ổn định* cần NVENC trên RTX 4060 (bước tiếp theo).

## Double Taskbar

`taskbar/` là Double Taskbar (C# .NET 10, WPF), trước là project riêng, nay là một trong ba tính năng chính của Handshake:
- Trang **Double Taskbar** trên thanh bên: bật thì Handshake chạy `hs-taskbar.exe --hosted` ở nền, tắt Handshake thì nó tắt theo. Lựa chọn bật/tắt được lưu trong `handshake.json`, không đồng bộ sang điện thoại.
- Đang chạy thì có icon pin đổi màu theo mức sạc ở khay hệ thống (máy không có pin thì không hiện).
- Nút **Mở bảng taskbar** mở cửa sổ của Double Taskbar: mỗi taskbar một nút, bấm để mở bảng ngay trên taskbar đó.

```bash
npm run taskbar:build
```

```bash
npm run taskbar:test
```

Chi tiết xem [taskbar/README.md](taskbar/README.md).

## App Android

`android-app/` là app Kotlin bọc web client trong WebView, thêm: tự tìm PC trong Wi‑Fi (chỉ nhập mã ghép nối một lần), mở link QR bằng app, nút âm lượng của điện thoại chỉnh âm lượng PC khi đang ở Controller, rung, giữ màn hình sáng. **GitHub Actions** (`.github/workflows/android.yml`) build ra `app-debug.apk` cài được ngay. Chi tiết xem [android-app/README.md](android-app/README.md).

Không cài app vẫn dùng được: Chrome trên Android quét QR trên PC, rồi Menu ⋮ → *Thêm vào màn hình chính*.

## App iOS native (build không cần Mac)

`ios-app/` là khung app Swift: app chính làm màn hình phụ, cùng một Broadcast Upload Extension phát màn hình iPhone lên PC.
- Project mô tả bằng XcodeGen.
- **GitHub Actions** (`.github/workflows/ios.yml`) build ra `.ipa` chưa ký.
- Ký và cài từ Windows bằng **Sideloadly**.

Hướng dẫn và trạng thái chi tiết xem ở [ios-app/README.md](ios-app/README.md).

Phía PC nhận màn hình iPhone:

```bash
npm run engine:mirror
```

## Bước tiếp theo

1. App iOS native:
   - Build lần đầu trên GitHub Actions.
   - Đo trên iPhone thật.
   - Thêm âm thanh và xoay hình cho luồng phát lên PC.
   - Thêm Live Activity khi đang phát.
2. Tích hợp và tự cài driver màn hình ảo, đặt độ phân giải đúng tỉ lệ iPhone.
3. Đóng gói Windows bằng installer Win32 thường, không đóng gói Store/UWP. App Store bị loopback isolation (xem `docs/airserver-analysis.md`).
