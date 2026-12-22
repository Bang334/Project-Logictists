import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { DownOutlined, EditOutlined, EyeOutlined, RightOutlined, StopOutlined } from '@ant-design/icons';
import { Alert, App, Button, Card, Checkbox, Col, Descriptions, Drawer, Empty, Form, Input, InputNumber, Modal, Popconfirm, Row, Space, Spin, Table, Tabs, Tag, Tooltip, Typography, Select, type TableColumnsType } from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { hubApi, HubRouteFilters, WarehouseProfile } from '../api/hub';
import type { WarehouseIntakeInvoice } from '../api/hub';
import ServiceRouteEffectivity from '../components/ServiceRouteEffectivity';
import ServiceRouteFreightTariff from '../components/ServiceRouteFreightTariff';
import HubNetworkConfig from '../components/HubNetworkConfig';
import { getRealtimeSocket } from '../api/realtime';
import { useAuth } from '../context/AuthContext';
import { HubDoorType, HubPage, InboundOrder, ParkedWarehouseVehicle, Receipt, ServiceRoute, Warehouse, WarehousePackage, WarehouseStop, WarehouseVehicleIdentity, WarehouseVehicleLookup } from '../types/hub';
import { handoffStepLabels } from '../types/hub';
import { useHubMutation, useHubResource } from '../utils/useHubResource';
import { isCompanyAdmin } from '../utils/navigationAccess';
import WarehouseReceiptForm, { ReceiptContext } from '../components/WarehouseReceiptForm';
import WarehouseSelect from '../components/WarehouseSelect';
import WarehouseCounterOrders from '../components/WarehouseCounterOrders';
import type { CounterIntakeInput } from '../api/hub';
import './WarehousesDestinationOrders.css';

dayjs.extend(utc); dayjs.extend(timezone);
const required = [{ required: true, message: 'Vui lòng nhập thông tin' }];
function ResourceError({ error, reload }: { error: string; reload: () => void }) { return error ? <Alert type="error" showIcon message={error} action={<Button onClick={reload}>Thử lại</Button>} /> : null; }
function paging<T>(page: number, data: HubPage<T> | undefined, setPage: (n: number) => void) { return { current: page, pageSize: 25, total: data?.total ?? 0, showSizeChanger: false, onChange: setPage }; }

type WarehouseResource = { warehouse: Warehouse; revision: number };

function WarehouseDestinationResult({ warehouse, revision, orderNumber, view, onFindTrip }: WarehouseResource & {
  orderNumber: string; view?: 'temporary'; onFindTrip: (packageCode: string) => void;
}) {
  const load = useCallback(() => hubApi.destinationOrder(warehouse.id, orderNumber, view), [warehouse.id, orderNumber, view]);
  const { data, error, loading, reload } = useHubResource(load, revision);
  if (error) return <ResourceError error={error} reload={reload} />;
  if (loading || !data) return <Spin aria-label="Đang tra cứu đơn" />;
  if (data.role === 'SOURCE' || data.role === 'RELAY') return <Typography.Text>
    {data.orderNumber} · Kho này là {data.role === 'RELAY' ? 'kho trung chuyển' : 'kho gửi'}
  </Typography.Text>;
  if (data.state === 'CANCELLED') return <Alert showIcon type="warning" message={`${data.orderNumber} · Kho đích · Đơn đã hủy`} />;
  const pendingSource = data.state === 'PENDING_SOURCE';
  return <Space direction="vertical" style={{ width: '100%' }}>
    {pendingSource && data.role === 'DESTINATION' && <Typography.Text type="secondary">Kho nguồn chưa chốt số kiện</Typography.Text>}
    <Table rowKey="packageCode" size="small" dataSource={data.packages} scroll={{ x: 720 }}
      rowClassName={pkg => pkg.atWarehouse ? 'destination-package-present' : 'destination-package-absent'}
      pagination={{ pageSize: 25, showSizeChanger: false }} locale={{ emptyText: 'Đơn chưa có kiện cần nhận' }}
      columns={[
        { title: 'Mã kiện', render: (_, pkg) => <Typography.Text strong={pkg.atWarehouse}>{pkg.packageCode}</Typography.Text> },
        { title: 'Kết quả kiểm đếm', render: (_, pkg) => {
          const labels = { PENDING: 'Chưa xác nhận', RECEIVED: 'Đã nhận', MISSING: 'Báo thiếu',
            REJECTED: 'Từ chối nhận', RETURNED_TO_WAREHOUSE: 'Kho nhận giữ' };
          return <Space wrap>{labels[pkg.result]}{pkg.damaged && <Tag color="orange">Hư hỏng</Tag>}
            {pkg.pendingReceipt && <Tag color="blue">Có phiếu nháp</Tag>}</Space>;
        } },
        { title: 'Vị trí', render: (_, pkg) => pkg.atWarehouse
          ? <Tag color="green">Có mặt tại kho</Tag> : <Tag>Chưa có mặt tại kho</Tag> },
        { title: 'Phiếu đã xác nhận', render: (_, pkg) => pkg.receiptNumber ?? '—' },
        { title: 'Thao tác', render: (_, pkg) => !pkg.atWarehouse &&
          <Button onClick={() => onFindTrip(pkg.packageCode)}>Tìm chuyến</Button> },
      ]} />
  </Space>;
}

export function WarehouseDestinationLookup({ warehouse, revision, view, onFindTrip, onCollected }: WarehouseResource & {
  view?: 'temporary'; onFindTrip: (packageCode: string) => void; onCollected?: () => void;
}) {
  const [page, setPage] = useState(1);
  const [orderNumber, setOrderNumber] = useState('');
  const [expandedOrder, setExpandedOrder] = useState<string>();
  const load = useCallback(() => hubApi.destinationOrders(warehouse.id, page, orderNumber || undefined, view), [warehouse.id, page, orderNumber, view]);
  const { data, error, loading, reload } = useHubResource(load, revision);
  const mutation = useHubMutation();
  const { message } = App.useApp();
  const confirmCollection = async ({ orderId, version }: { orderId: string; version: number }) => {
    const result = await mutation.run('destination-collection', { warehouseId: warehouse.id, orderId, version },
      key => hubApi.confirmDestinationCollection(warehouse.id, orderId, version, key),
      warehouse.id);
    if (result.ok) {
      setExpandedOrder(undefined);
      if (page > 1 && data?.items.length === 1) changePage(page - 1);
      else reload();
      onCollected?.();
      void message.success('Đã xác nhận khách lấy hàng');
    } else if (result.status === 409) reload();
  };
  function changePage(nextPage: number) {
    setExpandedOrder(undefined);
    setPage(nextPage);
  }
  return <>
    <ResourceError error={error || mutation.error} reload={() => { mutation.clearError(); reload(); }} />
    <Space wrap style={{ marginBottom: 12 }}>
      <Input.Search type="search" aria-label={view ? 'Tìm đơn kho tạm' : 'Tìm đơn kho đích'} placeholder="Nhập mã đơn hàng" maxLength={100} allowClear
        enterButton="Tìm đơn" onSearch={value => {
          const code = value.trim();
          if (code === orderNumber && page === 1) reload();
          setOrderNumber(code);
          changePage(1);
        }} />
      <Button onClick={reload} disabled={loading}>Tải lại danh sách</Button>
    </Space>
    {!view && orderNumber && data?.total === 0 && !loading && !error
      ? <WarehouseDestinationResult key={orderNumber} warehouse={warehouse} revision={revision}
        orderNumber={orderNumber} onFindTrip={onFindTrip} />
      : <Table rowKey="orderNumber" loading={loading} dataSource={data?.items ?? []} scroll={{ x: 540 }}
        locale={{ emptyText: loading || error ? null : view ? 'Không có đơn lưu tạm phù hợp tại kho này' : 'Chưa có đơn giao về kho này' }}
        pagination={paging(page, data, changePage)}
        expandable={{
          columnWidth: 50,
          expandRowByClick: true,
          expandedRowKeys: expandedOrder ? [expandedOrder] : [],
          onExpand: (expanded, row) => setExpandedOrder(expanded ? row.orderNumber : undefined),
          expandIcon: ({ expanded, onExpand, record }) => <Button type="text" size="small"
            icon={expanded ? <DownOutlined /> : <RightOutlined />} aria-expanded={expanded}
            aria-label={`Kiện của đơn ${record.orderNumber}`} onClick={event => { event.stopPropagation(); onExpand(record, event); }} />,
          expandedRowRender: (row, _index, _indent, expanded) => expanded &&
            <WarehouseDestinationResult warehouse={warehouse} revision={revision} orderNumber={row.orderNumber} view={view} onFindTrip={onFindTrip} />,
        }}
        columns={[
          { title: 'Mã đơn', render: (_, row) => <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{row.orderNumber}</Typography.Text> },
          { title: 'Kiện có mặt tại kho', render: (_, row) => <Tag color={row.expectedCount > 0 && row.custodyCount === row.expectedCount ? 'green' : undefined}>
            {row.custodyCount}/{row.expectedCount} kiện
          </Tag> },
          ...(!view && onCollected ? [{ title: 'Thao tác', width: 240,
            render: (_: unknown, row: NonNullable<typeof data>['items'][number]) => {
              const action = row.collection;
              return action ? <div onClick={event => event.stopPropagation()}>
                <Popconfirm title="Xác nhận khách đã lấy hàng?"
                  description={`Đơn ${row.orderNumber} · ${row.expectedCount} kiện`}
                  okText="Xác nhận" cancelText="Quay lại" onConfirm={() => confirmCollection(action)}>
                  <Button type="primary" disabled={loading || mutation.saving}>Xác nhận khách đã lấy hàng</Button>
                </Popconfirm>
              </div> : null;
            } }] : []),
        ]} />}
  </>;
}

function WarehouseInventory({ warehouse, revision, canReceive }: WarehouseResource & { canReceive: boolean }) {
  const [page, setPage] = useState(1);
  const [packageCode, setPackageCode] = useState('');
  const load = useCallback(() => hubApi.inventory(warehouse.id, page, packageCode || undefined), [warehouse.id, page, packageCode]);
  const r = useHubResource(load, revision), mutation = useHubMutation();
  const [returning, setReturning] = useState<WarehousePackage>();
  const [form] = Form.useForm<{ recipientName: string }>();
  return <><ResourceError error={r.error || mutation.error} reload={r.reload} />
    <Space wrap style={{ marginBottom: 12 }}>
      <Input.Search type="search" aria-label="Tìm mã kiện" placeholder="Nhập mã kiện" allowClear maxLength={150}
        enterButton="Tìm kiếm" onSearch={value => { setPackageCode(value.trim()); setPage(1); }} />
      <Button onClick={r.reload} disabled={r.loading}>Tải lại kiện tại kho</Button>
    </Space><Table<WarehousePackage>
    rowKey="id" loading={r.loading} locale={{ emptyText: r.loading || r.error ? null : packageCode ? 'Không tìm thấy mã kiện tại kho' : 'Chưa có kiện tại kho' }}
    dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 700 }} columns={[
    { title: 'Mã kiện', dataIndex: 'packageCode' }, { title: 'Trạng thái', dataIndex: 'status', render: (status, pkg) => pkg.intakeReturnPending ? 'Chờ trả khách' : status === 'RETURN_HELD' ? 'Đang giữ để đối soát' : status }, { title: 'Khối lượng (g)', dataIndex: 'weightG' }, { title: 'Kích thước (mm)', render: (_, p) => `${p.lengthMm} × ${p.widthMm} × ${p.heightMm}` },
    ...(canReceive ? [{ title: 'Thao tác', render: (_: unknown, p: WarehousePackage) => p.intakeReturnPending && <Button onClick={() => {
      mutation.clearError(); form.resetFields(); setReturning(p);
    }}>Trả kiện cho khách</Button> }] : []),
  ]} />
    <Modal title={returning ? `Xác nhận trả ${returning.packageCode}` : 'Xác nhận trả kiện'} open={!!returning}
      footer={null} onCancel={() => { if (!mutation.saving) setReturning(undefined); }}>
      {mutation.error && <Alert type="error" message={mutation.error} />}
      <Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async ({ recipientName }) => {
        const version = returning?.version;
        if (!returning || version === undefined) return;
        const result = await mutation.run('return-intake', { id: returning.id, version, recipientName },
          key => hubApi.returnIntakePackage(warehouse.id, returning.id, version, recipientName, key));
        if (result.ok) { setReturning(undefined); r.reload(); }
      }}>
        <Form.Item name="recipientName" label="Người nhận lại kiện" rules={[{ required: true, whitespace: true, max: 150 }]}><Input /></Form.Item>
        <Button type="primary" htmlType="submit" loading={mutation.saving}>Xác nhận đã trả kiện</Button>
      </Form>
    </Modal>
  </>;
}
function draftContext(draft: Receipt): ReceiptContext {
  return { draft, packages: draft.items.map(i => i.package ?? { id: i.packageId, packageCode: i.packageId }) };
}

function WarehouseInbound({ warehouse, revision, canReceive, canConfirmPayment, onReceipt, onChanged, manage, openInventory, initialOrderNumber }: WarehouseResource & {
  onChanged: () => void; manage: () => void; openInventory: () => void;
  canReceive: boolean; canConfirmPayment: boolean; onReceipt: (context: ReceiptContext) => void;
  initialOrderNumber: string;
}) {
  const [page, setPage] = useState(1), [chosen, setChosen] = useState<InboundOrder>(), [keys, setKeys] = useState<React.Key[]>([]);
  const [orderNumber, setOrderNumber] = useState(initialOrderNumber);
  const load = useCallback(() => hubApi.inbound(warehouse.id, page, canConfirmPayment, orderNumber || undefined), [warehouse.id, page, canConfirmPayment, orderNumber]);
  const r = useHubResource(load, revision);
  const { message, modal } = App.useApp();
  const mutation = useHubMutation();
  const editDraft = async (id: string, orderId: string) => {
    const result = await mutation.run('read-receipt', { id, warehouseId: warehouse.id }, () => hubApi.receipt(warehouse.id, id));
    if (!result.ok) {
      if (result.status === 404) onChanged();
      return;
    }
    const draft = result.value;
    if (draft.id !== id || draft.status !== 'DRAFT' || draft.receiptType !== 'FROM_SHIPPER' ||
      !draft.items.length || draft.items.some(i => i.package?.orderId !== orderId)) {
      void message.warning('Phiếu đã thay đổi. Vui lòng kiểm tra lại danh sách.');
      onChanged();
      return;
    }
    onReceipt(draftContext(draft));
  };
  const confirmDraft = async ({ id, version }: Pick<Receipt, 'id' | 'version'>) => {
    const result = await mutation.run('confirm-receipt', { id, warehouseId: warehouse.id, version },
      key => hubApi.confirmReceipt(warehouse.id, id, version, key));
    if (result.ok) void message.success('Đã xác nhận thực nhận tại kho');
    if (result.ok || result.status === 409) onChanged();
  };
  const refreshAfterAction = (ok: boolean) => {
    if (ok && page > 1 && r.data?.items.length === 1) setPage(page - 1);
    else r.reload();
  };
  const cancelAtWarehouse = async (orderId: string, version: number) => {
    const body = { version, reason: 'Khách không đồng ý cước chính thức tại kho' };
    const result = await mutation.run('cancel-source-intake', { warehouseId: warehouse.id, orderId, ...body },
      key => hubApi.cancelSourceIntake(warehouse.id, orderId, body, key));
    if (result.ok) void message.success('Đã hủy đơn. Vào Kiện tại kho để xác nhận bàn giao trả khách.');
    if (result.ok || result.status === 409) refreshAfterAction(result.ok);
  };
  const acceptRemaining = async (orderId: string, version: number, acceptedAmountVnd: number) => {
    const body = { version, acceptedAmountVnd };
    const result = await mutation.run('accept-remaining', { warehouseId: warehouse.id, orderId, ...body },
      key => hubApi.acceptRemainingSourceIntake(warehouse.id, orderId, body, key));
    if (result.ok) void message.success('Đã ghi nhận khách đồng ý. Có thể xác nhận thanh toán sau khi thu cước.');
    if (result.ok || result.status === 409) r.reload();
  };
  function recordCounterIntake(order: InboundOrder, decision: CounterIntakeInput['decision']) {
    const review = order.counterIntake;
    if (!review) return;
    const title = decision === 'CANCEL' ? 'Khách đồng ý hủy đơn và nhận lại kiện?' : decision === 'SUPPLEMENT'
      ? 'Khách đồng ý giao thêm các kiện còn thiếu?' : `Khách đồng ý cước đối soát ${intakeMoney(review.amountVnd ?? 0)}?`;
    modal.confirm({ title, content: order.orderNumber, okText: 'Ghi nhận quyết định của khách', cancelText: 'Quay lại', onOk: async () => {
      const body: CounterIntakeInput = { version: review.version, decision, customerAgreed: true,
        ...(decision === 'ACCEPT' && review.amountVnd !== null ? { acceptedAmountVnd: review.amountVnd } : {}) };
      const result = await mutation.run('counter-intake', { id: order.id, ...body },
        key => hubApi.decideCounterIntake(warehouse.id, order.id, body, key), `warehouse-intake:${warehouse.id}`);
      if (result.ok) void message.success(decision === 'CANCEL'
        ? 'Đã hủy đơn. Vào Kiện tại kho để bàn giao trả khách.' : 'Đã ghi nhận quyết định của khách tại quầy.');
      if (result.ok || result.status === 409) refreshAfterAction(result.ok);
    } });
  }
  const counterIntakeActions = (order: InboundOrder) => {
    const review = order.counterIntake;
    if (!review) return null;
    return <Space wrap>
      {review.canAccept && review.amountVnd !== null && <Button type="primary" disabled={r.loading || mutation.saving}
        onClick={() => recordCounterIntake(order, 'ACCEPT')}>Đồng ý cước {intakeMoney(review.amountVnd)}</Button>}
      {review.canSupplement && <Button disabled={r.loading || mutation.saving}
        onClick={() => recordCounterIntake(order, 'SUPPLEMENT')}>Ghi nhận bổ sung kiện</Button>}
      {review.canCancel && <Button danger disabled={r.loading || mutation.saving}
        onClick={() => recordCounterIntake(order, 'CANCEL')}>Hủy khi đối soát</Button>}
    </Space>;
  };
  return <><ResourceError error={r.error || mutation.error} reload={r.reload} />
    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 12 }}>
      <Button onClick={manage}>Quản lý phiếu kiểm đếm</Button>
      <Button onClick={openInventory}>Kiện tại kho</Button>
      <Input.Search aria-label="Tìm mã đơn bàn giao" placeholder="Nhập mã đơn" enterButton="Tìm" allowClear maxLength={100} defaultValue={initialOrderNumber}
        style={{ flex: '1 1 240px', minWidth: 0, maxWidth: 520 }}
        onSearch={value => { setPage(1); setOrderNumber(value.trim()); }} />
      <Button onClick={r.reload}>Tải lại danh sách</Button>
    </div>
    <Table<InboundOrder>
    rowKey="id" loading={r.loading} locale={{ emptyText: r.loading || r.error ? null : orderNumber ? 'Không có đơn khớp mã trong danh sách bàn giao' : 'Chưa có đơn chờ bàn giao, đối soát hoặc thanh toán' }}
    dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 990 }} columns={[
    { title: 'Yêu cầu', dataIndex: 'orderNumber' }, { title: 'Khách gửi', render: (_, o) => o.customer.name }, { title: 'Chưa lập phiếu', width: 120, render: (_, o) => `${o.packages.length} kiện` },
    ...(canConfirmPayment ? [{ title: 'Bước tiếp theo', render: (_: unknown, order: InboundOrder) =>
      order.draftReceipts?.length ? <Tag color="gold">{order.draftReceipts.some(d => d.pending) ? 'Cần kiểm đếm' : 'Chờ xác nhận phiếu'}</Tag> :
      order.handoffStep && <Tag style={{ whiteSpace: 'normal' }} color={order.handoffStep === 'PAY' ? 'blue' : 'default'}>{handoffStepLabels[order.handoffStep]}</Tag> }] : []),
    ...(canReceive ? [{ title: 'Kiểm đếm', width: 148, render: (_: unknown, o: InboundOrder) => <Space direction="vertical">
      {o.draftReceipts?.map(d => d.shared
        ? <Button key={d.id} onClick={manage}>Xem phiếu</Button>
        : <Space key={d.id} direction="vertical" size={4}>
          {o.draftReceipts && o.draftReceipts.length > 1 && <Typography.Text title={d.receiptNumber}>…{d.receiptNumber.slice(-5)}</Typography.Text>}
          <Button block title={d.receiptNumber} disabled={mutation.saving || r.loading} onClick={() => void editDraft(d.id, o.id)}>Sửa</Button>
          <Button block type="primary" disabled={d.pending || mutation.saving || r.loading}
          title={d.receiptNumber} onClick={() => modal.confirm({
            title: 'Xác nhận phiếu kiểm đếm?',
            content: <><div>{o.orderNumber}</div><div>{d.receiptNumber} · {d.count} kiện</div>Phiếu đã xác nhận sẽ không thể sửa.</>,
            okText: 'Xác nhận thực nhận', cancelText: 'Quay lại', onOk: () => confirmDraft(d),
          })}>Xác nhận</Button>
        </Space>)}
      {o.packages.length > 0 && <Button style={{ whiteSpace: 'normal', height: 'auto' }} onClick={() => { setChosen(o); setKeys([]); }}>{o.intakeSupplement ? 'Nhận kiện bổ sung' : 'Chọn kiện lập phiếu nhận'}</Button>}
      {!o.packages.length && !o.draftReceipts?.length && (o.handoffStep === 'PAY' ? 'Đã kiểm đếm' : '—')}
    </Space> }] : []),
    ...(canConfirmPayment ? [{ title: 'Cước cuối và thao tác', render: (_: unknown, order: InboundOrder) => {
      if (order.damageReview) {
        const { version, packages, shippableCount, missingCount, amountVnd } = order.damageReview;
        return <Space direction="vertical" size={4}>
          <Typography.Text>{packages.length} kiện hư hỏng · {shippableCount} kiện đủ điều kiện</Typography.Text>
          {amountVnd === null ? <Typography.Text type="secondary">
            {missingCount ? `Còn thiếu ${missingCount} kiện khai báo. Chờ khách bổ sung hoặc hủy đơn.`
              : shippableCount ? 'Chưa có cước cho các kiện đủ điều kiện.' : 'Không còn kiện đủ điều kiện vận chuyển.'}
          </Typography.Text> : <>
            <Typography.Text strong>{intakeMoney(amountVnd)}</Typography.Text>
            <Popconfirm title="Khách đã đồng ý gửi các kiện còn lại?"
              description={`Gửi ${shippableCount} kiện với tổng cước ${intakeMoney(amountVnd)}. ${packages.length} kiện hỏng chờ trả khách.`}
              okText="Ghi nhận khách đồng ý" cancelText="Quay lại" onConfirm={() => acceptRemaining(order.id, version, amountVnd)}>
              <Button type="primary" disabled={mutation.saving || r.loading}>Đồng ý gửi các kiện còn lại</Button>
            </Popconfirm>
          </>}
          {counterIntakeActions(order)}
        </Space>;
      }
      if (order.draftReceipts?.length || !order.payment || order.payment.amountVnd === null) return <Space wrap>
        {counterIntakeActions(order)}
        <Button type="primary" disabled>Xác nhận thanh toán</Button>
        <Button danger disabled>Hủy do khách từ chối cước</Button>
      </Space>;
      const { version, amountVnd } = order.payment;
      return <Space direction="vertical" size={4}>
        <Typography.Text strong>{intakeMoney(amountVnd)}</Typography.Text>
        <ConfirmIntakePayment warehouseId={warehouse.id} orderId={order.id} version={version} amountVnd={amountVnd}
          mutation={mutation} onResult={(ok) => {
            if (ok) void message.success('Đã xác nhận thanh toán');
            refreshAfterAction(ok);
          }} />
        {order.canCancelAtWarehouse ? <Popconfirm title="Khách từ chối cước chính thức?"
          description="Kiện đã nhận sẽ chờ bàn giao lại cho khách tại kho."
          okText="Hủy đơn" cancelText="Quay lại" onConfirm={() => cancelAtWarehouse(order.id, version)}>
          <Button danger disabled={mutation.saving}>Hủy do khách từ chối cước</Button>
        </Popconfirm> : <Button danger disabled>Hủy do khách từ chối cước</Button>}
      </Space>;
    } }] : []),
  ]} />
    <Modal title="Chọn các kiện đang được bàn giao" open={!!chosen} width={850} onCancel={() => setChosen(undefined)} okText="Lập phiếu kiểm đếm" okButtonProps={{ disabled: !keys.length || keys.length > 500 }} onOk={() => {
      if (!chosen) return;
      const { packages, ...order } = chosen;
      onReceipt({ order, packages: packages.filter(p => keys.includes(p.id)) });
      setChosen(undefined);
    }}>
      {chosen && <Typography.Paragraph><Typography.Text strong>{chosen.orderNumber}</Typography.Text> · {chosen.customer.name}</Typography.Paragraph>}
      <Typography.Paragraph type="secondary">Đã chọn {keys.length}/{chosen?.packages.length ?? 0} kiện. Mỗi phiếu nhận tối đa 500 kiện.</Typography.Paragraph>
      {chosen && !chosen.intakeSupplement && <Typography.Paragraph type="secondary">Nếu khách giao thiếu, chọn cả kiện chưa được giao rồi đánh dấu Thiếu trong phiếu.</Typography.Paragraph>}
      <Table<WarehousePackage> rowKey="id" size="small" dataSource={chosen?.packages ?? []} pagination={{ pageSize: 25 }} rowSelection={{ selectedRowKeys: keys, preserveSelectedRowKeys: true, onChange: setKeys }} columns={[{ title: 'Mã kiện', dataIndex: 'packageCode' }, { title: 'Bản khai (mm / g)', render: (_, p) => `${p.declaredLengthMm} × ${p.declaredWidthMm} × ${p.declaredHeightMm} / ${p.declaredWeightG}` }]} />
    </Modal>
  </>;
}
const stopLabels: Record<string, string> = { DEPOT_START: 'Kho xuất phát', PICKUP: 'Lấy hàng', DELIVERY: 'Giao hàng', DEPOT_END: 'Điểm kết thúc' };
const stopStatusLabels: Record<string, string> = { PENDING: 'Chờ xe đến', ARRIVED: 'Xe đã đến', COMPLETED: 'Hoàn tất tại điểm', SKIPPED: 'Đã bỏ qua' };
const receiptStatusLabels = { DRAFT: 'Phiếu nháp', CONFIRMED: 'Đã xác nhận thực nhận', CANCELLED: 'Đã hủy' };
function WarehouseVisitStatus({ stops }: {
  stops: WarehouseStop[];
}) {
  const [stop] = stops;
  if (stops.every(row => row.status === 'COMPLETED' && row.actualDepartureTime)) {
    return <Tag color="green">Đã hoàn tất bàn giao · Xe đã rời kho</Tag>;
  }
  if (!['DISPATCHED', 'IN_PROGRESS'].includes(stop.trip.status) || stop.status === 'SKIPPED' || stop.actualDepartureTime) return null;
  if (stop.blockedByPreviousVisit) return <Typography.Text type="secondary">Chờ hoàn tất và rời lượt ghé trước.</Typography.Text>;
  if (stop.visitSize && stop.visitSize !== stops.length) return <Typography.Text type="warning">Chưa hiển thị đủ điểm của lượt ghé.</Typography.Text>;
  if (stops.some(row => !row.actualArrivalTime)) return <Typography.Text type="secondary">Chờ tài xế xác nhận đến kho trên ứng dụng.</Typography.Text>;
  if (stops.some(row => row.cancellations?.length)) return <Typography.Text type="warning">Chờ kho nhận lại kiện của đơn đang hủy.</Typography.Text>;
  const tasks = stops.flatMap(row => row.tasks).filter(task => task.actualQuantity !== (task.plannedQuantity ?? 1));
  const toLoad = tasks.filter(task => task.action === 'LOAD').length;
  const toUnload = tasks.length - toLoad;
  if (tasks.length) return <Typography.Text type="warning">
    {[`Còn ${toLoad} kiện chưa xuất`, `Còn ${toUnload} kiện chưa nhận`].filter((_, i) => i ? toUnload : toLoad).join(' · ')}
  </Typography.Text>;
  if (stops.some(row => row.status !== 'COMPLETED')) return <Typography.Text type="secondary">Chờ hoàn tất bàn giao tại lượt ghé.</Typography.Text>;
  if (stops.some(row => row.stopType === 'DEPOT_END')) return <Typography.Text type="success">Đã hoàn tất tại kho · Chờ tài xế hoàn thành chuyến.</Typography.Text>;
  if (stop.trip.status === 'DISPATCHED' && stop.trip.departureDriverStatus !== 'ACCEPTED') {
    let reason = 'Phân công tài xế chính chưa có hiệu lực. Liên hệ Điều phối viên.';
    if (stop.trip.departureDriverStatus === 'REJECTED') reason = 'Tài xế đã từ chối. Chờ Điều phối viên đổi tài xế.';
    return <Typography.Text type="warning">{reason}</Typography.Text>;
  }
  if (stop.gpsDeparture) return <Typography.Text type={stop.departureReadyAt ? 'success' : 'warning'}>
    {stop.departureReadyAt ? 'Được phép rời kho · Chờ GPS xác nhận xe đã rời' : 'Đã bàn giao · Chờ đủ điều kiện rời kho'}
  </Typography.Text>;
  return <Typography.Text type="success">Đã bàn giao · Chờ tài xế xác nhận rời kho trên ứng dụng.</Typography.Text>;
}

const pendingWarehouseLoads = (stop: WarehouseStop) => stop.tasks.filter(task => task.action === 'LOAD' && task.actualQuantity === null);
const pendingWarehouseReceipts = (stop: WarehouseStop) => stop.tasks.filter(task =>
  task.action === 'UNLOAD' && task.actualQuantity !== (task.plannedQuantity ?? 1));
const needsManualReceipt = (stop: WarehouseStop, task: WarehouseStop['tasks'][number]) =>
  !task.package || task.actualQuantity === 0 || stop.recoveryPackageIds?.includes(task.package.id);
const canReviewWarehouseVisit = (stops: WarehouseStop[]) => !!stops.length && !stops[0].blockedByPreviousVisit &&
  (!stops[0].visitSize || stops[0].visitSize === stops.length) &&
  stops.every(stop => stop.actualArrivalTime && !stop.actualDepartureTime && stop.trip.status === 'IN_PROGRESS');

function receivingPoints(stops: WarehouseStop[]) {
  const points: WarehouseStop[] = [];
  for (const stop of stops) {
    if (stop.status === 'COMPLETED') continue;
    if (stop.cancellations?.length) break;
    const unloads = pendingWarehouseReceipts(stop);
    if (!unloads.length) {
      if (stop.stopType === 'PICKUP' || stop.stopType === 'DELIVERY' || pendingWarehouseLoads(stop).length) break;
      continue;
    }
    points.push(stop);
    if (stop.tasks.some(task => task.action === 'LOAD' && task.actualQuantity !== (task.plannedQuantity ?? 1))) break;
  }
  return points;
}

function WarehouseVisitTable({ stops, loadsByStop, disabled, columns, onConfirm }: {
  stops: WarehouseStop[];
  loadsByStop: Map<string, WarehouseStop['tasks']>;
  disabled: boolean;
  columns: (renderLoadChecks: (stop: WarehouseStop) => ReactNode) => TableColumnsType<WarehouseStop>;
  onConfirm: (ids: string[]) => Promise<void>;
}) {
  const [checked, setChecked] = useState<string[]>([]);
  const allIds = [...loadsByStop.values()].flatMap(tasks => tasks.map(task => task.id));
  const selected = allIds.filter(id => checked.includes(id));
  const allChecked = allIds.length > 0 && selected.length === allIds.length;
  const renderLoadChecks = (stop: WarehouseStop) => loadsByStop.has(stop.id) && <Space direction="vertical" size={2}>
    {loadsByStop.get(stop.id)?.map(task => <Checkbox key={task.id} aria-label={`Tích kiện ${task.package?.packageCode ?? task.id}`}
      checked={selected.includes(task.id)} disabled={disabled}
      onChange={event => setChecked(event.target.checked ? [...selected, task.id] : selected.filter(id => id !== task.id))}>
      {task.package?.packageCode ?? 'Thiếu mã kiện'}
    </Checkbox>)}
  </Space>;
  return <Table<WarehouseStop> rowKey="id" size="small" dataSource={stops} pagination={false} scroll={{ x: 720 }}
    rowClassName={stop => !stop.actualArrivalTime && stop.status !== 'COMPLETED' ? 'warehouse-stop-awaiting-arrival' : ''}
    columns={columns(renderLoadChecks)}
    title={allIds.length ? () => <Space wrap>
      <Checkbox checked={allChecked} indeterminate={selected.length > 0 && !allChecked}
        disabled={disabled} onChange={event => setChecked(event.target.checked ? allIds : [])}>Tích tất cả</Checkbox>
      <Typography.Text type="secondary">Đã tích {selected.length}/{allIds.length} kiện</Typography.Text>
      <Popconfirm title={`Xác nhận đã xếp đủ ${allIds.length} kiện theo bố trí được duyệt?`}
        okText="Xác nhận đã xuất" onConfirm={() => onConfirm(selected)} disabled={disabled || !allChecked}>
        <Button type="primary" disabled={disabled || !allChecked}>Xác nhận xuất kiện</Button>
      </Popconfirm>
    </Space> : undefined}
  />;
}

export function WarehouseStops({ warehouse, revision, initialPackageCode = '', canReceive, canRelease, canReceiveCancellation, onReceipt }: WarehouseResource & { initialPackageCode?: string; canReceive: boolean; canRelease: boolean; canReceiveCancellation: boolean; onReceipt: (context: ReceiptContext) => void }) {
  const { message } = App.useApp();
  const { user } = useAuth();
  const [page, setPage] = useState(1);
  const [packageCode, setPackageCode] = useState(initialPackageCode);
  const load = useCallback(() => hubApi.stops(warehouse.id, page, packageCode || undefined), [warehouse.id, page, packageCode]);
  const r = useHubResource(load, packageCode ? undefined : revision, packageCode ? undefined : 15_000), mutation = useHubMutation();
  const formatStopTime = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: warehouse.timezone ?? 'Asia/Ho_Chi_Minh' });
  const loadPackages = async (stop: WarehouseStop, visit: boolean, checkedTaskIds: string[]) => {
    const result = await mutation.run('warehouse-load', { warehouseId: warehouse.id, stopId: stop.id, version: stop.trip.version, visit, checkedTaskIds },
      key => hubApi.load(warehouse.id, stop.id, stop.trip.version, key, visit, checkedTaskIds));
    if (result.ok) { r.reload(); void message.success('Đã xác nhận xuất kiện lên xe'); }
  };
  const receiveCancelled = async (stop: WarehouseStop, orderId: string) => {
    const version = stop.trip.version;
    const result = await mutation.run('cancellation-unload', { warehouseId: warehouse.id, stopId: stop.id, orderId, version },
      key => hubApi.confirmCancellationUnload(warehouse.id, stop.id, orderId, version, key));
    if (result.ok) { r.reload(); void message.success('Đã xác nhận kho nhận lại kiện'); }
  };
  const editReceipt = async (stop: WarehouseStop, draft: NonNullable<WarehouseStop['receiptDraft']>) => {
    const result = await mutation.run('read-trip-receipt', { id: draft.id }, () => hubApi.receipt(warehouse.id, draft.id));
    if (!result.ok) return;
    if (result.value.status !== 'DRAFT') { r.reload(); return; }
    onReceipt({ stop, editVisit: true, draft: result.value, packages: result.value.items.map(item =>
      item.package ?? { id: item.packageId, packageCode: item.packageId }) });
  };
  const confirmVisitReceipts = async (tripId: string, visitId: string, shown: WarehouseStop[]) => {
    const result = await mutation.run('confirm-warehouse-visit-receipts', { warehouseId: warehouse.id, tripId, visitId }, async key => {
      const current = (await load()).items.filter(stop => stop.trip.id === tripId && (stop.visitId ?? stop.id) === visitId);
      if (!canReviewWarehouseVisit(current) || current.length !== shown.length || current.some((stop, index) =>
        stop.id !== shown[index].id || stop.trip.version !== shown[index].trip.version ||
        stop.receiptDraft?.id !== shown[index].receiptDraft?.id || stop.receiptDraft?.version !== shown[index].receiptDraft?.version)) {
        return { count: 0, waiting: undefined, changed: true };
      }
      let count = 0;
      for (const stop of receivingPoints(current)) {
        const pending = pendingWarehouseReceipts(stop);
        const draft = stop.receiptDraft;
        if (draft?.hasPendingItems || (!draft && pending.some(task => needsManualReceipt(stop, task)))) {
          return { count, waiting: stop.sequence ?? 'tại kho' };
        }
        const receipt = draft ?? await hubApi.createReceipt(warehouse.id, {
          receiptType: 'FROM_TRIP', visitDraft: true, tripStopId: stop.id, handedOverByName: stop.trip.primaryDriverName?.trim() || undefined,
          items: pending.flatMap(task => task.package ? [{ packageId: task.package.id, result: 'RECEIVED' as const, condition: 'GOOD' as const }] : [])
            .sort((a, b) => a.packageId.localeCompare(b.packageId)),
        }, `${key}-d-${stop.id}`);
        const confirmed = await hubApi.confirmReceipt(warehouse.id, receipt.id, receipt.version, `${key}-c-${receipt.id}-${receipt.version}`);
        count++;
        if (confirmed.items.some(item => item.result === 'MISSING' || item.result === 'REJECTED')) {
          return { count, waiting: stop.sequence ?? 'tại kho' };
        }
      }
      return { count, waiting: undefined };
    }, user?.id);
    r.reload();
    if (result.ok && result.value.changed) {
      void message.warning('Lượt ghé đã thay đổi. Kiểm tra lại danh sách trước khi xác nhận.');
    } else if (result.ok && result.value.waiting !== undefined) {
      void message.warning(`Đã xác nhận ${result.value.count} phiếu. Cần xử lý Điểm ${result.value.waiting} trước khi tiếp tục.`);
    } else if (result.ok && result.value.count) {
      void message.success(`Đã xác nhận ${result.value.count} phiếu nhận của lượt ghé.`);
    }
  };
  const trips = new Map<string, { trip: WarehouseStop['trip']; stops: WarehouseStop[] }>();
  for (const stop of r.data?.items ?? []) {
    const row = trips.get(stop.trip.id);
    if (row) row.stops.push(stop);
    else trips.set(stop.trip.id, { trip: stop.trip, stops: [stop] });
  }
  const stopColumns = (canReviewVisit: boolean, renderLoadChecks: (stop: WarehouseStop) => ReactNode): TableColumnsType<WarehouseStop> => [
      { title: 'Điểm kho', render: (_, s) => <>{stopLabels[s.stopType] ?? s.stopType}
        {s.sequence !== undefined && <> · Điểm {s.sequence}</>}<br /><Tag>{stopStatusLabels[s.status] ?? s.status}</Tag></> },
      { title: 'Đến và rời kho (giờ địa phương)', render: (_, s) => <>
        <div>Kế hoạch đến {s.plannedArrivalTime ? formatStopTime(s.plannedArrivalTime) : 'chưa có'}</div>
        <div>Thực đến {s.actualArrivalTime ? formatStopTime(s.actualArrivalTime) : 'chưa xác nhận'}</div>
        {s.departureReadyAt && <div>Được phép rời {formatStopTime(s.departureReadyAt)}</div>}
        {s.actualDepartureTime && <div>Thực rời {formatStopTime(s.actualDepartureTime)}</div>}
      </> },
      { title: 'Nhiệm vụ', render: (_, s) => {
        const loadCount = s.tasks.filter(t => t.action === 'LOAD').length;
        const unloads = s.tasks.filter(t => t.action === 'UNLOAD');
        const received = unloads.filter(t => t.actualQuantity === (t.plannedQuantity ?? 1)).length;
        if (!loadCount && !unloads.length) return '—';
        return <>
          {loadCount > 0 && <div>{loadCount} kiện lấy</div>}
          {!!unloads.length && <div>Đã nhận {received}/{unloads.length} kiện</div>}
          {pendingWarehouseReceipts(s).map(task => <div key={task.id} style={{ overflowWrap: 'anywhere' }}>
            {task.package?.packageCode ?? 'Thiếu mã kiện'}
          </div>)}
        </>;
      } },
      ...(canReceive || canRelease ? [{ title: 'Thao tác kho', render: (_: unknown, s: WarehouseStop) => s.trip.status !== 'COMPLETED' && <Space wrap>
        {renderLoadChecks(s)}
        {canReceiveCancellation && canReceive && s.cancellations?.map(c => <Popconfirm key={c.orderId} title={`Đã dỡ và nhận lại đủ kiện của đơn ${c.orderNumber}?`}
          description={<div><strong>Thứ tự dỡ kiện đã kiểm tra</strong><ol>{c.packageCodes.map(code => <li key={code}>{code}</li>)}</ol></div>}
          okText="Xác nhận nhận lại" disabled={mutation.saving} onConfirm={() => receiveCancelled(s, c.orderId)}>
          <Button disabled={mutation.saving}>Nhận lại kiện · {c.orderNumber}</Button>
        </Popconfirm>)}
        {canReceive && (() => {
          const draft = s.receiptDraft;
          const unloads = pendingWarehouseReceipts(s);
          const disabled = mutation.saving || !canReviewVisit || s.status !== 'ARRIVED' || !!s.cancellations?.length;
          if (draft) return <Space direction="vertical" size={4}>
            <Tag color="gold">{draft.hasPendingItems ? 'Phiếu nháp · Còn kiện chưa kiểm đếm' : 'Đã lập phiếu · Chờ xác nhận'}</Tag>
            <Typography.Text copyable>{draft.receiptNumber}</Typography.Text>
            <Button disabled={disabled} onClick={() => void editReceipt(s, draft)}>Sửa kiểm đếm</Button>
          </Space>;
          return unloads.length > 0 && <Space direction="vertical" size={4}>
            <Tag color={unloads.some(task => needsManualReceipt(s, task)) ? 'gold' : undefined}>
              {unloads.some(task => needsManualReceipt(s, task)) ? 'Cần kiểm đếm lại hoặc nhận giữ' : 'Mặc định thực nhận · Nguyên vẹn'}
            </Tag>
            <Button disabled={disabled || unloads.some(task => !task.package)}
              onClick={() => onReceipt({ stop: s, editVisit: true, packages: unloads.flatMap(task => task.package ? [task.package] : []) })}>
              Sửa kiểm đếm
            </Button>
          </Space>;
        })()}
      </Space> }] : []),
  ];
  return <><ResourceError error={r.error || mutation.error} reload={r.reload} /><Alert type="info" message="Tài xế ghi nhận xe đến và rời kho. Nhân viên kho xác nhận giao nhận kiện sau khi xe đến." />
    {packageCode ? <Space wrap style={{ marginBlock: 12 }}>
      <Input.Search type="search" aria-label="Tìm chuyến theo mã kiện" placeholder="Nhập mã kiện giao về kho"
        defaultValue={initialPackageCode} allowClear maxLength={150} enterButton="Tìm chuyến"
        onSearch={value => {
          const code = value.trim();
          if (code === packageCode && page === 1) r.reload();
          setPackageCode(code);
          setPage(1);
        }} />
      <Button onClick={r.reload}>Tải lại chuyến tại kho</Button>
    </Space> : <Button onClick={r.reload}>Tải lại chuyến tại kho</Button>}
    {packageCode && !r.loading && !r.error && r.data?.total === 0
      ? <Alert showIcon type="info" message="Đơn hàng chưa được lập chuyến giao kiện này về kho" />
      : <Table rowKey={row => row.trip.id} loading={r.loading} dataSource={[...trips.values()]} pagination={paging(page, r.data, setPage)} scroll={{ x: 560 }}
      locale={{ emptyText: r.loading || r.error ? null : 'Chưa có chuyến tại kho' }}
      expandable={{
        columnWidth: 50,
        expandIcon: ({ expanded, onExpand, record }) => <Button type="text" size="small"
          icon={expanded ? <DownOutlined /> : <RightOutlined />}
          aria-expanded={expanded} aria-label={`Điểm dừng chuyến ${record.trip.tripNumber}`}
          onClick={event => onExpand(record, event)} />,
        expandedRowRender: row => {
          const visits = new Map<string, WarehouseStop[]>();
          for (const stop of row.stops) {
            const id = stop.visitId ?? stop.id;
            const members = visits.get(id) ?? [];
            members.push(stop);
            visits.set(id, members);
          }
          return <div role="region" aria-label={`Điểm dừng tại kho của ${row.trip.tripNumber}`}>
            {[...visits].map(([id, stops]) => {
              const visitAvailable = !stops[0].blockedByPreviousVisit &&
                (!stops[0].visitSize || stops[0].visitSize === stops.length) &&
                stops.every(stop => Boolean(stop.actualArrivalTime));
              const pending = stops.filter(stop => stop.status !== 'COMPLETED');
              const batch: WarehouseStop[] = [];
              for (const stop of pending) {
                if (!stop.actualArrivalTime || stop.actualDepartureTime || !pendingWarehouseLoads(stop).length ||
                    stop.tasks.some(task => task.action === 'UNLOAD' && task.actualQuantity !== (task.plannedQuantity ?? 1))) break;
                batch.push(stop);
              }
              const next = batch[0];
              const canLoadNow = Boolean(next) && visitAvailable && stops.every(stop => !stop.cancellations?.length) &&
                ['DISPATCHED', 'IN_PROGRESS'].includes(row.trip.status);
              const loadsByStop = new Map<string, WarehouseStop['tasks']>();
              if (canRelease) for (const stop of next ? batch : pending) {
                const tasks = pendingWarehouseLoads(stop);
                if (tasks.length) loadsByStop.set(stop.id, tasks);
              }
              const loads = [...loadsByStop.values()].flat();
              const canReview = row.trip.status !== 'COMPLETED' && canReviewWarehouseVisit(stops);
              const receipts = receivingPoints(stops);
              const remaining = stops.some(stop => pendingWarehouseReceipts(stop).length > 0);
              const canConfirm = canReview && receipts.length > 0 && !mutation.saving;
              const awaitingArrival = stops.some(stop => !stop.actualArrivalTime && stop.status !== 'COMPLETED' && stop.status !== 'SKIPPED');
              return <Card key={id} size="small" style={{ marginBottom: 8 }}
                className={awaitingArrival ? 'warehouse-visit-awaiting-arrival' : undefined}
                title={`Lượt ghé · Điểm ${stops[0].sequence ?? 'tại kho'}${stops.length > 1 ? `–${stops[stops.length - 1].sequence ?? ''}` : ''}`}>
                <Space wrap style={{ marginBottom: 8 }}>
                  <WarehouseVisitStatus stops={stops} />
                </Space>
                {canReceive && row.trip.status !== 'COMPLETED' && remaining && <Space wrap style={{ marginBottom: 12 }}>
                  <Typography.Text type="secondary">Kiểm tra thực tế và sửa các kiện có sai lệch trước khi xác nhận.</Typography.Text>
                  <Button type="primary" disabled={!canConfirm} onClick={() => void confirmVisitReceipts(row.trip.id, id, stops)}>
                    Xác nhận kiểm đếm lượt ghé
                  </Button>
                </Space>}
                <WarehouseVisitTable key={JSON.stringify([row.trip.version, loads.map(task => task.id)])}
                  stops={stops} loadsByStop={loadsByStop} disabled={!canLoadNow || mutation.saving || loads.some(task => !task.package)}
                  columns={renderLoadChecks => stopColumns(canReview, renderLoadChecks)}
                  onConfirm={async ids => { if (next) await loadPackages(next, stops.length > 1, ids); }} />
              </Card>;
            })}
          </div>;
        },
      }}
      columns={[
        { title: 'Chuyến', render: (_, { trip }) => <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{trip.tripNumber}</Typography.Text> },
        { title: 'Biển số xe', render: (_, { trip }) => trip.vehicle?.plateNumber ?? '—' },
        { title: 'Trạng thái', render: (_, { trip }) => <Space wrap>
          <Tag>{trip.status === 'IN_PROGRESS' ? 'Đang thực hiện chuyến' : trip.status}</Tag>
          {trip.hubRelayLeg && <Tag color="blue">{trip.hubRelayLeg === 'INBOUND' ? 'Chặng đến kho trung chuyển' : 'Chặng từ kho trung chuyển'}</Tag>}
        </Space> },
        { title: 'Điểm dừng tại kho', render: (_, row) => row.stops.length },
      ]} />}
  </>;
}
function WarehouseReceipts({ warehouse, revision, orderId, onReceipt, onChanged }: WarehouseResource & {
  orderId?: string; onReceipt?: (context: ReceiptContext) => void; onChanged?: () => void;
}) {
  const { message, modal } = App.useApp();
  const [page, setPage] = useState(1), [cancelling, setCancelling] = useState<Receipt>();
  const [receiptNumber, setReceiptNumber] = useState('');
  const [form] = Form.useForm<{ reason: string }>();
  const load = useCallback(() => hubApi.receipts(warehouse.id, page, receiptNumber, orderId), [warehouse.id, page, receiptNumber, orderId]);
  const r = useHubResource(load, revision), mutation = useHubMutation();
  const confirm = async (receipt: Receipt) => {
    const result = await mutation.run('confirm-receipt', { id: receipt.id, warehouseId: warehouse.id, version: receipt.version }, key => hubApi.confirmReceipt(warehouse.id, receipt.id, receipt.version, key));
    if (result.ok) { r.reload(); onChanged?.(); void message.success('Đã xác nhận thực nhận tại kho'); }
  };
  return <><ResourceError error={r.error || mutation.error} reload={r.reload} />
    {!orderId && <Space wrap style={{ marginBottom: 12 }}>
      <Input.Search aria-label="Tìm theo số phiếu" placeholder="Nhập số phiếu" enterButton="Tìm kiếm" allowClear maxLength={80}
        style={{ width: 360, maxWidth: '70vw' }} onSearch={value => { setReceiptNumber(value.trim()); setPage(1); }} />
      <Button onClick={r.reload} disabled={r.loading}>Tải lại phiếu</Button>
    </Space>}
    <Table<Receipt>
    rowKey="id" loading={r.loading} locale={{ emptyText: r.loading || r.error ? null : receiptNumber ? 'Không tìm thấy phiếu khớp số đã nhập' : 'Chưa có phiếu kiểm đếm' }}
    dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 900 }} expandable={{ expandedRowRender: receipt => <Table<Receipt['items'][number]> rowKey="packageId" size="small" pagination={false} dataSource={receipt.items} scroll={{ x: 700 }} columns={[
    { title: 'Mã kiện', render: (_, i) => i.package?.packageCode ?? i.packageId }, { title: 'Mã đơn', render: (_, i) => i.package?.order?.orderNumber ?? '—' }, { title: 'Kiểm đếm', dataIndex: 'result', render: value => value === 'RETURNED_TO_WAREHOUSE' ? 'Kho nhận giữ' : value }, { title: 'Tình trạng', dataIndex: 'condition' }, { title: 'Số đo thực tế (mm / g)', render: (_, i) => i.measuredLengthMm ? `${i.measuredLengthMm} × ${i.measuredWidthMm} × ${i.measuredHeightMm} / ${i.measuredWeightG}` : '—' }, { title: 'Lý do', dataIndex: 'discrepancyReason' },
  ]} /> }} columns={[
    { title: 'Số phiếu', dataIndex: 'receiptNumber' }, { title: 'Nguồn nhận', render: (_, r) => r.receiptType === 'FROM_SHIPPER' ? 'Người gửi bàn giao' : 'Chuyến liên kho' }, { title: 'Trạng thái', render: (_, r) => <Tag color={r.status === 'CONFIRMED' ? 'green' : 'default'}>{receiptStatusLabels[r.status]}</Tag> }, { title: 'Kiện', render: (_, r) => r.items.length },
    ...(onReceipt ? [{ title: 'Thao tác', render: (_: unknown, receipt: Receipt) => receipt.status === 'DRAFT' && <Space wrap>
      <Button disabled={mutation.saving} onClick={() => onReceipt(draftContext(receipt))}>Sửa kiểm đếm</Button>
      <Button type="primary" disabled={mutation.saving || receipt.items.some(i => i.result === 'PENDING')} onClick={() => modal.confirm({ title: 'Xác nhận số kiện và tình trạng đã kiểm đếm?', content: 'Phiếu đã xác nhận không được sửa; hệ thống chuyển vị trí kiện theo kết quả thực nhận.', okText: 'Xác nhận thực nhận', cancelText: 'Quay lại', onOk: () => confirm(receipt) })}>Xác nhận phiếu</Button>
      <Button danger disabled={mutation.saving} onClick={() => { setCancelling(receipt); form.resetFields(); mutation.clearError(); }}>Hủy phiếu nháp</Button>
    </Space> }] : []),
  ]} />
    <Modal title="Hủy phiếu nháp" open={!!cancelling} footer={null} onCancel={() => { if (!mutation.saving) setCancelling(undefined); }}><ResourceError error={mutation.error} reload={r.reload} /><Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async v => {
      if (!cancelling) return;
      const body = { warehouseId: warehouse.id, id: cancelling.id, version: cancelling.version, reason: v.reason };
      const result = await mutation.run('cancel-receipt', body, key => hubApi.cancelReceipt(warehouse.id, cancelling.id, cancelling.version, v.reason, key));
      if (result.ok) { setCancelling(undefined); r.reload(); onChanged?.(); }
    }}><Form.Item name="reason" label="Lý do hủy phiếu" rules={[...required, { whitespace: true, max: 2000 }]}><Input.TextArea /></Form.Item><Button htmlType="submit" danger loading={mutation.saving}>Xác nhận hủy phiếu</Button></Form></Modal>
  </>;
}
const parkingLookupMessage: Record<Exclude<WarehouseVehicleLookup['state'], 'CHECK_IN'>, string> = {
  NOT_FOUND: 'Không tìm thấy biển số. Kiểm tra lại biển số đã nhập.',
  PARKED: 'Xe đã có trong danh sách xe đang đỗ tại kho.',
  TRIP: 'Xe đã có chuyến phát hành hoặc đang thực hiện chuyến.',
  OTHER_WAREHOUSE: 'Xe đang được ghi nhận ở kho khác. Kiểm tra chuyến hoặc lượt đỗ gần nhất.',
  OUTSIDE_HOME_DEPOT: 'Kho đang tra cứu không khớp kho đỗ đăng ký của xe. Kiểm tra hồ sơ hoặc chuyến gần nhất.',
  UNAVAILABLE: 'Xe đang ở trạng thái bảo dưỡng hoặc ngừng khai thác.',
};
const parkingStatusLabels: Record<string, string> = {
  AVAILABLE: 'Khả dụng', MAINTENANCE: 'Bảo dưỡng', DECOMMISSIONED: 'Ngừng khai thác',
};
const parkingSourceLabels: Record<ParkedWarehouseVehicle['source'], string> = {
  TRIP: 'Điểm dừng chuyến', WAREHOUSE: 'Đối soát thủ công',
  LAST_POSITION: 'Vị trí lưu gần nhất', REGISTERED_DEPOT: 'Kho đăng ký',
};
function DispatchVehicleReconciliation({ warehouse }: { warehouse: Warehouse }) {
  const { message } = App.useApp();
  const [page, setPage] = useState(1), [plate, setPlate] = useState('');
  const list = useHubResource(useCallback(() => hubApi.parkedVehicles(warehouse.id, page), [warehouse.id, page]));
  const lookup = useHubResource(useCallback(() => plate ? hubApi.lookupWarehouseVehicle(warehouse.id, plate) : Promise.resolve(null), [warehouse.id, plate]));
  const mutation = useHubMutation();
  const record = async (vehicle: WarehouseVehicleIdentity, action: 'check-in' | 'check-out') => {
    const result = await mutation.run(action, { locationId: warehouse.id, vehicleId: vehicle.id, expectedUpdatedAt: vehicle.updatedAt },
      key => hubApi.recordParking(warehouse.id, vehicle.id, action, vehicle.updatedAt, key));
    if (result.ok) {
      if (action === 'check-out' && page > 1 && list.data?.items.length === 1) setPage(page - 1);
      else list.reload();
      setPlate('');
      void message.success(action === 'check-in' ? 'Đã đối soát xe có mặt tại kho' : 'Đã ghi nhận xe rời kho');
    }
  };
  const found = plate && !lookup.loading ? lookup.data : null;
  return <Space direction="vertical" style={{ width: '100%' }}>
    <Typography.Title level={5}>Đối soát vị trí xe</Typography.Title>
    <Typography.Text type="secondary">Hệ thống dùng mốc đến kho từ chuyến gần nhất. Tra biển số khi xe chưa rõ vị trí hoặc đã rời kho ngoài chuyến.</Typography.Text>
    <Form<{ plateNumber: string }> layout="inline" onFinish={({ plateNumber }) => {
      mutation.clearError();
      const submitted = plateNumber.trim();
      if (submitted === plate) lookup.reload();
      else setPlate(submitted);
    }}>
      <Form.Item name="plateNumber" label="Biển số" rules={[
        { required: true, pattern: /^(?=.*[a-z0-9])[a-z0-9 .-]+$/i, message: 'Nhập biển số xe cần tra.' },
      ]}>
        <Input maxLength={50} onChange={() => setPlate('')} disabled={mutation.saving} />
      </Form.Item>
      <Button htmlType="submit" loading={!!plate && lookup.loading} disabled={mutation.saving}>Tra biển số</Button>
    </Form>
    {plate && <ResourceError error={lookup.error} reload={lookup.reload} />}
    {found && (found.state === 'CHECK_IN' ? <Space wrap>
      <Typography.Text strong>{found.vehicle.plateNumber}</Typography.Text>
      <Popconfirm title="Xe thực tế đang có mặt tại kho?" okText="Xác nhận" cancelText="Quay lại"
        onConfirm={() => record(found.vehicle, 'check-in')}>
        <Button disabled={mutation.saving}>Ghi nhận có mặt</Button>
      </Popconfirm>
    </Space> : <Alert type={found.state === 'PARKED' ? 'info' : 'warning'} showIcon message={parkingLookupMessage[found.state]} />)}
    <ResourceError error={list.error || mutation.error} reload={() => { mutation.clearError(); list.reload(); if (plate) lookup.reload(); }} />
    <Button onClick={list.reload}>Tải lại danh sách xe</Button>
    <Table<ParkedWarehouseVehicle> rowKey="id" loading={list.loading} dataSource={list.data?.items ?? []} pagination={paging(page, list.data, setPage)}
      scroll={{ x: 1020 }} locale={{ emptyText: 'Kho này hiện không có xe đang đỗ hoặc chờ xác nhận.' }} columns={[
        { title: 'Biển số', dataIndex: 'plateNumber' },
        { title: 'Kho', render: () => warehouse.name },
        { title: 'Hiện diện', render: (_, vehicle) =>
          <Tag color={vehicle.warehousePresentSince ? 'green' : 'gold'}>{vehicle.warehousePresentSince ? 'Đang đỗ' : 'Chưa xác minh'}</Tag> },
        { title: 'Trạng thái xe', render: (_, vehicle) => <Tag>{parkingStatusLabels[vehicle.status] ?? vehicle.status}</Tag> },
        { title: 'Giờ ghi nhận', render: (_, vehicle) => {
          const observedAt = vehicle.source === 'LAST_POSITION' || vehicle.source === 'REGISTERED_DEPOT'
            ? vehicle.lastLocationAt : vehicle.warehousePresentSince;
          return observedAt ? new Date(observedAt).toLocaleString('vi-VN', { timeZone: warehouse.timezone ?? 'Asia/Ho_Chi_Minh' }) : 'Chưa có giờ';
        } },
        { title: 'Nguồn ghi nhận', render: (_, vehicle) => parkingSourceLabels[vehicle.source] },
        { title: 'Thao tác', render: (_: unknown, vehicle: ParkedWarehouseVehicle) => {
          const parked = !!vehicle.warehousePresentSince;
          if (!parked && vehicle.status !== 'AVAILABLE') return null;
          const action = parked ? 'check-out' : 'check-in';
          return <Popconfirm key={action} title={`Xe ${vehicle.plateNumber} thực tế ${parked ? 'đã rời kho ngoài chuyến' : 'đang có mặt tại kho'}?`}
            okText="Xác nhận" cancelText="Quay lại" onConfirm={() => record(vehicle, action)}>
            <Button disabled={mutation.saving}>{parked ? 'Ghi nhận đã rời kho' : 'Ghi nhận có mặt'}</Button>
          </Popconfirm>;
        } },
      ]} />
  </Space>;
}
function WarehouseOperations({ warehouse, showHeading = true, readOnly = false }: { warehouse: Warehouse; showHeading?: boolean; readOnly?: boolean }) {
  const [tripPackageCode, setTripPackageCode] = useState('');
  const [handoffOrderNumber, setHandoffOrderNumber] = useState('');
  const { can, user } = useAuth();
  const scope = { branchId: warehouse.managingBranchId, locationId: warehouse.id };
  const canReceive = !readOnly && can('warehouses.receive', scope);
  const canRelease = !readOnly && can('warehouses.release', scope);
  const canReceiveAtAssignedWarehouse = canReceive && !!user?.grants.some(grant => grant.role === 'WAREHOUSE_OPERATOR' &&
    grant.scopeType === 'LOCATION' && grant.locationId === warehouse.id && grant.branchId === warehouse.managingBranchId &&
    grant.permissions.includes('warehouses.receive'));
  const canReleaseAtAssignedWarehouse = canRelease && !!user?.grants.some(g => g.role === 'WAREHOUSE_OPERATOR' &&
    g.scopeType === 'LOCATION' && g.branchId === warehouse.managingBranchId && g.locationId === warehouse.id && g.permissions.includes('warehouses.release'));
  const [receipt, setReceipt] = useState<ReceiptContext>(), [revision, setRevision] = useState(0), [tab, setTab] = useState('inbound');
  const [receiptQueueOpen, setReceiptQueueOpen] = useState(false);
  const [inventoryOpen, setInventoryOpen] = useState(false);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    const socket = getRealtimeSocket();
    if (!socket) return;
    let joined = false;
    const refresh = () => setRevision(n => n + 1);
    const join = () => {
      socket.emit('join:location', warehouse.id);
      if (joined) refresh();
      joined = true;
    };
    if (socket.connected) join();
    socket.on('connect', join);
    socket.on('warehouse:updated', refresh);
    socket.on('hub:order-updated', refresh);
    return () => { socket.off('connect', join); socket.off('warehouse:updated', refresh); socket.off('hub:order-updated', refresh); };
  }, [warehouse.id]);
  return <Card title={showHeading ? `${warehouse.code} — ${warehouse.name}` : undefined}><Typography.Paragraph>{warehouse.address}</Typography.Paragraph>
    {canReceiveAtAssignedWarehouse && <WarehouseReceivingStatus key={warehouse.id} warehouseId={warehouse.id} revision={revision} />}
    <Tabs activeKey={tab} onChange={nextTab => {
      if (nextTab !== 'stops') setTripPackageCode('');
      if (nextTab !== 'inbound') setHandoffOrderNumber('');
      setTab(nextTab);
    }} destroyOnHidden items={[
      { key: 'inbound', label: 'Người gửi bàn giao', children:
        <WarehouseInbound warehouse={warehouse} revision={revision} canReceive={canReceive} canConfirmPayment={canReceiveAtAssignedWarehouse} initialOrderNumber={handoffOrderNumber}
          onReceipt={setReceipt} onChanged={refresh} manage={() => setReceiptQueueOpen(true)} openInventory={() => setInventoryOpen(true)} />
      },
      ...(canReceiveAtAssignedWarehouse ? [{ key: 'counter', label: 'Đặt đơn tại quầy',
        children: <WarehouseCounterOrders warehouseId={warehouse.id} revision={revision} onHandoff={orderNumber => {
          setHandoffOrderNumber(orderNumber);
          refresh();
          setTab('inbound');
        }} /> }] : []),
      { key: 'temporary-orders', label: 'Đơn kho tạm', children: <WarehouseDestinationLookup warehouse={warehouse} revision={revision} view="temporary"
        onFindTrip={code => { setTripPackageCode(code); setTab('stops'); }} /> },
      { key: 'destination-order', label: 'Đơn kho đích',
        children: <WarehouseDestinationLookup warehouse={warehouse} revision={revision} onCollected={canReleaseAtAssignedWarehouse ? refresh : undefined}
          onFindTrip={code => { setTripPackageCode(code); setTab('stops'); }} /> },
      { key: 'stops', label: 'Chuyến tại kho', children: <WarehouseStops warehouse={warehouse} revision={revision} initialPackageCode={tripPackageCode}
        canReceive={canReceive} canRelease={canRelease} canReceiveCancellation={canReleaseAtAssignedWarehouse} onReceipt={setReceipt} /> },
      ...(canReceiveAtAssignedWarehouse ? [{ key: 'intake-bills', label: 'Hóa đơn',
        children: <WarehouseIntakeInvoices warehouse={warehouse} revision={revision} /> }] : []),
    ]} />
    <Modal title="Quản lý phiếu kiểm đếm" open={receiptQueueOpen} destroyOnHidden width={1120} footer={null} onCancel={() => setReceiptQueueOpen(false)}>
      <WarehouseReceipts warehouse={warehouse} revision={revision} onReceipt={canReceive ? setReceipt : undefined} onChanged={refresh} />
    </Modal>
    <Modal title="Kiện tại kho" open={inventoryOpen} destroyOnHidden width={1120} footer={null} onCancel={() => setInventoryOpen(false)}>
      <WarehouseInventory warehouse={warehouse} revision={revision} canReceive={canReceive} />
    </Modal>
    {canReceive && user && <WarehouseReceiptForm key={receipt?.draft?.id ?? receipt?.stop?.id ?? receipt?.packages.map(p => p.id).join(',') ?? 'closed'} locationId={warehouse.id} warehouseName={warehouse.name} operatorId={user.id} context={receipt} onClose={() => setReceipt(undefined)} onSaved={() => {
      refresh();
      if (receipt?.order) setReceiptQueueOpen(true);
    }} />}
  </Card>;
}

function WarehouseReceivingStatus({ warehouseId, revision }: { warehouseId: string; revision: number }) {
  const load = useCallback(() => hubApi.receivingStatus(warehouseId), [warehouseId]);
  const status = useHubResource(load, revision);
  const mutation = useHubMutation();
  const current = status.data;

  const change = async () => {
    if (!current) return;
    const body = { full: !current.full, expectedUpdatedAt: current.updatedAt };
    const result = await mutation.run('warehouse-receiving-status', body, key => hubApi.setReceivingStatus(warehouseId, body, key));
    if (result.ok || result.status === 409) status.reload();
  };

  return <Space wrap style={{ marginBottom: 12 }}>
    <ResourceError error={status.error || mutation.error} reload={() => { mutation.clearError(); status.reload(); }} />
    {status.loading && <Spin size="small" />}
    {current && <>
      <Tag color={current.full ? 'orange' : 'green'}>{current.full ? 'Kho đầy' : 'Tiếp nhận bình thường'}</Tag>
      <Popconfirm title={current.full ? 'Mở lại tiếp nhận tại kho?' : 'Xác nhận kho đang đầy?'}
        onConfirm={change} okText="Xác nhận" cancelText="Quay lại" disabled={mutation.saving || !!status.error}>
        <Button loading={mutation.saving} disabled={!!status.error}>
          {current.full ? 'Chuyển về bình thường' : 'Xác nhận kho đầy'}
        </Button>
      </Popconfirm>
    </>}
  </Space>;
}

const intakeMoney = (amount: number) => `${amount.toLocaleString('vi-VN')} ₫`;

function ConfirmIntakePayment({ warehouseId, orderId, version, amountVnd, mutation, onResult }: {
  warehouseId: string; orderId: string; version: number; amountVnd: number;
  mutation: ReturnType<typeof useHubMutation>; onResult: (ok: boolean) => void;
}) {
  const body = { version, amountVnd };
  return <Popconfirm title={`Xác nhận đã thu đủ ${intakeMoney(amountVnd)}?`} okText="Xác nhận" cancelText="Quay lại"
    onConfirm={async () => {
      const result = await mutation.run('warehouse-payment', { id: orderId, ...body },
        key => hubApi.confirmIntakePayment(warehouseId, orderId, body, key), `warehouse-payment:${warehouseId}`);
      if (result.ok || result.status === 409) onResult(result.ok);
    }}><Button type="primary" disabled={mutation.saving}>Xác nhận thanh toán</Button></Popconfirm>;
}

function WarehouseIntakeInvoices({ warehouse, revision }: WarehouseResource) {
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<WarehouseIntakeInvoice>();
  const load = useCallback(() => hubApi.intakeInvoices(warehouse.id, page), [warehouse.id, page]);
  const invoices = useHubResource(load, revision);
  const invoiceStatus = (invoice: WarehouseIntakeInvoice) => invoice.paidAt
    ? <Tag color="green">Đã thanh toán</Tag> : <Tag color="red">Khách từ chối cước</Tag>;
  const invoiceTime = (invoice: WarehouseIntakeInvoice) => {
    const timestamp = invoice.paidAt ?? invoice.refusedAt;
    return timestamp ? new Date(timestamp).toLocaleString('vi-VN', { timeZone: warehouse.timezone ?? 'Asia/Ho_Chi_Minh' }) : '—';
  };
  return <>
    <ResourceError error={invoices.error} reload={invoices.reload} />
    <Table<WarehouseIntakeInvoice> rowKey="id" loading={invoices.loading} dataSource={invoices.data?.items} pagination={paging(page, invoices.data, setPage)}
      locale={{ emptyText: invoices.loading || invoices.error ? null : 'Chưa có hóa đơn đã thanh toán hoặc bị từ chối.' }} columns={[
        { title: 'Mã đơn', dataIndex: 'orderNumber' },
        { title: 'Khách hàng', dataIndex: 'customerName' },
        { title: 'Số tiền', render: (_, invoice) => invoice.amountVnd == null ? '—' : intakeMoney(invoice.amountVnd) },
        { title: 'Trạng thái', render: (_, invoice) => invoiceStatus(invoice) },
        { title: 'Thời điểm xử lý', render: (_, invoice) => invoiceTime(invoice) },
        { title: 'Thao tác', render: (_, invoice) => <Button onClick={() => setSelected(invoice)}>Xem chi tiết</Button> },
      ]} />
    <Modal title="Chi tiết hóa đơn" open={!!selected} onCancel={() => setSelected(undefined)} footer={null} width={1100}>
      {selected && <><Descriptions column={2} items={[
        { key: 'order', label: 'Mã đơn', children: selected.orderNumber },
        { key: 'customer', label: 'Khách hàng', children: selected.customerName },
        { key: 'warehouse', label: 'Kho nguồn', children: warehouse.name },
        { key: 'status', label: 'Trạng thái', children: invoiceStatus(selected) },
        { key: 'amount', label: selected.paidAt ? 'Đã thu' : 'Cước khách từ chối', children: selected.amountVnd == null ? '—' : intakeMoney(selected.amountVnd) },
        { key: 'time', label: 'Thời điểm xử lý', children: invoiceTime(selected) },
        { key: 'operator', label: 'Nhân viên xử lý', children: selected.operatorName ?? '—' },
        ...(selected.refusedAt ? [{ key: 'reason', label: 'Lý do', children: selected.refusalReason ?? '—' }] : []),
      ]} />
        <Typography.Title level={5} style={{ marginTop: 20 }}>Phiếu kiểm đếm của đơn</Typography.Title>
        <WarehouseReceipts key={selected.id} warehouse={warehouse} revision={revision} orderId={selected.id} />
      </>}
    </Modal>
  </>;
}

type CreateWarehouseValues = WarehouseProfile & { branchId: string; code: string; provinceCode: string };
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
  const { can, user } = useAuth(); const [page, setPage] = useState(1), [open, setOpen] = useState(false); const [form] = Form.useForm<RouteValues>();
  const [editingTariff, setEditingTariff] = useState<ServiceRoute>();
  const [status, setStatus] = useState<HubRouteFilters['status']>('current'), [editing, setEditing] = useState<ServiceRoute>();
  const load = useCallback(() => hubApi.routes(page, { status }), [page, status]); const r = useHubResource(load), mutation = useHubMutation();
  const commonPolicyVersion = r.data?.items.find(route => route.commonFreightPolicyVersion)?.commonFreightPolicyVersion;
  return <><ServiceRouteEffectivity route={editing} close={() => setEditing(undefined)} saved={r.reload} />
    <ServiceRouteFreightTariff route={editingTariff} close={() => setEditingTariff(undefined)} saved={r.reload} />
    {commonPolicyVersion && <Alert type="info" showIcon message={`Đang áp dụng biểu cước chung · Phiên bản ${commonPolicyVersion}`} />}
    {can('warehouses.manage') && <Select aria-label="Lọc hiệu lực tuyến" style={{ width: 220 }} value={status} onChange={value => { setStatus(value); setPage(1); }} options={[
      { value: 'current', label: 'Đang hiệu lực' }, { value: 'all', label: 'Tất cả tuyến' }, { value: 'scheduled', label: 'Sắp hiệu lực' }, { value: 'inactive', label: 'Đã ngừng' }, { value: 'expired', label: 'Hết thời hạn' },
    ]} />}
    <Space><Button onClick={r.reload}>Tải lại tuyến</Button>{can('warehouses.manage') && <Button onClick={() => { form.resetFields(); setOpen(true); mutation.clearError(); }}>Thêm tuyến phục vụ</Button>}</Space><ResourceError error={r.error} reload={r.reload} />
    <Table<ServiceRoute> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} columns={[...(can('warehouses.manage') ? [{ title: 'Quản lý tuyến', render: (_: unknown, route: ServiceRoute) => <Space>
      <Button disabled={!route.updatedAt} onClick={() => setEditing(route)}>Đổi hiệu lực</Button>
      {isCompanyAdmin(user) && !commonPolicyVersion && <Button disabled={!route.updatedAt} onClick={() => setEditingTariff(route)}>Biểu cước</Button>}
    </Space> }] : []), { title: 'Trạng thái', render: (_, route) => route.active ? 'Cho phép sử dụng' : 'Đã ngừng' }, { title: 'Kho nguồn (ID)', dataIndex: 'sourceLocationId' }, { title: 'Kho đích (ID)', dataIndex: 'destinationLocationId' }, { title: 'Hiệu lực từ', render: (_, r) => new Date(r.effectiveFrom).toLocaleString('vi-VN') }, { title: 'Đến trước', render: (_, r) => r.effectiveTo ? new Date(r.effectiveTo).toLocaleString('vi-VN') : 'Chưa có ngày kết thúc' }]} scroll={{ x: 900 }} />
    <Modal title="Khai báo tuyến phục vụ có hướng" open={open} footer={null} onCancel={() => { if (!mutation.saving) setOpen(false); }}><ResourceError error={mutation.error} reload={r.reload} /><Form form={form} layout="vertical" disabled={mutation.saving} onFinish={async v => {
      const body = { sourceLocationId: v.sourceLocationId, destinationLocationId: v.destinationLocationId, effectiveFrom: dayjs.tz(v.effectiveFrom, 'Asia/Ho_Chi_Minh').toISOString(), ...(v.effectiveTo ? { effectiveTo: dayjs.tz(v.effectiveTo, 'Asia/Ho_Chi_Minh').toISOString() } : {}) };
      const result = await mutation.run('create-route', body, key => hubApi.createRoute(body, key)); if (result.ok) { setOpen(false); r.reload(); }
    }}><Form.Item name="sourceLocationId" label="Kho nguồn" rules={required}><WarehouseSelect label="Kho nguồn tuyến" /></Form.Item><Form.Item name="destinationLocationId" label="Kho đích" rules={required}><WarehouseSelect label="Kho đích tuyến" /></Form.Item><Form.Item name="effectiveFrom" label="Hiệu lực từ (giờ Việt Nam)" rules={required}><Input type="datetime-local" /></Form.Item><Form.Item name="effectiveTo" label="Đến trước (giờ Việt Nam)"><Input type="datetime-local" /></Form.Item><Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu tuyến phục vụ</Button></Form></Modal>
  </>;
}
export default function WarehousesPage() {
  const { can, user, branchId } = useAuth();
  const { message } = App.useApp();
  const [page, setPage] = useState(1), [selected, setSelected] = useState<Warehouse>(), [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Warehouse>();
  const [deactivationTarget, setDeactivationTarget] = useState<Warehouse>();
  const load = useCallback(() => hubApi.warehouses(page, 25, search || undefined), [page, search]); const r = useHubResource(load), mutation = useHubMutation();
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
  const canManage = admin && can('warehouses.manage');
  const canReconcileVehicles = !!selected && selected.active !== false && admin &&
    can('trips.plan', { branchId: selected.managingBranchId });
  const closeForm = () => { setOpen(false); setEditing(undefined); mutation.clearError(); };
  const save = async (values: CreateWarehouseValues) => {
    const { branchId, code, provinceCode, ...profile } = values;
    const version = editing?.updatedAt;
    if (editing && !version) return;
    const result = editing && version
      ? await mutation.run('update-warehouse', { id: editing.id, version, ...profile }, key => hubApi.updateWarehouse(editing.id, { expectedUpdatedAt: version, ...profile }, key))
      : await mutation.run('create-warehouse', values, key => hubApi.createWarehouse({ branchId, code, provinceCode, ...profile }, key));
    if (result.ok) {
      setSelected(current => !editing || current?.id === result.value.id ? result.value : current);
      closeForm(); r.reload();
      void message.success(editing ? 'Đã cập nhật kho' : 'Đã tạo kho');
    }
  };
  const deactivate = async (warehouse: Warehouse) => {
    const version = warehouse.updatedAt;
    if (!version || mutation.saving) return;
    setDeactivationTarget(undefined);
    const result = await mutation.run('deactivate-warehouse', { id: warehouse.id, version },
      key => hubApi.deactivateWarehouse(warehouse.id, version, key));
    if (result.ok) {
      setSelected(current => current?.id === warehouse.id ? result.value : current);
      r.reload();
      void message.success('Đã ngừng hoạt động kho');
    } else if (result.status === 409) r.reload();
  };
  return <main id="main-content" className="tms-page" style={{ padding: 20 }}>
    <Typography.Title level={2}>{admin ? 'Kho và tuyến phục vụ' : operating ? 'Kho & giao nhận kiện' : 'Tra cứu kho'}</Typography.Title>
    {singleWarehouse ? <>
      <ResourceError error={r.error} reload={r.reload} />
      {r.loading && !assignedWarehouse && <Spin aria-label="Đang tải kho được cấp" />}
      {!r.loading && !r.error && !assignedWarehouse && <Empty description="Chưa có kho được cấp đang hoạt động" />}
      {assignedWarehouse && <WarehouseOperations key={assignedWarehouse.id} warehouse={assignedWarehouse} />}
    </> :
    <Tabs items={[{ key: 'operations', label: admin ? 'Danh sách kho' : 'Kho vận hành', children: <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search aria-label="Tìm theo tên kho hoặc địa chỉ" placeholder="Tên kho hoặc địa chỉ" enterButton="Tìm kiếm" allowClear maxLength={150}
          style={{ width: 380, maxWidth: '100%' }} onSearch={value => { setPage(1); setSearch(value.trim()); }} />
        <Button onClick={r.reload} loading={r.loading}>Tải lại danh sách kho</Button>
        {can('warehouses.manage') && <Button type="primary" onClick={() => { form.resetFields(); setOpen(true); mutation.clearError(); }}>Thêm kho vận tải</Button>}
      </Space>
      <ResourceError error={r.error || (!open ? mutation.error : '')} reload={() => { mutation.clearError(); r.reload(); }} />
      <Table<Warehouse> rowKey="id" loading={r.loading} dataSource={r.data?.items ?? []} pagination={paging(page, r.data, setPage)} scroll={{ x: 750 }}
        locale={{ emptyText: search && !r.loading && !r.error ? 'Không tìm thấy kho phù hợp' : undefined }} columns={[
        { title: 'Mã kho', dataIndex: 'code' }, { title: 'Tên kho', dataIndex: 'name' }, { title: 'Địa chỉ', dataIndex: 'address' },
        { title: 'Mã tỉnh', dataIndex: 'provinceCode' }, { title: 'Trạng thái', render: (_, w) => <Tag>{w.active === false ? 'Ngừng hoạt động' : 'Hoạt động'}</Tag> },
        { title: admin ? 'Thao tác' : 'Vận hành', width: admin ? 156 : undefined, render: (_, w) => admin ? <Space size={6}>
          <Tooltip title="Xem cấu hình kho" trigger={['hover', 'focus']}>
            <Button aria-label="Xem cấu hình kho" icon={<EyeOutlined />} onClick={() => setSelected(w)} />
          </Tooltip>
          {canManage && <Tooltip title="Cập nhật" trigger={['hover', 'focus']}>
            <Button aria-label="Cập nhật" icon={<EditOutlined />} disabled={!w.updatedAt || mutation.saving} onClick={() => {
              form.resetFields();
              form.setFieldsValue({ name: w.name, address: w.address, latitude: w.latitude, longitude: w.longitude,
                workStartTime: w.workStartTime, workEndTime: w.workEndTime });
              mutation.clearError(); setEditing(w); setOpen(true);
            }} />
          </Tooltip>}
          {canManage && w.active !== false && <Tooltip title="Ngừng hoạt động" trigger={['hover', 'focus']}>
            <Button aria-label="Ngừng hoạt động" icon={<StopOutlined />} danger disabled={!w.updatedAt || mutation.saving || r.loading}
              onClick={() => setDeactivationTarget(w)} />
          </Tooltip>}
        </Space> : <Button disabled={w.active === false} onClick={() => setSelected(w)}>Mở kho</Button> },
      ]} />
    </> }, ...(!locationOnly ? [{ key: 'routes', label: 'Tuyến phục vụ toàn mạng', children: <ServiceRoutes /> }] : []), ...(can('warehouses.manage') ? [{ key: 'doors', label: 'Cửa xe & xếp dỡ', children: <VehicleDoorSettings /> }] : []), ...(can('warehouses.manage') && can('branches.manage') ? [{ key: 'network-config', label: 'Miền & mã tỉnh', children: <HubNetworkConfig /> }] : [])]} />}
    {!singleWarehouse && <Drawer
      title={selected ? `${admin ? 'Cấu hình kho' : 'Tra cứu kho'} ${selected.code} — ${selected.name}` : undefined}
      width={admin && !canReconcileVehicles ? 'min(100vw, 620px)' : 'min(100vw, 1120px)'}
      open={!!selected}
      onClose={() => setSelected(undefined)}
    >
      {selected && (admin ? <Tabs key={selected.id} items={[
        { key: 'overview', label: 'Thông tin kho', children: <Descriptions size="small" column={1} items={[
        { key: 'branch', label: 'Chi nhánh quản lý', children: user?.branches.find(branch => branch.id === selected.managingBranchId)?.name ?? '—' },
        { key: 'address', label: 'Địa chỉ', children: selected.address },
        { key: 'hours', label: 'Giờ phục vụ', children: selected.workStartTime && selected.workEndTime ? `${selected.workStartTime} – ${selected.workEndTime}` : 'Chưa ghi nhận' },
        { key: 'coordinates', label: 'Tọa độ', children: `${selected.latitude}, ${selected.longitude}` },
        ]} /> },
        { key: 'operations', label: 'Hàng và chuyến tại kho', children: <WarehouseOperations warehouse={selected} showHeading={false} readOnly /> },
        ...(canReconcileVehicles ? [{ key: 'reconciliation', label: 'Đối soát vị trí xe',
          children: <DispatchVehicleReconciliation warehouse={selected} /> }] : []),
      ]} /> : <WarehouseOperations key={selected.id} warehouse={selected} showHeading={false} />)}
    </Drawer>}
    <Modal title={deactivationTarget ? `Ngừng hoạt động kho ${deactivationTarget.code}?` : undefined}
      open={!!deactivationTarget} okText="Ngừng hoạt động" cancelText="Quay lại" okButtonProps={{ danger: true }}
      onCancel={() => setDeactivationTarget(undefined)}
      onOk={() => { if (deactivationTarget) void deactivate(deactivationTarget); }}>
      Kho sẽ được loại khỏi lựa chọn vận hành. Lịch sử giao nhận vẫn được lưu.
    </Modal>
    <Modal title={editing ? `Cập nhật kho ${editing.code}` : 'Thêm kho vận tải'} open={open} footer={null} onCancel={() => { if (!mutation.saving) closeForm(); }}>
      {mutation.error && <Alert type="error" showIcon message={mutation.error} />}
      <Form form={form} layout="vertical" disabled={mutation.saving} onFinish={save}>
      {!editing && <>
        <Form.Item name="branchId" label="Chi nhánh quản lý" rules={required}><Select options={user?.branches.filter(b => can('warehouses.manage', { branchId: b.id })).map(b => ({ value: b.id, label: b.name }))} /></Form.Item>
        <Form.Item name="code" label="Mã kho (chữ hoa, số, _ hoặc -)" rules={[...required, { pattern: /^[A-Z0-9_-]{2,40}$/, message: 'Mã kho cần 2–40 chữ hoa, số, _ hoặc -' }]}><Input maxLength={40} /></Form.Item>
        <Form.Item name="provinceCode" label="Mã tỉnh" rules={required}><Input maxLength={20} /></Form.Item>
      </>}
      <Form.Item name="name" label="Tên kho" rules={[{ required: true, whitespace: true, message: 'Nhập tên kho' }]}><Input maxLength={200} /></Form.Item>
      <Form.Item name="address" label="Địa chỉ kho" rules={[{ required: true, whitespace: true, message: 'Nhập địa chỉ kho' }]}><Input maxLength={1000} /></Form.Item>
      <Row gutter={12}><Col span={12}><Form.Item name="latitude" label="Vĩ độ" rules={required}><InputNumber min={-90} max={90} /></Form.Item></Col><Col span={12}><Form.Item name="longitude" label="Kinh độ" rules={required}><InputNumber min={-180} max={180} /></Form.Item></Col></Row>
      <Row gutter={12}><Col span={12}><Form.Item name="workStartTime" label="Giờ mở kho" rules={required}><Input type="time" /></Form.Item></Col><Col span={12}><Form.Item name="workEndTime" label="Giờ đóng kho" rules={required}><Input type="time" /></Form.Item></Col></Row><Button htmlType="submit" type="primary" loading={mutation.saving}>{editing ? 'Lưu cập nhật' : 'Lưu kho vận tải'}</Button>
    </Form></Modal>
  </main>;
}
