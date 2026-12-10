import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, App, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Tag, Typography } from 'antd';
import type { FormInstance } from 'antd';
import axios from 'axios';
import dayjs, { Dayjs } from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { apiErrorMessage, branchesApi, ordersApi } from '../api/client';
import CustomerSelect from '../components/CustomerSelect';
import { useAuth } from '../context/AuthContext';
import type { Branch, Order } from '../types';
import type { OrderInput, OrderLineInput, StopInput } from '../types/orders';
import PackageFields, { blankPackage } from '../components/PackageFields';
import { isFloorRotationLocked } from '../utils/weightBalance';
import { isCompanyAdmin } from '../utils/navigationAccess';
import { MapLocationPickerModal } from '../components/MapLocationPickerModal';
import { OrderDetailDrawer } from '../components/OrderDetailDrawer';
import { CancelOrderModal } from '../components/CancelOrderModal';
dayjs.extend(utc); dayjs.extend(timezone);
const TZ = 'Asia/Ho_Chi_Minh';
interface FormStop extends Omit<StopInput, 'windowStart' | 'windowEnd'> { windowStart?: Dayjs | null; windowEnd?: Dayjs | null }
interface FormValues extends Omit<OrderInput, 'stops'> { stops: FormStop[] }

const required = [{ required: true, message: 'Vui lòng nhập trường này' }];
// Preserve the stored instant when editing unrelated fields, including milliseconds.
const dateValue = (value?: string | null) => value ? dayjs(dayjs(value).tz(TZ).format('YYYY-MM-DDTHH:mm:ss.SSS')) : null;
const isoValue = (value?: Dayjs | null) => value ? dayjs.tz(value.format('YYYY-MM-DDTHH:mm:ss.SSS'), TZ).toISOString() : null;
function showFieldErrors(error: unknown, form: FormInstance<FormValues>) {
  if (!axios.isAxiosError(error)) return;
  const entries: unknown = error.response?.data?.fieldErrors;
  if (!Array.isArray(entries)) return;
  const fields = entries.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== 'object' || !('field' in entry) || !('message' in entry) || typeof entry.field !== 'string' || typeof entry.message !== 'string') return [];
    if (!/^(branchId|customerId|notes|items|stops)(\.[a-zA-Z0-9]+)*$/.test(entry.field)) return [];
    // API paths are runtime strings; Ant Design encodes known form paths as a tuple union.
    type FieldName = Parameters<FormInstance<FormValues>['setFields']>[0][number]['name'];
    const name = entry.field.split('.').map(p => /^\d+$/.test(p) ? Number(p) : p) as FieldName;
    return [{ name, errors: [entry.message] }];
  });
  form.setFields(fields);
  if (fields[0]?.name) form.scrollToField(fields[0].name, { block: 'center' });
}
const OrdersPage: React.FC<{ readOnly?: boolean }> = ({ readOnly = false }) => {
  const { message, modal } = App.useApp();
  const { can, user, branchId, setBranchId } = useAuth();
  const adminLookup = readOnly && isCompanyAdmin(user);
  const [rows, setRows] = useState<Order[]>([]), [total, setTotal] = useState(0);
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState(''), [status, setStatus] = useState<string>();
  const [loading, setLoading] = useState(false), [saving, setSaving] = useState(false);
  const [error, setError] = useState(''), [saveError, setSaveError] = useState('');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [open, setOpen] = useState(false), [editing, setEditing] = useState<Order | null>(null), [detail, setDetail] = useState<Order | null>(null);
  const [mapStop, setMapStop] = useState<number | null>(null);
  const [cancelling, setCancelling] = useState<Order | null>(null);
  const [form] = Form.useForm<FormValues>();
  const formBranch = Form.useWatch('branchId', form);
  const busy = useRef(false), request = useRef(0);
  const command = useRef<{ payload: string; key: string }>();
  const confirmCommand = useRef<{ id: string; version: number; key: string }>();
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('order');
    let disposed = false;
    if (id) void ordersApi.getOne(id).then(o => { if (!disposed) setDetail(o); }).catch(e => { if (!disposed) setError(apiErrorMessage(e)); });
    return () => { disposed = true; };
  }, [branchId]);
  const fetchRows = useCallback(async () => {
    const seq = ++request.current; setLoading(true); setError('');
    try {
      const data = await ordersApi.list({ branchId, page, pageSize, status, search: search || undefined });
      if (seq === request.current) { setRows(data.items); setTotal(data.total); }
    } catch (e) { if (seq === request.current && !axios.isCancel(e)) { setRows([]); setError(apiErrorMessage(e)); } }
    finally { if (seq === request.current) setLoading(false); }
  }, [branchId, page, pageSize, status, search]);
  useEffect(() => {
    const requestRef = request;
    void fetchRows();
    return () => { requestRef.current++; };
  }, [fetchRows]);
  useEffect(() => {
    let live = true;
    void branchesApi.getAll().then(b => { if (live) setBranches(b.data); }).catch(e => { if (live && !axios.isCancel(e)) setError(apiErrorMessage(e)); });
    return () => { live = false; };
  }, [branchId]);
  const beginCreate = () => {
    setEditing(null); setSaveError(''); command.current = undefined; form.resetFields();
    form.setFieldsValue({ branchId: branchId ?? (branches.length === 1 ? branches[0].id : undefined), stops: [{ type: 'PICKUP', serviceDurationMinutes: 20 }, { type: 'DELIVERY', serviceDurationMinutes: 20 }], items: [{ description: '', packageType: 'CARTON', packages: [blankPackage()] }] });
    setOpen(true);
  };
  const beginEdit = async (order: Order) => {
    try {
      const current = await ordersApi.getOne(order.id); setEditing(current); setDetail(null); setSaveError(''); command.current = undefined; form.resetFields();
      form.setFieldsValue({ branchId: current.branchId, customerId: current.customerId, notes: current.notes,
        stops: current.stops.map(s => ({ ...s, windowStart: dateValue(s.windowStart), windowEnd: dateValue(s.windowEnd) })),
        items: current.items.map(i => ({ id: i.id, description: i.description, packageType: i.packageType, sku: i.sku, packages: i.packages.length ? i.packages.map(p => ({ id: p.id, lengthMm: p.lengthMm, widthMm: p.widthMm, heightMm: p.heightMm, weightG: p.weightG, cargoKind: p.cargoKind === 'UNCLASSIFIED' ? undefined : p.cargoKind, allowUpperTier: p.allowUpperTier, noTopLoadRequested: p.noTopLoadRequested, maxTopLoadG: p.maxTopLoadG, allowedOrientations: p.allowedOrientations ?? undefined })) : [blankPackage()] })),
      }); setOpen(true);
    } catch (e) { message.error(apiErrorMessage(e)); }
  };
  const save = async (values: FormValues) => {
    if (busy.current) return;
    busy.current = true; setSaving(true); setSaveError('');
    const input: OrderInput = {
      branchId: values.branchId, customerId: values.customerId, notes: values.notes,
      stops: values.stops.map(s => ({ id: s.id, type: s.type, address: s.address, latitude: s.latitude, longitude: s.longitude, contactName: s.contactName, contactPhone: s.contactPhone, serviceDurationMinutes: s.serviceDurationMinutes, windowStart: isoValue(s.windowStart), windowEnd: isoValue(s.windowEnd) })),
      items: values.items.map(i => ({ id: i.id, sku: i.sku, description: i.description, packageType: i.packageType, packages: i.packages.map(p => ({
        id: p.id, lengthMm: p.lengthMm, widthMm: p.widthMm, heightMm: p.heightMm, weightG: String(p.weightG), cargoKind: p.cargoKind,
        allowUpperTier: p.cargoKind === 'STANDARD' && !!p.allowUpperTier,
        noTopLoadRequested: p.cargoKind === 'STANDARD' && !!p.noTopLoadRequested,
        maxTopLoadG: p.cargoKind === 'STANDARD' ? p.maxTopLoadG ?? null : null,
        allowedOrientations: isFloorRotationLocked(p.allowedOrientations) ? ['LWH'] : null,
      })) })),
    };
    const payload = JSON.stringify({ id: editing?.id, version: editing?.version, ...input });
    if (!command.current || command.current.payload !== payload) command.current = { payload, key: crypto.randomUUID() };
    try {
      const saved = editing ? await ordersApi.update(editing.id, { ...input, version: editing.version }, command.current.key) : await ordersApi.create(input, command.current.key);
      setOpen(false); setDetail(saved); command.current = undefined; message.success('Đã lưu đơn trên server'); void fetchRows();
    } catch (e) { setSaveError(apiErrorMessage(e)); showFieldErrors(e, form); }
    finally { busy.current = false; setSaving(false); }
  };
  const confirm = async (order: Order, acceptedProtectionFeeVnd?: number) => {
    if (busy.current) return;
    busy.current = true; setSaving(true); setError('');
    if (confirmCommand.current?.id !== order.id || confirmCommand.current.version !== order.version) confirmCommand.current = { id: order.id, version: order.version, key: crypto.randomUUID() };
    try {
      const saved = await ordersApi.confirm(order.id, order.version, confirmCommand.current.key, acceptedProtectionFeeVnd);
      setDetail(saved); confirmCommand.current = undefined; message.success('Đã xác nhận đơn để điều phối'); void fetchRows();
    } catch (e) { setError(apiErrorMessage(e)); message.error(apiErrorMessage(e)); }
    finally { busy.current = false; setSaving(false); }
  };
  const requestConfirmation = (order: Order) => {
    const fee = order.protectionFeeVnd ?? 0;
    if (!fee) { void confirm(order); return; }
    modal.confirm({
      title: 'Xác nhận phụ phí bảo vệ kiện',
      content: `Đơn ${order.orderNumber} có phụ phí ${fee.toLocaleString('vi-VN')} ₫. Chỉ xác nhận sau khi khách đã đồng ý mức phí này.`,
      okText: 'Đã đồng ý và xác nhận', cancelText: 'Quay lại', onOk: () => confirm(order, fee),
    });
  };
  const canEdit = (o: Order) => !readOnly && o.transportMode !== 'HUB_TO_HUB' && can('orders.write') && ['DRAFT', 'CONFIRMED'].includes(o.status);
  if (!can('orders.read')) return <Alert type="warning" showIcon message="Bạn không có quyền xem đơn hàng" />;
  return <Space direction="vertical" size="middle" style={{ width: '100%', padding: 16, boxSizing: 'border-box' }}>
    <Typography.Title level={2}>{adminLookup ? 'Tra cứu đơn vận tải' : 'Quản lý đơn hàng'}</Typography.Title>
    {!adminLookup && <Typography.Text>Quản lý từng kiện; lịch giao do điều phối tối ưu. Phạt trễ tính từ ngày đặt theo cấu hình chi nhánh.</Typography.Text>}
    <Space wrap>
      {!readOnly && can('orders.write') && <Button type="primary" onClick={beginCreate}>Tạo đơn nháp</Button>}
      <Button onClick={() => void fetchRows()} loading={loading}>Tải lại</Button>
      <Input.Search placeholder="Tìm mã đơn hoặc khách" aria-label="Tìm đơn" allowClear onSearch={v => { setSearch(v); setPage(1); }} style={{ width: 240 }} />
      {(user?.companyScope || (user?.branches.length ?? 0) > 1) && <Select aria-label="Lọc chi nhánh" placeholder="Chi nhánh" allowClear value={branchId} onChange={id => { setBranchId(id); setPage(1); }} style={{ minWidth: 180 }} options={user?.branches.map(b => ({ value: b.id, label: b.name }))} />}
      <Select aria-label="Lọc trạng thái" placeholder="Trạng thái" allowClear value={status} onChange={v => { setStatus(v); setPage(1); }} style={{ width: 160 }} options={['DRAFT','CONFIRMED','ASSIGNED','IN_TRANSIT','COMPLETED','CANCELLED'].map(value => ({ value, label: value }))} />
    </Space>
    {error && <Alert type="error" showIcon message={error} action={<Button onClick={() => void fetchRows()}>Thử lại</Button>} />}
    <Table<Order> rowKey="id" loading={loading} dataSource={rows} scroll={{ x: 1000 }} locale={{ emptyText: 'Chưa có đơn phù hợp' }} pagination={{ current: page, pageSize, total, showSizeChanger: true, onChange: (p, size) => { setPage(p); setPageSize(size); } }} columns={[
      { title: 'Mã đơn', dataIndex: 'orderNumber', width: 240, render: (v: string) => <Typography.Text style={{ overflowWrap: 'anywhere' }}>{v}</Typography.Text> },
      { title: 'Khách / Chi nhánh', render: (_, o) => <>{o.customer.name}<br />{o.branch?.name}</> },
      { title: 'Trạng thái', render: (_, o) => <><Tag>{o.status}</Tag>{o.packageDataStatus === 'LEGACY_REVIEW' && <Tag color="orange">Cần đối soát kiện</Tag>}</> },
      { title: 'Tổng đã lưu', render: (_, o) => <>{o.totalPackages} kiện<br />{o.totalWeightKg} kg · {o.totalVolumeM3} m³</> },
      { title: 'Thao tác', render: (_, o) => <Space wrap><Button onClick={() => void ordersApi.getOne(o.id).then(setDetail).catch(e => message.error(apiErrorMessage(e)))}>Chi tiết</Button>{canEdit(o) && <Button onClick={() => void beginEdit(o)}>Sửa</Button>}{o.status === 'DRAFT' && canEdit(o) && <Button disabled={o.packageDataStatus !== 'COMPLETE'} loading={saving} onClick={() => requestConfirmation(o)}>Xác nhận</Button>}</Space> },
    ]} />
    <Modal title={editing ? `Sửa đơn ${editing.orderNumber}` : 'Tạo đơn nháp'} open={open} width={1100} style={{ top: 24, maxWidth: 'calc(100vw - 24px)' }} styles={{ body: { maxHeight: 'calc(100dvh - 140px)', overflowY: 'auto' } }} onCancel={() => { if (!saving) setOpen(false); }} maskClosable={false} footer={null}>
      {saveError && <Alert type="error" showIcon message={saveError} style={{ marginBottom: 16 }} />}
      {editing?.packageDataStatus === 'LEGACY_REVIEW' && <Alert type="warning" showIcon message="Đơn cũ cần đối soát: nhập số đo thực tế từng kiện; không tự chia tổng khối lượng" description={editing.items.map(i => `${i.description}: ${i.quantity} kiện, số cũ ${i.weightKg} kg, ${i.lengthCm} × ${i.widthCm} × ${i.heightCm} cm`).join('; ')} />}
      <Form<FormValues> form={form} layout="vertical" onFinish={values => void save(values)} disabled={saving} scrollToFirstError>
        <Row gutter={16}><Col xs={24} sm={12}><Form.Item name="branchId" label="Chi nhánh quản lý" rules={required}><Select disabled={!!editing} onChange={() => form.setFieldValue('customerId', undefined)} options={branches.map(b => ({ value: b.id, label: b.name }))} /></Form.Item></Col>
          <Col xs={24} sm={12}><Form.Item name="customerId" label="Khách hàng" rules={required}><CustomerSelect branchId={formBranch} disabled={saving} /></Form.Item></Col></Row>
        <Form.List name="stops">{fields => fields.map((field, i) => <Card key={field.key} title={i === 0 ? 'Điểm lấy hàng' : 'Điểm giao hàng'} style={{ marginBottom: 16 }}>
          <Form.Item name={[field.name, 'id']} hidden><Input /></Form.Item>
          <Form.Item name={[field.name, 'type']} hidden><Input /></Form.Item>
          <Form.Item name={[field.name, 'address']} label="Địa chỉ" rules={required}><Input /></Form.Item>
          <Button onClick={() => setMapStop(field.name)}>Chọn {i === 0 ? 'điểm lấy' : 'điểm giao'} trên Mapbox</Button>
          <Row gutter={16}><Col xs={12}><Form.Item name={[field.name, 'latitude']} label="Vĩ độ" rules={required}><InputNumber min={-90} max={90} style={{ width: '100%' }} /></Form.Item></Col><Col xs={12}><Form.Item name={[field.name, 'longitude']} label="Kinh độ" rules={required}><InputNumber min={-180} max={180} style={{ width: '100%' }} /></Form.Item></Col></Row>
          <Row gutter={16}><Col xs={24} sm={12}><Form.Item name={[field.name, 'contactName']} label="Người liên hệ" rules={required}><Input /></Form.Item></Col><Col xs={24} sm={12}><Form.Item name={[field.name, 'contactPhone']} label="Điện thoại" rules={required}><Input /></Form.Item></Col></Row>
          <Typography.Paragraph type="secondary">{i === 0 ? 'Điểm lấy hàng: Hàng sẵn sàng tại kho/cửa hàng. Giờ xe ghé lấy sẽ do hệ thống tự động tối ưu theo lộ trình.' : 'Không cần chọn hạn giao. Hệ thống cân đối chi phí vận chuyển và phạt trễ sau khoảng miễn phạt của chi nhánh.'}</Typography.Paragraph>
          <Form.Item name={[field.name, 'serviceDurationMinutes']} label="Thời gian phục vụ (phút)" rules={required}><InputNumber min={0} precision={0} /></Form.Item>
        </Card>)}</Form.List>
        <Form.List name="items" rules={[{ validator: async (_, value: OrderLineInput[]) => { if (!value?.length) throw new Error('Cần ít nhất một dòng hàng'); } }]}>{(fields, { add, remove }, { errors }) => <>
          {fields.map((field, i) => <Card title={`Dòng hàng ${i + 1}`} key={field.key} style={{ marginBottom: 16 }} extra={<Button danger onClick={() => remove(field.name)}>Xóa dòng {i + 1}</Button>}>
            <Form.Item name={[field.name, 'id']} hidden><Input /></Form.Item>
            <Row gutter={16}><Col xs={24} sm={16}><Form.Item name={[field.name, 'description']} label="Mô tả hàng" rules={required}><Input maxLength={500} /></Form.Item></Col><Col xs={24} sm={8}><Form.Item name={[field.name, 'packageType']} label="Kiểu đóng gói" rules={required}><Select options={['CARTON','PALLET','CRATE','BAG'].map(value => ({ value, label: value }))} /></Form.Item></Col></Row>
            <Form.Item name={[field.name, 'sku']} label="SKU (tùy chọn)"><Input /></Form.Item>
            <PackageFields index={field.name} maxPackages={5_000} />
          </Card>)}
          <Form.ErrorList errors={errors} /><Button onClick={() => add({ description: '', packageType: 'CARTON', packages: [blankPackage()] })}>Thêm dòng hàng</Button>
        </>}</Form.List>
        <Form.Item name="notes" label="Ghi chú" style={{ marginTop: 16 }}><Input.TextArea maxLength={5000} /></Form.Item>
        <Space wrap><Button type="primary" htmlType="submit" loading={saving}>{editing ? 'Lưu thay đổi' : 'Lưu nháp'}</Button><Button disabled={saving} onClick={() => setOpen(false)}>Đóng</Button></Space>
      </Form>
    </Modal>
    <MapLocationPickerModal manualAddress open={mapStop !== null} onCancel={() => setMapStop(null)} initialLocation={mapStop !== null ? form.getFieldValue(['stops', mapStop]) : undefined} onSelectLocation={location => { if (mapStop !== null) for (const key of ['address', 'latitude', 'longitude'] as const) form.setFieldValue(['stops', mapStop, key], location[key]); setMapStop(null); }} />
    <OrderDetailDrawer open={!!detail} order={detail} onClose={() => setDetail(null)} onEdit={detail && canEdit(detail) ? o => void beginEdit(o) : undefined} onCancelOrder={detail && canEdit(detail) && detail.cancellationAllowed ? o => { setDetail(null); setCancelling(o); } : undefined} />
    {cancelling && <CancelOrderModal key={cancelling.id} order={cancelling} onClose={() => { setDetail(cancelling); setCancelling(null); }} onReload={o => { setDetail(o); setCancelling(null); void fetchRows(); }} onSaved={o => { setDetail(o); setCancelling(null); void fetchRows(); }} />}
  </Space>;
};
export default OrdersPage;
