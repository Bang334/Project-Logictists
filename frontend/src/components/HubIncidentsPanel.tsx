import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Checkbox, Form, Input, Modal, Select, Space, Table, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import { apiErrorMessage } from '../api/client';
import { ProofButton } from './TripFieldReports';
import { IncidentAction, MonitoringDetail, MonitoringIncident, monitoringApi } from '../api/monitoring';
import { useAuth } from '../context/AuthContext';
import { isCompanyAdmin } from '../utils/navigationAccess';
import { useHubMutation, useHubResource } from '../utils/useHubResource';

dayjs.extend(utc);
dayjs.extend(timezone);
const zone = 'Asia/Ho_Chi_Minh';
const states: Record<string, string> = { OPEN: 'Mới ghi nhận', IN_PROGRESS: 'Đang xử lý', PENDING_REVIEW: 'Chờ duyệt', RESOLVED: 'Đã xử lý' };
const kinds: Record<string, string> = { MISSING: 'Thiếu kiện', DAMAGED: 'Kiện hỏng', REJECTED: 'Từ chối nhận', BREAKDOWN: 'Xe gặp sự cố', RECEIVED: 'Thực nhận', GOOD: 'Nguyên vẹn', RETURNED_TO_WAREHOUSE: 'Kho đã nhận giữ' };
const actions: Record<IncidentAction, string> = {
  take: 'Tiếp nhận', update: 'Cập nhật xử lý', submit: 'Trình phương án thay đổi chuyến',
  approve: 'Duyệt phương án', return: 'Trả lại phương án', withdraw: 'Rút phương án', resolve: 'Đóng sự cố',
  revoke_recovery: 'Thu hồi phương án giữ kiện',
};
const eventLabels: Record<string, string> = { SUBMIT_RECOVERY: 'Trình phương án giữ kiện', APPROVE_RECOVERY: 'Duyệt giữ kiện tại kho', REPORT_BREAKDOWN: 'Ghi nhận sự cố xe' };
type FormValues = { action: IncidentAction; note: string; dueAt?: string; evidenceRef?: string; returnToWarehouse?: boolean };
type BreakdownValues = { taskId: string; note: string };

export default function HubIncidentsPanel({ detail, openReceipt }: { detail: MonitoringDetail; openReceipt: (id: string) => void }) {
  const { can, user } = useAuth();
  const [page, setPage] = useState(1), [filter, setFilter] = useState<string>();
  const [selected, setSelected] = useState<MonitoringIncident>(), [historyPage, setHistoryPage] = useState(1);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');
  const [form] = Form.useForm<FormValues>();
  const [reportsOpen, setReportsOpen] = useState(false);
  const [reportForm] = Form.useForm<BreakdownValues>();
  const action = Form.useWatch('action', form);
  const draftNote = Form.useWatch('note', { form, preserve: true });
  const mutation = useHubMutation();
  const load = useCallback(() => monitoringApi.incidents(detail.id, page, filter), [detail.id, page, filter]);
  const { data, error, loading, reload } = useHubResource(load);
  const loadHistory = useCallback(() => selected ? monitoringApi.incidentHistory(detail.id, selected.id, historyPage)
    : Promise.resolve(undefined), [detail.id, selected, historyPage]);
  const history = useHubResource(loadHistory);
  useEffect(() => { reload(); }, [detail.fetchedAt, reload]);
  const tripScope = { branchId: detail.managingBranch?.id };
  const operationalView = !isCompanyAdmin(user);
  const dispatcher = operationalView && !!detail.managingBranch && can('trips.publish', tripScope);
  const lead = operationalView && !!detail.managingBranch && can('trips.approve', tripScope);
  const returnApproved = selected?.returnApprovedPlanVersion != null;
  const returnAvailable = detail.status === 'IN_PROGRESS' && !!selected?.package.currentTrip && ['REJECTED', 'BREAKDOWN'].includes(selected.kind);
  const pickedUp = new Set(detail.stops.flatMap(stop => stop.tasks.filter(task => task.action === 'LOAD' && task.actualQuantity === 1).map(task => task.package?.id)));
  const reportOptions = detail.stops.filter(stop => !stop.actualDepartureTime).flatMap(stop => stop.tasks.flatMap(task =>
    task.action === 'UNLOAD' && task.actualQuantity !== 1 && !task.cancelledAt && task.package && pickedUp.has(task.package.id)
      ? [{ value: task.id, label: `${task.package.packageCode} · ${stop.address}` }] : []));

  const available: IncidentAction[] = [];
  if (selected?.status === 'OPEN' && dispatcher) available.push('take');
  if (selected?.status === 'IN_PROGRESS' && dispatcher) {
    if (selected.assignee?.id !== user?.id) available.push('take');
    available.push('update');
    if (!returnApproved) {
      available.push('resolve');
      if (['DISPATCHED', 'IN_PROGRESS'].includes(detail.status)) available.push('submit');
    }
  }
  if (returnApproved && lead) available.push('revoke_recovery');
  if (selected?.status === 'PENDING_REVIEW') {
    if (dispatcher) available.push('withdraw');
    if (lead) {
      if (selected.proposalTripVersion === detail.version) available.push('approve');
      available.push('return');
    }
  }
  const close = () => {
    if (refreshing || mutation.saving) return;
    setSelected(undefined); setNeedsRefresh(false); setRefreshError(''); form.resetFields(); mutation.clearError();
  };
  const refreshSelected = async () => {
    if (!selected || refreshing || mutation.saving) return;
    setRefreshing(true); setRefreshError('');
    try {
      const updated = await monitoringApi.incidentDetail(detail.id, selected.id);
      const note = form.getFieldValue('note');
      form.resetFields();
      form.setFieldsValue({ note, dueAt: updated.dueAt ? dayjs(updated.dueAt).tz(zone).format('YYYY-MM-DDTHH:mm') : undefined });
      setSelected(updated); setHistoryPage(1); setNeedsRefresh(false); mutation.clearError(); reload();
    } catch (e) {
      setRefreshError(apiErrorMessage(e));
    } finally {
      setRefreshing(false);
    }
  };
  const save = async (values: FormValues) => {
    if (!selected || needsRefresh || refreshing || !available.includes(values.action)) return;
    const setsDue = values.action === 'take' || values.action === 'update';
    const body = { action: values.action, version: selected.version, note: values.note,
      ...(setsDue ? { dueAt: values.dueAt ? dayjs.tz(values.dueAt, zone).toISOString() : null } : {}),
      ...(values.action === 'resolve' && values.evidenceRef?.trim() ? { evidenceRef: values.evidenceRef.trim() } : {}),
      ...(values.action === 'submit' && returnAvailable && values.returnToWarehouse ? { returnToWarehouse: true } : {}),
    };
    const result = await mutation.run('hub-incident', { id: selected.id, ...body }, key => monitoringApi.changeIncident(detail.id, selected.id, body, key));
    if (result.ok) { close(); reload(); }
    else if (result.status === 409) setNeedsRefresh(true);
  };
  const latest = selected?.events[0]?.receiptItem;
  const goodReceipt = latest?.result === 'RECEIVED' && latest.condition === 'GOOD';
  return <section aria-label="Sự cố cần xử lý">
    <Typography.Title level={3}>Sự cố cần xử lý</Typography.Title>
    <Space wrap>
      <Select aria-label="Lọc trạng thái sự cố" value={filter} placeholder="Mọi trạng thái" style={{ width: 220 }} allowClear
        onChange={value => { setFilter(value); setPage(1); }} options={Object.entries(states).map(([value, label]) => ({ value, label }))} />
      <Button onClick={reload} loading={loading}>Tải lại sự cố</Button>
      {dispatcher && detail.status === 'IN_PROGRESS' && reportOptions.length > 0 && <Button onClick={() => {
        mutation.clearError(); reportForm.resetFields(); setReportsOpen(true);
      }}>Ghi nhận xe gặp sự cố</Button>}
    </Space>
    <Modal title="Ghi nhận xe gặp sự cố" open={reportsOpen} footer={null} onCancel={() => { if (!mutation.saving) setReportsOpen(false); }}>
      {mutation.error && reportsOpen && <Alert showIcon type="error" message={mutation.error} />}
      <Form form={reportForm} layout="vertical" disabled={mutation.saving} onFinish={async (values: BreakdownValues) => {
        const result = await mutation.run('hub-breakdown', values, key => monitoringApi.reportBreakdown(detail.id, values, key));
        if (result.ok) { setReportsOpen(false); setPage(1); reload(); }
      }}>
        <Form.Item name="taskId" label="Kiện bị ảnh hưởng và kho dỡ theo kế hoạch" rules={[{ required: true }]}>
          <Select showSearch optionFilterProp="label" options={reportOptions} />
        </Form.Item>
        <Form.Item name="note" label="Tình trạng xe và vị trí ghi nhận" rules={[{ required: true, whitespace: true }]}><Input.TextArea maxLength={2000} /></Form.Item>
        <Button type="primary" htmlType="submit" loading={mutation.saving}>Lưu sự cố xe</Button>
      </Form>
    </Modal>
    {error && <Alert type="error" showIcon message={error} />}
    <Table<MonitoringIncident> rowKey="id" loading={loading} dataSource={data?.items ?? []} scroll={{ x: 950 }}
      locale={{ emptyText: error ? 'Chưa tải được sự cố' : 'Chưa có sự cố phù hợp' }}
      pagination={{ current: page, pageSize: 20, total: data?.total ?? 0, onChange: setPage, showSizeChanger: false }}
      columns={[
        { title: 'Kiện / đơn', render: (_, row) => <>{row.package.packageCode}<br />{row.package.order?.orderNumber}</> },
        { title: 'Sự cố', render: (_, row) => kinds[row.kind] ?? row.kind },
        { title: 'Vị trí ghi nhận', render: (_, row) => {
          const receipt = row.events[0]?.receiptItem;
          return <>{row.package.currentLocation?.name ?? (row.package.currentTrip ? `Xe của chuyến ${row.package.currentTrip.tripNumber}` : 'Chưa có vị trí')}
            {receipt?.result === 'MISSING' && <><br /><Tag color="orange">Cần xác minh vị trí</Tag></>}</>;
        } },
        { title: 'Người phụ trách', render: (_, row) => row.assignee?.fullName ?? 'Chưa tiếp nhận' },
        { title: 'Hạn xử lý', render: (_, row) => row.dueAt ? <>{dayjs(row.dueAt).tz(zone).format('DD/MM/YYYY HH:mm')}
          {row.status !== 'RESOLVED' && Date.parse(row.dueAt) < Date.now() && <Tag color="red">Quá hạn</Tag>}</> : 'Chưa đặt hạn' },
        { title: 'Trạng thái', render: (_, row) => <>{states[row.status] ?? row.status}
          {row.returnApprovedPlanVersion != null && <div><Tag color="blue">Chờ kho nhận giữ</Tag></div>}</> },
        { title: 'Hồ sơ', render: (_, row) => <Button onClick={() => {
          setSelected(row); setHistoryPage(1); mutation.clearError(); form.resetFields();
          form.setFieldsValue({ dueAt: row.dueAt ? dayjs(row.dueAt).tz(zone).format('YYYY-MM-DDTHH:mm') : undefined });
        }}>Mở hồ sơ</Button> },
      ]} />
    <Modal title={selected ? `${kinds[selected.kind]} · ${selected.package.packageCode}` : 'Hồ sơ sự cố'}
      width={850} open={!!selected} footer={null} onCancel={close} closable={!mutation.saving && !refreshing} maskClosable={!mutation.saving && !refreshing}>
      {selected && <>
        <Typography.Paragraph><Tag>{states[selected.status] ?? selected.status}</Tag>{selected.stop.address}{latest?.discrepancyReason ? ` · ${latest.discrepancyReason}` : ''}</Typography.Paragraph>
        {selected.returnRequested && <Alert showIcon type="info" message="Đề xuất giao kiện vào khu vực giữ hàng tại kho ghi trên hồ sơ." />}
        {returnApproved && <Alert showIcon type="info" message="Đã duyệt giữ kiện tại kho" description="Nhân viên kho xác nhận trên phiếu kiểm đếm sau khi xe đến và kiện đã được bàn giao thực tế." />}
        {selected.status === 'PENDING_REVIEW' && selected.proposalTripVersion !== detail.version &&
          <Alert showIcon type="warning" message="Chuyến đã đổi phiên bản. Phương án cần được trả lại để trình lại." />}
        {mutation.error && <Alert showIcon type="error" message={mutation.error}
          action={needsRefresh && <Button aria-label="Tải lại hồ sơ" onClick={refreshSelected}
            disabled={refreshing} loading={refreshing}>Tải lại hồ sơ</Button>} />}
        {refreshError && <Alert showIcon type="error" message={refreshError} />}
        {!available.length && draftNote && <Typography.Paragraph>
          <label>Nội dung chưa lưu<Input.TextArea value={draftNote} readOnly /></label>
        </Typography.Paragraph>}
        {available.length > 0 && <Form form={form} layout="vertical" onFinish={save} disabled={mutation.saving || refreshing || needsRefresh}>
          <Form.Item name="action" label="Thao tác" rules={[{ required: true }]}>
            <Select options={available.map(value => ({ value, label: actions[value] }))} />
          </Form.Item>
          {action === 'submit' && returnAvailable && <Form.Item name="returnToWarehouse" valuePropName="checked">
            <Checkbox>Giữ kiện tại kho dỡ ghi trên hồ sơ để chờ xử lý tiếp</Checkbox>
          </Form.Item>}
          {(action === 'take' || action === 'update') && <Form.Item name="dueAt" label="Hạn xử lý (giờ Việt Nam)"><Input type="datetime-local" /></Form.Item>}
          {action === 'resolve' && <Form.Item name="evidenceRef" label="Mã chứng từ đối soát" rules={[{ required: !goodReceipt, whitespace: true }]}>
            <Input maxLength={500} placeholder={goodReceipt ? 'Đã có phiếu nhận tốt bổ sung' : 'Nhập mã chứng từ xác nhận kết quả'} />
          </Form.Item>}
          <Form.Item name="note" label="Nội dung / lý do" rules={[{ required: true, whitespace: true }]}><Input.TextArea maxLength={2000} /></Form.Item>
          <Button htmlType="submit" type="primary" aria-label="Lưu xử lý"
            disabled={needsRefresh || refreshing || mutation.saving} loading={mutation.saving}>Lưu xử lý</Button>
        </Form>}
        <Typography.Title level={4}>Lịch sử xử lý</Typography.Title>
        {history.error && <Alert showIcon type="error" message={history.error} action={<Button onClick={history.reload}>Tải lại</Button>} />}
        <Table rowKey="id" loading={history.loading} dataSource={history.data?.items ?? []} scroll={{ x: 680 }}
          pagination={{ current: historyPage, pageSize: 20, total: history.data?.total ?? 0, onChange: setHistoryPage, showSizeChanger: false }}
          columns={[
            { title: 'Thời điểm / người ghi nhận', render: (_, event) => <>{dayjs(event.occurredAt).tz(zone).format('DD/MM/YYYY HH:mm')}<br />{event.actor?.fullName ?? 'Chứng từ lịch sử'}</> },
            { title: 'Sự kiện', render: (_, event) => event.receiptItem ? <>{kinds[event.receiptItem.result] ?? event.receiptItem.result}
              {event.receiptItem.condition && ` · ${kinds[event.receiptItem.condition] ?? event.receiptItem.condition}`}<br />
              <Button type="link" disabled={refreshing || mutation.saving} onClick={() => { if (event.receiptItem) { close(); openReceipt(event.receiptItem.receipt.id); } }}>
                {event.receiptItem.receipt.receiptNumber}
              </Button></> : <>{eventLabels[event.action] ?? actions[event.action.toLowerCase() as IncidentAction] ?? event.action}
                {event.tripVersion !== null && <><br />Phiên bản chuyến {event.tripVersion}</>}</> },
            { title: 'Nội dung / chứng từ', render: (_, event) => <>{event.note}{event.action==='DRIVER_REPORTED' && <div><ProofButton tripId={detail.id} proof={event.driverProof}/></div>}{event.evidenceRef && <><br />{event.evidenceRef}</>}</> },
          ]} />
      </>}
    </Modal>
  </section>;
}
