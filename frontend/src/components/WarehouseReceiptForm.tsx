import { useEffect } from 'react';
import { Alert, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Typography } from 'antd';
import { hubApi } from '../api/hub';
import { Receipt, ReceiptInput, ReceiptItem, WarehousePackage, WarehouseStop } from '../types/hub';
import { useHubMutation } from '../utils/useHubResource';

export interface ReceiptContext { packages: WarehousePackage[]; draft?: Receipt; stop?: WarehouseStop }
function ReceiptRow({ index, source, info, recovery }: { index: number; source: boolean; info: WarehousePackage; recovery: boolean }) {
  const form = Form.useFormInstance<ReceiptInput>();
  const result = Form.useWatch(['items', index, 'result'], form), condition = Form.useWatch(['items', index, 'condition'], form);
  const received = result === 'RECEIVED' || result === 'RETURNED_TO_WAREHOUSE';
  return <Card size="small" title={`Kiện ${info.packageCode}`} style={{ marginBottom: 12 }}>
    {source && <Typography.Paragraph type="secondary">Bản khai: {info.declaredLengthMm ?? '?'} × {info.declaredWidthMm ?? '?'} × {info.declaredHeightMm ?? '?'} mm; {info.declaredWeightG ?? '?'} g. Nhập riêng số đo thực tế bên dưới.</Typography.Paragraph>}
    <Form.Item name={[index, 'packageId']} hidden><Input /></Form.Item>
    <Row gutter={12}>
      <Col xs={24} sm={12}><Form.Item name={[index,'result']} label="Kết quả kiểm đếm" rules={[{ required: true }]}><Select aria-label={`Kết quả kiện ${index + 1}`} options={[{ value: 'PENDING', label: 'Chưa kiểm đếm' }, { value: 'RECEIVED', label: 'Thực nhận', disabled: recovery },
        ...(!source && (recovery || result === 'RETURNED_TO_WAREHOUSE') ? [{ value: 'RETURNED_TO_WAREHOUSE', label: 'Nhận giữ theo phương án đã duyệt', disabled: !recovery }] : []),
        { value: 'MISSING', label: 'Thiếu / chưa tìm thấy' }, { value: 'REJECTED', label: 'Từ chối nhận' }]} onChange={value => {
        if (value !== 'RECEIVED' && value !== 'RETURNED_TO_WAREHOUSE') for (const key of ['condition','measuredLengthMm','measuredWidthMm','measuredHeightMm','measuredWeightG'] as const) form.setFieldValue(['items', index, key], undefined);
      }} /></Form.Item></Col>
      <Col xs={24} sm={12}><Form.Item name={[index,'condition']} label="Tình trạng" rules={[{ required: received, message: 'Chọn tình trạng thực nhận' }]}><Select aria-label={`Tình trạng kiện ${index + 1}`} disabled={!received} allowClear options={[{ value: 'GOOD', label: 'Nguyên vẹn' }, { value: 'DAMAGED', label: 'Hư hỏng' }]} /></Form.Item></Col>
    </Row>
    {source && <Row gutter={12}>{(['measuredLengthMm','measuredWidthMm','measuredHeightMm'] as const).map((key, i) => <Col xs={24} sm={6} key={key}><Form.Item name={[index,key]} label={['Dài thực tế (mm)','Rộng thực tế (mm)','Cao thực tế (mm)'][i]} rules={[{ required: received, message: 'Cần số đo thực tế' }]}><InputNumber disabled={!received} min={1} max={2147483647} precision={0} style={{ width: '100%' }} /></Form.Item></Col>)}
      <Col xs={24} sm={6}><Form.Item name={[index,'measuredWeightG']} label="Khối lượng thực tế (g)" rules={[{ required: received, message: 'Cần khối lượng thực tế' }, { pattern: /^[1-9][0-9]*$/, message: 'Nhập số gram nguyên dương' }]}><InputNumber<string> stringMode disabled={!received} min="1" max="9223372036854775807" precision={0} style={{ width: '100%' }} /></Form.Item></Col>
    </Row>}
    <Form.Item name={[index,'discrepancyReason']} label="Lý do chênh lệch / thiếu / hỏng" rules={[{ required: result === 'MISSING' || result === 'REJECTED' || condition === 'DAMAGED', whitespace: true, message: 'Cần ghi rõ lý do' }]} extra={source ? 'Số đo khác bản khai cũng cần lý do, kể cả khi kiện nguyên vẹn.' : undefined}><Input.TextArea maxLength={2000} /></Form.Item>
  </Card>;
}
export default function WarehouseReceiptForm({ locationId, context, onClose, onSaved }: { locationId: string; context?: ReceiptContext; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm<ReceiptInput>();
  const mutation = useHubMutation();
  const source = context?.draft ? context.draft.receiptType === 'FROM_SHIPPER' : !context?.stop;
  const recoveryPackages = context?.draft?.recoveryPackageIds ?? context?.stop?.recoveryPackageIds ?? [];
  const items = Form.useWatch('items', form);
  const hasRecovery = items?.some(item => item?.result === 'RETURNED_TO_WAREHOUSE') ?? false;
  useEffect(() => {
    if (!context) return;
    form.resetFields();
    form.setFieldsValue(context.draft ?? { receiptType: context.stop ? 'FROM_TRIP' : 'FROM_SHIPPER', tripStopId: context.stop?.id,
      items: context.packages.map(p => ({ packageId: p.id, result: 'PENDING' })) });
  }, [context, form]);
  const save = async (values: ReceiptInput) => {
    if (!context) return;
    const body: ReceiptInput = { receiptType: source ? 'FROM_SHIPPER' : 'FROM_TRIP', ...(source ? {} : { tripStopId: context.draft?.tripStopId ?? context.stop?.id }), handedOverByName: values.handedOverByName ?? undefined, notes: values.notes ?? undefined,
      items: values.items.map((item): ReceiptItem => ({ packageId: item.packageId, result: item.result,
        ...(item.result === 'RETURNED_TO_WAREHOUSE' ? { condition: item.condition ?? undefined } : {}),
        ...(item.result === 'RECEIVED' ? { condition: item.condition ?? undefined, measuredLengthMm: item.measuredLengthMm ?? undefined, measuredWidthMm: item.measuredWidthMm ?? undefined, measuredHeightMm: item.measuredHeightMm ?? undefined,
          measuredWeightG: item.measuredWeightG == null ? undefined : String(item.measuredWeightG) } : {}), discrepancyReason: item.discrepancyReason ?? undefined })) };
    const draft = context.draft;
    const result = await mutation.run('save-receipt', { locationId, id: draft?.id, version: draft?.version, ...body }, key => draft ? hubApi.updateReceipt(locationId, draft.id, { ...body, version: draft.version }, key) : hubApi.createReceipt(locationId, body, key));
    if (result.ok) { onSaved(); onClose(); }
  };
  return <Modal title={context?.draft ? `Sửa phiếu ${context.draft.receiptNumber}` : source ? 'Kiểm đếm hàng vào kho nguồn' : 'Kiểm đếm hàng nhận từ chuyến'} open={!!context} width={900} maskClosable={false} closable={!mutation.saving} footer={null} onCancel={() => { if (!mutation.saving) onClose(); }}>
    <Alert type="info" showIcon message="Lưu phiếu nháp trước; chỉ xác nhận sau khi kiểm đếm thực tế. Không nhập số đo bản khai thay cho đo thực tế." style={{ marginBottom: 16 }} />
    {mutation.error && <Alert type="error" message={mutation.error} />}
    <Form form={form} layout="vertical" onFinish={save} disabled={mutation.saving}>
      {recoveryPackages.length > 0 && <Alert showIcon type="info" message="Có kiện đã được duyệt giữ tại kho. Chọn kết quả nhận giữ khi kiện đã được bàn giao." />}
      <Form.Item name="handedOverByName" label="Người bàn giao" rules={[{ required: hasRecovery, whitespace: true }]}><Input maxLength={150} /></Form.Item>
      <Form.List name="items">{fields => <>{fields.map(field => {
        const info = context?.packages[field.name] ?? { id: '', packageCode: '' };
        return <ReceiptRow key={field.key} index={field.name} source={source} info={info} recovery={recoveryPackages.includes(info.id)} />;
      })}</>}</Form.List>
      <Form.Item name="notes" label="Ghi chú phiếu"><Input.TextArea maxLength={2000} /></Form.Item>
      <Button type="primary" htmlType="submit" loading={mutation.saving}>Lưu phiếu kiểm đếm</Button>
    </Form>
  </Modal>;
}
