# Handshake cho Android

App Android (Kotlin, không dùng thư viện ngoài) bọc giao diện điện thoại mà PC phục vụ (`src/ios`, cùng trang với iPhone) trong một WebView, và thêm những thứ trang web không làm được:

- **Cắm cáp USB**: khi bật Gỡ lỗi USB, PC tự mở app qua cáp kèm mã ghép nối (`http://127.0.0.1:7420/?k=…&lan=<ip:port>`). App nhớ địa chỉ Wi‑Fi riêng, rút cáp thì tự về Wi‑Fi (theo broadcast `USB_STATE`), cắm lại thì tự sang cáp. Xem README chính, mục *Cắm cáp USB*.
- **Phát màn hình thật lên PC** (Phone Cast): Android hỏi quyền ghi màn hình, app nén bằng MediaCodec (H.264 phần cứng, cạnh dài tối đa 1920 px, tối đa 60 fps) trong foreground service và gửi trên một WebSocket riêng tới hub (role `feed`), qua Wi‑Fi hay qua cáp đều được. Chuyển sang app khác vẫn phát; dừng bằng nút **Dừng** ở thông báo hoặc trên PC. Xoay máy thì hình xoay theo.
- **Tự tìm PC trong Wi‑Fi**: gửi UDP broadcast `HANDSHAKE?` tới cổng 7420–7425, PC trả lời tên và cổng. Chỉ cần nhập **mã ghép nối** 8 ký tự (trang Tổng quan trên PC) một lần, app nhớ lại.
- Mở thẳng **link từ mã QR** (`http://<ip>:7420/?k=…`) bằng app thay vì Chrome, hoặc dán link vào ô địa chỉ.
- **Nút âm lượng** của điện thoại chỉnh âm lượng PC khi đang mở Controller.
- **Micro cho Butz** (trợ lý giọng nói): giữ nút 🎙 trong Controller, app thu âm native 16 kHz và gửi về PC (WebView trên trang http không được dùng `getUserMedia`). Lần đầu app xin quyền Micro.
- Rung khi bấm phím; núm âm lượng, thanh độ sáng và thanh tua nhạc có **nấc rung** nhẹ mỗi 2 %, mạnh hơn ở mỗi 10 % và chặn ở hai đầu. Máy có motor tốt (Pixel…) dùng primitive `TICK`/`CLICK`, máy khác dùng xung ngắn có cường độ riêng, nên vẫn rung cả khi tắt *Rung khi chạm* của hệ thống.
- **Luôn sáng như Stream Deck**: khi app đang mở, màn hình không tắt; sau **1 phút** không chạm thì tự dịu xuống **5 %**, chạm hay bấm phím là sáng lại **30 %** (lúc thao tác cũng chỉ sáng 30 %). Tắt bằng cài đặt *Giữ màn hình điện thoại sáng* trên PC (khi tắt, app chỉ giữ sáng lúc đang dùng Controller, màn hình phụ hay phát hình).
- Nút **Back**: thoát Controller hoặc dừng phiên trước, rồi mới thoát app.

Không có app vẫn dùng được: mở Chrome trên Android, quét QR trên PC, rồi Menu ⋮ → *Thêm vào màn hình chính*.

## Cài lên điện thoại

1. Chép `dist\Handshake-android.apk` sang điện thoại (cáp USB, Zalo/Telegram gửi cho chính mình, Google Drive…).
2. Mở file trên điện thoại, cho phép *Cài ứng dụng không rõ nguồn gốc* cho app đang mở file nếu được hỏi.
3. Mở **Handshake**, chọn PC trong danh sách, nhập mã ghép nối trên trang Tổng quan của PC.

APK ký bằng khoá debug của máy build. Build lại trên cùng máy thì cài đè được, giữ nguyên PC đã ghép nối; build ở máy khác thì phải gỡ bản cũ trước.

## Build

Không cần Android Studio. Bộ công cụ nằm gọn trong một thư mục cạnh project (`..\android-toolchain`: JDK 17, Android SDK platform 35 + build-tools 34, Gradle 8.10), không cài gì vào hệ thống:

```bash
npm run android:build
```

Ra `dist\Handshake-android.apk`. Script ở `tools/build-android.ps1`, đổi thư mục công cụ bằng `-Toolchain <đường dẫn>`.

Hoặc build trên GitHub Actions (`.github/workflows/android.yml`): push thay đổi trong `android-app/` hoặc chạy workflow **Android APK** bằng tay, rồi tải artifact **Handshake-android-apk**.

## Cấu trúc

```
app/src/main/
  java/app/handshake/android/MainActivity.kt   WebView, cầu nối JS (window.HandshakeAndroid), phím âm lượng, Back
  java/app/handshake/android/Discovery.kt      tìm PC qua UDP broadcast
  java/app/handshake/android/ScreenCastService.kt  Phone Cast: MediaProjection → MediaCodec H.264 → hub, điều tiết bằng ack
  java/app/handshake/android/HubSocket.kt      WebSocket tối giản (không thư viện) cho luồng hình
  assets/connect.html                          màn hình chọn PC + nhập mã
  res/                                         icon, theme màu nền kính
```

Cầu nối `window.HandshakeAndroid` mà web client dùng: `deviceName()`, `setCaptureVolumeKeys(on)`, `vibrate(ms)`, `haptic("tick"|"major"|"stop")` (nấc của núm xoay và thanh trượt), `setKeepScreenOn(on)`, `setAlwaysOn(on)`, `chooseServer()`, cùng `discover()`, `connect(address, code)`, `reconnect()`, `saved()`, `lastError()` cho trang chọn PC, `startScreenCast(json)` / `stopScreenCast()` cho Phone Cast. App gọi lại `window.hsHardwareKey("volume_up"|"volume_down")`, `window.hsBack()` và `window.hsCast("live"|"stopped"|"denied"|"error", text)`.
