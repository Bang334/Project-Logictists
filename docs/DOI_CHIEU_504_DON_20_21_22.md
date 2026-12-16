# Đối chứng cuốn chiếu 504 đơn từ 17 đến 23/12/2026

Ba phương án ngày đầu trên cùng 30 xe và 30 tài xế. Thời gian làm ngày đầu gồm lái và bốc dỡ trước 00 giờ, loại chờ và nghỉ. Số tài xế ở tên phương án chỉ áp dụng cho ngày 1.

## Kết quả sau ngày 7

| Tài xế ngày 1 | Đã xếp | Giao xong | Còn chờ | Chuyến | Km | Dự toán (đ) | Đồng/đơn đã xếp |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 20 | 503 | 503 | 1 | 65 | 127.444 | 855.476.469 | 1.700.748 |
| 21 | 493 | 493 | 11 | 60 | 127.881 | 859.614.054 | 1.743.639 |
| 22 | 500 | 500 | 4 | 63 | 126.282 | 851.221.051 | 1.702.442 |

Chi phí bình quân phản ánh cả sự khác biệt về tuyến, hàng hóa và quãng đường. Chi phí giao các đơn chưa được xếp còn chưa biết.

## Chi phí và độ trễ

| Tài xế | Trực tiếp (đ) | Lương 7 ngày (đ) | Tổng theo lịch (đ) | Lương phân bổ theo chuyến (đ) | Tổng nếu giữ sàn phân bổ (đ) |
|---:|---:|---:|---:|---:|---:|
| 20 | 728.492.052 | 126.984.417 | 855.476.469 | 226.953.315 | 955.445.367 |
| 21 | 732.629.637 | 126.984.417 | 859.614.054 | 233.412.682 | 966.042.319 |
| 22 | 724.236.634 | 126.984.417 | 851.221.051 | 231.040.213 | 955.276.847 |

Tổng theo lịch lấy chi phí từng chuyến trừ toàn bộ lương cứng đã phân bổ, cộng 7 ngày lương toàn đội, mỗi ngày 18.140.631 đ. Cột cuối dùng mức lớn hơn giữa lương theo lịch và lương phân bổ như cách tính điểm hiện tại của solver. Hai cách có thể cho số khác nhau khi chuyến kéo dài qua nhiều đêm.

| Tài xế | Đơn trễ đã xếp | Trễ đã xếp (đ quy đổi) | Trễ của đơn chờ đến 17 giờ ngày 7 | Tổng trễ quy đổi |
|---:|---:|---:|---:|---:|
| 20 | 418 | 1.085.786.346 | 4.217.130 | 1.090.003.476 |
| 21 | 407 | 1.032.833.875 | 52.822.420 | 1.085.656.295 |
| 22 | 411 | 1.047.761.967 | 18.268.553 | 1.066.030.520 |

Chính sách phạt tài chính là NONE. Điểm trễ tính theo giờ đến điểm giao cuối của đơn, quy đổi 1.000.000 đ/ngày theo phần ngày trễ. Đơn còn chờ chỉ tính tới cuối kỳ. Dùng cùng cơ sở tính hạn giao trên 504 đơn (628,25 km/ngày), khác lượt riêng 186 đơn (595,76 km/ngày). Điểm trễ không cộng vào dự toán.

## Diễn biến từng ngày

Đã xếp và giao xong là số lũy kế. Giờ làm và số tài xế có hoạt động tính riêng từng ngày trên lịch tại thời điểm chốt. Dự toán bao gồm cả phần tương lai của các tuyến đã xếp.

### Khởi hành với 20 tài xế

| Ngày | Tài xế | Giờ làm | Xếp thêm | Đã xếp | Giao xong | Còn chờ | Dự toán (đ) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 20 | 199,12 | 186 | 186 | 40 | 318 | 263.870.432 |
| 2 | 30 | 316,48 | 95 | 281 | 90 | 223 | 592.487.576 |
| 3 | 29 | 321,52 | 49 | 330 | 185 | 174 | 660.608.479 |
| 4 | 28 | 300,03 | 23 | 353 | 287 | 151 | 675.351.713 |
| 5 | 28 | 259,68 | 101 | 454 | 358 | 50 | 786.804.762 |
| 6 | 28 | 301,80 | 48 | 502 | 435 | 2 | 852.098.599 |
| 7 | 25 | 168,44 | 1 | 503 | 503 | 1 | 855.476.469 |

### Khởi hành với 21 tài xế

| Ngày | Tài xế | Giờ làm | Xếp thêm | Đã xếp | Giao xong | Còn chờ | Dự toán (đ) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 21 | 204,39 | 186 | 186 | 41 | 318 | 265.493.281 |
| 2 | 30 | 314,27 | 95 | 281 | 90 | 223 | 594.110.425 |
| 3 | 29 | 320,99 | 47 | 328 | 183 | 176 | 664.406.502 |
| 4 | 28 | 307,02 | 31 | 359 | 286 | 145 | 682.783.618 |
| 5 | 28 | 294,35 | 100 | 459 | 360 | 45 | 820.590.210 |
| 6 | 29 | 293,50 | 29 | 488 | 439 | 16 | 857.164.654 |
| 7 | 23 | 149,93 | 5 | 493 | 493 | 11 | 859.614.054 |

### Khởi hành với 22 tài xế

| Ngày | Tài xế | Giờ làm | Xếp thêm | Đã xếp | Giao xong | Còn chờ | Dự toán (đ) |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 22 | 211,59 | 186 | 186 | 45 | 318 | 268.383.437 |
| 2 | 30 | 314,27 | 95 | 281 | 94 | 223 | 597.000.581 |
| 3 | 29 | 322,12 | 52 | 333 | 190 | 171 | 665.016.959 |
| 4 | 28 | 301,00 | 26 | 359 | 289 | 145 | 684.265.339 |
| 5 | 28 | 281,69 | 97 | 456 | 367 | 48 | 790.046.139 |
| 6 | 28 | 286,79 | 43 | 499 | 441 | 5 | 850.600.477 |
| 7 | 24 | 171,08 | 1 | 500 | 500 | 4 | 851.221.051 |

## Phạm vi và kiểm tra

- Snapshot có 504 đơn, 2.552 kiện và đủ 20 tọa độ trong ma trận đường bộ. Tất cả đơn đã đặt trước ngày 1. Không thêm đơn phát sinh giả. Mỗi lịch ngày 1 giữ cùng 186 đơn. Chọn ba lịch đã kiểm định có chi phí lần lượt 263.870.432 đ, 265.493.281 đ và 268.383.437 đ.
- Phát lại riêng từng lịch với bộ giải cuốn chiếu của ứng dụng, 60 giây mỗi ngày từ ngày 2 đến 7, hai seed Hybrid, cùng lịch ca. Bảo toàn cam kết, cho phép chèn đơn và tái xếp phần chưa khóa. Không phát hành hoặc ghi vào cơ sở dữ liệu nghiệp vụ.
- Mỗi ngày kiểm tra bảo toàn kiện và đơn đã xếp, xung đột xe, tài xế và giờ lái tuần, đối chiếu chi phí thành phần từng chuyến. Một lượt mỗi phương án, chạy song song theo thời gian thực. Chênh lệch có thể chịu ảnh hưởng của thời gian tìm kiếm. Không ngoại suy sang ngày 8 vì snapshot chỉ có 7 ngày tài nguyên.
