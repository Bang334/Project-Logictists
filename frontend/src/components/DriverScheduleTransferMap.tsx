import { useMemo, useState } from 'react';
import { Button, Modal, Segmented } from 'antd';
import type { ScheduleDemoPlan, ScheduleDemoStop } from '../types/scheduleDemo';
import { formatDayClock, formatDuration, formatVnd } from '../utils/scheduleDemoFormat';
import { buildFallbackCoords, hydrateShiftCoords, useShiftRoad } from '../utils/scheduleDemoMap';
import { findMatchingShift, type TransferredOrderEntry } from '../utils/scheduleDemoTransfers';
import MapboxMap, { MAP_ROUTE_COLORS, type MapMarker } from './MapboxMap';
import './DriverScheduleTransferMap.css';

type TransferEntry = Extract<TransferredOrderEntry, { kind: 'TRANSFER' }>;
type VisibleLegs = 'all' | 'inbound' | 'outbound';

function buildTransferLeg(entry: TransferEntry, plan: ScheduleDemoPlan, inbound: boolean) {
  const { handoff, orderId } = entry;
  const role = inbound ? 'HANDOFF_OUT' : 'HANDOFF_IN';
  const shift = hydrateShiftCoords(findMatchingShift(
    plan.shifts,
    inbound ? handoff.inbound_route_id : handoff.outbound_route_id,
    inbound ? handoff.inbound_driver_id : handoff.outbound_driver_id,
    orderId,
    role,
  ), undefined, buildFallbackCoords([plan]));
  const stops = shift?.stops ?? [];
  const hubIndex = stops.findIndex(stop => stop.order_id === orderId && stop.transfer_role === role
    && (inbound ? stop.finished_sec === handoff.received_sec : stop.at_sec === handoff.outbound_pickup_sec));
  const orderStopIndex = stops.findIndex((stop, index) => stop.order_id === orderId && !stop.transfer_role
    && (inbound ? index < hubIndex && stop.stop_type === 'PICKUP'
      : index > hubIndex && stop.stop_type === 'DELIVERY' && stop.finished_sec === handoff.delivered_sec));
  const hasBothStops = hubIndex >= 0 && orderStopIndex >= 0;
  const legStops = hasBothStops
    ? stops.slice(Math.min(hubIndex, orderStopIndex), Math.max(hubIndex, orderStopIndex) + 1)
    : [];
  const roadShift = shift && legStops.length >= 2 && legStops.every(hasCoordinates)
    ? { ...shift, depot_longitude: undefined, depot_latitude: undefined, end_location: undefined, stops: legStops }
    : undefined;
  return { roadShift, orderStop: stops[orderStopIndex] };
}

function hasCoordinates(stop?: ScheduleDemoStop): stop is ScheduleDemoStop & { longitude: number; latitude: number } {
  return stop?.longitude !== undefined && stop.latitude !== undefined
    && Number.isFinite(stop.longitude) && Number.isFinite(stop.latitude);
}

export default function DriverScheduleTransferMap({ entry, plan, onClose, onFocusOrder }: {
  entry: TransferEntry;
  plan: ScheduleDemoPlan;
  onClose: () => void;
  onFocusOrder: () => void;
}) {
  const { handoff } = entry;
  const [visibleLegs, setVisibleLegs] = useState<VisibleLegs>('all');
  const [attempt, setAttempt] = useState(0);
  const inbound = useMemo(() => buildTransferLeg(entry, plan, true), [entry, plan]);
  const outbound = useMemo(() => buildTransferLeg(entry, plan, false), [entry, plan]);
  const inboundRoad = useShiftRoad(true, inbound.roadShift, attempt);
  const outboundRoad = useShiftRoad(true, outbound.roadShift, attempt);

  const markers = useMemo(() => {
    const result: MapMarker[] = [];
    if (visibleLegs !== 'outbound' && hasCoordinates(inbound.orderStop)) {
      const stop = inbound.orderStop;
      result.push({ id: 'pickup', type: 'PICKUP', longitude: stop.longitude, latitude: stop.latitude,
        title: stop.location_name, subtitle: `Lấy hàng · ${formatDayClock(stop.at_sec)}`, routeIndex: 0 });
    }
    if (Number.isFinite(handoff.warehouse_longitude) && Number.isFinite(handoff.warehouse_latitude)) {
      result.push({ id: 'hub', type: 'WAREHOUSE', longitude: handoff.warehouse_longitude,
        latitude: handoff.warehouse_latitude, title: handoff.warehouse_name,
        subtitle: `Hạ kho ${formatDayClock(handoff.received_sec)} · Nhận lại ${formatDayClock(handoff.outbound_pickup_sec)}` });
    }
    if (visibleLegs !== 'inbound' && hasCoordinates(outbound.orderStop)) {
      const stop = outbound.orderStop;
      result.push({ id: 'delivery', type: 'DELIVERY', longitude: stop.longitude, latitude: stop.latitude,
        title: stop.location_name, subtitle: `Giao xong · ${formatDayClock(handoff.delivered_sec)}`, routeIndex: 1 });
    }
    return result;
  }, [handoff, inbound.orderStop, outbound.orderStop, visibleLegs]);

  const routeGeometry = useMemo(() => ({
    type: 'FeatureCollection',
    features: [inboundRoad.coordinates, outboundRoad.coordinates].flatMap((coordinates, routeIndex) =>
      coordinates && (visibleLegs === 'all' || visibleLegs === (routeIndex === 0 ? 'inbound' : 'outbound'))
        ? [{ type: 'Feature', properties: { routeIndex }, geometry: { type: 'LineString', coordinates } }]
        : [],
    ),
  }), [inboundRoad.coordinates, outboundRoad.coordinates, visibleLegs]);
  const failed = inboundRoad.status === 'failed' || outboundRoad.status === 'failed';

  return (
    <Modal open onCancel={onClose} width={1180} footer={null} title={`Bản đồ trung chuyển · ${entry.orderCode}`}>
      <div className="demo-transfer-map">
        <section className="demo-transfer-map__visual" aria-label="Bản đồ đường đi trung chuyển">
          <Segmented<VisibleLegs> aria-label="Chặng hiển thị" value={visibleLegs} onChange={setVisibleLegs}
            options={[
              { value: 'all', label: 'Cả hai chặng' },
              { value: 'inbound', label: 'Chặng 1' },
              { value: 'outbound', label: 'Chặng 2' },
            ]}
          />
          {markers.length > 0 && (
            <MapboxMap markers={markers} routeGeometry={routeGeometry} height="clamp(300px, 57vh, 590px)" />
          )}
          <div className="demo-transfer-map__status" role="status">
            {(inboundRoad.status === 'loading' || outboundRoad.status === 'loading') && 'Đang tải đường bộ…'}
            {(!inbound.roadShift || !outbound.roadShift) && <p>Một chặng thiếu dữ liệu điểm dừng để dựng đường bộ.</p>}
            {failed && (
              <p>Chưa tải được đường bộ cho {inboundRoad.status === 'failed' && outboundRoad.status === 'failed'
                ? 'cả hai chặng' : inboundRoad.status === 'failed' ? 'chặng 1' : 'chặng 2'}.{' '}
                <Button size="small" onClick={() => setAttempt(value => value + 1)}>Thử lại</Button>
              </p>
            )}
          </div>
        </section>
        <section className="demo-transfer-map__details" aria-label="Chi tiết trung chuyển">
          <div className="demo-transfer-map__heading">
            <h3>{entry.orderCode}</h3>
            <span>{entry.packageCount} kiện</span>
          </div>
          <div className="demo-transfer-map__step" style={{ borderInlineStartColor: MAP_ROUTE_COLORS[0] }}>
            <h4>Chặng 1 · Giao vào kho</h4>
            <strong>{entry.inboundDriverName}{entry.inboundPlate ? ` · ${entry.inboundPlate}` : ''}</strong>
            <dl>
              <dt>Lấy hàng</dt>
              <dd>{entry.originLocationName ?? 'Chưa có địa điểm'}{entry.originPickupSec !== undefined && (
                <span>{formatDayClock(entry.originPickupSec)}</span>
              )}</dd>
              <dt>Hạ kho</dt><dd>{formatDayClock(handoff.received_sec)}</dd>
            </dl>
          </div>
          <div className="demo-transfer-map__step demo-transfer-map__step--hub">
            <h4>Kho trung chuyển</h4>
            <strong>{handoff.warehouse_name}</strong>
            <dl>
              <dt>Sẵn sàng</dt><dd>{formatDayClock(handoff.ready_sec)}</dd>
              <dt>Thời gian ở kho</dt><dd>{formatDuration(entry.waitSeconds)}</dd>
              {handoff.fee_vnd !== undefined && <><dt>Phí qua kho</dt><dd>{formatVnd(handoff.fee_vnd)}</dd></>}
            </dl>
          </div>
          <div className="demo-transfer-map__step" style={{ borderInlineStartColor: MAP_ROUTE_COLORS[1] }}>
            <h4>Chặng 2 · Giao đích</h4>
            <strong>{entry.outboundDriverName}{entry.outboundPlate ? ` · ${entry.outboundPlate}` : ''}</strong>
            <dl>
              <dt>Nhận tại kho</dt><dd>{formatDayClock(handoff.outbound_pickup_sec)}</dd>
              <dt>Giao xong</dt><dd>{entry.destination}<span>{formatDayClock(handoff.delivered_sec)}</span></dd>
            </dl>
          </div>
          <Button onClick={onFocusOrder}>Đánh dấu trên lịch</Button>
        </section>
      </div>
    </Modal>
  );
}
