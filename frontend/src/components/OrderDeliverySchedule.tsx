import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type MouseEvent } from 'react';
import {
  Alert,
  Button,
  Empty,
  Input,
  Modal,
  Pagination,
  Popover,
  Select,
  Space,
  Tag,
  Timeline,
  Typography,
} from 'antd';
import { EnvironmentOutlined, UnorderedListOutlined } from '@ant-design/icons';
import type { DemoTransferHandoffUI, FleetOptimizationResultUI } from '../types';
import {
  buildOrderDeliverySchedule,
  deliveryActions,
  formatDurationVi,
  formatOrderScheduleTime,
  formatOrderShortDate,
  getOrderJourneyLegs,
  getSegmentJourneyLeg,
  type DeliveryKind,
  type OrderDelivery,
  type OrderScheduleInput,
  type OrderSegmentType,
  type OrderTimelineSegment,
} from '../utils/orderDeliverySchedule';
import {
  buildSplitOrderSummaries,
  indexSplitStopsByRouteStop,
  type SplitOrderPart,
  type SplitOrderSummary,
} from '../utils/splitOrderSummary';
import { OrderScheduleRouteMap } from './OrderScheduleRouteMap';
import './OrderDeliverySchedule.css';

const HOUR = 3600;
const DAY = 24 * HOUR;
const VIETNAM_UTC_OFFSET = 7 * HOUR;
const MIN_PIXELS_PER_HOUR = 40;

const axisDate = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
});

const axisTime = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const methods: Record<DeliveryKind, { label: string; color?: string }> = {
  DIRECT: { label: 'Giao thẳng', color: 'blue' },
  TRANSFER: { label: 'Trung chuyển', color: 'orange' },
  SPLIT: { label: 'Tách chuyến', color: 'purple' },
  DEFERRED: { label: 'Chờ đợt sau', color: 'gold' },
  UNASSIGNED: { label: 'Chưa xếp lịch', color: 'default' },
};

const filters = [
  { value: 'ALL', label: 'Tất cả đơn' },
  { value: 'LATE_ONLY', label: 'Bị trễ / Quá hạn' },
  { value: 'DIRECT', label: 'Giao thẳng' },
  { value: 'TRANSFER', label: 'Trung chuyển' },
  { value: 'SPLIT', label: 'Tách chuyến' },
  { value: 'DEFERRED', label: 'Chờ đợt sau' },
  { value: 'UNASSIGNED', label: 'Chưa xếp lịch' },
];

type SortMode = 'DEFAULT' | 'LATE_FIRST' | 'ORDERED_ASC' | 'DELIVERY_ASC' | 'NUMBER_ASC';

const sortOptions: Array<{ value: SortMode; label: string }> = [
  { value: 'DEFAULT', label: 'Sắp xếp: Mã đơn A–Z' },
  { value: 'LATE_FIRST', label: 'Trễ / Quá hạn trước' },
  { value: 'ORDERED_ASC', label: 'Ngày đặt cũ nhất' },
  { value: 'DELIVERY_ASC', label: 'Giao xong sớm nhất' },
];

const SEGMENT_COLORS: Record<OrderSegmentType, { label: string; color: string }> = {
  PICKUP: { label: 'Lấy hàng', color: '#0f766e' },
  TRANSIT: { label: 'Đang vận chuyển', color: '#2563eb' },
  DELIVERY: { label: 'Giao hàng', color: '#7c3aed' },
  TRANSFER_OUT: { label: 'Trung chuyển (kho)', color: '#b45309' },
  TRANSFER_IN: { label: 'Trung chuyển (kho)', color: '#b45309' },
  TRANSFER_WAIT: { label: 'Chờ tại kho', color: '#d97706' },
};

type SegmentPreview = {
  order: OrderDelivery;
  segment: OrderTimelineSegment;
  left: number;
  top: number;
  height: number;
};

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

function makeOrderTimeAxis(orders: readonly OrderDelivery[], epochSec: number) {
  let earliest = Infinity;
  let latest = -Infinity;

  for (const order of orders) {
    for (const seg of order.segments) {
      if (Number.isFinite(seg.startTimeSec)) earliest = Math.min(earliest, seg.startTimeSec);
      if (Number.isFinite(seg.endTimeSec)) latest = Math.max(latest, seg.endTimeSec);
    }
  }

  // Fallback axis when all filtered orders are unassigned
  if (!Number.isFinite(earliest)) {
    earliest = 0;
    latest = DAY;
    for (const order of orders) {
      if (order.deadlineSec !== undefined && order.deadlineSec >= -DAY && order.deadlineSec <= 5 * DAY) {
        earliest = Math.min(earliest, order.deadlineSec);
        latest = Math.max(latest, order.deadlineSec);
      }
    }
  } else {
    // Expand slightly to include nearby deadlines (within 24h of the active schedule) so red markers stay visible
    const minAnchor = earliest;
    const maxAnchor = latest;
    for (const order of orders) {
      if (order.deadlineSec !== undefined && order.deadlineSec >= minAnchor - DAY && order.deadlineSec <= maxAnchor + DAY) {
        earliest = Math.min(earliest, order.deadlineSec);
        latest = Math.max(latest, order.deadlineSec);
      }
    }
  }

  const span = Math.max(HOUR, latest - earliest);
  const step = span <= 8 * HOUR ? HOUR : span <= 48 * HOUR ? 3 * HOUR : 6 * HOUR;
  const clockOffset = Number.isFinite(epochSec) ? ((epochSec + VIETNAM_UTC_OFFSET) % DAY + DAY) % DAY : 0;
  const start = Math.floor((earliest + clockOffset) / step) * step - clockOffset;
  const end = Math.max(start + step, Math.ceil((latest + clockOffset) / step) * step - clockOffset);
  const tickCount = Math.max(1, Math.round((end - start) / step));
  const ticks = Array.from({ length: tickCount }, (_, index) => {
    const time = start + index * step;
    return { time, midnight: ((time + clockOffset) % DAY + DAY) % DAY === 0 };
  });
  const days = ticks.filter(({ time, midnight }) => time === start || midnight);
  const pxPerHour = span > 72 * HOUR ? 26 : MIN_PIXELS_PER_HOUR;

  return {
    start,
    end,
    ticks,
    days,
    minimumWidth: Math.max(560, ((end - start) / HOUR) * pxPerHour),
    percent: (seconds: number) => ((seconds - start) / (end - start)) * 100,
  };
}

function renderLatenessBadge(order: OrderDelivery) {
  if (order.lateStatus === 'LATE') {
    return <Tag color="error" style={{ margin: 0 }}>Trễ {formatDurationVi(order.lateSeconds)}</Tag>;
  }
  if (order.lateStatus === 'OVERDUE_UNASSIGNED') {
    return <Tag color="error" style={{ margin: 0 }}>Quá hạn {formatDurationVi(order.lateSeconds)}</Tag>;
  }
  if (order.lateStatus === 'ON_TIME') {
    return <Tag color="success" style={{ margin: 0 }}>Đúng hạn</Tag>;
  }
  if (order.lateStatus === 'PENDING_BEFORE_DEADLINE' && order.remainingToDeadlineSec !== undefined) {
    return <Tag color="warning" style={{ margin: 0 }}>Còn {formatDurationVi(order.remainingToDeadlineSec)}</Tag>;
  }
  return null;
}

function SegmentPopoverDetails({
  preview,
  splitPart,
  epochMs,
  pinned,
  detailId,
  onOpenFullDetails,
  onClose,
}: {
  preview: SegmentPreview;
  splitPart?: SplitOrderPart;
  epochMs: number;
  pinned: boolean;
  detailId: string;
  onOpenFullDetails: () => void;
  onClose: () => void;
}) {
  const { order, segment } = preview;
  const leg = useMemo(() => getSegmentJourneyLeg(segment, order), [segment, order]);
  const formatTime = (sec: number) => formatOrderScheduleTime(sec, epochMs);
  const durationMin = Math.max(0, Math.round((segment.endTimeSec - segment.startTimeSec) / 60));
  const segMeta = SEGMENT_COLORS[segment.type];

  return (
    <div
      id={detailId}
      className={`order-schedule-preview ${leg ? 'has-map' : ''} ${pinned ? 'is-pinned' : ''}`}
    >
      <div className="order-schedule-preview-header">
        <div className="order-schedule-preview-title-group">
          <span
            className="order-schedule-preview-badge"
            style={{ background: segMeta.color }}
          >
            {segMeta.label}
          </span>
          <span className="order-schedule-preview-order">{order.number}</span>
          <Tag color={methods[order.kind].color} className="order-schedule-kind-tag">
            {methods[order.kind].label}
          </Tag>
          {splitPart && (
            <Tag color="purple" className="order-schedule-kind-tag">
              Phần {splitPart.partIndex}/{splitPart.partTotal}
              {splitPart.isFinalDelivery ? ' · Giao cuối' : ''}
            </Tag>
          )}
        </div>
        {renderLatenessBadge(order)}
      </div>

      <div className="order-schedule-preview-body">
        <div>
          <dl className="order-schedule-preview-details">
            {segment.route && (
              <>
                <dt>Xe / Tài xế</dt>
                <dd>
                  <strong>{segment.route.plate_number || 'Chưa rõ xe'}</strong>
                  {segment.route.driver_name ? ` · ${segment.route.driver_name}` : ''}
                </dd>
              </>
            )}
            <dt>Thời gian</dt>
            <dd>
              {formatTime(segment.startTimeSec)}
              {segment.endTimeSec > segment.startTimeSec ? ` – ${formatTime(segment.endTimeSec)}` : ''}
              {durationMin > 0 ? ` (${durationMin.toLocaleString('vi-VN')} phút)` : ''}
            </dd>
            {segment.fromLocationName && segment.toLocationName && (
              <>
                <dt>Chặng</dt>
                <dd>
                  <div className="order-schedule-preview-route-path">
                    <span className="order-schedule-preview-route-stop">
                      <span className="order-schedule-preview-dot is-from" />
                      <span>{segment.fromLocationName}</span>
                    </span>
                    <span className="order-schedule-preview-route-stop">
                      <span className="order-schedule-preview-dot is-to" />
                      <span>{segment.toLocationName}</span>
                    </span>
                  </div>
                </dd>
              </>
            )}
            {segment.locationName && !segment.fromLocationName && (
              <>
                <dt>Địa điểm</dt>
                <dd>{segment.locationName}</dd>
              </>
            )}
            {segment.packageCount !== undefined && segment.packageCount > 0 && (
              <>
                <dt>Số kiện</dt>
                <dd>{segment.packageCount} kiện</dd>
              </>
            )}
            {(order.orderedAtSec !== undefined || order.deadlineSec !== undefined) && (
              <>
                <dt>Đặt / Hạn</dt>
                <dd>
                  {order.orderedAtSec !== undefined ? formatTime(order.orderedAtSec) : '—'}
                  {' · Hạn '}
                  {order.deadlineSec !== undefined ? formatTime(order.deadlineSec) : '—'}
                </dd>
              </>
            )}
            {order.lateStatus === 'LATE' && (
              <>
                <dt>Mức trễ</dt>
                <dd style={{ color: '#dc2626', fontWeight: 600 }}>
                  Trễ {formatDurationVi(order.lateSeconds)}
                </dd>
              </>
            )}
          </dl>
          {segment.handoff && segment.type === 'TRANSFER_WAIT' && (
            <Typography.Paragraph style={{ margin: '8px 0 0', fontSize: 12 }}>
              Sẵn sàng để xe sau nhận lúc <strong>{formatTime(segment.handoff.ready_sec)}</strong>
            </Typography.Paragraph>
          )}
        </div>

        {leg && (
          <div className="order-schedule-preview-map-col">
            <OrderScheduleRouteMap
              key={`${order.id}:${leg.key}`}
              legs={[leg]}
              height={210}
              interactive={pinned}
              showControls={pinned}
            />
          </div>
        )}
      </div>

      <div className="order-schedule-preview-footer">
        {pinned ? (
          <>
            <Button
              size="small"
              type="link"
              style={{ padding: 0, height: 'auto' }}
              icon={<EnvironmentOutlined aria-hidden="true" />}
              onClick={onOpenFullDetails}
            >
              Mở lịch &amp; Bản đồ toàn đơn
            </Button>
            <Button size="small" onClick={onClose}>
              Đóng chi tiết
            </Button>
          </>
        ) : (
          <span>Bấm vào đoạn màu để ghim và thao tác trên bản đồ chặng.</span>
        )}
      </div>
    </div>
  );
}

function DeliveryDetails({
  order,
  splitSummary,
  epochMs,
  onClose,
}: {
  order: OrderDelivery;
  splitSummary?: SplitOrderSummary;
  epochMs: number;
  onClose: () => void;
}) {
  const time = (seconds: number) => formatOrderScheduleTime(seconds, epochMs);
  const legs = useMemo(() => getOrderJourneyLegs(order), [order]);
  const splitStopLookup = useMemo(
    () => indexSplitStopsByRouteStop(splitSummary ? [splitSummary] : []),
    [splitSummary],
  );

  return (
    <section
      className="order-schedule-detail-drawer"
      aria-label={`Các chặng của đơn ${order.number}`}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 8, flexWrap: 'wrap' }}>
        <Space wrap size={8}>
          <Typography.Text strong style={{ fontSize: 14 }}>
            <EnvironmentOutlined /> Chi tiết hành trình đơn {order.number}
          </Typography.Text>
          <Tag color={methods[order.kind].color}>{methods[order.kind].label}</Tag>
          {renderLatenessBadge(order)}
        </Space>
        <Button size="small" onClick={onClose}>Thu gọn</Button>
      </div>

      {order.unassignedReason && (
        <Alert
          type={order.lateStatus === 'OVERDUE_UNASSIGNED' ? 'error' : 'warning'}
          showIcon
          style={{ marginBottom: 12 }}
          message={order.kind === 'DEFERRED' ? 'Đơn chờ đợt điều phối tiếp theo' : 'Đơn chưa được xếp vào chuyến'}
          description={order.unassignedReason}
        />
      )}

      {splitSummary && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 12, borderColor: '#ddd6fe', background: '#faf5ff' }}
          message={`Đơn được tách thành ${splitSummary.partCount} phần trên ${splitSummary.distinctVehicleCount} xe`}
          description={
            <Space direction="vertical" size={4} style={{ width: '100%' }}>
              {splitSummary.parts.map((part) => (
                <div key={part.key} style={{ fontSize: 12 }}>
                  <Tag color="purple" style={{ margin: '0 6px 0 0' }}>
                    Phần {part.partIndex}/{part.partTotal}
                  </Tag>
                  <strong>
                    {part.packageCount} kiện
                    {part.packageSharePercent !== null ? ` (${part.packageSharePercent}%)` : ''}
                  </strong>
                  {' · '}
                  {part.plateNumber}
                  {part.driverName ? ` (${part.driverName})` : ''}
                  {' · '}
                  {part.pickupLocationName} → {part.deliveryLocationName} ({time(part.deliveryDepartureSec)})
                  {part.isFinalDelivery && (
                    <Tag
                      color={splitSummary.lateSeconds > 0 ? 'error' : 'cyan'}
                      style={{ margin: '0 0 0 6px' }}
                    >
                      {splitSummary.lateSeconds > 0 ? 'Giao cuối · Mốc tính trễ' : 'Giao cuối'}
                    </Tag>
                  )}
                </div>
              ))}
            </Space>
          }
        />
      )}

      <div className="order-schedule-detail-facts">
        <div>
          <span className="order-schedule-detail-fact-label">Ngày đặt</span>
          <span className="order-schedule-detail-fact-value">
            {order.orderedAtSec !== undefined ? time(order.orderedAtSec) : 'Chưa có dữ liệu'}
          </span>
        </div>
        <div>
          <span className="order-schedule-detail-fact-label">
            {order.deadlineBasis === 'GRACE_DAYS' && order.graceDaysUsed !== undefined
              ? `Mốc bắt đầu trễ (+${order.graceDaysUsed} ngày ân hạn)`
              : 'Hạn giao dự kiến'}
          </span>
          <span className="order-schedule-detail-fact-value">
            {order.deadlineSec !== undefined ? time(order.deadlineSec) : 'Chưa thiết lập'}
          </span>
        </div>
        <div>
          <span className="order-schedule-detail-fact-label">Lấy hàng dự kiến</span>
          <span className="order-schedule-detail-fact-value">
            {order.firstPickup !== undefined ? time(order.firstPickup) : 'Chưa xếp lịch'}
          </span>
        </div>
        <div>
          <span className="order-schedule-detail-fact-label">Giao xong dự kiến</span>
          <span className="order-schedule-detail-fact-value">
            {order.finalDelivery !== undefined ? time(order.finalDelivery) : 'Chưa xếp lịch'}
          </span>
        </div>
        <div>
          <span className="order-schedule-detail-fact-label">Tình trạng hạn giao</span>
          <span
            className={`order-schedule-detail-fact-value ${
              order.lateStatus === 'LATE' || order.lateStatus === 'OVERDUE_UNASSIGNED'
                ? 'is-late'
                : order.lateStatus === 'ON_TIME'
                  ? 'is-ontime'
                  : ''
            }`}
          >
            {order.lateStatus === 'LATE'
              ? `Trễ ${formatDurationVi(order.lateSeconds)}`
              : order.lateStatus === 'OVERDUE_UNASSIGNED'
                ? `Đã quá hạn ${formatDurationVi(order.lateSeconds)} (chưa xếp)`
                : order.lateStatus === 'ON_TIME'
                  ? order.earlySeconds !== undefined && order.earlySeconds > 0
                    ? `Đúng hạn (sớm ${formatDurationVi(order.earlySeconds)})`
                    : 'Đúng hạn'
                  : order.lateStatus === 'PENDING_BEFORE_DEADLINE' && order.remainingToDeadlineSec !== undefined
                    ? `Chưa xếp · còn ${formatDurationVi(order.remainingToDeadlineSec)} tới hạn`
                    : 'Chưa đủ dữ liệu hạn giao'}
          </span>
        </div>
      </div>

      <div className="order-schedule-detail-grid">
        <div>
          <OrderScheduleRouteMap
            key={`detail-map:${order.id}`}
            legs={legs}
            height={270}
            interactive
            showControls
          />
        </div>
        <div>
          {order.events.length > 0 ? (
            <Timeline
              items={order.events.map(({ key, route, stop, stopIndex, action, handoff }) => {
                const splitEntry = splitStopLookup.get(`${route.route_id}:${stopIndex}`);
                return {
                  key,
                  color: handoff ? 'orange' : action === 'DELIVERY' ? 'green' : 'blue',
                  children: (
                    <Space direction="vertical" size={2}>
                      <Space size={6} wrap>
                        <Typography.Text strong>
                          {deliveryActions[action]} · {stop.location_name}
                        </Typography.Text>
                        {splitEntry && (
                          <Tag color="purple" style={{ margin: 0, fontSize: 11 }}>
                            Phần {splitEntry.part.partIndex}/{splitEntry.part.partTotal}
                          </Tag>
                        )}
                        {splitEntry?.role === 'DELIVERY' && splitEntry.part.isFinalDelivery && (
                          <Tag color="cyan" style={{ margin: 0, fontSize: 11 }}>
                            Giao cuối
                          </Tag>
                        )}
                      </Space>
                      <Typography.Text>
                        {route.plate_number || 'Chưa rõ xe'}
                        {route.driver_name && ` · ${route.driver_name}`}
                        {' · '}
                        {stop.stop_type === 'PICKUP' ? stop.items_loaded.length : stop.items_unloaded.length} kiện
                      </Typography.Text>
                      <Typography.Text type="secondary">
                        {time(stop.arrival_time_sec)}
                        {stop.departure_time_sec > stop.arrival_time_sec && ` → ${time(stop.departure_time_sec)}`}
                      </Typography.Text>
                      {action === 'TRANSFER_OUT' && handoff && (
                        <Typography.Text>
                          Sẵn sàng để xe sau nhận lúc {time(handoff.ready_sec)}
                        </Typography.Text>
                      )}
                    </Space>
                  ),
                };
              })}
            />
          ) : (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                order.pickupAddress || order.deliveryAddress
                  ? `Chưa có chuyến xe nào nhận đơn này (${order.pickupAddress || '—'} → ${order.deliveryAddress || '—'}).`
                  : 'Chưa có chặng di chuyển nào cho đơn này.'
              }
            />
          )}
        </div>
      </div>
    </section>
  );
}

interface Props {
  result: FleetOptimizationResultUI;
  orders: readonly OrderScheduleInput[];
  handoffs: readonly DemoTransferHandoffUI[];
  planningEpochIso?: string | null;
  deliveryGraceDays?: number | null;
  planLabel: string;
}

function DeliveryTimelineBoard({
  result,
  orders,
  handoffs,
  planningEpochIso,
  deliveryGraceDays,
}: Omit<Props, 'planLabel'>) {
  const [keyword, setKeyword] = useState('');
  const [method, setMethod] = useState('ALL');
  const [sortMode, setSortMode] = useState<SortMode>('DEFAULT');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [expandedId, setExpandedId] = useState<string>();
  const [preview, setPreview] = useState<SegmentPreview | null>(null);
  const [pinned, setPinned] = useState(false);

  const chartRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout>>();
  const hoveredKeyRef = useRef<string | null>(null);
  const detailId = useId();
  useEffect(() => () => clearTimeout(timerRef.current), []);

  const schedule = useMemo(
    () =>
      buildOrderDeliverySchedule(result, orders, handoffs, {
        planningEpochIso,
        deliveryGraceDays,
      }),
    [result, orders, handoffs, planningEpochIso, deliveryGraceDays],
  );

  const splitSummaryByOrder = useMemo(() => {
    const summaries = buildSplitOrderSummaries(result.routes, orders, handoffs, {
      planningEpochIso,
      deliveryGraceDays,
    });
    return new Map(summaries.map((item) => [item.orderId, item]));
  }, [result.routes, orders, handoffs, planningEpochIso, deliveryGraceDays]);

  const splitStopLookup = useMemo(
    () => indexSplitStopsByRouteStop([...splitSummaryByOrder.values()]),
    [splitSummaryByOrder],
  );

  const epochMs = Date.parse(planningEpochIso ?? '');
  const epochSec = epochMs / 1000;

  const stats = useMemo(() => {
    let scheduled = 0;
    let onTime = 0;
    let late = 0;
    let unscheduled = 0;
    for (const order of schedule) {
      if (order.kind === 'DEFERRED' || order.kind === 'UNASSIGNED') unscheduled += 1;
      else scheduled += 1;
      if (order.lateStatus === 'ON_TIME') onTime += 1;
      if (order.lateStatus === 'LATE' || order.lateStatus === 'OVERDUE_UNASSIGNED') late += 1;
    }
    return { scheduled, onTime, late, unscheduled };
  }, [schedule]);

  const filtered = useMemo(() => {
    const term = keyword.trim().toLocaleLowerCase('vi');
    const matched = schedule.filter(order => {
      const matchesFilter =
        method === 'ALL' ||
        (method === 'LATE_ONLY'
          ? order.lateStatus === 'LATE' || order.lateStatus === 'OVERDUE_UNASSIGNED'
          : order.kind === method);
      if (!matchesFilter) return false;
      if (!term) return true;
      return (
        order.number.toLocaleLowerCase('vi').includes(term) ||
        order.id.toLocaleLowerCase('vi').includes(term) ||
        (order.pickupAddress ?? '').toLocaleLowerCase('vi').includes(term) ||
        (order.deliveryAddress ?? '').toLocaleLowerCase('vi').includes(term)
      );
    });

    if (sortMode === 'LATE_FIRST') {
      return [...matched].sort((a, b) => {
        const aLate = a.lateStatus === 'LATE' || a.lateStatus === 'OVERDUE_UNASSIGNED' ? 1 : 0;
        const bLate = b.lateStatus === 'LATE' || b.lateStatus === 'OVERDUE_UNASSIGNED' ? 1 : 0;
        if (aLate !== bLate) return bLate - aLate;
        if (a.lateSeconds !== b.lateSeconds) return b.lateSeconds - a.lateSeconds;
        const aUn = a.kind === 'DEFERRED' || a.kind === 'UNASSIGNED' ? 1 : 0;
        const bUn = b.kind === 'DEFERRED' || b.kind === 'UNASSIGNED' ? 1 : 0;
        if (aUn !== bUn) return bUn - aUn;
        return a.number.localeCompare(b.number, 'vi', { numeric: true });
      });
    }
    if (sortMode === 'ORDERED_ASC') {
      return [...matched].sort(
        (a, b) =>
          (a.orderedAtSec ?? Number.POSITIVE_INFINITY) - (b.orderedAtSec ?? Number.POSITIVE_INFINITY) ||
          a.number.localeCompare(b.number, 'vi', { numeric: true }),
      );
    }
    if (sortMode === 'DELIVERY_ASC') {
      return [...matched].sort(
        (a, b) =>
          (a.finalDelivery ?? Number.POSITIVE_INFINITY) - (b.finalDelivery ?? Number.POSITIVE_INFINITY) ||
          a.number.localeCompare(b.number, 'vi', { numeric: true }),
      );
    }
    return matched;
  }, [schedule, keyword, method, sortMode]);

  const currentPage = Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize)));
  const pagedOrders = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filtered.slice(start, start + pageSize);
  }, [filtered, currentPage, pageSize]);

  const axis = useMemo(() => makeOrderTimeAxis(pagedOrders.length > 0 ? pagedOrders : schedule, epochSec), [pagedOrders, schedule, epochSec]);

  const emptyMessage =
    method === 'TRANSFER' && handoffs.length === 0
      ? 'Phương án đang xem chưa có dữ liệu bàn giao qua kho.'
      : 'Không tìm thấy đơn phù hợp';

  const hidePreview = () => {
    clearTimeout(timerRef.current);
    hoveredKeyRef.current = null;
    setPinned(false);
    setPreview(null);
  };

  const dismissPreview = (segmentKey?: string) => {
    clearTimeout(timerRef.current);
    if (segmentKey && hoveredKeyRef.current === segmentKey) {
      hoveredKeyRef.current = null;
    }
    if (!pinned) {
      timerRef.current = setTimeout(() => {
        if (!hoveredKeyRef.current) setPreview(null);
      }, 110);
    }
  };

  const openPreview = (
    event: MouseEvent<HTMLButtonElement> | FocusEvent<HTMLButtonElement>,
    order: OrderDelivery,
    segment: OrderTimelineSegment,
    activate: boolean,
  ) => {
    if (!chartRef.current || (pinned && !activate)) return;
    if (!activate && hoveredKeyRef.current === segment.key && preview?.segment.key === segment.key) {
      clearTimeout(timerRef.current);
      return;
    }
    clearTimeout(timerRef.current);
    hoveredKeyRef.current = segment.key;
    const target = event.currentTarget.getBoundingClientRect();
    const bounds = chartRef.current.getBoundingClientRect();
    const scrollBounds = scrollRef.current?.getBoundingClientRect() ?? bounds;
    const visibleLeft = Math.max(target.left, scrollBounds.left + 12);
    const visibleRight = Math.min(target.right, scrollBounds.right - 12);
    const anchorCenterX =
      visibleRight >= visibleLeft
        ? (visibleLeft + visibleRight) / 2
        : (target.left + target.right) / 2;
    const next: SegmentPreview = {
      order,
      segment,
      left: anchorCenterX - bounds.left,
      top: target.top - bounds.top,
      height: target.height,
    };
    if (activate) {
      setPinned(true);
      setPreview(next);
    } else {
      timerRef.current = setTimeout(() => {
        if (hoveredKeyRef.current === segment.key) {
          setPreview(next);
        }
      }, 120);
    }
  };

  const clampPct = (value: number) => Math.max(0, Math.min(100, value));

  const unscheduledFilterKey = schedule.some(o => o.kind === 'DEFERRED') ? 'DEFERRED' : 'UNASSIGNED';

  return (
    <div className="order-schedule-board">
      <div className="order-schedule-summary">
        <button
          type="button"
          className={`order-schedule-kpi is-blue ${method === 'ALL' ? 'is-active' : ''}`}
          onClick={() => {
            setMethod('ALL');
            setPage(1);
            setExpandedId(undefined);
            hidePreview();
          }}
        >
          <span className="order-schedule-kpi-label">Đã xếp lịch</span>
          <span className="order-schedule-kpi-value">{stats.scheduled}</span>
        </button>

        {stats.onTime > 0 && (
          <button
            type="button"
            className="order-schedule-kpi is-green"
            onClick={() => {
              setMethod('ALL');
              setSortMode('DELIVERY_ASC');
              setPage(1);
              setExpandedId(undefined);
              hidePreview();
            }}
          >
            <span className="order-schedule-kpi-label">Đúng hạn</span>
            <span className="order-schedule-kpi-value">{stats.onTime}</span>
          </button>
        )}

        <button
          type="button"
          disabled={stats.late === 0}
          className={`order-schedule-kpi is-red ${method === 'LATE_ONLY' ? 'is-active' : ''}`}
          onClick={() => {
            if (stats.late > 0) {
              setMethod(current => (current === 'LATE_ONLY' ? 'ALL' : 'LATE_ONLY'));
              setPage(1);
              setExpandedId(undefined);
              hidePreview();
            }
          }}
        >
          <span className="order-schedule-kpi-label">Bị trễ / Quá hạn</span>
          <span className="order-schedule-kpi-value">{stats.late}</span>
        </button>

        <button
          type="button"
          disabled={stats.unscheduled === 0}
          className={`order-schedule-kpi is-amber ${method === 'DEFERRED' || method === 'UNASSIGNED' ? 'is-active' : ''}`}
          onClick={() => {
            if (stats.unscheduled > 0) {
              setMethod(current =>
                current === 'DEFERRED' || current === 'UNASSIGNED' ? 'ALL' : unscheduledFilterKey,
              );
              setPage(1);
              setExpandedId(undefined);
              hidePreview();
            }
          }}
        >
          <span className="order-schedule-kpi-label">Chưa giao / Chờ đợt sau</span>
          <span className="order-schedule-kpi-value">{stats.unscheduled}</span>
        </button>
      </div>

      <div className="order-schedule-controls-card">
        <div className="order-schedule-toolbar">
          <Input.Search
            type="search"
            aria-label="Tìm mã đơn"
            placeholder="Tìm mã đơn hoặc địa điểm..."
            value={keyword}
            allowClear
            style={{ flex: '1 1 220px', maxWidth: 300 }}
            onChange={event => {
              setKeyword(event.target.value);
              setPage(1);
              setExpandedId(undefined);
              hidePreview();
            }}
          />
          <Select
            aria-label="Lọc cách giao"
            value={method}
            options={filters}
            style={{ minWidth: 175 }}
            onChange={value => {
              setMethod(value);
              setPage(1);
              setExpandedId(undefined);
              hidePreview();
            }}
          />
          <Select
            aria-label="Sắp xếp đơn"
            value={sortMode}
            options={sortOptions}
            style={{ minWidth: 195 }}
            onChange={value => {
              setSortMode(value);
              setPage(1);
              hidePreview();
            }}
          />
          <span className="order-schedule-count-pill">
            {filtered.length} / {schedule.length} đơn
          </span>
        </div>

        <ul className="order-schedule-legend" aria-label="Chú giải lịch giao đơn">
          <li><span className="order-schedule-legend-swatch" style={{ background: SEGMENT_COLORS.PICKUP.color }} />Lấy hàng</li>
          <li><span className="order-schedule-legend-swatch" style={{ background: SEGMENT_COLORS.TRANSIT.color }} />Đang vận chuyển</li>
          <li><span className="order-schedule-legend-swatch" style={{ background: SEGMENT_COLORS.DELIVERY.color }} />Giao hàng</li>
          {handoffs.length > 0 && (
            <>
              <li><span className="order-schedule-legend-swatch" style={{ background: SEGMENT_COLORS.TRANSFER_OUT.color }} />Trung chuyển</li>
              <li><span className="order-schedule-legend-swatch" style={{ background: SEGMENT_COLORS.TRANSFER_WAIT.color }} />Chờ tại kho</li>
            </>
          )}
          <li><span className="order-schedule-legend-swatch is-overdue" />Vượt hạn (bị trễ)</li>
          <li><span className="order-schedule-legend-swatch is-dashed" />Chờ đợt sau / Chưa xếp</li>
          <li><span className="order-schedule-legend-swatch is-pin" />Ngày đặt</li>
          <li><span className="order-schedule-legend-swatch is-deadline" />Mốc bắt đầu trễ</li>
        </ul>
      </div>

      {pagedOrders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={emptyMessage} />
      ) : (
        <div
          className="order-schedule-chart"
          ref={chartRef}
          onKeyDown={event => {
            if (event.key === 'Escape' && preview) {
              event.stopPropagation();
              hidePreview();
            }
          }}
        >
          <div
            ref={scrollRef}
            className="order-schedule-scroll"
            role="region"
            aria-label="Sơ đồ lịch giao theo đơn"
            tabIndex={0}
            onScroll={() => {
              if (!pinned) hidePreview();
            }}
          >
            <div
              className="order-schedule-grid"
              style={{ minWidth: `calc(var(--order-schedule-name-width) + ${axis.minimumWidth}px)` }}
            >
              <div className="order-schedule-row order-schedule-header">
                <div className="order-schedule-name">Đơn hàng / Hạn giao</div>
                <div className="order-schedule-axis">
                  <div className="order-schedule-days" role="group" aria-label="Ngày">
                    {axis.days.map(({ time, midnight }, index) => {
                      const end = axis.days[index + 1]?.time ?? axis.end;
                      const date = Number.isFinite(epochSec)
                        ? axisDate.format((epochSec + time) * 1000)
                        : formatRelativeDay(time);
                      return (
                        <div
                          className={midnight && time !== axis.start ? 'order-schedule-day is-midnight' : 'order-schedule-day'}
                          key={time}
                          style={{
                            left: `${axis.percent(time)}%`,
                            width: `${axis.percent(end) - axis.percent(time)}%`,
                          }}
                        >
                          <span>{date}</span>
                        </div>
                      );
                    })}
                  </div>
                  <div className="order-schedule-hours" role="group" aria-label="Giờ">
                    {axis.ticks.map(({ time, midnight }) => (
                      <span
                        className={midnight ? 'is-midnight' : undefined}
                        key={time}
                        style={{ left: `${axis.percent(time)}%` }}
                      >
                        {Number.isFinite(epochSec)
                          ? axisTime.format((epochSec + time) * 1000)
                          : formatClockTime(time)}
                      </span>
                    ))}
                  </div>
                </div>
              </div>

              {pagedOrders.map(order => {
                const isExpanded = expandedId === order.id;
                const isUnassigned = order.kind === 'DEFERRED' || order.kind === 'UNASSIGNED';
                const isLate = order.lateStatus === 'LATE' || order.lateStatus === 'OVERDUE_UNASSIGNED';
                const splitSummary = splitSummaryByOrder.get(order.id);

                const orderedInAxis =
                  order.orderedAtSec !== undefined &&
                  order.orderedAtSec >= axis.start &&
                  order.orderedAtSec <= axis.end;
                const orderedBeforeAxis =
                  order.orderedAtSec !== undefined && order.orderedAtSec < axis.start;

                const deadlineInAxis =
                  order.deadlineSec !== undefined &&
                  order.deadlineSec >= axis.start &&
                  order.deadlineSec <= axis.end;
                const deadlineBeforeAxis =
                  order.deadlineSec !== undefined && order.deadlineSec < axis.start;
                const deadlineAfterAxis =
                  order.deadlineSec !== undefined && order.deadlineSec > axis.end;

                const overdueStartSec =
                  order.lateStatus === 'LATE' && order.deadlineSec !== undefined && order.finalDelivery !== undefined
                    ? Math.max(axis.start, order.firstPickup ?? order.deadlineSec, order.deadlineSec)
                    : undefined;
                const overdueEndSec =
                  order.lateStatus === 'LATE' && order.finalDelivery !== undefined
                    ? Math.min(axis.end, order.finalDelivery)
                    : undefined;

                return (
                  <div
                    key={order.id}
                    className={`order-schedule-row-wrap ${isLate ? 'is-late' : ''} ${isUnassigned ? 'is-unassigned' : ''}`}
                  >
                    <div className="order-schedule-row">
                      <div className="order-schedule-name">
                        <div className="order-schedule-name-top">
                          <span className="order-schedule-number" title={order.number}>
                            {order.number}
                          </span>
                          <Tag color={methods[order.kind].color} className="order-schedule-kind-tag">
                            {methods[order.kind].label}
                          </Tag>
                        </div>
                        <div className="order-schedule-meta-line">
                          {order.orderedAtSec !== undefined && (
                            <>Đặt: {formatOrderShortDate(order.orderedAtSec, epochMs)}</>
                          )}
                          {order.deadlineSec !== undefined && (
                            <>
                              {order.orderedAtSec !== undefined ? ' · ' : ''}
                              Hạn: {formatOrderShortDate(order.deadlineSec, epochMs)}
                            </>
                          )}
                          {order.finalDelivery !== undefined && (
                            <>
                              {(order.orderedAtSec !== undefined || order.deadlineSec !== undefined) ? ' · ' : ''}
                              Giao: {formatOrderScheduleTime(order.finalDelivery, epochMs)}
                            </>
                          )}
                          {splitSummary && (
                            <div>
                              Tách {splitSummary.partCount} xe:{' '}
                              {splitSummary.parts
                                .map((part) => `${part.plateNumber} (${part.packageCount}k)`)
                                .join(' + ')}
                            </div>
                          )}
                        </div>
                        <div className="order-schedule-name-actions">
                          {renderLatenessBadge(order)}
                          <Button
                            type="link"
                            size="small"
                            className="order-schedule-detail-btn"
                            icon={<EnvironmentOutlined aria-hidden="true" />}
                            aria-label={`Xem lịch ${order.number}`}
                            aria-expanded={isExpanded}
                            onClick={() => {
                              hidePreview();
                              setExpandedId(current => (current === order.id ? undefined : order.id));
                            }}
                          >
                            {isExpanded ? 'Thu gọn' : 'Xem lịch & Bản đồ'}
                          </Button>
                        </div>
                      </div>

                      <div className="order-schedule-tracks">
                        {axis.ticks.map(({ time, midnight }) => (
                          <span
                            aria-hidden="true"
                            className={midnight ? 'order-schedule-gridline is-midnight' : 'order-schedule-gridline'}
                            key={time}
                            style={{ left: `${axis.percent(time)}%` }}
                          />
                        ))}

                        {(orderedBeforeAxis || deadlineBeforeAxis || deadlineAfterAxis) && (
                          <div className="order-schedule-edge-badges">
                            {orderedBeforeAxis && order.orderedAtSec !== undefined && (
                              <span className="order-schedule-edge-badge is-ordered">
                                ← Đặt {formatOrderShortDate(order.orderedAtSec, epochMs)}
                              </span>
                            )}
                            {deadlineBeforeAxis && order.deadlineSec !== undefined && (
                              <span className="order-schedule-edge-badge is-deadline">
                                ← Hạn trễ {formatOrderShortDate(order.deadlineSec, epochMs)}
                              </span>
                            )}
                            {deadlineAfterAxis && order.deadlineSec !== undefined && (
                              <span className="order-schedule-edge-badge is-deadline">
                                Hạn trễ {formatOrderShortDate(order.deadlineSec, epochMs)} →
                              </span>
                            )}
                          </div>
                        )}

                        {orderedInAxis && order.orderedAtSec !== undefined && (
                          <div
                            className="order-schedule-marker-line is-ordered"
                            style={{ left: `${clampPct(axis.percent(order.orderedAtSec))}%` }}
                          >
                            <span className="order-schedule-marker-tag is-ordered">
                              Đặt {formatOrderShortDate(order.orderedAtSec, epochMs)}
                            </span>
                          </div>
                        )}

                        {deadlineInAxis && order.deadlineSec !== undefined && (() => {
                          const deadlinePct = clampPct(axis.percent(order.deadlineSec));
                          const suppressTag = orderedBeforeAxis && deadlinePct < 14;
                          return (
                            <div
                              className="order-schedule-marker-line is-deadline"
                              style={{ left: `${deadlinePct}%` }}
                            >
                              {!suppressTag && (
                                <span className="order-schedule-marker-tag is-deadline">
                                  Hạn {formatOrderShortDate(order.deadlineSec, epochMs)}
                                </span>
                              )}
                            </div>
                          );
                        })()}

                        {isUnassigned ? (
                          <button
                            type="button"
                            className={`order-schedule-unassigned-bar ${order.lateStatus === 'OVERDUE_UNASSIGNED' ? 'is-overdue' : ''}`}
                            onClick={() => {
                              hidePreview();
                              setExpandedId(current => (current === order.id ? undefined : order.id));
                            }}
                          >
                            <strong>{methods[order.kind].label}:</strong>
                            <span>{order.unassignedReason || 'Chưa được xếp vào chuyến'}</span>
                            {order.lateStatus === 'OVERDUE_UNASSIGNED' && (
                              <strong>· Quá hạn {formatDurationVi(order.lateSeconds)}</strong>
                            )}
                          </button>
                        ) : (
                          order.tracks.map((track, trackIdx) => (
                            <div className="order-schedule-track" key={trackIdx}>
                              {trackIdx === 0 &&
                                overdueStartSec !== undefined &&
                                overdueEndSec !== undefined &&
                                overdueEndSec > overdueStartSec && (
                                  <div
                                    aria-hidden="true"
                                    className="order-schedule-overdue-bar"
                                    style={{
                                      left: `${clampPct(axis.percent(overdueStartSec))}%`,
                                      width: `${Math.max(0.5, clampPct(axis.percent(overdueEndSec)) - clampPct(axis.percent(overdueStartSec)))}%`,
                                    }}
                                  />
                                )}

                              {track.segments.map(segment => {
                                const left = clampPct(axis.percent(segment.startTimeSec));
                                const right = clampPct(axis.percent(segment.endTimeSec));
                                const width = Math.max(0.5, right - left);
                                const color = SEGMENT_COLORS[segment.type].color;
                                return (
                                  <button
                                    key={segment.key}
                                    type="button"
                                    className={`order-schedule-segment ${segment.type === 'TRANSFER_WAIT' ? 'is-transfer-wait' : ''}`}
                                    style={{
                                      left: `${left}%`,
                                      width: `${width}%`,
                                      background: segment.type === 'TRANSFER_WAIT' ? undefined : color,
                                    }}
                                    aria-label={`${order.number} · ${segment.title}`}
                                    aria-pressed={pinned && preview?.segment.key === segment.key}
                                    aria-describedby={preview?.segment.key === segment.key ? detailId : undefined}
                                    onMouseEnter={event => openPreview(event, order, segment, false)}
                                    onFocus={event => openPreview(event, order, segment, false)}
                                    onMouseLeave={() => dismissPreview(segment.key)}
                                    onBlur={() => dismissPreview(segment.key)}
                                    onClick={event => openPreview(event, order, segment, true)}
                                  />
                                );
                              })}

                              {trackIdx === 0 && order.lateStatus === 'LATE' && order.finalDelivery !== undefined && (() => {
                                const deliveryPct = clampPct(axis.percent(order.finalDelivery));
                                return (
                                  <span
                                    className={`order-schedule-late-pill ${deliveryPct > 84 ? 'is-left' : ''}`}
                                    style={{ left: `${deliveryPct}%` }}
                                  >
                                    Trễ {formatDurationVi(order.lateSeconds)}
                                  </span>
                                );
                              })()}
                            </div>
                          ))
                        )}
                      </div>
                    </div>

                    {isExpanded && (
                      <DeliveryDetails
                        order={order}
                        splitSummary={splitSummary}
                        epochMs={epochMs}
                        onClose={() => setExpandedId(undefined)}
                      />
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {preview && (
            <Popover
              open
              trigger={[]}
              placement="top"
              zIndex={1060}
              rootClassName={pinned ? 'order-schedule-popover-pinned' : 'order-schedule-popover-hover'}
              destroyOnHidden
              title={null}
              content={
                <SegmentPopoverDetails
                  preview={preview}
                  splitPart={
                    preview.segment.route
                      ? (
                          splitStopLookup.get(
                            `${preview.segment.route.route_id}:${preview.segment.toStopIndex ?? preview.segment.fromStopIndex ?? -1}`,
                          )?.part ??
                          splitStopLookup.get(
                            `${preview.segment.route.route_id}:${preview.segment.fromStopIndex ?? -1}`,
                          )?.part
                        )
                      : undefined
                  }
                  epochMs={epochMs}
                  pinned={pinned}
                  detailId={detailId}
                  onOpenFullDetails={() => {
                    const targetOrderId = preview.order.id;
                    hidePreview();
                    setExpandedId(targetOrderId);
                  }}
                  onClose={hidePreview}
                />
              }
            >
              <span
                className="order-schedule-preview-anchor"
                aria-hidden="true"
                style={{ left: preview.left, top: preview.top, height: preview.height }}
              />
            </Popover>
          )}
        </div>
      )}

      <div className="order-schedule-footer-hint">
        <span>
          Cuộn ngang để xem thêm giờ. Rê chuột hoặc bấm vào đoạn màu để xem chi tiết chặng, bấm{' '}
          <strong>Xem lịch &amp; Bản đồ</strong> để xem bản đồ lộ trình thực tế toàn đơn.
        </span>
        {filtered.length > pageSize && (
          <Pagination
            size="small"
            current={currentPage}
            pageSize={pageSize}
            total={filtered.length}
            showSizeChanger
            pageSizeOptions={[25, 50, 100]}
            onChange={(nextPage, nextSize) => {
              setPage(nextPage);
              setPageSize(nextSize);
              setExpandedId(undefined);
              hidePreview();
            }}
          />
        )}
      </div>
    </div>
  );
}

export function OrderDeliverySchedule(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button icon={<UnorderedListOutlined aria-hidden="true" />} onClick={() => setOpen(true)}>
        Lịch giao theo đơn
      </Button>
      <Modal
        className="order-schedule-modal"
        title={`Lịch giao theo đơn · ${props.planLabel}`}
        open={open}
        onCancel={() => setOpen(false)}
        footer={null}
        width={1300}
        style={{ top: 24, maxWidth: 'calc(100vw - 32px)' }}
        destroyOnHidden
      >
        <DeliveryTimelineBoard {...props} />
      </Modal>
    </>
  );
}
