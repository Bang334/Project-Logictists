> **Cập nhật:** người dùng đã xác nhận apply thiết lập thành công và đã áp dụng migration địa bàn 050000. Các mục “chưa preview/commit” bên dưới phản ánh thời điểm viết ban đầu; không chạy lại hash thiết lập cũ. Xem [bản cập nhật hiện tại](HUB_ADMIN_API_UPDATE.md).

# Thiết lập ba chi nhánh và dữ liệu thử liên kho

Cập nhật 01/12/2026. Chạy tại `F:\STUDY\DATN\Project-Logictists\backend` bằng PowerShell. Script đọc `backend/.env`; không gửi mật khẩu vào chat hoặc dòng lệnh.

## Phạm vi

- Ba chi nhánh hoạt động: `BRANCH-HAN` thuộc NORTH, `BRANCH-DAD` thuộc CENTRAL, `BRANCH-SGN` thuộc SOUTH.
- Kho được gán một `managingBranchId` theo mã tỉnh nội bộ. Lâm Đồng và TH/NA/HT thuộc miền Trung.
- Chuyển vận hành NTR về DAD, giữ bản ghi NTR ở trạng thái ngừng hoạt động và giữ lịch sử đã kết thúc. Giữ các kho hiện hữu cùng tỉnh.
- Chỉ chuyển quyền xử lý đơn chưa có phân công hoặc bằng chứng xử lý hàng; tăng version, ghi sự kiện và audit. Đơn đang được thực hiện hoặc liên kết vận hành/quyền cần xem xét sẽ chặn thao tác.
- Không xóa/reset bảng, không tự cấp thêm quyền cho người dùng.

## Hai migration sửa phụ thuộc

Script chỉ thực hiện hai migration cụ thể trong cùng transaction thiết lập, kiểm tra checksum và ghi `_prisma_migrations` khi commit. Không chạy toàn bộ lịch sử migration trên database chia sẻ.

1. `20261201030000_hub_runtime_dependencies_repair`: bổ sung `customer_branches`, `driver_shifts` khi chưa tồn tại, các ràng buộc/FK/trigger tương ứng; backfill liên kết khách hàng từ đơn vận tải chỉ khi bảng liên kết vừa được tạo.
2. `20261201040000_hub_driver_shift_guard_repair`: sửa ba hàm lịch đã biết thiếu hỗ trợ ca tài xế. `fleet_schedule_lock` và `fleet_schedule_guard` dùng `NEW.driverId` khi bảng là `driver_shifts`; `fleet_driver_window_ok` kiểm tra ca ACTIVE phủ khoảng làm việc, nhân viên ACTIVE, chi nhánh, hạn bằng lái và nghỉ phép. Vẫn giữ kiểm tra trùng lịch và advisory lock.

Migration thứ hai đối chiếu thân hàm với đúng phiên bản cũ người dùng đã gửi hoặc phiên bản chuẩn hiện có trong repository (bỏ qua khoảng trắng). Nếu khác, dừng với `HUB_SCHEDULE_FUNCTION_CUSTOM_REVIEW_REQUIRED`; không ghi đè quy tắc tùy chỉnh. Không sửa các migration cũ đã áp dụng.

## Chạy thử, chưa lưu

Tạm dừng API/worker để tránh dữ liệu đổi trong lúc đối chiếu. Có thể xem kế hoạch chỉ đọc:

```powershell
node scripts/hub-setup.cjs --plan --actor admin
```

Thử toàn bộ migration, chuyển chi nhánh, tạo mẫu và hậu kiểm trong transaction rồi rollback:

```powershell
node scripts/hub-setup.cjs --preview --actor admin
```

Chỉ coi preview thành công khi JSON có `rolledBack: true`, không có `error`, `blockers` rỗng và có `planHash`. Lỗi ở bất kỳ bước nào cũng rollback; chưa có dữ liệu được lưu từ một preview lỗi. Nếu cần chọn ngày mẫu, thêm `--demo-date YYYY-MM-DD`; dùng cùng ngày ở preview và apply.

## Lưu cấu hình sau preview thành công

Thay `<planHash>` bằng giá trị thực nhận từ preview gần nhất:

```powershell
node scripts/hub-setup.cjs --apply --actor admin --expected-hash <planHash>
```

Kết quả cần có `committed: true`. Script từ chối nếu dữ liệu hoặc nội dung script/migration đã đổi so với hash; chạy preview lại khi đó. Không dùng hash cũ từ lần chạy trước khi sửa script.

Sau commit, khôi phục về bốn chi nhánh không phải thao tác tự động: cần đối chiếu audit và xử lý các đơn/phân công phát sinh sau chuyển. Script giữ chi nhánh NTR và lịch sử để phục vụ đối soát, không cung cấp lệnh xóa dữ liệu mẫu/hạ migration.

## Dữ liệu mẫu được yêu cầu

| Dữ liệu | Số lượng | Dấu nhận diện |
|---|---:|---|
| Loại xe | 1 | `DEMO-HUB-TYPE`, tên `[DEMO]` |
| Nhân viên, tài xế, xe | Mỗi loại 3 | HAN/DAD/SGN, mã hoặc tên DEMO |
| Ca tài xế | 3 | `[DEMO ONLY] HUB <ngày>` |
| Khách hàng | 1 | `DEMO-HUB-CUSTOMER` |
| Liên kết khách mẫu–chi nhánh | 3 | Ba chi nhánh hoạt động |
| Tuyến phục vụ | 2 hướng | `WH-SGN-01` ↔ `WH-LDG-01` |

Ca mẫu kéo dài 48 giờ là dữ liệu khả dụng mô phỏng, không phải cho phép lái liên tục 48 giờ; optimizer vẫn phải áp dụng policy lái/nghỉ. Chỉ xe/tài xế DEMO mới nhận vị trí và ca mô phỏng. Không đặt lại trạng thái hoặc vị trí tài nguyên thật. Không tạo tài khoản đăng nhập mẫu. Các giá trị chi phí của tài nguyên DEMO là mẫu, không phải báo giá/chi phí thực tế.

## Kiểm thử HTTP sau khi đã lưu

Nếu script báo `LOCAL_API_CONNECTION_FAILED`, chưa có đơn được tạo ở bước health check. Mặc định mới dùng `http://127.0.0.1:4000` để tránh lệch phân giải IPv4/IPv6 của localhost. Kiểm tra `Invoke-RestMethod http://127.0.0.1:4000/health/ready`. Backend dùng cổng khác thì đặt `$env:HUB_SMOKE_API_URL='http://127.0.0.1:<cổng>'` theo cổng thực tế. JSON chẩn đoán có stage/API origin/mã kết nối, không in lỗi gốc hoặc cấu hình bí mật. HTTP 503 được báo riêng `BACKEND_DATABASE_NOT_READY`; HTTP lỗi khác báo `BACKEND_HEALTH_HTTP_ERROR`.

Với cách chạy Docker hiện có, mở Docker Desktop rồi chạy `start_tms.bat -NoBrowser` ở thư mục gốc để build và khởi động backend/frontend/optimizer/Redis; không tự chạy migration hoặc seed. Giữ runKey cũ khi chạy lại smoke.

Khởi động lại backend; để thử optimizer cần thêm Redis, worker, FastAPI và cấu hình Mapbox hợp lệ. Sau đó:

```powershell
node scripts/hub-smoke.cjs --actor admin
```

Script hỏi mật khẩu trên terminal và ẩn ký tự. Nó tạo **đơn DEMO có lưu thật**, duyệt và chốt dịch vụ, tiếp nhận hai kiện tại kho nguồn, tải lại API để xác nhận hai kiện READY. Giữ `runKey` được in ra để retry cùng thao tác bằng `--run-key <UUID>`.

Để yêu cầu lập kế hoạch tự động trên hệ thống thật:

```powershell
node scripts/hub-smoke.cjs --actor admin --run-key <UUID> --optimize
```

Kiểm tra này yêu cầu đơn DEMO xuất hiện đủ pickup/delivery trong phương án khả thi, kèm kết quả spatial validation và trạng thái bước, bật xếp chồng 3D. Đây là đối chiếu bằng chứng do server trả, không thay thế kiểm thử hình học độc lập. Script không tự áp dụng phương án, duyệt, phát hành hoặc giả lập giao nhận chuyến.

## Bằng chứng và giới hạn hiện tại

- Người dùng đã chạy `--plan` thành công: không có blocker, dự kiến 17 kho, 105 đơn đủ điều kiện, 12 xe và 8 tài xế cần chuyển. Các con số sẽ được tính lại ở mỗi lần chạy.
- Preview trước bản sửa trigger bị lỗi tại `DEMO_SHIFT_HAN` (`P2022`, cột `new`); chưa commit. Báo cáo hàm/trigger chỉ đọc đã xác định hai hàm lịch chưa có nhánh cho `driver_shifts`.
- Script thiết lập/kiểm thử luồng có 14 kiểm thử Node đạt sau khi nối bản sửa. Kiểm thử này không chứng minh DDL/khóa hoạt động trên PostgreSQL thật.
- Chưa có kết quả preview thành công sau bản sửa, chưa xác nhận commit và chưa chạy smoke HTTP trên Supabase. Chưa nghiệm thu toàn luồng duyệt/phát hành/vận chuyển/giao nhận hoặc phân quyền từng vai trò bằng script này.
- Các bảng thực thi mobile cũ còn thiếu không được tự khôi phục trong bước này; màn hình theo dõi chuyến dùng quan hệ cũ cần kiểm chứng riêng. Mobile nằm ngoài phạm vi hiện tại.
