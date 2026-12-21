> API web admin cho luồng liên kho: [hợp đồng, migration và kiểm chứng ngày 01/12/2026](docs/HUB_ADMIN_API_UPDATE.md).

# Logistics TMS

> **Đối chiếu cấu hình 01/12/2026:** đã chốt ba chi nhánh HAN/Bắc, DAD/Trung, SGN/Nam; hợp nhất vận hành NTR vào DAD và giữ lịch sử. Danh mục Supabase do người dùng cung cấp cho thấy thiếu `customer_branches` và `driver_shifts` so với backend. Chưa coi database thật đủ điều kiện chạy toàn luồng. Xem [cấu hình mạng và bước đối soát tiếp theo](docs/HUB_NETWORK_SETUP.md).

## Backend liên kho

Đã bổ sung API đơn liên kho, kiểm đếm/xuất nhận kiện, thực thi điểm kho và phân quyền Điều phối viên lập kế hoạch — Trưởng chi nhánh duyệt. Điều phối viên được xếp đơn READY toàn mạng. Người dùng xác nhận migration quyền mới đã áp dụng và kiểm tra thành công trên Supabase ngày 01/12/2026; kiểm thử tích hợp PostgreSQL backend vẫn chưa chạy; web admin đã bổ sung màn hình và contract liên kho; mobile chưa khôi phục theo quyết định hiện tại. Xem [phạm vi web và phần còn chặn](docs/HUB_WEB_ADMIN.md). Xem [API, quy trình, kiểm chứng và giới hạn](docs/HUB_BACKEND.md).

## Database liên kho — 30/11/2026

Đã bổ sung schema/migration cho vận chuyển liên kho, tiếp nhận kiện và quan hệ xếp chồng 3D; giữ mọi bảng hiện có. Đã áp dụng lên Supabase theo yêu cầu người dùng, kiểm chứng rollback và dữ liệu sau commit. Đây là nền tảng database, chưa phải API/UI kho hoàn chỉnh. Xem [phạm vi, kiểm chứng và biên bản triển khai](docs/HUB_DATABASE_FOUNDATION.md).

## Gỡ phần mobile — 16/10/2026

Đã gỡ mã nguồn app `mobile/`, module backend `driver-mobile` (các endpoint `/driver/*`), adapter optimizer `/validate-execution-path` và test/seed/script riêng. Không còn lệnh `driver:*`, `test:driver*` hoặc `start:driver-demo`. Các tài liệu `MOBILE_DRIVER_*.md` chỉ giữ làm lịch sử thiết kế.

Trên workspace cục bộ, dependency/build cũ trong `mobile/node_modules` và `mobile/dist` có thể còn vì công cụ chặn xóa thư mục đệ quy; chúng không thuộc mã nguồn Git và không còn cấu hình app để chạy/build.

Giữ API quản lý tài xế `/drivers`, auth/quyền, điều phối/optimization, web, storage/outbox dùng chung và schema/migration. Outbox vẫn xử lý sự kiện tài xế đã lưu trước khi gỡ để tránh bỏ mất sự kiện đang chờ; không còn API tạo mới các sự kiện này. Không thay đổi database hoặc tệp POD đã lưu.

Hệ thống TMS gồm NestJS/PostgreSQL/Redis, React/Ant Design và Optimization Engine FastAPI + OR-Tools.

## Tài liệu Web Admin

[Xem tài liệu Web Admin TMS](docs/WEB_ADMIN.md): khách hàng, đội xe/lịch, đơn–kiện, giám sát chuyến, Dashboard và các biên bản database liên quan.

## Chuyển về TMS thuần vận tải

Web và API hiện dùng luồng đơn vận chuyển tại `/orders`. Catalog, giỏ hàng, tồn kho và xử lý bán lẻ đã được gỡ khỏi ứng dụng và dữ liệu seed.

Migration `20261108100000_remove_retail_sales` đã xóa 25 bảng bán lẻ. Bảng dùng chung giữ lịch sử đơn, kiện, phân công và chuyến. `Order.orderType` giúp nhận diện đơn bán lẻ cũ và loại chúng khỏi điều phối mới. Một số mã tham chiếu cũ trên bảng dùng chung vẫn được lưu để đối soát với bản sao lưu.

Trước khi nâng cấp lên môi trường đang dùng, dừng API và worker cũ, sao lưu đầy đủ PostgreSQL, đối chiếu lịch sử `_prisma_migrations` bằng `npm run auth:preflight` rồi thử trên bản sao có cùng lịch sử schema.

## Phân loại kiện và xếp chồng demo

Chính sách kiện (`20261108110000_package_handling_policy`) gán cho kiện cũ loại `UNCLASSIFIED` và tiếp tục đặt sàn. Form `/orders` lưu loại kiện, khả năng đặt ở tầng trên, tải tối đa bao bì chịu ở phía trên (gram) và lựa chọn không đặt hàng lên trên.

Để bật mô hình nâng demo, đặt `TMS_DEMO_STACK_MAX_TIERS` và `TMS_DEMO_STACK_CLEARANCE_MM` trong cấu hình backend. Ví dụ thử nghiệm có thể dùng 3 tầng và 50 mm khoảng hở. `TMS_DEMO_STACK_OWNER_MODE=SAME_CUSTOMER` (mặc định) chỉ ghép kiện của cùng khách hàng, kể cả khác đơn. `ANY_CUSTOMER` cho phép ghép kiện của khách khác. Cả hai chế độ vẫn chặn đè kiện dễ vỡ, kiện chưa phân loại và kiện có yêu cầu không đặt hàng lên trên.

Mô hình giả định cửa sau cao bằng lòng thùng, thiết bị nâng chuyển được kiện tại cao độ thao tác và cùng một mặt đáy xuyên suốt chồng. Kiện đỡ phải có trên xe trước khi đặt kiện trên và được dỡ sau. Mỗi đế phải chịu được tổng tải phía trên và tổng này phải nhỏ hơn 30% khối lượng đế. Điều phối thủ công kiểm tra điều kiện này trên thứ tự điểm dừng đã chọn. Điều phối tự động thử bố trí chồng khác đơn trên các tuyến đã tìm được, rồi giữ bố trí cũ nếu kiểm tra đường nâng/dỡ thất bại. Cấu hình backend chặn bật mô hình demo ở môi trường production.

`TMS_TOP_LOAD_PROTECTION_FEE_VND` tùy chọn là phụ phí cố định mỗi đơn demo. Có phí khi ít nhất một kiện thường đã khai báo sức chịu tải và khách chọn không đặt hàng lên trên. Mức phí được lưu trên đơn nháp, hiển thị trước xác nhận và chỉ chốt khi điều phối ghi nhận khách đồng ý. Để biến này chưa cấu hình nếu chỉ cần thử quy tắc bảo vệ kiện.

Ở **Điều phối tự động → Demo**, chọn **So sánh chi phí xếp chồng ba tầng**. Chạy một lượt tắt và một lượt bật **Cho phép xếp chồng demo** với cùng ngân sách tìm kiếm để xem chi phí, số xe và quãng đường cạnh nhau. Ma trận đường và chi phí của kịch bản là dữ liệu giả lập. Chọn tuyến xe trên bản đồ để mở sơ đồ. Sơ đồ mặc định hiển thị bố trí sau điểm dừng. Tại điểm giao, bấm **Xem dỡ từ đầu** rồi **Dỡ kiện tiếp theo** để xem số kiện, tải và bố trí cập nhật theo thứ tự đã kiểm tra.

Kịch bản **Xếp chồng cùng khách và khác khách** cho thấy kiện của khách thứ hai nằm trên kiện của khách thứ nhất khi chọn **Cho phép kiện khác khách hàng**. Chọn **Chỉ kiện cùng khách hàng** để xem hai kiện nằm riêng trên sàn trong cùng tuyến.

## Chạy bản chính — một nhóm Docker

Docker mặc định dùng phạm vi đơn thông thường. Đặt `TMS_HUB_DEMO_COHORT_BRANCH=BRANCH-SGN` nếu cần chọn 10 đơn demo HCM, ưu tiên tuyến kho đang hiệu lực. Yêu cầu liên kho hiển thị nhóm demo này cùng các đơn nghiệp vụ. Điều phối tự động chỉ lấy các đơn đủ điều kiện trong nhóm demo đã chọn. Lập kế hoạch thủ công vẫn chọn được đơn Mobile/QA có đủ điều kiện. Demo lịch tài xế dùng bộ dữ liệu đầy đủ.

Có thể chọn chính xác bộ đơn demo bằng `TMS_HUB_AUTO_DEMO_ORDER_IDS` trong `backend/.env`, dùng danh sách ID phân cách bởi dấu phẩy. Đặt thêm `TMS_HUB_DEMO_COHORT_BRANCH=BRANCH-SGN` để Yêu cầu liên kho hiện đúng nhóm demo đã chọn cùng các đơn nghiệp vụ. `TMS_HUB_AUTO_DEMO_RESOURCE_TAG=DEMO89-SGN` giới hạn job vào đội xe và tài xế demo dành riêng. Phạm vi đơn áp dụng trước phân trang preview, khi chạy job và khi áp dụng phương án. Để trống cả danh sách ID và mã chi nhánh demo để quay về phạm vi thông thường.

Trang đăng nhập tại **http://localhost:5173** có bốn ô vai trò. Với cấu hình
`TMS_DEMO_LOGIN_ENABLED=true` trong `backend/.env`, nhấn ô tài khoản là đăng nhập
ngay bằng phiên thật, không cần nhập mật khẩu: `admin`, `hcm_lead`,
`hcm_transport`, `hcm_warehouse` (kho WH-SGN-01). Thao tác dùng dữ liệu của
database trong `.env`. Đổi cờ thành `false` rồi chạy lại Docker để tắt đăng nhập
một chạm; form tài khoản/mật khẩu vẫn dùng được. Không còn mở trang riêng tại 5182;
script `backend/tests/start-web-role-demo.cjs` chuyển sang launcher Docker chính.

Người nhận tra cứu đơn liên kho bằng mã đơn tại **http://localhost:5173/tra-cuu**. Xem [quy tắc hiển thị và API tra cứu](docs/HUB_WAREHOUSE_BOOKING_PAYMENT.md#tra-cứu-đơn-cho-người-nhận).

**Trên Windows dùng `start_tms.bat`.** Launcher dùng `compose.yaml` cùng `compose.windows.yaml` và chạy optimizer từ `optimizer\.venv\Scripts\python.exe` trên Windows. Cần cài các gói trong `optimizer/requirements.txt` vào môi trường này trước lần đầu chạy.

1. Mở Docker Desktop và chờ Engine sẵn sàng.
2. Cấu hình PostgreSQL qua `DATABASE_URL` và `DIRECT_URL`, JWT và CORS trong **`backend/.env`**. Frontend dùng hai biến public `VITE_API_URL` và `VITE_SOCKET_URL`. Docker chạy sẵn Valhalla cho tuyến đường, còn bản đồ Web Admin dùng MapLibre với nền OpenFreeMap từ dữ liệu OpenStreetMap.
3. Nhấp đúp **`start_tms.bat`**. Lần đầu cần tải image/dependency và build; các lần sau tái sử dụng cache. Script đợi healthcheck rồi mở **http://localhost:5173**.
4. Nhóm **`project-logictists`** chạy web, backend, Redis và Valhalla. Backend gọi `host.docker.internal:18000`. Optimizer chỉ lắng nghe trên loopback Windows. Launcher dùng WMI để khởi chạy độc lập với cửa sổ lệnh và kiểm tra tiến trình giữ cổng. Nếu cổng đang do một bản Uvicorn chạy thủ công giữ, hãy chờ bản đó xử lý xong rồi đóng nó trước khi chạy launcher.

Xem `active_jobs` tại `/health` và lịch sử khởi động, dừng, mã thoát tại `logs/optimizer-windows.log`. Đợi hết job trước khi dùng `-Stop`, `-Build` hoặc chuyển chế độ. Khi Python thoát bất thường, tiến trình giám sát thử khởi động lại dịch vụ tối đa ba lần liên tiếp với khoảng chờ 1, 2 và 4 giây. Bộ đếm lỗi đặt lại sau 5 phút chạy ổn định. Dịch vụ mới không khôi phục được trạng thái ALNS chỉ có trong RAM.

Khi bật `TMS_OUTBOX_INSTANCE_ID` như cấu hình Compose, mỗi hàng đợi tối ưu lưu một mã riêng trong Redis. Job mới mang mã này để các backend dùng chung PostgreSQL nhưng khác Redis không nhận nhầm job của nhau. Giữ volume Redis khi tạo lại container và cập nhật đồng bộ các backend dùng chung database. Job cũ chưa có mã vẫn dùng cơ chế tương thích trước đây.

| Dịch vụ chính | Địa chỉ |
|---|---|
| Web | http://localhost:5173 |
| Backend | http://localhost:4000 |
| Optimizer Windows | http://127.0.0.1:18000/health |
| Redis | localhost:6379; chỉ dùng cho ứng dụng |

Khi chạy Backend trên máy Windows với `VALHALLA_URL=http://127.0.0.1:8002`, có thể khởi động riêng Valhalla bằng `docker compose up -d valhalla`. Lần đầu Valhalla tải và dựng dữ liệu đường bộ Việt Nam. Các lần sau dùng lại dữ liệu trong volume `thesis_demo_valhalla`.

Chạy từ PowerShell tại thư mục gốc:

```powershell
.\start_tms.ps1
# Build lại image khi có thay đổi code hoặc biến Vite:
.\start_tms.ps1 -Build
# Không tự mở trình duyệt:
.\start_tms.ps1 -NoBrowser
# Dừng, giữ container và dữ liệu:
.\start_tms.ps1 -Stop
```

Để quay lại chế độ toàn Docker, dừng launcher bằng `start_tms.bat -Stop` rồi dùng các lệnh dưới đây. Optimizer Docker dùng cổng 8000.

```powershell
docker compose --env-file backend/.env up -d --build --wait
docker compose --env-file backend/.env ps
docker compose --env-file backend/.env logs --tail 100 backend
docker compose --env-file backend/.env stop
```

Launcher dùng `--env-file backend/.env` để Compose lấy đúng cấu hình cho cả backend lẫn frontend. Sau khi đổi địa chỉ API hoặc public Mapbox token, chạy lại launcher để build frontend. Nếu cổng đang do một bản Node/Python chạy thủ công chiếm, dừng bản đó trong terminal của nó; launcher không tự tắt các tiến trình khác.

PostgreSQL bản chính vẫn là database trong `.env`; không tạo PostgreSQL khác để thay thế, không tự chạy migration, seed, reset hoặc dời ngày đơn. Đọc [hướng dẫn nâng cấp sau merge](MERGE_RECOVERY.md) và đối chiếu lịch sử migration trước khi nâng cấp schema. Các tài khoản `roles_test_*` thuộc database test riêng, không tự được tạo trên bản chính.

Backend trên nhánh tích hợp dùng schema Supabase đã bỏ `orders.transportMode`. API vẫn nhận `transportMode=HUB_TO_HUB` để lọc và trả trường này trong chi tiết đơn. Đơn đã qua quy trình duyệt được nhận diện bằng `reviewStatus`; bản nháp liên kho do API tạo có mã `HUB-`. Supabase ghi nhận migration `20261210191500_remove_transport_mode`, hiện thiếu tệp SQL tương ứng trong Git. Cần đối chiếu lại tệp gốc trước khi dùng lịch sử migration của nhánh để dựng database mới hoặc nâng cấp database cũ.

`compose.yaml` chạy một nhóm `project-logictists` gồm Web Admin, API, optimizer, Redis và Valhalla. Web ở cổng `5173`, API ở cổng `4000` và kết nối PostgreSQL lấy từ `backend/.env`. Xem [hướng dẫn Docker cục bộ](docs/DOCKER_LOCAL.md).

Nếu cần phát triển bằng source ngoài Docker, vẫn có thể chạy `npm run start:dev` trong backend, `npm run dev` trong frontend và `start_optimizer.ps1` cho Python. Chỉ chạy một bản trên mỗi cổng. Hook dời ngày demo chỉ áp dụng ở lệnh source `start:dev`, không chạy qua launcher Docker mới.

## Kiểm tra

- Backend unit/contract: `cd backend && npm test`
- PostgreSQL concurrency: đặt `TEST_DATABASE_URL` trỏ tới database dùng một lần, rồi `npm run test:postgres`
- Backend lint/build: `npm run lint` và `npm run build`
- Frontend: `cd frontend && npm run lint && npm test && npm run build`
- Optimizer trên Windows: `cd optimizer` rồi chạy `.\.venv\Scripts\python.exe -m pytest -q`.

Optimization job có idempotency key, outbox và worker lease. Trip Plan chỉ được publish sau khi backend kiểm tra lại version đơn, tài nguyên, reservation và load plan trong transaction. Socket.IO chỉ báo có thay đổi; client luôn tải lại snapshot từ API.

## Thời gian giao và penalty trễ

Khách không chọn hạn giao cứng. Đơn được miễn phạt trong `deliveryGraceDays`
tính từ `orderedAt` gốc; giao sau đó vẫn được phép và penalty tăng tuyến tính
theo thời gian trễ, dùng mode/mức phạt đang cấu hình ở chi nhánh. `NONE` không
thu phạt tài chính; objective vẫn có penalty vận hành riêng, không là khoản thu.
Không tự đổi số ngày miễn phạt hoặc mức phạt khi lập kế hoạch.

Chi nhánh dev Hà Nội hiện dùng miễn phạt 2 ngày, sau đó 50.000 VND/đơn/ngày trễ,
tính tỷ lệ theo thời gian thực và làm tròn VND; có thể chỉnh ở cấu hình chi nhánh.

Ca xe/tài xế và các kiểm tra an toàn vẫn bắt buộc. Phạm vi lập kế hoạch 7 ngày
chỉ là phạm vi tài nguyên được đưa vào một lượt tối ưu, không phải hạn của đơn.
Chuyển ngày lập kế hoạch giữ nguyên tuổi đơn, kể cả khi `orderedAt` trước mốc
lập kế hoạch. Các cửa sổ giao legacy không được dùng để loại đơn bán hàng.

`npm run start:dev` tự dời ngày cho đơn seed demo quá hạn,
chưa phân công, chưa có lịch hẹn giao và có đủ khung giờ. Hook giữ giờ và
khoảng cách giữa các mốc lịch. PostgreSQL từ xa chỉ chạy hook khi
`ALLOW_TEST_DATA_MUTATION=true`. Production bỏ qua hook.

Trong thư mục `backend`, chạy `npm run test-data:orders-today:preview` để xem
trước hoặc `npm run test-data:orders-today` để reset demo thủ công. Sau khi dời
lịch, chạy tối ưu mới để lấy snapshot mới. Tuổi đơn ngoài bộ seed demo vẫn
tính từ ngày đặt gốc.

## Biến môi trường quan trọng

Khi chạy backend ngoài Docker, cấu hình `DATABASE_URL`, `JWT_SECRET`, `REDIS_URL`, `TMS_ROUTING_PROVIDER=VALHALLA` và `VALHALLA_URL` trong `backend/.env`. Frontend có hai biến `VITE_API_URL` và `VITE_SOCKET_URL` trong mẫu `frontend/.env.example`.
