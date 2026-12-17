import { useCallback, useState } from 'react';
import { Alert, Button, Modal, Space, Table, Tag } from 'antd';
import { ProofButton } from './TripFieldReports';
import { monitoringApi, type MonitoringIncident } from '../api/monitoring';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

const localTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short',
});

export default function TripDriverIncidents({ tripId, tripNumber, close, onConfirmed }: {
  tripId: string; tripNumber: string; close: () => void; onConfirmed: () => void;
}) {
  const [page, setPage] = useState(1);
  const load = useCallback(() => monitoringApi.incidents(tripId, page, undefined, 'DRIVER'), [tripId, page]);
  const reports = useHubResource(load);
  const mutation = useHubMutation();

  const confirm = async (incident: MonitoringIncident) => {
    const body = { action: 'take' as const, version: incident.version, note: 'Điều phối viên xác nhận đã tiếp nhận báo cáo của tài xế.' };
    const result = await mutation.run('confirm-driver-incident', { tripId, id: incident.id, ...body },
      key => monitoringApi.changeIncident(tripId, incident.id, body, key));
    if (result.ok || result.status === 409) {
      reports.reload();
      onConfirmed();
    }
  };

  return <Modal open title={`Sự cố tài xế báo · ${tripNumber}`} onCancel={close} closable={!mutation.saving}
    maskClosable={!mutation.saving} keyboard={!mutation.saving} width={840} footer={null}>
    <Space direction="vertical" style={{ width: '100%' }}>
      {(reports.error || mutation.error) && <Alert showIcon type="error" message={reports.error || mutation.error} />}
      <Button onClick={reports.reload} loading={reports.loading}>Tải lại</Button>
      <Table<MonitoringIncident> rowKey="id" size="small" loading={reports.loading} dataSource={reports.data?.items ?? []}
        pagination={{ current: page, pageSize: 20, total: reports.data?.total, showSizeChanger: false, onChange: setPage }}
        locale={{ emptyText: reports.error ? null : 'Chưa có báo cáo từ tài xế' }} scroll={{ x: 620 }}
        columns={[
          { title: 'Đơn / kiện', render: (_, row) => <>{row.package.order?.orderNumber}<br />{row.package.packageCode}</> },
          { title: 'Nội dung báo cáo', render: (_, row) => <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {row.events[0]?.note || '—'}<br />
            {row.events[0]?.occurredAt && localTime.format(new Date(row.events[0].occurredAt))}
            <div><ProofButton tripId={tripId} proof={row.events[0]?.driverProof}/></div>
          </div> },
          { title: 'Điểm dừng', render: (_, row) => row.stop.address },
          { title: 'Tiếp nhận', render: (_, row) => row.status === 'OPEN'
            ? <Button type="primary" disabled={mutation.saving || reports.loading} onClick={() => void confirm(row)}>Xác nhận</Button>
            : <Tag color="green">Đã tiếp nhận</Tag> },
        ]} />
    </Space>
  </Modal>;
}
