# TV3 · Đăng ký khách hàng trên App Shop

Nhánh chung `integrate/tv3-r4-into-master`. Dùng cùng API base URL với đăng nhập. Không cần Admin duyệt hay tạo hồ sơ trước. Không cần migration.

## Luồng trên Mobile

1. Thêm nút **Đăng ký** ở màn hình đăng nhập Shop. Nhập họ tên, điện thoại, username, mật khẩu và nhập lại mật khẩu. Kiểm tra hai mật khẩu khớp tại app.
2. Gửi `POST /auth/register/customer` không kèm Bearer token. Gửi `Content-Type: application/json` và `Idempotency-Key` là UUID mới cho mỗi lần đăng ký. Khóa hợp lệ dài 16–100 ký tự gồm chữ ASCII, số, gạch dưới hoặc gạch ngang.
3. Khi nhận HTTP 201, gọi lại hàm `login(username, password)` của `mobile/src/store.ts` để lấy phiên qua `POST /auth/login`. Đọc hồ sơ từ `user.customers[0]` và dùng `id` của hồ sơ khi tạo đơn. Nếu đăng nhập gặp lỗi sau 201, chuyển về đăng nhập, giữ username và không đăng ký lại.
4. Nếu mất kết nối trước khi nhận phản hồi, gửi lại cùng khóa và nội dung. Tạo khóa mới khi sửa dữ liệu. Không lưu mật khẩu vào hàng đợi offline, log hoặc bộ nhớ bền vững.

Ví dụ dùng `Api.call` hiện có trong `mobile/src/api.ts`

```ts
const registered = await api.call(
  "/auth/register/customer",
  z.object({ username: z.string(), loginRequired: z.literal(true) }),
  null,
  { username: username.trim(), password, fullName: fullName.trim(), phone: phone.trim() },
  requestKey,
);
await store.login(registered.username, password);
```

| Trường bắt buộc | Quy tắc |
|---|---|
| username | 3–100 ký tự, bắt đầu bằng chữ hoặc số ASCII, sau đó có thể thêm dấu chấm, gạch dưới hoặc gạch ngang. Phân biệt hoa thường. |
| password | Từ 12 ký tự, tối đa 72 byte UTF-8, có ít nhất một ký tự khác khoảng trắng. Giữ nguyên khi gửi. |
| fullName | 1–150 ký tự sau khi bỏ khoảng trắng hai đầu, không chứa ký tự điều khiển. Dùng làm tên khách hàng. |
| phone | Bắt đầu bằng 0 hoặc +84, tiếp theo 9–10 chữ số, chữ số đầu sau tiền tố khác 0. Ví dụ 0900000000. |

Không gửi role, branchIds, customerId hoặc confirmPassword. Backend tạo riêng user CUSTOMER, hồ sơ khách hàng, liên kết và phạm vi phục vụ tại các chi nhánh đang hoạt động lúc đăng ký trong một giao dịch. Số điện thoại là thông tin liên hệ, chưa xác minh OTP. Trùng điện thoại không cấp quyền truy cập hồ sơ hay đơn cũ.

HTTP 201 trả về `{"username":"shop_demo","loginRequired":true}` cho username shop_demo. Kết quả đăng ký không chứa token.

| HTTP | code | Xử lý |
|---|---|---|
| 400 | VALIDATION_ERROR | Kiểm tra trường nhập. Backend trả fieldErrors, Api.call hiện chỉ chuyển tiếp code và message. |
| 400 | IDEMPOTENCY_KEY_REQUIRED | Kiểm tra header. |
| 409 | USERNAME_EXISTS | Đổi username hoặc đăng nhập nếu đã có tài khoản. |
| 409 | IDEMPOTENCY_CONFLICT | Khóa đã dùng cho dữ liệu khác. Kiểm tra nội dung và tạo khóa mới khi sửa. |
| 429 | REGISTER_RATE_LIMITED | Dừng gửi và chờ hết thời gian giới hạn. |
| 503 | NO_ACTIVE_BRANCH hoặc SERVICE_UNAVAILABLE | Thử lại sau với cùng khóa. |
| 401 | ACCOUNT_DISABLED | Khi đăng nhập, báo tài khoản bị khóa, liên hệ Admin. |

## Kiểm thử

Đăng ký → đăng nhập → kiểm tra chỉ có một hồ sơ riêng → chọn kho gửi đang hoạt động và đặt đơn. Thử gửi lại cùng khóa, trùng username, gắn customerId bên ngoài và khóa tài khoản từ Web Admin. Mở khóa xong phải đăng nhập lại.

Backend dùng `npm run build` và `node --test tests/shop-registration.integration.cjs` trong backend với PostgreSQL localhost riêng `tms_shop_signup_test` đã có schema, chi nhánh hoạt động, Admin và cấu hình QA. Test ghi dữ liệu, không chạy trên Supabase dùng chung.
