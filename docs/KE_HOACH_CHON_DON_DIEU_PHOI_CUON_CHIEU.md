# Kế hoạch chọn đơn chuyển hàng giữa các kho theo từng đợt

### Giờ làm và tăng ca trong điều phối liên kho cuốn chiếu

Lượt lập lịch mới cho xe khởi hành từ 06:00 theo thời gian sẵn sàng và giờ yêu cầu. Giờ làm gồm lái xe và thao tác nhận/giao hàng. Thời gian thao tác không được tính là nghỉ. Mức làm việc thường trong mô phỏng là 10 giờ/ngày. Giới hạn lái xe, nghỉ đêm 22:00–06:00 và giờ kho vẫn áp dụng khi tăng ca.

Khi lập kế hoạch liên kho cho giờ khởi hành tương lai, xe đang ở kho và có chuyến đã phát hành nhưng chưa xuất phát vẫn được xét nếu chuyến đó dự kiến kết thúc tại đúng kho xuất phát của chuyến mới trước ít nhất 8 giờ. Xe về lúc 22:00 có thể được xét từ 06:00 hôm sau. Khi áp dụng và phát hành, hệ thống kiểm tra lại lịch xe. Giới hạn lái, nghỉ và lịch tài xế được xét riêng.

Với chuyến đang chạy chưa quá giờ về dự kiến, màn hình và bộ tối ưu xét xe và tài xế theo lịch kết thúc. Bản triển khai dùng khoảng cách tối thiểu 8 giờ cho cả hai. Xe cần có một chuyến duy nhất đang chạy với điểm cuối là kho hoạt động của chi nhánh quản lý xe. Tài xế cần có ca phù hợp với điểm sẵn sàng trùng điểm cuối chuyến. Ví dụ, chuyến dự kiến về lúc 16:45 ngày 23/12 cho phép xét phương án khởi hành lúc 06:00 ngày 24/12. Kho về dự kiến được ghi là `PLANNED_RETURN` trong dữ liệu phương án. Vị trí và trạng thái thực tế vẫn giữ nguyên. Muốn áp dụng phương án dùng các nguồn lực này, chuyến cũ phải hoàn tất và hệ thống phải xác nhận lại nguồn lực tại kho.

Sau khi phân công, thử các mức tăng ca tối đa từ 15 đến 120 phút, cách nhau 15 phút cho từng ngày trên cùng tuyến. Giữ phương án khi ít nhất một đơn giao sớm hơn, không đơn nào giao muộn hơn, phần giảm phạt và phụ cấp qua đêm lớn hơn tiền tăng ca và tổng chi phí giảm. Giữ phần đã khóa, bố trí hàng, tài xế và các chuyến có bàn giao qua kho. Tiền tăng ca theo thời gian thực làm vượt 10 giờ, tính bằng 1,5 lần lương tháng chia số phút công tháng nhân số phút vượt, làm tròn đến đồng. Đây là chi phí dự toán của demo. Trong kết quả đội xe, tiền công chuyến đã bao gồm tiền tăng ca. Bảng chi tiết demo tách khoản này thành dòng riêng.

### Làm rõ nghỉ đêm bắt buộc ngày 19/12/2026

Khung 22:00–06:00 là thời gian ngủ bắt buộc theo cấu hình demo, áp dụng cả lái xe và thao tác lấy/giao hàng. Không bắt đầu thao tác trong khung này hoặc cho thao tác kéo dài qua 22:00. Ví dụ lấy hàng 05:00–05:19 phải chuyển sang sớm nhất 06:00–06:19 nếu còn thỏa giờ kho, hạn và ca tài nguyên. Sau khi dời giờ vẫn kiểm tra lại các cửa sổ liên quan.

Trên lịch tài xế, chỉ phần trùng 22:00–06:00 của khoảng chờ hoặc nghỉ dài trong chuyến được tính là nghỉ đêm. Phần còn lại là giờ rảnh để tài xế tự sử dụng hoặc dự phòng cho tình huống phát sinh. Ví dụ, nếu tài xế dừng từ 16:15 đến 06:00 hôm sau thì có 5 giờ 45 phút rảnh và 8 giờ ngủ. Nghỉ bắt buộc giữa chặng vẫn tính riêng. Giờ rảnh không tự tăng hạn mức lái hoặc làm việc. Không dịch giấc ngủ sang 21:15–05:15 để giao lúc 05:15. Khi tính ngày tiếp theo từ lịch cũ, hệ thống giữ các thao tác đã chạy, điểm xe đang đi tới và vị trí kiện đang chở. Nếu một thao tác tương lai rơi vào giờ ngủ, hệ thống tính lại giờ từ điểm đó và dùng lịch đã chỉnh làm đầu vào cho ALNS. Ảnh chụp gốc được giữ nguyên. Nếu phần đã chạy hoặc bàn giao trung chuyển đã chốt vi phạm khung ngủ, hoặc không còn cửa sổ hợp lệ sau khi dời giờ, lượt tính báo lỗi cụ thể.

### Đơn phát sinh khi tiếp tục một đợt điều phối liên kho

Mốc nhận đơn là thời điểm tạo lượt tối ưu ngày 1 (`OptimizationJob.createdAt`). Khi mở ngày 2, bấm **Cập nhật đơn mới** hoặc bắt đầu tính ngày 2, hệ thống đọc các đơn tạo sau mốc này trong phạm vi đã cấp quyền. Chỉ lấy đơn liên kho đủ điều kiện điều phối, loại các mã định danh đã có trong dữ liệu ngày 1 và tính lại ma trận đường bộ. Đơn mới vào danh sách chờ cùng đơn cũ, vẫn chịu giới hạn chọn đơn và kiểm tra lịch, tải, xếp dỡ. Không thay đổi chuyến đã khóa. Lượt đang chạy dùng dữ liệu tại thời điểm bắt đầu. Bộ demo từ file vẫn dùng đơn mô phỏng.

### Chọn đơn theo cặp xe và tài xế, cập nhật 21/12/2026

Khi tự hội tụ và không đặt thời gian tìm kiếm cố định, demo cuốn chiếu dùng cùng cách chọn đơn với `selectByCrewWork` của điều phối tự động. Quy tắc này thay các hệ số ×4 và ×3 trong những ghi chú cũ bên dưới. Mỗi cặp xe và tài xế có quỹ thời gian riêng. Quỹ chọn đơn gần bằng thời gian còn lại trong ca. Một tuyến dài vượt thời lượng ca có thể khởi hành nếu tài xế được phép qua đêm và còn đủ thời gian đến kho lấy hàng và phục vụ. Lịch thực tế vẫn phải qua kiểm tra giờ lái và nghỉ.

Xét đơn bắt buộc, đơn khẩn rồi đến nhóm chờ lâu. Trong cùng nhóm hai giờ, ưu tiên đơn cần tách do khối lượng hoặc thể tích. Ước tính giờ chạy và bốc dỡ, ghép đơn cùng cặp kho nếu còn tải và thể tích, xét chiều về nếu đi vòng thêm tối đa 75 phút. Đơn chưa chọn tiếp tục chờ. Từ ngày 2, các phương án dùng chung tập chờ đã chọn. Nếu chỉ có chuyến đang chạy, bộ chèn đơn kiểm tra phần lịch còn điều chỉnh được. Chế độ đặt thời gian cố định giữ cách chọn theo giới hạn tìm kiếm. Nút **Tối ưu tất cả** vẫn xét toàn bộ.

### Chuyến về kho và khởi hành lại trong demo cuốn chiếu

Sau bước trung chuyển, hệ thống thử kết thúc chuyến khi xe đã dỡ hết hàng. Hệ thống tính cả đường về kho xuất phát và đường từ kho đến điểm lấy tiếp theo. Cùng xe và tài xế phải có ca hôm sau, nghỉ đủ và còn giờ lái trong tuần. Giữ nguyên thứ tự thao tác và vị trí kiện. Bỏ qua chuyến đã khởi hành, chuyến có bàn giao hub và đơn dùng nhiều chuyến.

Chỉ nhận phương án giảm số đêm có phụ cấp và giảm chi phí kể cả khi loại phần phân bổ lương tháng. Khi chi phí biến đổi bằng nhau, ưu tiên về trước 19 giờ. Giờ này là mốc ưu tiên, không thay thế quy định nghỉ. Vẫn giữ một lần khởi hành mỗi ca. Khi tối ưu ngày sau, các đơn của chuyến chưa khởi hành phải được giữ trong tập bắt buộc.

### Demo lịch tài xế từ ngày 2, cập nhật 19/12/2026

Từ ngày 2, chọn ứng viên một lần trước khi ghép chuyến. Trần bằng ba lần năng lực ước tính của ngày, bao gồm các đơn cũ phải bảo toàn trong đợt. Khi có đơn cũ mở lại, dùng số đơn bắt buộc làm ước tính theo quy tắc ngày 17/12. Ví dụ với 73 đơn mở lại và 258 đơn chờ, xét 219 đơn gồm 73 đơn cũ và 146 đơn chờ. 112 đơn còn lại tiếp tục chờ. Bước chèn cuối không lấy thêm đơn ngoài tập đã chọn.

Trước khi dựng nghiệm cho các chuyến mới, thử chèn đơn vào phần lịch sau điểm khóa của chuyến đang chạy. Giữ nguyên hàng trên xe và kiểm tra lại tải, xếp dỡ, giờ lái, nghỉ và trùng lịch. Đơn quá tải một xe hoặc có nhiều kiện chiếm diện tích lớn có thể tách theo kiện. Chỉ giữ phương án tách nếu xếp được tất cả các phần. Nếu thất bại, trả nguyên đơn về danh sách chờ.

Hai phương án mở lại đơn cũ và giữ lịch cũ tạo lịch ban đầu. Sau khi ghép chuyến, ALNS xét chung phần lịch còn sửa được của các chuyến đang chạy, chuyến mới và các cặp xe – tài xế còn đủ điều kiện. Bước này có ngân sách riêng và dừng khi người dùng yêu cầu lấy kết quả. Giữ nguyên các đơn đã tách trên nhiều xe và các điểm trung chuyển khi đổi phân công.

ALNS thử gỡ đơn ngẫu nhiên, theo chuyến, cùng kho nhận hoặc theo quãng đường vòng rồi chèn lại. Phương án phải bảo toàn đơn đã xếp, đủ kiện và hợp lệ về lịch, tải, xếp dỡ. Ưu tiên số đơn phục vụ, sau đó xét chi phí có tính trễ. Không bắt buộc đổi tài xế nếu không tìm được phương án tốt hơn.

### Demo lịch tài xế ngày 17/12/2026

Trong demo cuốn chiếu, ngày 1 chọn tối đa 4 lần năng lực ước tính. Từ ngày 2 dùng hệ số 3 cho cả hai chế độ chạy, thay cho hệ số ở bảng bên dưới. Khi có đơn cũ bắt buộc xếp lại, tính cả các đơn này trong trần. Với 88 đơn cũ, xét thêm tối đa 176 đơn chờ. Vẫn áp dụng trần kiện và tài nguyên hiện có.

Khi có đơn bắt buộc, mỗi tiến trình Savings dựng một phương án, ghép chuỗi đơn bắt buộc trước rồi chèn đơn chờ. ALNS nhận toàn bộ tập ứng viên. Phương án giữ lịch cũ dùng cùng danh sách đơn chờ để đối chiếu.

Từ ngày 2, ở chế độ tự hội tụ, nếu có hai cách lập lịch thì lượt thử mở lại các đơn chưa lấy chạy trước với ngân sách giới hạn. Đồng hồ hội tụ hiển thị trong lượt tối ưu chính và lấy thời gian từ bộ giải. Khi bộ giải chốt dừng, tác vụ chuyển sang kiểm chứng, so các phương án đã tìm được theo số đơn chờ được xếp rồi đến chi phí toàn tuyến và lưu đề xuất.

Đồng hồ ngày 2 tính từ lần cải thiện phương án tốt nhất gần nhất. ALNS chính chạy đến khi đủ thời gian chờ cải thiện, hết ngân sách tìm kiếm, không còn đơn đủ điều kiện để thử hoặc người dùng yêu cầu dừng. Bộ giải báo lý do và số giây thực tế khi chuyển sang kiểm chứng.

ALNS trên tập lớn dùng trực tiếp nghiệm cuốn chiếu đã kiểm chứng kể cả khi còn đơn chờ. Các lượt gỡ và chèn có giới hạn thời gian riêng để tránh dùng hết khoảng chờ hội tụ cho một lần dựng hoặc chèn lại.

Khi chỉ còn một đơn chưa xếp và không có nhóm tách, ALNS thử chèn trên từng xe trong thời gian còn lại. Lượt sửa tăng số đơn được ưu tiên và lượt làm giảm số đơn bị loại. Nghiệm thiếu đơn vẫn là kết quả một phần. Giao diện giữ bước chuẩn bị trong lúc thử phương án và dựng lịch bằng Savings. Khi ALNS có phương án và ngưỡng dừng, bước 2 hiện số liệu cùng đồng hồ đếm giữa các bản tin. Máy chủ xác nhận thời điểm dừng.

### Tối ưu tất cả trên trang tối ưu và demo ngày 17/12/2026

Tính cả chặng về kho xuất phát trong 48 giờ lái mỗi tuần của từng tài xế. Nếu không đủ giờ đi và về thì dùng tài xế khác còn giờ hoặc xếp vào ca hợp lệ từ thứ Hai kế tiếp. Giữ giới hạn ngày, nghỉ và ca thực tế. Chế độ theo đợt giữ quy tắc riêng.

### Điều chỉnh theo quy mô ngày 16/12/2026

Áp dụng cho đợt cuốn chiếu tự hội tụ khi không đặt ngân sách tìm kiếm cố định. Bảng này cập nhật các mốc chung ở những mục bên dưới. Đếm đơn gốc và kiện của tập chờ trước khi cắt ứng viên, dùng số cặp xe–tài xế tương thích ghép được trong ca.

| Tập chờ | Cặp ghép được | Hệ số ứng viên | Chờ ALNS |
|---|---:|---:|---:|
| Tối đa 30 đơn và 151 kiện | 3 | 3× | 40 giây |
| Tối đa 30 đơn và 151 kiện | 4 | 4× | 20 giây |
| Các trường hợp còn lại | Bất kỳ | 4× | 80 giây |

Chọn một lần cho từng đợt. Khi khôi phục job dùng danh sách ứng viên và ngưỡng ALNS đã lưu. Snapshot cũ thiếu ngưỡng ALNS dùng mức 80 giây. Đồng hồ bắt đầu khi ALNS vào pha tìm kiếm và đặt lại khi có cải thiện đáng kể. Giảm số chuyến riêng lẻ không đặt lại đồng hồ. Bước ghép và kiểm chứng có thể tiếp tục sau khi hết thời gian chờ. Chế độ ngân sách cố định giữ 3× và trần do người dùng đặt.

Giới hạn 151 kiện lấy theo mẫu lớn hơn trong [đối chiếu 30 đơn](DOI_CHIEU_NGUONG_CUON_CHIEU_30.md). Việc áp dụng cho các tập nhỏ hơn là ngoại suy. [Đối chiếu 504 đơn](DOI_CHIEU_NGUONG_CUON_CHIEU_504.md) dùng mức chung.

### Mở rộng tập ứng viên cuốn chiếu ngày 16/12/2026

- Với chế độ hội tụ không đặt ngân sách tìm kiếm cố định, dùng một lần chọn với hệ số 4 lần năng lực ước tính thay cho 3 lần. Áp dụng ở điều phối tự động và lượt mô phỏng cuốn chiếu. Mức ước tính 62 đơn cho phép xét 248 đơn thay vì 186 trước khi áp dụng các giới hạn khác.
- Khi đặt thời gian cố định vẫn dùng hệ số 3. Đơn bắt buộc vẫn được ưu tiên. Giữ giới hạn số đơn, số kiện, số điểm ma trận, lịch xe và kiểm tra xếp dỡ. Chọn lại theo cụm kho có thể đổi thành phần tập ứng viên. Lượt đã lưu giữ nguyên dữ liệu.
- Các số đo ngày 16/12 dùng cấu hình lịch sử 60 giây cho pha khởi tạo và 80 giây cho ALNS.

### Ưu tiên giao ngày đầu và chi phí cuốn chiếu ngày 16/12/2026

- Mục tiêu ngày đầu là tổng thời gian làm việc của cả đội trong ngày khởi hành theo giờ địa phương. Cộng thời gian lái và bốc dỡ nằm trong ngày, cắt tại 00 giờ kể cả chuyến qua đêm. Không cộng chờ kho hoặc thời gian nghỉ. Khi bằng giờ, ưu tiên nhiều tài xế có làm việc hơn, sau đó ưu tiên chi phí thấp hơn. Số đơn giao xong chỉ để theo dõi. Tính một lần theo đơn gốc khi giao xong phần hàng cuối cho khách, bỏ qua dỡ trung chuyển.
- Ở chế độ kinh tế trả một phương án, lấy phương án hợp lệ có ít đơn chưa xếp nhất, rồi rẻ nhất làm mốc. Bộ giải thử tách việc sang xe rảnh cả khi tìm kiếm và sau khi ghép tuyến. Chuyến được phép giao vào ngày sau. Khi chi thêm, phải giữ cùng tập đơn, tăng giờ làm ngày đầu hoặc giữ nguyên giờ với nhiều tài xế hơn, không kéo dài kỳ và giải phóng thêm thời gian xe–tài xế tính ròng trong các ngày tương lai chung của hai lịch. Số cặp rảnh đầu ngày 2 có thể giữ nguyên. Thiếu lịch chi tiết thì không xét chi thêm.
- Tính lại số cặp ghép được khi xe về hoặc tài xế nghỉ đủ. Trần chi thêm bằng tiền lương theo phần ca rảnh tăng ròng, trừ thời gian bị chiếm thêm và loại ngày đã tiết kiệm lương khi rút ngắn kỳ. Ví dụ ca 8 giờ giá 480.000 đồng, nếu xe và tài xế cùng sẵn sàng từ 11 giờ thay vì 15 giờ thì 4 giờ tăng thêm cho phép chi tối đa 240.000 đồng khi các thời điểm khác không đổi. Chỉ tính phần trong ca. Ghép theo lịch, bằng lái, phạm vi đội, thời gian nghỉ và giờ lái tuần. Thiếu dữ liệu ca thì không chi thêm. Đây là ước tính năng lực, đơn mới vẫn phải kiểm tra đường đi, lịch và xếp dỡ.
- Lương cứng dùng lịch toàn đội từng ngày của kỳ, kể cả tài xế không được phân chuyến. Lương đã phân bổ trong chuyến được đối trừ để tránh cộng hai lần. Giá trị ca rảnh chỉ giới hạn chi thêm, không trừ vào tổng tiền. Hiển thị riêng chi phí toàn đội, số đơn dự kiến trễ, mức quy đổi và tổng điểm xếp hạng.
- Mốc chờ cải thiện không đặt lại chỉ vì thay đổi số chuyến hoặc số ca rảnh. Lượt cũ giữ nguyên dữ liệu đã lưu.

### Quy tắc lịch tài xế cập nhật ngày 16/12/2026

- Giữ nguyên cách tính lương tài xế vào Chủ nhật, hệ số ngày là 1,0.
- Tối đa 48 giờ lái mỗi tuần từ 00:00 thứ Hai đến trước 00:00 thứ Hai kế tiếp theo giờ địa phương. Mốc này thay quy tắc 7 ngày trượt ngày 15/12. Giữ nguyên giới hạn lái liên tục, lái trong ngày và các yêu cầu nghỉ.
- Cộng theo tài xế thực trên mọi chuyến. Khi lái xuyên mốc thứ Hai, tách thời gian lái ở đúng mốc. Ví dụ lái từ 23:00 Chủ nhật đến 02:00 thứ Hai tính 1 giờ vào tuần cũ và 2 giờ vào tuần mới. Chỉ các đoạn lái mới tính vào tổng này khi lịch có đủ chi tiết.
- Hai tuần trọn vẹn có tối đa 96 giờ lái. Không dùng giờ dư tuần này để vượt 48 giờ tuần sau. Khi lập kế hoạch giữa tuần phải tính cả lịch đã có từ thứ Hai.
- Backend truyền `week_start_sec` là số giây từ gốc thời gian kế hoạch tới 00:00 thứ Hai đầu tuần chứa gốc. Nếu gốc nằm giữa tuần thì giá trị âm. Bộ giải có thể suy ra mốc từ các ca liên tiếp có `calendar_week_index` đổi tuần trong dữ liệu cũ. Nếu dữ liệu cũ thiếu cả hai thông tin thì ngày 0 được coi là thứ Hai.

## Quy tắc điều phối cuốn chiếu đã chốt ngày 05/12/2026

**Cập nhật 20/12/2026 — Chọn ứng viên theo từng kíp xe.** Khi chạy hội tụ tự động có ma trận thời gian đường bộ, giờ kết ca và mốc điều phối tiếp theo, bộ chọn dùng quỹ giờ của từng cặp xe và tài xế tương thích. Mỗi đơn gốc được xét cùng tất cả các phần. Ưu tiên đơn bắt buộc, đơn khẩn rồi nhóm tuổi đơn. Trong cùng nhóm tuổi, xét đơn vượt tải hoặc vượt thể tích xe lớn nhất trước. Giới hạn số kiện và điểm ma trận vẫn áp dụng.

Đơn cùng cặp kho có thể dùng chung chặng khi ước tính còn tải và thể tích. Đơn xuất phát từ kho vừa giao có thể tận dụng chiều về nếu thời gian đi vòng nằm trong bán kính thời gian gom kho. Từng đơn vẫn tiêu tốn thời gian phục vụ. Kíp được phép qua đêm có thể bắt đầu chuyến dài khi còn đủ giờ đến kho lấy và phục vụ. Các ước tính này chỉ chọn đầu vào. Optimizer tiếp tục kiểm tra lịch, nghỉ, xếp dỡ 3D, tách kiện và chi phí. Số ứng viên khác số đơn dự kiến giao xong trong ngày.

Chế độ có ngân sách thời gian cố định, cấu hình hệ số tường minh hoặc thiếu dữ liệu ma trận hay mốc ca vẫn dùng cách ước tính theo tổng công việc của đội xe.

**20/12/2026 — Đơn quá thể tích ở vòng ALNS đầu.** Savings được phép trả phương án thiếu đơn. Khi chuyển sang ALNS, tổng số đơn vẫn gồm các đơn chờ tách. Với ca 112 đơn, lần sửa đầu phải xếp đủ 112 đơn gốc. Nếu có đơn vượt thể tích thùng lớn nhất, các lượt tìm kiếm thử chia theo kiện với số phần khác nhau, ưu tiên chèn vào chặng xe trống rồi xét chặng còn đủ chỗ. Khi cần gỡ đơn lân cận để chèn lại, ngưỡng ba đơn còn thiếu tính theo đơn gốc.

Khi xếp đủ, lưu phương án đã kiểm chứng trước khi thử chia lại. Ở lượt cải thiện tiếp theo, có thể gỡ toàn bộ phần của một đơn lớn và thử đổi số phần, tỷ lệ chia hoặc chuyến nhận kiện. Chỉ thay phương án tốt nhất khi vẫn đủ 100% đơn và kiện, lịch và xếp dỡ hợp lệ, thứ hạng tốt hơn. Nếu lượt thử thiếu kiện hoặc hết thời gian, giữ phương án đủ đơn trước đó. Nếu chưa từng tìm được nghiệm đủ khi hết ngân sách, báo số đơn thực tế và các đơn còn thiếu.

Với lịch đang chạy, vòng đầu xét toàn bộ đơn còn thiếu. Số phần tối thiểu được ước tính theo cả khối lượng và thể tích của từng xe tương thích. Chỉ ghi nhận đơn khi xếp đủ kiện và thỏa kiểm tra 3D, lịch và các điểm khóa. Nếu chưa tìm được nghiệm đủ trong ngân sách, giữ số đơn thực tế đã kiểm chứng và tiếp tục tìm khi còn thời gian.

**20/12/2026 — Ước tính tải và tách đơn trước ALNS.** Khi chọn đơn, lấy số lượt tối thiểu lớn hơn giữa nhu cầu theo khối lượng và theo thể tích lòng thùng, làm tròn lên cho từng xe. Nếu thiếu kích thước, chỉ dùng phần dữ liệu đã biết để ước tính. Số ứng viên thay đổi theo ca, tài xế, xe và khối lượng công việc. Việc xếp được hàng vẫn cần kiểm tra 3D và lịch thực tế.

Với đơn quá tải, một số lượt tìm kiếm thử xếp đơn cồng kềnh trước. Khi chèn vào tuyến Savings, giữ lại 30% thời gian xử lý tách đơn, tối đa 4 giây, để thử chia các đơn quá tải còn thiếu thành các phần cho ALNS sắp xếp. Chỉ tính đơn gốc đã xếp khi đủ các phần. Các đơn ngoài nhóm ứng viên vẫn chờ đợt sau.

Khi dừng tìm kiếm và lấy phương án ngày 2, nếu có chuyến mới và chuyến đang chạy, hệ thống vẫn thử ghép vào phần lịch sau điểm khóa trong ngân sách đã dành cho bước này. Lịch có thể giữ nguyên nếu không có cách ghép hợp lệ tốt hơn. Nút hủy vẫn hủy toàn bộ lượt tính.

**18/12/2026 — Tải lại Demo tối ưu ngày 2.** Sau F5, khi mở lại demo từ Điều phối tự động, hệ thống giữ phương án ngày 1 và tạo mã phiên mới. Bấm Tối ưu ngày 2 sẽ tính lại kể cả khi cấu hình không đổi. Gửi lại yêu cầu trong cùng phiên vẫn dùng chung kết quả. Việc đổi phiên vô hiệu hóa cache đối với trang mới, giữ nguyên dữ liệu của tab khác và lịch đã áp dụng.

**Cập nhật 16/12/2026 — điều phối cuốn chiếu.** Ưu tiên số đơn được phục vụ. Khi bằng nhau, xếp hạng theo chi phí trực tiếp, lương cứng theo lịch đã đối trừ phần lương phân bổ và phạt trễ áp dụng. Mốc miễn phạt bằng giờ đặt gốc cộng số ngày đi đường (km trực tiếp lấy–giao chia cho km trung bình mỗi ngày, tính cả phần lẻ) và số ngày miễn phạt của chi nhánh. Mỗi đơn gốc dùng giờ đến điểm giao cuối cùng. Nếu chưa cấu hình phạt tài chính, điểm xếp hạng cộng mức quy đổi theo phần ngày trễ. Nếu đã tính phạt tài chính trong chuyến, không cộng trùng mức quy đổi. Không cộng ước tính trễ của đơn chưa xếp. Đồng hồ hội tụ đặt lại khi nghiệm đã kiểm chứng phục vụ thêm đơn hoặc giảm điểm đủ ngưỡng. Quy tắc này thay quy tắc chỉ hiển thị phạt quy đổi để tham khảo.

**Cập nhật 15/12/2026.** Điều phối tự động trả một phương án đã kiểm chứng theo mục tiêu chi phí. Với tối ưu theo đợt, ưu tiên phục vụ nhiều đơn nhất trước khi so chi phí. Cài đặt bỏ lựa chọn Tiết kiệm và Cân bằng giờ lái. Đối chuẩn chạy từng đơn tiếp tục dùng tập đơn đã xếp của phương án.

**Cập nhật 17/12/2026.** Chế độ hội tụ của điều phối tự động chạy một đợt Savings để dựng phương án ban đầu. Khi có phương án đã kiểm chứng và tiến trình rảnh, ALNS nhận phương án tốt nhất đang có. Nếu cả đợt dựng chưa có phương án đủ điều kiện, ALNS tiếp tục tìm phương án khả thi. Chỉ ALNS dùng ngưỡng chờ cải thiện theo bảng trên. Yêu cầu có ngân sách cố định vẫn dùng trần đã đặt.

Khi bấm **Dừng & lấy phương án tốt nhất** hoặc hết ngưỡng chờ cải thiện của đợt xuất, ALNS dừng tìm kiếm và đóng băng đồng hồ. Trong ngân sách còn lại, CP-SAT thử ghép tuyến từ các seed, kể cả phương án đã kiểm chứng lưu trong checkpoint. Hungarian phân công tài xế trên các tuyến được chọn. Nếu phương án đang giữ còn đơn chờ, bước ghép bảo toàn tập đơn đã xếp. Chỉ chọn phương án hợp lệ và có thứ hạng tốt hơn phương án đang giữ.

Áp dụng làm yêu cầu nghiệp vụ cho demo lịch tài xế và luồng điều phối cuốn chiếu. Đối chiếu phần triển khai hiện tại ở mục 4.

1. **Giới hạn ứng viên co giãn theo quy mô đội xe, gom cụm hành lang và phân mảnh giải song song (cập nhật ngày 08/12/2026).** Ước lượng năng lực từ xe và tài xế thực sự khả dụng, thời gian di chuyển, xếp dỡ, nghỉ và các cam kết đang giữ tài nguyên. Lấy tập ứng viên rộng hơn năng lực ước tính (`2×–3×`), đồng thời co giãn trần đơn/kiện/tọa độ theo hệ số quy mô đội xe `shard_scale = max(1, matched_crews / 50)` (với mỗi khẩu phần cơ sở 50 cặp xe–tài xế tương ứng tối đa `500` đơn ứng viên và ngân sách kiểm định 3D `search_sec × 17` trong khoảng `600..4.000` kiện/khẩu phần; đội xe 500 cặp xe–tài xế tự mở rộng tuyến tính lên tới `5.000` đơn ứng viên và `10×` ngân sách kiện thay vì bị kẹp cứng ở 500 đơn). Khi toàn bộ đơn chờ nằm trong ngưỡng đơn/kiện hoặc thuộc cùng một cụm kho, chọn liên tiếp theo thời điểm khách đặt gốc (`orderedAt ASC, id ASC`). Khi đơn chờ trải trên nhiều cụm kho và vượt ngưỡng đơn/kiện, gom các kho gần nhau (`<= 75 phút` đường bộ hoặc `<= 45 km`) thành Cụm Đầu Mối: luôn nhận trước đơn bắt buộc/đơn sắp chạm phạt trễ SLA, mở **nguyên khối từng Cụm Đầu Mối** theo tuổi đơn sớm nhất và đội xe tại chỗ (tránh xé lẻ 15–20% đơn rớt lại ở mọi kho), kéo thêm **đơn khứ hồi chiều về (`closed-loop backhaul`)** quay lại các cụm đã mở, và ưu tiên đơn nhiều kiện/nặng trước khi lấp phần dư để dành các đơn nhỏ 1–4 kiện cho bước chèn vào chuyến đang chạy ở đợt sau. Khi quy mô đội xe và tập ứng viên vượt khẩu phần một hạt nhân solver, bộ giải tự động phân rã thành các phân mảnh hành lang độc lập (giữ nguyên nhóm đơn chia kiện, cặp hành lang đi–về và toàn bộ khung ngày của từng xe/tài xế vật lý), giải song song và chạy thêm một lượt gom vét (`spillover pass`) trên xe/tài xế còn rảnh trước khi hợp nhất nghiệm. Khi so phương án, tính độ trễ của đơn được xếp và đơn phải chờ theo chính sách hiệu lực, dựa trên ngày đặt gốc.
2. **Giữ tồn qua từng ngày.** Ví dụ có 1.000 đơn chờ và năng lực ước tính 100 đơn, đưa khoảng 200 đơn vào đợt ngày 1. Solver xếp được 96 đơn thì còn 904 đơn chờ, gồm 104 ứng viên chưa xếp và 800 đơn ngoài tập ứng viên. Ngày 2 có thêm 6 đơn thì gộp thành 910 đơn chờ, sắp lại cùng một danh sách, tính lại năng lực và chọn tập ứng viên mới. Đơn đã có lịch, kể cả chuyến giao nhiều ngày, đi theo phần lịch được bảo toàn hoặc được đưa vào tối ưu lại theo quy tắc ở dưới. Các ngày dùng cùng cấu hình tối ưu trong Cài đặt.
3. **Khóa phần đã thực hiện và điểm kế tiếp đang cam kết.** Với tuyến `A → B → C → D` đang đi tới `B`, giữ `A` đã thực hiện và khóa `B`. Sau `B`, có thể dời hoặc đổi thứ tự các điểm còn sửa được. Đơn chưa lấy có thể chuyển sang xe khác nếu giữ được thứ tự lấy trước giao và đủ điều kiện xe, tài xế, tải, xếp dỡ, khung giờ và cam kết. Hàng đã lên xe giữ xe chở và vị trí xếp thực tế khi tính lại.
4. **So các vị trí chèn trong phần tuyến còn sửa được.** Nếu `E` là điểm lấy và `R` là điểm giao của đơn mới, có thể xét `A → B → E → R → C → D`, `A → B → C → D → E → R` hoặc một chuyến riêng. Dùng cùng mục tiêu tối ưu để chọn trong các phương án khả thi, gồm chi phí vận hành và độ trễ. Trên bảng so sánh, chỉ đánh dấu đổi lịch khi thứ tự, giờ hoặc phân công của điểm hay đơn đã có lịch bị ảnh hưởng. Chuyến mới chạy riêng hoặc nối đuôi giữ nguyên toàn bộ lịch cũ hiển thị một dòng.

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
- Đợt tiếp theo xét đơn mới, đơn chờ từ trước, công việc nháp và phần tương lai còn được sửa của chuyến đang chạy. Phần đã thực hiện, hàng đã lấy và các điểm đã khóa là đầu vào cố định. Khi có đơn gấp hoặc xe hỏng giữa ca, điều phối viên có thể yêu cầu tính lại phần tương lai bị ảnh hưởng. Đơn mới thông thường được gom cho lần xét kế tiếp.
- Lưu mốc chụp, phiên bản policy, tập ứng viên, tập đơn được lập lịch, lý do hoãn và phiên bản tài nguyên theo job. Hai job có thể cùng đề xuất một đơn. Khi áp dụng phải kiểm tra lại phiên bản, số kiện và lịch xe/tài xế trong transaction hiện hành. Chỉ xem xét một đơn trong đợt chưa làm thay đổi trạng thái nghiệp vụ hoặc giữ chỗ xe.

## 4. Dùng chế độ thử và nghiệm thu

Trong **Điều phối tự động**, chọn phạm vi và ngày giờ bắt đầu, rồi bấm **Tối ưu theo đợt** để chạy cuốn chiếu chuyển kho. Hai đầu đơn phải khớp kho trung tâm đang hoạt động. Chuyến lấy hàng trong ca đầu tiên và có thể kéo sang ngày sau khi ca lái và lịch xe cho phép. Nút **Tối ưu tất cả** xét toàn bộ đơn đủ điều kiện trong phạm vi đã chọn.

Bảng so sánh trả tối đa ba phương án có tuyến khác nhau và đã qua kiểm tra. Mỗi phương án có danh sách đơn đã xếp và đơn chờ riêng. Nút áp dụng bị khóa trong lúc tải chi tiết phương án mới. Khi áp dụng, hệ thống chỉ phân công các đơn đã xếp đủ kiện, đồng thời lưu số phương án đã áp dụng trong cùng giao dịch. Khi mở lại lượt tối ưu, Web hiển thị đúng phương án đã lưu.

### Tái tối ưu phần lịch chưa phát hành

Cả **Tối ưu theo đợt** và **Tối ưu tất cả** ghép đơn chờ với đơn đã phân cho các chuyến chưa phát hành đủ điều kiện. Chế độ theo đợt chỉ xét các chuyến chuyển kho khởi hành trong ca được chọn. Phương án phải xếp đủ kiện của mọi đơn thuộc chuyến thay thế, kể cả khi các đơn khác được để sang đợt sau. Xe và tài xế gắn với chuyến đã phát hành hoặc đang chạy tiếp tục được dành cho chuyến hiện tại. Đơn có cam kết hẹn giao đang hiệu lực và chuyến có bàn giao trung chuyển tiếp tục theo lịch hiện hành.

Khi duyệt, backend khóa tài nguyên, kiểm tra lại phiên bản, rồi ghi chuyến mới và giải phóng lịch giữ chỗ cũ trong cùng giao dịch. Chuyến cũ còn trong lịch sử với trạng thái đã hủy.

### Tái tối ưu sau điểm đang phục vụ (BR20)

Tài xế chính bấm **Đi đến điểm này** để khóa điểm lấy hoặc giao kế tiếp. Cả hai chế độ tối ưu có thể đề xuất hoán đổi các điểm giao sau điểm khóa dựa trên các kiện còn trên cùng xe. Bộ giải giữ nguyên tọa độ của kiện theo Load Plan, kiểm tra lối dỡ và kiện đang đỡ hàng tầng trên, giữ khung phục vụ và điểm cuối, đồng thời chỉ chấp nhận phương án giảm quãng đường.

Khi điều phối duyệt, đề xuất chờ tài xế xác nhận xong điểm đã khóa. Backend đối chiếu phiên bản, thời gian, hàng còn trên xe và các giới hạn giờ cấm tải trước khi ghi phiên bản tuyến và Load Plan mới. Nếu hàng hoặc lịch khác dự kiến thì chuyến tiếp tục theo phương án đã phát hành.

Phạm vi hiện hỗ trợ cụm điểm giao ngay sau điểm khóa, tới trước điểm lấy kế tiếp nếu có. Kiện giao sau cụm này vẫn chiếm chỗ và có thể chắn lối dỡ. Cuối cụm, hàng trên xe phải khớp với Load Plan cũ để chuyến tiếp tục lấy hàng theo lịch. Việc chèn đơn mới hoặc tái phân bổ các điểm lấy của chuyến đang chạy còn cần kết hợp kiểm tra giờ lái/nghỉ thực tế, chỗ xếp và giữ chỗ cho đơn ngay trong đề xuất.

### Demo lịch tài xế

Khi có kết quả cuốn chiếu, nút **Tối ưu theo đợt** đổi thành **Demo tối ưu ngày 2**. Nút này mở màn demo với lịch ngày 1 lấy từ phương án đang xem. Bấm **Tối ưu ngày 2** trong demo mới chạy bộ giải cho tồn đơn và ca xe, tài xế đã được chụp khi chạy lượt gốc. Chọn một chuyến trong lịch để xem bản đồ và sơ đồ xếp dỡ 3D khi đủ dữ liệu. Áp dụng lịch ngày tiếp theo chỉ cập nhật phiên mô phỏng. Lượt cũ chưa ghi snapshot tiếp nối hoặc phương án có thay đổi đoạn còn lại của chuyến đang chạy cần một lượt tối ưu mới đủ dữ liệu trước khi có thể mô phỏng.

Nút **Demo đơn mới** ở ngày 2 hiển thị 10 đơn phát sinh mẫu. Mỗi đơn có từ 3 đến 7 kiện, gồm thùng đế rộng, kiện dài hẹp và hộp nhỏ nhẹ có thể xếp lên tầng trên khi đủ tải đỉnh và lối thao tác. Bấm **Thêm 10 đơn** để đưa cả lô vào hàng chờ của phiên. Mẫu dùng các điểm nhận và giao từ snapshot với mã đơn, mã kiện riêng. Bộ giải xét đủ 10 ứng viên này cùng các đơn chờ được chọn và phần lịch cũ còn sửa được. Đơn mẫu chưa có tuyến hợp lệ vẫn nằm trong danh sách chờ của đề xuất.

Hệ thống tìm cặp kho có sẵn trong dữ liệu gốc theo thứ tự xe ghé trong phần lịch chưa khóa của ca ngày 2, bỏ qua chuyến có trung chuyển. Ưu tiên hai kho liên tiếp và phân bổ mẫu trên nhiều chuyến. Khi xe quay lại kho đã ghé, hệ thống xét chặng liền kề nếu xe có lấy thêm hàng tại kho vừa rời. Trong các chặng tương đương, ưu tiên chiều về rồi đến chặng chở ít kiện. Nếu thiếu cặp kho thì dùng lại các cặp phù hợp, nếu không tìm thấy cặp nào thì dùng mẫu theo thứ tự đơn gốc. Bộ giải vẫn quyết định xe, tài xế và cách xếp hàng.

Trong **Điều phối tự động**, khi chưa có phương án cuốn chiếu hợp lệ, nút **Xem demo lịch tài xế** cạnh **Tối ưu theo đợt** mở phiên demo dùng dữ liệu mẫu và lưu tiến độ mô phỏng riêng. Bấm **Quay lại điều phối** để trở về phạm vi và phương án đang xem. Chọn **Tối ưu ngày 1** để xếp đơn trong năng lực ca khởi hành đầu tiên. Bộ phát lại 267 đơn và 1.993 kiện dùng `deploy_267_orders.json`; tệp `schedule_demo_267_replay.json.gz` cung cấp ma trận Valhalla và cấu hình xe, tài xế, ca làm của bộ này. Demo ước lượng tập ứng viên từ giờ làm còn lại của các cặp xe–tài xế và thời gian di chuyển, xử lý hàng. Bộ giải trả tối đa ba phương án đã kiểm tra đủ kiện của từng đơn được phân và bố trí xếp dỡ.

Bấm **Áp dụng** để mở lịch ngày 1 và **Chốt kết quả ngày 1** để ghi nhận tiến độ mô phỏng. **Tối ưu ngày** xét tiếp đơn gốc còn chờ, đơn mẫu phát sinh nếu có và các chuyến nháp đủ điều kiện trong ca. Chuyến chuyển tiếp giữ điểm kế tiếp đã khóa và bố trí kiện trên xe. Chỉ phương án chèn vượt kiểm tra lịch và xếp dỡ mới được dùng. Ca có thể khởi hành chuyến giao nhiều ngày. Đơn chưa xếp tiếp tục chờ qua tối đa bảy ngày có đội xe trong tệp. Các lượt lưu cũ vẫn có thể mở theo luồng demo ban đầu.

Demo đưa các đơn chưa lấy ở sau điểm khóa vào đợt tính lại nếu phần tuyến giữ lại vẫn khả thi. Nếu có N đơn cũ bắt buộc xếp lại (gồm đơn trên chuyến dự kiến được mở lại), tập ứng viên mục tiêu gồm N đơn đó và tối đa 3N đơn chờ, tổng cộng 4N. Chỉ chọn đơn đủ điều kiện trong giới hạn đơn và kiện của bộ giải. Khi N bằng 0, dùng ước tính năng lực xe và tài xế như ngày đầu. Lượt đầu tối ưu chung các đơn này với đơn chờ. Khi người dùng dừng, hệ thống chốt phương án hợp lệ tốt nhất đã có và giữ lịch trước làm dự phòng nếu chưa có phương án bảo toàn cam kết. Nếu còn thời gian và chưa yêu cầu dừng, lượt sau đối chiếu phương án giữ các chuyến đang chạy. Khi so phương án tính lại với phương án giữ lịch cũ, demo chọn tập đơn còn chờ và đơn mới một lần rồi dùng cùng danh sách cho cả hai. Các đơn cũ được mở lại là cam kết bổ sung trong phương án tính lại và phải được xếp đủ kiện. Phương án tính lại phải qua kiểm tra cam kết và lịch xe, tài xế trước khi so. Ưu tiên phương án xếp thêm được nhiều đơn chờ hơn. Khi bằng nhau, dùng tổng chi phí đã kiểm chứng. Lượt tính mới từ ngày trước đã chốt tạo đề xuất theo quy tắc này, kể cả khi cùng cấu hình với một lượt cũ.

**Cập nhật 19/12/2026 — dừng lấy phương án toàn lịch.** Các lượt giải đơn mở lại trên xe rảnh và đối chiếu giữ lịch cũ chỉ dựng phương án ban đầu ở Bước 1, chưa bật nút lấy nghiệm của ALNS. Bước 2 chạy ALNS chung trên phần tuyến còn sửa được của xe đang chạy, chuyến mới và tập đơn chờ đã chọn. Phương án ban đầu giữ đủ cam kết cũ; mọi phương án được nhận đều bảo toàn các đơn đã xếp, điểm khóa, hàng đang chở và lịch tài nguyên. Tiến độ đếm các đơn thuộc cùng tập tối ưu (đơn cũ còn sửa được và đơn chờ), chi phí tính trên toàn lịch. Chia đơn lớn và chèn lại các phần hàng thuộc bước repair của chính vòng ALNS: thử trên cả xe đang chạy và chuyến mới, chỉ nhận thay đổi khi đủ kiện và toàn lịch hợp lệ. Thiếu phần hàng nào thì hoàn tác toàn bộ phép thử đó. Sau ALNS chỉ kiểm chứng và chốt phương án; không chạy thêm lượt chèn đơn để bù kết quả. Dừng ở Bước 2 trả phương án tốt nhất đang giữ. Ngân sách tìm kiếm đã cấu hình vẫn giới hạn lượt ALNS chung.

Bước chèn xét các cặp vị trí lấy và giao sau điểm khóa, gồm chèn giữa, lấy và giao cách nhau qua các điểm cũ, và nối cuối. Xe đang chạy tính tiếp từ địa điểm và giờ rời điểm khóa theo lịch mô phỏng, giữ giờ lái/nghỉ tích lũy và tọa độ kiện đang chở. Với xe đã kết thúc ca ở địa điểm khác kho xuất phát, cần có chặng điều chuyển hợp lệ trước khi dùng xe trong ca xuất phát từ kho. Bộ giải đánh giá giờ phục vụ, chi phí vận hành và độ trễ rồi kiểm tra tải và bố trí 3D từng bước. Bộ kiểm tra có thể thử cách xếp khác cho kiện mới nếu cách xếp đầu làm bước sau không khả thi. Bố trí đã lưu được dùng để ưu tiên thứ tự thử xếp trong các phép gỡ–sửa ALNS, tránh dựng lại toàn bộ đuôi tuyến dài từ đầu. Gợi ý không bỏ qua kiểm tra hình học, lối xếp/dỡ, tải đỉnh hoặc trạng thái kiện đang chở; vị trí gợi ý sai không được nhận trực tiếp. Hết thời gian tìm bố trí không chứng minh đuôi tuyến bất khả thi.

Khi một đơn đã có trong chuyến dự kiến xuất phát, demo chỉ chuyển đơn sang chuyến đang chạy nếu chi phí toàn phần giảm và cả hai tuyến sau khi chuyển đều hợp lệ. Demo cũng thử chuyển đơn chưa lấy, có cả điểm lấy và giao sau điểm khóa, sang chuyến đang chạy khác hoặc chuyến khởi hành mới đã có trong phương án. Các bước dùng chung ngân sách ngày, với một phần thời gian dành cho thử chèn. Tìm kiếm thay đổi lần lượt từng đơn và xét các chuyến thực tế đã tạo trong đợt. Luồng điều phối chính vẫn dùng cơ chế tái tối ưu mô tả ở mục BR20.

Chọn một ngày để xem ca và kết quả giao trong ngày, hoặc chọn hai phiên bản trong **So sánh hai ngày**. Bảng tài xế đối chiếu phần tuyến từ ngày của phiên bản sau. Bảng đơn giao hiển thị các thay đổi giữa hai phiên bản, kể cả khi chọn hai ngày cách nhau.

**Lượt demo mới** đưa trang về 267 đơn đang chờ. Kết quả các lượt đã áp dụng được lưu bằng tệp JSON nén riêng theo tài khoản. Sau khi tải lại trang, người dùng có thể chọn **Tiếp tục lượt trước**. Thư mục lưu có thể cấu hình bằng `TMS_SCHEDULE_DEMO_SESSION_DIR`, mặc định là `tms-schedule-demo-v4` trong thư mục tạm của máy chạy optimizer. Lượt tính đang chạy cần bắt đầu lại nếu optimizer khởi động lại. Luồng demo không ghi đơn, kiện hay chuyến vào database vận hành.

Ước lượng năng lực dùng quỹ giờ của các cặp xe–tài xế đã ghép sơ bộ, khoảng cách địa lý, tải và phút xếp dỡ. Ma trận đường bộ mới quyết định lịch khả thi. Ngưỡng cơ sở cho một khẩu phần giải (`<= 50` cặp xe–tài xế) là `500` đơn ứng viên, `4.000` kiện và `512` tọa độ duy nhất, và tự động nhân tuyến tính theo quy mô đội xe thực tế (lên tới `10.000` đơn, `80.000` kiện, `2.500` tọa độ Valhalla) kết hợp giải phân mảnh theo hành lang khi vượt một khẩu phần. Bộ giải ưu tiên phục vụ nhiều đơn hơn, sau đó so điểm vận hành và phạt trễ ước tính của đơn còn chờ. Khoản phạt chờ dựa trên giả định khởi hành đợt kế tiếp cộng thời gian đường trực tiếp. Khi áp dụng, chỉ các đơn đã được xếp đủ kiện được phân công trong giao dịch.

| Bước | Đầu ra | Kiểm chứng |
|---|---|---|
| 1. Chạy đối chứng | Bộ chọn chạy ngầm trên dữ liệu phát lại. So cùng dữ liệu giữa các cỡ tập ứng viên 1×, 1,5× và 2× mức phục vụ ước tính. So với giải toàn bộ trên bộ dữ liệu mà ngân sách cho phép. | Cùng đội xe, ngân sách tính toán và chuỗi đơn đến qua nhiều ngày. Đo thời gian từ lúc tạo job, số điểm/cặp ma trận, số đơn chuyển xong, thời gian từ lúc đặt đến lúc giao kho, thời gian xe chờ kho, tuổi đơn tồn lâu nhất, tiền phạt trễ theo chính sách đang áp dụng, km rỗng và chi phí trên đơn giao. So chi phí ở cùng mức phục vụ. |
| 2. Nối luồng điều phối | Backend lập tập ứng viên trước ma trận. Worker nhận snapshot cố định và trả tập con có lịch khả thi. Web hiển thị tổng chờ, số ứng viên, số đơn được xếp và số đơn ngoài đợt xét. | Kiểm tra thứ tự khi trùng thời điểm đặt, khả năng ghép đơn ở nửa sau và trường hợp đơn cũ cần xe đặc biệt. Đối soát từng đơn và từng kiện ở kỳ thực tế. Kết quả ghi rõ số đơn đã xếp trên tổng số ứng viên. Retry cùng snapshot giữ nguyên tập ứng viên. Backend kiểm tra phạm vi chi nhánh và điều kiện xuất/nhận của kho. Ca thử phải chọn được đơn sẵn sàng dù không có bản ghi lịch hẹn. |
| 3. Thử theo phạm vi nhỏ | Bật theo cấu hình cho một phạm vi điều phối. Điều phối viên xem và áp dụng phương án như hiện tại. | Phát lại tối thiểu ca 1.000 đơn, ít tài xế hơn xe, xe lạnh khan hiếm, đơn xa bị hoãn nhiều kỳ, đơn mới tới giữa lần giải, chuyến qua đêm và hai người đồng thời áp dụng. Kiểm tra đơn đã nhận và lịch đã khóa qua nhiều đợt. |

**Kiểm chứng bản thử:** bộ chọn với 1.000 đơn mô phỏng và năng lực ước tính 100 đơn lấy đúng 200 đơn cũ nhất. Ở lượt phát lại 60 đơn chỉ dùng xe xuất phát ngày đầu, solver xếp 50 đơn, giao đủ 76 kiện của các đơn được xếp và để 10 đơn sang đợt tiếp theo. Kiểm thử PostgreSQL trên cơ sở dữ liệu riêng xác nhận hai lệnh áp dụng đồng thời chỉ phân công một lần và giữ trạng thái đơn chờ.

**Các quyết định cần chốt trước khi bật rộng:** kỳ nhận việc tính theo ca hay theo ngày, thời điểm khóa lịch nháp, ai được yêu cầu tính lại giữa ca, mức dự phòng cho đơn phát sinh, cách cân bằng chi phí trễ với mức phục vụ và mức chờ cần cảnh báo theo loại dịch vụ. Đề xuất bắt đầu bằng chế độ đo đối chứng trên dữ liệu lịch sử để chọn ngưỡng từ số liệu vận hành.
