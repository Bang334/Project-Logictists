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

## Thử chạy Savings cùng ALNS

Dùng lại đúng tệp đầu vào của bảng trên, tạo job mới, không nạp nghiệm cũ. Đặt `hybrid_seed_count=4`, `safety_limit_seconds=240`, `max_time_seconds=240`, ngưỡng chờ 60/80 giây. Chạy `MultiStartFleetOptimizer(request, _parallel_savings=True, _include_benchmarks=False).solve(max_candidates=1)`. Cờ thử nghiệm chỉ áp dụng cho tìm kiếm hai pha từ 50 đơn với đúng 4 worker chạy đa tiến trình. Web giữ cấu hình mặc định.

Bốn worker khởi tạo trước. Khi đã có nghiệm đủ đơn được kiểm tra, hai worker rảnh chuyển sang ALNS (một dài, một ngắn). Hai vị trí còn lại dành cho dựng mới bằng Savings và sửa nghiệm đã kiểm tra tốt nhất. Các worker nhận nghiệm khi bắt đầu lượt mới.

| Phương án | Vào ALNS (s) | Chèn đủ trong 80 s | Tuyến | Chi phí (₫) | Điểm cuối | Tổng giây |
|---|---:|---:|---:|---:|---:|---:|
| Tuần tự, mốc đã đo | 144,60 | 9/12 | 24 | 302.598.410 | 329.954.912 | 277,30 |
| Thử đầu, sau khi chia chỉ sửa nghiệm sẵn có | 60,60 | 7/9 | 17 | 412.415.756 | 422.720.178 | 261,94 |
| Savings dựng mới + sửa nghiệm + 2 ALNS | 48,80 | 6/8 | 27 | 343.300.532 | 362.462.687 | 254,67 |

Cả hai lượt thử đều xếp đủ 240/240 đơn, tất cả tuyến qua kiểm tra 3D. Ở lượt sau, hàm dựng Savings được gọi 4 lần trước và 5 lần sau khi ALNS bắt đầu. Hệ thống chuyển sang hoàn thiện ở giây 208,51 vì đạt ngưỡng hội tụ 80 giây dù trần tìm kiếm vẫn là 240 giây. Trong toàn lượt ALNS có 9/14 lần chèn đủ. Có một lần gỡ 24 đơn và chỉ chèn lại 1 đơn sau 32,81 giây.

Chi phí bản song song cao hơn mốc tuần tự 40.702.122 ₫ (13,45%). Mỗi phương án mới đo một lần, có benchmark 75/150 chạy nền. Chưa có căn cứ để bật mặc định.
