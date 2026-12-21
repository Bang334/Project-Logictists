import { useCallback, useState } from 'react';
import { Alert, App, Button, Card, DatePicker, Form, Input, Modal, Popconfirm, Select, Space, Table } from 'antd';
import type { Dayjs } from 'dayjs';
import { driversApi, type ManualShiftRequest } from '../api/client';
import { useHubMutation, useHubResource } from '../utils/useHubResource';
import AssignedWarehouseSelect from './AssignedWarehouseSelect';
import { pickerUtc } from './FleetSchedulePanel';
import { HubVehicleUseApprovals } from './HubVehicleUseApprovals';

type ShiftWindow = { warehouseId: string; startsAt: string; endsAt: string };
type ShiftFields = { warehouseId: string; range: [Dayjs, Dayjs]; driverId: string; reason: string };
const time = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short' });

export default function FleetDispatchApprovals({ branchId, canRequest }: { branchId: string; canRequest: boolean }) {
  const { message } = App.useApp();
  const [form] = Form.useForm<ShiftFields>();
  const [showRequest, setShowRequest] = useState(false);
  const [window, setWindow] = useState<ShiftWindow>();
  const warehouseId = Form.useWatch('warehouseId', form);
  const range = Form.useWatch('range', form);
  const loadRequests = useCallback(async () => (await driversApi.manualShiftRequests(branchId)).data, [branchId]);
  const requests = useHubResource(loadRequests);
  const loadDrivers = useCallback(async () => window
    ? { window, drivers: (await driversApi.manualPlanning(branchId, window.warehouseId, window.startsAt, window.endsAt)).data }
    : undefined, [branchId, window]);
  const candidates = useHubResource(loadDrivers);
  const eligible = candidates.data?.window === window
    ? candidates.data?.drivers.filter(driver => driver.eligibility === 'NEEDS_SHIFT') ?? [] : [];
  const mutation = useHubMutation();
  const close = () => {
    form.resetFields();
    setWindow(undefined);
    setShowRequest(false);
    mutation.clearError();
  };
  const findDrivers = () => {
    if (!warehouseId || !range?.[0] || !range[1] || !range[1].isAfter(range[0])) return;
    form.setFieldValue('driverId', undefined);
    setWindow({ warehouseId, startsAt: pickerUtc(range[0]), endsAt: pickerUtc(range[1]) });
  };
  const submit = async ({ driverId, reason }: ShiftFields) => {
    if (!window || !eligible.some(driver => driver.id === driverId)) return;
    const data = { ...window, branchId, driverId, reason: reason.trim() };
    const result = await mutation.run('request-manual-shift', data, key => driversApi.requestManualShift(data, key));
    if (result.ok) {
      close();
      requests.reload();
      void message.success('Đã gửi yêu cầu bổ sung ca');
    } else if (result.status === 409) {
      candidates.reload();
      requests.reload();
    }
  };
  const decide = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    const result = await mutation.run('decide-manual-shift', { id, branchId, decision },
      key => driversApi.decideManualShift(id, branchId, decision, key));
    if (result.ok || result.status === 409) requests.reload();
    if (result.ok) void message.success(decision === 'APPROVED' ? 'Đã duyệt ca bổ sung' : 'Đã từ chối yêu cầu ca');
  };
  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    <Card size="small" title="Yêu cầu bổ sung ca" extra={<Space wrap>
      {canRequest && <Button type="primary" disabled={mutation.saving} onClick={() => { mutation.clearError(); setShowRequest(true); }}>Yêu cầu bổ sung ca</Button>}
      <Button onClick={() => { mutation.clearError(); requests.reload(); }} loading={requests.loading}>Tải lại</Button>
    </Space>}>
      {(requests.error || (!showRequest && mutation.error)) && <Alert type="error" showIcon message={requests.error || mutation.error} />}
      <Table<ManualShiftRequest> rowKey="id" size="small" loading={requests.loading} dataSource={requests.data ?? []}
        pagination={{ pageSize: 10, hideOnSinglePage: true }} scroll={{ x: 700 }}
        locale={{ emptyText: requests.error ? 'Chưa tải được yêu cầu ca' : 'Chưa có yêu cầu chờ duyệt' }} columns={[
          { title: 'Tài xế và kho', render: (_, row) => <>{row.driver.fullName} · {row.warehouse.name}</> },
          { title: 'Khung giờ', render: (_, row) => `${time.format(new Date(row.startsAt))} – ${time.format(new Date(row.endsAt))}` },
          { title: 'Lý do', dataIndex: 'reason' },
          { title: 'Thao tác', render: (_, row) => <Space wrap>
            <Popconfirm title="Tài xế có thể nhận việc tại kho đúng giờ?" okText="Duyệt ca" cancelText="Quay lại"
              disabled={mutation.saving} onConfirm={() => decide(row.id, 'APPROVED')}><Button disabled={mutation.saving}>Duyệt ca</Button></Popconfirm>
            <Popconfirm title="Từ chối yêu cầu bổ sung ca này?" okText="Từ chối" cancelText="Quay lại"
              disabled={mutation.saving} onConfirm={() => decide(row.id, 'REJECTED')}><Button danger disabled={mutation.saving}>Từ chối</Button></Popconfirm>
          </Space> },
        ]} />
    </Card>
    <HubVehicleUseApprovals branchId={branchId} />
    <Modal title="Yêu cầu bổ sung ca tài xế" open={showRequest} footer={null}
      onCancel={() => { if (!mutation.saving) close(); }}>
      {mutation.error && <Alert type="error" showIcon message={mutation.error} />}
      <Form form={form} layout="vertical" disabled={mutation.saving} onFinish={submit} onValuesChange={values => {
        if ('warehouseId' in values || 'range' in values) { setWindow(undefined); form.setFieldValue('driverId', undefined); }
      }}>
        <Form.Item name="warehouseId" label="Kho nhận việc" rules={[{ required: true }]}>
          <AssignedWarehouseSelect branchId={branchId} label="Kho nhận việc" />
        </Form.Item>
        <Form.Item name="range" label="Khung giờ tại kho (giờ Việt Nam)" rules={[{ required: true }]}>
          <DatePicker.RangePicker showTime format="DD/MM/YYYY HH:mm" />
        </Form.Item>
        <Button onClick={findDrivers} loading={candidates.loading}
          disabled={!warehouseId || !range?.[0] || !range[1] || !range[1].isAfter(range[0])}>Tìm tài xế cần bổ sung ca</Button>
        {candidates.error && <Alert type="error" showIcon message={candidates.error} action={<Button onClick={candidates.reload}>Thử lại</Button>} />}
        {window && <Form.Item name="driverId" label="Tài xế cần bổ sung ca" rules={[{ required: true }]} style={{ marginTop: 16 }}>
          <Select showSearch optionFilterProp="label" loading={candidates.loading} disabled={!eligible.length}
            placeholder={candidates.loading ? 'Đang kiểm tra lịch' : eligible.length ? 'Chọn tài xế' : 'Chưa có tài xế phù hợp'}
            options={eligible.map(driver => ({ value: driver.id, label: driver.fullName }))} />
        </Form.Item>}
        <Form.Item name="reason" label="Lý do bổ sung ca" rules={[{ required: true, whitespace: true, max: 1000 }]} style={{ marginTop: 16 }}>
          <Input.TextArea maxLength={1000} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={mutation.saving} disabled={!eligible.length || candidates.loading}>Gửi yêu cầu duyệt ca</Button>
      </Form>
    </Modal>
  </Space>;
}
