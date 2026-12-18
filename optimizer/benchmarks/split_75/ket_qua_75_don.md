# Kết quả thử tách 5 đơn quá tải trong bộ 75 đơn

Ngày 18/12/2026 · Optimizer Docker · Dữ liệu mô phỏng · Không phát hành kế hoạch

Bản thử [75_orders_5_overload.json](75_orders_5_overload.json) lấy từ [dataset_06_075_orders_09_fleet.json](../datasets_10_20261123/dataset_06_075_orders_09_fleet.json). Giữ nguyên 70 đơn, 9 xe trong 4 ngày, tài xế, thời gian, chính sách xếp 3D và ma trận mô phỏng. Thay danh sách kiện của 5 đơn bằng kiện tiêu chuẩn 100 × 90 × 90 cm, mỗi kiện 1 tấn. Xe lớn nhất chở 12 tấn.

## Sau khi sửa tách động

Ba lượt chạy dùng cùng tệp, cùng API `POST /optimize-fleet/candidates` và giới hạn thời gian trong tệp. Bảng lấy phương án hạng 1 mỗi lượt. Một tuyến là một lần sử dụng xe trong lịch, một xe có thể chạy nhiều ngày.

| Chỉ số | Trước sửa | Sau sửa, lượt 1 | Sau sửa, lượt 2 |
|---|---:|---:|---:|
| Cách tách được chọn | Dự phòng | Tách động | Tách động |
| Đơn được xếp | 75/75 | 75/75 | 75/75 |
| Tuyến / xe thực dùng | 14 / 8 | 9 / 5 | 9 / 5 |
| Thời gian API (giây) | 63,27 | 54,43 | 54,83 |
| Quãng đường mô phỏng (km) | 1.149,16 | 1.212,23 | 1.188,25 |
| Chi phí vận hành dự toán (đồng) | 15.637.272 | 12.968.819 | 12.849.287 |
| Điểm xếp hạng có tính lương theo lịch (đồng) | 25.549.450 | 23.137.539 | 23.059.974 |
| Phí tách đã tính trong chi phí (đồng) | 250.000 | 250.000 | 250.000 |

Cả hai lượt sau sửa đều chia các đơn như sau. Giờ bên dưới là thời điểm kết thúc giao trong lượt 1, tính theo ngày của bộ mô phỏng.

| Đơn | Phần 12 tấn trên xe 51C-108.66 | Phần còn lại | Xe nhận phần còn lại | Kết thúc giao phần còn lại |
|---|---|---:|---|---|
| ORD-0004 | Ngày 2, 09:12:06 | 1 tấn | 51C-100.10 | Ngày 1, 11:39:11 |
| ORD-0019 | Ngày 1, 08:32:01 | 2 tấn | 51C-103.31 | Ngày 1, 13:41:32 |
| ORD-0039 | Ngày 2, 10:22:59 | 3 tấn | 51C-102.24 | Ngày 2, 08:37:41 |
| ORD-0054 | Ngày 2, 11:25:52 | 4 tấn | 51C-104.38 | Ngày 2, 09:46:30 |
| ORD-0069 | Ngày 2, 08:34:03 | 5 tấn | 51C-104.38 | Ngày 2, 08:34:03 |

Xe 12 tấn giao xong từng phần trước khi nhận phần kế tiếp. ORD-0004 giao qua hai ngày trong cả hai lượt, vẫn nằm trong cửa sổ của dữ liệu thử. Chi phí giảm dù quãng đường tăng. Đây là kết quả mô phỏng có giới hạn thời gian.

### Kiểm tra cơ chế tách

- Khi chạy riêng pha tách trên cùng 6 tuyến đã xếp 70 đơn với ngân sách 13,6 giây, bản cũ dồn thời gian vào đơn đầu và rút lại cả 5 đơn. Bản mới hoàn tất 5 đơn trong 5,53 giây. Thuật toán ưu tiên xe có tải hữu dụng, xét khoảng xe đã dỡ hết hàng, giới hạn từng lần thử 3D và phân bổ lại thời gian còn dư cho những đơn kế tiếp.
- Cả ba phương án sau sửa (hai ở lượt 1, một ở lượt 2) qua kiểm tra độc lập. Mỗi phương án có 384 kiện lấy và giao đúng một lần, tải tối đa 100%, xếp tối đa 3 tầng. Không phát hiện vi phạm kiểm tra lại 3D. Hàm tổng hợp web nhận diện 5 đơn và 10 phần trên phương án hạng 1 lượt đầu.
- Kiểm thử hồi quy `test_dynamic_split_keeps_large_trucks_in_contention_and_reuses_them_for_five_orders` dùng 8 xe nhỏ, 2 xe lớn và 2 tài xế. Bản cũ chỉ xếp được 2/5 đơn. Bản mới xếp đủ 5/5 và kiểm tra riêng trường hợp hết thời gian.

## Trước khi sửa tách động

Gửi tệp đến `POST /optimize-fleet/candidates`. Sau 63,27 giây, phương án **Tách trước tuyến (đối chứng/dự phòng)** xếp đủ 75 đơn trên 14 tuyến. Mỗi đơn quá tải giao bằng 2 xe. Tổng phí tách dự toán 250.000 đồng theo mức 50.000 đồng mỗi phần tăng thêm.

| Đơn | Phần | Xe | Giới hạn (kg) | Hàng của phần này (kg) | Tổng trên xe ngay sau lấy (kg) | Kết thúc giao |
|---|---|---|---:|---:|---:|---|
| ORD-0004 | 1/2 | 51C-108.66 | 12000 | 8000 | 8000 | Ngày 1, 09:30:08 |
| ORD-0004 | 2/2 | 51C-106.52 | 8000 | 5000 | 5684 | Ngày 1, 09:59:36 |
| ORD-0019 | 1/2 | 51C-108.66 | 12000 | 12000 | 12000 | Ngày 1, 08:32:01 |
| ORD-0019 | 2/2 | 51C-102.24 | 3500 | 2000 | 2524 | Ngày 1, 11:49:19 |
| ORD-0039 | 1/2 | 51C-108.66 | 12000 | 12000 | 12000 | Ngày 2, 09:11:38 |
| ORD-0039 | 2/2 | 51C-106.52 | 8000 | 3000 | 3673 | Ngày 2, 14:09:13 |
| ORD-0054 | 1/2 | 51C-108.66 | 12000 | 8000 | 8374 | Ngày 2, 11:29:43 |
| ORD-0054 | 2/2 | 51C-107.59 | 8000 | 8000 | 8000 | Ngày 2, 08:41:34 |
| ORD-0069 | 1/2 | 51C-108.66 | 12000 | 12000 | 12000 | Ngày 2, 14:53:44 |
| ORD-0069 | 2/2 | 51C-104.38 | 5000 | 5000 | 5000 | Ngày 2, 08:34:03 |

Xe 51C-108.66 có mặt ở cả 5 đơn. Các phần được chở ở các thời điểm khác nhau. Mức tải lớn nhất trên một chặng là 100% tải cho phép.

## Kiểm chứng

- Kiểm tra độc lập bằng `audit_response` và đối chiếu mã từng kiện theo từng điểm dừng. Cả 384 kiện đều được lấy và giao đúng một lần. Không phát hiện vượt tải, thiếu kiện hay lỗi khi kiểm tra lại xếp 3D. Số tầng tối đa ghi nhận là 3.
- Chạy hàm tổng hợp của frontend trên kết quả API. Hàm nhận diện 5 đơn, 10 phần và 20 điểm lấy/giao tương ứng. Chưa kiểm tra thao tác trên trình duyệt.
- Lượt thứ hai theo dõi trực tiếp `MultiStartFleetOptimizer` trong container trên cùng đầu vào. Pha tách động bắt đầu sau 40,2 giây, có 13,62 giây để tìm phương án và trả về sau 14,16 giây. Cả 5 đơn bị rút lại ở pha này. Bộ giải dự phòng tách trước khi xếp tuyến và trả về 14 tuyến sau tổng cộng 62,82 giây. Hai lượt chưa chứng minh tách động bất khả thi hoặc phương án đạt tối ưu toàn cục.

Kết quả phụ thuộc thời gian tìm kiếm và tải máy. Bảng ghi nhận lượt API đầu tiên.

Đầu vào SHA-256 `3ef39a087790de85900e17f0f0b2cc7742f8733533faf1b6ee5a9dc9107c6f71`
