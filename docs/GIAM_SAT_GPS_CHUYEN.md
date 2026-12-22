# Giám sát GPS trên Web

Danh sách Giám sát chuyến hiển thị GPS trong cột **Sự cố phát sinh** cho điều phối viên và cạnh mã chuyến cho các vai trò xem khác. Chấm đỏ báo WARNING hoặc HIGH, chấm xám báo WATCH hoặc UNKNOWN. Bấm **GPS** để xem chi tiết và thao tác theo quyền. Dùng bộ lọc **Cần kiểm tra GPS** để xem các chuyến có cảnh báo. Sự cố chuyến hoặc kiện chưa đóng vẫn có chấm đỏ riêng khi GPS phục hồi.

## Trạng thái theo chặng

Chi tiết chuyến `GET /trip-monitoring/:id` trả `assignments[].driver.phone` cho người có quyền xem chuyến, với phân công đang chờ nhận hoặc đã nhận còn gắn với chuyến. Giá trị `null` là hồ sơ chưa có số điện thoại. Danh sách chuyến và phân công đã bị thay hoặc từ chối không trả trường này.

Ba API GET /trip-monitoring (từng dòng liên kho), /trip-monitoring/:id/gps và /hub/driver/assignments/:tripId có thêm gpsHealth khi chuyến đang chạy. Giữ position và gpsStatus cho client cũ. Trạng thái cũ WAITING, MISSING, STALE và FRESH vẫn dùng khi Web kết nối Backend chưa hỗ trợ gpsHealth.

- Chỉ theo dõi sau khi rời lượt ghé thực tế, trước khi đến lượt kế tiếp. INACTIVE khi ở kho hoặc đang nghỉ đã ghi nhận. UNKNOWN khi chưa xác minh được chặng hoặc tài xế chính.
- Mốc tính là thời điểm muộn nhất giữa rời kho, nhận phân công chính và kết thúc nghỉ thực tế. Tính theo measuredAt mới nhất từ mốc đó của đúng xe, chuyến và phân công. Khi chưa có mẫu thì tính từ mốc này. Không dùng thời gian nhận thay cho giờ đo.
- OK khi mẫu tối đa 120 giây và phiên hợp lệ. WATCH khi chưa có mẫu, phiên không hợp lệ hoặc mẫu cũ dưới 5 phút. WARNING từ 300 giây, HIGH từ 600 giây. Trên bản đồ vẫn giữ vị trí cuối kèm giờ đo.
- gpsHealth có level và asOf. Các mức đang theo dõi có thêm legStartedAt, lastMeasuredAt, lastReceivedAt, ageSec, sessionState và reason. Thời gian UTC, hai mốc của mẫu có thể null.
- Cảnh báo đã mở giữ mức cao nhất khi gửi bù mẫu cũ. Mẫu mới hợp lệ đóng cảnh báo với lý do RECOVERED. Đến kho, nghỉ, đổi phân công, đổi xe, đổi chặng hay kết thúc chuyến có lý do đóng riêng. GET chỉ đọc. Không tác động lương, Finish, phân công, ETA hoặc tối ưu.

Sau khi lưu mẫu mới, Backend gửi `trip:gps` gồm id và version cho các kết nối có quyền trong phòng chi nhánh. Web tải GPS qua HTTP cho đúng chuyến đang mở, khi kết nối lại và mỗi 5 giây để hỗ trợ các Backend riêng dùng chung database. Danh sách vẫn cập nhật qua `trip:updated` và kiểm tra định kỳ 15 giây. Đường trên bản đồ là tuyến kế hoạch.

## Vận hành

Áp dụng migration 20261218160000_gps_alerts trước khi khởi động bản Backend mới. Hai bảng gps_alerts và gps_alert_events bật RLS và chỉ dùng ở Backend. Đặt TMS_GPS_ALERT_WORKER=true tại backend/.env trên **một** máy chạy dịch vụ. Máy khác giữ false (mặc định). Quét mỗi 30 giây, khóa giao dịch PostgreSQL theo lô và theo chuyến, chỉ cho một cảnh báo mở mỗi chuyến. Muốn tạm dừng, tắt cờ và tạo lại container Backend. Khi quay về phiên bản cũ giữ nguyên hai bảng để bảo toàn lịch sử.

Worker ghi AUTO_REMIND một lần khi đạt 300 giây hoặc cao hơn. Nếu lần đầu đã đạt 600 giây, mở HIGH trực tiếp. Tăng mức không tạo lại lời nhắc. Lời nhắc được lưu để Driver đọc khi có mạng, không có push hệ điều hành. GET có thể thấy mức mới trước lượt quét, khi đó alertId còn null. Chỉ mở nút khi có alertId và version. API chi tiết chuyến giám sát có gpsHistory gồm tối đa 20 sự kiện mới nhất. Dữ liệu đầy đủ ở gps_alert_events.

## Bàn giao Driver · contract 03

Dùng Bearer đăng nhập của tài xế chính đang nhận chuyến. Không yêu cầu phiên GPS còn hạn. Đọc khi mở lại màn hình, khi có mạng và mỗi 15 giây trong lúc xem chuyến. Dừng khi rời màn hình. Chỉ hướng dẫn kiểm tra quyền, phiên và mạng sau khi dừng xe an toàn.

GET /hub/driver/assignments/:tripId/gps-alert trả HTTP 200 với {"alert":null} khi không có lời nhắc hiệu lực hoặc mẫu sau

~~~json
{"alert":{"alertId":"8ab995bc-1f12-4d47-a10c-f60be857e7f4","version":1,"level":"WARNING","reason":"NO_RECENT_SAMPLE","ageSec":320,"lastReminderAt":"2026-12-18T03:10:00.000Z","driverSeenAt":null}}
~~~

Chỉ hiện lời nhắc chưa xem khi driverSeenAt null. Nhận diện từng lần nhắc bằng alertId và lastReminderAt vì ACK hoặc nâng mức cũng đổi version. Khi tài xế thực sự mở, gọi POST /hub/driver/assignments/:tripId/gps-alerts/:alertId/seen với {"version":1}. Dùng version vừa đọc. Một lời nhắc mới xóa mốc đã xem hiện tại, giữ lịch sử.

Điều phối viên có trips.publish trong chi nhánh được phép gọi POST /trip-monitoring/:tripId/gps-alerts/:alertId/actions với {"action":"ACK","version":1} hoặc {"action":"REMIND","version":1}. ACK chỉ ghi tiếp nhận. REMIND tối thiểu 300 giây sau lần nhắc trước, kể cả tự động. Web dùng GET /trip-monitoring?gpsAttention=true hoặc gpsLevel=WARNING hay HIGH.

Cả hai POST cần Idempotency-Key dạng UUID mới cho mỗi ý định. Retry cùng khóa và cùng body. Ví dụ HTTP 200

~~~json
{"alertId":"8ab995bc-1f12-4d47-a10c-f60be857e7f4","version":2,"action":"SEEN","occurredAt":"2026-12-18T03:10:40.000Z"}
~~~

- 400 thiếu khóa hoặc DTO không hợp lệ, 401 hết đăng nhập, 403 thiếu quyền, 404 ngoài phạm vi hoặc không tìm thấy.
- 409 VERSION_CONFLICT hoặc ALERT_CLOSED cần đọc lại. IDEMPOTENCY_CONFLICT khi dùng lại khóa với dữ liệu khác.
- 429 REMINDER_COOLDOWN kèm Retry-After tính bằng giây.

## Vệt GPS và tiến độ theo tuyến

GET /trip-monitoring/:id/gps trên chuyến đang chạy trả thêm position.accuracyM và trail. Mỗi phần tử của trail là một đoạn gồm ít nhất hai cặp [kinh độ, vĩ độ] theo thời điểm đo, từ lúc chuyến khởi hành thực tế, trong phạm vi xe và phân công chính hiện tại. Tách đoạn khi cách nhau quá 120 giây hoặc có điểm báo sai số trên 35 m. Giới hạn tối đa 1.501 điểm sau khi lấy mẫu. Không nối qua khoảng mất tín hiệu. Không có mẫu hoặc thiếu mốc khởi hành thì không vẽ vệt.

Trên Web, đường xanh lá nối các điểm đo và xanh dương biểu diễn tuyến kế hoạch. Bám xe mặc định khi có GPS mới. Kéo bản đồ sẽ tắt bám. Toàn tuyến hiển thị cả kế hoạch, vệt đang bật và vị trí cuối.

Phần trăm là tỷ lệ chiều dài tích lũy đến hình chiếu GPS trên tuyến kế hoạch, giới hạn theo mốc đến và rời kho tại thời điểm đo. Kilômét còn lại theo tuyến chỉ là ước tính. Không dùng làm bằng chứng quãng đường thực chạy hay hoàn thành nhiệm vụ. Nếu GPS cách chặng hơn 150 m, sai số báo về trên 35 m hoặc có nhiều vị trí khớp khó phân biệt, giữ tọa độ xe và hiển thị lý do chưa có ước tính. Những ngưỡng hiển thị này không can thiệp vào quy tắc GPS của Driver.
