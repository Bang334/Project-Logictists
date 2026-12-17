# Cấu hình ảnh kiện dùng chung

Hai Backend phải dùng cùng database, cùng dự án Supabase và bucket riêng tư `driver-proofs`. Tạo bucket với Public tắt, giới hạn 5 MiB và MIME image/jpeg, image/png. Không cấp quyền đọc hoặc ghi trực tiếp cho anon hay ứng dụng khách. Kiểm tra các policy chung của storage.objects để bảo đảm không mở bucket ngoài ý muốn.

Đặt hai biến trên máy chủ trong `backend/.env` ở cả hai máy. Không ghi khóa vào Git, file Expo, bundle, ảnh chụp hay tin nhắn.

- `DRIVER_PROOF_SUPABASE_URL` là URL gốc dạng `https://<project-ref>.supabase.co`.
- `DRIVER_PROOF_SUPABASE_KEY` là khóa máy chủ của dự án. Ưu tiên secret key. Không dùng publishable key.

Khi thiếu cả hai biến, Backend giữ chế độ tệp riêng trên máy. Nếu chỉ có một biến hoặc URL sai dạng, dịch vụ từ chối khởi động. Khi cấu hình đầy đủ, Backend kiểm tra bucket riêng tư trước khi ghi, giữ khóa tệp hiện có và không ghi đè. Khi tệp cũ chưa có trên bucket có thể đọc từ volume gốc. Không gỡ volume trước khi xác minh đã sao lưu. Không cho Mobile tải trực tiếp từ Storage.

## Di chuyển ảnh cũ

Dùng bản Backend mới và giữ volume gốc tại biến `DRIVER_PROOF_STORAGE_ROOT`. Sau khi nạp lại các biến môi trường, chạy tại thư mục dự án bằng PowerShell trên máy đang giữ ảnh. Đổi tên container nếu cần. Script cũng kiểm tra ảnh đã được thay thế.

```powershell
Get-Content -Raw backend/scripts/sync-private-driver-proofs.cjs | docker exec -i project-logictists-backend-1 node -
Get-Content -Raw backend/scripts/sync-private-driver-proofs.cjs | docker exec -i project-logictists-backend-1 node - --apply
```

Lệnh đầu chỉ kiểm tra. Lệnh thứ hai kiểm tra SHA-256, MIME và kích thước trước khi chép, không ghi đè, tải lại để xác minh. Không sửa database, không xóa tệp gốc. `verified` là số ảnh đã đọc và xác minh trên bucket, `localOnly` là số ảnh có trên máy nhưng chưa đọc được từ xa, `unavailable` là số ảnh chưa đọc được từ cả hai nơi. Chạy lại ở mỗi máy còn lưu ảnh cho tới khi toàn bộ tệp đều được xác minh. Nếu mất tệp gốc và không có bản sao thì metadata không thể khôi phục nội dung.

## QA hai máy

1. Driver gửi ảnh A ở Backend thứ nhất, gắn A khi báo hư đúng tác vụ.
2. Dùng Web ở Backend thứ hai, kiểm tra danh sách ảnh và mở A từ lịch sử.
3. Khi còn đủ điều kiện thay A bằng B. Kiểm tra danh sách chỉ hiển thị B và lịch sử vẫn mở A.
4. Kiểm tra tài khoản ngoài phạm vi không đọc được. Sau Finish, kiểm tra lại bằng Web.
5. Xác minh cả hai Backend không đưa đường dẫn lưu, khóa bí mật hay URL công khai vào phản hồi.

Tham khảo [kiểm soát truy cập bucket](https://supabase.com/docs/guides/storage/buckets/fundamentals) và [tải tệp riêng tư](https://supabase.com/docs/guides/storage/serving/downloads).
