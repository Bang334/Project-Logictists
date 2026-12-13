import type { OptimizedRouteUI, OptimizedStopUI } from '../types';

export type DriverScheduleItemType =
  | 'DEPOT_START'
  | 'TRAVEL'
  | 'REST'
  | 'WAIT'
  | 'TRANSIT'
  | 'STOP'
  | 'DEPOT_END';

export interface DriverScheduleItem {
  id: string;
  type: DriverScheduleItemType;
  startTimeSec: number;
  endTimeSec: number;
  startTimeStr: string;
  endTimeStr: string;
  durationMinutes: number;
  title: string;
  address?: string;
  orderNumber?: string;
  actionType?: 'PICKUP' | 'DELIVERY';
  deltaPackages?: number;
  weightKg?: number;
  stopSequence?: number;
  stopIndex?: number;
  legIndex?: number;
  notes?: string;
}

export interface DriverScheduleResult {
  items: DriverScheduleItem[];
  startTime: string;
  endTime: string;
  totalWorkDuration: string;
  drivingDuration: string;
  serviceDuration: string;
  waitingDurationMinutes: number;
  restDurationMinutes: number;
  hasUnclassifiedTransit: boolean;
}

const SECONDS_PER_DAY = 24 * 60 * 60;

export type RestBreakKind = 'NIGHT_REST' | 'DAILY_REST' | 'CONTINUOUS_REST';

export interface RestSegmentDescription {
  kind: RestBreakKind;
  isDailyRest: boolean;
  isNightRest: boolean;
  title: string;
  shortLabel: string;
  notes: string;
}

/** Classifies a mandatory rest break into overnight, daily-limit, or continuous-driving rest. */
export const describeRestSegment = (
  startSec: number,
  endSec: number,
  reason: 'CONTINUOUS_DRIVING' | 'DAILY_LIMIT',
): RestSegmentDescription => {
  const isDailyRest = reason === 'DAILY_LIMIT';
  const startTod = ((startSec % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  const endTod = ((endSec % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  const crossesMidnight =
    Math.floor(startSec / SECONDS_PER_DAY) !== Math.floor(endSec / SECONDS_PER_DAY);
  const isNightRest =
    isDailyRest &&
    (crossesMidnight || startTod >= 20 * 3600 || endTod <= 8 * 3600);
  if (isNightRest) {
    return {
      kind: 'NIGHT_REST',
      isDailyRest: true,
      isNightRest: true,
      title: 'Nghỉ qua đêm bắt buộc',
      shortLabel: 'Nghỉ đêm',
      notes: 'Nghỉ qua đêm cố định (22:00–06:00) / đủ giới hạn lái ngày',
    };
  }
  if (isDailyRest) {
    return {
      kind: 'DAILY_REST',
      isDailyRest: true,
      isNightRest: false,
      title: 'Nghỉ hết hạn mức lái ngày',
      shortLabel: 'Nghỉ ngày',
      notes: 'Nghỉ dài bắt buộc theo giới hạn lái xe tối đa trong ngày',
    };
  }
  return {
    kind: 'CONTINUOUS_REST',
    isDailyRest: false,
    isNightRest: false,
    title: 'Nghỉ giữa chặng (lái liên tục)',
    shortLabel: 'Nghỉ chặng',
    notes: 'Nghỉ bắt buộc giữa ca lái liên tục',
  };
};

const formatSecondsToTime = (seconds: number): string => {
  const rounded = Math.round(seconds);
  const dayOffset = Math.floor(rounded / SECONDS_PER_DAY);
  const secondsOfDay = ((rounded % SECONDS_PER_DAY) + SECONDS_PER_DAY) % SECONDS_PER_DAY;
  const hours = Math.floor(secondsOfDay / 3600);
  const minutes = Math.floor((secondsOfDay % 3600) / 60);
  const clock = `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}`;
  return dayOffset > 0 ? `${clock} (+${dayOffset}d)` : clock;
};

const toMinutes = (seconds: number): number =>
  Math.round((Math.max(0, seconds) / 60) * 10) / 10;

const formatHours = (seconds: number): string =>
  `${(Math.max(0, seconds) / 3600).toFixed(1)} giờ`;

const formatShiftDuration = (seconds: number): string => {
  const totalMinutes = Math.round(Math.max(0, seconds) / 60);
  return `${Math.floor(totalMinutes / 60)}h ${totalMinutes % 60}p`;
};

const makeTimedItem = (
  item: Omit<DriverScheduleItem, 'startTimeStr' | 'endTimeStr' | 'durationMinutes'>,
): DriverScheduleItem => ({
  ...item,
  startTimeStr: formatSecondsToTime(item.startTimeSec),
  endTimeStr: formatSecondsToTime(item.endTimeSec),
  durationMinutes: toMinutes(item.endTimeSec - item.startTimeSec),
});

const hasLegBreakdown = (
  stop: OptimizedStopUI,
): stop is OptimizedStopUI & { travel_time_sec: number; waiting_time_sec: number } =>
  Number.isFinite(stop.travel_time_sec) &&
  Number.isFinite(stop.waiting_time_sec) &&
  Number.isFinite(stop.service_time_sec) &&
  Number(stop.travel_time_sec) >= 0 &&
  Number(stop.waiting_time_sec) >= 0 &&
  Number(stop.service_time_sec) >= 0;

const hasReturnBreakdown = (
  route: OptimizedRouteUI,
): route is OptimizedRouteUI & {
  return_travel_time_sec: number;
  return_waiting_time_sec: number;
} =>
  Number.isFinite(route.return_travel_time_sec) &&
  Number.isFinite(route.return_waiting_time_sec) &&
  Number(route.return_travel_time_sec) >= 0 &&
  Number(route.return_waiting_time_sec) >= 0;

/**
 * Builds the visible schedule only from solver timestamps. Every interval is
 * represented explicitly so the UI cannot turn travel or time-window waiting
 * into an unexplained blank gap.
 */
export const buildDriverSchedule = (route: OptimizedRouteUI): DriverScheduleResult => {
  const items: DriverScheduleItem[] = [];
  const routeStartSec = Math.round(route.start_time_sec);
  const routeEndSec = Math.max(routeStartSec, Math.round(route.end_time_sec));
  const depotName = route.depot?.name || 'Chi nhánh / Kho xuất phát';
  const endLocationName = route.end_location?.name || depotName;
  if (route.timeline?.length) {
    const totals = { DRIVE: 0, WAIT: 0, SERVICE: 0, REST_CONTINUOUS: 0, REST_DAILY: 0 };
    const kinds = { DRIVE: 'TRAVEL', WAIT: 'WAIT', SERVICE: 'STOP', REST_CONTINUOUS: 'REST', REST_DAILY: 'REST' } as const;
    const scheduleItems = route.timeline.map((segment, index) => {
      const stopIndex = route.stops.findIndex(stop => stop.sequence === segment.stop_sequence);
      const stop = route.stops[stopIndex];
      totals[segment.type] += segment.end_time_sec - segment.start_time_sec;
      const restDesc =
        segment.type === 'REST_DAILY'
          ? describeRestSegment(segment.start_time_sec, segment.end_time_sec, 'DAILY_LIMIT')
          : segment.type === 'REST_CONTINUOUS'
            ? describeRestSegment(segment.start_time_sec, segment.end_time_sec, 'CONTINUOUS_DRIVING')
            : null;
      const title = restDesc
        ? restDesc.title
        : segment.type === 'WAIT'
          ? 'Chờ'
          : segment.type === 'SERVICE'
            ? 'Phục vụ'
            : 'Lái xe';
      return makeTimedItem({
        id: `schedule-${index}`, type: kinds[segment.type],
        startTimeSec: segment.start_time_sec, endTimeSec: segment.end_time_sec,
        title, address: stop?.location_name,
        orderNumber: segment.type === 'SERVICE' && stop?.order_id
          ? (stop.order_id.length > 10 ? `DH-${stop.order_id.slice(-6).toUpperCase()}` : stop.order_id) : undefined,
        stopIndex: segment.type === 'SERVICE' && stop ? stopIndex : undefined,
        stopSequence: stop?.sequence, legIndex: segment.leg_after_sequence,
        actionType: segment.type === 'SERVICE' ? stop?.stop_type : undefined,
        deltaPackages: segment.type === 'SERVICE' && stop
          ? (stop.items_loaded?.length ?? 0) - (stop.items_unloaded?.length ?? 0) : undefined,
        weightKg: segment.type === 'SERVICE' ? stop?.current_weight_kg : undefined,
        notes: restDesc?.notes ?? (segment.type === 'WAIT'
          ? (stop ? `Chờ mở khung giờ tại ${stop.location_name}` : 'Chờ tới khung giờ quy định')
          : undefined),
      });
    });
    return {
      items: [
        makeTimedItem({ id: 'depot-start', type: 'DEPOT_START', startTimeSec: routeStartSec, endTimeSec: routeStartSec, title: `Xuất bến tại ${depotName}` }),
        ...scheduleItems,
        makeTimedItem({ id: 'depot-end', type: 'DEPOT_END', startTimeSec: routeEndSec, endTimeSec: routeEndSec, title: `Về bến: ${endLocationName}` }),
      ],
      startTime: formatSecondsToTime(routeStartSec), endTime: formatSecondsToTime(routeEndSec),
      totalWorkDuration: formatShiftDuration(routeEndSec - routeStartSec),
      drivingDuration: formatHours(totals.DRIVE), serviceDuration: formatHours(totals.SERVICE),
      waitingDurationMinutes: toMinutes(totals.WAIT),
      restDurationMinutes: toMinutes(totals.REST_CONTINUOUS + totals.REST_DAILY), hasUnclassifiedTransit: false,
    };
  }

  items.push(makeTimedItem({
    id: 'depot-start',
    type: 'DEPOT_START',
    startTimeSec: routeStartSec,
    endTimeSec: routeStartSec,
    title: `Xuất bến tại ${depotName}`,
    notes: 'Mốc xuất phát theo lịch do bộ tối ưu trả về',
  }));

  let cursorSec = routeStartSec;
  let previousLocationName = depotName;
  let totalTravelSec = 0;
  let totalWaitSec = 0;
  let totalRestSec = 0;
  let totalServiceSec = 0;
  let hasUnclassifiedTransit = false;
  const routeRestBreaks = route.rest_breaks ?? [];

  const appendLegIntervals = (params: {
    legIdPrefix: string;
    legIndex: number;
    fromSec: number;
    toSec: number;
    travelLimitSec: number;
    travelTitle: string;
    travelNotes: string;
    waitTitle: string;
    waitAddress?: string;
    waitNotes: string;
  }) => {
    let pos = params.fromSec;
    let remainingTravelSec = params.travelLimitSec;
    const legBreaks = routeRestBreaks
      .filter(
        (br) =>
          br.leg_after_sequence === params.legIndex &&
          br.end_time_sec > br.start_time_sec &&
          br.start_time_sec >= params.fromSec &&
          br.end_time_sec <= params.toSec,
      )
      .sort((a, b) => a.start_time_sec - b.start_time_sec);

    legBreaks.forEach((br, brIdx) => {
      const bStart = Math.max(pos, Math.round(br.start_time_sec));
      const bEnd = Math.min(params.toSec, Math.round(br.end_time_sec));
      if (bEnd <= bStart) return;
      const driveChunk = Math.min(remainingTravelSec, Math.max(0, bStart - pos));
      if (driveChunk > 0) {
        items.push(makeTimedItem({
          id: `${params.legIdPrefix}-travel-${brIdx}`,
          type: 'TRAVEL',
          legIndex: params.legIndex,
          startTimeSec: pos,
          endTimeSec: pos + driveChunk,
          title: params.travelTitle,
          notes: params.travelNotes,
        }));
        totalTravelSec += driveChunk;
        remainingTravelSec -= driveChunk;
        pos += driveChunk;
      }
      if (bStart > pos) {
        const preWait = bStart - pos;
        items.push(makeTimedItem({
          id: `${params.legIdPrefix}-prewait-${brIdx}`,
          type: 'WAIT',
          startTimeSec: pos,
          endTimeSec: bStart,
          title: params.waitTitle,
          address: params.waitAddress,
          notes: params.waitNotes,
        }));
        totalWaitSec += preWait;
        pos = bStart;
      }
      const breakSec = bEnd - bStart;
      const restDesc = describeRestSegment(bStart, bEnd, br.reason);
      items.push(makeTimedItem({
        id: `${params.legIdPrefix}-rest-${brIdx}`,
        type: 'REST',
        startTimeSec: bStart,
        endTimeSec: bEnd,
        title: restDesc.title,
        notes: restDesc.notes,
      }));
      totalRestSec += breakSec;
      pos = bEnd;
    });

    const tailTravel = Math.min(remainingTravelSec, Math.max(0, params.toSec - pos));
    if (tailTravel > 0) {
      items.push(makeTimedItem({
        id: `${params.legIdPrefix}-travel-tail`,
        type: 'TRAVEL',
        legIndex: params.legIndex,
        startTimeSec: pos,
        endTimeSec: pos + tailTravel,
        title: params.travelTitle,
        notes: params.travelNotes,
      }));
      totalTravelSec += tailTravel;
      pos += tailTravel;
    }
    const waitSec = Math.max(0, params.toSec - pos);
    if (waitSec > 0) {
      items.push(makeTimedItem({
        id: `${params.legIdPrefix}-wait-tail`,
        type: 'WAIT',
        startTimeSec: pos,
        endTimeSec: params.toSec,
        title: params.waitTitle,
        address: params.waitAddress,
        notes: params.waitNotes,
      }));
      totalWaitSec += waitSec;
    }
  };

  (route.stops || []).forEach((stop, stopIndex) => {
    const arrivalSec = Math.max(cursorSec, Math.round(stop.arrival_time_sec));
    const departureSec = Math.max(arrivalSec, Math.round(stop.departure_time_sec));
    const gapSec = arrivalSec - cursorSec;

    if (gapSec > 0 && hasLegBreakdown(stop)) {
      appendLegIntervals({
        legIdPrefix: `leg-${stop.sequence}-${stop.location_id}`,
        legIndex: stopIndex,
        fromSec: cursorSec,
        toSec: arrivalSec,
        travelLimitSec: Math.min(gapSec, Math.round(stop.travel_time_sec)),
        travelTitle: `Di chuyển đến Điểm #${stop.sequence}`,
        travelNotes: `${previousLocationName} → ${stop.location_name}`,
        waitTitle: `Chờ khung giờ trước thao tác Điểm #${stop.sequence}`,
        waitAddress: stop.location_name,
        waitNotes: 'Thời gian chờ do ràng buộc khung giờ; lịch tối ưu không xác định chính xác vị trí chờ',
      });
    } else if (gapSec > 0) {
      items.push(makeTimedItem({
        id: `transit-${stop.sequence}-${stop.location_id}`,
        type: 'TRANSIT',
        legIndex: stopIndex,
        startTimeSec: cursorSec,
        endTimeSec: arrivalSec,
        title: `Di chuyển / chờ đến Điểm #${stop.sequence}`,
        notes: `${previousLocationName} → ${stop.location_name} · Kết quả cũ chưa tách thời gian chạy và chờ`,
      }));
      hasUnclassifiedTransit = true;
    }

    const loadedCount = stop.items_loaded?.length || 0;
    const unloadedCount = stop.items_unloaded?.length || 0;
    const serviceSec = departureSec - arrivalSec;
    const orderCode = stop.order_id
      ? (stop.order_id.length > 10 ? `DH-${stop.order_id.slice(-6).toUpperCase()}` : stop.order_id)
      : `Đơn #${stopIndex + 1}`;

    const isHubStop = Boolean(stop.hub_location_id);
    const stopTitleAction = isHubStop
      ? stop.stop_type === 'PICKUP'
        ? 'NHẬN TRUNG CHUYỂN TẠI KHO'
        : 'BÀN GIAO VÀO KHO TRUNG CHUYỂN'
      : stop.stop_type === 'PICKUP'
        ? 'LẤY HÀNG'
        : 'GIAO HÀNG';
    const stopActionNote = isHubStop
      ? stop.stop_type === 'PICKUP'
        ? `Nhận ${loadedCount} kiện trung chuyển từ kho`
        : `Hạ ${unloadedCount} kiện bàn giao vào kho`
      : stop.stop_type === 'PICKUP'
        ? `Bốc ${loadedCount} kiện lên xe`
        : `Dỡ giao ${unloadedCount} kiện`;

    items.push(makeTimedItem({
      id: `stop-${stop.sequence}-${stop.location_id}`,
      type: 'STOP',
      startTimeSec: arrivalSec,
      endTimeSec: departureSec,
      title: `Điểm #${stop.sequence}: ${stopTitleAction}`,
      address: stop.location_name,
      orderNumber: orderCode,
      actionType: stop.stop_type,
      deltaPackages: stop.stop_type === 'PICKUP' ? loadedCount : -unloadedCount,
      weightKg: stop.current_weight_kg,
      stopSequence: stop.sequence,
      stopIndex,
      notes: `${stopActionNote} · Tải xe: ${stop.current_weight_kg.toFixed(0)} kg`,
    }));
    totalServiceSec += serviceSec;
    cursorSec = departureSec;
    previousLocationName = stop.location_name;
  });

  if (routeEndSec > cursorSec) {
    const returnGapSec = routeEndSec - cursorSec;
    if (hasReturnBreakdown(route)) {
      appendLegIntervals({
        legIdPrefix: 'return-depot',
        legIndex: (route.stops || []).length,
        fromSec: cursorSec,
        toSec: routeEndSec,
        travelLimitSec: Math.min(returnGapSec, Math.round(route.return_travel_time_sec)),
        travelTitle: 'Di chuyển về bến kết thúc tuyến',
        travelNotes: `${previousLocationName} → ${endLocationName}`,
        waitTitle: 'Chờ trước khi kết thúc tuyến',
        waitNotes: 'Thời gian chờ do lịch tối ưu; vị trí chờ chưa được xác định',
      });
    } else {
      items.push(makeTimedItem({
        id: 'transit-depot-end',
        type: 'TRANSIT',
        legIndex: route.stops.length,
        startTimeSec: cursorSec,
        endTimeSec: routeEndSec,
        title: 'Di chuyển / chờ về bến',
        notes: `${previousLocationName} → ${endLocationName} · Kết quả cũ chưa tách thời gian chạy và chờ`,
      }));
      hasUnclassifiedTransit = true;
    }
  }

  items.push(makeTimedItem({
    id: 'depot-end',
    type: 'DEPOT_END',
    startTimeSec: routeEndSec,
    endTimeSec: routeEndSec,
    title: `Về bến: ${endLocationName}`,
    notes: 'Mốc kết thúc theo lịch do bộ tối ưu trả về',
  }));

  return {
    items,
    startTime: formatSecondsToTime(routeStartSec),
    endTime: formatSecondsToTime(routeEndSec),
    totalWorkDuration: formatShiftDuration(routeEndSec - routeStartSec),
    drivingDuration: hasUnclassifiedTransit ? 'Chưa tách đủ' : formatHours(totalTravelSec),
    serviceDuration: formatHours(totalServiceSec),
    waitingDurationMinutes: toMinutes(totalWaitSec),
    restDurationMinutes: toMinutes(totalRestSec),
    hasUnclassifiedTransit,
  };
};
