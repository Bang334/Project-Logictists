import { useCallback, useState } from 'react';
import { ReloadOutlined } from '@ant-design/icons';
import { Alert, App, Button, Popconfirm, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { tripCostsApi, type TripActualCostSummary } from '../api/tripCosts';
import { formatCurrencyAmount } from '../utils/format';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

const tripStatuses: Record<string, string> = {
  DISPATCHED: 'Đã phát hành', IN_PROGRESS: 'Đang chạy', COMPLETED: 'Đã kết thúc',
};
const localTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
});

export default function TripActualCostsPage() {
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const load = useCallback(() => tripCostsApi.actualCosts(page), [page]);
  const costs = useHubResource(load);
  const command = useHubMutation();

  async function confirm(row: TripActualCostSummary) {
    if (!row.confirmationToken) return;
    const token = row.confirmationToken;
    const result = await command.run('confirm-trip-actual-costs', { tripId: row.id, token },
      () => tripCostsApi.confirmActualCosts(row.id, token));
    if (result.ok) {
      costs.reload();
      void message.success('Đã xác nhận chi phí thực tế');
    } else if (result.status === 409) {
      costs.reload();
    }
  }

  return <main id="main-content" className="tms-page">
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Space wrap>
        <Typography.Title level={2} style={{ margin: 0 }}>Chi phí thực tế</Typography.Title>
        <Button icon={<ReloadOutlined />} onClick={() => { command.clearError(); costs.reload(); }} loading={costs.loading}>Tải lại</Button>
      </Space>
      <Typography.Text type="secondary">Chi phí đã ghi nhận gồm các khoản đã xác nhận và đang chờ xác nhận. Chênh lệch được tính bằng VND.</Typography.Text>
      {(costs.error || command.error) && <Alert showIcon type="error" message={costs.error || command.error} />}
      <Table<TripActualCostSummary> rowKey="id" loading={costs.loading} dataSource={costs.error ? [] : costs.data?.items ?? []}
        locale={{ emptyText: costs.loading || costs.error ? null : 'Chưa có chuyến đã phát hành trong chi nhánh' }}
        pagination={{ current: page, pageSize: 25, total: costs.data?.total, showSizeChanger: false, onChange: setPage }}
        scroll={{ x: 1150 }} columns={[
          { title: 'Chuyến / tài xế', width: 235, render: (_, row) => <div style={{ overflowWrap: 'anywhere' }}>
            <Typography.Text strong>{row.tripNumber}</Typography.Text><br />
            <Typography.Text type="secondary">{row.driverName || 'Chưa ghi nhận tài xế'}</Typography.Text>
          </div> },
          { title: 'Trạng thái chuyến', width: 158, render: (_, row) => <>
            <Tag color={row.status === 'COMPLETED' ? 'green' : 'blue'}>{tripStatuses[row.status] ?? row.status}</Tag>
            {row.actualEndTime && <div>{localTime.format(new Date(row.actualEndTime))}</div>}
          </> },
          { title: 'Dự toán đã duyệt', width: 145, render: (_, row) => formatCurrencyAmount(row.estimateVnd) },
          { title: 'Chi phí đã ghi nhận', width: 185, render: (_, row) => row.actual.length ? row.actual.map(sum =>
            <div key={sum.currency}>{formatCurrencyAmount(sum.reported, sum.currency)}</div>) : 'Chưa ghi nhận' },
          { title: 'Đã xác nhận', width: 150, render: (_, row) => {
            const approved = row.actual.filter(sum => sum.approved !== null);
            return approved.length ? approved.map(sum => <div key={sum.currency}>{formatCurrencyAmount(sum.approved, sum.currency)}</div>) : '—';
          } },
          { title: 'Chênh lệch (VND)', width: 150, render: (_, row) => row.differenceVnd === null ? '—' : formatCurrencyAmount(row.differenceVnd) },
          { title: 'Thao tác', width: 210, render: (_, row) => {
            if (row.status !== 'COMPLETED') return '—';
            if (row.confirmationToken) return <Popconfirm title={`Xác nhận ${row.pendingCount} khoản chi đang chờ?`}
              description={row.tripNumber} okText="Xác nhận" cancelText="Quay lại" onConfirm={() => confirm(row)} disabled={command.saving}>
              <Button type="primary" disabled={command.saving}>Xác nhận chi phí thực tế</Button>
            </Popconfirm>;
            if (row.actual.some(sum => sum.approved !== null)) return <Tag color="green">Đã xác nhận</Tag>;
            return <Tooltip title="Chưa có khoản chi chờ xác nhận"><span tabIndex={0}><Button disabled>Xác nhận chi phí thực tế</Button></span></Tooltip>;
          } },
        ]} />
    </Space>
  </main>;
}
