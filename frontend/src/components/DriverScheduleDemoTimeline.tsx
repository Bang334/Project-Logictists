import { memo, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Button, Empty, Input, Popover, Tag } from 'antd';
import {
  ArrowRightOutlined,
  BankOutlined,
  CalendarOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  CloseOutlined,
  DownOutlined,
  EnvironmentOutlined,
  LockOutlined,
  NodeIndexOutlined,
  RightOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import type {
  ScheduleDemoHandoff,
  ScheduleDemoOrder,
  ScheduleDemoPlan,
  ScheduleDemoShift,
  ScheduleDemoStop,
} from '../types/scheduleDemo';
import {
  DEMO_DAY_SECONDS as DAY,
  DEMO_HOUR_SECONDS as HOUR,
  clockTime,
  dayNumber,
  endDayNumber,
  formatDayClock,
  formatDuration as formatSharedDuration,
  formatStopWindow,
  shortLocation,
  sortScheduleDemoStops,
  stopActionLabel,
  stopToneClass,
} from '../utils/scheduleDemoFormat';
import { buildFallbackCoords, type ShiftRoadCache } from '../utils/scheduleDemoMap';
import {
  collectInterTripRestIntervals,
  sliceIntervalByDay,
  summarizePlanRest,
  summarizeShiftRest,
  type DemoInterTripRestInterval,
  type DemoRestInterval,
  type DemoWaitInterval,
} from '../utils/scheduleDemoRest';
import DriverScheduleCompareModal from './DriverScheduleCompareModal';
import './DriverScheduleDemoTimeline.css';

const unchangedOrderIds = new Set<string>();
const PAGE_STEP = 12;

export type DriverFilterMode = 'ALL' | 'SPLIT' | 'TRANSFER' | 'MULTI_DAY' | 'CHANGED';
type TimelineScope = 'ALL_DAYS' | 'FOCUS_DAY';

export interface DriverScheduleDemoTimelineProps {
  drivers: { id: string; name: string }[];
  orders: Map<string, ScheduleDemoOrder>;
  primaryPlan: ScheduleDemoPlan;
  primaryDay: number;
  primaryLabel: string;
  comparePlan?: ScheduleDemoPlan | null;
  compareDay?: number | null;
  compareLabel?: string;
  isPreview?: boolean;
  focusDay: number;
  closedThrough: number;
  emphasizedOrderIds: Set<string>;
  focusedOrderId?: string | null;
  focusedOrderCode?: string | null;
  onClearFocus?: () => void;
  filterRequest?: { mode: DriverFilterMode; seq: number } | null;
}

interface NormalizedStop extends ScheduleDemoStop {
  orderCode: string;
}

type DayBreakdownEntry =
  | { kind: 'STOP'; startSec: number; endSec: number; stop: NormalizedStop }
  | {
      kind: 'REST';
      startSec: number;
      endSec: number;
      rest: DemoRestInterval;
      isContinuationStart: boolean;
      isContinuationEnd: boolean;
    }
  | { kind: 'WAIT'; startSec: number; endSec: number; wait: DemoWaitInterval };

interface DayBreakdownRow {
  day: number;
  entries: DayBreakdownEntry[];
  transitNote: string | null;
}

type HoverPreviewState =
  | {
      kind: 'stop';
      stop: NormalizedStop;
      shift: ScheduleDemoShift;
      versionLabel: string;
      statusBadge?: string;
      left: number;
      top: number;
      height: number;
    }
  | {
      kind: 'rest';
      rest: DemoRestInterval;
      shift: ScheduleDemoShift;
      versionLabel: string;
      left: number;
      top: number;
      height: number;
    }
  | {
      kind: 'intertrip';
      interval: DemoInterTripRestInterval;
      minInterTripRestSec: number;
      versionLabel: string;
      left: number;
      top: number;
      height: number;
    }
  | {
      kind: 'shift';
      shift: ScheduleDemoShift;
      versionLabel: string;
      diffBadge?: string;
      left: number;
      top: number;
      height: number;
    };

function formatDayRange(startSec: number, endSec: number): string {
  const sDay = dayNumber(startSec);
  const eDay = endDayNumber(startSec, endSec);
  return sDay === eDay ? `Ngày ${sDay}` : `Ngày ${sDay}–${eDay}`;
}

function formatSpanText(startSec: number, endSec: number): string {
  const sDay = dayNumber(startSec);
  const eDay = endDayNumber(startSec, endSec);
  if (sDay === eDay) {
    return `Ngày ${sDay} · ${clockTime(startSec)} – ${clockTime(endSec)}`;
  }
  return `Ngày ${sDay} ${clockTime(startSec)} → Ngày ${eDay} ${clockTime(endSec)}`;
}

function formatDuration(seconds: number): string {
  return formatSharedDuration(seconds, true);
}

function getShiftStops(shift: ScheduleDemoShift, orders: Map<string, ScheduleDemoOrder>): NormalizedStop[] {
  const raw: ScheduleDemoStop[] =
    shift.stops && shift.stops.length > 0
      ? shift.stops
      : shift.deliveries.map(delivery => ({
          stop_type: 'DELIVERY' as const,
          order_id: delivery.order_id,
          location_name: orders.get(delivery.order_id)?.destination ?? delivery.order_id,
          at_sec: delivery.at_sec,
          finished_sec: delivery.finished_sec,
          package_count: delivery.package_count,
        }));

  return sortScheduleDemoStops(raw).map(stop => ({
    ...stop,
    orderCode: orders.get(stop.order_id)?.code ?? stop.order_id,
  }));
}

function shiftSignature(shift: ScheduleDemoShift, orders: Map<string, ScheduleDemoOrder>, start: number, end: number): string {
  const stops = getShiftStops(shift, orders)
    .filter(stop => stop.at_sec < end && stop.finished_sec >= start)
    .map(stop => [stop.stop_type, stop.transfer_role ?? null, stop.order_id, stop.at_sec, stop.finished_sec, stop.package_count]);
  return JSON.stringify([Math.max(shift.start_sec, start), Math.min(shift.end_sec, end), stops]);
}

function comparisonRanges(primary: ScheduleDemoShift[], secondary: ScheduleDemoShift[], orders: Map<string, ScheduleDemoOrder>,
                          standaloneTrips: ReadonlySet<ScheduleDemoShift>, lastDay: number, checkpointSec: number | null) {
  const ranges: { startDay: number; endDay: number; kind: 'past' | 'same' | 'changed' }[] = [];
  const revisedTrips = secondary.filter(shift => !standaloneTrips.has(shift));
  for (let day = 1; day <= lastDay; day++) {
    const start = (day - 1) * DAY;
    const end = day * DAY;
    const signature = (shifts: ScheduleDemoShift[]) => shifts.filter(shift => shift.start_sec < end && shift.end_sec > start)
      .map(shift => shiftSignature(shift, orders, start, end)).sort().join('\n');
    const kind = checkpointSec !== null && end <= checkpointSec ? 'past' : signature(primary) === signature(revisedTrips) ? 'same' : 'changed';
    const previous = ranges[ranges.length - 1];
    if (previous?.kind === kind) previous.endDay = day;
    else ranges.push({ startDay: day, endDay: day, kind });
  }
  return ranges;
}

function isDriverMultiDay(shifts: ScheduleDemoShift[]): boolean {
  if (!shifts.length) return false;
  const coveredDays = new Set<number>();
  for (const shift of shifts) {
    const sDay = dayNumber(shift.start_sec);
    const eDay = dayNumber(Math.max(shift.start_sec, shift.end_sec - 1));
    if (eDay > sDay) return true;
    coveredDays.add(sDay);
  }
  return coveredDays.size > 1;
}

function buildDayBreakdown(shift: ScheduleDemoShift, stops: NormalizedStop[]): DayBreakdownRow[] {
  const startDay = dayNumber(shift.start_sec);
  const endDay = dayNumber(Math.max(shift.start_sec, shift.end_sec - 1));
  const restSummary = summarizeShiftRest(shift);
  const rows: DayBreakdownRow[] = [];

  for (let day = startDay; day <= endDay; day++) {
    const dayStart = (day - 1) * DAY;
    const dayEnd = day * DAY;
    const stopsOnDay = stops.filter(stop => stop.finished_sec >= dayStart && stop.at_sec < dayEnd);
    const entries: DayBreakdownEntry[] = stopsOnDay.map(stop => ({
      kind: 'STOP',
      startSec: stop.at_sec,
      endSec: stop.finished_sec,
      stop,
    }));

    for (const rest of restSummary.breaks) {
      for (const slice of sliceIntervalByDay(rest.startSec, rest.endSec)) {
        if (slice.day !== day) continue;
        entries.push({
          kind: 'REST',
          startSec: slice.startSec,
          endSec: slice.endSec,
          rest,
          isContinuationStart: slice.isContinuationStart,
          isContinuationEnd: slice.isContinuationEnd,
        });
      }
    }

    for (const wait of restSummary.waits) {
      if (wait.durationSec < 60) continue;
      for (const slice of sliceIntervalByDay(wait.startSec, wait.endSec)) {
        if (slice.day !== day) continue;
        entries.push({
          kind: 'WAIT',
          startSec: slice.startSec,
          endSec: slice.endSec,
          wait,
        });
      }
    }

    entries.sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec);

    let transitNote: string | null = null;
    if (stopsOnDay.length === 0) {
      const prevStop = [...stops].reverse().find(stop => stop.at_sec < dayStart);
      const nextStop = stops.find(stop => stop.at_sec >= dayEnd);
      if (entries.length > 0) {
        if (nextStop) {
          transitNote = `Di chuyển nối chặng tới ${shortLocation(nextStop.location_name)} (Ngày ${dayNumber(nextStop.at_sec)} · ${clockTime(nextStop.at_sec)})`;
        } else if (prevStop) {
          transitNote = `Di chuyển nối chặng về kho kết thúc sau ${shortLocation(prevStop.location_name)}`;
        }
      } else if (prevStop && nextStop) {
        transitNote = `Di chuyển đường dài / nghỉ dọc tuyến: ${shortLocation(prevStop.location_name)} → ${shortLocation(nextStop.location_name)}`;
      } else if (nextStop) {
        transitNote = `Đang di chuyển tới điểm ${nextStop.stop_type === 'PICKUP' ? 'lấy hàng' : 'giao hàng'}: ${shortLocation(nextStop.location_name)} (Ngày ${dayNumber(nextStop.at_sec)} · ${clockTime(nextStop.at_sec)})`;
      } else if (prevStop) {
        transitNote = `Đang di chuyển về kho kết thúc chuyến sau điểm ${shortLocation(prevStop.location_name)}`;
      } else {
        transitNote = 'Đang thực hiện hành trình nhiều ngày';
      }
    }
    rows.push({ day, entries, transitNote });
  }
  return rows;
}

function buildDriverSummary(shifts: ScheduleDemoShift[], orders: Map<string, ScheduleDemoOrder>) {
  if (!shifts.length) {
    return {
      shiftCount: 0,
      orderCount: 0,
      spanLabel: 'Chưa có chuyến',
      drivingSec: 0,
      restSec: 0,
      nightRestCount: 0,
    };
  }
  let earliest = Infinity;
  let latest = -Infinity;
  let drivingSec = 0;
  const orderIds = new Set<string>();
  for (const shift of shifts) {
    earliest = Math.min(earliest, shift.start_sec);
    latest = Math.max(latest, shift.end_sec);
    drivingSec += shift.total_driving_sec ?? 0;
    for (const stop of getShiftStops(shift, orders)) {
      orderIds.add(stop.order_id);
    }
  }
  const restTotals = summarizePlanRest(shifts);
  return {
    shiftCount: shifts.length,
    orderCount: orderIds.size,
    spanLabel: formatDayRange(earliest, latest),
    drivingSec,
    restSec: restTotals.totalRestSec,
    nightRestCount: restTotals.nightRestCount,
  };
}

function formatTransferSummaryLine(
  stop: Pick<ScheduleDemoStop, 'transfer_role'>,
  handoff: ScheduleDemoHandoff | undefined,
  order: ScheduleDemoOrder | undefined,
  driverNames: ReadonlyMap<string, string>,
): string | null {
  if (!stop.transfer_role || !handoff) return null;
  if (stop.transfer_role === 'HANDOFF_OUT') {
    const outDriver = driverNames.get(handoff.outbound_driver_id) ?? handoff.outbound_driver_id;
    const outPlate = handoff.outbound_vehicle_plate ? ` (${handoff.outbound_vehicle_plate})` : '';
    const dest = order ? ` → Đích ${shortLocation(order.destination)}` : '';
    return `Bàn giao cho ${outDriver}${outPlate} · Nhận lúc ${formatDayClock(handoff.outbound_pickup_sec)}${dest}`;
  }
  const inDriver = driverNames.get(handoff.inbound_driver_id) ?? handoff.inbound_driver_id;
  const inPlate = handoff.inbound_vehicle_plate ? ` (${handoff.inbound_vehicle_plate})` : '';
  const waitSec = Math.max(0, handoff.outbound_pickup_sec - handoff.received_sec);
  return `Nhận từ ${inDriver}${inPlate} hạ kho lúc ${formatDayClock(handoff.received_sec)} · Chờ ${formatDuration(waitSec)}`;
}

function stopMarkerToneClass(stop: Pick<ScheduleDemoStop, 'stop_type' | 'transfer_role'>): string {
  if (stop.transfer_role === 'HANDOFF_OUT') return 'is-transfer is-transfer-out';
  if (stop.transfer_role === 'HANDOFF_IN') return 'is-transfer is-transfer-in';
  return stopToneClass(stop);
}

function matchesOrderSearch(stop: NormalizedStop, query: string): boolean {
  return query.length > 0 && stop.orderCode.toLocaleLowerCase('vi').includes(query);
}

function StopHoverContent({
  stop,
  shift,
  orders,
  versionLabel,
  statusBadge,
  handoffByOrder,
  driverNames,
}: {
  stop: NormalizedStop;
  shift: ScheduleDemoShift;
  orders: Map<string, ScheduleDemoOrder>;
  versionLabel: string;
  statusBadge?: string;
  handoffByOrder: ReadonlyMap<string, ScheduleDemoHandoff>;
  driverNames: ReadonlyMap<string, string>;
}) {
  const order = orders.get(stop.order_id);
  const handoff = stop.transfer_role ? handoffByOrder.get(stop.order_id) : undefined;
  const waitSec = handoff ? Math.max(0, handoff.outbound_pickup_sec - handoff.received_sec) : 0;
  return (
    <div className="demo-tl-popover demo-tl-popover--single">
      <div className="demo-tl-popover__head">
        <span className={`demo-tl-stop-pill ${stopMarkerToneClass(stop)}`}>
          {stopActionLabel(stop)}
        </span>
        <strong>{stop.orderCode}</strong>
        {stop.splitPart && <span className="demo-tl-mini-tag is-split">
          Đơn tách · Phần {stop.splitPart.index}/{stop.splitPart.total} · {stop.package_count} kiện
          {stop.splitPart.otherVehicles.length > 0 && ` · Xe khác: ${stop.splitPart.otherVehicles.join(', ')}`}
        </span>}
        {statusBadge && <Tag color={order?.is_new ? 'green' : 'gold'} style={{ margin: 0 }}>{statusBadge}</Tag>}
      </div>
      <dl className="demo-tl-popover__facts">
        <dt>Thời gian</dt>
        <dd>{formatStopWindow(stop.at_sec, stop.finished_sec)}</dd>
        <dt>{stop.transfer_role ? 'Kho đầu mối' : 'Địa điểm'}</dt>
        <dd><EnvironmentOutlined /> {stop.location_name}</dd>
        {handoff && order && (
          <>
            <dt>Đích cuối</dt>
            <dd>{order.destination}</dd>
          </>
        )}
        {handoff && stop.transfer_role === 'HANDOFF_OUT' && (
          <>
            <dt>Chặng 2</dt>
            <dd>
              Giao tiếp bởi <strong>{driverNames.get(handoff.outbound_driver_id) ?? handoff.outbound_driver_id}</strong>
              {handoff.outbound_vehicle_plate ? ` (${handoff.outbound_vehicle_plate})` : ''} · Nhận lúc {formatDayClock(handoff.outbound_pickup_sec)}
            </dd>
          </>
        )}
        {handoff && stop.transfer_role === 'HANDOFF_IN' && (
          <>
            <dt>Chặng 1</dt>
            <dd>
              Nhận từ <strong>{driverNames.get(handoff.inbound_driver_id) ?? handoff.inbound_driver_id}</strong>
              {handoff.inbound_vehicle_plate ? ` (${handoff.inbound_vehicle_plate})` : ''} · Hạ kho {formatDayClock(handoff.received_sec)}
            </dd>
          </>
        )}
        {handoff && (
          <>
            <dt>Lưu kho</dt>
            <dd>Sẵn sàng {formatDayClock(handoff.ready_sec)} · Chờ {formatDuration(waitSec)}</dd>
          </>
        )}
        <dt>Số kiện</dt>
        <dd>{stop.package_count} kiện</dd>
        <dt>Chuyến</dt>
        <dd>{versionLabel} · {formatDayRange(shift.start_sec, shift.end_sec)}</dd>
      </dl>
    </div>
  );
}

function RestHoverContent({
  rest,
  shift,
  versionLabel,
}: {
  rest: DemoRestInterval;
  shift: ScheduleDemoShift;
  versionLabel: string;
}) {
  const isDaily = rest.kind === 'NIGHT_REST' || rest.kind === 'DAILY_REST';
  return (
    <div className="demo-tl-popover demo-tl-popover--single">
      <div className="demo-tl-popover__head">
        <span className={`demo-tl-stop-pill ${isDaily ? 'is-daily-rest' : 'is-continuous-rest'}`}>
          {rest.shortLabel}
        </span>
        <strong>{rest.title}</strong>
      </div>
      <dl className="demo-tl-popover__facts">
        <dt>Thời gian</dt>
        <dd>{formatStopWindow(rest.startSec, rest.endSec)}</dd>
        <dt>Thời lượng</dt>
        <dd>{formatSharedDuration(rest.durationSec)}</dd>
        <dt>Quy định</dt>
        <dd>{rest.notes}</dd>
        <dt>Chuyến</dt>
        <dd>{versionLabel} · {formatDayRange(shift.start_sec, shift.end_sec)}</dd>
      </dl>
    </div>
  );
}

function InterTripRestHoverContent({
  interval,
  minInterTripRestSec,
  versionLabel,
}: {
  interval: DemoInterTripRestInterval;
  minInterTripRestSec: number;
  versionLabel: string;
}) {
  return (
    <div className="demo-tl-popover demo-tl-popover--single">
      <div className="demo-tl-popover__head">
        <strong>Thời gian giữa hai chuyến</strong>
      </div>
      <dl className="demo-tl-popover__facts">
        <dt>Thời gian</dt>
        <dd>{formatStopWindow(interval.startSec, interval.endSec)}</dd>
        <dt>Tổng thời gian</dt>
        <dd>{formatSharedDuration(interval.durationSec)}</dd>
        {minInterTripRestSec > 0 && (
          <>
            <dt>Nghỉ tối thiểu</dt>
            <dd>{formatSharedDuration(minInterTripRestSec)}</dd>
          </>
        )}
        <dt>Chờ điều phối</dt>
        <dd>{formatSharedDuration(interval.durationSec - minInterTripRestSec)}</dd>
        <dt>Phiên bản</dt>
        <dd>{versionLabel}</dd>
      </dl>
    </div>
  );
}

function ShiftHoverContent({
  shift,
  orders,
  versionLabel,
  diffBadge,
}: {
  shift: ScheduleDemoShift;
  orders: Map<string, ScheduleDemoOrder>;
  versionLabel: string;
  diffBadge?: string;
}) {
  const stops = getShiftStops(shift, orders);
  const restSummary = summarizeShiftRest(shift);
  const pickups = stops.filter(stop => stop.stop_type === 'PICKUP' && !stop.transfer_role).length;
  const deliveries = stops.filter(stop => stop.stop_type === 'DELIVERY' && !stop.transfer_role).length;
  const handoffOuts = stops.filter(stop => stop.transfer_role === 'HANDOFF_OUT').length;
  const handoffIns = stops.filter(stop => stop.transfer_role === 'HANDOFF_IN').length;
  const restParts = [
    restSummary.nightRestCount > 0 ? `${restSummary.nightRestCount} nghỉ đêm` : '',
    restSummary.dailyRestCount > 0 ? `${restSummary.dailyRestCount} nghỉ ngày` : '',
    restSummary.continuousRestCount > 0 ? `${restSummary.continuousRestCount} nghỉ giữa chặng` : '',
  ].filter(Boolean);

  return (
    <div className="demo-tl-popover">
      <div className="demo-tl-popover__head">
        <strong>{versionLabel} · {formatDayRange(shift.start_sec, shift.end_sec)}</strong>
        {diffBadge && <Tag color="blue" style={{ margin: 0 }}>{diffBadge}</Tag>}
      </div>
      <div className="demo-tl-popover__meta">
        <span><ClockCircleOutlined /> {formatSpanText(shift.start_sec, shift.end_sec)}</span>
        <span>
          {pickups > 0 ? `${pickups} điểm lấy · ` : ''}{deliveries} điểm giao
          {shift.total_driving_sec ? ` · ${formatDuration(shift.total_driving_sec)} lái xe` : ''}
        </span>
        {restSummary.totalRestSec > 0 && (
          <span>
            Nghỉ quy định: <strong>{formatDuration(restSummary.totalRestSec)}</strong>
            {restParts.length > 0 ? ` (${restParts.join(' · ')})` : ''}
          </span>
        )}
        {restSummary.totalWaitSec >= 60 && (
          <span>Chờ khung giờ: {formatDuration(restSummary.totalWaitSec)}</span>
        )}
        {(handoffOuts > 0 || handoffIns > 0) && (
          <span className="demo-tl-popover__transfer">
            <NodeIndexOutlined /> Trung chuyển kho đầu mối:
            {handoffOuts > 0 ? ` ${handoffOuts} giao vào kho` : ''}
            {handoffOuts > 0 && handoffIns > 0 ? ' ·' : ''}
            {handoffIns > 0 ? ` ${handoffIns} nhận từ kho` : ''}
          </span>
        )}
        {shift.locked && (
          <span className="demo-tl-popover__lock">
            <LockOutlined /> Chuyến chuyển tiếp ({shift.onboard_count} kiện trên xe đầu ngày)
          </span>
        )}
      </div>
      <div className="demo-tl-popover__tip">
        Rê chuột vào ô Lấy/Giao/Nghỉ để xem chi tiết · Bấm vào thanh chuyến để mở bản đồ &amp; đối chiếu chi phí.
      </div>
    </div>
  );
}

function TimelineTrack({
  shifts,
  peerShifts,
  standaloneTrips,
  orders,
  axisStart,
  axisEnd,
  checkpointSec,
  minInterTripRestSec,
  variant,
  versionLabel,
  emphasizedOrderIds,
  orderQuery,
  onSelectShift,
  onHoverBar,
  onHoverStop,
  onHoverRest,
  onHoverInterTripRest,
  onLeaveHover,
}: {
  shifts: ScheduleDemoShift[];
  peerShifts?: ScheduleDemoShift[];
  standaloneTrips: ReadonlySet<ScheduleDemoShift>;
  orders: Map<string, ScheduleDemoOrder>;
  axisStart: number;
  axisEnd: number;
  checkpointSec: number | null;
  minInterTripRestSec: number;
  variant: 'single' | 'past' | 'before' | 'after';
  versionLabel: string;
  emphasizedOrderIds: Set<string>;
  orderQuery: string;
  onSelectShift: (shift: ScheduleDemoShift, variant: 'single' | 'past' | 'before' | 'after') => void;
  onHoverBar: (event: MouseEvent<HTMLButtonElement>, shift: ScheduleDemoShift, versionLabel: string, diffBadge?: string) => void;
  onHoverStop: (event: MouseEvent<HTMLSpanElement>, stop: NormalizedStop, shift: ScheduleDemoShift, versionLabel: string, statusBadge?: string) => void;
  onHoverRest: (event: MouseEvent<HTMLSpanElement>, rest: DemoRestInterval, shift: ScheduleDemoShift, versionLabel: string) => void;
  onHoverInterTripRest: (event: MouseEvent<HTMLSpanElement>, interval: DemoInterTripRestInterval, minInterTripRestSec: number, versionLabel: string) => void;
  onLeaveHover: () => void;
}) {
  const totalSpan = Math.max(1, axisEnd - axisStart);
  const peerSignatures = useMemo(
    () => new Set((peerShifts ?? []).filter(shift => shift.start_sec < axisEnd && shift.end_sec > axisStart)
      .map(shift => shiftSignature(shift, orders, axisStart, axisEnd))),
    [peerShifts, orders, axisStart, axisEnd],
  );
  const interTripRests = useMemo(
    () =>
      collectInterTripRestIntervals(shifts, minInterTripRestSec).filter(
        interval => interval.endSec > axisStart && interval.startSec < axisEnd,
      ),
    [shifts, minInterTripRestSec, axisStart, axisEnd],
  );
  const visibleShifts = shifts.filter(shift => shift.end_sec > axisStart && shift.start_sec < axisEnd);

  if (!visibleShifts.length && !interTripRests.length) {
    if (variant === 'past') {
      return <div className="demo-tl-track is-past is-empty" />;
    }
    return (
      <div className={`demo-tl-track is-${variant} is-empty`}>
        <span className="demo-tl-track__empty-text">Không có chuyến trong khung thời gian này</span>
      </div>
    );
  }

  return (
    <div className={`demo-tl-track is-${variant}`}>
      {interTripRests.flatMap(interval => {
        const boundary = interval.startSec + minInterTripRestSec;
        return [
          { interval, start: interval.startSec, end: boundary, waiting: false },
          { interval, start: boundary, end: interval.endSec, waiting: true },
        ];
      }).map(({ interval, start, end, waiting }) => {
        const clippedStart = Math.max(axisStart, start);
        const clippedEnd = Math.min(axisEnd, end);
        const gapLeft = ((clippedStart - axisStart) / totalSpan) * 100;
        const gapWidth = Math.min(100 - gapLeft, ((clippedEnd - clippedStart) / totalSpan) * 100);
        if (gapWidth <= 0) return null;
        return (
          <span
            key={`${interval.id}-${waiting ? 'wait' : 'rest'}`}
            className={`demo-tl-intertrip-rest${waiting ? ' is-dispatch-wait' : ''}`}
            style={{ left: `${gapLeft}%`, width: `${gapWidth}%` }}
            aria-label={`${waiting ? 'Chờ điều phối' : 'Nghỉ tối thiểu'} ${formatSharedDuration(end - start)}`}
            onMouseEnter={event => {
              event.stopPropagation();
              onHoverInterTripRest(event, interval, minInterTripRestSec, versionLabel);
            }}
            onMouseLeave={onLeaveHover}
          >
            {gapWidth >= 5 ? `${waiting ? 'Chờ' : 'Nghỉ'} ${formatDuration(end - start)}` : ''}
          </span>
        );
      })}
      {visibleShifts.map(shift => {
        const clippedStart = Math.max(axisStart, shift.start_sec);
        const clippedEnd = Math.min(axisEnd, shift.end_sec);
        const leftPct = ((clippedStart - axisStart) / totalSpan) * 100;
        const widthPct = Math.min(100 - leftPct, Math.max(1.2, ((clippedEnd - clippedStart) / totalSpan) * 100));
        const clippedLeft = shift.start_sec < axisStart;
        const clippedRight = shift.end_sec > axisEnd;

        const stops = getShiftStops(shift, orders);
        const standalone = standaloneTrips.has(shift);
        const tripLabel = standalone ? 'Chuyến mới' : versionLabel;
        const sig = shiftSignature(shift, orders, axisStart, axisEnd);
        const hasPeer = peerShifts !== undefined;
        const matchesPeer = hasPeer && peerSignatures.has(sig);
        const hasChangedStop = stops.some(stop => emphasizedOrderIds.has(stop.order_id));
        const isCompletedBeforeCheckpoint = checkpointSec !== null && shift.end_sec <= checkpointSec;
        const isCarryover = checkpointSec !== null && shift.start_sec < checkpointSec && shift.end_sec > checkpointSec;
        // Identify committed next stop A1 for an active multi-day shift crossing checkpoint
        const committedA1 = isCarryover && checkpointSec !== null
          ? stops.find(stop => stop.finished_sec > checkpointSec)
          : undefined;

        let barState: 'default' | 'locked' | 'changed' | 'removed' | 'carryover' = 'default';
        let diffBadge: string | undefined;
        if (standalone) {
          barState = 'changed';
          diffBadge = 'Chuyến mới';
        } else if (variant === 'past') {
          barState = isCarryover ? 'carryover' : 'locked';
          diffBadge = isCarryover ? 'Đã chốt phần trước mốc · đang chuyển tiếp' : 'Đã chốt';
        } else if (hasPeer) {
          if (matchesPeer) {
            if (isCompletedBeforeCheckpoint) {
              barState = 'locked';
              diffBadge = 'Đã chốt';
            } else if (isCarryover) {
              barState = 'carryover';
              diffBadge = 'Chuyển tiếp · giữ nguyên';
            } else {
              barState = 'default';
              diffBadge = 'Giữ nguyên';
            }
          } else if (variant === 'after') {
            barState = 'changed';
            diffBadge = isCarryover
              ? 'Giữ điểm A1 · tối ưu phần sau'
              : hasChangedStop
                ? 'Cập nhật / Thêm đơn'
                : 'Chuyến điều chỉnh';
          } else {
            barState = 'removed';
            diffBadge = 'Đã điều chỉnh ở bản sau';
          }
        } else if (isCompletedBeforeCheckpoint) {
          barState = 'locked';
        } else if (isCarryover || shift.locked) {
          barState = 'carryover';
        }

        const visibleStops = stops.filter(stop => stop.finished_sec >= clippedStart && stop.at_sec < clippedEnd);
        const pickups = visibleStops.filter(stop => stop.stop_type === 'PICKUP' && !stop.transfer_role).length;
        const deliveries = visibleStops.filter(stop => stop.stop_type === 'DELIVERY' && !stop.transfer_role).length;
        const handoffOuts = visibleStops.filter(stop => stop.transfer_role === 'HANDOFF_OUT').length;
        const handoffIns = visibleStops.filter(stop => stop.transfer_role === 'HANDOFF_IN').length;
        const stopSummaryParts = [
          pickups > 0 ? `${pickups} lấy` : '',
          deliveries > 0 ? `${deliveries} giao` : '',
          handoffOuts > 0 ? `${handoffOuts} giao kho TC` : '',
          handoffIns > 0 ? `${handoffIns} nhận kho TC` : '',
        ].filter(Boolean);
        const stopSummaryText = stopSummaryParts.length > 0 ? stopSummaryParts.join(', ') : `${deliveries} giao`;
        const barDuration = Math.max(1, clippedEnd - clippedStart);
        const { breaks, waits } = summarizeShiftRest(shift);
        const visibleRestBreaks = breaks.filter(
          br => br.endSec > clippedStart && br.startSec < clippedEnd,
        );
        const visibleWaits = waits.filter(
          wait => wait.durationSec >= 60 && wait.endSec > clippedStart && wait.startSec < clippedEnd,
        );

        return (
          <button
            key={`${variant}-${shift.id}`}
            type="button"
            className={[
              'demo-tl-bar',
              `is-${barState}`,
              handoffOuts > 0 || handoffIns > 0 ? 'has-transfer' : '',
              clippedLeft ? 'is-clipped-left' : '',
              clippedRight ? 'is-clipped-right' : '',
            ].filter(Boolean).join(' ')}
            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
            onClick={() => onSelectShift(shift, variant)}
            onMouseEnter={event => onHoverBar(event, shift, tripLabel, diffBadge)}
            onMouseLeave={onLeaveHover}
            aria-label={`${tripLabel} · ${formatSpanText(shift.start_sec, shift.end_sec)} · ${stopSummaryText}`}
          >
            <span className="demo-tl-bar__markers">
              {visibleWaits.map(wait => {
                const waitStart = Math.max(clippedStart, wait.startSec);
                const waitEnd = Math.min(clippedEnd, wait.endSec);
                return (
                  <span
                    key={wait.id}
                    className="demo-tl-wait-marker"
                    style={{
                      left: `${((waitStart - clippedStart) / barDuration) * 100}%`,
                      width: `${((waitEnd - waitStart) / barDuration) * 100}%`,
                    }}
                    title={`${wait.title} · ${formatStopWindow(wait.startSec, wait.endSec)}`}
                  />
                );
              })}
              {visibleRestBreaks.map(rest => {
                const rStart = Math.max(clippedStart, rest.startSec);
                const rEnd = Math.min(clippedEnd, rest.endSec);
                const rLeft = ((rStart - clippedStart) / barDuration) * 100;
                const rWidth = Math.max(1.2, ((rEnd - rStart) / barDuration) * 100);
                const isDaily = rest.kind === 'NIGHT_REST' || rest.kind === 'DAILY_REST';
                return (
                  <span
                    key={rest.id}
                    className={`demo-tl-rest-marker ${isDaily ? 'is-daily-rest' : 'is-continuous-rest'}`}
                    style={{ left: `${rLeft}%`, width: `${Math.min(100 - rLeft, rWidth)}%` }}
                    onMouseEnter={event => {
                      event.stopPropagation();
                      onHoverRest(event, rest, shift, tripLabel);
                    }}
                    onMouseMove={event => {
                      event.stopPropagation();
                    }}
                    onMouseLeave={event => {
                      event.stopPropagation();
                      const barButton = event.currentTarget.closest('button');
                      if (barButton && barButton.matches(':hover')) {
                        onHoverBar(
                          { ...event, currentTarget: barButton } as unknown as MouseEvent<HTMLButtonElement>,
                          shift,
                          tripLabel,
                          diffBadge,
                        );
                      } else {
                        onLeaveHover();
                      }
                    }}
                  />
                );
              })}
              {visibleStops.map((stop, idx) => {
                const stopStart = Math.max(clippedStart, stop.at_sec);
                const stopEnd = Math.min(clippedEnd, Math.max(stop.finished_sec, stop.at_sec + 900));
                const mLeft = ((stopStart - clippedStart) / barDuration) * 100;
                const mWidth = Math.max(1.4, ((stopEnd - stopStart) / barDuration) * 100);
                const isEmphasized = variant !== 'past' && emphasizedOrderIds.has(stop.order_id);
                const matchesSearch = matchesOrderSearch(stop, orderQuery);
                const isA1 = committedA1 !== undefined &&
                  stop.order_id === committedA1.order_id &&
                  stop.stop_type === committedA1.stop_type &&
                  stop.at_sec === committedA1.at_sec;
                const order = orders.get(stop.order_id);
                const stopBadge = variant === 'past'
                  ? 'Đã chốt'
                  : isA1
                    ? 'Điểm A1 giữ nguyên'
                    : isEmphasized
                      ? (order?.is_new ? 'Đơn mới' : 'Đổi lịch')
                      : undefined;

                return (
                  <span
                    key={`${stop.order_id}-${stop.stop_type}-${idx}`}
                    className={[
                      'demo-tl-stop-marker',
                      stopMarkerToneClass(stop),
                      stop.splitPart ? 'is-split' : '',
                      isEmphasized ? 'is-emphasized' : '',
                      isA1 ? 'is-a1' : '',
                      matchesSearch ? 'is-order-match' : '',
                    ].filter(Boolean).join(' ')}
                    role={matchesSearch ? 'img' : undefined}
                    aria-label={matchesSearch ? `${stop.orderCode} · ${stopActionLabel(stop)}` : undefined}
                    style={{ left: `${mLeft}%`, width: `${Math.min(100 - mLeft, mWidth)}%` }}
                    onMouseEnter={event => {
                      event.stopPropagation();
                      onHoverStop(event, stop, shift, tripLabel, stopBadge);
                    }}
                    onMouseMove={event => {
                      event.stopPropagation();
                    }}
                    onMouseLeave={event => {
                      event.stopPropagation();
                      const barButton = event.currentTarget.closest('button');
                      if (barButton && barButton.matches(':hover')) {
                        onHoverBar(
                          { ...event, currentTarget: barButton } as unknown as MouseEvent<HTMLButtonElement>,
                          shift,
                          tripLabel,
                          diffBadge,
                        );
                      } else {
                        onLeaveHover();
                      }
                    }}
                  />
                );
              })}
            </span>
            <span className="demo-tl-bar__label">
              {clippedLeft && '← '}
              {(barState === 'locked' || barState === 'carryover') && <LockOutlined />}
              {clippedRight && ' →'}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function DriverItineraryColumn({
  title,
  badgeTone,
  shifts,
  orders,
  emphasizedOrderIds,
  orderQuery,
  checkpointSec,
  handoffByOrder,
  driverNames,
  minInterTripRestSec,
  minDay,
  maxDayLimit,
}: {
  title: string;
  badgeTone: 'primary' | 'past' | 'before' | 'after';
  shifts: ScheduleDemoShift[];
  orders: Map<string, ScheduleDemoOrder>;
  emphasizedOrderIds: Set<string>;
  orderQuery: string;
  checkpointSec: number | null;
  handoffByOrder: ReadonlyMap<string, ScheduleDemoHandoff>;
  driverNames: ReadonlyMap<string, string>;
  minInterTripRestSec: number;
  minDay?: number;
  maxDayLimit?: number;
}) {
  const filteredShifts = [...shifts]
    .sort((a, b) => a.start_sec - b.start_sec || a.end_sec - b.end_sec)
    .map(shift => {
      const stops = getShiftStops(shift, orders);
      const breakdown = buildDayBreakdown(shift, stops).filter(row => {
        if (minDay !== undefined && row.day < minDay) return false;
        if (maxDayLimit !== undefined && row.day > maxDayLimit) return false;
        return true;
      });
      return { shift, breakdown, restSummary: summarizeShiftRest(shift) };
    })
    .filter(item => item.breakdown.length > 0);

  return (
    <div className={`demo-tl-detail-col is-${badgeTone}`}>
      <div className="demo-tl-detail-col__head">
        <strong>{title}</strong>
        <span>{filteredShifts.length} chuyến</span>
      </div>
      {filteredShifts.length === 0 ? (
        <div className="demo-tl-detail-empty">Không có lịch trong giai đoạn này.</div>
      ) : (
        <div className="demo-tl-detail-shifts">
          {filteredShifts.map(({ shift, breakdown, restSummary }, shiftIdx) => {
            const isLockedCarryover = checkpointSec !== null && shift.start_sec < checkpointSec && shift.end_sec > checkpointSec;
            const isPast = checkpointSec !== null && shift.end_sec <= checkpointSec;
            const prevShift = shiftIdx > 0 ? filteredShifts[shiftIdx - 1].shift : null;
            const interTripGapSec = prevShift ? shift.start_sec - prevShift.end_sec : 0;
            const showInterTripBanner = Boolean(
              prevShift && minInterTripRestSec > 0 && interTripGapSec >= minInterTripRestSec,
            );
            return (
              <div key={shift.id}>
                {showInterTripBanner && prevShift && (
                  <div className="demo-tl-intertrip-banner" style={{ marginBottom: 10 }}>
                    <span>
                      <strong>Giữa hai chuyến</strong>{' '}
                      {formatStopWindow(prevShift.end_sec, shift.start_sec)}
                    </span>
                    <Tag color="geekblue" style={{ margin: 0 }}>
                      Nghỉ tối thiểu {formatSharedDuration(minInterTripRestSec)}
                    </Tag>
                    {interTripGapSec > minInterTripRestSec && (
                      <Tag color="gold">Chờ điều phối {formatSharedDuration(interTripGapSec - minInterTripRestSec)}</Tag>
                    )}
                  </div>
                )}
                <div className="demo-tl-detail-shift">
                  <div className="demo-tl-detail-shift__head">
                    <div>
                      <strong>{formatDayRange(shift.start_sec, shift.end_sec)}</strong>
                      <span className="demo-tl-detail-shift__span">
                        <ClockCircleOutlined /> {formatSpanText(shift.start_sec, shift.end_sec)}
                      </span>
                    </div>
                    <div className="demo-tl-detail-shift__tags">
                      {shift.total_driving_sec ? <Tag style={{ margin: 0 }}>{formatDuration(shift.total_driving_sec)} lái xe</Tag> : null}
                      {restSummary.totalRestSec > 0 && (
                        <Tag color="purple" style={{ margin: 0 }}>
                          {formatDuration(restSummary.totalRestSec)} nghỉ
                        </Tag>
                      )}
                      {isPast && <Tag color="default" icon={<CheckCircleOutlined />} style={{ margin: 0 }}>Đã chốt</Tag>}
                      {(isLockedCarryover || shift.locked) && (
                        <Tag color="gold" icon={<LockOutlined />} style={{ margin: 0 }}>
                          Chuyển tiếp{shift.onboard_count > 0 ? ` · ${shift.onboard_count} kiện trên xe` : ''}
                        </Tag>
                      )}
                    </div>
                  </div>
                  <div className="demo-tl-detail-days">
                    {breakdown.map(row => {
                      const dayClosed = checkpointSec !== null && row.day * DAY <= checkpointSec;
                      return (
                        <div key={row.day} className={`demo-tl-detail-day ${dayClosed ? 'is-closed-day' : ''}`}>
                          <div className="demo-tl-detail-day__label">
                            <span>Ngày {row.day}</span>
                            {dayClosed && <small>Đã chốt</small>}
                          </div>
                          <div className="demo-tl-detail-day__body">
                            {row.entries.length > 0 && (
                              <ul>
                                {row.entries.map((entry, idx) => {
                                  if (entry.kind === 'REST') {
                                    const isDaily = entry.rest.kind === 'NIGHT_REST' || entry.rest.kind === 'DAILY_REST';
                                    const spanNote = entry.isContinuationStart
                                      ? `Tiếp tục qua 00:00 sang Ngày ${endDayNumber(entry.rest.startSec, entry.rest.endSec)} · tổng ${formatSharedDuration(entry.rest.durationSec)}`
                                      : entry.isContinuationEnd
                                        ? `Hoàn tất nghỉ từ Ngày ${dayNumber(entry.rest.startSec)} · tổng ${formatSharedDuration(entry.rest.durationSec)}`
                                        : entry.rest.notes;
                                    return (
                                      <li
                                        key={`${entry.rest.id}-${idx}`}
                                        className={isDaily ? 'is-daily-rest' : 'is-continuous-rest'}
                                      >
                                        <span className={`demo-tl-stop-pill ${isDaily ? 'is-daily-rest' : 'is-continuous-rest'}`}>
                                          {entry.rest.shortLabel}
                                        </span>
                                        <time>{clockTime(entry.startSec)}–{clockTime(entry.endSec)}</time>
                                        <div className="demo-tl-detail-stop__info">
                                          <strong>{entry.rest.title}</strong>
                                          <span className="demo-tl-detail-stop__loc">{spanNote}</span>
                                          <small>
                                            Nghỉ {formatSharedDuration(entry.endSec - entry.startSec)}
                                            {entry.isContinuationStart || entry.isContinuationEnd
                                              ? ` trong ngày ${row.day}`
                                              : ''}
                                          </small>
                                        </div>
                                      </li>
                                    );
                                  }
                                  if (entry.kind === 'WAIT') {
                                    return (
                                      <li key={`${entry.wait.id}-${idx}`} className="is-wait-item">
                                        <span className="demo-tl-stop-pill is-wait-item">Chờ</span>
                                        <time>{clockTime(entry.startSec)}–{clockTime(entry.endSec)}</time>
                                        <div className="demo-tl-detail-stop__info">
                                          <strong>{entry.wait.title}</strong>
                                          <span className="demo-tl-detail-stop__loc">
                                            Chờ đúng khung giờ nhận/giao quy định ({formatSharedDuration(entry.endSec - entry.startSec)})
                                          </span>
                                        </div>
                                      </li>
                                    );
                                  }
                                  const { stop } = entry;
                                  const order = orders.get(stop.order_id);
                                  const isChanged = !dayClosed && emphasizedOrderIds.has(stop.order_id);
                                  const handoffLine = formatTransferSummaryLine(
                                    stop,
                                    handoffByOrder.get(stop.order_id),
                                    order,
                                    driverNames,
                                  );
                                  return (
                                    <li
                                      key={`${stop.order_id}-${stop.stop_type}-${idx}`}
                                      className={[
                                        isChanged ? 'is-changed' : '',
                                        stop.transfer_role ? 'is-transfer-stop' : '',
                                        matchesOrderSearch(stop, orderQuery) ? 'is-order-match' : '',
                                      ].filter(Boolean).join(' ') || undefined}
                                    >
                                      <span className={`demo-tl-stop-pill ${stopMarkerToneClass(stop)}`}>
                                        {stopActionLabel(stop)}
                                      </span>
                                      <time>{clockTime(stop.at_sec)}–{clockTime(stop.finished_sec)}</time>
                                      <div className="demo-tl-detail-stop__info">
                                        <strong>{stop.orderCode}</strong>
                                        <span className="demo-tl-detail-stop__loc">
                                          <EnvironmentOutlined /> {stop.location_name}
                                        </span>
                                        {handoffLine && (
                                          <span className="demo-tl-detail-stop__handoff">
                                            <NodeIndexOutlined /> {handoffLine}
                                          </span>
                                        )}
                                        <small>{stop.package_count} kiện</small>
                                      </div>
                                      {isChanged && (
                                        <span className={`demo-tl-diff-chip ${order?.is_new ? 'is-new' : 'is-edited'}`}>
                                          {order?.is_new ? 'Mới' : 'Đổi'}
                                        </span>
                                      )}
                                    </li>
                                  );
                                })}
                              </ul>
                            )}
                            {row.transitNote && (
                              <div className="demo-tl-detail-transit">{row.transitNote}</div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function DriverScheduleDemoTimeline({
  drivers,
  orders,
  primaryPlan,
  primaryDay,
  primaryLabel,
  comparePlan,
  compareDay,
  compareLabel,
  isPreview = false,
  focusDay,
  closedThrough,
  emphasizedOrderIds,
  focusedOrderId = null,
  focusedOrderCode = null,
  onClearFocus,
  filterRequest = null,
}: DriverScheduleDemoTimelineProps) {
  const compareMode = Boolean(comparePlan && compareDay);
  const [scope, setScope] = useState<TimelineScope>('ALL_DAYS');
  const [filterMode, setFilterMode] = useState<DriverFilterMode>('ALL');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(PAGE_STEP);

  const driverNames = useMemo(
    () => new Map(drivers.map(driver => [driver.id, driver.name])),
    [drivers],
  );
  const activeHandoffs = useMemo(
    () => (comparePlan?.handoffs && comparePlan.handoffs.length > 0 ? comparePlan.handoffs : primaryPlan.handoffs) ?? [],
    [primaryPlan.handoffs, comparePlan?.handoffs],
  );
  const primaryHandoffByOrder = useMemo(
    () => new Map((primaryPlan.handoffs ?? []).map(h => [h.order_id, h])),
    [primaryPlan.handoffs],
  );
  const activeHandoffByOrder = useMemo(
    () => new Map(activeHandoffs.map(h => [h.order_id, h])),
    [activeHandoffs],
  );
  const focusedTransferHandoff = focusedOrderId ? activeHandoffByOrder.get(focusedOrderId) : undefined;

  useEffect(() => {
    if (!filterRequest) return;
    setFilterMode(filterRequest.mode);
    setLimit(PAGE_STEP);
  }, [filterRequest]);

  const prevFocusedCodeRef = useRef<string | null>(null);
  useEffect(() => {
    if (focusedOrderCode !== null) {
      setSearch(focusedOrderCode);
      setFilterMode('ALL');
      setScope('ALL_DAYS');
    } else if (prevFocusedCodeRef.current !== null) {
      setSearch('');
    }
    prevFocusedCodeRef.current = focusedOrderCode;
  }, [focusedOrderCode]);
  const [expandedDriverIds, setExpandedDriverIds] = useState<Set<string>>(() => new Set());
  const [hoverPreview, setHoverPreview] = useState<HoverPreviewState | null>(null);
  const [compareModal, setCompareModal] = useState<{
    driverName: string;
    beforeShift?: ScheduleDemoShift;
    afterShift?: ScheduleDemoShift;
  } | null>(null);
  const fallbackCoords = useMemo(
    () => buildFallbackCoords([primaryPlan, comparePlan]),
    [primaryPlan, comparePlan],
  );

  const containerRef = useRef<HTMLDivElement>(null);
  const [roadCache] = useState<ShiftRoadCache>(() => new Map());

  const findPeerShift = (shift: ScheduleDemoShift, peers: ScheduleDemoShift[]): ScheduleDemoShift | undefined => {
    const exact = peers.find(candidate => candidate.id === shift.id);
    if (exact) return exact;
    const shiftOrderIds = new Set(getShiftStops(shift, orders).map(stop => stop.order_id));
    const overlapping = peers.filter(candidate => candidate.start_sec < shift.end_sec && candidate.end_sec > shift.start_sec);
    const sharedOrder = overlapping.find(candidate =>
      getShiftStops(candidate, orders).some(stop => shiftOrderIds.has(stop.order_id)),
    );
    return sharedOrder ?? overlapping[0];
  };

  const openShiftComparison = (
    driver: { name: string; primary: ScheduleDemoShift[]; secondary: ScheduleDemoShift[] },
    clickedShift: ScheduleDemoShift,
    variant: 'single' | 'past' | 'before' | 'after',
  ) => {
    setHoverPreview(null);
    if (!compareMode) {
      setCompareModal({ driverName: driver.name, afterShift: clickedShift });
      return;
    }
    if (variant === 'before') {
      setCompareModal({
        driverName: driver.name,
        beforeShift: clickedShift,
        afterShift: findPeerShift(clickedShift, driver.secondary.filter(s => !standaloneTrips.has(s))),
      });
    } else if (variant === 'after') {
      setCompareModal({
        driverName: driver.name,
        beforeShift: standaloneTrips.has(clickedShift) ? undefined : findPeerShift(clickedShift, driver.primary),
        afterShift: clickedShift,
      });
    } else if (standaloneTrips.has(clickedShift)) {
      setCompareModal({
        driverName: driver.name,
        beforeShift: undefined,
        afterShift: clickedShift,
      });
    } else {
      const fromPrimary = driver.primary.find(s => s.id === clickedShift.id) ?? findPeerShift(clickedShift, driver.primary);
      const fromSecondary = driver.secondary.find(s => s.id === clickedShift.id) ?? findPeerShift(clickedShift, driver.secondary.filter(s => !standaloneTrips.has(s)));
      setCompareModal({
        driverName: driver.name,
        beforeShift: fromPrimary,
        afterShift: fromSecondary ?? clickedShift,
      });
    }
  };

  const handleHoverBar = (
    event: MouseEvent<HTMLButtonElement>,
    shift: ScheduleDemoShift,
    versionLabel: string,
    diffBadge?: string,
  ) => {
    if (!containerRef.current) return;
    const barRect = event.currentTarget.getBoundingClientRect();
    const boxRect = containerRef.current.getBoundingClientRect();
    setHoverPreview({
      kind: 'shift',
      shift,
      versionLabel,
      diffBadge,
      left: event.clientX - boxRect.left,
      top: barRect.top - boxRect.top,
      height: barRect.height,
    });
  };

  const handleHoverStop = (
    event: MouseEvent<HTMLSpanElement>,
    stop: NormalizedStop,
    shift: ScheduleDemoShift,
    versionLabel: string,
    statusBadge?: string,
  ) => {
    if (!containerRef.current) return;
    const stopRect = event.currentTarget.getBoundingClientRect();
    const boxRect = containerRef.current.getBoundingClientRect();
    setHoverPreview({
      kind: 'stop',
      stop,
      shift,
      versionLabel,
      statusBadge,
      left: (stopRect.left + stopRect.right) / 2 - boxRect.left,
      top: stopRect.top - boxRect.top,
      height: stopRect.height,
    });
  };

  const handleHoverRest = (
    event: MouseEvent<HTMLSpanElement>,
    rest: DemoRestInterval,
    shift: ScheduleDemoShift,
    versionLabel: string,
  ) => {
    if (!containerRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const boxRect = containerRef.current.getBoundingClientRect();
    setHoverPreview({
      kind: 'rest',
      rest,
      shift,
      versionLabel,
      left: (rect.left + rect.right) / 2 - boxRect.left,
      top: rect.top - boxRect.top,
      height: rect.height,
    });
  };

  const handleHoverInterTripRest = (
    event: MouseEvent<HTMLSpanElement>,
    interval: DemoInterTripRestInterval,
    minInterTripRestSec: number,
    versionLabel: string,
  ) => {
    if (!containerRef.current) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const boxRect = containerRef.current.getBoundingClientRect();
    setHoverPreview({
      kind: 'intertrip',
      interval,
      minInterTripRestSec,
      versionLabel,
      left: (rect.left + rect.right) / 2 - boxRect.left,
      top: rect.top - boxRect.top,
      height: rect.height,
    });
  };

  const clearHover = () => setHoverPreview(null);

  const activeMinInterTripRestSec =
    (compareMode ? comparePlan?.min_inter_trip_rest_sec : undefined) ??
    primaryPlan.min_inter_trip_rest_sec ??
    0;

  const shiftsByDriverPrimary = useMemo(() => {
    const map = new Map<string, ScheduleDemoShift[]>();
    for (const shift of primaryPlan.shifts) {
      const list = map.get(shift.driver_id) ?? [];
      list.push(shift);
      map.set(shift.driver_id, list);
    }
    return map;
  }, [primaryPlan]);

  const shiftsByDriverCompare = useMemo(() => {
    const map = new Map<string, ScheduleDemoShift[]>();
    for (const shift of comparePlan?.shifts ?? []) {
      const list = map.get(shift.driver_id) ?? [];
      list.push(shift);
      map.set(shift.driver_id, list);
    }
    return map;
  }, [comparePlan]);

  const maxDay = useMemo(() => {
    let latest = Math.max(focusDay, primaryDay, compareDay ?? 1);
    for (const shift of [...primaryPlan.shifts, ...(comparePlan?.shifts ?? [])]) {
      latest = Math.max(latest, dayNumber(Math.max(shift.start_sec, shift.end_sec - 1)));
    }
    return Math.max(1, latest);
  }, [primaryPlan, comparePlan, focusDay, primaryDay, compareDay]);

  const axisStart = scope === 'ALL_DAYS' ? 0 : (focusDay - 1) * DAY;
  const axisEnd = scope === 'ALL_DAYS' ? maxDay * DAY : focusDay * DAY;
  const totalSpan = Math.max(1, axisEnd - axisStart);

  const pastCheckpointSec = useMemo(() => {
    if (compareMode && primaryDay >= 1) return primaryDay * DAY;
    if (closedThrough > 0) return closedThrough * DAY;
    return null;
  }, [compareMode, primaryDay, closedThrough]);

  const checkpointSec = useMemo(() => {
    if (compareMode && compareDay && compareDay > 1) return (compareDay - 1) * DAY;
    if (closedThrough > 0) return closedThrough * DAY;
    return null;
  }, [compareMode, compareDay, closedThrough]);

  const checkpointPct =
    checkpointSec !== null && checkpointSec > axisStart && checkpointSec < axisEnd
      ? ((checkpointSec - axisStart) / totalSpan) * 100
      : null;

  const dayColumns = useMemo(() => {
    if (scope === 'FOCUS_DAY') return [focusDay];
    return Array.from({ length: maxDay }, (_, idx) => idx + 1);
  }, [scope, focusDay, maxDay]);

  const hourTicks = useMemo(() => {
    const stepHours = scope === 'FOCUS_DAY' ? 4 : 8;
    const ticks: { sec: number; isMidnight: boolean; label: string }[] = [];
    for (let sec = axisStart; sec < axisEnd; sec += stepHours * HOUR) {
      const isMidnight = sec % DAY === 0;
      ticks.push({ sec, isMidnight, label: clockTime(sec) });
    }
    return ticks;
  }, [axisStart, axisEnd, scope]);

  const standaloneTrips = useMemo(() => {
    const previousTripIds = new Set(primaryPlan.shifts.map(shift => shift.id));
    const previousOrderIds = new Set(primaryPlan.shifts.flatMap(shift => getShiftStops(shift, orders).map(stop => stop.order_id)));
    return new Set((comparePlan?.shifts ?? []).filter(shift => {
      const stops = getShiftStops(shift, orders);
      // A separate trip is an addition only when it serves orders outside the previous plan.
      return !previousTripIds.has(shift.id) && stops.length > 0 && stops.every(stop => !previousOrderIds.has(stop.order_id));
    }));
  }, [primaryPlan, comparePlan, orders]);

  const enrichedDrivers = useMemo(() => {
    return drivers.map(driver => {
      const primary = shiftsByDriverPrimary.get(driver.id) ?? [];
      const secondary = shiftsByDriverCompare.get(driver.id) ?? [];
      const multiDay = isDriverMultiDay(primary) || isDriverMultiDay(secondary);
      const ranges = compareMode ? comparisonRanges(primary, secondary, orders, standaloneTrips, maxDay, pastCheckpointSec) : [];
      const changed = ranges.some(range => range.kind === 'changed');
      const hasStandaloneTrip = secondary.some(shift => standaloneTrips.has(shift));
      const activeShifts = compareMode ? secondary : primary;
      const summary = buildDriverSummary(activeShifts, orders);
      const orderCodes = new Set<string>();
      const orderIds = new Set<string>();
      const splitLabels = new Set<string>();
      const handoffOutOrders = new Set<string>();
      const handoffInOrders = new Set<string>();
      const transferHubSet = new Set<string>();
      for (const shift of activeShifts) {
        for (const stop of getShiftStops(shift, orders)) {
          if (stop.splitPart && stop.stop_type === 'DELIVERY') {
            splitLabels.add(`${stop.orderCode} · ${stop.splitPart.index}/${stop.splitPart.total}`);
          }
          if (stop.transfer_role === 'HANDOFF_OUT') {
            handoffOutOrders.add(stop.order_id);
            transferHubSet.add(shortLocation(stop.location_name));
          } else if (stop.transfer_role === 'HANDOFF_IN') {
            handoffInOrders.add(stop.order_id);
            transferHubSet.add(shortLocation(stop.location_name));
          }
        }
      }
      for (const shift of [...primary, ...secondary]) {
        for (const stop of getShiftStops(shift, orders)) {
          orderCodes.add(stop.orderCode.toLocaleLowerCase('vi'));
          orderIds.add(stop.order_id);
        }
      }
      const transferOutCount = handoffOutOrders.size;
      const transferInCount = handoffInOrders.size;
      return {
        ...driver,
        primary,
        secondary,
        multiDay,
        changed,
        hasStandaloneTrip,
        transferOutCount,
        transferInCount,
        hasTransfer: transferOutCount > 0 || transferInCount > 0,
        transferHubs: [...transferHubSet],
        ranges,
        summary,
        splitLabels: [...splitLabels],
        orderCodes,
        orderIds,
      };
    });
  }, [drivers, shiftsByDriverPrimary, shiftsByDriverCompare, compareMode, standaloneTrips, orders, maxDay, pastCheckpointSec]);

  useEffect(() => {
    if (!focusedOrderId || !activeHandoffByOrder.has(focusedOrderId)) return;
    const handoff = activeHandoffByOrder.get(focusedOrderId);
    if (!handoff) return;
    setExpandedDriverIds(prev => {
      const next = new Set(prev);
      next.add(handoff.inbound_driver_id);
      next.add(handoff.outbound_driver_id);
      return next;
    });
  }, [focusedOrderId, activeHandoffByOrder]);

  const counts = useMemo(() => ({
    all: enrichedDrivers.length,
    split: enrichedDrivers.filter(d => d.splitLabels.length).length,
    transfer: enrichedDrivers.filter(d => d.hasTransfer).length,
    multiDay: enrichedDrivers.filter(d => d.multiDay).length,
    changed: enrichedDrivers.filter(d => d.changed).length,
  }), [enrichedDrivers]);

  const effectiveFilter: DriverFilterMode = !compareMode && filterMode === 'CHANGED' ? 'ALL' : filterMode;

  const focusedNormalizedCode = focusedOrderCode?.trim().toLocaleLowerCase('vi') ?? null;
  const orderQuery = search.trim().toLocaleLowerCase('vi');
  const isStrictFocusedOrder = Boolean(
    focusedOrderId && focusedNormalizedCode && orderQuery === focusedNormalizedCode,
  );

  const filteredDrivers = useMemo(() => {
    const q = orderQuery;
    return enrichedDrivers
      .filter(driver => {
        if (effectiveFilter === 'SPLIT' && !driver.splitLabels.length) return false;
        if (effectiveFilter === 'TRANSFER' && !driver.hasTransfer) return false;
        if (effectiveFilter === 'MULTI_DAY' && !driver.multiDay) return false;
        if (effectiveFilter === 'CHANGED' && !driver.changed) return false;
        if (isStrictFocusedOrder && focusedOrderId) {
          return driver.orderIds.has(focusedOrderId);
        }
        if (!q) return true;
        if (driver.name.toLocaleLowerCase('vi').includes(q)) return true;
        for (const code of driver.orderCodes) {
          if (code.includes(q)) return true;
        }
        return false;
      })
      .sort((a, b) => {
        if (compareMode && a.changed !== b.changed) return Number(b.changed) - Number(a.changed);
        if (effectiveFilter !== 'TRANSFER' && a.hasTransfer !== b.hasTransfer) return Number(b.hasTransfer) - Number(a.hasTransfer);
        if (a.multiDay !== b.multiDay) return Number(b.multiDay) - Number(a.multiDay);
        if ((a.primary.length + a.secondary.length > 0) !== (b.primary.length + b.secondary.length > 0)) {
          return Number(b.primary.length + b.secondary.length > 0) - Number(a.primary.length + a.secondary.length > 0);
        }
        return a.name.localeCompare(b.name, 'vi');
      });
  }, [enrichedDrivers, effectiveFilter, orderQuery, compareMode, isStrictFocusedOrder, focusedOrderId]);
  const hasOrderMatches = orderQuery.length > 0
    && filteredDrivers.some(driver => [...driver.orderCodes].some(code => code.includes(orderQuery)));

  const toggleExpand = (driverId: string) => {
    setExpandedDriverIds(prev => {
      const next = new Set(prev);
      if (next.has(driverId)) next.delete(driverId);
      else next.add(driverId);
      return next;
    });
  };

  const timelineMinWidth = scope === 'ALL_DAYS' ? Math.max(660, maxDay * 215) : 640;

  return (
    <div className="demo-tl" ref={containerRef}>
      <div className="demo-tl-toolbar">
        <div className="demo-tl-toolbar__left">
          <Input
            allowClear
            value={search}
            placeholder="Tìm tài xế hoặc mã đơn…"
            aria-label="Tìm tài xế"
            onChange={event => {
              const nextVal = event.target.value;
              setSearch(nextVal);
              setLimit(PAGE_STEP);
              if (!nextVal && focusedOrderCode) {
                onClearFocus?.();
              }
            }}
            style={{ width: 220 }}
          />
          <div className="demo-tl-filter-pills" role="group" aria-label="Lọc tài xế">
            <Button
              size="small"
              type={effectiveFilter === 'ALL' ? 'primary' : 'default'}
              onClick={() => { setFilterMode('ALL'); setLimit(PAGE_STEP); }}
            >
              Tất cả ({counts.all})
            </Button>
            {counts.split > 0 && <Button size="small"
              type={effectiveFilter === 'SPLIT' ? 'primary' : 'default'}
              onClick={() => { setFilterMode('SPLIT'); setLimit(PAGE_STEP); }}
            >Đơn tách ({counts.split} tài xế)</Button>}
            <Button
              size="small"
              type={effectiveFilter === 'TRANSFER' ? 'primary' : 'default'}
              icon={<NodeIndexOutlined />}
              onClick={() => { setFilterMode('TRANSFER'); setLimit(PAGE_STEP); }}
            >
              Trung chuyển kho ({counts.transfer})
            </Button>
            <Button
              size="small"
              type={effectiveFilter === 'MULTI_DAY' ? 'primary' : 'default'}
              icon={<CalendarOutlined />}
              onClick={() => { setFilterMode('MULTI_DAY'); setLimit(PAGE_STEP); }}
            >
              Nhiều ngày ({counts.multiDay})
            </Button>
            {compareMode && (
              <Button
                size="small"
                type={effectiveFilter === 'CHANGED' ? 'primary' : 'default'}
                icon={<SwapOutlined />}
                onClick={() => { setFilterMode('CHANGED'); setLimit(PAGE_STEP); }}
              >
                Có thay đổi ({counts.changed})
              </Button>
            )}
          </div>
        </div>
        <div className="demo-tl-scope-toggle" role="group" aria-label="Phạm vi trục thời gian">
          <Button
            size="small"
            type={scope === 'ALL_DAYS' ? 'primary' : 'default'}
            aria-pressed={scope === 'ALL_DAYS'}
            onClick={() => { setScope('ALL_DAYS'); clearHover(); }}
          >
            Toàn tuyến (N1–N{maxDay})
          </Button>
          <Button
            size="small"
            type={scope === 'FOCUS_DAY' ? 'primary' : 'default'}
            aria-pressed={scope === 'FOCUS_DAY'}
            onClick={() => { setScope('FOCUS_DAY'); clearHover(); }}
          >
            Phóng to Ngày {focusDay}
          </Button>
        </div>
      </div>

      {focusedTransferHandoff && focusedOrderId && (
        <div className="demo-tl-focus-transfer" role="status">
          <div className="demo-tl-focus-transfer__flow">
            <span className="demo-tl-focus-transfer__title">
              <NodeIndexOutlined /> Đang theo dõi luồng trung chuyển <strong>{orders.get(focusedOrderId)?.code ?? focusedOrderId}</strong>:
            </span>
            <span>
              <strong>Chặng 1: {driverNames.get(focusedTransferHandoff.inbound_driver_id) ?? focusedTransferHandoff.inbound_driver_id}</strong>
              {focusedTransferHandoff.inbound_vehicle_plate ? ` (${focusedTransferHandoff.inbound_vehicle_plate})` : ''}
              {' '}hạ kho {formatDayClock(focusedTransferHandoff.received_sec)}
            </span>
            <ArrowRightOutlined aria-hidden="true" />
            <span className="demo-tl-focus-transfer__hub">
              <BankOutlined /> {shortLocation(focusedTransferHandoff.warehouse_name)} (chờ {formatDuration(Math.max(0, focusedTransferHandoff.outbound_pickup_sec - focusedTransferHandoff.received_sec))})
            </span>
            <ArrowRightOutlined aria-hidden="true" />
            <span>
              <strong>Chặng 2: {driverNames.get(focusedTransferHandoff.outbound_driver_id) ?? focusedTransferHandoff.outbound_driver_id}</strong>
              {focusedTransferHandoff.outbound_vehicle_plate ? ` (${focusedTransferHandoff.outbound_vehicle_plate})` : ''}
              {' '}nhận {formatDayClock(focusedTransferHandoff.outbound_pickup_sec)} → giao {shortLocation(orders.get(focusedOrderId)?.destination ?? '')}
            </span>
          </div>
          {onClearFocus && (
            <Button size="small" icon={<CloseOutlined />} onClick={onClearFocus}>
              Hiện lại tất cả
            </Button>
          )}
        </div>
      )}

      {compareMode && (
        <div className={`demo-tl-compare-banner ${isPreview ? 'is-preview' : ''}`}>
          <div className="demo-tl-compare-banner__text">
            <strong>
              <SwapOutlined /> Đối chiếu từ Ngày {compareDay}:
            </strong>{' '}
            <span className="demo-tl-lane-chip is-before">{primaryLabel}</span>
            <span>so với</span>
            <span className="demo-tl-lane-chip is-after">{compareLabel}</span>
            <small>
              · {counts.changed ? `${counts.changed} tài xế đổi lịch cũ` : 'Lịch cũ giữ nguyên'}
              {standaloneTrips.size > 0 && ` · ${standaloneTrips.size} chuyến mới chạy riêng`}
            </small>
          </div>
        </div>
      )}

      <ul className="demo-tl-legend" aria-label="Chú giải sơ đồ lịch tài xế">
        {hasOrderMatches && <li><span className="demo-tl-swatch is-order-match" />Mốc của đơn đang tra</li>}
        <li><span className="demo-tl-swatch is-route" />Chuyến di chuyển</li>
        <li><span className="demo-tl-swatch is-pickup" />Lấy hàng</li>
        <li><span className="demo-tl-swatch is-delivery" />Giao hàng</li>
        <li><span className="demo-tl-swatch is-wait" />Chờ khung giờ</li>
        <li><span className="demo-tl-swatch is-continuous-rest" />Nghỉ giữa chặng</li>
        <li><span className="demo-tl-swatch is-daily-rest" />Nghỉ ngày / qua đêm</li>
        {activeMinInterTripRestSec > 0 && (
          <>
            <li><span className="demo-tl-swatch is-intertrip-rest" />Nghỉ tối thiểu giữa chuyến</li>
            <li><span className="demo-tl-swatch is-dispatch-wait" />Chờ điều phối</li>
          </>
        )}
        {(activeHandoffs.length > 0 || (primaryPlan.handoffs?.length ?? 0) > 0) && (
          <>
            <li><span className="demo-tl-swatch is-transfer-out" />Giao vào kho ĐM</li>
            <li><span className="demo-tl-swatch is-transfer-in" />Nhận từ kho ĐM</li>
          </>
        )}
        <li><span className="demo-tl-swatch is-carryover" />Chuyển tiếp / Đã chốt</li>
        {compareMode && <li><span className="demo-tl-swatch is-changed" />Mới / Tối ưu lại</li>}
        <li className="demo-tl-legend__hint">Rê chuột vào ô màu để xem đơn · Bấm thanh chuyến để xem mô phỏng chạy xe &amp; xếp dỡ 3D · Bấm tên tài xế để xổ chi tiết</li>
      </ul>

      {filteredDrivers.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            compareMode && effectiveFilter === 'CHANGED'
              ? 'Lịch đã tính trước giữ nguyên. Chọn “Tất cả” để xem cả các chuyến mới.'
              : effectiveFilter === 'TRANSFER'
                ? 'Chưa có tài xế nào thực hiện chặng giao/nhận trung chuyển qua kho đầu mối trong lịch đang xem.'
                : 'Không có tài xế phù hợp bộ lọc'
          }
        />
      ) : (
        <>
          <div className="demo-tl-scroll" role="region" aria-label="Khung cuộn sơ đồ lịch tài xế" tabIndex={0} onScroll={clearHover}>
            <div className="demo-tl-canvas" style={{ minWidth: `calc(var(--demo-tl-name-col) + ${timelineMinWidth}px)` }}>
              <div className="demo-tl-header">
                <div className="demo-tl-name-cell demo-tl-header__name">
                  <span>Tài xế</span>
                  <small>{compareMode ? 'Tách dòng khi lịch thay đổi' : 'Sơ đồ lịch'}</small>
                </div>
                <div className="demo-tl-axis">
                  <div className="demo-tl-axis__days">
                    {dayColumns.map(day => {
                      const dStart = Math.max(axisStart, (day - 1) * DAY);
                      const dEnd = Math.min(axisEnd, day * DAY);
                      const left = ((dStart - axisStart) / totalSpan) * 100;
                      const width = ((dEnd - dStart) / totalSpan) * 100;
                      const isClosedDay = closedThrough >= day || (compareMode && day <= primaryDay);
                      const isFocusDay = day === focusDay;
                      return (
                        <div
                          key={day}
                          className={[
                            'demo-tl-axis__day',
                            day % 2 === 0 ? 'is-alt' : '',
                            isFocusDay ? 'is-focus' : '',
                            isClosedDay ? 'is-closed' : '',
                          ].filter(Boolean).join(' ')}
                          style={{ left: `${left}%`, width: `${width}%` }}
                        >
                          <strong>Ngày {day}</strong>
                          {isClosedDay ? (
                            <span className="demo-tl-axis__badge is-done">Đã chốt</span>
                          ) : isFocusDay ? (
                            <span className="demo-tl-axis__badge is-active">Đang xem</span>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                  <div className="demo-tl-axis__hours">
                    {hourTicks.map(tick => (
                      <span
                        key={tick.sec}
                        className={tick.isMidnight ? 'is-midnight' : undefined}
                        style={{ left: `${((tick.sec - axisStart) / totalSpan) * 100}%` }}
                      >
                        {tick.label}
                      </span>
                    ))}
                    {checkpointPct !== null && (
                      <span className="demo-tl-checkpoint-pill" style={{ left: `${checkpointPct}%` }}>
                        Mốc chốt N{Math.round((checkpointSec ?? 0) / DAY)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="demo-tl-body">
                {filteredDrivers.slice(0, isStrictFocusedOrder ? filteredDrivers.length : limit).map(driver => {
                  const isExpanded = expandedDriverIds.has(driver.id);
                  const firstVisibleDay = dayNumber(axisStart);
                  const lastVisibleDay = dayNumber(axisEnd - 1);
                  const visibleRanges = compareMode
                    ? driver.ranges.filter(range => range.startDay <= lastVisibleDay && range.endDay >= firstVisibleDay)
                    : [{ startDay: firstVisibleDay, endDay: lastVisibleDay, kind: 'single' as const }];
                  const initials = driver.name.split(' ').slice(-1)[0]?.slice(0, 1) ?? '?';
                  return (
                    <div
                      key={driver.id}
                      className={`demo-tl-driver ${driver.changed ? 'is-changed' : ''} ${isExpanded ? 'is-expanded' : ''}`}
                    >
                      <div className="demo-tl-row">
                        <div className="demo-tl-name-cell">
                          <button
                            type="button"
                            className="demo-tl-driver-toggle"
                            onClick={() => toggleExpand(driver.id)}
                            aria-expanded={isExpanded}
                          >
                            <span className="demo-tl-chevron" aria-hidden="true">
                              {isExpanded ? <DownOutlined /> : <RightOutlined />}
                            </span>
                            <span className="demo-driver-avatar" aria-hidden="true">{initials}</span>
                            <span className="demo-tl-driver-meta">
                              <strong>{driver.name}</strong>
                              <small>
                                {driver.summary.spanLabel} · {driver.summary.orderCount} đơn
                                {driver.summary.drivingSec > 0 ? ` · ${formatDuration(driver.summary.drivingSec)} lái` : ''}
                                {driver.summary.restSec > 0 ? ` · ${formatDuration(driver.summary.restSec)} nghỉ` : ''}
                              </small>
                              <span className="demo-tl-driver-tags">
                                {driver.splitLabels.map(label => <span key={label} className="demo-tl-mini-tag is-split">Tách {label}</span>)}
                                {driver.multiDay && <span className="demo-tl-mini-tag is-multi">Nhiều ngày</span>}
                                {driver.summary.nightRestCount > 0 && (
                                  <span className="demo-tl-mini-tag is-night-rest">
                                    Nghỉ đêm ({driver.summary.nightRestCount})
                                  </span>
                                )}
                                {driver.transferOutCount > 0 && (
                                  <span className="demo-tl-mini-tag is-transfer-out">Giao kho TC ({driver.transferOutCount})</span>
                                )}
                                {driver.transferInCount > 0 && (
                                  <span className="demo-tl-mini-tag is-transfer-in">Nhận kho TC ({driver.transferInCount})</span>
                                )}
                                {driver.transferHubs.length > 0 && (
                                  <span className="demo-tl-mini-tag is-transfer-hub" title={driver.transferHubs.join(', ')}>
                                    {driver.transferHubs.length === 1 ? driver.transferHubs[0] : `${driver.transferHubs.length} kho đầu mối`}
                                  </span>
                                )}
                                {compareMode && (
                                  driver.changed
                                    ? <span className="demo-tl-mini-tag is-diff">Có thay đổi</span>
                                    : driver.primary.length > 0 && <span className="demo-tl-mini-tag is-same">Giữ nguyên</span>
                                )}
                                {driver.hasStandaloneTrip && <span className="demo-tl-mini-tag is-new-trip">Chuyến mới</span>}
                              </span>
                            </span>
                          </button>
                        </div>

                        <div className="demo-tl-lanes">
                          <div className="demo-tl-grid-bg" aria-hidden="true">
                            {dayColumns.map(day => {
                              const dStart = Math.max(axisStart, (day - 1) * DAY);
                              const dEnd = Math.min(axisEnd, day * DAY);
                              return (
                                <span
                                  key={day}
                                  className={`demo-tl-day-band ${day % 2 === 0 ? 'is-alt' : ''} ${day === focusDay ? 'is-focus' : ''}`}
                                  style={{
                                    left: `${((dStart - axisStart) / totalSpan) * 100}%`,
                                    width: `${((dEnd - dStart) / totalSpan) * 100}%`,
                                  }}
                                />
                              );
                            })}
                            {checkpointPct !== null && (
                              <span
                                className="demo-tl-closed-shade"
                                style={{ left: 0, width: `${checkpointPct}%` }}
                              />
                            )}
                            {hourTicks.map(tick => (
                              <span
                                key={tick.sec}
                                className={`demo-tl-gridline ${tick.isMidnight ? 'is-midnight' : ''}`}
                                style={{ left: `${((tick.sec - axisStart) / totalSpan) * 100}%` }}
                              />
                            ))}
                            {checkpointPct !== null && (
                              <span className="demo-tl-checkpoint-line" style={{ left: `${checkpointPct}%` }} />
                            )}
                          </div>

                          <div className="demo-tl-split-layout">
                            {visibleRanges.map(({ startDay, endDay, kind }) => {
                              const start = Math.max(axisStart, (startDay - 1) * DAY);
                              const end = Math.min(axisEnd, endDay * DAY);
                              const lanes = kind === 'changed' ? (['before', 'after'] as const)
                                : ([kind === 'past' ? 'past' : 'single'] as const);
                              return (
                                <div key={startDay} className={`demo-tl-range is-${kind}`}
                                  data-start-day={startDay} data-end-day={endDay}
                                  style={{ width: `${((end - start) / totalSpan) * 100}%` }}>
                                  {lanes.map(variant => {
                                    const after = variant === 'after';
                                    const label = kind === 'past' ? 'Đã chốt'
                                      : kind === 'same' ? 'Giữ nguyên'
                                        : kind === 'single' ? primaryLabel
                                        : after ? compareLabel ?? `Lịch ngày ${compareDay}` : primaryLabel;
                                    return (
                                      <div key={variant} className={`demo-tl-lane-row is-${variant}`}>
                                        {variant !== 'single' && (
                                          <span className={`demo-tl-lane-label is-${variant}`} title={label}>
                                            {after ? (isPreview ? `Đề xuất N${compareDay}` : `N${compareDay} · Sau`)
                                              : variant === 'before' ? `N${primaryDay} · Trước` : label}
                                          </span>
                                        )}
                                        <TimelineTrack
                                          shifts={after || kind === 'same' ? driver.secondary : driver.primary}
                                          peerShifts={kind === 'changed' ? (after ? driver.primary : driver.secondary) : undefined}
                                          standaloneTrips={standaloneTrips}
                                          orders={orders}
                                          axisStart={start}
                                          axisEnd={end}
                                          checkpointSec={checkpointSec}
                                          minInterTripRestSec={
                                            after || kind === 'same'
                                              ? (comparePlan?.min_inter_trip_rest_sec ?? primaryPlan.min_inter_trip_rest_sec ?? 0)
                                              : (primaryPlan.min_inter_trip_rest_sec ?? 0)
                                          }
                                          variant={variant}
                                          versionLabel={label}
                                          emphasizedOrderIds={emphasizedOrderIds}
                                          orderQuery={orderQuery}
                                          onSelectShift={(clickedShift, clickedVariant) => openShiftComparison(driver, clickedShift, clickedVariant)}
                                          onHoverBar={handleHoverBar}
                                          onHoverStop={handleHoverStop}
                                          onHoverRest={handleHoverRest}
                                          onHoverInterTripRest={handleHoverInterTripRest}
                                          onLeaveHover={clearHover}
                                        />
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="demo-tl-detail-drawer" role="region" aria-label={`Chi tiết lịch của ${driver.name}`}>
                          <div className="demo-tl-detail-drawer__head">
                            <div>
                              <strong>Chi tiết hành trình · {driver.name}</strong>
                              <small>
                                {compareMode
                                  ? driver.changed
                                    ? 'Các ngày có thay đổi được đối chiếu trước và sau.'
                                    : driver.primary.length > 0 ? 'Lịch đã tính trước của tài xế này giữ nguyên.'
                                      : driver.hasStandaloneTrip ? 'Chuyến bổ sung trong phương án mới.' : 'Chưa có chuyến trong hai phiên bản.'
                                  : 'Đầy đủ các điểm lấy hàng, giao hàng và chặng di chuyển theo từng ngày.'}
                              </small>
                            </div>
                            <Button size="small" onClick={() => toggleExpand(driver.id)}>Thu gọn</Button>
                          </div>

                          {compareMode ? driver.ranges.map(({ startDay, endDay, kind }) => {
                            const period = startDay === endDay ? `Ngày ${startDay}` : `Ngày ${startDay}–${endDay}`;
                            const rangeStartSec = (startDay - 1) * DAY;
                            const rangeEndSec = endDay * DAY;
                            const primaryInRange = driver.primary.some(s => s.start_sec < rangeEndSec && s.end_sec > rangeStartSec);
                            const standaloneInRange = driver.secondary.some(
                              s => standaloneTrips.has(s) && s.start_sec < rangeEndSec && s.end_sec > rangeStartSec,
                            );
                            return (
                              <div key={startDay} className={`demo-tl-detail-grid ${kind === 'changed' ? 'has-two' : ''}`}>
                                <DriverItineraryColumn
                                  title={`${period} · ${kind === 'past' ? 'Đã chốt' : kind === 'same'
                                    ? (primaryInRange ? 'Giữ nguyên' : standaloneInRange ? 'Chuyến mới' : 'Không có chuyến')
                                    : primaryLabel}`}
                                  badgeTone={kind === 'changed' ? 'before' : kind === 'past' ? 'past' : 'primary'}
                                  shifts={kind === 'same' ? driver.secondary : driver.primary}
                                  orders={orders}
                                  emphasizedOrderIds={kind === 'changed' ? emphasizedOrderIds : unchangedOrderIds}
                                  orderQuery={orderQuery}
                                  checkpointSec={checkpointSec}
                                  minDay={startDay}
                                  maxDayLimit={endDay}
                                  handoffByOrder={kind === 'changed' || kind === 'past' ? primaryHandoffByOrder : activeHandoffByOrder}
                                  driverNames={driverNames}
                                  minInterTripRestSec={
                                    kind === 'same'
                                      ? (comparePlan?.min_inter_trip_rest_sec ?? primaryPlan.min_inter_trip_rest_sec ?? 0)
                                      : (primaryPlan.min_inter_trip_rest_sec ?? 0)
                                  }
                                />
                                {kind === 'changed' && (
                                  <DriverItineraryColumn
                                    title={`${period} · ${compareLabel ?? `Lịch ngày ${compareDay}`}`}
                                    badgeTone="after"
                                    shifts={driver.secondary}
                                    orders={orders}
                                    emphasizedOrderIds={emphasizedOrderIds}
                                    orderQuery={orderQuery}
                                    checkpointSec={checkpointSec}
                                    minDay={startDay}
                                    maxDayLimit={endDay}
                                    handoffByOrder={activeHandoffByOrder}
                                    driverNames={driverNames}
                                    minInterTripRestSec={comparePlan?.min_inter_trip_rest_sec ?? primaryPlan.min_inter_trip_rest_sec ?? 0}
                                  />
                                )}
                              </div>
                            );
                          }) : (
                            <DriverItineraryColumn
                              title={primaryLabel}
                              badgeTone="primary"
                              shifts={driver.primary}
                              orders={orders}
                              emphasizedOrderIds={emphasizedOrderIds}
                              orderQuery={orderQuery}
                              checkpointSec={checkpointSec}
                              handoffByOrder={activeHandoffByOrder}
                              driverNames={driverNames}
                              minInterTripRestSec={primaryPlan.min_inter_trip_rest_sec ?? 0}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>

          {filteredDrivers.length > limit && (
            <div className="demo-driver-footer">
              <Button onClick={() => setLimit(value => value + PAGE_STEP)}>Xem thêm tài xế</Button>
              <Button type="link" onClick={() => setLimit(filteredDrivers.length)}>
                Xem tất cả ({filteredDrivers.length})
              </Button>
              <small>Đang hiện {Math.min(limit, filteredDrivers.length)}/{filteredDrivers.length} tài xế</small>
            </div>
          )}
        </>
      )}

      {hoverPreview && (
        <Popover
          key={
            hoverPreview.kind === 'stop'
              ? `stop-${hoverPreview.stop.order_id}-${hoverPreview.stop.stop_type}-${hoverPreview.stop.at_sec}`
              : hoverPreview.kind === 'rest'
                ? `rest-${hoverPreview.rest.id}`
                : hoverPreview.kind === 'intertrip'
                  ? `intertrip-${hoverPreview.interval.id}`
                  : `shift-${hoverPreview.shift.id}-${hoverPreview.versionLabel}`
          }
          open
          trigger={[]}
          placement="top"
          destroyOnHidden
          content={
            hoverPreview.kind === 'stop' ? (
              <StopHoverContent
                stop={hoverPreview.stop}
                shift={hoverPreview.shift}
                orders={orders}
                versionLabel={hoverPreview.versionLabel}
                statusBadge={hoverPreview.statusBadge}
                handoffByOrder={
                  compareMode && hoverPreview.versionLabel === primaryLabel
                    ? primaryHandoffByOrder
                    : activeHandoffByOrder
                }
                driverNames={driverNames}
              />
            ) : hoverPreview.kind === 'rest' ? (
              <RestHoverContent
                rest={hoverPreview.rest}
                shift={hoverPreview.shift}
                versionLabel={hoverPreview.versionLabel}
              />
            ) : hoverPreview.kind === 'intertrip' ? (
              <InterTripRestHoverContent
                interval={hoverPreview.interval}
                minInterTripRestSec={hoverPreview.minInterTripRestSec}
                versionLabel={hoverPreview.versionLabel}
              />
            ) : (
              <ShiftHoverContent
                shift={hoverPreview.shift}
                orders={orders}
                versionLabel={hoverPreview.versionLabel}
                diffBadge={hoverPreview.diffBadge}
              />
            )
          }
        >
          <span
            className="demo-tl-preview-anchor"
            aria-hidden="true"
            style={{ left: hoverPreview.left, top: hoverPreview.top, height: hoverPreview.height }}
          />
        </Popover>
      )}

      {compareModal !== null && (
        <DriverScheduleCompareModal
          open
          onClose={() => setCompareModal(null)}
          driverName={compareModal.driverName}
          beforeShift={compareModal.beforeShift}
          afterShift={compareModal.afterShift}
          beforeLabel={primaryLabel}
          afterLabel={compareLabel ?? (compareDay ? (isPreview ? `Đề xuất ngày ${compareDay}` : `Lịch ngày ${compareDay}`) : primaryLabel)}
          orders={orders}
          checkpointSec={checkpointSec}
          fallbackCoords={fallbackCoords}
          handoffs={activeHandoffs}
          driverNames={driverNames}
          beforePlan={compareMode ? primaryPlan : undefined}
          afterPlan={compareMode ? comparePlan : undefined}
          autoOpenPlayback={!compareMode}
          roadCache={roadCache}
        />
      )}
    </div>
  );
}

export default memo(DriverScheduleDemoTimeline);
