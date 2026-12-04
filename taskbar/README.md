# Double Taskbar (một tính năng chính của Handshake)

Viết bằng C# (.NET 10, WPF). Trước là project riêng, nay nằm trong Handshake và được app Electron bật/tắt từ trang **Double Taskbar** (thanh bên).

Taskbar phụ của Windows 11 chỉ có nút Start, ứng dụng, đồng hồ và chuông. Double Taskbar đặt lên **mỗi taskbar phụ** một thanh nhỏ, ngay bên trái đồng hồ:

| Phần | Làm gì |
|---|---|
| Icon khay | Các icon app đang hiện ở khay màn chính (UniKey...). Bấm trái như bấm thật; bấm phải mở menu của app và menu được dời sang màn phụ |
| Nút ^ | Mở đúng bảng icon ẩn của Windows rồi dời nó sang màn phụ, nên mọi icon dùng như ở màn chính |
| Tình trạng máy | CPU, RAM, tốc độ mạng, pin. Bấm: bảng chi tiết (ổ đĩa, thời gian còn pin, âm lượng, app ngốn CPU, lối tắt Task Manager/Cài đặt) |
| Pin thiết bị (Battery Hub) | Icon pin + tay cầm (không hiện %). Mặc định nằm ở khay taskbar chính; có taskbar phụ thì chuyển hẳn sang thanh trên taskbar phụ (tắt ô này trên thanh thì quay về khay chính). Rê chuột vào để xem pin máy và mọi thiết bị đang kết nối, màu xanh ≥ 50%, vàng ≥ 20%, đỏ dưới 20%; tai nghe có pin từng bên và hộp sạc. Bấm để giữ bảng mở |
| Âm lượng | Lăn chuột để chỉnh, bấm giữa để tắt tiếng, bấm để mở bảng tình trạng |
| Chuông | Số thông báo; bấm để xem, mở app gửi, xoá một hoặc tất cả. Hình trăng khi Không làm phiền đang bật |
| Thông báo mới | Windows chỉ hiện toast ở màn chính: khi đang làm việc ở màn phụ (và không bật Không làm phiền), một bản sao hiện trên taskbar đó |

Thanh nằm đè lên taskbar (Windows không có API giữ chỗ trên taskbar), được taskbar "sở hữu" nên luôn ở trên nó, không bao giờ lấy focus, tự ẩn khi có app toàn màn hình, và bỏ bớt icon khay rồi tới các con số khi taskbar hết chỗ.

| Project | Việc |
|---|---|
| `src/DoubleTaskbar.Shell` | Thư viện: tìm mọi taskbar (`TaskbarDetector`), theo dõi khi taskbar đổi (`TaskbarWatcher`), đặt bảng sát taskbar (`FlyoutPlacer`), chỗ đặt thanh phụ (`SubBarPlacer`), tách icon khỏi nền (`IconMatte`), đọc pin (`BatteryState`). Toạ độ đều là pixel vật lý, cần PerMonitorV2 |
| `src/DoubleTaskbar.App` | App WPF, build ra `hs-taskbar.exe`: thanh trên taskbar phụ (`Bar/`), khay (`Tray/`), tình trạng máy (`Status/`), thông báo (`Notifications/`), icon pin ở khay hệ thống |
| `samples/DoubleTaskbar.Probe` | In ra những gì detector thấy; `--watch` để in lại mỗi khi taskbar đổi |
| `tests/DoubleTaskbar.Shell.Tests` | Test xUnit cho thư viện |

```bash
npm run taskbar:build
```

```bash
npm run taskbar:test
```

## Cách nó đọc những thứ Windows không có API

- **Icon khay**: khay của Windows 11 là XAML trong Explorer. UI Automation thấy mỗi icon là một nút (tên = tooltip, Invoke = bấm trái). Bấm phải: focus nút rồi gửi Shift+F10, Explorer chuyển thành yêu cầu menu cho app. Ảnh icon cắt từ `PrintWindow` của taskbar chính (vẽ được cả khi video toàn màn hình che nó), rồi bỏ màu nền.
- **Bảng icon ẩn**: bấm nút ^ của taskbar chính qua UI Automation, bắt lúc cửa sổ `TopLevelWindowForOverflowXamlIsland` hiện ra và dời nó (cỡ tính lại theo DPI màn đích).
- **Không làm phiền**: đọc từ tên nút chuông của taskbar phụ (`SHQueryUserNotificationState` không phản ánh chế độ này). Tên chuông đổi khi có thông báo đến/đi, nên cũng dùng làm tín hiệu để đọc lại danh sách.
- **Pin thiết bị không dây**: mức pin Windows lưu trên device node (`{104EA319-6EE2-4701-BD47-8DDBF425BBE5} 2`, giống trang Cài đặt Bluetooth), chỉ lấy thiết bị đang kết nối (so với endpoint Bluetooth đang connected, vì Windows giữ mức pin cũ của thiết bị đã ngắt). Galaxy Buds: mở RFCOMM tới dịch vụ `2e73a4ad-…` và đọc gói trạng thái để có pin từng bên và hộp (`GalaxyBudsProtocol`). AirPods/Beats: nghe quảng bá BLE của Apple (`AppleProximity`, bước 10%). Chuột 2.4G: receiver tự gửi pin trên một HID collection riêng (`ReceiverBattery.Known`; receiver `1D57` gửi `03 PP …` mỗi 2 giây trên usage page `0x000A`), đọc chung quyền nên driver của hãng vẫn chạy bình thường. Tay cầm: `Windows.Gaming.Input`.
- **Thông báo**: `UserNotificationListener`, cần bật *Notification access* trong Cài đặt › Quyền riêng tư › Thông báo. App không đóng gói không nhận được sự kiện thay đổi, nên danh sách được đọc lại khi chuông đổi, và 15 giây một lần để chắc.

## Chạy cùng Handshake

Handshake chạy `hs-taskbar.exe --hosted` (`src/main/taskbar.js`):
- Không mở cửa sổ chính lúc đầu: chỉ có các thanh trên taskbar phụ và icon pin.
- **stdin**: mỗi dòng một lệnh. stdin đóng (Handshake thoát) thì app thoát.
  - `show`: mở cửa sổ danh sách taskbar.
  - `options {"tray":true,"overflow":true,"cpu":true,"ram":true,"net":true,"battery":true,"volume":true,"notifications":true,"toasts":true,"hub":true,"lowBattery":true}`: bật/tắt từng mục trên thanh (Handshake gửi ngay khi khởi động và mỗi khi đổi; thiếu mục nào thì mục đó bật).
  - `test-toast`: hiện thử một thông báo mẫu trên taskbar phụ đầu tiên.
  - `test-battery`: hiện thử thông báo pin yếu (toast Windows từ icon pin ở khay). Thiết bị không dây xuống dưới 20% (mỗi bên tai nghe riêng) thì báo một lần, sạc lại tới 25% hoặc cắm sạc mới báo lại.
- **stdout**: mỗi sự kiện một dòng JSON, giống `hs-engine`:

```json
{"event":"taskbars","battery":true,"taskbars":[{"primary":true,"edge":"bottom","scale":125,"autoHide":false}]}
{"event":"bars","count":1}
{"event":"notifications","access":"allowed"}
{"event":"devices","items":[{"name":"Buds2","kind":"earbuds","percent":72,"charging":false,"left":72,"right":70,"case":null}]}
```

`taskbars` được gửi lúc khởi động và mỗi khi taskbar đổi (cắm/rút màn hình, đổi tỉ lệ, Explorer khởi động lại); `bars` là số thanh đang hiện; `notifications` là quyền đọc thông báo (`allowed`, `denied`, `unspecified`). Lỗi không làm app dừng: chúng được ghi ra stderr, Handshake nhận thành sự kiện `stderr`.

Chạy riêng (không có `--hosted`) thì app mở cửa sổ chính như trước và vẫn hiện các thanh; `--open <index>` mở bảng trên taskbar thứ `index` lúc khởi động.
