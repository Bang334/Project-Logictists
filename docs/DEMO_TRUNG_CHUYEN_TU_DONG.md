# Demo trung chuyển tự động giữa các kho

Trên màn hình **Điều phối tự động**, chọn phạm vi toàn công ty và **Tối ưu tất cả**. Kiểm tra danh sách có `HUB-GHEP-01` và `HUB-GHEP-02`. Bộ mẫu 100 đơn riêng không chứa hai đơn này. Có thể xem phương án trước khi phát hành chuyến.

Hai đơn demo đều có tuyến trực tiếp đang hoạt động và để trống kho trung chuyển. Trong 137 đơn tại thời điểm kiểm tra, 135 đơn thuộc luồng tự động. Hai đơn đã chỉ định kho trước là `HUB-DEMO-TC-001` và `HUB-DEMO-TC-002`.

## Vì sao đi qua Cần Thơ lại tiết kiệm?

Trong lượt thử, `HUB-GHEP-01` (45 kg) đi từ Cần Thơ đến Đồng Nai trên cùng một xe. `HUB-GHEP-02` (55 kg) và `RL100-100` có tổng cộng 7 kiện từ Đồng Nai đi Quảng Ngãi. Nếu chỉ chuyển một đơn sang xe khác, xe ban đầu vẫn phải đi Quảng Ngãi để giao đơn còn lại.

Khi chuyển cả hai đơn tại kho Cần Thơ, xe ban đầu giảm 1.182,94 km. Xe nhận vốn đã ghé Cần Thơ rồi đi về phía Hà Nội, chỉ tăng 17,39 km để giao ở Dung Quất. Vì vậy tổng quãng đường của đội xe giảm dù từng kiện có thể đi vòng.

| Cùng 135 đơn, 645 kiện | Trước khi xét trung chuyển | Sau khi xét trung chuyển |
|---|---:|---:|
| Số chuyến | 13 | 13 |
| Đơn chưa xếp | 0 | 0 |
| Quãng đường | 18.536,92 km | 17.371,37 km |
| Chi phí dự toán | 176.886.808 đ | 170.642.850 đ |

Mức giảm dự toán là **6.243.958 đ (3,53%)**, đã tính 100.000 đ phí bàn giao. Đây là kết quả chạy bước trung chuyển trên phương án trực tiếp đã lưu với 133 đơn tự động và hai đơn thử trước khi ghi vào dữ liệu demo. Lượt tối ưu mới có thể chọn tuyến khác tùy lịch, thứ tự đơn, tài nguyên và thời gian tìm kiếm.

## Điều kiện chọn

Bộ giải có thể xét đơn nguyên trên chuyến chở cả đơn đã tách, giữ nguyên các phần hàng đã tách. Bộ giải xét thêm nhóm 2–4 đơn giao liên tiếp cùng kho, kiểm tra thời gian bàn giao, xếp dỡ và lịch tài nguyên. Phương án phải giảm cả chi phí dự toán sau phí và điểm mục tiêu, đồng thời giao đủ các kiện đã được xếp.
