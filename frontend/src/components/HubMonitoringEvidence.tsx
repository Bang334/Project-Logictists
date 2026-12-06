import { useEffect, useState } from 'react';
import { Alert, Button, Collapse, Empty, Pagination, Table, Typography } from 'antd';
import { apiErrorMessage } from '../api/client';
import { monitoringApi, MonitoringDetail, MonitoringPackageEvents, MonitoringPod } from '../api/monitoring';
import HubIncidentsPanel from './HubIncidentsPanel';

const localTime = (value: string | null) => value ? new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) : 'Chưa xác nhận nhận hàng';
const labels: Record<string, string> = { DRAFT: 'Nháp', CONFIRMED: 'Đã xác nhận', CANCELLED: 'Đã hủy', PENDING: 'Chờ kiểm đếm', RECEIVED: 'Thực nhận', MISSING: 'Thiếu', REJECTED: 'Từ chối nhận', GOOD: 'Nguyên vẹn', DAMAGED: 'Hư hỏng', HANDED_OVER: 'Đã xuất lên xe', WAREHOUSE_RECEIVED: 'Kho đã nhận', WAREHOUSE_DISCREPANCY: 'Chênh lệch giao nhận', RETURNED_TO_WAREHOUSE: 'Kho đã nhận giữ', RETURNED: 'Đã bàn giao lại cho kho' };
const label = (value: string) => labels[value] ?? value;

export default function HubMonitoringEvidence({ detail, reload, openPod }: { detail: MonitoringDetail; reload: () => void; openPod: (pod: MonitoringPod) => void }) {
  const [receiptKeys, setReceiptKeys] = useState<string[]>([]);
  const [page, setPage] = useState(1), [data, setData] = useState<MonitoringPackageEvents>(), [error, setError] = useState<string>(), [busy, setBusy] = useState(false);
  useEffect(() => {
    let disposed = false;
    setBusy(true); setError(undefined);
    void monitoringApi.packageEvents(detail.id, page).then(result => {
      if (disposed) return;
      if (result.version !== detail.version) { setData(undefined); setError('Chuyến đã thay đổi. Tải lại để đối chiếu cùng phiên bản.'); return; }
      setData(result);
    }).catch(e => { if (!disposed) { setData(undefined); setError(apiErrorMessage(e)); } }).finally(() => { if (!disposed) setBusy(false); });
    return () => { disposed = true; };
  }, [detail.id, detail.version, page]);
  return <section aria-label="Bằng chứng giao nhận liên kho">
    <HubIncidentsPanel key={detail.id} detail={detail} openReceipt={id => {
      setReceiptKeys([id]);
      requestAnimationFrame(() => document.getElementById('hub-receipt-' + id)?.scrollIntoView({ block: 'center' }));
    }} />
    <Typography.Title level={3}>Phiếu nhận tại kho đích</Typography.Title>
    {!detail.warehouseReceipts?.length ? <Empty description="Chưa có phiếu nhận từ chuyến" /> : <Collapse activeKey={receiptKeys} onChange={setReceiptKeys} items={detail.warehouseReceipts.map(receipt => ({
      key: receipt.id, label: <span id={'hub-receipt-' + receipt.id}>{receipt.receiptNumber} — {label(receipt.status)} — {localTime(receipt.receivedAt)}</span>,
      children: <><Table rowKey="id" pagination={{ pageSize: 20 }} dataSource={receipt.items} scroll={{ x: 600 }} columns={[
        { title: 'Kiện', dataIndex: 'packageId' }, { title: 'Kiểm đếm', dataIndex: 'result', render: label },
        { title: 'Tình trạng', dataIndex: 'condition', render: value => value ? label(value) : 'Chưa ghi nhận' }, { title: 'Lý do chênh lệch', dataIndex: 'discrepancyReason' },
      ]} />{receipt.podFiles?.map(file => <Button key={file.id} disabled={receipt.status !== 'CONFIRMED' || file.uploadStatus !== 'UPLOADED' || !!file.discardedAt} onClick={() => openPod(file)}>POD phiếu nhận: {file.uploadStatus}</Button>)}</>,
    }))} />}
    <Typography.Title level={3}>Lịch sử kiện trên chuyến</Typography.Title>
    {error && <Alert type="error" showIcon message={error} action={<Button onClick={reload}>Tải lại</Button>} />}
    <Table rowKey="id" loading={busy} dataSource={data?.items ?? []} pagination={false} scroll={{ x: 650 }} columns={[
      { title: 'Kiện', dataIndex: 'packageId' }, { title: 'Sự kiện', dataIndex: 'eventType', render: label },
      { title: 'Thời điểm', dataIndex: 'occurredAt', render: localTime }, { title: 'Kho', dataIndex: 'locationId' },
    ]} />
    <Pagination current={page} pageSize={20} total={data?.total ?? 0} showSizeChanger={false} onChange={setPage} />
  </section>;
}
