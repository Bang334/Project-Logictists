import { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Descriptions, Form, InputNumber, Row, Space, Spin, Typography } from 'antd';
import { driverPayApi } from '../../api/client';
import type { DriverPayPolicy, DriverPayPreview, DriverPayRates } from '../../types/settings';
import { formatCurrencyAmount } from '../../utils/format';
import { useHubMutation, useHubResource } from '../../utils/useHubResource';

const maxInt = 2_147_483_647;
const rateFields: ReadonlyArray<{ name: keyof DriverPayRates; label: string; min: number }> = [
  { name: 'fixedSalaryMonthly', label: 'Lương cứng (đ/tháng)', min: 0 },
  { name: 'tripBasePay', label: 'Thù lao mở chuyến (đ/chuyến)', min: 0 },
  { name: 'perKmPay', label: 'Thù lao theo quãng đường (đ/km)', min: 0 },
  { name: 'lateShiftPayPerHour', label: 'Hỗ trợ ca muộn 20h–22h (đ/giờ)', min: 0 },
  { name: 'nightPayPercent', label: 'Mức trả thêm khi làm đêm 22h–06h (%)', min: 30 },
  { name: 'mealAllowance', label: 'Hỗ trợ ăn (đ/suất)', min: 0 },
];

type PreviewForm = {
  tripCount: number;
  distanceKm: number;
  lateShiftMinutes: number;
  nightMinutes: number;
  regularHourlyPayVnd: number;
  mealCount: number;
};

const sample: PreviewForm = { tripCount: 20, distanceKm: 2400, lateShiftMinutes: 480,
  nightMinutes: 960, regularHourlyPayVnd: 50_000, mealCount: 20 };

const previewFields: ReadonlyArray<{ name: keyof PreviewForm; label: string; max: number; step?: number }> = [
  { name: 'tripCount', label: 'Số chuyến', max: maxInt },
  { name: 'distanceKm', label: 'Số km tính thù lao', max: maxInt / 1000, step: 0.001 },
  { name: 'lateShiftMinutes', label: 'Số phút làm việc 20h–22h', max: 31 * 120 },
  { name: 'nightMinutes', label: 'Số phút làm việc 22h–06h', max: 31 * 480 },
  { name: 'regularHourlyPayVnd', label: 'Lương giờ làm căn cứ (đ/giờ)', max: maxInt },
  { name: 'mealCount', label: 'Số suất ăn', max: maxInt },
];

export function DriverPaySettingsCard() {
  const resource = useHubResource(driverPayApi.get);
  const save = useHubMutation();
  const calculate = useHubMutation();
  const [policy, setPolicy] = useState<DriverPayPolicy>();
  const [preview, setPreview] = useState<DriverPayPreview>();
  const [notice, setNotice] = useState('');
  const [conflict, setConflict] = useState(false);
  const [form] = Form.useForm<DriverPayRates>();
  useEffect(() => {
    setPolicy(resource.data);
    if (resource.data) form.setFieldsValue(resource.data);
  }, [form, resource.data]);

  async function saveRates(rates: DriverPayRates) {
    if (!policy) return;
    setNotice('');
    const result = await save.run('driver-pay-rates', rates, () => driverPayApi.update(rates, policy.version));
    if (result.ok) {
      setPolicy(result.value);
      form.setFieldsValue(result.value);
      setPreview(undefined);
      setNotice('Đã lưu mức lương mặc định');
    } else if (result.status === 409) setConflict(true);
  }

  function reload() {
    setPolicy(undefined);
    setPreview(undefined);
    setNotice('');
    setConflict(false);
    save.clearError();
    calculate.clearError();
    resource.reload();
  }

  async function calculatePreview({ distanceKm, ...input }: PreviewForm) {
    if (!policy) return;
    setPreview(undefined);
    const result = await calculate.run('driver-pay-preview', input, () =>
      driverPayApi.preview({ ...input, distanceMeters: Math.round(distanceKm * 1000) }));
    if (result.ok && result.value.policyVersion === policy.version) setPreview(result.value);
    else if (result.ok) setConflict(true);
  }

  return <Card title="Mức lương và phụ cấp tài xế" extra={<Button onClick={reload} disabled={resource.loading || save.saving || calculate.saving}>Tải lại mức lương</Button>}>
    {resource.error && <Alert type="error" showIcon message={resource.error} />}
    {resource.loading && <Spin aria-label="Đang tải mức lương" />}
    {policy && <Space direction="vertical" size="middle" style={{ display: 'flex' }}>
      <Typography.Text type="secondary">Mức mặc định khi tạo tài xế mới. Thay đổi tại đây áp dụng cho hồ sơ tạo sau khi lưu.</Typography.Text>
      {save.error && <Alert type="error" showIcon message={save.error} />}
      {notice && <Alert type="success" showIcon message={notice} />}
      {conflict && <Alert type="warning" showIcon message="Cấu hình đã thay đổi. Tải lại phiên bản mới trước khi tiếp tục." />}
      <Form form={form} layout="vertical" onFinish={saveRates} disabled={save.saving || calculate.saving || conflict}>
        <Row gutter={16}>{rateFields.map(({ name, label, min }) => <Col key={name} xs={24} sm={12} xl={8}>
          <Form.Item name={name} label={label} rules={[{ required: true, type: 'integer', min, max: maxInt }]}>
            <InputNumber min={min} max={maxInt} precision={0} style={{ width: '100%' }} />
          </Form.Item>
        </Col>)}</Row>
        <Button type="primary" htmlType="submit" loading={save.saving}>Lưu mức lương</Button>
      </Form>
      <Typography.Title level={5}>Tính thử thu nhập tháng</Typography.Title>
      <Typography.Text type="secondary">Dùng mức đã lưu. Nhập số chuyến, quãng đường và số phút làm việc của từng khung giờ. Kết quả trước khấu trừ, chưa gồm làm thêm giờ.</Typography.Text>
      {calculate.error && <Alert type="error" showIcon message={calculate.error} />}
      <Form<PreviewForm> layout="vertical" initialValues={sample} onFinish={calculatePreview} onValuesChange={() => setPreview(undefined)} disabled={save.saving || calculate.saving || conflict}>
        <Row gutter={16}>{previewFields.map(({ name, label, max, step }) => <Col key={name} xs={24} sm={12} xl={8}>
          <Form.Item name={name} label={label} rules={[{ required: true, type: step ? 'number' : 'integer', min: 0, max }]}>
            <InputNumber min={0} max={max} step={step} precision={step ? 3 : 0} style={{ width: '100%' }} />
          </Form.Item>
        </Col>)}</Row>
        <Button htmlType="submit" loading={calculate.saving}>Tính thử</Button>
      </Form>
      {preview && <Descriptions title="Thu nhập trước khấu trừ" size="small" bordered column={{ xs: 1, sm: 2 }}>
        <Descriptions.Item label="Lương cứng">{formatCurrencyAmount(preview.salaryVnd)}</Descriptions.Item>
        <Descriptions.Item label="Thù lao mở chuyến">{formatCurrencyAmount(preview.tripPayVnd)}</Descriptions.Item>
        <Descriptions.Item label="Thù lao theo km">{formatCurrencyAmount(preview.distancePayVnd)}</Descriptions.Item>
        <Descriptions.Item label="Hỗ trợ ca muộn">{formatCurrencyAmount(preview.lateShiftPayVnd)}</Descriptions.Item>
        <Descriptions.Item label="Tiền trả thêm khi làm đêm">{formatCurrencyAmount(preview.nightPayVnd)}</Descriptions.Item>
        <Descriptions.Item label="Tiền ăn">{formatCurrencyAmount(preview.mealAllowanceVnd)}</Descriptions.Item>
        <Descriptions.Item label="Tổng"><strong>{formatCurrencyAmount(preview.totalVnd)}</strong></Descriptions.Item>
      </Descriptions>}
    </Space>}
  </Card>;
}
