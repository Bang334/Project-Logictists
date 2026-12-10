> **Cập nhật 01/12/2026:** người dùng xác nhận đã chạy thành công cả SQL kiểm chứng rollback, SQL áp dụng migration quyền và hai truy vấn kiểm tra sau áp dụng; không có lỗi. Đây là kết quả do người dùng cung cấp, chưa được agent kiểm tra trực tiếp trên Supabase. Kiểm thử tích hợp PostgreSQL/FastAPI và toàn luồng vẫn chưa nghiệm thu.

# Web admin liên kho — 01/12/2026

Phạm vi đã chốt: hoàn tất backend và web admin trước; không khôi phục mobile trong lần này. Điều phối viên lập/phát hành kế hoạch; Trưởng chi nhánh duyệt. Điều phối viên được xem và xếp đơn READY toàn mạng; quyền sửa đơn và nhận hàng giữ theo chi nhánh/kho tương ứng.

## Màn hình và hợp đồng

Quản trị viên toàn công ty có quyền `trips.plan` mở **Tối ưu và mô phỏng** để chạy **Điều phối tự động** cho một chi nhánh hoặc toàn công ty, chạy kịch bản demo và mở **Demo lịch tài xế**. Quyền duyệt và phát hành chuyến vẫn theo phân công vận hành hiện hành.

| Màn hình | Hành vi |
|---|---|
| Yêu cầu liên kho (`hub-orders`) | Chọn kho nguồn/đích, khách hàng, liên hệ và từng kiện; lưu bản khai, gửi duyệt, yêu cầu bổ sung/từ chối/duyệt, chốt dịch vụ, hủy khi còn đủ điều kiện. Hàng READY toàn mạng chỉ đọc bản khai tại màn hình này. |
| Kho & giao nhận kiện (`warehouses`) | Hàng chờ tiếp nhận, kiện tại kho, nhiệm vụ lấy/giao của chuyến, phiếu kiểm đếm nháp/sửa/hủy/xác nhận, xuất kiện, xác nhận xe thực sự có mặt. |
| Quản trị kho | Admin khai báo kho, cặp tuyến có hướng và hiệu lực, kích thước cửa sau của loại xe. Không tự điền số đo cửa hoặc vị trí xe. |
| Lập kế hoạch tự động | Chỉ lấy hàng liên kho và gửi `transportMode: HUB_TO_HUB`; chỉ khôi phục job cùng chế độ. Giữ pipeline OR-Tools và bố trí 3D hiện hữu. |
| Kế hoạch chuyến | Kho đầu/cuối có `locationId`; bỏ chọn địa chỉ dân cư tự do. Lead duyệt, Dispatcher lập và phát hành theo quyền backend. |
| Tài khoản | Gán WAREHOUSE_OPERATOR vào một chi nhánh và một kho cụ thể; giữ metadata scope khi sửa. |
| Đơn hàng cũ | Giữ dữ liệu và màn hình tra cứu; trang cũ trên menu chỉ đọc để tránh tạo đơn sai nghiệp vụ. |

Các lệnh liên kho dùng Idempotency-Key; lệnh cập nhật/xác nhận đối tượng hiện hữu kèm version hoặc expectedUpdatedAt. Retry cùng nội dung giữ lại key sau lỗi; UI ngăn gửi lặp trong lúc đang xử lý. Dữ liệu trả về được kiểm tra runtime. Lỗi API được hiển thị, form giữ dữ liệu để sửa/thử lại. Socket chỉ yêu cầu tải lại dữ liệu HTTP.

Phiếu nguồn không sao chép bản khai thành số đo thực tế. Kiện bắt đầu PENDING; chỉ có số đo và tình trạng khi thực nhận. Lưu phiếu nháp chưa làm kiện READY; backend xác nhận kiểm đếm mới thay đổi vị trí và trạng thái kiện. Không dùng dữ liệu bộ nhớ trên đường chạy ứng dụng.

Backend bổ sung danh sách `GET /warehouses/:id/inbound-orders` và `GET /warehouses/:id/vehicles`. Cả hai kiểm tra scope kho, phân trang; API xe chỉ trả id, biển số, trạng thái và updatedAt, không yêu cầu quyền quản lý toàn bộ đội xe. Danh sách đơn sẵn sàng và job có bộ lọc transportMode.

## Kiểm tra

Chạy trong `frontend`:

```powershell
npm run typecheck
npm run lint
npm run build
npm test
npm run test:hub
```

`test:hub` chạy Chrome riêng với API giả lập và bundle thật của ứng dụng. Fixture nằm trong test, dùng các miền `.test`, không sửa dữ liệu Supabase. Các ca này kiểm tra UI, payload, retry và reload từ API fixture; không chứng minh backend/database thật hoạt động. Máy chạy cần Chrome cài sẵn. Bundle trung gian nằm trong cache node_modules.

Typecheck/lint/build web đã chạy đạt. Build còn cảnh báo kích thước chunk hiện hữu. Bộ test frontend đầy đủ đạt 117/118 ca (29/30 file), còn một lỗi có sẵn ở `antd-runtime-warnings.test.ts`: yêu cầu FleetPage chứa App message instance dù trang hiện không dùng message; FleetPage không thay đổi trong nhiệm vụ này. Không sửa test để che lỗi.

Backend đã chạy 48 suite / 284 test ngoài PostgreSQL, sau đó bổ sung ba ca đọc theo scope kho và kiểm tra riêng suite kho 7/7 đạt. Typecheck/lint/build backend đạt. Ba test contract/retry mới đạt; hai kịch bản Chrome API giả lập đạt: tạo–duyệt–chốt dịch vụ và kiểm đếm–lỗi xác nhận–retry cùng key–reload kiện READY–chặn trang ngoài quyền. Đã kiểm tra màn hình kho ở chiều rộng 390px. Không coi kiểm tra giả lập là nghiệm thu tích hợp.

## Phần còn chặn

- Migration quyền `20261201010000_hub_operational_permissions` chưa áp dụng Supabase. Kết nối trực tiếp hiện thất bại; native browser bridge không truy cập được. Người dùng không chọn plugin Supabase; không cần cài plugin để review SQL.
- Đã chuẩn bị [SQL kiểm chứng rollback](sql/hub-permissions-verify.sql) và [SQL áp dụng riêng migration quyền](sql/hub-permissions-apply.sql). Chưa chạy hai script. Phải kiểm chứng trên môi trường phù hợp, dừng API/worker cũ trước apply. Script kiểm tra checksum foundation, ledger và bảo toàn scope/dữ liệu; affected sessions sẽ bị thu hồi khi commit. Không chạy full migrate deploy trên Supabase đang có migrations ngoài checkout.
- Kiểm thử dịch vụ/concurrency PostgreSQL chưa chạy: thiếu database test khả dụng, Docker và kết nối localhost bị môi trường từ chối. Runner có sẵn tại `backend` với `npm run test:hub-backend:postgres`, dùng `HUB_BACKEND_TEST_DATABASE_URL` riêng và không trỏ dữ liệu thật.
- FastAPI 3D chưa kiểm thử đủ: venv hiện Python 3.10, app yêu cầu từ 3.11. Python 3.13 riêng chưa cài được bộ dependency đã khóa. Không sửa guard hoặc đổi dependency để nhận là đã pass. Regression T21–T27 đã đạt 8 ca.
- Chưa chạy toàn luồng thật Supabase → Redis → Mapbox → FastAPI → duyệt/phát hành → xuất/nhận kho. Mobile không thuộc phạm vi lần này. Các giới hạn nghiệp vụ ngoại lệ và lập chuyến đang chạy giữ như [HUB_BACKEND.md](HUB_BACKEND.md).

Do các điểm trên, **chưa nghiệm thu toàn luồng**.
