# Đề xuất kho và xác nhận thanh toán tại kho

## Web và API

- Khách tự xác nhận dịch vụ trên app qua `POST /hub/orders/:id/confirm-service`. Tài khoản nội bộ nhận HTTP 403 khi gọi thao tác này.
- Điều phối viên chỉ được hủy đơn liên kho ở trạng thái `DRAFT` và chưa có `serviceConfirmedAt`. Sau khi khách xác nhận, API hủy của điều phối viên trả HTTP 403 với mã `HUB_DISPATCHER_CANCEL_AFTER_CONFIRMATION`.
- Đơn có phiếu nhận từ người gửi đã xác nhận vẫn xuất hiện ở **Thanh toán tại kho** khi thiếu cước cuối. `amountVnd: null` biểu thị chưa có cước cuối hợp lệ.
- Tab **Kiện tại kho** dùng `GET /warehouses/:id/packages?packageCode=...` để tìm theo một phần mã kiện trong kho trước khi phân trang.

- Danh sách **Duyệt đơn hàng** gắn nhãn **Kho đầy** ở từng đầu và hỗ trợ lọc qua `GET /hub/orders?warehouseReceiving=FULL` trong phạm vi đơn hiện tại. Chi tiết đơn hiển thị thời điểm báo đầy khi có nhật ký. Đơn đã chốt hoặc đang chạy chỉ có cảnh báo.
- Khi duyệt đơn Shop, Web xem cước qua `POST /hub/orders/:id/warehouse-quote` với phiên bản đơn và mã kho thay thế nếu có. Web điền trước cước tính từ bản khai khi tuyến có đủ biểu cước. Admin có thể sửa số dự kiến gửi khách. Backend kiểm tra lại `expectedAutomaticAmountVnd` và vẫn lưu bản chụp biểu cước để tính cước cuối từ phiếu kho. Tuyến thiếu biểu cước cho phép báo giá dự kiến nhập tay và chưa thể tự tính cước cuối.
- Trong **Kho & giao nhận kiện**, nhân viên kho chọn **Xác nhận kho đầy** hoặc **Chuyển về bình thường** tại kho được cấp. Web đọc `GET /warehouses/:id/receiving-status`. Chỉ nhân viên được cấp trực tiếp kho và có quyền `warehouses.receive` được gọi `PATCH /warehouses/:id/receiving-status` với `full`, `expectedUpdatedAt` và header `Idempotency-Key`. Cả hai API trả `full` và `updatedAt`. Nếu phiên bản đã đổi, API trả `409 WAREHOUSE_VERSION_CONFLICT` và Web tải lại trạng thái trước khi nhân viên xác nhận lại. Thay đổi được lưu vào nhật ký và phát sự kiện cập nhật kho.
- Điều phối viên mở **Duyệt yêu cầu** để đọc `GET /hub/orders/:id/warehouse-options`. API dùng quãng đường xe chạy, từ địa chỉ gửi đến kho nguồn hoặc từ kho đích đến địa chỉ nhận. Kho nguồn thay thế thuộc chi nhánh đang chủ trì đơn. Khi gửi đề xuất, backend kiểm tra lại kho, phiên bản, khoảng cách và tuyến đang phục vụ.
- `POST /hub/orders/:id/review` với `decision: "APPROVED"` nhận thêm `sourceReplacementId`, `destinationReplacementId` nếu đầu tương ứng đầy, và `estimatedAmountVnd` là tổng cước dự kiến điều phối viên gửi khách. Đơn có đề xuất cước chờ khách xác nhận trên app.
- **Người gửi bàn giao** dùng `GET /warehouses/:id/inbound-orders?view=handoff`, lọc theo `orderNumber`. Nhân viên được quyền nhận tại kho nguồn thấy thêm `draftReceipts` khi có phiếu nháp của người gửi. Mỗi phần tử gồm `id`, `version`, `receiptNumber`, `count` (số kiện trên phiếu), `pending` (còn kiện chưa kiểm) và `shared` (phiếu liên quan nhiều đơn).
- Trong cột **Kiểm đếm**, nhấn **Sửa** để mở bản mới nhất của phiếu nháp thuộc một đơn. **Lưu phiếu kiểm đếm** cập nhật phiếu và trả về danh sách. Phiếu nhiều đơn cần mở **Quản lý phiếu kiểm đếm**.
- Khi mọi kiện đã có kết quả, nhấn **Xác nhận** để xác nhận từng phiếu qua `POST /warehouses/:id/receipts/:receiptId/confirm` với phiên bản phiếu và `Idempotency-Key`. Số kiện chưa lập phiếu bằng 0 vẫn có thể còn phiếu nháp.
- Web tải lại đơn sau xác nhận. Khi có cước cuối đủ điều kiện và đã thu tiền, kho gửi `POST /warehouses/:id/intake-bills/:orderId/confirm-payment` với `version`, `amountVnd` và `Idempotency-Key`. Đơn đã thu rời danh sách chờ và có thể tra lại ở tab **Hóa đơn**. Đơn theo luồng có cước dự kiến cần đủ kiện hợp lệ và có khoản thu để vào hàng chờ lập chuyến.

## Tra cứu đơn cho người nhận

Người nhận mở `/tra-cuu` và nhập đầy đủ mã đơn liên kho đã gửi yêu cầu. Trang không cần tài khoản, không cần chọn kho. Kho đích được lấy từ điểm giao cuối cùng của đơn.

Trang hiển thị ba mốc tiến độ. **Lập chuyến** ghi nhận khi kiện của đơn có nhiệm vụ vận chuyển hiệu lực trên chuyến đã phát hành. **Vận chuyển** ghi nhận khi xe đã rời điểm xếp với kiện của đơn hoặc kho đích đã xác nhận nhận ít nhất một kiện. **Đến kho đích** ghi nhận khi kho đích xác nhận đủ kiện còn hiệu lực hoặc đã bàn giao hàng. Dòng **Tình trạng hủy** hiển thị **Đã hủy** hoặc **Chưa bị hủy**. Màn hình vẫn báo nếu đơn đang tạm giữ.

- `POST /public/orders/lookup` nhận JSON `{ "orderNumber": "<mã đơn>" }`. Phản hồi có `milestones` gồm ba giá trị boolean `tripPlanned`, `transportStarted` và `destinationReached`, cùng các trường kho đích, số kiện, trạng thái và mốc giờ đã có. API chỉ trả thông tin cần cho việc đến nhận hàng. Phản hồi có `Cache-Control: no-store`. Mã thiếu hoặc sai định dạng trả `400`, không có đơn phù hợp trả `404`, vượt 30 lượt mỗi phút từ cùng địa chỉ IP trả `429`.
- API xác định trạng thái đủ kiện theo cùng điều kiện với thao tác bàn giao ở Web kho. Tất cả kiện còn hiệu lực phải đã được kho đích xác nhận thực nhận và vẫn có mặt tại kho. Sau bàn giao, sự kiện nghiệp vụ đã lưu là bằng chứng đơn đã đến kho đích.
- API tính giờ dự kiến khi mỗi kiện còn thiếu đều có một điểm dỡ hợp lệ tại kho đích trên một chuyến đã phát hành. Kết quả là giờ đến muộn nhất trong các kế hoạch đó. Giờ kho xác nhận đủ kiện và giờ bàn giao vẫn có trong API.

## Hợp đồng Shop Live

1. Khi tạo hoặc sửa bản khai, gửi `requestedAddresses` gồm `sender` và `recipient`. Mỗi đầu gồm `address`, `latitude`, `longitude` do khách chọn và xác nhận. Hệ thống lưu địa chỉ này riêng với địa chỉ kho trên `stops`.
2. Sau khi tạo, sửa hoặc gửi yêu cầu, hiển thị `hubEstimatedAmountVnd` từ phản hồi. Giá trị `null` nghĩa là đang chờ báo cước. Khi đơn được duyệt, tải lại `GET /hub/orders/:id`, hiển thị kho trên phương án hiện hành và dùng tổng cước mới nhất làm `acceptedEstimatedAmountVnd` trong `POST /hub/orders/:id/confirm-service`, cùng với `version` và `acceptedProtectionFeeVnd`. Nếu trả 409, tải lại thông tin trước khi xác nhận. Nếu nhận `HUB_WAREHOUSE_RECEIVING_CHANGED`, hiển thị chờ điều phối viên gửi lại phương án.
3. Sau khi kho xác nhận phiếu kiểm đếm đủ điều kiện, tải lại đơn và hiển thị `hubFinalAmountVnd` là cước chính thức, cạnh cước dự kiến. Dùng `hubPaidAt` và `hubPaidAmountVnd` để hiển thị khoản đã thu và thời điểm ghi nhận. Có thể làm mới khi nhận `hub:order-updated` hoặc mở lại màn.

Đơn cũ tiếp tục dùng hợp đồng cũ khi thiếu địa chỉ gửi nhận và cước dự kiến mới. Nối app và nghiệm thu trên QA trước khi bật luồng cho khách.

## Đặt đơn tại quầy

- Trong **Kho & giao nhận kiện → Đặt đơn tại quầy**, nhân viên được phân công tại kho nguồn có thể tra số điện thoại trên toàn mạng qua `POST /warehouses/:locationId/counter/customers/lookup`. Web dùng hồ sơ duy nhất tìm thấy và yêu cầu chọn hồ sơ đã đối chiếu khi một số có nhiều kết quả.
- Nhân viên tìm **Địa chỉ gửi đến** hoặc đặt ghim trên bản đồ. `POST /warehouses/:locationId/counter/destination` nhận địa chỉ và tọa độ đã chọn, rồi trả kho đích gần nhất theo quãng đường bộ từ kho đến địa chỉ. Hệ thống xét các kho đang tiếp nhận, có tuyến trực tiếp còn hiệu lực từ kho nguồn và có biểu cước. Web hiển thị kho và khoảng cách trước khi cho gửi đơn.
- `POST /warehouses/:locationId/counter/orders` nhận kho đã chọn cùng `recipientAddress` và kiểm tra lại tình trạng kho, tuyến và biểu cước khi lưu. Địa chỉ gửi đến được lưu riêng với điểm giao tại kho. API vẫn nhận hợp đồng cũ chỉ có mã kho đích cho đơn gửi từ các phiên bản trước. Bản khai, liên kết tài khoản và biểu cước được lưu trong cùng giao dịch. Gửi đơn đồng thời ghi nhận nhân viên đã đối chiếu thông tin khách tại quầy. Backend dùng lại tài khoản hoạt động hoặc tự cấp khi hồ sơ chưa có tài khoản, dùng số điện thoại chuẩn hóa làm tên đăng nhập và lưu băm bcrypt của mật khẩu mặc định đã chốt. Khi không có thời lượng khai báo, Backend dùng 15 phút xếp và 15 phút dỡ để lập kế hoạch.
- Nhân viên xác nhận đã kiểm đếm, xác nhận kiện nguyên vẹn và đối chiếu số đo trước khi gửi đơn. Đơn ở trạng thái `DRAFT/SUBMITTED`. `GET /warehouses/:locationId/counter/orders` phân trang đơn và cho biết bước xử lý.
- Admin duyệt tại **Duyệt đơn hàng** qua `POST /hub/orders/:id/review`. Cùng một giao dịch sẽ ghi quyết định, lập và xác nhận phiếu từ bản khai, ghi nhận kiện tại kho nguồn và chốt cước. Biên bản truy vết nhân viên đã kiểm tra và Admin đã duyệt. Nếu thao tác thất bại, đơn tiếp tục chờ duyệt.
- Nhân viên chọn **Xử lý thanh toán** để đến đơn tương ứng trong **Người gửi bàn giao**. Chỉ xác nhận thanh toán khi thực thu đủ. Khi khách từ chối cước, kho hủy đơn với lý do khách không đồng ý cước và xác nhận trả kiện khi thực tế bàn giao. Các lệnh ghi dữ liệu dùng `Idempotency-Key`.
- Báo giá đã lưu theo luồng tại quầy trước đây tiếp tục dùng các thao tác vốn có.
- Shop tiếp tục đăng nhập và đọc đơn qua API hiện có. Tài khoản Shop có thể đặt đơn từ kho nguồn tại mọi chi nhánh đang hoạt động khi có tuyến phục vụ. Tạo hồ sơ trên Web Admin, đăng ký Shop và cấp tài khoản tại quầy đều không yêu cầu chọn chi nhánh. Đơn xuất hiện trong danh sách, chi tiết và theo dõi của hồ sơ khách đã liên kết. Đơn vẫn do chi nhánh quản lý kho nguồn phụ trách.

## Cước theo dự toán tuyến

Khi `hub_freight_policy` có bản ghi `network`, toàn mạng dùng biểu cước chung. Bản ghi giữ quãng đường Valhalla theo chiều từng tuyến. Tính 100 km đầu theo hệ số 100%, 200 km tiếp theo theo 80%, và phần còn lại theo 60%. Đơn giá mỗi kg lấy từ dự toán vận hành đã duyệt, chuẩn hóa theo quãng đường tham chiếu và cộng biên lợi nhuận đã chốt bằng cách chia giá vốn cho `0,90`. Tuyến phục vụ đang hiệu lực chưa có quãng đường tính cước dùng `defaultRate` nếu đã cấu hình. Đơn giá mặc định là giá tính trên mỗi kg tính cước và có mã tuyến tham chiếu. Khi chốt báo giá, Backend lưu đơn giá và phiên bản biểu cước theo từng chặng để dùng lại khi kiểm đếm. Hệ số quy đổi và mức cước tối thiểu lấy từ cấu hình chung.

`backend/scripts/apply-hub-common-freight.cjs` đọc tệp quãng đường Valhalla của toàn mạng và đối chiếu mã tuyến, tọa độ và chuyến tham chiếu trước khi tạo bản ghi chung. Chạy từ `backend` sau khi build. Mặc định chỉ kiểm tra. `--apply` tạo cấu hình, lưu bản sao cấu hình tuyến đã thay trong audit và tính bổ sung cho đơn còn mở thiếu cước. Đơn đã có báo giá, đã được phân chuyến, đã thanh toán, đã hủy hoặc đang đối soát tiếp tục dùng dữ liệu đã ghi nhận. Chạy lại để tiếp tục các đơn chưa cập nhật. Shop cần bản hỗ trợ `acceptedEstimatedAmountVnd` để xác nhận phương án có giá.

Admin mở **Kho và tuyến phục vụ → Tuyến phục vụ toàn mạng → Biểu cước**. Nhập mã chuyến tham chiếu do bộ tối ưu lập và đã duyệt, khối lượng tính cước tham chiếu, cước tối thiểu và hệ số quy đổi. Chuyến mẫu phải có toàn bộ điểm lấy và giao đúng cặp kho có hướng. Backend lấy nhiên liệu, chi phí xe, tài xế, phí đường và phụ cấp qua đêm từ dự toán đã duyệt. Các khoản chấm điểm trong solver được loại khỏi đơn giá. Số tham chiếu và phiên bản dự toán được ghi khi lưu.

Đơn giá mỗi kg là tổng chi phí vận hành mẫu chia cho khối lượng tham chiếu, làm tròn lên VND. Khối lượng tính cước từng kiện là số lớn hơn giữa khối lượng cân và thể tích nhân hệ số. Cộng khối lượng các kiện rồi làm tròn lên kg. Cộng cước theo khối lượng của các chặng rồi so với tổng mức tối thiểu của tuyến để áp sàn một lần cho đơn. Cộng phụ phí bảo vệ đã xác nhận nếu có kiện còn dùng dịch vụ đó. Đơn trung chuyển cần có biểu cước cho từng chặng.

Khi điều phối viên gửi phương án, backend chọn biểu cước theo tuyến đã chốt và lưu bản chụp. Cước dự kiến dùng số đo khai báo. Bill cuối dùng phiếu thực nhận và cùng biểu cước. Đơn thiếu hoặc dư kiện nhận cước đối soát tính tự động nếu có hàng hợp lệ, rồi chờ lựa chọn của khách. Shop Live có thể đọc `hubFinalAmountVnd` để hiện bill cuối trước khi thu tiền. Tuyến chưa cấu hình vẫn dùng quy trình báo cước nhập tay đã có.

Khi lập hoặc sửa phiếu nhận từ người gửi, nhân viên kho chọn kết quả và tình trạng thực nhận. Backend dùng số khách đã khai cho từng ô dài, rộng, cao hoặc khối lượng để trống và lưu bộ số đo đầy đủ trên phiếu. Ô chưa có số khai cần nhập số thực tế. Khi xác nhận phiếu, kiện có số đo khác bản khai cần ghi lý do chênh lệch. Kiện ngoài bản khai vẫn cần đủ số đo và khối lượng thực tế.
