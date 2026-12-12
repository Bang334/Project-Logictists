import { useEffect, useState } from 'react';
import { Alert, Button, Card, Space, Spin, Typography } from 'antd';
import { fleetApi } from '../api/fleet';

const statusLabels = { AVAILABLE: 'Đang rảnh trong ca', OUT_OF_SHIFT: 'Ngoài ca làm việc', ON_TRIP: 'Đang làm chuyến', UNAVAILABLE: 'Đang không khả dụng' };

export function DriverPresencePanel({ driverId }: { driverId: string }) {
  const [presence, setPresence] = useState<Awaited<ReturnType<typeof fleetApi.driverPresence>>>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void fleetApi.driverPresence(driverId, request.signal).then(value => {
      if (!request.signal.aborted) { setPresence(value); setError(false); }
    }).catch(() => {
      if (!request.signal.aborted) { setPresence(undefined); setError(true); }
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [driverId, refresh]);

  return <Card size="small" title="Có mặt tại kho trong ca" extra={<Button loading={loading} onClick={() => { setLoading(true); setRefresh(value => value + 1); }}>Tải lại</Button>} style={{ marginBottom: 16 }}>
    {loading ? <Spin size="small" /> : error ? <Alert type="warning" message="Chưa tải được xác nhận của tài xế." /> : presence && <Space direction="vertical">
      <Typography.Text>{statusLabels[presence.status]}</Typography.Text>
      {presence.confirmation ? <Typography.Text type="secondary">Tài xế tự xác nhận tại {presence.confirmation.warehouse.code} · {presence.confirmation.warehouse.name} · {new Date(presence.confirmation.confirmedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</Typography.Text>
        : <Typography.Text type="secondary">{presence.status === 'OUT_OF_SHIFT' ? 'Chưa có ca đang mở.' : 'Chưa có xác nhận tại kho còn hiệu lực.'}</Typography.Text>}
    </Space>}
  </Card>;
}
