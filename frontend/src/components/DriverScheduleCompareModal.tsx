import { useEffect, useMemo, useState } from 'react';
import { Alert, Button, Collapse, Empty, Modal, Segmented, Space, Spin, Tag } from 'antd';
import {
  ArrowRightOutlined,
  ClockCircleOutlined,
  DollarOutlined,
  EnvironmentOutlined,
  LockOutlined,
  NodeIndexOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { mapboxApi } from '../api/client';
import {
  demoCostLabels,
  type DemoCost,
  type ScheduleDemoHandoff,
  type ScheduleDemoOrder,
  type ScheduleDemoShift,
  type ScheduleDemoStop,
} from '../types/scheduleDemo';
import {
  formatDayClock,
  formatDuration,
  formatStopWindow,
  formatVnd,
  shortLocation,
  sortScheduleDemoStops,
  stopActionLabel,
  stopLookupKey,
  stopToneClass,
} from '../utils/scheduleDemoFormat';
import { summarizeShiftRest } from '../utils/scheduleDemoRest';
import MapboxMap, { type MapMarker } from './MapboxMap';
import FloorPackingVisualizer from './FloorPackingVisualizer';
import { buildRouteProfile, calculateStopMilestonesKm, getStepIndexForDistance } from '../utils/geoSimulation';
import './DriverScheduleCompareModal.css';

const MAX_CHUNK_WAYPOINTS = 24;

type Coordinate = [number, number];

interface FetchedRoad {
  status: 'idle' | 'loading' | 'ready' | 'failed';
  coordinates: Coordinate[] | null;
  distanceMeters?: number;
}

function TripPlayback({ shift, road, markers, driverName }: {
  shift: ScheduleDemoShift;
  road: FetchedRoad;
  markers: MapMarker[];
  driverName: string;
}) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const coordinates = road.coordinates;
  const geometry = useMemo(() => coordinates ? { type: 'LineString', coordinates } : undefined, [coordinates]);
  const stopPoints = useMemo(() => (shift.stops ?? []).flatMap(stop =>
    stop.latitude !== undefined && stop.longitude !== undefined
      ? [{ latitude: stop.latitude, longitude: stop.longitude }] : []), [shift.stops]);
  const packing = shift.packing;
  const milestones = useMemo(() => coordinates && packing?.steps.length === stopPoints.length
    ? calculateStopMilestonesKm(buildRouteProfile(coordinates), stopPoints) : [], [coordinates, stopPoints, packing]);

  return (
    <section aria-label="Mô phỏng xe và xếp dỡ">
      {geometry ? (
        <MapboxMap
          height={340} markers={markers} routeGeometry={geometry} enableSimulation showControls
          completedStopSequence={step}
          vehiclePlate={shift.vehicle_plate} driverName={driverName}
          simulationMilestonesKm={milestones}
          onSimulationPlayingChange={setPlaying}
          onSimulationProgress={(_progress, _coordinate, _speed, traveledKm) => {
            if (milestones.length) setStep(getStepIndexForDistance(milestones, traveledKm));
          }}
        />
      ) : <Alert showIcon type={road.status === 'loading' ? 'info' : 'warning'}
        message={road.status === 'loading' ? 'Đang tải tuyến đường bộ' : 'Chưa có tuyến đường bộ để chạy mô phỏng'} />}
      {packing && (
        <FloorPackingVisualizer
          vehicleDimensions={{ lengthCm: packing.length_cm, widthCm: packing.width_cm, heightCm: packing.height_cm }}
          stepStates={packing.steps} isValid selectedStepIndex={step} onStepChange={setStep}
          maxTopLoadPercent={packing.max_top_load_percent ?? undefined}
          isSimulating={playing && milestones.length > 0}
        />
      )}
    </section>
  );
}

export interface DriverScheduleCompareModalProps {
  open: boolean;
  onClose: () => void;
  driverName: string;
  beforeShift?: ScheduleDemoShift;
  afterShift?: ScheduleDemoShift;
  beforeLabel: string;
  afterLabel: string;
  orders: Map<string, ScheduleDemoOrder>;
  checkpointSec: number | null;
  handoffs?: readonly ScheduleDemoHandoff[];
  driverNames?: ReadonlyMap<string, string>;
  fallbackCoords?: {
    byOrderStop: Map<string, Coordinate>;
    byLocationName: Map<string, Coordinate>;
  };
}

function formatKm(meters: number): string {
  return `${(meters / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} km`;
}

function sameCoord(a: Coordinate, b: Coordinate): boolean {
  return Math.abs(a[0] - b[0]) < 1e-6 && Math.abs(a[1] - b[1]) < 1e-6;
}

function isDepotEndpoint(shift: ScheduleDemoShift): boolean {
  const endpoint = shift.end_location;
  return endpoint !== undefined &&
    shift.depot_longitude !== undefined && shift.depot_latitude !== undefined &&
    sameCoord([endpoint.longitude, endpoint.latitude], [shift.depot_longitude, shift.depot_latitude]);
}

function extractWaypoints(shift?: ScheduleDemoShift): Coordinate[] {
  if (!shift) return [];
  const raw: Coordinate[] = [];
  if (shift.depot_longitude !== undefined && shift.depot_latitude !== undefined) {
    raw.push([shift.depot_longitude, shift.depot_latitude]);
  }
  for (const stop of shift.stops ?? []) {
    if (stop.longitude !== undefined && stop.latitude !== undefined) {
      raw.push([stop.longitude, stop.latitude]);
    }
  }
  if (shift.end_location) {
    raw.push([shift.end_location.longitude, shift.end_location.latitude]);
  }
  const deduped: Coordinate[] = [];
  for (const pt of raw) {
    if (!deduped.length || !sameCoord(deduped[deduped.length - 1], pt)) {
      deduped.push(pt);
    }
  }
  return deduped;
}

async function fetchRealRoad(waypoints: Coordinate[], signal: AbortSignal): Promise<{ coordinates: Coordinate[]; distanceMeters: number } | null> {
  if (waypoints.length < 2) return null;
  if (waypoints.length <= MAX_CHUNK_WAYPOINTS) {
    const res = await mapboxApi.getDrivingRouteThrough(waypoints, signal);
    return res ? { coordinates: res.coordinates, distanceMeters: res.distanceMeters } : null;
  }
  const merged: Coordinate[] = [];
  let totalMeters = 0;
  for (let start = 0; start < waypoints.length - 1; start += MAX_CHUNK_WAYPOINTS - 1) {
    const chunk = waypoints.slice(start, start + MAX_CHUNK_WAYPOINTS);
    if (chunk.length < 2) break;
    const res = await mapboxApi.getDrivingRouteThrough(chunk, signal);
    if (!res || signal.aborted) return null;
    totalMeters += res.distanceMeters;
    if (merged.length > 0) merged.push(...res.coordinates.slice(1));
    else merged.push(...res.coordinates);
  }
  return merged.length >= 2 ? { coordinates: merged, distanceMeters: totalMeters } : null;
}

function useShiftRoad(open: boolean, shift?: ScheduleDemoShift): FetchedRoad {
  const waypoints = useMemo(() => extractWaypoints(shift), [shift]);
  const key = useMemo(() => waypoints.map(pt => `${pt[0].toFixed(5)},${pt[1].toFixed(5)}`).join(';'), [waypoints]);
  const [state, setState] = useState<FetchedRoad>({ status: 'idle', coordinates: null });

  useEffect(() => {
    if (!open || waypoints.length < 2) {
      setState({ status: 'idle', coordinates: null });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading', coordinates: null });
    void fetchRealRoad(waypoints, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        if (result) {
          setState({ status: 'ready', coordinates: result.coordinates, distanceMeters: result.distanceMeters });
        } else {
          setState({ status: 'failed', coordinates: null });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setState({ status: 'failed', coordinates: null });
        }
      });
    return () => controller.abort();
  }, [open, key, waypoints]);

  return state;
}

function formatTransferPartnerNote(
  stop: ScheduleDemoStop,
  handoff: ScheduleDemoHandoff | undefined,
  order: ScheduleDemoOrder | undefined,
  driverNames?: ReadonlyMap<string, string>,
): string | null {
  if (!stop.transfer_role || !handoff) return null;
  if (stop.transfer_role === 'HANDOFF_OUT') {
    const outName = driverNames?.get(handoff.outbound_driver_id) ?? handoff.outbound_driver_id;
    const plate = handoff.outbound_vehicle_plate ? ` (${handoff.outbound_vehicle_plate})` : '';
    const dest = order ? ` → Đích ${shortLocation(order.destination)}` : '';
    return `Bàn giao cho ${outName}${plate} · Nhận lúc ${formatDayClock(handoff.outbound_pickup_sec)}${dest}`;
  }
  const inName = driverNames?.get(handoff.inbound_driver_id) ?? handoff.inbound_driver_id;
  const plate = handoff.inbound_vehicle_plate ? ` (${handoff.inbound_vehicle_plate})` : '';
  const waitSec = Math.max(0, handoff.outbound_pickup_sec - handoff.received_sec);
  return `Nhận từ ${inName}${plate} hạ kho lúc ${formatDayClock(handoff.received_sec)} · Chờ ${formatDuration(waitSec)}`;
}

function buildMarkers(
  shift: ScheduleDemoShift | undefined,
  orders: Map<string, ScheduleDemoOrder>,
  routeIndex: number,
  prefix: string,
  highlightOrderIds: Set<string>,
  highlightColor: string,
  a1Stop?: ScheduleDemoStop,
  handoffByOrder?: ReadonlyMap<string, ScheduleDemoHandoff>,
  driverNames?: ReadonlyMap<string, string>,
): MapMarker[] {
  if (!shift) return [];
  const markers: MapMarker[] = [];
  const endpoint = shift.end_location;
  const returnsToDepot = isDepotEndpoint(shift);
  if (shift.depot_longitude !== undefined && shift.depot_latitude !== undefined) {
    markers.push({
      id: `${prefix}-depot`,
      longitude: shift.depot_longitude,
      latitude: shift.depot_latitude,
      title: `${returnsToDepot ? 'Kho xuất phát và kết thúc' : 'Kho xuất phát'} · ${shortLocation(shift.depot_name ?? 'Kho chính')}`,
      subtitle: shift.vehicle_plate ? `Xe ${shift.vehicle_plate}` : undefined,
      type: 'DEPOT',
      routeIndex,
    });
  }
  if (endpoint && !returnsToDepot) {
    markers.push({
      id: `${prefix}-end`,
      longitude: endpoint.longitude,
      latitude: endpoint.latitude,
      title: `Kết thúc chuyến · ${shortLocation(endpoint.name)}`,
      subtitle: formatDayClock(shift.end_sec),
      type: 'DEPOT',
      routeIndex,
    });
  }
  (shift.stops ?? []).forEach((stop, index) => {
    if (stop.longitude === undefined || stop.latitude === undefined) return;
    const order = orders.get(stop.order_id);
    const code = order?.code ?? stop.order_id;
    const isHighlighted = highlightOrderIds.has(stop.order_id);
    const isA1 = a1Stop !== undefined
      && stop.order_id === a1Stop.order_id
      && stop.stop_type === a1Stop.stop_type
      && stop.at_sec === a1Stop.at_sec;
    const transferNote = formatTransferPartnerNote(stop, handoffByOrder?.get(stop.order_id), order, driverNames);
    const transferColor = stop.transfer_role === 'HANDOFF_OUT' ? '#ea580c' : stop.transfer_role === 'HANDOFF_IN' ? '#db2777' : undefined;
    markers.push({
      id: `${prefix}-stop-${index}-${stop.order_id}-${stop.stop_type}`,
      longitude: stop.longitude,
      latitude: stop.latitude,
      title: `${stopActionLabel(stop, true)} ${code}`,
      subtitle: `${formatDayClock(stop.at_sec)} · ${shortLocation(stop.location_name)} (${stop.package_count} kiện)${transferNote ? ` · ${transferNote}` : ''}${isA1 ? ' · Điểm A1 giữ nguyên' : isHighlighted ? ' · Khác biệt' : ''}`,
      type: stop.stop_type,
      sequence: index + 1,
      routeIndex,
      color: isHighlighted ? highlightColor : transferColor,
    });
  });
  return markers;
}

function findCommittedA1(shift: ScheduleDemoShift | undefined, checkpointSec: number | null): ScheduleDemoStop | undefined {
  if (!shift || checkpointSec === null) return undefined;
  if (!(shift.start_sec < checkpointSec && shift.end_sec > checkpointSec)) return undefined;
  return (shift.stops ?? []).find(stop => stop.finished_sec > checkpointSec);
}

function deltaBadge(diff: number, formatter: (val: number) => string, lowerIsBetter = true, zeroTolerance = 0) {
  if (Math.abs(diff) <= zeroTolerance) return <Tag color="default">Không đổi</Tag>;
  const positive = diff > 0;
  const good = lowerIsBetter ? !positive : positive;
  return (
    <Tag color={good ? 'green' : 'volcano'}>
      {positive ? '+' : '−'}{formatter(Math.abs(diff))}
    </Tag>
  );
}

function StopTable({
  title,
  tone,
  shift,
  peerShift,
  orders,
  checkpointSec,
  a1Stop,
  handoffByOrder,
  driverNames,
}: {
  title: string;
  tone: 'before' | 'after';
  shift?: ScheduleDemoShift;
  peerShift?: ScheduleDemoShift;
  orders: Map<string, ScheduleDemoOrder>;
  checkpointSec: number | null;
  a1Stop?: ScheduleDemoStop;
  handoffByOrder?: ReadonlyMap<string, ScheduleDemoHandoff>;
  driverNames?: ReadonlyMap<string, string>;
}) {
  const peerStopMap = useMemo(() => {
    const map = new Map<string, ScheduleDemoStop>();
    for (const s of peerShift?.stops ?? []) {
      map.set(stopLookupKey(s), s);
    }
    return map;
  }, [peerShift]);

  if (!shift) {
    return (
      <div className={`demo-cmp-stoplist is-${tone}`}>
        <h4>{title}</h4>
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Chưa có chuyến trong phiên bản này" />
      </div>
    );
  }

  const restSummary = summarizeShiftRest(shift);
  const timelineRows = [
    ...(shift.stops ?? []).map((stop, stopIdx) => ({
      kind: 'STOP' as const,
      atSec: stop.at_sec,
      endSec: stop.finished_sec,
      stopIdx,
      stop,
    })),
    ...restSummary.breaks.map(rest => ({
      kind: 'REST' as const,
      atSec: rest.startSec,
      endSec: rest.endSec,
      rest,
    })),
  ].sort((a, b) => a.atSec - b.atSec || a.endSec - b.endSec || (a.kind === 'REST' ? -1 : 1));

  return (
    <div className={`demo-cmp-stoplist is-${tone}`}>
      <h4>
        {title}
        <small>
          {(shift.stops ?? []).length} điểm dừng · {new Set((shift.stops ?? []).map(s => s.order_id)).size} đơn
          {restSummary.breaks.length > 0
            ? ` · ${restSummary.breaks.length} lần nghỉ (${formatDuration(restSummary.totalRestSec, true)})`
            : ''}
        </small>
      </h4>
      <ol className="demo-cmp-stoplist__rows">
        {timelineRows.map((entry, rowIdx) => {
          if (entry.kind === 'REST') {
            const { rest } = entry;
            const isDaily = rest.kind === 'NIGHT_REST' || rest.kind === 'DAILY_REST';
            return (
              <li
                key={`rest-${rest.id}-${rowIdx}`}
                className={`demo-cmp-stop-row ${isDaily ? 'is-daily-rest' : 'is-continuous-rest'}`}
              >
                <span className="demo-cmp-stop-row__seq">Nghỉ</span>
                <span className={`demo-cmp-stop-row__type ${isDaily ? 'is-daily-rest' : 'is-continuous-rest'}`}>
                  {rest.shortLabel}
                </span>
                <div className="demo-cmp-stop-row__main">
                  <div className="demo-cmp-stop-row__head">
                    <strong>{rest.title}</strong>
                    <span className="demo-cmp-stop-row__time">
                      {formatStopWindow(rest.startSec, rest.endSec)}
                    </span>
                  </div>
                  <div className="demo-cmp-stop-row__place">
                    {formatDuration(rest.durationSec, true)} · {rest.notes}
                  </div>
                </div>
                <div className="demo-cmp-stop-row__tags">
                  <Tag color={isDaily ? 'purple' : 'gold'}>Nghỉ quy định</Tag>
                </div>
              </li>
            );
          }

          const { stop, stopIdx: idx } = entry;
          const order = orders.get(stop.order_id);
          const code = order?.code ?? stop.order_id;
          const isPast = checkpointSec !== null && stop.finished_sec <= checkpointSec;
          const isA1 = a1Stop !== undefined
            && stop.order_id === a1Stop.order_id
            && stop.stop_type === a1Stop.stop_type
            && stop.at_sec === a1Stop.at_sec;
          const stopKey = stopLookupKey(stop);
          const peer = peerStopMap.get(stopKey);
          const missingInPeer = Boolean(peerShift) && peer === undefined;
          const timeChanged = peer !== undefined && (peer.at_sec !== stop.at_sec || peer.finished_sec !== stop.finished_sec);
          const transferNote = formatTransferPartnerNote(stop, handoffByOrder?.get(stop.order_id), order, driverNames);
          const stopTypeClass = stop.transfer_role === 'HANDOFF_IN' ? 'is-transfer-in' : stopToneClass(stop);

          return (
            <li
              key={`${stopKey}-${idx}`}
              className={[
                'demo-cmp-stop-row',
                stop.transfer_role ? 'is-transfer-stop' : '',
                missingInPeer ? (tone === 'after' ? 'is-added' : 'is-removed') : '',
                !missingInPeer && timeChanged ? 'is-shifted' : '',
                isPast ? 'is-past' : '',
              ].filter(Boolean).join(' ')}
            >
              <span className="demo-cmp-stop-row__seq">#{idx + 1}</span>
              <span className={`demo-cmp-stop-row__type ${stopTypeClass}`}>
                {stopActionLabel(stop, true)}
              </span>
              <div className="demo-cmp-stop-row__main">
                <div className="demo-cmp-stop-row__head">
                  <strong>{code}</strong>
                  <span className="demo-cmp-stop-row__time">
                    {formatStopWindow(stop.at_sec, stop.finished_sec)}
                  </span>
                </div>
                <div className="demo-cmp-stop-row__place">
                  <EnvironmentOutlined /> {shortLocation(stop.location_name)} · {stop.package_count} kiện
                </div>
                {transferNote && (
                  <div className="demo-cmp-stop-row__handoff-note">
                    {transferNote}
                  </div>
                )}
              </div>
              <div className="demo-cmp-stop-row__tags">
                {stop.transfer_role === 'HANDOFF_OUT' && <Tag color="orange">Giao kho TC</Tag>}
                {stop.transfer_role === 'HANDOFF_IN' && <Tag color="magenta">Nhận kho TC</Tag>}
                {isPast && <Tag color="default">Đã chốt</Tag>}
                {isA1 && <Tag color="orange" icon={<LockOutlined />}>Điểm A1</Tag>}
                {missingInPeer && tone === 'after' && <Tag color="green">Thêm vào chuyến</Tag>}
                {missingInPeer && tone === 'before' && <Tag color="red">Chuyển đi</Tag>}
                {!missingInPeer && !isPast && timeChanged && <Tag color="gold">Đổi giờ</Tag>}
              </div>
            </li>
          );
        })}
        {shift.end_location && (
          <li className="demo-cmp-stop-row">
            <span className="demo-cmp-stop-row__seq"><EnvironmentOutlined /></span>
            <span className="demo-cmp-stop-row__type">Đến</span>
            <div className="demo-cmp-stop-row__main">
              <div className="demo-cmp-stop-row__head">
                <strong>{isDepotEndpoint(shift) ? 'Về kho xuất phát' : 'Kết thúc chuyến'}</strong>
                <span className="demo-cmp-stop-row__time">{formatDayClock(shift.end_sec)}</span>
              </div>
              <div className="demo-cmp-stop-row__place">{shortLocation(shift.end_location.name)}</div>
            </div>
          </li>
        )}
      </ol>
    </div>
  );
}

function hydrateShiftCoords(
  shift: ScheduleDemoShift | undefined,
  peerShift: ScheduleDemoShift | undefined,
  fallbackCoords?: {
    byOrderStop: Map<string, Coordinate>;
    byLocationName: Map<string, Coordinate>;
  },
): ScheduleDemoShift | undefined {
  if (!shift) return undefined;
  let depotLat = shift.depot_latitude;
  let depotLng = shift.depot_longitude;
  let depotName = shift.depot_name;
  let vehiclePlate = shift.vehicle_plate;
  if ((depotLat === undefined || depotLng === undefined) && peerShift) {
    depotLat = peerShift.depot_latitude;
    depotLng = peerShift.depot_longitude;
    depotName = depotName ?? peerShift.depot_name;
    vehiclePlate = vehiclePlate ?? peerShift.vehicle_plate;
  }
  const stops = sortScheduleDemoStops(shift.stops ?? []).map(stop => {
    if (stop.latitude !== undefined && stop.longitude !== undefined) return stop;
    const hit = fallbackCoords?.byOrderStop.get(stopLookupKey(stop))
      ?? fallbackCoords?.byLocationName.get(stop.location_name);
    return hit ? { ...stop, longitude: hit[0], latitude: hit[1] } : stop;
  });
  return {
    ...shift,
    depot_latitude: depotLat,
    depot_longitude: depotLng,
    depot_name: depotName,
    vehicle_plate: vehiclePlate,
    stops,
  };
}

export default function DriverScheduleCompareModal({
  open,
  onClose,
  driverName,
  beforeShift: rawBeforeShift,
  afterShift: rawAfterShift,
  beforeLabel,
  afterLabel,
  orders,
  checkpointSec,
  handoffs,
  driverNames,
  fallbackCoords,
}: DriverScheduleCompareModalProps) {
  const beforeShift = useMemo(
    () => hydrateShiftCoords(rawBeforeShift, rawAfterShift, fallbackCoords),
    [rawBeforeShift, rawAfterShift, fallbackCoords],
  );
  const afterShift = useMemo(
    () => hydrateShiftCoords(rawAfterShift, rawBeforeShift, fallbackCoords),
    [rawAfterShift, rawBeforeShift, fallbackCoords],
  );
  const handoffByOrder = useMemo(() => {
    const map = new Map<string, ScheduleDemoHandoff>();
    for (const h of handoffs ?? []) {
      map.set(h.order_id, h);
    }
    return map;
  }, [handoffs]);
  const hasBoth = Boolean(beforeShift && afterShift);
  const [mapMode, setMapMode] = useState<'SPLIT' | 'OVERLAY'>('SPLIT');
  const [playbackSide, setPlaybackSide] = useState<'before' | 'after' | null>(null);
  const playbackShift = playbackSide === 'before' ? beforeShift : playbackSide === 'after' ? afterShift : undefined;

  const beforeRoad = useShiftRoad(open, beforeShift);
  const afterRoad = useShiftRoad(open, afterShift);

  const beforeOrderIds = useMemo(() => new Set((beforeShift?.stops ?? []).map(s => s.order_id)), [beforeShift]);
  const afterOrderIds = useMemo(() => new Set((afterShift?.stops ?? []).map(s => s.order_id)), [afterShift]);

  const addedOrderIds = useMemo(
    () => new Set([...afterOrderIds].filter(id => !beforeOrderIds.has(id))),
    [beforeOrderIds, afterOrderIds],
  );
  const removedOrderIds = useMemo(
    () => new Set([...beforeOrderIds].filter(id => !afterOrderIds.has(id))),
    [beforeOrderIds, afterOrderIds],
  );

  const beforeA1 = useMemo(() => findCommittedA1(beforeShift, checkpointSec), [beforeShift, checkpointSec]);
  const afterA1 = useMemo(() => findCommittedA1(afterShift, checkpointSec), [afterShift, checkpointSec]);

  // Colors in MapboxMap MAP_ROUTE_COLORS: index 4 = #e11d48 (crimson red, Old), index 1 = #059669 (emerald green, New)
  const beforeMarkers = useMemo(
    () => buildMarkers(beforeShift, orders, 4, 'before', removedOrderIds, '#dc2626', beforeA1, handoffByOrder, driverNames),
    [beforeShift, orders, removedOrderIds, beforeA1, handoffByOrder, driverNames],
  );
  const afterMarkers = useMemo(
    () => buildMarkers(afterShift, orders, 1, 'after', addedOrderIds, '#d97706', afterA1, handoffByOrder, driverNames),
    [afterShift, orders, addedOrderIds, afterA1, handoffByOrder, driverNames],
  );

  const beforeGeo = useMemo(
    () => beforeRoad.coordinates
      ? {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: { routeIndex: 4 },
          geometry: { type: 'LineString', coordinates: beforeRoad.coordinates },
        }],
      }
      : undefined,
    [beforeRoad.coordinates],
  );

  const afterGeo = useMemo(
    () => afterRoad.coordinates
      ? {
        type: 'FeatureCollection',
        features: [{
          type: 'Feature',
          properties: { routeIndex: 1 },
          geometry: { type: 'LineString', coordinates: afterRoad.coordinates },
        }],
      }
      : undefined,
    [afterRoad.coordinates],
  );

  const overlayGeo = useMemo(() => {
    const features = [];
    if (beforeRoad.coordinates) {
      features.push({
        type: 'Feature',
        properties: { routeIndex: 4 },
        geometry: { type: 'LineString', coordinates: beforeRoad.coordinates },
      });
    }
    if (afterRoad.coordinates) {
      features.push({
        type: 'Feature',
        properties: { routeIndex: 1 },
        geometry: { type: 'LineString', coordinates: afterRoad.coordinates },
      });
    }
    return features.length ? { type: 'FeatureCollection', features } : undefined;
  }, [beforeRoad.coordinates, afterRoad.coordinates]);

  const activeShift = afterShift ?? beforeShift;
  const bothHaveServerDist = beforeShift?.total_distance_meters !== undefined && afterShift?.total_distance_meters !== undefined;
  const beforeDistMeters = bothHaveServerDist
    ? beforeShift.total_distance_meters
    : (beforeRoad.distanceMeters ?? beforeShift?.total_distance_meters);
  const afterDistMeters = bothHaveServerDist
    ? afterShift.total_distance_meters
    : (afterRoad.distanceMeters ?? afterShift?.total_distance_meters);
  const beforeCost = beforeShift?.cost_vnd;
  const afterCost = afterShift?.cost_vnd;
  const beforeDrive = beforeShift?.total_driving_sec;
  const afterDrive = afterShift?.total_driving_sec;
  const beforeRest = beforeShift ? summarizeShiftRest(beforeShift) : null;
  const afterRest = afterShift ? summarizeShiftRest(afterShift) : null;
  const activeRest = activeShift ? summarizeShiftRest(activeShift) : null;

  const stopsSequenceChanged = useMemo(() => {
    if (!beforeShift || !afterShift) return false;
    const bStops = beforeShift.stops ?? [];
    const aStops = afterShift.stops ?? [];
    if (bStops.length !== aStops.length) return true;
    return bStops.some((b, idx) => {
      const a = aStops[idx];
      return b.order_id !== a.order_id
        || b.stop_type !== a.stop_type
        || (b.transfer_role ?? null) !== (a.transfer_role ?? null)
        || b.at_sec !== a.at_sec
        || b.finished_sec !== a.finished_sec;
    });
  }, [beforeShift, afterShift]);

  const hasCoords = beforeMarkers.length > 0 || afterMarkers.length > 0;
  const costKeys = Object.keys(demoCostLabels) as (keyof DemoCost)[];
  const hasBreakdown = Boolean(beforeShift?.cost_breakdown || afterShift?.cost_breakdown);
  const transferStopCount = (activeShift?.stops ?? []).filter(s => Boolean(s.transfer_role)).length;

  return (
    <Modal
      open={open}
      onCancel={() => { setPlaybackSide(null); onClose(); }}
      footer={null}
      width={1160}
      destroyOnHidden
      className="demo-cmp-modal"
      title={
        <div className="demo-cmp-modal__title">
          <div className="demo-cmp-modal__title-main">
            <SwapOutlined />
            <span>{hasBoth ? `So sánh lộ trình · ${driverName}` : `Chi tiết lộ trình · ${driverName}`}</span>
            {activeShift?.vehicle_plate && <Tag color="blue">{activeShift.vehicle_plate}</Tag>}
            {transferStopCount > 0 && (
              <Tag color="orange">Trung chuyển qua kho ({transferStopCount} điểm)</Tag>
            )}
          </div>
          {activeShift?.depot_name && (
            <small className="demo-cmp-modal__depot">
              <EnvironmentOutlined /> Kho xuất phát: {shortLocation(activeShift.depot_name)}
            </small>
          )}
        </div>
      }
    >
      <div className="demo-cmp-body">
        {/* KPI Comparison Strip */}
        <section className="demo-cmp-kpis" aria-label="Đối chiếu thời gian, quãng đường và chi phí">
          <div className="demo-cmp-kpi">
            <span className="demo-cmp-kpi__label"><DollarOutlined /> Chi phí chuyến</span>
            {hasBoth ? (
              beforeCost !== undefined && afterCost !== undefined ? (
                <>
                  <div className="demo-cmp-kpi__pair">
                    <span className="is-before">{formatVnd(beforeCost)}</span>
                    <ArrowRightOutlined />
                    <strong className="is-after">{formatVnd(afterCost)}</strong>
                  </div>
                  <div className="demo-cmp-kpi__delta">{deltaBadge(afterCost - beforeCost, formatVnd, true)}</div>
                </>
              ) : (
                <small className="demo-cmp-kpi__missing">Chưa có chi phí chi tiết (chạy lượt mới để tính)</small>
              )
            ) : (
              <strong>{activeShift?.cost_vnd !== undefined ? formatVnd(activeShift.cost_vnd) : '—'}</strong>
            )}
          </div>

          <div className="demo-cmp-kpi">
            <span className="demo-cmp-kpi__label"><NodeIndexOutlined /> Quãng đường thực tế</span>
            {hasBoth ? (
              beforeDistMeters !== undefined && afterDistMeters !== undefined ? (
                <>
                  <div className="demo-cmp-kpi__pair">
                    <span className="is-before">{formatKm(beforeDistMeters)}</span>
                    <ArrowRightOutlined />
                    <strong className="is-after">{formatKm(afterDistMeters)}</strong>
                  </div>
                  <div className="demo-cmp-kpi__delta">{deltaBadge(afterDistMeters - beforeDistMeters, formatKm, true, 50)}</div>
                </>
              ) : (
                <small className="demo-cmp-kpi__missing">Đang tính quãng đường…</small>
              )
            ) : (
              <strong>{afterDistMeters !== undefined ? formatKm(afterDistMeters) : beforeDistMeters !== undefined ? formatKm(beforeDistMeters) : '—'}</strong>
            )}
          </div>

          <div className="demo-cmp-kpi">
            <span className="demo-cmp-kpi__label"><ClockCircleOutlined /> Thời gian lái & kết thúc</span>
            {hasBoth && beforeShift && afterShift ? (
              <>
                <div className="demo-cmp-kpi__pair">
                  <span className="is-before">{formatDuration(beforeDrive ?? 0)}</span>
                  <ArrowRightOutlined />
                  <strong className="is-after">{formatDuration(afterDrive ?? 0)}</strong>
                </div>
                <div className="demo-cmp-kpi__delta">
                  {deltaBadge((afterDrive ?? 0) - (beforeDrive ?? 0), formatDuration, true)}
                  <small>Xong: {formatDayClock(afterShift.end_sec)}</small>
                  {((beforeRest?.totalRestSec ?? 0) > 0 || (afterRest?.totalRestSec ?? 0) > 0) && (
                    <small>
                      · Nghỉ: {formatDuration(beforeRest?.totalRestSec ?? 0, true)} → {formatDuration(afterRest?.totalRestSec ?? 0, true)}
                    </small>
                  )}
                </div>
              </>
            ) : activeShift ? (
              <>
                <strong>{formatDuration(activeShift.total_driving_sec ?? 0)}</strong>
                <small>
                  Xong: {formatDayClock(activeShift.end_sec)}
                  {activeRest && activeRest.totalRestSec > 0
                    ? ` · Nghỉ quy định: ${formatDuration(activeRest.totalRestSec, true)}${activeRest.nightRestCount > 0 ? ` (${activeRest.nightRestCount} nghỉ đêm)` : ''}`
                    : ''}
                </small>
              </>
            ) : <strong>—</strong>}
          </div>

          <div className="demo-cmp-kpi">
            <span className="demo-cmp-kpi__label">Biến động đơn hàng</span>
            {hasBoth ? (
              <>
                <div className="demo-cmp-kpi__pair">
                  <span className="is-before">{beforeOrderIds.size} đơn</span>
                  <ArrowRightOutlined />
                  <strong className="is-after">{afterOrderIds.size} đơn</strong>
                </div>
                <div className="demo-cmp-kpi__delta">
                  {addedOrderIds.size > 0 && <Tag color="green">+{addedOrderIds.size} thêm vào</Tag>}
                  {removedOrderIds.size > 0 && <Tag color="red">−{removedOrderIds.size} chuyển đi</Tag>}
                  {addedOrderIds.size === 0 && removedOrderIds.size === 0 && (
                    stopsSequenceChanged ? <Tag color="gold">Đổi thứ tự / giờ</Tag> : <Tag color="default">Giữ nguyên lịch</Tag>
                  )}
                </div>
              </>
            ) : (
              <strong>{Math.max(beforeOrderIds.size, afterOrderIds.size)} đơn</strong>
            )}
          </div>
        </section>

        {/* Map Section */}
        <section className="demo-cmp-map-section" aria-label="Bản đồ lộ trình thực tế">
          <div className="demo-cmp-map-toolbar">
            <div className="demo-cmp-map-legend">
              {beforeShift && (
                <span className="demo-cmp-legend-item">
                  <i style={{ background: '#e11d48' }} /> {beforeLabel} (Tuyến cũ)
                </span>
              )}
              {afterShift && (
                <span className="demo-cmp-legend-item">
                  <i style={{ background: '#059669' }} /> {afterLabel} (Tuyến mới)
                </span>
              )}
              {addedOrderIds.size > 0 && (
                <span className="demo-cmp-legend-item">
                  <i style={{ background: '#d97706' }} /> Điểm đơn thêm vào
                </span>
              )}
            </div>
            {hasBoth && (
              <Segmented
                size="small"
                value={mapMode}
                onChange={val => setMapMode(val as 'SPLIT' | 'OVERLAY')}
                options={[
                  { label: 'Song song 2 bản đồ', value: 'SPLIT' },
                  { label: 'Chồng 2 tuyến trên 1 bản đồ', value: 'OVERLAY' },
                ]}
              />
            )}
          </div>

          {!hasCoords ? (
            <Alert
              type="info"
              showIcon
              message="Chưa có tọa độ điểm dừng trong phiên bản lưu cũ"
              description="Lượt này được lưu từ bộ nhớ trình duyệt trước khi bổ sung tọa độ bản đồ. Bấm 'Lượt demo mới' và tối ưu lại để xem tuyến đường Valhalla thực tế."
            />
          ) : hasBoth && mapMode === 'SPLIT' ? (
            <div className="demo-cmp-map-grid">
              <div className="demo-cmp-map-card is-before">
                <header>
                  <strong>{beforeLabel}</strong>
                  <small>
                    {beforeMarkers.length === 0 && 'Chưa có tọa độ (bấm Lượt demo mới)'}
                    {beforeMarkers.length > 0 && beforeRoad.status === 'loading' && <><Spin size="small" /> Đang tải đường bộ…</>}
                    {beforeMarkers.length > 0 && beforeRoad.status === 'ready' && 'Đường bộ thực tế'}
                    {beforeMarkers.length > 0 && beforeRoad.status === 'failed' && 'Chưa tải được đường bộ · hiển thị các kho'}
                  </small>
                </header>
                {beforeMarkers.length > 0 ? (
                  <MapboxMap
                    markers={beforeMarkers}
                    routeGeometry={beforeGeo}
                    height={360}
                    interactive
                    showControls
                    groupCoincidentStops
                  />
                ) : (
                  <div style={{ padding: 24 }}>
                    <Empty description="Bản lưu cũ chưa có tọa độ. Hãy chạy lượt demo mới để đủ dữ liệu bản đồ." />
                  </div>
                )}
              </div>
              <div className="demo-cmp-map-card is-after">
                <header>
                  <strong>{afterLabel}</strong>
                  <small>
                    {afterRoad.status === 'loading' && <><Spin size="small" /> Đang tải đường bộ…</>}
                    {afterRoad.status === 'ready' && 'Đường bộ thực tế'}
                    {afterRoad.status === 'failed' && 'Chưa tải được đường bộ · hiển thị các kho'}
                  </small>
                </header>
                <MapboxMap
                  markers={afterMarkers}
                  routeGeometry={afterGeo}
                  height={360}
                  interactive
                  showControls
                  groupCoincidentStops
                />
              </div>
            </div>
          ) : (
            <div className="demo-cmp-map-card">
              <header>
                <strong>{hasBoth ? `${beforeLabel} (Đỏ) vs ${afterLabel} (Xanh lá)` : (afterShift ? afterLabel : beforeLabel)}</strong>
                <small>
                  {(beforeRoad.status === 'loading' || afterRoad.status === 'loading') && <><Spin size="small" /> Đang tải đường bộ…</>}
                  {beforeRoad.status !== 'loading' && afterRoad.status !== 'loading' && (
                    (beforeRoad.status === 'failed' || afterRoad.status === 'failed')
                      ? 'Một phần đường bộ chưa tải được · hiển thị các điểm kho'
                      : 'Đường bộ thực tế'
                  )}
                </small>
              </header>
              <MapboxMap
                markers={hasBoth ? [...beforeMarkers, ...afterMarkers] : (afterShift ? afterMarkers : beforeMarkers)}
                routeGeometry={hasBoth ? overlayGeo : (afterShift ? afterGeo : beforeGeo)}
                height={420}
                interactive
                showControls
                groupCoincidentStops
              />
            </div>
          )}
        </section>

        {/* Detailed Cost Breakdown */}
        {hasBreakdown && (
          <Collapse
            size="small"
            items={[{
              key: 'cost',
              label: `Chi tiết từng khoản chi phí chuyến (${hasBoth && beforeCost !== undefined && afterCost !== undefined
                ? `${formatVnd(beforeCost)} → ${formatVnd(afterCost)}`
                : formatVnd(afterCost ?? beforeCost ?? 0)})`,
              children: (
                <div className="demo-cmp-cost-table-wrap">
                  <table className="demo-cmp-cost-table">
                    <thead>
                      <tr>
                        <th>Khoản mục chi phí</th>
                        {beforeShift?.cost_breakdown && <th className="num">{beforeLabel}</th>}
                        {afterShift?.cost_breakdown && <th className="num">{afterLabel}</th>}
                        {beforeShift?.cost_breakdown && afterShift?.cost_breakdown && <th className="num">Chênh lệch</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {costKeys.map(k => {
                        const bVal = beforeShift?.cost_breakdown?.[k] ?? 0;
                        const aVal = afterShift?.cost_breakdown?.[k] ?? 0;
                        if (bVal === 0 && aVal === 0) return null;
                        return (
                          <tr key={k}>
                            <td>{demoCostLabels[k]}</td>
                            {beforeShift?.cost_breakdown && <td className="num">{formatVnd(bVal)}</td>}
                            {afterShift?.cost_breakdown && <td className="num">{formatVnd(aVal)}</td>}
                            {beforeShift?.cost_breakdown && afterShift?.cost_breakdown && (
                              <td className="num">{deltaBadge(aVal - bVal, formatVnd, true)}</td>
                            )}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ),
            }]}
          />
        )}

        {(beforeShift?.packing || afterShift?.packing) && (
          <Space wrap>
            {beforeShift?.packing && (
              <Button onClick={() => setPlaybackSide(playbackSide === 'before' ? null : 'before')}>
                {playbackSide === 'before' ? 'Đóng mô phỏng' : `Mô phỏng xe và 3D · ${beforeLabel}`}
              </Button>
            )}
            {afterShift?.packing && (
              <Button onClick={() => setPlaybackSide(playbackSide === 'after' ? null : 'after')}>
                {playbackSide === 'after' ? 'Đóng mô phỏng' : `Mô phỏng xe và 3D · ${afterLabel}`}
              </Button>
            )}
          </Space>
        )}
        {playbackShift && (
          <TripPlayback key={`${playbackSide}:${playbackShift.id}`} shift={playbackShift} driverName={driverName}
            road={playbackSide === 'before' ? beforeRoad : afterRoad}
            markers={playbackSide === 'before' ? beforeMarkers : afterMarkers} />
        )}
        {/* Side-by-side Stop Comparison */}
        <section className={`demo-cmp-stops-grid ${hasBoth ? 'is-two-col' : ''}`} aria-label="Danh sách điểm dừng">
          {beforeShift && (
            <StopTable
              title={beforeLabel}
              tone="before"
              shift={beforeShift}
              peerShift={afterShift}
              orders={orders}
              checkpointSec={checkpointSec}
              a1Stop={beforeA1}
              handoffByOrder={handoffByOrder}
              driverNames={driverNames}
            />
          )}
          {afterShift && (
            <StopTable
              title={afterLabel}
              tone="after"
              shift={afterShift}
              peerShift={beforeShift}
              orders={orders}
              checkpointSec={checkpointSec}
              a1Stop={afterA1}
              handoffByOrder={handoffByOrder}
              driverNames={driverNames}
            />
          )}
        </section>
      </div>
    </Modal>
  );
}
