# Driver v24 – Ảnh bàn giao và báo hư theo kiện

Mọi đường dẫn Driver dưới đây nối vào `/hub/driver/assignments/{tripId}`. Dùng Bearer token của tài xế chính được phân công. Backend phục vụ Mobile cần chạy cùng phiên bản API với Web và dùng chung bucket riêng tư `driver-proofs`. Chỉ Backend giữ khóa. Giữ contract [sự cố trong chuyến](TV2-TV3-TRIP-INCIDENTS.md) cho sự cố xe, đường đi và tài xế.

## 1. Quyền theo tác vụ

`GET /proof-readiness` trả `tripVersion`, `assignmentVersion`, `items[]`. Mỗi dòng gồm `arrivedAt, stopId, taskId, allocationId, packageId, action, handoverProofId, canUploadHandoverPhoto, canReplaceHandoverPhoto, handoverLockedReason, canUploadIncidentPhoto, canReportDamage, damageLockedReason`. Lý do khóa có thể là null. Tải lại khi mở màn hình, đổi phiên, Arrive, Depart, kho xác nhận, gửi thành công hoặc gặp xung đột. Thiếu dòng thì khóa thao tác.

| Tiến độ của kiện | Ảnh HANDOVER | Báo hư và ảnh INCIDENT |
|---|---|---|
| Chưa Arrive kho lấy | Khóa | Khóa |
| Đang ở lượt lấy, kể cả stop COMPLETED chưa Depart | LOAD | Dùng LOAD |
| Đã Depart, kiện còn trên xe của chuyến | Chỉ xem LOAD | Dùng đúng stopId và taskId của LOAD vừa chở kiện này |
| Đã Arrive lượt giao kiện | UNLOAD | Dùng UNLOAD |
| Kho đã nhận kiện hoặc chuyến hoàn tất | Chỉ xem | Chỉ xem |

Backend kiểm tra lại phiên thực thi, phiên bản, lượt ghé, phân bổ và tình trạng thực tế. Giờ kế hoạch không mở quyền. Ảnh là tùy chọn. Upload và báo hư giữ nguyên bàn giao, trạng thái chuyến, lương, điều phối và điều kiện Finish.

## 2. Hai lệnh ghi độc lập

Cả hai gửi `stopId, taskId, packageId, allocationId` dạng UUID và hai số nguyên `expectedTripVersion, expectedAssignmentVersion` từ readiness. Mỗi lệnh có header `Idempotency-Key` riêng, 16–100 ký tự thuộc `[A-Za-z0-9_-]`. Mốc giờ dùng ISO 8601 kèm múi giờ, từ lúc bắt đầu phiên và từ lúc đến điểm liên quan.

**Bước 1 nếu có ảnh** — `POST /executions/{executionId}/proofs`, multipart/form-data.

- Thêm `file` JPEG hoặc PNG tối đa 5 MiB, `mime` trùng MIME của file, `size` theo byte, `sha256` gồm 64 ký tự hex thường, `capturedAt` không vượt giờ máy chủ.
- `purpose=HANDOVER` mặc định nếu bỏ qua. Khi thay ảnh gửi thêm `replacesId=handoverProofId`. LOAD và UNLOAD phân biệt bằng tác vụ.
- `purpose=INCIDENT` cho ảnh sự cố mới. Bỏ hẳn `replacesId`. Lưu riêng từng lần.
- HTTP 201 trả `commandId, evidenceId, executionId, stopTaskId, packageId, allocationId, purpose, sha256, size, mime, verifiedAt, replacesId`. Lưu evidenceId vào hàng đợi trước bước 2.

**Bước 2** — `POST /executions/{executionId}/package-incidents`, JSON.

- Thêm `kind="DAMAGED"`, `note` có nội dung tối đa 2.000 ký tự, `observedAt` cho phép lệch tương lai tối đa 5 giây, `expectedIncidentVersion` và tùy chọn `proofId`.
- `GET /package-incidents` trả mảng hồ sơ. Ghép theo stopId và packageId, dùng version hiện tại hoặc 0 nếu chưa có.
- Gửi `proofId=evidenceId` của bước 1 trong cùng phiên, đúng tác vụ và kiện. Mỗi ảnh INCIDENT chỉ gắn một sự kiện. Nếu không kèm ảnh thì bỏ trường. Để tương thích v23, Backend cũng nhận ảnh HANDOVER hiện hành khi còn quyền bàn giao.
- HTTP 201 trả `commandId, incidentId, eventId, version, stopId, packageId, occurredAt`. Chỉ lúc này mới báo gửi thành công.

## 3. Lịch sử

- `GET /proof-history?offset=0&limit=25` với limit tối đa 100 trả `offset, limit, total, items`. Dòng ảnh gồm `id, purpose, stopId, stopTaskId, action, packageId, allocationId, capturedAt, uploadedAt, supersedesId, isCurrent, incidentEvents[]`. Sự kiện có `id, incidentId, occurredAt`. Ảnh INCIDENT chưa gắn báo cáo có mảng rỗng. Phân loại theo purpose trước rồi mới xét action.
- `GET /proof-history/{proofId}/content` trả nhị phân. Dùng hai API lịch sử cho ảnh của chính tài xế kể cả sau khi kết thúc phiên hoặc chuyến, với phân công ACCEPTED hoặc COMPLETED và đăng nhập hợp lệ. API cũ `GET /executions/{executionId}/proofs` chỉ liệt kê ảnh bàn giao hiện hành.
- Web giám sát dùng `GET /hub/trips/{tripId}/driver-proofs` với bộ lọc purpose và `view=HISTORY` để xem cả ảnh thay thế. Thêm `/{proofId}/content?view=HISTORY` vào đường dẫn gốc để đọc ảnh theo quyền chuyến. Ảnh INCIDENT xuất hiện trên Web khi đã gắn báo cáo.

## 4. Lỗi và hàng đợi SQLite

| Mã hoặc lý do khóa | Cách xử lý |
|---|---|
| HUB_VISIT_ARRIVAL_REQUIRED | Chờ Arrive đúng lượt |
| PACKAGE_HANDOVER_ALREADY_RECORDED, PACKAGE_OUTSIDE_CUSTODY, TRIP_ALREADY_COMPLETED | Khóa thao tác tương ứng, tải lại quyền cho kiện |
| TRACKING_SCOPE_DENIED | Giữ nháp, kiểm tra phiên và phân công |
| VERSION_CONFLICT, ACTIVE_PROOF_CHANGED | Tải lại quyền, ảnh hiện hành và phiên bản hồ sơ |
| PACKAGE_TARGET_NOT_FOUND, DRIVER_PROOF_NOT_FOUND | Đối chiếu tài xế, phiên, tác vụ, kiện và phân bổ |
| INCIDENT_REPLACEMENT_FORBIDDEN, INCIDENT_PROOF_ALREADY_USED | Bỏ replacesId với INCIDENT, kiểm tra sự kiện đã gửi |
| INVALID_PHOTO_BYTES, PHOTO_HASH_MISMATCH | Kiểm tra tệp và tính lại thông số |
| INVALID_PHOTO_TIME, INVALID_INCIDENT_TIME, INCIDENT_NOTE_REQUIRED | Kiểm tra đồng hồ, thời điểm thực tế và nội dung |
| IDEMPOTENCY_KEY_REQUIRED, IDEMPOTENCY_CONFLICT | Kiểm tra khóa và nội dung đã lưu |

Khi mất phản hồi, gửi lại cùng khóa, cùng phiên và nguyên nội dung nếu còn quyền. Dùng backoff có giới hạn. Nếu đã nhận evidenceId chỉ thử lại báo cáo. Khi hết phiên hoặc đổi tác vụ, giữ nháp, đối chiếu lịch sử rồi yêu cầu tài xế xác nhận lại trước lệnh mới. Không tự đổi mục đích, thời gian, điểm hoặc chuyển ảnh qua phiên khác.

TV3 kiểm thử Realme với mất mạng giữa hai bước, hết phiên khi nhập, chụp trước và sau Depart, báo hư không ảnh, xác nhận kho đích và đọc lại lịch sử sau Finish.
