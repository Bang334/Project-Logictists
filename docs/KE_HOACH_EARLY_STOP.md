# Kế hoạch dừng tối ưu theo độ hội tụ

**Bản đề xuất ngày 14/12/2026 · Chưa triển khai**

Mục tiêu là để bài toán nhỏ kết thúc sớm, bài toán khó được tiếp tục khi nghiệm còn cải thiện đáng kể. Bộ điều phối quyết định dừng trên kết quả đã kiểm định của cả lượt giải. Giữ giới hạn tài nguyên độc lập để xử lý treo, lỗi hoặc tìm kiếm kéo dài. Dùng cơ chế theo dõi nghiệm tương tự early stopping khi huấn luyện mô hình. Phạm vi này không cần huấn luyện mô hình dự đoán.

## 1. Phạm vi và căn cứ

- **Yêu cầu từ người dùng** — Thời lượng giải phụ thuộc vào tiến triển thực tế. Bỏ mốc thời gian tìm kiếm cố định làm điều kiện kết thúc thông thường.
- **Ràng buộc hiện hành** — Tuân thủ [kế hoạch TMS](../KE_HOACH_TMS.md) mục Optimization, BR20, T14, T21–T27 và [quy tắc điều phối cuốn chiếu](KE_HOACH_CHON_DON_DIEU_PHOI_CUON_CHIEU.md). Giữ trần lái ngày và tuần, lịch nghỉ, khóa kế hoạch, tải và xếp dỡ 3D. Không tự phát hành.
- **Thứ tự đề xuất** — Đo trên Demo lịch tài xế, cả ngày đầu và tái tối ưu. Sau khi đạt tiêu chí mới mở cho Điều phối tự động theo đợt. Giữ luồng bắt buộc phục vụ đủ đơn của các chế độ khác.
- **Chưa chốt** — Ngưỡng hội tụ, giới hạn bảo vệ theo môi trường, mức đánh đổi chất lượng lấy tốc độ, quyền dừng lấy nghiệm và thời hạn lưu kết quả trung gian. Các giá trị thử trong tài liệu chưa phải cấu hình vận hành.

## 2. Hiện trạng cần giữ làm đối chứng

| Vị trí | Hành vi và tác động |
|---|---|
| [search_policy.py](../optimizer/app/search_policy.py) và [solver.py](../optimizer/app/hybrid_alns/solver.py) | Khi patience bằng 0, ALNS vẫn có tự dừng. Với tập lớn, cần khám phá tối thiểu 55% thời lượng cấp cho lần giải, không cải thiện ít nhất 35% và tối thiểu 18 giây, qua 3 chu kỳ tìm kiếm lại và kiểm định. Đây là điều kiện cục bộ. |
| [multi_start.py](../optimizer/app/multi_start.py) | Nhiều seed, ghép chéo CP-SAT và tinh chỉnh có ngân sách riêng. Bật patience dương còn thay đổi cách cấp thời gian cho worker. Một seed kết thúc chưa chứng minh toàn bộ lượt giải hội tụ. |
| [schedule_demo.py](../optimizer/app/schedule_demo.py) | Thời gian tìm kiếm còn tham gia tính trần kiện, chia thời gian tái phân bổ, chèn đơn, trung chuyển và ước tính tiến độ. Xóa trường này trực tiếp có thể đổi cả tập đầu vào. |
| [trips.service.ts](../backend/src/trips/trips.service.ts) | Demo gửi `early_stop_patience = 0`, `search_time_seconds = null`. Luồng tự động tính ngân sách và timeout riêng. Cần theo dõi cấu hình có hiệu lực từ backend đến worker. |

Lần chạy cục bộ trước trên [bộ 500 đơn, 20 kho, 30 cặp xe và tài xế](../optimizer/benchmarks/cases/rolling_500_orders_20_warehouses_30_crews.json) mất 190,77 giây với cấu hình tệp 132/240 giây. Ngày 1 có 240 đơn đã phát sinh, 159 ứng viên, 849 kiện, 81 đơn còn chờ và 260 đơn tương lai. Phương án cân bằng xếp 159 đơn với 24 tài xế. Một lượt đơn lẻ chưa cho biết lúc nào nghiệm ngừng cải thiện. Cần đo lại theo từng pha.

## 3. Quy tắc quyết định dừng đề xuất

### Đơn vị quan sát

Một vòng gồm một đợt công việc hữu hạn giao cho các seed đang tham gia, thu kết quả, kiểm định và so sánh ở tiến trình điều phối. Mỗi seed báo đã hoàn thành đợt, đã hết nhánh khả thi hoặc báo lỗi. Dùng mã job, phiên bản snapshot, vòng, seed và số thứ tự để loại bản tin trùng hoặc muộn. Không cộng patience theo số callback, số lần giao diện hỏi trạng thái hoặc tốc độ của seed nhanh nhất.

Chỉ tính vòng có đánh giá hợp lệ hoặc có bằng chứng đã tìm hết phần việc được giao mà không cải thiện nghiệm hợp lệ đang giữ. Kết quả trùng không tạo thêm vòng. Seed treo, mất tín hiệu, lỗi kiểm định hay hết thời lượng của một phần việc chưa hoàn tất phải được xử lý riêng. Nếu chưa có nghiệm hợp lệ, chưa được tuyên bố hội tụ. Với giải phân mảnh, chỉ đánh giá toàn cục sau khi hợp nhất, xử lý phần dư và kiểm tra xung đột tài nguyên.

### Thế nào là tốt hơn

1. Đóng băng dữ liệu, tập đơn đánh giá, đơn bắt buộc, lịch khóa, chính sách và phiên bản hàm mục tiêu cho mỗi lượt. Khi so hai tập ứng viên khác nhau, chấm trên cùng tập đơn đã phát sinh, tính cả phần phải chờ và chi phí của tuyến giữ lại. Không so trực tiếp hai điểm trên hai tập đơn khác nhau.
2. Chỉ nhận nghiệm đã kiểm định đúng đơn bắt buộc, bảo toàn từng phần hàng, thứ tự lấy giao, khung giờ, lịch nghỉ, tải từng chặng, xếp dỡ và bàn giao. Cho phép `PARTIAL` ở luồng cuốn chiếu khi còn đơn tùy chọn. Không coi kế hoạch rỗng là thành công.
3. Dùng cùng thứ tự ưu tiên với [hàm xếp hạng cuốn chiếu](../optimizer/app/multi_start.py) và [chi phí hoãn đơn, cân bằng giờ lái](../optimizer/app/rolling_objective.py). Cải thiện ở tiêu chí ưu tiên cao hơn luôn đặt lại bộ đếm. Khi các tiêu chí cao hơn bằng nhau, đo mức giảm của điểm mục tiêu tổng hợp. Tách điểm quy đổi khỏi chi phí vận hành. Tránh tính trùng phạt trễ.
4. Lưu riêng **nghiệm tốt nhất** và **mốc cải thiện đáng kể**. Cập nhật nghiệm tốt nhất ngay cả khi chỉ tốt hơn rất ít. Chỉ đặt lại bộ đếm khi mức giảm tích lũy so với mốc đạt `min_delta`. Với điểm nhỏ nhất là tốt nhất, tính tỷ lệ bằng `(điểm_mốc - điểm_mới) / max(1, abs(điểm_mốc))`. Khi bằng điểm, dùng tiêu chí phụ ổn định để chọn nghiệm, không tự gia hạn tìm kiếm.
5. Bảo toàn nghiệm tốt nhất khi ghép chéo, tinh chỉnh, trung chuyển và dựng danh sách trả về. Tách nhãn so sánh Tiết kiệm/Cân bằng khỏi quyết định nghiệm tốt nhất. Không để quy tắc ưu tiên số kiện hoặc ngưỡng 5% trong [demo_workload.py](../optimizer/app/demo_workload.py) âm thầm đổi nghiệm được khuyến nghị. Nếu thay đổi cách chọn mặc định trên giao diện, chốt trước khi bật.

### Trình tự

1. Tìm và lưu nghiệm khả thi đầu tiên. Tiếp tục khám phá tối thiểu `min_cycles` vòng hợp lệ. Theo dõi cải thiện ngay từ khi có nghiệm đầu.
2. Khi đủ số vòng tối thiểu và đủ `patience` vòng liên tiếp không cải thiện đáng kể, thử thay đổi vùng tìm kiếm bằng ALNS phá và chèn lại, đổi seed hoặc ghép chéo CP-SAT khi có đủ tuyến. Không bắt buộc chạy pha không có dữ liệu phù hợp.
3. Nếu cải thiện đáng kể, cập nhật mốc, đặt lại bộ đếm và tiếp tục. Nếu hết số lần thử lại không cải thiện, ngừng phát việc mới. Thu kết quả đang hoàn tất trong phần thời gian dự phòng, kiểm định lại. Nếu phát hiện cải thiện đáng kể trong lúc thu kết quả, tiếp tục khi còn quyền chạy và tài nguyên.
4. Khi kết thúc, trả nghiệm tốt nhất hợp lệ cùng lý do dừng. Chỉ dùng lý do đã chứng minh tối ưu khi có chứng minh trên toàn bài toán. CP-SAT tối ưu trên một tập tuyến hữu hạn chưa đủ để kết luận đó.

**Thử nghiệm ban đầu** với `min_cycles = 5`, `patience = 10`, `min_delta = 0,1%`, tối đa 3 lần thử lại không cải thiện. So với cấu hình ngắn hơn và dài hơn bằng dữ liệu thực nghiệm. Không dùng một tỷ lệ cố định của trần bảo vệ làm thời gian chờ tối thiểu.

## 4. An toàn, thao tác và trạng thái

Tách trạng thái nghiệm khỏi lý do dừng. Tên mã dưới đây là đề xuất cho trường bổ sung `stop_reason`. Giữ tương thích với trạng thái job hiện có.

| Tình huống | Xử lý |
|---|---|
| `CONVERGED` | Trả nghiệm hợp lệ tốt nhất, đủ hoặc một phần. Giữ lý do cho từng đơn đã phát sinh chưa xếp. |
| `USER_STOP` | Nút **Dừng và lấy phương án tốt nhất** chỉ khả dụng sau khi có nghiệm đã kiểm định. Ngừng cấp việc, xác minh lại và trả kết quả để xem. |
| `CANCELLED` | **Hủy tối ưu** giữ nguyên ý nghĩa hủy. Không tự áp dụng nghiệm. |
| `SAFETY_LIMIT` | Có nghiệm thì trả kèm cảnh báo chạm giới hạn. Chưa có nghiệm thì báo timeout, không kết luận bất khả thi. |
| Lỗi đầu vào, dịch vụ, worker hoặc bất khả thi có chứng minh | Trả nguyên nhân riêng. Không tăng bộ đếm hội tụ để che lỗi. |

Giữ giới hạn CPU, bộ nhớ, số worker, thời gian bảo vệ và thời lượng cho từng lệnh giải không thể ngắt ngay. Dùng đồng hồ đơn điệu, dành thời gian để kiểm định và thu hồi tiến trình con. Tách thời gian xếp hàng, giải, kiểm định và trả kết quả. Giám sát tín hiệu sống độc lập với thời điểm cải thiện cuối.

Lưu nghiệm đã kiểm định bằng cơ chế lưu snapshot hiện có khi phù hợp, gắn chủ sở hữu, job, phiên bản đầu vào, phiên bản chính sách và số thứ tự. Ghi nguyên tử. Khi worker khởi động lại, chỉ khôi phục nghiệm khớp và kiểm định lại. Nếu không thể phục hồi, báo rõ trạng thái. Lệnh dừng/hủy kiểm tra quyền và phạm vi ở backend, chống gửi lặp. Chỉ một chuyển trạng thái kết thúc được ghi nhận khi hủy, dừng và hoàn tất đến đồng thời. Kiểm tra lại tài nguyên trước khi phát hành theo quy trình hiện có.

## 5. Các bước triển khai và cửa nghiệm thu

| Bước | Việc cần làm | Điều kiện chuyển bước |
|---|---|---|
| 1. Đo hiện trạng | Ghi thời điểm có nghiệm đầu, từng lần cải thiện, thời gian từng pha, số seed, số nghiệm hợp lệ, lỗi kiểm định và lý do kết thúc. Ghi phiên bản code, cấu hình và dấu vân tay dữ liệu. | Đọc được đường diễn biến điểm và thời gian từ cải thiện cuối tới khi trả kết quả. Chưa đổi cách chọn nghiệm. |
| 2. Tách cấu hình | Thêm chế độ hiện hành và chế độ hội tụ trong hợp đồng Python, TypeScript và cài đặt. Tách trần đơn/kiện khỏi thời gian dừng. Duy trì cách xử lý request cũ. | Cùng snapshot và cấu hình chọn đơn cho cùng tập ứng viên ở cả hai chế độ. Thay riêng trần bảo vệ không làm đổi tập đơn thử nghiệm. |
| 3. Điều phối solver | Bổ sung bộ theo dõi trong `search_policy.py`, tích hợp `multi_start.py`, ALNS, ILS và CP-SAT. Chia việc thành đợt có thể ngắt, tái sử dụng nghiệm tốt, truyền tín hiệu dừng tới worker. Tránh áp đồng thời hai cơ chế patience độc lập. | Chạy chế độ quan sát, ghi thời điểm lẽ ra dừng nhưng vẫn chạy đối chứng để đo phần cải thiện có thể bỏ lỡ. |
| 4. Demo và tái tối ưu | Áp dụng cho ngày đầu, các nhánh tái phân bổ, chèn sau điểm khóa và trung chuyển. Đo riêng đơn tương lai, tồn đã phát sinh, đơn đã phân và đã giao. Không lấy số đơn toàn tệp trừ số đã phân để tính tồn. | Qua kiểm tra BR20, tải và manifest. Kết quả khuyến nghị phải khớp nghiệm tốt nhất sau kiểm định. |
| 5. API và giao diện | Mở rộng job bất đồng bộ trong `trips.service.ts`, `optimization-jobs.service.ts`, controller, client và trang demo. Hiển thị pha, thời gian đã chạy, vòng, điểm, giờ lái, số đơn, lần cải thiện cuối, đồ thị và lý do dừng. | Tải lại trang vẫn xem được kết quả. Thử dừng lấy nghiệm, hủy, mất mạng, lỗi API và thiếu quyền. Không hiển thị phần trăm hoàn thành suy ra từ trần thời gian. |
| 6. Đối chứng và mở rộng | Đo A/B trên demo. Sau khi đạt ngưỡng đã chốt, tích hợp Điều phối tự động. Rà soát timeout HTTP, hàng đợi, retry và giám sát worker để tránh kết thúc sớm ngoài ý muốn. | Bật theo cấu hình cho phạm vi thử nghiệm, theo dõi và có thể quay lại chế độ cũ cho job mới. Không đổi chính sách giữa chừng của job đang chạy. |

Trường tiến độ đề xuất gồm `phase`, `elapsed_sec`, `cycle`, `stagnant_cycles`, `restart_count`, `best_score`, `best_operating_cost_vnd`, `served_count`, `last_improved_at`, `has_verified_solution` và `stop_reason`. Giữ lịch sử điểm có giới hạn, không gửi toàn bộ tuyến qua từng bản tin. Web tải lại trạng thái từ server khi kết nối lại. Không đưa dữ liệu liên hệ, tọa độ hay nội dung kiện vào nhật ký hội tụ.

## 6. Kế hoạch kiểm thử và đo hiệu quả

**Kiểm thử tự động.** Mở rộng `test_search_policy.py`, `test_multi_start.py`, `test_rolling_balance_partial.py` và `test_schedule_demo.py`. Dùng chuỗi điểm và đồng hồ kiểm soát được để thử đúng biên patience, cải thiện nhỏ cộng dồn, điểm bằng 0, bản tin trùng, seed chậm, nghiệm tốt xuất hiện sát thời điểm dừng, hết thời gian khi chưa có nghiệm và phục hồi sau lỗi. Kiểm tra cả đơn bắt buộc thiếu, đơn tùy chọn chưa xếp, nghiệm lỗi 3D có điểm đẹp, hủy đồng thời và job khác chủ sở hữu. Chạy kiểm thử hợp đồng API, UI và tích hợp lưu trạng thái khi thay đổi các lớp này.

**Kiểm định độc lập.** Mọi nghiệm trả về phải qua kiểm tra bảo toàn kiện, pickup trước delivery, lịch lái và nghỉ, không trùng tài nguyên, điểm khóa và phần hàng trên xe. Chạy T21–T27 khi tắt xếp chồng cùng các ca mặc định 3D về tầng, tải đỉnh, cửa, khoảng nâng, thứ tự dỡ và tái sử dụng vùng trống. Không bỏ bước này khi dừng thủ công hoặc gần chạm giới hạn.

**Đối chứng.** Chọn ca nhỏ có nghiệm biết trước, bộ 200, 500 cũ và 500 mới. Bổ sung ca ít đơn nhiều kiện, nhiều đơn ít kiện, thiếu xe, đơn gấp và nghiệm một phần. Mỗi cặp chạy cùng phần cứng, phiên bản, dữ liệu, ma trận, tập ứng viên và danh sách seed. Đề xuất ít nhất 5 lần mỗi cấu hình để thăm dò, tăng số lần trước khi kết luận về p95. Chạy cả từng snapshot cố định và mô phỏng nối tiếp 7 ngày để phát hiện dồn việc sang ngày sau.

| Nhóm | Chỉ số cần báo cáo |
|---|---|
| Tốc độ | Thời gian tới nghiệm hợp lệ đầu, tới nghiệm tốt nhất, tổng thời gian, thời gian sau cải thiện cuối, CPU và bộ nhớ đỉnh |
| Chất lượng | Điểm mục tiêu, chi phí thực hiện dự toán, số đơn đã xếp và giao, tồn theo tuổi, vi phạm SLA, giờ lái cao nhất và P90, số tài xế sử dụng |
| Độ tin cậy | Số nghiệm sai được trả, số job timeout, lỗi worker, số lần dừng sớm bỏ lỡ cải thiện đáng kể và mức cải thiện bị bỏ lỡ |

**Điều kiện bắt buộc** — Không trả nghiệm vi phạm ràng buộc cứng, không mất đơn bắt buộc, không gán timeout thành bất khả thi và không làm sai phần đã khóa. Tách kết quả từng nhóm quy mô để bài nhỏ không che việc giảm chất lượng ở bài lớn. Chỉ bật rộng sau khi chốt ngưỡng chấp nhận cho thời gian, mức phục vụ, SLA và điểm mục tiêu từ báo cáo đối chứng. Nếu chưa đạt, giữ chế độ hiện hành và điều chỉnh trên bộ thử riêng.

**Đầu ra đầu tiên khi được triển khai** — Một báo cáo đối chứng cho biết nếu dừng ở từng mốc thì tiết kiệm bao nhiêu giây, bỏ lỡ bao nhiêu cải thiện và ảnh hưởng đến bao nhiêu đơn. Dùng báo cáo này để chọn ngưỡng trước khi thay đổi mặc định.
