import { useEffect } from 'react';
import { Alert, Button, Form, Input, Modal, Switch } from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { hubApi } from '../api/hub';
import { ServiceRoute } from '../types/hub';
import { useHubMutation } from '../utils/useHubResource';

dayjs.extend(utc); dayjs.extend(timezone);
interface Values { active: boolean; effectiveFrom?: string; effectiveTo?: string; reason: string }
export default function ServiceRouteEffectivity({ route, close, saved }: { route?: ServiceRoute; close: () => void; saved: () => void }) {
  const [form] = Form.useForm<Values>(), mutation = useHubMutation();
  useEffect(() => { form.resetFields(); if (route) form.setFieldsValue({ active: route.active, effectiveTo: route.effectiveTo ? dayjs(route.effectiveTo).tz('Asia/Ho_Chi_Minh').format('YYYY-MM-DDTHH:mm:ss') : '' }); }, [route, form]);
  return <Modal title="Đổi hiệu lực tuyến phục vụ" open={!!route} footer={null} onCancel={() => { if (!mutation.saving) close(); }} destroyOnHidden>
    <Alert type="info" message="Tuyến có chuyến chưa kết thúc sẽ bị chặn thay đổi. Lịch sử giao nhận được giữ nguyên." />
    {mutation.error && <Alert type="error" showIcon message={mutation.error} />}
    <Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async values => {
      if (!route?.updatedAt) return;
      const body = { expectedUpdatedAt: route.updatedAt, active: values.active, reason: values.reason,
        ...(values.effectiveFrom ? { effectiveFrom: dayjs.tz(values.effectiveFrom, 'Asia/Ho_Chi_Minh').toISOString() } : {}),
        effectiveTo: values.effectiveTo ? dayjs.tz(values.effectiveTo, 'Asia/Ho_Chi_Minh').toISOString() : null };
      const result = await mutation.run('route-effectivity', { id: route.id, ...body }, key => hubApi.updateRoute(route.id, body, key));
      if (result.ok) { saved(); close(); }
    }}>
      <Form.Item name="active" label="Cho phép sử dụng" valuePropName="checked"><Switch /></Form.Item>
      <Form.Item name="effectiveFrom" label="Đổi bắt đầu (giờ Việt Nam, chỉ tuyến chưa hiệu lực)"><Input type="datetime-local" step={1} disabled={!!route && Date.parse(route.effectiveFrom) <= Date.now()} /></Form.Item>
      <Form.Item name="effectiveTo" label="Đến trước (giờ Việt Nam); để trống để bỏ mốc kết thúc"><Input type="datetime-local" step={1} /></Form.Item>
      <Form.Item name="reason" label="Lý do thay đổi" rules={[{ required: true, whitespace: true, message: 'Nhập lý do thay đổi' }]}><Input.TextArea maxLength={2000} /></Form.Item>
      <Button aria-label="Lưu hiệu lực tuyến" htmlType="submit" type="primary" loading={mutation.saving} disabled={!route?.updatedAt || mutation.saving}>Lưu hiệu lực tuyến</Button>
    </Form>
  </Modal>;
}
