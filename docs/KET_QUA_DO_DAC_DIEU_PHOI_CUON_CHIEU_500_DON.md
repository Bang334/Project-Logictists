# Kết quả đo đạc điều phối cuốn chiếu (267 → 300 → 400 → 500 đơn)

Tài liệu tổng hợp số liệu đo đạc thực tế trên môi trường local (`Windows`, `Python + FastAPI + Google OR-Tools`, ma trận đường bộ Valhalla thật 87 kho, kiểm chứng xếp chồng 3D động mặc định `max_tiers = 3`, `lift_clearance_cm = 5.0`, bảo vệ hàng đang trên xe sau điểm khóa `A1`, giới hạn lái xe theo `VN_TTATGTDB_2024`: 10 giờ/ngày, 48 giờ/tuần).

Ngân sách tối ưu tiêu chuẩn cho mọi lượt đo dưới đây: **`search_time_seconds = 132s`, `max_time_seconds = 200s`** mỗi ngày điều phối.

---

## 1. Tổng hợp tiến trình mở rộng dữ liệu & tối ưu

| Bộ dữ liệu | Số đơn / Kiện | Chế độ qua đêm đội xe | Trần kiện/ngày (`package_cap`) | Thời gian Ngày 1 | Tổng chi phí vận hành | Số chuyến / Tài xế | Chèn vào chuyến đang chạy | Đổi lịch đơn chưa bốc | Xung đột |
|---|---:|---|---:|---:|---:|---:|---:|---:|---:|
| `deploy_267_orders.json` (trước tối ưu overnight) | 267 / 1.993 | 28/47 qua đêm | — | — | `621.403.114 đ` | 47 chuyến / 41 tài xế | 0 | 0 | 0 |
| `deploy_267_orders.json` (sau tối ưu rolling + Cross-Seed) | 267 / 1.993 | 28/47 qua đêm | `13×` (`1.716`) | `153.5s` | `489.297.796 đ` | 38 chuyến / 36 tài xế | 0 | 0 | 0 |
| `deploy_300_orders.json` (+18 ngắn ngày, +15 hành lang N2) | 300 / 2.091 | 28/47 qua đêm | `13×` (`1.716`) | `149.1s` | `548.913.436 đ` | 44 chuyến / 40 tài xế (12/19 trong ngày) | 4 lần (N2: 2, N3: 2) | 10 lượt (N3) | 0 |
| `deploy_400_orders.json` (+100 liên tỉnh N1–N3) | 400 / 2.345 | **47/47 qua đêm** | `13×` (`1.716`) | `147.0s` | `728.801.222 đ` | 41 chuyến / 38 tài xế | 18 lần (N2–N5) | 226 lượt (N2–N5) | 0 |
| `deploy_500_orders.json` (phủ 48 tỉnh/thành) — trần `13×` | 500 / 2.542 | **47/47 qua đêm** | `13×` (`1.716`) | `148.7s` | `972.803.481 đ` | 56 chuyến / **46/47 tài xế** | **60 lần** (N2–N6) | **296 lượt** (N2–N6) | 0 |
| `deploy_500_orders.json` (phủ 48 tỉnh/thành) — **trần `17×` (áp dụng)** | **500 / 2.542** | **47/47 qua đêm** | **`17×` (`2.244`)** | **`145.6s`** | **`640.963.162 đ`** | **37 chuyến / 35/47 tài xế** | **25 lần** (N3–N5) | **81 lượt** (N3–N5) | **0** |

> **Nhận xét nổi bật:** Khi nâng trần `package_cap` từ `13×` (`1.716` kiện) lên `17×` (`2.244` kiện) trên cùng bộ **500 đơn · 2.542 kiện**, Ngày 1 giải trọn **320 đơn (`2.167` kiện)** chỉ trong **`145.6s`** (không bị timeout), giảm mạnh số chuyến phải mở bổ sung ở Ngày 2 (từ 56 xuống còn 37 chuyến) và **tiết kiệm `331.840.319 đ` (−34,1%)** so với trần `13×`.

---

## 2. Chi tiết từng ngày — Bộ 500 đơn · Trần `17×` (`2.244` kiện/ngày)

| Ngày | Thời gian giải | Đơn đã phân (lũy kế) | Tồn chờ phân | Số chuyến (mới / chuyển tiếp) | Tài xế đã dùng | Giao xong cuối ngày | Tổng chi phí vận hành | Đổi lịch chưa bốc (đổi tài xế) | Chèn vào chuyến đang chạy | Xung đột |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Ngày 1 | `145.6s` | `320 / 500` | 180 | `23` (`23` / `0`) | `23 / 47` | 50 | `481.019.874 đ` | 0 (0) | 0 | Không |
| Ngày 2 | `191.2s` | `395 / 500` | 105 | `29` (`6` / `23`) | `29 / 47` | 125 | `553.121.491 đ` | 0 (0) | 0 | Không |
| Ngày 3 | `178.7s` | `475 / 500` | 25 | `34` (`5` / `29`) | `34 / 47` | 268 | `629.233.811 đ` | 8 (1) | 1 | Không |
| Ngày 4 | `193.6s` | **`500 / 500`** | **0** | `37` (`3` / `30`) | `35 / 47` | 418 | `641.950.899 đ` | 48 (7) | **22** | Không |
| Ngày 5 | `6.6s` | `500 / 500` | 0 | `37` (`0` / `26`) | `35 / 47` | 487 | **`640.963.162 đ`** | 25 (2) | 2 | Không |
| Ngày 6 | `0.0s` | `500 / 500` | 0 | `37` (`0` / `4`) | `35 / 47` | **500** | `640.963.162 đ` | 0 (0) | 0 | Không |
| Ngày 7 | `0.0s` | `500 / 500` | 0 | `37` (`0` / `0`) | `35 / 47` | 500 | `640.963.162 đ` | 0 (0) | 0 | Không |

- Tổng cộng giao xong **500/500 đơn · 2.542/2.542 kiện** vào cuối Ngày 6 (`487/500` đơn xong ngay trong Ngày 5).
- Ngày 4 ghi nhận **22/25 đơn phát sinh mới** được chèn trực tiếp vào các chuyến đang chạy (chỉ cần mở thêm 3 chuyến mới thay vì 10+ chuyến).
- Ngày 5 tiếp tục tối ưu lại các đơn chưa bốc và chèn 2 đơn giữa chuyến, giảm thêm **`987.737 đ`**.

---

## 3. Chi tiết từng ngày — Bộ 500 đơn · Trần `13×` (`1.716` kiện/ngày, đối chứng)

| Ngày | Thời gian giải | Đơn đã phân (lũy kế) | Tồn chờ phân | Số chuyến (mới / chuyển tiếp) | Tài xế đã dùng | Giao xong cuối ngày | Tổng chi phí vận hành | Đổi lịch chưa bốc (đổi tài xế) | Chèn vào chuyến đang chạy | Xung đột |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Ngày 1 | `148.7s` | `244 / 500` | 256 | `20` (`20` / `0`) | `20 / 47` | 47 | `405.281.810 đ` | 0 (0) | 0 | Không |
| Ngày 2 | `193.9s` | `395 / 500` | 105 | `47` (`27` / `20`) | **`46 / 47`** | 147 | `866.037.862 đ` | **178 (152)** | 6 | Không |
| Ngày 3 | `179.8s` | `472 / 500` | 28 | `53` (`6` / `36`) | `46 / 47` | 270 | `967.852.539 đ` | 35 (2) | **32** | Không |
| Ngày 4 | `187.3s` | `500 / 500` | 0 | `56` (`3` / `37`) | `46 / 47` | 364 | `980.694.577 đ` | 50 (6) | 12 | Không |
| Ngày 5 | `15.8s` | `500 / 500` | 0 | `56` (`0` / `34`) | `46 / 47` | 471 | `973.429.758 đ` | 31 (8) | 8 | Không |
| Ngày 6 | `0.7s` | `500 / 500` | 0 | `56` (`0` / `17`) | `46 / 47` | **500** | `972.803.481 đ` | 2 (2) | 2 | Không |
| Ngày 7 | `0.0s` | `500 / 500` | 0 | `56` (`0` / `0`) | `46 / 47` | 500 | `972.803.481 đ` | 0 (0) | 0 | Không |

- Huy động **`46/47` tài xế (97,9%)**, chỉ còn 1 tài xế dự phòng (`Vũ Thành Nam` · FC · SG); nhóm tài xế chạy nhiều nhất chạm sát trần 48 giờ/tuần (`Lê Văn Phúc` 47,9h; `Phan Đình Nam` 47,8h; `Trần Đình Trọng` 47,7h; `Trần Ngọc Bảo` 47,5h; `Hồ Sỹ Khang` 47,0h).
- Tổng **60 lần chèn đơn vào chuyến đang chạy** và **296 lượt đổi lịch đơn chưa bốc**, tiết kiệm `7,89 triệu đ` trên Ngày 5–6.

---

## 4. Cấu trúc bộ dữ liệu `deploy_500_orders.json`

- Kế thừa nguyên vẹn **267 đơn gốc** (`1.993` kiện) và bổ sung **233 đơn mới** (`549` kiện) phủ **48 tỉnh/thành** trên đủ 87 kho Valhalla thật (giữ nguyên khung giờ chuẩn `0..604800`, không đặt hạn giao nhân tạo):
  - **18 đơn tuyến ngắn** (`DEMO-300-DAY-01..18`): Bắc/Trung/Nam.
  - **15 đơn chiều về & hành lang QL1A** (`DEMO-300-COR-01..15`): Lạng Sơn/Sơn La/Yên Bái → HN, Bình Phước/Tây Ninh → SG, Cà Mau → Cần Thơ, Đắk Nông → Đức Trọng, Hà Tĩnh → Thanh Hóa, QL1A miền Trung.
  - **100 đơn liên tỉnh mở rộng** (`DEMO-400-001..100`): 35 đơn Ngày 1, 40 đơn Ngày 2, 25 đơn Ngày 3.
  - **100 đơn phủ sâu vùng xa** (`DEMO-500-001..100`): 20 đơn Ngày 2, 55 đơn Ngày 3, 25 đơn Ngày 4 phủ Tây Bắc, Đông Bắc, Bắc Trung Bộ, Tây Nguyên và ĐBSCL.
- Đội xe: **47/47 tài xế** và **48/48 xe** bật chế độ chạy qua đêm (`allows_overnight = True`, khung 7 ngày `available_end_sec = 579600`).
