# Chọn số đơn ứng viên ngày đầu cho bộ 504 đơn

Đợt mô phỏng từ 17 đến 23/12/2026, 30 xe, 30 tài xế, 2.552 kiện. Ước tính ban đầu 62 đơn. Hệ số quyết định phạm vi đơn đưa vào tìm kiếm. Mọi đơn đã có trước ngày 1.

## Khuyến nghị

Giữ 4× năng lực ước tính, tương ứng 248 ứng viên ở bộ này, với thời gian chờ cải thiện 60/80 giây. Đây là mức cân bằng nhất trong năm mức đã thử khi ưu tiên chi phí và tiến độ giao sớm. Chưa thử tăng thời gian chờ hay mô phỏng đơn mới phát sinh.

- So với 186, mức 248 giao cùng 503 đơn ở lượt đầu, tiết kiệm 80.928.376 đồng và tăng 0,90 giờ làm ngày đầu.
- So với 310, mức 248 giao nhiều hơn 65 và 74 đơn đến hết ngày 3 ở hai lượt. Bình quân hai lượt, mức 248 tốn 785,40 triệu đồng, mức 310 tốn 832,58 triệu đồng. Chênh lệch bình quân 47,18 triệu đồng cho cả lịch, trong khi mức 310 giao thêm lần lượt 1 và 4 đơn khi hết ngày 7.
- Nếu cần giao đủ trong tuần, mức 310 đáng cân nhắc. Chỉ lượt đầu đạt 504/504. Lượt hai báo NO_COMPLETE_PLAN ở ngày 7 với hai đơn còn lại, chưa chứng minh hai đơn đó bất khả thi.
- Mức 372 tận dụng nhiều giờ làm ngày đầu nhất nhưng đến hết ngày 3 giao ít hơn mức 248 tới 58 đơn. Giờ làm cao có thể đi kèm nhiều tuyến kéo dài qua các ngày sau.

Các mức 186, 279 và 372 mới có một lượt. Chưa đủ bằng chứng để xác định ngưỡng tối ưu chính xác giữa các mức hoặc áp dụng cùng số đơn cho đội xe khác.

## Kết quả 7 ngày của lượt đầu

| Ứng viên | Hệ số | Giao xong | Còn chờ | Dự toán (đ) | Đồng mỗi đơn giao | Km | Đơn trễ kể cả tồn |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 186 | 3× | 503 | 1 | 855.476.469 | 1.700.748 | 127.444 | 419 |
| 248 | 4× | 503 | 1 | 774.548.093 | 1.539.857 | 114.956 | 407 |
| 279 | 4,5× | 488 | 16 | 840.979.833 | 1.723.319 | 126.623 | 421 |
| 310 | 5× | 504 | 0 | 798.079.600 | 1.583.491 | 122.776 | 431 |
| 372 | 6× | 463 | 41 | 970.280.732 | 2.095.639 | 146.487 | 424 |

## Lịch khởi hành ngày đầu

| Ứng viên | Được xếp | Tài xế làm việc | Giờ làm việc | Thời gian solver (giây) |
|---:|---:|---:|---:|---:|
| 186 | 186 | 20 | 199,12 | 486 |
| 248 | 248 | 18 | 200,02 | 402 |
| 279 | 279 | 16 | 168,40 | 384 |
| 310 | 310 | 18 | 189,61 | 351 |
| 372 | 372 | 27 | 294,42 | 421 |

Giờ làm cộng phần lái và bốc dỡ thuộc ngày 1, loại giờ chờ và nghỉ. Đơn được xếp vào tuyến khởi hành hôm nay có thể giao ở ngày sau.

## Giao xong lũy kế theo lịch cuối

| Ứng viên | Ngày 1 | Ngày 2 | Ngày 3 | Ngày 4 | Ngày 5 | Ngày 6 | Ngày 7 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 186 | 40 | 90 | 185 | 287 | 358 | 435 | 503 |
| 248 | 38 | 129 | 234 | 313 | 388 | 456 | 503 |
| 279 | 35 | 103 | 193 | 285 | 349 | 421 | 488 |
| 310 | 19 | 80 | 169 | 271 | 353 | 447 | 504 |
| 372 | 27 | 97 | 176 | 242 | 307 | 401 | 463 |

## Kiểm tra độ ổn định

Lượt 2 giữ nguyên tuyến ngày 1 của lượt 1 và giải lại ngày 2–7. Phép thử này đo dao động khi xếp phần việc còn lại, chưa đo biến động khi chạy lại ngày 1.

| Ứng viên | Lượt | Giao xong | Còn chờ | Dự toán (đ) | Đồng mỗi đơn giao | Đơn trễ kể cả tồn |
|---:|---:|---:|---:|---:|---:|---:|
| 248 | 1 | 503 | 1 | 774.548.093 | 1.539.857 | 407 |
| 248 | 2 | 498 | 6 | 796.255.616 | 1.598.907 | 408 |
| 310 | 1 | 504 | 0 | 798.079.600 | 1.583.491 | 431 |
| 310 | 2 | 502 | 2 | 867.078.006 | 1.727.247 | 435 |

## Chi phí, độ trễ và việc còn lại

| Ứng viên | Lượt | Kiện chưa giao | Kg chưa giao (xấp xỉ) | Trễ quy đổi (đ) | Tổng nếu giữ sàn lương phân bổ (đ) |
|---:|---:|---:|---:|---:|---:|
| 186 | 1 | 15 | 620 | 1.090.003.476 | 955.445.367 |
| 248 | 1 | 10 | 472 | 929.475.231 | 854.607.052 |
| 279 | 1 | 117 | 8.684 | 1.108.754.787 | 946.801.534 |
| 310 | 1 | 0 | 0 | 1.136.372.253 | 896.005.828 |
| 372 | 1 | 256 | 16.494 | 1.233.143.196 | 1.111.411.848 |
| 248 | 2 | 76 | 3.506 | 954.753.719 | 888.119.629 |
| 310 | 2 | 26 | 1.289 | 1.272.531.193 | 977.338.621 |

- Dự toán bằng chi phí chạy chuyến sau khi trừ lương cứng đã phân bổ rồi cộng lương toàn đội theo lịch. Lương 7 ngày là 126.984.417 đồng. Cột cuối áp dụng cách giữ mức lớn hơn giữa lương phân bổ và lương theo lịch. Chưa có chi phí giao các đơn còn tồn ngoài kỳ.
- Dùng hạn giao chung tính trên 504 đơn, dựa trên ngày đặt và thời gian đi đường. Tính trễ đến lần đến điểm giao cuối, hoặc đến hết ca ngày 7 nếu chưa xếp. Quy đổi theo tỷ lệ 1 triệu đồng mỗi ngày trễ. Cấu hình phạt tài chính NONE nên không cộng vào dự toán.
- Cùng ma trận 20 tọa độ, ca đầu 08 giờ, 60 giây chờ cải thiện khởi tạo và 80 giây chờ ALNS, PYTHONHASHSEED=0. Từ ngày 2 dùng ngân sách 60 giây mỗi ngày và hai seed Hybrid. Mức 186 và 248 dùng kết quả đã lưu trước đó. Các lượt tìm kiếm song song giới hạn theo thời gian thực có thể dao động. Thay đổi hệ số có thể đổi cả thành phần tập ứng viên do gom cụm kho.
- Đối chiếu kiện, thứ tự lấy và giao, trung chuyển và kết quả kiểm tra 3D ngày đầu. Kiểm tra bảo toàn đơn đã xếp, kiện, lịch xe và tài xế, xung đột giờ lái, các khoản chi từng ngày. Không phát hành kế hoạch.
