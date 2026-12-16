# Đối chứng mở rộng từ 186 lên 248 ứng viên ngày đầu

Bộ 504 đơn, 2.552 kiện, 30 xe và 30 tài xế. Mô phỏng từ ngày 17 đến hết ca ngày 23/12/2026 theo giờ Việt Nam. Toàn bộ đơn có trước ngày 1.

## Sau 7 ngày

| Ứng viên ngày 1 | Đã xếp | Giao xong | Đơn chờ | Chuyến | Km | Dự toán (đ) | Đồng/đơn đã xếp |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 186 | 503 | 503 | 1 | 65 | 127.444 | 855.476.469 | 1.700.748 |
| 248 | 503 | 503 | 1 | 48 | 114.956 | 774.548.093 | 1.539.857 |

## Từng ngày

Giờ làm cộng thời gian lái và bốc dỡ của cả đội trong ngày, loại chờ và nghỉ. Đã xếp và giao xong tính lũy kế. Dự toán gồm cả phần tương lai của các tuyến đã xếp ở thời điểm chốt ngày.

| Ngày | Ứng viên ngày 1 | Tài xế làm việc | Giờ làm | Đã xếp | Giao xong | Đơn chờ | Dự toán (đ) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 186 | 20 | 199,12 | 186 | 40 | 318 | 263.870.432 |
| 1 | 248 | 18 | 200,02 | 248 | 38 | 256 | 375.261.007 |
| 2 | 186 | 30 | 316,48 | 281 | 90 | 223 | 592.487.576 |
| 2 | 248 | 22 | 259,31 | 336 | 129 | 168 | 495.059.644 |
| 3 | 186 | 29 | 321,52 | 330 | 185 | 174 | 660.608.479 |
| 3 | 248 | 28 | 306,72 | 385 | 234 | 119 | 592.974.594 |
| 4 | 186 | 28 | 300,03 | 353 | 287 | 151 | 675.351.713 |
| 4 | 248 | 29 | 309,59 | 430 | 313 | 74 | 653.750.750 |
| 5 | 186 | 28 | 259,68 | 454 | 358 | 50 | 786.804.762 |
| 5 | 248 | 29 | 283,38 | 475 | 388 | 29 | 732.591.747 |
| 6 | 186 | 28 | 301,80 | 502 | 435 | 2 | 852.098.599 |
| 6 | 248 | 25 | 240,14 | 501 | 456 | 3 | 772.098.693 |
| 7 | 186 | 25 | 168,44 | 503 | 503 | 1 | 855.476.469 |
| 7 | 248 | 16 | 127,09 | 503 | 503 | 1 | 774.548.093 |

## Lương và trễ

| Ứng viên ngày 1 | Trực tiếp (đ) | Lương 7 ngày (đ) | Lương phân bổ (đ) | Tổng nếu giữ sàn phân bổ (đ) | Đơn đã xếp dự kiến trễ | Tổng trễ quy đổi kể cả đơn chờ (đ) |
|---:|---:|---:|---:|---:|---:|---:|
| 186 | 728.492.052 | 126.984.417 | 226.953.315 | 955.445.367 | 418 | 1.090.003.476 |
| 248 | 647.563.676 | 126.984.417 | 207.043.376 | 854.607.052 | 406 | 929.475.231 |

Dự toán theo lịch lấy chi phí trực tiếp chưa có lương cứng cộng đủ 7 ngày lương toàn đội. Cột tổng nếu giữ sàn phân bổ dùng mức cao hơn giữa lương theo lịch và lương phân bổ trên chuyến như khi tính điểm của solver. Điểm trễ dùng cùng hạn giao trên toàn bộ 504 đơn và thời điểm đến điểm giao cuối, tính đến 17 giờ ngày 7 với đơn còn chờ. Không cộng điểm trễ vào tiền vì cấu hình phạt tài chính là NONE. Chưa tính chi phí phục vụ các đơn còn tồn.

## Cách chạy và giới hạn

- Giữ dữ liệu, giờ khởi hành 08 giờ, ma trận đường bộ 20 tọa độ và ngưỡng chờ 60 giây khởi tạo, 80 giây ALNS. Đổi hệ số nhân năng lực ước tính từ 3 lên 4 cho chế độ hội tụ. Chọn lại theo cụm và tuyến về, có 185 đơn chung giữa hai tập ứng viên. Thử lại hệ số 3 khôi phục đúng nội dung đầu vào lịch mốc.
- Lịch đối chứng là phương án 20 tài xế trong báo cáo trước. Lượt 248 ứng viên có 1.298 kiện, solver báo 402,27 giây. Đã đối chiếu danh sách mã đơn với backend sau khi build, kiểm tra 3D theo từng tuyến, thứ tự lấy giao và lịch tài nguyên.
- Ngày 2–7 giữ cùng cấu hình mô phỏng 60 giây mỗi ngày, hai seed Hybrid, kiểm tra bảo toàn đơn đã xếp, kiện hàng và xung đột lịch. Một lần chạy mỗi cấu hình, không loại trừ dao động do tìm kiếm song song và thời gian thực. Không phát hành lịch hay thay đổi dữ liệu nghiệp vụ.

- Cả hai lịch giao 503 đơn, trong đó 502 đơn trùng nhau. Mỗi lịch còn một đơn khác nhau. Dự toán theo lương 7 ngày giảm 80.928.376 đồng (9,46%) ở lượt mở rộng. Chưa đủ dữ liệu để quy toàn bộ chênh lệch cho riêng hệ số chọn đơn.
