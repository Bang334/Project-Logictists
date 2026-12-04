# Kế hoạch thử nghiệm trung chuyển trong điều phối nhiều ngày

**Trạng thái** — Bản đề xuất ngày 03/12/2026, đối chiếu với mã nguồn tại `2d7f856`. Các giới hạn tìm kiếm và chính sách còn mở dưới đây cần được kiểm chứng trước khi bật cho điều phối thực tế.

## 1. Mục tiêu và phạm vi

Cho phép một đơn nhỏ đi qua nhiều xe kế tiếp nhau nếu nhờ đó **toàn đội giao được nhiều đơn hơn hoặc giảm chi phí trên cùng mức phục vụ**. Bộ giải xét tất cả đơn và các ngày trong cùng kỳ lập kế hoạch. Kết quả phải chỉ ra kiện nào đi trên xe nào, ai nhận tại kho, khi nào xe sau có thể lấy và khi nào khách nhận đủ.

Bản thử đầu tiên đề xuất tối đa **một lần bàn giao nội bộ cho mỗi kiện**. Nhiều xe gom được phép đưa hàng về cùng kho và một chuyến đường dài có thể nhận nhiều đơn. Các kiện vốn vừa một xe có thể cùng đi qua hai xe nối tiếp. Việc chia đơn quá khổ thành các nhóm kiện đi song song tiếp tục tuân theo quy tắc hiện hành. Số lần giao khách, số chuyến chở các phần của đơn và số lần bàn giao nội bộ phải đo riêng.

Ca quyết định là một kế hoạch hai ngày. Chuyển đơn A qua kho H làm riêng A đắt hơn, nhưng giải phóng xe gom đủ sớm để lấy B, đồng thời ghép A với C và D trên chuyến sáng hôm sau. Bộ giải phải xét được thay đổi này dù A nhỏ, tuyến A ngắn và A không phát sinh phụ cấp đêm.

## 2. Những phần hiện tại phải tính đến

| Điểm trong dự án | Tác động đến thiết kế |
|---|---|
| Bộ chọn xét `extra_order_trips` trước điểm chi phí. Bước kiểm tra phục vụ đủ và bước áp dụng đang dựa vào các cặp lấy/giao. | Bổ sung cách nhận biết chặng nội bộ và giao cuối. Một kiện có hai chặng nối tiếp chỉ được tính giao khách một lần. Giữ hành vi xếp hạng cũ với phương án giao thẳng và đơn thực sự chia nhiều chuyến giao khách. [Hàm mục tiêu](../optimizer/app/planning_objective.py) · [Chọn và kiểm tra nghiệm](../optimizer/app/multi_start.py) |
| Backend từ chối một kiện xuất hiện nhiều lần trong phương án. PostgreSQL chỉ cho một phân bổ chưa giải phóng trên mỗi kiện. Mobile đã có thao tác trả hàng về kho và ghi nơi giữ kiện. | Lưu được cả hai chặng dự kiến, trong khi quyền giữ kiện thực tế chỉ chuyển một lần ở mỗi bước. Tách sự kiện bàn giao theo kế hoạch khỏi trả hàng và giao thành công. [Áp dụng chuyến](../backend/src/trips/trips.service.ts) · [Chỉ mục phân bổ](../backend/prisma/migrations/20261125110000_warehouse_return_and_redelivery/migration.sql) · [Thao tác tài xế](../backend/src/driver-mobile/driver-continuation.service.ts) |
| Kho có cấu hình nhận trung chuyển, giờ mở/đóng, phút xử lý và phí mỗi lượt. Ma trận đường hiện gom tọa độ của depot, điểm lấy/giao và điểm kết thúc xe. | Chọn kho mà hai đầu có thể tiếp cận đúng giờ. Bổ sung vào ma trận các kho ứng viên còn thiếu sau khi lọc. Giữ định danh kho riêng kể cả khi hai kho trùng tọa độ. [Hợp đồng kho](../backend/src/locations/dto/warehouse.dto.ts) · [Dựng snapshot và ma trận](../backend/src/trips/trips.service.ts) |
| Git từng có bộ tìm chuỗi qua tối đa ba kho. Bản `3f60f14` lựa theo từng đơn đường dài rồi có thể giải lại tới ba lượt để khớp giờ. Mã này đã được gỡ ở `cf75de1`. | Tận dụng các ca thử bàn giao sớm, thiếu chặng và xung đột tài xế trong lịch sử. Đo cả thời gian chọn kho và đồng bộ lịch vào ngân sách chung. Chưa có số đo xác định riêng bước nào gây chậm ở bản cũ. |

## 3. Luồng tìm kiếm đề xuất

1. **Dựng một lịch gốc có thể kiểm tra.** Dùng bộ giải hiện tại để lấy phương án đối chứng, giữ cả lý do đơn chưa xếp. Lưu lịch theo xe và tài xế vật lý xuyên ngày, gồm vị trí đầu/cuối, thời gian rảnh, thời gian nghỉ, đơn có hẹn, chặng đã khóa và kiện đang được giữ. Nếu lịch gốc chỉ phục vụ được một phần, trung chuyển vẫn có thể giúp xếp các đơn còn thiếu.
2. **Tìm kho cùng với chuyến đi tiếp.** Xét các kho đủ quyền nhận hàng, các khoảng giờ nhận và xe có thể đi từ kho đó. Xét cả chuyến đã có chỗ trống, xe quay về và khả năng mở một chuyến mới khi nhiều đơn cùng hướng. Từ giờ xe sau có thể lấy, tính ngược giờ muộn nhất xe gom phải đến. Đồng thời xét xe gom có kịp công việc tiếp theo sau khi dỡ.
3. **Giảm số lần tính đắt khi có 100 kho.** Dùng chỉ mục theo vùng, giờ, loại xe và loại hàng để lọc sơ bộ. Ưu tiên kho có chuyến nối khả thi hoặc nhiều đơn có thể dùng chung. Tra thời gian, quãng đường và phí theo chiều thực tế cho các cặp điểm còn lại, tái dùng kết quả theo snapshot. Khoảng cách địa lý chỉ giúp sắp thứ tự khảo sát. Một cặp thiếu đường hợp lệ không thể dùng để xác nhận kế hoạch. Đo số kho giữ lại và tỷ lệ bỏ lỡ trên ca nhỏ trước khi đặt ngưỡng.
4. **Thử đổi cả nhóm.** Trong một lần thử, có thể dời A sang xe đường dài, ghép thêm C và dùng chỗ vừa giải phóng để nhận B. Tạo thay đổi trên bản sao của các chuyến liên quan. Tính lại từ điểm thay đổi đến khi thời gian, vị trí và tải khớp lại lịch cũ, kể cả ngày kế tiếp và các chuyến dùng chung tài nguyên. Nếu hai nhóm tranh cùng chỗ hoặc cùng giờ nhận, phải chấm lại nhóm sau trên lịch vừa cập nhật.
5. **Giữ phương án tốt nhất đã qua kiểm tra.** Tất cả các bước dùng chung hạn kết thúc của job. Giới hạn số nhóm được thử và số lần kiểm tra 3D theo thời gian còn lại, dành thời gian cho validator cuối. Chỉ thay lịch đang giữ khi ứng viên được kiểm tra trọn vẹn. Trả rõ số đơn chưa phục vụ và trường hợp hết giờ. So sánh với bộ giải hiện tại trên cùng ngân sách để đo cả phần cơ hội bị mất khi dành thời gian cho trung chuyển.

## 4. Điều kiện nhận một phương án

| Kiểm tra | Quy tắc đề xuất |
|---|---|
| Phục vụ và giao hẹn | Tính đơn phục vụ đủ khi tất cả kiện cần giao đến đúng người nhận cuối. Giữ lịch hẹn đã xác nhận và phần kế hoạch đã khóa. Với đơn thông thường, giữ tuổi đơn, khoảng miễn phạt, quãng đường gốc và cách tính trễ hiện hành. Chỉ tính phạt trễ khách một lần theo lần giao cuối. [Quy tắc lịch hẹn](../backend/src/trips/delivery-planning.rules.ts) · [Chi phí giao trễ](../optimizer/app/route_costing.py) |
| Hai chặng và kho | Xe sau bắt đầu lấy khi kiện đã được dỡ và kho xử lý xong, trong giờ cho phép. Kiểm tra giới hạn xe vào kho, giờ cấm, thiết bị nâng, hàng nguy hiểm, nhiệt độ và khả năng lưu hàng trong thời gian chờ. Khi nhiều xe gom đến lệch giờ, chỉ kiện đã sẵn sàng mới đủ điều kiện lên chuyến tiếp. |
| Xe, tài xế và bố trí | Xét vị trí thực tế, bằng lái, phạm vi điều động, ca làm, quyền đi qua đêm, giờ lái tuần, nghỉ giữa chuyến và hành trình đến điểm kết thúc. Kiểm tra tải từng chặng và xếp/dỡ 3D thực tế trên cả hai xe, bao gồm khả năng lấy kiện ở H khi trên xe vẫn còn hàng của khách khác. [Lịch liên tỉnh](../optimizer/app/interprovincial.py) · [Kiểm tra xếp hàng](../optimizer/app/stacking.py) |
| Điểm chọn toàn lịch | Trong các phương án hợp lệ, ưu tiên phục vụ đủ đơn. Khi so cùng mức phục vụ, giữ ưu tiên hiện hành về hạn chế tách giao tới khách, rồi áp dụng điểm chọn doanh nghiệp. So chi phí mở chuyến, nhiên liệu theo tải, chạy rỗng, cầu đường, công chuyến, phụ cấp, phí bàn giao, chi phí hàng trên xe và các thành phần hiện hành khác. Tính tổng quãng đường kiện thực đi so với hành trình gốc để chuyển xe không làm mất chi phí đi vòng. Chi phí lưu kho cần policy riêng. [Chi phí tuyến](../optimizer/app/route_costing.py) · [Điểm chọn toàn kỳ](../optimizer/app/planning_objective.py) |

Ví dụ, mức 350.000 đồng chỉ áp dụng khi policy của lần chạy dùng mức đó và lịch phát sinh kỳ nghỉ được tính phụ cấp. Qua H có thể bỏ được một kỳ nghỉ nhưng lại mở thêm chuyến hoặc kéo dài kỳ kế hoạch, làm tăng lương theo lịch. Báo riêng **chi phí vận hành**, **điểm chọn** và chênh lệch từng thành phần. [Chính sách nghỉ](../backend/src/trips/interprovincial-policy.ts) · [Kiểm thử nghỉ đêm](../optimizer/tests/test_interprovincial_warehouse.py)

## 5. Lộ trình và tiêu chí qua từng bước

| Bước | Đầu ra có thể kiểm tra | Điều kiện qua bước |
|---|---|---|
| 1. Luồng cố định A → H → B | Một đơn, hai xe, một kho đã biết. Snapshot và kết quả có ID kiện gốc, chặng trước/sau, kho, giờ dự kiến, loại thao tác và điểm giao cuối. Tận dụng cấu trúc hiện có sau khi đối chiếu `Allocation`, `TransferShipment` và `StopTask`. | Validator độc lập chấp nhận chuỗi đầy đủ và bác bỏ thiếu chặng, trùng kiện, sai kho hoặc lấy trước khi sẵn sàng. Kết quả của luồng giao thẳng cũ giữ nguyên. [Schema hiện tại](../backend/prisma/schema.prisma) |
| 2. Áp dụng và thực hiện | Điều phối viên thấy cả hai chuyến và mối phụ thuộc. Khi áp dụng, kiểm tra lại version, quyền chi nhánh và tài nguyên trong transaction. Lưu cả hai chặng dự kiến, giữ quy tắc một phân bổ thực tế đang hiệu lực. Tài xế và kho ghi nhận giao vào H, nhận tại H và giao khách theo từng kiện. | Hai yêu cầu đồng thời không giữ trùng kiện hoặc xe. Gửi lại cùng sự kiện không tăng số lượng, phí hay số lần giao. A trễ, kho nhận thiếu hoặc B bị hủy đều giữ được vị trí thực của kiện và cho lập lại phần tương lai. Xác nhận giao cho khách và POD chỉ phát sinh ở điểm giao cuối. |
| 3. Tìm kiếm trong chế độ thử | Thêm bước tìm nhóm và kho vào điều phối tự động, bật theo lần chạy. Hiện tuyến gốc, tuyến thay thế, lý do chọn hoặc loại, thay đổi từng khoản chi phí và những đơn khác bị ảnh hưởng. | Ca A đắt lên nhưng toàn đội có lợi được chọn. Ca chuyển làm toàn lịch đắt hơn bị loại. Hết giờ vẫn trả được phương án đã kiểm tra. |
| 4. Đánh giá rồi mới mở sử dụng | Chạy bộ ca nhỏ và bộ 267 đơn, công bố kết quả A/B cùng cấu hình. Duy trì khả năng tắt tạo phương án mới trong khi các chuyến trung chuyển đã phát hành vẫn thực hiện được. | Chỉ đề nghị bật sau khi đạt điều kiện ở mục 6. Mở sang hai kho nối tiếp khi có ca bị bỏ sót đã xác minh và còn ngân sách chạy. |

## 6. Kiểm thử và quyết định có dùng tiếp

- **Tìm kiếm.** Dùng mạng nhỏ có thể liệt kê mọi lựa chọn giao thẳng và qua một kho để biết đáp án. Thử kho gần đóng cửa, kho xa có xe đi tiếp, chuyến chiều về, mở chuyến gom mới, giao thẳng tốt hơn và chỉ trung chuyển mới giao đủ. Đo sai lệch do lọc kho hoặc giới hạn số nhóm.
- **Lịch và hàng.** Thử nghỉ 22h–06h, tài xế không được qua đêm, đổi ngày kéo dài quỹ lương, xung đột với chuyến kế tiếp, hai nhóm tranh một chỗ, kho nhận 4/5 kiện. Chạy lại T21–T27 khi tắt xếp chồng và các ca 3D mặc định về đường dỡ, tải đỉnh, khoảng hở nâng. Thử một kiện đủ thể tích nhưng không thể dỡ tại H.
- **Thực thi.** Test tích hợp PostgreSQL ở bước áp dụng và bàn giao, kiểm tra tranh chấp, retry và version cũ. Theo dõi một kiện qua điều phối, kho, hai tài xế và giao khách. Khi hủy chặng sau lúc kiện đã ở H, kết quả phải còn kiện tại H để điều phối lại.
- **A/B 267 đơn.** Lưu một bộ đầu vào phát lại được gồm phiên bản mã, snapshot đơn và kiện, giờ bắt đầu, lịch và vị trí tài nguyên, policy, ma trận đường/phí thực dùng và ánh xạ chỉ số. So tắt/bật trên cùng máy, cùng deadline tổng và cùng các seed ghép cặp. Đo riêng thời gian từ nhận job đến trả kết quả, thời gian ma trận, tìm kho, giải lịch và kiểm tra 3D. Mốc gần 500 triệu trong lịch sử chỉ đem so trực tiếp khi đầu vào và cách tính tiền tương đương.
- **Bảng kết quả.** Mỗi lượt ghi số đơn/kiện giao đủ, số giao trễ và sai hẹn, ngày hoàn tất, chi phí vận hành, điểm chọn, km rỗng, số chuyến, số bàn giao, số kỳ nghỉ tính phí, thời gian chạy và nhánh thắng. Ghi số ứng viên bị loại theo nguyên nhân để phân biệt thiếu xe, thiếu đường, sai giờ, xếp dỡ không được và hết thời gian.
- **Quyết định.** Bắt buộc mọi nghiệm được nhận đều qua validator, bảo toàn kiện, giữ đúng lịch hẹn đã khóa và nằm trong ngân sách. Lượt nào giảm mức phục vụ so với đối chứng phải ghi nhận là hồi quy. Chỉ đề nghị bật khi lợi ích lặp lại qua các seed ở cùng mức phục vụ hoặc phục vụ thêm đơn với chi phí được báo rõ. Ngưỡng cải thiện tối thiểu để bật mặc định cần thống nhất sau khi đo độ dao động của đối chứng.

## 7. Chính sách cần chốt trước phần phụ thuộc

| Cần quyết định | Ảnh hưởng nếu bỏ ngỏ |
|---|---|
| Kho nào được giữ hàng qua đêm, được giữ loại hàng nào, bao lâu, ai xác nhận nhận hàng? | Chỉ dùng ca bàn giao có điều kiện lưu giữ đã xác nhận khi đánh giá khả thi. Có giờ mở cửa chưa đủ để gán quyền lưu lạnh qua đêm. |
| Phí mỗi lượt tính theo kiện, đơn, xe hay một lần giao nhận chung? Có phí lưu theo thời gian, giới hạn chỗ lưu hoặc số xe xử lý đồng thời không? | Gom nhiều đơn có thể đảo chiều lợi ích. Ghi rõ giả định khi chạy mô phỏng, lấy mức thực tế trước khi dùng kết quả tài chính để điều phối. |
| Khi xe sau lỡ chuyến hoặc kho nhận thiếu, ai được phép nhận tiếp phần đã đủ, ai được đổi lịch hẹn? | Luôn ghi số kiện thực nhận và giữ phần chưa bàn giao ở đúng nơi. Quyết định tách phần giao tiếp hoặc đổi hẹn cần theo quyền và chính sách đã duyệt. |

Các ca cố định trong bước 1 có thể dùng dữ liệu thử khai báo tường minh để phát triển hợp đồng và validator trong khi chờ chốt các chính sách trên.

## 8. Kết quả triển khai thử trên 267 đơn

Phần thử hiện chạy offline trên lịch đủ đơn đã kiểm tra. Xét xe nhận xuất phát từ kho H hoặc có điểm dừng tại H, thử chuyển một đơn hoặc nhóm tới bốn đơn giữa hai chuyến, rồi kiểm tra lại lịch, bàn giao, xếp dỡ 3D và chi phí toàn kỳ. Mỗi lượt chỉ giữ một thay đổi tốt nhất. Bước thử dùng phần thời gian còn lại dưới giới hạn 240 giây sau khi bộ giải tiêu chuẩn đã chạy với search budget 132 giây. Chưa triển khai phát hành hai chặng, thao tác nhận kho hoặc điều phối lại sau bàn giao. [Bộ thử trung chuyển](../optimizer/app/transfer_trial.py) · [Công cụ chạy lại](../optimizer/benchmarks/run_transfer_trial.py)

Cả hai lượt dùng cùng snapshot 267 đơn, 1.993 kiện và ma trận Valhalla phục dựng với SHA-256 `76044fcd137f9fd4ac1d4646920eeae9f343626f52b25ac68e9b5a68fe4f4d09`. So bật/tắt trên **từng lịch đối chứng cố định** vì hai lần giải tiêu chuẩn cùng đầu vào có thể cho các lịch khác nhau. Mỗi lượt thử kiểm tra chi tiết 64 đề xuất. 40 hồ sơ kho được mô phỏng với giờ 06h–22h, 10 phút mỗi thao tác xếp/dỡ bên cạnh thời gian xử lý theo dữ liệu vị trí, 30 phút xử lý sau khi dỡ, giữ hàng khô tối đa 24 giờ, phí 50.000 đồng cho mỗi đơn và không bổ sung giờ cấm riêng cho thao tác trung chuyển. Kết quả chi phí phụ thuộc các giả định này.

| Lịch gốc | Đơn giao đủ | Chi phí vận hành trước → sau | Điểm chọn trước → sau | Km trước → sau | Thời gian gốc + thử |
|---|---:|---:|---:|---:|---:|
| Lượt 1, 38 chuyến | 267/267 | 533.062.740 → 522.295.018 đ | 596.471.703 → 588.309.845 đ | 76.505,15 → 75.050,21 | 170,49 + 16,98 giây |
| Lượt 2, 41 chuyến | 267/267 | 490.021.377 → 486.791.471 đ | 560.940.042 → 558.184.710 đ | 70.077,79 → 69.466,11 | 178,13 + 30,52 giây |

Mỗi lượt nhận một lần bàn giao, giữ nguyên số chuyến, kỳ kế hoạch 5 ngày và điểm phạt trễ vận hành của lịch tương ứng. Lượt 1 giảm 700.000 đồng phụ cấp nghỉ đêm. Phụ cấp ở lượt 2 giữ nguyên. Chênh lệch giữa hai lịch gốc phát sinh khi chạy lại bộ giải tiêu chuẩn, trước khi thử trung chuyển. 57 trong 128 lượt thử chạm giới hạn tìm bố trí 3D. Đây là nhóm chưa xác định được khả thi trong thời gian cấp cho mỗi tuyến.

Trong Điều phối tự động, chạy demo **Trung chuyển nhiều ngày** rồi mở **Lịch giao theo đơn**. Chế độ **Demo có trung chuyển** dùng lịch sau bước thử, gồm cả các đơn giao thẳng. Tìm theo mã đơn hoặc lọc theo cách giao để xem giờ dự kiến, xe và tài xế từng chặng. Bước giao vào kho và bước xe sau nhận được đánh dấu trong **Tổng quan lịch tài xế**. Hai chế độ xem lịch dùng chung lựa chọn phương án. Lịch trung chuyển ở đây dùng để kiểm tra phương án demo.

Chạy sau khi đã chuẩn bị snapshot và danh sách kho theo hợp đồng `TrialWarehouse`. Thêm `--run-control` để tạo lịch đối chứng bằng bộ giải hiện tại. Khi dùng lịch đã lưu, công cụ kiểm tra SHA-256 trước khi chạy.

```powershell
# Từ thư mục optimizer
.\.venv\Scripts\python.exe -m benchmarks.run_transfer_trial snapshot.json control.json warehouses.json report.json --run-control --max-trials 64
```
