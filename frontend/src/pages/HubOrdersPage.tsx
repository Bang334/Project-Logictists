import { useCallback, useEffect, useState } from 'react';
import { ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { Alert, App, Button, Card, Col, Form, Input, InputNumber, Modal, Row, Select, Space, Table, Tag, Typography } from 'antd';
import { hubApi, HubOrderFilters, HubReviewFields } from '../api/hub';
import { getRealtimeSocket } from '../api/realtime';
import { useAuth } from '../context/AuthContext';
import { HubOrder, HubOrderInput, HubReadyOrder } from '../types/hub';
import { useHubMutation, useHubResource } from '../utils/useHubResource';
import { prepareHubOrderItems } from '../utils/hubOrderItems';
import { isCompanyAdmin } from '../utils/navigationAccess';
import AssignedWarehouseSelect from '../components/AssignedWarehouseSelect';
import WarehouseSelect from '../components/WarehouseSelect';
import CustomerSelect from '../components/CustomerSelect';
import PackageFields, { blankPackage } from '../components/PackageFields';
import { OrderDetailDrawer } from '../components/OrderDetailDrawer';
import { HubReadyOrderDrawer, readyWarehouseLabel } from '../components/HubReadyOrderDrawer';
import HubRelayTracking from '../components/HubRelayTracking';
import './HubOrdersPage.css';

const required = [{ required: true, message: 'Vui lòng nhập thông tin' }];
const reviewLabels: Record<string, string> = { SUBMITTED: 'Chờ duyệt yêu cầu', NEEDS_INFORMATION: 'Cần bổ sung', APPROVED: 'Đã duyệt yêu cầu', REJECTED: 'Đã từ chối' };
const intakeLabels = { AWAITING_QUOTE: 'Chờ gửi cước đối soát', AWAITING_CUSTOMER: 'Chờ khách xử lý chênh lệch',
  AWAITING_SUPPLEMENT: 'Chờ bổ sung kiện', AWAITING_FINAL_QUOTE: 'Đủ kiện · Chờ gửi cước cuối',
  AWAITING_FINAL_CUSTOMER: 'Chờ khách xác nhận cước cuối', ACCEPTED: 'Đã xác nhận đối soát', CANCELLED: 'Đã hủy khi đối soát' };

export default function HubOrdersPage() {
  const { can, branchId, user } = useAuth();
  const { message } = App.useApp();
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(25), [ready, setReady] = useState(false);
  const [filters, setFilters] = useState<HubOrderFilters>({}), [filterForm] = Form.useForm<HubOrderFilters>();
  const stableLoad = useCallback(async () => ready
    ? { ready: true, page: await hubApi.ready(page, pageSize, filters) }
    : { ready: false, page: await hubApi.orders(page, pageSize, filters) }, [page, pageSize, ready, filters]);
  const [backgroundRevision, setBackgroundRevision] = useState(0);
  const resource = useHubResource(stableLoad, backgroundRevision), mutation = useHubMutation();
  const currentPage = resource.data?.ready === ready ? resource.data.page : undefined;
  const reload = resource.reload;
  const [editing, setEditing] = useState<HubOrder>(), [detail, setDetail] = useState<HubOrder>();
  const [readyDetail, setReadyDetail] = useState<HubReadyOrder | null>(null);
  const [trackingRelay, setTrackingRelay] = useState<HubOrder>();
  const [reviewing, setReviewing] = useState<HubOrder>(), [cancelling, setCancelling] = useState<HubOrder>();
  const [quoting, setQuoting] = useState<HubOrder>();
  const [quoteForm] = Form.useForm<{ amountVnd: number }>();
  const [form] = Form.useForm<HubOrderInput>(), [reviewForm] = Form.useForm<HubReviewFields>(), [cancelForm] = Form.useForm<{ reason: string }>();
  const reviewDecision = Form.useWatch('decision', reviewForm);
  const reviewId = reviewing?.id;
  const counterReview = reviewing?.hubCounterAutoReceipt === true;
  const loadWarehouseOptions = useCallback(async () => reviewId && !counterReview ? hubApi.warehouseOptions(reviewId) : undefined, [reviewId, counterReview]);
  const warehouseOptions = useHubResource(loadWarehouseOptions);
  const options = warehouseOptions.data?.version === reviewing?.version ? warehouseOptions.data : undefined;
  const sourceReplacementId = Form.useWatch('sourceReplacementId', reviewForm);
  const destinationReplacementId = Form.useWatch('destinationReplacementId', reviewForm);
  const replacingWarehouse = reviewDecision === 'APPROVED' && !!options && (options.source.full || options.destination.full);
  const quoteVersion = reviewDecision === 'APPROVED' && options && (!options.source.full || sourceReplacementId) &&
    (!options.destination.full || destinationReplacementId) ? options.version : undefined;
  const loadWarehouseQuote = useCallback(async () => {
    if (!reviewId || quoteVersion === undefined) return;
    const quote = await hubApi.warehouseQuote(reviewId, { version: quoteVersion, sourceReplacementId, destinationReplacementId });
    return { ...quote, reviewId, quoteVersion, sourceReplacementId, destinationReplacementId };
  }, [reviewId, quoteVersion, sourceReplacementId, destinationReplacementId]);
  const warehouseQuote = useHubResource(loadWarehouseQuote);
  const currentQuote = warehouseQuote.data?.reviewId === reviewId && warehouseQuote.data?.quoteVersion === quoteVersion &&
    warehouseQuote.data?.sourceReplacementId === sourceReplacementId && warehouseQuote.data?.destinationReplacementId === destinationReplacementId
    ? warehouseQuote.data : undefined;
  useEffect(() => {
    if (!currentQuote) return;
    const savedEstimate = reviewing?.reviewStatus === 'APPROVED' && !sourceReplacementId && !destinationReplacementId
      ? reviewing.hubEstimatedAmountVnd : undefined;
    reviewForm.setFieldValue('estimatedAmountVnd', savedEstimate ?? currentQuote.amountVnd ?? undefined);
  }, [currentQuote, reviewForm, reviewing, sourceReplacementId, destinationReplacementId]);
  useEffect(() => {
    const socket = getRealtimeSocket();
    let timer: number | undefined;
    const refresh = () => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => {
        timer = undefined;
        setBackgroundRevision(value => value + 1);
      }, 500);
    };
    const join = () => { if (branchId) socket?.emit('join:branch', branchId); };
    const reconnect = () => { join(); refresh(); };
    if (socket?.connected) join();
    socket?.on('connect', reconnect);
    socket?.on('hub:order-updated', refresh);
    socket?.on('hub:planning-queue-updated', refresh);
    return () => {
      window.clearTimeout(timer);
      socket?.off('connect', reconnect);
      socket?.off('hub:order-updated', refresh);
      socket?.off('hub:planning-queue-updated', refresh);
    };
  }, [branchId]);
  const begin = async (order: HubOrder) => {
    mutation.clearError(); form.resetFields();
    const result = await mutation.run('read-order', { id: order.id }, () => hubApi.order(order.id));
    if (!result.ok) return;
    const current = result.value, pickup = current.stops.find(s => s.type === 'PICKUP'), delivery = current.stops.find(s => s.type === 'DELIVERY');
    setEditing(current);
    form.setFieldsValue({ customerId: current.customerId, sourceLocationId: pickup?.locationId ?? undefined, destinationLocationId: delivery?.locationId ?? undefined, relayLocationId: current.hubRelayLocationId,
      sender: { name: pickup?.contactName ?? '', phone: pickup?.contactPhone ?? '', email: pickup?.contactEmail ?? undefined },
      recipient: { name: delivery?.contactName ?? '', phone: delivery?.contactPhone ?? '', email: delivery?.contactEmail ?? undefined },
      pickupServiceDurationMinutes: pickup?.serviceDurationMinutes, deliveryServiceDurationMinutes: delivery?.serviceDurationMinutes, notes: current.notes,
      items: current.items.map(i => ({ id: i.id, sku: i.sku, description: i.description, packageType: i.packageType, packages: i.packages.map(p => ({ ...p, allowedOrientations: p.allowedOrientations ?? undefined })) })) });
  };
  const save = async (values: HubOrderInput) => {
    if (!editing) return;
    const body = { ...values, relayLocationId: values.relayLocationId ?? null, version: editing.version,
      items: prepareHubOrderItems(values.items) };
    const result = await mutation.run('save-hub-order', { id: editing.id, ...body }, key => hubApi.updateOrder(editing.id, body, key));
    if (result.ok) { setEditing(undefined); setDetail(result.value); resource.reload(); void message.success('Đã lưu yêu cầu liên kho'); }
  };
  const act = async (order: HubOrder, action: 'submit' | 'review' | 'cancel', fields: HubReviewFields & { reason?: string } = {}) => {
    const body = { version: order.version, ...fields };
    const result = await mutation.run(action, { id: order.id, ...body }, key => hubApi.orderAction(order.id, action, body, key));
    if (result.ok) {
      setReviewing(undefined); setCancelling(undefined); resource.reload();
      void message.success(action === 'cancel' ? result.value.hubCancellationPending
        ? 'Đã gửi yêu cầu hủy. Chờ kho nhận lại kiện.' : 'Đã hủy đơn hàng' : 'Đã cập nhật yêu cầu');
    }
  };
  const canWrite = (o: HubOrder) => !ready && can('orders.write', { branchId: o.branchId });
  const canCancel = (order: HubOrder) => canWrite(order) && !order.hubCancellationPending &&
      (!order.hubIntakeReview || order.hubIntakeReview.state === 'ACCEPTED') &&
      ['DRAFT', 'CONFIRMED', 'ASSIGNED'].includes(order.status);
  return <main id="main-content" className="tms-page">
    <header className="tms-page-header">
      <Typography.Title level={2}>{isCompanyAdmin(user) ? 'Duyệt đơn hàng' : 'Yêu cầu vận chuyển liên kho'}</Typography.Title>
      <div className="tms-page-actions">
        {can('trips.plan') && <Button type={ready ? 'primary' : 'default'} aria-pressed={ready} onClick={() => {
          filterForm.setFieldValue('warehouseReceiving', undefined);
          setFilters(current => ({ ...current, warehouseReceiving: undefined }));
          setReady(!ready); setDetail(undefined); setReadyDetail(null); setPage(1);
        }}>Đơn sẵn sàng toàn mạng</Button>}
        <Button icon={<ReloadOutlined />} onClick={resource.reload} loading={resource.loading}>Tải lại</Button>
      </div>
    </header>
    {(resource.error || mutation.error) && <Alert type="error" showIcon message={resource.error || mutation.error} action={<Button onClick={resource.reload}>Thử lại</Button>} />}
    <Card size="small" className="hub-order-filters">
      <Form form={filterForm} name="hub-order-filters" aria-label="Bộ lọc đơn hàng" layout="vertical" className="hub-order-filters__grid" onFinish={values => {
        const cleaned = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined && value !== ''));
        setFilters({ ...cleaned, createdFrom: values.createdFrom ? new Date(values.createdFrom + 'T00:00:00+07:00').toISOString() : undefined,
          createdTo: values.createdTo ? new Date(values.createdTo + 'T00:00:00+07:00').toISOString() : undefined }); setPage(1);
      }}>
        <Form.Item name="search" label="Tìm đơn" className={ready ? 'hub-order-filters__search hub-order-filters__search--ready' : 'hub-order-filters__search'}>
          <Input prefix={<SearchOutlined />} placeholder={ready ? 'Mã đơn' : 'Mã đơn hoặc tên khách'} allowClear />
        </Form.Item>
        <Form.Item name="status" label="Trạng thái"><Select aria-label="Trạng thái" placeholder="Tất cả" allowClear options={['DRAFT','CONFIRMED','ASSIGNED','IN_TRANSIT','COMPLETED','CANCELLED'].map(value => ({ value, label: value }))} /></Form.Item>
        <Form.Item name="reviewStatus" label="Duyệt yêu cầu"><Select aria-label="Duyệt yêu cầu" placeholder="Tất cả" allowClear options={Object.entries(reviewLabels).map(([value, label]) => ({ value, label }))} /></Form.Item>
        {!ready && <Form.Item name="warehouseReceiving" label="Tiếp nhận kho" preserve={false}>
          <Select aria-label="Tiếp nhận kho" placeholder="Tất cả" allowClear
            options={[{ value: 'FULL', label: 'Có kho đầy' }]} />
        </Form.Item>}
        <Form.Item name="sourceLocationId" label="Kho nguồn"><AssignedWarehouseSelect label="Lọc kho nguồn" /></Form.Item>
        <Form.Item name="destinationLocationId" label="Kho đích"><AssignedWarehouseSelect label="Lọc kho đích" /></Form.Item>
        <Form.Item name="createdFrom" label="Tạo từ ngày"><Input type="date" /></Form.Item>
        <Form.Item name="createdTo" label="Đến trước ngày"><Input type="date" /></Form.Item>
        <div className="hub-order-filters__actions">
          <Button onClick={() => { filterForm.resetFields(); setFilters({}); setPage(1); }}>Xóa bộ lọc</Button>
          <Button type="primary" htmlType="submit">Lọc đơn</Button>
        </div>
      </Form>
    </Card>
    <Table<HubOrder | HubReadyOrder> rowKey="id" loading={resource.loading} dataSource={currentPage?.items ?? []} scroll={{ x: 1000 }} locale={{ emptyText: 'Chưa có yêu cầu phù hợp' }} pagination={{ current: page, pageSize, total: currentPage?.total ?? 0, onChange: (p, size) => { setPage(p); setPageSize(size); } }} columns={[
      { title: ready ? 'Mã đơn' : 'Mã / khách hàng', render: (_, o) => 'packages' in o ? o.orderNumber : <>{o.orderNumber}<br />{o.customer.name}</> },
      { title: 'Kho nguồn → kho đích', render: (_, o) => 'packages' in o
        ? o.stops.map(s => <div key={s.id}>{s.type === 'PICKUP' ? 'Lấy' : 'Giao'}: {readyWarehouseLabel(s)}</div>)
        : o.stops.map(s => <div key={s.id}>{s.type === 'PICKUP' ? 'Lấy' : 'Giao'}: {s.address}{' '}
          {o.fullWarehouseStops?.includes(s.id) && <Tag color="gold">Kho đầy</Tag>}
        </div>) },
      { title: 'Xử lý', render: (_, o) => {
        if ('packages' in o) return <Tag color="green">READY</Tag>;
        const cancelled = o.status === 'CANCELLED';
        return <>
          {cancelled ? <Tag color="red">Đã hủy</Tag> : <Tag>{o.status}</Tag>}
          {!cancelled && o.packageDataStatus === 'INTAKE_REVIEW' && <Tag color="orange">Chờ đối soát kiện</Tag>}
          {o.hubCancellationPending && <Tag color="orange">Chờ kho nhận lại kiện</Tag>}
          {!cancelled && <Tag color={o.reviewStatus === 'APPROVED' ? 'green' : 'orange'}>{o.reviewStatus ? reviewLabels[o.reviewStatus] : 'Bản nháp'}</Tag>}
          {o.hubCounterAutoReceipt && <Tag>Đặt tại quầy</Tag>}
          {!cancelled && o.hubIntakeReview && <Tag color="gold">{
            o.hubIntakeReview.missingPackageIds.length > 0 && ['AWAITING_QUOTE', 'AWAITING_CUSTOMER'].includes(o.hubIntakeReview.state)
              ? 'Thiếu kiện · Chờ khách chọn bổ sung hoặc hủy' : intakeLabels[o.hubIntakeReview.state]
          }</Tag>}
          {o.reviewNote && <div>{o.reviewNote}</div>}
        </>;
      } },
      { title: 'Kiện', render: (_, o) => <>{o.totalPackages} kiện · {o.totalWeightKg} kg</> },
      ...(!ready ? [{ title: 'Thanh toán', render: (_: unknown, order: HubOrder | HubReadyOrder) =>
        'packages' in order || (order.hubEstimatedAmountVnd == null && order.hubFinalAmountVnd == null) ? '—' : order.hubPaidAt
          ? <Tag color="green">Đã thanh toán</Tag>
          : order.status === 'CONFIRMED' && <Tag color="orange">{order.hubFinalAmountVnd != null || order.hubIntakeReview?.state === 'ACCEPTED' ? 'Chờ kho xác nhận thanh toán' : 'Chờ bill cuối'}</Tag> }] : []),
      { title: 'Thao tác', render: (_, o) => 'packages' in o ? <Button onClick={() => setReadyDetail(o)}>Thông tin ghép chuyến</Button> : <Space wrap>
        <Button onClick={() => { void hubApi.order(o.id).then(setDetail).catch(() => { void message.error('Không đọc được yêu cầu trong phạm vi hiện tại'); }); }}>Chi tiết</Button>
        {o.hubRelayLocationId && <Button onClick={() => setTrackingRelay(o)}>Hành trình trung chuyển</Button>}
        {!o.hubAutomaticFreight && o.hubIntakeReview && !o.hubIntakeReview.damagedCount && !o.hubIntakeReview.missingPackageIds.length &&
          ['AWAITING_QUOTE', 'AWAITING_CUSTOMER', 'AWAITING_FINAL_QUOTE', 'AWAITING_FINAL_CUSTOMER'].includes(o.hubIntakeReview.state) &&
          canWrite(o) &&
          <Button onClick={() => { mutation.clearError(); quoteForm.resetFields(); quoteForm.setFieldsValue({ amountVnd: o.hubIntakeReview?.amountVnd ?? undefined }); setQuoting(o); }}>Gửi cước đối soát</Button>}
        {canWrite(o) && o.status === 'DRAFT' && <>
          {(!o.reviewStatus || o.reviewStatus === 'NEEDS_INFORMATION') && <><Button disabled={mutation.saving} onClick={() => void begin(o)}>Sửa bản khai</Button><Button disabled={mutation.saving} onClick={() => void act(o, 'submit')}>Gửi duyệt yêu cầu</Button></>}
          {o.reviewStatus === 'SUBMITTED' && (!o.hubCounterAutoReceipt || isCompanyAdmin(user)) &&
            <Button onClick={() => { reviewForm.resetFields(); mutation.clearError(); setReviewing(o); }}>Duyệt yêu cầu</Button>}
          {o.reviewStatus === 'APPROVED' && <><Tag color="gold">Chờ khách xác nhận trên app</Tag>
              {o.hubEstimatedAmountVnd != null && <Button onClick={() => {
                reviewForm.resetFields(); reviewForm.setFieldsValue({ decision: 'APPROVED', estimatedAmountVnd: o.hubEstimatedAmountVnd ?? undefined });
                mutation.clearError(); setReviewing(o);
              }}>Cập nhật phương án</Button>}</>}
        </>}
        {canCancel(o) && <Button danger onClick={() => { cancelForm.resetFields(); mutation.clearError(); setCancelling(o); }}>Hủy đơn</Button>}
      </Space> },
    ]} />
    <OrderDetailDrawer open={!ready && !!detail} order={ready ? null : detail ?? null} freight={detail} onClose={() => setDetail(undefined)}
      notice={detail && !!detail.fullWarehouseStops?.length && <Alert type="warning" showIcon message="Kho đang báo đầy"
        style={{ marginBottom: 12 }} description={detail.stops.filter(stop => detail.fullWarehouseStops?.includes(stop.id)).map(stop => {
          const reportedAt = stop.locationId ? detail.warehouseFullReportedAt?.[stop.locationId] : null;
          return <div key={stop.id}>{stop.type === 'PICKUP' ? 'Kho nguồn' : 'Kho đích'} · {stop.address}
            {reportedAt && ` · Báo đầy lúc ${new Date(reportedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`}
          </div>;
        })} />} />
    <HubReadyOrderDrawer order={ready ? readyDetail : null} onClose={() => setReadyDetail(null)} />
    <Modal title="Gửi cước đối soát cho khách" open={!!quoting} onCancel={() => { if (!mutation.saving) setQuoting(undefined); }} footer={null}>
      {quoting?.hubIntakeReview && <Typography.Paragraph>{quoting.orderNumber} · Đã nhận {quoting.hubIntakeReview.receivedCount}/{quoting.hubIntakeReview.declaredCount} kiện
        {quoting.hubIntakeReview.damagedCount > 0 && ` · ${quoting.hubIntakeReview.damagedCount} kiện hỏng`}</Typography.Paragraph>}
      {mutation.error && <Alert type="error" message={mutation.error} />}
      <Form form={quoteForm} layout="vertical" disabled={mutation.saving} onFinish={async ({ amountVnd }) => {
        if (!quoting) return;
        const body = { version: quoting.version, amountVnd };
        const result = await mutation.run('intake-quote', { id: quoting.id, ...body }, key => hubApi.quoteIntake(quoting.id, body, key));
        if (result.ok) { setQuoting(undefined); reload(); void message.success('Đã gửi cước đối soát cho khách'); }
      }}>
        <Form.Item name="amountVnd" label="Tổng cước khách phải trả (VND)" rules={[{ required: true, type: 'integer', min: 0, max: 999999999 }]}>
          <InputNumber min={0} max={999999999} precision={0} style={{ width: '100%' }} />
        </Form.Item>
        <Button type="primary" htmlType="submit" loading={mutation.saving}>Gửi cước</Button>
      </Form>
    </Modal>
    {trackingRelay && <HubRelayTracking order={trackingRelay} onClose={() => setTrackingRelay(undefined)} />}
    <Modal title={editing && `Sửa ${editing.orderNumber}`} open={!!editing} width={1000} footer={null} maskClosable={false} closable={!mutation.saving} onCancel={() => { if (!mutation.saving) setEditing(undefined); }}>
      {mutation.error && <Alert type="error" message={mutation.error} />}
      <Form form={form} layout="vertical" onFinish={save} disabled={mutation.saving}>
        <Row gutter={16}><Col xs={24} md={12}><Form.Item name="sourceLocationId" label="Kho nguồn" rules={required}><AssignedWarehouseSelect label="Kho nguồn" branchId={editing?.branchId} selectedLabel={editing?.stops.find(s => s.type === 'PICKUP')?.address} /></Form.Item></Col>
          <Col xs={24} md={12}><Form.Item name="destinationLocationId" label="Kho đích" dependencies={['sourceLocationId']} rules={[...required, { validator: (_, value: string) => value && value === form.getFieldValue('sourceLocationId') ? Promise.reject(new Error('Kho đích phải khác kho nguồn')) : Promise.resolve() }]}><AssignedWarehouseSelect label="Kho đích" selectedLabel={editing?.stops.find(s => s.type === 'DELIVERY')?.address} /></Form.Item></Col></Row>
        <Form.Item name="relayLocationId" label="Kho trung chuyển (nếu có)">
          <WarehouseSelect label="Kho trung chuyển" allowClear />
        </Form.Item>
        <Form.Item name="customerId" label="Khách hàng gửi" rules={required}><CustomerSelect branchId={editing?.branchId} disabled /></Form.Item>
        <Row gutter={16}>{(['sender','recipient'] as const).map((key, i) => <Col xs={24} md={12} key={key}><Card title={i ? 'Liên hệ bên nhận' : 'Liên hệ bên gửi'} size="small">
          <Form.Item name={[key,'name']} label="Họ tên" rules={[...required, { whitespace: true, max: 150 }]}><Input /></Form.Item>
          <Form.Item name={[key,'phone']} label="Số điện thoại" rules={[...required, { whitespace: true, max: 50 }]}><Input /></Form.Item>
          <Form.Item name={[key,'email']} label="Email" rules={[{ type: 'email', max: 254 }]}><Input /></Form.Item>
        </Card></Col>)}</Row>
        <Row gutter={16}>{(['pickupServiceDurationMinutes','deliveryServiceDurationMinutes'] as const).map((key, i) => <Col xs={24} md={12} key={key}><Form.Item name={key} label={i ? 'Thời gian dỡ tại kho đích (phút)' : 'Thời gian xếp tại kho nguồn (phút)'} rules={required}><InputNumber min={0} max={1440} precision={0} /></Form.Item></Col>)}</Row>
        <Form.List name="items" rules={[{ validator: async (_, rows: unknown[]) => { if (!rows?.length || rows.length > 100) throw new Error('Cần từ 1 đến 100 dòng hàng'); } }]}>{(fields, { add, remove }, { errors }) => <>
          {fields.map(field => <Card key={field.key} title={`Dòng hàng ${field.name + 1}`} extra={<Button danger onClick={() => remove(field.name)}>Xóa dòng</Button>} style={{ marginBottom: 12 }}>
            <Form.Item name={[field.name,'id']} hidden><Input /></Form.Item>
            <Form.Item name={[field.name,'description']} label="Mô tả hàng" rules={required}><Input maxLength={500} /></Form.Item>
            <Form.Item name={[field.name,'packageType']} label="Kiểu đóng gói" rules={required}><Input maxLength={50} /></Form.Item>
            <Form.Item name={[field.name,'sku']} label="Mã hàng (nếu có)"><Input maxLength={100} /></Form.Item><PackageFields index={field.name} />
          </Card>)}<Form.ErrorList errors={errors} /><Button onClick={() => add({ description: '', packageType: 'CARTON', packages: [blankPackage()] })}>Thêm dòng hàng</Button>
        </>}</Form.List>
        <Form.Item name="notes" label="Ghi chú"><Input.TextArea maxLength={5000} /></Form.Item>
        <Button type="primary" htmlType="submit" loading={mutation.saving}>Lưu bản khai liên kho</Button>
      </Form>
    </Modal>
    <Modal title={counterReview ? 'Duyệt đơn tại quầy' : 'Duyệt yêu cầu vận chuyển'} open={!!reviewing} footer={null} onCancel={() => { if (!mutation.saving) setReviewing(undefined); }}>
      {reviewing && <Space direction="vertical" size={2} style={{ marginBottom: 16 }}>
        {reviewing.stops.map(stop => <Typography.Text key={stop.id}>
          <strong>{stop.type === 'PICKUP' ? 'Kho nguồn' : 'Kho đích'}</strong> · {stop.address}
        </Typography.Text>)}
      </Space>}
      {mutation.error && <Alert type="error" message={mutation.error} />}
      {!counterReview && warehouseOptions.error && <Alert type="error" message={warehouseOptions.error} action={<Button onClick={warehouseOptions.reload}>Tải lại kho</Button>} />}
      {counterReview && <Alert showIcon type="info" message={`Duyệt xong, hệ thống xác nhận phiếu kiểm đếm ${reviewing?.totalPackages ?? 0} kiện theo bản khai tại quầy.`}
        description={reviewing?.hubEstimatedAmountVnd == null ? undefined : `Cước dự kiến ${reviewing.hubEstimatedAmountVnd.toLocaleString('vi-VN')} ₫. Kho sẽ ghi nhận thanh toán sau khi thu đủ tiền.`} />}
      <Form form={reviewForm} layout="vertical" disabled={mutation.saving} onFinish={values => {
        if (!reviewing) return;
        if (counterReview) {
          void act(reviewing, 'review', { decision: values.decision, note: values.note });
          return;
        }
        if (values.decision === 'APPROVED') {
          if (!currentQuote || warehouseQuote.loading || warehouseQuote.error) return;
          void act(reviewing, 'review', { ...values, expectedAutomaticAmountVnd: currentQuote?.amountVnd ?? undefined });
        }
        else void act(reviewing, 'review', { decision: values.decision, note: values.note });
      }}>
        <Form.Item name="decision" label="Quyết định" rules={required}><Select options={[
          { value: 'APPROVED', label: 'Thông tin đầy đủ — duyệt' },
          ...(!counterReview ? [{ value: 'NEEDS_INFORMATION', label: 'Yêu cầu bổ sung' }] : []),
          { value: 'REJECTED', label: 'Từ chối yêu cầu' },
        ]} /></Form.Item>
        {!counterReview && reviewDecision === 'APPROVED' && options && <>
          <Typography.Paragraph>Kho nguồn {options.source.full ? 'đang đầy' : 'đang tiếp nhận'} · Kho đích {options.destination.full ? 'đang đầy' : 'đang tiếp nhận'}</Typography.Paragraph>
          {([{ name: 'sourceReplacementId', label: 'Kho nguồn thay thế', end: options.source },
            { name: 'destinationReplacementId', label: 'Kho đích thay thế', end: options.destination }] as const)
            .filter(field => field.end.full).map(field => <Form.Item key={field.name} name={field.name} label={field.label} rules={required} preserve={false}
              extra={!field.end.options.length && (options.hasRequestedAddresses
                ? 'Chưa có kho thay thế trong 20 km đường bộ. Giữ yêu cầu chờ xử lý và kiểm tra lại khi kho mở tiếp nhận.'
                : 'Khách cần bổ sung địa chỉ gửi hoặc nhận để tìm kho thay thế.')}>
              <Select placeholder="Chọn kho trong phạm vi 20 km" allowClear disabled={!field.end.options.length}
                onChange={() => reviewForm.setFieldValue('estimatedAmountVnd', undefined)}
                options={field.end.options.map(option => ({ value: option.id, label: `${option.code} · ${option.name} · ${(option.distanceMeters / 1000).toFixed(1)} km` }))}
                notFoundContent="Chưa tìm được kho phù hợp" />
            </Form.Item>)}
          {quoteVersion !== undefined && warehouseQuote.loading && <Typography.Paragraph>Đang tính cước dự kiến…</Typography.Paragraph>}
          {quoteVersion !== undefined && warehouseQuote.error && <Alert type="error" message={warehouseQuote.error} action={<Button onClick={warehouseQuote.reload}>Tính lại cước</Button>} />}
          {currentQuote?.amountVnd != null && <Alert type="info" showIcon
            message={`Cước dự kiến ${currentQuote.amountVnd.toLocaleString('vi-VN')} ₫`} />}
          {currentQuote?.amountVnd === null && <Alert type="warning" showIcon
            message="Tuyến chưa có đủ dữ liệu biểu cước để tự tính." />}
          {currentQuote && <Form.Item name="estimatedAmountVnd" label="Cước dự kiến gửi khách (VND)" preserve={false}
            extra="Cước chính thức được tính theo số đo trên phiếu kiểm đếm đã xác nhận và biểu cước áp dụng."
            rules={[{ required: replacingWarehouse || options.hasRequestedAddresses, type: 'integer', min: 0, max: 999999999 }]}>
            <InputNumber min={0} max={999999999} precision={0} style={{ width: '100%' }} />
          </Form.Item>}
        </>}
        <Form.Item name="note" label="Lý do / thông tin cần bổ sung" dependencies={['decision']} rules={[{ validator: (_, value: string) => reviewForm.getFieldValue('decision') !== 'APPROVED' && !value?.trim() ? Promise.reject(new Error('Cần ghi lý do hoặc thông tin thiếu')) : Promise.resolve() }]}><Input.TextArea maxLength={2000} /></Form.Item>
        <Button htmlType="submit" type="primary" loading={mutation.saving || (!counterReview && reviewDecision === 'APPROVED' && warehouseOptions.loading)}
          disabled={!counterReview && reviewDecision === 'APPROVED' && (!options || !currentQuote || warehouseQuote.loading || !!warehouseQuote.error)}>
          {counterReview && reviewDecision === 'APPROVED' ? 'Duyệt và xác nhận kiểm đếm' : replacingWarehouse ? 'Gửi phương án cho khách' : 'Lưu quyết định'}
        </Button>
      </Form>
    </Modal>
    <Modal title="Hủy đơn trước khi xe rời kho" open={!!cancelling} footer={null} onCancel={() => { if (!mutation.saving) setCancelling(undefined); }}>
      {cancelling?.items.some(item => item.packages.some(pkg => pkg.status === 'LOADED')) &&
        <Alert showIcon type="warning" message="Kho cần dỡ và nhận lại đủ kiện trên xe trước khi hoàn tất hủy." />}
      {mutation.error && <Alert type="error" message={mutation.error} />}<Form form={cancelForm} layout="vertical" disabled={mutation.saving} onFinish={v => { if (cancelling) void act(cancelling, 'cancel', v); }}><Form.Item name="reason" label="Lý do hủy" rules={[...required, { whitespace: true, max: 2000 }]}><Input.TextArea /></Form.Item><Button htmlType="submit" danger loading={mutation.saving}>Gửi yêu cầu hủy</Button></Form>
    </Modal>
  </main>;
}
