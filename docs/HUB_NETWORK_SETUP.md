> **Cập nhật mới:** người dùng đã lưu thiết lập ba chi nhánh và migration bảo vệ địa bàn; phần hiện trạng/chờ đợi bên dưới là ghi nhận trước khi áp dụng. Xem [API admin và bằng chứng hiện tại](HUB_ADMIN_API_UPDATE.md).

# Cấu hình mạng liên kho — 01/12/2026

## Quyết định người dùng

- Ba chi nhánh đang hoạt động, mỗi chi nhánh phụ trách một miền: BRANCH-HAN → NORTH; BRANCH-DAD → CENTRAL; BRANCH-SGN → SOUTH.
- Giữ BRANCH-DAD làm miền Trung, hợp nhất vận hành BRANCH-NTR vào đây rồi ngừng hoạt động NTR; không xóa chi nhánh/lịch sử.
- Mỗi kho thuộc đúng một chi nhánh miền phù hợp. Lâm Đồng/Đà Lạt thuộc miền Trung. Đây là mục tiêu cấu hình; không chỉ gán miền cho chi nhánh rồi bỏ qua kho đang quản lý sai miền.
- Tuyến kiểm thử đã chọn: WH-SGN-01 ↔ WH-LDG-01. WH-LDG-01 có tên kho Đức Trọng/Lâm Đồng trong dữ liệu, không tự đổi thành kho Đà Lạt.
- Giữ mã tỉnh nội bộ hiện có; chưa chuẩn hóa lại theo danh mục hành chính khác. Không xóa các kho trùng mã tỉnh hoặc khóa quy tắc một kho/tỉnh trong lần này.

## Hiện trạng do người dùng cung cấp từ Supabase

Đã có ba miền, bốn chi nhánh HAN/DAD/NTR/SGN đều hoạt động và chưa gán regionId. Các kho có provinceCode, nhiều kho cùng tỉnh; chưa có tuyến phục vụ. Một số kho TH/NA/HT thuộc chi nhánh HAN cần được đối chiếu để chuyển về miền Trung. Kho thuộc NTR cần hợp nhất về DAD.

Truy vấn preflight đầu tiên lỗi vì thiếu `customer_branches`. Danh mục Supabase người dùng gửi xác nhận thiếu cả `customer_branches` và `driver_shifts`, trong khi backend hiện gọi hai bảng này. Do đó không thể coi database thật đã đầy đủ mọi bảng cho luồng mới chỉ dựa vào hai migration hub. Cần đối chiếu thêm cột, ràng buộc và lịch sử migration trước khi sửa; không chạy lại toàn bộ migrations hoặc tạo bảng rỗng để che lỗi.

## Thay đổi ứng dụng

Admin có tab **Kho & giao nhận kiện → Miền & mã tỉnh**, dùng dữ liệu API thật:

| API | Hành vi |
|---|---|
| `GET /hub/network/regions` | Danh sách miền, bao gồm trạng thái hoạt động |
| `GET /hub/network/branches` | Danh sách chi nhánh phân trang, regionId, updatedAt và số kho hoạt động |
| `PATCH /hub/network/branches/:id/region` | Gán miền, yêu cầu regionId và expectedUpdatedAt |
| `PATCH /hub/network/warehouses/:id/province` | Sửa riêng mã tỉnh, yêu cầu provinceCode và expectedUpdatedAt |

Cả hai quyền `warehouses.manage` và `branches.manage` đều bắt buộc ở service, kể cả replay idempotency. Metadata mạng thuộc quản trị toàn công ty; danh sách kho vẫn theo scope đang chọn. Region id là chuỗi như `hub-region-central`, không ép UUID vì foundation đã dùng id ổn định này. Khóa branch/region và expectedUpdatedAt chống ghi đè; API từ chối gán thêm một chi nhánh hoạt động cho miền đã có chi nhánh. Chưa bổ sung unique constraint database cho quy tắc này; có test cạnh tranh PostgreSQL để chạy khi có môi trường test riêng.

Sửa mã tỉnh không đổi managingBranchId, vị trí hàng, tọa độ hoặc snapshot địa chỉ cũ. Hai endpoint này không tự hợp nhất chi nhánh. Hợp nhất cần đối soát các liên kết đơn/chuyến/xe/tài xế/scope trước, không dùng nút gán miền thay thế.

## SQL và thứ tự xử lý

1. [hub-network-inventory.sql](sql/hub-network-inventory.sql): danh mục mạng chỉ đọc; người dùng đã gửi kết quả.
2. [hub-schema-inventory.sql](sql/hub-schema-inventory.sql): danh mục bảng/cột, không đọc dữ liệu khách hàng; đã nhận kết quả.
3. [hub-schema-readiness.sql](sql/hub-schema-readiness.sql): đối chiếu sự tồn tại của 40 bảng và 504 cột trực tiếp phục vụ backend liên kho. Sinh bằng `node backend/scripts/prepare-hub-schema-readiness.cjs` sau khi generate Prisma Client đúng schema. Kết quả chỉ là kiểm tra bảng/cột, không chứng minh FK/CHECK, dữ liệu hoặc toàn luồng.
4. [hub-three-branches-preflight.sql](sql/hub-three-branches-preflight.sql): đếm liên kết trước hợp nhất, đã sửa tham chiếu bảng khách hàng còn thiếu. Chưa chuyển dữ liệu.
5. Hai file [hub-pilot-routes-verify.sql](sql/hub-pilot-routes-verify.sql) và [hub-pilot-routes-apply.sql](sql/hub-pilot-routes-apply.sql): tạo hai hướng tuyến đã chọn, hiệu lực ngay khi chạy và chưa có ngày kết thúc. Verify rollback; apply commit. Sinh bằng `node backend/scripts/prepare-hub-pilot-routes-sql.cjs`. Chưa chạy trên PostgreSQL. Chưa hướng dẫn áp dụng cho tới khi hoàn tất đối soát schema và ảnh hưởng cấu hình.

SQL pilot kiểm tra id/mã/trạng thái hai kho, dùng transaction và audit, không sửa số đo/vị trí hàng, không giả lập GPS/check-in hoặc giờ ca. Retry khi đã có tuyến đang hiệu lực không tạo tuyến trùng; tuyến tương lai xung đột sẽ bị constraint từ chối để đối soát, không tự ghi đè.

Hợp nhất NTR cần giữ nguyên lịch sử đơn/chuyến/chứng từ đã phát sinh; không tự hủy đơn/chuyến đang mở, không nâng scope hoặc kích hoạt lại scope đã thu hồi, không xóa dữ liệu. Kế hoạch SQL chuyển cấu hình phụ thuộc kết quả preflight, chưa được coi là đã hoàn tất.

## Kiểm chứng trong lần này

- Backend network unit: **8/8 đạt**, có kiểm tra stable region id, quyền, stale version, miền trùng, miền không hoạt động và audit. Repository mocks không chứng minh khóa PostgreSQL.
- Chrome với API fixture: **3/3 đạt**, gồm hai luồng đơn/kho cũ và luồng Admin lưu miền, sửa mã tỉnh rồi reload. Không sửa dữ liệu Supabase trong các ca này.
- Typecheck/lint/build backend và frontend đạt. Build web còn cảnh báo chunk lớn hiện hữu.
- Đã thêm ca PostgreSQL hai request gán hai chi nhánh vào cùng miền; chưa chạy vì Docker API vẫn bị môi trường agent từ chối. Bộ test này chỉ được chạy với database localhost `_test` riêng.
- Pilot SQL mới chỉ kiểm tra cấu trúc câu lệnh và transaction endings, chưa được thực thi trên PostgreSQL. Schema SQL là truy vấn chỉ đọc; chưa nhận kết quả readiness/preflight cuối.

**Chưa hoàn tất cấu hình trên Supabase và chưa nghiệm thu toàn luồng.** Đang chờ kết quả hai truy vấn chỉ đọc để chuẩn bị phần sửa database/hợp nhất phù hợp dữ liệu thật.
