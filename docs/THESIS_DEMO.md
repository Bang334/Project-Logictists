# Kịch bản Web Admin demo đã lưu trữ

Từ ngày 12/12/2026, `compose.yaml` chỉ chạy [Web Admin chính](http://localhost:5173).
Phần dưới lưu kịch bản và dữ liệu mẫu của bản demo cũ để đối chiếu. Các URL cổng
5174 và 4001 thuộc môi trường demo đã dừng. Xem [hướng dẫn hiện tại](DOCKER_LOCAL.md).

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

Tài khoản Shop `hcm_shop_demo` được liên kết với hồ sơ `DEMO-CUSTOMER-HCM` trên
database demo của máy này. Tài xế mẫu dùng `hcm_driver_1` hoặc `hcm_driver_3`
ở Sóng Thần. Các tài khoản này dùng mật khẩu demo ở trên. Tài xế chỉ thấy
chuyến được giao cho mình sau khi Điều phối viên phát hành. Khi thử luồng có
Mobile, cả app Shop lẫn Driver phải dùng API demo cổng 4001 của web cổng 5174.
Chọn địa chỉ API mà thiết bị chạy app truy cập được. Địa chỉ `localhost` trong
web là máy đang chạy Docker.

Trong ca đang mở, chọn **Có mặt tại kho** trên trang chủ app Driver rồi xác
nhận một kho đang hoạt động trong chi nhánh. Dùng tài khoản Điều phối viên mở
**Tra cứu xe và tài xế → Tài xế → Chi tiết / lịch** để xem kho và giờ tài xế
xác nhận. Nếu mở chi tiết lúc tài xế đang chạy chuyến, **Giám sát chuyến**
hiển thị mẫu GPS mới nhất do app gửi và giờ đo.

Có thể đối chiếu thao tác nhận chuyến trực tiếp qua API dưới đúng tài khoản
tài xế. Số phiên bản lấy từ danh sách chuyến được giao.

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

## Cấu hình môi trường demo cũ

Trên một volume demo mới, trước khi chạy API cần phục hồi bản schema-only
PostgreSQL 17 tương thích với Web Admin hiện tại, gồm trigger, function và
extension. Lần thiết lập tại máy này dùng `pg_dump --schema-only --no-owner --no-acl`
từ PostgreSQL QA cục bộ, phục hồi vào đúng database `tms_thesis_demo`.
Bản phục hồi chỉ lấy schema từ PostgreSQL QA cục bộ. Các bản ghi demo được tạo mới.

**Tối ưu tất cả** và **Tối ưu theo đợt** trên bản demo dùng Valhalla cho
ma trận quãng đường, thời gian và hình tuyến. Compose đưa Valhalla lên cổng
8002 trên máy local. Lượt khởi động đầu tải dữ liệu OpenStreetMap Việt Nam và
dựng chỉ mục trong volume `thesis_demo_valhalla`. Các lần sau tái sử dụng
chỉ mục. Bản chính hiện kiểm tra trạng thái bằng `docker compose logs --tail 40 valhalla`.
Ma trận demo hỗ trợ cặp điểm cách nhau tới 2.500 km để có thể xét hàng chờ Bắc–Nam.
Bản đồ tuyến dùng MapLibre và nền OpenFreeMap từ dữ liệu OpenStreetMap. Bản chính
và bản demo dùng chung container Valhalla.

Vào **Điều phối tự động**, chọn **BRANCH-SGN**, đặt giờ bắt đầu trong ca ngày
hôm sau rồi bấm **Tối ưu theo đợt** cho kịch bản Sóng Thần → Amata. Kịch bản
đưa các đơn Sóng Thần vào đầu hàng chờ mẫu theo thời điểm đặt. Kịch bản Đà
Nẵng 3D trong danh sách **Phạm vi tối ưu** dùng ma trận lưu sẵn.

Điều phối viên có thể mở [Demo lịch tài xế](http://localhost:5174/demo-lich-tai-xe)
từ menu **Vận hành**. Trang sử dụng bộ dữ liệu 500 đơn riêng cho lịch tài xế.
