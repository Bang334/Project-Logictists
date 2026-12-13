# Kế hoạch cân bằng công việc tài xế khi điều phối cuốn chiếu

**Bản đề xuất ngày 13/12/2026 · Phạm vi thử nghiệm đầu tiên là lịch tài xế demo, với lô 180 đơn.**

Mục tiêu là giảm tình trạng một nhóm tài xế phải chạy liên tục nhiều ngày trong khi các cặp xe–tài xế khác có thể nhận việc. Điều phối viên cần biết mở thêm xe giúp giao sớm bao lâu, giảm bao nhiêu giờ lái ở nhóm bận nhất và tốn thêm bao nhiêu tiền.

**Đề xuất ưu tiên** là tạo thêm phương án Cân bằng bên cạnh phương án Tiết kiệm trên cùng dữ liệu. Chạy đối chứng trước khi đổi mặc định. Mức tăng chi phí 5% là một kịch bản thử nghiệm cần phê duyệt.

### Phạm vi thử nghiệm đã triển khai

Lượt lập lịch Ngày 1 giữ mốc tiết kiệm và thử giảm tải bằng cách chuyển đơn hoặc cụm đơn sang cặp phù hợp trong thời gian còn lại của job. Màn hình so sánh hiển thị giờ lái cao nhất, P90 giờ lái và mốc giao xong 90% số đơn đã phân. Nhãn **Cân bằng giờ lái** chỉ xuất hiện khi giảm giờ lái cao nhất hoặc P90, giữ cùng tập kiện giao, giữ số đơn trễ và tổng thời gian trễ trong mức của mốc, và tăng tối đa 5% trên tổng chi phí dự toán hiển thị.

Phiên bản thử nghiệm chấm theo giây lái tích lũy của tài xế vật lý. Các mục tỷ lệ sử dụng quỹ giờ, giải thích tình trạng của từng tài xế, Giao nhanh, xếp hạng ở đợt sau và thay đổi chế độ mặc định vẫn thuộc các giai đoạn tiếp theo.

Lượt kiểm tra cục bộ lấy 180 đơn đầu của bộ demo mặc định, dùng ma trận sẵn có và trần job 115 giây. Bộ chọn ngày 1 đưa 145 đơn vào bộ giải. Phương án đứng đầu phân đủ 145 đơn cho 22 tài xế, dự kiến giao 42 đơn trong ngày 1 và có giờ lái cao nhất 43 giờ 35 phút. Lượt này chưa tìm được phương án giảm tải qua các điều kiện so sánh. Đây là kết quả một lượt trên bộ mẫu, chưa thay thế bộ dữ liệu chính xác của ảnh hoặc quy trình đo nhiều seed.

## 1. Hiện trạng và căn cứ

Trong ảnh, Trần Chí Thành có 11 đơn và 47 giờ 43 phút lái. Võ Duy Khánh có 16 đơn với cùng số giờ lái. Hoàng Văn Nam có một đơn và 9 giờ 42 phút lái. Nhiều dòng khác ghi 0 đơn. Vì vậy số đơn chỉ giúp mô tả khối lượng giao nhận. Giờ lái, thời gian làm việc và khả năng nhận thêm chuyến cho biết rõ hơn ai đang bận.

Bản lịch đã đối chiếu trong phiên có 318 đơn trên 22 tài xế, 17 người lái trên 43 giờ. Lô 180 đơn là bài đo riêng cần chạy. Chưa có kết quả chứng minh cần dùng 25–30 tài xế hay có thể hoàn thành trong 2–3 ngày.

| Điểm kiểm tra trong mã hiện tại | Tác động cần xử lý |
|---|---|
| [Chọn đơn cuốn chiếu](../backend/src/trips/rolling-dispatch.ts) và [đợt lập lịch hằng ngày](../optimizer/app/schedule_demo.py#L2124) | Ghi riêng số đơn đầu vào, số ứng viên, số được phân và số giao xong theo ngày. |
| [So phương án trong tìm kiếm](../optimizer/app/hybrid_alns/solver.py#L1932) | Sau số đơn chưa xếp và số chuyến phát sinh do tách đơn, thứ tự ưu tiên chi phí và số tuyến hoạt động phụ thuộc chế độ. Phương án mở thêm xe có thể bị loại sớm. |
| [Tách việc khỏi tuyến dài](../optimizer/app/hybrid_alns_engine.py#L3449) và [điều kiện gọi](../optimizer/app/hybrid_alns_engine.py#L4515) | Bước này nhắm tới rút ngắn ngày kết thúc toàn đội. Tại điểm gọi đã kiểm tra, nó cần chế độ phù hợp, hết đơn chưa phân và còn thời gian tìm kiếm. Một tuyến dài bắt buộc có thể khiến ngày kết thúc toàn đội giữ nguyên dù nhiều tài xế khác đã được giảm tải. |
| [Xếp hạng kinh tế](../optimizer/app/planning_objective.py#L299), [chọn kết quả nhiều lượt](../optimizer/app/multi_start.py#L2509) và [thứ tự trong demo](../optimizer/app/schedule_demo.py#L3299) | Cần giữ phương án theo từng mục tiêu đến tận màn hình so sánh. Kiểm tra cả bước gộp và loại trùng. |

Đây là các điểm cần đo để xác định nguyên nhân trong từng lượt. Một dòng 0 đơn có thể thuộc xe sai loại, quá xa, hết ca, đang bảo dưỡng, thiếu giờ lái còn lại hoặc tài xế có lịch khác.

### Quy tắc đã chốt phải kế thừa

- Theo [kế hoạch TMS](../KE_HOACH_TMS.md#L868), xét cặp tài xế và xe cố định. Kiểm tra vị trí, thời gian đến điểm đầu, khả dụng và điểm kết thúc của từng tài nguyên theo BR07–BR11.
- Theo [quy tắc cuốn chiếu ngày 05/12](KE_HOACH_CHON_DON_DIEU_PHOI_CUON_CHIEU.md), giữ thứ tự ưu tiên đơn, tuổi từ ngày đặt gốc, cam kết và điểm khóa. Chỉ chuyển phần việc được phép sửa. Bảo toàn hàng trên xe và các lần bàn giao.
- Tôn trọng lịch nghỉ có hiệu lực, giờ kho, tải từng chặng, thứ tự lấy–giao, xếp dỡ 3D và khả năng dỡ các kiện còn lại. D09 vẫn lấy giới hạn theo chính sách áp dụng.
- Áp dụng [quy tắc lương lịch của đội xe](../KE_HOACH_TMS.md#L424), kể cả người chưa chạy. Tránh cộng hai lần lương cố định.

## 2. Định nghĩa bài toán 180 đơn

1. Ghi nguồn giới hạn 180 ở lần chạy thực tế. Xác định đó là kích thước bộ dữ liệu, trần ứng viên hay chỉ tiêu phục vụ. Lưu danh sách ID đơn gốc để phát lại.
2. Để so các chiến lược, cố định cùng 180 đơn, cùng giờ bắt đầu, phiên bản dữ liệu, lịch xe, lịch tài xế, ma trận đường bộ, chính sách, điểm khóa và ngân sách tính toán. Nếu có đơn bắt buộc vượt trần, ghi xung đột và áp dụng quy tắc ưu tiên đã chốt.
3. Chạy thêm một lượt từ tập đơn lớn qua bộ chọn cuốn chiếu. So phân bố kho lấy, điểm đến và cặp xe phù hợp với lượt cố định. Nếu tập được chọn tập trung ở một khu vực, báo rõ mức giới hạn do địa lý.
4. Đếm đơn theo ID gốc. Đơn tách kiện hoặc qua hai xe chỉ được ghi nhận phục vụ đủ khi mọi phần bắt buộc có lịch hợp lệ. Tách chỉ số đã phân khỏi đã giao xong trong ngày.

### Xác định ai thực sự có thể chia việc

Với mỗi cặp xe–tài xế, lưu lý do theo từng bước và đếm duy nhất theo tài xế vật lý, kể cả khi có nhiều ca trong dữ liệu.

| Nhóm hiển thị | Bằng chứng cần có |
|---|---|
| Đã có việc | Có chuyến trong kỳ, gồm cả phần đã khóa. Hiện riêng giờ được giao thêm. |
| Chưa có việc, có thể nhận | Đã thử được ít nhất một phương án nhận việc qua kiểm định đầy đủ. Ghi chênh lệch chi phí và giờ hoàn thành. |
| Chưa đủ điều kiện | Có căn cứ loại trong phạm vi đã xét, ví dụ xe bảo dưỡng cả kỳ hoặc không còn ca phù hợp. |
| Chưa xác định | Thiếu dữ liệu, chưa thử đủ tổ hợp hoặc hết giờ tìm kiếm. Ghi rõ bước dừng. |

Đóng băng nhóm so sánh trước khi chấm điểm. Dùng cùng tập cặp qua sàng lọc ca, vị trí và tương thích sơ bộ cho mọi phương án, gồm cả người có 0 giờ mới. Báo riêng số cặp đã chứng minh có thể nhận việc. Chia nhóm theo vùng phục vụ và loại xe khi các tài nguyên ít có khả năng thay thế nhau.

## 3. Chỉ số và cách chọn phương án

### 3.1. Tính tải theo từng tài xế

- Cộng giờ lái đã tích lũy trong kỳ theo chính sách, giờ lái cam kết còn lại và giờ lái dự kiến bổ sung. Loại đoạn trùng bằng ID hoạt động và thời gian. Tách chặng chạy rỗng để giải thích chi phí, vẫn tính vào giờ lái.
- Tỷ lệ sử dụng quỹ lái bằng tổng giờ lái trong kỳ chia cho quỹ giờ lái của chính tài xế trong cùng kỳ. Xét ca thực sự khả dụng và giới hạn có hiệu lực. Khi kỳ thay đổi, tính lại từng kỳ. Quỹ bằng 0 thì loại khỏi phép chia và ghi lý do. Thiếu lịch sử thì đánh dấu thiếu dữ liệu.
- Với giờ làm việc, cộng thời gian lái, phục vụ và hoạt động khác theo chính sách. Hiển thị chờ kho, nghỉ bắt buộc và thời gian xa điểm xuất phát riêng. Khoảng chờ qua đêm chỉ được ghi nhận nghỉ theo quy tắc có căn cứ. Không dùng độ dài thanh chuyến làm giờ làm việc.
- Báo tỷ lệ cao nhất, P90 và độ lệch chuẩn của tỷ lệ sử dụng trong nhóm. P90 là giá trị ở vị trí làm tròn lên của 90% số người khi sắp tăng dần. Báo thêm số ngày liên tiếp có việc, giờ lái cao nhất, số người chưa có việc và thời điểm sớm nhất có thể nhận chuyến mới kèm vị trí.
- Đo tốc độ phục vụ theo số đơn giao xong ngày 1, ngày 2, thời điểm hoàn thành 90% đơn và đơn cuối. Nếu chưa đạt 90% thì ghi chưa đạt. Tính thời điểm giao đủ theo phần hàng cuối cùng.

Ví dụ với cùng quỹ lái 40 giờ, hai người có 36 và 4 giờ tương ứng 90% và 10%. Nếu chuyển được một cụm đơn khiến lịch mới thành 26 và 16 giờ, mức cao nhất giảm còn 65%. Hai giờ lái tăng thêm phải được tính vào chi phí và kiểm tra lịch. Đây là ví dụ tính điểm.

### 3.2. So sánh có thứ tự

**Bước A — Kiểm định.** Loại nghiệm vi phạm ràng buộc cứng. Giữ các đơn bắt buộc, mức ưu tiên và quy tắc tách đơn hiện hành. Khi so tác động chia việc, dùng cùng tập đơn được phục vụ đủ. Với nghiệm một phần, báo riêng đơn chờ và lý do. Chặn việc bỏ đơn xa để cải thiện chỉ số.

**Bước B — Lập mốc chi phí.** Lấy phương án Tiết kiệm hợp lệ tốt nhất đã tìm được cho cùng phạm vi phục vụ. Gọi chi phí vận hành dự toán theo cùng cách hạch toán là C0. Hiển thị riêng điểm mục tiêu kinh tế, phạt trễ và chi phí đơn chờ. Đề xuất ngăn phát sinh thêm đơn trễ hoặc tăng tổng thời gian trễ so với mốc trước khi xét cân bằng.

**Bước C — Áp dụng ngân sách.** Với mức thử 5%, so bằng số nguyên VND theo điều kiện `100 × C ≤ 105 × C0`. Ví dụ C0 là 20 triệu đồng thì trần là 21 triệu đồng. Khi C0 bằng 0, chỉ nhận chi phí 0 theo trần tỷ lệ. Khi thiếu mốc hoặc thiếu chi phí, ghi chưa đủ dữ liệu để so. Nếu tìm được mốc tốt hơn, xét lại toàn bộ ứng viên trước khi trả kết quả.

**Bước D — Chọn theo chế độ đề xuất.** Xét lần lượt các tiêu chí từ trái sang phải. Dùng chữ ký tuyến ổn định để phân xử khi mọi chỉ số bằng nhau.

| Chế độ | Ưu tiên trong nhóm đã qua kiểm định |
|---|---|
| Tiết kiệm | Dùng thứ tự kinh tế hiện hành để lập mốc và đối chiếu. |
| Cân bằng | Trong trần chi phí, giảm tỷ lệ sử dụng cao nhất, sau đó giảm P90, độ lệch chuẩn, thời điểm giao 90% và chi phí. |
| Giao nhanh | Giảm thời điểm giao 90%, thời điểm giao cuối, sau đó chi phí. Cần chốt trần riêng trước khi bật. |

Nếu một chuyến đường dài bắt buộc quyết định mức cao nhất, các tiêu chí tiếp theo vẫn cho phép chia lại phần việc còn lại. Không thưởng riêng việc kích hoạt thêm xe. Chỉ đề xuất phương án khác khi có cải thiện đo được. Nếu hai chế độ cùng chọn một lịch, hiển thị một phương án kèm hai nhãn.

## 4. Thay đổi dự kiến trong bộ tối ưu

1. **Đo trước khi sửa.** Ghi số tuyến khả thi ban đầu, lượt thử mở xe, lượt tách việc, nguyên nhân loại, thời gian còn lại và thứ hạng trước/sau từng bước. Dùng ID kỹ thuật và số liệu tổng hợp.
2. **Tạo nghiệm xuất phát đa dạng.** Giữ một lượt theo cách hiện tại. Ở lượt cân bằng, so chèn đơn vào tuyến có sẵn với mở chuyến cho cặp rảnh gần điểm lấy. Ưu tiên thử người có tỷ lệ sử dụng thấp và người ít việc trong các kỳ trước nếu có lịch sử đáng tin cậy.
3. **Tách việc có chọn lọc.** Xét tuyến có tỷ lệ sử dụng cao hoặc kéo dài nhiều ngày. Thử chuyển cặp lấy–giao chưa thực hiện, cụm đơn cùng hướng hoặc đoạn khép kín về hàng hóa. Thử hoán đổi hai chiều nếu chuyển một chiều gây chạy rỗng lớn. Cho bước này cơ hội chạy cả khi còn đơn chờ, trong ngân sách worker.
4. **Kiểm tra hai phía.** Tính lại đường tiếp cận, giờ kho, nghỉ, giao trễ, chặng về và chi phí của cả tuyến nguồn lẫn tuyến nhận. Kiểm định tải, cửa, vị trí 3D, tải đỉnh, thứ tự dỡ và tái sử dụng vùng trống. Loại toàn bộ phép chuyển nếu một phía thất bại.
5. **Giữ ứng viên qua các vòng.** Duy trì ứng viên tốt theo từng chế độ trong quá trình tìm kiếm, sau gộp các phân mảnh và sau kiểm định độc lập. Tính lại chỉ số trên toàn đội. Dùng cùng quy tắc xếp hạng ở bộ giải, kết quả nhiều lượt và demo.
6. **Điều phối ngày tiếp theo.** Giữ phần đã thực hiện và điểm A1. Chỉ thay đổi phần sau điểm khóa. Ví dụ xe đang đi A → B thì giữ B, thử chuyển đơn chưa lấy ở C → D sang cặp rảnh. Nếu đã lấy tại A thì giữ hàng trên xe và chuỗi bàn giao. Cộng giờ thực hiện đến mốc khóa đúng một lần.
7. **Hết thời gian.** Trả phương án hợp lệ tốt nhất đã kiểm định và ghi mức độ tìm kiếm. Phân biệt chưa có nghiệm, có nghiệm một phần và đã chứng minh bất khả thi. Khi chưa tìm được lịch cân bằng tốt hơn, giữ mốc đã kiểm định và nêu lý do có bằng chứng.

## 5. Hợp đồng dữ liệu và giao diện dự kiến

- **Đầu vào.** Gắn chế độ, trần chi phí, kỳ đánh giá, mốc thời gian, lịch sử giờ lái và phiên bản chính sách vào snapshot. Đưa cấu hình vào khóa nhận diện yêu cầu để tránh dùng nhầm kết quả cũ khi đổi chế độ.
- **Đầu ra.** Mỗi phương án có ID ổn định, chỉ số phục vụ, chi phí và chênh lệch với mốc, số tài xế theo nhóm, phân bố giờ lái, thời điểm hoàn thành và tình trạng kiểm định. Dữ liệu cũ thiếu chỉ số thì hiện “Chưa có dữ liệu”. Phân biệt giá trị thiếu và số 0.
- **Trước khi áp dụng.** Tại [trang demo lịch tài xế](../frontend/src/pages/DriverScheduleDemoPage.tsx#L520), đặt các phương án cạnh nhau. Cho xem số tài xế tăng thêm, số giờ giảm ở người bận nhất, đơn giao sớm hơn và chi phí tăng. Áp dụng đúng ID đã xem kể cả khi đổi thứ tự hiển thị.
- **Sau khi áp dụng.** Trên sơ đồ, thêm bộ lọc “Có thể nhận việc”, “Chưa đủ điều kiện”, “Chưa xác định” và sắp theo giờ lái. Khi mở một người, hiển thị lịch, quỹ giờ còn lại, vị trí có thể nhận việc và lý do chưa được phân.
- **Lưu và tải lại.** Kiểm tra hợp đồng FastAPI → backend → React, quyền xem và áp dụng, phiên bản snapshot, retry, hủy job và tải lại. Khi mở rộng sang điều phối thật, kiểm tra lại tài nguyên trong transaction trước phát hành. Demo chỉ áp dụng vào lịch mô phỏng.

## 6. Kế hoạch kiểm thử và nghiệm thu

| Ca | Dữ liệu | Kết quả phải quan sát được |
|---|---|---|
| CB01 | Hai cặp tương đương, một cặp bận, có cụm đơn chuyển được trong trần | Cân bằng giảm tải cao nhất, giữ đủ đơn và cả hai tuyến hợp lệ. |
| CB02 | Một xe gần kho, xe còn lại quá xa hoặc sai loại | Không ép chia đều. Hiện nguyên nhân đã kiểm chứng. |
| CB03 | Cùng số đơn nhưng khác giờ lái, nhiều ca của một người | Chấm theo quỹ giờ, đếm người duy nhất và tính cả giờ đã chạy. |
| CB04 | Chi phí dưới trần, đúng trần, vượt 1 đồng, mốc 0 hoặc thiếu | Kết quả đúng từng biên, không chia cho 0. |
| CB05 | Còn đơn chưa phân hoặc hết thời gian | Giữ cơ hội cân bằng phần khả thi, báo trạng thái và lý do chính xác. |
| CB06 | Chờ kho 17:59–07:00, qua 00:00, nghỉ giữa chặng | Tách chờ và nghỉ, không cộng trùng hay tự xóa giờ lái. |
| CB07 | Đã khóa B, hàng đã lấy, có trung chuyển | Giữ lịch sử, vị trí hàng và cam kết. Chỉ chuyển việc hợp lệ sau B. |
| CB08 | Chuyển đơn làm chắn cửa, quá tải đỉnh, chồng lịch xe hoặc tài xế | Validator loại nghiệm. Chạy T18, T21–T27 khi tắt chồng và các ca 3D mặc định. |
| CB09 | Lô 180 đơn gồm tuyến gần, xa, nhiều kho và đơn gấp | So cùng tập phục vụ, báo số người có thể nhận, P90, giờ cao nhất, SLA, chi phí và thời gian giải. |
| CB10 | Nhiều ngày liên tiếp, có đơn mới và xe kết thúc khác kho | Giữ giờ tích lũy, tính chặng điều chuyển, đo khả năng nhận đơn ngày sau. |
| CB11 | Đổi thứ tự phương án, bấm áp dụng lặp, tải lại, snapshot cũ | Đúng phương án, không nhân đôi, dữ liệu thiếu hiển thị rõ. |
| CB12 | Phương án rẻ và cân bằng trùng nhau hoặc chỉ có một nghiệm | Hiển thị một lịch, giải thích giới hạn bằng dữ liệu đã đo. |

### Quy trình đo đối chứng

- Lưu bộ dữ liệu phát lại 180 đơn cùng phiên bản solver, cấu hình, số worker và máy chạy. Đo thêm bộ nhỏ biết trước nghiệm và bộ 500 đơn để kiểm tra ảnh hưởng quy mô.
- Đề xuất chạy ít nhất 5 seed ghép cặp cho mỗi cấu hình. So phiên bản hiện tại với Cân bằng ở trần 0%, 2%, 5% và 10%. Giữ cùng tổng ngân sách thời gian mỗi job, kể cả thời gian tạo mốc. Ghi cả lượt timeout.
- Báo trung vị và khoảng nhỏ nhất–lớn nhất. Đo thêm lượt ngày 2 với cùng tập đơn mới để xác nhận có thêm năng lực thực sự. Tách kết quả theo khu vực nếu chênh lệch đến từ vị trí kho.

| Chỉ số cần điền sau khi chạy | Hiện tại | Tiết kiệm | Cân bằng | Giao nhanh |
|---|---|---|---|---|
| Đơn phục vụ đủ / 180, đơn trễ, tổng phút trễ | — | — | — | — |
| Tài xế có việc / đủ điều kiện sơ bộ, người rảnh đã thử thành công | — | — | — | — |
| Giờ lái lớn nhất, tỷ lệ cao nhất, P90, độ lệch chuẩn | — | — | — | — |
| Đơn giao ngày 1, thời điểm giao 90% và giao cuối | — | — | — | — |
| Chi phí VND, chênh lệch %, km chạy rỗng | — | — | — | — |
| Đơn mới nhận được ngày 2, thời gian giải, timeout, vi phạm | — | — | — | — |

**Điều kiện đề nghị bật mặc định** gồm tất cả nghiệm trả về vượt qua kiểm định, không mất đơn bắt buộc, đạt ngưỡng phục vụ và SLA đã duyệt, chi phí trong trần, cải thiện tải ở ca có thể chia việc và đáp ứng thời gian cho phép. Nếu lô 180 chưa cải thiện, truy lại từng bước sàng lọc, tìm kiếm và xếp hạng trước khi đề nghị đổi mặc định.

## 7. Thứ tự bàn giao

| Giai đoạn | Đầu ra | Điều kiện chuyển bước |
|---|---|---|
| 1. Đo hiện trạng | Snapshot 180 đơn, báo cáo theo tài xế, lý do 0 đơn | Đối chiếu được số đơn, tài xế vật lý, giờ lái và chi phí với lịch gốc. |
| 2. Thử trong optimizer | Chỉ số dùng chung, tạo và giữ phương án cân bằng, kiểm định | Đạt các ca nhỏ, biên chi phí, timeout, khóa lịch và xếp dỡ. |
| 3. Tích hợp demo | Hợp đồng dữ liệu, màn hình so sánh, lọc tài xế, áp dụng và tải lại | Đạt kiểm thử xuyên suốt với dữ liệu cũ và mới. |
| 4. Đo đối chứng | Bảng kết quả 180 và 500 đơn, báo cáo ngày 2 | Có căn cứ lựa chọn mức chi phí, mục tiêu và thời gian giải. |
| 5. Quyết định áp dụng | Cấu hình có phiên bản, phương án quay lại cách xếp hạng cũ | Chỉ bật trong phạm vi đã duyệt. Giữ lịch đã áp dụng và lịch sử quyết định. |

## 8. Các quyết định cần chốt trước triển khai

| Quyết định | Đề xuất ban đầu |
|---|---|
| Ưu tiên mặc định | Thử Tiết kiệm và Cân bằng trước. Đánh giá Giao nhanh riêng. |
| Chi phí chấp nhận tăng | Thử 5% trên chi phí vận hành cùng tập đơn. Chọn trần thực tế sau đo đối chứng. |
| Định nghĩa công bằng | Ưu tiên tỷ lệ sử dụng quỹ giờ lái, theo dõi thêm giờ làm và ngày liên tiếp. Chốt kỳ luân phiên và cách xử lý lịch sử thiếu. |
| Độ trễ và tốc độ | Giữ số đơn trễ và tổng phút trễ không tăng. Chốt có cần bảo vệ riêng từng nhóm khách hoặc từng đơn ưu tiên. |
| Mức cải thiện đủ để đổi mặc định | Dựa trên kết quả lô 180 đơn, chốt mức giảm tải tối thiểu, thời gian giải tối đa và phạm vi áp dụng. |

Phạm vi tài liệu dừng ở kế hoạch. Các con số thử nghiệm và tên chế độ trên là đề xuất để đánh giá. Quyết định thay đổi chính sách vận hành cần được ghi nhận trước khi áp dụng.
