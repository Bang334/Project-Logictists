from bench import d, result, ROOT
import json, time, statistics
path = ROOT.parents[2] / 'docs/DOI_CHIEU_NGUONG_75_150.md'
rows = {}
for file in d.glob('st[CD]*-*.json'):
    k = file.stem[2:]
    rows[k] = result(k)

def fmt(n):
    return f'{n:,}'.replace(',', '.')

def name(k):
    return ('75' if k[0] == 'C' else '150') + ' / ' + str(int(k[1], 36))

def title(k):
    f, x, y, *rep = k.split('-')
    return f'{name(k)} | {f[2:]}× | {x}/{y}'

def score(r):
    return (-r['scheduled'], r['total'], -r['hours'], r['late'], r['elapsed'])
out = ['# Thử ngưỡng điều phối cuốn chiếu với 75 và 150 đơn', '', f'Đã kiểm chứng **{len(rows)}/124 lượt**. Cập nhật lúc ' + time.strftime('%H:%M:%S %d/%m/%Y') + ' trên Windows. Các kết quả trước khi đủ ba vòng là tạm thời.', '', '## Phương án dẫn đầu theo từng đội', '', 'Khi cả hai cấu hình vào vòng cuối đã có đủ ba lượt, bảng dùng trung bình ba lượt của mỗi cấu hình. Trước đó hiển thị lượt đơn tốt nhất đã đo. Ưu tiên số đơn giao hết kỳ, rồi tổng dự toán thấp, giờ làm ngày đầu cao, ít đơn trễ và thời gian ngắn.', '', '| Đơn / tài xế | Hệ số | Chờ (s) | Lượt | Giao | Tổng (đ) | Giờ ngày 1 | Trễ | Giây ngày 1 |', '|---|---|---|---|---|---|---|---|---|']

def combined(keys):
    return {f: statistics.mean((rows[k][f] for k in keys)) for f in ['scheduled', 'total', 'hours', 'late', 'elapsed']}
for s in ['C4', 'C7', 'Ca', 'D8', 'Dc', 'Di']:
    keys = [k for k in rows if k.startswith(s) and k.count('-') == 2]
    if not keys:
        continue
    repeat = {k: combined([k, k + '-2', k + '-3']) for k in keys if k + '-2' in rows and k + '-3' in rows}
    final = len(repeat) == 2
    choices = repeat if final else {k: rows[k] for k in keys}
    k = min(choices, key=lambda k: score(choices[k]))
    r = choices[k]
    out.append(f"| {title(k)} | {(3 if final else 1)} | {r['scheduled']:.2f} | {fmt(round(r['total']))} | {r['hours']:.2f} | {r['late']:.1f} | {r['elapsed']:.1f} |")
out += ['', '## Cách đo', '', '- Hai mẫu lấy theo thứ tự của bộ 504 đơn tại chỉ số floor(i × 504 / N), i bắt đầu từ 0. Mẫu 75 có 315 kiện, mẫu 150 có 737 kiện. Giữ nguyên ma trận đường bộ, lịch 17–23/12/2026, không phát sinh đơn mới. Một xe tương thích cho mỗi tài xế.', '- Vòng 1 thử 2× đến 5× cách 0,5× với 30/40 giây. Đội 10 và 18 người chọn hết đơn từ 4,5× nên dùng chung kết quả 5×. Vòng 2 thử thêm 10/15, 15/20, 45/60, 60/80 và 90/120 cho hai hệ số dẫn đầu mỗi đội. Vòng 3 chạy lại hai cấu hình dẫn đầu mỗi đội thêm hai lượt.', '- Hai số là thời gian không cải thiện cho khởi tạo và ALNS. Từ ngày 2 giữ trần 12 giây mỗi ngày, hai seed Hybrid như thử nghiệm 30 đơn. Dừng lập lịch khi xếp đủ, đối chiếu giao xong trước cuối ngày 7. Dữ liệu chuyển máy đã đổi nhãn hiển thị. Kết quả có thể khác khi đổi máy hoặc phiên bản solver. Chạy tối đa hai lượt đồng thời, PYTHONHASHSEED=0. Tìm kiếm có giới hạn thời gian thực nên vẫn có dao động.', '- Kiểm tra kết quả 3D đầu kỳ, bảo toàn đơn, kiện và trung chuyển, xung đột giờ xe, tài xế, tổng các khoản chi từng ngày. Trừ lương đã phân bổ rồi cộng lương toàn đội theo lịch. Chưa cộng chi phí giao đơn tồn sau kỳ. Trễ gồm cả đơn tồn đã quá hạn, không cộng điểm trễ quy đổi vào tiền.', '', '## Từng lượt đã kiểm chứng', '', '| Đơn / tài xế | Hệ số | Chờ (s) | Lượt | Ứng viên | Xếp lần đầu | Tài xế làm ngày 1 | Giờ ngày 1 | Giao ngày 1 | Giây solver ngày 1 | Giao cuối kỳ | Trễ | Km | Ngày | Lương (đ) | Tổng (đ) | đ/đơn giao |', '|' + '---|' * 17]
for k, r in sorted(rows.items()):
    pool = len(json.loads((d / ('sm' + k.split('-')[0] + '.json')).read_bytes())['orders'])
    vals = [title(k), k.split('-')[3] if k.count('-') == 3 else 1, pool] + [r[x] for x in ['placed', 'drivers', 'hours', 'first', 'elapsed', 'scheduled', 'late', 'km', 'span']] + [fmt(r['salary']), fmt(r['total']), fmt(round(r['total'] / r['scheduled']))]
    out.append('| ' + ' | '.join(map(str, vals)) + ' |')
temp = path.with_suffix('.md.tmp')
temp.write_text('\n'.join(out) + '\n', encoding='utf8')
temp.replace(path)
