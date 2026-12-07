import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Col, Descriptions, Empty, Form, Input, InputNumber, Modal, Popconfirm, Row, Space, Spin, Table, Tabs, Tag, Typography, Select } from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { hubApi, HubRouteFilters } from '../api/hub';
import ServiceRouteEffectivity from '../components/ServiceRouteEffectivity';
import HubNetworkConfig from '../components/HubNetworkConfig';
import { getRealtimeSocket } from '../api/realtime';
import { useAuth } from '../context/AuthContext';
import { HubDoorType, HubPage, InboundOrder, Receipt, ServiceRoute, Warehouse, WarehousePackage, WarehouseStop } from '../types/hub';
import { useHubMutation, useHubResource } from '../utils/useHubResource';
import { isCompanyAdmin } from '../utils/navigationAccess';
import WarehouseReceiptForm, { ReceiptContext } from '../components/WarehouseReceiptForm';
import WarehouseSelect from '../components/WarehouseSelect';

dayjs.extend(utc); dayjs.extend(timezone);
const required = [{ required: true, message: 'Vui lòng nhập thông tin' }];
function ResourceError({ error, reload }: { error: string; reload: () => void }) { return error ? <Alert type="error" showIcon message={error} action={<Button onClick={reload}>Thử lại</Button>} /> : null; }
function paging<T>(page: number, data: HubPage<T> | undefined, setPage: (n: number) => void) { return { current: page, pageSize: 25, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }; }

function WarehouseInventory({ warehouse }: { warehouse: Warehouse }) {
  const [page, setPage] = useState(1);
  const load = useCallback(() => hubApi.inventory(warehouse.id, page), [warehouse.id, page]);
  const r = useHubResource(load);
  return <><ResourceError error={r.error} reload={r.reload} /><Button onClick={r.reload}>Tải lại kiện tại kho</Button><Table<WarehousePackage> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 700 }} columns={[
    { title: 'Mã kiện', dataIndex: 'packageCode' }, { title: 'Trạng thái', dataIndex: 'status', render: status => status === 'RETURN_HELD' ? 'Đang giữ để đối soát' : status }, { title: 'Khối lượng (g)', dataIndex: 'weightG' }, { title: 'Kích thước (mm)', render: (_, p) => `${p.lengthMm} × ${p.widthMm} × ${p.heightMm}` },
  ]} /></>;
}
function WarehouseInbound({ warehouse, canReceive, onReceipt }: { warehouse: Warehouse; canReceive: boolean; onReceipt: (context: ReceiptContext) => void }) {
  const [page, setPage] = useState(1), [chosen, setChosen] = useState<InboundOrder>(), [keys, setKeys] = useState<React.Key[]>([]);
  const load = useCallback(() => hubApi.inbound(warehouse.id, page), [warehouse.id, page]);
  const r = useHubResource(load);
  return <><ResourceError error={r.error} reload={r.reload} /><Button onClick={r.reload}>Tải lại hàng chờ nhận</Button><Table<InboundOrder> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 600 }} columns={[
    { title: 'Yêu cầu', dataIndex: 'orderNumber' }, { title: 'Khách gửi', render: (_, o) => o.customer.name }, { title: 'Kiện chưa tiếp nhận', render: (_, o) => o.packages.length },
    ...(canReceive ? [{ title: 'Kiểm đếm', render: (_: unknown, o: InboundOrder) => <Button onClick={() => { setChosen(o); setKeys([]); }}>Chọn kiện lập phiếu nhận</Button> }] : []),
  ]} />
    <Modal title="Chọn các kiện đang được bàn giao" open={!!chosen} width={850} onCancel={() => setChosen(undefined)} okText="Lập phiếu kiểm đếm" okButtonProps={{ disabled: !keys.length || keys.length > 500 }} onOk={() => { if (!chosen) return; onReceipt({ packages: chosen.packages.filter(p => keys.includes(p.id)) }); setChosen(undefined); }}>
      <Typography.Paragraph>{keys.length} kiện đã chọn (tối đa 500 kiện / phiếu). Có thể tiếp nhận nhiều phiếu cho cùng yêu cầu.</Typography.Paragraph>
      <Table<WarehousePackage> rowKey="id" size="small" dataSource={chosen?.packages ?? []} pagination={{ pageSize: 25 }} rowSelection={{ selectedRowKeys: keys, preserveSelectedRowKeys: true, onChange: setKeys }} columns={[{ title: 'Mã kiện', dataIndex: 'packageCode' }, { title: 'Bản khai (mm / g)', render: (_, p) => `${p.declaredLengthMm} × ${p.declaredWidthMm} × ${p.declaredHeightMm} / ${p.declaredWeightG}` }]} />
    </Modal>
  </>;
}
const stopLabels: Record<string, string> = { DEPOT_START: 'Kho xuất phát', PICKUP: 'Lấy hàng', DELIVERY: 'Giao hàng', DEPOT_END: 'Điểm kết thúc' };

function WarehouseStops({ warehouse, canReceive, canRelease, canConfirmMilestones, onReceipt }: { warehouse: Warehouse; canReceive: boolean; canRelease: boolean; canConfirmMilestones: boolean; onReceipt: (context: ReceiptContext) => void }) {
  const { message } = App.useApp();
  const [page, setPage] = useState(1);
  const load = useCallback(() => hubApi.stops(warehouse.id, page), [warehouse.id, page]);
  const r = useHubResource(load), mutation = useHubMutation();
  const loadPackages = async (stop: WarehouseStop) => {
    const result = await mutation.run('warehouse-load', { warehouseId: warehouse.id, stopId: stop.id, version: stop.trip.version }, key => hubApi.load(warehouse.id, stop.id, stop.trip.version, key));
    if (result.ok) { r.reload(); void message.success('Đã xác nhận xuất kiện lên xe'); }
  };
  const confirmMilestone = async (stop: WarehouseStop, action: 'arrive' | 'depart') => {
    const { id: tripId, version } = stop.trip;
    const result = await mutation.run(action, { locationId: warehouse.id, tripId, stopId: stop.id, version },
      key => hubApi.milestone(warehouse.id, tripId, stop.id, action, version, key));
    if (result.ok) { r.reload(); void message.success(action === 'arrive' ? 'Đã xác nhận xe đến kho' : 'Đã xác nhận xe rời kho'); }
  };
  const receiveCancelled = async (stop: WarehouseStop, orderId: string) => {
    const version = stop.trip.version;
    const result = await mutation.run('cancellation-unload', { warehouseId: warehouse.id, stopId: stop.id, orderId, version },
      key => hubApi.confirmCancellationUnload(warehouse.id, stop.id, orderId, version, key));
    if (result.ok) { r.reload(); void message.success('Đã xác nhận kho nhận lại kiện'); }
  };
  return <><ResourceError error={r.error || mutation.error} reload={r.reload} /><Alert type="info" message="Xác nhận xe đến kho trước khi giao nhận. Chỉ xác nhận xe rời kho sau khi hoàn tất bàn giao." /><Button onClick={r.reload}>Tải lại chuyến tại kho</Button>
    <Table<WarehouseStop> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 950 }} columns={[
      { title: 'Chuyến', render: (_, s) => <>{s.trip.tripNumber}<br /><Tag>{s.trip.status}</Tag>
        {s.trip.hubRelayLeg && <Tag color="blue">{s.trip.hubRelayLeg === 'INBOUND' ? 'Chặng đến kho trung chuyển' : 'Chặng từ kho trung chuyển'}</Tag>}</> },
      { title: 'Điểm kho', render: (_, s) => <>{stopLabels[s.stopType] ?? s.stopType}<br /><Tag>{s.status}</Tag></> },
      { title: 'Đến và rời kho', render: (_, s) => <>
        <div>Kế hoạch đến {s.plannedArrivalTime ? new Date(s.plannedArrivalTime).toLocaleString('vi-VN') : 'chưa có'}</div>
        <div>Thực đến {s.actualArrivalTime ? new Date(s.actualArrivalTime).toLocaleString('vi-VN') : 'chưa xác nhận'}</div>
        {s.actualDepartureTime && <div>Thực rời {new Date(s.actualDepartureTime).toLocaleString('vi-VN')}</div>}
      </> },
      { title: 'Nhiệm vụ', render: (_, s) => <>{s.tasks.filter(t => t.action === 'LOAD').length} kiện lấy / {s.tasks.filter(t => t.action === 'UNLOAD').length} kiện giao</> },
      ...(canReceive || canRelease ? [{ title: 'Thao tác kho', render: (_: unknown, s: WarehouseStop) => <Space wrap>
        {canConfirmMilestones && ['DISPATCHED', 'IN_PROGRESS'].includes(s.trip.status) && !s.actualArrivalTime &&
          <Popconfirm title="Xe đã đến đúng điểm dừng tại kho?" disabled={mutation.saving} okText="Xác nhận" onConfirm={() => confirmMilestone(s, 'arrive')}>
            <Button disabled={mutation.saving}>Xác nhận xe đến</Button>
          </Popconfirm>}
        {canConfirmMilestones && canReceive && s.cancellations?.map(c => <Popconfirm key={c.orderId} title={`Đã dỡ và nhận lại đủ kiện của đơn ${c.orderNumber}?`}
          description={<div><strong>Thứ tự dỡ kiện đã kiểm tra</strong><ol>{c.packageCodes.map(code => <li key={code}>{code}</li>)}</ol></div>}
          okText="Xác nhận nhận lại" disabled={mutation.saving} onConfirm={() => receiveCancelled(s, c.orderId)}>
          <Button disabled={mutation.saving}>Nhận lại kiện · {c.orderNumber}</Button>
        </Popconfirm>)}
        {canConfirmMilestones && !s.cancellations?.length && ['DISPATCHED', 'IN_PROGRESS'].includes(s.trip.status) && s.actualArrivalTime && !s.actualDepartureTime && s.stopType !== 'DEPOT_END' && s.status === 'COMPLETED' &&
          <Popconfirm title="Xe đã rời kho sau khi hoàn tất bàn giao?" disabled={mutation.saving} okText="Xác nhận" onConfirm={() => confirmMilestone(s, 'depart')}>
            <Button disabled={mutation.saving}>Xác nhận xe rời</Button>
          </Popconfirm>}
        {canRelease && !s.cancellations?.length && s.tasks.some(t => t.action === 'LOAD' && t.actualQuantity === null) && <Popconfirm title="Đã xếp đủ các kiện theo bố trí được duyệt?" okText="Xác nhận đã xuất" onConfirm={() => loadPackages(s)} disabled={!s.actualArrivalTime || !!s.actualDepartureTime || mutation.saving || !['DISPATCHED','IN_PROGRESS'].includes(s.trip.status)}><Button disabled={!s.actualArrivalTime || !!s.actualDepartureTime || mutation.saving || !['DISPATCHED','IN_PROGRESS'].includes(s.trip.status)}>Xác nhận xuất kiện</Button></Popconfirm>}
        {canReceive && s.tasks.some(t => t.action === 'UNLOAD' && t.actualQuantity !== 1) && <Button disabled={!s.actualArrivalTime || !!s.actualDepartureTime || s.trip.status !== 'IN_PROGRESS'} onClick={() => onReceipt({ stop: s, packages: s.tasks.filter(t => t.action === 'UNLOAD' && t.actualQuantity !== 1).flatMap(t => t.package ? [t.package] : []) })}>Lập phiếu nhận từ chuyến</Button>}
      </Space> }] : []),
    ]} />
  </>;
}
function WarehouseReceipts({ warehouse, canReceive, onReceipt }: { warehouse: Warehouse; canReceive: boolean; onReceipt: (context: ReceiptContext) => void }) {
  const { message, modal } = App.useApp();
  const [page, setPage] = useState(1), [cancelling, setCancelling] = useState<Receipt>();
  const [form] = Form.useForm<{ reason: string }>();
  const load = useCallback(() => hubApi.receipts(warehouse.id, page), [warehouse.id, page]);
  const r = useHubResource(load), mutation = useHubMutation();
  const confirm = async (receipt: Receipt) => {
    const result = await mutation.run('confirm-receipt', { id: receipt.id, warehouseId: warehouse.id, version: receipt.version }, key => hubApi.confirmReceipt(warehouse.id, receipt.id, receipt.version, key));
    if (result.ok) { r.reload(); void message.success('Đã xác nhận thực nhận tại kho'); }
  };
  return <><ResourceError error={r.error || mutation.error} reload={r.reload} /><Button onClick={r.reload}>Tải lại phiếu</Button><Table<Receipt> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 900 }} expandable={{ expandedRowRender: receipt => <Table<Receipt['items'][number]> rowKey="packageId" size="small" pagination={false} dataSource={receipt.items} scroll={{ x: 700 }} columns={[
    { title: 'ID kiện', dataIndex: 'packageId' }, { title: 'Kiểm đếm', dataIndex: 'result', render: value => value === 'RETURNED_TO_WAREHOUSE' ? 'Kho nhận giữ' : value }, { title: 'Tình trạng', dataIndex: 'condition' }, { title: 'Số đo thực tế (mm / g)', render: (_, i) => i.measuredLengthMm ? `${i.measuredLengthMm} × ${i.measuredWidthMm} × ${i.measuredHeightMm} / ${i.measuredWeightG}` : '—' }, { title: 'Lý do', dataIndex: 'discrepancyReason' },
  ]} /> }} columns={[
    { title: 'Số phiếu', dataIndex: 'receiptNumber' }, { title: 'Nguồn nhận', render: (_, r) => r.receiptType === 'FROM_SHIPPER' ? 'Người gửi bàn giao' : 'Chuyến liên kho' }, { title: 'Trạng thái', render: (_, r) => <Tag color={r.status === 'CONFIRMED' ? 'green' : 'default'}>{r.status}</Tag> }, { title: 'Kiện', render: (_, r) => r.items.length },
    ...(canReceive ? [{ title: 'Thao tác', render: (_: unknown, receipt: Receipt) => receipt.status === 'DRAFT' && <Space wrap>
      <Button disabled={mutation.saving} onClick={() => onReceipt({ draft: receipt, packages: receipt.items.map(i => ({ id: i.packageId, packageCode: i.packageId })) })}>Sửa kiểm đếm</Button>
      <Button type="primary" disabled={mutation.saving || receipt.items.some(i => i.result === 'PENDING')} onClick={() => modal.confirm({ title: 'Xác nhận số kiện và tình trạng đã kiểm đếm?', content: 'Phiếu đã xác nhận không được sửa; hệ thống chuyển vị trí kiện theo kết quả thực nhận.', okText: 'Xác nhận thực nhận', cancelText: 'Quay lại', onOk: () => confirm(receipt) })}>Xác nhận phiếu</Button>
      <Button danger disabled={mutation.saving} onClick={() => { setCancelling(receipt); form.resetFields(); mutation.clearError(); }}>Hủy phiếu nháp</Button>
    </Space> }] : []),
  ]} />
    <Modal title="Hủy phiếu nháp" open={!!cancelling} footer={null} onCancel={() => { if (!mutation.saving) setCancelling(undefined); }}><ResourceError error={mutation.error} reload={r.reload} /><Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async v => {
      if (!cancelling) return;
      const body = { warehouseId: warehouse.id, id: cancelling.id, version: cancelling.version, reason: v.reason };
      const result = await mutation.run('cancel-receipt', body, key => hubApi.cancelReceipt(warehouse.id, cancelling.id, cancelling.version, v.reason, key));
      if (result.ok) { setCancelling(undefined); r.reload(); }
    }}><Form.Item name="reason" label="Lý do hủy phiếu" rules={[...required, { whitespace: true, max: 2000 }]}><Input.TextArea /></Form.Item><Button htmlType="submit" danger loading={mutation.saving}>Xác nhận hủy phiếu</Button></Form></Modal>
  </>;
}
function WarehouseVehicleCheckIn({ warehouse }: { warehouse: Warehouse }) {
  const [vehicleId, setVehicleId] = useState<string>(), [page, setPage] = useState(1);
  const load = useCallback(() => hubApi.warehouseVehicles(warehouse.id, page), [warehouse.id, page]);
  const r = useHubResource(load), mutation = useHubMutation();
  return <Card title="Xác nhận xe có mặt tại kho đỗ" size="small"><ResourceError error={r.error || mutation.error} reload={r.reload} /><Space wrap>
    <Select aria-label="Xe tại kho" value={vehicleId} loading={r.loading} style={{ minWidth: 240 }} placeholder="Chọn xe thực tế có mặt" options={r.data?.items.map(v => ({ value: v.id, label: v.plateNumber }))} onChange={setVehicleId} />
    <Popconfirm title="Xe này thực sự có mặt tại kho đỗ?" description="Đây là xác nhận vận hành của nhân viên kho, không phải mẫu GPS." onConfirm={async () => {
      const v = r.data?.items.find(v => v.id === vehicleId); if (!v) return;
      const result = await mutation.run('vehicle-check-in', { locationId: warehouse.id, vehicleId: v.id, expectedUpdatedAt: v.updatedAt }, key => hubApi.checkIn(warehouse.id, v.id, v.updatedAt, key));
      if (result.ok) r.reload();
    }}><Button disabled={!vehicleId || mutation.saving}>Xác nhận xe tại kho</Button></Popconfirm><Button onClick={r.reload}>Tải lại xe</Button>
  </Space><Space><Button disabled={page <= 1} onClick={() => { setPage(p => p - 1); setVehicleId(undefined); }}>Xe: trước</Button><span>Trang {page}</span><Button disabled={!r.data || page * 25 >= r.data.total} onClick={() => { setPage(p => p + 1); setVehicleId(undefined); }}>Xe: sau</Button></Space><Typography.Paragraph type="secondary">Chỉ xác nhận xe đã có mặt. Không dùng chức năng này để giả lập xe quay về hoặc bỏ qua chuyến đang chạy.</Typography.Paragraph></Card>;
}
function WarehouseOperations({ warehouse }: { warehouse: Warehouse }) {
  const { can, user } = useAuth();
  const scope = { branchId: warehouse.managingBranchId, locationId: warehouse.id };
  const canReceive = can('warehouses.receive', scope);
  const canRelease = can('warehouses.release', scope);
  const canConfirmMilestones = canRelease && !!user?.grants.some(g => g.role === 'WAREHOUSE_OPERATOR' &&
    g.scopeType === 'LOCATION' && g.branchId === warehouse.managingBranchId && g.locationId === warehouse.id && g.permissions.includes('warehouses.release'));
  const [receipt, setReceipt] = useState<ReceiptContext>(), [revision, setRevision] = useState(0), [tab, setTab] = useState('inbound');
  useEffect(() => {
    const socket = getRealtimeSocket(), refresh = () => setRevision(n => n + 1), join = () => { socket?.emit('join:location', warehouse.id); refresh(); };
    if (socket?.connected) join(); socket?.on('connect', join); socket?.on('warehouse:updated', refresh); socket?.on('hub:order-updated', refresh);
    return () => { socket?.off('connect', join); socket?.off('warehouse:updated', refresh); socket?.off('hub:order-updated', refresh); };
  }, [warehouse.id]);
  return <Card title={`${warehouse.code} — ${warehouse.name}`}><Typography.Paragraph>{warehouse.address}</Typography.Paragraph>
    {canRelease && <WarehouseVehicleCheckIn warehouse={warehouse} />}
    <Tabs key={revision} activeKey={tab} onChange={setTab} destroyOnHidden items={[
      { key: 'inbound', label: 'Người gửi bàn giao', children: <WarehouseInbound warehouse={warehouse} canReceive={canReceive} onReceipt={setReceipt} /> },
      { key: 'packages', label: 'Kiện tại kho', children: <WarehouseInventory warehouse={warehouse} /> },
      { key: 'stops', label: 'Chuyến tại kho', children: <WarehouseStops warehouse={warehouse} canReceive={canReceive} canRelease={canRelease} canConfirmMilestones={canConfirmMilestones} onReceipt={setReceipt} /> },
      { key: 'receipts', label: 'Phiếu kiểm đếm', children: <WarehouseReceipts warehouse={warehouse} canReceive={canReceive} onReceipt={setReceipt} /> },
    ]} />
    {canReceive && <WarehouseReceiptForm key={receipt?.draft?.id ?? receipt?.stop?.id ?? receipt?.packages.map(p => p.id).join(',') ?? 'closed'} locationId={warehouse.id} context={receipt} onClose={() => setReceipt(undefined)} onSaved={() => setRevision(n => n + 1)} />}
  </Card>;
}

type CreateWarehouseValues = { branchId: string; code: string; name: string; address: string; provinceCode: string; latitude: number; longitude: number; workStartTime: string; workEndTime: string };
type RouteValues = { sourceLocationId: string; destinationLocationId: string; effectiveFrom: string; effectiveTo?: string };
function VehicleDoorSettings() {
  const [editing, setEditing] = useState<HubDoorType>();
  const load = useCallback(() => hubApi.doorTypes(), []);
  const r = useHubResource(load), mutation = useHubMutation();
  const [form] = Form.useForm<{ rearDoorWidthMm: number; rearDoorHeightMm: number }>();
  return <><Alert type="info" message="Cần số đo cửa sau thực tế để kiểm tra đường xếp/dỡ. Để trống nghĩa là chưa biết; không tự lấy kích thước thùng thay kích thước cửa." />
    <ResourceError error={r.error} reload={r.reload} /><Button onClick={r.reload}>Tải lại kích thước cửa</Button><Table<HubDoorType> rowKey="id" dataSource={r.data ?? []} loading={r.loading} pagination={{ pageSize: 25 }} columns={[
      { title: 'Loại xe', render: (_, t) => `${t.code} — ${t.name}` }, { title: 'Thùng rộng / cao (mm)', render: (_, t) => `${t.widthCm * 10} / ${t.heightCm * 10}` },
      { title: 'Cửa rộng / cao (mm)', render: (_, t) => `${t.rearDoorWidthMm ?? 'Chưa biết'} / ${t.rearDoorHeightMm ?? 'Chưa biết'}` },
      { title: 'Cấu hình', render: (_, t) => <Button onClick={() => { mutation.clearError(); form.resetFields(); form.setFieldsValue({ rearDoorWidthMm: t.rearDoorWidthMm ?? undefined, rearDoorHeightMm: t.rearDoorHeightMm ?? undefined }); setEditing(t); }}>Sửa số đo cửa</Button> },
    ]} />
    <Modal title="Kích thước thông thủy cửa sau" open={!!editing} footer={null} onCancel={() => { if (!mutation.saving) setEditing(undefined); }}><ResourceError error={mutation.error} reload={r.reload} /><Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async values => {
      if (!editing) return;
      const body = { ...values, expectedUpdatedAt: editing.updatedAt };
      const result = await mutation.run('vehicle-door', { typeId: editing.id, ...body }, key => hubApi.door(editing.id, body, key));
      if (result.ok) { setEditing(undefined); r.reload(); }
    }}><Form.Item name="rearDoorWidthMm" label="Rộng cửa sau (mm)" rules={required}><InputNumber min={1} max={editing ? editing.widthCm * 10 : undefined} precision={0} /></Form.Item><Form.Item name="rearDoorHeightMm" label="Cao cửa sau (mm)" rules={required}><InputNumber min={1} max={editing ? editing.heightCm * 10 : undefined} precision={0} /></Form.Item><Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu số đo cửa</Button></Form></Modal>
  </>;
}
function ServiceRoutes() {
  const { can } = useAuth(); const [page, setPage] = useState(1), [open, setOpen] = useState(false); const [form] = Form.useForm<RouteValues>();
  const [status, setStatus] = useState<HubRouteFilters['status']>('current'), [editing, setEditing] = useState<ServiceRoute>();
  const load = useCallback(() => hubApi.routes(page, { status }), [page, status]); const r = useHubResource(load), mutation = useHubMutation();
  return <><ServiceRouteEffectivity route={editing} close={() => setEditing(undefined)} saved={r.reload} />
    {can('warehouses.manage') && <Select aria-label="Lọc hiệu lực tuyến" style={{ width: 220 }} value={status} onChange={value => { setStatus(value); setPage(1); }} options={[
      { value: 'current', label: 'Đang hiệu lực' }, { value: 'all', label: 'Tất cả tuyến' }, { value: 'scheduled', label: 'Sắp hiệu lực' }, { value: 'inactive', label: 'Đã ngừng' }, { value: 'expired', label: 'Hết thời hạn' },
    ]} />}
    <Space><Button onClick={r.reload}>Tải lại tuyến</Button>{can('warehouses.manage') && <Button onClick={() => { form.resetFields(); setOpen(true); mutation.clearError(); }}>Thêm tuyến phục vụ</Button>}</Space><ResourceError error={r.error} reload={r.reload} />
    <Table<ServiceRoute> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} columns={[...(can('warehouses.manage') ? [{ title: 'Quản lý hiệu lực', render: (_: unknown, route: ServiceRoute) => <Button disabled={!route.updatedAt} onClick={() => setEditing(route)}>Đổi hiệu lực</Button> }] : []), { title: 'Trạng thái', render: (_, route) => route.active ? 'Cho phép sử dụng' : 'Đã ngừng' }, { title: 'Kho nguồn (ID)', dataIndex: 'sourceLocationId' }, { title: 'Kho đích (ID)', dataIndex: 'destinationLocationId' }, { title: 'Hiệu lực từ', render: (_, r) => new Date(r.effectiveFrom).toLocaleString('vi-VN') }, { title: 'Đến trước', render: (_, r) => r.effectiveTo ? new Date(r.effectiveTo).toLocaleString('vi-VN') : 'Chưa có ngày kết thúc' }]} scroll={{ x: 900 }} />
    <Modal title="Khai báo tuyến phục vụ có hướng" open={open} footer={null} onCancel={() => { if (!mutation.saving) setOpen(false); }}><ResourceError error={mutation.error} reload={r.reload} /><Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async v => {
      const body = { sourceLocationId: v.sourceLocationId, destinationLocationId: v.destinationLocationId, effectiveFrom: dayjs.tz(v.effectiveFrom, 'Asia/Ho_Chi_Minh').toISOString(), ...(v.effectiveTo ? { effectiveTo: dayjs.tz(v.effectiveTo, 'Asia/Ho_Chi_Minh').toISOString() } : {}) };
      const result = await mutation.run('create-route', body, key => hubApi.createRoute(body, key)); if (result.ok) { setOpen(false); r.reload(); }
    }}><Form.Item name="sourceLocationId" label="Kho nguồn" rules={required}><WarehouseSelect label="Kho nguồn tuyến" /></Form.Item><Form.Item name="destinationLocationId" label="Kho đích" rules={required}><WarehouseSelect label="Kho đích tuyến" /></Form.Item><Form.Item name="effectiveFrom" label="Hiệu lực từ (giờ Việt Nam)" rules={required}><Input type="datetime-local" /></Form.Item><Form.Item name="effectiveTo" label="Đến trước (giờ Việt Nam)"><Input type="datetime-local" /></Form.Item><Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu tuyến phục vụ</Button></Form></Modal>
  </>;
}
export default function WarehousesPage() {
  const { can, user, branchId } = useAuth();
  const [page, setPage] = useState(1), [selected, setSelected] = useState<Warehouse>(), [open, setOpen] = useState(false);
  const load = useCallback(() => hubApi.warehouses(page), [page]); const r = useHubResource(load), mutation = useHubMutation();
  const [form] = Form.useForm<CreateWarehouseValues>();
  if (!can('warehouses.read')) return <Alert type="warning" message="Bạn chưa được cấp quyền kho" />;
  const warehouseGrants = user?.grants.filter(g => g.permissions.includes('warehouses.read') &&
    (g.scopeType === 'COMPANY' || !branchId || g.branchId === branchId)) ?? [];
  const locationOnly = warehouseGrants.length > 0 && warehouseGrants.every(g => g.scopeType === 'LOCATION');
  const admin = isCompanyAdmin(user);
  const operating = !admin && (can('warehouses.receive') || can('warehouses.release'));
  const warehouseIds = new Set(warehouseGrants.map(g => g.locationId));
  const singleWarehouse = !admin && locationOnly && warehouseIds.size === 1;
  const assignedWarehouse = singleWarehouse ? r.data?.items.find(w => warehouseIds.has(w.id) && w.active !== false) : undefined;
  return <main id="main-content" className="tms-page" style={{ padding: 20 }}>
    <Typography.Title level={2}>{admin ? 'Kho và tuyến phục vụ' : operating ? 'Kho & giao nhận kiện' : 'Tra cứu kho'}</Typography.Title>
    {singleWarehouse ? <>
      <ResourceError error={r.error} reload={r.reload} />
      {r.loading && !assignedWarehouse && <Spin aria-label="Đang tải kho được cấp" />}
      {!r.loading && !r.error && !assignedWarehouse && <Empty description="Chưa có kho được cấp đang hoạt động" />}
      {assignedWarehouse && <WarehouseOperations key={assignedWarehouse.id} warehouse={assignedWarehouse} />}
    </> :
    <Tabs items={[{ key: 'operations', label: admin ? 'Danh sách kho' : 'Kho vận hành', children: <>
      <Space><Button onClick={r.reload} loading={r.loading}>Tải lại danh sách kho</Button>{can('warehouses.manage') && <Button type="primary" onClick={() => { form.resetFields(); setOpen(true); mutation.clearError(); }}>Thêm kho vận tải</Button>}</Space>
      <ResourceError error={r.error || mutation.error} reload={r.reload} />
      <Table<Warehouse> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 750 }} columns={[
        { title: 'Mã kho', dataIndex: 'code' }, { title: 'Tên kho', dataIndex: 'name' }, { title: 'Địa chỉ', dataIndex: 'address' },
        { title: 'Mã tỉnh', dataIndex: 'provinceCode' }, { title: 'Trạng thái', render: (_, w) => <Tag>{w.active === false ? 'Ngừng hoạt động' : 'Hoạt động'}</Tag> },
        { title: admin ? 'Cấu hình' : 'Vận hành', render: (_, w) =>
          <Button disabled={!admin && w.active === false} onClick={() => setSelected(w)}>{admin ? 'Xem cấu hình kho' : 'Mở kho'}</Button> },
      ]} />
      {selected && (admin ? <Card size="small" title={`${selected.code} — ${selected.name}`} extra={<Button onClick={() => setSelected(undefined)}>Đóng</Button>}>
        <Descriptions size="small" column={{ xs: 1, md: 2 }} items={[
          { key: 'branch', label: 'Chi nhánh quản lý', children: user?.branches.find(branch => branch.id === selected.managingBranchId)?.name ?? '—' },
          { key: 'address', label: 'Địa chỉ', children: selected.address },
          { key: 'hours', label: 'Giờ phục vụ', children: selected.workStartTime && selected.workEndTime ? `${selected.workStartTime} – ${selected.workEndTime}` : 'Chưa ghi nhận' },
          { key: 'coordinates', label: 'Tọa độ', children: `${selected.latitude}, ${selected.longitude}` },
        ]} />
      </Card> : <WarehouseOperations key={selected.id} warehouse={selected} />)}
    </> }, ...(!locationOnly ? [{ key: 'routes', label: 'Tuyến phục vụ toàn mạng', children: <ServiceRoutes /> }] : []), ...(can('warehouses.manage') ? [{ key: 'doors', label: 'Cửa xe & xếp dỡ', children: <VehicleDoorSettings /> }] : []), ...(can('warehouses.manage') && can('branches.manage') ? [{ key: 'network-config', label: 'Miền & mã tỉnh', children: <HubNetworkConfig /> }] : [])]} />}
    <Modal title="Thêm kho vận tải" open={open} footer={null} onCancel={() => { if (!mutation.saving) setOpen(false); }}><ResourceError error={mutation.error} reload={r.reload} /><Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async v => {
      const result = await mutation.run('create-warehouse', v, key => hubApi.createWarehouse(v, key)); if (result.ok) { setOpen(false); setSelected(result.value); r.reload(); }
    }}><Form.Item name="branchId" label="Chi nhánh quản lý" rules={required}><Select options={user?.branches.filter(b => can('warehouses.manage', { branchId: b.id })).map(b => ({ value: b.id, label: b.name }))} /></Form.Item>
      {(['code','name','address','provinceCode'] as const).map((key, i) => <Form.Item key={key} name={key} label={['Mã kho (chữ hoa, số, _ hoặc -)','Tên kho','Địa chỉ kho','Mã tỉnh'][i]} rules={[...required, ...(key === 'code' ? [{ pattern: /^[A-Z0-9_-]{2,40}$/, message: 'Mã kho cần 2–40 chữ hoa, số, _ hoặc -' }] : [])]}><Input maxLength={key === 'address' ? 1000 : key === 'provinceCode' ? 20 : 200} /></Form.Item>)}
      <Row gutter={12}><Col span={12}><Form.Item name="latitude" label="Vĩ độ" rules={required}><InputNumber min={-90} max={90} /></Form.Item></Col><Col span={12}><Form.Item name="longitude" label="Kinh độ" rules={required}><InputNumber min={-180} max={180} /></Form.Item></Col></Row>
      <Row gutter={12}><Col span={12}><Form.Item name="workStartTime" label="Giờ mở kho" rules={required}><Input type="time" /></Form.Item></Col><Col span={12}><Form.Item name="workEndTime" label="Giờ đóng kho" rules={required}><Input type="time" /></Form.Item></Col></Row><Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu kho vận tải</Button>
    </Form></Modal>
  </main>;
}
