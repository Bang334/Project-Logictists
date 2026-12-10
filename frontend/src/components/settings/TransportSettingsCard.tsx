import { useCallback, useEffect, useState } from 'react';
import { App, Button, Card, Checkbox, Col, Form, Input, InputNumber, Modal, Popconfirm, Row, Space, Table } from 'antd';
import { apiErrorMessage, transportSettingsApi } from '../../api/client';

type WorkPolicy = {
  id: string;
  code: string;
  revision: number;
  effectiveFrom: string;
  effectiveTo?: string | null;
  approvalReference?: string | null;
  limits: Record<string, number | boolean>;
};

const limitFields = [
  { name: 'maxContinuousDrivingSec', label: 'Lái liên tục tối đa (giây)', min: 1 },
  { name: 'shortRestDurationSec', label: 'Nghỉ giữa ca (giây)', min: 0 },
  { name: 'maxDailyDrivingSec', label: 'Lái tối đa mỗi ngày (giây)', min: 1 },
  { name: 'dailyRestDurationSec', label: 'Nghỉ ngày (giây)', min: 0 },
  { name: 'maxWeeklyDrivingSec', label: 'Lái tối đa mỗi tuần (giây)', min: 1 },
  { name: 'minInterTripRestSec', label: 'Nghỉ giữa hai chuyến (giây)', min: 0 },
  { name: 'overnightAllowanceVnd', label: 'Phụ cấp qua đêm (VNĐ)', min: 0 },
];
const required = [{ required: true, message: 'Vui lòng nhập giá trị' }];
const codeRules = [...required, { pattern: /^[A-Za-z0-9_-]{1,32}$/, message: 'Tối đa 32 ký tự chữ, số, gạch ngang hoặc gạch dưới' }];

function toForm(record: WorkPolicy | null) {
  if (!record) {
    return { revision: 1, limits: { enabled: true, restAllowanceDuringService: true } };
  }
  const limits = Object.fromEntries(Object.entries(record.limits).map(([key, value]) => [
    key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()), value,
  ]));
  return {
    ...record,
    effectiveFrom: record.effectiveFrom.slice(0, 10),
    effectiveTo: record.effectiveTo?.slice(0, 10),
    limits: { enabled: true, restAllowanceDuringService: true, ...limits },
  };
}

export function TransportSettingsCard({ canManage }: { canManage: boolean }) {
  const { message } = App.useApp();
  const [records, setRecords] = useState<WorkPolicy[]>([]);
  const [editing, setEditing] = useState<WorkPolicy | null | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    try {
      const response = await transportSettingsApi.list<WorkPolicy>('work-policies', signal);
      if (!signal?.aborted) setRecords(response.data);
    } catch (error) {
      if (!signal?.aborted) message.error(apiErrorMessage(error));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [message]);

  useEffect(() => {
    const controller = new AbortController();
    setRecords([]);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const save = async () => {
    const values = await form.validateFields().catch(() => null);
    if (!values) return;
    setSaving(true);
    try {
      if (editing) await transportSettingsApi.update('work-policies', editing.id, values);
      else await transportSettingsApi.create('work-policies', values);
      setEditing(undefined);
      message.success('Đã lưu cấu hình vận tải');
      await load();
    } catch (error) {
      message.error(apiErrorMessage(error));
    } finally {
      setSaving(false);
    }
  };
  const remove = async (id: string) => {
    try {
      await transportSettingsApi.remove('work-policies', id);
      await load();
    } catch (error) {
      message.error(apiErrorMessage(error));
    }
  };

  return <Card title="Chính sách giờ lái và nghỉ">
    <Space wrap style={{ marginBottom: 12 }}>
      {canManage && <Button type="primary" onClick={() => setEditing(null)}>Thêm cấu hình</Button>}
    </Space>
    <Table<WorkPolicy> rowKey="id" loading={loading} dataSource={records} columns={[
      { title: 'Mã và phiên bản', render: (_, row) => `${row.code} · v${row.revision}` },
      { title: 'Hiệu lực', render: (_, row) =>
        [row.effectiveFrom, row.effectiveTo].filter(Boolean).map(date => date?.slice(0, 10)).join(' → ') },
      ...(canManage ? [{ title: 'Thao tác', render: (_: unknown, row: WorkPolicy) => <Space>
        <Button size="small" onClick={() => setEditing(row)}>Sửa</Button>
        <Popconfirm title="Xóa cấu hình này?" onConfirm={() => remove(row.id)}>
          <Button size="small" danger>Xóa</Button>
        </Popconfirm>
      </Space> }] : []),
    ]} />
    {editing !== undefined && <Modal title="Chính sách giờ lái và nghỉ"
      open onCancel={() => setEditing(undefined)} onOk={() => void save()}
      okText="Lưu" cancelText="Hủy" confirmLoading={saving} width={680}
    >
      <Form form={form} layout="vertical" initialValues={toForm(editing)} preserve={false}>
        <Row gutter={12}>
          <Col span={16}><Form.Item name="code" label="Mã chính sách" rules={codeRules}><Input /></Form.Item></Col>
          <Col span={8}><Form.Item name="revision" label="Phiên bản" rules={required}><InputNumber min={1} precision={0} /></Form.Item></Col>
          <Col span={12}><Form.Item name="effectiveFrom" label="Có hiệu lực từ" rules={required}><Input type="date" /></Form.Item></Col>
          <Col span={12}><Form.Item name="effectiveTo" label="Có hiệu lực đến hết ngày"
            normalize={(value: string) => value || null}><Input type="date" /></Form.Item></Col>
        </Row>
        <Form.Item name="approvalReference" label="Tham chiếu phê duyệt"><Input maxLength={255} /></Form.Item>
        <Row gutter={12}>
          {limitFields.map(field => <Col xs={24} sm={12} key={field.name}><Form.Item
            name={['limits', field.name]} label={field.label} rules={required}
          ><InputNumber min={field.min} precision={0} style={{ width: '100%' }} /></Form.Item></Col>)}
        </Row>
        <Form.Item name={['limits', 'enabled']} valuePropName="checked"><Checkbox>Áp dụng giới hạn giờ lái</Checkbox></Form.Item>
        <Form.Item name={['limits', 'restAllowanceDuringService']} valuePropName="checked"><Checkbox>Tính thời gian phục vụ vào thời gian nghỉ nếu đủ điều kiện</Checkbox></Form.Item>
      </Form>
    </Modal>}
  </Card>;
}
