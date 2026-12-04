# Kế hoạch chọn đơn chuyển hàng giữa các kho theo từng đợt

**Ngày 04/12/2026 · Đã triển khai chế độ thử theo từng lượt.** Phạm vi đã chốt là vận chuyển hàng từ kho gửi đến kho nhận. Bộ chọn tự xét đơn đủ điều kiện từ dữ liệu vận hành kho, không có bước gửi hẹn hoặc chờ người dùng xác nhận. Yêu cầu là xếp các đơn chuyển kho theo thời điểm đặt gốc, lấy một tập ứng viên lớn hơn năng lực ước tính để tìm phương án ghép tuyến, rồi chỉ lập lịch cho phần vận tải khả thi. Thử nghiệm ban đầu dùng tập ứng viên khoảng gấp đôi mức phục vụ ước tính. Cỡ tập ứng viên và ngân sách tính toán sẽ được đo cùng kết quả vận hành.

## 1. Luồng hiện tại và vị trí cần thay đổi

Trong luồng **Điều phối tự động** thông thường, backend đọc đơn vận tải B2B ở trạng thái dữ liệu `CONFIRMED` trong phạm vi được phép, loại đơn bị giữ theo quy tắc hiện hành, sắp theo `orderedAt`, rồi lọc điều kiện nghiệp vụ. Backend dùng danh sách đã lọc để dựng đầu vào, gom tọa độ trùng, gọi ma trận đường bộ và gửi solver. Số đơn, số kiện và số xe đã ảnh hưởng tới ngân sách tìm kiếm. Chưa có bước chọn một phần danh sách theo năng lực ca. Kỳ giải khởi đầu thông thường là 7 ngày và có nhánh thử lại trên cùng tập đơn. [Truy vấn và dựng snapshot](../backend/src/trips/trips.service.ts) · [Tham số lệnh điều phối](../backend/src/trips/dto/run-automatic-optimization.dto.ts)

**Thay đổi đề xuất:** lấy tập ứng viên ở backend trước khi dựng ma trận đầy đủ, sau đó cho solver chọn những đơn thực sự đưa vào lịch. Giai đoạn đầu áp dụng cho lệnh điều phối tự động thông thường. Tập ứng viên gồm các đơn chuyển kho đã sẵn sàng trong phạm vi được phép. Bộ demo và benchmark cố định tiếp tục dùng nguyên đầu vào để có đối chứng.

## 2. Chọn những đơn nào và bao nhiêu đơn

1. **Chụp danh sách tại thời điểm bắt đầu.** Đọc theo trang trong phạm vi chi nhánh hoặc toàn công ty được cấp quyền. Bước đầu chỉ lấy dữ liệu phục vụ sàng lọc như mã và phiên bản đơn, ngày đặt gốc, kho đang giữ hàng, thời điểm hàng sẵn sàng nếu đã biết, kho nhận và giờ xuất/nhận hàng đã cấu hình, tổng kiện, tải và loại hàng. Dùng thứ tự ổn định theo ngày đặt và ID. Bản đầu tái sử dụng truy vấn chi tiết đơn hiện có. Ma trận đường và đầu vào solver được giới hạn ở tập ứng viên. Có thể tách truy vấn nhẹ theo trang và tải chi tiết theo tập ứng viên trong lượt tối ưu hiệu năng sau. Đơn đến sau mốc chụp được xét ở đợt kế tiếp.
2. **Tính năng lực trong kỳ nhận việc.** Dựng các khoảng xe và tài xế cùng rảnh, tương thích, có thể đến điểm lấy đúng lúc. Trừ lịch đã giữ, chặng phải hoàn thành, thời gian di chuyển tới điểm lấy, xếp dỡ và nghỉ. Một tài xế có thể lái hai xe vẫn chỉ đóng góp một quỹ giờ tại cùng thời điểm. Tách năng lực theo vùng và loại xe, đặc biệt với xe lạnh hoặc kiện cần thiết bị riêng.
3. **Sắp danh sách theo thời điểm khách đặt.** Dùng `orderedAt ASC, id ASC` trên các đơn chuyển kho đủ điều kiện. Đơn đặt sớm hơn đứng trước. ID chỉ phân thứ tự khi trùng chính xác thời điểm. Mục tiêu là giảm nguy cơ phát sinh hoặc tăng phạt trễ tính từ ngày đặt gốc. Có thể hiển thị mức phạt ước tính để theo dõi.
4. **Lấy ứng viên từ đầu danh sách đến ngưỡng tìm kiếm.** Ước lượng số đơn nền có thể phục vụ từ quỹ giờ của các cặp xe–tài xế tương thích, tải, đường chạy và thời gian chờ/xếp dỡ. Bắt đầu thử với khoảng gấp đôi số đơn nền, lấy liên tiếp theo thứ tự đã sắp. Giới hạn thêm theo số kiện, số tọa độ duy nhất và ngân sách ma trận. Số xe là dữ liệu để tính năng lực. Một xe có thể ghép nhiều đơn, hoặc dành phần lớn ca cho một tuyến dài.
5. **Để solver chọn tập đơn được lập lịch.** Dựng ma trận cho tập ứng viên rồi tìm đồng thời tập đơn phục vụ, cách ghép đơn và tuyến. Solver được chọn đơn ở bất kỳ vị trí nào trong tập ứng viên. Xe, ca tài xế, giờ kho, tải và kiểm tra xếp dỡ 3D vẫn là ràng buộc cứng. Số đơn thực sự xếp có thể cao hơn mức ước tính ban đầu nhờ ghép tuyến. Kỳ nhận việc vẫn dùng năng lực thật. Chuyến bắt đầu trong kỳ có thể kéo sang ngày sau theo lịch khả dụng. Luồng giải mới cần chấp nhận phương án hợp lệ chỉ phục vụ một phần tập ứng viên, kể cả khi các đơn đầu cần loại xe đang thiếu.
6. **Tính cả chi phí để đơn chờ.** Đề xuất so mức phục vụ, chi phí vận hành và chi phí trễ ước tính khi chuyển đơn sang đợt sau. Tính trễ từ `orderedAt` gốc theo chính sách hiện hành và dùng cùng giả định về đợt kế tiếp khi so sánh các phương án. Cần kiểm chứng tình huống giảm km nhưng tăng chi phí trễ, và tình huống đơn xa bị hoãn qua nhiều đợt. Lưu riêng ứng viên được xếp, ứng viên để lại và đơn ngoài tập ứng viên. Chỉ gắn lý do cụ thể khi có căn cứ.

**Ví dụ minh họa.** Có 1.000 đơn chờ và 100 xe. Nếu sau khi xét tài xế, tải và đường chạy, năng lực nền của ca ước tính khoảng 100 đơn, gửi 200 đơn đầu vào solver. Nếu đơn 142 cùng tuyến với đơn 27, solver có thể ghép cả hai vào một chuyến. Nếu kết quả xếp 112 đơn, hiển thị 112 đơn đã xếp, 88 ứng viên còn chờ và 800 đơn ngoài đợt xét.

## 3. Sang ngày mới thì tính lại phần nào

- **Đề xuất thử nghiệm:** mỗi đầu ca hoặc đầu ngày chọn công việc cần bắt đầu trong kỳ tiếp theo. Vẫn nhìn trước đủ xa để phát hiện đơn đường dài cần xuất phát hôm nay để tới kho nhận trong giờ làm việc ngày sau. Một chuyến nhận hôm nay có thể kết thúc nhiều ngày sau và phải chiếm đúng tài nguyên ở các ngày đó.
- Đợt tiếp theo xét đơn mới, đơn chờ từ trước và phần công việc nháp còn được sửa. Chuyến đã phát hành, hàng đã lấy và các cam kết đã khóa là đầu vào cố định. Khi có đơn gấp hoặc xe hỏng giữa ca, điều phối viên có thể yêu cầu tính lại phần tương lai bị ảnh hưởng. Đơn mới thông thường được gom cho lần xét kế tiếp.
- Lưu mốc chụp, phiên bản policy, tập ứng viên, tập đơn được lập lịch, lý do hoãn và phiên bản tài nguyên theo job. Hai job có thể cùng đề xuất một đơn. Khi áp dụng phải kiểm tra lại phiên bản, số kiện và lịch xe/tài xế trong transaction hiện hành. Chỉ xem xét một đơn trong đợt chưa làm thay đổi trạng thái nghiệp vụ hoặc giữ chỗ xe.

## 4. Dùng chế độ thử và nghiệm thu

Trong **Điều phối tự động**, chọn phạm vi và ngày giờ bắt đầu, rồi bấm **Tối ưu theo đợt** để chạy cuốn chiếu chuyển kho. Hai đầu đơn phải khớp kho trung tâm đang hoạt động. Chuyến lấy hàng trong ca đầu tiên và có thể kéo sang ngày sau khi ca lái và lịch xe cho phép. Nút **Tối ưu tất cả** xét toàn bộ đơn đủ điều kiện trong phạm vi đã chọn.

Bảng so sánh trả tối đa ba phương án có tuyến khác nhau và đã qua kiểm tra. Mỗi phương án có danh sách đơn đã xếp và đơn chờ riêng. Khi áp dụng một phương án, hệ thống chỉ phân công các đơn đã xếp đủ kiện của phương án đó.

### Tái tối ưu phần lịch chưa phát hành

Cả **Tối ưu theo đợt** và **Tối ưu tất cả** ghép đơn chờ với đơn đã phân cho các chuyến chưa phát hành đủ điều kiện. Chế độ theo đợt chỉ xét các chuyến chuyển kho khởi hành trong ca được chọn. Phương án phải xếp đủ kiện của mọi đơn thuộc chuyến thay thế, kể cả khi các đơn khác được để sang đợt sau. Xe và tài xế gắn với chuyến đã phát hành hoặc đang chạy tiếp tục được dành cho chuyến hiện tại. Đơn có cam kết hẹn giao đang hiệu lực và chuyến có bàn giao trung chuyển tiếp tục theo lịch hiện hành.

Khi duyệt, backend khóa tài nguyên, kiểm tra lại phiên bản, rồi ghi chuyến mới và giải phóng lịch giữ chỗ cũ trong cùng giao dịch. Chuyến cũ còn trong lịch sử với trạng thái đã hủy.

### Tái tối ưu sau điểm đang phục vụ (BR20)

Tài xế chính bấm **Đi đến điểm này** để khóa điểm lấy hoặc giao kế tiếp. Cả hai chế độ tối ưu có thể đề xuất hoán đổi các điểm giao sau điểm khóa dựa trên các kiện còn trên cùng xe. Bộ giải giữ nguyên tọa độ của kiện theo Load Plan, kiểm tra lối dỡ và kiện đang đỡ hàng tầng trên, giữ khung phục vụ và điểm cuối, đồng thời chỉ chấp nhận phương án giảm quãng đường.

Khi điều phối duyệt, đề xuất chờ tài xế xác nhận xong điểm đã khóa. Backend đối chiếu phiên bản, thời gian, hàng còn trên xe và các giới hạn giờ cấm tải trước khi ghi phiên bản tuyến và Load Plan mới. Nếu hàng hoặc lịch khác dự kiến thì chuyến tiếp tục theo phương án đã phát hành.

Phạm vi hiện hỗ trợ cụm điểm giao ngay sau điểm khóa, tới trước điểm lấy kế tiếp nếu có. Kiện giao sau cụm này vẫn chiếm chỗ và có thể chắn lối dỡ. Cuối cụm, hàng trên xe phải khớp với Load Plan cũ để chuyến tiếp tục lấy hàng theo lịch. Việc chèn đơn mới hoặc tái phân bổ các điểm lấy của chuyến đang chạy còn cần kết hợp kiểm tra giờ lái/nghỉ thực tế, chỗ xếp và giữ chỗ cho đơn ngay trong đề xuất.

### Demo lịch tài xế

Mở **Demo lịch tài xế** (`/demo-lich-tai-xe`) để xem 267 đơn và 1.993 kiện chờ điều phối từ `deploy_267_orders.json`. Chọn **Tối ưu tất cả** để chạy bộ giải đội xe đang dùng ở Điều phối tự động. Tệp `schedule_demo_267_replay.json.gz` cung cấp ma trận Valhalla và cấu hình xe, tài xế, ca làm cho bài toán. Bộ giải đọc đơn từ tệp đầu vào và tính mới tối đa ba phương án. Phương án được kiểm tra giao đủ từng kiện và bố trí xếp dỡ trước khi cho áp dụng.

Bấm **Áp dụng** để mở lịch ngày 1 và **Chốt kết quả ngày 1** để ghi nhận tiến độ mô phỏng. Từ ngày 2 đến ngày 5, bấm **Thêm** bên cạnh các mẫu `MOI-01`–`MOI-04`, **Tối ưu ngày**, rồi áp dụng phương án. Mỗi ngày phát sinh mã đơn và mã kiện riêng, ví dụ `N3-MOI-01`. Bộ tối ưu xếp lại những chuyến đủ điều kiện chưa khởi hành trong ca được xét và giữ nguyên các chuyến đang chạy. Dùng **Giữ lịch sang ngày** để tiến thời gian với lịch hiện hành.

Chọn một ngày để xem ca và kết quả giao trong ngày, hoặc chọn hai phiên bản trong **So sánh hai ngày**. Bảng tài xế đối chiếu phần tuyến từ ngày của phiên bản sau. Bảng đơn giao hiển thị các thay đổi giữa hai phiên bản, kể cả khi chọn hai ngày cách nhau.

**Lượt demo mới** đưa trang về 267 đơn đang chờ. Kết quả các lượt đã áp dụng được lưu bằng tệp JSON nén riêng theo tài khoản. Sau khi tải lại trang, người dùng có thể chọn **Tiếp tục lượt trước**. Thư mục lưu có thể cấu hình bằng `TMS_SCHEDULE_DEMO_SESSION_DIR`, mặc định là `tms-schedule-demo-v4` trong thư mục tạm của máy chạy optimizer. Lượt tính đang chạy cần bắt đầu lại nếu optimizer khởi động lại. Luồng demo không ghi đơn, kiện hay chuyến vào database vận hành.

Ước lượng năng lực dùng quỹ giờ của các cặp xe–tài xế đã ghép sơ bộ, khoảng cách địa lý, tải và phút xếp dỡ. Ma trận đường bộ mới quyết định lịch khả thi. Ngưỡng kỹ thuật cho đợt thử là 500 đơn ứng viên, 4.000 kiện và 512 tọa độ duy nhất. Bộ giải ưu tiên phục vụ nhiều đơn hơn, sau đó so điểm vận hành và phạt trễ ước tính của đơn còn chờ. Khoản phạt chờ dựa trên giả định khởi hành đợt kế tiếp cộng thời gian đường trực tiếp. Khi áp dụng, chỉ các đơn đã được xếp đủ kiện được phân công trong giao dịch.

| Bước | Đầu ra | Kiểm chứng |
|---|---|---|
| 1. Chạy đối chứng | Bộ chọn chạy ngầm trên dữ liệu phát lại. So cùng dữ liệu giữa các cỡ tập ứng viên 1×, 1,5× và 2× mức phục vụ ước tính. So với giải toàn bộ trên bộ dữ liệu mà ngân sách cho phép. | Cùng đội xe, ngân sách tính toán và chuỗi đơn đến qua nhiều ngày. Đo thời gian từ lúc tạo job, số điểm/cặp ma trận, số đơn chuyển xong, thời gian từ lúc đặt đến lúc giao kho, thời gian xe chờ kho, tuổi đơn tồn lâu nhất, tiền phạt trễ theo chính sách đang áp dụng, km rỗng và chi phí trên đơn giao. So chi phí ở cùng mức phục vụ. |
| 2. Nối luồng điều phối | Backend lập tập ứng viên trước ma trận. Worker nhận snapshot cố định và trả tập con có lịch khả thi. Web hiển thị tổng chờ, số ứng viên, số đơn được xếp và số đơn ngoài đợt xét. | Kiểm tra thứ tự khi trùng thời điểm đặt, khả năng ghép đơn ở nửa sau và trường hợp đơn cũ cần xe đặc biệt. Đối soát từng đơn và từng kiện ở kỳ thực tế. Kết quả ghi rõ số đơn đã xếp trên tổng số ứng viên. Retry cùng snapshot giữ nguyên tập ứng viên. Backend kiểm tra phạm vi chi nhánh và điều kiện xuất/nhận của kho. Ca thử phải chọn được đơn sẵn sàng dù không có bản ghi lịch hẹn. |
| 3. Thử theo phạm vi nhỏ | Bật theo cấu hình cho một phạm vi điều phối. Điều phối viên xem và áp dụng phương án như hiện tại. | Phát lại tối thiểu ca 1.000 đơn, ít tài xế hơn xe, xe lạnh khan hiếm, đơn xa bị hoãn nhiều kỳ, đơn mới tới giữa lần giải, chuyến qua đêm và hai người đồng thời áp dụng. Kiểm tra đơn đã nhận và lịch đã khóa qua nhiều đợt. |

**Kiểm chứng bản thử:** bộ chọn với 1.000 đơn mô phỏng và năng lực ước tính 100 đơn lấy đúng 200 đơn cũ nhất. Ở lượt phát lại 60 đơn chỉ dùng xe xuất phát ngày đầu, solver xếp 50 đơn, giao đủ 76 kiện của các đơn được xếp và để 10 đơn sang đợt tiếp theo. Kiểm thử PostgreSQL trên cơ sở dữ liệu riêng xác nhận hai lệnh áp dụng đồng thời chỉ phân công một lần và giữ trạng thái đơn chờ.

**Các quyết định cần chốt trước khi bật rộng:** kỳ nhận việc tính theo ca hay theo ngày, thời điểm khóa lịch nháp, ai được yêu cầu tính lại giữa ca, mức dự phòng cho đơn phát sinh, cách cân bằng chi phí trễ với mức phục vụ và mức chờ cần cảnh báo theo loại dịch vụ. Đề xuất bắt đầu bằng chế độ đo đối chứng trên dữ liệu lịch sử để chọn ngưỡng từ số liệu vận hành.
