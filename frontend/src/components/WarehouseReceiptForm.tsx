import { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Typography } from 'antd';
import { apiErrorMessage } from '../api/client';
import { hubApi } from '../api/hub';
import { Receipt, ReceiptInput, ReceiptItem, WarehousePackage, WarehouseStop } from '../types/hub';
import { useHubMutation } from '../utils/useHubResource';

export interface ReceiptContext { packages: WarehousePackage[]; draft?: Receipt; stop?: WarehouseStop }

const itemFields = ['result', 'condition', 'measuredLengthMm', 'measuredWidthMm', 'measuredHeightMm', 'measuredWeightG', 'discrepancyReason'] as const;
const itemResultLabels: Record<ReceiptItem['result'], string> = {
  PENDING: 'Chưa kiểm đếm', RECEIVED: 'Thực nhận', MISSING: 'Thiếu / chưa tìm thấy',
  REJECTED: 'Từ chối nhận', RETURNED_TO_WAREHOUSE: 'Nhận giữ theo phương án đã duyệt',
};

function itemChanged(first: ReceiptItem, second: ReceiptItem) {
  return itemFields.some(field => (first[field] ?? '') !== (second[field] ?? ''));
}

function savedItemSummary(item: ReceiptItem) {
  return [itemResultLabels[item.result], item.condition && (item.condition === 'GOOD' ? 'Nguyên vẹn' : 'Hư hỏng'),
    item.measuredLengthMm != null && `${item.measuredLengthMm} × ${item.measuredWidthMm ?? '?'} × ${item.measuredHeightMm ?? '?'} mm`,
    item.measuredWeightG != null && `${item.measuredWeightG} g`, item.discrepancyReason].filter(Boolean).join(' · ');
}

function ReceiptRow({ index, source, info, recovery }: { index: number; source: boolean; info: WarehousePackage; recovery: boolean }) {
  const form = Form.useFormInstance<ReceiptInput>();
  const result = Form.useWatch(['items', index, 'result'], form), condition = Form.useWatch(['items', index, 'condition'], form);
  const received = result === 'RECEIVED' || result === 'RETURNED_TO_WAREHOUSE';
  return <Card size="small" title={`Kiện ${info.packageCode}`} style={{ marginBottom: 12 }}>
    {source && <Typography.Paragraph type="secondary">Bản khai: {info.declaredLengthMm ?? '?'} × {info.declaredWidthMm ?? '?'} × {info.declaredHeightMm ?? '?'} mm; {info.declaredWeightG ?? '?'} g. Nhập riêng số đo thực tế bên dưới.</Typography.Paragraph>}
    <Form.Item name={[index, 'packageId']} hidden><Input /></Form.Item>
    <Row gutter={12}>
      <Col xs={24} sm={12}><Form.Item name={[index,'result']} label="Kết quả kiểm đếm" rules={[{ required: true }]}><Select aria-label={`Kết quả kiện ${index + 1}`} options={[{ value: 'PENDING', label: itemResultLabels.PENDING }, { value: 'RECEIVED', label: itemResultLabels.RECEIVED, disabled: recovery },
        ...(!source && (recovery || result === 'RETURNED_TO_WAREHOUSE') ? [{ value: 'RETURNED_TO_WAREHOUSE', label: itemResultLabels.RETURNED_TO_WAREHOUSE, disabled: !recovery }] : []),
        { value: 'MISSING', label: itemResultLabels.MISSING }, { value: 'REJECTED', label: itemResultLabels.REJECTED }]} onChange={value => {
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
export default function WarehouseReceiptForm({ locationId, operatorId, context, onClose, onSaved }: { locationId: string; operatorId: string; context?: ReceiptContext; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm<ReceiptInput>();
  const mutation = useHubMutation();
  const [refreshedDraft, setRefreshedDraft] = useState<Receipt>();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const [blockedReason, setBlockedReason] = useState('');
  const [overlappingEdits, setOverlappingEdits] = useState<string[]>([]);
  const draft = refreshedDraft ?? context?.draft;
  const busy = mutation.saving || refreshing;
  const canSave = !needsRefresh && !blockedReason && overlappingEdits.length === 0;
  const source = draft ? draft.receiptType === 'FROM_SHIPPER' : !context?.stop;
  const recoveryPackages = draft?.recoveryPackageIds ?? context?.stop?.recoveryPackageIds ?? [];
  const items = Form.useWatch('items', form);
  const hasRecovery = items?.some(item => item?.result === 'RETURNED_TO_WAREHOUSE') ?? false;
  useEffect(() => {
    if (!context) return;
    form.resetFields();
    form.setFieldsValue(context.draft ?? { receiptType: context.stop ? 'FROM_TRIP' : 'FROM_SHIPPER', tripStopId: context.stop?.id,
      items: context.packages.map(p => ({ packageId: p.id, result: 'PENDING' })) });
  }, [context, form]);

  const refreshDraft = async () => {
    if (!draft || busy) return;
    setRefreshing(true);
    setRefreshError('');
    try {
      const latest = await hubApi.receipt(locationId, draft.id);
      if (latest.status !== 'DRAFT') {
        setBlockedReason(latest.status === 'CONFIRMED' ? 'Phiếu đã được xác nhận.' : 'Phiếu nháp đã bị hủy.');
        return;
      }
      if (latest.version <= draft.version) {
        setRefreshError('Chưa tải được phiên bản mới hơn của phiếu.');
        return;
      }

      const local: ReceiptInput = form.getFieldsValue(true);
      const originalItems = new Map(draft.items.map(item => [item.packageId, item]));
      const currentItems = new Map(local.items.map(item => [item.packageId, item]));
      const latestIds = new Set(latest.items.map(item => item.packageId));
      if (local.items.some(item => {
        const original = originalItems.get(item.packageId);
        return original && !latestIds.has(item.packageId) && itemChanged(original, item);
      })) {
        setBlockedReason('Phiên bản mới đã bỏ kiện bạn đang sửa. Đối chiếu lại danh sách kiện trước khi tiếp tục.');
        return;
      }

      const conflicts: string[] = [];
      const textLabels = { handedOverByName: 'Người bàn giao', notes: 'Ghi chú phiếu' };
      const mergeText = (field: keyof typeof textLabels) => {
        const original = draft[field] ?? '', mine = local[field] ?? '', saved = latest[field] ?? '';
        if (mine === original) return saved;
        if (saved !== original && saved !== mine) conflicts.push(`${textLabels[field]} · Bản đã lưu: ${saved || '(trống)'}`);
        return mine;
      };
      const mergedItems = latest.items.map(saved => {
        const original = originalItems.get(saved.packageId), mine = currentItems.get(saved.packageId);
        if (!original || !mine || !itemChanged(original, mine)) return saved;
        // Keep a package's condition, measurements and discrepancy reason together.
        if (itemChanged(original, saved) && itemChanged(saved, mine)) {
          conflicts.push(`Kiện ${saved.package?.packageCode ?? saved.packageId} · Bản đã lưu: ${savedItemSummary(saved)}`);
        }
        return mine;
      });
      form.setFieldsValue({ handedOverByName: mergeText('handedOverByName'), notes: mergeText('notes') });
      form.setFieldValue('items', mergedItems);
      setOverlappingEdits(conflicts);
      setRefreshedDraft(latest);
      setNeedsRefresh(false);
      mutation.clearError();
    } catch (error) {
      setRefreshError(apiErrorMessage(error));
    } finally {
      setRefreshing(false);
    }
  };

  const save = async (values: ReceiptInput) => {
    if (!context || !canSave || busy) return;
    const body: ReceiptInput = { receiptType: source ? 'FROM_SHIPPER' : 'FROM_TRIP', ...(source ? {} : { tripStopId: draft?.tripStopId ?? context.stop?.id }), handedOverByName: values.handedOverByName || undefined, notes: values.notes || undefined,
      items: values.items.map((item): ReceiptItem => ({ packageId: item.packageId, result: item.result,
        ...(item.result === 'RETURNED_TO_WAREHOUSE' ? { condition: item.condition ?? undefined } : {}),
        ...(item.result === 'RECEIVED' ? { condition: item.condition ?? undefined, measuredLengthMm: item.measuredLengthMm ?? undefined, measuredWidthMm: item.measuredWidthMm ?? undefined, measuredHeightMm: item.measuredHeightMm ?? undefined,
          measuredWeightG: item.measuredWeightG == null ? undefined : String(item.measuredWeightG) } : {}), discrepancyReason: item.discrepancyReason ?? undefined })) };
    // A new receipt with the same packages should have the same payload even if the list order has changed.
    if (!draft) body.items.sort((a, b) => a.packageId.localeCompare(b.packageId));
    const result = await mutation.run('save-receipt', { locationId, id: draft?.id, version: draft?.version, ...body },
      key => draft ? hubApi.updateReceipt(locationId, draft.id, { ...body, version: draft.version }, key) : hubApi.createReceipt(locationId, body, key),
      draft ? undefined : operatorId);
    if (result.ok) { onSaved(); onClose(); }
    else if (draft && result.status === 409) setNeedsRefresh(true);
  };
  return <Modal title={draft ? `Sửa phiếu ${draft.receiptNumber}` : source ? 'Kiểm đếm hàng vào kho nguồn' : 'Kiểm đếm hàng nhận từ chuyến'} open={!!context} width={900} maskClosable={false} closable={!busy} footer={null} onCancel={() => { if (!busy) onClose(); }}>
    <Alert type="info" showIcon message="Lưu phiếu nháp trước; chỉ xác nhận sau khi kiểm đếm thực tế. Không nhập số đo bản khai thay cho đo thực tế." style={{ marginBottom: 16 }} />
    {blockedReason ? <Alert type="warning" showIcon message={blockedReason} /> : needsRefresh ?
      <Alert type="warning" showIcon message="Phiếu đã thay đổi. Tải bản mới để đối chiếu và giữ phần bạn đang nhập."
        description={refreshError || undefined} action={<Button loading={refreshing} onClick={refreshDraft}>Tải bản mới</Button>} /> :
      mutation.error && <Alert type="error" message={mutation.error} />}
    {overlappingEdits.length > 0 && <Alert type="warning" showIcon message="Hai người đã sửa cùng nội dung. Đối chiếu bản đã lưu với nội dung trong biểu mẫu trước khi lưu."
      description={<ul>{overlappingEdits.map(conflict => <li key={conflict}>{conflict}</li>)}</ul>}
      action={<Button onClick={() => setOverlappingEdits([])}>Đã đối chiếu</Button>} />}
    <Form form={form} layout="vertical" onFinish={save} disabled={busy || !!blockedReason}>
      {recoveryPackages.length > 0 && <Alert showIcon type="info" message="Có kiện đã được duyệt giữ tại kho. Chọn kết quả nhận giữ khi kiện đã được bàn giao." />}
      <Form.Item name="handedOverByName" label="Người bàn giao" rules={[{ required: hasRecovery, whitespace: true }]}><Input maxLength={150} /></Form.Item>
      <Form.List name="items">{fields => <>{fields.map(field => {
        const savedItem = refreshedDraft?.items[field.name];
        const info = savedItem ? savedItem.package ?? { id: savedItem.packageId, packageCode: savedItem.packageId } :
          context?.packages[field.name] ?? { id: '', packageCode: '' };
        return <ReceiptRow key={field.key} index={field.name} source={source} info={info} recovery={recoveryPackages.includes(info.id)} />;
      })}</>}</Form.List>
      <Form.Item name="notes" label="Ghi chú phiếu"><Input.TextArea maxLength={2000} /></Form.Item>
      <Button type="primary" htmlType="submit" loading={mutation.saving} disabled={!canSave || busy}>Lưu phiếu kiểm đếm</Button>
    </Form>
  </Modal>;
}
