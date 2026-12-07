# Bàn giao QA · Driver liên kho

## Baseline PostgreSQL

Gói `TMS-Web-Admin-QA-215d070.zip` chứa schema public và 60 bản ghi ledger từ cùng một snapshot. Đối soát với nội dung file trong Git tại `215d070` cho kết quả 40 checksum khớp, 14 tên migration chỉ có trong DB và 6 checksum lệch. Trong 6 mục lệch, 5 mục khớp sau khi chuẩn hóa LF/CRLF. Migration `20261102090000_delivery_appointments` khác nội dung. Snapshot QA đã áp dụng bước bỏ Appointments và còn các trigger bảo vệ completion.

- Dùng snapshot để dựng DB kiểm thử riêng. Không replay các migration lịch sử vào snapshot, thay checksum trong ledger hoặc dùng `prisma db push`.
- Kiểm tra schema đích có trigger `trip_completion_evidence` dạng deferred, trigger `driver_assignment_completion_guard`, và các cột phản hồi/completion của assignment. Kiểm tra các chuyến đang có hơn một assignment `PRIMARY` chưa kết thúc với trạng thái `ASSIGNED` hoặc `ACCEPTED` trước khi áp unique index. Nếu có dữ liệu xung đột, đối soát từng chuyến trước khi rollout.
- Trên bản sao QA, dùng `psql -X -v ON_ERROR_STOP=1 -f backend/prisma/migrations/20261208110000_hub_driver_execution/migration.sql`. Migration chạy trong một transaction. Nếu lỗi, PostgreSQL rollback. Áp dụng migration kho có mặt xe trước đó chỉ khi kiểm đúng checkout có sử dụng các cột này.
- Sau khi áp dụng và kiểm chứng trên QA, dùng `npx prisma migrate resolve --applied 20261208110000_hub_driver_execution` trong `backend` với URL của đúng bản sao để ghi nhận migration mới, nếu đã chạy SQL thủ công. Giữ nguyên 60 dòng ban đầu. Bộ lịch sử Prisma từ database trống vẫn cần owner đối soát các file còn thiếu và file Appointments khác nội dung trước khi bật `migrate deploy` toàn bộ.

## Contract cho nhánh Mobile

| Phần | Hành vi |
| --- | --- |
| Driver Auth | Sử dụng quyền Driver trên chi nhánh hồ sơ hiện hành và tài khoản liên kết với hồ sơ Driver. Đăng nhập Driver yêu cầu phân công `PRIMARY` có hiệu lực trên chuyến `DISPATCHED` hoặc `IN_PROGRESS`. Các thao tác trên chuyến kiểm tra ownership riêng. Driver Arrive/Depart cũ đã được gỡ khỏi controller và các thao tác mốc kho yêu cầu quyền kho. |
| Explicit Start | Ghi `DriverExecutionSession` với `tripVersion` tại lúc mở, dưới khóa Trip. Chỉ mở cho assignment `PRIMARY` đã Accept. Thu hồi hàng hết hạn hoặc mất quyền trước khi mở lại. Một chuyến có tối đa một phiên chưa thu hồi. Các chuyến đang chạy cần Explicit Start hợp lệ để bắt đầu ghi nhận GPS. |
| GPS | TTL 5 phút, gia hạn mỗi 60 giây khi còn quyền. Batch tối đa 20 mẫu, stale sau 120 giây tính từ `measuredAt` mới nhất, cửa sổ mẫu muộn 24 giờ, lưu mặc định 30 ngày có cấu hình. Bind `GpsEvent.executionSessionId` và khử trùng theo `(executionSessionId, sequence)`. Writer kiểm cùng payload để replay, trả conflict nếu khác, giữ `receivedAt` của server và chỉ dùng mẫu mới hơn khi cập nhật vị trí hiện tại. Trip lock đi trước lease lock. |
| Ảnh trước bàn giao | `DriverPackageProof` lưu ảnh của execution session, thao tác, kiện và phân bổ. Dùng storage riêng tư và kiểm SHA-256 trước khi chuyển thành `UPLOADED`. API ghi biên nhận lệnh cùng transaction với trạng thái đã xác minh. Chỉ file `UPLOADED` được thay ảnh hoặc làm bằng chứng incident. Kho tiếp tục xác nhận bàn giao trên phiếu kho. |
| Sự cố | `HubIncidentEvent.observedAt` lưu thời điểm Driver quan sát, `occurredAt` lưu thời điểm server ghi. `driverProofId` kiểm đúng stop, kiện và actor với ảnh đã xác minh. API Driver chỉ ghi báo cáo hoặc bằng chứng, còn custody và xử lý sự cố thuộc quy trình Hub. |
| Reject và phân công lại | Lệnh Reject trước Explicit Start giữ reservation xe và kế hoạch hàng, giải phóng đúng reservation tài xế trong giao dịch. Điều phối viên lập phân công `PRIMARY` mới và giữ lịch sử assignment cũ. Luồng Reject và phân công lại cần cùng khóa Trip trước khi đổi assignment/reservation. |
| Finish | Driver Finish và Dispatcher Complete tạo đúng một `TRIP_COMPLETED` theo actor thực tế. Ghi cùng thời điểm cho Trip, sự kiện và assignment, thu hồi phiên, giải phóng tài nguyên và ghi outbox trong cùng giao dịch. Chỉ trả kết quả sau commit. |

Backend dùng chung cung cấp ràng buộc lưu trữ, quyền và completion. Các writer Explicit Start, GPS, ảnh và báo sự cố, tác vụ retention và adapter Mobile thuộc nhánh TV3.

## Auth Shop

`GET /auth/profile` trả `customers: [{ id, code, name }]`. `POST /auth/login` và `POST /auth/refresh` trả cùng danh sách tại `user.customers`. Nguồn là hồ sơ liên kết trực tiếp qua `Customer.userId` và liên kết `CustomerUser.active` của tài khoản `CUSTOMER`. Nếu cả hai liên kết cùng trỏ tới một hồ sơ, API chỉ trả hồ sơ đó một lần. Vai trò khác nhận danh sách rỗng.

Shop dùng `id` để lọc hoặc gửi đơn. Khi danh sách có một hồ sơ, Mobile có thể chọn hồ sơ đó. Khi có nhiều hồ sơ, hiển thị tên và mã để khách chọn. Backend đọc lại quyền liên kết khi xác thực phiên và kiểm ownership trên từng yêu cầu đơn hoặc tracking. Nếu mất liên kết cuối cùng, đăng nhập trả `403 NO_SCOPE` và phiên cũ trả `401 NO_SCOPE`. Customer binding cấp quyền cho luồng Shop và không cấp các grants văn phòng hoặc kho.

## Chạy hồi quy

Chạy `npm run prisma:generate` và `npm run build` trong `backend`. Cấu hình `DATABASE_URL` tạm thời cho DB QA riêng tại `localhost:55432/tms_roles_test` rồi chạy `node --test backend/tests/hub-driver-completion.integration.cjs` từ repo. Test tạo fixture và một trigger thử nghiệm để tái hiện rollback trên DB riêng. Bộ test kiểm quyền Driver và Kho, hai request mở lease đồng thời, trùng mẫu GPS, receipt và outbox khi rollback/replay, actor khi hoàn tất và thu hồi quyền GPS.

Chạy `node --test backend/tests/hub-shop-auth.integration.cjs` trên cùng loại DB QA để kiểm projection lúc login, profile, refresh, truy cập chéo và thu hồi quyền.
