# Kiểm thử chuyến giữa Web Admin và Mobile

QA dùng project Docker Compose `project-logictists-trip-qa`, PostgreSQL, Redis và vùng lưu ảnh riêng. Bản chính và QA dùng chung Valhalla để đọc mạng đường. Cờ `TMS_QA_ALLOW_EARLY_DEPARTURE` chỉ có hiệu lực khi backend kết nối PostgreSQL `demo-db/tms_thesis_demo`. Kho có thể xác nhận xe rời trước giờ dự kiến. Kiểm tra quyền, nhận chuyến, kiện đã bàn giao và xung đột xe/tài xế vẫn chạy. Hệ thống giữ giờ kế hoạch, lưu giờ thực tế và đánh dấu sự kiện khởi hành sớm trong nhật ký chuyến. Ca tài xế và quy tắc thời gian dùng để **lập kế hoạch** vẫn có hiệu lực.

## Khởi động và chuẩn bị chuyến

Chạy các lệnh ở thư mục gốc qua PowerShell. Bản chính cần có Valhalla đang chạy để QA dùng định tuyến. Dùng Docker Compose hỗ trợ `!reset` và `!override`.

```powershell
$tripQaEnv = Join-Path $env:LOCALAPPDATA 'TMS-QA/trip-demo.env'
New-Item -ItemType Directory -Force (Split-Path $tripQaEnv) | Out-Null
if (!(Test-Path $tripQaEnv)) {
  $tripQaSecret = [guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
  Set-Content -LiteralPath $tripQaEnv -Encoding ASCII -Value "TMS_QA_JWT_SECRET=$tripQaSecret"
}
docker compose --env-file $tripQaEnv -f compose.yaml -f compose.trip-qa.yaml up -d --build --wait
docker compose --env-file $tripQaEnv -f compose.yaml -f compose.trip-qa.yaml exec -T backend node seed-thesis-demo.cjs
docker compose --env-file $tripQaEnv -f compose.yaml -f compose.trip-qa.yaml exec -T backend node prepare-trip-demo.cjs
```

Schema bootstrap là bản schema-only PostgreSQL 17 từ QA cục bộ, gồm hàm và trigger đến migration `20261214100000`. PostgreSQL chỉ đọc file khi tạo volume QA mới. Script seed tạo dữ liệu giả lập, giữ dữ liệu QA từ lượt trước. Nếu muốn test toàn bộ kịch bản qua API ngay, chạy `node prepare-trip-demo.cjs --smoke` trong backend QA. Ca này dùng `hcm_driver_3` và một chuyến riêng để giữ chuyến của `hcm_driver_1` cho người dùng thao tác.

## Thao tác trên hai thiết bị

- **Web Admin** mở `http://localhost:5174`. Kho nguồn dùng `hcm_warehouse`, kho đích dùng `hcm_warehouse_receiving`. Điều phối viên `hcm_transport` xem trạng thái trong **Giám sát chuyến**.
- **Mobile Driver Live** đặt `EXPO_PUBLIC_API_URL` đến API QA. Dùng `http://10.0.2.2:4013` trên Android Emulator chạy cùng máy Docker. Với điện thoại cùng mạng Wi-Fi, thêm `TMS_QA_MOBILE_BIND=<IPv4 LAN của máy Docker>` vào file env QA, chạy lại Compose rồi đặt `EXPO_PUBLIC_API_URL=http://<IPv4 LAN của máy Docker>:4013`. Chỉ chia sẻ cổng QA trong mạng kiểm thử và khởi động lại Expo sau khi đổi URL.
- Tài xế đăng nhập bằng `hcm_driver_1` với mật khẩu chung của [bộ tài khoản demo](THESIS_DEMO.md#kịch-bản-và-dữ-liệu-nền). Mở mã chuyến đã in ở bước chuẩn bị, nhận chuyến và mở phiên thực hiện. Trên Web, kho nguồn xác nhận xe đến, xuất kiện và xác nhận xe rời. Kho đích xác nhận đến, lập và xác nhận phiếu nhận. Tài xế kết thúc chuyến trong app.

Để tạm dừng QA và lưu dữ liệu, chạy `docker compose --env-file $tripQaEnv -f compose.yaml -f compose.trip-qa.yaml stop`.
