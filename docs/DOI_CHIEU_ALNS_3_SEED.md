# Đối chiếu 3 seed sau ALNS ngày 20/12/2026

Từ thư mục `optimizer` chạy PowerShell với dữ liệu demo cục bộ.

```powershell
$env:PYTHONHASHSEED = '0'
$env:PYTHONUTF8 = '1'
./.venv/Scripts/python.exe -m benchmarks.check_three_seeds
```

Đợt đầu của `rolling_100_10_8` chọn 75 đơn, 266 kiện, sử dụng các ca nhiều ngày. Ba lượt khởi tạo mang số 0–2. Ba lượt ALNS tiếp theo mang số 3–5. Ngưỡng không cải thiện là 15 giây cho khởi tạo và 20 giây cho ALNS, trần an toàn 180 giây. Các lượt song song phụ thuộc thời gian thực.

| Lượt | Sau ALNS (đ) | Sau CP-SAT kèm phân công (đ) | Sau tinh chỉnh (đ) | Sau phân công độc lập (đ) |
|---|---:|---:|---:|---:|
| 59,34 giây | 83.265.169 | 83.265.169 | 83.265.169 | 83.265.169 |
| 61,95 giây | 83.246.811 | 83.246.811 | 82.044.575 | 82.044.575 |

Các cột ghi chi phí vận hành của phương án được chọn ở từng bước. Khi chọn phương án, hệ thống còn xét điểm điều phối. Ở lượt đầu, ba phương án ALNS đều có 14 tuyến.

| Seed ALNS | Km | Vận hành (đ) | Điểm điều phối (đ) |
|---|---:|---:|---:|
| 3 | 10.136,99 | 80.168.205 | 88.977.701 |
| 4 | 10.506,86 | 83.265.169 | 83.265.169 |
| 5 | 10.501,05 | 84.084.567 | 84.084.567 |

Ở cả hai lượt, CP-SAT chạy một lần trên đủ 75 đơn. Các tuyến qua kiểm tra phân công trước khi được so sánh. Bước thử lại sau cùng giữ nguyên tài xế, thứ tự điểm và giờ chạy. Phép đo không thử bàn giao tài xế giữa hành trình. Lượt thứ hai kiểm đếm kiện lên và xuống xe, cờ kiểm định không gian và tổng tiền các tuyến của cả ba phương án trả về. Số liệu chỉ áp dụng cho đợt đầu của bộ demo.
