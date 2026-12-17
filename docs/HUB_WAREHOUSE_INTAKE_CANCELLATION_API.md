# Hủy và trả hàng tại kho nguồn

Điều phối viên gửi phương án kho và cước dự kiến theo luồng hiện có. Shop cho khách xác nhận phương án hoặc tự hủy trước khi giao kho. Với đơn nhận bình thường, hệ thống tính cước chính thức từ phiếu đã xác nhận và Web kho hiển thị cước để nhân viên báo trực tiếp cho khách.

## Shop Live

| API | Hợp đồng |
|---|---|
| `POST /hub/orders`, `PATCH /hub/orders/:id`, `POST /hub/orders/:id/submit` | Trả `hubEstimatedAmountVnd` tính từ thông tin khai báo và biểu cước đang có hiệu lực khi đủ biểu cước cho tất cả chặng. `null` nghĩa là đang chờ báo cước. Điều phối viên vẫn gửi phương án cho khách và lưu biểu cước áp dụng tại bước duyệt. |
| `POST /hub/orders/:id/confirm-service` | Gửi `version`, `acceptedProtectionFeeVnd` và `acceptedEstimatedAmountVnd` nếu đơn có cước dự kiến. HTTP 201 trả chi tiết đơn. |
| `POST /hub/orders/:id/cancel` | Gửi `{ "version": 7, "reason": "Khách từ chối phương án" }`. HTTP 201 trả chi tiết đơn, `status: "CANCELLED"`, `hubCustomerCanCancel: false` và `hubWarehouseReturn: null` đối với hủy trước khi giao kho. |
| `GET /hub/orders`, `GET /hub/orders/:id` | Đọc `version`, `status`, `hubCustomerCanCancel`, `hubWarehouseReturn`, `hubEstimatedAmountVnd`, `hubFinalAmountVnd`, `hubPaidAt`, `hubPaidAmountVnd`. Chi tiết đơn có `cancellation` chứa lý do và thời điểm hủy. |
| `GET /hub/orders/:id/tracking` | Có `hubCustomerCanCancel`, `hubWarehouseReturn`, `hubEstimatedAmountVnd`, `hubFinalAmountVnd`, `hubPaidAt`, `hubPaidAmountVnd` và lịch sử từng kiện. Dùng chi tiết đơn để lấy `version` mới trước khi ghi. |

Các khoản cước trả bằng số nguyên VND. Hiển thị `hubEstimatedAmountVnd` là **Cước dự kiến**. Sau khi kho xác nhận phiếu nhận hợp lệ, tải lại đơn hoặc tracking khi nhận `hub:order-updated` và hiển thị `hubFinalAmountVnd` là **Cước chính thức**. Hiển thị **Chờ báo cước** khi giá dự kiến là `null`, và chờ kho cập nhật khi giá chính thức là `null`. Cước dự kiến trước duyệt là giá tham khảo. Khi điều phối viên gửi phương án, App lấy số mới từ chi tiết đơn để gửi `acceptedEstimatedAmountVnd`.

Ví dụ một đơn theo biểu cước trong bộ kiểm thử. App hiển thị kết quả do Backend trả ở từng mốc.

| Mốc | `hubEstimatedAmountVnd` | `hubFinalAmountVnd` | `hubPaidAmountVnd` |
|---|---:|---:|---:|
| Tạo đơn | 9000 | `null` | `null` |
| Kho xác nhận phiếu cân đo | 9000 | 15000 | `null` |
| Kho ghi nhận đã thu | 9000 | 15000 | 15000 |

Phiên bản API này dùng công thức đang vận hành của biểu cước. Biên lợi nhuận và chi phí bốc dỡ bổ sung được ghi nhận ở mức nghiệp vụ trong [kế hoạch TMS](../KE_HOACH_TMS.md#luong-xac-nhan-va-thanh-toan-don-lien-kho).

`hubCustomerCanCancel` cho phép tự hủy đơn của khách đang `DRAFT` hoặc `CONFIRMED`, trong 24 giờ kể từ lúc đặt và trước khi kho ghi nhận phiếu nguồn đang hoạt động hoặc đã xác nhận, hàng đã có vị trí thực tế, lên xe hoặc được bàn giao. Backend kiểm tra lại điều kiện trong lệnh hủy. Sau bàn giao, Shop tải lại trạng thái từ Backend. Luồng quyết định riêng cho đối soát thiếu/dư tiếp tục dùng `hubIntakeReview` và lệnh hiện có.

`hubWarehouseReturn` là `null` nếu đơn chưa đi qua nhánh hủy do từ chối cước tại kho. Phản hồi dưới đây cho thấy kho đã trả một trong hai kiện.

```json
{
  "status": "CANCELLED",
  "hubCustomerCanCancel": false,
  "hubFinalAmountVnd": 15000,
  "hubPaidAt": null,
  "hubPaidAmountVnd": null,
  "hubWarehouseReturn": {
    "warehouseId": "00000000-0000-4000-8000-000000000002",
    "status": "PENDING",
    "pendingPackageCount": 1,
    "returnedPackageCount": 1
  }
}
```

`PENDING` còn kiện chờ trả. `RETURNED` đã bàn giao hết. Kiện chờ trả mang trạng thái `RETURN_HELD` và giữ vị trí kho. Sau bàn giao, kiện chuyển `CANCELLED`, xóa vị trí đang giữ và có sự kiện `RETURNED`. Shop có thể tải lại khi nhận `hub:order-updated` hoặc mở lại màn. Dùng `hubPaidAt` và `hubPaidAmountVnd` để hiển thị khoản thực thu tại kho. Đơn từ chối cước trong luồng này chưa thu tiền.

## Web kho

| API | Hợp đồng |
|---|---|
| `GET /warehouses/:id/inbound-orders?view=handoff` | `payment` có `version` và `amountVnd` khi đủ điều kiện thu. `canCancelAtWarehouse: true` cho đơn nhận bình thường đang chờ thu. |
| `POST /warehouses/:id/inbound-orders/:orderId/cancel` | Nhân viên kho nguồn gửi `version` và `reason`. Đơn phải chưa thu tiền, chưa phân chuyến, có cước chính thức và kiện hợp lệ đang giữ tại kho nguồn. HTTP 201 trả `{ "id": "<orderId>", "version": 8, "status": "CANCELLED", "pendingPackageCount": 2 }`. |
| `GET /warehouses/:id/packages` | `intakeReturnPending: true` cho kiện chờ trả khách. |
| `POST /warehouses/:id/packages/:packageId/intake-return` | Gửi `{ "version": 3, "reason": "Tên người nhận lại kiện" }`, dùng phiên bản kiện. HTTP 201 trả `{ "id": "<packageId>", "version": 4 }`. |
| `POST /warehouses/:id/intake-bills/:orderId/confirm-payment` | Nhân viên kho nguồn gửi `version` và `amountVnd`. HTTP 201 trả `id`, `version`, `amountVnd`, `paidAt`. Các điều kiện thu tiền và lập chuyến hiện hành tiếp tục áp dụng. |
| `GET /warehouses/:id/intake-invoices` | Tab **Hóa đơn** liệt kê khoản đã thu và đơn khách từ chối cước tại đúng kho nguồn. Chi tiết gồm mã đơn, khách hàng, số tiền, người xử lý, thời điểm thu hoặc từ chối và lý do từ chối. |
| `GET /warehouses/:id/receipts?orderId=<id>` | Chi tiết hóa đơn dùng danh sách phiếu xác nhận của đơn tại kho đang xem. Nếu một phiếu chứa nhiều đơn, phản hồi chỉ chứa các kiện của đơn được chọn. Phiếu nháp vẫn xử lý qua **Người gửi bàn giao → Quản lý phiếu kiểm đếm**. |

Các lệnh ghi dùng bearer token và `Idempotency-Key` từ 16 đến 100 ký tự. Khi thử lại cùng lệnh, dùng lại khóa và nội dung gửi ban đầu. `409 ORDER_VERSION_CONFLICT` yêu cầu tải lại đơn. `403 HUB_CUSTOMER_CANCEL_UNAVAILABLE` nghĩa là khách đã qua thời điểm được tự hủy. `409 HUB_INTAKE_CANCEL_UNAVAILABLE` nghĩa là đơn chưa đủ điều kiện hủy ở kho hoặc đã được xử lý. Đơn ngoài phạm vi trả 404. Phiên bản kiện cũ hoặc kiện đã trả bị chặn; sau HTTP 409, tải lại tồn kho để đối chiếu. Nhân viên kho mở **Kho → Người gửi bàn giao** để hủy và **Kiện tại kho** để xác nhận trả đúng kiện.
