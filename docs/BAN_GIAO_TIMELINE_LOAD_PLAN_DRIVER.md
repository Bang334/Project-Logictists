# Timeline và Load Plan cho Driver

Ứng dụng lấy bản đã phát hành qua `GET /hub/driver/assignments/{tripId}/published-plan`. Phản hồi là `{ tripId, plan }`. `plan` có thể là `null` khi chuyến chưa có Load Plan hợp lệ gắn với phiên bản đã duyệt. Dùng `plan.id`, `plan.revision` và `plan.sourceTripVersion` để nhận diện bản kế hoạch khi tải lại.

Màn Driver hiện gọi endpoint này ở [product-read.tsx](../mobile/src/features/driver-v2/product-read.tsx). Bổ sung các trường dưới đây vào bộ đọc phản hồi hiện có.

## Lịch chuyến

- `plan.schedule` chứa `timelineRevision`, `timeline` và `restBreaks`. `timelineRevision = 2` là phiên bản cấu trúc timeline. Lấy revision của kế hoạch từ `plan`.
- Mỗi đoạn có `sequence`, `type`, `legAfterSequence`, `startAt`, `endAt`, `durationSec` và `stopSequence` khi có điểm đích. Thời điểm ở UTC. `stopSequence` và `legAfterSequence` khớp số thứ tự của điểm dừng trong chuyến. Đoạn về điểm kết thúc có thể chỉ có `legAfterSequence`.
- Các loại là `DRIVE`, `WAIT`, `SERVICE`, `REST_CONTINUOUS` và `REST_DAILY`. Dùng `timeline` để vẽ lịch. `restBreaks` là dữ liệu chi tiết của cùng các khoảng nghỉ.
- Giá trị `schedule: null` biểu thị bản kế hoạch chưa có timeline theo cấu trúc này. Giờ đến, rời và trạng thái thực tế tiếp tục lấy từ chi tiết chuyến.

## Bố trí và đường thao tác

| Dữ liệu theo bước | Cách dùng |
| --- | --- |
| `stepNumber`, `operationType`, `taskIds` | Tìm bước theo task đang hiển thị trong chi tiết chuyến. |
| `placements` | Bố trí sau khi hoàn tất bước. Liên kết kiện qua `packageId`, kiện đỡ qua `supportPackageId`. |
| `accessPaths` | Đường ra cửa và vật cản của các kiện còn trên xe **sau** bước. |
| `unloadPaths` | Đường dỡ theo thứ tự thực hiện. Khởi đầu từ bố trí cuối bước trước, rồi bỏ từng kiện khỏi sơ đồ theo thứ tự mảng. |
| `weightBalance` | Phân bố hàng dự kiến **sau** bước. Hiển thị `status`: `EMPTY`, `BALANCED`, `MODERATE` hoặc `IMBALANCED`. |

Mỗi đường có `packageId`, `isClear`, `points: [{ xMm, yMm, zMm }]` và `blockerPackageIds`. Các ID đều là `Package.id`. Tọa độ thùng và đường thao tác dùng mm, với x tăng về cửa sau, y theo chiều ngang và z hướng lên. Điểm trên đường biểu diễn vị trí góc neo của kiện, gồm đoạn nâng nếu có. Khi mảng `unloadPaths` rỗng tại một bước dỡ, hiển thị rằng kế hoạch chưa có đường thao tác cho bước đó.

`weightBalance` có thể là `null`. Các trường gồm `cgXMm`, `cgYMm`, `lateralImbalancePercent`, `longitudinalImbalancePercent` và `totalWeightKg`. Các tỷ lệ biểu diễn độ lệch trọng tâm của hàng so với tâm thùng, tính theo nửa chiều rộng hoặc nửa chiều dài. Trạng thái do Optimizer tính. Dùng các số liệu này để mô tả phân bố hàng theo kế hoạch. Điều kiện cho phép Depart do backend quyết định.

## Ca kiểm tra khi lắp Mobile

Ghi nhận nghỉ qua `POST /hub/driver/assignments/{tripId}/executions/{executionId}/rest` với header `Idempotency-Key`. Gửi `action` là `START` hoặc `END`, `plannedStartAt` lấy từ `restBreaks[].startAt`, cùng `expectedTripVersion` và `expectedAssignmentVersion`. Thời điểm do server ghi khi nhận lệnh. Phản hồi `GET .../published-plan` có `restEvents` của phân công hiện tại để khôi phục trạng thái sau khi tải lại. Khi đổi phiên bản hoặc sai chặng, tải lại kế hoạch rồi dùng trạng thái đã xác nhận từ API.

1. Mở chuyến có nghỉ giữa chặng và thấy các đoạn lái trước và sau nghỉ theo timeline.
2. Mở một bước dỡ hai kiện chồng. Kiện trên đi ra trước, rồi đường của kiện dưới dùng bố trí đã bỏ kiện trên.
3. Mở bản kế hoạch cũ và kiểm tra UI với `schedule: null`, `weightBalance: null` hoặc `unloadPaths: []`.
4. Tải lại kế hoạch khi revision đổi và dựng lại lịch cùng bố trí từ bản mới.
