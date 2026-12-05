# Demo 60 đơn qua ba kho trung chuyển

Ca thử dùng 60 đơn và 90 kiện mô phỏng, với ma trận Valhalla có sẵn. Hồ sơ nhận trung chuyển của ca này gồm GOM-H, DEM-H và GHE-H. Bộ thử xét từng kho trên cùng lịch gốc, ghép các cặp chuyến dùng xe và tài xế riêng, sau đó kiểm lại toàn bộ lịch và từng kiện ở điểm giao cuối.

**Kết quả:** 60/60 đơn, 90/90 kiện, 5 đơn và 7 kiện qua trung chuyển. Có 3 cặp chuyến bàn giao, tức 6 chuyến tham gia trong tổng số 12 chuyến. Chi phí vận hành 32.565.023 đ → 27.984.577 đ, tiết kiệm 4.580.446 đ. Quãng đường 3.627,74 km → 3.030,58 km.

| Đơn | Kiện | Xe giao kho → xe nhận | Kho | Giao xong vào kho | Xe sau nhận | Giao xong tại đích |
|---|---:|---|---|---|---|---|
| GOM-A01 | 1 | GOM-G → GOM-T | KCN Bá Thiện II, Bình Xuyên, Vĩnh Phúc | Ngày 1 08:01 | Ngày 1 12:00 | Ngày 1 15:31 |
| GOM-A02 | 2 | GOM-G → GOM-T | KCN Bá Thiện II, Bình Xuyên, Vĩnh Phúc | Ngày 1 07:56 | Ngày 1 12:05 | Ngày 1 14:26 |
| DEM-A01 | 1 | DEM-G → DEM-T | KCN Phía Nam, Văn Phú, TP. Yên Bái | Ngày 1 19:02 | Ngày 2 07:00 | Ngày 2 09:33 |
| DEM-A02 | 2 | DEM-G → DEM-T | KCN Phía Nam, Văn Phú, TP. Yên Bái | Ngày 1 18:57 | Ngày 2 07:05 | Ngày 2 09:29 |
| GHE-A01 | 1 | GHE-G → GHE-T | KCN Đại An, TP. Hải Dương, Hải Dương | Ngày 1 08:28 | Ngày 1 12:18 | Ngày 1 14:39 |

## Chạy lại

Từ thư mục `optimizer` trong worktree có `optimizer/app/transfer_trial.py`:

```powershell
$case = 'D:/project/Project-Logictists/optimizer/benchmarks/transfer_multi_hub_demo/case.json'
$output = Join-Path $env:TEMP 'tms-multi-hub-result.json'
D:/project/Project-Logictists/optimizer/.venv/Scripts/python.exe 'D:/project/Project-Logictists/optimizer/benchmarks/transfer_multi_hub_demo/run.py' $case $output
```

Khi chạy script bằng đường dẫn tuyệt đối, đặt `$env:PYTHONPATH = (Get-Location).Path` trong phiên PowerShell để trỏ tới thư mục optimizer của worktree. Tham số `--baseline` dùng lại kết quả optimizer đã lưu. Bản kết quả kèm theo dùng lịch đối chứng đã kiểm chứng của demo gốc. Kết quả có thể thay đổi khi giải lại lịch đối chứng.

Đây là kết quả mô phỏng xem độc lập với điều phối vận hành. Các chính sách kho áp dụng theo dữ liệu demo. [Dữ liệu đầu vào](case.json) · [Kết quả chi tiết theo chuyến và kiện](result.json)
