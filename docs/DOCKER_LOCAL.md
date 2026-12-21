# Docker cục bộ — bản chính

## Bản đồ và định tuyến

Web Admin cổng 5173 dùng MapLibre GL JS với nền OpenFreeMap từ dữ liệu
OpenStreetMap. Web lấy hình tuyến và cự ly qua API `/routing/route`.
API trong nhóm `project-logictists` dùng Valhalla ở cổng 8002 và tái sử dụng
volume chỉ mục đường bộ hiện có. Lần đầu trên máy mới có thể cần chờ Valhalla dựng
chỉ mục đường bộ. Khi sửa địa chỉ chi nhánh, nhập địa chỉ và chọn ghim trên bản
đồ hoặc điền cặp tọa độ đã xác minh.

## Thu gọn `compose.yaml` ngày 12/12/2026

Compose chỉ khởi động bản chính. Hai cổng `5174` và `4001` của bản demo cũ
đã ngừng phục vụ. Các volume dữ liệu của bản demo cũ được lưu tại Docker dưới
dạng lưu trữ. Volume `thesis_demo_valhalla` chứa chỉ mục OpenStreetMap cho dịch
vụ `valhalla`. Các tệp JSON benchmark là đầu vào build cho màn mô phỏng hiện có.

Máy đang chạy tiếp image backend và frontend của bản chính. Tại thời điểm
gộp Compose, PostgreSQL trong `backend/.env` chưa có bảng
`driver_presence_confirmations`. Tính năng tài xế xác nhận có mặt tại kho cần
migration `20261212173000_driver_shift_warehouse_presence` khi đưa lên bản chính.

## Đăng nhập demo một chạm

Trang 5173 hỗ trợ nhấn trực tiếp bốn tài khoản khi `TMS_DEMO_LOGIN_ENABLED=true`
trong `backend/.env`. Backend tạo phiên đăng nhập thật cho tài khoản cố định,
kiểm tra tài khoản và grant hiện hành; giao diện không chứa mật khẩu. Nếu cờ
không được bật, API đăng nhập demo từ chối và form mật khẩu vẫn hoạt động.
Đã cấp `hcm_warehouse` cho WH-SGN-01 qua nghiệp vụ tạo tài khoản có audit.

Database hiện hữu có CHECK cũ không chấp nhận scope LOCATION. Đã áp dụng riêng
SQL trong migration `20261205110000_warehouse_login_scope_shape` sau khi thử
transaction rollback: LOCATION đủ chi nhánh/kho được nhận, thiếu chi nhánh
hoặc kho bị PostgreSQL từ chối với 23514. Không chạy các migration đang chờ
khác, không reset hay xóa dữ liệu. File migration có thể chạy lại an toàn.
Script `backend/scripts/prepare-demo-login.cjs` là thao tác chuẩn bị tường minh,
không chạy khi khởi động và không sửa tài khoản đã tồn tại sai phạm vi.

Nếu Backend cục bộ đang giới hạn dữ liệu bằng `TMS_HUB_AUTO_DEMO_ORDER_IDS`,
có thể thêm danh sách ID khách demo qua `TMS_HUB_AUTO_DEMO_CUSTOMER_IDS`.
Điều phối tự động xét cả các đơn được chỉ định và các đơn của khách demo đã
qua điều kiện lập kế hoạch. Cấu hình này vẫn áp dụng phạm vi chi nhánh của
người dùng. Để demo ở nhiều chi nhánh, để trống
`TMS_HUB_AUTO_DEMO_RESOURCE_TAG` nếu nhãn cũ chỉ trỏ đến một đội xe.

Để giữ danh sách mẫu và nhận đơn mới của mọi khách hàng, đặt
`TMS_HUB_AUTO_INCLUDE_CREATED_FROM` theo giờ UTC, ví dụ `2026-12-21T01:00:00.000Z`.
Hệ thống xét thêm đơn tạo từ mốc này, kể cả đúng thời điểm đó. Đơn vẫn phải
đủ điều kiện điều phối và thuộc phạm vi người dùng. Để trống để tắt lựa chọn
theo ngày tạo. Quay lại tab điều phối để cập nhật danh sách trước lượt tối ưu mới.

Kiểm chứng cho đăng nhập một chạm: backend build/lint đạt, 27 ca kiểm thử
auth/quyền đạt; frontend build/lint đạt, 10 ca đăng nhập/phiên đạt. Trình duyệt
đã nhấn từng tài khoản, tải lại trang, đọc profile, đăng xuất và xác nhận token
cũ trả 401. Cả bốn vai trò giữ đúng grant; chỉ ADMIN đọc được API quản lý tài
khoản, ba vai trò còn lại nhận 403; Nhân viên kho có đúng một kho được cấp.
Đây là kiểm chứng đăng nhập và các quyền trên, không phải nghiệm thu toàn bộ
luồng vận tải.

## Thu gọn ngày 05/12/2026

Chỉ dùng `compose.yaml` và nhấp đúp `start_tms.bat`. Cấu hình chính chỉ còn
bốn dịch vụ frontend, backend, optimizer và Redis trong nhóm `project-logictists`.
Đã bỏ profile `roles-test` cũ; launcher build, chạy và dừng toàn bộ nhóm.
Database chính tiếp tục lấy từ `backend/.env`; không tự chạy migration hoặc seed.

Frontend sau merge còn nhập dữ liệu trong `optimizer/benchmarks/cases`, nên build
context bổ sung thư mục này cùng `optimizer/benchmarks/demo`.

Hai container rời `tms-ready-demo-postgres` và `tms-ready-demo-redis` đã được
sao lưu rồi gỡ. Bản sao SQL PostgreSQL, snapshot Redis, cấu hình inspect và hướng
dẫn phục hồi nằm trong `.git/docker-consolidation-20261205/`; các file này có
thể chứa thông tin nhạy cảm, không đưa vào Git. Đã kiểm tra phần kết thúc dump
PostgreSQL và checksum Redis; chưa thử phục hồi vào database mới.

## Cập nhật chạy lại ngày 01/12/2026

Code frontend mới nhập JSON từ `optimizer/benchmarks/demo`. Compose bổ sung
`additional_contexts.demo_assets` để copy đúng thư mục này vào đường dẫn tương
ứng khi build frontend; optimizer cũng đóng gói catalog và dữ liệu demo cùng
ứng dụng. Không cần mở build context thành toàn bộ repo hoặc copy `.env` vào
image. Cơ chế named context theo [tài liệu Docker](https://docs.docker.com/reference/compose-file/build/#additional_contexts).

Trong lượt khởi động này, ổ C gần đầy khiến vùng dữ liệu Docker bị chuyển sang
chỉ đọc và WSL không phản hồi. Đã dọn cache npm có thể tải lại, dừng Docker và
khởi động lại WSL; không xóa image, volume hay file đĩa ảo Docker. Sau khôi phục,
backend được build trước rồi launcher build hoàn chỉnh và chạy thành công.
Nếu gặp lại lỗi `EROFS` hoặc `No space left on device`, kiểm tra dung lượng ổ
chứa dữ liệu Docker trước khi build lại; không xóa `docker_data.vhdx` để dọn chỗ.

Kiểm chứng cuối: `start_tms.ps1 -NoBrowser` hoàn tất với exit code 0, cả bốn dịch
vụ healthy. Web 5173, backend `/health/ready`, optimizer `/health` và `/demo/cases`
đều trả HTTP 200; catalog hiện có một kịch bản. Không chạy migration hoặc seed.

Ngày gom cấu hình: 22/11/2026. Người dùng chọn **bản chính dùng backend/.env**, không chọn bản test ba vai trò.

## Chạy hằng ngày

Mở Docker Desktop, rồi nhấp đúp `start_tms.bat` ở thư mục gốc. Script gọi `start_tms.ps1` và dùng duy nhất `compose.yaml` với `--env-file backend/.env`. Không cần chọn từng container. Sau lần build đầu, có thể bật/tắt cả nhóm `project-logictists` trong Docker Desktop.

Nhóm mặc định có năm dịch vụ:

| Service | Host | Kết nối nội bộ |
|---|---|---|
| frontend | localhost:5173 | Gọi API/socket public tại localhost:4000 |
| backend | localhost:4000 | Dùng PostgreSQL trong .env, Redis và optimizer trong nhóm |
| optimizer | localhost:8000 | Python/FastAPI/OR-Tools hiện có |
| valhalla | localhost:8002 | Dựng ma trận và hình tuyến từ dữ liệu OpenStreetMap |
| redis | localhost:6379 | Giữ volume project-logictists_tms_redis_data hiện hữu |

Backend chạy trực tiếp `dist/src/main.js`, không chạy hook `start:dev`, migration, seed hay reset ngày đơn. Database vận hành và upload bind mount được giữ. `NODE_ENV` theo backend/.env. Frontend nhận hai biến public `VITE_API_URL` và `VITE_SOCKET_URL` qua build args. Các thư viện optimizer được cố định trong `optimizer/docker-constraints.txt`.

Nếu cần xem log hoặc dừng:

```powershell
docker compose --env-file backend/.env ps
docker compose --env-file backend/.env logs --tail 100 backend frontend
.\start_tms.ps1 -Stop
```

Không dùng `down -v` để dừng vì lệnh đó có thể xóa dữ liệu volume. Đổi public token/địa chỉ API thì chạy launcher để build lại frontend. Các biến public hiện được bổ sung trong cùng backend/.env; các giá trị backend đã có không bị thay. Launcher không còn quét rồi kill hàng loạt Node/Python. Khi cổng bị chiếm, dừng bản source cũ đang chạy trong terminal của nó.

## Dữ liệu test cũ đã lưu trữ

Các mục trong ảnh người dùng gửi là container, không phải nhiều file Docker. Trước khi gỡ container rời đã lưu đầy đủ docker inspect và chụp volume khi PostgreSQL/Redis đang dừng, sau đó kiểm tra đọc được từng file tar gzip:

| Container cũ | Cách giữ dữ liệu |
|---|---|
| tms-three-roles-test-20261122 | Giữ volume PostgreSQL 16 và snapshot lưu trữ |
| tms-three-roles-redis-20261122 | Giữ volume Redis test và snapshot lưu trữ |
| tms-shift-rehearsal-20261114 | Giữ volume PostgreSQL 17 và snapshot; không chạy mặc định |
| tms-chinh-check-1792143615343 | Giữ volume PostgreSQL 17, snapshot, cấu hình bind /backup cũ; không chạy mặc định |

Container được gỡ bằng docker rm **không có -v**. Các volume vẫn tồn tại. Nơi sao lưu cục bộ được ghi trong `.git/docker-consolidation-path.txt`; thư mục đích chứa file `.inspect.json` và `.tgz` tương ứng, cùng bản compose/launcher/.env trước khi thay đổi. Những file inspect/.env có thể chứa credential nên giữ trong .git, không đưa vào Git hoặc gửi công khai.

Hai database PostgreSQL 17 có thể được tạo lại container từ thông tin Image, Mounts, Env, Cmd và PortBindings trong inspect JSON, gắn lại đúng volume còn giữ. Nếu phải phục hồi snapshot, giải nén vào một volume mới trống, dùng đúng major PostgreSQL và đối soát trước khi chuyển kết nối; không ghi đè volume hiện có. Bind backup của tms-chinh-check vẫn ở vị trí cũ, không bị xóa.

## Khôi phục dữ liệu test lưu trữ

Profile test cũ đã được gỡ khỏi Compose. Volume và snapshot vẫn được giữ;
việc bỏ khai báo service không xóa dữ liệu Docker. Khi cần phục hồi, tạo môi
trường test riêng theo thông tin inspect và phiên bản PostgreSQL tương ứng.
Không trỏ dữ liệu test vào database vận hành trong `backend/.env`.

## Kiểm chứng đã thực hiện

- Compose config hợp lệ; launcher PowerShell parse và chạy thành công từ đầu đến healthcheck. Build thật cả backend, frontend và optimizer trên Linux.
- Sau gom: Docker chỉ còn bốn container, cùng project project-logictists, tất cả healthy. Các container rời cũ đã gỡ, volume vẫn tồn tại; bốn snapshot tar gzip đã được kiểm tra đọc thành công.
- Web `/` và URL trực tiếp `/orders` trả HTTP 200; trình duyệt Playwright tải được form đăng nhập thật và chụp ảnh `.git/docker-main-login.png`.
- Backend `/health/ready` trả 200, database CONNECTED; CORS chấp nhận origin http://localhost:5173.
- Redis trả PONG; backend gọi được optimizer bằng hostname nội bộ `optimizer` và nhận HTTP 200.
- Optimizer `/health` trả 200, `/demo/cases` trả 21 kịch bản. Image chứa các file cases cần cho demo; không chỉ có API health.
- Test `tests/test_demo_endpoints.py` chạy trong chính image optimizer, không có mạng: 8/8 đạt, 17,49 giây. Phiên bản FastAPI 0.142.2, NumPy 2.2.6, SciPy 1.15.3 khớp constraints lấy từ venv.
- Byte gốc của backend/.env được giữ nguyên, chỉ nối thêm phần Compose/public frontend; không đưa file này vào image hoặc Git. `git diff --check` đạt.

Đã sửa lỗi EACCES ở cache cấu hình Vite khi chạy image bằng user node, rồi build/chạy lại đủ healthcheck. Bản chính đang được để chạy để người dùng mở web. Không chạy migration, seed tài khoản hoặc nghiệm thu lại toàn bộ nghiệp vụ/Mapbox bằng dữ liệu vận hành trong nhiệm vụ gom Docker.
