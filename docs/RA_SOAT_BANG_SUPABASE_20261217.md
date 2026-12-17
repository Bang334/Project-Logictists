# Rà soát bảng Supabase ngày 17/12/2026

> **Cập nhật sau rà soát** — Đã áp dụng [migration xóa bảng trống `user_location_scopes`](../backend/prisma/migrations/20261217160000_drop_user_location_scopes/migration.sql) trên Supabase. Kiểm tra sau migration ghi nhận 87 bảng trong `public` và 276 dòng trong `user_role_scopes`. Các số liệu dưới đây là ảnh chụp trước khi xóa. Script thiết lập kho đã bỏ truy vấn model cũ và sẽ yêu cầu rà soát nếu phát hiện bảng cũ.

Kiểm tra lúc 14:45 giờ Việt Nam qua Backend đang kết nối Supabase chính thức. Đếm chính xác từng bảng trong `public` bằng giao dịch chỉ đọc, đối chiếu với Prisma, code chạy của Backend/Web/Mobile và ràng buộc PostgreSQL. Kết quả có **88 bảng**, gồm **29 bảng trống** và **59 bảng có dữ liệu**. Phần lý do bên dưới mô tả luồng đang ghi dữ liệu hoặc chức năng chưa thấy triển khai. Số dòng hiện tại chưa cho biết trước đây bảng đã từng có dữ liệu hay chưa.

## 9 bảng có thể cân nhắc bỏ

| Bảng | Số dòng | Vì sao đang trống và điều kiện để bỏ |
|---|---:|---|
| `user_location_scopes` | 0 | Cấu trúc phạm vi quyền cũ. Luồng đăng nhập hiện dùng `user_role_scopes` với 276 dòng lúc rà soát. Đây là ứng viên ưu tiên sau khi đối chiếu các bản Backend cũ còn chạy. |
| `customer_contacts` | 0 | Chưa thấy luồng quản lý sổ liên hệ riêng. Người gửi và người nhận hiện được lưu ở điểm lấy/giao của từng đơn. |
| `notifications` | 0 | Chưa thấy code ghi hộp thông báo vào bảng này. Màn hình hiện đồng bộ theo API và sự kiện. Giữ nếu sắp làm hộp thông báo lưu lịch sử. |
| `fuel_logs` | 0 | Chưa thấy luồng nhật ký đổ nhiên liệu riêng. TMS có luồng nhập chi phí thực tế của chuyến qua `cost_entries`. |
| `maintenance_records` | 0 | Chưa thấy luồng lưu lịch sử bảo dưỡng riêng. Lịch xe ngừng hoạt động để bảo dưỡng/sự cố dùng `vehicle_unavailability`. |
| `attendance_entries` | 0 | Hệ thống có ca tài xế và xác nhận có mặt, chưa có luồng chấm công chính thức ghi vào bảng này. |
| `payroll_periods` | 0 | Chưa có luồng lập kỳ lương. |
| `payroll_runs` | 0 | Chưa có luồng chạy hoặc chốt bảng lương theo kỳ. |
| `payroll_items` | 0 | Chưa có luồng lưu bảng lương theo từng tài xế. Cấu hình đang có ở `driver_pay_policy` với 1 dòng. |

Chưa thấy luồng chạy hiện tại dùng 9 bảng này. Kiểm tra danh mục DB không thấy view, routine có nhắc tên bảng, policy của bảng khác hay publication phụ thuộc vào các ứng viên. Khóa ngoại trỏ vào nhóm lương chỉ nằm trong nhóm. Ưu tiên đối chiếu `user_location_scopes`. Với nhóm chấm công và lương, giữ lại nếu muốn phát triển bảng lương thực trả. Nếu chốt bỏ, cần cập nhật model Prisma và tập lệnh kiểm tra schema liên quan, rồi thử migration trên bản sao QA. Chưa kiểm chứng các bản ứng dụng hoặc tác vụ bên ngoài repo đang kết nối DB.

## 20 bảng trống nên giữ hoặc rà riêng theo nghiệp vụ

| Bảng | Số dòng | Vì sao đang trống hoặc vì sao cần giữ |
|---|---:|---|
| `cost_entries` | 0 | Chưa có dòng chi phí thực tế của chuyến trong DB này. Web có API nhập, duyệt và tổng hợp chi phí. |
| `employee_leave` | 0 | Chưa có bản ghi nghỉ của nhân viên trong DB này. Bộ kiểm tra khả dụng của tài xế đọc bảng này. |
| `vehicle_unavailability` | 0 | Chưa có mốc xe ngừng hoạt động vì bảo dưỡng hoặc hỏng. Lập chuyến dùng bảng này để tránh chọn xe đang bị chặn. |
| `manual_driver_shift_requests` | 0 | Chưa có đề nghị bổ sung ca trong DB này. API gửi và duyệt đề nghị đã có. |
| `hub_vehicle_use_approvals` | 0 | Chưa có bản ghi duyệt cho phép chi nhánh khác sử dụng xe. Backend kiểm tra bảng này trong luồng liên chi nhánh. |
| `driver_activity_events` | 0 | Các mốc Driver đang được lưu qua `execution_events` và `gps_events`. Bảng hoạt động tài xế riêng có trong thiết kế, cần xem chung với phạm vi chấm công/đối soát thời gian. |
| `tracking_devices` | 0 | Cả 292 mẫu GPS đang lưu đều gắn phiên chạy chuyến. Chưa có mẫu nào gắn thiết bị riêng. `gps_events` vẫn có khóa ngoại tới bảng này. |
| `delivery_attempts` | 0 | Chưa có lượt giao hàng theo mô hình này. Code giám sát và đọc chuyến còn truy vấn; `delivery_results` và `pod_files` có khóa ngoại tới bảng. |
| `delivery_results` | 0 | Chưa có kết quả giao hàng theo mô hình này. Luồng giám sát và kiểm tra bằng chứng trước khi hủy đơn còn đọc bảng. |
| `pod_files` | 0 | Chưa có tệp POD ghi theo mô hình này. Giám sát vẫn đọc bảng. Luồng ảnh kiện của Driver đã có 2 dòng ở `driver_package_proofs`. |
| `incidents` | 0 | Chưa có sự cố ghi theo mô hình chung. Luồng sự cố liên kho đang dùng `hub_incidents` với 2 dòng. Rà cả nhóm sự cố chung nếu sau này muốn bỏ. |
| `incident_orders` | 0 | Bảng nối sự cố chung với đơn. `incidents` đang trống nên hiện chưa có liên kết. |
| `invoices` | 0 | Trang Hóa đơn kho hiện lấy thông tin thu tiền hoặc từ chối cước từ dữ liệu đơn và sự kiện. Dashboard vẫn đọc bảng hóa đơn riêng để tổng hợp khoản thu. |
| `invoice_items` | 0 | Chưa có hóa đơn theo mô hình riêng nên chưa có dòng hàng hóa đơn. Cần rà cùng nhóm hóa đơn và phụ phí. |
| `payments` | 0 | Xác nhận thu tiền tại kho ghi vào `orders.hubPaidAt` và `orders.hubPaidAmountVnd`. Snapshot hiện chưa có đơn nào có `hubPaidAt`. Dashboard còn đọc bảng thanh toán riêng. |
| `payment_allocations` | 0 | Chưa có khoản thanh toán được phân bổ vào hóa đơn theo mô hình riêng. Dashboard đang JOIN trực tiếp bảng này. |
| `order_charges` | 0 | Chưa có dòng phụ phí như bảo vệ không chồng hàng. Backend vẫn đọc bảng khi xác nhận phụ phí và tính bill kho. |
| `package_items` | 0 | Mô hình nhập kiện hiện tạo `packages` gắn trực tiếp với dòng đơn. Code kiểm tra hủy vẫn tra bảng liên kết này. |
| `transfer_shipments` | 0 | Chưa có bản ghi trung chuyển theo mô hình này. Luồng liên kho có trường `hubRelayLocationId` và hiện chưa có đơn nào gắn kho trung chuyển. Code kiểm tra hủy còn đọc liên kết transfer. |
| `trip_transfer_shipments` | 0 | Bảng nối chuyến với lô chuyển tải; chưa có lô chuyển tải theo mô hình này. Rà cùng `transfer_shipments`. |

## Lưu ý khi dọn

- `driver_delivery_states`, `pickup_results` và `trip_execution_snapshots` đã vắng khỏi Supabase. Chúng còn xuất hiện trong Prisma và một số truy vấn luồng cũ. Đây là chênh lệch cần rà riêng.
- `schedule_demo_orders` đang chứa 500 đơn mẫu của TV1. `_LoadPlanStepTasks` là bảng liên kết xếp dỡ và `_prisma_migrations` lưu lịch sử schema.
- 9 bảng có thể cân nhắc bỏ chỉ chiếm khoảng **272 KiB**. `optimization_jobs` và `optimization_results` chiếm khoảng **709 MiB**, gần **96%** dung lượng bảng `public`. Cả hai được dùng khi tối ưu và tra kết quả. Nếu mục tiêu là dung lượng, cần kiểm tra chính sách lưu kết quả cũ trước khi xử lý dữ liệu của hai bảng này.
- Lần rà soát này chỉ đọc. Chưa xóa bảng hoặc dữ liệu.
