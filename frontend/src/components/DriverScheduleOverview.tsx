import { buildSplitOrderSummaries, indexSplitStopsByRouteStop, type SplitOrderMetaInput } from '../utils/splitOrderSummary';
import { useEffect, useId, useMemo, useRef, useState, type MouseEvent, type FocusEvent } from 'react';
import { Button, Empty, Modal, Popover } from 'antd';
import { ScheduleOutlined } from '@ant-design/icons';
import type { DemoTransferHandoffUI, OptimizedRouteUI } from '../types';
import { buildDriverSchedule, type DriverScheduleItem } from '../utils/driverSchedule';
import { DriverScheduleLegMap, getScheduledLeg } from './DriverScheduleLegMap';
import { deliveryActions, getTransferStop, indexTransferStops } from '../utils/orderDeliverySchedule';
import './DriverScheduleOverview.css';

const HOUR = 3600;
const DAY = 24 * HOUR;
const VIETNAM_UTC_OFFSET = 7 * HOUR;
const MIN_PIXELS_PER_HOUR = 40;
const axisDate = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', day: '2-digit', month: '2-digit',
});
const axisTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const detailTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
});

const ACTIVITIES = {
  TRAVEL: { label: 'Lái xe', color: '#2563eb' },
  PICKUP: { label: 'Lấy hàng', color: '#0f766e' },
  DELIVERY: { label: 'Giao hàng', color: '#7c3aed' },
  TRANSFER: { label: 'Trung chuyển', color: '#b45309' },
  WAIT: { label: 'Chờ', color: '#a16207' },
  REST: { label: 'Nghỉ', color: '#be185d' },
  TRANSIT: { label: 'Di chuyển / chờ chưa tách', color: '#64748b' },
};

type TimelineItem = {
  key: string;
  item: DriverScheduleItem;
  route: OptimizedRouteUI;
  activity: (typeof ACTIVITIES)[keyof typeof ACTIVITIES];
};

type ActivityPreview = {
  segment: TimelineItem;
  driver: string;
  left: number;
  top: number;
  height: number;
};

type DriverRow = {
  name: string;
  plates: Set<string>;
  splitLabels: Set<string>;
  tracks: { end: number; items: TimelineItem[] }[];
};

function makeDriverRows(routes: OptimizedRouteUI[], handoffs: readonly DemoTransferHandoffUI[], orders: readonly SplitOrderMetaInput[] = []) {
  const splitStops = indexSplitStopsByRouteStop(buildSplitOrderSummaries(routes, orders, handoffs));
  const transferStops = indexTransferStops(handoffs);
  const rows = new Map<string, DriverRow>();
  for (const route of [...routes].sort((a, b) => a.start_time_sec - b.start_time_sec)) {
    if (!Number.isFinite(route.start_time_sec) || !Number.isFinite(route.end_time_sec)) continue;
    const key = route.driver_id ? `driver:${route.driver_id}` : `route:${route.route_id}`;
    let row = rows.get(key);
    if (!row) {
      row = { name: route.driver_name || (route.driver_id ? 'Tài xế chưa có tên' : 'Chưa có tài xế'), plates: new Set(), splitLabels: new Set(), tracks: [] };
      rows.set(key, row);
    }
    row.plates.add(route.plate_number);
    const schedule = buildDriverSchedule(route);
    const items: TimelineItem[] = [];
    for (const item of schedule.items) {
      if (item.type === 'DEPOT_START' || item.type === 'DEPOT_END') continue;
      if (!Number.isFinite(item.startTimeSec) || !Number.isFinite(item.endTimeSec)) continue;
      const stop = item.stopIndex === undefined ? undefined : route.stops[item.stopIndex];
      const event = stop ? getTransferStop(stop, transferStops) : undefined;
      const activity = event
        ? ACTIVITIES.TRANSFER
        : item.type === 'STOP' ? ACTIVITIES[item.actionType ?? 'DELIVERY'] : ACTIVITIES[item.type];
      const part = splitStops.get(`${route.route_id}:${item.stopIndex}`);
      const label = part && `Tách ${part.summary.orderNumber} · ${part.part.partIndex}/${part.part.partTotal}`;
      if (label) row.splitLabels.add(label);
      const scheduledItem = event ? {
        ...item,
        title: `Trung chuyển · ${deliveryActions[event.action]}`,
        orderNumber: event.handoff.order_id,
        notes: `${event.handoff.package_ids.length} kiện`,
      } : label ? { ...item, title: `${item.title} · ${label}` } : item;
      items.push({ key: `${route.route_id}:${item.id}`, item: scheduledItem, route, activity });
    }

    // Separate overlapping routes within a driver's row so both remain visible.
    let track = row.tracks.find(track => track.end <= route.start_time_sec);
    if (!track) {
      track = { end: route.start_time_sec, items: [] };
      row.tracks.push(track);
    }
    track.end = Math.max(route.end_time_sec, ...items.map(({ item }) => item.endTimeSec));
    track.items.push(...items);
  }
  return rows;
}

function makeTimeAxis(routes: OptimizedRouteUI[], epoch: number) {
  let earliest = Infinity;
  let latest = -Infinity;
  for (const route of routes) {
    if (!Number.isFinite(route.start_time_sec) || !Number.isFinite(route.end_time_sec)) continue;
    earliest = Math.min(earliest, route.start_time_sec);
    latest = Math.max(latest, route.start_time_sec, route.end_time_sec);
  }
  if (!Number.isFinite(earliest)) return null;

  const span = latest - earliest;
  const step = span <= 8 * HOUR ? HOUR : 3 * HOUR;
  const clockOffset = Number.isFinite(epoch) ? (epoch + VIETNAM_UTC_OFFSET) % DAY : 0;
  const start = Math.floor((earliest + clockOffset) / step) * step - clockOffset;
  const end = Math.max(start + step, Math.ceil((latest + clockOffset) / step) * step - clockOffset);
  const ticks = Array.from({ length: Math.round((end - start) / step) }, (_, index) => {
    const time = start + index * step;
    return { time, midnight: (time + clockOffset) % DAY === 0 };
  });
  const days = ticks.filter(({ time, midnight }) => time === start || midnight);
  return {
    start, end, ticks, days,
    minimumWidth: (end - start) / HOUR * MIN_PIXELS_PER_HOUR,
    percent: (seconds: number) => (seconds - start) / (end - start) * 100,
  };
}

function formatClockTime(seconds: number) {
  const minutes = Math.round(seconds / 60);
  const minuteOfDay = ((minutes % 1440) + 1440) % 1440;
  const hours = String(Math.floor(minuteOfDay / 60)).padStart(2, '0');
  const remainder = String(minuteOfDay % 60).padStart(2, '0');
  return `${hours}:${remainder}`;
}

function formatRelativeDay(seconds: number) {
  return `Ngày ${Math.floor(seconds / DAY) + 1}`;
}

function ActivityDetails({ preview, formatTime }: { preview: ActivityPreview; formatTime: (time: number) => string }) {
  const { driver, segment: { item, route } } = preview;
  const leg = useMemo(() => item.legIndex === undefined ? undefined : getScheduledLeg(route, item.legIndex),
    [route, item.legIndex]);
  const range = item.startTimeSec === item.endTimeSec
    ? formatTime(item.startTimeSec)
    : `${formatTime(item.startTimeSec)} – ${formatTime(item.endTimeSec)}`;
  return (
    <>
      <dl className="driver-overview-preview-details">
        <dt>Tài xế / Xe</dt><dd>{driver} · {route.plate_number}</dd>
        <dt>Thời gian</dt><dd>{range}</dd>
        <dt>Thời lượng</dt><dd>{item.durationMinutes.toLocaleString('vi-VN')} phút</dd>
        {leg && <><dt>Điểm đi</dt><dd>{leg.from.name}</dd><dt>Điểm đến</dt><dd>{leg.to.name}</dd></>}
        {item.address && <><dt>Địa điểm</dt><dd>{item.address}</dd></>}
        {item.orderNumber && <><dt>Đơn hàng</dt><dd>{item.orderNumber}</dd></>}
      </dl>
      {leg
        ? (
          <>
            <DriverScheduleLegMap key={`${route.route_id}:${item.legIndex}`} leg={leg} />
            <small>Bản đồ hiển thị toàn chặng giữa hai điểm dừng.</small>
            {item.type === 'TRANSIT' && <p>Phương án này chưa tách thời gian chạy xe và chờ.</p>}
          </>
        )
        : item.notes && <p>{item.notes}</p>}
    </>
  );
}

const noHandoffs: readonly DemoTransferHandoffUI[] = [];

function ScheduleChart({ routes, orders, planningEpochIso, handoffs = noHandoffs }: Omit<OverviewProps, 'planLabel'>) {
  const [preview, setPreview] = useState<ActivityPreview | null>(null);
  const [pinned, setPinned] = useState(false);
  const chart = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const detailId = useId();
  const rows = useMemo(() => makeDriverRows(routes, handoffs, orders), [routes, handoffs, orders]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const epoch = Date.parse(planningEpochIso ?? '') / 1000;
  const axis = makeTimeAxis(routes, epoch);
  if (!axis) return <Empty description="Phương án chưa có mốc giờ để vẽ lịch" />;

  const formatTime = (seconds: number) => Number.isFinite(epoch)
    ? detailTime.format((epoch + seconds) * 1000)
    : `${formatRelativeDay(seconds)} · ${formatClockTime(seconds)}`;
  const describe = ({ item, route }: TimelineItem) => {
    const start = formatTime(item.startTimeSec);
    const time = item.endTimeSec > item.startTimeSec ? `${start} – ${formatTime(item.endTimeSec)}` : start;
    return [item.title, route.plate_number, time, item.address, item.orderNumber].filter(Boolean).join(' · ');
  };
  const hidePreview = () => {
    clearTimeout(timer.current);
    setPinned(false);
    setPreview(null);
  };
  const dismissPreview = () => {
    clearTimeout(timer.current);
    if (!pinned) timer.current = setTimeout(() => setPreview(null), 180);
  };
  const openPreview = (event: MouseEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>,
    segment: TimelineItem, driver: string, activate: boolean) => {
    if (!chart.current || (pinned && !activate)) return;
    clearTimeout(timer.current);
    const target = event.currentTarget.getBoundingClientRect();
    const bounds = chart.current.getBoundingClientRect();
    const next = { segment, driver, left: (target.left + target.right) / 2 - bounds.left,
      top: target.top - bounds.top, height: target.height };
    if (activate) {
      setPinned(true);
      setPreview(next);
    } else {
      timer.current = setTimeout(() => setPreview(next), 200);
    }
  };

  return (
    <>
      <ul className="driver-overview-legend" aria-label="Chú giải lịch tài xế">
        {Object.values(ACTIVITIES).filter(activity => handoffs.length > 0 || activity !== ACTIVITIES.TRANSFER).map(({ label, color }) => (
          <li key={label}><span aria-hidden="true" style={{ background: color }} />{label}</li>
        ))}
      </ul>
      <div className="driver-overview-chart" ref={chart} onKeyDown={event => {
        if (event.key === 'Escape' && preview) {
          event.stopPropagation();
          hidePreview();
        }
      }}>
      <div className="driver-overview-scroll" role="region" aria-label="Sơ đồ lịch theo tài xế" tabIndex={0}
        onScroll={() => { if (!pinned) hidePreview(); }}>
        <div className="driver-overview-grid" style={{ minWidth: `calc(var(--driver-overview-name-width) + ${axis.minimumWidth}px)` }}>
          <div className="driver-overview-row driver-overview-header">
            <div className="driver-overview-name">Tài xế / Xe</div>
            <div className="driver-overview-axis">
              <div className="driver-overview-days" role="group" aria-label="Ngày">
                {axis.days.map(({ time, midnight }, index) => {
                  const end = axis.days[index + 1]?.time ?? axis.end;
                  const date = Number.isFinite(epoch)
                    ? axisDate.format((epoch + time) * 1000)
                    : formatRelativeDay(time);
                  return (
                    <div className={midnight && time !== axis.start ? 'driver-overview-day is-midnight' : 'driver-overview-day'}
                      key={time} style={{ left: `${axis.percent(time)}%`, width: `${axis.percent(end) - axis.percent(time)}%` }}>
                      <span>{date}</span>
                    </div>
                  );
                })}
              </div>
              <div className="driver-overview-hours" role="group" aria-label="Giờ">
                {axis.ticks.map(({ time, midnight }) => (
                  <span className={midnight ? 'is-midnight' : undefined} key={time} style={{ left: `${axis.percent(time)}%` }}>
                    {Number.isFinite(epoch) ? axisTime.format((epoch + time) * 1000) : formatClockTime(time)}
                  </span>
                ))}
              </div>
            </div>
          </div>
          {Array.from(rows, ([key, row]) => (
            <div className="driver-overview-row" key={key}>
              <div className="driver-overview-name">
                <strong>{row.name}</strong>
                <small>{Array.from(row.plates).join(' · ')}</small>
                {Array.from(row.splitLabels, label => <small key={label} style={{ color: '#6025aa', fontWeight: 700 }}>{label}</small>)}
              </div>
              <div className="driver-overview-tracks">
                {axis.ticks.map(({ time, midnight }) => (
                  <span aria-hidden="true" className={midnight ? 'driver-overview-gridline is-midnight' : 'driver-overview-gridline'}
                    key={time} style={{ left: `${axis.percent(time)}%` }} />
                ))}
                {row.tracks.map((track, index) => (
                  <div className="driver-overview-track" key={index}>
                    {track.items.map(segment => {
                      const left = axis.percent(segment.item.startTimeSec);
                      const width = axis.percent(segment.item.endTimeSec) - left;
                      const description = describe(segment);
                      return (
                        <button
                          key={segment.key}
                          type="button"
                          className="driver-overview-segment"
                          style={{ left: `${left}%`, width: `${width}%`, background: segment.activity.color }}
                          aria-label={`${row.name} · ${description}`}
                          aria-pressed={pinned && preview?.segment.key === segment.key}
                          aria-describedby={preview?.segment.key === segment.key ? detailId : undefined}
                          onMouseEnter={event => openPreview(event, segment, row.name, false)}
                          onFocus={event => openPreview(event, segment, row.name, false)}
                          onMouseLeave={dismissPreview}
                          onBlur={dismissPreview}
                          onClick={event => openPreview(event, segment, row.name, true)}
                        />
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
      {preview && (
        <Popover open trigger={[]} placement="bottom" destroyOnHidden
          title={preview.segment.item.title}
          content={(
            <div id={detailId} className="driver-overview-preview" onMouseEnter={() => clearTimeout(timer.current)}
              onMouseLeave={dismissPreview}>
              <ActivityDetails preview={preview} formatTime={formatTime} />
              {pinned && <Button size="small" onClick={hidePreview}>Đóng chi tiết</Button>}
            </div>
          )}>
          <span className="driver-overview-preview-anchor" aria-hidden="true"
            style={{ left: preview.left, top: preview.top, height: preview.height }} />
        </Popover>
      )}
      </div>
      <div className="driver-overview-detail">
        Cuộn ngang để xem thêm giờ. Rê chuột hoặc bấm vào đoạn màu để xem chi tiết.
      </div>
    </>
  );
}

interface OverviewProps {
  orders?: readonly SplitOrderMetaInput[];
  routes: OptimizedRouteUI[];
  planningEpochIso?: string | null;
  planLabel: string;
  handoffs?: readonly DemoTransferHandoffUI[];
}

export function DriverScheduleOverview({ routes, orders, planningEpochIso, planLabel, handoffs }: OverviewProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={<ScheduleOutlined />} onClick={() => setOpen(true)}>
        Tổng quan lịch tài xế
      </Button>
      <Modal
        title={`Tổng quan lịch tài xế · ${planLabel}`}
        open={open}
        onCancel={() => setOpen(false)}
        footer={null}
        width={1200}
        destroyOnHidden
      >
        <ScheduleChart routes={routes} orders={orders} planningEpochIso={planningEpochIso} handoffs={handoffs} />
      </Modal>
    </>
  );
}
