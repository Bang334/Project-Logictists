# Thuật toán tối ưu điều phối TMS hiện tại

Tài liệu mô tả đường chạy điều phối tự động của mã nguồn được khảo sát ngày 01/12/2026. Ví dụ dùng số liệu minh họa. Các ngưỡng mô tả hành vi trong code và còn phụ thuộc cấu hình request, số CPU và ngân sách thực tế của worker.

## 1. Bài toán và đầu ra

Một phương án đồng thời quyết định đơn hoặc phần hàng nào đi chuyến nào, xe và ca nào phục vụ, tài xế nào lái, thứ tự lấy/giao, giờ dự kiến và vị trí của từng kiện trên xe. Hai thứ tự stop có cùng số km vẫn có thể khác về tải cao nhất, giờ đến, số giờ nghỉ và khả năng dỡ hàng.

Luồng tổng thể:

```text
Đơn, kiện, xe, tài xế, ca và lịch hẹn
  → Snapshot + ma trận khoảng cách/thời gian theo chiều đi
  → Sàng lọc slot và thử phân bổ kiện nếu cần
  → Vét cạn bài rất nhỏ hoặc Hybrid ALNS
  → ILS và ghép tuyến CP-SAT khi đủ điều kiện
  → OR-Tools Routing hoặc Direct nếu cần phương án dự phòng
  → Kiểm tra lịch, tài nguyên, tải và xếp dỡ theo bước
  → Đối soát đủ đơn/kiện, xếp hạng tối đa 3 phương án
  → Dựng hình tuyến và lưu proposal
```

Chi tiết luồng gọi nằm ở [backend lập kế hoạch](backend/src/trips/trips.service.ts#L2254), [API Python](optimizer/app/main.py#L253) và [điều phối nhiều lượt tìm kiếm](optimizer/app/multi_start.py#L1158).

## 2. Snapshot, ma trận và tiền xử lý

- **Đơn và kiện.** Snapshot mang địa điểm lấy/giao, cửa sổ thời gian, thời gian phục vụ và thông tin hàng. Kích thước, khối lượng, đặc tính xếp chồng và yêu cầu tương thích ảnh hưởng xe nào có thể chở và thứ tự phục vụ nào khả thi.
- **Xe và tài xế.** Tài nguyên được biểu diễn theo slot ngày phục vụ. Slot giữ ID vật lý để kiểm tra một xe hoặc tài xế xuyên nhiều ngày. Backend lấy các khoảng còn rảnh, xét lịch đã giữ chỗ, vị trí đầu/cuối và các giới hạn liên quan. Số slot vì vậy có thể lớn hơn số xe thực tế.
- **Dữ liệu đường bộ.** Backend giữ một hàng và một cột cho mỗi tọa độ duy nhất. Khi nhiều node nghiệp vụ dùng chung một tọa độ, request đi kèm `matrix_node_indexes`. Ví dụ `[0, 0, 1]` nghĩa là node 0 và 1 tra cùng hàng/cột tọa độ 0, còn node 2 tra tọa độ 1. Python tra theo chỉ số node và giữ số liệu ở dạng gọn, kể cả khi gửi request sang worker. Request dạng cũ với một hàng/cột cho mỗi node vẫn được hỗ trợ. Ma trận có hướng, nên `matrix[A][B]` có thể khác `matrix[B][A]`.
- **Kho trung chuyển.** Backend đọc khoảng cách và thời gian trực tiếp pickup → delivery trước. Khi relay được bật, có kho và ít nhất một đơn đạt ngưỡng 450 km hoặc 9 giờ, backend mới thêm node kho. Với Valhalla, nó giữ các ô đã tính, gọi thêm phần điểm chính → kho, kho → điểm chính và kho → kho. Khi cấu hình chỉ chạy Mapbox, backend dùng bộ lấy ma trận và cache Mapbox hiện có.
- **Provider và hình tuyến.** Code chọn Valhalla nếu có `VALHALLA_URL`, dùng Mapbox ở nhánh còn lại. Hình tuyến để hiển thị được lấy sau khi solver đã có chuỗi stop. Backend dùng hợp đồng ma trận gọn cùng phiên bản Python hỗ trợ `matrix_node_indexes`.
- **Loại slot chắc chắn không dùng được.** Nếu một slot không thể phục vụ bất kỳ đơn nào ngay cả khi giả sử thời gian chạy bằng 0, slot bị loại và các chỉ số ma trận được cập nhật đồng bộ. Thời gian 0 ở đây là cận dưới dùng để sàng lọc.
- **Phân bổ kiện.** Tiền xử lý có thể thử chia đơn khó phục vụ nguyên khối thành các phần. Hệ thống giữ liên hệ về đơn gốc để kiểm tra đủ kiện và tính số chuyến phát sinh do chia đơn. Thử chia cũng có giới hạn thời gian.

Mã nguồn [tạo request và ma trận](backend/src/trips/trips.service.ts#L2418), [chọn provider](backend/src/mapbox/mapbox.service.ts#L463), [lọc slot](optimizer/app/request_preprocessor.py#L114) và [chia đơn theo ngân sách](optimizer/app/request_preprocessor.py#L367).

## 3. Cách đánh giá một tuyến

Với mỗi đề xuất, bộ đánh giá dùng ma trận để mô phỏng chặng chạy, giờ đến, thời gian chờ, thời gian phục vụ và chặng kế tiếp. Các stop được đánh giá cùng khung hẹn, giờ kho, hạn chế tiếp cận và chính sách lái/nghỉ khi áp dụng. Điểm kết thúc theo cấu hình xe và tuyến. Lịch liên tỉnh có thể kéo qua ngày và sử dụng thời gian nghỉ theo policy.

Mỗi phần hàng phải được lấy trước khi giao. Khi lấy, tải tăng bằng khối lượng kiện vừa lên. Khi giao, tải giảm bằng khối lượng kiện vừa xuống. Xe 1.000 kg có thể lần lượt giao A 700 kg và B 600 kg nếu tải đi qua các mức `700 → 0 → 600 → 0`. Chuỗi lấy cả hai trước khi giao bị loại tại tải 1.300 kg. Một chuỗi đạt tải vẫn cần qua kiểm tra cửa xe, bố trí và đường thao tác.

Trong các vòng tìm kiếm, solver dùng phép lọc chi phí thấp để bỏ sớm lượt chèn rõ ràng không phù hợp, sau đó đánh giá lịch và packing cho các ứng viên còn lại. Cache giúp tái sử dụng kết quả khi gặp lại chuỗi điểm dừng và cấu hình tài nguyên phù hợp. Độ khả thi của phương án trả về dựa trên audit cuối.

Mã nguồn [sàng lọc vị trí chèn](optimizer/app/hybrid_alns/solver.py#L624), [lập lịch và chấm tuyến](optimizer/app/hybrid_alns/route_evaluator.py#L170) và [lập lịch liên tỉnh](optimizer/app/interprovincial.py#L929).

## 4. Cách tìm phương án

### 4.1. Vét cạn có giới hạn cho bài rất nhỏ

Sau tiền xử lý, cấu hình mặc định có thể chọn vét cạn khi có 1–3 đơn và tối đa 2 xe vật lý. Nhánh này duyệt phân bổ xe/slot và các chuỗi lấy–giao hợp lệ, rồi kiểm tra lịch và hình học. Việc chứng minh tối ưu chỉ áp dụng trong không gian đã mô hình hóa và khi duyệt, kiểm tra đều hoàn tất. Nếu chạm giới hạn, ứng viên đã xác minh mang ý nghĩa tốt nhất tìm được trong lượt đó. Luồng có thể tiếp tục tìm nếu vét cạn chưa cho phương án đủ và còn thời gian. [Điều kiện chọn](optimizer/app/multi_start.py#L954) · [Bộ duyệt](optimizer/app/routing_solver.py#L290)

### 4.2. Packing-aware Hybrid ALNS

ALNS là tìm kiếm lân cận lớn thích nghi. Solver thay đổi cả nhóm quyết định mỗi vòng để khám phá những cách ghép khó đạt được bằng một lần đổi stop.

1. **Tạo nghiệm đầu.** Các cách dựng gồm chèn tham lam, nhóm theo thời gian hoặc địa lý, ghép chuỗi giúp tiết kiệm quãng đường, và xếp các chu kỳ lấy–giao riêng. Với bài 3D lớn, tuyến tuần tự đã kiểm chứng có thể được giữ làm mốc trong khi tìm cách ghép sâu hơn.
2. **Gỡ đơn.** Tùy toán tử, solver chọn đơn ngẫu nhiên, đơn có chi phí biên lớn, nhóm đơn gần nhau, một đoạn tuyến, tuyến nhỏ, hoặc đơn đang kéo chi phí sang xe đắt hay ngày muộn. Cả pickup và delivery của phần bị gỡ được lấy khỏi trạng thái thử.
3. **Chèn lại.** Thử xe hợp lệ và các cặp vị trí pickup–delivery sao cho pickup đứng trước delivery. Greedy ưu tiên chỗ chèn có chi phí tăng thấp. Regret-2 ưu tiên đơn có chênh lệch lớn giữa hai lựa chọn tốt nhất. Ví dụ A có chi phí chèn 100 và 400, B có 110 và 120. A có mức tiếc nuối 300 còn B là 10, nên bảo vệ lựa chọn tốt của A trước có thể có lợi. Regret-3 xét thêm lựa chọn thứ ba.
4. **Chọn bước đi.** Trọng số toán tử thay đổi theo kết quả. Nếu trạng thái mới xấu hơn một lượng `Δ`, cơ chế kiểu simulated annealing có thể chấp nhận với xác suất giảm theo `exp(-Δ/T)`, trong đó `T` là nhiệt độ tìm kiếm. Việc cho phép đi qua trạng thái xấu hơn giúp mở đường tới phương án tốt khác. Một số bài hàng dày hoặc đội xe đồng nhất còn được cấp một lượt simulated annealing chuyên biệt khi đủ ngân sách.
5. **Tinh chỉnh và audit.** Solver thử dời stop, chuyển đơn, đổi đơn giữa tuyến, đổi xe, tách/gom tuyến và tinh chỉnh chu kỳ. Một tập ứng viên triển vọng được giữ để kiểm chứng sâu. Tuyến sửa sau audit cũng phải qua kiểm tra lại trước khi trở thành kết quả.

Mã nguồn [dựng tuyến theo savings](optimizer/app/hybrid_alns/savings_constructor.py#L107), [chèn lại](optimizer/app/hybrid_alns/solver.py#L959), [vòng lặp](optimizer/app/hybrid_alns/solver.py#L2775) và [chọn profile](optimizer/app/hybrid_alns/solver.py#L4011).

### 4.3. Nhiều seed, ILS và ghép tuyến

- **Seed** điều khiển lựa chọn khởi tạo ngẫu nhiên, giúp các lượt tìm đi theo những nhánh khác nhau. Nếu request chỉ định số seed thì dùng lựa chọn đó. Ở nhánh mặc định thực tế, ít nhất 4 CPU, ngân sách từ 40 giây và trên 8 đơn có thể kích hoạt 3 seed. Nhánh kế tiếp có thể dùng 2 seed khi CPU lớn hơn 2, ngân sách từ 48 giây, trên 8 và dưới 80 đơn, dưới 500 kiện. Các trường hợp còn lại thường dùng 1 seed. Ngân sách worker thực tế còn phụ thuộc dự phòng cho tiến trình, audit và truyền kết quả.
- **ILS** có thể chạy song song nếu quy mô, CPU và phần thời gian còn dư đáp ứng điều kiện. Nó cải thiện một phương án bằng các phép chuyển cục bộ, rồi gỡ và dựng lại một phần khi bị kẹt.
- **CP-SAT** có thể tái tổ hợp các tuyến từ nhiều lượt hoặc từ tập tuyến thay thế. Mỗi tuyến ứng viên là một lựa chọn. Tập tuyến được chọn phải phủ đúng các đơn và tương thích lịch tài nguyên. Tuyến chưa audit cần được kiểm tra trước khi dùng. Phương án ghép chỉ được chấp nhận khi đạt kiểm tra và tốt hơn theo tiêu chí xếp hạng.

Mã nguồn [chọn worker](optimizer/app/multi_start.py#L1254), [ILS](optimizer/app/ils_engine.py#L279) và [tái tổ hợp tuyến](optimizer/app/cross_seed_partitioning.py#L506).

### 4.4. Phương án dự phòng

Với lô từ 80 đơn có nhiều ngày, đủ CPU và ít nhất 90 giây tìm kiếm, bộ điều phối có thể dùng một luồng để dựng lịch giao đủ đã kiểm chứng trong khi các seed Hybrid tiếp tục tìm. Luồng này dùng vị trí đã dành cho ILS song song. Sau khi có lịch giao đủ, optimizer thử mốc sớm hơn bằng cách giới hạn cả giờ kết thúc của xe/tài xế, gồm các chuyến xuất phát sớm nhưng có thể chạy qua đêm. Đơn trên tuyến không còn vừa trong mốc được thử chuyển nguyên cặp lấy–giao sang ca còn khả dụng. Đợt chèn lại xét thời lượng đang sử dụng và kiểm tra tài xế đủ ca trước khi audit 3D.

CP-SAT có thể lấy tuyến đã qua kiểm tra 3D từ các nghiệm một phần, kết hợp với tuyến của một lịch giao đủ. Phương án tổ hợp phải qua lại kiểm tra kiện và tài nguyên. Hệ thống giữ ứng viên giao đủ theo các số ngày tìm được. Điểm toàn đội của mỗi ứng viên vẫn tính theo cùng công thức để điều phối viên thấy chênh lệch chi phí khi rút ngắn lịch.

Nếu các lượt tìm chưa có ứng viên **giao đủ**, hệ thống có thể chạy một lượt **OR-Tools Routing**, với ngưỡng thực tế dưới 40 đơn và còn ít nhất 1,5 giây. Mô hình Routing dùng chiều thời gian, tải và sức chứa đại diện, cặp pickup–delivery, xe đủ điều kiện, điểm đầu/cuối và penalty cho cặp bỏ lại trong lúc tìm. Ứng viên vẫn chịu kiểm tra giao đủ và hình học trước khi trả.

Nếu vẫn thiếu phương án và còn thời gian trong trần tổng, solver có thể dựng lịch **Direct/tuần tự** làm phương án dự phòng khả thi. Direct cũng dùng làm mốc so sánh. Đường tìm kiếm chính hiện tại chạy Hybrid/ILS để tìm ứng viên cạnh tranh và có thể dùng Direct ở bước dự phòng sau đó. [Mô hình Routing](optimizer/app/routing_solver.py#L783) · [Fallback](optimizer/app/multi_start.py#L1652)

## 5. Kiểm tra bố trí và xếp dỡ 3D

Mặc định fleet là 3 tầng, khoảng hở nâng 5 cm, cho phép khác chủ hàng (`ANY_CUSTOMER`) và tải đỉnh dự phòng 30% khối lượng kiện đỡ. Request có thể nhận policy khác từ cấu hình. Truyền `demo_stacking: null` để dùng chế độ đặt sàn.

Validator mô phỏng các thao tác theo chuỗi stop. Trạng thái mang vị trí và hướng của hàng còn trên xe, sau đó cập nhật khi dỡ và khi lấy thêm hàng. Nó xét các nhóm điều kiện sau:

- **Kích thước và đường qua cửa.** Các hướng xoay trên mặt sàn tuân theo quy tắc của kiện. Kiện phải nằm trong thùng, không giao nhau, có khoảng hở nâng cần thiết và có đường đưa qua cửa.
- **Đỡ và chồng tầng.** Kiện tầng trên cần mặt đỡ phù hợp. Kiện dễ vỡ hoặc có yêu cầu cấm tải phía trên bị loại khỏi vai trò đỡ. Cờ cho phép kiện lên tầng cũng được áp dụng. Tải tích lũy từ tầng trên truyền xuống các kiện đỡ và được so với giới hạn mỗi kiện.
- **Khả năng dỡ đúng lúc.** Kiện đang đỡ phải chờ kiện phía trên được dỡ. Hàng bên cạnh cũng có thể chặn lối ra. Các kiện còn lại giữ nguyên vị trí qua từng thao tác.
- **Tái sử dụng vùng trống.** Sau khi giao A, có thể thử đặt C vào vùng A để lại. Nếu C chắn đường dỡ B, cách đặt đó bị loại hoặc phải đổi hướng/vị trí. Nếu chuỗi stop vẫn chưa có bố trí xác minh được, solver phải tìm cách phân xe hoặc đổi thứ tự khác. Khi xe thật sự trống, đoạn còn lại có thể kiểm tra như chu kỳ độc lập.

Kiểm tra nhanh hỗ trợ việc tìm tuyến. Audit dùng bộ kiểm tra bố trí theo bước và trả dữ liệu như `x, y, z`, hướng, kiện đỡ và thông tin thao tác. Bộ tìm bố trí có giới hạn thời gian/số nhánh. `PLACEMENT_SEARCH_LIMIT_REACHED` nghĩa là chưa xác minh được trong giới hạn áp dụng. [Mặc định stacking](optimizer/app/models.py#L315) · [Validator và chu kỳ tải](optimizer/app/spatial_validator.py#L387) · [Kiểm tra tầng và tải đỉnh](optimizer/app/stacking_unequal.py#L250)

## 6. Tài xế và lịch nhiều ngày

Bộ ghép lập ma trận tuyến × tài xế theo ngày. Cặp được xét theo hạng bằng, điều kiện xe, thời điểm kết thúc và các giới hạn liên quan. `linear_sum_assignment` tối thiểu hóa tổng tiền công trên ma trận hợp lệ của ngày đang xét. Các ngày sau giữ thông tin các chuyến của tài xế vật lý để kiểm tra chồng lịch, khoảng nghỉ và giờ lái tuần theo policy. Phạm vi tối ưu của phép ghép là bài toán ghép theo ngày và các điều kiện tại thời điểm ghép.

Backend có thể tăng số ngày nếu chưa tìm được lịch đủ và còn ngân sách, giữ các appointment và khoảng đã giữ chỗ. Với lô toàn công ty từ 50 đơn bị timeout, có nhánh thử lại cùng horizon một lần nếu chính sách ngân sách cho phép. `search_time_seconds` và `max_time_seconds` điều phối thời gian tìm kiếm. Khi bật `early_stop_patience`, tìm được ứng viên tốt hơn sẽ đặt lại bộ đếm số lần quan sát phương án hợp lệ mà không cải thiện.

Mã nguồn [ghép tài xế](optimizer/app/driver_matcher.py#L39), [chính sách ngân sách](optimizer/app/search_policy.py#L29) và [mở rộng hoặc thử lại horizon](backend/src/trips/trips.service.ts#L2650).

## 7. Chi phí và cách xếp hạng

### 7.1. Chi phí vận hành dự toán

`total_cost_vnd` cộng nhiên liệu nền, phụ phí nhiên liệu do tải, chi phí cố định xe, lương cố định phân bổ và tiền chuyến, chi phí hàng lưu trên xe, phí đường, phụ cấp qua đêm, phạt giao trễ tài chính nếu có và thành phần cân bằng tải theo policy. Tải được tính theo chặng, nên giảm tải sớm có thể giảm chi phí các chặng sau.

```text
selection_score_vnd
  = total_cost_vnd
  − lương cố định đã phân bổ vào thời gian chạy chuyến
  + lương theo lịch trong số ngày kế hoạch
  + trọng số vận hành do giao trễ nếu áp dụng
```

Với snapshot có slot ngày, lương lịch bao gồm các tài xế vật lý có trong snapshot theo ngày kế hoạch, kể cả tài xế không chạy chuyến nào. Với snapshot không có slot ngày, code giữ phần lương đã phân bổ theo chuyến. Khi không cấu hình phạt trễ tài chính, trọng số vận hành tính theo thời gian quá mốc grace và được báo riêng. Với đơn chia phần, mốc giao dùng lần giao muộn nhất của đơn gốc. [Chi phí tuyến](optimizer/app/route_costing.py#L430) · [Lương lịch](optimizer/app/planning_objective.py#L39) · [Công thức điểm](optimizer/app/planning_objective.py#L325)

### 7.2. Thứ tự ưu tiên

Phương án phải qua cổng giao đủ đơn và kiện trước khi xếp hạng. Các yếu tố sau được so lần lượt. Chỉ dùng yếu tố kế tiếp khi yếu tố trước bằng nhau.

| Ưu tiên | Một ngày phục vụ | Bài toán so sánh nhiều ngày |
| --- | --- | --- |
| 1 | Ít chuyến phát sinh do chia đơn gốc | Ít chuyến phát sinh do chia đơn gốc |
| 2 | Ít chuyến hơn | Điểm lựa chọn thấp hơn |
| 3 | Điểm lựa chọn thấp hơn | Chi phí vận hành dự toán thấp hơn |
| 4 | Chi phí vận hành dự toán thấp hơn | Ít chuyến hơn |
| 5 | Ít xe vật lý hơn | Ít xe vật lý hơn |

Số chuyến phát sinh do chia đơn bằng tổng `max(0, số chuyến chở đơn gốc − 1)`. Một đơn gốc đi ba chuyến đóng góp 2. Một xe vật lý xuất hiện hai ngày có thể tạo hai tuyến nhưng chỉ tính một xe vật lý.

Ví dụ, A và B đều giao đủ và có cùng mức chia đơn. A có 2 chuyến, điểm 12 triệu. B có 3 chuyến, điểm 10 triệu. A đứng trước trong nhánh một ngày. B đứng trước trong nhánh so sánh nhiều ngày. Tối đa 3 phương án khác biệt được trả. Bài nhiều ngày có thể dành chỗ cho phương án đại diện với số ngày khác nhau nếu tìm được. [Khóa xếp hạng](optimizer/app/multi_start.py#L681) · [Lọc trùng và chọn ứng viên](optimizer/app/multi_start.py#L851)

## 8. Kết quả, giới hạn và cách đọc mã

Python kiểm tra độ phủ đơn/kiện, lịch và tài nguyên trước khi xếp ứng viên. Backend kiểm lại mỗi kiện được lấy và giao đúng đơn, đúng một lần, rồi dựng hình tuyến và lưu proposal. API ứng viên phân biệt `TIMEOUT` và `NO_COMPLETE_PLAN` khi chưa có lịch giao đủ. Các trạng thái này diễn tả kết quả trong ngân sách của lượt tìm kiếm. Việc xác nhận bất khả thi cần bằng chứng riêng.

Nhãn `is_best_found` chỉ phương án đứng đầu trong tập kết quả tìm được và đã qua kiểm tra của job. Nhánh vét cạn hoàn tất có phạm vi chứng minh riêng. Các nhánh heuristic lớn có thể cho kết quả khác theo seed, ngân sách, cấu hình tài nguyên và dữ liệu đường bộ.

### Kết quả kiểm tra chia tải theo ca

- Ca hai ngày kiểm tra chuyển nguyên một đơn sang tài xế thứ hai. Lịch mới giao đủ trong ngày đầu, hai tuyến chạy đồng thời và kết thúc trong ca.
- Lô 267 đơn và 1.993 kiện với ma trận Valhalla dựng lại từ snapshot, 420 giây tìm kiếm và 600 giây trần cho ba phương án giao đủ. Hạng nhất là 5 ngày, 95 chuyến, 126.815,65 km và 909.798.179 ₫ chi phí vận hành dự toán. Kết quả chưa vượt mốc trước đó là 5 ngày, 95 chuyến và khoảng 904,17 triệu ₫.
- Benchmark tổng hợp 500 và 1.000 đơn với ngân sách 90 giây trả lịch giao đủ và không có tuyến bị đánh dấu sai kiểm tra hình học. Hai mẫu này dùng dữ liệu tổng hợp; giới hạn tải vận hành với 1.000 đơn và ma trận đường bộ vẫn cần đo.

[README optimizer](optimizer/README.md) còn mô tả hành vi cũ ở số seed, profile đa depot và điều kiện fallback. Đường production hiện gọi `historical_portfolio`, rồi chuyển sang `evolved`. Profile legacy vẫn có thể gọi tường minh. Các ngưỡng và nhánh trong tài liệu này được đối chiếu theo mã nguồn. [Chọn profile](optimizer/app/hybrid_alns/solver.py#L4043) · [Kiểm tra giao đủ](optimizer/app/multi_start.py#L735) · [Đối soát ở backend](backend/src/trips/trips.service.ts#L2732)
