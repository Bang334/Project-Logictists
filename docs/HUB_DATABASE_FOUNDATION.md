# Database cho vận chuyển liên kho — 30/11/2026

> Cập nhật tiếp theo: đã bổ sung mã backend cho yêu cầu/phiếu kho và quyền LOCATION. Các mô tả “API chưa tích hợp” bên dưới ghi hiện trạng tại lúc triển khai foundation; trạng thái mới, migration quyền còn chờ và giới hạn kiểm thử được ghi tại [HUB_BACKEND.md](HUB_BACKEND.md).

## Phạm vi và trạng thái

Người dùng xác nhận chỉ lấy/giao tại kho và giữ lập kế hoạch tự động, bố trí/xếp dỡ 3D động. Đã cho phép thêm/sửa cấu trúc; **giữ mọi bảng hiện có**, bao gồm sáu bảng từng đề xuất loại bỏ. Sau đó người dùng yêu cầu đẩy lên Supabase và cho phép truy cập SQL Editor. **Đã áp dụng migration thành công lên project `oojcsdufmnmlnkwdbweg` ngày 30/11/2026**, bằng transaction sau khi kiểm thử và diễn tập rollback.

Thay đổi này là nền tảng database, không phải bàn giao hoàn chỉnh quy trình web/app kho. API hiện tại chưa tạo yêu cầu HUB_TO_HUB hoặc phiếu tiếp nhận; chưa mở đăng nhập/quyền LOCATION cho vai trò kho. Không tự nâng quyền nhân viên, đổi tài khoản, chuyển đơn cũ hoặc gán tỉnh/khu vực theo địa chỉ.

Consumer cũ chưa tự điền các cột `sourceTripVersion`, `supportPackageId`, bản khai và vị trí mới; bố trí cũ tiếp tục giữ snapshot validator hiện có. Các trường mới được để null cho tới khi lát cắt nghiệp vụ tương ứng được tích hợp. Không dùng số ca unit test đạt dưới đây làm bằng chứng luồng liên kho mới đã chạy end-to-end.

Nguồn cấu trúc: `backend/prisma/schema.prisma`. Migration: `20261130150000_hub_to_hub_foundation`. Prisma/client được khóa tại **5.22.0**; không thêm/nâng dependencies. SQL yêu cầu PostgreSQL 14+ và quyền cài/đọc `btree_gist` (extension đã được nhóm migration lịch xe sử dụng).

Checksum đã ghi vào `_prisma_migrations`: `036c384284bb6d58a1c73a09f68a4c25e35f20d98f796b5c1f5cdaddce727203`. Migration này đã áp dụng trên môi trường chia sẻ: **không sửa nội dung migration sau thời điểm này**; mọi thay đổi tiếp theo phải có migration mới.

## Bảng mới

| Bảng | Trách nhiệm |
|---|---|
| `regions` | Danh mục ba miền; seed NORTH, CENTRAL, SOUTH, không tự gán chi nhánh |
| `warehouse_service_routes` | Cặp kho có hướng, khoảng hiệu lực `[effectiveFrom,effectiveTo)`, không chồng hiệu lực khi active |
| `warehouse_receipts` | Phiếu tiếp nhận FROM_SHIPPER tại nguồn hoặc FROM_TRIP tại kho nhận |
| `warehouse_receipt_items` | Kết quả PENDING/RECEIVED/MISSING/REJECTED và tình trạng/số đo thực tế từng kiện |

`locations` tiếp tục là bảng kho, dùng `CENTRAL_WAREHOUSE` hiện có. Không suy mọi chi nhánh, STORE hoặc PICKUP_POINT là kho vận tải. Mô hình cho phép cấu hình một kho/tỉnh; chưa áp unique một kho/tỉnh vì cần xác định chính xác danh mục địa bàn và phạm vi quy tắc này trước khi khóa dữ liệu.

Cả bốn bảng mới bật RLS, không mở policy cho anon/authenticated. Nghiệp vụ được phục vụ qua backend có phân quyền; không công khai dữ liệu tiếp nhận qua Supabase Data API.

## Các thay đổi bổ sung

| Bảng | Bổ sung |
|---|---|
| `branches` | FK `regionId`, nullable cho dữ liệu cũ |
| `locations` | `provinceCode`, inverse relations và index; không thay default STORE của luồng cũ |
| `orders` | `transportMode`, quy trình review độc lập `reviewStatus`, thời điểm gửi/duyệt, người duyệt, ghi chú, thời điểm xác nhận dịch vụ |
| `order_stops` | FK `locationId`, snapshot email liên hệ; PICKUP/DELIVERY là nguồn chuẩn cho cặp kho của đơn HUB_TO_HUB |
| `trip_stops` | FK `locationId`, liên kết tiếp nhận thực tế |
| `packages` | Bản khai kích thước/gram, vị trí kho hoặc chuyến, thời điểm xác nhận vị trí, chi tiết tiếp nhận |
| `package_events` | FK kho, chuyến, chi tiết tiếp nhận; loại sự kiện kho mới |
| `stop_tasks` | Thứ tự thao tác `operationSequence` không trùng trong một stop |
| `allocations` | Unique partial chống hai phân công chưa giải phóng cùng kiện; CHECK số lượng kiện vật lý bằng 1 |
| `vehicle_types` | Kích thước cửa sau theo mm, null khi chưa biết |
| `load_plans` | `sourceTripVersion`, phân biệt với revision của bố trí |
| `load_placements` | `supportPackageId`, FK tới kiện đỡ trong cùng bước |
| `pod_files` | FK phiếu tiếp nhận |
| `user_role_scopes` | CHECK hình dạng LOCATION: cần branch và location; giữ bảng scope cũ |
| `roles`, `permissions`, `role_permissions` | Seed WAREHOUSE_OPERATOR và warehouses.read/receive/release; không tự gán cho user |

Các giá trị mới chưa biết giữ null, không tạo số đo/door/location giả. Không đổi OrderStatus hoặc PackageStatus hiện hành làm ảnh hưởng consumer; trạng thái review và kết quả tiếp nhận là các khái niệm độc lập. Các inverse relations trên User/Trip/Package không thêm cột tương ứng vào bảng phía inverse.

## Ràng buộc và giới hạn

- Một kiện không thể đồng thời ở kho và trên chuyến. Khi biết vị trí phải có `positionObservedAt`; cả hai null nghĩa chưa xác định, không phải hàng đã có tại kho.
- Đơn HUB_TO_HUB đã gửi duyệt hoặc không còn DRAFT phải có đúng hai điểm PICKUP/DELIVERY, tham chiếu hai kho khác nhau. Constraint deferred cho phép tạo order và stops trong cùng transaction. Đơn cũ `transportMode = null` không bị tự chuyển nghiệp vụ.
- Cặp kho phục vụ có hướng và khoảng hiệu lực; exclusion constraint ngăn chồng hiệu lực ngay cả khi insert đồng thời. Khai báo tuyến phục vụ không chứng minh provider có đường và không thay snapshot matrix.
- Phiếu FROM_TRIP phải tham chiếu điểm dừng cùng kho; từng kiện phải nằm trong nhiệm vụ UNLOAD tại đó. FROM_SHIPPER phải đúng kho nguồn của đơn HUB_TO_HUB.
- Phiếu xác nhận cần người/thời điểm nhận, có chi tiết và không còn PENDING. Kiện MISSING/REJECTED hoặc DAMAGED cần lý do; không ghi số đo cho kiện chưa thực nhận. Không sửa/xóa phiếu hay chi tiết đã xác nhận/hủy. Điều chỉnh sai sót cần nghiệp vụ được truy vết riêng, chưa tự tạo policy hủy phiếu đã xác nhận.
- Parent row lock đồng bộ sửa chi tiết với xác nhận. Ghi MVCC lên package mà không đổi business version tuần tự hóa xác nhận; transaction Repeatable Read cạnh tranh bị buộc retry thay vì đọc snapshot cũ để nhận trùng. Chặn nhận trùng cùng kiện/cùng loại tiếp nhận/kho/stop. Lần bổ sung sau báo thiếu có thể xác nhận RECEIVED nếu chưa có kết quả RECEIVED trước đó.
- FK kiện đỡ ngăn tham chiếu khác bước/tự đỡ. Database **không thay thế validator hình học**: không giao nhau, tải đè, quan hệ tầng, cửa, khoảng nâng, lối thao tác và trạng thái từng bước vẫn phải qua validator.
- Phiếu là chứng từ: migration không tự di chuyển hàng, chuyển READY/DELIVERED hoặc hoàn tất Order. Service tương lai phải ghi nhận vị trí, version, sự kiện và outbox trong một transaction, kiểm tra quyền backend và chống retry trùng.
- Bản khai/số đo mới không tự backfill từ số đo hiện hành vì chưa biết nguồn nào là khai báo hay đo thực tế. Chỉ backfill `packages.orderId` từ FK `orderItemId` khi orderId đang null.
- Thêm phiếu vào `packageHistory` để API sửa đơn hiện tại không sửa/tạo lại kiện đã có chứng từ kho.

## Trước khi áp dụng migration

1. Sao lưu và phục hồi bản sao để diễn tập; kiểm tra PostgreSQL version/extension, lịch sử migration và schema drift. Không dùng `db push` thay migration này.
2. Đối soát các allocation `status IN ('ACTIVE','ALLOCATED')`, `releasedAt IS NULL` trùng package. Migration chủ động báo `HUB_RECONCILE_UNRELEASED_ALLOCATIONS_BEFORE_MIGRATION`, rollback toàn bộ; không tự giải phóng dữ liệu cũ để qua kiểm tra. Phân công lịch sử đã xong cần được xử lý bằng quyết định nghiệp vụ được audit.
3. Đối soát package.orderId khác order_items.orderId, số lượng physical allocation khác 1, scope LOCATION thiếu chi nhánh/kho và package_events.locationId không có trong locations.
4. Dừng API/worker ghi dữ liệu. ALTER TABLE/backfill/index/exclusion cần khóa và có thể kéo dài theo số lượng dữ liệu; đặt maintenance window phù hợp và kiểm tra transaction dài trước khi chạy.
5. Chạy migrate deploy bằng môi trường và quyền đã được duyệt, sau đó regenerate/redeploy backend. Client Prisma mới đọc cột mới nên không chạy backend mới trên database chưa migrate.
6. Xác nhận không bảng/cột cũ nào bị xóa, đối soát số bản ghi và smoke-test luồng cũ trước mở ghi lại.

CHECK/FK `NOT VALID` chỉ dùng cho ba ranh giới legacy: FK package_events.locationId, CHECK allocatedQuantity vật lý và CHECK hình dạng scope LOCATION. Chúng bảo vệ thao tác mới nhưng không giả định dữ liệu lịch sử đã hợp lệ. Sau đối soát, dùng VALIDATE CONSTRAINT trong đợt triển khai riêng. Không dùng `prisma migrate resolve` để che một lần chạy lỗi.

## Phục hồi

Migration được bọc transaction. Nếu một bước lỗi, PostgreSQL rollback toàn bộ thay đổi của migration. Prisma có thể vẫn ghi một lần migration thất bại; đối soát nguyên nhân và quy trình Prisma trước thử lại.

Sau khi đã commit và có chứng từ kho, không DROP cột/bảng để quay lui: dừng writer, giữ phiên bản ứng dụng tương thích hoặc forward-fix. Khôi phục backup chỉ sau khi đã bảo toàn/reconcile dữ liệu phát sinh. Không có down migration tự động phá dữ liệu.

## Kiểm chứng

Các lệnh tĩnh/ứng dụng:

```powershell
cd backend
node node_modules/prisma/build/index.js validate
npm run prisma:generate
npm run typecheck
npm run lint
npm run build
npm test -- --runInBand --testPathIgnorePatterns=postgres.spec.ts
```

Kiểm tra PostgreSQL riêng:

```powershell
# Chỉ dùng database test local, tên kết thúc bằng _test; không dùng URL production.
$env:HUB_TEST_DATABASE_URL = 'postgresql://test_user:TEST_PASSWORD@127.0.0.1:5432/tms_hub_test'
npm run test:hub-database
```

Runner không nạp .env và không fallback DATABASE_URL. Nó tạo/xóa đúng các schema UUID do lần chạy đó tạo, giữ nguyên public và dữ liệu có sẵn. Role test cần quyền tạo schema và dùng extension btree_gist; cài extension trước bằng tài khoản quản lý test nếu cần.

Suite kiểm tra migration trên fixture legacy có dữ liệu, bảo toàn bảng cũ, backfill có căn cứ, rollback khi allocation trùng, FK kho, vị trí kiện, cặp kho của đơn, route/assignment cạnh tranh, xác nhận tiếp nhận cạnh tranh, thiếu hàng, phiếu bất biến và FK kiện đỡ. Fixture chỉ gồm cột legacy liên quan, **không thay thế diễn tập trên bản sao database đầy đủ**.

Kết quả thực tế của từng bước được ghi dưới đây; không coi suite chưa chạy hoặc test mock là đã kiểm chứng PostgreSQL. Migration đã được áp dụng lên Supabase qua SQL Editor sau yêu cầu trực tiếp của người dùng.

### Kết quả phiên 30/11/2026

- Prisma validate/generate, typecheck, lint, build và `git diff --check` đạt.
- Chạy trực tiếp Jest với `--runInBand --testPathIgnorePatterns=postgres.spec.ts`: **44 suites / 259 tests đạt**, không bao gồm PostgreSQL.
- Runner PostgreSQL local không chạy được do database test không kết nối được và Docker API từ môi trường thực thi bị từ chối. Các kiểm tra SQL thực tế bên dưới đã kiểm chứng DDL/ràng buộc trên PostgreSQL; **suite nhiều connection kiểm tra cạnh tranh vẫn chưa chạy**, không được nhận là đã pass.

### Triển khai Supabase qua SQL Editor

1. Kết nối đúng project `oojcsdufmnmlnkwdbweg`; PostgreSQL 17.6, btree_gist 1.7. Không có migration dang dở, allocation trùng hoặc quan hệ package/order mâu thuẫn.
2. Phát hiện hai cột đã có từ migration khác: `order_stops.locationId`, `locations.provinceCode`, đều nullable text. Migration mới tái sử dụng đúng kiểu, giữ giá trị hiện hữu; FK kho được chuyển atomically từ SET NULL sang RESTRICT để bảo toàn lịch sử. Không chạy lại các migration cũ còn thiếu trong repository này.
3. Chạy fixture SQL trong schema UUID riêng với RLS, kiểm tra backfill, giữ dữ liệu lịch sử, vị trí mâu thuẫn, phân công trùng, hiệu lực tuyến chồng nhau, phiếu trống/nhận trùng/sửa phiếu đã xác nhận và kiện đỡ khác bước. Kết quả `fixture_checks_passed_and_rolled_back = true`; schema kiểm thử không tồn tại sau rollback.
4. Diễn tập toàn bộ migration trong transaction trên schema đích, so sánh số bản ghi và hash nội dung package ngoài trường orderId được backfill. Kết quả `live_rehearsal_passed_and_rolled_back = true`; xác nhận không còn bốn bảng/hàm mới sau rollback.
5. Áp dụng chính thức trong transaction có advisory lock, khóa writer ở các bảng nghiệp vụ liên quan, lock_timeout 5 giây, statement_timeout 30 giây. Kiểm tra lại dữ liệu trước khi commit. Ghi cùng transaction vào `_prisma_migrations` đúng tên/checksum; không dùng migrate resolve để đánh dấu một thao tác chưa thực hiện.
6. Kiểm tra lại sau commit: bốn bảng có RLS, ba miền được seed, sáu bảng cũ còn nguyên, không có user nào tự được cấp WAREHOUSE_OPERATOR, FK kho dùng RESTRICT và migration có bản ghi thành công.

| Dữ liệu | Trước | Sau |
|---|---:|---:|
| Orders | 275 | 275 |
| Packages | 2086 | 2086 |
| Trips | 0 | 0 |
| Allocations | 0 | 0 |
| Locations | 29 | 29 |
| Users | 7 | 7 |

[Truy vấn kiểm tra đã lưu trên Supabase](https://supabase.com/dashboard/project/oojcsdufmnmlnkwdbweg/sql/67a1f1f9-2c3f-4ee4-8510-3ee9b2afad95).

`node backend/scripts/prepare-hub-sql-editor.cjs` tạo file kiểm thử/diễn tập/áp dụng trong thư mục cache local, không tự kết nối database. Script áp dụng có guard từ chối khi migration đã được ghi nhận. Không chạy `db push` hoặc migrate deploy toàn bộ lịch sử để đồng bộ mù khi repository còn thiếu các migration đang có trên Supabase.
