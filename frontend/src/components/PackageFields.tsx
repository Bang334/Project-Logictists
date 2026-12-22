import { useState } from 'react';
import { Button, Card, Checkbox, Col, Form, Input, InputNumber, Row, Select, Space, Typography } from 'antd';
import type { OrderLineInput, PackageInput } from '../types/orders';
import { cargoKindLabels } from '../types/orders';
import { isFloorRotationLocked } from '../utils/packageOrientation';
export const blankPackage = () => ({ lengthMm: undefined, widthMm: undefined, heightMm: undefined, weightG: undefined, cargoKind: 'STANDARD' as const, allowUpperTier: true, noTopLoadRequested: false });
const required = [{ required: true, message: 'Vui lòng nhập trường này' }];
export default function PackageFields({ index, maxPackages = 500, showTopLoad = true }: {
  index: number;
  maxPackages?: number;
  showTopLoad?: boolean;
}) {
  const form = Form.useFormInstance<{ items: OrderLineInput[] }>();
  const [count, setCount] = useState(1);
  return <Form.List name={[index, 'packages']} rules={[{ validator: async (_, value: unknown[]) => { if (!value?.length || value.length > maxPackages) throw new Error(`Mỗi dòng cần từ 1 đến ${maxPackages} kiện`); } }]}>
    {(fields, { add, remove }, { errors }) => <>
      {fields.map((field, j) => <Card size="small" key={field.key} style={{ marginBottom: 8 }} title={`Kiện ${j + 1}`} extra={<Button danger size="small" onClick={() => remove(field.name)}>Xóa kiện {j + 1}</Button>}>
        <Form.Item name={[field.name, 'id']} hidden><Input /></Form.Item>
        <Row gutter={12}>
          {(['lengthMm', 'widthMm', 'heightMm'] as const).map((key, k) => <Col xs={24} sm={6} key={key}>
            <Form.Item name={[field.name, key]} label={['Dài mỗi kiện (mm)', 'Rộng mỗi kiện (mm)', 'Cao mỗi kiện (mm)'][k]} rules={required}>
              <InputNumber min={1} max={2147483647} precision={0} style={{ width: '100%' }} />
            </Form.Item>
          </Col>)}
          <Col xs={24} sm={6}><Form.Item name={[field.name, 'weightG']} label="Khối lượng mỗi kiện (g)" rules={[...required, { pattern: /^[1-9][0-9]*$/, message: 'Nhập số gram nguyên dương' }]}><InputNumber<string> stringMode min="1" max="9223372036854775807" precision={0} style={{ width: '100%' }} /></Form.Item></Col>
        </Row>
        <Form.Item name={[field.name, 'cargoKind']} label="Loại hàng">
          <Select placeholder="Chưa phân loại" options={Object.entries(cargoKindLabels).map(([value, label]) => ({ value, label }))} />
        </Form.Item>
        <Form.Item
          name={[field.name, 'allowedOrientations']}
          valuePropName="checked"
          getValueProps={(value) => ({ checked: isFloorRotationLocked(value) })}
          getValueFromEvent={(event) => (event?.target?.checked ? ['LWH'] : null)}
        >
          <Checkbox>Khóa xoay 90° trên sàn (chỉ đặt đúng chiều dài × rộng)</Checkbox>
        </Form.Item>
        <Form.Item noStyle shouldUpdate={(previous: { items: OrderLineInput[] }, next: { items: OrderLineInput[] }) =>
          previous.items?.[index]?.packages?.[field.name]?.cargoKind !== next.items?.[index]?.packages?.[field.name]?.cargoKind}>
          {() => form.getFieldValue(['items', index, 'packages', field.name, 'cargoKind']) === 'STANDARD' && <>
            <Space wrap>
              <Form.Item name={[field.name, 'allowUpperTier']} valuePropName="checked"><Checkbox>Được đặt ở tầng trên</Checkbox></Form.Item>
              <Form.Item name={[field.name, 'noTopLoadRequested']} valuePropName="checked"><Checkbox>Khách yêu cầu không đặt hàng lên trên</Checkbox></Form.Item>
            </Space>
            {showTopLoad && <Form.Item name={[field.name, 'maxTopLoadG']} label="Tải tối đa bao bì chịu được phía trên (g)" extra="Để trống nếu chưa xác nhận sức chịu tải.">
              <InputNumber min={1} max={2147483647} precision={0} style={{ width: '100%' }} />
            </Form.Item>}
          </>}
        </Form.Item>
        {form.getFieldValue(['items', index, 'packages', field.name, 'id']) && <Typography.Text type="secondary">ID: {String(form.getFieldValue(['items', index, 'packages', field.name, 'id']))}</Typography.Text>}
      </Card>)}
      <Form.ErrorList errors={errors} />
      <Space wrap>
        <Button onClick={() => add(blankPackage())}>Thêm kiện</Button>
        <InputNumber aria-label={`Số kiện nhập nhanh dòng ${index + 1}`} min={1} max={maxPackages} precision={0} value={count} onChange={n => setCount(n ?? 1)} />
        <Button onClick={() => {
          const packages: PackageInput[] = form.getFieldValue(['items', index, 'packages']) ?? [];
          const first = packages[0];
          if (!first || !first.lengthMm || !first.widthMm || !first.heightMm || !first.weightG || packages.length + count > maxPackages) {
            form.setFields([{ name: ['items', index, 'packages'], errors: [`Nhập đủ số đo kiện đầu; tổng số kiện không vượt ${maxPackages}`] }]); return;
          }
          for (let n = 0; n < count; n++) add({ ...first, id: undefined });
        }}>Thêm N kiện theo số đo kiện đầu</Button>
      </Space>
    </>}
  </Form.List>;
};
