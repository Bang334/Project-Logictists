# Benchmark 186 đơn với giới hạn tìm kiếm 100 giây

Đo ngày 16/12/2026 trong Docker với cùng snapshot cuốn chiếu gồm 186 đơn, 989 kiện, 30 xe và 30 tài xế. Giữ nguyên ma trận đường bộ và cấu hình 3D tối đa 10 tầng của snapshot. Tạm dừng benchmark 75/150 trong các lượt so sánh. Không phát hành kế hoạch.

Chạy `MultiStartFleetOptimizer` với `_include_benchmarks=False`, `max_candidates=1`, `safety_limit_seconds=100`, `construction_patience_seconds=60` và số worker tự động. Lấy bản ghi tiến độ cuối cùng không vượt từng mốc theo `elapsed_sec`. Số phương án lấy từ `candidate_count` trước khi chọn kết quả cuối. Chi phí so với ngưỡng 292.730.000 đồng là điểm chọn phương án, gồm cả phần lương lịch chưa phân bổ. Bảng ghi đơn vị đồng và giây.

| Lượt | Đủ 186 đơn lần đầu | Mẫu gần 60 s | Số phương án | Điểm gần 60 s | Mẫu gần 100 s | Điểm gần 100 s | Điểm trả về |
|---|---:|---:|---:|---:|---:|---:|---:|
| Đối chứng trước thay đổi lần này | 30,87 | 59,73 | 14 | 369.136.646 | 97,29 | 367.292.235 | 367.730.578 |
| Bản mới, mã nguồn chạy trong Docker | 36,33 | 57,47 | 17 | 346.415.153 | 99,72 | 278.715.522 | 278.715.522 |
| Bản mới, image đã build | 37,62 | 58,62 | 11 | 264.341.871 | 99,76 | 262.807.620 | 262.807.620 |

Hai lượt mới đều trả về SUCCESS, không còn đơn chưa xếp. Toàn bộ 18 và 19 tuyến tương ứng có `spatial_validation.is_valid`. Chi phí vận hành riêng là 259.480.014 và 236.498.005 đồng. Tính cả kiểm định và trả kết quả, thời gian thực là 117,99 và 116,95 giây. Một lượt đo bị ngắt ở giây 56,90 được loại khỏi bảng vì thiếu kết quả cuối.

## Vì sao chi phí từng đứng yên

Trước đây mỗi cải thiện đáng kể đặt lại thời gian chờ 60 giây. Trong lượt đối chứng, cải thiện ở giây 38,80 rồi 77,44 và 86,25 khiến ALNS chưa bắt đầu khi hết ngân sách. Phần lớn lượt bổ sung chỉ gỡ và chèn lại 2–4 đơn từ cùng nghiệm. Nhiều lượt trả về cùng chi phí. Chỉ chuyển pha sớm ở giây 55 trong một lượt thử vẫn cho điểm 365.028.917 đồng.

Bản mới ưu tiên ghép đơn cùng hướng ở một phần các lượt dựng và giới hạn số vị trí cần lập lịch trong lượt sửa ngắn. Từ 60% ngân sách, nếu đã có nghiệm đủ điều kiện, worker rảnh chuyển sang ALNS. Các lượt đang dựng vẫn có thể đóng góp nghiệm mới. Hai lượt ghi nhận pha ALNS ở giây 60,99 và 61,06. Trong lượt đầu, một lượt dựng độc lập trả về nghiệm 278.715.522 đồng ở giây 72,48.

Hai lượt đều đạt ngưỡng chi phí, nhưng thời gian đến nghiệm đầu tăng và số phương án ở mốc 60 giây dao động. Chưa có bằng chứng bảo đảm ngưỡng này cho mọi lần chạy hoặc tải máy khác.
