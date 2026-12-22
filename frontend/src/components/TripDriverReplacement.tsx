import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Input, Modal, Select, Space, Spin, Typography } from 'antd';
import { apiErrorMessage } from '../api/client';
import { monitoringApi, type ReplacementCandidates } from '../api/monitoring';

type Props = {
  tripId: string;
  version: number;
  currentDriverId: string;
  onChange: () => void;
  onCancelTrip?: () => void;
  onViewTrip?: () => void;
  context?: { tripNumber: string; driverName: string; reason?: string | null };
  pastStart?: boolean;
};

export default function TripDriverReplacement({ tripId, version, currentDriverId, onChange, onCancelTrip, onViewTrip, context, pastStart }: Props) {
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [data, setData] = useState<ReplacementCandidates>();
  const [driverId, setDriverId] = useState<string>();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    if (!open || pastStart) return;
    const request = new AbortController();
    setLoading(true);
    setError(undefined);
    setData(undefined);
    setDriverId(undefined);
    void monitoringApi.replacementCandidates(tripId, request.signal).then(result => {
      if (request.signal.aborted) return;
      if (result.version !== version || (result.currentDriverId ?? result.rejectedDriverId) !== currentDriverId) {
        setError('Chuyến đã thay đổi. Hãy tải lại chi tiết chuyến.');
        return;
      }
      setData(result);
    }).catch(cause => {
      if (!request.signal.aborted) setError(apiErrorMessage(cause));
    }).finally(() => {
      if (!request.signal.aborted) setLoading(false);
    });
    return () => request.abort();
  }, [open, refresh, currentDriverId, tripId, version, pastStart]);

  async function replace() {
    if (pastStart || !driverId || !reason.trim() || !data?.candidates.some(candidate => candidate.id === driverId) || submitting.current) return;
    submitting.current = true;
    setSaving(true);
    setError(undefined);
    try {
      await monitoringApi.replaceDriver(tripId, version, driverId, reason.trim());
      setOpen(false);
      onChange();
    } catch (cause) {
      setError(apiErrorMessage(cause));
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  if (pastStart) return <Space direction="vertical" size={4}>
    <Typography.Text type="warning">Đã quá giờ khởi hành</Typography.Text>
    {onViewTrip ? <Button size="small" onClick={onViewTrip}>Xem cách xử lý</Button> :
      <Typography.Text>Không thể thay tài xế theo lịch cũ. Kiểm tra bàn giao tại kho trước khi hủy chuyến và lập kế hoạch mới.</Typography.Text>}
  </Space>;

  return <>
    <Button type="primary" size={context ? 'small' : 'middle'} onClick={() => { setReason(''); setOpen(true); }}>
      {context ? 'Thay tài xế' : 'Tìm tài xế thay thế'}
    </Button>
    <Modal title="Đổi tài xế" open={open} onCancel={() => { if (!saving) setOpen(false); }}
      maskClosable={!saving} keyboard={!saving} cancelButtonProps={{ disabled: saving }}
      onOk={replace} okText="Lưu và chờ duyệt" confirmLoading={saving} okButtonProps={{ disabled: !driverId || !reason.trim() || !!error }}>
      <Space direction="vertical" size="middle" style={{ width: '100%' }}>
        {context && <Alert type="warning" message={context.tripNumber}
          description={<><strong>{context.driverName}</strong>{context.reason && <> · {context.reason}</>}</>} />}
        <Typography.Paragraph style={{ margin: 0 }}>
          Phân công mới sẽ được lưu ở trạng thái chờ duyệt.
        </Typography.Paragraph>
        {loading && <Space><Spin size="small" /> Đang kiểm tra hồ sơ, lịch và thời gian đến kho</Space>}
        {error && <Alert type="error" showIcon message={error} action={<Button size="small" onClick={() => {
          onChange();
          setRefresh(n => n + 1);
        }}>Tải lại</Button>} />}
        {!!data?.candidates.length && <Select
          aria-label="Tài xế thay thế" placeholder="Chọn tài xế thay thế" style={{ width: '100%' }}
          value={driverId} disabled={saving} onChange={setDriverId} showSearch optionFilterProp="label"
          options={data.candidates.map(candidate => ({ value: candidate.id,
            label: `${candidate.fullName} · Hạng ${candidate.licenseClass} · ${Math.ceil(candidate.travelSeconds / 60)} phút đến kho` }))}
        />}
        {!!data?.candidates.length && <label>
          Lý do đổi tài xế
          <Input.TextArea value={reason} onChange={event => setReason(event.target.value)} maxLength={1000} disabled={saving} rows={3} />
        </label>}
        {data && !data.candidates.length && <Alert type="warning" showIcon
          message="Chưa có tài xế phù hợp với lịch chuyến"
          description={<Space direction="vertical">
            <span>Nếu đủ điều kiện hủy chuyến, đưa các kiện đủ điều kiện về hàng chờ và lập lại kế hoạch cho các đơn bị ảnh hưởng. Nếu đã bàn giao kiện, đối soát tại kho trước.</span>
            {onCancelTrip && <Button danger onClick={() => { setOpen(false); onCancelTrip(); }}>Mở thao tác hủy chuyến</Button>}
            {onViewTrip && <Button onClick={onViewTrip}>Xem chi tiết chuyến</Button>}
          </Space>} />}
      </Space>
    </Modal>
  </>;
}
