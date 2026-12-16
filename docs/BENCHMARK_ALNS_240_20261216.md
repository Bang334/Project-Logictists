# Đối chiếu thời điểm chuyển từ Savings sang ALNS với 240 đơn

Replay ngày 16/12/2026 dùng 240 đơn được chọn từ 502 đơn của job web. Dựng lại ma trận Valhalla vì job không lưu ma trận gốc. Các lượt dùng cùng đầu vào, 4 worker, PYTHONHASHSEED=0, khởi tạo từ đầu, không nạp nghiệm của lượt trước. Các mốc 60/80 giây đo thời gian không cải thiện lần lượt của Savings và ALNS.

## Cùng giới hạn tìm kiếm 240 giây

| Phương án | Vào ALNS (s) | Điểm khi chuyển | Chèn đủ / lượt chèn trong 60 s | Trong 80 s | Tuyến | Chi phí (₫) | Điểm cuối | Tổng giây |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| ALNS cũ | 144,37 | 346.032.391 | 6/12 | 6/14 | 22 | 309.193.436 | 333.831.278 | 267,64 |
| Một worker dài, các worker ngắn 32 s | 144,60 | 346.937.846 | 7/10 | 9/12 | 24 | 302.598.410 | 329.954.912 | 277,30 |
| Cùng cách chia worker, chuyển sớm | 90,36 | 398.858.726 | 7/11 | 10/15 | 24 | 351.591.730 | 383.200.559 | 275,08 |

Đếm các lần gọi `_repair` trực tiếp từ `solve` kết thúc trong cửa sổ kể từ lúc báo pha ALNS. Chèn đủ nghĩa là không còn đơn trong danh sách chờ của lần chèn đó. Nhiều lượt có thể tạo cùng một nghiệm. Điểm mục tiêu có tính thêm penalty nên khác chi phí. Tổng thời gian gồm cả hoàn thiện nghiệm sau khi dừng tìm kiếm.

## Lượt riêng có thời gian dài hơn

Không đặt giới hạn tổng trong solver. Bộ đo phát tín hiệu dừng ở giây 480 khi Savings vẫn đang chạy. Chưa vào ALNS nên chưa thử được điều kiện khởi động lại ALNS sau hội tụ. Sau tinh chỉnh và ghép nghiệm bằng CP-SAT, kết quả là 240/240 đơn, 21 tuyến, 277.114.495 ₫, điểm 308.574.653, thời gian 581,30 giây. Không dùng lượt này để kết luận chiến lược nào tốt hơn ở ngân sách 240 giây.

## Nhận xét

Cả bốn lượt đều xếp đủ 240 đơn và tất cả tuyến có spatial_validation.is_valid bằng true. Trong nhóm 240 giây, bản 4c3f8c4 giảm 6.595.026 ₫ so với bản cũ. Chuyển sớm tăng 48.993.320 ₫ so với bản 4c3f8c4 dù có thêm một lần chèn đủ trong 80 giây đầu. Một lượt chèn trên worker dài của bản chuyển sớm tốn 66,5 giây và còn 11/12 đơn chưa chèn.

Mỗi cấu hình mới đo một lần. Máy có benchmark 75/150 chạy đồng thời và phần đầu lượt chuyển sớm trùng với lúc hoàn thiện lượt dài. Chưa đủ bằng chứng để đổi ngưỡng chuyển pha. Hai thử nghiệm chuyển sớm và khởi động lại sau hội tụ chỉ chạy trên bản sao tạm.
