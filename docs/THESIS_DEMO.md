# Web Admin demo trên Docker

[Mở Web Admin demo](http://localhost:5174). Bản demo chạy trong nhóm Docker
`project-logictists` với API ở cổng 4001, PostgreSQL `tms_thesis_demo` và Redis
riêng. Profile `thesis-demo` nằm trong `compose.yaml` ở thư mục gốc. Bản ở cổng
5173 tiếp tục dùng cấu hình ứng dụng hiện có. Demo chỉ chứa
dữ liệu giả lập có nhãn `[DEMO]`.

## Kịch bản và dữ liệu nền

| Nhóm | Nội dung |
|---|---|
| Phân quyền | 4 vai trò Web Admin. Trang đăng nhập nhanh dùng tài khoản quản trị và ba vai trò nghiệp vụ miền Nam. |
| Mạng lưới | 3 miền, 3 chi nhánh, 6 kho, 12 tuyến có hướng và 3 khách hàng mẫu được cấp đúng chi nhánh. |
| Đội xe | 2 loại xe có kích thước thùng, cửa sau và định mức chi phí. 8 xe được nhân viên kho ghi nhận có mặt qua API, trong đó 4 xe thuộc miền Nam. |
| Đội tài xế | 8 nhân viên, 8 tài xế có giấy phép và ca từ 07:00 đến 17:00 trong 7 ngày, cùng chính sách lái/nghỉ và cấu hình công ty của dự án. |
| Đơn hàng | 7 đơn sẵn sàng với 19 kiện đã kiểm đếm, 3 đơn chờ người gửi bàn giao và 3 đơn nháp. |

Đăng nhập nhanh **Nhân viên kho** để xem xe, kiện và phiếu của Sóng Thần.
Miền Nam có 3 đơn Sóng Thần → Amata. Màn **Điều phối tự động** hiện đọc hàng
chờ liên kho toàn mạng và đội xe, tài xế của chi nhánh được chọn.
Tài khoản phụ có cùng mật khẩu cục bộ `TMS-Thesis-Demo-2026!`. Tài khoản kho
đích cho ví dụ này là `hcm_warehouse_receiving`. Hai chi nhánh còn lại dùng
tiền tố `han` và `dad` với các hậu tố `_lead`, `_transport`, `_warehouse`,
`_warehouse_receiving`.

Tài xế mẫu có tài khoản theo số cuối trong tên hiển thị, ví dụ
`hcm_driver_1` và `hcm_driver_3` ở Sóng Thần. Tài xế chính xác nhận nhận chuyến
sau khi chuyến đã phát hành. Trong lúc Mobile chưa nối thao tác, có thể dùng API
demo dưới đúng tài khoản tài xế. Số phiên bản lấy từ danh sách chuyến được giao.

```powershell
$api = 'http://localhost:4001'
$login = Invoke-RestMethod -Method Post "$api/auth/login" -ContentType 'application/json' -Body (@{ username = 'hcm_driver_1'; password = 'TMS-Thesis-Demo-2026!' } | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($login.accessToken)" }
(Invoke-RestMethod "$api/hub/trips" -Headers $headers).items | Select-Object id, tripNumber, version, status
# Sau khi đối chiếu mã chuyến, thay ID và phiên bản theo danh sách vừa nhận.
$tripId = '<id chuyến>'
$version = 1
$headers['Idempotency-Key'] = [guid]::NewGuid().ToString()
Invoke-RestMethod -Method Post "$api/hub/trips/$tripId/accept" -Headers $headers -ContentType 'application/json' -Body (@{ version = $version } | ConvertTo-Json)
```

Chuyến, giữ chỗ, sơ đồ xếp hàng và chi phí phát sinh theo nghiệp vụ. Script demo
tạo đơn và phiếu kiểm đếm qua API thật, giữ trạng thái phát sinh của lần demo
trước nếu chạy lại.

## Khởi động lại hoặc thêm ca cho ngày mới

```powershell
$demo = @('compose', '--env-file', 'backend/.env', '--profile', 'thesis-demo')
docker @demo up -d --wait demo-web
docker @demo exec -T demo-api node /app/seed-thesis-demo.cjs
```

Trên một volume demo mới, trước khi chạy API cần phục hồi bản schema-only
PostgreSQL 17 tương thích với Web Admin hiện tại, gồm trigger, function và
extension. Lần thiết lập tại máy này dùng `pg_dump --schema-only --no-owner --no-acl`
từ PostgreSQL QA cục bộ, phục hồi vào đúng database `tms_thesis_demo`.
Bản phục hồi chỉ lấy schema từ PostgreSQL QA cục bộ. Các bản ghi demo được tạo mới.

**Tối ưu tất cả** và **Tối ưu theo đợt** trên bản demo dùng Valhalla cho
ma trận quãng đường, thời gian và hình tuyến. Compose đưa Valhalla lên cổng
8002 trên máy local. Lượt khởi động đầu tải dữ liệu OpenStreetMap Việt Nam và
dựng chỉ mục trong volume `thesis_demo_valhalla`. Các lần sau tái sử dụng
chỉ mục. Có thể xem trạng thái bằng `docker @demo logs --tail 40 demo-valhalla`.
Ma trận demo hỗ trợ cặp điểm cách nhau tới 2.500 km để có thể xét hàng chờ Bắc–Nam.
Bản đồ tuyến dùng MapLibre và nền OpenFreeMap từ dữ liệu OpenStreetMap. Bản chính
và bản demo dùng chung container Valhalla.

Vào **Điều phối tự động**, chọn **BRANCH-SGN**, đặt giờ bắt đầu trong ca ngày
hôm sau rồi bấm **Tối ưu theo đợt** cho kịch bản Sóng Thần → Amata. Kịch bản
đưa các đơn Sóng Thần vào đầu hàng chờ mẫu theo thời điểm đặt. Kịch bản Đà
Nẵng 3D trong danh sách **Phạm vi tối ưu** dùng ma trận lưu sẵn.

Điều phối viên có thể mở [Demo lịch tài xế](http://localhost:5174/demo-lich-tai-xe)
từ menu **Vận hành**. Trang sử dụng bộ dữ liệu 500 đơn riêng cho lịch tài xế.
