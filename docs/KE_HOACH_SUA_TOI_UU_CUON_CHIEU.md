# Kế hoạch sửa tối ưu cuốn chiếu

Trạng thái **đề xuất**. Phạm vi gồm demo lịch tài xế và luồng điều phối tự động theo đợt. Quy tắc đã chốt về tồn đơn, điểm khóa, lịch tài xế và kiểm tra xếp dỡ tiếp tục áp dụng. Tham chiếu [quy tắc cuốn chiếu](KE_HOACH_CHON_DON_DIEU_PHOI_CUON_CHIEU.md).

## Kết quả cần đạt

- Biết mỗi đơn thuộc nhóm đã xếp, đã xét nhưng còn chờ, chưa vào tập ứng viên hoặc chưa đủ điều kiện. Theo dõi riêng đơn đã xếp và đơn đã giao.
- Biết mỗi tài xế được phân chuyến, đang bận theo lịch đã giữ, không khả dụng, hoặc còn rảnh. Với tài xế rảnh, phân biệt thiếu đơn phù hợp trong tập ứng viên với trường hợp có phương án phục vụ khả thi đã được kiểm chứng. Ghi chưa xác định khi thiếu bằng chứng.
- Đo khả năng giao đúng hạn và khai thác đội xe qua nhiều ngày. Đơn còn chờ được xét lại theo quy tắc hiện hành. Khi hết lịch đội xe trong dữ liệu thử, báo số đơn và số kiện còn lại.

## Thứ tự triển khai

| Bước | Thay đổi | Kiểm chứng trước khi sang bước sau |
|---|---|---|
| 1. Chạy đối chứng và bổ sung thống kê | Ghi số đơn chờ, ứng viên, đã xếp, thực giao, còn lại và thời gian giải từng đợt. Đếm xe và tài xế theo ID vật lý. Thu thập lý do quan sát được ở bước lọc và bước giải, kèm trạng thái hết ngân sách hoặc chưa xác định. | Đối soát đủ đơn, kiện và tài nguyên qua các ngày. Ca kiểm soát 50 tài xế phân biệt người đã có chuyến dài ngày với người đủ điều kiện nhận chuyến mới. |
| 2. Mở cụm quanh đơn gấp | Sửa cả bộ chọn TypeScript và Python. Sau khi nhận đơn bắt buộc và đơn sắp vi phạm SLA, dùng các đơn gấp làm căn cứ xét thêm đơn cùng cụm lấy hàng hoặc cùng hành lang đi–về. Xếp theo khả năng tiếp cận của xe, khung giờ và lợi ích ghép tuyến ước tính. Giữ ngưỡng đơn, kiện và tọa độ, cùng đường xử lý hiện tại khi toàn bộ đơn vừa ngân sách. | Ca A gấp ở Bình Dương, B và D có thể ghép, thêm đơn gần nhưng sai hướng hoặc trễ khung giờ. Kiểm tra hai bộ chọn với cùng tình huống và cùng giới hạn. Việc vào tập ứng viên chỉ là điều kiện để solver xét. |
| 3. Đồng bộ mục tiêu tìm kiếm và chọn nghiệm | Tách đơn bắt buộc phải giữ khỏi đơn gấp suy ra bằng SLA. Đề xuất xếp hạng nghiệm hợp lệ theo số cam kết SLA có nguy cơ bị lỡ, rồi số đơn chưa xếp, sau đó tổng chi phí gồm phạt trễ theo chính sách. Áp dụng nhất quán ở phần tạo và cải thiện nghiệm, xếp hạng phương án rolling, hợp nhất phân mảnh, và bước xếp hạng cuối của demo. Chạy đối chứng mục tiêu này trước khi dùng mặc định. | Dựng ca chỉ có thể chọn A gấp hoặc B và D không gấp. Kiểm tra cả chiều ngược lại khi A có thể chờ an toàn. Đơn chia kiện được đếm theo đơn gốc. Đơn gấp không khả thi vẫn được báo lý do, không làm mất phương án hợp lệ cho phần còn lại. |
| 4. Thử bổ sung ứng viên cho đội xe còn rảnh | Tái sử dụng lượt gom vét hiện có của solver phân mảnh. Thử thêm một lượt có giới hạn trên các đơn ngoài tập còn phù hợp với xe và tài xế chưa dùng. Khi cần đổi ứng viên, giữ đơn bắt buộc và đơn đã được ưu tiên theo SLA, ghi lại tập trước và sau, mở rộng ma trận chỉ cho tọa độ cần thiết. | Có ca đơn phù hợp bị loại do trần và được đưa vào lượt sau. Kiểm tra lượt bổ sung dùng chung deadline. Hợp nhất nghiệm qua validator để tránh trùng xe, tài xế hoặc kiện. Khi hết thời gian, giữ phương án hợp lệ tốt nhất đã có. |
| 5. Dự báo năng lực các ngày tiếp theo | Bắt đầu bằng một lượt phát lại trên dữ liệu đã biết và một dự báo ngắn chạy song song. Ước lượng ngày xuất phát kế tiếp khả thi theo địa điểm xe, giờ nghỉ, chuyến đang giữ, thời gian xếp dỡ và số đơn đã cạnh tranh năng lực. Dùng ma trận đường bộ và phân biệt lịch dự kiến với lịch đã chốt. | Ca ngày 2 đã kín và ngày 3 mới còn xe phù hợp. Kiểm tra dự báo đổi khi có đơn mới hoặc chuyến kéo dài. So với số trễ ghi nhận qua phát lại nhiều ngày trước khi dùng dự báo để xếp hạng. |
| 6. Giảm chi phí đọc tồn đơn | Đọc dữ liệu nhẹ theo trang với thứ tự ổn định `orderedAt, id`, trong cùng phạm vi quyền và mốc snapshot. Dựng ứng viên rồi mới nạp chi tiết kiện cần thiết. Kiểm tra lại phiên bản khi nạp và khi áp dụng kế hoạch. | Đo trên 10.000 đơn gồm RAM, thời gian DB, số hàng và kiện đọc, kích thước ma trận. Kiểm tra trùng timestamp, đơn mới đến giữa chừng, cập nhật đồng thời và retry. Không tải lại toàn bộ chi tiết khi chỉ cần giải một tập con. |
| 7. Áp dụng chèn đơn vào chuyến đang chạy trong luồng chính | Tách thành đợt triển khai riêng. Đối chiếu quy tắc BR20 và các bước đã có trong demo. Phần sau điểm khóa có thể xét chèn hoặc chuyển đơn chưa lấy, theo dữ liệu thực tế về vị trí xe, giờ nghỉ và hàng còn trên xe. | Kiểm tra phần đã thực hiện, điểm đã khóa, thứ tự lấy–giao, manifest và 3D. Kiểm thử PostgreSQL với hai lệnh áp dụng đồng thời và tình huống phiên bản lịch hoặc hàng trên xe thay đổi sau khi đề xuất được tạo. |

## Đối chứng và tiêu chí nghiệm thu

- **84 và 120 đơn ngày đầu**. Dùng bộ 200 đơn hiện tại làm mốc. Kịch bản 120 chuyển 36 đơn từ nguồn ngày 2 sang đợt đầu, giữ tổng 200 và ghi riêng thay đổi lịch phát sinh. Cố định kịch bản cho từng lần chạy. Báo tải theo cụm và theo kiện để diễn giải sự khác biệt.
- **Tách tác động của thuật toán khỏi tác động của dữ liệu**. Trên mỗi kịch bản, chạy phiên bản hiện tại và phiên bản sửa với cùng đội xe, dữ liệu, cấu hình, seed và ngân sách. Sau đó dùng cùng một danh sách chờ để so các giới hạn ứng viên khác nhau. Lặp đủ để thấy độ biến động của thời gian giải và số đơn được phục vụ.
- **1.000 đơn và 50 tài xế**. Dựng ca có 40 người giữ chuyến dài ngày, 10 người còn khả dụng và đơn tồn phân bổ qua nhiều cụm. Kiểm tra ca có đơn phù hợp ngoài tập lẫn ca xe ở quá xa. Phát lại qua các ngày có lịch tài xế. Báo phần còn lại theo nhóm và tuổi tồn lâu nhất.
- **Chỉ số báo cáo**. Đơn xếp, đơn giao đúng hạn, đơn lỡ SLA, đơn và kiện còn chờ, tài xế có chuyến theo ngày, km rỗng, chi phí, thời gian giải và số lần hết ngân sách. So hiệu quả sử dụng tài xế cùng SLA và chi phí. Không đặt chỉ tiêu lấp đầy 100% lịch.
- **Hồi quy bắt buộc**. Dùng các suite bộ chọn cuốn chiếu của backend và optimizer, kiểm tra phân mảnh, deadline, nghiệm một phần và demo nhiều ngày. Khi thay logic tạo hoặc ghép tuyến, chạy thêm kiểm tra T21–T27 ở chế độ 2D và các ca xếp chồng 3D mặc định, cùng validator cho lịch, manifest, phân công và khả năng quay về kho theo cấu hình.

## Quyết định nghiệp vụ cần chốt

- Trước khi bật mục tiêu ở bước 3, chốt quy tắc đánh đổi khi giữ đúng hạn cho một đơn làm giảm số đơn được xếp trong đợt. Hiệu chỉnh theo ca đối chứng và chính sách SLA hiện hành.
- Mục #5 cần chốt ý nghĩa hạn giao cam kết và độ ưu tiên do người điều phối nhập, nơi lưu theo đơn hay điểm giao, quyền thay đổi và chính sách áp dụng cho dữ liệu cũ. Sau đó mới thiết kế DTO, màn hình nhập, audit và migration.
- Các ngưỡng dùng để nghiệm thu hiệu năng và chất lượng được chốt từ kết quả đối chứng. Trong lúc chờ, có thể thực hiện bước đo và mở cụm theo dữ liệu SLA hiện có sau khi được phép triển khai.
