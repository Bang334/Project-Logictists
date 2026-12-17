import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Select, Space, Table, Tag, Tooltip, Typography, type TableColumnsType } from 'antd';
import { getDriverPayrollStatistics, type DriverPayrollRow } from '../api/driverPayroll';
import { getRealtimeSocket } from '../api/realtime';
import { useAuth } from '../context/AuthContext';
import { isCompanyAdmin } from '../utils/navigationAccess';
import { useHubResource } from '../utils/useHubResource';

const formatVnd = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
const currentMonth = () => new Intl.DateTimeFormat('sv-SE', { month: '2-digit', year: 'numeric', timeZone: 'Asia/Ho_Chi_Minh' }).format(new Date());
const reviewLabels: Record<string, string> = {
  BASE_RATE_NOT_CONFIGURED: 'Thiếu lương cứng', PARTIAL_MONTH_BASE_REVIEW: 'Cần đối soát lương tháng làm chưa đủ kỳ',
  ASSIGNMENT_COMPLETION_REVIEW: 'Thiếu bằng chứng tài xế hoàn thành chuyến', ACTUAL_DISTANCE_MISSING: 'Thiếu km thực tế',
  ACTUAL_TRIP_WINDOW_MISSING: 'Thiếu mốc giờ thực tế', OVERLAPPING_TRIP_WINDOWS: 'Thời gian chạy chuyến bị trùng',
  NIGHT_HOURLY_RATE_MISSING: 'Thiếu mức lương giờ để tính phụ cấp đêm',
};

export default function DriverPayrollPage() {
  const { user, branchId: activeBranchId } = useAuth();
  const company = isCompanyAdmin(user);
  const [month, setMonth] = useState(currentMonth);
  const [branchId, setBranchId] = useState<string>();
  const [search, setSearch] = useState('');
  const [review, setReview] = useState<'READY' | 'REVIEW'>();
  const [page, setPage] = useState(1);
  const [revision, setRevision] = useState(0);
  const pageSize = 25;
  const load = useCallback(() => getDriverPayrollStatistics({ month, branchId: company ? branchId : undefined,
    search: search || undefined, review, page, pageSize }), [month, company, branchId, search, review, page]);
  const { data, error, loading, reload } = useHubResource(load, revision, 45_000);

  useEffect(() => {
    const socket = getRealtimeSocket();
    if (!socket) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => { if (active) { clearTimeout(timer); timer = setTimeout(() => setRevision(value => value + 1), 200); } };
    const join = () => { socket.timeout(5000).emit('join:driver-payroll', company ? null : activeBranchId ?? null, update); };
    socket.on('connect', join);
    socket.on('driver-payroll:updated', update);
    socket.on('scope:revoked', update);
    if (socket.connected) join();
    return () => {
      active = false;
      clearTimeout(timer);
      socket.off('connect', join);
      socket.off('driver-payroll:updated', update);
      socket.off('scope:revoked', update);
      if (socket.connected) socket.emit('leave:driver-payroll');
    };
  }, [activeBranchId, company]);

  const columns: TableColumnsType<DriverPayrollRow> = [
    { title: 'Tài xế', render: (_, row) => <><Typography.Text strong>{row.fullName}</Typography.Text><br />{row.code}</> },
    ...(company ? [{ title: 'Chi nhánh', dataIndex: 'branchName' }] : []),
    { title: 'Chuyến', dataIndex: 'tripCount', align: 'right' },
    { title: 'Lương cứng', align: 'right', render: (_, row) => formatVnd.format(Number(row.amounts.base)) },
    { title: 'Tiền chuyến và km', align: 'right', render: (_, row) => formatVnd.format(Number(row.amounts.trip)) },
    { title: 'Tiền ăn', align: 'right', render: (_, row) => <>{formatVnd.format(Number(row.amounts.meals))}<br />{row.mealCount} suất</> },
    { title: 'Phụ cấp giờ', align: 'right', render: (_, row) => formatVnd.format(Number(row.amounts.overtime)) },
    { title: 'Tổng tạm tính', align: 'right', render: (_, row) => <Typography.Text strong>{formatVnd.format(Number(row.amounts.gross))}</Typography.Text> },
    { title: 'Đối soát', render: (_, row) => row.reviewIssues.length ? <Tooltip title={row.reviewIssues.map(code => reviewLabels[code] ?? code).join(' · ')}>
      <Tag color="orange" tabIndex={0}>Chờ đối soát</Tag></Tooltip> : <Tag color="green">Đủ dữ liệu</Tag> },
  ];

  return <main id="main-content" className="tms-page">
    <Typography.Title level={2}>Bảng lương tài xế</Typography.Title>
    <Card>
      <Space wrap style={{ marginBottom: 16 }}>
        <Input type="month" aria-label="Kỳ lương" data-testid="driver-payroll-month" value={month} max={currentMonth()} onChange={event => {
          if (/^20\d{2}-(0[1-9]|1[0-2])$/.test(event.target.value) && event.target.value <= currentMonth()) { setMonth(event.target.value); setPage(1); }
        }} />
        {company && <Select aria-label="Chi nhánh" placeholder="Tất cả chi nhánh" allowClear showSearch optionFilterProp="label"
          style={{ width: 245 }} value={branchId} onChange={value => { setBranchId(value); setPage(1); }}
          options={(data?.branches ?? []).map(branch => ({ value: branch.id, label: `${branch.code} · ${branch.name}` }))} />}
        <Input.Search aria-label="Tìm tài xế" placeholder="Tên hoặc mã tài xế" maxLength={100} allowClear
          onSearch={value => { setSearch(value.trim()); setPage(1); }} />
        <Select aria-label="Trạng thái đối soát" placeholder="Tất cả trạng thái đối soát" allowClear style={{ width: 225 }}
          value={review} onChange={value => { setReview(value); setPage(1); }}
          options={[{ value: 'REVIEW', label: 'Chờ đối soát' }, { value: 'READY', label: 'Đủ dữ liệu' }]} />
        <Button onClick={reload} disabled={loading}>Tải lại</Button>
      </Space>
      {error && <Alert type="error" showIcon message={error} action={<Button onClick={reload}>Thử lại</Button>} />}
      {!error && data && <Space wrap style={{ marginBottom: 12 }}>
        {data.branchName && <Typography.Text>{data.branchName}</Typography.Text>}
        <Typography.Text>{data.total} tài xế</Typography.Text>
        <Typography.Text>{data.reviewTotal} chờ đối soát</Typography.Text>
        <Typography.Text strong>Tổng tạm tính {formatVnd.format(Number(data.grossTotal))}</Typography.Text>
        {data.excludedCount > 0 && <Tag color="orange">{data.excludedCount} hồ sơ cần liên kết nhân viên</Tag>}
      </Space>}
      <Table<DriverPayrollRow> rowKey="id" scroll={{ x: 1050 }} dataSource={error ? [] : data?.items} columns={columns}
        loading={loading} locale={{ emptyText: error || loading ? null : 'Không có tài xế phù hợp với bộ lọc.' }}
        pagination={{ current: page, pageSize, total: error ? 0 : data?.total ?? 0, showSizeChanger: false, onChange: setPage }} />
    </Card>
  </main>;
}
