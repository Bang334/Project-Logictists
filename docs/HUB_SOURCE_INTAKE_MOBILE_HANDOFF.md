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
    "amountVnd": 180000,
    "receiptId": "<uuid-phiếu>"
  }
}
```

Ánh xạ mã kiện từ `items[].packages[]` khi còn trong danh sách vận chuyển. Lịch sử danh sách đã khai và kiện bị loại vẫn được giữ trong bằng chứng kho và sự kiện chấp nhận. `amountVnd` là tổng cước điều phối viên gửi cho khách, đơn vị VND. Giá null nghĩa là đang chờ báo giá. `priorAmountVnd` là tổng tiền đã lưu trước khi đối soát. Đơn có cước lưu bằng 0 chỉ cho biết giá trị đang lưu.

| `hubIntakeReview.state` | Hành vi Shop Live |
|---|---|
| `AWAITING_QUOTE` | Chờ điều phối viên gửi cước đối soát. |
| `AWAITING_CUSTOMER` | Hiện số kiện khai, thực nhận, kiện thiếu/dư, cước cũ/mới và nút **Đồng ý**, **Hủy**. Hiện **Bổ sung kiện** khi có kiện thiếu và không có kiện dư. Ẩn **Đồng ý** nếu chưa nhận kiện nào hoặc còn kiện hỏng. |
| `AWAITING_SUPPLEMENT` | Hiện tiến độ kho nhận bổ sung và nút **Hủy**. |
| `AWAITING_FINAL_QUOTE` | Hiện đã nhận đủ, đang chờ cước cuối, và nút **Hủy**. |
| `AWAITING_FINAL_CUSTOMER` | Hiện cước cuối và hai nút **Xác nhận cước**, **Hủy**. |
| `ACCEPTED` | Hiện số kiện và cước khách đã đồng ý. |
| `CANCELLED` | Hiện đơn đã hủy. Kiện trạng thái `RETURN_HELD` còn chờ nhận lại tại kho. |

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

HTTP 201 trả chi tiết đơn mới. HTTP 409 `ORDER_VERSION_CONFLICT` hoặc `HUB_INTAKE_PRICE_CHANGED` cần tải lại đơn và để khách xác nhận lại. Trạng thái không hợp lệ cũng trả 409. Đơn ngoài tài khoản trả 404. Chỉ báo thành công sau phản hồi máy chủ. Đăng ký sự kiện đơn nếu phiên Mobile hỗ trợ realtime, đồng thời tải lại khi mở màn hoặc quay lại app.

Điều phối viên dùng `POST /hub/orders/:id/intake/quote`, body `{ "version": 8, "amountVnd": 180000 }`. Đây là báo giá do điều phối viên nhập vì luồng hiện tại chưa có biểu cước theo số kiện. Phiếu từ chuyến `FROM_TRIP` và API Driver giữ nguyên nghiệp vụ.

## Nghiệm thu phối hợp

1. Khai 5, kho nhận 3. Chọn **Đồng ý**, đối chiếu đúng cước, kiểm tra chỉ 3 kiện vào kế hoạch và bằng chứng 2 kiện thiếu còn truy được.
2. Khai 5, kho nhận 3. Chọn **Bổ sung**, kiểm tra tiến độ 3/5 → 4/5 → 5/5. Đủ kiện vẫn chờ điều phối viên gửi cước cuối. Chỉ sau khi khách chấp nhận cước, đơn mới vào READY.
3. Khai 5, kho nhận 6. App hiển thị kiện dư, cước và hai lựa chọn. Khi khách hủy, đối chiếu kiện giữ tại kho và xác nhận trả trên Web.
4. Gửi lại cùng lệnh, cước thay đổi trong lúc khách mở app, đơn của khách khác và kiện hỏng phải được xử lý đúng.

Migration `20261214160000_hub_source_intake_review` thêm hai cột JSON nullable và trạng thái giữ hàng `INTAKE_REVIEW`. Trigger tiếp tục bảo vệ kiện đã thực nhận. Ngoại lệ hẹp cho kiện chưa từng nhận được loại khỏi bản kê vận chuyển khi khách chấp nhận giao thiếu, giữ mã đơn và bằng chứng phiếu. Áp migration trên database QA trước khi đổi backend. Web thao tác ở **Người gửi bàn giao**, **Phiếu kiểm đếm**, **Kiện tại kho** và **Yêu cầu vận chuyển liên kho**.
