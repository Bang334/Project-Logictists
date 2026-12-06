import { useCallback } from 'react';
import { Alert, Button, Modal, Space, Table, Typography } from 'antd';
import { hubApi } from '../api/hub';
import { HubOrder } from '../types/hub';
import { useHubResource } from '../utils/useHubResource';

const states: Record<string, string> = { DRAFT: 'Chưa nhận', READY: 'Chờ lập chuyến', ALLOCATED: 'Đã phân chuyến',
  LOADED: 'Trên xe', DELIVERED: 'Đã giao đích cuối', DAMAGED: 'Hư hỏng', CANCELLED: 'Đã hủy', RETURN_HELD: 'Đang giữ tại kho để đối soát' };

export default function HubRelayTracking({ order, onClose }: { order: HubOrder; onClose: () => void }) {
  const load = useCallback(() => hubApi.relayTracking(order.id), [order.id]);
  const resource = useHubResource(load);
  return <Modal open title={`Hành trình trung chuyển · ${order.orderNumber}`} width={760} onCancel={onClose} footer={null}>
    <Space wrap>{resource.data?.trips.map(trip => <Typography.Text key={trip.id}>
      {trip.leg === 'INBOUND' ? 'Chặng đến kho' : 'Chặng đi tiếp'} · {trip.number}
    </Typography.Text>)}<Button onClick={resource.reload}>Tải lại</Button></Space>
    {resource.error && <Alert showIcon type="error" message={resource.error} />}
    {resource.data?.trips.length === 0 && <Typography.Paragraph>Chưa lập chuyến trung chuyển.</Typography.Paragraph>}
    <Table rowKey="id" loading={resource.loading} dataSource={resource.data?.packages ?? []}
      pagination={{ pageSize: 15 }} columns={[
        { title: 'Mã kiện', dataIndex: 'packageCode' },
        { title: 'Trạng thái', render: (_, row) => row.needsCheck ? 'Cần đối soát' : states[row.status] ?? row.status },
        { title: 'Nơi ghi nhận gần nhất', render: (_, row) => row.location ?? row.trip ?? 'Chưa ghi nhận' },
      ]} />
  </Modal>;
}
