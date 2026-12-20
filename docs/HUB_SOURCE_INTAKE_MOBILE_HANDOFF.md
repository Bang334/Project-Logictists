# Bàn giao TV3 · Đối soát số kiện tại kho nguồn

## Luồng và hợp đồng API

Shop Live tiếp tục đọc `GET /hub/orders/:id`. Phản hồi giữ nguyên trạng thái đơn hiện hành và bổ sung `hubIntakeReview` (có thể null hoặc vắng trên backend cũ). Dùng `version` ở cấp đơn cho mọi lệnh. Backend xác minh tài khoản khách sở hữu đơn và Điều phối viên thuộc chi nhánh nguồn. Lệnh ghi dùng bearer token và `Idempotency-Key` từ 16–100 ký tự. Retry cùng nội dung dùng lại key cũ.

```json
{
  "version": 9,
  "status": "CONFIRMED",
  "hubIntakeReview": {
    "state": "AWAITING_CUSTOMER",
    "declaredCount": 5,
    "receivedCount": 3,
    "damagedCount": 0,
    "missingPackageIds": ["<uuid-kiện-4>", "<uuid-kiện-5>"],
    "extraPackageIds": [],
    "priorAmountVnd": "250000",
    "amountVnd": null,
    "receiptId": "<uuid-phiếu>"
  }
}
```

Ánh xạ mã kiện từ `items[].packages[]` khi còn trong danh sách vận chuyển. Lịch sử danh sách đã khai và kiện bị loại vẫn được giữ trong bằng chứng kho và sự kiện chấp nhận. `amountVnd` là tổng cước điều phối viên gửi cho khách, đơn vị VND. Giá null nghĩa là đang chờ báo giá. `priorAmountVnd` là tổng tiền đã lưu trước khi đối soát. Đơn có cước lưu bằng 0 chỉ cho biết giá trị đang lưu.

| `hubIntakeReview.state` | Hành vi Shop Live |
|---|---|
| `AWAITING_QUOTE` | Chờ điều phối viên gửi cước đối soát. |
| `AWAITING_CUSTOMER` | Khi thiếu kiện, hiện **Hủy để tạo đơn mới** và **Bổ sung kiện còn thiếu** (bổ sung chỉ áp dụng cho đơn không có kiện dư). Với đơn chỉ dư kiện, hiện quyết định theo báo giá hiện hành. |
| `AWAITING_SUPPLEMENT` | Hiện tiến độ kho nhận bổ sung và nút **Hủy**. |
| `AWAITING_FINAL_QUOTE` | Hiện đã nhận đủ, đang chờ cước cuối, và nút **Hủy**. |
| `AWAITING_FINAL_CUSTOMER` | Hiện cước cuối và hai nút **Xác nhận cước**, **Hủy**. |
| `ACCEPTED` | Hiện số kiện và cước khách đã đồng ý. |
| `CANCELLED` | Hiện đơn đã hủy. Kiện trạng thái `RETURN_HELD` còn chờ kho xác nhận trả khách. Với đơn thiếu kiện, App có nút mở luồng tạo đơn mới. Đơn mới được kho nhận theo phiếu riêng sau khi bàn giao lại, giữ lịch sử phiếu gốc. |

Mobile gửi `POST /hub/orders/:id/intake/decision` với một trong các payload sau.

```json
{ "version": 9, "decision": "ACCEPT", "acceptedAmountVnd": 180000 }
```

```json
{ "version": 9, "decision": "SUPPLEMENT" }
```

```json
{ "version": 9, "decision": "CANCEL" }
```

HTTP 201 trả chi tiết đơn sau quyết định. HTTP 409 `ORDER_VERSION_CONFLICT` hoặc `HUB_INTAKE_PRICE_CHANGED` cần tải lại đơn và để khách xác nhận lại. `ACCEPT` trên đơn còn thiếu trả HTTP 409 `HUB_INTAKE_MISSING_PACKAGES`, kể cả khi đơn từng có báo giá. Đơn ngoài tài khoản trả 404. Chỉ báo thành công sau phản hồi máy chủ.

Điều phối viên dùng `POST /hub/orders/:id/intake/quote`, body `{ "version": 8, "amountVnd": 180000 }`. Đây là báo giá do điều phối viên nhập vì luồng hiện tại chưa có biểu cước theo số kiện. Phiếu từ chuyến `FROM_TRIP` và API Driver giữ nguyên nghiệp vụ.

## Nghiệm thu phối hợp

1. Khai 5, kho nhận 3. Chọn **Hủy để tạo đơn mới**, kiểm tra phiếu cũ giữ cả 5 dòng, 3 kiện chờ trả và đơn cũ không vào kế hoạch. Kho bàn giao lại, tiếp nhận 3 kiện bằng đơn mới và xác nhận đã thu cước của đơn mới.
2. Khai 5, kho nhận 3. Chọn **Bổ sung**, kiểm tra tiến độ 3/5 → 4/5 → 5/5. Đơn chỉ vào hàng chờ lập chuyến sau khi khách chấp nhận cước cuối và kho xác nhận đã thu.
3. Khai 5, kho nhận 6. App hiển thị kiện dư, cước và hai lựa chọn. Khi khách hủy, đối chiếu kiện giữ tại kho và xác nhận trả trên Web.
4. Gửi lại cùng lệnh, cước thay đổi trong lúc khách mở app, đơn của khách khác và kiện hỏng phải được xử lý đúng.
5. Nếu phiếu nguồn xác nhận có kiện **Hư hỏng** đã thực nhận, Shop đọc `hubIntakeReview.damage` và tổng cước mới từ chi tiết đơn. Gửi `{ "version": 9, "decision": "ACCEPT_REMAINING", "acceptedAmountVnd": 180000 }` tới API decision để chấp nhận, hoặc gửi `CANCEL` để hủy. Kho có thể ghi nhận khách đồng ý tại quầy qua `POST /warehouses/:id/inbound-orders/:orderId/accept-remaining` với `{ "version": 9, "acceptedAmountVnd": 180000 }`. Cả hai dùng `Idempotency-Key`. Sau khi chấp nhận, kiểm tra cước chỉ tính trên kiện còn nguyên và đơn chỉ vào lập kế hoạch sau khi kho xác nhận đã thu. Kiện hỏng chờ trả khách, còn phiếu gốc vẫn tra cứu được. Khi có kiện thật sự thiếu, chờ bổ sung hoặc hủy đơn theo quy trình thiếu kiện.

Luồng dùng `20261214160000_hub_source_intake_review` và `20261221100000_hub_source_damage_decision`. Trigger chỉ cho loại kiện đã ghi nhận hỏng khỏi dòng vận chuyển sau khi khách đồng ý, trong khi mã đơn, mã kiện và phiếu gốc vẫn được lưu. Web thao tác ở **Người gửi bàn giao**, **Phiếu kiểm đếm**, **Kiện tại kho** và **Yêu cầu vận chuyển liên kho**.
