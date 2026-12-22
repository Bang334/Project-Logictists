> **Chốt 22/12/2026 — Hạn áp dụng phương án điều phối tự động.** Mỗi phương án có chuyến mới hết hạn khi chuyến đầu tiên dự kiến khởi hành. Có thể mở lại phương án đã lưu vào ngày hôm sau. Khi áp dụng, hệ thống vẫn kiểm tra phiên bản dữ liệu, lịch xe, tài xế và thời gian chuẩn bị nếu có. Phương án chỉ điều chỉnh chuyến đang chạy giữ hạn 30 phút.

> **Chốt 22/12/2026 — Kho hoạt động 24/24.** Kho đang hoạt động phục vụ lấy, giao và trung chuyển liên tục, kể cả qua nửa đêm. Lịch mới bỏ giới hạn giờ kho cũ. Vẫn kiểm tra giờ làm, nghỉ bắt buộc của tài xế, thời điểm hàng sẵn sàng và điều kiện tiếp nhận. Đoạn chờ trên lịch có thể phát sinh vì nhiều lý do.

> **Chốt 16/12/2026 — lịch lái theo tuần.** Mỗi tài xế có tối đa 48 giờ lái từ 00:00 thứ Hai đến trước 00:00 thứ Hai kế tiếp theo giờ địa phương. Chia đoạn lái qua mốc này cho hai tuần. Vẫn giữ giới hạn ngày, lái liên tục và nghỉ bắt buộc. Xem [quy tắc điều phối](docs/KE_HOACH_CHON_DON_DIEU_PHOI_CUON_CHIEU.md).

> **Chốt 17/12/2026 — Tài khoản nội bộ.** Admin chọn vai trò và hồ sơ có sẵn hoặc tạo hồ sơ mới trong form. Backend tạo tài khoản, liên kết nhân viên, hồ sơ tài xế nếu cần và cấp quyền trong một giao dịch. Tài khoản đã có giữ nguyên. Xem [hướng dẫn quản trị](docs/WEB_ADMIN.md#staff-accounts).

> **Chốt 12/12/2026 — phạm vi điều phối tự động liên kho:** Khi chọn một chi nhánh, danh sách xem trước và hai chế độ tối ưu lấy đơn theo chi nhánh quản lý kho xuất phát. Kho đích có thể thuộc chi nhánh khác. Quản trị viên có quyền tối ưu toàn công ty có thể chọn tất cả chi nhánh đang hoạt động. Điều phối thủ công dùng hàng đợi READY toàn mạng để ghép hàng theo quy tắc hiện hành.

> **Cập nhật 14/12/2026 — xác nhận giao nhận theo lượt ghé kho.** Các điểm dừng liên tiếp cùng kho được gom thành một lượt ghé. Nhân viên kho xác nhận xe đến một lần và có thể xác nhận xuất các kiện theo thứ tự bố trí đã duyệt trong một thao tác. Phiếu nhận và kết quả bàn giao vẫn ghi theo từng kiện. Chỉ xác nhận xe rời sau khi hoàn tất lượt ghé. Nếu xe quay lại sau khi đi qua điểm khác, hệ thống ghi lượt ghé riêng. Tại kho kết thúc, xe xác nhận đến và hoàn tất bàn giao để tài xế kết thúc chuyến.

> **Chốt 16/12/2026 — xác nhận nhận kiện theo chuyến tại kho.** Web hiển thị kiện cần nhận cho từng lượt ghé, với kết quả dự kiến thực nhận và nguyên vẹn cho kiện thông thường. Nhân viên sửa và lưu riêng các điểm có ngoại lệ rồi xác nhận một lần cho lượt ghé của chuyến đang mở. Phiếu vẫn được ghi theo từng điểm giao và đúng thứ tự. Nếu một điểm còn kiện thiếu hoặc bị từ chối, các điểm sau chờ xử lý. Chuyến khác hoặc lượt quay lại có thao tác xác nhận riêng.

> **Chốt 16/12/2026 — nút hoàn thành chuyến trên Driver Live.** API chi tiết phân công trả điều kiện hoàn thành cùng phiên bản chuyến. Driver Live tải lại trạng thái sau thay đổi và chỉ bật nút khi backend xác nhận đủ điều kiện. Tài xế chủ động bấm hoàn thành, backend kiểm tra lại trong giao dịch. [Hướng dẫn phối hợp Web và Mobile](docs/HUB_DRIVER_QA.md#bật-nút-hoàn-thành-chuyến-trên-driver-live).

> **Chốt 16/12/2026 — tài xế xác nhận mốc theo lượt ghé (§6.12).** Tài xế PRIMARY đã nhận chuyến có thể xác nhận đến kho và rời kho ở chế độ thủ công khi Backend cho phép. Kho xác nhận bàn giao hàng. Mốc rời hợp lệ đầu tiên bắt đầu chuyến. Lượt ghé kết thúc dùng Finish sau khi xác nhận đến và hết hàng. [Contract Driver](docs/HUB_DRIVER_QA.md#driver-xác-nhận-đến-và-rời-kho).
>
> **Cập nhật 14/12/2026 — rời kho theo GPS và ETA (§6.12).** Khi bật `TMS_HUB_GPS_DEPARTURE`, hệ thống lưu mốc được phép rời riêng khi hết việc tại lượt ghé và các điều kiện khởi hành đã đạt. GPS của phiên tài xế chính cần có một mẫu xác nhận ở trong vùng kho và hai mẫu chính xác ở ngoài vùng, cách nhau tối thiểu 5 giây. Bán kính ban đầu 150 m, độ chính xác tối đa 35 m và dữ liệu trong 120 giây. Điểm kết thúc không có mốc rời. Shop và Giám sát dùng cùng phép tính ETA theo GPS cho các điểm giao đủ dữ liệu, và hiển thị kế hoạch khi thiếu dự báo. Quy cách GPS cần kiểm chứng trên thiết bị và tại kho thật.
>
> **Cập nhật 07/12/2026 — xác nhận rời kho khi xe chở nhiều đơn (§6.12).** Một lần xác nhận ghi một sự kiện cho mỗi đơn đang trên xe. Tất cả sự kiện giữ cùng mã lệnh để truy vết, và mỗi cặp mã lệnh–đơn chỉ ghi được một lần. Migration bổ sung thay ràng buộc duy nhất và giữ dữ liệu sự kiện đã lưu. Muốn khôi phục ràng buộc cũ sau khi đã phát sinh lệnh nhiều đơn cần xử lý riêng để bảo toàn lịch sử. [Migration](backend/prisma/migrations/20261207110000_order_event_command_per_order/migration.sql).

> **Cập nhật 06/12/2026 — thực hiện phương án sự cố liên kho và tổng kết vận hành (§6.10, §6.12–6.13).** Khi kho từ chối kiện hoặc xe gặp sự cố, Điều phối viên trình phương án giữ kiện tại kho dỡ của kiện theo kế hoạch đã duyệt. Trưởng chi nhánh duyệt hoặc thu hồi phương án. Sau khi xe đến, Nhân viên kho xác nhận trên phiếu kiểm đếm và ghi người bàn giao. TMS lưu vị trí kiện, tình trạng thực nhận, người thao tác và lịch sử quyết định. Kiện giữ tại kho chờ đối soát tiếp, đơn vẫn có thể còn chưa hoàn tất khi chuyến kết thúc. Chuyển tải, thay xe và giữ tại kho ngoài kế hoạch cần phương án xếp dỡ, bàn giao và lập lại phần tuyến còn lại.
>
> Giám sát chuyến phân biệt đến trễ có mốc thực tế, dự kiến đến trễ và quá mốc kế hoạch đang chờ xác nhận. ETA dùng mốc rời kho mới nhất cùng thời gian còn lại theo kế hoạch, hết hiệu lực khi quá giờ dự kiến mà chưa có xác nhận tiếp theo. Tổng quan lọc sự cố đang mở hoặc quá hạn theo phạm vi chi nhánh và tổng kết số điểm lấy/giao đến đúng kế hoạch có đủ mốc trong kỳ. Báo cáo chi phí chỉ cộng khoản thực tế đã duyệt theo đơn vị tiền, dành cho Quản trị viên hoặc Trưởng chi nhánh trong phạm vi. Km rỗng thực tế chờ nguồn đo quãng đường và trạng thái tải theo chặng.

> **Chốt và triển khai 05/12/2026 — xác nhận mốc vận hành liên kho trên web:** Nhân viên kho xác nhận xe thực tế đến và rời điểm dừng tại kho được cấp. Điều phối viên đối soát và kết thúc chuyến thuộc chi nhánh quản lý khi đã đủ bằng chứng. API kiểm tra phạm vi, phiên bản và thứ tự điểm dừng, ghi người xác nhận cùng thời điểm thực tế, chặn rời điểm khi còn nhiệm vụ bàn giao chưa hoàn tất và chặn kết thúc khi còn hàng trên xe hoặc chưa xác nhận đến điểm kết thúc. Kết thúc chuyến và hoàn tất đơn là hai quyết định riêng. [Ca kiểm thử HTTP trên PostgreSQL](backend/tests/hub-handoff.integration.cjs).

> **Chốt tiếp 05/12/2026 — đăng nhập demo một chạm:** Người dùng xác nhận đang dùng bản demo và yêu cầu nhấn tài khoản là đăng nhập, không nhập mật khẩu. Đã bật riêng `TMS_DEMO_LOGIN_ENABLED=true` trong môi trường cục bộ. Backend chỉ cho chọn bốn tài khoản cố định, tạo phiên thật, kiểm tra trạng thái/quyền hiện hành; không gửi mật khẩu xuống giao diện. Đã cấp `hcm_warehouse` theo phạm vi kho WH-SGN-01 thuộc chi nhánh HCM. Các tài khoản `admin`, `hcm_lead`, `hcm_transport` giữ nguyên mật khẩu và quyền. Cờ mặc định tắt nếu không cấu hình; form đăng nhập thông thường vẫn dùng được.

> **Cập nhật 05/12/2026 — gộp trang đăng nhập:** Theo yêu cầu người dùng, trang chính và giao diện chọn bốn vai trò dùng chung một trang tại cổng 5173. Không còn liên kết sang trang demo 5182. Chế độ một chạm được bổ sung theo xác nhận tiếp theo ở trên.

> **Chốt 05/12/2026 — vai trò đăng nhập:** Giữ Quản trị viên, Trưởng chi nhánh, Điều phối viên vận tải và Nhân viên kho. Quản trị viên có phạm vi công ty, Trưởng chi nhánh và Điều phối viên theo phạm vi chi nhánh, Nhân viên kho theo kho được cấp. Quyết định này thay danh sách vai trò đăng nhập cũ bên dưới. Giữ lịch sử cấp quyền và hồ sơ tài xế, khách hàng. Phần dùng trang demo riêng trước đây được thay bằng cập nhật gộp trang ở trên.

> **Cập nhật 01/12/2026 — API web admin liên kho:** đã bổ sung bảo vệ tỉnh–miền–chi nhánh, bộ lọc đơn, đổi hiệu lực tuyến và nhánh theo dõi bằng chứng kho. Người dùng đã áp dụng migration `20261201050000_hub_geography_guards` trên Supabase; 137 kho và 4 phép thử ràng buộc đạt. Phân biệt kiểm thử mock/UI với nghiệm thu tích hợp thật; xem [hợp đồng và giới hạn](docs/HUB_ADMIN_API_UPDATE.md).

> **Chốt tiếp 01/12/2026 — cấu hình mạng:** ba chi nhánh hoạt động HAN/Bắc, DAD/Trung, SGN/Nam; hợp nhất vận hành NTR về DAD, giữ lịch sử. Mỗi kho thuộc chi nhánh miền tương ứng; Lâm Đồng/Đà Lạt thuộc miền Trung. Kiểm thử WH-SGN-01 ↔ WH-LDG-01, giữ mã tỉnh nội bộ và chưa khóa một kho/tỉnh. Schema Supabase còn chênh lệch, đang đối soát trước khi chuyển cấu hình. [Chi tiết](docs/HUB_NETWORK_SETUP.md).

> **Chốt 01/12/2026 — phạm vi tiếp tục:** hoàn tất backend + web admin trước, chưa khôi phục mobile. Màn hình liên kho và quyền kho đã được bổ sung; người dùng xác nhận đã áp dụng migration quyền; nghiệm thu tích hợp còn chặn. [Trạng thái và kiểm chứng](docs/HUB_WEB_ADMIN.md).

> **Cập nhật 30/11/2026 — phạm vi liên kho:** Người dùng xác nhận chỉ lấy/giao tại kho, giữ lập kế hoạch tự động và xếp/dỡ 3D không bị kiện khác che lối. Đã cho phép thêm/sửa cấu trúc database và yêu cầu giữ nguyên mọi bảng hiện có. Migration bổ sung đã được áp dụng lên Supabase sau yêu cầu triển khai trực tiếp của người dùng; đã kiểm chứng rollback và bảo toàn dữ liệu. Các mô tả lấy/giao tận địa chỉ và hẹn giao khách cũ không phải phạm vi mục tiêu mới; chính sách giờ vận tải nội thành cũ không tự áp dụng cho chuyến liên tỉnh. [Chi tiết cấu trúc và chuyển đổi](docs/HUB_DATABASE_FOUNDATION.md). Chưa coi vai trò, API/UI kho mới hoặc các đề xuất khác là đã triển khai hoàn chỉnh.

> **Cập nhật phân quyền Backend:** Admin là vai trò quản lý duy nhất và tiếp nhận quyền điều phối, duyệt chi phí, xét ca, xử lý đơn, chuyến và sự cố. Ngừng cấp quyền Điều phối viên và Trưởng chi nhánh, thu hồi phiên liên quan, giữ hồ sơ và nhật ký. Nhân viên kho, tài xế và khách hàng tiếp tục nghiệp vụ theo quyền hiện có. Bỏ tạo và sửa kế hoạch chuyến thủ công qua API. Admin áp dụng job tối ưu để phát hành chuyến mới và có thể duyệt, phát hành lại chuyến sau khi thay tài xế.
>
> **Giao diện Admin:** Duyệt yêu cầu và báo giá đối soát tại Duyệt đơn hàng. Giám sát chuyến có thao tác GPS, sự cố, thay tài xế và xử lý chuyến theo quyền. Chi phí thực tế có màn xác nhận riêng. Xe và tài xế có mục Duyệt ca và xe theo chi nhánh. Chi tiết kho cho phép tra cứu giao nhận và đối soát vị trí xe. Chuyến mới phát hành khi áp dụng phương án tối ưu. Màn Phát hành lại chuyến đã được gỡ khỏi Web Admin.

> **Chốt — thiếu kiện tại kho nguồn.** Kho ghi số kiện thực nhận và số kiện thiếu trên phiếu. Khách có thể hủy đơn gốc, làm thủ tục bàn giao lại kiện tại quầy và đặt đơn mới cho số kiện thực có, hoặc giữ đơn để bổ sung đủ kiện rồi gửi chung. Cả hai luồng chốt cước và xác nhận thanh toán theo đơn đủ điều kiện trước khi lập kế hoạch. Không xác nhận vận chuyển thiếu trên đơn gốc. Luồng đối soát kiện dư vẫn cho khách lựa chọn theo báo giá. [Hợp đồng bàn giao Mobile](docs/HUB_SOURCE_INTAKE_MOBILE_HANDOFF.md).

> **Chốt — kiện hư hỏng tại kho nguồn.** Sau khi kho xác nhận phiếu có kiện thực nhận bị hư hỏng, khách có thể đồng ý gửi các kiện còn nguyên hoặc hủy đơn. Kho có thể ghi nhận sự đồng ý của khách tại quầy. Hệ thống tính lại cước theo số đo của kiện đủ điều kiện và loại kiện hỏng khỏi danh sách vận chuyển. Kho xác nhận thanh toán trước khi đơn vào lập kế hoạch. Kiện hỏng đã thực nhận chờ trả khách và phiếu gốc được giữ lại. Nếu còn kiện khai báo chưa bàn giao, áp dụng quy trình bổ sung hoặc hủy đơn.

> **Chốt 15/12/2026 — tiếp nhận và thanh toán tại kho.** Nhân viên kho cập nhật trạng thái đầy hoặc tiếp nhận bình thường. Điều phối viên xem tình trạng hai kho và đề xuất kho thay thế trong phạm vi 20 km đường bộ từ địa chỉ gửi hoặc nhận. Khách xác nhận kho và cước dự kiến trên app. Sau kiểm đếm, bill dùng cước cuối từ hàng thực nhận. Kho nguồn xác nhận đã thu đủ để đơn đủ điều kiện vào hàng chờ lập chuyến. Admin cấu hình biểu cước từ dự toán vận hành đã duyệt của chuyến tham chiếu. Đơn lưu biểu cước khi gửi đề xuất và dùng lại biểu cước đó để tính bill cuối. [Hợp đồng triển khai và nghiệm thu](docs/HUB_WAREHOUSE_BOOKING_PAYMENT.md).

> **Chốt — khôi phục báo kho đầy và mở lại tiếp nhận.** Nhân viên kho cập nhật tình trạng tiếp nhận trên Web tại kho được cấp. Admin xử lý đơn và phương án kho theo trạng thái đã ghi nhận. [Hợp đồng API](docs/HUB_WAREHOUSE_BOOKING_PAYMENT.md#web-và-api).

> **Chốt 16/12/2026 — xác nhận phương án và thanh toán đơn liên kho.** Khách đồng ý phương án để đem hàng tới kho đã chốt hoặc tự hủy nếu từ chối. Hệ thống tính cước theo số đo thực tế và trả kết quả cho nhân viên kho báo khách. Nếu khách đồng ý và đã trả đủ, kho xác nhận thanh toán để đơn tự động đủ điều kiện lập chuyến. Nếu khách từ chối cước, kho hủy đơn giúp khách và bàn giao lại các kiện đã nhận. [Luồng cập nhật và tiêu chí nghiệm thu](#luong-xac-nhan-va-thanh-toan-don-lien-kho).

# KẾ HOẠCH XÂY DỰNG LOGISTICS / TRANSPORTATION MANAGEMENT SYSTEM

> **Chốt 22/11/2026 — phân quyền:** web quản lý dùng ba vai trò chi nhánh: Trưởng chi nhánh, Quản lý tài nguyên, Điều phối viên vận tải. Điều phối viên tiếp nhận nghiệp vụ Xử lý đơn; quyền duyệt vẫn thuộc Trưởng chi nhánh và phát hành thuộc Điều phối viên. Nhóm lập kế hoạch, điều phối thủ công/tự động và tối ưu do Người 1 xây dựng trên web admin thuộc chức năng của Trưởng chi nhánh; người phát triển không phải vai trò sử dụng. [Phạm vi và giới hạn triển khai](docs/PHAN_QUYEN_BA_VAI_TRO.md).

> **Chốt 19/11/2026 — khách đặt đơn vận tải:** áp dụng [quy tắc đặt, sửa và hủy đơn vận tải](#quy-tac-dat-sua-va-huy-don-van-tai) cho thao tác của khách hàng.

> **Cập nhật 19/11/2026 — điều phối tài xế:** xem [lịch ca tuần, phân xe và lịch chuyến đầu ca](#lich-ca-tuan-va-lich-chuyen-dau-ca) để áp dụng giờ ca và quy trình chốt lịch ngày.

> **Chốt 05/11/2026 — tra cứu nhật ký quản trị:** chỉ ADMIN có grant COMPANY hiện hành được xem, gồm nhật ký tài khoản/quyền/đổi mật khẩu; không trả giá trị mật khẩu. DISPATCHER không có quyền đọc audit. Quyền xem đối tượng đích được kiểm tra riêng. Xem [nguồn dữ liệu và contract](docs/WEB_ADMIN.md#audit-log-survey).

> **Chốt 03/11/2026 — hủy đơn trước phân công (POL02):** Người dùng xác nhận toàn bộ đề xuất: ADMIN/DISPATCHER dùng `orders.write` theo scope; hủy DRAFT/CONFIRMED chưa phân công/lịch sử vận chuyển; lý do bắt buộc; Order/Package sang CANCELLED, giữ ID/lịch sử, không phục hồi. Lệnh hủy mới cho đơn đã hủy trả 409; retry cùng key/payload trả kết quả cũ sau kiểm tra quyền. Đơn đã phân công/thực thi bị chặn, không sửa chuyến. [Contract và kiểm chứng](docs/WEB_ADMIN.md#huy-don-van-tai).

> **Cập nhật 03/11/2026 — quản trị tài khoản/chi nhánh:** Người dùng đã cho phép triển khai và chốt một ADMIN cao nhất, cấp/khóa DRIVER và DISPATCHER; đổi mật khẩu cá nhân cần mật khẩu hiện tại và thu hồi mọi phiên; chưa reset bởi quản trị. Có tạo/ngừng/kích hoạt lại chi nhánh, chặn mọi Driver còn gắn và các liên kết hiệu lực, không tự chuyển dữ liệu; giữ việc loại scope chi nhánh ngừng. Xem [hành vi, API, kiểm chứng và giới hạn triển khai](docs/WEB_ADMIN.md#account-branch-admin). Chưa áp các migration này lên database thật.

> **Chốt 17/10/2026 — hồ sơ và lịch tài nguyên:** Người dùng cho phép triển khai và thay quyết định ca cố định 11/10 bằng ca riêng ngày–giờ, có thể qua đêm, không lặp. ADMIN quản lý, DISPATCHER đọc; tài xế mới chọn Employee có sẵn, User không bắt buộc; tài xế cũ liên kết thủ công. Khoảng [bắt đầu,kết thúc), tiếp giáp được phép, chồng cùng loại bị từ chối. Nghỉ/bảo dưỡng hiệu lực ngay và không được xung đột chuyến; hỏng xe thực tế vẫn lưu, hiện chuyến bị ảnh hưởng, không tự sửa chuyến. Không chuyển chi nhánh khi còn chuyến/reservation hiệu lực. Biển số so trùng bằng viết hoa/bỏ khoảng trắng, chấm, gạch ngang. Bằng có hiệu lực hết ngày hết hạn theo Asia/Ho_Chi_Minh; chưa chốt thêm quy tắc hạng bằng/giờ nghỉ. Xem [contract và kiểm chứng](docs/WEB_ADMIN.md#doi-xe). Chưa được phép áp dụng migration này lên database thật.

> **Cập nhật 17/10/2026 — khách hàng vận tải:** Người dùng đã cho phép triển khai riêng chức năng này và chốt một hồ sơ được cấp nhiều chi nhánh, quyền ADMIN/DISPATCHER, backfill theo đơn vận tải cũ và cho phép trùng điện thoại. Xem [quyết định, API và kiểm chứng](docs/WEB_ADMIN.md#khach-hang). Quyền triển khai này không mở rộng sang các phần còn đề xuất trong kế hoạch. Migration đã áp dụng lên database thật sau xác nhận riêng; xem [biên bản](docs/WEB_ADMIN.md#database-khach-hang).

> **Cập nhật 16/10/2026:** Theo yêu cầu người dùng, mã nguồn app mobile và API thực thi riêng của Người 3 đã được gỡ, gồm phần chưa commit. Nội dung mobile bên dưới là tài liệu lịch sử/yêu cầu, không mô tả chức năng hiện có. Schema và migration được giữ để bảo toàn lịch sử dữ liệu.

Ngày lập: 09/09/2026 · Phiên bản: 0.3 · Trạng thái: Bản nháp để phản hồi; đã chốt Mapbox và quy tắc xếp/dỡ hàng động, không xếp chồng

**Cập nhật thiết kế ngày 23/09/2026:** người dùng yêu cầu chốt cấu trúc database chung. [THIET_KE_DATABASE.md v0.2](THIET_KE_DATABASE.md) là nguồn chuẩn cho bảng/quan hệ, nguồn dữ liệu nhân sự–lương–bảo dưỡng–thanh toán và ràng buộc Order–Package–TripPlan–Reservation. Các mô tả schema khái niệm cũ bên dưới được đọc theo bản này khi có khác biệt. Công thức, định mức, quyền nghiệp vụ chi tiết và các mục POL01–POL08 vẫn cần chốt; không suy việc chốt thiết kế là cho phép viết code/chạy migration.

> Tài liệu này mô tả phương án nghiệp vụ và kỹ thuật đề xuất, chưa phải đặc tả đã được duyệt. Người dùng đã cho phép tạo file kế hoạch; chưa cho phép triển khai ứng dụng. Chỉ bắt đầu viết code, tạo database hoặc migration khi người dùng nói chính xác: **“OK, bắt đầu triển khai”**.

## Mô hình xếp chồng demo ngày 08/11/2026

Mở rộng quy tắc một lớp trong mục 6.5 cho demo khi cấu hình thiết bị nâng và giới hạn tầng. Loại hàng và yêu cầu không đặt hàng lên trên lưu theo từng kiện. Chính sách dùng ngưỡng 30% cộng dồn và giới hạn theo tải bao bì khai báo. Hai chế độ xét chủ hàng theo Customer, gồm chỉ cùng khách và cho phép khác khách. Kiện cùng mặt đáy có thể ghép khi kiện đỡ lên xe trước, xuống sau và cả hai có đường qua cửa. Điều phối tự động thử bố trí khác đơn trên tuyến đã tìm được. Kiện dễ vỡ và dữ liệu cũ đặt sàn. Mọi cấu hình chưa bật demo tiếp tục áp dụng quy tắc một lớp và T21–T27. Phụ phí demo là khoản riêng trong `OrderCharge` và cần chấp nhận trước khi xác nhận đơn. Xem [cấu hình demo](README.md#phân-loại-kiện-và-xếp-chồng-demo).

## Thu gọn về TMS thuần vận tải ngày 08/11/2026

Theo yêu cầu người dùng, dừng phạm vi bán lẻ gồm danh mục, tồn kho, giỏ hàng, đặt hàng đa nguồn, xử lý xuất hàng và báo cáo bán lẻ. Phần kế hoạch bán lẻ bên dưới được lưu làm lịch sử. Đơn vận chuyển, kiện, lấy/giao, điều phối, tối ưu, lịch hẹn giao và thực thi chuyến tiếp tục thuộc phạm vi TMS. Xem [README](README.md#chuyển-về-tms-thuần-vận-tải) để chuẩn bị chuyển schema.

## Cập nhật chính sách thời gian giao ngày 02/11/2026

- **Đã chốt theo yêu cầu người dùng:** khách đặt hàng không chọn hạn hoặc cửa sổ giao cứng. Bộ tối ưu được phép lập lịch giao muộn, cân đối chi phí vận chuyển với penalty trễ.
- Mốc miễn phạt bằng `orderedAt` gốc cộng số ngày đi đường (km trực tiếp lấy–giao chia cho km trung bình mỗi ngày) và `deliveryGraceDays` của chi nhánh. Phạt tăng theo phần ngày trễ ở lần giao cuối của đơn gốc. Mốc này là hạn mềm. Điều phối cuốn chiếu cũng tính phạt vào điểm chọn nghiệm và không cộng trùng với khoản phạt tài chính đã tính trong chuyến.
- Ca xe/tài xế, pickup trước delivery, tải và bố trí/xếp dỡ vẫn là ràng buộc bắt buộc. Phạm vi lập kế hoạch hiện tại là 7 ngày, không phải hạn giao của đơn.
- Khi đổi ngày lập kế hoạch, tuổi đơn vẫn tính từ `orderedAt` gốc. Từ 08/11/2026, khởi động dev tự reset lịch cho đơn seed demo quá hạn, chưa phân công và chưa có lịch hẹn giao. PostgreSQL từ xa cần cấp quyền reset trong cấu hình. Đây là thao tác dành cho dữ liệu thử nghiệm.
- Quyết định này thay thế các mô tả cửa sổ giao bắt buộc/khách chọn hạn giao trong luồng đơn hàng bên dưới. Không suy ra việc thay đổi ca làm việc hoặc cấu hình phạt tài chính chưa được người dùng chốt.
- **Cấu hình dev Hà Nội ngày 02/11/2026:** người dùng giao quyền lựa chọn mức phạt; giữ miễn phạt 2 ngày và chọn `FIXED_PER_DAY = 50000` (50.000 VND/đơn/ngày trễ, tính tỷ lệ theo số giây, làm tròn VND). Bộ demo hiện có giá trị đơn bằng 0 nên không dùng % giá trị đơn. Đây là cấu hình của chi nhánh dev, không là mặc định cho mọi chi nhánh.

## Cập nhật luồng bán hàng ngày 31/10/2026

- **Đã chốt:** đơn giản hóa luồng bán hàng, chỉ dùng cửa hàng làm nguồn xuất; không đưa lựa chọn tổng kho và điểm nhận hàng vào luồng đặt hàng này. Luồng mục tiêu: cửa hàng → nhân viên chuẩn bị/đóng gói và xác nhận số đo, khối lượng từng kiện → điều phối vận tải → giao đến địa chỉ khách/công trình.
- **Phạm vi:** quyết định này thay thế các lựa chọn tổng kho/điểm nhận trong luồng bán hàng; không mặc định xóa dữ liệu, lịch sử hoặc các loại địa điểm đang tồn tại trong database. Chi nhánh vẫn là đơn vị quản lý vận hành, khác địa điểm cửa hàng.
- **Hướng lập kế hoạch mới theo yêu cầu người dùng:** khách mua từ danh mục chung theo nơi giao, không chọn chi nhánh/cửa hàng. Tìm hàng tại các cửa hàng trong phạm vi (100 km là ví dụ cần chốt); một đơn có thể lấy từ nhiều cửa hàng thuộc nhiều chi nhánh và được xe gom giao khách. Chi nhánh điều phối chủ trì khác các chi nhánh nguồn xuất; không gán toàn bộ đơn cho nguồn đầu tiên rồi dùng làm scope duy nhất. (Kế hoạch đa nguồn bán lẻ đã dừng và gỡ bỏ theo cập nhật ngày 08/11/2026 ở trên.)
- **Hiện trạng:** mới cập nhật quyết định trong tài liệu, chưa sửa ứng dụng theo luồng đơn giản hóa; không coi kiện tự sinh khi checkout là bằng chứng nhân viên đã đóng gói/đo thực tế. Phần khảo sát ban đầu và thiết kế cũ bên dưới cần được đọc cùng cập nhật này.

## 1. Hiện trạng và cách đọc tài liệu

Thư mục `E:\HocTap\Project-Logictists` trống tại thời điểm khảo sát, chưa có mã nguồn, cấu hình, module, entity hoặc database để đánh giá. Kiến trúc bên dưới là đề xuất xây dựng, không phải kiến trúc đang tồn tại.

Quy ước:

- **Đã chốt:** yêu cầu người dùng nêu rõ.
- **Đề xuất:** lựa chọn để kế hoạch đủ cụ thể và có thể phản biện; chưa tự động trở thành yêu cầu.
- **Cần chốt:** quyết định ảnh hưởng phạm vi, dữ liệu hoặc cách vận hành.
- Các quy tắc, trạng thái, schema, API, vai trò và phase dưới đây đều là **đề xuất**, trừ phần ghi rõ đã chốt hoặc cấu trúc đã được chốt tại THIET_KE_DATABASE.md v0.2.
- Các thông số tải, thời gian và tiến độ là mốc lập kế hoạch để kiểm chứng, không phải cam kết hiệu năng hoặc quy định pháp luật.

## 2. Mục tiêu và phạm vi

### 2.1. Đã chốt

1. Xây dựng TMS tập trung vận tải: đơn hàng, xe, tài xế, điều phối, tối ưu tuyến, tối ưu tải, theo dõi giao hàng và sự cố.
2. Chi nhánh là cơ sở vận hành, không mặc định là kho.
3. Phải xem xét chuyến qua nhiều ngày, ca làm việc khác nhau, vị trí thực tế của xe và tài xế.
4. Không mặc định điểm bắt đầu bằng điểm kết thúc hoặc xe phải chạy rỗng về chi nhánh gốc.
5. Không tự thêm nghiệp vụ lớn ngoài phạm vi vận tải.
6. Công nghệ cố định theo mục 3; lựa chọn NestJS/Express còn cần chốt.
7. Người dùng đã chọn Mapbox vì có key. Chưa nhận hoặc kiểm tra token; quyền API và cấu hình tích hợp sẽ được kiểm chứng khi triển khai.
8. Một xe được chở nhiều kiện/hàng cùng lúc, với điều kiện xếp và dỡ không bị vướng nhau. Không được xếp hàng chồng lên hàng khác.
9. Sau khi dỡ, phần không gian vừa trống được tái sử dụng cho hàng lấy ở các điểm tiếp theo nếu bố trí và thao tác hợp lệ.
10. Tối ưu chuyến phải tính đồng thời thứ tự lấy/giao, bố trí hàng không chồng, khả năng xếp/dỡ và tái sử dụng không gian theo từng bước. Không chỉ tối ưu route rồi bỏ qua khả năng thực hiện việc xếp/dỡ.
11. Đơn có nhiều kiện được phép chia qua nhiều xe khi không xe nào chở trọn đơn. Mỗi kiện vật lý là bất khả phân; nếu một kiện không vừa bất kỳ xe phù hợp nào thì đơn không được phân công. Việc áp dụng phương án chia đơn là toàn bộ-hoặc-không: không phát hành khi còn thiếu kiện của đơn. Khi chia, ưu tiên số xe ít nhất có thể theo tải và diện tích sàn tổng hợp trước khi kiểm tra hình học; tải/chỗ còn dư trên các xe đã mở vẫn được dùng để ghép đơn khác nếu tải từng chặng, lịch và bố trí xếp/dỡ đều hợp lệ.

### 2.2. Giả định làm việc cần phản hồi

| Mã | Đề xuất cho bản đầu | Ảnh hưởng nếu thay đổi |
|---|---|---|
| A01 | Một công ty vận tải, nhiều chi nhánh | Nhiều công ty độc lập cần mô hình tenant và cách ly dữ liệu bổ sung |
| A02 | Chở hàng thuê cho nhiều khách, có thể ghép đơn | Tự vận chuyển hàng cần xác định lại doanh thu và vai trò khách hàng |
| A03 | Ưu tiên xe và tài xế do công ty quản lý | Thuê ngoài cần nghiệp vụ nhà vận tải, nhận thầu và đối soát riêng |
| A04 | Một đơn có một điểm lấy và một điểm giao trong bản đầu | Nhiều điểm cần phân bổ hàng theo từng quan hệ lấy–giao |
| A05 | Điều phối viên duyệt kế hoạch trước khi phát hành | Tự động phát hành cần chính sách quyền hạn, ngưỡng tin cậy và khôi phục |
| A06 | **Đã chốt:** được chia đơn nhiều kiện qua nhiều xe; không chia một kiện vật lý; phải phân công đủ mọi kiện hoặc giữ nguyên đơn chưa phân công | Cần định danh Package, khóa phân công theo kiện và hiển thị rõ các xe cùng phục vụ một Order |
| A07 | GPS điện thoại tài xế là nguồn đầu tiên | GPS thiết bị xe cần tích hợp nhà cung cấp và cơ chế chọn nguồn |
| A08 | Giao diện tiếng Việt; múi giờ vận hành ban đầu Asia/Ho_Chi_Minh | Hoạt động đa quốc gia cần lịch, múi giờ và chính sách theo khu vực |
| A09 | Hàng thông thường trước; hàng nguy hiểm/lạnh cần chốt riêng | Không được tuyên bố đủ điều kiện chở hàng đặc thù chỉ bằng một cờ dữ liệu |

**Chưa biết:** đồ án hay vận hành thật; quy mô; đội phát triển; ngân sách bản đồ/hạ tầng; thời hạn; Android/iOS ưu tiên. Các điểm này quyết định độ sâu từng phase.

### 2.3. Ranh giới phạm vi

Trong kế hoạch: quản lý vận chuyển và tình trạng phần hàng đang được vận chuyển; điểm nghỉ, bàn giao và chuyển tải phục vụ chuyến; chi phí vận tải và kết quả giao nhận.

Không đưa vào kế hoạch triển khai mặc định: tồn kho, vị trí kệ, nhập/xuất kho WMS, mua hàng, ERP, kế toán tổng hợp, tính lương đầy đủ, sàn giao dịch vận tải, thủ tục hải quan. Nếu có nhu cầu sẽ bổ sung qua quyết định phạm vi.

Theo phân công hiện hành và bản thiết kế database v0.2, Người 3 phụ trách nhân sự vận hành, lương phục vụ TMS, bảo dưỡng, chi phí, hóa đơn và ghi nhận thanh toán. Phạm vi này không bao gồm HRM/kế toán đầy đủ; cấu trúc đã chốt, policy tính tiền và quy trình duyệt cụ thể còn mở. Không còn hiểu phần lương vận hành là chỉ một trường đơn giá trên Driver.

## 3. Stack và các quyết định kỹ thuật

| Lớp | Công nghệ đã chốt | Phương án cụ thể đề xuất |
|---|---|---|
| Web | React + TypeScript, Ant Design | SPA phục vụ quản trị và điều phối; bảng dữ liệu, bộ lọc, biểu mẫu, bản đồ |
| Bản đồ | Mapbox — đã chốt | Dùng Mapbox cho bản đồ và các API địa lý phù hợp; lớp adapter cho geocoding, matrix và directions |
| Backend | Node.js + NestJS/Express | Chọn NestJS, có thể sử dụng Express adapter; không duy trì hai backend nghiệp vụ song song |
| Database | PostgreSQL | Nguồn dữ liệu nghiệp vụ chính; transaction, khóa và ràng buộc dữ liệu |
| Cache và tác vụ | Redis | Cache có thời hạn, điều phối tác vụ nền và phân phối sự kiện realtime |
| Realtime | Socket.IO | Cập nhật bản đồ, trạng thái chuyến, cảnh báo và tiến độ tối ưu |
| Optimization | Python + FastAPI + Google OR-Tools | Dịch vụ riêng nhận snapshot và trả phương án; worker chạy solver ngoài HTTP request |
| Mobile | React Native + Expo | Ứng dụng tài xế: chuyến được giao, thao tác tại điểm dừng, GPS, POD và offline |

NestJS được đề xuất để tổ chức nhiều module và phân quyền nhất quán. Express thuần vẫn nằm trong lựa chọn của người dùng, nhưng cần tự thiết lập nhiều quy ước hơn. Chưa khóa phiên bản thư viện; chọn bộ phiên bản tương thích ở phase chuẩn bị triển khai.

**Thành phần phụ trợ đề xuất, chưa chốt nhà cung cấp:** lưu tệp POD bằng object storage; nơi lưu an toàn dữ liệu offline trên mobile; dịch vụ push notification; hệ thống log/metrics; cơ chế queue dùng Redis. Đây là hạ tầng phục vụ yêu cầu hiện có, không phải module kinh doanh mới. ORM và công cụ build cũng chưa chốt.

## 4. Kiến trúc tổng thể

Đề xuất backend nghiệp vụ theo mô hình một ứng dụng chia module; tách optimization vì có runtime Python và tải CPU riêng. Chưa tách từng module thành microservice.

```mermaid
flowchart LR
    W[Web React / Ant Design] --> API[NestJS API]
    M[Mobile React Native / Expo] --> API
    API --> DB[(PostgreSQL)]
    API --> R[(Redis)]
    API --> F[Object storage - đề xuất]
    API --> MAP[Mapbox]
    API --> O[FastAPI - Optimization jobs]
    O --> P[Python worker / OR-Tools]
    P --> O
    O --> API
    DB --> E[Outbox worker]
    E --> S[Socket.IO Gateway]
    S --> W
    S --> M
```

### 4.1. Trách nhiệm và quyền sở hữu dữ liệu

- Backend Node.js xác thực người dùng, kiểm tra nghiệp vụ, ghi dữ liệu và quyết định phát hành kế hoạch.
- Optimization nhận snapshot bất biến; không trực tiếp sửa bảng Order/Trip hoặc tự điều xe.
- PostgreSQL giữ kế hoạch, phân công, GPS được lưu, POD, lịch sử và trạng thái job cần phục hồi.
- Redis không là nơi duy nhất lưu trạng thái chuyến hoặc bằng chứng đã giao.
- Web và mobile gửi lệnh có phiên bản/idempotency key; không tự đặt trạng thái cuối cùng mà bỏ qua kiểm tra backend.
- Ghi thay đổi nghiệp vụ và outbox trong cùng transaction. Worker phát sự kiện sau commit; consumer chấp nhận sự kiện lặp và chống xử lý trùng.
- Đề xuất giao tiếp job Node–Python bằng HTTP có job ID ổn định; chọn cơ chế queue Python nội bộ sau. Không mặc định các thư viện queue Node và Python tương thích trực tiếp.

### 4.2. Luồng điều phối chính

1. Nhập và xác nhận đơn, địa chỉ, hàng, thời gian.
2. Chọn tập đơn, khoảng thời gian lập kế hoạch và đội xe/tài xế hợp lệ.
3. Tạo snapshot gồm phiên bản đơn, lịch xe/tài xế, vị trí, policy và dữ liệu hành trình.
4. Gửi job tối ưu; UI nhận tiến độ và có thể rời trang rồi xem lại.
5. Nhận phương án cùng đơn chưa xếp được, lý do và các cảnh báo.
6. Điều phối viên xem/sửa; mọi sửa đổi đều phải chạy kiểm tra khả thi.
7. Backend kiểm tra lại dữ liệu mới nhất và đặt chỗ xe/tài xế bằng transaction.
8. Phát hành kế hoạch; tài xế nhận và xác nhận theo quy trình đã chốt.
9. Thu thập thực thi, GPS, sự cố, POD; cập nhật ETA và đề xuất thay đổi phần hành trình còn lại.
10. Hoàn tất vận chuyển, xác nhận phần hàng còn lại và tổng hợp chi phí.

## 5. Vai trò và quyền hạn đề xuất

| Vai trò | Phạm vi chính |
|---|---|
| Quản trị | Người dùng, vai trò, cấu hình vận hành, phạm vi chi nhánh |
| Quản lý vận tải | Xem toàn bộ hoạt động được phân quyền, duyệt ngoại lệ và chính sách chi phí |
| Điều phối viên | Tiếp nhận đơn, lập chuyến, tối ưu, điều chỉnh kế hoạch, xử lý sự cố |
| Nhân viên tiếp nhận | Tạo/sửa thông tin đơn trong phạm vi trạng thái cho phép |
| Tài xế | Xem chuyến được giao, nhận chuyến, cập nhật thực hiện, GPS, POD và sự cố |
| Nhân viên chi phí | Nhập và xác nhận chi phí; không mặc định có quyền đổi route |

Phân công hiện hành có mobile khách hàng do Người 2 phụ trách; thiết kế database v0.2 đã có customer_users. Phạm vi hành động trên mobile khách hàng còn cần chốt, không tự thêm một web portal riêng. Việc sử dụng xe khác chi nhánh cho một chuyến liên kho áp dụng quy tắc tại mục Xác nhận xe có mặt và ưu tiên xe liên kho. Phạm vi điều tài xế khác chi nhánh và quyền xem liên chi nhánh ngoài quy tắc này vẫn cần quyết định riêng. Kiểm tra quyền tại API và kênh Socket.IO, không chỉ ẩn nút trên UI.

**Đã chốt menu Admin web.** Tổng quan & giám sát gồm Dashboard công ty, tra cứu đơn và giám sát chuyến. Danh mục & mạng lưới gồm chi nhánh, kho và tuyến, xe và tài xế, khách hàng. Quản trị hệ thống gồm tài khoản, cấu hình và nhật ký. Giao diện Admin dùng màn hình tra cứu cho đơn, chuyến và chi phí, màn cấu hình cho kho và tuyến. Phạm vi thay đổi là điều hướng và nút thao tác trên web. Quyền backend tiếp tục kiểm theo chính sách hiện hành.

## 6. Đặc tả nghiệp vụ đề xuất

### 6.1. Đơn hàng

- Có mã đơn, khách hàng, người gửi/nhận và thông tin liên hệ.
- Bản đầu đề xuất một pickup và một delivery; mỗi địa chỉ lưu bản chụp thông tin, tọa độ và trạng thái xác minh.
- Mỗi dòng hàng lưu mô tả, số kiện, loại đóng gói, khối lượng, kích thước, hướng đặt và yêu cầu xử lý.
- Phân biệt thông tin khách khai báo với thông tin đã kiểm tra; thay đổi dữ liệu hàng sau điều phối phải kiểm tra lại tải.
- Pickup/delivery có cửa sổ thời gian, thời gian phục vụ dự kiến và deadline nếu khác cửa sổ nhận hàng.
- Phải chốt deadline áp dụng cho lúc đến hay lúc hoàn tất bốc/dỡ. Đề xuất dùng thời điểm hoàn tất giao hàng; UI diễn đạt rõ.
- Trạng thái dự kiến: nháp → đã xác nhận → đã phân công → đang vận chuyển → hoàn tất. Giao một phần, giao thất bại và sự cố được ghi theo phần hàng/lần giao để tránh mất thông tin.
- Đơn chỉ được hủy khi xe chưa rời kho xuất hàng của đơn và đáp ứng điều kiện về trạng thái, thời hạn và quyền hạn. Nếu kiện đã xuất lên xe còn tại kho, kho phải xác nhận dỡ và nhận lại kiện trước khi hoàn tất hủy. Sau khi xe rời kho xuất hàng, yêu cầu phát sinh được xử lý qua quy trình sự cố hoặc hoàn hàng.
- Sửa đơn đã phân công tạo phiên bản mới; nếu ảnh hưởng tải, điểm dừng hoặc thời gian thì cần cập nhật kế hoạch liên quan.

**Cần chốt:** nhiều điểm lấy/giao; ai xác nhận dữ liệu; ưu tiên; đơn vị đo; COD có nằm trong scope không; quyền hủy và phí hủy.

<a id="luong-xac-nhan-va-thanh-toan-don-lien-kho"></a>
#### 6.1.1. Xác nhận và thanh toán đơn liên kho tại kho nguồn

| Bước | Hành động và điều kiện chuyển bước |
|---|---|
| 1. Tạo đơn | Khách khai thông tin vận chuyển và kiện hàng, rồi gửi yêu cầu. Backend trả cước dự kiến từ số khai báo ngay khi có đủ biểu cước cho tuyến. Shop hiển thị đang chờ báo cước nếu tuyến chưa đủ biểu cước. |
| 2. Gửi phương án | Điều phối viên kiểm tra đơn, đề xuất phương án thay thế nếu cần và gửi lại khách thông tin kho gửi, kho nhận và cước dự kiến. |
| 3. Khách quyết định phương án | Khách đồng ý thì đem hàng đến kho nguồn ghi trên phương án đã chốt. Khách từ chối thì có thể tự hủy đơn trên Shop Live trước khi giao kho. |
| 4. Tiếp nhận và đo đạc | Nhân viên kho nguồn kiểm đếm, cân và đo kích thước thực tế từng kiện, rồi xác nhận phiếu nhận. Số khai báo và số đo thực tế được lưu riêng. |
| 5. Báo cước tại kho | Hệ thống dùng số đo trên phiếu đã xác nhận và biểu cước áp dụng của đơn để tính cước chính thức, rồi trả kết quả để nhân viên kho báo và xác nhận trực tiếp với khách. Nếu có sai lệch số kiện hoặc tình trạng kiện cần đối soát, áp dụng luồng đối soát kho nguồn trước khi cho thu tiền. |
| 6. Khách quyết định tại kho | Khách đồng ý cước và thanh toán đủ thì nhân viên kho xác nhận đã thực thu. Khách từ chối cước thì nhân viên kho hủy đơn giúp khách và xác nhận bàn giao lại từng kiện kho đã nhận khi thực tế trả hàng. |
| 7. Đủ điều kiện lập chuyến | Sau khi kho xác nhận đã thu đủ, hệ thống tự động đưa đơn có đủ kiện hợp lệ vào hàng chờ lập chuyến. |

Web kho thao tác xác nhận thanh toán và hủy do từ chối cước ở tab **Người gửi bàn giao** sau khi xác nhận phiếu kiểm đếm và đủ điều kiện xử lý cước. Tab **Hóa đơn** dùng để tra cứu và xem chi tiết các khoản đã thu hoặc cước đã bị khách từ chối tại kho.

**Đặt đơn tại quầy.** Nhân viên kho nguồn đối chiếu hồ sơ khách, khai kiện đã kiểm đếm và gửi đơn chờ Admin duyệt. Khi Admin duyệt, hệ thống tự lập và xác nhận phiếu kiểm đếm theo bản khai đã được nhân viên kiểm tra, rồi chốt cước. Nếu khách đồng ý cước và đã trả đủ tiền, nhân viên kho xác nhận thanh toán để đơn đủ điều kiện lập kế hoạch. Nếu khách từ chối cước, nhân viên kho hủy đơn với lý do tương ứng và làm thủ tục trả kiện. Khách vẫn xem đơn và tự đặt các đơn khác trên Shop. [Hợp đồng Web và API tại quầy](docs/HUB_WAREHOUSE_BOOKING_PAYMENT.md#đặt-đơn-tại-quầy).

**Phạm vi đặt đơn của khách hàng.** Tài khoản Shop dùng hồ sơ của mình để đặt đơn tại kho nguồn thuộc bất kỳ chi nhánh đang hoạt động nào có tuyến phục vụ. Tạo hồ sơ và tài khoản mới không yêu cầu chọn chi nhánh. Kho tiếp nhận tại quầy tra cứu số điện thoại trên toàn mạng và giữ nguyên phạm vi thao tác của nhân viên theo kho được phân công. Chi nhánh quản lý đơn được xác định từ kho nguồn.

Tab **Đơn kho đích** liệt kê các đơn giao về kho đang mở. Tab **Đơn kho tạm** liệt kê các đơn có ít nhất một kiện đang ở kho này, với điều kiện kho này khác kho nguồn và kho đích. Mỗi dòng cho biết số kiện có mặt so với số kiện của đơn. Mở dòng để xem từng kiện, kết quả phiếu đã xác nhận và vị trí hiện tại. Kiện nhận hỏng vẫn tính là đã nhận khi còn tại kho. Kiện báo thiếu, bị từ chối, nhận giữ hoặc chỉ có phiếu nháp hiển thị riêng. Nút **Tìm chuyến** lọc chuyến có nhiệm vụ dỡ kiện đó về kho đang mở. Tra cứu và trả kiện cho khách vẫn thực hiện được qua nút **Kiện tại kho** trong tab **Người gửi bàn giao**.

Trong tab **Đơn kho đích**, nhân viên có quyền bàn giao tại kho được cấp xác nhận khách đã lấy hàng khi tất cả kiện còn hiệu lực đã được xác nhận thực nhận và vẫn có mặt tại kho đích. Sau khi xác nhận, các kiện rời tồn kho và đơn rời danh sách tác nghiệp. Hệ thống lưu người thao tác, kho và thời điểm bàn giao cùng lịch sử phiếu kiểm đếm.

**Công thức cước đã chốt.** Từng kiện lấy số lớn hơn giữa khối lượng cân và thể tích nhân hệ số quy đổi của chặng. Cộng khối lượng quy đổi rồi làm tròn lên kg một lần mỗi chặng. Đơn giá mỗi kg bằng chi phí vận hành của chuyến tham chiếu đã duyệt chia cho khối lượng tính cước tham chiếu, làm tròn lên đồng. Quãng đường đường bộ của chuyến tham chiếu đi vào dự toán qua chi phí nhiên liệu và tiền công theo km. Cộng cước các chặng, áp sàn theo tổng cước tối thiểu và cộng phụ phí đã xác nhận. Cước dự kiến dùng số khai báo, cước chính thức dùng số đo tại kho và cùng phiên bản biểu cước. [Cách cấu hình biểu cước](docs/HUB_WAREHOUSE_BOOKING_PAYMENT.md#cước-theo-dự-toán-tuyến).

**Chốt 16/12/2026 — biên lợi nhuận.** Biên lợi nhuận mục tiêu là **10% trên doanh thu dịch vụ**. Giá bán bằng giá vốn chia `0,90`. Giá vốn gồm chi phí vận chuyển được phân bổ và chi phí bốc dỡ công ty chịu còn thiếu trong dự toán vận hành. App hiển thị cước dự kiến và cước chính thức do Backend trả.

**Chốt 17/12/2026 — biểu cước dùng chung.** Toàn mạng dùng một cấu hình biểu cước cho các báo giá mới. Giá dựa trên khối lượng tính cước, quãng đường đường bộ từng chặng và dự toán vận hành tham chiếu đã duyệt. Hệ số giảm theo các đoạn đường liên tiếp. Đơn đã được gửi giá dùng bản chụp đã chốt. Cước bổ sung cho đơn còn mở dựa trên bản khai hợp lệ và bằng chứng thực nhận tại kho. [Cấu hình và kiểm thử biểu cước chung](docs/HUB_WAREHOUSE_BOOKING_PAYMENT.md#cước-theo-dự-toán-tuyến).

**Phạm vi Backend/Web.** Hỗ trợ khách tự hủy khi từ chối phương án trước giao kho. Web kho hiển thị cước chính thức để nhân viên báo khách và thực hiện thao tác xác nhận thu tiền hoặc hủy đơn giúp khách. Khi bàn giao trả kiện, lưu kho, kiện, người nhận và thời điểm bàn giao thực tế. Với đơn đã thu và có khoản hoàn, lưu thông tin hoàn tiền riêng để khách tra cứu trên Shop Live, đồng thời giữ lịch sử khoản thu. Quy tắc hủy và xử lý hàng đã lên xe áp dụng theo BR14/T09. Giữ quy trình đối soát thiếu/dư kiện, điều kiện thanh toán và điều kiện đưa đơn vào hàng chờ lập chuyến hiện hành.

**Bàn giao cho Mobile.** Trong luồng tiếp nhận thông thường, Shop hiển thị riêng cước dự kiến và cước chính thức từ Backend. Cước chính thức có sau khi kho xác nhận số cân đo của kiện đủ điều kiện hoặc theo mốc chốt cước trong luồng đối soát. Shop cho khách xác nhận phương án hoặc tự hủy trước khi giao kho. Sau khi kho nhận hàng, Shop đọc trạng thái đơn, khoản thu và tiến độ trả hàng từ Backend. [Hợp đồng API và các trường Shop dùng để hiển thị](docs/HUB_WAREHOUSE_INTAKE_CANCELLATION_API.md).

**Cần chốt.** Cách xử lý khi tuyến thiếu biểu cước để tính cước chính thức. Với đơn đã thu tiền, cần xác nhận trường hợp được hoàn, người có quyền xác nhận, số tiền hoặc phí khấu trừ và thông tin hoàn tiền hiển thị cho khách.

**Tiêu chí nghiệm thu**

- Khách chấp nhận phương án và giao đúng kho nguồn, hoặc tự hủy trước khi giao kho nếu từ chối. Đơn đã hủy nằm ngoài luồng tiếp nhận và lập chuyến.
- Cước hiển thị cho nhân viên kho phản ánh số cân đo thực tế trên phiếu kho. Khách phản hồi trực tiếp với nhân viên tại kho.
- Khách từ chối cước tại kho thì nhân viên hủy đơn. Kiện đã tiếp nhận được theo dõi tại kho đến khi xác nhận bàn giao lại. Đơn đã hủy bị chặn thu tiền và lập chuyến.
- Kho chỉ xác nhận sau khi thực thu đủ theo cước chính thức hiện hành. API chặn thu sai số tiền, thao tác từ kho khác và lệnh dùng cước cũ. Gửi lại cùng lệnh hợp lệ chỉ ghi nhận một khoản thu.
- Khi xác nhận thu tiền thành công, đơn có đủ kiện hợp lệ tự động vào hàng chờ lập chuyến thủ công và tối ưu.

### 6.2. Shipment, gom đơn và phần hàng

- Order là yêu cầu của khách; Trip là kế hoạch vận hành của xe. Không dùng hai khái niệm thay thế nhau.
- Đề xuất chưa bắt buộc tạo Shipment trong bản đầu: dùng phân bổ hàng từ đơn vào chuyến.
- Nếu cần chứng từ vận chuyển/gom hàng độc lập, Shipment sẽ là nhóm phần hàng có vòng đời riêng; phải chốt trước khi thêm entity.
- Một Trip có thể chở nhiều Order nếu tương thích hàng, tải và thời gian.
- Đã chốt cho phép chủ động chia một Order có nhiều Package qua nhiều xe khi toàn bộ Order không vừa một xe. Mỗi phần đi thẳng từ pickup đến delivery trên xe đã nhận; thay đổi này không mặc định cho phép chuyển tải giữa xe hoặc chia nhiều chặng.
- Đã chốt luồng trung chuyển qua một kho khác chi nhánh, chọn khi khai báo đơn và kiểm tra hiệu lực cả hai tuyến. Mỗi chặng có kế hoạch xe, tài xế và lịch riêng. Phiếu nhận từ chặng vào chỉ đưa kiện nguyên vẹn vào hàng chờ của chi nhánh kho trung chuyển. Nếu nhận 11/12 kiện, có thể lập chặng đi tiếp cho 11 kiện; kiện thiếu vẫn theo dõi trên đơn và chuyến gốc. Mã đơn và mã kiện giữ xuyên suốt. Chỉ ghi đã giao khi kho đích cuối xác nhận.
- Bàn điều phối thủ công hiển thị từng chặng. Chặng trung chuyển của mỗi đơn dùng một chuyến riêng. Có thể lập chuyến đi tiếp bổ sung khi kho tìm thấy và xác nhận nhận tốt kiện còn thiếu. Màn **Hành trình trung chuyển** theo dõi các chuyến của đơn và nơi ghi nhận từng kiện.
- Việc chia Package phải dùng số xe ít nhất tìm được theo ràng buộc tổng hợp, ưu tiên lấp các xe đã dùng trước khi mở xe mới nhưng vẫn cho phép quay lui để tránh nghiệm tham lam sai. Phần tải và sàn còn trống không bị giữ riêng cho Order đã chia; optimizer có thể ghép Package của Order khác vào cùng xe sau khi kiểm tra đầy đủ tải từng chặng và bố trí động.
- Phương án chỉ được áp dụng khi mọi Package của Order đều được phân công đúng một lần. Trạng thái Order chuyển sang đã phân công sau khi toàn bộ Trip, StopTask và Package liên quan được lưu thành công trong cùng transaction.
- Không chia một kiện vật lý bằng cách giảm khối lượng trong dữ liệu để solver tìm được lời giải.

**Cần chốt:** giao thiếu có được khách chấp nhận; chuyển xe khẩn cấp, bàn giao trực tiếp giữa xe và tuyến qua nhiều kho trung chuyển; đơn vị quản lý tối thiểu ngoài Package hiện tại có cần pallet hay số lượng hàng.

### 6.3. Chi nhánh và vị trí

- Chi nhánh có tên, địa chỉ, tọa độ, giờ hoạt động và phạm vi điều phối.
- **Đã chốt:** mỗi chi nhánh tương ứng với một thành phố trên bản đồ Việt Nam. Trưởng điều phối là Trưởng chi nhánh và phụ trách lập, chốt lịch chuyến thường ngày hôm sau. Nhân viên Quản lý tài nguyên phụ trách xếp ca tuần cho tài xế của chi nhánh.
- Home Branch là nơi quản lý xe/tài xế; Current Branch chỉ có giá trị khi thực tế đang ở chi nhánh.
- Current Location là vị trí có nguồn và thời điểm; khi xe đang trên đường không ép gán vào một chi nhánh.
- Điều xe/tài xế liên chi nhánh phải xét quyền, lịch và chi phí di chuyển đến nơi nhận việc.
- Điểm bắt đầu/kết thúc của Trip độc lập với Home Branch.
- Di chuyển đến điểm lấy hàng và di chuyển sau điểm giao cuối có thể có thời gian/chi phí, phải được tính vào lịch tài nguyên.

### 6.4. Xe tải

- Hồ sơ: biển số, loại xe, Home Branch, trạng thái, khối lượng bản thân, tải hàng cho phép và cấu hình thùng/cửa.
- Phân biệt tải hàng tối đa với tổng khối lượng xe có hàng. Điều kiện khai thác theo tuyến cần được xác nhận từ nguồn phù hợp trước vận hành.
- Lưu kích thước trong lòng thùng và kích thước thông thủy từng cửa, không dùng kích thước ngoài xe.
- Lưu yêu cầu bằng lái, tính năng đặc biệt, lịch bảo trì và thời gian không thể nhận chuyến.
- Xe khả dụng phải không trùng lịch và có thể đến điểm bắt đầu đúng giờ, không chỉ có status “rảnh”.
- Không gắn tài xế cố định làm nguồn duy nhất; phân công theo thời gian trong từng Trip.

### 6.5. Xếp/dỡ nhiều hàng và tái sử dụng không gian — đã chốt nghiệp vụ

- Một xe có thể chở nhiều kiện/hàng đồng thời; không ép một xe chỉ được nhận một kiện hoặc một đơn. Việc ghép đơn của nhiều khách vẫn cần xét tương thích và các điều kiện đơn liên quan.
- Không xếp chồng: không đặt kiện này lên kiện khác. Không cho một cờ `stackable` của kiện tự mở lại khả năng xếp chồng.
- Kiện chữ nhật được phép xoay trên mặt sàn theo bội số 90° (0°/90°/180°/270°). Không lật kiện để hoán đổi chiều cao; mô hình hiện tại không dùng góc chéo tùy ý ngoài các hướng vuông góc.
- Các kiện không được chiếm cùng không gian hoặc vượt thùng. Mỗi kiện phải có đường đưa vào/lấy ra qua cửa phù hợp mà không va chạm với hàng còn trên xe.
- Mỗi lần dỡ giải phóng đúng vùng kiện đó chiếm. Vùng trống được dùng cho lần pickup sau nếu hàng mới vừa vùng trống, lọt cửa, có đường thao tác và không chặn các lần giao tiếp theo.
- Không cộng vùng trống rời rạc thành một ô liên tục giả. Không sử dụng chỗ của hàng chưa dỡ; không tự dịch chuyển các kiện còn lại trong mô hình chỉ để tạo chỗ trống.
- Kế hoạch phải xét trạng thái hàng trước/sau từng thao tác, không chỉ trước/sau cả Trip. Khi một stop vừa giao vừa lấy, thứ tự thao tác phải được lập rõ và kiểm tra.

Kiểm tra bắt buộc cho phương án tối ưu được coi là khả thi:

1. Dữ liệu kiện/thùng/cửa, đơn vị, hướng xoay và dung sai đầy đủ.
2. Tương thích hàng–xe và tải trọng hợp lệ sau từng thao tác.
3. Bố trí không chồng, không giao nhau, nằm trong giới hạn thùng.
4. Kiện đi qua cửa và toàn bộ đường thao tác không bị hàng khác cản, kể cả khoảng cần để xoay nếu cho phép.
5. Có thể dỡ đúng kiện tại điểm cần giao; không dựa vào việc tạm dỡ/xê dịch hàng khác chưa được quy định.
6. Cập nhật chính xác vùng trống sau dỡ và bố trí hàng mới tại pickup tiếp theo.
7. Bố trí mới vẫn bảo đảm thực hiện được các thao tác tương lai trong route.

Tổng thể tích nhỏ hơn thể tích thùng **không chứng minh** xếp vừa hoặc dỡ được. Chiều cao trống phía trên một kiện không là chỗ đặt thêm kiện vì đã cấm xếp chồng.

**Thay đổi so với v0.2:** bỏ phương án chỉ kiểm tra tải/thể tích/kiện riêng lẻ rồi dùng xác nhận thủ công thay thế kiểm tra bố trí trong optimizer. Tối ưu chuyến phải bao gồm các kiểm tra trên ngay khi bàn giao năng lực này; xác nhận xếp thực tế chỉ bổ sung bằng chứng, không hợp thức hóa phương án solver chưa kiểm tra.

**Thiết kế đề xuất:** dùng bố trí mặt sàn một lớp kèm chiều cao từng kiện, vị trí/hướng cửa và kiểm tra đường thao tác. Hướng xoay kiện chữ nhật trên mặt sàn đã chốt theo bội số 90°; chi tiết hình dạng không chữ nhật, pallet, khoảng hở thao tác, thiết bị bốc/dỡ, chướng ngại cố định và mô hình ổn định tải/trọng tâm còn cần chốt. Không tự giả định đủ diện tích sàn là đủ thao tác.

### 6.6. Tài xế và ca làm việc

- Hồ sơ tài xế tách khỏi tài khoản đăng nhập; có bằng lái, hạn bằng, Home Branch, vị trí và điều kiện nhận việc.
- Mỗi tài xế có lịch riêng: ca, nghỉ phép, ngoại lệ, được chạy đêm/đường dài hay không.
- Theo dõi riêng thời gian lái, thời gian làm việc và thời gian nghỉ; bốc/dỡ không tự động tính là nghỉ.
- Cấu hình giới hạn lái liên tục, tổng thời gian lái/làm việc và nghỉ theo policy có ngày hiệu lực.
- Không đặt con số pháp lý mặc định trong tài liệu này; cần xác nhận địa bàn và quy định áp dụng trước khi duyệt policy.
- Chuyến qua ngày không tự reset tổng giờ lái hoặc thời gian nghỉ vào 00:00.
- Tăng ca phải có quyền phê duyệt và không được ghi đè giới hạn an toàn/pháp lý áp dụng.
- Khi mất dữ liệu thực tế, hiển thị thiếu bằng chứng về giờ làm; không tự coi tài xế đã nghỉ đủ.

### 6.7. Trip, Journey và phân công

- **Trip đề xuất:** một kế hoạch di chuyển có thứ tự điểm dừng, có thể nhiều pickup/delivery và kéo dài nhiều ngày.
- Bản đầu mỗi Trip dùng một xe; đổi xe được mô hình hóa thành phần hành trình tiếp nối và bàn giao hàng, tránh sửa đè xe cũ.
- **Journey đề xuất:** nhóm nhiều Trip phục vụ cùng một hành trình vận hành khi cần quản lý liên tục qua các chặng; không bắt buộc chỉ vì qua đêm.
- Mỗi stop có loại, địa điểm, planned/actual arrival, service start, departure và kết quả xử lý.
- Phân công tài xế tách thành các khoảng thời gian hoặc đoạn stop; hỗ trợ lịch sử bàn giao và khả năng thêm tài xế phụ về sau.
- Nghỉ giữa chuyến và qua đêm là các hoạt động có thời lượng, địa điểm và chi phí khi cần; không xóa khỏi timeline.
- Phải lưu riêng vị trí dự kiến cuối kế hoạch và vị trí thực tế mới nhất của cả xe lẫn tài xế.

**Cần chốt:** một Trip có đổi xe không; Journey có ý nghĩa vận hành riêng không; hai tài xế có cùng đi không; địa điểm đổi tài xế; cách tài xế đến/về sau bàn giao.

### 6.8. Điểm kết thúc, backhaul và cân bằng đội xe

- Chính sách điểm cuối có thể là địa điểm cố định, tập chi nhánh cho phép hoặc kết thúc mở; áp dụng riêng cho xe và tài xế.
- Không coi việc về Home Branch là miễn phí hoặc tự động phát sinh ngoài lịch.
- Đề xuất hàng chiều về lấy từ tập đơn đã được phép điều phối trong hệ thống; chưa bổ sung sàn tìm hàng bên ngoài.
- Đánh giá ghép chiều về dựa trên quãng đường thêm, thời gian, tải còn trống, khả năng xếp và lịch tài xế.
- Có thể nối sang vùng khác nếu policy cho phép và không phá vỡ cam kết tiếp theo.
- Fleet rebalancing tạo đề xuất điều chuyển có chi phí, lý do và người duyệt; không âm thầm tạo chuyến rỗng.

### 6.9. Điều phối và thay đổi kế hoạch

- Điều phối thủ công phải hoạt động được trước khi có optimizer.
- Bàn lập kế hoạch thủ công bắt đầu từ đơn sẵn sàng. Hệ thống gợi ý thứ tự lấy/giao, kho đầu/cuối và tra tài nguyên sau khi điều phối viên chọn giờ xuất phát và giờ đến. Giữ quy tắc lấy trước giao và kiểm tra tải từng chặng theo BR03/BR04.
- Gợi ý xe và tài xế trong bán kính 50 km tính từ kho xuất phát. Xe được gán khi đã có mặt tại kho. Với tài xế ở điểm sẵn sàng khác kho, khi tạo chuyến vẫn kiểm tra thời gian đi đường đến nhận việc.
- Điều phối viên gửi yêu cầu ca bổ sung từ bàn lập kế hoạch. Trưởng điều phối duyệt hoặc từ chối trong cùng chi nhánh. Khi duyệt, hệ thống ghi các khoảng ca còn thiếu, giữ nguyên ca đã có và kiểm tra xung đột trước khi ghi.
- Optimizer tạo phương án nháp; không tự thay đổi chuyến đã phát hành.
- Kéo một đơn sang xe khác phải kiểm tra cả xe nguồn và xe đích, hàng đã lấy, lịch và thứ tự giao.
- Phân biệt “kiểm tra tính hợp lệ” với “tối ưu lại”: bản chỉnh thủ công luôn được kiểm tra; chạy tối ưu lại theo lựa chọn.
- Có thể khóa xe, tài xế, đơn hoặc đoạn tuyến trong lần tối ưu tiếp theo.
- Đơn đã nằm trên xe chỉ được chuyển vật lý qua quy trình bàn giao có người xác nhận.
- Thay đổi khi đang chạy chỉ tác động phần chưa thực hiện; lưu phiên bản và thông báo tài xế nhận kế hoạch mới.
- Điều phối viên được hủy cả chuyến liên kho khi chuyến chưa bàn giao kiện. Xe đã chạy rỗng phải có mốc xác nhận hiện đang ở kho trước khi giải phóng lịch. Lệnh ghi lý do và giữ kế hoạch, mốc vận hành cũ để tra cứu; chỉ giải phóng phân bổ của chuyến bị hủy.
- Cần quy định khi tài xế chưa nhận bản mới: bản đang có hiệu lực, phần thao tác được phép và cách điều phối liên hệ.

### 6.10. Tracking và ETA

- GPS lưu tài nguyên, nguồn, thời điểm đo, thời điểm nhận, độ chính xác, tốc độ/hướng nếu có và số thứ tự thiết bị.
- Đề xuất ban đầu gửi mỗi 15–30 giây khi đang chạy và giảm tần suất khi đứng yên; kiểm chứng trên thiết bị thật trước khi chốt.
- Đánh dấu vị trí cũ/mất tín hiệu; sự kiện đến muộn không ghi đè vị trí mới hơn.
- ETA tính cả hành trình còn lại, traffic nếu có, thời gian phục vụ, chờ cửa sổ và nghỉ dự kiến.
- Phát hiện lệch tuyến/dừng lâu bằng ngưỡng cấu hình, không kết luận sự cố chỉ từ một mẫu GPS.
- Mobile lưu đệm khi mất mạng và gửi bù; không coi điện thoại không phát GPS là xe chắc chắn đứng yên.
- GPS tài xế không luôn đại diện GPS xe: chỉ gắn vị trí xe trong khoảng phân công phù hợp và phải giữ thông tin nguồn.

Tracking nền cần quyền và cấu hình ứng dụng; phải thử nghiệm bằng development build và thiết bị thật. Không hứa GPS liên tục khi app bị hệ điều hành dừng hoặc bị người dùng đóng. Tham khảo [Expo Location](https://docs.expo.dev/versions/latest/sdk/location/).

### 6.11. POD và giao nhận

- Mỗi lần giao có kết quả: thành công, một phần hoặc thất bại; lưu người nhận, thời gian và phần hàng liên quan.
- Ảnh hàng/biên nhận, chữ ký, GPS và ghi chú áp dụng theo policy, không mặc định tất cả đều bắt buộc.
- Tệp upload có trạng thái riêng; khi offline, UI phải phân biệt lưu trên máy với server đã xác nhận.
- Thiếu bằng chứng bắt buộc thì chưa hoàn tất xác nhận POD; có luồng ngoại lệ được duyệt và ghi lý do.
- Chữ ký/ảnh không ghi đè âm thầm; sửa sai bằng bản bổ sung có lịch sử.
- Giao thất bại phải có lý do và quyết định: giao lại, đổi điểm được duyệt, giữ trên xe, bàn giao hoặc trả hàng.
- Chỉ hoàn tất Order khi phần hàng cần giao đã được giải quyết theo policy, không dựa duy nhất vào việc Trip kết thúc.

### 6.12. Giao trễ và sự cố

- **Nguy cơ trễ:** ETA của mốc cam kết vượt deadline hoặc ngưỡng cảnh báo đã cấu hình.
- **Đã trễ:** mốc thực tế vượt deadline; hoặc đã qua deadline mà mốc vẫn chưa hoàn thành.
- Lưu riêng cảnh báo dự báo và vi phạm thực tế để tránh coi dự báo là kết quả cuối cùng.
- Sự cố có loại, mức độ, nơi/thời gian, tài nguyên/đơn bị ảnh hưởng, người xử lý và bằng chứng.
- Đề xuất thông báo điều phối trước; kênh và điều kiện thông báo khách cần chốt.
- Tối ưu lại, đổi thứ tự giao hoặc chuyển hàng đều phải kiểm tra cam kết còn lại; không tự bỏ đơn ít ưu tiên mà không thông báo.

| Tình huống | Xử lý đề xuất |
|---|---|
| Xe hỏng/tai nạn | Dừng phân công mới; ghi tình trạng xe/hàng; điều phối quyết định cứu hộ, chờ hoặc chuyển tải |
| Tài xế không tiếp tục | Đánh giá người thay thế, thời gian đến điểm bàn giao và lịch hợp lệ |
| Tắc/đóng đường | Cập nhật dữ liệu tuyến, ETA; đề xuất đổi tuyến phần chưa đi |
| Pickup trễ | Ghi thời gian chờ, cập nhật khả năng giữ các cam kết tiếp theo |
| Khách vắng/từ chối | Ghi lần giao thất bại, phần hàng còn trên xe và hướng xử lý |
| Hàng hỏng/thiếu | Ghi số lượng và bằng chứng; không tự ghi đủ số lượng đã giao |
| Hàng không vừa | Ghi số đo thực tế; kiểm tra lại xe khác hoặc tách phần hàng nếu policy cho phép |

#### 6.12.1. Sự cố tại kho trên màn hình Giám sát chuyến

**Phạm vi đã chốt.** Theo dõi thiếu kiện, kiện hỏng và kho từ chối nhận từ phiếu `FROM_TRIP` đã xác nhận. Hồ sơ sự cố bổ sung người phụ trách, hạn xử lý, trạng thái và quyết định tiếp theo vào luồng ghi nhận kết quả từng kiện. Ngoại lệ khi nhập hàng từ người gửi ở kho nguồn cần phạm vi tra cứu riêng vì chưa có chuyến.

**Ghi nhận và đối soát**

- Mỗi kiện có tối đa một hồ sơ đang mở tại cùng điểm bàn giao của chuyến. Xác nhận lại cùng phiếu trả về kết quả cũ. Phiếu bổ sung tạo bằng chứng mới và liên kết với hồ sơ hiện có. Tạo hồ sơ và ghi bằng chứng trong cùng giao dịch xác nhận phiếu.
- Hồ sơ liên kết kiện, đơn, chuyến, điểm dừng, kho và từng dòng phiếu. Hiển thị kết quả, lý do, người xác nhận, thời gian thực tế và vị trí hoặc bên giữ kiện được ghi nhận gần nhất. Với kiện thiếu, ghi rõ vị trí **cần xác minh** dù hệ thống đang theo dõi trách nhiệm bàn giao trên chuyến.
- Thiếu kiện cần đối chiếu phiếu xuất và nhiệm vụ dỡ. Khi tìm thấy, kho dùng phiếu nhận bổ sung. Nếu còn nhiều kiện cần dỡ tại điểm đó, phiếu vẫn phải kiểm đếm đủ danh sách còn lại theo quy tắc kho hiện hành.
- Kiện hỏng được ghi tại kho đích khi kho thực nhận. Sự cố vẫn mở cho đến khi có bằng chứng xử lý. Kiện bị từ chối giữ thông tin bên đang giữ theo lần bàn giao gần nhất, rồi tiếp nhận lại, đổi kho hoặc trả hàng theo quyết định được phép.

**Phạm vi thao tác**

| Vai trò | Thao tác trong phạm vi được cấp |
|---|---|
| Nhân viên kho | Ghi nhận thực tế và lập phiếu bổ sung qua luồng tại kho được cấp. |
| Điều phối viên | Tiếp nhận sự cố theo chi nhánh quản lý chuyến, ghi kết quả đối chiếu và bước tiếp theo, đặt hạn cho từng hồ sơ, trình duyệt phương án nếu ảnh hưởng đến kế hoạch đã phát hành. |
| Trưởng chi nhánh | Xem sự cố và duyệt hoặc trả lại phương án của chuyến do chi nhánh mình quản lý. Quyết định gắn với phiên bản kế hoạch và phiên bản phương án được trình. |
| Quản trị viên | Tra cứu sự cố và lịch sử xử lý trong phạm vi công ty. |

**Vòng đời.** Hồ sơ bắt đầu ở **Mới ghi nhận**, sang **Đang xử lý** khi Điều phối viên tiếp nhận. Phương án ảnh hưởng đến chuyến đã phát hành đưa hồ sơ sang **Chờ duyệt**. Sau khi duyệt hoặc trả lại, hồ sơ quay về **Đang xử lý** để thực hiện hoặc điều chỉnh. Nếu phiên bản kế hoạch hoặc phương án đã thay đổi, cần trình lại. Chuyển sang **Đã xử lý** khi có kết quả được phép và bằng chứng tương ứng. Mỗi lần đổi trạng thái giữ người thao tác, thời điểm, lý do và tham chiếu chứng từ.

**Hành vi trang web.** Trong chi tiết chuyến, mục **Sự cố cần xử lý** hiển thị loại sự cố, kiện, vị trí ghi nhận gần nhất, người phụ trách, hạn và trạng thái. Lọc theo trạng thái, mở được phiếu liên quan và xem lịch sử quyết định. Trạng thái **Quá hạn** tính từ hạn đã nhập cho hồ sơ. Hồ sơ chưa có hạn hiển thị **Chưa đặt hạn**.

Điều phối viên có trang **Sự cố phát sinh** để xem báo cáo tài xế đã gửi thành công từ app theo phạm vi chi nhánh. Danh sách đọc các sự kiện `DRIVER_REPORTED` từ hồ sơ sự cố liên kho, hiển thị chuyến, kiện và nội dung báo cáo. Thao tác xử lý sự cố tại trang này sẽ được xác định sau.

**Điều kiện nghiệm thu**

1. Một phiếu có kiện A nhận tốt, B nhận hỏng và C báo thiếu tạo hai hồ sơ đúng kiện. Lặp xác nhận phiếu vẫn chỉ có hai hồ sơ. B hiển thị tại kho đích, C hiển thị dấu vết trên chuyến và cần xác minh.
2. Kho tìm thấy C và xác nhận phiếu bổ sung. Hồ sơ C truy được cả hai phiếu. Hồ sơ B vẫn chờ xử lý và nguyên nhân đơn chưa hoàn tất còn hiển thị.
3. Kho ngoài phạm vi, Điều phối viên chi nhánh khác và tài khoản thiếu quyền bị chặn cả khi gọi trực tiếp API. Hai thao tác cập nhật cùng phiên bản chỉ một thao tác được ghi.
4. Phương án thay đổi chuyến đã phát hành được trình đúng Trưởng chi nhánh. Duyệt phương án chỉ ghi kết quả duyệt. Đổi xe, chuyển kiện hoặc trả hàng cần lệnh nghiệp vụ có bằng chứng riêng.
5. Hồ sơ đóng vẫn tra cứu được sau khi tải lại. Kết thúc sự cố không tự đánh dấu đơn đã giao hoặc giải phóng chuyến đang giữ hàng.

**Chính sách cần chốt riêng.** Hạn mặc định và quy tắc nhắc việc theo loại sự cố. Điều kiện kết thúc đơn khi vẫn còn kiện thiếu, hỏng hoặc bị từ chối. Phạm vi đề xuất trước mắt dùng hạn do người phụ trách nhập cho từng hồ sơ và giữ quy tắc hoàn tất đơn hiện có.

**Cách ghi bằng chứng đóng hồ sơ.** Điều phối viên ghi kết quả đối soát và dùng phiếu nhận bổ sung nguyên vẹn hoặc nhập mã chứng từ đã đối soát. Mã nhập tay được lưu trong lịch sử để tra cứu. Khi phiếu mới xác nhận lại chênh lệch tại cùng điểm bàn giao, hệ thống mở lại hồ sơ đã đóng và giữ các quyết định trước đó.

**Cập nhật cùng phiên bản backend.** Migration `20261205200000_hub_incident_workflow` tạo bảng và nhập chênh lệch từ phiếu lịch sử. Tạm dừng xác nhận phiếu nhận từ chuyến trong khoảng áp migration và đổi sang backend mới để mỗi phiếu đều được ghi vào hồ sơ. Các hồ sơ nhập từ dữ liệu cũ bắt đầu ở trạng thái **Mới ghi nhận** để điều phối viên đối soát, kể cả khi đã có phiếu bổ sung.

### 6.13. Chi phí và hiệu quả

**Web admin.** Dùng định mức trong Cấu hình hiện có. Điều phối viên xem dự toán theo phương án hoặc nhập dự toán thủ công có căn cứ. Duyệt chuyến lưu dự toán theo phiên bản kế hoạch, cùng giao dịch duyệt. Chuyến cũ hoặc phiên bản thiếu dữ liệu hiển thị chưa đủ dữ liệu tính. Dự toán từng chuyến dùng các khoản vận hành có trong kết quả đã lưu. Điểm xếp hạng và chi phí giữ hàng của mô hình tiếp tục hiển thị ở màn điều phối tự động.

Mục **Chi tiết chi phí tối ưu** trong thẻ **Dự toán chuyến** hiển thị số tiền và căn cứ của từng khoản trước khi duyệt. Nhiên liệu tách phần nền và phụ trội theo tải. Chi phí tài xế tách lương cố định phân bổ và thù lao chuyến. Chi phí giữ hàng, trễ giao và mất cân bằng tải được trình bày ở nhóm mô hình tối ưu, bên ngoài tổng dự toán vận hành. Khi duyệt, lưu cả chi tiết cùng phiên bản kế hoạch. Bản đã duyệt từ trước hiển thị theo mức chi tiết đã lưu.

Khoản thực tế được ghi bằng VND cùng mã chứng từ hoặc căn cứ phát sinh. Trang Giám sát chuyến ẩn khối đối soát. Trang Chi phí thực tế dùng để tra cứu và xác nhận khoản đã ghi nhận theo quyền. Số liệu Tổng quan chỉ cộng khoản đã xác nhận. Chênh lệch so với dự toán đã duyệt phản ánh các khoản đã xác nhận đến thời điểm tra cứu. Nhân viên kho tiếp tục dùng phiếu và mốc tại kho để cung cấp bằng chứng bàn giao. Chưa đặt ngưỡng vượt dự toán tự động.

Trang **Chi phí thực tế** của Trưởng chi nhánh so sánh dự toán đã duyệt với tổng khoản thực tế đang chờ và đã xác nhận của từng chuyến. Trang hiển thị riêng tổng đã xác nhận và chỉ tính chênh lệch VND khi đủ hai số liệu. Khi chuyến kết thúc, Trưởng chi nhánh có thể xác nhận cùng lúc các khoản đang chờ. Khoản phát sinh sau đó phải được xác nhận trong lượt mới.

**Dashboard chi nhánh.** Trưởng chi nhánh xem số liệu chi nhánh được cấp. Admin xem tổng công ty và mở cùng màn chi tiết theo từng chi nhánh đang hoạt động, giữ kỳ lọc. Số đơn căn cứ ngày đặt đơn vận tải và chi nhánh quản lý đơn. Đơn trung chuyển được đếm một lần, còn chi phí từng chuyến thuộc chi nhánh quản lý chuyến.

Dự toán tối ưu dùng phiên bản hiện hành đã duyệt theo ngày duyệt trong kỳ. Chi phí thực tế dùng các khoản đã duyệt theo ngày phát sinh trong kỳ. Chênh lệch VND chỉ tính trên chuyến có đủ hai số liệu trong kỳ. Tiền thực thu dùng giao dịch thu hoàn tất theo ngày thanh toán và chỉ cộng phần phân bổ vào hóa đơn còn hiệu lực của chi nhánh. Mỗi loại tiền được tổng hợp riêng. Chưa có bản ghi phù hợp được hiển thị là **Chưa có dữ liệu**.

- Tách dự toán, chi phí thực tế và khoản đã xác nhận.
- Nhóm chi phí: nhiên liệu, cầu đường, thời gian tài xế, tăng ca, ca đêm, lưu trú, phát sinh, chuyển tải và chạy rỗng.
- Mỗi khoản có nguồn, đơn vị, thời điểm, chứng từ nếu cần và quy tắc phân bổ.
- Penalty trong optimizer là trọng số ra quyết định; không mặc định bằng khoản phạt tài chính phải trả khách.
- Giá cước/doanh thu cần chốt nguồn trước khi báo cáo lợi nhuận. Khi chưa có doanh thu, chỉ báo cáo chi phí.
- Phân bổ chi phí chung theo phương pháp đã chọn như kg-km, thể tích-km hoặc quy tắc hợp đồng; tổng phân bổ phải khớp chi phí gốc.
- Không tính hai lần lương/phụ cấp đã nằm trong đơn giá km và lại nhập riêng.
- **Cấu hình mức lương tài xế.** Quản trị viên công ty quản lý mức mặc định tại **Cấu hình hệ thống → Mặc định toàn công ty → Mức lương và phụ cấp tài xế**. Mức ban đầu là 10.000.000 đ/tháng, 100.000 đ/chuyến, 1.000 đ/km, 20.000 đ/giờ làm trong khung 20h–22h, trả thêm 30% cho giờ làm trong khung 22h–06h và 40.000 đ/suất ăn. Lương cứng và hai mức thù lao được lưu vào hồ sơ tài xế mới khi tạo. Phần tính thử dùng số chuyến, km, số phút từng khung, lương giờ làm căn cứ và số suất ăn nhập trên màn hình. Kết quả mới dừng ở thu nhập trước khấu trừ, chưa lập bảng lương, đối soát thời giờ tự động hay đưa phụ cấp mới vào giá vốn của bộ tối ưu.
- **Bảng lương nháp Backend.** Dùng chuyến hoàn thành có phân công và mốc thực tế, tính phụ cấp giờ theo khung giờ Việt Nam. Tiền ăn tự cộng mỗi chuyến: đến hết 9 giờ được 1 suất, trên 9 đến hết 16 giờ được 2 suất, trên 16 giờ lấy số giờ chia 8 và làm tròn gần nhất với 0,5 làm tròn lên. Quản trị viên đối soát dữ liệu thiếu, tài xế dùng thao tác chuyến hiện hành. [Hợp đồng API bảng lương nháp](docs/DRIVER_PAYROLL_DRAFT_API.md).
- **Đã chốt:** lương cố định của đội tài xế vẫn phát sinh trong ngày tài xế không chạy. Khi xếp hạng phương án, optimizer thay phần lương cố định phân bổ theo phút chạy bằng lương lịch của toàn bộ tài xế ứng viên từ ngày bắt đầu đến ngày hoàn tất cuối cùng; nhờ đó kéo kế hoạch sang thêm ngày làm tăng điểm chi phí. Chi phí route vẫn giữ phần phân bổ theo thời gian hoạt động để truy vết và không bị cộng trùng vào điểm xếp hạng.
- **Đã chốt:** giao càng muộn càng bất lợi trong objective. Khi chi nhánh chưa cấu hình khoản phạt tài chính, optimizer dùng penalty vận hành tách biệt để xếp hạng; penalty này không được trình bày như khoản phải trả khách hàng. Khi có policy phạt tài chính, dùng mức đã cấu hình và không cộng trùng penalty vận hành.
- **Đã chốt:** Phương án tốt nhất trên **mọi bài toán (1 ngày và nhiều ngày)** được xếp theo thứ tự: 1) giao đủ 100% đơn hợp lệ, 2) giảm số chuyến dư do tách đơn (`extra_order_trips`), 3) giảm tổng điểm chi phí chung `selection_score_vnd` (chi phí vận hành + lương lịch + penalty trễ áp dụng), sau đó đến chi phí vận hành trực tiếp (`total_cost_vnd`), 4) mới đến giảm số chuyến (`active_route_count`) và số xe vật lý (`physical_vehicle_count`). Không dùng penalty giả hay tiêu chí ít chuyến hơn để đánh đổi phương án rẻ hơn. UI phải hiển thị riêng tổng chi phí vận hành và điểm xếp hạng.
- Optimizer hiện hỗ trợ phụ trội nhiên liệu tuyến tính theo tỷ lệ tải của từng chặng và chi phí giữ hàng theo tấn-giờ. `fuelConsumptionLitersPer100Km` được hiểu là mức nền khi xe không chở hàng. Hai hệ số mới là policy cấu hình, mặc định `0` trên migration để không áp đặt số liệu kinh doanh chưa hiệu chuẩn; số trong seed chỉ phục vụ demo.

## 7. Danh mục business rule để phản hồi

Các rule BR23–BR26 ghi nhận yêu cầu người dùng đã chốt về xếp/dỡ và không gian động. Các rule còn lại giữ trạng thái đề xuất, trừ nội dung đã được xác nhận ở mục 2.1.

| Mã | Quy tắc |
|---|---|
| BR01 | Đơn cần dữ liệu địa điểm, hàng và thời gian hợp lệ trước khi được đưa vào optimizer |
| BR02 | Khối lượng/kích thước/số lượng phải có đơn vị rõ ràng và hợp lệ; “chưa biết” khác 0 |
| BR03 | Pickup của một phần hàng phải xảy ra trước delivery của phần hàng đó |
| BR04 | Tải trên xe được kiểm tra sau từng lần lấy/giao, không chỉ cộng mọi đơn của cả Trip |
| BR05 | Tổng thể tích chỉ là bộ lọc sơ bộ, không là chứng nhận xếp vừa |
| BR06 | Một tài nguyên không được có hai phân công hoạt động chồng thời gian |
| BR07 | Hai phân công không chồng giờ vẫn phải đủ thời gian di chuyển giữa hai địa điểm |
| BR08 | Home Branch không tự quyết định vị trí hiện tại hoặc điểm kết thúc |
| BR09 | Ca và ngày nghỉ được xét theo từng tài xế; qua ngày không tự xóa giờ đã làm |
| BR10 | Không bỏ qua ràng buộc an toàn/pháp lý bằng thao tác kéo thả hoặc trọng số optimizer |
| BR11 | Kế hoạch được phát hành chỉ khi còn hợp lệ với phiên bản dữ liệu hiện tại |
| BR12 | Hàng đã pickup không được chuyển xe chỉ bằng đổi khóa ngoại |
| BR13 | Giao một phần phải bảo toàn số lượng và xác định nơi giữ phần còn lại |
| BR14 | Chỉ hủy đơn trước khi xe rời kho xuất hàng. Kiện đã lên xe phải được kho xác nhận nhận lại trước khi hoàn tất hủy |
| BR15 | Kết thúc Trip không đồng nghĩa mọi Order đã hoàn tất |
| BR16 | Lệnh gửi lại do retry không được tạo giao hàng, chi phí hoặc sự cố trùng |
| BR17 | Sự kiện GPS cũ không ghi đè vị trí mới; thiết bị offline phải được hiển thị rõ |
| BR18 | Cảnh báo có nguy cơ trễ và giao trễ thực tế là hai dữ kiện khác nhau |
| BR19 | Optimizer phải trả đơn chưa xếp được hoặc trạng thái thất bại rõ ràng |
| BR20 | Thay đổi kế hoạch đang chạy giữ nguyên lịch sử và phần đã hoàn thành |
| BR21 | Chi phí optimizer và sổ chi phí thực tế được phân biệt |
| BR22 | Quyền truy cập theo vai trò/phạm vi được áp dụng cả API, tệp POD và realtime |
| BR23 | Một xe được chở nhiều kiện/hàng; không xếp chồng hoặc để các kiện giao nhau |
| BR24 | Mỗi thao tác lấy vào/dỡ ra phải có đường qua cửa hợp lệ, không bị hàng còn trên xe cản |
| BR25 | Sau dỡ, cập nhật vùng trống thực tế và cho phép tái sử dụng ở pickup tiếp theo nếu hình học, thao tác và tải còn hợp lệ |
| BR26 | Tối ưu chuyến phải xét đồng thời route và bố trí thay đổi theo từng thao tác; không công nhận nghiệm chỉ đạt tổng tải/thể tích |

## 8. Domain model và schema mức thiết kế

### 8.1. Quan hệ cốt lõi

- Customer → nhiều Order → nhiều OrderItem/Package.
- Order → các OrderStop; MVP giới hạn một pickup và một delivery bằng kiểm tra nghiệp vụ.
- Trip → nhiều TripStop có thứ tự; mỗi TripStop → các StopTask lấy/giao phần hàng cụ thể.
- Allocation nối phần hàng của Order với Trip, pickup task và delivery task.
- Vehicle → nhiều reservation theo thời gian; Trip có một xe ở phạm vi MVP.
- Driver → nhiều DriverAssignment gắn Trip và đoạn/thời gian phụ trách.
- Journey → nhiều Trip nếu được duyệt bổ sung.
- DeliveryAttempt → nhiều kết quả phần hàng và POD; không gắn một ảnh POD duy nhất cho toàn bộ Order.

### 8.2. Bảng dự kiến

Bảng dưới đây là bản khái niệm lịch sử. Danh mục và quan hệ chuẩn đã chốt nằm ở mục 3–6 của [THIET_KE_DATABASE.md](THIET_KE_DATABASE.md), bao gồm Employee, nghỉ phép dùng chung, Payroll, Maintenance, Invoice/Payment và ERD đầy đủ theo nhóm. Không tạo thêm plan_revisions hoặc nguồn driver_leave độc lập khi triển khai theo bản v0.2. Quyết định ngày 11/10/2026 đơn giản hóa đồ án: cấu hình tải/hình học nằm ở `vehicle_types`, mỗi xe chỉ có một cửa sau nên không tạo `vehicle_doors`, và ca ngày 08:00–17:00 lấy từ chi nhánh nên chưa tạo `driver_shifts`.

| Nhóm / bảng | Trường tiêu biểu | Ghi chú |
|---|---|---|
| users, roles, user_scopes | id, role_id, branch_id, active | Tách quyền tài khoản khỏi hồ sơ nhân sự |
| branches | id, code, address, lat, lng, timezone | Cơ sở vận hành |
| customers, contacts | id, code, name, contact_details | Giới hạn dữ liệu cá nhân cần lưu |
| orders | id, code, customer_id, status, priority, version | Trạng thái tổng hợp có quy tắc |
| order_stops | id, order_id, type, address_snapshot, coordinates, window_start/end, deadline, service_duration | Không để sửa danh bạ làm thay đổi đơn cũ |
| order_items / packages | id, order_id, quantity, weight, dimensions, allowed_orientations | Không xếp chồng là rule chung; chốt mức định danh vật lý trước triển khai |
| vehicles | id, plate, home_branch_id, payload_limit, body_dimensions, status | Current state là dữ liệu suy ra/cập nhật có kiểm soát |
| vehicle_doors | id, vehicle_id, type, width, height | Một xe nhiều cửa |
| vehicle_unavailability | vehicle_id, time_range, reason | Bảo trì, hỏng, khóa vận hành |
| drivers, driver_licenses | id, home_branch_id, qualifications, validity | Không lưu bằng lái chỉ bằng chuỗi mô tả tùy ý |
| driver_shifts, driver_leave | driver_id, starts_at, ends_at, policy_id | Lịch thực tế và ngoại lệ |
| work_policies | id, effective_from, limits, jurisdiction | Cấu hình có phiên bản, cần xác nhận |
| trips | id, code, vehicle_id, status, active_plan_version, planned_start/end | Thời gian kế hoạch tách thực tế |
| trip_stops | id, trip_id, plan_version, sequence, location, type, planned_times, actual_times | Stop mới không ghi đè stop đã thực thi |
| stop_tasks | id, trip_stop_id, allocation_id, action, planned_quantity, actual_quantity | Phân biệt stop với từng việc tại stop |
| allocations | id, order_item_id, trip_id, quantity, pickup_task, delivery_task, status | Ràng buộc bảo toàn phần hàng |
| driver_assignments | id, trip_id, driver_id, role, time_range, start_stop, end_stop | Tách assignment để hỗ trợ thay người |
| resource_reservations | resource_type/id, trip_id, time_range, status | Chống đặt trùng trong phạm vi active |
| plan_revisions | id, trip_id, version, reason, author, published_at | Snapshot và lịch sử điều phối |
| driver_activity_events | driver_id, trip_id, type, occurred_at, source | Lái, làm việc khác, nghỉ; xét độ tin cậy |
| gps_events | device_id, sequence, resource_id, measured_at, received_at, coordinates, accuracy | Dữ liệu lớn, cân nhắc partition theo thời gian |
| delivery_attempts, delivery_results | stop_task_id, result, quantity, reason, recipient, occurred_at | Hỗ trợ giao lại, giao một phần |
| pod_files | attempt_id, storage_key, checksum, upload_status, metadata | Lưu metadata và tham chiếu tệp |
| incidents | id, trip_id, type, severity, status, occurred_at, resolution | Liên kết Order/xe/tài xế bị ảnh hưởng |
| cost_entries, cost_allocations | trip_id, category, amount, currency, estimated_or_actual, source | Phân bổ có thể truy vết |
| optimization_jobs, optimization_results | id, snapshot_ref/hash, status, policy_version, solver_version, result, diagnostics | Không chỉ lưu trạng thái ở Redis |
| load_plan_steps, load_placements | plan_version, stop_task_id, operation_sequence, package_ref, x, y, orientation, door_id, handling_path_ref | Đề xuất lưu bố trí và đường thao tác theo bước; vùng trống suy ra từ thùng và các kiện còn trên xe; kích thước snapshot giữ đủ chiều cao |
| outbox_events, processed_commands, audit_logs | event_id, aggregate_version, idempotency_key, actor, timestamp | Tin cậy sự kiện và lịch sử |
| journeys, cargo_transfers | journey_id, linked_trips; transfer_from/to, quantity, confirmations | Chỉ thêm khi phase tương ứng được duyệt |

Đây là schema khái niệm, chưa phải DDL. Những nhóm dùng dấu “/” cần được chuẩn hóa thành bảng cụ thể sau khi chốt cách định danh hàng và vòng đời dữ liệu.

### 8.3. Ràng buộc và tính nhất quán

- ID ổn định; mã hiển thị có uniqueness theo phạm vi được chọn; không tái sử dụng mã đã có giao dịch.
- Dùng timestamp có múi giờ cho thời điểm; lưu UTC và timezone của địa điểm/lịch. Lịch ca lặp cần giờ địa phương và ngày hiệu lực.
- Dùng đơn vị chuẩn nội bộ, ví dụ gram/millimetre/second; tiền dùng decimal hoặc đơn vị tiền nhỏ nhất, không cộng tiền bằng số thực nhị phân.
- CHECK cho số lượng/kích thước/thời gian; FK cho quan hệ; index theo mã đơn, trạng thái, chi nhánh, thời gian và tài nguyên.
- Khóa hàng/transaction khi phân bổ hàng để tổng phần phân bổ không vượt phần còn lại; CHECK đơn lẻ không đủ cho tổng nhiều bản ghi.
- Reservation dùng cơ chế ràng buộc không giao nhau hoặc transaction có khóa tài nguyên tương đương; kiểm tra tại ứng dụng đơn thuần không đủ chống race condition.
- Quy ước khoảng thời gian [bắt đầu, kết thúc); cộng thời gian chuẩn bị/di chuyển theo policy, không coi hai ca sát nhau luôn khả thi.
- `version` phục vụ optimistic concurrency; trả xung đột khi người dùng sửa trên bản cũ.
- Hạn chế xóa dữ liệu đã tham gia vận chuyển; dùng hủy/đóng hiệu lực và audit phù hợp.
- Nếu sau này hỗ trợ nhiều công ty độc lập, phải thiết kế lại phạm vi unique/FK/query và quyền cách ly trước rollout; không cho rằng thêm một cột tenant_id là đủ.

## 9. Vòng đời và lệnh nghiệp vụ

### 9.1. Trip đề xuất

Nháp → đã lập kế hoạch → đã phát hành → đang thực hiện → hoàn tất.

- Hủy chỉ hợp lệ theo điều kiện về thực hiện và phần hàng.
- Tạm dừng/sự cố nên là trạng thái vận hành có lý do, không làm mất mốc vòng đời.
- Tài xế chấp nhận/từ chối là trạng thái phân công riêng; tránh tạo hàng chục trạng thái Trip kết hợp.
- Lệnh bắt đầu yêu cầu xe/tài xế hợp lệ và phiên bản kế hoạch còn hiệu lực.
- Hoàn tất yêu cầu giải quyết các stop và phần hàng còn lại, hoặc quy trình đóng chuyến có ngoại lệ được duyệt.

### 9.2. API định hướng

Đề xuất REST cho lệnh và truy vấn; Socket.IO cho thông báo thay đổi. Đây là danh mục hợp đồng, chưa triển khai endpoint.

| Nhóm | Thao tác |
|---|---|
| Orders | Tạo nháp, xác nhận, sửa với version, yêu cầu hủy, xem lịch sử |
| Resources | Hồ sơ xe/tài xế, lịch, availability, vị trí có timestamp |
| Dispatch | Tạo Trip, phân bổ đơn, sắp stop, validate, publish, revise |
| Optimization | Tạo job, xem trạng thái/kết quả, hủy, tạo phương án từ kết quả |
| Execution | Nhận phân công, bắt đầu, đến stop, xác nhận pickup/delivery, nghỉ, kết thúc |
| Tracking | Nhận GPS theo batch, lấy vị trí mới nhất, xem lịch sử |
| POD | Khởi tạo upload, xác nhận tệp, nộp bằng chứng, bổ sung/correction |
| Incidents / Costs | Tạo và xử lý sự cố; nhập, duyệt và phân bổ chi phí |

Lệnh quan trọng có command ID, người thao tác, thời điểm, version và kết quả lưu để retry an toàn. API cần phân biệt lỗi dữ liệu, vi phạm nghiệp vụ, xung đột phiên bản và dịch vụ phụ thuộc không sẵn sàng.

Socket.IO giữ thứ tự sự kiện nhưng mặc định không bảo đảm mọi sự kiện sẽ được giao lại sau mất kết nối. Vì vậy cần event ID, cursor hoặc tải lại snapshot khi reconnect; không dùng socket làm nguồn dữ liệu duy nhất. Tham khảo [Socket.IO delivery guarantees](https://socket.io/docs/v4/delivery-guarantees/).

## 10. Thiết kế Optimization Engine

### 10.1. Bài toán và ranh giới

Đề xuất bắt đầu bằng bài toán lấy–giao nhiều xe, cửa sổ thời gian, tải trọng và tập xe đủ điều kiện, **bắt buộc tích hợp xếp/dỡ không chồng và tái sử dụng không gian theo từng thao tác**. Mở rộng dần sang nhiều ngày, ca/nghỉ phức tạp, thay tài xế và điều phối động khi đang chạy; không trì hoãn ràng buộc xếp/dỡ đã chốt sang phase sau.

OR-Tools hỗ trợ các bài toán routing với ràng buộc tải và thời gian, nhưng không bảo đảm tìm được tối ưu toàn cục trong thời hạn cho mọi quy mô. Kết quả phải ghi giới hạn chạy và chất lượng phương án; không gắn nhãn “tối ưu tuyệt đối”. Tham khảo [OR-Tools Vehicle Routing](https://developers.google.com/optimization/routing).

### 10.2. Dữ liệu đầu vào

- Job ID, snapshot version, thời điểm lập kế hoạch, horizon và policy version.
- Danh sách phần hàng/đơn, pickup/delivery, service time, time windows, ưu tiên và khả năng bỏ lại nếu được phép.
- Xe: vị trí bắt đầu có tuổi dữ liệu, thời gian sẵn sàng, capacity, cửa/thùng, điểm kết thúc cho phép.
- Tài xế: vị trí, bằng lái, ca/nghỉ, lịch đã cam kết, giờ lái/làm việc đã tích lũy.
- Matrix thời gian/khoảng cách cùng provider, profile, thời điểm truy vấn và trạng thái từng cặp điểm.
- Chuyến đang thực hiện, hàng đang trên xe, stop đã hoàn thành và các quyết định bị khóa.
- Kích thước/hướng từng kiện, hình học thùng/cửa, bố trí hiện tại của hàng trên xe và ràng buộc thao tác. Thiếu bố trí thực tế thì không được tự vẽ lại hàng đã xếp để tạo nghiệm giả.
- Hệ số chi phí, ngưỡng trễ mềm, thời gian chạy tối đa và các giới hạn nghiệm thử.

### 10.3. Pipeline

1. **Chuẩn hóa và xác thực:** loại lỗi dữ liệu khỏi bài toán với lý do cụ thể, không biến dữ liệu thiếu thành 0.
2. **Sàng lọc tương thích:** hàng–xe, tài xế–xe, thời gian và địa điểm có thể tiếp cận.
3. **Chuẩn bị matrix:** chia batch, giới hạn tốc độ gọi, xử lý cặp không có đường; cache theo điều kiện được provider cho phép.
4. **Tạo mô hình routing:** pickup trước delivery, capacity động, cửa sổ, service time, starts/ends riêng.
5. **Ghép và kiểm tra tài xế:** MVP có thể dùng cặp xe–tài xế đủ điều kiện làm tài nguyên ứng viên; mọi kết quả cần qua bộ kiểm tra lịch độc lập.
6. **Giải có giới hạn:** tìm nghiệm khả thi trước, cải thiện theo ngân sách thời gian; cho phép trả nghiệm đang có khi hết giờ.
7. **Kiểm tra và phối hợp bố trí:** kiểm tra giờ làm/nghỉ, khả năng đến nhận xe; mô phỏng từng thao tác xếp/dỡ không chồng, đường qua cửa, vùng trống sau dỡ và pickup mới. Kiểm tra cả khả năng dỡ các kiện còn lại về sau.
8. **Lặp có giới hạn:** loại tổ hợp không hợp lệ và giải lại; nếu hết ngân sách thì trả kết quả chưa được xác minh hoặc chưa có nghiệm, không phát hành.
9. **Đóng gói kết quả:** tuyến, ETA, tải từng đoạn, bố trí trước/sau từng thao tác, kiện/cửa/thứ tự thao tác, vùng trống được tái sử dụng, chi phí thành phần, đơn chưa xếp, cảnh báo và provenance dữ liệu.
10. **Kiểm tra trước publish:** so sánh snapshot với trạng thái mới nhất; chỉ áp dụng khi vẫn hợp lệ.

Việc ghép tài xế sau routing có thể bỏ lỡ nghiệm tốt hoặc tạo vòng lặp. Giai đoạn nâng cao cần thử mô hình phối hợp routing và scheduling, có thể dùng thêm CP-SAT trong OR-Tools; lựa chọn cuối dựa trên benchmark thay vì hứa một mô hình giải được mọi ràng buộc.

### 10.4. Hard constraints và soft constraints

| Hard constraints đề xuất | Soft constraints cần chốt trọng số |
|---|---|
| Không vượt tải; bằng lái/xe phù hợp | Tổng quãng đường và thời gian |
| Không xếp chồng, không va chạm; đường xếp/dỡ hợp lệ từng bước | Tận dụng vùng trống có thể sử dụng thực tế |
| Pickup trước delivery; bảo toàn phần hàng | Km rỗng và độ lệch tuyến để ghép đơn |
| Không trùng phân công, đủ thời gian di chuyển | Số xe sử dụng và mức tận dụng tải |
| Giới hạn lái/nghỉ bắt buộc được xác nhận | Trễ trong mức được hợp đồng cho phép |
| Hàng/xe không tương thích bị loại | Độ ưu tiên, chi phí làm thêm hợp lệ |
| Không sửa đoạn đã thực hiện hoặc khóa | Mức thay đổi so với kế hoạch đã phát hành |

Một time window có thể cứng hoặc mềm tùy cam kết; không tự mặc định cho mọi khách. Đề xuất mục tiêu theo thứ tự ưu tiên: khả thi → đáp ứng cam kết bắt buộc → giảm đơn chưa phục vụ → giảm chi phí và xáo trộn. Chưa đặt trọng số số học khi chưa có dữ liệu kinh doanh.

### 10.5. Phối hợp routing và bố trí hàng động không chồng

- Routing và bộ kiểm tra bố trí phải trao đổi kết quả: thứ tự stop ảnh hưởng chỗ trống và khả năng dỡ; bố trí không hợp lệ buộc đổi vị trí/hướng kiện, thứ tự lấy/giao hoặc phân xe rồi kiểm tra lại.
- Có thể dùng vòng lặp giới hạn hoặc mô hình phối hợp; không bắt buộc mọi ràng buộc nằm trong một solver duy nhất. Kết quả cuối phải vượt toàn bộ hard constraints đã chốt.
- Đề xuất trạng thái mỗi bước gồm kiện đang trên xe, vị trí/hướng của chúng, cửa thao tác và hình học vùng còn trống. Không xếp chồng nên tập trung bố trí một lớp, nhưng vẫn xét chiều cao và chuyển động qua cửa.
- Khi dỡ kiện A, giữ vị trí các kiện còn lại và giải phóng vùng A. Khi lấy kiện C, tìm vị trí và đường đưa C vào vùng trống có thể tiếp cận; kiểm tra C không chặn việc giao B sau đó.
- Không mặc định chỉ FIFO/LIFO cho mọi xe: khả năng tiếp cận phụ thuộc cửa và hình học. Không dùng thứ tự danh sách thay cho kiểm tra va chạm/đường thao tác.
- Không tự cho phép dỡ tạm hoặc chuyển các kiện khác để mở lối. Nếu cần nghiệp vụ đó, phải chốt quy trình, thời gian và ghi thành thao tác rõ trước khi dùng trong tối ưu.
- Khi hết thời gian chưa xác minh xếp/dỡ, trả trạng thái chưa xác minh, không publish như phương án khả thi. Không tìm được bằng heuristic chưa phải bằng chứng không thể xếp.
- Giao diện cho xem bố trí theo từng stop/thao tác, phần hàng còn trên xe, vùng vừa trống và hàng mới dùng vùng đó; tách kiểm tra kế hoạch với xác nhận thực tế.

Ví dụ nghiệm thu: xe đang chở A và B; giao A ở stop 1 → vùng A trống; lấy C ở stop 2 → có thể đặt C vào vùng đó nếu đường đưa vào hợp lệ và vẫn dỡ B được ở stop 3. Nếu C vừa chỗ nhưng chặn B, phương án phải bị loại hoặc điều chỉnh. Nếu C chỉ vừa khi đặt lên B thì phương án bị loại vì cấm xếp chồng.

### 10.6. Không tìm được lời giải

Phân biệt rõ: dữ liệu đầu vào sai; provider lỗi; bị hủy; hết thời gian chưa có nghiệm; có nghiệm một phần; có nghiệm khả thi; hoặc chứng minh bất khả thi khi solver thực sự cung cấp bằng chứng phù hợp.

Thông báo chẩn đoán đề xuất: không có xe đủ tải, không có tài xế đủ lịch, cửa xe không phù hợp, cửa sổ quá hẹp, không có đường đi, hoặc ràng buộc khóa xung đột. Khi chưa xác định nguyên nhân, ghi “chưa xác định”; không khẳng định bất khả thi chỉ từ timeout.

Cho phép người dùng thu hẹp tập đơn, thêm tài nguyên, nới ràng buộc mềm hoặc điều phối thủ công có kiểm tra. Không tự nới ràng buộc an toàn.

### 10.7. Mapbox — provider đã chốt, tích hợp cần kiểm chứng

- Mapbox đã được người dùng chọn; không còn bước so sánh để chọn provider. Kiểm chứng địa chỉ/tuyến thực tế, geocoding, matrix, traffic, quyền API, quota và chi phí theo khối lượng thử nghiệm.
- Hiển thị bản đồ, tính directions và tính matrix là các nhu cầu khác nhau; lựa chọn SDK hiển thị không tự bảo đảm đủ dữ liệu tối ưu.
- Xác minh điều kiện lưu/cache và attribution của từng API Mapbox trước triển khai; chưa chốt chính sách cache.
- Cấu hình token qua môi trường theo thành phần sử dụng; chỉ đưa token dành cho client với quyền phù hợp vào web/mobile, không đưa token bí mật của server vào bundle hoặc tài liệu. Không coi việc đã có key là bằng chứng mọi API đã sử dụng được.
- Mapbox cung cấp dữ liệu bản đồ/hành trình; Python + FastAPI + Google OR-Tools vẫn là Optimization Engine đã chốt. Không tự thay bằng Mapbox Optimization API.
- Không mặc định tuyến ô tô là tuyến hợp lệ cho tải trọng, chiều cao hoặc giờ cấm xe tải. Thiếu dữ liệu phải có cảnh báo và quy trình xác nhận tuyến.
- Matrix phải xử lý lỗi từng cặp điểm, không thay bằng quãng đường thẳng như một tuyến chắc chắn đi được.

Mapbox Matrix API trả thời gian/khoảng cách giữa các điểm, không trả hình học tuyến. Giá trị có thể khác theo chiều đi và là null khi không tìm được đường; cần kiểm tra giới hạn theo profile khi chia batch. Nguồn: [Mapbox Matrix API](https://docs.mapbox.com/api/navigation/matrix/).

## 11. Web và mobile dự kiến

### 11.1. Web React + TypeScript + Ant Design

1. Tổng quan vận hành: đơn chờ, chuyến đang chạy, cảnh báo, tài nguyên chưa sẵn sàng.
2. Đơn hàng: danh sách, nhập/sửa, chi tiết hàng/địa điểm, lịch sử và kết quả giao.
3. Xe và tài xế: hồ sơ, lịch, trạng thái có thời điểm, phân công hiện tại/dự kiến.
4. Chi nhánh: địa điểm vận hành và phạm vi quản lý.
5. Bàn điều phối: đơn chưa xếp, timeline xe/tài xế, bản đồ và phương án đang chỉnh.
6. Kết quả optimizer: so sánh phương án, nguyên nhân chưa xếp, cảnh báo và nút kiểm tra/phát hành.
7. Chi tiết Trip: stop, hàng, phân công, kế hoạch/thực tế, POD, sự cố và chi phí.
8. Theo dõi trực tiếp: tuổi GPS, ETA, lệch tuyến và trạng thái kết nối.
9. Báo cáo: đúng hạn, giao thất bại, km rỗng, sử dụng tải và chi phí.
10. Cấu hình/quyền: policy, loại xe/hàng, lý do ngoại lệ và phạm vi chi nhánh.

UI không thể hiện màu xanh “hợp lệ” nếu chưa kiểm tra đủ tầng. Bảng có phân trang/lọc phía server khi dữ liệu tăng. Các thao tác khó đảo ngược như phát hành hoặc hủy chuyến cần hiển thị tác động cụ thể.

### 11.2. Mobile React Native + Expo

- Đăng nhập, xem lịch và nhận/từ chối phân công theo quyền.
- Xem bản kế hoạch có version, danh sách stop và thông tin liên hệ cần thiết.
- Bắt đầu, đến điểm, pickup, giao hàng, nghỉ và kết thúc bằng thao tác rõ ràng.
- Chụp POD, ghi số lượng thực tế, báo sự cố, xem ETA/cảnh báo liên quan.
- Hiển thị lệnh chờ đồng bộ, tệp chưa upload và xung đột kế hoạch cần xử lý.
- Giữ dữ liệu chuyến được giao khi offline; đồng bộ có thứ tự và idempotency khi kết nối lại.
- Chốt mở ứng dụng dẫn đường ngoài hay dẫn đường trong app; chưa tự thêm turn-by-turn đầy đủ.
- Chốt phạm vi thu GPS theo ca/chuyến và thời gian lưu; không mặc định theo dõi ngoài giờ làm.

## 12. Kiểm thử và tiêu chí nghiệm thu

### 12.1. Chiến lược

- Unit test cho quy tắc thời gian, tải từng chặng, trạng thái và bảo toàn số lượng.
- Integration test với PostgreSQL thật cho transaction phân công, chống trùng và idempotency.
- Contract test Node–Python cho snapshot, version, trạng thái job và kết quả.
- End-to-end cho nhận đơn → điều phối → tài xế thực hiện → POD → hoàn tất.
- Test mobile trên thiết bị thật: nền, bị đóng, mất mạng, mất quyền GPS, tệp upload lại.
- Benchmark optimizer trên bộ dữ liệu nhỏ biết nghiệm và dữ liệu đại diện; bộ validator độc lập kiểm tra nghiệm trả về.
- Không so solver chỉ bằng số km; đo tỷ lệ phục vụ, vi phạm, chi phí, thời gian chạy và thay đổi kế hoạch.

### 12.2. Ma trận ngoại lệ bắt buộc xét

| Mã | Kịch bản | Kết quả cần đạt |
|---|---|---|
| T01 | Hai dispatcher cùng đặt một xe/tài xế | Chỉ một transaction hợp lệ; bên còn lại nhận xung đột |
| T02 | Sửa đơn trong lúc optimizer chạy | Không áp dụng kết quả cũ mà bỏ qua kiểm tra version |
| T03 | Ca 22:00–06:00, nghỉ qua nửa đêm | Lịch không reset sai ở 00:00 |
| T04 | Xe rảnh theo giờ nhưng ở xa điểm nhận | Không phân công khi không thể đến đúng giờ |
| T05 | Tải cả Trip lớn nhưng có giao trước lấy sau | Tính tải đúng từng đoạn, không loại nhầm chỉ vì tổng mọi đơn |
| T06 | Thể tích đủ nhưng kiện không qua cửa | Bị loại hoặc yêu cầu sửa dữ liệu/phương án |
| T07 | Các kiện riêng lẻ vừa nhưng không bố trí chung không chồng/không cản được | Validator chặn phương án; không dùng tổng thể tích hoặc xác nhận thủ công để bỏ qua |
| T08 | Khách nhận một phần rồi từ chối phần còn lại | Bảo toàn số lượng, ghi phần còn lại đang ở đâu |
| T09 | Hủy đơn khi hàng đã lên xe và xe còn tại kho xuất | Kho xác nhận nhận lại đủ kiện cần hủy, có lịch sử và chặn hủy từ thời điểm xe rời kho |
| T10 | Đổi tài xế giữa đường | Đủ lịch, bằng lái, thời gian đến điểm đổi và bàn giao |
| T11 | GPS trùng, sai thứ tự, lệch giờ thiết bị | Không nhảy lùi vị trí mới nhất; giữ dấu chất lượng dữ liệu |
| T12 | Offline rồi gửi lại POD/lệnh giao | Không tạo kết quả trùng; UI biết trạng thái server |
| T13 | Xe hỏng, chuyển hàng sang xe khác | Giữ chuỗi bàn giao và tải của hai xe |
| T14 | Solver timeout, thiếu xe hoặc provider lỗi | Phân biệt lỗi, hiển thị đơn chưa xếp, không tự publish |
| T15 | Redis/Socket.IO gián đoạn | Dữ liệu nghiệp vụ còn trong PostgreSQL; client tải lại được trạng thái |
| T16 | Tài xế offline khi kế hoạch thay đổi | Phát hiện version cũ, xử lý xung đột có thông báo |
| T17 | Bằng lái hết hạn giữa khoảng phân công | Policy thời gian được kiểm tra toàn khoảng cần thiết |
| T18 | Có nghiệm nhưng thiếu nghỉ hoặc vi phạm hard constraint | Validator chặn phát hành |
| T19 | Giao đủ nhưng bằng chứng chưa upload | Không nhầm local saved với POD đã xác nhận |
| T20 | User chi nhánh A truy cập chuyến ngoài quyền | API, socket và tệp đều từ chối đúng phạm vi |
| T21 | Nhiều kiện cùng xe vừa sàn/thùng, không chồng và xếp/dỡ thông suốt | Chấp nhận; không ép mỗi xe chỉ một kiện/đơn |
| T22 | Một kiện chỉ vừa khi đặt lên kiện khác | Loại phương án dù tổng tải/thể tích còn dư |
| T23 | Giao A rồi lấy C vào vùng A, B vẫn ở trên xe | Chấp nhận nếu C vào được và vẫn dỡ B/C đúng kế hoạch; vị trí B không tự đổi |
| T24 | C vừa vùng A nhưng chắn B cần giao trước C | Loại hoặc điều chỉnh phân xe/bố trí/route rồi kiểm tra lại |
| T25 | Tổng diện tích trống đủ nhưng bị chia thành các vùng nhỏ | Không ghép giả các vùng trống để cho một kiện lớn vào |
| T26 | Cửa đủ kích thước nhưng đường đưa kiện đến chỗ trống bị chắn | Loại thao tác, không chỉ kiểm tra hình chữ nhật cửa |
| T27 | Pickup C trước khi dỡ A; hoặc một stop vừa giao A vừa lấy C | Không dùng chỗ A khi A chưa dỡ; lập và kiểm tra đúng thứ tự từng thao tác |

### 12.3. Nghiệm thu theo năng lực

- MVP phải thực hiện được một chuyến ghép nhiều đơn từ đầu đến cuối và truy vết lịch sử.
- Không có phân công trùng hoặc cấp phát phần hàng quá số lượng trong kiểm thử đồng thời.
- Kết quả tối ưu được publish phải vượt validator, gồm bố trí không chồng, đường xếp/dỡ và tái sử dụng không gian từng bước. Không dùng xác nhận thủ công thay cho kiểm tra bắt buộc này.
- Mọi đơn chưa phục vụ có trạng thái và khả năng truy lại; không bị mất khỏi màn hình khi solver trả nghiệm một phần.
- Khôi phục sau mất mạng phải không tạo giao hàng/POD/chi phí trùng.
- Các tính năng chưa hỗ trợ, như thay tài xế ở phase sớm, phải được chặn hoặc ghi rõ. Riêng kiểm tra xếp/dỡ không chồng và không gian động là tiêu chí bắt buộc để bàn giao tối ưu chuyến.

## 13. Hiệu năng, vận hành và an toàn dữ liệu

- Chốt tải mục tiêu bằng số đơn/ngày, stop/job, xe đồng thời và chu kỳ GPS trước khi cam kết SLA.
- Đề xuất bộ benchmark ban đầu: 50, 200 và 500 đơn với cấu hình xe và time window khác nhau; ghi rõ một đơn có thể sinh hai hoặc nhiều task/stop.
- Đề xuất mục tiêu thử nghiệm: API thông thường p95 dưới 1 giây, không tính upload và dịch vụ bản đồ; solver có ngân sách 30–120 giây/job tùy kích thước. Cần đo rồi duyệt lại.
- Lưu phiên bản solver, tham số, snapshot và dữ liệu matrix được phép giữ để đối chiếu kết quả; không hứa tái lập tuyệt đối nếu dữ liệu bên ngoài thay đổi.
- Giới hạn số worker solver, hủy job, timeout, retry có backoff; job lỗi không chiếm CPU vô hạn.
- Giám sát API errors, queue lag, solver duration, tỷ lệ không có nghiệm, GPS stale, upload lỗi và chi phí API bản đồ.
- Backup PostgreSQL, thử restore trước pilot; có phương án phục hồi metadata/tệp POD nhất quán.
- Secret ở cấu hình an toàn; key bản đồ giới hạn theo ứng dụng/API; không đưa server secret vào web/mobile.
- HTTPS, kiểm tra tệp, URL truy cập có hạn và audit quyền xem POD/GPS.
- Chính sách lưu GPS, POD và thông tin cá nhân cần được chốt theo nhu cầu vận hành và quy định áp dụng; chưa ấn định số ngày.
- Với GPS lưu dài hạn, đánh giá partition/retention bằng số mẫu thực tế. PostGIS là lựa chọn mở rộng PostgreSQL nếu cần truy vấn không gian, chưa bắt buộc thêm ngay.

## 14. Roadmap triển khai theo phase

**Toàn bộ phase triển khai bên dưới chỉ bắt đầu sau câu xác nhận triển khai của người dùng.** Thời lượng là ước lượng sơ bộ với giả định có năng lực backend/web, mobile, optimization và QA làm việc ổn định; chưa có đủ dữ liệu để cam kết ngày giao. Phải ước lượng lại nếu một người đảm nhiệm tất cả.

| Phase | Phạm vi và đầu ra | Điều kiện hoàn thành | Ước lượng sơ bộ |
|---|---|---|---|
| P0 — Chốt phạm vi | Phản hồi tài liệu; chốt mô hình công ty, Order/Trip, dữ liệu hàng, lịch, MVP và kiểm chứng tích hợp Mapbox | Danh sách quyết định quan trọng được duyệt | 1–2 tuần |
| P1 — Nền tảng và điều phối thủ công | Auth/quyền, chi nhánh, khách, xe, tài xế, ca; Order, Trip, phân công, validate/publish, audit | Tạo và phát hành chuyến ghép đơn, chống đặt trùng | 3–5 tuần |
| P2 — Thực thi vận chuyển | Mobile, stop actions, POD, GPS, offline cơ bản, sự cố/giao thiếu có kiểm soát | Chạy end-to-end bằng thiết bị thật, dữ liệu không trùng khi retry | 3–5 tuần |
| P3 — Tối ưu MVP | FastAPI/worker, matrix, pickup–delivery, tải/time windows; phối hợp bố trí không chồng, đường xếp/dỡ và tái sử dụng không gian; job UI/validator | Đạt T21–T27 cùng kiểm tra routing/lịch; chỉ publish nghiệm hợp lệ | Cần ước lượng lại sau thử nghiệm hình học và chốt thao tác; mốc 3–5 tuần cũ không còn áp dụng |
| P4 — Vận tải nâng cao | Nhiều ngày, nghỉ/ca phức tạp, thay tài xế nếu duyệt, chuyển tải, backhaul, cập nhật phần tuyến còn lại | Đạt các kịch bản liên ngày/bàn giao và không phá cam kết hiện hành | 4–7 tuần |
| P5 — Hiệu năng bố trí và kinh tế vận tải | Cải thiện hiệu năng/chất lượng bố trí đã có ở P3; chi phí thực tế/phân bổ và báo cáo | Giữ các rule không chồng/không cản/không gian động; số liệu chi phí truy vết được | Cần ước lượng lại do phạm vi bố trí đã chuyển vào P3 |
| P6 — Pilot và củng cố | Benchmark thực tế, quan sát vận hành, backup/restore, xử lý lỗi và tài liệu sử dụng | UAT đạt, vấn đề trọng yếu xử lý xong, tiêu chí rollout được duyệt | 2–3 tuần |

MVP đề xuất gồm P1–P3. Từ P1 vẫn phải lưu thời điểm đầy đủ và điểm đầu/cuối độc lập, không dựng mô hình chỉ đúng trong một ngày. Năng lực tự động tối ưu đa ngày và đổi tài xế được mở ở P4 sau khi kiểm chứng. P3 có thể chuẩn bị bộ dữ liệu/thuật toán trong khi P2 phát triển nếu có nhân lực riêng.

Nếu ưu tiên đồ án thể hiện thuật toán, có thể đẩy P3 lên trước phần tracking/POD nâng cao. Nếu vận hành thật, ưu tiên điều phối thủ công và thực thi tin cậy trước. Đây là lựa chọn cần người dùng phản hồi, chưa đổi scope tự động.

### 14.1. Thứ tự phụ thuộc quan trọng

1. Chốt nghĩa Order/kiện/phần hàng trước allocation và giao một phần.
2. Chốt định nghĩa Trip/phân công trước tối ưu ca/nghỉ và Journey.
3. Chốt dữ liệu thời gian, vị trí và đơn vị trước routing.
4. Hoàn thiện validator và chống đặt trùng trước publish kết quả solver.
5. Hoàn thiện định danh phần hàng/bàn giao trước chuyển tải và chia đơn nhiều chuyến.
6. Chốt hình học, hướng xoay, cửa, khoảng hở và thao tác trước triển khai bộ kiểm tra bố trí không chồng trong P3; không còn quyết định mở về việc cho phép xếp chồng.
7. Chốt doanh thu và phân bổ trước hiển thị lợi nhuận.

### 14.2. Hồ sơ đầu ra khi được phép triển khai

- Đặc tả đã duyệt và danh sách quyết định có phiên bản.
- Domain model, schema và hợp đồng API/event được rà soát nhất quán.
- Web, backend, mobile và optimization có hướng dẫn chạy, cấu hình môi trường và kiểm thử.
- Bộ dữ liệu giả lập không chứa dữ liệu cá nhân thật để demo/benchmark.
- Bộ kịch bản nghiệm thu, kết quả đo, hướng dẫn điều phối/tài xế và quy trình phục hồi.

## 15. Theo dõi quyết định và rủi ro còn lại

| Mã | Chưa xác định / rủi ro | Đề xuất để phản hồi |
|---|---|---|
| D01 | Đồ án hay vận hành thực tế, deadline và nhân lực | Chốt trước khi duyệt thời lượng roadmap |
| D02 | Một công ty hay nhiều công ty độc lập | Một công ty trước nếu chưa có nhu cầu SaaS |
| D03 | Chở thuê, tự vận chuyển hay kết hợp | Chở thuê nhiều khách là giả định hiện tại |
| D04 | Xe sở hữu hay thuê ngoài | Đội xe nội bộ trước; thuê ngoài cần scope riêng |
| D05 | Nhiều pickup/delivery và chia đơn | Một pickup–delivery, nguyên đơn trước; vẫn ghi nhận giao thiếu thực tế |
| D06 | Shipment và Journey có vòng đời riêng không | Chưa tạo entity chỉ vì tên gọi quen thuộc |
| D07 | NestJS hay Express | NestJS là phương án đề xuất |
| D08 | Đã chốt Mapbox vì người dùng có key | Còn kiểm chứng quyền API, dữ liệu tuyến, quota, chi phí và cấu hình token khi triển khai |
| D09 | Giới hạn lịch/nghỉ/tăng ca | Policy được xác nhận; không hardcode con số suy đoán |
| D10 | Hàng lạnh/nguy hiểm, trọng tâm và tải trục | Chốt phạm vi trước khi tuyên bố kiểm tra xe phù hợp |
| D11 | Đã chốt nhiều hàng/xe, không chồng, xếp/dỡ không cản, tái sử dụng vùng trống; kiện chữ nhật được xoay trên mặt sàn theo bội số 90° nhưng không lật; optimizer phải xét tất cả | Còn chốt hình học không chữ nhật/khoảng hở/thiết bị; kiểm tra bố trí động bắt buộc trong P3, không để tới P5 |
| D12 | Tự publish hay dispatcher duyệt | Dispatcher duyệt, mọi bản chỉnh phải validate |
| D13 | GPS, thiết bị, tần suất và lưu trữ | Điện thoại trước, benchmark pin/nền/mạng |
| D14 | POD bắt buộc và giao một phần | Đã chốt cho delivery từng Package: tên người nhận + ít nhất một ảnh hàng/biên nhận, không chữ ký/OTP; chung POD trong cùng lần bàn giao. Cho kết thúc thiếu/không giao kèm lý do, giữ hàng trên xe chờ điều phối. Tách dỡ/bàn giao; còn hàng đã dỡ thì phải bàn giao hoặc xếp lại có kiểm chứng trước khi kết thúc. Chi tiết và giới hạn: [MOBILE_DRIVER_DELIVERY_POD.md](MOBILE_DRIVER_DELIVERY_POD.md). Không suy đã chốt policy khác theo loại đơn. |
| D15 | Điểm cuối, tài xế về nhà và backhaul | Policy riêng cho xe/tài xế, tính cả thời gian và chi phí |
| D16 | Trễ mềm/cứng và penalty | Tách cam kết vận hành, trọng số solver và phạt tài chính |
| D17 | Thông báo khách và cổng khách | Đã chốt một số thao tác đặt, sửa và hủy đơn vận tải tại mục cập nhật 19/11/2026. Kênh thông báo và phạm vi giao diện còn cần chốt. |
| D18 | Giá cước, chi phí và lợi nhuận | Xác định nguồn doanh thu và phương pháp phân bổ trước |
| D19 | Quy mô và ngân sách hạ tầng | Dùng workload thực để tính GPS, matrix, storage và worker |
| D20 | Android/iOS, dẫn đường trong app | Chốt thiết bị mục tiêu và phạm vi dẫn đường trước mobile |

Chưa có đủ câu trả lời để kết luận mâu thuẫn giữa các yêu cầu đã chốt. Rủi ro lớn nhất hiện tại là phạm vi rộng và dữ liệu đầu vào chưa được xác định, đặc biệt khi kết hợp routing, packing, ca/nghỉ và điều phối động.

## 16. Cách phản hồi và cập nhật kế hoạch

Người dùng có thể phản hồi theo mã, ví dụ: “A04: cần nhiều điểm giao”, “D11: kiện chỉ được xoay trên mặt sàn”, hoặc “P2: ưu tiên Android”. Không cần trả lời tất cả cùng lúc.

Mỗi lần cập nhật sẽ:

1. Chuyển quyết định được xác nhận sang **đã chốt**.
2. Chỉ rõ ảnh hưởng đến business rule, entity, API, optimizer, nghiệm thu và tiến độ.
3. Ghi các mâu thuẫn cần giải quyết thay vì âm thầm chọn một phía.
4. Giữ các điểm chưa trả lời ở trạng thái đề xuất/cần chốt.

Việc duyệt/chỉnh tài liệu chưa đồng nghĩa cho phép triển khai. Điểm bắt đầu triển khai vẫn là câu **“OK, bắt đầu triển khai”**.


## Bổ sung Package và khung giờ — 03/10/2026

Trong phiên triển khai, người dùng đã xác nhận số đo **mỗi kiện**, nhập nhanh rồi sửa riêng; khung giờ **bắt đầu phục vụ**, bắt buộc khi xác nhận, UTC/Asia/Ho_Chi_Minh, cho phép qua ngày/chồng nhau; lưu **DRAFT → CONFIRMED**, chỉ sửa hàng/điểm/giờ khi chưa có phân công hay lịch sử tham chiếu. MVP một lấy–một giao theo thiết kế hiện hành. Đơn cũ không tự chia khối lượng hoặc tạo kiện suy đoán.

Chi tiết triển khai, giới hạn migration, hợp đồng với Người 1 và bằng chứng kiểm thử: [ORDERS_PACKAGES.md](ORDERS_PACKAGES.md). Đây chỉ là phần POL02 liên quan nhiệm vụ này; không chốt thêm chia đơn, mở kiện, giao thiếu, hủy sau lấy. POL03 về hình học/hướng xoay/khoảng hở/thiết bị vẫn còn mở; không thêm quyền xoay hoặc xếp chồng.

## Vị trí xe và điều kiện lập kế hoạch liên kho

**Chốt 13/12/2026.** Trước khi lập kế hoạch, Nhân viên kho kiểm đếm và xác nhận tình trạng thực nhận trên phiếu. Đủ kiện hợp lệ, đơn vào hàng chờ lập kế hoạch để Điều phối viên tra cứu. Trường hợp thiếu, hỏng hoặc sai số đo, hai bên đối soát dựa trên phiếu đã ghi.

Trong Web Admin, Điều phối viên dùng **Tra cứu kho → Mở kho → Đối soát vị trí xe** khi xe chưa rõ vị trí hoặc đã rời kho ngoài chuyến. Hệ thống sử dụng mốc đến thực tế ở điểm kết thúc để xác định kho đỗ sau khi chuyến hoàn tất. Xe đã phát hành hoặc đang chạy vẫn thuộc chuyến cũ, kể cả khi ghé kho trung gian. Mốc đến/rời của **Chuyến tại kho** tiếp tục phục vụ giao nhận và giám sát chuyến.

Xe chỉ có hồ sơ kho đỗ hoặc tọa độ lưu cũ được hiển thị với nhãn **Chưa xác minh**. Điều phối viên ghi nhận ngoại lệ khi có bằng chứng thực tế. Xe rời ngoài chuyến mất điều kiện xuất phát từ kho đó cho đến khi có mốc mới.

**Vị trí tài xế khi điều phối.** Trong chi tiết chuyến đang chạy, Web Admin đọc mẫu GPS theo thời điểm đo của tài xế chính đã nhận chuyến. Mẫu quá 120 giây được ghi là GPS cũ và vẫn hiển thị ở vị trí cuối. Khi chuyến hoàn tất, dùng mốc đến thực tế ở điểm dừng cuối đã xác nhận. Tài xế đang rảnh trong ca có thể tự xác nhận tại một kho đang hoạt động thuộc chi nhánh của mình. Web hiển thị xác nhận theo ca trong hồ sơ tài xế, tách khỏi giờ và địa chỉ sẵn sàng dự kiến. Xác nhận của tài xế chỉ ghi nhận tình hình thực tế và không cập nhật hiện diện của xe.

Khi phân công tài xế có mốc kết thúc thực tế mới hơn lần xác nhận tại kho, ứng dụng và Web Admin chờ xác nhận lại. Tài xế có thể ghi giờ mới khi quay về cùng kho trong ca. Hệ thống vẫn lưu mốc trước chuyến để đối soát. Các lần bấm lặp tại cùng kho giữa hai chuyến dùng chung mốc xác nhận.

Điều phối liên kho xét xe khả dụng theo mốc vị trí hợp lệ tại kho. Khi các phương án có kết quả tối ưu tương đương và dùng cùng số xe ở từng kho, giờ đến hoặc đối soát sớm hơn trong ca chỉ được dùng để so xe cùng kho. Giữ thứ hạng của bộ tối ưu khi số xe ở các kho khác nhau hoặc khi cách so giờ ưu tiên hai phương án khác nhau ở các kho. Xe có mốc hợp lệ và đỗ liên tục từ trước ca được tính từ đầu ca.

**Chốt 08/12/2026.** Khi chuyến đã kết thúc, dùng lại giờ đến để chọn xe ở kho đích. Kho đích cùng chi nhánh được chọn xe nếu xe rảnh và lịch hợp lệ. Nếu kho thuộc chi nhánh khác, Trưởng chi nhánh sở hữu duyệt xe cho một chuyến của chi nhánh đang giữ xe. Phê duyệt gắn với kho và mốc có mặt, được giữ riêng cho một kế hoạch ngay khi lưu, rồi được kiểm tra lại khi phát hành. Nếu hủy kế hoạch trước khi xe khởi hành, Trưởng chi nhánh có thể duyệt lại nếu xe vẫn ở cùng kho. Xe giữ nguyên chi nhánh sở hữu. Tài xế được chọn theo chi nhánh lập chuyến và kiểm tra ca, vị trí sẵn sàng riêng.

## Phân quyền web quản lý và duyệt kế hoạch chuyến (14/11/2026)

Cập nhật quyết định 22/11/2026: Web quản lý có Admin và ba vai trò theo chi nhánh: Trưởng điều phối (Trưởng chi nhánh), Quản lý tài nguyên và Điều phối viên vận tải. Điều phối viên tiếp nhận quyền xử lý đơn/lịch hẹn của vai trò Xử lý đơn cũ. Mã ORDER_SCHEDULER được ngừng và có migration đối soát sang TRANSPORT_DISPATCHER; không tự suy vai trò từ DISPATCHER cũ. Admin dùng trang Tài khoản để gán vai trò quản lý và chi nhánh. Tài khoản quản lý cũ cần được gán vai trò mới trước khi có thể làm việc theo chính sách này. DRIVER phục vụ mobile và CUSTOMER tiếp tục dùng lịch hẹn giao hiện hành.

Bộ tối ưu hoặc Trưởng điều phối lập kế hoạch. Trưởng điều phối duyệt phiên bản cụ thể trong chi nhánh quản lý. Điều phối viên vận tải hoặc Admin cấp công ty có thể phát hành phiên bản đã duyệt. Theo cập nhật ngày 15/12/2026, khi Admin cấp công ty bấm **Áp dụng** cho một job tối ưu tự động, hệ thống ghi nhận Admin duyệt và phát hành các chuyến mới trong cùng transaction để tài xế có thể xem lịch. Chỉnh sửa tăng version và làm mất hiệu lực duyệt cho phiên bản hiện hành. Khi phát hành, API tiếp tục kiểm tra tải, phương án xếp/dỡ, xe, tài xế và reservation trong transaction.

Migration thêm cột duyệt nullable và danh mục vai trò. Chuyến đã phát hành giữ lịch sử. Kế hoạch cũ còn chờ phát hành cần được duyệt theo luồng mới. Không tự gán quyền từ tài khoản cũ. Việc gán vai trò thu hồi phiên cũ để áp dụng quyền mới.

### Phân công trực tiếp cho tài xế liên kho (22/12/2026)

**Đã chốt với TV3.** Khi phát hành chuyến liên kho, tài xế chính có phân công hiệu lực ngay trong cùng giao dịch. `ACCEPTED` là mã trạng thái của phân công hiệu lực. Tài xế chủ động mở phiên; mốc đến/rời kho, GPS và hoàn tất tiếp tục ghi theo bằng chứng thực tế. Kế hoạch chưa phát hành giữ `ASSIGNED`. Hai API phản hồi chỉ phục vụ đọc lại kết quả lệnh cũ còn đúng quyền. Hủy bỏ hạn phản hồi 30 phút.

Admin có thể đổi tài xế chính của chuyến đã phát hành trước khi tài xế mở phiên, xe xuất phát hoặc có giao nhận. Ghi lý do đổi, giữ lịch sử phân công cũ và chuyển giữ chỗ tài xế trong giao dịch. Kế hoạch cần duyệt và phát hành lại. Xem [hợp đồng và thứ tự chuyển đổi](docs/TV2-TV3-PHAN-CONG-TRUC-TIEP.md).

### Lịch sử quy trình thay tài xế khi từ chối chuyến (13–19/12/2026)

**Cập nhật 19/12/2026 — hạn nhận chuyến liên kho.** Tài xế chính có 30 phút kể từ `offeredAt` khi phát hành hoặc phân công lại. Từ đúng phút thứ 30, hai API nhận chuyến chặn phản hồi muộn bằng HTTP 409. Backend tự chuyển phân công chưa phản hồi sang `REJECTED`, ghi lý do quá hạn, giải phóng lịch tài xế và thông báo cho Web qua outbox. Chuyến vẫn ở `DISPATCHED`, giữ nguyên xe, đơn và quy trình thay tài xế. Không ghi nhận đây là hành động thủ công của tài xế.

Đặt `TMS_ASSIGNMENT_EXPIRY_WORKER=true` trong `backend/.env` trên một Backend dùng chung và tạo lại container Backend. Tác vụ quét khi khởi động và 30 giây sau mỗi lượt, kể cả phân công cũ đã quá hạn. Phân công đang khóa được xét lại ở lượt sau. Nếu lịch giữ không khớp, giao dịch hoàn tác và ghi lỗi để đối soát. Xem nhật ký `DRIVER_ASSIGNMENT_EXPIRED` theo mã phân công. Cờ này độc lập với worker GPS. Khi tắt worker, API vẫn chặn nhận muộn.

**Nghiệp vụ đã chốt.** Áp dụng khi tài xế chính từ chối chuyến đã phát hành trước khi xe khởi hành. Hệ thống lưu thời điểm, lý do từ chối và giải phóng lịch giữ của tài xế đã từ chối.

- App tài xế nhận chuyến từ lúc Điều phối viên phát hành. Kho chỉ được xác nhận lần rời đầu tiên khi tài xế chính đã nhận chuyến. Khi tài xế nhận hoặc từ chối, Web tải lại trạng thái chuyến và điểm kho từ server.
- Giờ giao chuyến cho tài xế chính được ghi tại lần phát hành phiên bản đó. Web dùng cùng mã yêu cầu khi kiểm tra lại một lệnh phát hành bị mất phản hồi.
- Tại Giám sát chuyến, điều phối viên có quyền phát hành chọn **Thay tài xế** trong cột **Xe / tài xế** hoặc mở chi tiết chuyến. Web gợi ý tài xế sau khi kiểm tra hạng bằng, lịch làm việc, thời gian nghỉ, xung đột lịch và khả năng đến kho nhận xe đúng giờ. Nếu đã quá giờ khởi hành, chọn **Xem cách xử lý** để rà soát chuyến trước khi lập lại kế hoạch. Hệ thống không tự chọn tài xế thay thế.
- Điều phối viên chọn tài xế thay thế. Hệ thống kiểm tra lại điều kiện tại thời điểm chọn. Khi tài xế thay thế đáp ứng lịch hiện tại, giữ mã chuyến, xe, đơn hàng và tuyến. Trưởng chi nhánh duyệt phiên bản đã đổi tài xế, Điều phối viên phát hành lại và tài xế mới phản hồi trên app.
- Nếu danh sách trống, Web Admin báo **Chưa có tài xế phù hợp với lịch chuyến**. Với chuyến đủ điều kiện hủy, Điều phối viên hủy chuyến để các kiện đủ điều kiện về hàng chờ rồi lập kế hoạch mới cho các đơn bị ảnh hưởng. Nếu hàng đã lên xe, đối soát và xử lý hàng thực tế trước khi thay đổi chuyến.
- Danh sách ưu tiên người đủ điều kiện có thời gian di chuyển đến kho ngắn hơn, theo điểm sẵn sàng trong ca. Dự toán đã duyệt của tài xế trước đó thuộc về phiên bản cũ. Điều phối viên có thể nhập lại dự toán của phiên bản mới trước khi Trưởng chi nhánh duyệt.

### Chính sách vận hành chi nhánh bổ sung (16/11/2026)

- Chi nhánh hoạt động cả tuần từ 07:00 đến 17:00 theo giờ Việt Nam, trong phạm vi thành phố. Trưởng điều phối mở thẳng chi nhánh được gán, mặc định xem hôm nay. Mỗi tài khoản có một vai trò và một chi nhánh. Khi giao việc, gợi ý nhân viên cùng chi nhánh có vai trò phù hợp.
- Chuyến bình thường lấy và giao vào các ngày khác nhau theo kế hoạch đã duyệt, có thể cách nhiều ngày. Đến 17:00 xe tập kết về kho của chi nhánh. Mỗi chi nhánh có ít nhất một kho tập kết xe và hàng. Hàng qua đêm có thể nằm trên xe hoặc trong kho, cần ghi nhận vị trí lưu thực tế.
- Hỏa tốc là cam kết của chuyến, lấy và giao trong ngày. Điều phối viên kiểm tra phương án khả dụng trước khi nhận đơn phát sinh. Dùng xe đang rảnh hoặc bố trí sau các lượt giao bình thường đã lên lịch, với điều kiện còn giao kịp trước 17:00.
- Một đơn có thể có nhiều kiện. Kiện đông lạnh đi xe đông lạnh và không ghép chung đơn với kiện thuộc loại hàng khác. Phân loại kiện dùng CargoKind: STANDARD, FRAGILE và FROZEN. UNCLASSIFIED giữ cho dữ liệu chưa phân loại. Quy tắc xếp chồng sẽ được xem xét riêng ở phần kế hoạch.
- Trưởng điều phối xử lý đổi lịch chuyến đang chạy. Với hàng hỏa tốc đã lấy nhưng chưa giao được, nếu xe chỉ có đơn đó thì có thể giữ hàng trên xe và thử giao lại trong ngày. Nếu xe còn đơn khác, tiếp tục lịch rồi quay lại giao hỏa tốc trước 17:00. Nếu hết giờ vẫn không giao được do người nhận không nhận và đơn bị hủy, tính phí phát sinh cho người gửi. Nếu tài xế không giao kịp, đưa hàng về kho để trưởng điều phối xếp ngày giao lại.

<a id="quy-tac-dat-sua-va-huy-don-van-tai"></a>
## Quy tắc đặt, sửa và hủy đơn vận tải (19/11/2026)

Các quyết định dưới đây áp dụng cho đơn vận tải do khách đặt. Mục này cập nhật hành vi của khách ở §6.1 và mốc cho phép hủy theo BR14/T09. Với đơn hỏa tốc do khách đặt, quy tắc xuất phát ngay bên dưới thay thế phương án chờ sau các lượt giao thường ở mục 16/11/2026.

### Đã chốt

- **Điểm 1 — Đặt và thanh toán đơn hỏa tốc.** Sau **16:00 giờ Việt Nam**, hệ thống ngừng nhận đơn hỏa tốc mới. Trong giờ nhận đơn, kiểm tra khả năng phục vụ, giữ xe và tài xế, rồi cho khách thanh toán. Thời lượng giữ tài nguyên là **15 phút**. Khách phải thanh toán trong **10 phút kể từ lúc đặt đơn**. Hết 10 phút mà chưa thanh toán, hệ thống tự hủy đơn và giải phóng ngay cả xe lẫn tài xế đang giữ.
- **Điểm 2 — Tài xế phản hồi đơn hỏa tốc.** Xe và tài xế được chọn theo luồng kiểm tra và giữ tài nguyên ở điểm 1. Tài xế có **30 giây từ lúc nhận thông báo của hệ thống** để phản hồi. Mỗi tài xế khởi đầu với **10 điểm** và bị trừ điểm khi chủ động từ chối.
- **Điểm 3 — Điều phối đơn thường.** Áp dụng các mốc nhận đơn, lập kế hoạch và gửi lịch tại mục [lịch ca tuần, phân xe và lịch chuyến đầu ca](#lich-ca-tuan-va-lich-chuyen-dau-ca).
- **Điểm 4 — Hủy đơn thường.** Khách được tự hủy trong vòng **24 giờ kể từ lúc đặt đơn** nếu tài xế chưa lấy hàng và xe chưa rời kho xuất hàng của đơn. Nếu đã lấy hàng ngay trong ngày đặt và xe còn tại kho xuất, khách gọi **tổng đài** để tiếp nhận yêu cầu, kể cả khi vẫn còn trong 24 giờ đầu. Khi xe đã rời kho xuất, yêu cầu hủy đơn bị chặn.
- **Điểm 5 — Sửa đơn thường.** Khách còn được sửa giờ gửi nếu đơn chưa thuộc kế hoạch đã duyệt và chưa thuộc chuyến đã phát hành. Khi đơn thuộc một trong hai trường hợp đó, toàn bộ thông tin đơn bị khóa với khách. Muốn thay đổi, khách phải hủy theo quy trình áp dụng cho đơn rồi đặt đơn mới.
- **Điểm 6 — Giờ lấy và giao của đơn hỏa tốc.** Khi đơn được xác nhận để thực hiện, tài xế xuất phát ngay đi lấy hàng. Khách không chọn giờ gửi hoặc giờ nhận.
- **Điểm 7 — Nhận lại hàng khi hủy đơn.** Với kiện đã lên xe còn tại kho xuất, kho xác nhận dỡ và nhận lại từng kiện trước khi hoàn tất hủy. Khách tự liên hệ và đến kho nhận lại hàng, hoặc chọn giao trả tận nhà có tính thêm phí dịch vụ. Nếu xe đã rời kho xuất, việc đưa hàng về kho thuộc quy trình hoàn hàng có quyết định và bằng chứng bàn giao riêng.

### Cần chốt

- **Xử lý ngoại lệ hỏa tốc.** Cần chốt số điểm trừ mỗi lần từ chối, cách xử lý khi tài xế không phản hồi trong 30 giây và cách bố trí lại nếu tài xế từ chối. Hạn thanh toán ở điểm 1 là quy tắc tự hủy khi chưa thanh toán. Điều kiện khách chủ động hủy hỏa tốc vẫn cần chốt.
- **Xử lý hủy và trả hàng.** Cần chốt cách tiếp nhận yêu cầu hủy đơn thường sau 24 giờ nếu hàng chưa được lấy và xe chưa rời kho xuất, kênh tiếp nhận nếu hàng được lấy vào ngày khác ngày đặt và xe còn tại kho xuất, mức phí giao trả và chính sách hoàn tiền.

### Tiêu chí nghiệm thu khi triển khai

- Đơn hỏa tốc quá hạn thanh toán tự hủy và giải phóng cả hai tài nguyên ngay ở hạn 10 phút. Kiểm tra thanh toán đồng thời với hết hạn để tránh đơn đã hủy nhưng vẫn xác nhận vận chuyển hoặc giữ tài nguyên.
- Hạn phản hồi được tính từ lúc tài xế nhận thông báo. Một lần từ chối được ghi nhận và trừ điểm một lần dù phản hồi bị gửi lại.
- Đơn thường chưa lấy trong 24 giờ cho phép tự hủy khi xe chưa rời kho xuất. Với đơn lấy ngay trong ngày đặt và xe còn tại kho xuất, việc xác nhận pickup chặn tự hủy và hướng khách gọi tổng đài. Với đơn chia qua nhiều xe, xe chở bất kỳ kiện nào của đơn đã rời kho xuất thì chặn hủy toàn đơn.
- Kiểm tra quyền sửa giờ gửi trước duyệt/phát hành và khóa mọi chỉnh sửa của khách sau mỗi mốc. Form hỏa tốc bỏ chọn giờ gửi/nhận.
- Với kiện đã lên xe, kiểm tra đồng thời yêu cầu hủy và xác nhận rời kho. Nếu đã xác nhận rời kho, chặn hủy. Nếu đã tiếp nhận hủy, xử lý dỡ và xác nhận đủ kiện liên quan tại kho trước khi hoàn tất hủy hoặc cho chuyến rời kho. Tiếp tục ghi kết quả bàn giao khi khách nhận tại kho hoặc được giao trả tận nhà.

**Thao tác hủy đơn liên kho trên web-admin.** Điều phối viên vào **Đơn liên kho → Hủy đơn**. Nếu hàng đã lên xe nhưng xe còn tại kho xuất, đơn hiển thị **Chờ kho nhận lại kiện**. Nhân viên kho vào **Kho → Chuyến tại kho → Nhận lại kiện** và đối chiếu thứ tự dỡ trước khi xác nhận. Khi dỡ an toàn, hệ thống giữ kiện đã hủy tại kho để đối soát, lưu lịch sử, giải phóng phân bổ của đơn và bỏ qua các điểm chưa ghé chỉ còn nhiệm vụ đã hủy. Nếu cần di chuyển hàng khác để dỡ hoặc thay đổi cách đỡ, cân bằng tải, thao tác hủy yêu cầu phương án xếp dỡ hợp lệ khác.

<a id="lich-ca-tuan-va-lich-chuyen-dau-ca"></a>
## Lịch ca tuần, phân xe và lịch chuyến đầu ca (19/11/2026)

### Đã chốt

- **Ca vận tải từ 07:30 đến 17:00 theo giờ Việt Nam.** Mốc 07:30 thay cho 07:00 đã ghi ở mục 16/11/2026 đối với ca vận tải. Nhân viên Quản lý tài nguyên phân lịch ca theo tuần, xác định tài xế đi làm và nhóm nhiệm vụ theo từng ngày. Ví dụ, một ngày có 10 tài xế đi làm có thể bố trí 7 người chạy đơn thường và 3 người trực hỏa tốc.
- **Mỗi tài xế phụ trách một xe công ty cố định.** Cặp tài xế–xe là cơ sở xếp chuyến. Tài xế theo dõi tình trạng, báo sự cố và nhu cầu bảo dưỡng của xe mình phụ trách. Khi lập lịch vẫn phải kiểm tra ca, nghỉ, bảo dưỡng và khả năng phục vụ thực tế của cả hai.
- **Đơn thường đặt trước 17:00 và hẹn lấy ngày mai được đưa vào danh sách xếp lịch ngày mai.** Sau 17:00, Trưởng chi nhánh bắt đầu lập và chốt lịch chuyến thường ngày mai dựa trên lịch ca do Quản lý tài nguyên bố trí. Việc xếp chuyến phụ thuộc vào khung giờ, xe, tài xế và khả năng phục vụ thực tế.
- **Gửi lịch lúc 07:30 ngày chạy.** Hệ thống gửi cho từng tài xế lịch chuyến thường đã chốt và phát hành. Tài xế trực hỏa tốc vào ca ở nhóm chờ điều phối và nhận chuyến phát sinh theo quy tắc hỏa tốc.

### Trình tự vận hành

| Mốc (giờ Việt Nam) | Việc cần làm |
|---|---|
| Khi lập lịch tuần | Quản lý tài nguyên xếp người đi làm và nhóm chạy thường/trực hỏa tốc từng ngày. |
| Sau 16:00 | Hệ thống ngừng nhận đơn hỏa tốc mới. Đơn thường hẹn lấy ngày mai vẫn có thể vào danh sách xếp lịch nếu khách đặt trước 17:00. |
| Sau 17:00 ngày trước | Trưởng chi nhánh lập và chốt lịch chuyến thường cho ngày mai, gồm cả phần việc ngày mai của chuyến đang tiếp diễn. Trưởng chi nhánh duyệt phiên bản kế hoạch. Điều phối viên vận tải hoặc Admin cấp công ty phát hành phiên bản đã duyệt trong ngày trước ngày chạy. |
| 07:30 ngày chạy | Hệ thống gửi thông báo và app hiển thị lịch trong mục Hôm nay. Với chuyến nhiều ngày, lịch đầu ca hiển thị phần việc của ngày đó. Nhóm hỏa tốc thấy trạng thái trực. Khi thiết bị mất mạng, lịch được tải lại khi kết nối. |

- Đề xuất dùng trạng thái **Đã xem** để điều phối biết tài xế đã mở lịch. Quy trình nhận hoặc từ chối chuyến trong 30 giây áp dụng cho hỏa tốc theo điểm 2.
- Nếu sau khi phát hành có tài xế báo nghỉ, xe báo hỏng hoặc dữ liệu thay đổi, điều phối xử lý phần việc bị ảnh hưởng và phát hành phiên bản cập nhật sau khi kiểm tra lại. Thông báo cập nhật cho đúng tài xế, giữ phần công việc và bàn giao đã thực hiện.
- Nếu lịch ngày mai chưa được duyệt hoặc phát hành sau phiên lập lịch buổi tối, cảnh báo cho người phụ trách xử lý. Đến 07:30 chỉ gửi phiên bản đã phát hành.

### Cần chốt

- Có cần tài xế bấm xác nhận lịch thường hay chỉ ghi nhận đã xem.
- Cách cấp xe thay thế khi xe cố định hỏng hoặc bảo dưỡng, và quyền điều động tài xế giữa hai nhóm trong ngày.

### Tiêu chí nghiệm thu khi triển khai

- Đơn thường đặt lúc 16:20 và hẹn lấy ngày mai được đưa vào danh sách xếp lịch ngày mai. Cùng thời điểm đó, hệ thống từ chối tạo đơn hỏa tốc mới. Kiểm tra mốc trước 17:00 cho đơn thường và quy tắc bắt đầu lập lịch sau 17:00.
- Kiểm tra Quản lý tài nguyên xếp ca tuần và Trưởng chi nhánh lập, chốt lịch chuyến thường ngày mai trong phạm vi chi nhánh quản lý.
- Kiểm tra lịch tuần mẫu có 7 tài xế chạy thường và 3 tài xế trực hỏa tốc. Đúng 07:30, hệ thống gửi nội dung theo nhóm và mỗi tài xế chỉ xem lịch của mình. Chuyến mới ở bản nháp hoặc mới duyệt chưa được gửi thành lịch chạy.
- Kiểm tra một chuyến kéo dài nhiều ngày, tài xế mất mạng lúc 07:30, thay đổi sau phát hành, ca nghỉ và xe bảo dưỡng. App tải đúng phiên bản có hiệu lực, việc phát hành lại giữ lịch sử và không tạo phân công trùng.
