# Bàn giao TV3 về vị trí tài xế khi lập chuyến

Mốc bàn giao `4c51214` trên nhánh `integrate/tv3-r4-into-master`. Phạm vi là xác định điểm xuất phát dự kiến của tài xế cho chuyến kế tiếp. Đề xuất màn lập lịch tuần cho Trưởng chi nhánh đã được gác lại.

## Luồng cần triển khai

1. Nếu tài xế đã hoàn thành chuyến, lấy kho kết thúc thực tế có xác nhận của chuyến hoàn thành gần nhất mà tài xế thực sự phụ trách. Dựa vào giờ kết thúc thực tế và bằng chứng hoàn tất của phân công. Chuyến đang chạy, chuyến hủy và điểm kết thúc dự kiến không cung cấp bằng chứng hoàn tất.
2. Nếu tài xế chưa có chuyến hoàn thành, dùng **Điểm làm việc của tài xế** (`Driver.homeLocationId`) nếu địa điểm hợp lệ. Hiển thị đây là vị trí dự kiến theo hồ sơ. Nếu hồ sơ thiếu điểm làm việc, trả lý do thiếu dữ liệu để điều phối xử lý.
3. Nếu tài xế xác nhận có mặt tại kho khác sau mốc kết thúc đã biết, dùng xác nhận hợp lệ mới hơn. Giữ thao tác **Có mặt tại kho** trên Driver cho trường hợp này. Việc xác nhận hiện do tài xế tự khai, không phải bằng chứng từ GPS.

TV3 tiếp nhận phần vị trí và đối chiếu với TV1 phần đầu vào của bộ tối ưu. Thay đổi nguồn vị trí giữ các kiểm tra ca, nghỉ, lịch đã cam kết và thời gian di chuyển theo đường bộ từ vị trí tài xế đến kho đỗ xe. Tài xế đang thực hiện chuyến vẫn bận trong khoảng đã cam kết. Kiểm tra lại nguồn vị trí khi áp dụng hoặc phát hành nếu dữ liệu đã đổi sau khi chạy tối ưu. Cần chốt cách xử lý vị trí đã lâu chưa được cập nhật trước khi đặt ngưỡng tự động.

## Điểm nối hiện tại

- [Hoàn thành chuyến](../backend/src/hub/hub-execution.service.ts#L563) lưu `actualEndTime` trên chuyến và phân công, cùng sự kiện `TRIP_COMPLETED`. Điểm kết thúc của chuyến liên kho có dữ liệu kho và thời gian đến thực tế.
- [Hồ sơ tài xế](../frontend/src/components/EditDriverModal.tsx#L361) có trường **Điểm làm việc của tài xế**, lưu trong `Driver.homeLocationId`.
- [Kiểm tra tài xế đến kho](../backend/src/trips/driver-readiness.ts#L16) dùng `readyAt` và tọa độ từ ca. [Tối ưu tự động](../backend/src/trips/trips.service.ts#L3067) cũng đọc thông tin ca khi tạo khung khả dụng. Cần dùng chung cách xác định vị trí giữa lúc chọn ứng viên và lúc kiểm tra lại phương án.
- [API Driver](../backend/src/hub-driver/driver.service.ts#L63) lấy tối đa 20 kho đang hoạt động trong chi nhánh, sắp theo mã kho và lọc theo tên hoặc mã khi có `search`. `POST /hub/driver/presence` nhận `shiftId` và `warehouseId` để lưu xác nhận. Xác nhận này hiện chưa đi vào nguồn vị trí của bộ tối ưu.

## Ca nghiệm thu

- Chuyến trước hoàn thành tại Amata, xe chuyến sau ở Sóng Thần. Bộ tối ưu tính thời gian tài xế đi từ Amata tới Sóng Thần và chọn giờ khởi hành đủ điều kiện.
- Tài xế mới có điểm làm việc trong hồ sơ thì lấy điểm đó. Hồ sơ thiếu điểm làm việc thì trả lý do rõ trên Web.
- Có xác nhận kho khác mới hơn mốc kết thúc chuyến thì dùng xác nhận mới hợp lệ. Xác nhận cũ hơn mốc kết thúc không ghi đè vị trí gần nhất đã biết.
- Chuyến đang chạy hoặc đã hủy không được dùng làm mốc hoàn thành. Việc đổi vị trí sau khi đã tối ưu được phát hiện trước khi dùng phương án cũ để phát hành.
