# Chạy thử trung chuyển trên 267 đơn cloud

Đối chứng là các phương án đã lưu của cùng 267 đơn. Phương án #1, #2 và #3 của lượt hiện tại khớp số chuyến và chi phí trên màn hình điều phối. Bộ kiểm tra dùng ma trận Valhalla dựng lại từ 87 tọa độ của snapshot và đối chiếu đủ 1.993 kiện tới điểm giao cuối.

Giờ mở kho đọc từ cloud. Các giả định riêng của bài test gồm 10 phút mỗi thao tác bốc hoặc dỡ, 30 phút xử lý, lưu tối đa 24 giờ và phí theo từng dòng dưới đây. Bộ thử xét một lượt bàn giao giữa hai chuyến đã có lịch, có thể gộp nhiều đơn. Các kho đưa vào thử là kho có điểm trong ma trận tuyến.

| Đối chứng | Phí/đơn | Đã kiểm tra | Đơn trung chuyển | Giảm chi phí vận hành | Điểm chọn sau thử |
|---|---:|---:|---:|---:|---:|
| Lượt trong ảnh · #1 | 0 đ | 64 | 0 | 0 đ | 1.020.126.376 |
| Lượt trong ảnh · #1 | 50.000 đ | 64 | 0 | 0 đ | 1.020.126.376 |
| Lượt trong ảnh · #2 | 50.000 đ | 64 | 0 | 0 đ | 1.022.248.049 |
| Lượt trong ảnh · #3 | 50.000 đ | 64 | 1 | 10.392.311 đ | 1.046.513.214 |
| Lượt trước · #1 | 50.000 đ | 64 | 1 | 9.243.827 đ | 830.841.517 |
| Lượt trong ảnh · #1, xét sâu | 50.000 đ | 150 | 1 | 2.757.226 đ | 1.017.912.212 |

## Chi tiết các đơn tìm được

- **STRESS-DAD-20261118-O-012** (Lượt trong ảnh · #3), 12 kiện qua Kho KCN Nam Đông Hà - Quảng Trị. Xe NTR-DEMO-01 bàn giao lúc 18:01 05/12. Xe 38C-168.88 nhận lúc 18:31 05/12 và giao xong lúc 09:44 06/12.
- **STRESS-DAD-20261118-O-007** (Lượt trước · #1), 7 kiện qua Kho KKT Dung Quất - Quảng Ngãi. Xe 43C-245.78 bàn giao lúc 12:07 04/12. Xe STRESS-DAD-20261118-V-19 nhận lúc 15:42 04/12 và giao xong lúc 13:18 05/12.
- **DEMO-HN-007** (Lượt trong ảnh · #1, xét sâu), 3 kiện qua Kho KCN Thành Hải - Phan Rang, Ninh Thuận. Xe 43C-189.24 bàn giao lúc 12:04 07/12. Xe NTR-DEMO-01 nhận lúc 12:34 07/12 và giao xong lúc 13:42 08/12.

Bài thử chỉ đọc dữ liệu cloud. Kết quả mô phỏng chưa được ghi vào job điều phối hoặc áp dụng lên lịch chạy xe. Trường hợp chạm giới hạn tìm bố trí cần thêm ngân sách kiểm tra; số 0 chỉ phản ánh các lượt đã thử.
