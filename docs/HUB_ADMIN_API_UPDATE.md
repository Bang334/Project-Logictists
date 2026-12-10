# API web admin cho vận tải liên kho — 01/12/2026

Phạm vi: bảo vệ cấu hình địa bàn, bộ lọc đơn, quản lý hiệu lực tuyến và theo dõi giao nhận liên kho. Điều phối viên lập/phát hành, Trưởng chi nhánh duyệt; READY được xem và xếp toàn mạng, quyền sửa đơn/nhận hàng vẫn theo chi nhánh/kho được cấp. Không bổ sung lại mobile.

## Trạng thái database đã xác nhận

Người dùng xác nhận đã lưu cấu hình HAN–Bắc, DAD–Trung, SGN–Nam và dữ liệu DEMO bằng `hub-setup.cjs`. NTR được giữ lịch sử, ngừng hoạt động. Không chạy lại lệnh hợp nhất với hash cũ.

Migration mới `20261201050000_hub_geography_guards` đã được người dùng chạy preview rồi apply thành công trên Supabase. Báo cáo: 137 kho được kiểm tra, 4 kiểm tra dữ liệu sai đạt, `committed: true`. Migration không chuyển lại quyền sở hữu kho/đơn và không tạo lại DEMO.

- Kiểm tra tỉnh nội bộ ↔ miền ↔ mã chi nhánh ở database khi ghi kho; branch/region thay đổi cũng phải giữ sự phù hợp với kho hiện hữu.
- Khóa chia sẻ branch/region phối hợp với cập nhật metadata để tránh tạo kho theo cấu hình vừa thay đổi.
- Unique index: mỗi miền chỉ có tối đa một chi nhánh hoạt động được gán miền đó. Không giới hạn số kho cùng tỉnh và không xóa bản ghi lịch sử.
- Bốn phép thử thực tế trong transaction: đổi tỉnh kho HCM sang LD; dùng tỉnh UNKNOWN; đổi miền chi nhánh SGN sang CENTRAL; ngừng SOUTH khi còn kho. Tất cả phải nhận đúng lỗi ràng buộc. Các phép thử dùng subtransaction nên không để lại ghi sai.
- Danh mục `backend/src/hub/hub-geography-data.json` là nguồn chung cho API và script lập kế hoạch thiết lập. SQL migration được sinh từ nguồn này, không sửa lại migration đã áp dụng.

Các API tạo kho/sửa tỉnh chuẩn hóa mã bằng trim + uppercase, từ chối mã ngoài danh mục, từ chối chi nhánh sai địa bàn. Sửa tỉnh không tự chuyển chi nhánh hoặc hàng hóa. Sửa miền chi nhánh bị chặn nếu trái địa bàn kho hiện hữu. Các chi nhánh không gán miền vẫn thuộc công cụ quản trị cũ; migration này không xóa tính năng tạo hồ sơ chi nhánh và không tự gán kho vào chi nhánh mới.

## Bộ lọc đơn

`GET /hub/orders` và `GET /hub/orders/ready` giữ phân trang `{items,total,page,pageSize}` và bổ sung:

| Query | Ý nghĩa |
|---|---|
| `search` | Mã đơn hoặc tên khách ở danh sách chi nhánh. READY chỉ tìm theo mã đơn. Không phân biệt hoa/thường. |
| `status`, `reviewStatus`, `packageStatus` | Trạng thái đơn, duyệt yêu cầu và có kiện mang trạng thái tương ứng |
| `sourceLocationId`, `destinationLocationId` | Kho nguồn/đích; kiểm tra đúng loại PICKUP/DELIVERY |
| `customerId`, `sourceBranchId` | Chi nhánh xử lý gốc dùng được ở cả hai danh sách. Lọc theo khách hàng chỉ dùng ở danh sách chi nhánh. |
| `createdFrom`, `createdTo` | ISO 8601 có timezone; khoảng `[from,to)`, tối đa 366 ngày nếu có đủ hai mốc |

Mọi điều kiện được kết hợp bằng AND với scope gốc. Bộ lọc không cấp thêm quyền. `branchId` tiếp tục là bộ lọc/phạm vi làm việc hiện hữu; trên READY nó kiểm tra quyền lập kế hoạch, không giới hạn hàng về chi nhánh sở hữu xe. Dùng `sourceBranchId` nếu chủ động lọc chi nhánh nguồn trong READY toàn mạng.

Web có bộ lọc mã đơn, trạng thái, duyệt, kho và ngày. Danh sách thuộc chi nhánh cũng hỗ trợ tìm tên khách. Đổi bộ lọc đưa danh sách về trang 1. Ngày nhập trên web quy đổi theo UTC+07:00. "Đến trước ngày" là mốc loại trừ.

READY trả bản tóm tắt gồm ID và mã đơn, chi nhánh nguồn, kho và tọa độ điểm lấy/giao, thời gian phục vụ, khung giờ nếu có, tổng kiện, kích thước và khối lượng từng kiện. Tên khách, tên liên hệ, điện thoại, email và ghi chú chỉ dùng ở luồng đơn gốc có kiểm tra quyền. Gửi `customerId` vào READY trả 400 với mã `HUB_READY_CUSTOMER_FILTER_UNAVAILABLE`. `GET /orders/available-for-dispatch` cũng dùng bản tóm tắt này cho hàng liên kho, kể cả khi gọi thiếu `transportMode`. Màn hình điều phối thủ công, tự động và danh sách READY đọc cùng hợp đồng tóm tắt.

Dùng `transportMode=HUB_TO_HUB` cùng `limit`/`offset` để phân trang danh sách liên kho. Khi truyền tham số phân trang và bỏ `transportMode`, kết quả chỉ gồm đơn B2B thường theo phạm vi chi nhánh. Cả hai trường hợp trả các header `X-Total-Count`, `X-Total-Packages`, `X-Total-Weight-Kg` và `X-Total-Volume-M3`.

## Quản lý hiệu lực tuyến

- `GET /warehouses/service-routes?status=current|all|inactive|scheduled|expired&sourceLocationId=...&destinationLocationId=...`
- Mặc định `current` giữ tương thích: chỉ tuyến đang hiệu lực và hai kho/chi nhánh còn hoạt động. Các chế độ khác yêu cầu `warehouses.manage`.
- `PATCH /warehouses/service-routes/:routeId`

```json
{
  "expectedUpdatedAt": "2026-12-01T00:00:00.000Z",
  "active": false,
  "reason": "Ngừng tuyến sau khi xử lý hết kế hoạch liên quan"
}
```

Header `Idempotency-Key` bắt buộc. Có thể đổi `effectiveFrom` cho tuyến chưa bắt đầu; `effectiveTo: null` bỏ mốc kết thúc. Không đổi hồi tố mốc bắt đầu, không đặt mốc kết thúc mới trong quá khứ. Cặp kho của bản ghi tuyến không đổi.

Yêu cầu quyền quản lý cả hai kho; khóa bản ghi tuyến, đối chiếu `expectedUpdatedAt`, tăng mốc sửa đơn điệu. Chặn mọi thay đổi khi cặp kho còn chuyến DRAFT/PLANNED/DISPATCHED/IN_PROGRESS có nhiệm vụ vận chuyển liên quan; không tự hủy hoặc chỉnh chuyến. Các thao tác lập/phát hành liên kho giữ khóa chia sẻ tuyến và kiểm tra lại hiệu lực trong transaction. Audit ghi before/after, lý do và command ID. Không xóa tuyến/lịch sử.

Web có lọc hiệu lực và form đổi trạng thái/mốc kết thúc, mốc bắt đầu mới cho tuyến tương lai. Lỗi giữ nội dung form, retry giữ cùng idempotency key. Client cũ không có `updatedAt` không được bấm sửa; backend hiện trả trường này từ database.

## Theo dõi chuyến liên kho

`GET /trip-monitoring` tính `deliveredCount` cho nhiệm vụ HUB từ kiện RECEIVED + GOOD trên phiếu FROM_TRIP đã CONFIRMED tại đúng kho/UNLOAD task. Không suy ra giao thành công chỉ từ Trip COMPLETED hoặc xe đã đến. Các kiện thiếu/hỏng không được cộng vào số giao tốt.

`GET /trip-monitoring/:id` nhận diện nhiệm vụ HUB và trả:

- `executionSource: HUB_WAREHOUSE`;
- `warehouseReceipts`: phiếu, trạng thái, thời điểm nhận, kết quả kiểm đếm, tình trạng/lý do chênh lệch từng kiện, metadata POD;
- nhiệm vụ và actual/planned riêng, bố trí hàng đã lưu, hình tuyến;
- `snapshot: null`, `pickupResult: null`, `deliveryState: null`, `deliveryResults: []` vì workflow này dùng chứng từ kho, không tạo giả kết quả mobile.

Nhánh HUB không truy vấn `pickup_results`, `driver_delivery_states`, `trip_execution_snapshots`. Quan hệ task–allocation–package–order–trip và receipt–stop–location được đối chiếu; dữ liệu mâu thuẫn trả `MONITORING_LINK_CONFLICT`.

`GET /trip-monitoring/:id/package-events?page=1&pageSize=20` trả lịch sử kiện trên chuyến, phân trang, chỉ các trường cần hiển thị; kiểm tra scope chuyến trước. Web hiển thị phiếu và lịch sử kiện, phát hiện lệch version khi tải bằng chứng. POD thuộc phiếu nhận đã xác nhận được kiểm tra scope, trạng thái upload, discard và checksum trước khi tải; không trả storage key ra màn hình.

Theo dõi **chuyến cũ không phải HUB** giữ nhánh contract cũ. Nhánh đó vẫn phụ thuộc các bảng mobile lịch sử; không tuyên bố đã phục hồi chức năng xem chi tiết lịch sử đó trên database đang thiếu các bảng này. Chuyến trộn HUB với nhiệm vụ cũ bị từ chối thay vì trộn bằng chứng.

## Dashboard

Mục cần xử lý bao gồm yêu cầu HUB ở DRAFT có reviewStatus SUBMITTED/NEEDS_INFORMATION; giữ thống kê đối soát kiện của đơn cũ ở nhánh riêng. Danh sách giải thích theo reviewStatus cho đơn HUB. Chưa mở rộng thành bộ báo cáo kho/chi phí hoàn chỉnh.

## Kiểm chứng và cách chạy

Kiểm tra cuối đã chạy đạt: Jest backend không dùng PostgreSQL 54 suite / 312 ca; Node script 17 ca; Chrome với API fixture 6 ca; Vitest hợp đồng hub/điều hướng 9 ca. Typecheck, lint và build backend/frontend đạt. Build web còn cảnh báo chunk lớn hiện hữu. Các kiểm thử repository mock không thay thế kiểm thử khóa PostgreSQL.

```powershell
# Backend
npm run typecheck
npm run lint
npm run build
node node_modules/jest/bin/jest.js --runInBand --testPathIgnorePatterns=postgres.spec.ts
node --test scripts/hub-api-guards.test.cjs scripts/hub-setup.test.cjs scripts/hub-smoke.test.cjs

# Frontend
npm run typecheck
npm run lint
npm run build
npm run test:hub
```

`test:hub` dùng Chrome với API fixture, kiểm tra UI/thao tác/reload/lỗi/quyền; không chứng minh lưu thật trên Supabase.

Đã bổ sung regression PostgreSQL: API và SQL cùng chặn tỉnh sai địa bàn, hai request sửa cùng version tuyến chỉ được commit một lần và có đúng một audit. Chạy bằng `npm run test:hub-backend:postgres` với `HUB_BACKEND_TEST_DATABASE_URL` trỏ database localhost `_test` riêng, đã áp dụng các migration cần thiết gồm bản 050000. Script không dùng URL ứng dụng làm fallback. Môi trường agent hiện thiếu URL test và Docker API bị từ chối nên chưa chạy các ca cạnh tranh này.

Sau khi khởi động lại bản backend/web đã build, cần tiếp tục `node scripts/hub-smoke.cjs --actor admin` trên máy người dùng để kiểm tra lưu thật đơn DEMO → phiếu nhận → READY. Luồng tối ưu/duyệt/phát hành/xuất/nhận kho đích vẫn cần nghiệm thu tích hợp, chưa được chứng minh bởi migration preview hoặc Chrome fixture. Không dùng reset/db push/migrate deploy toàn bộ để kiểm tra database chia sẻ.
