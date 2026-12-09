import { useCallback, useState } from 'react';
import { Alert, Button, Card, Collapse, DatePicker, Descriptions, Form, Input, Modal, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import type { Dayjs } from 'dayjs';
import { costAmountPattern, costCategories, tripCostsApi, type CostCategory } from '../api/tripCosts';
import { useHubMutation, useHubResource } from '../utils/useHubResource';
import { formatCurrencyAmount as formatAmount } from '../utils/format';

type MoneyInput = { amountVnd: string; sourceReference: string };
type ActualInput = MoneyInput & { category: CostCategory; occurredAt: Dayjs };
type CostProps = { tripId: string; version: number } & (
  | { mode: 'plan'; canEstimate: boolean; approve?: (revision?: string) => Promise<void> }
  | { mode: 'monitor'; canRecord: boolean; canReview: boolean }
);

const categoryText = (category: string) => Object.entries(costCategories).find(([key]) => key === category)?.[1] ?? category;
const decisionLabel: Record<string, string> = { DRAFT: 'Nháp', PENDING: 'Chờ xác nhận', APPROVED: 'Đã xác nhận', REJECTED: 'Đã trả lại', CANCELLED: 'Đã hủy' };

const estimateCategories: Record<string, { title: string; basis: string; components?: Array<[string, string]> }> = {
  FUEL: { title: 'Nhiên liệu', basis: 'Mức tiêu hao trên tuyến và phụ trội theo tải', components: [
    ['FUEL_BASE', 'Nhiên liệu nền'], ['FUEL_LOAD_SURCHARGE', 'Phụ trội theo tải'],
  ] },
  VEHICLE: { title: 'Vận hành xe', basis: 'Chi phí vận hành cố định theo cấu hình xe' },
  DRIVER: { title: 'Lương và thù lao tài xế', basis: 'Phân bổ lương cố định và thù lao chạy chuyến', components: [
    ['DRIVER_FIXED_SALARY', 'Lương cố định phân bổ'], ['DRIVER_TRIP_PAY', 'Thù lao chạy chuyến'],
  ] },
  TOLL: { title: 'Cầu đường', basis: 'Phí theo các chặng trên tuyến' },
  OVERNIGHT: { title: 'Phụ cấp qua đêm', basis: 'Lịch nghỉ qua đêm và mức phụ cấp áp dụng' },
  TRANSFER: { title: 'Phí trung chuyển', basis: 'Phí xử lý trung chuyển được gán cho chuyến' },
};

const modelAdjustmentLabels = {
  CARGO_HOLDING: 'Chi phí giữ hàng theo thời gian',
  LATE_DELIVERY: 'Chi phí trễ giao theo mô hình',
  WEIGHT_BALANCE: 'Điểm phạt mất cân bằng tải quy đổi',
};

function EstimateBreakdown({ estimate }: { estimate: NonNullable<Awaited<ReturnType<typeof tripCostsApi.ledger>>['estimate']> }) {
  const details = estimate.costDetails;
  const rows: Array<{ category: string; amount: string | null }> = [...estimate.breakdown];
  if (details && !rows.some(row => row.category === 'TRANSFER')) rows.push({ category: 'TRANSFER', amount: null });
  return <Collapse size="small" style={{ marginBottom: 12 }} items={[{
    key: 'details',
    label: 'Chi tiết chi phí tối ưu',
    children: rows.length ? <>
      <Table size="small" rowKey="category" pagination={false} scroll={{ x: 490 }} dataSource={rows}
        columns={[
          { title: 'Khoản chi', dataIndex: 'category', render: (category: string) =>
            estimateCategories[category]?.title ?? categoryText(category) },
          { title: 'Căn cứ tính', render: (_, row) => {
            const definition = estimateCategories[row.category];
            if (!definition) return '—';
            return <Space direction="vertical" size={2}>
              {definition.basis}
              {details && definition.components?.map(([key, label]) => {
                const amount = details.components[key];
                return <Typography.Text type="secondary" key={key}>
                  {label} · {amount == null ? 'Chưa có số liệu' : formatAmount(amount)}
                </Typography.Text>;
              })}
            </Space>;
          } },
          { title: 'Dự toán', dataIndex: 'amount', align: 'right',
            render: (amount: string | null) => amount === null ? 'Chưa có số liệu' : formatAmount(amount) },
        ]}
        footer={() => <Space role="group" aria-label="Tổng dự toán vận hành">
          <strong>Tổng dự toán vận hành</strong><strong>{formatAmount(estimate.amountVnd)}</strong>
        </Space>}
      />
      {details ? <>
        <Typography.Paragraph strong style={{ marginTop: 12, marginBottom: 4 }}>Các khoản trong mô hình tối ưu</Typography.Paragraph>
        <Typography.Paragraph type="secondary">Các khoản dưới đây được theo dõi riêng khi so sánh phương án.</Typography.Paragraph>
        <Descriptions size="small" column={1} items={Object.entries(modelAdjustmentLabels).map(([key, label]) => ({
          key, label, children: details.modelAdjustments[key] != null ? formatAmount(details.modelAdjustments[key]) : 'Chưa có số liệu',
        }))} />
      </> : <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0 }}>
        Bản dự toán này lưu số tiền theo nhóm chi phí.
      </Typography.Paragraph>}
    </> : <Typography.Text type="secondary">Chưa có số tiền theo hạng mục từ kết quả tối ưu.</Typography.Text>,
  }]} />;
}

function MoneyFields({ actual }: { actual: boolean }) {
  return <>
    <Form.Item name="amountVnd" label="Số tiền (VND)" rules={[
      { required: true, message: 'Nhập số tiền.' },
      { pattern: costAmountPattern, message: 'Nhập tối đa 16 chữ số nguyên, tối đa 4 số lẻ, dùng dấu chấm cho phần lẻ.' },
    ]}><Input inputMode="decimal" placeholder="Ví dụ 150000" maxLength={21} /></Form.Item>
    <Form.Item name="sourceReference" label={actual ? 'Mã chứng từ hoặc căn cứ phát sinh' : 'Căn cứ dự toán'}
      rules={[{ required: true, whitespace: true, message: 'Nhập căn cứ để tra cứu lại.' }]}>
      <Input.TextArea rows={2} maxLength={500} />
    </Form.Item>
  </>;
}

export default function TripCosts(props: CostProps) {
  const { tripId, version, mode } = props;
  const [page, setPage] = useState(1);
  const load = useCallback(() => tripCostsApi.ledger(tripId, page), [tripId, page]);
  const ledger = useHubResource(load);
  const mutation = useHubMutation();
  const [form, setForm] = useState<'estimate' | 'actual' | null>(null);
  const [rejectedId, setRejectedId] = useState<string>();
  const [reason, setReason] = useState('');
  const [approving, setApproving] = useState(false);
  const estimate = ledger.data?.estimate;
  const openForm = (next: 'estimate' | 'actual') => { mutation.clearError(); setForm(next); };

  const saveEstimate = async (values: MoneyInput) => {
    const body = { ...values, planVersion: version, expectedRevision: estimate?.revision };
    const result = await mutation.run('estimate', body, () => tripCostsApi.saveEstimate(tripId, body));
    if (result.ok) { setForm(null); ledger.reload(); }
  };
  const recordActual = async (values: ActualInput) => {
    const body = { ...values, occurredAt: values.occurredAt.toISOString() };
    const result = await mutation.run('actual', body, key => tripCostsApi.record(tripId, key, body));
    if (result.ok) { setForm(null); setPage(1); ledger.reload(); }
  };
  const review = async (id: string, decision: 'APPROVED' | 'REJECTED', detail?: string) => {
    const result = await mutation.run('review', { id, decision, detail }, () => tripCostsApi.review(tripId, id, decision, detail));
    if (result.ok) { setRejectedId(undefined); ledger.reload(); }
  };
  const approvePlan = async () => {
    if (props.mode !== 'plan' || !props.approve || ledger.data?.planVersion !== version) return;
    setApproving(true);
    try { await props.approve(estimate?.revision); }
    finally { setApproving(false); ledger.reload(); }
  };

  return <Card size="small" title={mode === 'plan' ? 'Dự toán chuyến' : 'Đối soát chi phí chuyến'} style={{ marginBottom: 12 }}
    extra={ledger.data && (props.mode === 'plan'
      ? <Space>
          {props.canEstimate && ledger.data.planVersion === version && !estimate?.approvedAt &&
            <Button onClick={() => openForm('estimate')}>{estimate ? 'Cập nhật dự toán' : 'Nhập dự toán'}</Button>}
          {props.approve && <Button type="primary" loading={approving} disabled={ledger.data.planVersion !== version} onClick={approvePlan}>Duyệt kế hoạch</Button>}
        </Space>
      : props.canRecord && <Button onClick={() => openForm('actual')}>Ghi nhận khoản chi</Button>)}>
    {ledger.loading && <Spin size="small" aria-label="Đang tải chi phí chuyến" />}
    {ledger.error && <Alert type="error" message={ledger.error} action={<Button onClick={ledger.reload}>Thử lại</Button>} />}
    {mutation.error && !form && !rejectedId && <Alert type="error" message={mutation.error} />}
    {ledger.data && <>
      <Descriptions size="small" column={{ xs: 1, md: 2, xl: 3 }} items={[
        { key: 'estimate', label: estimate?.approvedAt ? 'Dự toán đã duyệt' : 'Dự toán kế hoạch',
          children: estimate ? <Space wrap><strong>{formatAmount(estimate.amountVnd)}</strong><Tag>Phiên bản {estimate.planVersion}</Tag></Space> : 'Chưa đủ dữ liệu tính' },
        ...(mode === 'monitor' ? [
          { key: 'actual', label: 'Các khoản thực tế đã xác nhận',
            children: ledger.data.approved.map(total => `${formatAmount(total.amount, total.currency)} (${total.count} khoản)`).join(' · ') || 'Chưa ghi nhận' },
          { key: 'delta', label: 'Chênh lệch VND đang ghi nhận', children: formatAmount(ledger.data.differenceVnd) },
        ] : []),
      ]} />
      {estimate && <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        {estimate.source === 'MANUAL' ? estimate.sourceReference :
          ['Kết quả tối ưu', estimate.sourceReference?.match(/#\d+$/)?.[0]].filter(Boolean).join(' · ')}
      </Typography.Paragraph>}
      {estimate?.source === 'OPTIMIZER' && <EstimateBreakdown estimate={estimate} />}
      {estimate?.source === 'MANUAL' && <Typography.Paragraph type="secondary">
        Dự toán nhập theo tổng.
      </Typography.Paragraph>}
      {ledger.data.selectionReason && <Typography.Paragraph>
        <strong>Lý do chọn phương án</strong> · {ledger.data.selectionReason}
      </Typography.Paragraph>}
      {mode === 'monitor' && <Table
        size="small" rowKey="id" scroll={{ x: 760 }} dataSource={ledger.data.entries}
        locale={{ emptyText: 'Chưa có khoản chi thực tế' }}
        pagination={{ current: page, pageSize: 25, total: ledger.data.count, showSizeChanger: false, onChange: setPage }}
        columns={[
          { title: 'Khoản chi', dataIndex: 'category', render: categoryText },
          { title: 'Số tiền', render: (_, row) => formatAmount(row.amount, row.currency) },
          { title: 'Phát sinh lúc', dataIndex: 'occurredAt', render: (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' }) },
          { title: 'Chứng từ / căn cứ', dataIndex: 'sourceReference', render: value => value || '—' },
          { title: 'Trạng thái', render: (_, row) => <Space direction="vertical" size={0}>
            <Tag>{decisionLabel[row.approvalStatus] ?? row.approvalStatus}</Tag>
            {row.reviewReason && <Typography.Text type="secondary">{row.reviewReason}</Typography.Text>}
          </Space> },
          ...(props.canReview ? [{ title: 'Đối soát', render: (_: unknown, row: NonNullable<typeof ledger.data>['entries'][number]) =>
            row.approvalStatus === 'PENDING' && <Space>
              <Button size="small" disabled={mutation.saving} onClick={() => void review(row.id, 'APPROVED')}>Xác nhận</Button>
              <Button size="small" disabled={mutation.saving} onClick={() => { mutation.clearError(); setReason(''); setRejectedId(row.id); }}>Trả lại</Button>
            </Space> }] : []),
        ]}
      />}
    </>}
    <Modal title={form === 'estimate' ? 'Cập nhật dự toán' : 'Ghi nhận khoản chi'} open={!!form} footer={null}
      onCancel={() => { if (!mutation.saving) setForm(null); }} destroyOnClose>
      {mutation.error && <Alert type="error" message={mutation.error} />}
      {form === 'estimate' && <Form<MoneyInput> layout="vertical" onFinish={saveEstimate}
        initialValues={{ amountVnd: estimate?.amountVnd, sourceReference: estimate?.source === 'MANUAL' ? estimate.sourceReference : undefined }}>
        <MoneyFields actual={false} />
        <Button htmlType="submit" type="primary" loading={mutation.saving}>Lưu dự toán</Button>
      </Form>}
      {form === 'actual' && <Form<ActualInput> layout="vertical" onFinish={recordActual}>
        <Form.Item name="category" label="Khoản chi" rules={[{ required: true }]}><Select options={
          Object.entries(costCategories).map(([value, label]) => ({ value, label }))
        } /></Form.Item>
        <Form.Item name="occurredAt" label="Thời điểm phát sinh (giờ trên thiết bị)" rules={[{ required: true }]}><DatePicker showTime format="DD/MM/YYYY HH:mm" /></Form.Item>
        <MoneyFields actual />
        <Button htmlType="submit" type="primary" loading={mutation.saving}>Gửi đối soát</Button>
      </Form>}
    </Modal>
    <Modal title="Trả lại khoản chi" open={!!rejectedId} onCancel={() => { if (!mutation.saving) setRejectedId(undefined); }}
      okText="Trả lại" cancelText="Hủy" okButtonProps={{ disabled: !reason.trim(), loading: mutation.saving }}
      onOk={() => rejectedId && void review(rejectedId, 'REJECTED', reason.trim())}>
      {mutation.error && <Alert type="error" message={mutation.error} />}
      <Input.TextArea aria-label="Lý do trả lại" placeholder="Ghi rõ lý do trả lại khoản chi" value={reason} maxLength={500} onChange={event => setReason(event.target.value)} />
    </Modal>
  </Card>;
}
