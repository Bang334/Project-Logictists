# Nhập dữ liệu nền theo lô bằng SQL

## File sử dụng

- [hub-base-data-import.sql](sql/hub-base-data-import.sql): **bản 2**, một khối DO tự chứa JSON, không dùng bảng tạm. Mặc định `dry_run := true`, chưa chạy trên Supabase.
- [hub-base-data-import-result.sql](sql/hub-base-data-import-result.sql): truy vấn chỉ đọc kết quả lô đã lưu thật.
- [hub-base-data-input.example.json](sql/hub-base-data-input.example.json): cấu trúc dữ liệu để điền. Các giá trị `null` hoặc `DIEN_*` chưa phải dữ liệu vận hành; script sẽ từ chối khi còn thiếu trường bắt buộc. Chỉ giữ những dòng cần nhập, phần không dùng để `[]`.

Script phục vụ nhập dữ liệu mới vào schema hiện có, không tạo bảng. Các bảng roles/permissions/role_permissions phải được cấu hình bởi migration đã duyệt; không định nghĩa lại quyền trong file nhập liệu. Database của bạn đã có nhiều chi nhánh/kho/xe/tài xế, nên không nhập lại các mã cũ. Việc hợp nhất NTR và xử lý đơn cũ là công việc riêng đang chưa chốt cách xử lý đơn.

## Cách chạy

1. Mở file SQL trong VS Code. Tại khối JSON giữa hai dấu `$hub_input$`, điền `actorUsername` bằng tài khoản Admin COMPANY đang hoạt động. Đây là username ứng dụng TMS, không phải tài khoản đăng nhập Dashboard Supabase.
2. Giữ một `batchKey` duy nhất cho lô. Lô mới dùng key mới. Khi retry cùng dữ liệu đã commit, giữ nguyên key. Một key đã commit không được dùng với nội dung khác.
3. Điền từng mảng theo file JSON ví dụ. Nhập nhiều dòng bằng cách thêm object, ngăn cách bằng dấu phẩy. Giữ các mảng không cần dùng ở `[]`. Không cần đưa toàn bộ ví dụ vào SQL.
4. Dừng API/worker trong lúc nhập vì script có khóa bảng cấu hình/tài nguyên/tài khoản trong transaction. Mở lại file đã cập nhật, kiểm tra đầu file có `VERSION 2`. Tại Supabase SQL Editor, thay toàn bộ nội dung truy vấn cũ bằng file mới; chạy **toàn bộ khối DO** với `dry_run := true`. Không bọc thêm BEGIN/COMMIT/ROLLBACK và không chỉ chạy đoạn trong thân DO.
5. Khi chạy thử thành công, script **chủ động báo lỗi PZ001 với đúng thông điệp `HUB_IMPORT_PREVIEW_ONLY_NO_DATA_SAVED`**. Đây là cơ chế hoàn tác toàn bộ lần chạy thử, gồm cả audit/command, và trả số dòng trong phần `DETAIL`. Chỉ thông điệp chính xác này mới là kết quả preview hoàn chỉnh. Lỗi khác là lỗi thật, phải sửa trước. `activeBranchCount` chỉ là hiện trạng, không có nghĩa đã hợp nhất thành ba chi nhánh. Trong dữ liệu hiện tại có thể vẫn là 4. Nếu giao diện không hiển thị DETAIL, chưa được coi là đã review số lượng; lấy đầy đủ thông báo lỗi trước khi lưu.
6. Khi số lượng trong DETAIL đúng, đổi **duy nhất** `dry_run boolean := true;` thành `dry_run boolean := false;` và chạy lại toàn bộ cùng input. Khi đó DO kết thúc bình thường và lưu thay đổi trong giao dịch hiện tại; hãy chạy độc lập, không đặt trong một giao dịch khác. Nếu dữ liệu khác bị thay đổi giữa hai lần, unique/FK/CHECK vẫn có thể từ chối; không bỏ ràng buộc để chạy tiếp. Sau khi lưu, điền cùng actorUsername và batchKey vào file truy vấn kết quả: phải có status COMPLETED và result chứa số dòng. Một lần dry-run không tạo bản ghi mới cho truy vấn kết quả.
7. Tải lại web và kiểm tra các bản ghi vừa nhập. Nếu có tạo tài khoản, đăng nhập bằng mật khẩu đã dùng để tạo hash. Script không tạo phiên đăng nhập, không reset tài khoản cũ và không gửi thông báo realtime.

Nếu phiên SQL đang báo `current transaction is aborted`, chạy `ROLLBACK;` ở truy vấn riêng trước khi chạy lại file.

## Nội dung từng mảng

| Mảng | Bảng được ghi | Quy tắc |
|---|---|---|
| `regions` | `regions` | Mã NORTH/CENTRAL/SOUTH; chỉ thêm mã còn thiếu, không sửa miền đang có. |
| `branches` | `branches` | Chỉ tạo chi nhánh mới HAN/DAD/SGN, gán miền tương ứng. Nếu mã đã tồn tại thì báo lỗi; không tự hợp nhất hoặc sửa branch hiện hữu. Với dữ liệu bạn đã có, để `[]`. |
| `warehouses` | `locations` | Mã kho mới; branchCode phải tồn tại và hoạt động. Cần địa chỉ, tọa độ thật, mã tỉnh nội bộ, giờ mở/đóng khác nhau. Mỗi kho chỉ ghi một managingBranchId. |
| `serviceRoutes` | `warehouse_service_routes` | Nguồn/đích là mã kho có sẵn hoặc vừa nhập. Mỗi hướng một dòng. effectiveFrom/effectiveTo là thời điểm ISO có timezone; effectiveTo có thể null. Không chồng hiệu lực tuyến đang hoạt động. |
| `employees` | `employees` | Mã nhân viên mới, chi nhánh, tên, ngày vào làm, mức lương đã khai báo; nếu dùng cho tài xế cần có phone và citizenId. Không tạo dữ liệu chấm công/lương phát sinh. |
| `vehicleTypes` | `vehicle_types` | Mã mới; tải trọng kg, thể tích m³, lòng thùng cm, cửa sau mm; nhập mức tiêu hao và chi phí thực tế. Không lấy kích thước lòng thùng thay số đo cửa. |
| `vehicles` | `vehicles` | Biển số mới, loại xe và kho đỗ có sẵn/vừa nhập; kho đỗ phải thuộc chi nhánh của xe. status phải được khai báo theo enum database và tình trạng thực tế. Không ghi GPS/check-in. |
| `drivers` | `drivers` | Tham chiếu employeeCode, dùng tên/điện thoại/CCCD/chi nhánh từ nhân viên. Cần bằng lái còn hạn, status và các khoản chi phí đã khai báo. Không tạo giờ ca hoặc giả vị trí sẵn sàng. |
| `accounts` | `users`, `user_role_scopes` | Chỉ tài khoản web mới: BRANCH_DISPATCH_LEAD, TRANSPORT_DISPATCHER, RESOURCE_MANAGER hoặc WAREHOUSE_OPERATOR. Nhân viên kho cần warehouseCode đúng chi nhánh. Không tạo thêm Admin hoặc tài khoản tài xế bằng mẫu này; dùng chức năng quản trị tài khoản của ứng dụng để liên kết tài xế. |

Với một chi nhánh mới chưa tồn tại, mỗi object trong `branches` gồm `code`, `name`, `address`, `latitude`, `longitude`; tên mã bắt buộc là một trong ba mã đã chốt. Dữ liệu hiện tại không cần tạo thêm chi nhánh.

Ngày `joinedOn`, `licenseExpiry`: dạng `YYYY-MM-DD`. Giờ kho: `HH:mm`. Thời điểm hiệu lực tuyến: dạng `YYYY-MM-DDTHH:mm:ss+07:00` hoặc UTC có `Z`. Không dùng ngày/giờ giả để làm kế hoạch chạy được.

Những trường chi phí bắt buộc phải khai báo. Chỉ điền 0 khi thực sự xác nhận bằng 0; không dùng 0 thay cho “chưa biết”.

## Tạo mật khẩu đã băm cho tài khoản mới

Chạy trên máy bạn trong thư mục backend:

```powershell
cd F:\STUDY\DATN\Project-Logictists\backend
node scripts/hash-import-password.cjs
```

Script yêu cầu nhập mật khẩu hai lần, ẩn ký tự; từ 12 đến 72 byte UTF-8. Copy chuỗi bcrypt trả về vào `passwordHash` của tài khoản tương ứng. Không ghi mật khẩu thường vào SQL, không dùng cùng mật khẩu cho nhiều người, không gửi hash/mật khẩu vào cuộc trò chuyện hoặc commit file đã điền thông tin thật.

`username` tài khoản mới dùng chữ thường, số, dấu `_`, `.` hoặc `-`, từ 3 đến 64 ký tự. Mỗi tài khoản được gán một scope ban đầu; không sửa quyền tài khoản đang có bằng import này.

## Kiểm chứng và giới hạn

File là mẫu nhập liệu do người dùng điền, không phải dữ liệu công ty đã hoàn chỉnh. Chưa chạy trên PostgreSQL/Supabase thật trong phiên này. Bản 1 dùng bảng tạm hub_master_input/hub_master_result; người dùng báo lỗi bảng tạm không tồn tại dù đã thử chạy lại. Chưa xác định chính xác cơ chế mất bảng trong lần chạy đó. Bản 2 loại bỏ hoàn toàn phụ thuộc bảng tạm/phiên giữa nhiều câu lệnh, giữ nguyên JSON người dùng đang điền và các kiểm tra nghiệp vụ.

Có kiểm tra tĩnh một câu lệnh DO, JSON hợp lệ, cột INSERT theo Prisma Client và đường dry-run báo exception để hoàn tác. Đây không phải bằng chứng transaction PostgreSQL thật đã chạy. Phải chạy preview và xem DETAIL trước khi đổi dry_run sang false. Không dùng RAISE NOTICE làm kết quả duy nhất vì khả năng hiển thị thông báo có thể khác giữa các client.

Script không nhập đơn/kiện/chuyến, không tạo hai bảng đang thiếu `customer_branches`/`driver_shifts`, không đảm bảo đủ điều kiện lập chuyến chỉ từ việc nhập dữ liệu nền. Sau nhập liệu còn cần bổ sung schema thiếu, cấu hình khách hàng, lịch tài xế và kiểm đếm/xác nhận xe thực tế.
