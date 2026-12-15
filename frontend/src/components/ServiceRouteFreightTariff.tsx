import { Alert, Button, Form, Input, InputNumber, Modal, Typography } from 'antd';
import { useEffect, useState } from 'react';
import { hubApi } from '../api/hub';
import type { FreightTariffInput, ServiceRoute } from '../types/hub';
import { useHubMutation } from '../utils/useHubResource';

export default function ServiceRouteFreightTariff({ route, close, saved }: { route?: ServiceRoute; close: () => void; saved: () => void }) {
  const [form] = Form.useForm<FreightTariffInput>();
  const mutation = useHubMutation();
  const [updated, setUpdated] = useState<ServiceRoute>();
  useEffect(() => {
    form.resetFields();
    if (route?.freightTariff) form.setFieldsValue(route.freightTariff);
  }, [route, form]);
  const tariff = updated?.id === route?.id ? updated?.freightTariff : route?.freightTariff;
  const version = updated?.id === route?.id ? updated?.updatedAt : route?.updatedAt;
  return <Modal title="Biểu cước theo dự toán chuyến" open={!!route} footer={null} destroyOnHidden onCancel={() => {
    if (!mutation.saving) { mutation.clearError(); setUpdated(undefined); close(); }
  }}>
    <Typography.Paragraph>Chọn chuyến bộ tối ưu đã lập và đã duyệt, có cùng kho lấy và kho giao với tuyến này.</Typography.Paragraph>
    {tariff && <Typography.Paragraph>
      Chi phí vận hành mẫu {tariff.operatingCostVnd.toLocaleString('vi-VN')} ₫ · Đơn giá {Math.ceil(tariff.operatingCostVnd / tariff.referenceLoadKg).toLocaleString('vi-VN')} ₫/kg
    </Typography.Paragraph>}
    {mutation.error && <Alert type="error" showIcon message={mutation.error} />}
    <Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async values => {
      if (!route || !version) return;
      const body = { ...values, referenceTripNumber: values.referenceTripNumber.trim(), expectedUpdatedAt: version };
      const result = await mutation.run('route-freight-tariff', { id: route.id, ...body }, key => hubApi.setFreightTariff(route.id, body, key));
      if (result.ok) { setUpdated(result.value); saved(); }
    }}>
      <Form.Item name="referenceTripNumber" label="Mã chuyến tham chiếu" rules={[{ required: true, whitespace: true, max: 100 }]}>
        <Input />
      </Form.Item>
      <Form.Item name="referenceLoadKg" label="Khối lượng tính cước tham chiếu (kg)" rules={[{ required: true, type: 'integer', min: 1, max: 100000 }]}>
        <InputNumber min={1} max={100000} precision={0} style={{ width: '100%' }} />
      </Form.Item>
      <Form.Item name="minimumVnd" label="Cước tối thiểu mỗi đơn (VND)" rules={[{ required: true, type: 'integer', min: 0, max: 999999999 }]}>
        <InputNumber min={0} max={999999999} precision={0} style={{ width: '100%' }} />
      </Form.Item>
      <Form.Item name="volumetricKgPerM3" label="Hệ số quy đổi (kg/m³)" rules={[{ required: true, type: 'integer', min: 1, max: 5000 }]}>
        <InputNumber min={1} max={5000} precision={0} style={{ width: '100%' }} />
      </Form.Item>
      <Button type="primary" htmlType="submit" loading={mutation.saving} disabled={!version}>Lưu biểu cước</Button>
    </Form>
  </Modal>;
}
