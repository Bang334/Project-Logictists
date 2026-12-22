# Phân công trực tiếp cho tài xế liên kho

## Hợp đồng cho Driver v27

Giữ `GET /hub/driver/assignments` và `GET /hub/driver/assignments/:tripId`. Mẫu rút gọn lấy từ API QA sau khi phát hành lại. Hai ID đã được thay bằng giá trị minh họa.

```json
{
  "trip": { "id": "11111111-1111-4111-8111-111111111111", "status": "DISPATCHED", "version": 4 },
  "assignment": { "id": "22222222-2222-4222-8222-222222222222", "role": "PRIMARY", "status": "ACCEPTED", "version": 2, "offeredAt": "2026-12-22T04:36:03.386Z", "respondedAt": null, "rejectionReason": null },
  "tracking": { "availability": "INACTIVE", "session": null }
}
```

- `ACCEPTED` hiển thị **Đã phân công** cho phân công mới. Người dùng bấm **Mở phiên** để gọi `POST /hub/driver/assignments/:tripId/:assignmentId/explicit-start` với key riêng và hai version từ GET mới nhất. Sau đó Mobile tiếp tục theo readiness, quyền tại kho và chế độ GPS/manual hiện hành.
- Hai API `POST /hub/driver/assignments/:tripId/:assignmentId/response` và `POST /hub/trips/:id/accept` giữ kết quả lệnh cũ cho cùng người dùng, key, payload và phạm vi quyền. Lệnh mới trả `409 ASSIGNMENT_RESPONSE_DISABLED`. Key cũ dùng với payload khác trả `409 IDEMPOTENCY_CONFLICT`. Mobile dừng phát lệnh chưa gửi, đối chiếu lệnh đã gửi chưa rõ kết quả bằng đúng key và giữ lịch sử hàng đợi.
- GPS Monitoring lấy `respondedAt` lịch sử hoặc `offeredAt` lúc phân công có hiệu lực. Bộ đếm lấy mốc muộn hơn giữa thời điểm đó và mốc rời kho thực tế.
- Admin đổi tài xế trước khi có phiên, mốc khởi hành hay giao nhận. `POST /trips/:id/driver-replacement` nhận `expectedVersion`, `driverId` và `reason`. Giữ mã chuyến khi lịch và phương án vẫn phù hợp. Phân công mới ở `ASSIGNED` cho đến lần phát hành tiếp theo.

Trong luồng phân công trực tiếp, thao tác Arrive tại kho yêu cầu tài xế đã mở phiên. Vì vậy Arrive rồi dù chưa LOAD vẫn bị chặn đổi tài xế. Các bản ghi cũ có Arrive nhưng thiếu phiên cần đối chiếu lịch sử và tình trạng xe/hàng trước khi quyết định.

| Thao tác hoàn tất trước | Phản hồi thực tế của thao tác còn lại | Xử lý trên Mobile |
|---|---|---|
| Admin đổi tài xế | Mở phiên của tài xế cũ trả `404 ASSIGNMENT_NOT_FOUND` | Làm mới Home, lịch và chi tiết. Dừng gửi lệnh mở phiên cho phân công cũ. |
| Tài xế cũ mở phiên | Admin đổi tài xế nhận `409 HTTP_409` | Tiếp tục sử dụng phiên vừa mở. |

## Chuyển đổi môi trường dùng chung

1. Kiểm APK v26 với GET chi tiết có `respondedAt: null`, mở phiên, giao nhận và GPS. Thống nhất cửa sổ chuyển đổi với TV3 vì các Backend cùng ghi một database.
2. Dừng các Backend và worker cũ có thể phát hành, phản hồi hoặc tự từ chối chuyến. Sau khi dừng, kiểm lại chuyến `DISPATCHED + ASSIGNED`. Thay đổi ở các chuyến hợp lệ chỉ thực hiện theo danh sách Admin duyệt, sau khi kiểm đúng một PRIMARY, version, lịch giữ, phiên, hàng và sự kiện tại kho. Giữ `offeredAt` gốc trong audit nếu ghi mốc hiệu lực mới. Giữ các bản ghi lịch sử đã phản hồi và các ngoại lệ để đối soát riêng.
3. Áp migration `20261222100000_direct_driver_assignment`. Migration thay CHECK phản hồi để cho `ACCEPTED` với `responded_at` chưa có, giữ CHECK phiên bản, chống chồng lịch và bằng chứng hoàn tất. Migration không cập nhật dòng dữ liệu nghiệp vụ. Nếu không lấy được khóa trong cửa sổ bảo trì, PostgreSQL hoàn tác giao dịch và có thể chạy lại. Sau khi đã tạo phân công trực tiếp, giữ CHECK mới khi khôi phục dịch vụ và giữ worker cũ tắt.
4. Khởi động Backend đã cập nhật ở cả hai máy, cập nhật Web, thử API cũ, Publish/replay, đổi tài xế, GPS và kho. Sau đó TV3 mới phát hành Driver v27.

## Kết quả QA ngày 22/12/2026

- Áp thử migration trên PostgreSQL cô lập với CHECK phản hồi trước chuyển đổi. Đã kiểm tra Publish và replay, luồng Apply phát hành hàng loạt của Admin với optimizer thật, đổi và phát hành lại, cạnh tranh giữa đổi người và mở phiên, hủy khi thiếu người thay thế và bàn giao tại kho.
- Kiểm thử HTTP cho Driver chạy đạt trên PostgreSQL. Hai tuyến phản hồi trả lại receipt cũ đúng quyền, từ chối key đổi payload và trả `ASSIGNMENT_RESPONSE_DISABLED` cho lệnh mới. Kiểm GPS, phiên thực hiện, ảnh riêng tư và sự cố trên fixture QA.
- Chromium mở màn Giám sát chuyến và hộp thoại Đổi tài xế trên Web Docker QA với Backend thật. Chưa có nghiệm thu APK v26/v27. Migration mới chỉ chạy trên QA. Triển khai chung chờ thống nhất cửa sổ với TV3.
- QA kiểm riêng hai thứ tự xử lý và gửi đồng thời lệnh đổi tài xế với lệnh mở phiên. Ca Arrive trước LOAD được kiểm với 0 kiện đã xử lý, 0 kiện trên xe và chưa có mốc rời kho. Backend trả `409`, giữ phân công cũ và cả hai lịch giữ.
