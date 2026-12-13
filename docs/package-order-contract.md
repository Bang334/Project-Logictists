# Hợp đồng Package / khung giờ sau merge

> **Chốt 03/11/2026 — hủy trước phân công:** ADMIN/DISPATCHER có `orders.write` trong scope được hủy DRAFT/CONFIRMED chưa có phân công/lịch sử vận chuyển, bắt buộc lý do. `POST /orders/:id/cancel` nhận `{version, reason}` và `Idempotency-Key`; thành công đổi Order và mọi Package của dòng hàng sang CANCELLED, tăng version, giữ ID/quan hệ và ghi OrderEvent. Lệnh mới cho đơn đã hủy trả 409; cùng key/payload trả kết quả cũ sau kiểm tra quyền/scope hiện hành. Không phục hồi đơn đã hủy. Chi tiết API, khóa, kiểm thử và giới hạn: [Hủy đơn vận tải](WEB_ADMIN.md#huy-don-van-tai).

`cancellation` trong response đơn là `{reason, actorUserId, actorName, occurredAt}` hoặc null nếu chưa có sự kiện; không suy diễn metadata cho đơn cũ. Chi tiết và response lệnh mới có `cancellationAllowed` theo quyền và quan hệ hiện tại. Đây là gợi ý UI; lệnh hủy luôn kiểm tra lại sau khóa. Cached response idempotent có thể chứa trạng thái cũ; GET chi tiết để xem hiện trạng.

Consumer điều phối giữ nguyên `newDispatchOrderWhere` (chỉ CONFIRMED). Create thủ công và apply tự động khóa Order bằng `FOR UPDATE`, rồi đọc lại status/version/quan hệ trong transaction. Hủy dùng chính khóa row này, không lấy thêm khóa xe/tài xế sau đó. Job đang tính không cấm hủy, không bị hủy dây chuyền; proposal cũ bị chặn khi apply kiểm tra lại status/version. Không thay optimizer hoặc validator.

API bán lẻ `POST /sales-orders/:id/cancel` từ chối B2B_TRANSPORT (404), kể cả ADMIN, để không đi vòng qua version/khóa/kiểm tra lịch sử của lệnh vận tải.

> **Nghiệm thu 18/10/2026:** form sửa giữ nguyên mili giây của khung giờ; đơn/kiện có tác vụ hoặc lịch sử (kể cả StopTask chỉ liên kết Package) bị chặn sửa và loại khỏi danh sách chờ điều phối mới. Không đổi response hay thêm policy hủy. Ma trận kiểm thử, hai lỗi tái hiện và giới hạn tích hợp: [Nghiệm thu đơn–kiện](WEB_ADMIN.md#don-kien).

> **Cập nhật 16/10/2026:** Theo yêu cầu người dùng, mã nguồn app mobile và API thực thi riêng của Người 3 đã được gỡ, gồm phần chưa commit. Nội dung mobile bên dưới là tài liệu lịch sử/yêu cầu, không mô tả chức năng hiện có. Schema và migration được giữ để bảo toàn lịch sử dữ liệu.

## Bổ sung thực thi delivery ngày 12/10/2026

- QR xác định một Package tại task UNLOAD của assignment/stop tài xế đang thực thi. Quét không ghi dỡ hoặc giao; không dùng mã Order để đánh dấu cả lô.
- Tách PACKAGE_UNLOADED (tài xế giữ tại điểm), PACKAGE_RELOADED (xếp lại vị trí cố định trên cùng xe) và PACKAGE_DELIVERED (bàn giao người nhận có tên + ảnh POD đã xác minh). Không thêm PickupResult cho reload; không đổi LoadPlan.
- Custody = PickupResult gắn snapshot/xe + DriverDeliveryState/ExecutionEvent. Package.status LOADED không chứng minh còn trên xe: phải loại UNLOADED/DELIVERED, giữ ON_VEHICLE/FAILED khi tính tải/vật cản. Consumer pickup đã áp dụng.
- DeliveryResult DELIVERED/FAILED/NOT_COLLECTED riêng từng kiện. NOT_COLLECTED không phải giao thất bại. ActualQuantity UNLOAD=1 chỉ khi bàn giao, =0 khi kết thúc chưa giao/chưa pickup. Không tự đổi Order/Allocation/Assignment.status hoặc hoàn tất Trip.
- Consumer UNLOAD gọi adapter `/validate-execution-path` của SpatialValidator dùng chung, tập kiện thực tế/vị trí cố định, context hash/version; chặn khi plan/custody đổi hoặc không có đường. Giới hạn cửa sau/hướng cố định/64 kiện; không chạy optimizer/replan.
- Contract endpoint, POD private, migrations, policy đã chốt và giới hạn nghiệm thu: [MOBILE_DRIVER_DELIVERY_POD.md](../MOBILE_DRIVER_DELIVERY_POD.md). Người 1 review validator; Người 2 review schema/storage/auth/outbox. POD không dùng URL có hạn làm định danh bền vững.

## Nguồn dữ liệu

Order là đơn B2B; OrderItem là dòng hàng; mỗi Package là một kiện vật lý có UUID ổn định. `items[].packages[]` là nguồn tải duy nhất cho đơn B2B có `packageDataStatus=COMPLETE`. `OrderItem.quantity` và tổng đơn là dữ liệu tổng hợp do server tính, không nhân thêm vào danh sách Package. Package bán lẻ dùng PackageItem là mô hình riêng, không tự chuyển thành kiện B2B.

DB và API Package: `lengthMm`, `widthMm`, `heightMm` là số nguyên mm dương; `weightG` là chuỗi số nguyên gram dương (BigInt). `null` ở dữ liệu cũ nghĩa là chưa rõ; không đổi thành 0. Mã kiện unique, ID giữ nguyên khi sửa. Pickup/delivery dùng `pickupStopId` và `deliveryStopId`, không dựa vào vị trí hiển thị.

OrderStop có `type=PICKUP|DELIVERY`, `windowStart`, `windowEnd` ISO8601 có timezone và `windowBasis=SERVICE_START`. Đơn nháp và đơn xác nhận có thể bỏ trống cả cặp. Khi có dữ liệu hẹn, lưu đủ hai mốc và kiểm tra thứ tự trong từng cặp. Khung giờ mô tả lúc bắt đầu phục vụ. Thời lượng phục vụ được lưu riêng cho từng điểm. Giao diện dùng Asia/Ho_Chi_Minh và database lưu mốc thời gian theo UTC.

## Điều phối và optimizer

- `GET /orders/available-for-dispatch?branchId=...` chỉ trả đơn B2B đã xác nhận, đủ dữ liệu kiện, đủ điều kiện điều phối và trong phạm vi quyền.
- `GET /orders/:id` trả dòng và từng kiện. `POST /orders`, `PATCH /orders/:id`, `POST /orders/:id/confirm` dùng `Idempotency-Key`; sửa/xác nhận có `version`. Key cũ với payload khác hoặc version cũ trả 409.
- `packagesToCargoUnits` đổi mm ÷ 10 → cm, gram ÷ 1000 → kg cho Python; `CargoItem.id = Package.id`, `order_id = Order.id`, không sinh ID ảo theo quantity. `can_rotate=true` (cho phép xoay phẳng 90° trên mặt sàn `0°/90°/180°/270°`, không lật chiều cao, không xếp chồng theo `KE_HOACH_TMS.md` mục 6.5).
- Payload dùng `package_contract_version="1"`. Theo [chính sách thời gian giao hiện hành](../KE_HOACH_TMS.md#cập-nhật-chính-sách-thời-gian-giao-ngày-02112026), khung hẹn cũ được giữ để tra cứu. Khi lập phương án, backend tính mốc sớm nhất từ `orderedAt`, làm tròn lên theo giây so với `planningEpochIso` (UTC), và dùng cuối kỳ lập kế hoạch làm mốc cuối. Với kiện quay lại kho để giao tiếp, mốc lấy còn xét thời điểm kiện về kho. `pickup_service_time_sec` và `delivery_service_time_sec` vẫn là hai trường riêng.
- Snapshot và kết quả trả `items_loaded/items_unloaded`, placement `item_id` bằng UUID Package thật. Backend kiểm tra ID/stop/version rồi tạo một Allocation quantity=1 và hai StopTask mỗi kiện. Không tạo lại Package trong thao tác apply.
- `POST /trips/automatic-optimization` nhận branch + idempotencyKey, trả job. Poll `GET /trips/automatic-optimization/jobs/:id`, chọn phương án; `POST /trips/automatic-optimization/jobs/:id/apply` với `{ "candidateNumber": 1 }`. Apply dùng proposal đã ký lưu server và kiểm tra tài nguyên hiện tại trong transaction; không tự publish.
- `PATCH /trips/:id/publish` cần `{ "expectedVersion": n }`, quyền publish, planning snapshot và load plan hợp lệ. Mỗi LoadPlanStep bao phủ mọi task tại stop, placement tham chiếu kiện thật. Gateway phát thông báo để client tải snapshot được phân quyền.

## Ví dụ minh họa (không phải dữ liệu thật)

```json
{
  "id": "11111111-1111-4111-8111-111111111111",
  "orderItemId": "22222222-2222-4222-8222-222222222222",
  "packageCode": "EXAMPLE-PACKAGE",
  "lengthMm": 401,
  "widthMm": 302,
  "heightMm": 203,
  "weightG": "10001",
  "pickupStopId": "33333333-3333-4333-8333-333333333333",
  "deliveryStopId": "44444444-4444-4444-8444-444444444444"
}
```

Kiện ví dụ sang Python thành 40.1 × 30.2 × 20.3 cm, 10.001 kg, cùng ID. N kiện tạo N CargoItem; tổng 4 kiện 10.001 + 20.002 + 30.003 + 40.004 = 100.010 kg. Snapshot xếp hàng giữ độ chính xác gram, tránh sai số số thực làm thay đổi chữ ký khi lưu JSONB.

Người 1 tiếp tục sở hữu solver và validator hình học. Các sửa sau merge chỉ bảo đảm mapping kiện, service window, khóa/apply và tương thích contract; không tuyên bố toàn bộ validator xếp/dỡ đã nghiệm thu.

## Bổ sung merge chia đơn ngày 07/10/2026

- Giữ chính sách chia đơn trong `KE_HOACH_TMS.md`: chia tập Package, không chia một kiện, áp dụng đủ mọi kiện hoặc rollback toàn bộ. Chỉ dùng các Package B2B đã đối soát; không suy diễn kiện từ quantity hoặc PackageItem bán lẻ.
- Mỗi phần gửi solver có ID dạng `<Order.id>::split:<n>`, `source_order_id` giữ Order gốc; mỗi điểm ảo giữ `source_location_id` bằng OrderStop thật. Khung giờ, timezone và thời lượng lấy/giao được giữ nguyên trên từng phần.
- Kết quả stop có `order_id` là Order thật, `order_stop_id` là OrderStop thật, `allocation_id` là ID phần hàng trong solver. **`allocation_id` này không phải khóa của bảng Allocation.** `location_id` có thể là ID điểm ảo của phần hàng. ID trong `items_loaded`, `items_unloaded` và placement vẫn là UUID Package thật, không thêm tiền tố `package:` hay hậu tố theo quantity.
- Backend kiểm tra tập kiện toàn Order, tập lấy/giao mỗi phần, trùng kiện giữa các tuyến, thời gian và version. Trong cùng transaction: mỗi Trip nhận đúng Allocation/StopTask của tập kiện riêng; LoadPlanStep liên kết tất cả task của điểm phục vụ tương ứng; chỉ sau khi mọi chuyến đã lưu thành công mới chuyển trạng thái các kiện và Order.
- Không có thay đổi schema/migration trong đợt merge chia đơn này. Database dùng chung cần đối chiếu lịch sử `_prisma_migrations` bằng `npm run auth:preflight` trước khi nâng cấp.
- Đã kiểm chứng HTTP → queue → FastAPI/OR-Tools → PostgreSQL với đơn nhiều khối lượng kiện khác nhau, cả nguyên đơn và chia hai xe; test PostgreSQL riêng kiểm tra tranh chấp apply và rollback khi snapshot của chuyến thứ hai không khớp kiện.

- Khi sửa kế hoạch một chuyến đã chia, backend chỉ đưa tập kiện của chuyến đó vào kiểm tra tải và LoadPlan; không thay đổi quantity của dòng hàng gốc. Placement tham chiếu kiện của chuyến khác bị từ chối và rollback. Đã kiểm tra sửa kế hoạch rồi phát hành cả hai chuyến trên PostgreSQL riêng.
