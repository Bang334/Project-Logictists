import { useCallback } from 'react';
import { Alert, App, Button, Card, Popconfirm, Space, Table, Tag } from 'antd';
import { vehiclesApi } from '../api/client';
import type { HubVehicleUseCandidate } from '../types';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

export function HubVehicleUseApprovals({ branchId }: { branchId: string }) {
  const { message } = App.useApp();
  const load = useCallback(() => vehiclesApi.getHubUseCandidates(branchId), [branchId]);
  const list = useHubResource(load);
  const mutation = useHubMutation();
  const reload = () => { mutation.clearError(); list.reload(); };

  const approve = async ({ id, locationId, warehousePresentSince }: HubVehicleUseCandidate) => {
    const presence = { locationId, warehousePresentSince };
    const result = await mutation.run('hub-vehicle-use', { id, ...presence }, key => vehiclesApi.approveHubUse(id, presence, key));
    if (result.ok) {
      list.reload();
      void message.success('Đã duyệt sử dụng xe cho một chuyến từ kho đang đỗ.');
    }
  };

  return <Card title="Duyệt xe đang đỗ ở chi nhánh khác" size="small" style={{ marginBottom: 20 }}
    extra={<Button onClick={reload} disabled={mutation.saving}>Tải lại</Button>}>
    <Space direction="vertical" style={{ width: '100%' }}>
      {(list.error || mutation.error) && <Alert type="error" showIcon message={list.error || mutation.error} />}
      <Table<HubVehicleUseCandidate> rowKey="id" loading={list.loading} dataSource={list.data ?? []} size="small"
        pagination={{ pageSize: 5, hideOnSinglePage: true }} scroll={{ x: 650 }}
        locale={{ emptyText: 'Chưa có xe rảnh đang đỗ ở chi nhánh khác.' }} columns={[
          { title: 'Biển số', dataIndex: 'plateNumber' },
          { title: 'Kho đang đỗ', dataIndex: 'locationName' },
          { title: 'Có mặt từ', render: (_, row) => new Date(row.warehousePresentSince).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) },
          { title: 'Quyền sử dụng', render: (_, row) => row.tripNumber ? <Tag>Đã gán chuyến {row.tripNumber}</Tag>
            : row.approvedAt ? <Tag color="green">Đã duyệt một chuyến</Tag>
              : <Popconfirm title={`Duyệt xe ${row.plateNumber} chạy một chuyến từ ${row.locationName}?`}
                okText="Duyệt" cancelText="Quay lại" onConfirm={() => approve(row)} disabled={mutation.saving}>
                <Button disabled={mutation.saving}>Duyệt một chuyến</Button>
              </Popconfirm> },
        ]} />
    </Space>
  </Card>;
}
