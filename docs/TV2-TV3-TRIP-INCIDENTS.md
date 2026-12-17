# TV2 → TV3 · Báo sự cố chuyến và ảnh kiện hàng

Áp dụng cho giao diện Driver tại `1ac9332` và `e92eea3`. Dùng API gốc của Backend TMS, Bearer access token hiện tại. Các ID trên URL là UUID. Tất cả POST cần `Idempotency-Key` riêng dài 16–100 ký tự chữ, số, gạch ngang hoặc gạch dưới. Có thể dùng UUID. Ví dụ JSON dùng dữ liệu minh họa.

## Driver gửi sự cố trong chuyến

`POST /hub/driver/assignments/{tripId}/executions/{executionId}/trip-incidents`

Chỉ tài xế PRIMARY đã nhận chuyến, phiên thực thi của lần đăng nhập hiện tại còn hiệu lực, chuyến DISPATCHED hoặc IN_PROGRESS. Cho phép báo trước khi rời kho. Không cần GPS mới, ảnh hay thông tin kiện. Không tự Start. Lấy phiên bản hiện hành từ chi tiết phân công. Khi xe đã dừng an toàn mới thao tác. Nếu cần hỗ trợ khẩn cấp, liên hệ trực tiếp.

```json
{
  "expectedAssignmentVersion": 2,
  "expectedTripVersion": 5,
  "kind": "VEHICLE_BREAKDOWN",
  "continuation": "STOP_REQUIRED",
  "note": "Xe thủng lốp, đang chờ hỗ trợ.",
  "locationNote": "Cổng kho",
  "observedAt": "2026-12-17T05:30:00.000Z"
}
```

- `kind` nhận VEHICLE_BREAKDOWN, ROAD_BLOCKED, ACCIDENT, DRIVER_ASSISTANCE hoặc OTHER.
- `continuation` nhận CAN_CONTINUE, STOP_REQUIRED hoặc UNKNOWN. STOP_REQUIRED và ACCIDENT được đánh dấu ưu tiên trên Web. Không tự thay đổi vận hành, hàng, lương hay điều kiện Finish.
- `note` tối đa 2.000 ký tự và phải có nội dung. `locationNote` tùy chọn tối đa 250 ký tự. Không gửi thông tin y tế.
- `observedAt` là thời điểm quan sát ISO 8601 có Z hoặc ±HH:mm, từ lúc mở phiên đến giờ máy chủ cộng tối đa 5 giây. Giữ nguyên cả thời điểm và version khi gửi lại cùng lệnh.

HTTP 201 sau khi lưu thành công. OPEN nghĩa là máy chủ đã ghi nhận, điều phối chưa tiếp nhận.

```json
{
  "id": "68363364-9a37-4c22-b296-ec333af8ebd2",
  "commandId": "34b11143-b568-4f37-a594-b25023b7e811",
  "tripId": "519e2791-a2ff-453f-8144-e32b998eb978",
  "status": "OPEN",
  "version": 1,
  "receivedAt": "2026-12-17T05:30:02.000Z",
  "acknowledgedAt": null,
  "resolvedAt": null
}
```

## Driver đọc phản hồi

`GET /hub/driver/assignments/{tripId}/trip-incidents?page=1&pageSize=20`

Chỉ trả báo cáo của chính người gửi theo phân công. Không cần lease GPS để đọc. Có thể lọc `status`, `kind`. Trang bắt đầu từ 1, cỡ trang 1–100. Mới nhất trước. HTTP 200 minh họa sau khi điều phối tiếp nhận.

```json
{
  "page": 1, "pageSize": 20, "total": 1,
  "items": [{
    "id": "68363364-9a37-4c22-b296-ec333af8ebd2",
    "tripId": "519e2791-a2ff-453f-8144-e32b998eb978",
    "kind": "VEHICLE_BREAKDOWN", "continuation": "STOP_REQUIRED",
    "note": "Xe thủng lốp, đang chờ hỗ trợ.", "locationNote": "Cổng kho",
    "observedAt": "2026-12-17T05:30:00.000Z", "receivedAt": "2026-12-17T05:30:02.000Z",
    "status": "ACKNOWLEDGED", "version": 2,
    "acknowledgedAt": "2026-12-17T05:31:00.000Z", "resolvedAt": null,
    "latestDriverMessage": "Đã liên hệ đội hỗ trợ."
  }]
}
```

Adapter TV3 chuyển `observedAt` thành `observedLabel` theo giờ Việt Nam, `latestDriverMessage ?? undefined` thành `driverMessage`, `locationNote ?? undefined` thành `locationNote`. Lấy lại danh sách sau POST, khi mở màn, kéo làm mới và khi kết nối lại. Web nhận thông báo `trip:updated` qua phòng chi nhánh. Driver dùng GET để đọc phản hồi.

## Lỗi và mất kết nối

| HTTP | Mã hoặc tình huống | Xử lý |
|---|---|---|
| 400 | ID hoặc DTO sai, IDEMPOTENCY_KEY_REQUIRED, INVALID_INCIDENT_TIME | Kiểm tra dữ liệu và giờ thiết bị |
| 401 | Phiên đăng nhập hết hạn | Đăng nhập lại, không gửi lệnh cũ dưới tài khoản khác |
| 403 | TRACKING_SCOPE_DENIED hoặc thiếu quyền | Tải lại phiên, liên hệ điều phối nếu không gửi được |
| 404 | ASSIGNMENT_NOT_FOUND, TRIP_NOT_FOUND, DRIVER_PROOF_NOT_FOUND | Kiểm tra phân công và phạm vi |
| 409 | VERSION_CONFLICT, HUB_CONCURRENT_CHANGE, IDEMPOTENCY_CONFLICT | Đọc lại dữ liệu, không thay payload cùng khóa |
| 503 | DRIVER_PROOF_UNAVAILABLE | Không tải được tệp, giữ nguyên lịch sử |

Trường `code` có thể vắng với lỗi chuẩn Nest. Khi timeout sau gửi, giữ trạng thái UNCERTAIN. Khi phiên hợp lệ, phát lại đúng URL, khóa và body để lấy biên nhận. Nếu phiên đã hết, tra cứu danh sách trước, không tự tạo lệnh khác. Không tự báo thành công hoặc tự gửi lại sau khi đổi tài khoản.

## Ảnh kiện và báo hư

Driver v24 dùng [contract ảnh và báo hư theo kiện](TV2-TV3-DRIVER-V24.md) để chọn đúng mục đích ảnh và tác vụ trên đường.

Giữ nguyên POST multipart `.../executions/{executionId}/proofs` và POST JSON `.../executions/{executionId}/package-incidents`. Gửi `proofId` bằng `evidenceId` của ảnh đã xác minh mà tài xế chọn trên đúng tác vụ, kiện, phân bổ. Bỏ trường này khi không đính kèm. Dùng hai khóa khác nhau. Không chuyển thông tin Storage xuống app.

## Web

Trong **Giám sát chuyến → Sự cố trong chuyến** (`/trips?view=incidents`), chọn **Ưu tiên** để tìm các vụ tai nạn và báo cáo phải dừng chưa đóng. Bấm mã chuyến để xem chi tiết và ảnh kiện. Điều phối viên gửi hướng xử lý khi tiếp nhận và gửi kết quả khi đóng. Admin và trưởng chi nhánh chỉ xem theo phạm vi được cấp.

- `GET /hub/trip-incidents` yêu cầu trips.read. Hỗ trợ page, pageSize, branchId, search (mã chuyến, biển số, tên tài xế), kind, status và priority (ACTIVE hoặc URGENT). Phản hồi có page, pageSize, items, total và counts gồm open, acknowledged, resolved, urgent. Số đếm theo phạm vi, tìm kiếm và loại sự cố trước khi lọc trạng thái hoặc ưu tiên. Mỗi dòng Web có trip.tripNumber, trip.managingBranchId và trip.managingBranch.name khi có chi nhánh.
- `GET /trip-monitoring` trả thêm activeReportTotal cho toàn phạm vi chi nhánh đã chọn, độc lập với phân trang và các bộ lọc chuyến. Các API Driver giữ nguyên.

- `GET /hub/trips/{tripId}/driver-proofs` lọc page, pageSize, stopId, taskId, packageId, packageCode, action (LOAD/UNLOAD). Ảnh hiện hành. Lịch sử báo hư trả `driverProof: {id, capturedAt, isCurrent} | null` theo sự kiện.
- `GET /hub/trips/{tripId}/driver-proofs/{proofId}/content` trả nhị phân ảnh đã xác minh, kể cả ảnh cũ gắn sự kiện.
- `GET /hub/trips/{tripId}/trip-incidents` cùng bộ lọc với Driver. Admin, trưởng chi nhánh và điều phối viên có trips.read theo phạm vi chuyến.
- `POST /hub/trips/{tripId}/trip-incidents/{id}/actions` chỉ điều phối viên có trips.publish trong phạm vi. Body gồm action ACKNOWLEDGE hoặc RESOLVE, version của hồ sơ và driverMessage 1–2.000 ký tự. Phản hồi HTTP 201 gồm id, commandId, eventId, status, version, acknowledgedAt và resolvedAt. OPEN v1 → ACKNOWLEDGED v2 → RESOLVED v3. Phản hồi sẽ hiển thị cho tài xế.
