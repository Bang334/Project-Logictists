> **Cập nhật 01/12/2026:** người dùng xác nhận đã chạy thành công cả SQL kiểm chứng rollback, SQL áp dụng migration quyền và hai truy vấn kiểm tra sau áp dụng; không có lỗi. Đây là kết quả do người dùng cung cấp, chưa được agent kiểm tra trực tiếp trên Supabase. Kiểm thử tích hợp PostgreSQL/FastAPI và toàn luồng vẫn chưa nghiệm thu.

# Backend vận chuyển liên kho

## Quyết định áp dụng

Yêu cầu đã cho phép triển khai. Quyết định mới của người dùng thay thế phân quyền lập kế hoạch ngày 22/11:

| Vai trò | Trách nhiệm |
|---|---|
| ADMIN | Quản trị mạng kho, tuyến phục vụ, tài khoản và cấu hình. Admin cấp công ty có thể phát hành chuyến đã duyệt. Khi Admin áp dụng job tối ưu tự động, hệ thống duyệt và phát hành chuyến mới trong cùng transaction. |
| TRANSPORT_DISPATCHER | Xử lý đơn thuộc chi nhánh; lập, sửa và phát hành kế hoạch của chi nhánh quản lý xe |
| BRANCH_DISPATCH_LEAD | Đọc và duyệt đúng phiên bản kế hoạch của chi nhánh; không lập kế hoạch |
| WAREHOUSE_OPERATOR | Đọc, tiếp nhận và xuất kiện tại đúng kho được cấp bằng scope LOCATION |
| RESOURCE_MANAGER | Giữ quyền tài nguyên cũ để tương thích; không tự đổi hoặc xóa tài khoản hiện hữu |
| DRIVER / CUSTOMER | API thực thi chuyến được phân công / yêu cầu và tracking của khách sở hữu |

Điều phối viên được **xem và xếp đơn liên kho READY toàn mạng** để ghép hàng cả chiều đi và chiều về. Quyền sửa/duyệt yêu cầu gốc vẫn ở chi nhánh nguồn. Quyền xác nhận vật lý ở kho tương ứng. Không mở quyền sửa đơn toàn công ty chỉ vì được xếp đơn vào chuyến.

Giữ mọi bảng cũ và đơn legacy `transportMode = null`; không tự chuyển đơn địa chỉ thành đơn kho. Các API mới là phần backend, chưa chuyển giao diện web/mobile sang contract mới.

## Quy trình thực hiện

1. Khách hoặc Điều phối viên tạo bản nháp với kho nguồn/đích, liên hệ và kiện. Backend lấy địa chỉ/tọa độ từ kho đang hoạt động, không nhận địa chỉ dân cư làm điểm giao liên kho. Hai kho phải khác nhau và có tuyến phục vụ đúng chiều còn hiệu lực.
2. Gửi duyệt: `reviewStatus = SUBMITTED`. Điều phối viên nguồn trả `NEEDS_INFORMATION`, `REJECTED` hoặc `APPROVED`, ghi người/thời gian/lý do. Chỉ bản nháp chưa gửi hoặc cần bổ sung được sửa.
3. Chốt dịch vụ: xác nhận đúng phụ phí đã báo, Order thành `CONFIRMED`, lưu `serviceConfirmedAt`. **Kiện vẫn DRAFT**, không coi xác nhận dịch vụ là hàng đã có trong kho.
4. Kho nguồn lập phiếu `FROM_SHIPPER`, kiểm đếm từng kiện, lưu kích thước mm/gram thực tế và tình trạng. Kiện tốt đã xác nhận mới `READY` và có `currentLocationId`. Bản khai giữ ở `declared*`; đo khác bản khai phải có lý do. Hàng hỏng không được đưa vào hàng đợi sẵn sàng.
5. Điều phối viên lập kế hoạch từ hàng đợi toàn mạng; vẫn kiểm tra nguồn vật lý, tuyến, khả dụng tài nguyên, pickup trước delivery, tải mỗi chặng và bố trí động từ optimizer hiện hữu. Khi áp dụng và phát hành, backend kiểm tra lại dữ liệu trong transaction. Không trộn HUB_TO_HUB với luồng giao địa chỉ trong một kế hoạch.
6. Trưởng chi nhánh duyệt phiên bản. Điều phối viên vận tải hoặc Admin cấp công ty phát hành đúng phiên bản đã duyệt. Sửa kế hoạch làm mất phê duyệt trước đó. `LoadPlan.sourceTripVersion` gắn với phiên bản đã duyệt; `supportPackageId` được lưu theo bước sau khi các placement trong bước đã tồn tại.
7. Tài xế xác nhận đến/rời các điểm đúng thứ tự. Kho nguồn xác nhận LOAD theo nhiệm vụ và phương án bố trí đã duyệt; kiện chuyển từ kho sang `currentTripId`. Kho đích xác nhận phiếu `FROM_TRIP` sau khi tài xế đã đến kho; không dùng việc tài xế đến/rời để tự xác nhận hàng đích.
8. `RECEIVED + GOOD` ở đích đưa kiện về kho đích và `DELIVERED`. `DAMAGED` giữ trạng thái hỏng; `MISSING/REJECTED` không xóa hàng còn trên xe, nhiệm vụ nhận ghi 0 và điểm dừng chưa hoàn tất. Phiếu xác nhận bất biến. Có thể tạo phiếu tiếp theo để thực nhận kiện còn thiếu; không sửa chứng từ cũ.
9. Order chỉ hoàn tất khi mọi kiện `DELIVERED`; Trip chỉ hoàn tất khi hết hàng trên xe, xong nhiệm vụ và tài xế đã xác nhận đến `DEPOT_END`. Kết thúc Trip không tự hoàn tất mọi Order.

Các lệnh mới dùng `Idempotency-Key` 16–100 ký tự (`a-zA-Z0-9_-`). Retry cùng key/payload trả kết quả cũ sau kiểm tra lại phiên/quyền; cùng key khác payload trả 409. Các thao tác sửa/xác nhận dùng version; có transaction, khóa order/package/trip và outbox cùng commit. Cần test PostgreSQL để chứng minh khóa hoạt động, không suy từ test repository mock.

## API

Tiền tố chung theo cấu hình hiện tại của server. `page` mặc định 1, `pageSize` mặc định 25, tối đa 100.

| API | Mục đích |
|---|---|
| `GET /hub/orders` | Danh sách yêu cầu trong phạm vi sửa/xem gốc hoặc khách sở hữu |
| `GET /hub/orders/ready` | Hàng đợi liên kho READY toàn mạng, có phân trang, cần `trips.plan`. Chỉ hiện đơn có tuyến còn hiệu lực ở chặng xuất phát từ kho nguồn. |
| `GET /orders/available-for-dispatch?transportMode=HUB_TO_HUB&dispatchMode=MANUAL&branchId=…&limit=250&offset=0` | Cần quyền đọc đơn và lập chuyến tại chi nhánh cụ thể. Trả mảng theo thứ tự đơn từ kho nguồn toàn mạng, chặng trung chuyển và phần hàng cần lập lại theo quyền chi nhánh. Header `X-Total-Count` đếm toàn hàng đợi. Web tải lại khi tổng thay đổi hoặc trùng mã định danh giữa các trang theo thao tác Thử lại. |
| `GET /orders/available-for-dispatch?transportMode=HUB_TO_HUB&dispatchMode=AUTOMATIC&branchId=…` | Danh sách xem trước và số tổng của điều phối tự động. Lọc theo tuyến đang hiệu lực và kho lấy hàng của chi nhánh đã chọn. `branchId=ALL` cần quyền tối ưu toàn công ty. Bàn lập chuyến thủ công kiểm tra tuyến riêng cho từng chặng trung chuyển. |
| `GET /drivers/available?transportMode=HUB_TO_HUB&at=…` | Danh sách ứng viên có ca và không nghỉ phép đã duyệt tại thời điểm bắt đầu, gửi giờ có múi giờ. Nếu thiếu `at` dùng thời điểm hiện tại. Khi lập hoặc phát hành chuyến, API tiếp tục kiểm tra toàn bộ khoảng lịch thực hiện. |
| `POST /hub/orders` | Tạo yêu cầu nháp |
| `GET /hub/orders/:id` | Chi tiết yêu cầu |
| `PATCH /hub/orders/:id` | Sửa bản khai trước xử lý vật lý |
| `POST /hub/orders/:id/submit` | Gửi duyệt, body `{version}` |
| `POST /hub/orders/:id/review` | Body `{version, decision, note?}` |
| `POST /hub/orders/:id/confirm-service` | Body `{version, acceptedProtectionFeeVnd}` |
| `POST /hub/orders/:id/cancel` | Body `{version, reason}`; chặn sau tiếp nhận/phân công |
| `GET /hub/orders/:id/tracking` | Timeline và lịch trình của đơn; tối đa 100 sự kiện mỗi luồng và 100 điểm lịch trình. `packages[].tripIds` chứa mã định danh các chuyến thuộc lịch trình đã phát hành có phân bổ hiệu lực hoặc bằng chứng xử lý của kiện, theo thứ tự chặng. `currentTrip` vẫn là chuyến đang giữ kiện. |
| `GET /warehouses` | Danh sách kho trong phạm vi được cấp |
| `GET /warehouses/network` | Danh mục kho hoạt động toàn mạng để chọn điểm |
| `POST /warehouses` | ADMIN tạo kho, có chi nhánh, mã tỉnh, tọa độ, giờ mở/đóng |
| `GET/POST /warehouses/service-routes` | Xem tuyến hiệu lực / ADMIN khai báo cặp kho có hướng và hiệu lực |
| `GET /warehouses/:id/packages` | Các kiện có vị trí vật lý tại kho |
| `GET /warehouses/:id/stops` | Chuyến và nhiệm vụ tại kho, kèm `trip.departureDriverStatus` để hiển thị trạng thái nhận chuyến trước lần rời đầu tiên. Thêm `view=today` để lấy lượt theo ngày tại múi giờ kho. |
| `GET /warehouses/:id/vehicles?view=roster` | Xe thuộc kho đỗ và xe rảnh đang đỗ thực tế tại đây. Trả trạng thái, mốc hiện diện và `canCheckIn` / `canCheckOut` cho hai thao tác luân phiên. |
| `GET /warehouses/:id/vehicles?view=parked` | Chỉ xe có mốc đỗ được ghi nhận tại kho và đã được giải phóng khỏi chuyến. Trả giờ cùng nguồn `TRIP` (khớp mốc đến của điểm dừng) hoặc `WAREHOUSE` (xác nhận tại kho). |
| `GET /warehouses/:id/vehicles?view=parking-overview` | Điều phối viên đối soát xe trong chi nhánh. Xe chưa rõ hiện diện có `warehousePresentSince: null`, với nguồn `LAST_POSITION` khi tọa độ lưu trùng kho hoặc `REGISTERED_DEPOT` khi chỉ có hồ sơ kho đỗ. Lượt rời ngoài chuyến mới hơn vị trí lưu loại xe khỏi danh sách. |
| `GET /warehouses/:id/vehicles/lookup?plateNumber=…` | Điều phối viên tra biển số đã chuẩn hóa trong phạm vi kho quản lý. API chỉ trả định danh và phiên bản để ghi nhận xe đủ điều kiện. Xe đã có chuyến hoặc ghi nhận ở kho khác trả trạng thái tương ứng. |
| `GET/POST /warehouses/:id/receipts` | Danh sách / tạo phiếu nháp kiểm đếm |
| `GET/PATCH /warehouses/:id/receipts/:receiptId` | Xem / sửa chi tiết phiếu nháp đúng version và cùng ngữ cảnh |
| `POST /warehouses/:id/receipts/:receiptId/confirm` | Xác nhận kiểm đếm và chuyển vị trí kiện, body `{version}` |
| `POST /warehouses/:id/receipts/:receiptId/cancel` | Hủy phiếu nháp, giữ chứng từ; body `{version, reason}` |
| `POST /warehouses/:id/vehicles/:vehicleId/check-in` | Điều phối viên ghi nhận ngoại lệ khi xe khả dụng thực tế có mặt ở kho đỗ đăng ký. Lần ghi mới dùng `expectedUpdatedAt`. Xác nhận lặp tại cùng kho trả lại mốc đang có hiệu lực. |
| `POST /warehouses/:id/vehicles/:vehicleId/check-out` | Điều phối viên ghi nhận xe rời kho ngoài chuyến bằng `expectedUpdatedAt` và `Idempotency-Key`. Đóng lượt hiện diện và lưu người cùng giờ đối soát. Xe đã phát hành ghi nhận rời tại điểm dừng. |
| `POST /warehouses/:id/stops/:stopId/load` | Xác nhận xuất đủ kiện của nhiệm vụ LOAD; body `{expectedTripVersion}` |
| `PATCH /hub/vehicle-types/:id/door` | ADMIN cập nhật mm cửa sau, dùng `expectedUpdatedAt`; chặn khi xe đang thực hiện chuyến |
| `GET /hub/trips` | Danh sách chuyến liên kho tài xế PRIMARY được phân công |
| `GET /hub/trips/:id` | Điểm dừng, nhiệm vụ và bố trí từng bước của chuyến tài xế được phân công |
| `POST /warehouses/:id/trips/:tripId/stops/:stopId/arrive` | Nhân viên kho xác nhận đến, body `{version}` |
| `POST /warehouses/:id/trips/:tripId/stops/:stopId/depart` | Nhân viên kho xác nhận rời sau bàn giao, body `{version}`. Lần rời đầu cần tài xế chính đã nhận chuyến. |
| `GET /hub/driver/assignments` và `GET /hub/driver/assignments/:tripId` | Danh sách và chi tiết các chuyến đã phát hành trong phạm vi phân công tài xế. |
| `PATCH /trips/:id/publish` | Điều phối viên gửi `expectedVersion` và `Idempotency-Key`. Phản hồi gồm `id`, `tripNumber`, `status`, `version` và `publishedAt`. Gửi lại cùng khóa và nội dung trả đúng kết quả đã lưu sau khi kiểm tra lại quyền, kể cả khi chuyến đã tiến sang trạng thái khác. |
| `POST /hub/driver/assignments/:tripId/:assignmentId/response` | App tài xế nhận hoặc từ chối cùng lý do. Ghi phản hồi, lịch sử và outbox trong một transaction để cập nhật Giám sát chuyến và Chuyến tại kho. |
| `POST /hub/trips/:id/finish` | Đóng chuyến sau khi xác nhận đến điểm cuối, body `{version}` |

Đơn mới nhận `customerId`, `sourceLocationId`, `destinationLocationId`, `sender/recipient: {name,phone,email?}`, `pickupServiceDurationMinutes`, `deliveryServiceDurationMinutes`, `items` và `notes?`. Mỗi dòng có `description`, `packageType`, danh sách `packages` theo DTO hiện hữu (`lengthMm`, `widthMm`, `heightMm`, `weightG` dạng chuỗi gram, loại hàng và giới hạn xếp chồng). Thời gian bốc/dỡ phải được khai báo, không mặc định một con số nghiệp vụ.

Phiếu có `receiptType`, `tripStopId?`, `handedOverByName?`, `notes?`, `items`. Chi tiết có `packageId`, `result`, `condition?`, số đo `measured*` và `discrepancyReason?`. FROM_SHIPPER cần đủ số đo/trọng lượng khi thực nhận; FROM_TRIP cần nhiệm vụ UNLOAD đúng kho/chuyến. Phiếu đích phải kiểm đếm đủ các kiện còn cần dỡ của điểm đó.

## Tích hợp optimizer và realtime

Tiếp tục dùng pipeline queue Redis/BullMQ → Python/FastAPI + OR-Tools → validator hiện hữu. Gọi `POST /trips/automatic-optimization` với `transportMode: "HUB_TO_HUB"`, `branchId`, UUID `idempotencyKey` và `scheduleMode?`, `customStartTime?`, `searchBudgetSeconds?`. Khi không chọn chế độ thời gian, luồng liên kho dùng CURRENT_TIME. Không dùng `deliveryBatchId` hẹn giao dân cư. Request/snapshot/proposal lưu transportMode để worker retry không đổi về luồng cũ.

Luồng liên kho dùng một khoảng lập lịch liên tục cho chuyến nhiều ngày, không nhân bản xe/tài xế theo ca nội thành mỗi ngày. Khi apply/publish vẫn bắt buộc lịch ca nhân sự/tài nguyên hiện hữu phủ khoảng chuyến; không tự cấp giờ lái/nghỉ pháp lý. Apply lưu bằng chứng Mapbox tài xế đi từ vị trí sẵn sàng riêng đến kho và recheck tại publish. Fingerprint yêu cầu idempotent được giữ nguyên; hash payload solver nằm riêng trong snapshot.

Vị trí xác nhận của xe có kho và thời điểm bắt đầu lần có mặt liên tục. Lượt xe rời điểm dừng xóa xác nhận hiện tại. Sau khi chuyến hoàn tất, dùng lại mốc xe đến tại điểm kết thúc. Xe đang được phát hành hoặc chạy chuyến nằm ngoài danh sách cấp cho chuyến mới. API xe tại kho trả `warehousePresentSince`. API xe khả dụng ở chế độ `transportMode=HUB_TO_HUB` trả `planningDepotLocation` theo kho hiện diện đủ điều kiện, sắp theo kho rồi theo giờ có mặt. Thứ tự xe đầu vào và xếp hạng các phương án tương đương chỉ so giờ có mặt trong cùng kho. Khác số xe ở từng kho hoặc mỗi kho ưu tiên một phương án thì giữ thứ hạng bộ tối ưu.

Tối ưu tự động liên kho tạo vòng đi-về kho xuất phát đã xác nhận và tính chặng về trong kết quả. Backend lưu DEPOT_START/DEPOT_END để thực thi đủ chặng. Có thể ghép các đơn READY chiều về trong cùng vòng. Lập kế hoạch thủ công có kho kết thúc riêng, yêu cầu ID và tọa độ kho hợp lệ.

`GET /vehicles/hub-use-approvals?branchId=…` liệt kê xe thuộc chi nhánh sở hữu đang rảnh ở kho chi nhánh khác. `POST /vehicles/:id/hub-use-approval` nhận `locationId`, `warehousePresentSince` và `Idempotency-Key`. Trưởng chi nhánh sở hữu duyệt một chuyến, chi nhánh đang giữ xe dùng phê duyệt lúc lưu kế hoạch. Tạo thủ công và áp phương án tự động gắn phê duyệt trong transaction lưu chuyến. Phát hành kiểm tra lại vị trí, lượt có mặt, quyền của đúng chuyến và chi nhánh tài xế. Hủy trước xuất phát giải phóng lịch tài xế, giữ lịch sử phê duyệt và cho phép chủ xe duyệt mới. Kế hoạch đã dùng quyền liên chi nhánh cần hủy và lập lại nếu muốn đổi xe.

Giữ chính sách 3D mặc định của project hoặc opt-out 2D tường minh trong cấu hình hiện hữu. Cửa sau cần có số đo; backend gửi chiều rộng cửa và dùng chiều cao cửa làm giới hạn bảo thủ cho solver/validator hiện tại. Do engine hiện có một giới hạn chiều cao, phần thùng cao hơn cửa chưa được tận dụng; không coi khoảng đó là đường nâng hợp lệ. Không thay OR-Tools bằng kiểm tra tổng thể tích. Việc xuất/nhận đối chiếu cargo thực tế với các bước bố trí được duyệt; thiếu hàng còn trên xe sẽ chặn bước tiếp theo thay vì dùng chỗ trống giả.

Outbox bổ sung `HUB_ORDER_UPDATED`, `WAREHOUSE_UPDATED`, `HUB_TRIP_UPDATED`; socket chỉ phát ID/version để reload HTTP. Có `hub:order-updated`, `hub:planning-queue-updated`, `warehouse:updated`, `trip:updated`. Room LOCATION kiểm tra grant hiện hành; không suy quyền từ `User.locationId`. Không broadcast bản khai/phiếu/PII toàn mạng. Tracking này là sự kiện và lịch trình đã lưu; chưa có tích hợp GPS nền/POD mobile mới.

## Migration và vận hành

- Foundation `20261130150000_hub_to_hub_foundation` **đã áp dụng Supabase**; giữ nguyên checksum/nội dung. Xem [biên bản](HUB_DATABASE_FOUNDATION.md).
- Migration mới `20261201010000_hub_operational_permissions` **chưa áp dụng lên Supabase**: bỏ `trips.plan` của Lead, thêm quyền lập kế hoạch/đọc cấu hình của Dispatcher và quyền kho cần thiết. Không gán scope cho user, không kích hoạt lại quyền đã thu hồi. Phiên thuộc các vai trò bị ảnh hưởng sẽ bị thu hồi khi áp dụng; người dùng cần đăng nhập lại.
- Trước triển khai backend này phải áp dụng migration quyền đã review trên môi trường phù hợp, dừng API/worker phiên bản cũ và kiểm tra mapping tài khoản. Supabase có migrations ngoài checkout; **không chạy reset, db push hoặc full migrate deploy một cách mặc định**. Dùng migration mới riêng với ledger/checksum đã kiểm tra. Rollback lỗi SQL trước commit; sau commit không khôi phục session đã thu hồi hoặc gán quyền cũ tự động.
- Không seed user thực, giờ ca, số đo cửa hoặc check-in xe bằng dữ liệu giả để làm planner chạy được. Quản trị cấp WAREHOUSE_OPERATOR bằng Users API với `roleCode`, một `branchIds` và `locationId` hợp lệ.
- Địa bàn ba miền có schema/seed từ foundation; chưa áp quy tắc unique một kho/tỉnh hoặc tự gán chi nhánh vào miền. Giờ mở/đóng kho được lưu nhưng chưa được biến thành nhiều cửa sổ phục vụ trong solver. Cần thống nhất chính sách trước khi tuyên bố có tối ưu giờ kho.
- Hàng hỏng, trả hàng/chuyển tải, xử lý bồi thường và tái lập chuyến đang chạy chưa có luồng xử lý mới. Hệ thống ghi ngoại lệ và chặn thao tác không bảo toàn hàng; không tự coi đã giao xong. Không nhận là đã hoàn thành các nghiệp vụ ngoại lệ này.

## Điều kiện tài xế và hủy lượt tính lịch demo

`GET /drivers/available?transportMode=HUB_TO_HUB` lọc tài xế có tài khoản
đang hoạt động với quyền đọc, nhận và thực hiện chuyến tại chi nhánh của tài xế.
Backend kiểm tra điều kiện khi lưu, áp dụng, duyệt và phát hành. Nếu tài khoản
không đủ điều kiện, API trả HTTP 409 `HUB_DRIVER_ACCOUNT_REQUIRED`.
Phiên bản kế hoạch chưa duyệt trả HTTP 409 `TRIP_PLAN_APPROVAL_REQUIRED` khi phát hành.

`POST /trips/demo/driver-schedule/replan/jobs/:id/cancel` dừng job của điều phối
viên đã tạo. `CANCEL_REQUESTED` cho biết bộ giải đang dừng. `CANCELLED`
xác nhận job đã dừng và không trả phương án. Nếu job đã hoàn tất, API trả lại
kết quả `SUCCEEDED`.

Phiếu kiểm đếm trả `items[].package` gồm mã kiện và số đo bản khai để đối
chiếu khi sửa phiếu. API ghi sự kiện cập nhật kho trong cùng transaction khi
tạo hoặc sửa phiếu nháp để các màn hình đang mở có thể tải lại danh sách.

## Kiểm chứng và giới hạn nghiệm thu

Kết quả local: Prisma validate, typecheck, lint, build và `git diff --check` đạt; **48 suite / 284 test backend đạt**, có loại riêng các suite PostgreSQL khỏi lần chạy này. Checksum foundation đã triển khai được đối chiếu và giữ nguyên. Không dùng các con số này để nhận là migration quyền hoặc luồng tích hợp thật đã chạy.

Chạy tại `backend`:

```powershell
npm run typecheck
npm run lint
npm run build
node node_modules/jest/bin/jest.js --runInBand --testPathIgnorePatterns=postgres.spec.ts
```

Test mới gồm scope kho, cấm suy quyền từ STAFF, idempotency/kiểm tra lại quyền trước replay, validation, chốt dịch vụ không tự READY, nhận nguồn theo số đo thực, giao thiếu/hỏng không hoàn tất đơn, stale packing approval, kích thước cửa, worker khôi phục hub mode và transport outbox. Test repository mock **không chứng minh** transaction/khóa PostgreSQL hoạt động.

Kiểm thử PostgreSQL backend có lệnh riêng:

```powershell
# Biến này phải trỏ database LOCAL riêng, tên kết thúc _test, đã có migrations tương ứng.
# Không dùng database của ứng dụng hoặc Supabase thật.
$env:HUB_BACKEND_TEST_DATABASE_URL = '<URL_DATABASE_KIEM_THU_RIENG>'
npm run test:hub-backend:postgres
```

Suite dùng AuthService và các service thật với PostgreSQL, kiểm tra hai retry cùng key chỉ xác nhận một lần, hai phiếu cạnh tranh một kiện, và hủy đơn cạnh tranh tiếp nhận hàng. Chỉ tạo fixture có mã ngẫu nhiên trong database test dùng riêng; giữ chứng từ bất biến, không xóa lịch sử để cleanup. Chưa chạy được trong phiên này vì chưa có URL database kiểm thử được cấu hình. Foundation có runner SQL riêng `npm run test:hub-database`; không coi việc foundation đã chạy SQL Editor là kiểm chứng service backend mới.

Regression optimizer: `optimizer/.venv/Scripts/python.exe -m pytest tests/test_t21_t27.py -q` đạt **8 test**. Suite `test_demo_stacking.py` và `test_stacking_unequal.py` chưa thu thập được vì `.venv` hiện dùng Python <3.11 trong khi ứng dụng yêu cầu Python ≥3.11; Python 3.13 sẵn có chưa cài các dependencies kiểm thử. Không sửa guard phiên bản hoặc đổi môi trường cũ để che lỗi.

Chưa nghiệm thu end-to-end với Supabase/Redis/Mapbox/optimizer và web admin mới. Mobile chưa khôi phục theo quyết định người dùng. Xem [phạm vi web và kiểm chứng](HUB_WEB_ADMIN.md). Trạng thái này phải được giữ rõ khi bàn giao; backend có mã và unit regression không đồng nghĩa toàn hệ thống đã vận hành.
## Quản trị hồ sơ kho

Admin toàn công ty có quyền `warehouses.manage` cập nhật tên, địa chỉ, tọa độ
và giờ phục vụ bằng `PATCH /warehouses/:id`. Mã kho, mã tỉnh và chi nhánh quản lý
tiếp tục theo luồng cấu hình mạng lưới. Đơn và chuyến đã lưu giữ dữ liệu địa chỉ
và tọa độ đã ghi nhận tại thời điểm lập hồ sơ.

`PATCH /warehouses/:id/deactivate` chuyển kho sang ngừng hoạt động. API trả 409
khi còn đơn liên kho, điểm dừng của chuyến mở, kiện chưa kết thúc hoặc phiếu nháp.
Kho đã ngừng vẫn tra cứu được trong danh mục. Danh sách kho và tuyến dùng cho vận
hành chỉ sử dụng đầu mối hoạt động. Hai lệnh đòi `expectedUpdatedAt` và
`Idempotency-Key`, đồng thời ghi nhật ký quản trị trong cùng giao dịch.
