# Bảng lương nháp tài xế

Quản trị viên công ty có quyền `settings.manage` gọi `POST /settings/driver-pay/drafts` với header `Idempotency-Key` và body gồm `branchId` và `month` theo dạng `YYYY-MM`. Khóa cũ cùng nội dung trả lại bản đã lưu. Khóa cũ với nội dung khác trả 409. Lệnh mới tạo phiên bản nháp mới. Kỳ đã duyệt hoặc đã chi bị khóa tạo lại. Kết quả trả về ID bảng lương, tổng tạm tính, số tài xế cần đối soát và hồ sơ bị loại vì thiếu liên kết nhân viên hợp lệ.

`GET /settings/driver-pay/drafts/:id?page=1&pageSize=25` trả về kỳ, tổng tạm tính và chi tiết từng tài xế. `calculationSnapshot` ghi mức áp dụng, các phân công và sự kiện hoàn thành làm căn cứ, các khoản tiền, thời lượng, số suất ăn và mã chờ đối soát. Tiền lưu theo VND. Tổng tạm tính trước khấu trừ dùng các khoản đã có căn cứ tại thời điểm tạo, cùng lương cứng tháng từ hồ sơ tài xế. Khoản chưa tính được có mã chờ đối soát tương ứng. Lương cứng tháng làm không trọn kỳ cần được đối soát, chưa áp dụng phép chia theo công.

Kỳ dùng giờ Việt Nam, từ đầu tháng đến trước đầu tháng sau. Các khoản theo chuyến được ghi nhận ở tháng hoàn thành. Chuyến qua nửa đêm hoặc qua tháng vẫn xét đủ thời lượng của chuyến để chia giờ 20:00–22:00 và 22:00–06:00 và tính tiền ăn. Chuyến hoàn thành có một phân công chính với bằng chứng hoàn thành hợp lệ. Dữ liệu phân công cũ hoặc mốc thiếu sẽ hiện mã chờ đối soát. Chuyến thiếu tài xế chính theo dõi ở cấp bảng lương.

Tiền ăn dựa trên khoảng từ khởi hành đến kết thúc thực tế. Đến hết 9 giờ được một suất, trên 9 đến hết 16 giờ được hai suất. Trên 16 giờ chia số giờ cho 8 rồi làm tròn đến số nguyên gần nhất, từ 0,5 làm tròn lên. Ví dụ 27 giờ được ba suất, 28 giờ được bốn suất. Số tiền mỗi suất lấy từ biểu hiện hành. Tài xế không có bước xác nhận lương hoặc tiền ăn trên App.

Khi đã có căn cứ, quản trị viên có thể gửi `verifiedDistances` với các phần tử `{ assignmentId, meters, evidence }` và `verifiedHourlyRates` với các phần tử `{ driverId, hourlyVnd, evidence }`. Chỉ nhận số liệu thuộc bảng lương đang tạo, lưu căn cứ vào bản nháp và từ chối ID trùng. Khi thiếu căn cứ, hệ thống báo `ACTUAL_DISTANCE_MISSING` hoặc `NIGHT_HOURLY_RATE_MISSING`. Backend không dùng km kế hoạch và không suy lương giờ từ cấu hình của bộ tối ưu. API chưa duyệt bảng lương, chuyển tiền hay thay đổi giá vốn của bộ tối ưu.

## Bàn giao TV3 · App Driver

`GET /hub/driver/payroll/summary?month=2026-06` dùng `Authorization: Bearer <accessToken>` của phiên Driver hiện tại. Chọn tháng `YYYY-MM` theo giờ Việt Nam. API xác định tài xế qua tài khoản đăng nhập, yêu cầu `driver.profile.read` và không nhận `driverId` hoặc `branchId`. Phản hồi có `Cache-Control: private, no-store`. App lưu và hiển thị dữ liệu theo phiên đăng nhập hiện tại, xóa trạng thái lương khi đổi tài khoản.

HTTP 200 khi đã có kết quả cho tài xế:

```json
{
  "month": "2026-06",
  "payroll": {
    "status": "DRAFT",
    "calculatedAt": "2026-07-01T02:00:00.000Z",
    "currency": "VND",
    "isEstimate": true,
    "reviewIssueCount": 2,
    "amounts": {
      "base": "10000000",
      "trip": "100000",
      "meals": "40000",
      "overtime": "10000",
      "deductions": "0",
      "gross": "10150000",
      "net": "10150000"
    }
  }
}
```

- `DRAFT` và `CALCULATED` có `isEstimate: true`, hiển thị **Tạm tính**. `APPROVED` hiển thị **Đã duyệt**, `PAID` hiển thị **Đã chi**. API ưu tiên bản đã duyệt hoặc đã chi hơn bản tạm tính. Dữ liệu tiền là chuỗi thập phân. `trip` gồm tiền chuyến và tiền km, `overtime` gồm phụ cấp tối và đêm. `reviewIssueCount: null` nghĩa là bản lưu thiếu thông tin trạng thái đối soát.
- Khi chưa có bản lưu cho tài xế trong kỳ hiện tại hoặc trước đó, Backend tính theo cùng quy tắc với Web cho riêng tài xế đăng nhập. Kết quả có `status: "DRAFT"`, `isEstimate: true` và `calculatedAt` là thời điểm tính khi truy vấn. API không ghi kỳ lương hay phiếu lương vào cơ sở dữ liệu.
- Nếu chưa có bản lưu và kỳ ở tương lai hoặc không có kết quả tính, HTTP 200 trả `{ "month": "2026-06", "payroll": null }`. Hiển thị **Chưa có bảng lương tháng này**. HTTP 400 cho tháng sai định dạng hoặc tham số ngoài hợp đồng, 401 cho phiên không hợp lệ và 403 cho tài khoản thiếu quyền.
- App tải khi mở màn, đổi tháng, kéo để làm mới hoặc quay lại từ luồng hoàn thành chuyến. Khi chưa có bản lưu, lần tải tiếp theo sẽ tính cả chuyến vừa hoàn thành nếu đủ điều kiện. Khi đã có bản lưu, API trả số liệu của bản đó cho đến khi Backend cập nhật bảng lương. Driver chỉ xem và không gửi xác nhận tiền ăn hay chỉnh số tiền. Mobile không tự tính phụ cấp.

## Thống kê trên Web

Trang **Bảng lương tài xế** (`/driver-payroll`) dùng `GET /settings/driver-pay/statistics?month=YYYY-MM`. Bộ lọc gồm `search` theo tên hoặc mã nhân viên, `review=REVIEW|READY`, `page` và `pageSize`. Admin có quyền `settings.manage` được gửi thêm `branchId`; bỏ qua tham số để xem toàn công ty. Trưởng chi nhánh có quyền `drivers.read` chỉ truy cập chi nhánh đang làm việc. Backend kiểm tra quyền từ phiên, từ chối tham số lọc chi nhánh ở vai trò này và không trả danh mục chi nhánh.

Kết quả là số liệu tạm tính theo kỳ và các chuyến đủ bằng chứng tại thời điểm đọc. Chi nhánh được lấy từ hồ sơ quản lý tài xế. Mức giờ và km đã đối soát trong bản lưu được dùng khi tính thống kê. Tiền tính đúng theo từng khoản, còn căn cứ thiếu xuất hiện ở trạng thái **Chờ đối soát**. Xem thống kê không tạo bản lương hay thay đổi bản đã lưu dùng cho API Mobile.

Admin chọn phạm vi trên thanh đầu trang. Khi chọn **Toàn công ty**, Web bỏ tham số `branchId`. Khi chọn một chi nhánh, Web gửi mã định danh của chi nhánh đó và tải lại bảng lương từ trang đầu.

Sau khi ghi nhận hoàn thành chuyến, outbox phát `driver-payroll:updated` cho phiên Web có quyền xem. Sự kiện chỉ yêu cầu tải lại, không mang dữ liệu lương. Web đọc lại theo bộ lọc hiện tại, đồng thời đọc lại khi nối lại socket và định kỳ nếu kết nối gián đoạn.
