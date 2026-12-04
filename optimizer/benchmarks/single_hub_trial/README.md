# Kế hoạch thử nghiệm trung chuyển qua một kho

Mục tiêu là đo khi nào cho phép một Order đi qua một kho giúp giảm tổng chi phí của cả đội xe, đặc biệt khi khu A có đơn chờ và thiếu tài xế. Đối chứng chạy thẳng và phương án cho phép trung chuyển đều phải giao đủ cùng tập đơn. Phạm vi nghiệp vụ liên quan là chuyển tải P4 và định danh phần hàng trong mục 6 của [kế hoạch TMS](../../../KE_HOACH_TMS.md).

## Bước 1 · So với kết quả tính tay trên một dataset nhỏ

Đã thực hiện trong thư mục này. `small.json` chứa bốn đơn, hai tài xế mỗi người giữ một xe, hai kho C và H mở 24/24, mười lịch xe có thể chọn và 16 chặng đường có hướng. Tất cả số liệu đường, lịch xe và biểu phí là dữ liệu tổng hợp. Cột thời gian dùng ngày thứ nhất là 07/12/2026 và múi giờ UTC+7. R là điểm nghỉ trên hành trình chạy thẳng, kiện vẫn trên xe qua R. H nhận được hàng từ A nhưng thiếu lượt xe chở tiếp tới B.

`run.py` đọc tệp, tính thời điểm theo các chặng, sinh lựa chọn đi thẳng và qua tối đa một kho, sau đó dùng OR-Tools CP-SAT để chọn lịch có tổng chi phí nhỏ nhất trong tập lượt xe đã cho. Lượt về bãi dùng số km và thời gian theo đúng chiều. Mỗi lượt dành cho một kiện tiêu chuẩn đặt trên sàn, có kiểm tra kích thước thùng, cửa, khoảng nâng 5 cm và tải trọng. Lịch xe bao gồm cả thời gian xếp, dỡ và thời gian xe, tài xế bị chiếm dụng đến khi về bãi. Hàng chỉ được nhận ở chặng hai sau khi dỡ xong chặng một. Các khoảng thời gian của cùng một tài xế và xe không được chồng nhau.

Trong fixture, mỗi nửa đêm tài xế đang ở ngoài bãi nhà phát sinh 350.000 đồng. Đơn được phép giao trễ, mức phạt tăng tỷ lệ theo phút. Phí trung chuyển bao gồm xử lý và lưu kiện cho lần bàn giao. Đây là các giả định để kiểm tra thuật toán, cần ánh xạ lại theo policy thực khi mở rộng. Kho C đủ chỗ cho kiện duy nhất trung chuyển. Các lượt xe và điểm nghỉ được định trước. Bài thử chưa tự sinh lịch làm/nghỉ, ghép nhiều kiện trên xe hoặc giải bài toán xếp dỡ 3D nhiều kiện.

| Thành phần chi phí (đồng) | Chạy thẳng | Cho phép qua một kho |
|---|---:|---:|
| Chạy xe, gồm cả lượt về | 2.430.000 | 2.550.000 |
| Phụ cấp qua đêm | 700.000 | 700.000 |
| Phí trung chuyển | 0 | 80.000 |
| Phạt trễ các đơn ở A | 1.008.000 | 0 |
| Phạt trễ đơn ở C | 0 | 117.000 |
| **Tổng** | **4.138.000** | **3.447.000** |

Chạy thẳng khiến hai đơn ở A muộn 24 giờ. Qua C, tài xế thứ nhất về A lúc 10h ngày 08/12 và chở được cả hai đơn trong ngày. Kiện AB sẵn sàng ở C lúc 20h15 ngày 07/12 và bắt đầu được xếp lên xe tiếp theo lúc 16h45 ngày 08/12. Đơn địa phương ở C vì thế trễ 19 giờ 30 phút. Tiết kiệm ròng dự kiến là **691.000 đồng**.

Từ thư mục gốc của repo, dùng môi trường Python có OR-Tools của optimizer và chạy:

```powershell
python -B optimizer/benchmarks/single_hub_trial/verify.py
python -B optimizer/benchmarks/single_hub_trial/run.py --repeat 101
```

Lệnh đầu đối chiếu các thành phần chi phí, thứ tự bàn giao, kho thiếu chặng sau, giờ xếp sớm hơn giờ hàng sẵn sàng, phí trung chuyển quá cao, thiếu chiều đường và trường hợp không thể giao đủ. Lệnh sau in lịch chọn, trạng thái solver và thời gian trung vị từng chế độ. Đồng hồ bắt đầu khi dựng mô hình từ dữ liệu đã đọc và dừng khi trích xuất lịch. Thời gian khởi động Python, đọc JSON và gọi dịch vụ đường bộ nằm ngoài phép đo. Script chỉ được gọi thủ công và xuất kết quả ra terminal.

## Thí nghiệm 100 đơn và 50 kho

[Dataset lớn](fleet_100_50.json) gồm 20 đơn đường dài từ 20 khu xuất phát đến 8 điểm đích, 40 đơn địa phương tại khu xuất phát và 40 đơn địa phương tại các kho. Cả 50 kho đều có lượt nhận từ mỗi khu xuất phát. 40 kho có lượt chở tiếp tới một số điểm đích, 10 kho chỉ có lượt nhận. Tám kho có tài xế thứ hai có thể nhận đơn địa phương muộn hơn ca thường. Tổng cộng có 68 cặp tài xế–xe, 1.308 lượt xe ứng viên và 2.480 chặng có hướng. Kho mở cả ngày và giả định đủ chỗ lưu kiện trong bài thử.

Chạy từ thư mục gốc:

```powershell
python -B optimizer/benchmarks/single_hub_trial/compare_fleet.py --repeat 11
```

Chương trình giải cùng 100 đơn ở bốn chế độ. Chạy thẳng cung cấp lịch tham chiếu. Chế độ thứ hai cho chuyển đơn đường dài nhưng giữ nguyên lượt xe của 80 đơn địa phương. Chế độ thứ ba cho mở cả lịch địa phương ở khu xuất phát và giữ 40 đơn tại các kho theo lịch cũ. Chế độ cuối cùng cho xếp lại toàn bộ lịch dự kiến. Những phép khóa này dùng để đo tác động của phạm vi tìm kiếm. Cả bốn chế độ dùng CP-SAT một luồng với cùng ngân sách 10 giây cho mỗi lần gọi solver.

Thời gian từng chế độ gồm đọc cấu trúc dữ liệu trong bộ nhớ, sinh lựa chọn, dựng mô hình, giải và trích xuất lịch. Chi phí tìm lịch chạy thẳng ban đầu được đo riêng. Thứ tự đo bốn chế độ được luân phiên. Sau mỗi lượt, chương trình phát lại lịch từ bảng đường và giờ xe, đối chiếu từng khoản chi phí, đủ 100 đơn, chuỗi bàn giao, thời gian chiếm dụng từng tài xế–xe và số đêm. [Kết quả đã lưu](result_100_50.json) có các thời gian riêng lẻ, mã các lượt xe được chọn cho từng đơn và mã kiểm tra SHA-256 của dataset. Dùng tùy chọn `--output` để ghi kết quả lần chạy mới.

| Chế độ | Trung vị 11 lần | Đơn qua kho | Đơn trễ | Tổng chi phí |
|---|---:|---:|---:|---:|
| Chạy thẳng | 0,072 s | 0 | 40 | 84.932.000 đ |
| Giữ lịch 80 đơn địa phương | 0,117 s | 6 | 40 | 84.170.000 đ |
| Mở lịch ở khu xuất phát, giữ 40 đơn tại kho | 2,515 s | 8 | 24 | 75.684.000 đ |
| Cho xếp lại toàn bộ | 10,077 s | 20 | 14 | 65.432.700 đ |

Cả bốn chế độ phục vụ đủ 100 đơn và phát sinh 40 đêm phụ cấp. Ba chế độ đầu đạt OPTIMAL trong tập lượt xe cho sẵn. Chế độ cuối đạt FEASIBLE khi hết ngân sách. Trong một lần đo bổ sung có ghi nhận từng lần cải thiện, lịch khả thi đầu tiên tốn 83.623.950 đồng, xuất hiện sau 0,145 giây, và lịch 65.432.700 đồng xuất hiện sau 7,043 giây. Các mốc này tính từ trước khi dựng mô hình. Dataset chỉ có một kiện trên mỗi lượt và sử dụng đường giả lập, nên phép đo chưa bao gồm ma trận từ provider hoặc tìm kiếm bố trí 3D nhiều kiện.

## Bước 2 · Thử cùng bộ quy tắc với điều phối thực

Tiếp tục bằng một runner ngoại tuyến, đọc snapshot sao chép và ma trận đường đã lưu. Giữ cùng tập đơn, cùng xe, tài xế, policy và kỳ kế hoạch ở hai chế độ. Tạo một lựa chọn đi thẳng và các kho có thể bàn giao. Lọc theo khả năng phục vụ chặng tiếp theo trong thời gian hàng được phép chờ. Với các kho còn lại, ước lượng thay đổi tổng chi phí ở khu xuất phát và khu tiếp nhận. Ban đầu thử giữ tối đa năm kho cho mỗi đơn hoặc nhóm đơn, so với duyệt đủ kho trên mẫu nhỏ để đo số phương án tốt bị bỏ sót.

Tái sử dụng các bộ kiểm tra hiện có qua runner thử nghiệm. Kiểm tra lịch và vị trí riêng của xe/tài xế, phần hàng và khoảng lưu kho tại mọi lần bàn giao, sức chứa kho theo thời gian, tải từng chặng, đường xếp/dỡ 3D và phần kế hoạch đã khóa. Kiểm tra thêm trường hợp nhiều đơn tranh cùng một chuyến, thiếu tài xế tại C vào giờ đến nhưng có ca sáng hôm sau, hai đêm phụ cấp chia cho hai tài xế và chuyển tuyến làm tăng phạt ở C vượt lợi ích ở A. Nghiệm chỉ được đưa vào so chi phí sau khi qua validator độc lập. Cổng nghiệm thu là giao đủ cùng tập đơn, bảo toàn từng kiện và không vi phạm các tài nguyên dùng chung.

## Bước 3 · Đo chi phí và thời gian trên snapshot 267 đơn

Chạy trên cùng máy và cùng snapshot, giữ cố định cấu hình CPU, seed và tập ràng buộc. Đầu tiên dùng cùng ma trận đã lưu để đo riêng phần xếp lịch. So ba cấu hình theo ví dụ thời gian của người dùng: chạy thẳng 6 phút, cho phép một kho 6 phút, cho phép một kho 8 phút. Sáu và tám phút là ngân sách thí nghiệm. Lặp lại với cùng danh sách seed ở mỗi chế độ. Sau đó đo đầu cuối riêng cho cache trống và cache đã có dữ liệu đường.

Ghi thời gian dựng ma trận, thời gian có lịch khả thi đầu tiên, tổng thời gian, số lựa chọn đã thử, số đơn phục vụ, số đơn trễ, tổng đêm tài xế và từng thành phần chi phí. Nếu hết giờ thì giữ lịch hợp lệ tốt nhất đã có và ghi trạng thái hết ngân sách. Dùng kết quả này để quyết định mức thời gian nên cấp thêm và lợi ích kinh tế có đủ để đề xuất tích hợp vào TMS hay chưa.
