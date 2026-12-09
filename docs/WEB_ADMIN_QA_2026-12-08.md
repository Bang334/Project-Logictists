# Kiểm thử Web Admin ngày 08/12/2026

Kiểm tra Chrome trên Web Admin Docker cổng 5174. Các ca có ghi dữ liệu dùng
bản sao PostgreSQL và Redis riêng. Bộ kiểm thử giao nhận chạy với PostgreSQL
riêng và Optimizer thật. Các ca trình duyệt Hub trong repo dùng API mô phỏng.
Thời gian trong báo cáo theo giờ Việt Nam.

## Lỗi nghiệp vụ đã tái hiện

| Mã | Mức độ | Cách kiểm tra | Kỳ vọng | Thực tế và ảnh hưởng |
|---|---|---|---|---|
| WEB-QA-01 | Cao | Điều phối viên lập chuyến thường Sóng Thần → Amata cho 08:00 ngày 09/12. Trưởng chi nhánh duyệt, điều phối viên phát hành. Ngày 08/12, nhân viên kho xác nhận đến rồi gọi lệnh xác nhận rời điểm xuất phát. | Cho chuẩn bị chuyến từ ngày trước. Chỉ ghi xe rời kho khi đến ngày chạy đã chốt. | API trả HTTP 201 và lưu `actualStartTime` lúc 15:45 ngày 08/12. Chuyến sang `IN_PROGRESS`, xe bị ghi nhận đang chạy trước lịch. |
| WEB-QA-02 | Cao | Trong chuyến thử trên, điểm xuất phát và điểm lấy của đơn cùng ở Sóng Thần. Sau khi đã ghi xe rời điểm xuất phát, điều phối viên hủy một đơn vẫn đang được phân bổ, chưa xếp lên xe. | Chặn hủy sau mốc xe rời kho xuất hàng theo BR14. Thao tác phát sinh cần đi theo nghiệp vụ xử lý được phép. | API trả HTTP 201, hủy đơn và đánh dấu các điểm chỉ còn nhiệm vụ của đơn đó là `SKIPPED`. Lịch của chuyến đang chạy đã thay đổi. |

- WEB-QA-01 tái hiện qua API của màn kho trên bản sao. Đối chiếu mốc đã lưu
  trong PostgreSQL. Vị trí xử lý nằm ở [lệnh rời kho của Hub](../backend/src/hub/hub-execution.service.ts).
- WEB-QA-02 tái hiện qua API hủy đơn của Điều phối viên trên bản sao.
  Biên đã kiểm là xe rời điểm xuất phát trước khi xếp đơn tại các điểm lấy
  cùng kho. Vị trí xử lý nằm ở [lệnh hủy đơn Hub](../backend/src/hub/hub-orders.service.ts).
- Quy tắc về mốc hủy nằm ở [BR14 và T09](../KE_HOACH_TMS.md). Chưa thay đổi code ứng dụng trong lượt kiểm thử này.

## Kiểm tra từng vai trò trên Chrome với API demo

| Vai trò | Những gì đã xác minh |
|---|---|
| Admin | Đăng nhập nhanh, đúng ba nhóm menu, mở 10 màn quản trị và tra cứu, tải lại, đăng xuất. Dashboard hiển thị đủ ba chi nhánh, mở chi tiết và quay lại được ở cả ba chi nhánh. |
| Trưởng chi nhánh | Đăng nhập, menu duyệt và tra cứu, mở 9 màn, tải lại, đăng xuất. Dashboard chỉ hiển thị dữ liệu chi nhánh được cấp và báo lỗi khi chọn khoảng thời gian đảo ngược. |
| Điều phối viên | Đăng nhập, đúng menu vận hành, mở 11 màn, tải lại, đăng xuất. Có kết quả điều phối tự động và các màn lập kế hoạch, phát hành, giám sát. |
| Nhân viên kho | Chỉ có menu Kho & giao nhận kiện. Mở kho, tải lại, đăng xuất. Kiểm tra màn hình rộng 390 px, khung trang vừa màn hình. |

Việc mở màn xác minh điều hướng, tải dữ liệu và lỗi hiển thị. Các thao tác
ghi dữ liệu đã được kiểm tra ở các ca bên dưới.

- Giả lập mất kết nối riêng cho thống kê chi nhánh trong Chrome. Dashboard
  báo đang hiển thị dữ liệu cũ và phục hồi khi chọn **Thử lại**.
- Nhân viên kho mở đường dẫn màn **Phát hành chuyến** nhận thông báo thiếu
  quyền, sau đó quay về trang kho được.

## Phối hợp vai trò và ngoại lệ đã kiểm

- Admin tạo và sửa khách hàng qua giao diện với API thật. Biểu mẫu chặn
  lưu thiếu trường bắt buộc. Tìm lại được bản ghi đã sửa sau khi tải lại.
- API quản trị đạt các ca tạo tài khoản gắn kho, chặn mật khẩu ngắn, gửi
  lại cùng mã lệnh tạo, cập nhật hồ sơ, khóa, chặn đăng nhập khi đang khóa,
  mở khóa và đăng nhập lại.
- Điều phối viên tối ưu theo đợt bằng Valhalla và Optimizer thật, áp dụng
  phương án gồm ba đơn vào một chuyến. Hệ thống chặn phát hành trước khi
  duyệt và chặn duyệt sai phiên bản. Trưởng chi nhánh duyệt bộ dự toán
  rồi điều phối viên phát hành được.
- Kho Sóng Thần xuất kiện, kho Amata lập và xác nhận phiếu nhận. Sau ca
  hủy để tái hiện WEB-QA-02, hai đơn còn lại với sáu kiện đã giao xong.
  Điều phối viên kết thúc được chuyến sau khi đủ mốc và phân công tài xế
  ở trạng thái đã nhận chuyến. Mốc nhận chuyến được thiết lập bằng dữ liệu
  QA để mô phỏng đầu vào Mobile. Trước đó API đã chặn kết thúc nếu tài xế
  chưa nhận chuyến hoặc còn điểm chưa xử lý.
- Gửi lại cùng mã lệnh rời kho trả kết quả đã ghi. Gửi một lệnh mới cho
  mốc rời kho đã có bị chặn. Ca tích hợp `departure-shared` đạt với chuyến
  nhiều đơn và kiểm tra đối soát chi phí.
- Điều phối viên ghi chi phí cầu đường 125.000 đồng. Trưởng chi nhánh duyệt.
  Admin truy xuất được khoản thực chi và dự toán tối ưu 511.581 đồng, với
  các khoản nhiên liệu cơ bản, phụ phí tải, lương phân bổ và tiền chuyến tài xế.
  API Dashboard trả cùng số dự toán và thực chi cho Miền Nam khi xem bằng
  Admin và Trưởng chi nhánh, trong cùng kỳ lọc. Mẫu này chưa có tiền thực thu.
- Bộ giao nhận PostgreSQL đạt các ca xác nhận xe đến/rời, dùng xe đang ở
  kho khác, phê duyệt dùng xe liên chi nhánh, điều phối đồng thời, xếp dỡ 3D,
  thiếu kiện, từ chối nhận, xe hỏng, chuyển tải, hủy trước khởi hành và
  các ca thao tác đồng thời khi hủy.

## Kết quả bộ tự động

- **Playwright Hub, API mô phỏng:** 18 đạt, gồm các luồng lọc đơn, đổi hiệu
  lực tuyến, phiếu nhận kho, đến/rời kho, sự cố, chuyển tải và hủy.
- **PostgreSQL và Optimizer thật:** toàn bộ 19 ca con của suite giao nhận
  đạt. Suite phân quyền bốn vai trò qua HTTP có bộ tạo dữ liệu thử bị chặn
  bởi ràng buộc tỉnh của kho (`HUB_PROVINCE_UNKNOWN`). Bốn vai trò đã được
  xác minh riêng trên Chrome và API demo. Ca Hub Finish cấp API đạt sau
  khi bổ sung hai quyền tài xế vào dữ liệu thử.
- **Vitest frontend:** 163 đạt, 2 thất bại. Ca mô phỏng tuyến vẫn tìm câu
  báo lỗi cũ nhắc Mapbox. Ca so sánh hai phương án theo đợt hết thời gian
  khi chạy cả bộ và đạt khi chạy lại nhóm liên quan.
- **Jest backend:** 359 đạt, 5 thất bại, 19 bỏ qua. Các ca thất bại nằm ở
  cấu hình chính sách chi nhánh, hợp đồng lịch tài xế demo và phân quyền
  tách đơn chưa lấy. Các kết quả này cần được phân tích ở mức test và code.

### Chạy lại sau khi cập nhật bộ kiểm thử

- **Vitest frontend:** 17/17 ca đạt trong hai file điều phối tự động.
  Ca mô phỏng tuyến đã dùng thông báo lỗi hiện tại. Ca so sánh phương án
  theo đợt đạt với giới hạn 45 giây hiện có.
- **Jest backend:** 19/20 ca đạt trong ba file liên quan. Đã cập nhật dữ
  liệu thử mức phạt giao trễ, phản hồi lịch demo và vai trò điều phối viên.
  Ca cấu hình giới hạn chuyến/ngày và mức phạt đơn chưa xếp (BE-01) vẫn
  thất bại và được tạm gác.
- **BE-02, kiểm tra bổ sung trên PostgreSQL QA:** Khi tăng ngày ân hạn từ
  5 lên 6 mà bỏ trống mức phạt trong yêu cầu, cả chi nhánh và cấu hình
  hiệu lực giữ 150.000 đồng/ngày. Khi gửi mức mới, cả hai cùng cập nhật
  180.000 đồng/ngày. Phiên bản cũ trả HTTP 409 và giữ nguyên số tiền.
- **BE-03 và BE-04, ngân sách lịch tài xế demo:** Test đi qua
  `SettingsService` với dữ liệu cũ 0 giây và 180 giây, cùng trần 120 giây.
  Phản hồi trả 76 giây tìm kiếm và trần 120 giây. Các lệnh tạo lượt và tối
  ưu lại gửi trần 120 giây cho Optimizer. PostgreSQL hiện tại chặn lưu
  hai giá trị cũ cùng trần 120 giây. Khi chạy API thật trên QA với hai
  giá trị lưu hợp lệ 1 và 110 giây, kết quả vẫn là 76/120 giây.
  Đã build lại container Optimizer và xác nhận API demo trả HTTP 200,
  đọc được bộ lịch hiện tại có 500 đơn. Jest đạt 5/5, Vitest đạt 7/7
  trong hai file liên quan.

## Kiểm thử lại luồng demo sau khi cập nhật Docker

- Chrome trên cổng 5174 mở được trang làm việc của cả bốn vai trò. Admin
  thấy đủ ba chi nhánh. Điều phối viên mở được kết quả liên kho đã lưu
  và bản đồ lộ trình.
- **WEB-QA-03:** Đăng nhập bằng Điều phối viên rồi truy cập
  `/demo-lich-tai-xe`. Web báo thiếu quyền truy cập. Cùng vai trò gọi
  được API lịch tài xế và tạo được job. Trang đã có trong ứng dụng,
  nhưng bộ định tuyến theo vai trò chưa cho phép đường dẫn này.
- Job lịch tài xế ngày 1 đọc bộ 500 đơn, 2.542 kiện. Optimizer chọn
  320 ứng viên, hoàn tất sau khoảng 399 giây, trả ba phương án và áp
  dụng được phương án #1 qua API. Phương án #1 xếp lịch 320 đơn trên
  28 chuyến, với 74 đơn giao đủ trong ngày đầu. Ca này dùng trần 600 giây
  và ngân sách tìm kiếm 378 giây.
- Luồng liên kho chạy lại với hai đơn QA được nhập kho qua API. Valhalla
  và Optimizer xếp cả hai đơn vào một chuyến. Hệ thống chặn phát hành
  trước khi duyệt, chặn duyệt sai phiên bản, rồi cho phát hành kế hoạch
  đã duyệt.
- **WEB-QA-01 và WEB-QA-02 vẫn tái hiện.** Chuyến hẹn 08:00 ngày 09/12
  lưu mốc xe rời Sóng Thần lúc 17:10 ngày 08/12 và chuyển sang
  `IN_PROGRESS`. Sau đó hệ thống vẫn hủy được một đơn chưa xếp của
  chuyến. Cả hai lệnh đều trả HTTP 201.
- Đơn còn lại được giao đủ hai kiện. Kho xác nhận đến, xuất, nhận và
  rời theo trình tự. Điều phối viên kết thúc được chuyến khi đã đủ
  mốc và có trạng thái nhận chuyến của tài xế từ dữ liệu QA. Điều phối
  viên ghi phí cầu đường, Trưởng chi nhánh duyệt và Admin đọc lại được.
  Chrome trên môi trường QA hiển thị khoản cầu đường 125.000 đồng đã
  xác nhận, kể cả sau khi tải lại trang.

## Sửa và kiểm chứng ba lỗi demo

- **WEB-QA-01:** Kho vẫn có thể xác nhận xe đến trước giờ chạy. Lệnh rời
  kho đầu tiên trước giờ kế hoạch trả HTTP 409 với
  `HUB_TRIP_DEPARTURE_TOO_EARLY`. Sau khi tới giờ chạy, cùng mã lệnh
  có thể thử lại và ghi mốc bình thường.
- **WEB-QA-02:** API từ chối hủy đơn chưa xếp sau khi xe đã ghi nhận rời
  kho xuất hàng đó, kể cả khi mốc rời nằm ở điểm kho xuất phát liền trước
  nhiệm vụ lấy. Chặn hủy giữ nguyên trạng thái, phiên bản chuyến và phân
  bổ của đơn. Luồng dỡ và nhận lại kiện tại điểm lấy, cạnh tranh giữa
  hủy và rời kho, và ghi sự kiện rời kho cho nhiều đơn đều đã qua kiểm tra.
- **WEB-QA-03:** Điều phối viên có quyền lập kế hoạch mở được **Demo lịch
  tài xế** từ menu và URL trực tiếp. Chrome trên Docker cổng 5174 tải bộ
  500 đơn và giữ trang sau khi tải lại. Ba vai trò còn lại vẫn theo
  phạm vi trước đó.
- Kết quả chạy lại gồm **20 ca tích hợp PostgreSQL và Optimizer thật**,
  **19 ca Jest backend** và **12 ca Vitest frontend** đạt. Bản demo
  Docker cổng 5174 đã chạy API và Web với image mới.

## Kiểm thử mở rộng sau khi sửa ba lỗi demo

| Mã | Mức độ | Cách kiểm tra và kết quả |
|---|---|---|
| WEB-QA-04 | Cao, chặn demo đầu cuối | Tạo và phát hành chuyến QA cho tài xế mẫu chưa có tài khoản liên kết. Khi tới giờ kế hoạch, kho vẫn ghi được xe rời với phân công `ASSIGNED`. Sau khi giao đủ cả hai đơn và xác nhận tới kho kết thúc, Điều phối viên nhận HTTP 409 `HUB_PRIMARY_DRIVER_NOT_ACCEPTED`. Chuyến còn `IN_PROGRESS`, xe còn `ON_TRIP`. Ca này giữ nguyên phân công thực tế từ lúc phát hành, chỉ đặt mốc kế hoạch đã tới trên QA để thử khởi hành. |
| WEB-QA-05 | Trung bình | Admin mở **Quản lý chi nhánh → Chi tiết / sửa** và đổi địa chỉ. Trên Docker không dùng Mapbox, form không lấy được gợi ý, bản đồ yêu cầu token và màn sửa không có hai ô vĩ độ, kinh độ. Trình duyệt gửi nội dung cập nhật thiếu tọa độ. Gửi cùng dạng cập nhật sang QA trả HTTP 400 vì backend vẫn cần Mapbox để định vị. |
| WEB-QA-06 | Trung bình, hiển thị giờ | Trong phiên trình duyệt mới, mở **Điều phối tự động** có phương án cũ được khôi phục. Giao diện hiển thị 17:49 ngày 08/12 và gửi giờ hiện tại khi bấm **Tối ưu theo đợt**. Trên QA, yêu cầu cùng chế độ sau 17:00 lập chuyến 08:00 ngày 09/12 đúng ca làm việc. Giờ giao diện hiển thị lúc gửi khác giờ khởi hành backend áp dụng. |
| WEB-QA-07 | Trung bình, mất theo dõi tiến độ | Trong **Demo lịch tài xế → Ngày 2**, một lần hỏi trạng thái qua API trả HTTP 504. Gọi lại ngay bằng cùng mã job được HTTP 200 và `RUNNING` ở 78%. Vòng theo dõi trên web dừng ở lỗi GET đầu tiên. Khi tiếp tục hỏi trạng thái, cùng job đạt `SUCCEEDED` sau 467,6 giây. Áp dụng phương án thành công trên QA, giữ cả 74 đơn đã hoàn tất ngày 1; kết quả có 186 đơn hoàn tất và 105 đơn còn chờ. |

Ca khởi hành sớm được kiểm lại và tiếp tục trả `HUB_TRIP_DEPARTURE_TOO_EARLY`.
Trên Docker cổng 5174, yêu cầu ghi từ phép thử trình duyệt được chặn trước
khi đến API. Các ca ghi dữ liệu vận hành sử dụng PostgreSQL QA.

## Kiểm chứng sau khi sửa WEB-QA-04 đến WEB-QA-07

- **WEB-QA-04:** Tài xế chính nhận chuyến liên kho qua API có kiểm tra phiên bản và khóa chống lặp. PostgreSQL QA xác nhận tài xế khác bị chặn, hai yêu cầu lặp chỉ ghi một sự kiện, Điều phối viên kết thúc được sau khi tài xế nhận. Chuyến đã đến kho cuối và thiếu bước nhận cũng được kiểm qua API. Chrome kiểm tra nút kết thúc đổi từ vô hiệu hóa sang có thể thao tác sau khi tải trạng thái mới. Docker demo có 8 tài khoản tài xế liên kết.
- **WEB-QA-05:** Chrome với PostgreSQL QA báo thiếu tọa độ khi đổi địa chỉ, lưu được địa chỉ với tọa độ nhập tay và đọc lại cả hai tọa độ sau khi tải lại. Bản chạy Valhalla ẩn thao tác bản đồ Mapbox trong form này.
- **WEB-QA-06:** Khi khôi phục phương án cũ, thời điểm yêu cầu còn hiệu lực được giữ. Nếu thiếu hoặc đã qua, lượt mới mặc định 08:00 ngày mai. Regression test kiểm tra mốc sớm nhất của phương án đang xem được hiển thị riêng từ backend. Chrome trên Docker sau 17:00 khôi phục phương án đã tính, hiển thị 08:00 ngày 09/12 và gửi đúng mốc đó khi chọn tối ưu theo đợt. Phương án thử trên Docker không được áp dụng thành chuyến.
- **WEB-QA-07:** Kiểm thử mô phỏng HTTP 504 giữa các lần hỏi trạng thái. Web hỏi lại cùng mã job và nhận kết quả, dừng khi lỗi kéo dài hoặc phiên bị hủy. Phản hồi 403 dừng ngay.
- **Kết quả:** 24 ca Vitest, 18 ca Chrome Hub dùng API mô phỏng, ca Chrome cập nhật chi nhánh trên PostgreSQL QA và ca tích hợp Hub Driver đạt. Hai suite Jest trực tiếp đạt. Suite Settings còn một ca tồn tại về việc truyền cấu hình sang optimizer.

## Kiểm thử mở rộng sau khi sửa WEB-QA-04 đến WEB-QA-07

| Mã | Mức độ | Kết quả tái hiện |
|---|---|---|
| WEB-QA-08 | Cao, chặn luồng nhận chuyến | Trên PostgreSQL QA, hai tài xế Đà Nẵng có ca vẫn được API trả trong danh sách khả dụng dù chưa có tài khoản liên kết. Optimizer thật chọn một tài xế, tạo được phương án một chuyến và không bỏ đơn. Trưởng chi nhánh duyệt và Điều phối viên phát hành thành công. PostgreSQL ghi `DISPATCHED`, phân công `ASSIGNED`, `responded_at` trống và tài xế chính có `userId` trống. Chrome hiển thị **Chờ tài xế chính xác nhận nhận chuyến**, trong khi tài xế này không thể đăng nhập để thực hiện. [Danh sách tài xế khả dụng](../backend/src/drivers/drivers.service.ts) · [Kiểm tra trước phát hành](../backend/src/trips/trips.service.ts) |
| WEB-QA-09 | Trung bình, ghi đè giờ nhập | Trên Chrome với Docker demo, giữ lại phản hồi HTTP thật của phương án cũ trong lúc Điều phối viên chọn và xác nhận **10/12/2026 10:30**. Khi trả phản hồi, ô giờ đổi về **09/12/2026 08:00**. Ca này chỉ thao tác trên biểu mẫu. [Khôi phục phương án](../frontend/src/pages/AutomaticDispatchPage.tsx) |
| WEB-QA-10 | Trung bình, tiếp tục tính sau khi bấm dừng | Trên Chrome với QA và Optimizer thật, bắt đầu **Tối ưu Ngày 2** với trần 40 giây rồi bấm **Dừng tính lịch ngày 2**. Thẻ tiến độ biến mất. Web chỉ gửi lệnh tạo job. API trạng thái của cùng job vẫn trả `RUNNING`, sau đó `SUCCEEDED` sau 38 giây. Phương án Ngày 2 thử nghiệm không được áp dụng. [Xử lý nút dừng trên web](../frontend/src/pages/DriverScheduleDemoPage.tsx) · [API job Ngày 2](../backend/src/trips/trips.controller.ts) |
| WEB-QA-11 | Thấp, lỗi nội dung | Với cùng chuyến QA thật ở trạng thái `PLANNED`, thử phát hành trước khi Trưởng chi nhánh duyệt. API chặn đúng bằng HTTP 409 nhưng trả thông báo tiếng Việt chứa nhiều dấu hỏi, ví dụ “K? ho?ch c?n ???c Tr??ng chi nh?nh…”. Màn Phát hành chuyến hiển thị thông báo từ API. [Điều kiện phát hành](../backend/src/trips/trips.service.ts) · [Thông báo trên Web](../frontend/src/pages/DispatchPage.tsx) |

Các ca đối chứng đạt. Điều phối viên Miền Nam nhận HTTP 404 khi mở chuyến QA
Đà Nẵng. Chuyến QA vừa tạo đã được hủy trước khi rời kho. Cấu hình ngân sách
tối ưu trên QA đã được khôi phục sau ca kiểm nút dừng.

## Kiểm chứng sau khi sửa WEB-QA-08 đến WEB-QA-11

- **WEB-QA-08:** Danh sách Web và đầu vào tối ưu liên kho chỉ nhận tài xế có tài khoản hoạt động với đúng quyền tại chi nhánh. Backend kiểm tra khi lưu, sửa, áp dụng, duyệt và phát hành. Trên PostgreSQL QA, Đà Nẵng có hai tài xế khả dụng theo danh mục nhưng không đủ điều kiện lập chuyến liên kho khi thiếu liên kết. Khi liên kết một tài xế, Optimizer thật xếp được một chuyến. Khóa tài khoản trước duyệt và thu hồi quyền trước phát hành đều trả HTTP 409 `HUB_DRIVER_ACCOUNT_REQUIRED`. Khôi phục cấp quyền thì phát hành thành công.
- **WEB-QA-09:** Chrome trên Docker giữ nguyên **10/12/2026 10:30** sau khi phản hồi trễ của phương án cũ được trả và phương án đã khôi phục.
- **WEB-QA-10:** Chrome gửi yêu cầu hủy lúc Optimizer thật đang giải Ngày 2. Job trả `CANCEL_REQUESTED` rồi `CANCELLED`, thời gian ghi nhận khoảng một giây trên QA và không có phương án để áp dụng. Bộ Python kiểm tra thêm hủy đúng chủ, lệnh hủy lặp, giữ nguyên snapshot và chạy lại sau khi hủy.
- **WEB-QA-11:** API trên PostgreSQL QA trả HTTP 409 `TRIP_PLAN_APPROVAL_REQUIRED` với thông báo **Trưởng chi nhánh cần duyệt phiên bản kế hoạch hiện tại trước khi phát hành chuyến.**
- **Kiểm tra tự động:** 20 ca tích hợp giao nhận với PostgreSQL và Optimizer thật, 33 ca Jest, 16 ca Vitest, 2 ca Python về job Ngày 2 và 8 ca T21–T27 đạt. Docker Web, API và Optimizer đã cập nhật. Kiểm tra sau cập nhật thấy đủ bốn bản lịch demo đã lưu trước khi thay container.

## Kiểm thử mở rộng sau khi sửa WEB-QA-08 đến WEB-QA-11

| Mã | Mức độ | Ca tái hiện và ảnh hưởng |
|---|---|---|
| WEB-QA-12 | Cao, sai giờ điều phối | Mở **Điều phối tự động** ở cùng chi nhánh Miền Nam trên Chrome với múi giờ `Asia/Ho_Chi_Minh` và `UTC`. Cả hai hiển thị **09/12/2026 08:00**. Chrome giờ Việt Nam gửi `2026-12-09T01:00:00.000Z`, đúng 08:00 tại chi nhánh. Chrome ở UTC gửi `2026-12-09T08:00:00.000Z`, tức **15:00 tại chi nhánh**. Đã chặn hai yêu cầu trước khi ghi vào API demo. Bộ chọn giờ dùng múi giờ của máy và chuyển thẳng sang ISO khi gửi. [Giờ khởi hành yêu cầu](../frontend/src/pages/AutomaticDispatchPage.tsx#L571) |
| WEB-QA-13 | Trung bình, mất quyền theo dõi và dừng từ màn đang mở | Trên Chrome với PostgreSQL QA và Optimizer thật, chạy Ngày 2 rồi tải lại khi job đang tính. Sau **Tiếp tục lượt trước**, Web chỉ hiện lượt Ngày 1 đã lưu và nút **Tối ưu ngày 2**. API vẫn trả `RUNNING` cho job cũ, trong khi Web mất tiến độ và nút dừng. Bấm tối ưu lại cùng dữ liệu mới nhận lại đúng mã job và dừng được. [Dữ liệu khôi phục trên Web](../frontend/src/pages/DriverScheduleDemoPage.tsx#L28) |
| WEB-QA-14 | Trung bình, khó đối chiếu kiện khi sửa phiếu | Lấy một kiện hàng chờ nhận ở Sóng Thần, dùng API thật tạo phiếu nháp rồi mở **Phiếu kiểm đếm → Sửa kiểm đếm** trên Chrome. Tiêu đề hiện UUID nội bộ thay mã kiện trên tem và cả bốn số đo bản khai hiện dấu hỏi. Trước đó API hàng chờ nhận có mã và số đo. Nhân viên kho mất dữ liệu đối chiếu khi quay lại hoàn tất phiếu. [Dữ liệu mở form sửa](../frontend/src/pages/WarehousesPage.tsx#L125) |
| WEB-QA-15 | Trung bình, danh sách phiếu bị cũ | Chrome đang mở **Phiếu kiểm đếm** và đã đăng ký nhận cập nhật của kho. Tạo phiếu nháp qua một yêu cầu API khác cùng kho. Sau 4,6 giây, phiếu chưa xuất hiện. Bấm **Tải lại phiếu** thì xuất hiện, và khi gọi API hủy cùng phiếu, Chrome tự đổi sang `CANCELLED`. Backend đang thông báo sự kiện khi hủy, còn lệnh tạo nháp chưa phát sự kiện cập nhật kho. [Lệnh tạo phiếu](../backend/src/hub/warehouses.service.ts#L289) |

Các thao tác ghi chỉ chạy trên PostgreSQL QA. Đã hủy phiếu nháp và job Ngày 2
dùng để kiểm thử. Ngân sách mô phỏng QA trở lại 600 giây, trong đó ngân sách
tìm kiếm là 378 giây.

## Kiểm chứng sau khi sửa WEB-QA-12 đến WEB-QA-15

- **WEB-QA-12:** Web hiển thị và diễn giải giờ yêu cầu theo múi giờ chi nhánh. Chrome chạy với `UTC` và `Asia/Ho_Chi_Minh` đều hiển thị 08:00 ngày 09/12/2026 và gửi `2026-12-09T01:00:00.000Z`. Ca thử kiểm nội dung yêu cầu trước khi gửi đến API.
- **WEB-QA-13:** Trên Chrome với Optimizer thật, tải lại trong lúc job đang `RUNNING` rồi bấm **Tiếp tục lượt trước**. Web truy vấn lại đúng mã job, hiển thị nút dừng và nhận trạng thái `CANCELLED` sau khi bấm dừng. Toàn bộ ca chỉ gửi một yêu cầu tạo job. Kiểm thử frontend xác nhận phương án đã tính xong vẫn xem lại và chờ người dùng áp dụng.
- **WEB-QA-14:** Mở lại phiếu nháp từ PostgreSQL QA thấy đúng mã kiện trên tem và bản khai **550 × 400 × 300 mm, 12.000 g**. Số đo thực tế vẫn thuộc trường kiểm đếm riêng.
- **WEB-QA-15:** Chrome có kết nối Socket.IO tự cập nhật danh sách sau khi yêu cầu khác tạo phiếu, sửa nội dung và hủy. Ba lệnh đi qua API thật và dữ liệu QA.
- **Kiểm tra tự động và Docker:** 31 ca Vitest ở múi giờ UTC và 20 ca Jest của Hub đạt. Web và API Docker đã được cập nhật và qua kiểm tra sức khỏe. Ca đối chiếu múi giờ cũng đạt trên Docker sau cập nhật.
- **Phát hiện ngoài phạm vi sửa:** Trong lúc chạy đồng thời các ca Chrome và API, một yêu cầu đăng nhập nhanh trả HTTP 503. Log backend ghi PostgreSQL `40P01` trong `AuthService.limitLogin`. Ca dùng cùng tài khoản chạy lại tuần tự đạt.

## Kiểm thử mở rộng sau khi sửa WEB-QA-12 đến WEB-QA-15

| Mã | Mức độ | Ca tái hiện và ảnh hưởng |
|---|---|---|
| WEB-QA-16 | Trung bình, kẹt khi lưu phiếu nháp | Trên Chrome, nhân viên kho mở phiếu nháp ở phiên bản `1` và nhập ghi chú. Một yêu cầu API khác cùng kho lưu ghi chú khác, nâng phiếu lên phiên bản `2`. Sau khi Web nhận cập nhật danh sách, cả hai lần bấm **Lưu phiếu kiểm đếm** trong hộp thoại đang mở vẫn gửi phiên bản `1` và nhận HTTP 409. Nội dung người khác lưu được giữ đúng. Hộp thoại giữ ghi chú đang nhập nhưng thiếu cách tải phiên bản mới ngay tại chỗ. Đóng và mở lại thấy ghi chú phiên bản `2`, còn ghi chú chưa lưu mất khỏi biểu mẫu. [Lưu và báo lỗi trong biểu mẫu](../frontend/src/components/WarehouseReceiptForm.tsx#L49) · [Phiên bản phiếu khi mở hộp thoại](../frontend/src/pages/WarehousesPage.tsx#L228) |
| WEB-QA-17 | Trung bình, chậm bàn giao giữa hai vai trò | Điều phối viên Đà Nẵng mở **Phát hành chuyến** trước khi Trưởng chi nhánh duyệt kế hoạch. Sau khi API xác nhận đúng phiên bản đã duyệt, màn hình vẫn chưa hiện chuyến sau 5,2 giây. Bấm **Tải lại** thì chuyến xuất hiện và phát hành thành công. Bước duyệt ghi lịch sử nhưng thiếu sự kiện cập nhật mà màn Phát hành đang lắng nghe. [Lệnh duyệt chuyến](../backend/src/trips/trips.service.ts#L1573) · [Cập nhật danh sách phát hành](../frontend/src/pages/DispatchPage.tsx#L189) |
| WEB-QA-18 | Trung bình, hiển thị sai giờ kho trên máy dùng múi giờ khác | Mở cùng điểm **Lấy hàng** trong tab **Chuyến tại kho** bằng Chrome với hai múi giờ. API trả `2026-12-09T01:00:00.000Z`. Chrome ở `Asia/Ho_Chi_Minh` hiện **08:00 ngày 09/12/2026**, còn Chrome ở `UTC` hiện **01:00 cùng ngày**. Lịch lưu đúng. Ô hiển thị dùng múi giờ của máy thay cho múi giờ kho. [Hiển thị giờ điểm dừng](../frontend/src/pages/WarehousesPage.tsx#L92) |

Đã chạy ba ca trên Chrome với API và PostgreSQL QA. Optimizer thật tạo được
phương án một chuyến Đà Nẵng. Thử phát hành trước duyệt trả HTTP 409
`TRIP_PLAN_APPROVAL_REQUIRED`, phát hành sau duyệt thành công. Phiếu nháp và
chuyến thử đã được hủy qua API, tài khoản tài xế thử đã được gỡ liên kết và
vô hiệu hóa. Docker demo tiếp tục phục vụ với dữ liệu sẵn có.

## Kiểm chứng sau khi sửa WEB-QA-16 đến WEB-QA-18

- **WEB-QA-16:** Sau HTTP 409, **Tải bản mới** giữ nội dung đang nhập, cập nhật các mục người dùng chưa sửa và hiện giá trị đã lưu nếu hai người sửa cùng nội dung. Ca Chrome trên PostgreSQL QA lưu lại bằng phiên bản `2`, đọc được ghi chú của người sửa cùng với tên người bàn giao đã được cập nhật từ yêu cầu khác ở phiên bản `3`. Sau khi phiếu bị hủy từ phiên khác, form giữ ghi chú để đối chiếu và khóa lưu.
- **WEB-QA-17:** Lệnh duyệt lưu thông báo trong cùng transaction. Màn Phát hành đăng ký nhận cập nhật theo chi nhánh và nạp lại dữ liệu sau khi kết nối. Chrome nhận thông báo và tự thấy chuyến Đà Nẵng sau khi Trưởng chi nhánh duyệt. Gọi duyệt lại cùng phiên bản vẫn chỉ có một sự kiện. PostgreSQL QA chặn phát hành trước duyệt và cho phép phát hành sau duyệt.
- **WEB-QA-18:** Tab **Chuyến tại kho** dùng múi giờ của kho cho ba mốc giờ. Với cùng dữ liệu QA, Chrome ở `UTC` và `Asia/Ho_Chi_Minh` đều hiện **08:00 ngày 09/12/2026**. Bộ kiểm thử trình duyệt kiểm tra thêm giờ thực đến và thực rời.
- **Bộ kiểm thử:** 37 ca Jest, 20 ca Playwright Hub với API mô phỏng và 2 ca Vitest về màn Phát hành đạt. Build, typecheck frontend và lint các tệp ứng dụng đã sửa đạt.
- **Docker demo:** Đã cập nhật Web cổng `5174` và API cổng `4001`. Cả hai container qua kiểm tra sức khỏe. Chrome đăng nhập Nhân viên kho và Điều phối viên, mở đúng màn hình và đăng ký được thông báo Socket.IO cho kho hoặc chi nhánh tương ứng. Các thao tác thử phiếu và chuyến chạy trên PostgreSQL QA.

## Kiểm thử và sửa lỗi tiếp theo

| Mã | Kết quả |
|---|---|
| WEB-QA-19 | Sửa bước dọn bộ đếm đăng nhập hết hạn sau ca HTTP 503 được ghi nhận ở đợt trước. PostgreSQL bỏ qua các bộ đếm đang được yêu cầu khác cập nhật và chỉ dọn theo lô. Ca tích hợp kiểm tra giới hạn vẫn áp dụng khi có yêu cầu đồng thời, tự hết hạn, xóa bộ đếm cũ và giữ bộ đếm đang hiệu lực. Chrome đăng nhập nhanh đồng thời bằng bốn vai trò trên QA và Docker demo, cả bốn trả HTTP 200 và mở đúng màn hình sau khi tải lại. [Bộ đếm đăng nhập](../backend/src/auth/auth.service.ts#L68) |
| WEB-QA-20 | Chrome trên bản Valhalla từng hiển thị Mapbox và mô tả chỉ xếp không chồng ở màn đăng nhập. Đã sửa nội dung đăng nhập và điều phối để phản ánh lộ trình và bố trí xếp dỡ đang dùng. Chrome kiểm tra lại bản demo. Ca nhập thủ công chặn khi thiếu mật khẩu và gửi đúng một yêu cầu khi điền đủ. [Màn đăng nhập](../frontend/src/pages/LoginPage.tsx) · [Màn điều phối](../frontend/src/pages/DispatchPage.tsx) |
| WEB-QA-21 | Admin mở **Tra cứu đơn vận tải → Chi tiết** trên Docker demo và gặp thông báo thiếu khóa Mapbox. Trang chi tiết nay dùng chung bản đồ và API định tuyến. Chrome trên PostgreSQL QA và Docker demo nhận HTTP 200 và hình học đường bộ từ Valhalla, hiển thị hai điểm và cự ly 22,9 km cho đơn mẫu. Khi API định tuyến lỗi, chi tiết đơn vẫn giữ các điểm đã lưu. [Chi tiết đơn](../frontend/src/components/OrderDetailDrawer.tsx) |

- **Phân quyền, duyệt chuyến và chi phí:** Cập nhật các mẫu dữ liệu QA theo danh mục kho và ràng buộc PostgreSQL. 11 ca tích hợp đạt, gồm phạm vi tài khoản và kho, duyệt đúng phiên bản và đối chiếu tổng công ty với chi nhánh. Ca báo cáo chi phí chạy lại liên tiếp hai lần đạt. Bộ đăng nhập và phạm vi PostgreSQL đạt 21 ca.
- **Giao nhận, giám sát và hủy:** 20 ca giao nhận trên PostgreSQL QA khởi tạo từ schema-only, với Optimizer thật, đạt. Ca Hub Driver và Shop Auth cũng đạt. 20 ca Playwright Hub với API mô phỏng đạt. Lượt chạy dùng chung dữ liệu QA cũ có lẫn đơn sẵn sàng, lịch tài xế và chi phí từ những lần chạy trước.
- **Hồi quy frontend:** Toàn bộ 172 ca Vitest hiện có đạt khi chạy lại. Hai ca mới về tuyến đường trong chi tiết đơn đạt khi chạy riêng, gồm có tuyến hợp lệ và lỗi định tuyến.
- **Docker demo:** Web và API đã build và qua kiểm tra sức khỏe trên cổng `5174` và `4001`. QA sử dụng cơ sở dữ liệu riêng.
- **Còn tạm gác:** BE-01 vẫn tái hiện trong bộ Jest. Yêu cầu gửi Optimizer còn thiếu giới hạn số chuyến/ngày và dùng mức phạt đơn chưa xếp mặc định thay cho cấu hình bài thử.

## Kiểm thử bổ sung các tình huống ngoài luồng chính

Kết quả 19 ca, 17 đạt và 2 lỗi mới. Kiểm thử trình duyệt dùng Chrome với API QA, có giả lập mất phản hồi HTTP, lỗi dịch vụ và gián đoạn Socket.IO ở phía trình duyệt.

| Mã | Kết quả tái hiện trên Chrome và PostgreSQL QA |
|---|---|
| WEB-QA-22 | **Trùng phiếu nháp sau khi tải lại.** Yêu cầu tạo phiếu được API lưu và trả HTTP 201. Chrome bị chặn nhận phản hồi. Lưu lại ngay trong hộp thoại gửi cùng mã lệnh và trả về cùng phiếu. Khi tải lại trang và nhập lại cùng kiện, cùng ghi chú, Web gửi mã lệnh mới. Đọc lại API thấy hai phiếu `DRAFT` cho cùng dữ liệu. Ca này dừng ở phiếu nháp. [Mã lệnh của thao tác Web](../frontend/src/utils/useHubResource.ts#L19) · [Tạo phiếu kho](../backend/src/hub/warehouses.service.ts#L300) |
| WEB-QA-23 | **URL cũ làm kẹt danh sách Giám sát chuyến.** Mở `/trips?tab=history` bằng Điều phối viên. Web chuyển cả tham số `tab` sang API và nhận HTTP 400. Nút **Thử lại** gửi lại tham số đó và tiếp tục nhận 400. Mở `/trips` thì danh sách tải được. [Tham số truy vấn danh sách](../frontend/src/pages/TripMonitoringPage.tsx#L133) |

- **Phiên và URL đã đạt:** Khi yêu cầu khôi phục phiên mất kết nối, Web ẩn nội dung nghiệp vụ và **Thử lại** mở lại phiên. Liên kết đến chuyến không còn tồn tại trả HTTP 404, rồi **Quay lại danh sách** tải bình thường. Ngày lỗi trong URL Dashboard bị chặn trước khi gửi và sửa lại được trong ô ngày giờ.
- **Dữ liệu trả về đã đạt:** Khi hai API chi tiết và lịch sử chuyến trả hai phiên bản khác nhau, Web ẩn dữ liệu không đồng nhất và tải lại được. Khi API định tuyến trả HTTP 503, chi tiết đơn vẫn hiện dữ liệu điểm lấy và giao, không hiển thị cự ly thay thế.
- **Kết nối kho đã đạt:** Khi API hàng chờ nhận trả HTTP 503, **Thử lại** khôi phục danh sách. Khi Socket.IO mất kết nối, **Tải lại phiếu** lấy dữ liệu qua HTTP. Khi Socket.IO kết nối lại, danh sách tự lấy phiếu phát sinh trong lúc gián đoạn.
- **Phiếu kho đã đạt:** Hồ sơ còn kiện `PENDING` bị chặn xác nhận bằng HTTP 409. Lặp mã kiện, kiện hư thiếu lý do, thiếu một kích thước, cân nặng vượt miền lưu trữ hoặc lẫn kiện không hợp lệ đều nhận HTTP 400 và không tạo phiếu. Cùng mã lệnh với dữ liệu đã đổi và hủy bằng phiên bản cũ đều trả HTTP 409, giữ bản nháp ban đầu.

Các ca cần ghi dữ liệu chạy trên PostgreSQL QA riêng. Cả 6 phiếu nháp thử được hủy qua API và đã kiểm tra lại trạng thái `CANCELLED`. Lượt này ghi nhận kết quả kiểm thử, chưa thay đổi mã ứng dụng.

## Kiểm chứng sau khi sửa WEB-QA-22 và WEB-QA-23

- **WEB-QA-22:** Web giữ mã tạo phiếu chưa nhận xác nhận trong phiên của cùng tab, theo tài khoản, kho và nội dung phiếu. Trên Chrome với PostgreSQL QA, API trả 201 nhưng phản hồi bị ngắt. Sau khi tải lại và gửi lại cùng dữ liệu, API nhận đúng mã lệnh cũ và chỉ có một phiếu nháp. Bộ Playwright cũng xác nhận một lượt tạo riêng sau khi lưu thành công dùng mã mới. [Lưu mã lệnh chờ phản hồi](../frontend/src/utils/useHubResource.ts#L5) · [Tạo phiếu kiểm đếm](../frontend/src/components/WarehouseReceiptForm.tsx#L123)
- **WEB-QA-23:** Mở `/trips?tab=history&status=PLANNED&page=2`. Web bỏ qua `tab`, giữ trạng thái và trang đang lọc. Lần mở đầu và lần bấm **Tải lại** đều trả HTTP 200 trên QA. [Bộ lọc Giám sát chuyến](../frontend/src/pages/TripMonitoringPage.tsx#L32)
- **Hồi quy:** 22 ca Playwright Hub đạt. Kiểm tra kiểu dữ liệu, lint các tệp sửa và build Web Docker đạt. Docker demo đã qua kiểm tra sức khỏe và Chrome xác nhận URL Giám sát chuyến cũ trả HTTP 200. Phiếu thử được hủy qua API trên QA.

## Ca số 2 — Đà Nẵng nhận thiếu một kiện trung chuyển

Đạt trên Chrome và API NestJS với PostgreSQL QA riêng. Kế hoạch thủ công dùng bộ kiểm tra xếp hàng 3D thật. Fixture QA mô phỏng thời gian và cự ly đường bộ, tài xế nhận chuyến và mốc bắt đầu theo lịch.

| Điểm kiểm | Kết quả |
| --- | --- |
| TP.HCM xuất 3 kiện, Đà Nẵng đến kho | Đơn chưa xuất hiện trong danh sách lập chặng Đà Nẵng → Hà Nội trước khi kho xác nhận phiếu. |
| Kho Đà Nẵng kiểm đếm trên Web | Phiếu `WRC-2E053ADA-AFD4-4F81-9A94-39B6CA94BEDA` ở trạng thái `CONFIRMED`, gồm 2 kiện nguyên vẹn và 1 kiện thiếu có lý do. |
| Xử lý kiện thiếu | Hệ thống tạo đúng một sự cố `MISSING`. Kiện vẫn gắn với chuyến TP.HCM → Đà Nẵng và màn Giám sát hiển thị **Cần xác minh vị trí**. Khi Điều phối viên Miền Nam nhận xử lý, hồ sơ chuyển sang `IN_PROGRESS` và hiện người phụ trách. |
| Miền Trung lập chặng sau | Web hiển thị đúng 2 kiện. Chuyến Đà Nẵng → Hà Nội chỉ có 2 kiện được phân bổ. Tài khoản Điều phối Miền Nam lập chặng của Miền Trung bị chặn với HTTP 403. |
| Giao tại Hà Nội và tìm lại kiện | Sau khi Hà Nội nhận 2 kiện, đơn vẫn ở `IN_TRANSIT`. Khi Đà Nẵng xác nhận phiếu nhận bổ sung, chỉ kiện vừa tìm thấy hiện lại để lập chuyến tiếp theo. |

## Kiểm thử mở rộng ngày 09/12/2026 — Nhận bổ sung và đóng sự cố

**WEB-QA-24** tái hiện trên Chrome với PostgreSQL QA. Khi Điều phối viên đang nhập nội dung xử lý kiện thiếu, kho xác nhận phiếu nhận bổ sung làm hồ sơ tăng phiên bản. Yêu cầu lưu phiên bản cũ nhận HTTP 409. Nút **Tải lại hồ sơ** trước đây đóng hộp thoại và làm mất nội dung đang nhập.

- **Sau khi sửa:** Tải đúng hồ sơ ngay trong hộp thoại, giữ ghi chú, cập nhật phiên bản và lịch sử. Điều phối viên chọn lại thao tác dựa trên trạng thái mới. Phiếu nhận bổ sung nguyên vẹn dùng được làm bằng chứng đóng sự cố. Nếu lần tải lại trả HTTP 503, ghi chú còn nguyên và có thể tải lại lần nữa. [Hộp thoại sự cố](../frontend/src/components/HubIncidentsPanel.tsx) · [API đọc hồ sơ](../backend/src/hub/hub-incidents.service.ts)
- **Kiểm tra liên kho:** Thiếu kiện chặn rời kho và kết thúc chuyến vào. Chưa có bằng chứng thì API chặn đóng sự cố. Gửi lại cùng mã xác nhận trả cùng kết quả, còn phiếu thứ hai cho kiện đã nhận bị từ chối. Sau khi nhận bổ sung và xác nhận điểm cuối, chuyến vào hoàn tất. Đơn vẫn đang vận chuyển vì kiện vừa tìm thấy còn chờ chặng sau.
- **Kiểm tra quyền và lịch sử:** Điều phối phụ trách và Quản trị viên thấy hồ sơ mới nhất. API trả 404 cho Điều phối ngoài chi nhánh và hồ sơ sai mã, trả 403 cho Nhân viên kho. Hồ sơ lưu cả lần báo thiếu lẫn lần nhận bổ sung.

22 ca Playwright Hub, 3 kịch bản PostgreSQL QA, kiểm tra kiểu dữ liệu frontend, lint tệp ứng dụng đã sửa và build Docker đều đạt. Kịch bản chuyển kho dùng bộ kiểm tra xếp hàng 3D thật, với cự ly và mốc nhận chuyến do fixture kiểm soát.

Sau khi cập nhật bản chính và demo trong nhóm `project-logictists`, cả 9 dịch vụ báo `healthy`. Chrome mở được trang đăng nhập chính tại cổng 5173 và đăng nhập bằng vai trò Điều phối viên vào màn Giám sát chuyến ở cổng demo 5174. Bản sửa dùng schema hiện có.

## Kiểm tra lại lỗi 503 và hai ca điều phối tự động

- **Điều phối tự động:** Hai ca xe của chi nhánh khác đã được duyệt và ghép hai đơn đã đạt trên PostgreSQL QA mới với optimizer thật. Cả hai ca kiểm tra từ lập phương án, áp dụng chi phí đến duyệt, phát hành và giao đủ kiện. Bộ kiểm thử kiểm tra dữ liệu đầu vào trước khi tạo fixture. Chạy với PostgreSQL QA cũ có đơn chờ bị dừng ngay và báo rõ nguyên nhân. [Bộ kiểm thử liên kho](../backend/tests/hub-handoff.integration.cjs)
- **Lập chuyến trả 503:** Chưa tái hiện lỗi ngắt quãng ghi nhận khi chạy cùng Docker build. Ca hồi quy chủ động ngắt một lần gọi bộ kiểm tra xếp hàng. API trả 503, giữ nguyên các kiện sẵn sàng và không ghi chuyến, phân bổ, giữ chỗ hoặc lệnh đã xử lý. Gửi lại cùng mã lệnh với dịch vụ hoạt động tạo đúng một chuyến. Lặp lại lệnh trả về cùng chuyến. Đổi nội dung khi giữ nguyên mã bị trả 409.

Lượt chạy toàn bộ bộ kiểm thử liên kho trên một database QA mới đạt 19/19 kịch bản, gồm hai ca điều phối và ca tạo lại chuyến sau HTTP 503.

Chạy lại từ thư mục `backend` bằng `node --test tests/hub-handoff.integration.cjs`. Để chọn đúng ba ca này trên PowerShell, đặt `$env:HUB_HANDOFF_CASES = 'automatic-borrowed,automatic-shared,relay'`. Dùng `DATABASE_URL` trỏ tới PostgreSQL QA cục bộ ở cổng 55433 với database mới tên `tms_roles_handoff_<mã>_test` đã phục hồi schema-only, `ROLES_TEST_REDIS_URL` trỏ tới Redis QA và optimizer QA chạy ở cổng 58000. Cự ly sử dụng dữ liệu mô phỏng trong fixture.

## Giới hạn

Chưa chạy trên thiết bị Mobile thật, GPS nền, POD thật, tải đồng thời lớn,
hoặc kiểm tra mọi trình duyệt. Kỳ thu chi trong luồng đã chạy có dự toán và
thực chi. Chưa chạy luồng thanh toán từ đầu đến cuối để phát sinh tiền thực
thu trong dữ liệu demo.
