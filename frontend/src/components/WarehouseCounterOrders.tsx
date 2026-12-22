import { useCallback, useEffect, useState } from 'react';
import { Alert, App, Button, Card, Checkbox, Col, Descriptions, Form, Input, Row, Select, Space, Table, Typography } from 'antd';
import { mapboxApi } from '../api/client';
import { counterStages, hubApi, type CounterOrder, type CounterOrderInput, type CounterRecipientAddress } from '../api/hub';
import { prepareHubOrderItems } from '../utils/hubOrderItems';
import { useHubMutation, useHubResource } from '../utils/useHubResource';
import { MapLocationPickerModal } from './MapLocationPickerModal';
import PackageFields, { blankPackage } from './PackageFields';

const required = [{ required: true, message: 'Vui lòng nhập thông tin' }];
const normalizedPhone = (value: string) => value.trim().replace(/^\+84/, '0');
const phonePattern = /^0[1-9]\d{8,9}$/;
const money = (value: number) => `${value.toLocaleString('vi-VN')} ₫`;
const blankLine = () => ({ description: '', packageType: 'CARTON', packages: [blankPackage()] });
type CounterOrderForm = Omit<CounterOrderInput, 'sender' | 'destinationLocationId' | 'recipientAddress'> & {
  sender: Pick<CounterOrderInput['sender'], 'name'>;
};

export default function WarehouseCounterOrders({ warehouseId, revision, onHandoff }: {
  warehouseId: string;
  revision: number;
  onHandoff: (orderNumber: string) => void;
}) {
  const [page, setPage] = useState(1);
  const drafts = useHubResource(useCallback(() => hubApi.counterOrders(warehouseId, page), [warehouseId, page]), revision);
  const [form] = Form.useForm<CounterOrderForm>();
  const [phone, setPhone] = useState('');
  const [phoneToLookup, setPhoneToLookup] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [address, setAddress] = useState('');
  const [addressQuery, setAddressQuery] = useState('');
  const [recipientAddress, setRecipientAddress] = useState<CounterRecipientAddress>();
  const [mapOpen, setMapOpen] = useState(false);
  const addresses = useHubResource(useCallback(async () => {
    if (addressQuery.length < 2) return;
    return { query: addressQuery, matches: await mapboxApi.geocode(addressQuery) };
  }, [addressQuery]));
  const destination = useHubResource(useCallback(async () => {
    if (!recipientAddress) return;
    return { point: recipientAddress, warehouse: await hubApi.counterDestination(warehouseId, recipientAddress) };
  }, [warehouseId, recipientAddress]));
  const destinationWarehouse = destination.data?.point === recipientAddress ? destination.data?.warehouse : undefined;
  const [quote, setQuote] = useState<CounterOrder>();
  const [confirmed, setConfirmed] = useState<CounterOrder>();
  const [username, setUsername] = useState<string>();
  const mutation = useHubMutation();
  const { message, modal } = App.useApp();
  const number = normalizedPhone(phone);
  const validPhone = phonePattern.test(number);
  useEffect(() => {
    if (!validPhone) return;
    const timer = window.setTimeout(() => setPhoneToLookup(number), 350);
    return () => window.clearTimeout(timer);
  }, [number, validPhone]);
  const customerLookup = useHubResource(useCallback(async () => {
    if (!phoneToLookup) return;
    return { phone: phoneToLookup, customers: await hubApi.counterCustomers(warehouseId, phoneToLookup) };
  }, [warehouseId, phoneToLookup]));
  const lookup = validPhone && customerLookup.data?.phone === number ? customerLookup.data : undefined;
  const selected = lookup?.customers.length === 1 ? lookup.customers[0] : lookup?.customers.find(customer => customer.id === selectedId);
  const canEnterOrder = !!lookup && (!lookup.customers.length || !!selected) && selected?.accountStatus !== 'UNAVAILABLE';
  const retryScope = `warehouse-counter:${warehouseId}`;

  useEffect(() => {
    form.setFieldValue(['sender', 'name'], selected?.name ?? '');
  }, [form, lookup, selected]);

  function selectRecipientAddress(point: CounterRecipientAddress) {
    setAddress(point.address);
    setAddressQuery('');
    setRecipientAddress(point);
    mutation.clearError();
  }

  async function create(values: CounterOrderForm) {
    if (!canEnterOrder || !lookup || !recipientAddress || !destinationWarehouse || values.packagesVerified !== true) return;
    const body: CounterOrderInput = { ...values, customerId: selected?.id,
      destinationLocationId: destinationWarehouse.id, recipientAddress,
      sender: { name: values.sender.name.trim(), phone: lookup.phone },
      recipient: { name: values.recipient.name.trim(), phone: values.recipient.phone.trim() },
      items: prepareHubOrderItems(values.items, { includeTopLoad: false }) };
    const result = await mutation.run('counter-create', body, key => hubApi.createCounterOrder(warehouseId, body, key), retryScope);
    if (!result.ok) return;
    void message.success(`Đã gửi đơn ${result.value.orderNumber} chờ Admin duyệt.`);
    setUsername(result.value.createdUsername ?? undefined);
    setPhone('');
    setPhoneToLookup('');
    setSelectedId(undefined);
    setAddress('');
    setAddressQuery('');
    setRecipientAddress(undefined);
    form.resetFields();
    setPage(1);
    drafts.reload();
  }

  async function finish(order: CounterOrder, accepted: boolean) {
    if (accepted) {
      const result = await mutation.run('counter-confirm', order, key => hubApi.confirmCounterOrder(warehouseId, order, key), retryScope);
      if (!result.ok) {
        if (result.status === 409) drafts.reload();
        return;
      }
      setConfirmed(result.value);
    } else {
      const body = { version: order.version, reason: 'Dừng đặt đơn tại quầy trước khi xác nhận dịch vụ' };
      const result = await mutation.run('counter-cancel', { id: order.id, ...body },
        key => hubApi.cancelCounterDraft(warehouseId, order.id, body, key), retryScope);
      if (!result.ok) return;
      void message.success('Đã hủy báo giá.');
    }
    setQuote(undefined);
    setPage(1);
    drafts.reload();
  }

  return <Space direction="vertical" size="middle" style={{ width: '100%' }}>
    {mutation.error && <Alert type="error" showIcon message={mutation.error} />}
    {username && <Alert type="success" showIcon message={`Đã cấp tài khoản Shop ${username}`}
      description="Giao thông tin đăng nhập trực tiếp cho khách." closable onClose={() => setUsername(undefined)} />}
    {confirmed && <Alert type="success" showIcon message={`Đã xác nhận ${confirmed.orderNumber}`}
      action={<Button onClick={() => onHandoff(confirmed.orderNumber)}>Tiếp nhận kiện</Button>} />}
    {quote && <Card size="small" title="Báo giá chờ khách đồng ý">
      <Descriptions size="small" column={1} items={[
        { key: 'id', label: 'Mã đơn', children: quote.orderNumber },
        { key: 'customer', label: 'Khách gửi', children: quote.customerName },
        { key: 'destination', label: 'Kho đích', children: quote.destinationAddress },
        { key: 'amount', label: 'Tổng cước dự kiến', children: money(quote.amountVnd) },
        { key: 'fee', label: 'Phụ phí bảo vệ hàng đã gồm trong cước', children: money(quote.protectionFeeVnd) },
      ]} />
      <Space wrap>
        <Button type="primary" loading={mutation.saving} onClick={() => modal.confirm({
          title: 'Khách đã đồng ý phương án và cước dự kiến?',
          content: 'Cước cuối sẽ tính từ số đo và số kiện kho thực nhận.',
          okText: 'Ghi nhận khách đã đồng ý', cancelText: 'Quay lại', onOk: () => finish(quote, true),
        })}>Xác nhận khách đồng ý</Button>
        <Button danger disabled={mutation.saving} onClick={() => modal.confirm({
          title: 'Hủy báo giá tại quầy?', content: quote.orderNumber, okText: 'Hủy báo giá',
          cancelText: 'Quay lại', onOk: () => finish(quote, false),
        })}>Hủy báo giá</Button>
        <Button disabled={mutation.saving} onClick={() => setQuote(undefined)}>Để sau</Button>
      </Space>
    </Card>}
    {!quote && <Card size="small" title="Tạo đơn liên kho tại quầy">
      <label htmlFor="counter-phone">Số điện thoại khách gửi</label>
      <Input id="counter-phone" value={phone} type="tel" placeholder="Ví dụ 0901234567"
        disabled={mutation.saving} maxLength={16} style={{ maxWidth: 420, display: 'block', marginBottom: 12 }}
        onChange={event => {
          const value = event.target.value;
          setPhone(value);
          if (normalizedPhone(value) !== number) setSelectedId(undefined);
          mutation.clearError();
        }} />
      {phone.trim() && !validPhone && <Typography.Text type="secondary">Nhập số điện thoại bắt đầu bằng 0 hoặc +84.</Typography.Text>}
      {validPhone && !lookup && (phoneToLookup !== number || customerLookup.loading) &&
        <Typography.Text type="secondary" role="status">Đang tra cứu hồ sơ khách…</Typography.Text>}
      {validPhone && phoneToLookup === number && customerLookup.error &&
        <Alert type="error" showIcon message={customerLookup.error} action={<Button onClick={customerLookup.reload}>Thử lại</Button>} />}
      {lookup && !lookup.customers.length && <Alert type="info" showIcon message="Nhập họ tên khách gửi. Hệ thống sẽ cấp tài khoản Shop khi lưu đơn." />}
      {lookup && lookup.customers.length > 1 && <Select aria-label="Hồ sơ khách" placeholder="Có nhiều hồ sơ cùng số, chọn hồ sơ đã đối chiếu"
        value={selectedId} disabled={mutation.saving} style={{ width: '100%', maxWidth: 420, marginBottom: 12 }}
        options={lookup.customers.map(customer => ({ value: customer.id, label: `${customer.name} · ${customer.phone}` }))}
        onChange={setSelectedId} />}
      {selected?.accountStatus === 'ACTIVE' && <Alert message="Đơn sẽ hiển thị trên tài khoản Shop hiện có của khách." type="success" showIcon />}
      {selected?.accountStatus === 'UNLINKED' && <Alert message="Hệ thống sẽ cấp tài khoản Shop cho hồ sơ này khi lưu đơn." type="info" showIcon />}
      {selected?.accountStatus === 'UNAVAILABLE' && <Alert message="Tài khoản liên kết đang ngừng hoạt động. Quản trị viên có thể kiểm tra quyền đăng nhập." type="warning" showIcon />}
      {canEnterOrder && <Form form={form} layout="vertical" disabled={mutation.saving} onFinish={create} initialValues={{ items: [blankLine()] }}>
        <Form.Item name={['sender', 'name']} label="Họ tên khách gửi" rules={[...required, { whitespace: true, max: 150 }]}
          style={{ maxWidth: 420 }}><Input /></Form.Item>
        <Form.Item label="Địa chỉ gửi đến" htmlFor="counter-recipient-address" required style={{ maxWidth: 620 }}>
          <Space direction="vertical" style={{ width: '100%' }}>
            <Input.Search id="counter-recipient-address" aria-label="Địa chỉ gửi đến"
              placeholder="Nhập số nhà, đường, phường/xã, tỉnh/thành" enterButton="Tìm địa chỉ" maxLength={300}
              value={address} loading={!!addressQuery && addresses.loading}
              onChange={event => {
                setAddress(event.target.value);
                setAddressQuery('');
                setRecipientAddress(undefined);
                mutation.clearError();
              }}
              onSearch={value => {
                const query = value.trim();
                if (query.length < 2) return;
                setRecipientAddress(undefined);
                if (query === addressQuery) addresses.reload();
                else setAddressQuery(query);
              }} />
            {addressQuery && addresses.error && <Alert type="error" showIcon message={addresses.error}
              action={<Button onClick={addresses.reload}>Thử lại</Button>} />}
            {!recipientAddress && addresses.data?.query === addressQuery && (
              addresses.data.matches.length ? <Select placeholder="Chọn địa chỉ đúng" aria-label="Kết quả tìm địa chỉ"
                style={{ width: '100%' }} virtual={false}
                options={addresses.data.matches.map((match, index) => ({ value: index, label: match.address }))}
                onChange={(index: number) => {
                  const point = addresses.data?.matches[index];
                  if (point) selectRecipientAddress(point);
                }} /> : <Alert type="warning" showIcon message="Chưa tìm thấy địa chỉ. Hãy nhập thêm phường/xã hoặc chọn vị trí trên bản đồ." />
            )}
            <Button onClick={() => setMapOpen(true)}>Chọn vị trí trên bản đồ</Button>
            {recipientAddress && destination.loading && <Typography.Text role="status">Đang tìm kho đích…</Typography.Text>}
            {recipientAddress && destination.error && <Alert type="error" showIcon message={destination.error}
              action={<Button onClick={destination.reload}>Thử lại</Button>} />}
            {destinationWarehouse && <Alert type="success" showIcon
              message={`Kho đích · ${destinationWarehouse.code} — ${destinationWarehouse.name}`}
              description={`${destinationWarehouse.address} · ${(destinationWarehouse.distanceMeters / 1000).toLocaleString('vi-VN', {
                maximumFractionDigits: 1,
              })} km đường bộ đến địa chỉ gửi đến`} />}
          </Space>
        </Form.Item>
        <Row gutter={16}>
          <Col xs={24} md={12}><Form.Item name={['recipient', 'name']} label="Họ tên người nhận" rules={[...required, { whitespace: true, max: 150 }]}><Input /></Form.Item></Col>
          <Col xs={24} md={12}><Form.Item name={['recipient', 'phone']} label="Số điện thoại người nhận" rules={[...required, { whitespace: true, max: 50 }]}><Input type="tel" /></Form.Item></Col>
        </Row>
        <Form.List name="items" rules={[{ validator: async (_, items: unknown[]) => {
          if (!items?.length || items.length > 100) throw new Error('Cần từ 1 đến 100 dòng hàng.');
        } }]}>{(fields, { add, remove }, { errors }) => <>
          {fields.map(field => <Card key={field.key} size="small" title={`Dòng hàng ${field.name + 1}`} style={{ marginBottom: 12 }}
            extra={<Button danger onClick={() => remove(field.name)}>Xóa dòng</Button>}>
            <Row gutter={16}>
              <Col xs={24} md={16}><Form.Item name={[field.name, 'description']} label="Mô tả hàng" rules={[...required, { whitespace: true }]}><Input maxLength={500} /></Form.Item></Col>
              <Col xs={24} md={8}><Form.Item name={[field.name, 'packageType']} label="Kiểu đóng gói" rules={required}><Input maxLength={50} /></Form.Item></Col>
            </Row>
            <PackageFields index={field.name} showTopLoad={false} />
          </Card>)}
          <Form.ErrorList errors={errors} /><Button onClick={() => add(blankLine())} disabled={fields.length >= 100}>Thêm dòng hàng</Button>
        </>}</Form.List>
        <Form.Item name="notes" label="Ghi chú" style={{ marginTop: 12 }}><Input.TextArea maxLength={5000} /></Form.Item>
        <Form.Item name="packagesVerified" valuePropName="checked" rules={[{ validator: async (_, value) => {
          if (value !== true) throw new Error('Vui lòng xác nhận đã kiểm đếm và đo từng kiện thực nhận.');
        } }]}>
          <Checkbox>Đã kiểm đếm, xác nhận kiện nguyên vẹn và đối chiếu số đo theo bản khai</Checkbox>
        </Form.Item>
        <Space direction="vertical" size={4}>
          <Typography.Text type="secondary">Gửi đơn đồng thời ghi nhận bạn đã đối chiếu thông tin khách tại quầy.</Typography.Text>
          <Button htmlType="submit" type="primary" loading={mutation.saving} disabled={!destinationWarehouse}>Tạo đơn và gửi Admin duyệt</Button>
        </Space>
      </Form>}
    </Card>}
    {mapOpen && <MapLocationPickerModal open title="Chọn vị trí gửi đến" countryOverview
      initialLocation={recipientAddress ?? { address: address.trim() }}
      onSelectLocation={selectRecipientAddress} onCancel={() => setMapOpen(false)} />}
    <Card size="small" title="Đơn tại quầy" extra={<Button onClick={drafts.reload}>Tải lại</Button>}>
      {drafts.error && <Alert type="error" showIcon message={drafts.error} action={<Button onClick={drafts.reload}>Tải lại</Button>} />}
      <Table<CounterOrder> size="small" rowKey="id" loading={drafts.loading} dataSource={drafts.data?.items ?? []} scroll={{ x: 720 }}
        locale={{ emptyText: 'Chưa có đơn tại quầy' }}
        pagination={{ current: page, pageSize: 25, total: drafts.data?.total, onChange: setPage, showSizeChanger: false }}
        columns={[
          { title: 'Mã đơn', dataIndex: 'orderNumber' },
          { title: 'Khách gửi', dataIndex: 'customerName' },
          { title: 'Kho đích', dataIndex: 'destinationAddress' },
          { title: 'Cước', render: (_, row) => money(row.amountVnd) },
          { title: 'Trạng thái', render: (_, row) => <>{counterStages[row.stage]}{row.reviewNote && <div>{row.reviewNote}</div>}</> },
          { title: 'Thao tác', render: (_, row) => row.stage === 'LEGACY_DRAFT'
            ? <Button disabled={mutation.saving} onClick={() => { mutation.clearError(); setQuote(row); }}>Mở báo giá</Button>
            : row.stage === 'PAYMENT_DUE' && <Button type="primary" onClick={() => onHandoff(row.orderNumber)}>Xử lý thanh toán</Button> },
        ]} />
    </Card>
  </Space>;
}
