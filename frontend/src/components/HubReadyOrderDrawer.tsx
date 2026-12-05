import { useEffect, useState } from 'react';
import { Drawer, Table, Typography } from 'antd';
import { mapboxApi } from '../api/client';
import type { HubReadyOrder, HubReadyPackage, HubReadyStop } from '../types/hub';
import MapboxMap from './MapboxMap';

const dateFormat = new Intl.DateTimeFormat('vi-VN', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Ho_Chi_Minh' });

export function readyWarehouseLabel(stop: HubReadyStop) {
  return `${stop.warehouseCode} — ${stop.warehouseName}`;
}

export function HubReadyPackageTable({ packages }: { packages: HubReadyPackage[] }) {
  return <Table<HubReadyPackage> size="small" rowKey="id" dataSource={packages} pagination={{ pageSize: 10, hideOnSinglePage: true }} columns={[
    { title: 'Mã kiện', dataIndex: 'packageCode' },
    { title: 'Dài × rộng × cao (mm)', render: (_, pkg) => `${pkg.lengthMm} × ${pkg.widthMm} × ${pkg.heightMm}` },
    { title: 'Khối lượng (g)', dataIndex: 'weightG' },
  ]} />;
}

export function HubReadyOrderDrawer({ order, onClose }: { order: HubReadyOrder | null; onClose: () => void }) {
  const [road, setRoad] = useState<{ order: HubReadyOrder; result: Awaited<ReturnType<typeof mapboxApi.getDrivingRouteThrough>> }>();
  useEffect(() => {
    if (!order) return;
    const controller = new AbortController();
    void mapboxApi.getDrivingRouteThrough(order.stops.map(stop => [stop.longitude, stop.latitude]), controller.signal)
      .then(result => { if (!controller.signal.aborted) setRoad({ order, result }); });
    return () => controller.abort();
  }, [order]);
  const route = road && road.order === order ? road.result : undefined;

  return <Drawer title={order ? `Thông tin ghép chuyến · ${order.orderNumber}` : undefined} open={!!order} onClose={onClose} width="min(720px, 100vw)">
    {order && <>
      {order.stops.map(stop => <div key={stop.id} style={{ marginBottom: 12 }}>
        <Typography.Text strong>{stop.type === 'PICKUP' ? 'Lấy hàng' : 'Giao hàng'} · {readyWarehouseLabel(stop)}</Typography.Text>
        <div>{stop.address}</div>
        <div>Khung giờ · {stop.windowStart ? dateFormat.format(new Date(stop.windowStart)) : 'Chưa có giờ bắt đầu'} → {stop.windowEnd ? dateFormat.format(new Date(stop.windowEnd)) : 'Chưa có giờ kết thúc'}</div>
      </div>)}
      <MapboxMap height={250} markers={order.stops.map(stop => ({
        id: stop.id, latitude: stop.latitude, longitude: stop.longitude, title: readyWarehouseLabel(stop), type: stop.type,
      }))} routeGeometry={route ? { type: 'LineString', coordinates: route.coordinates } : undefined} />
      {route === null && <Typography.Text type="secondary">Chưa có tuyến đường bộ.</Typography.Text>}
      <HubReadyPackageTable packages={order.packages} />
    </>}
  </Drawer>;
}
