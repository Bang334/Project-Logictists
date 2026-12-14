import { useMemo, useState } from 'react';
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
import {
  demoCostLabels,
  type DemoCost,
  type ScheduleDemoHandoff,
  type ScheduleDemoOrder,
  type ScheduleDemoPlan,
  type ScheduleDemoShift,
  type ScheduleDemoStop,
} from '../types/scheduleDemo';
import {
  formatDayClock,
  formatDuration,
  formatStopWindow,
  formatVnd,
  shortLocation,
  stopActionLabel,
  stopLookupKey,
  stopToneClass,
} from '../utils/scheduleDemoFormat';
import { summarizeShiftRest } from '../utils/scheduleDemoRest';
import {
  buildShiftMarkers,
  formatTransferPartnerNote,
  hydrateShiftCoords,
  isDepotEndpoint,
  useShiftRoad,
  type FallbackShiftCoords,
  type FetchedRoad,
  type ShiftRoadCache,
} from '../utils/scheduleDemoMap';
import MapboxMap, { type MapMarker } from './MapboxMap';
import { ShiftPlaybackPair } from './ShiftPlaybackPair';
import './DriverScheduleCompareModal.css';

function TripPlayback({ shift, road, markers, driverName, routeIndex, orders, handoffByOrder, driverNames, onRetryRoad }: {
  shift: ScheduleDemoShift;
  road: FetchedRoad;
  markers: MapMarker[];
  driverName: string;
  routeIndex: number;
  orders: Map<string, ScheduleDemoOrder>;
  handoffByOrder?: ReadonlyMap<string, ScheduleDemoHandoff>;
  driverNames?: ReadonlyMap<string, string>;
  onRetryRoad: () => void;
}) {
  return (
    <section aria-label="Mô phỏng xe và xếp dỡ">
      <ShiftPlaybackPair
        shift={shift}
        driverName={driverName}
        orders={orders}
        road={road}
        routeIndex={routeIndex}
        handoffByOrder={handoffByOrder}
        driverNames={driverNames}
        markersOverride={markers}
        onRetryRoad={onRetryRoad}
        alwaysEnableSimulationWhenReady
        mapHeightHalf={400}
      />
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
  beforePlan?: ScheduleDemoPlan | null;
  afterPlan?: ScheduleDemoPlan | null;
  fallbackCoords?: FallbackShiftCoords;
  autoOpenPlayback?: boolean;
  roadCache?: ShiftRoadCache;
}

function formatKm(meters: number): string {
  return `${(meters / 1000).toLocaleString('vi-VN', { maximumFractionDigits: 1 })} km`;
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
    ...restSummary.waits.filter(wait => wait.durationSec >= 60).map(wait => ({
      kind: 'WAIT' as const,
      atSec: wait.startSec,
      endSec: wait.endSec,
      wait,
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

          if (entry.kind === 'WAIT') {
            const { wait } = entry;
            return (
              <li key={wait.id} className="demo-cmp-stop-row">
                <span className="demo-cmp-stop-row__seq" />
                <span className="demo-cmp-stop-row__type is-wait">Chờ</span>
                <div className="demo-cmp-stop-row__main">
                  <div className="demo-cmp-stop-row__head">
                    <strong>{wait.title}</strong>
                    <span className="demo-cmp-stop-row__time">
                      {formatStopWindow(wait.startSec, wait.endSec)}
                    </span>
                  </div>
                  <div className="demo-cmp-stop-row__place">
                    {formatDuration(wait.durationSec, true)} · Chờ đến khung giờ nhận/giao
                  </div>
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

function collectPlanOrderIds(plan: ScheduleDemoPlan | null | undefined, excludeShiftId?: string): Set<string> {
  const ids = new Set<string>();
  for (const shift of plan?.shifts ?? []) {
    if (shift.id === excludeShiftId) continue;
    for (const stop of shift.stops ?? []) ids.add(stop.order_id);
    for (const delivery of shift.deliveries) ids.add(delivery.order_id);
  }
  return ids;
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
  beforePlan,
  afterPlan,
  fallbackCoords,
  autoOpenPlayback = false,
  roadCache,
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
  const [beforeRoadAttempt, setBeforeRoadAttempt] = useState(0);
  const [afterRoadAttempt, setAfterRoadAttempt] = useState(0);

  const beforeRoad = useShiftRoad(open, beforeShift, beforeRoadAttempt, roadCache);
  const afterRoad = useShiftRoad(open, afterShift, afterRoadAttempt, roadCache);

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
  const keptOrderCount = useMemo(
    () => [...beforeOrderIds].filter(id => afterOrderIds.has(id)).length,
    [beforeOrderIds, afterOrderIds],
  );
  const beforeOtherOrderIds = useMemo(
    () => collectPlanOrderIds(beforePlan, beforeShift?.id),
    [beforePlan, beforeShift?.id],
  );
  const afterOtherOrderIds = useMemo(
    () => collectPlanOrderIds(afterPlan, afterShift?.id),
    [afterPlan, afterShift?.id],
  );
  const removedToOtherCount = useMemo(
    () => [...removedOrderIds].filter(id => afterOtherOrderIds.has(id)).length,
    [removedOrderIds, afterOtherOrderIds],
  );
  const removedUnassignedCount = removedOrderIds.size - removedToOtherCount;
  const addedFromOtherCount = useMemo(
    () => [...addedOrderIds].filter(id => beforeOtherOrderIds.has(id)).length,
    [addedOrderIds, beforeOtherOrderIds],
  );
  const addedNewOrPendingIds = useMemo(
    () => [...addedOrderIds].filter(id => !beforeOtherOrderIds.has(id)),
    [addedOrderIds, beforeOtherOrderIds],
  );
  const addedNewCount = useMemo(
    () => addedNewOrPendingIds.filter(id => orders.get(id)?.is_new).length,
    [addedNewOrPendingIds, orders],
  );
  const addedWaitingCount = addedNewOrPendingIds.length - addedNewCount;

  const beforeA1 = useMemo(() => findCommittedA1(beforeShift, checkpointSec), [beforeShift, checkpointSec]);
  const afterA1 = useMemo(() => findCommittedA1(afterShift, checkpointSec), [afterShift, checkpointSec]);

  // Colors in MapboxMap MAP_ROUTE_COLORS: index 4 = #e11d48 (crimson red, Old), index 1 = #059669 (emerald green, New)
  const beforeMarkers = useMemo(
    () => buildShiftMarkers(beforeShift, orders, 4, 'before', removedOrderIds, '#dc2626', beforeA1, handoffByOrder, driverNames),
    [beforeShift, orders, removedOrderIds, beforeA1, handoffByOrder, driverNames],
  );
  const afterMarkers = useMemo(
    () => buildShiftMarkers(afterShift, orders, 1, 'after', addedOrderIds, '#d97706', afterA1, handoffByOrder, driverNames),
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
  const singleSide: 'before' | 'after' | null = !hasBoth
    ? (afterShift ? 'after' : beforeShift ? 'before' : null)
    : null;
  const singleShift = singleSide === 'before' ? beforeShift : singleSide === 'after' ? afterShift : undefined;
  const modalShiftKey = `${open}:${beforeShift?.id ?? ''}:${afterShift?.id ?? ''}`;
  const defaultPlaybackSide: 'before' | 'after' | null =
    autoOpenPlayback && singleSide && (hasCoords || Boolean(singleShift?.packing)) ? singleSide : null;
  const [playbackState, setPlaybackState] = useState<{ key: string; side: 'before' | 'after' | null } | null>(null);
  const playbackSide = playbackState?.key === modalShiftKey ? playbackState.side : defaultPlaybackSide;
  const setPlaybackSide = (side: 'before' | 'after' | null) => setPlaybackState({ key: modalShiftKey, side });
  const playbackShift = playbackSide === 'before' ? beforeShift : playbackSide === 'after' ? afterShift : undefined;

  const costKeys = Object.keys(demoCostLabels) as (keyof DemoCost)[];
  const hasBreakdown = Boolean(beforeShift?.cost_breakdown || afterShift?.cost_breakdown);
  const transferStopCount = (activeShift?.stops ?? []).filter(s => Boolean(s.transfer_role)).length;

  return (
    <Modal
      open={open}
      onCancel={() => { setPlaybackSide(null); onClose(); }}
      footer={null}
      width={playbackShift ? 1260 : 1160}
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
                  {removedOrderIds.size > 0 && (
                    afterPlan ? (
                      <>
                        {removedToOtherCount > 0 && (
                          <Tag color="red">−{removedToOtherCount} qua xe khác</Tag>
                        )}
                        {removedUnassignedCount > 0 && (
                          <Tag color="volcano">−{removedUnassignedCount} chưa xếp</Tag>
                        )}
                      </>
                    ) : (
                      <Tag color="red">−{removedOrderIds.size} chuyển đi</Tag>
                    )
                  )}
                  {addedOrderIds.size > 0 && (
                    <Tag color="green">+{addedOrderIds.size} thêm vào</Tag>
                  )}
                  {addedOrderIds.size === 0 && removedOrderIds.size === 0 && (
                    stopsSequenceChanged ? <Tag color="gold">Đổi thứ tự / giờ</Tag> : <Tag color="default">Giữ nguyên lịch</Tag>
                  )}
                  <small>
                    {addedOrderIds.size > 0 || removedOrderIds.size > 0
                      ? [
                          `Giữ ${keptOrderCount} đơn`,
                          addedNewCount > 0 && beforePlan ? `+${addedNewCount} đơn mới` : null,
                          addedWaitingCount > 0 && beforePlan ? `+${addedWaitingCount} từ đơn chờ` : null,
                          addedFromOtherCount > 0 && beforePlan ? `+${addedFromOtherCount} từ xe khác` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : `−0 · +0 · Giữ cả ${beforeOrderIds.size} đơn`}
                  </small>
                </div>
              </>
            ) : (
              <strong>{Math.max(beforeOrderIds.size, afterOrderIds.size)} đơn</strong>
            )}
          </div>
        </section>

        {/* Integrated 2-column Vehicle Simulation & 3D Cargo Playback */}
        {(beforeShift?.packing || afterShift?.packing || (!hasBoth && hasCoords && autoOpenPlayback)) && (
          <Space wrap>
            {beforeShift && (beforeShift.packing || (!hasBoth && hasCoords && autoOpenPlayback)) && (
              <Button
                type={playbackSide === 'before' ? 'default' : 'primary'}
                onClick={() => setPlaybackSide(playbackSide === 'before' ? null : 'before')}
              >
                {playbackSide === 'before' ? 'Đóng mô phỏng' : `Mô phỏng xe và 3D · ${beforeLabel}`}
              </Button>
            )}
            {afterShift && (afterShift.packing || (!hasBoth && hasCoords && autoOpenPlayback)) && (
              <Button
                type={playbackSide === 'after' ? 'default' : 'primary'}
                onClick={() => setPlaybackSide(playbackSide === 'after' ? null : 'after')}
              >
                {playbackSide === 'after' ? 'Đóng mô phỏng' : `Mô phỏng xe và 3D · ${afterLabel}`}
              </Button>
            )}
          </Space>
        )}
        {playbackShift && (
          <TripPlayback
            key={`${playbackSide}:${playbackShift.id}`}
            shift={playbackShift}
            driverName={driverName}
            routeIndex={playbackSide === 'before' ? 4 : 1}
            road={playbackSide === 'before' ? beforeRoad : afterRoad}
            markers={playbackSide === 'before' ? beforeMarkers : afterMarkers}
            orders={orders}
            handoffByOrder={handoffByOrder}
            driverNames={driverNames}
            onRetryRoad={() =>
              playbackSide === 'before'
                ? setBeforeRoadAttempt(n => n + 1)
                : setAfterRoadAttempt(n => n + 1)
            }
          />
        )}

        {/* Map Section (hidden when single-shift mode already opens interactive playback map above) */}
        {!(!hasBoth && playbackShift) && (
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
                    loading={beforeRoad.status === 'loading'}
                    loadingMessage="Đang tải bản đồ và tuyến đường bộ thực tế…"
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
                  loading={afterRoad.status === 'loading'}
                  loadingMessage="Đang tải bản đồ và tuyến đường bộ thực tế…"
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
                loading={beforeRoad.status === 'loading' || afterRoad.status === 'loading'}
                loadingMessage="Đang tải bản đồ và tuyến đường bộ thực tế…"
                height={420}
                interactive
                showControls
                groupCoincidentStops
              />
            </div>
          )}
        </section>
        )}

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
