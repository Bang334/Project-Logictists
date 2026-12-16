# Chạy tiếp benchmark cuốn chiếu 75 và 150 đơn

Từ thư mục gốc của repo trên Windows, dùng Python 3.12 và PowerShell.

```powershell
git switch test
git pull --ff-only origin test
powershell -NoProfile -ExecutionPolicy Bypass -File .\optimizer\benchmarks\rolling_75_150\resume.ps1 -Check
powershell -NoProfile -ExecutionPolicy Bypass -File .\optimizer\benchmarks\rolling_75_150\resume.ps1
```

- Lần đầu, nếu thiếu `optimizer/.venv`, script tạo môi trường bằng `py -3.12` rồi cài `optimizer/requirements.txt`. Cần internet để cài. Nếu môi trường đã có nhưng thiếu thư viện, chạy `optimizer\.venv\Scripts\python.exe -m pip install -r optimizer\requirements.txt`.
- Chạy trực tiếp optimizer, không cần backend, Docker, PostgreSQL, Redis hay key bản đồ. Không phát hành lịch. Mặc định chạy một lượt tại một thời điểm để tiết kiệm RAM trên laptop. Thêm `-Workers 2` nếu máy đủ tài nguyên.
- Giữ cửa sổ PowerShell mở. Dùng Ctrl+C để ngắt rồi chạy lại cùng lệnh. Mỗi lượt dùng một tiến trình riêng cho ngày đầu và một tiến trình lập lịch các ngày sau. Khi dừng, lượt chưa xong có thể phải tính lại từ ngày gần nhất đã lưu.
- Kết quả hoàn thành được đọc từ `checkpoint.json`, tiến độ mới trên máy nằm trong `work/` và được ưu tiên nếu có. Không chạy hai bản song song trên cùng thư mục. Báo cáo [DOI_CHIEU_NGUONG_75_150.md](../../../docs/DOI_CHIEU_NGUONG_75_150.md) cập nhật sau mỗi lượt. Mỗi lượt in khóa, ví dụ C43.5-30-40 là mẫu 75 đơn, 4 cặp, hệ số 3,5 và chờ 30/40 giây. C và D lần lượt là 75 và 150, ký tự thứ hai là số cặp viết theo cơ số 36.
- `inputs.json.gz` chứa các yêu cầu thử nghiệm đã cắt theo ma trận của bộ demo, gồm 6 đội × (7 hệ số + 1 tập đầy đủ), cùng khung giờ. Đã thay nhãn tên, biển số, mã hiển thị và mô tả hàng. Không lấy dữ liệu từ máy cũ khi chạy. Giữ danh sách đơn và định danh liên kết để tái sử dụng cùng tập ứng viên.
- Ba vòng gồm 40 lượt thử hệ số, 60 lượt thử thời gian chờ bổ sung và 24 lượt kiểm tra độ ổn định. Chỉ hai cấu hình dẫn đầu của từng đội được chạy lại thêm hai lần. Các ngày sau dùng ngân sách cố định 12 giây. Xem cách tính trong báo cáo.
- Đây là phép thử giới hạn theo thời gian. Trong đợt đo có thay đổi mã khởi tạo trên nhánh test. Khác biệt phiên bản mã, tốc độ máy và số lượt song song có thể ảnh hưởng thứ hạng. Cần chạy đối chứng trên cùng máy và cùng phiên bản trước khi kết luận về chênh lệch nhỏ.
