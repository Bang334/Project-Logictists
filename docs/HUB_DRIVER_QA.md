# Bàn giao QA · Driver liên kho

## Baseline PostgreSQL

Gói `TMS-Web-Admin-QA-215d070.zip` chứa schema public và 60 bản ghi ledger từ cùng một snapshot. Đối soát với nội dung file trong Git tại `215d070` cho kết quả 40 checksum khớp, 14 tên migration chỉ có trong DB và 6 checksum lệch. Trong 6 mục lệch, 5 mục khớp sau khi chuẩn hóa LF/CRLF. Migration `20261102090000_delivery_appointments` khác nội dung. Snapshot QA đã áp dụng bước bỏ Appointments và còn các trigger bảo vệ completion.

- Dùng snapshot để dựng DB kiểm thử riêng. Không replay các migration lịch sử vào snapshot, thay checksum trong ledger hoặc dùng `prisma db push`.
- Kiểm tra schema đích có trigger `trip_completion_evidence` dạng deferred, trigger `driver_assignment_completion_guard`, và các cột phản hồi/completion của assignment. Kiểm tra các chuyến đang có hơn một assignment `PRIMARY` chưa kết thúc với trạng thái `ASSIGNED` hoặc `ACCEPTED` trước khi áp unique index. Nếu có dữ liệu xung đột, đối soát từng chuyến trước khi rollout.
- Để nâng bản sao QA từ 60 lên 62 migration, áp dụng `20261208100000_vehicle_warehouse_presence`, rồi `20261208110000_hub_driver_execution`. Dùng `psql -X -v ON_ERROR_STOP=1 -f` với từng file SQL theo thứ tự. Mỗi file chạy trong một transaction.
- Với bản sao đã có `vehicle_warehouse_presence` trong ledger, đối chiếu checksum và hai cột hiện diện trước khi chỉ áp dụng `hub_driver_execution`. Sau mỗi bước SQL đã kiểm chứng, dùng `npx prisma migrate resolve --applied <migration_name>` trong `backend` với URL của đúng bản sao để ghi nhận riêng migration vừa chạy. Giữ nguyên các dòng lịch sử. Bộ lịch sử Prisma từ database trống vẫn cần owner đối soát các file còn thiếu và file Appointments khác nội dung trước khi bật `migrate deploy` toàn bộ.
- Nếu bản QA thử trước đã có `hub_driver_execution` và còn thiếu `vehicle_warehouse_presence`, có thể áp dụng riêng migration còn thiếu. Dùng bản restore mới để nghiệm thu đúng thứ tự tích hợp.

### Nâng PostgreSQL QA từ 62 lên 63 migration

Bản QA đang giữ Order đã nhận tại kho có thể nâng tại chỗ. Kiểm tra ledger có đúng 62 bản ghi, cả `20261208100000_vehicle_warehouse_presence` và `20261208110000_hub_driver_execution` đã hoàn tất, và `20261208120000_hub_vehicle_use_approval` chưa có trong ledger. Xác nhận `to_regclass('public.hub_vehicle_use_approvals')` trả `NULL` trước khi chạy SQL.

Từ thư mục gốc repo, cấu hình kết nối `psql` và hai biến `DATABASE_URL`, `DIRECT_URL` của Prisma cùng trỏ tới PostgreSQL QA. Dùng role sở hữu schema/table trên bản QA.

```text
psql -X -v ON_ERROR_STOP=1 -f backend/prisma/migrations/20261208120000_hub_vehicle_use_approval/migration.sql
```

Sau khi SQL commit, kiểm tra bảng `public.hub_vehicle_use_approvals` và trigger `trip_completion_evidence` vẫn bật. Ghi nhận đúng migration vừa chạy và sinh lại Prisma Client trong `backend`.

```text
npx prisma migrate resolve --applied 20261208120000_hub_vehicle_use_approval
npm run prisma:generate
```

Xác nhận ledger có 63 bản ghi và migration mới có `finished_at`, `rolled_back_at IS NULL`. Migration thêm bảng phê duyệt và cho phép trạng thái `CANCELLED` trên assignment theo các constraint hiện có. Các dòng Order, Package, Trip và ledger cũ được giữ lại. Nếu SQL lỗi, giao dịch DDL rollback. Nếu bước ghi ledger lỗi sau khi DDL đã commit, đối chiếu schema rồi chạy lại riêng bước ghi ledger. Phần xử lý và giao diện duyệt xe liên chi nhánh tiếp tục trên nhánh Web Admin.

### Role khi chạy PostgreSQL QA

Các ca HTTP trước ở checkpoint `682d156` dùng cùng role `tms_test` cho restore, seed và NestJS/Prisma qua `DATABASE_URL`. Đây là role khởi tạo container PostgreSQL, có `rolsuper=true`, `rolbypassrls=true` và sở hữu `public.regions`. Trên bản restore, `regions` có RLS bật, `FORCE RLS=false`.

Bản QA tái lập dùng `tms_qa_table_owner` cho restore, seed và NestJS/Prisma. Role này có `NOSUPERUSER NOBYPASSRLS` và sở hữu các bảng được restore. Với `FORCE RLS=false`, quyền owner cho phép ghi fixture trên bảng đang bật RLS. Cách này áp dụng cho DB disposable. Khi chẩn đoán `42501`, xác minh `current_user`, owner, các quyền trên bảng, trạng thái `FORCE ROW LEVEL SECURITY` và thông báo lỗi đi kèm.

## Contract cho nhánh Mobile

| Phần | Hành vi |
| --- | --- |
| Driver Auth | Tài khoản hoạt động, có hồ sơ Driver liên kết và grant Driver hợp lệ theo chi nhánh hồ sơ được đăng nhập khi chưa có phân công. Danh sách chuyến rỗng nếu chưa có chuyến trong phạm vi. Quyền đọc chi tiết hoặc thao tác kiểm `PRIMARY` của chính Driver và trạng thái chuyến ở từng API. Driver dùng endpoint lượt ghé để xác nhận Arrive/Depart. Endpoint kho tiếp tục yêu cầu quyền kho. |
| Explicit Start | Ghi `DriverExecutionSession` với `tripVersion` tại lúc mở, dưới khóa Trip. Chỉ mở cho assignment `PRIMARY` đã Accept. Thu hồi hàng hết hạn hoặc mất quyền trước khi mở lại. Một chuyến có tối đa một phiên chưa thu hồi. Các chuyến đang chạy cần Explicit Start hợp lệ để bắt đầu ghi nhận GPS. |
| GPS | TTL 300 giây, gia hạn mỗi 60 giây khi còn quyền. Mục tiêu lấy mẫu 5–10 giây khi xe chạy. Batch tối đa 20 mẫu, stale sau 120 giây tính từ `measuredAt` mới nhất, cửa sổ mẫu muộn 24 giờ, lưu mặc định 30 ngày có cấu hình. Bind `GpsEvent.executionSessionId` và khử trùng theo `(executionSessionId, sequence)`. Writer kiểm cùng payload để replay, trả conflict nếu khác, giữ `receivedAt` của server và chỉ dùng mẫu mới hơn khi cập nhật vị trí hiện tại. Trip lock đi trước lease lock. Chặn phiên cũ sau revoke hoặc Complete. |
| Ảnh trước bàn giao | Một ảnh verified đang hiệu lực cho mỗi bộ `(stopTaskId, packageId, allocationId)` trong luồng e-POD. Execution session xác định quyền và nguồn gốc ảnh. Xác minh bytes, MIME, kích thước và SHA-256 trên storage riêng tư trước khi finalize. Trong giao dịch finalize, khóa StopTask, kiểm lại phiên và phạm vi, rồi ghi `UPLOADED`, biên nhận và `supersedesId`. Ảnh cũ vẫn có hiệu lực cho tới khi ảnh thay thế commit và được giữ trong lịch sử. Constraint hiện tại kiểm ảnh thay thế cùng bộ khóa và ngăn hai bản thay thế trực tiếp của một ảnh. Writer vẫn phải chặn hai ảnh đầu tiên cùng hiệu lực. Kho xác nhận bàn giao độc lập trên phiếu kho. |
| Sự cố | `HubIncidentEvent.observedAt` lưu thời điểm Driver quan sát, `occurredAt` lưu thời điểm server ghi. `driverProofId` kiểm đúng stop, kiện và actor với ảnh đã xác minh. API Driver chỉ ghi báo cáo hoặc bằng chứng, còn custody và xử lý sự cố thuộc quy trình Hub. |
| Reject và phân công lại | Lệnh Reject trước Explicit Start giữ reservation xe và kế hoạch hàng, giải phóng đúng reservation tài xế trong giao dịch. Điều phối viên lập phân công `PRIMARY` mới và giữ lịch sử assignment cũ. Luồng Reject và phân công lại cần cùng khóa Trip trước khi đổi assignment/reservation. |
| Finish | Driver Finish và Dispatcher Complete tạo đúng một `TRIP_COMPLETED` theo actor thực tế. Ghi cùng thời điểm cho Trip, sự kiện và assignment, thu hồi phiên, giải phóng tài nguyên và ghi outbox trong cùng giao dịch. Chỉ trả kết quả sau commit. |

Backend dùng chung cung cấp ràng buộc lưu trữ, quyền và completion. Các writer Explicit Start, GPS, ảnh và báo sự cố, tác vụ retention và adapter Mobile thuộc nhánh TV3.

### Bật nút Hoàn thành chuyến trên Driver Live

`GET /hub/driver/assignments/:tripId` trả thêm `finishReadiness` cùng snapshot có `trip.version`.

```json
{
  "finishReadiness": {
    "canFinish": true,
    "reasonCode": null,
    "message": null
  }
}
```

Khi `canFinish` là `false`, `message` là lý do hiển thị cho tài xế. Các mã hiện có gồm `TRIP_ALREADY_COMPLETED`, `TRIP_NOT_STARTED`, `FINISH_PERMISSION_REQUIRED`, `PRIMARY_DRIVER_NOT_ACCEPTED`, `CARGO_REMAINING`, `STOPS_PENDING` và `FINAL_STOP_NOT_CONFIRMED`.

1. Trong `mobile/src/features/hub-live/driver-adapter.ts`, đọc `finishReadiness` từ API chi tiết phân công hiện có. Trong `live-driver.tsx`, chỉ bật **Hoàn thành chuyến** khi `canFinish === true`, chuyến đang chạy, phân công đã nhận và app không có thao tác đang gửi. Dùng `message` để hiện lý do chờ. Nếu API cũ thiếu trường hoặc vừa mất quyền truy cập, giữ nút tắt.
2. Tải lại chi tiết khi mở màn, quay lại từ nền hoặc có kết nối trở lại. Có thể làm mới mỗi 10–15 giây khi màn chuyến đang hiển thị và chuyến đang chạy, dừng khi rời màn hoặc hoàn tất. Kênh `trip:updated` hiện phân phối theo quyền chi nhánh cho Web. App dùng API chi tiết có quyền tài xế làm nguồn trạng thái.
3. Khi bấm nút, gọi `POST /hub/trips/:id/finish` với `version` của snapshot vừa hiển thị và `Idempotency-Key`. Khi nhận HTTP 409 thì tải lại trạng thái trước khi cho thao tác tiếp. Khi thành công, tải lại chi tiết để hiển thị **Đã hoàn thành**. Backend kiểm tra lại dưới khóa chuyến ngay trước khi ghi.

Nghiệm thu cùng Web kho với một chuyến có điểm kết thúc rõ ràng. Trước khi xác nhận phiếu nhận, app hiện lý do chờ. Lưu phiếu nháp vẫn chờ. Sau khi kho hoàn tất bàn giao và xác nhận đến điểm cuối, app tải lại và bật nút. Nếu còn kiện trên xe hoặc một điểm dừng chưa hoàn tất, nút vẫn tắt. Thử phiên bản chuyến cũ trả 409 và đăng nhập bằng tài xế khác để kiểm tra phạm vi.

### Driver xác nhận đến và rời kho

Giờ kế hoạch chỉ dùng để tham khảo khi thực hiện chuyến. Tài xế đã nhận chuyến có thể xác nhận đến kho sớm. Kho được xuất và nhận hàng theo đúng lượt ghé ngay khi xe đến. Sau khi hoàn tất bàn giao, tài xế có thể xác nhận rời kho hoặc hệ thống ghi nhận qua GPS theo cấu hình, kể cả khi chuyến dự kiến khởi hành vào ngày mai. Giữ nguyên giờ kế hoạch và ghi riêng giờ thực tế.

`GET /hub/driver/assignments/:tripId` trả `arrivalReadiness` và
`departureReadiness` cùng `trip.version`.

```json
{
  "arrivalReadiness": {
    "visit": { "stopId": "<uuid>", "locationId": "<uuid>", "stopIds": ["<uuid>"], "isFinal": false },
    "canArrive": false,
    "reasonCode": "HUB_VISIT_ALREADY_ARRIVED",
    "message": "Xe đã được xác nhận đến lượt ghé này."
  },
  "departureReadiness": {
    "visit": { "stopId": "<uuid>", "locationId": "<uuid>", "stopIds": ["<uuid>"], "isFinal": false },
    "canDepart": false,
    "reasonCode": "HUB_HANDOFF_PENDING",
    "message": "Còn kiện chưa được kho xác nhận bàn giao tại lượt ghé."
  }
}
```

`visit.stopId` là điểm đầu đại diện cả lượt ghé. `visit` là `null` khi hết lượt.
Khi nút khả dụng, cờ tương ứng là `true`, `reasonCode` và `message` là `null`.

| Lệnh | Endpoint |
|---|---|
| Đến kho | `POST /hub/driver/assignments/:tripId/visits/:stopId/arrive` |
| Rời kho | `POST /hub/driver/assignments/:tripId/visits/:stopId/depart` |

Hai lệnh dùng Bearer token, `Idempotency-Key` dài 16–100 ký tự và body
`{ "version": 12 }` với phiên bản chuyến hiện tại. HTTP 201 trả
`{ "id": "<tripId>", "version": 13, "status": "DISPATCHED" }` hoặc
`IN_PROGRESS` theo trạng thái thực. Sau mỗi lệnh, tải lại chi tiết. Nếu mất
response, gửi lại nguyên body với cùng khóa. HTTP 409 kèm `code` và `message`.
Khi nhận `HUB_TRIP_VERSION_CONFLICT`, tải snapshot mới trước khi thao tác tiếp.

Backend kiểm lại quyền, tài xế PRIMARY đã nhận chuyến, thứ tự lượt ghé và điều
kiện bàn giao dưới khóa chuyến. Web kho nhận `warehouse:updated` và tải lại
lượt ghé để hiển thị mốc thực tế, sau đó xác nhận LOAD và UNLOAD. Hai API ghi
mốc đến/rời của kho đã bỏ. Depart đầu tiên
ghi `actualStartTime`. Khi bật `TMS_HUB_GPS_DEPARTURE=true`, nút rời thủ công
nhận `HUB_GPS_DEPARTURE_REQUIRED` và mốc rời được ghi từ GPS.

Lượt chứa `DEPOT_END` trả `HUB_FINAL_VISIT_USE_FINISH` cho Depart. App dùng
`finishReadiness` để bật **Hoàn thành chuyến**. Nếu điểm đỗ kết thúc thuộc lượt
ghé khác kho giao cuối, tài xế vẫn cần rời kho giao và xác nhận đến điểm đỗ.

## Auth Shop

`GET /auth/profile` trả `customers: [{ id, code, name }]`. `POST /auth/login` và `POST /auth/refresh` trả cùng danh sách tại `user.customers`. Nguồn là hồ sơ liên kết trực tiếp qua `Customer.userId` và liên kết `CustomerUser.active` của tài khoản `CUSTOMER`. Nếu cả hai liên kết cùng trỏ tới một hồ sơ, API chỉ trả hồ sơ đó một lần. Vai trò khác nhận danh sách rỗng.

Shop dùng `id` để lọc hoặc gửi đơn. Khi danh sách có một hồ sơ, Mobile có thể chọn hồ sơ đó. Khi có nhiều hồ sơ, hiển thị tên và mã để khách chọn. Backend đọc lại quyền liên kết khi xác thực phiên và kiểm ownership trên từng yêu cầu đơn hoặc tracking. Nếu mất liên kết cuối cùng, đăng nhập trả `403 NO_SCOPE` và phiên cũ trả `401 NO_SCOPE`. Customer binding cấp quyền cho luồng Shop và không cấp các grants văn phòng hoặc kho.

## Chạy hồi quy

API danh sách phân công của app Driver lọc phân công đã chuyển sang `CANCELLED` trước khi phân trang để tương thích với bản app hiện hành. API chi tiết và kế hoạch công bố của phân công đã hủy trả `404 ASSIGNMENT_NOT_FOUND`. Web Admin vẫn đọc trạng thái và lịch sử hủy từ API giám sát chuyến.

Chạy `npm run prisma:generate` và `npm run build` trong `backend`. Dùng bản sao DB QA đã áp dụng `20261212173000_driver_shift_warehouse_presence`, đặt `DATABASE_URL` tạm thời trỏ tới bản sao rồi chạy `node --test backend/tests/hub-driver-completion.integration.cjs` từ repo. Test tạo fixture và một trigger thử nghiệm để tái hiện rollback. Bộ test kiểm quyền Driver và Kho, mở lease đồng thời, trùng mẫu GPS, receipt và outbox khi rollback/replay, actor khi hoàn tất, thu hồi quyền GPS và xác nhận lại cùng kho sau chuyến.

Chạy `node --test backend/tests/hub-shop-auth.integration.cjs` trên cùng loại DB QA để kiểm projection lúc login, profile, refresh, truy cập chéo và thu hồi quyền.
