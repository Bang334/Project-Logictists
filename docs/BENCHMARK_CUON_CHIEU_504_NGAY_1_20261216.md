# Điều phối cuốn chiếu ngày 1 · bộ 504 đơn

Đầu vào ngày 17/12/2026 lúc 08:00 giờ Việt Nam có 186 đơn sẵn sàng, 989 kiện, 30 xe và 30 tài xế. 318 đơn ngoài lượt này. Giữ cấu hình snapshot 3D tối đa 10 tầng, hở nâng 5 cm, tải đỉnh mặc định 30%. Không phát hành kế hoạch.

## Đối chiếu theo thời gian làm ngày đầu

Cùng snapshot 504 đơn và ngưỡng chờ 60/80 giây trên Windows. Chỉ tính phần lái và bốc dỡ trước 00 giờ ngày 18/12. Đã cộng lại các đoạn trên lịch từng tài xế, loại chờ và nghỉ. Không lấy số đơn giao làm mục tiêu.

| Chỉ số | Mốc 15 tài xế | Ưu tiên giờ làm |
|---|---:|---:|
| Tài xế có làm việc ngày đầu | 15 | 20 |
| Giờ làm ngày đầu | 169 giờ 30 phút 05 giây | 199 giờ 07 phút 06 giây |
| Cặp xe và tài xế rảnh dự kiến đầu ngày 2 | 17 | 15 |
| Số ngày | 6 | 5 |
| Đơn giao xong ngày đầu | 33 | 40 |
| Đơn dự kiến trễ | 122 | 110 |
| Chi phí đã gồm lương (đ) | 254.853.698 | 263.870.432 |
| Điểm trễ quy đổi (đ) | 204.204.712 | 165.269.954 |
| Tổng nếu cộng điểm trễ (đ) | 459.058.410 | 429.140.386 |

Lượt mới chạy 485,70 giây theo đồng hồ solver, xếp 186/186 đơn, 989 kiện, 35.782,25 km. Đã đối chiếu thứ tự lấy và giao, trạng thái kiểm định xếp dỡ, lịch và tổng tiền. Phương án 20 tài xế có chi phí thấp nhất trong 88 phương án được xét ở bước chọn cuối của lượt này. Không phát sinh chi thêm ở bước chọn. Giới hạn chi thêm so với mốc rẻ nhất chỉ áp dụng trong cùng lượt. Chênh lệch 9.016.734 đồng so với lượt trước là kết quả hai lần tìm kiếm khác nhau. Chưa mô phỏng lượng đơn mới vào ngày 2.

## Đối chiếu sau khi sửa lương và ưu tiên ngày đầu

| Chỉ số | Lượt cũ tính lại | Windows sau sửa |
|---|---:|---:|
| Đơn được xếp | 186/186 | 186/186 |
| Đơn giao xong ngày đầu | 25 | 33 |
| Cặp xe và tài xế rảnh dự kiến lúc 08 giờ ngày 2 | 19 | 17 |
| Tuyến | 13 | 15 |
| Số ngày | 7 | 6 |
| Vận hành trực tiếp (đ) | 160.147.223 | 146.009.912 |
| Lương toàn đội (đ) | 126.984.417 | 108.843.786 |
| Tổng chi phí dự toán (đ) | 287.131.640 | 254.853.698 |
| Đơn dự kiến trễ | 119 | 122 |
| Trễ quy đổi tham khảo (đ) | 248.617.914 | 204.204.712 |
| Tổng nếu cộng điểm trễ (đ) | 535.749.554 | 459.058.410 |

Lượt cũ trong ảnh hiển thị 225.845.537 đ. Đã trừ 65.698.314 đ lương phân bổ trong chuyến rồi thay bằng lương cả 7 ngày. Cả hai lượt dùng cấu hình phạt tài chính NONE. Số đơn trễ tính theo lần đến điểm giao cuối, giao xong tính theo lúc hoàn tất dỡ hàng. Tài nguyên rảnh là ước tính theo ca và lịch hiện có.

Phát lại trên Windows với snapshot đầu vào SHA-256 `471f1d3ab0a9f859cf0508819850326eab2fed95971d2998e12cf24d5c96f9c0`, PYTHONHASHSEED=0, ngưỡng chờ khởi tạo 60 giây và ALNS 80 giây. Thời gian solver 437,65 giây, gồm bước kiểm tra và ghép tuyến sau khi ALNS dừng. Kết quả sau trung chuyển gồm 31.645,31 km, một bàn giao 6 kiện. Đã đối chiếu 989 kiện, thứ tự thao tác, bàn giao, kết quả kiểm định xếp dỡ, lịch và tổng chi phí. Không phát sinh phụ trội ưu tiên ngày đầu ở lượt này. Đây là một lượt đo, thời gian thực và lịch chạy song song có thể ảnh hưởng kết quả.

## Các thử nghiệm trước khi sửa lương

Các mốc dưới đây dùng cách tính cũ nên không dùng trực tiếp làm mốc so sánh chi phí mới.

| Lượt | Điểm mục tiêu | Vận hành (đ) | Điểm trễ | km | Tuyến | Giao xong ngày 1 | Số ngày | Giây solver |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Ban đầu | 587.140.639 | 320.391.195 | 266.749.444 | 49.393,31 | 17 | 19 | 7 | 409,88 |
| Thử chuyển nhiều lần | 362.240.685 | 267.084.578 | 95.156.107 | 37.496,26 | 20 | 45 | 6 | 438,14 |
| Bản cuối | 338.058.565 | 276.088.992 | 61.969.573 | 38.057,80 | 23 | 54 | 5 | 420,56 |
| Đối chứng không có bước giảm trễ | 352.509.875 | 262.989.711 | 89.520.164 | 41.125,93 | 22 | 52 | 6 | 618,57 |

Cả bốn lượt xếp 186/186 đơn. Điểm càng thấp càng tốt. Trọng số trễ là quy ước của solver, không phải tiền phạt thực tế. Đếm giao cuối trước 00h, loại lượt dỡ trung chuyển. Bản cuối có ba bàn giao cho 20 kiện. Đã đối chiếu thứ tự lấy và giao, kiện trên từng xe, thời gian bàn giao, trạng thái kiểm định 3D và xung đột lịch xe, tài xế.

## Phương pháp

- Cùng snapshot, cùng ma trận đường từ tệp rolling-dec16-input.json sau khi đối chiếu điểm đi, đến, depot và chỉ mục. Snapshot lưu trong DB chỉ có tóm tắt ma trận. SHA-256 của đầu vào đã ghép là 471f1d3ab0a9f859cf0508819850326eab2fed95971d2998e12cf24d5c96f9c0.
- Chạy local qua start_fleet_job, PYTHONHASHSEED=0, đa seed bắt đầu từ 0, hội tụ sau 60 giây khởi tạo và 80 giây ALNS không cải thiện. Mỗi lần cải thiện đặt lại đồng hồ. Có bước kiểm định và ghép nghiệm cuối. Thời gian bảng lấy từ convergence_progress.elapsed_sec.
- Trong lúc đo có thay đổi độc lập ở phần khởi tạo. Đối chứng dùng bản sao cùng mã với bản cuối, loại riêng thay đổi giảm trễ. Hai lượt này lần lượt chọn seed 66 và 51. Tiến trình song song và giới hạn thời gian khiến tập seed thực chạy khác nhau. Mỗi phiên bản chỉ đo một lượt, chưa đủ kết luận cải thiện ổn định.
- Kiểm tra riêng cùng nghiệm khởi tạo của seed 18, 584.044.168 điểm. Chuyển một lần đạt 563.027.058, ba lần đạt 535.235.570. Bản cuối chia nhóm seed để thử độ dài khác nhau, chỉ giữ phương án qua kiểm định có điểm tốt hơn.
- So với đối chứng, bản cuối giảm 14.451.310 điểm (4,10%), vận hành tăng 13.099.281 đồng và điểm trễ giảm 27.550.591. Đây là nghiệm tốt nhất quan sát được trong bốn lượt.
