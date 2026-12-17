# Kiểm tra 240 đơn cuốn chiếu ngày 16/12/2026

Mốc miễn phạt của mỗi đơn bằng thời điểm đặt gốc cộng 3 ngày và thời gian đi đường. Số giây đi đường bằng quãng đường trực tiếp từ điểm lấy đến điểm giao (km) chia cho km trung bình mỗi ngày, nhân 86.400 rồi làm tròn. Bộ dữ liệu này cho 619,6815144970788 km/ngày. Hệ thống dùng giá trị đầy đủ khi tính. Thay đổi bộ dữ liệu, lịch làm việc hoặc cấu hình có thể thay đổi mốc này.

## Vì sao lịch đã lưu có 138 đơn trễ?

Khi bắt đầu ngày điều phối, các đơn đã được đặt từ 26,36 đến 48 giờ trước. Thời gian còn lại tới mốc miễn phạt là 25,10–65,71 giờ. Bảng phân nhóm theo ngày dự kiến đến điểm giao cuối của mỗi đơn, tính từ 00 giờ ngày điều phối.

| Ngày | Số đơn giao | Dự kiến trễ |
|---|---:|---:|
| 1 | 47 | 0 |
| 2 | 67 | 17 |
| 3 | 58 | 53 |
| 4 | 42 | 42 |
| 5 | 24 | 24 |
| 6 | 2 | 2 |
| Tổng | 240 | 138 |

Đối chiếu thứ tự đơn và ánh xạ nút với dữ liệu job. Ma trận dựng lại bằng Valhalla tái hiện đúng cả số đơn trễ lẫn mức quy đổi đã lưu. Mỗi đơn gốc tính một lần, làm tròn đồng sau khi nhân phần ngày trễ với 1.000.000 đ/ngày. Đây là trọng số để xếp hạng. Nếu đang tính phạt tài chính trong chuyến, hệ thống không cộng thêm trọng số này.

## Đối chiếu theo cùng công thức

| Chỉ tiêu | Lịch đã lưu, chấm lại | Lượt chạy mới |
|---|---:|---:|
| Phục vụ | 240/240 | 240/240 |
| Dự kiến trễ | 138 | 154 |
| Chi phí toàn đội (đ) | 317.410.310 | 429.142.609 |
| Phạt quy đổi (đ) | 205.409.915 | 256.179.068 |
| Điểm xếp hạng mới | 522.820.225 | 685.321.677 |

Lượt mới dùng 4 worker, ngưỡng chờ 60/80 giây, trần tìm kiếm 240 giây và tổng thời gian 282,89 giây. Cả 21 tuyến qua kiểm tra 3D. Đếm độc lập từ giờ đến từng điểm giao cho kết quả khớp với solver. Lịch cũ chạy lâu hơn, dừng thủ công và được giữ nguyên. Hai lần chạy khác ngân sách, nên chưa tách được tác động của việc đổi hàm mục tiêu tới chất lượng nghiệm.
