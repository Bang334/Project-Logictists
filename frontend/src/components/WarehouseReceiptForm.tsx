import { useEffect, useState } from 'react';
import { Alert, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Tag, Typography } from 'antd';
import { apiErrorMessage } from '../api/client';
import { hubApi } from '../api/hub';
import { InboundOrder, Receipt, ReceiptInput, ReceiptItem, WarehousePackage, WarehouseStop } from '../types/hub';
import { useHubMutation } from '../utils/useHubResource';
import './WarehouseReceiptForm.css';

export interface ReceiptContext { packages: WarehousePackage[]; order?: Omit<InboundOrder, 'packages'>; draft?: Receipt; stop?: WarehouseStop; editVisit?: boolean }

const itemFields = ['result', 'condition', 'measuredLengthMm', 'measuredWidthMm', 'measuredHeightMm', 'measuredWeightG', 'discrepancyReason'] as const;
const itemResultLabels: Record<ReceiptItem['result'], string> = {
  PENDING: 'Chưa kiểm đếm', RECEIVED: 'Thực nhận', MISSING: 'Thiếu / chưa tìm thấy',
  REJECTED: 'Từ chối nhận', RETURNED_TO_WAREHOUSE: 'Nhận giữ theo phương án đã duyệt',
};
const dimensionFields = [
  { measured: 'measuredLengthMm', declared: 'declaredLengthMm', label: 'Dài thực tế (mm)' },
  { measured: 'measuredWidthMm', declared: 'declaredWidthMm', label: 'Rộng thực tế (mm)' },
  { measured: 'measuredHeightMm', declared: 'declaredHeightMm', label: 'Cao thực tế (mm)' },
] as const;

function declaredMeasurement(value: number | string | null | undefined, unit: 'mm' | 'g') {
  return <span className="warehouse-receipt-declared">{value == null ? 'Bản khai chưa có số đo' : <>Bản khai: <strong>{value} {unit}</strong></>}</span>;
}

function editableReceiptItem(item: Receipt['items'][number], source: boolean): Receipt['items'][number] {
  if (!source || item.result !== 'RECEIVED' || !item.package) return item;
  const declared = item.package;
  const editable = { ...item };
  for (const field of dimensionFields) {
    if (item[field.measured] === declared[field.declared]) editable[field.measured] = undefined;
  }
  if (String(item.measuredWeightG) === String(declared.declaredWeightG)) editable.measuredWeightG = undefined;
  return editable;
}

function itemChanged(first: ReceiptItem, second: ReceiptItem) {
  return itemFields.some(field => (first[field] ?? '') !== (second[field] ?? ''));
}

function savedItemSummary(item: ReceiptItem) {
  return [itemResultLabels[item.result], item.condition && (item.condition === 'GOOD' ? 'Nguyên vẹn' : 'Hư hỏng'),
    item.measuredLengthMm != null && `${item.measuredLengthMm} × ${item.measuredWidthMm ?? '?'} × ${item.measuredHeightMm ?? '?'} mm`,
    item.measuredWeightG != null && `${item.measuredWeightG} g`, item.discrepancyReason].filter(Boolean).join(' · ');
}

function ReceiptRow({ index, source, info, recovery, expanded, showOrderNumber, onToggle }: {
  index: number; source: boolean; info: WarehousePackage; recovery: boolean; expanded: boolean;
  showOrderNumber: boolean; onToggle: () => void;
}) {
  const form = Form.useFormInstance<ReceiptInput>();
  const result = Form.useWatch(['items', index, 'result'], form), condition = Form.useWatch(['items', index, 'condition'], form);
  const received = result === 'RECEIVED' || result === 'RETURNED_TO_WAREHOUSE';
  const intact = result === 'RECEIVED' && condition === 'GOOD' && !recovery;
  return <Card size="small" className={source || expanded ? 'warehouse-receipt-package' : 'warehouse-receipt-package warehouse-receipt-package-collapsed'}
    extra={!source && <Button type="link" size="small" aria-expanded={expanded} aria-label={`${expanded ? 'Thu gọn' : 'Chi tiết'} kiện ${index + 1}`}
      onClick={onToggle}>{expanded ? 'Thu gọn' : 'Chi tiết'}</Button>}
    title={<div className="warehouse-receipt-package-title">
    <Tag>Kiện {index + 1}</Tag><Typography.Text strong>{info.packageCode}</Typography.Text>
    {showOrderNumber && info.order?.orderNumber && <Typography.Text type="secondary">Đơn {info.order.orderNumber}</Typography.Text>}
    {!source && result && <Tag color={intact ? 'green' : 'gold'}>
      {recovery && result === 'PENDING' ? 'Chờ kiểm đếm · Kiện cần nhận giữ' : itemResultLabels[result]}
      {received && condition ? (condition === 'GOOD' ? ' · Nguyên vẹn' : ' · Hư hỏng') : ''}
    </Tag>}
  </div>}>
    <Form.Item name={[index, 'packageId']} hidden><Input /></Form.Item>
    <Row gutter={12}>
      <Col xs={24} sm={12}><Form.Item name={[index,'result']} label="Kết quả kiểm đếm" rules={[{ required: true },
        ...(source ? [] : [{ validator: (_: unknown, value: ReceiptItem['result']) => value === 'PENDING'
          ? Promise.reject(new Error('Cần kiểm đếm kiện trước khi xác nhận')) : Promise.resolve() }])]}>
        <Select aria-label={`Kết quả kiện ${index + 1}`} options={[{ value: 'PENDING', label: itemResultLabels.PENDING }, { value: 'RECEIVED', label: itemResultLabels.RECEIVED, disabled: recovery },
        ...(!source && (recovery || result === 'RETURNED_TO_WAREHOUSE') ? [{ value: 'RETURNED_TO_WAREHOUSE', label: itemResultLabels.RETURNED_TO_WAREHOUSE, disabled: !recovery }] : []),
        { value: 'MISSING', label: itemResultLabels.MISSING }, { value: 'REJECTED', label: itemResultLabels.REJECTED }]} onChange={value => {
        if (value !== 'RECEIVED' && value !== 'RETURNED_TO_WAREHOUSE') for (const key of ['condition','measuredLengthMm','measuredWidthMm','measuredHeightMm','measuredWeightG'] as const) form.setFieldValue(['items', index, key], undefined);
      }} /></Form.Item></Col>
      <Col xs={24} sm={12}><Form.Item name={[index,'condition']} label="Tình trạng" rules={[{ required: received, message: 'Chọn tình trạng thực nhận' }]}><Select aria-label={`Tình trạng kiện ${index + 1}`} disabled={!received} allowClear options={[{ value: 'GOOD', label: 'Nguyên vẹn' }, { value: 'DAMAGED', label: 'Hư hỏng' }]} /></Form.Item></Col>
    </Row>
    {source && <Row gutter={12}>
      {dimensionFields.map(({ measured, declared, label }) => <Col xs={12} md={6} key={measured}>
        <Form.Item name={[index, measured]} label={label} extra={declaredMeasurement(info[declared], 'mm')}
          rules={[{ required: received && info[declared] == null, message: 'Bản khai thiếu số đo này. Nhập số đo thực tế.' }]}>
          <InputNumber disabled={!received} min={1} max={2147483647} precision={0} style={{ width: '100%' }} />
        </Form.Item>
      </Col>)}
      <Col xs={12} md={6}>
        <Form.Item name={[index, 'measuredWeightG']} label="Khối lượng thực tế (g)" extra={declaredMeasurement(info.declaredWeightG, 'g')}
          rules={[{ required: received && info.declaredWeightG == null, message: 'Bản khai thiếu khối lượng. Nhập khối lượng thực tế.' }, { pattern: /^[1-9][0-9]*$/, message: 'Nhập số gram nguyên dương' }]}>
          <InputNumber<string> stringMode disabled={!received} min="1" max="9223372036854775807" precision={0} style={{ width: '100%' }} />
        </Form.Item>
      </Col>
    </Row>}
    <Form.Item name={[index,'discrepancyReason']} label="Lý do chênh lệch / thiếu / hỏng" rules={[{ required: result === 'MISSING' || result === 'REJECTED' || condition === 'DAMAGED', whitespace: true, message: 'Cần ghi rõ lý do' }]} extra={source ? 'Ghi lý do khi số đo thực tế khác bản khai.' : undefined}><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
  </Card>;
}
export default function WarehouseReceiptForm({ locationId, warehouseName, operatorId, context, onClose, onSaved }: { locationId: string; warehouseName: string; operatorId: string; context?: ReceiptContext; onClose: () => void; onSaved: () => void }) {
  const [form] = Form.useForm<ReceiptInput>();
  const mutation = useHubMutation();
  const [refreshedDraft, setRefreshedDraft] = useState<Receipt>();
  const [submittedDraft, setSubmittedDraft] = useState<{ receipt: Receipt; fingerprint: string }>();
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const [blockedReason, setBlockedReason] = useState('');
  const [overlappingEdits, setOverlappingEdits] = useState<string[]>([]);
  const [expandedItems, setExpandedItems] = useState<number[]>([]);
  const draft = submittedDraft?.receipt ?? refreshedDraft ?? context?.draft;
  const busy = mutation.saving || refreshing;
  const canSave = !needsRefresh && !blockedReason && overlappingEdits.length === 0;
  const source = draft ? draft.receiptType === 'FROM_SHIPPER' : !context?.stop;
  const recoveryPackages = draft?.recoveryPackageIds ?? context?.draft?.recoveryPackageIds ?? context?.stop?.recoveryPackageIds ?? [];
  const draftOrderIds = new Set(draft?.items.map(item => item.package?.orderId));
  const extraOrderId = context?.order?.id ?? draft?.intakeExtras?.[0]?.orderId ?? (draftOrderIds.size === 1 ? draft?.items[0].package?.orderId : undefined);
  const items = Form.useWatch('items', form);
  const hasRecovery = items?.some(item => item?.result === 'RETURNED_TO_WAREHOUSE') ?? false;
  const driverName = context?.stop?.trip.primaryDriverName?.trim();
  const receiptPackages = refreshedDraft?.items.map(item => item.package) ?? context?.packages ?? [];
  const orderNumbers = [...new Set(receiptPackages.flatMap(pkg => pkg?.order?.orderNumber ? [pkg.order.orderNumber] : []))];
  const unchecked = items?.filter(item => item.result === 'PENDING' && !recoveryPackages.includes(item.packageId)).length ?? 0;
  const countAllAsReceived = () => {
    const { items: current }: ReceiptInput = form.getFieldsValue(true);
    form.setFieldValue('items', current.map(item => item.result === 'PENDING' && !recoveryPackages.includes(item.packageId)
      ? { ...item, result: 'RECEIVED', condition: 'GOOD', discrepancyReason: undefined } : item));
  };
  useEffect(() => {
    if (!context) return;
    form.resetFields();
    form.setFieldsValue(context.draft ? { ...context.draft,
      items: context.draft.items.map(item => editableReceiptItem(item, context.draft?.receiptType === 'FROM_SHIPPER')),
      handedOverByName: context.draft.handedOverByName?.trim() || driverName,
      intakeExtras: context.draft.intakeExtras ?? [] } : { receiptType: context.stop ? 'FROM_TRIP' : 'FROM_SHIPPER', tripStopId: context.stop?.id,
      handedOverByName: driverName || context.order?.declaredSenderName?.trim() || undefined,
      items: context.packages.map(p => context.stop && !context.stop.recoveryPackageIds?.includes(p.id) &&
        !context.stop.tasks.some(task => task.action === 'UNLOAD' && task.actualQuantity === 0 && task.package?.id === p.id)
        ? { packageId: p.id, result: 'RECEIVED', condition: 'GOOD' }
        : { packageId: p.id, result: 'PENDING' }) });
  }, [context, driverName, form]);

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
      const originalItems = new Map(draft.items.map(item => [item.packageId, editableReceiptItem(item, source)]));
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
      const mergedItems = latest.items.map(raw => {
        const saved = editableReceiptItem(raw, source);
        const original = originalItems.get(saved.packageId), mine = currentItems.get(saved.packageId);
        if (!original || !mine || !itemChanged(original, mine)) return saved;
        // Keep a package's condition, measurements and discrepancy reason together.
        if (itemChanged(original, saved) && itemChanged(saved, mine)) {
          conflicts.push(`Kiện ${saved.package?.packageCode ?? saved.packageId} · Bản đã lưu: ${savedItemSummary(raw)}`);
        }
        return mine;
      });
      form.setFieldsValue({ handedOverByName: mergeText('handedOverByName'), notes: mergeText('notes') });
      const originalExtras = JSON.stringify(draft.intakeExtras ?? []);
      const savedExtras = JSON.stringify(latest.intakeExtras ?? []);
      const localExtras = JSON.stringify(local.intakeExtras ?? []);
      if (localExtras === originalExtras) form.setFieldValue('intakeExtras', latest.intakeExtras ?? []);
      else if (savedExtras !== originalExtras && savedExtras !== localExtras) {
        setBlockedReason('Danh sách kiện dư đã thay đổi. Mở lại phiếu để đối chiếu trước khi sửa.');
        return;
      }
      form.setFieldValue('items', mergedItems);
      setOverlappingEdits(conflicts);
      setSubmittedDraft(undefined);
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
    if (source && extraOrderId && values.intakeExtras?.length) {
      body.intakeExtras = values.intakeExtras.map(extra => ({ ...extra, orderId: extraOrderId, weightG: String(extra.weightG) }));
    }
    // A new receipt with the same packages should have the same payload even if the list order has changed.
    if (!draft || !source) body.items.sort((a, b) => a.packageId.localeCompare(b.packageId));
    const fingerprint = JSON.stringify(body);
    let saved = submittedDraft?.fingerprint === fingerprint ? submittedDraft.receipt : undefined;
    if (!saved) {
      const result = await mutation.run('save-receipt', { locationId, id: draft?.id, version: draft?.version, editVisit: context.editVisit, ...body },
        key => draft ? hubApi.updateReceipt(locationId, draft.id, { ...body, version: draft.version }, key)
          : hubApi.createReceipt(locationId, { ...body, visitDraft: context.editVisit || undefined }, key),
        draft ? undefined : operatorId);
      if (!result.ok) {
        if (draft && result.status === 409) setNeedsRefresh(true);
        return;
      }
      saved = result.value;
    }
    if (!source && !context.editVisit) {
      // Keep the saved draft available if confirmation fails after the save succeeds.
      setSubmittedDraft({ receipt: saved, fingerprint });
      const { id, version } = saved;
      const result = await mutation.run('confirm-receipt', { id, warehouseId: locationId, version },
        key => hubApi.confirmReceipt(locationId, id, version, key), operatorId);
      if (!result.ok) {
        onSaved();
        return;
      }
    }
    onSaved();
    onClose();
  };
  return <Modal
    title={draft ? `Sửa phiếu ${draft.receiptNumber}` : source ? 'Kiểm đếm hàng vào kho nguồn' : 'Kiểm đếm hàng nhận từ chuyến'}
    open={!!context}
    width={820}
    className="warehouse-receipt-modal"
    maskClosable={false}
    closable={!busy}
    onCancel={() => { if (!busy) onClose(); }}
    footer={<div className="warehouse-receipt-footer">
      <Typography.Text type="secondary">{items?.length ?? context?.packages.length ?? 0} kiện trong phiếu</Typography.Text>
      <Space size={8}>
        <Button disabled={busy} onClick={onClose}>Đóng</Button>
        <Button type="primary" onClick={() => form.submit()} loading={mutation.saving} disabled={!canSave || busy}>
          {context?.editVisit ? 'Lưu kiểm đếm' : source ? 'Lưu phiếu kiểm đếm' : 'Xác nhận phiếu kiểm đếm'}
        </Button>
      </Space>
    </div>}
  >
    {context?.order && <dl className="warehouse-receipt-summary">
      <div><dt>Mã đơn</dt><dd>{context.order.orderNumber}</dd></div>
      <div><dt>Khách gửi</dt><dd>{context.order.customer.name}</dd></div>
      <div><dt>Kho lập phiếu</dt><dd>{warehouseName}</dd></div>
      {context.order.destinationWarehouseName && <div><dt>Kho đích</dt><dd>{context.order.destinationWarehouseName}</dd></div>}
    </dl>}
    {!source && <dl className="warehouse-receipt-summary">
      <div><dt>Mã đơn hàng</dt><dd>{orderNumbers.length
        ? orderNumbers.map(number => <div key={number}>{number}</div>)
        : 'Chưa có mã đơn hàng'}</dd></div>
      <div><dt>Kho lập phiếu</dt><dd>{warehouseName}</dd></div>
    </dl>}
    {blockedReason ? <Alert type="warning" showIcon message={blockedReason} /> : needsRefresh ?
      <Alert type="warning" showIcon message="Phiếu đã thay đổi. Tải bản mới để đối chiếu và giữ phần bạn đang nhập."
        description={refreshError || undefined} action={<Button loading={refreshing} onClick={refreshDraft}>Tải bản mới</Button>} /> :
      mutation.error && <Alert type="error" message={mutation.error}
        description={submittedDraft && 'Phiếu nháp đã được lưu. Bạn có thể xác nhận lại ngay tại đây.'} />}
    {overlappingEdits.length > 0 && <Alert type="warning" showIcon message="Hai người đã sửa cùng nội dung. Đối chiếu bản đã lưu với nội dung trong biểu mẫu trước khi lưu."
      description={<ul>{overlappingEdits.map(conflict => <li key={conflict}>{conflict}</li>)}</ul>}
      action={<Button onClick={() => setOverlappingEdits([])}>Đã đối chiếu</Button>} />}
    <Form form={form} layout="vertical" size="middle" onFinish={save} scrollToFirstError disabled={busy || !!blockedReason}
      onFinishFailed={({ errorFields }) => {
        const invalidItems = errorFields.flatMap(({ name }) => name[0] === 'items' && typeof name[1] === 'number' ? [name[1]] : []);
        if (invalidItems.length) setExpandedItems(current => [...new Set([...current, ...invalidItems])]);
      }}>
      {recoveryPackages.length > 0 && <Alert showIcon type="info" message="Có kiện đã được duyệt giữ tại kho. Chọn kết quả nhận giữ khi kiện đã được bàn giao." />}
      <Form.Item name="handedOverByName" label="Người bàn giao" rules={[{ required: hasRecovery, whitespace: true }]}
        extra={driverName && !context?.draft?.handedOverByName?.trim() ? 'Điền theo tài xế chính của chuyến. Sửa nếu người bàn giao thực tế khác.'
          : !draft && context?.order?.declaredSenderName?.trim() ? 'Điền theo bản khai. Sửa nếu người bàn giao thực tế khác.' : undefined}>
        <Input maxLength={150} placeholder="Họ tên người trực tiếp bàn giao" />
      </Form.Item>
      <Typography.Title level={5} className="warehouse-receipt-items-heading">Kiểm đếm từng kiện</Typography.Title>
      <Typography.Paragraph type="secondary">{source
        ? 'Chọn kết quả và tình trạng từng kiện. Để trống ô số đo khớp với bản khai của khách. Chỉ nhập ô có sai lệch hoặc chưa có số khai. Sau khi lưu, xác nhận ở tab Phiếu kiểm đếm.'
        : context?.editVisit ? 'Lưu kết quả kiểm đếm rồi xác nhận một lần ở cuối lượt ghé.'
          : 'Đối chiếu thực tế trước khi xác nhận. Kiện thường trên phiếu mới mặc định đã thực nhận và nguyên vẹn. Mở Chi tiết nếu có sai lệch.'}</Typography.Paragraph>
      {!source && unchecked > 0 && <Space wrap style={{ marginBottom: 12 }}>
        <Button disabled={!canSave || busy} onClick={countAllAsReceived}>Chọn tất cả kiện chưa kiểm đếm</Button>
        <Typography.Text type="secondary">Chỉ bấm khi các kiện còn lại đã thực nhận và nguyên vẹn.</Typography.Text>
      </Space>}
      <Form.List name="items">{fields => <>{fields.map(field => {
        const savedItem = refreshedDraft?.items[field.name];
        const info = savedItem ? savedItem.package ?? { id: savedItem.packageId, packageCode: savedItem.packageId } :
          context?.packages[field.name] ?? { id: '', packageCode: '' };
        return <ReceiptRow key={field.key} index={field.name} source={source} info={info} recovery={recoveryPackages.includes(info.id)}
          showOrderNumber={orderNumbers.length > 1}
          expanded={expandedItems.includes(field.name)} onToggle={() => setExpandedItems(current => current.includes(field.name)
            ? current.filter(index => index !== field.name) : [...current, field.name])} />;
      })}</>}</Form.List>
      {source && extraOrderId && !context?.order?.intakeSupplement && <Form.List name="intakeExtras">{(fields, { add, remove }) => <>
        {fields.map(field => <Card key={field.key} size="small" title="Kiện ngoài bản khai"
          extra={<Button type="text" danger onClick={() => remove(field.name)}>Bỏ kiện dư</Button>}>
          <Form.Item name={[field.name, 'description']} label="Mô tả kiện" rules={[{ required: true, whitespace: true }]}><Input maxLength={500} /></Form.Item>
          <Form.Item name={[field.name, 'condition']} label="Tình trạng" rules={[{ required: true }]}><Select options={[{ value: 'GOOD', label: 'Nguyên vẹn' }, { value: 'DAMAGED', label: 'Hư hỏng' }]} /></Form.Item>
          <Form.Item name={[field.name, 'cargoKind']} label="Loại kiện" rules={[{ required: true }]}><Select options={[{ value: 'STANDARD', label: 'Thông thường' }, { value: 'FRAGILE', label: 'Dễ vỡ' }, { value: 'FROZEN', label: 'Đông lạnh' }]} /></Form.Item>
          <Row gutter={12}>{([{ key: 'lengthMm', label: 'Dài (mm)' }, { key: 'widthMm', label: 'Rộng (mm)' }, { key: 'heightMm', label: 'Cao (mm)' }]).map(({ key, label }) =>
            <Col xs={12} md={6} key={key}><Form.Item name={[field.name, key]} label={label} rules={[{ required: true }]}><InputNumber min={1} max={2147483647} precision={0} /></Form.Item></Col>)}
            <Col xs={12} md={6}><Form.Item name={[field.name, 'weightG']} label="Khối lượng (g)" rules={[{ required: true, pattern: /^[1-9][0-9]{0,15}$/ }]}><InputNumber<string> stringMode min="1" precision={0} /></Form.Item></Col>
          </Row>
        </Card>)}
        <Button disabled={fields.length >= 50} onClick={() => add({ condition: 'GOOD' })}>Thêm kiện ngoài bản khai</Button>
      </>}</Form.List>}
      <Form.Item name="notes" label="Ghi chú phiếu"><Input.TextArea rows={2} maxLength={2000} /></Form.Item>
    </Form>
  </Modal>;
}
