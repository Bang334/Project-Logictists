import { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Progress, Badge, Button, Card, Collapse, Empty, Input, Modal, Pagination, Popconfirm, Popover, Select, Space, Spin, Table, Tag, Typography } from 'antd';
import type { TableColumnsType } from 'antd';
import { ArrowLeftOutlined, CarOutlined, ClockCircleOutlined, FilterOutlined, ReloadOutlined, RightOutlined, UserOutlined } from '@ant-design/icons';
import { useAuth } from '../context/AuthContext';
import { isCompanyAdmin } from '../utils/navigationAccess';
import { apiErrorMessage } from '../api/client';
import { hubApi } from '../api/hub';
import { useHubMutation } from '../utils/useHubResource';
import { getRealtimeSocket } from '../api/realtime';
import { monitoringApi, MonitoringDetail, MonitoringEvents, MonitoringPage, MonitoringPod, MonitoringRow } from '../api/monitoring';
import HubMonitoringEvidence from '../components/HubMonitoringEvidence';
import TripCosts from '../components/TripCosts';
import TripDriverReplacement from '../components/TripDriverReplacement';
import { TripFieldReports, StopPhotos } from '../components/TripFieldReports';
import TripDriverIncidents from '../components/TripDriverIncidents';
import { buildRouteProfile } from '../utils/geoSimulation';
import { tripRouteProgress } from '../utils/tripRouteProgress';
import MapboxMap from '../components/MapboxMap';
import axios from 'axios';
import './TripMonitoringPage.css';

const labels: Record<string, string> = { DRAFT: 'Nháp', PLANNED: 'Đã lập kế hoạch', DISPATCHED: 'Đã phát hành', IN_PROGRESS: 'Đang chạy', COMPLETED: 'Hoàn tất', CANCELLED: 'Đã hủy', ASSIGNED: 'Đã phân công', ACCEPTED: 'Đã nhận', REJECTED: 'Từ chối', PENDING: 'Chờ xử lý', ARRIVED: 'Đã đến', SKIPPED: 'Bỏ qua', LOAD: 'Lấy hàng', UNLOAD: 'Giao hàng', LOADED: 'Đã lấy/xếp lên xe', NOT_COLLECTED: 'Chưa lấy', ON_VEHICLE: 'Trên xe', UNLOADED: 'Đã dỡ, chưa bàn giao', DELIVERED: 'Đã giao', FAILED: 'Thất bại', UPLOADING: 'Đang xử lý / chưa xác minh', UPLOADED: 'Server đã xác minh', PACKAGE_RELOADED: 'Đã xếp lại', TRIP_STARTED: 'Bắt đầu chuyến', STOP_ARRIVED: 'Đến điểm', PACKAGE_UNLOADED: 'Dỡ kiện', PACKAGE_DELIVERED: 'Bàn giao kiện', PACKAGE_DELIVERY_FAILED: 'Giao thất bại' };
const gpsEvents:Record<string,string> = {
  AUTO_REMIND:'Đã tạo nhắc nhở tự động', ESCALATE:'Ưu tiên liên hệ tài xế',
  ACK:'Điều phối đã tiếp nhận', REMIND:'Điều phối đã nhắc lại', SEEN:'Tài xế đã xem',
  RECOVERED:'Đã có vị trí mới', REST:'Tài xế bắt đầu nghỉ', ARRIVED:'Đã đến kho',
  LEG_CHANGED:'Đã chuyển chặng', VEHICLE_CHANGED:'Đã đổi xe', ASSIGNMENT_CHANGED:'Đã đổi phân công',
  COMPLETED:'Chuyến đã hoàn tất', CANCELLED:'Chuyến đã hủy', SCOPE_UNKNOWN:'Cần xác minh chặng',
};
const timingLabels: Record<string, { text: string; color: string }> = {
  ON_TIME: { text: 'Đến đúng mốc kế hoạch', color: 'green' },
  LATE: { text: 'Đến trễ so với kế hoạch', color: 'red' },
  AT_RISK: { text: 'Dự kiến đến trễ', color: 'orange' },
  ARRIVAL_UNCONFIRMED: { text: 'Quá mốc kế hoạch, chờ xác nhận đến', color: 'orange' },
  AWAITING_ARRIVAL: { text: 'Chờ xác nhận đến', color: 'default' },
};
const scheduleLabels: Record<string, string> = {
  DRIVE: 'Lái xe', WAIT: 'Chờ', SERVICE: 'Phục vụ tại điểm',
  REST_CONTINUOUS: 'Nghỉ giữa chặng', REST_DAILY: 'Nghỉ ngày',
};
const duration = (seconds: number) => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = seconds % 60;
  return [hours && `${hours} giờ`, minutes && `${minutes} phút`, remainder && `${remainder} giây`]
    .filter(Boolean).join(' ') || '0 giây';
};
const status = (value: string) => labels[value] || value;
const timeZone = 'Asia/Ho_Chi_Minh';
const time = (value: string | null) => value ? new Date(value).toLocaleString('vi-VN', { timeZone }) : 'Chưa ghi nhận';
const listDate = new Intl.DateTimeFormat('vi-VN', { timeZone, day: '2-digit', month: '2-digit', year: 'numeric' });
const listTime = new Intl.DateTimeFormat('vi-VN', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const tripStatuses = ['DRAFT', 'PLANNED', 'DISPATCHED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
const tripStatusColors: Record<string, string> = { PLANNED: 'geekblue', DISPATCHED: 'purple', IN_PROGRESS: 'blue', COMPLETED: 'green', CANCELLED: 'default' };

const driverRoles: Record<string, string> = { PRIMARY: 'Tài xế chính', SECONDARY: 'Tài xế phụ', FORMER_PRIMARY: 'Tài xế chính trước đó' };

function TripStamp({ value }: { value: string | null }) {
  if (!value || !Number.isFinite(Date.parse(value))) return <span className="trip-monitor-secondary">Chưa ghi nhận</span>;
  const date = new Date(value);
  return <time dateTime={value} title={time(value)} className="trip-monitor-cell trip-monitor-time">
    <strong>{listTime.format(date)}</strong><span className="trip-monitor-secondary">{listDate.format(date)}</span>
  </time>;
}

function TripStatus({ value }: { value: string }) {
  return <Tag color={tripStatusColors[value]} className="trip-monitor-status">{status(value)}</Tag>;
}

function TimeCell({ start, end }: { start: string | null; end?: string | null }) {
  const startMs = Date.parse(start ?? '');
  const endMs = Date.parse(end ?? '');
  const first = Number.isFinite(startMs) ? new Date(startMs) : null;
  const last = Number.isFinite(endMs) ? new Date(endMs) : null;
  if (!first && !last) return <span className="trip-monitor-secondary">Chưa ghi nhận</span>;
  const sameDate = first && last && listDate.format(first) === listDate.format(last);
  if (first && last && !sameDate) {
    return <div className="trip-monitor-cell trip-monitor-time" title={`${time(start)} → ${time(end ?? null)}`}>
      <span>{listTime.format(first)} · {listDate.format(first)}</span>
      <span>{listTime.format(last)} · {listDate.format(last)}</span>
    </div>;
  }
  const date = first ?? last;
  return date && <div className="trip-monitor-cell trip-monitor-time" title={end === undefined ? time(start) : `${time(start)} → ${time(end)}`}>
    <strong>{first ? listTime.format(first) : '—'}{last && ` → ${listTime.format(last)}`}</strong>
    <span className="trip-monitor-secondary">{listDate.format(date)}</span>
    {end === null && <span className="trip-monitor-secondary">Chưa có giờ kết thúc</span>}
  </div>;
}
const errorMessage = (error: unknown) => {
  if (axios.isAxiosError(error) && error.config?.url?.includes('/pod/')) {
    if (error.response?.status === 404) return 'POD: Tệp không còn khả dụng hoặc không thuộc phạm vi được xem.';
    if (error.response?.status === 409) return 'POD: Tệp chưa xác minh hoặc nội dung không khớp chứng cứ đã lưu.';
  }
  return error instanceof Error && /^(Contract|POD:)/.test(error.message) ? error.message : apiErrorMessage(error);
};
const monitoringFilterKeys = ['gpsLevel', 'gpsAttention', 'search', 'status', 'vehicleId', 'driverId', 'from', 'to', 'timeBasis', 'page'] as const;
const advancedFilterKeys = ['vehicleId', 'driverId', 'from', 'to', 'timeBasis'] as const;
const monitorPollMs = 15_000;
const idleListPollMs = 60_000;

function listSnapshotKey(page: MonitoringPage) {
  const fetchedAt = Date.parse(page.fetchedAt);
  return JSON.stringify([page.page, page.pageSize, page.total,
    page.activeReportTotal ?? 0, page.gpsHighTotal ?? 0, page.gpsWarningTotal ?? 0,
    page.items.map(row => [row, Date.parse(row.plannedStartTime) <= fetchedAt])]);
}

const queryFromUrl = () => {
  const urlQuery = new URLSearchParams(window.location.search);
  const query = new URLSearchParams();
  for (const key of ['trip', 'view', ...monitoringFilterKeys]) {
    const value = urlQuery.get(key);
    if (value) query.set(key, value);
  }
  return query;
};
const localDate = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(Date.parse(value) + 7 * 3600000).toISOString().slice(0, 16) : '';
function routeGeometry(value: string | null): { type: 'LineString'; coordinates: [number,number][] } | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== 'object' || !('type' in parsed) || parsed.type !== 'LineString' || !('coordinates' in parsed) || !Array.isArray(parsed.coordinates)) return null;
    const coordinates = parsed.coordinates;
    if (!coordinates.every((p: unknown): p is number[] => Array.isArray(p) && p.length >= 2 && p.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90)) return null;
    return coordinates.length > 1 ? { type: 'LineString', coordinates: coordinates.map((p):[number,number]=>[p[0],p[1]]) } : null;
  } catch { return null; }
}

function gpsWarning(status: MonitoringRow['gpsStatus']) {
  if (status === 'MISSING') return 'Chưa nhận GPS';
  if (status === 'STALE') return 'Mất tín hiệu GPS';
}

type Health = import('../api/monitoring').GpsHealth;
function GpsActions({health, tripId, reload}: {health:Health;tripId:string;reload:()=>void}) {
  const {run,saving,error} = useHubMutation();
  if (!health || !('alertId' in health)) return null;
  const {alertId,version,lastReminderAt,dispatcherAckAt}=health;
  if (!alertId || !version || !lastReminderAt) return null;
  const wait = Math.ceil((Date.parse(lastReminderAt)+300000-Date.parse(health.asOf))/60000);
  const apply = async (action:'ACK'|'REMIND')=>{
    const result=await run('gps-alert',{tripId,alertId,version,action},
      key=>monitoringApi.gpsAction(tripId,alertId,action,version,key));
    if(result.ok || result.status===409 || result.status===429) reload();
  };
  return <Space wrap size={4}>
    {!dispatcherAckAt && <Button size="small" disabled={saving} onClick={()=>void apply('ACK')}>Tiếp nhận</Button>}
    <Button size="small" disabled={saving || wait>0} onClick={()=>void apply('REMIND')}>
      {wait>0 ? 'Nhắc lại sau '+wait+' phút' : 'Nhắc tài xế'}
    </Button>
    {error && <Typography.Text type="danger" role="alert">{error}</Typography.Text>}
  </Space>;
}
function GpsWarning({ health }: { health: Health }) {
  if (!health || health.level === 'INACTIVE' || health.level === 'OK') return null;
  if (health.level === 'UNKNOWN') return <Tag>Chưa xác minh chặng GPS</Tag>;
  if (!('ageSec' in health)) return null;
  const high = health.level === 'HIGH';
  const recent = health.lastMeasuredAt ? 'Đo lần cuối ' + time(health.lastMeasuredAt) : 'Chưa có GPS trong chặng';
  if (health.level === 'WATCH') return <Typography.Text type="secondary">
    {health.sessionState !== 'ACTIVE' ? 'Kiểm tra phiên GPS' : health.lastMeasuredAt ? 'GPS cũ' : recent}
  </Typography.Text>;
  return <div role="status">
    <Badge status={high ? 'error' : 'warning'} text={<strong>GPS · {Math.floor(health.ageSec / 60)} phút chưa cập nhật</strong>} />
    <div>{recent}</div>
    {health.lastReminderAt && <div>Đã tạo nhắc nhở · {time(health.lastReminderAt)}</div>}
    {health.driverSeenAt && <div>Tài xế đã xem · {time(health.driverSeenAt)}</div>}
    {health.dispatcherAckAt && <div>Điều phối đã tiếp nhận · {time(health.dispatcherAckAt)}</div>}
    <Typography.Text type={high ? 'danger' : 'warning'}>
      {high ? 'Ưu tiên liên hệ tài xế' : health.sessionState === 'ACTIVE' ? 'Kiểm tra kết nối' : 'Kiểm tra phiên tài xế'}
    </Typography.Text>
  </div>;
}

export function TripWarnings({ row, actions }: {
  row: Pick<MonitoringRow, 'gpsStatus' | 'pendingDriverIncidentCount' | 'activeReportCount' | 'urgentReportCount'> & { gpsHealth?: Health };
  actions?: React.ReactNode;
}) {
  const level = row.gpsHealth?.level;
  const warnings = [
    !row.gpsHealth && gpsWarning(row.gpsStatus),
    row.activeReportCount ? `${row.urgentReportCount ? 'Ưu tiên · ' : ''}${row.activeReportCount} sự cố chuyến chưa đóng` : null,
    row.pendingDriverIncidentCount ? `${row.pendingDriverIncidentCount} sự cố kiện` : null,
  ].filter(Boolean);
  return <>
    {level && level !== 'INACTIVE' && level !== 'OK' && (
      <Popover trigger="click" content={<Space direction="vertical">
        <GpsWarning health={row.gpsHealth} />
        {actions}
      </Space>}>
        <Button type="text" size="small" aria-label="Xem cảnh báo GPS" style={{ alignSelf: 'flex-start' }}>
          <Badge status={level === 'HIGH' || level === 'WARNING' ? 'error' : 'default'} text="GPS" />
        </Button>
      </Popover>
    )}
    {warnings.length ? <span className="trip-monitor-warning"><Badge status="error" />{warnings.join(' · ')}</span> : null}
  </>;
}

export function TripPosition({ trip, canManage=false }: { canManage?: boolean; trip: Pick<MonitoringDetail, 'id' | 'status' | 'vehicle' | 'stops' | 'routeGeometry'> }) {
  const [snapshot, setSnapshot] = useState<Awaited<ReturnType<typeof monitoringApi.gps>>>();
  const [revision, refreshGps] = useState(0);
  const position = snapshot?.position;
  const [error, setError] = useState(false);
  const tracking = trip.status === 'IN_PROGRESS';
  const route = useMemo(() => routeGeometry(trip.routeGeometry), [trip.routeGeometry]);
  useEffect(() => {
    if (!tracking) return;
    const request = new AbortController();
    const socket = getRealtimeSocket();
    let timer: ReturnType<typeof setTimeout>;
    let running = false, pending = false;
    async function load() {
      if (request.signal.aborted) return;
      if (running) { pending = true; return; }
      clearTimeout(timer);
      running = true;
      try {
        const data = await monitoringApi.gps(trip.id, request.signal);
        if (request.signal.aborted) return;
        setSnapshot(data);
        setError(false);
      } catch {
        if (request.signal.aborted) return;
        setSnapshot(undefined);
        setError(true);
      }
      running = false;
      timer = setTimeout(() => void load(), pending ? 250 : 5000);
      pending = false;
    }
    const reload = () => void load();
    const changed = (event: unknown) => {
      if (event && typeof event === 'object' && 'id' in event && event.id === trip.id) reload();
    };
    socket?.on('trip:gps', changed);
    socket?.on('connect', reload);
    reload();
    return () => {
      request.abort(); clearTimeout(timer);
      socket?.off('trip:gps', changed);
      socket?.off('connect', reload);
    };
  }, [tracking, trip.id, revision]);

  const point = tracking ? position : null;
  const [follow, setFollow] = useState(true);
  const [overview, setOverview] = useState(0);
  const [showTrail, setShowTrail] = useState(true);
  const profile = useMemo(() => route && buildRouteProfile(route.coordinates), [route]);
  const estimate = useMemo(() => point && profile && tripRouteProgress(profile, point, trip.stops),
    [point,profile,trip.stops]);
  const following = follow && point?.freshness === 'FRESH';
  const hasTrail = !!snapshot?.trail?.length;
  const km = (n:number) => n.toLocaleString('vi-VN',{maximumFractionDigits:2})+' km';
  const lastArrival = trip.status === 'COMPLETED'
    ? trip.stops.reduce<MonitoringDetail['stops'][number] | null>((last, stop) => stop.actualArrivalTime &&
      (!last?.actualArrivalTime || Date.parse(stop.actualArrivalTime) > Date.parse(last.actualArrivalTime)) ? stop : last, null)
    : null;
  const warning = !error && !snapshot?.gpsHealth && gpsWarning(snapshot?.gpsStatus);
  return <Card title="Vị trí và tuyến chuyến" extra={warning && <Badge status="error" text={warning} />}>
    <Space direction="vertical" style={{ width: '100%' }}>
      {tracking && !error && <GpsWarning health={snapshot?.gpsHealth} />}
      {tracking && !error && canManage && <GpsActions health={snapshot?.gpsHealth} tripId={trip.id} reload={()=>refreshGps(n=>n+1)} />}
      {tracking && (error ? <Alert type="warning" showIcon message="Chưa tải được GPS. Hệ thống sẽ thử lại." /> : position === undefined ? <Spin size="small" /> : !point ?
        <Typography.Text type="secondary">Chưa nhận được GPS của tài xế trên chuyến này.</Typography.Text> : <Space wrap>
          <Tag color={point.freshness === 'FRESH' ? 'green' : 'orange'}>{point.freshness === 'FRESH' ? 'GPS trực tuyến' : 'Vị trí cuối đã nhận'}</Tag>
          <Typography.Text>Đo lúc {time(point.measuredAt)}</Typography.Text>
        </Space>)}
      {lastArrival && <Typography.Text>Điểm đến thực tế cuối cùng đã ghi nhận · {lastArrival.address} · {time(lastArrival.actualArrivalTime)}</Typography.Text>}
      {tracking && estimate && ('percent' in estimate && estimate.percent !== undefined
        ? <div className="gps-progress">
          <div><strong>Tiến độ theo tuyến · {estimate.percent}%</strong>
            <span>{point?.freshness==='STALE'?'Theo vị trí cuối':'Ước tính theo GPS'} · {km(estimate.km)} / {km(estimate.total)}</span>
            <strong>Còn {km(estimate.total-estimate.km)}</strong>
          </div>
          <Progress percent={estimate.percent} showInfo={false} strokeColor="#078057" />
        </div>
        : <Typography.Text type="secondary">{estimate.message}</Typography.Text>)}
      {(route || point) && <div className="gps-map-tools">
        <Space wrap size={16}>
          {route && <span className="gps-key">Tuyến kế hoạch</span>}
          {tracking && hasTrail && showTrail && <span className="gps-key gps-key-trail">Vệt GPS đã đi</span>}
        </Space>
        {tracking && <Space wrap>
          {hasTrail && <Button size="small" aria-pressed={showTrail} onClick={()=>setShowTrail(v=>!v)}>{showTrail?'Ẩn vệt GPS':'Hiện vệt GPS'}</Button>}
          <Button size="small" onClick={()=>{setFollow(false);setOverview(n=>n+1);}}>Toàn tuyến</Button>
          <Button size="small" type={following?'primary':'default'} disabled={point?.freshness!=='FRESH'}
            aria-pressed={following} onClick={()=>setFollow(v=>!v)}>{following?'Đang bám xe':'Bám theo xe'}</Button>
        </Space>}
      </div>}
      {tracking && point && !hasTrail && <Typography.Text type="secondary">Chưa đủ điểm GPS liên tục để vẽ hành trình.</Typography.Text>}
      {(route || point) && <MapboxMap routeGeometry={route} markers={point ? [{ id: trip.vehicle.id, type: 'VEHICLE', latitude: point.latitude, longitude: point.longitude,
        title: trip.vehicle.plateNumber, subtitle: `GPS đo lúc ${time(point.measuredAt)}`, color: point.freshness === 'STALE' ? '#b45309' : '#0e7490' }] : []}
        gpsTrail={showTrail ? snapshot?.trail : undefined} followGps={following}
        onManualPan={()=>setFollow(false)} overviewRequest={overview}
        preserveViewport enableSimulation={false} showControls={false} height={420} />}
    </Space>
  </Card>;
}
function ResourceFilter({ kind, value, onChange }: { kind: 'vehicleId' | 'driverId'; value?: string; onChange: (value?: string) => void }) {
  const [search, setSearch] = useState('');
  const [choices, setChoices] = useState<Array<{ value: string; label: string }>>([]);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let disposed = false;
    const timer = setTimeout(() => { void monitoringApi.resources(search).then(data => {
      if (!disposed) { setChoices(kind === 'vehicleId' ? data.vehicles.map(v => ({ value: v.id, label: v.plateNumber })) : data.drivers.map(d => ({ value: d.id, label: d.fullName }))); setError(undefined); }
    }).catch(e => { if (!disposed) setError(errorMessage(e)); }); }, 250);
    return () => { disposed = true; clearTimeout(timer); };
  }, [search, kind]);
  return <div><Select id={`trip-monitor-${kind}`} aria-label={kind === 'vehicleId' ? 'Lọc xe' : 'Lọc tài xế'} placeholder={kind === 'vehicleId' ? 'Tất cả xe' : 'Tất cả tài xế'} showSearch filterOption={false} onSearch={setSearch} allowClear value={value} options={choices} onChange={onChange} notFoundContent={error || 'Không có kết quả; nhập để tìm (tối đa 30)'} />{error && <Typography.Text type="danger">{error}</Typography.Text>}</div>;
}

export default function TripMonitoringPage() {
  const { user, branchId, can } = useAuth();
  const completion = useHubMutation();
  const [query, setQuery] = useState(queryFromUrl);
  const [showAdvancedFilters, setShowAdvancedFilters] = useState<boolean>();
  const [data, setData] = useState<MonitoringPage | null>(null);
  const [loadedDetail, setDetail] = useState<MonitoringDetail | null>(null);
  const [events, setEvents] = useState<MonitoringEvents | null>(null);
  const [eventPage, setEventPage] = useState(1);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [connected, setConnected] = useState(false);
  const [subscriptionBranch, setSubscriptionBranch] = useState<string>();
  const [refresh, setRefresh] = useState(0);
  const [incidentTrip, setIncidentTrip] = useState<Pick<MonitoringRow, 'id' | 'tripNumber' | 'managingBranch'>>();
  const dispatcher = can('trips.publish');
  const canRespond = (id: string) => can('trips.publish', { branchId: id });
  const canConfirmIncident = (row: Pick<MonitoringRow, 'managingBranch'>) =>
    !!row.managingBranch && canRespond(row.managingBranch.id);
  const [pod, setPod] = useState<MonitoringPod | null>(null);
  const [podUrl, setPodUrl] = useState<string>();
  const [podError, setPodError] = useState<string>();
  const [podRetry, setPodRetry] = useState(0);
  const refreshList = useRef<(() => void) | null>(null);
  const tripId = query.get('trip');
  const inbox = query.get('view') === 'incidents';

  const refreshReports = () => setRefresh(n => n + 1);
  const detail = loadedDetail?.id === tripId ? loadedDetail : null;
  const tripCancellation = useHubMutation();
  const [cancelReason, setCancelReason] = useState<string>();
  const canCancel = detail?.executionSource === 'HUB_WAREHOUSE' && ['DRAFT', 'PLANNED', 'DISPATCHED', 'IN_PROGRESS'].includes(detail.status)
    && !!detail.managingBranch && can('trips.publish', { branchId: detail.managingBranch.id })
    && !detail.stops.some(stop => stop.tasks.some(task => (task.actualQuantity ?? 0) > 0));
  const rejectedDriver = detail?.assignments.find(assignment => assignment.role === 'PRIMARY' &&
    assignment.status === 'REJECTED' && assignment.rejectionReason);
  const replaceableDriver = detail?.assignments.find(assignment => assignment.role === 'PRIMARY' && !assignment.actualEndTime &&
    (assignment.status === 'ACCEPTED' || assignment.status === 'REJECTED') && !assignment._count?.executionSessions);
  const canReplace = canCancel && detail?.status === 'DISPATCHED' && !detail.actualStartTime &&
    !detail.stops.some(stop => stop.actualDepartureTime);
  const requestTripCancellation = () => {
    tripCancellation.clearError();
    setCancelReason('');
  };
  const impactedOrders = [...new Set(detail?.stops.flatMap(stop => stop.tasks.flatMap(task =>
    task.order && !task.cancelledAt ? [task.order.orderNumber] : [])) ?? [])];
  const cancelTrip = async () => {
    if (!detail || !canCancel || !cancelReason?.trim()) return;
    const reason = cancelReason.trim();
    const result = await tripCancellation.run('cancel-trip', { id: detail.id, version: detail.version, reason },
      key => hubApi.cancelTrip(detail.id, detail.version, reason, key));
    if (result.ok) { setCancelReason(undefined); setRefresh(n => n + 1); }
  };
  const canComplete = detail?.executionSource === 'HUB_WAREHOUSE' && detail.status === 'IN_PROGRESS' &&
    !!detail.managingBranch && can('trips.publish', { branchId: detail.managingBranch.id });
  const awaitingDriver = detail?.executionSource === 'HUB_WAREHOUSE' && ['DISPATCHED', 'IN_PROGRESS'].includes(detail.status) &&
    !detail.assignments.some(assignment => assignment.role === 'PRIMARY' && assignment.status === 'ACCEPTED' && !assignment.actualEndTime);
  const executableStops = detail?.stops.filter(stop => stop.status !== 'SKIPPED' || stop.tasks.some(task => !task.cancelledAt));
  const finalStop = executableStops?.[executableStops.length - 1];
  const stopsReady = finalStop?.stopType === 'DEPOT_END' && finalStop.status === 'COMPLETED' && !!finalStop.actualArrivalTime &&
    !!executableStops?.slice(0, -1).every(stop => stop.status === 'COMPLETED' && !!stop.actualDepartureTime);
  const completeTrip = async () => {
    if (!detail || !canComplete || !stopsReady || awaitingDriver) return;
    const result = await completion.run('complete-trip', { id: detail.id, version: detail.version },
      key => hubApi.completeTrip(detail.id, detail.version, key));
    if (result.ok) setRefresh(n => n + 1);
  };
  const queryKey = query.toString();
  const applyQuery = (next: URLSearchParams) => {
    if (next.toString() === queryKey) return;
    window.history.pushState(null, '', '/trips' + (next.size ? '?' + next : ''));
    setPod(null); setEventPage(1); setQuery(next);
  };
  const navigate = (key: string, value?: string) => {
    const next = new URLSearchParams(query);
    if (key==='gpsLevel' || key==='gpsAttention') { next.delete('gpsLevel'); next.delete('gpsAttention'); }
    if (value) next.set(key, value); else next.delete(key);
    if (key !== 'page' && key !== 'trip' && key !== 'view') next.delete('page');
    if (key === 'vehicleId' || key === 'driverId') next.delete('trip');
    applyQuery(next);
  };
  useEffect(() => { const back = () => { setPod(null); setEventPage(1); setQuery(queryFromUrl()); }; window.addEventListener('popstate', back); return () => window.removeEventListener('popstate', back); }, []);
  useEffect(() => { setData(null); setDetail(null); setEvents(null); setPod(null); setIncidentTrip(undefined); }, [queryKey, branchId, eventPage]);

  useEffect(() => {
    if (inbox && !tripId) { setBusy(false); setError(undefined); return; }
    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    let running = false;
    let pending = false;
    let lastList: MonitoringPage | undefined;
    let lastListKey: string | undefined;
    setError(undefined);
    const load = async (foreground = false) => {
      if (request.signal.aborted) return;
      if (running) { pending = true; return; }
      clearTimeout(timer);
      running = true;
      if (foreground) setBusy(true);
      try {
        if (tripId) {
          const [nextDetail, nextEvents] = await Promise.all([monitoringApi.detail(tripId), monitoringApi.events(tripId, eventPage)]);
          if (request.signal.aborted) return;
          if (nextDetail.version !== nextEvents.version) throw new Error('Contract: dữ liệu đang thay đổi, hãy tải lại');
          setDetail(current => !current || nextDetail.version >= current.version ? nextDetail : current); setEvents(nextEvents);
          setSubscriptionBranch(nextDetail.managingBranch?.id);
        } else {
          const filters = new URLSearchParams(queryKey);
          const params = Object.fromEntries(monitoringFilterKeys.map(key => [key, filters.get(key) ?? undefined]));
          const next = await monitoringApi.list({ ...params, branchId, pageSize: 20 }, request.signal);
          if (request.signal.aborted) return;
          const snapshotKey = listSnapshotKey(next);
          if (foreground || snapshotKey !== lastListKey) setData(next);
          lastList = next;
          lastListKey = snapshotKey;
        }
        setError(undefined); failures = 0;
      } catch (e) {
        if (request.signal.aborted) return;
        if (axios.isCancel(e)) {
          // Auth can abort in-flight requests even if this page's own scope is unchanged.
          pending = true;
          return;
        }
        failures++;
        const transient = axios.isAxiosError(e) && (!e.response || e.response.status >= 500 || e.response.status === 429);
        if (lastList && !foreground && transient) {
          setError(`Đang hiển thị danh sách lần tải trước. ${errorMessage(e)}`);
        } else {
          lastList = undefined;
          lastListKey = undefined;
          setError(errorMessage(e)); setDetail(null); setData(null); setEvents(null); setPod(null);
        }
      } finally {
        running = false;
        if (!request.signal.aborted) {
          if (foreground) setBusy(false);
          const pollDelay = failures ? Math.min(idleListPollMs, monitorPollMs * 2 ** failures)
            : lastList?.total === 0 ? idleListPollMs : monitorPollMs;
          const delay = pending && !failures ? 200 : pollDelay;
          pending = false;
          timer = setTimeout(() => void load(), delay);
        }
      }
    };
    // Socket updates and polling share one request and at most one trailing refresh.
    if (!tripId) refreshList.current = () => void load();
    void load(true);
    return () => { request.abort(); clearTimeout(timer); refreshList.current = null; };
  }, [tripId, queryKey, branchId, eventPage, refresh, inbox]);

  useEffect(() => {
    const socket = getRealtimeSocket(); if (!socket) return;
    const activeBranch = branchId || (tripId ? subscriptionBranch : undefined);
    let disposed = false;
    const sync = () => {
      if (refreshList.current) refreshList.current();
      else setRefresh(x => x + 1);
    };
    const join = () => {
      setConnected(false);
      if (!activeBranch) { sync(); return; }
      socket.timeout(5000).emit('join:branch', activeBranch, (err: Error | null, response: unknown) => {
        if (disposed) return;
        const ok = !err && !!response && typeof response === 'object' && 'ok' in response && response.ok === true;
        setConnected(ok); sync();
      });
    };
    let debounce: ReturnType<typeof setTimeout>;
    const changed = (payload: unknown) => {
      if (!payload || typeof payload !== 'object' || !('id' in payload) || !('version' in payload) || typeof payload.version !== 'number') return;
      if (tripId && payload.id !== tripId) return;
      clearTimeout(debounce); debounce = setTimeout(() => { setPod(null); sync(); }, 200);
    };
    const offline = () => setConnected(false);
    const revoked = () => { setConnected(false); setPod(null); setDetail(null); setData(null); setEvents(null); setRefresh(x => x + 1); };
    socket.on('connect', join); socket.on('disconnect', offline); socket.on('connect_error', offline); socket.on('scope:revoked', revoked); socket.on('trip:updated', changed);
    if (socket.connected) join();
    return () => { disposed = true; clearTimeout(debounce); socket.off('connect', join); socket.off('disconnect', offline); socket.off('connect_error', offline); socket.off('scope:revoked', revoked); socket.off('trip:updated', changed); };
  // Join only when scope changes; versions are handled by reloading authoritative HTTP state.
  }, [branchId, tripId, subscriptionBranch]);

  useEffect(() => {
    let disposed = false; let url: string | undefined;
    setPodUrl(undefined); setPodError(undefined);
    if (pod && tripId) void monitoringApi.pod(tripId, pod.id).then(blob => {
      if (disposed) return; url = URL.createObjectURL(blob); setPodUrl(url);
    }).catch(e => { if (!disposed) setPodError(errorMessage(e)); });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [pod, tripId, podRetry]);

  const advancedCount = advancedFilterKeys.filter(key => query.has(key)).length;
  const advancedOpen = showAdvancedFilters ?? (advancedCount > 0);
  const filtersActive = advancedCount > 0 || query.has('search') || query.has('status');
  const timeBasis = query.get('timeBasis');
  const dateFilterLabel = timeBasis === 'actualEndTime' ? 'Kết thúc thực tế'
    : timeBasis === 'actualStartTime' ? 'Khởi hành thực tế' : 'Khởi hành dự kiến';
  const scopeLabel = user?.branches.find(branch => branch.id === branchId)?.name
    ?? (isCompanyAdmin(user) ? 'Toàn công ty' : 'Các chi nhánh được cấp');
  const detailSections = [
    ...(detail?.executionSource === 'HUB_WAREHOUSE' ? [{ id: 'trip-monitor-reports', label: 'Sự cố trong chuyến' }] : []),
    { id: 'trip-monitor-route', label: 'Lộ trình' },
    ...(detail?.executionSource === 'HUB_WAREHOUSE' ? [{ id: 'trip-monitor-evidence', label: 'Giao nhận và sự cố kiện' }] : []),
    { id: 'trip-monitor-costs', label: 'Chi phí' },
    { id: 'trip-monitor-events', label: 'Lịch sử' },
  ];
  const columns: TableColumnsType<MonitoringRow> = [
    { title: 'Chuyến / chi nhánh', key: 'trip', width: dispatcher ? '19%' : '22%', render: (_, row) => <div className="trip-monitor-cell">
      <Button type="link" size="small" className="trip-monitor-trip-link" title={row.tripNumber} onClick={() => navigate('trip', row.id)}>
        <span>{row.tripNumber}</span><RightOutlined aria-hidden="true" />
      </Button>
      {!dispatcher && <TripWarnings row={row} />}
      <span className="trip-monitor-secondary" title={row.managingBranch?.name}>{row.managingBranch?.name || 'Chưa có chi nhánh'}</span>
    </div> },
    { title: 'Xe / tài xế', key: 'resources', width: dispatcher ? '15%' : '17%', render: (_, row) => <div className="trip-monitor-cell">
      <strong>{row.vehicle.plateNumber}</strong>
      {row.assignments.length ? row.assignments.map(assignment => <div key={assignment.id} className="trip-monitor-secondary">
        {assignment.driver.fullName}{' '}<span className="trip-monitor-assignment-state">· {assignment.status === 'ACCEPTED' && !assignment.respondedAt
          ? assignment._count?.executionSessions ? 'Đã mở phiên' : 'Đã phân công' : status(assignment.status)}</span>
        {row.managingBranch && canRespond(row.managingBranch.id) &&
          row.executionSource === 'HUB_WAREHOUSE' && row.status === 'DISPATCHED' && !row.actualStartTime &&
          assignment.role === 'PRIMARY' && !assignment.actualEndTime && !assignment._count?.executionSessions &&
          (assignment.status === 'ACCEPTED' || assignment.status === 'REJECTED') &&
          <div style={{ marginTop: 6 }}>
            <TripDriverReplacement key={row.version} tripId={row.id} version={row.version}
              currentDriverId={assignment.driver.id} onChange={refreshReports} onViewTrip={() => navigate('trip', row.id)}
              pastStart={!!data && Date.parse(row.plannedStartTime) <= Date.parse(data.fetchedAt)}
              context={{ tripNumber: row.tripNumber, driverName: assignment.driver.fullName, reason: assignment.rejectionReason }} />
          </div>}
      </div>) : <span className="trip-monitor-secondary">Chưa phân công</span>}
    </div> },
    { title: 'Trạng thái', dataIndex: 'status', width: dispatcher ? '11%' : '12%', render: (value: string) => <TripStatus value={value} /> },
    { title: 'Kế hoạch', key: 'planned', width: dispatcher ? '11%' : '13%', render: (_, row) => <TimeCell start={row.plannedStartTime} end={row.plannedEndTime} /> },
    { title: 'Thực tế', key: 'actual', width: dispatcher ? '11%' : '13%', render: (_, row) => <TimeCell start={row.actualStartTime} end={row.actualEndTime} /> },
    { title: 'Tiến độ', key: 'progress', width: dispatcher ? '11%' : '13%', render: (_, row) => <div className="trip-monitor-cell trip-monitor-progress">
      <span><strong>{row.completedStopCount}/{row.stopCount}</strong> điểm hoàn tất</span>
      {row.stopCount > 0 && <progress aria-label="Điểm dừng hoàn tất" max={row.stopCount} value={row.completedStopCount} />}
      <span className="trip-monitor-secondary" title="Số kiện đã giao, mỗi kiện chỉ đếm một lần">Đã giao {row.deliveredCount}/{row.packageCount} kiện</span>
    </div> },
    ...(dispatcher ? [{ title: 'Sự cố phát sinh', key: 'driver-incidents', width: '13%',
      render: (_: unknown, row: MonitoringRow) => <div className="trip-monitor-cell">
        <TripWarnings row={row} actions={row.managingBranch && canRespond(row.managingBranch.id) &&
          <GpsActions health={row.gpsHealth} tripId={row.id} reload={refreshReports} />} />
        {canConfirmIncident(row) && (row.pendingDriverIncidentCount ?? 0) > 0 &&
          <Button size="small" onClick={() => setIncidentTrip(row)}>Xác nhận ({row.pendingDriverIncidentCount})</Button>}
        {!(row.gpsHealth ? !['OK','INACTIVE'].includes(row.gpsHealth.level) : gpsWarning(row.gpsStatus)) && !row.activeReportCount && !row.pendingDriverIncidentCount && '—'}
      </div>,
    }] : []),
    { title: 'Cập nhật', dataIndex: 'updatedAt', render: (value: string) => <TimeCell start={value} /> },
  ];
  return <main id="main-content" className="tms-page trip-monitor">
    {incidentTrip && canConfirmIncident(incidentTrip) && <TripDriverIncidents key={incidentTrip.id}
      tripId={incidentTrip.id} tripNumber={incidentTrip.tripNumber} close={() => setIncidentTrip(undefined)}
      onConfirmed={() => setRefresh(value => value + 1)} />}
    <header className="tms-page-header trip-monitor-header">
      <div>
        <Typography.Title level={2}>Tra cứu và giám sát chuyến</Typography.Title>
        <span className="trip-monitor-secondary">{scopeLabel}</span>
      </div>
      <div className="tms-page-actions trip-monitor-actions">
        {tripId && <Button icon={<ArrowLeftOutlined aria-hidden="true" />} onClick={() => navigate('trip')}>{inbox ? 'Quay lại sự cố' : 'Quay lại danh sách'}</Button>}
        <Button icon={<ReloadOutlined aria-hidden="true" />} onClick={() => setRefresh(x => x + 1)} loading={busy}>Tải lại</Button>
      </div>
    </header>
    {error && <Alert className="trip-monitor-error" type={data ? 'warning' : 'error'} showIcon message={error} action={<Button onClick={() => setRefresh(x => x + 1)}>Thử lại</Button>} />}
    {!tripId && <nav className="report-tabs" aria-label="Nội dung giám sát">
      <button aria-pressed={!inbox} onClick={() => navigate('view')}>Danh sách chuyến</button>
      <button aria-pressed={inbox} onClick={() => navigate('view', 'incidents')}>Sự cố trong chuyến
        {!!data?.activeReportTotal && <span className="report-count" role="status">{data.activeReportTotal} chưa đóng</span>}
      </button>
      {inbox && <span role="status" className={`trip-monitor-connection${connected ? ' is-connected' : ''}`}>
        {connected ? 'Đã kết nối cập nhật' : 'Tự tải định kỳ'}
      </span>}
    </nav>}
    {!tripId && inbox && <TripFieldReports key={branchId || 'company'} branchId={branchId} revision={refresh}
      canRespond={canRespond} openTrip={id => navigate('trip', id)} onChanged={refreshReports}/>}
    {!tripId && !inbox && <section className="trip-monitor-list" aria-labelledby="trip-monitor-list-title">
      <div className="trip-monitor-list-heading">
        <div className="trip-monitor-list-title">
          <Typography.Title id="trip-monitor-list-title" level={3}>Danh sách chuyến</Typography.Title>
          {data && <span className="trip-monitor-count">{data.total.toLocaleString('vi-VN')} chuyến</span>}
        </div>
        <span role="status" className={`trip-monitor-connection${connected ? ' is-connected' : ''}`}>
          {connected ? 'Đã kết nối cập nhật' : 'Tự tải định kỳ'}
        </span>
      </div>
      <div className="trip-monitor-filters">
        <Input.Search className="trip-monitor-search" aria-label="Tìm mã chuyến, biển số, tài xế" placeholder="Tìm mã chuyến, biển số, tài xế" defaultValue={query.get('search') || ''} key={query.get('search')} onSearch={value => navigate('search', value)} allowClear />
        <Select aria-label="Cảnh báo GPS" placeholder="Mọi mức GPS" style={{width:190}} allowClear
          value={query.get('gpsLevel') || (query.get('gpsAttention')==='true'?'ALL':undefined)}
          onChange={v=>v==='ALL'?navigate('gpsAttention','true'):navigate('gpsLevel',v)}
          options={[{label:'Cần kiểm tra GPS',value:'ALL'},{label:'GPS · Từ 5 phút',value:'WARNING'},{label:'GPS · Ưu tiên',value:'HIGH'}]}/>
        <Select className="trip-monitor-status-filter" aria-label="Trạng thái chuyến" placeholder="Mọi trạng thái" allowClear value={query.get('status') || undefined} onChange={value => navigate('status', value)} options={tripStatuses.map(value => ({ value, label: status(value) }))} />
        <Button icon={<FilterOutlined aria-hidden="true" />} aria-expanded={advancedOpen} aria-controls="trip-monitor-advanced-filters" onClick={() => setShowAdvancedFilters(!advancedOpen)}>
          Bộ lọc{advancedCount > 0 ? ` (${advancedCount})` : ''}
        </Button>
        {filtersActive && <Button type="text" onClick={() => applyQuery(new URLSearchParams())}>Xóa bộ lọc</Button>}
      </div>
      <div id="trip-monitor-advanced-filters" className="trip-monitor-advanced" hidden={!advancedOpen}>
        {(advancedOpen || showAdvancedFilters !== undefined) && <>
          <div><label htmlFor="trip-monitor-vehicleId">Xe</label><ResourceFilter kind="vehicleId" value={query.get('vehicleId') || undefined} onChange={value => navigate('vehicleId', value)} /></div>
          <div><label htmlFor="trip-monitor-driverId">Tài xế</label><ResourceFilter kind="driverId" value={query.get('driverId') || undefined} onChange={value => navigate('driverId', value)} /></div>
          <div><label htmlFor="trip-monitor-from">{dateFilterLabel} từ</label><Input id="trip-monitor-from" type="datetime-local" onChange={e => navigate('from', e.target.value ? new Date(e.target.value + '+07:00').toISOString() : undefined)} value={localDate(query.get('from'))} /></div>
          <div><label htmlFor="trip-monitor-to">{dateFilterLabel} đến trước</label><Input id="trip-monitor-to" type="datetime-local" onChange={e => navigate('to', e.target.value ? new Date(e.target.value + '+07:00').toISOString() : undefined)} value={localDate(query.get('to'))} /></div>
        </>}
      </div>
      <Table className="trip-monitor-table" rowKey="id" size="middle" tableLayout="fixed" dataSource={data?.items ?? []} columns={columns}
        loading={busy && !data} locale={{ emptyText: !data && (!error || busy)
          ? <Typography.Text type="secondary" role="status">Đang tải danh sách chuyến…</Typography.Text>
          : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={error && !data ? 'Chưa tải được danh sách chuyến'
            : filtersActive ? 'Không tìm thấy chuyến phù hợp' : 'Chưa có chuyến trong phạm vi này'} /> }}
        pagination={data && data.total > data.pageSize ? { current: data.page, pageSize: data.pageSize, total: data.total, showSizeChanger: false, onChange: page => navigate('page', String(page)) } : false} />
      {data && <footer className="trip-monitor-list-footer">
        <span>Thời gian theo giờ Việt Nam</span>
        <span>Dữ liệu đang hiển thị từ <time dateTime={data.fetchedAt}>{time(data.fetchedAt)}</time></span>
      </footer>}
    </section>}
    {tripId && busy && !detail && <Spin aria-label="Đang tải chuyến" />}
    {detail && <>
      <nav className="trip-monitor-jumps" aria-label="Các mục chi tiết chuyến">
        {detailSections.map(({ id, label }) => <a key={id} href={`#${id}`} onClick={event => {
          event.preventDefault();
          const target = document.getElementById(id);
          target?.focus({ preventScroll: true });
          target?.scrollIntoView();
        }}>{label}</a>)}
        <span role="status" className={`trip-monitor-connection${connected ? ' is-connected' : ''}`}>{connected ? 'Đã kết nối cập nhật' : 'Tự tải định kỳ'}</span>
      </nav>
      <Card className="trip-monitor-detail" title={<span>{detail.tripNumber}</span>} extra={<TripStatus value={detail.status} />}>
        <dl className="trip-facts">
          <div><dt>Chi nhánh quản lý</dt><dd>{detail.managingBranch?.name || 'Chưa có'}</dd></div>
          <div><dt>Biển số xe</dt><dd><button className="trip-plate" onClick={() => navigate('vehicleId', detail.vehicle.id)}>
            <CarOutlined /> {detail.vehicle.plateNumber}</button></dd></div>
          <div><dt>Nguồn thực thi</dt><dd>{detail.executionSource === 'HUB_WAREHOUSE' ? 'Giao nhận tại kho' :
            detail.snapshot ? `Kế hoạch phiên bản ${detail.snapshot.sourceTripVersion}` : 'Chưa có bản ghi kế hoạch'}</dd></div>
        </dl>
        <div className="trip-overview">
          <section className="trip-panel">
            <h4><ClockCircleOutlined /> Thời gian chuyến</h4>
            <table aria-label="Thời gian chuyến">
              <thead><tr><th scope="col">Mốc</th><th scope="col">Kế hoạch</th><th scope="col">Thực tế</th></tr></thead>
              <tbody>
                <tr><th scope="row">Khởi hành</th><td><TripStamp value={detail.plannedStartTime} /></td><td><TripStamp value={detail.actualStartTime} /></td></tr>
                <tr><th scope="row">Kết thúc</th><td><TripStamp value={detail.plannedEndTime} /></td><td><TripStamp value={detail.actualEndTime} /></td></tr>
              </tbody>
            </table>
          </section>
          <div className="trip-crew">
            {!detail.assignments.length && <div className="trip-panel"><h4><UserOutlined /> Chưa phân công tài xế</h4></div>}
            {detail.assignments.map(a => <section className="trip-panel" key={a.id}>
              <div className="trip-crew-heading">
                <h4><UserOutlined /> {a.driver.fullName}</h4>
                <Tag color={a.status === 'ACCEPTED' ? 'green' : a.status === 'REJECTED' ? 'red' : 'blue'}>
                  {a.status === 'ACCEPTED' && !a.respondedAt ? 'Đã phân công' : status(a.status)}
                </Tag>
              </div>
              <span className="trip-monitor-secondary">{driverRoles[a.role] ?? a.role}</span>
              <dl className="trip-driver-times">
                <div><dt>Kế hoạch</dt><dd><TimeCell start={a.startTime} end={a.endTime} /></dd></div>
                {a.respondedAt && <div><dt>Phản hồi</dt><dd><TripStamp value={a.respondedAt} /></dd></div>}
                {a.status === 'ACCEPTED' && !a.respondedAt && a.offeredAt &&
                  <div><dt>Phân công lúc</dt><dd><TripStamp value={a.offeredAt} /></dd></div>}
                {!!a._count?.executionSessions && <div><dt>Thực hiện</dt><dd>Đã mở phiên</dd></div>}
                <div><dt>Kết thúc thực tế</dt><dd><TripStamp value={a.actualEndTime} /></dd></div>
              </dl>
              {a.rejectionReason && <p>Lý do từ chối: {a.rejectionReason}</p>}
              <Button size="small" icon={<FilterOutlined />} onClick={() => navigate('driverId', a.driver.id)}>Lọc theo tài xế này</Button>
            </section>)}
          </div>
        </div>
        <div className="trip-metadata trip-monitor-secondary">
          <span>Phiên bản {detail.version}</span><span>Cập nhật lúc {time(detail.updatedAt)}</span><span>Tải dữ liệu lúc {time(detail.fetchedAt)}</span>
        </div>
        {rejectedDriver && <Alert type="warning" showIcon style={{ marginTop: 12 }}
          message="Cần phân công lại tài xế chính"
          description={rejectedDriver.rejectionReason}
          action={canReplace && <TripDriverReplacement key={`${detail.id}:${detail.version}:${rejectedDriver.id}`}
            tripId={detail.id} version={detail.version} currentDriverId={rejectedDriver.driver.id}
            pastStart={Date.parse(detail.plannedStartTime) <= Date.parse(detail.fetchedAt)}
            onChange={() => setRefresh(n => n + 1)} onCancelTrip={requestTripCancellation} />} />}
        {detail.status === 'PLANNED' && detail.assignments.some(a => a.role === 'FORMER_PRIMARY') &&
          <Alert type="info" showIcon style={{ marginTop: 12 }} message="Đã lưu tài xế thay thế"
            description="Phân công mới chưa có hiệu lực." />}
        {awaitingDriver && !rejectedDriver && <Alert type="warning" showIcon
          message="Phân công tài xế chưa có hiệu lực. Liên hệ quản lý chuyến." />}
        {canReplace && replaceableDriver?.status === 'ACCEPTED' &&
          <TripDriverReplacement key={`${detail.id}:${detail.version}:${replaceableDriver.id}`}
            tripId={detail.id} version={detail.version} currentDriverId={replaceableDriver.driver.id}
            pastStart={Date.parse(detail.plannedStartTime) <= Date.parse(detail.fetchedAt)}
            onChange={() => setRefresh(n => n + 1)} onCancelTrip={requestTripCancellation} />}
        {canComplete && completion.error && <Alert type="error" showIcon message={completion.error}
          action={<Button onClick={() => { completion.clearError(); setRefresh(n => n + 1); }}>Tải lại chuyến</Button>} />}
        <div className="trip-controls">
        {canCancel && <>
          <Button danger onClick={requestTripCancellation}>Hủy chuyến</Button>
          <Modal title={`Hủy chuyến ${detail.tripNumber}`} open={cancelReason !== undefined}
            onCancel={() => setCancelReason(undefined)} maskClosable={!tripCancellation.saving}
            onOk={cancelTrip} confirmLoading={tripCancellation.saving}
            okText="Xác nhận hủy chuyến" okButtonProps={{ danger: true, disabled: !cancelReason?.trim() }}>
            <Typography.Paragraph>Lịch xe và tài xế của chuyến sẽ được giải phóng. Các kiện đủ điều kiện được đưa về hàng chờ điều phối.</Typography.Paragraph>
            {impactedOrders.length > 0 && <Typography.Paragraph>Đơn bị ảnh hưởng · {impactedOrders.join(', ')}</Typography.Paragraph>}
            {tripCancellation.error && <Alert type="error" showIcon message={tripCancellation.error}
              action={<Button onClick={() => { setCancelReason(undefined); setRefresh(n => n + 1); }}>Tải lại chuyến</Button>} />}
            <Input.TextArea aria-label="Lý do hủy chuyến" value={cancelReason} maxLength={2000} onChange={event => setCancelReason(event.target.value)} />
          </Modal>
        </>}
        {canComplete &&
          <Popconfirm title="Kết thúc chuyến và giải phóng xe, tài xế?" okText="Xác nhận kết thúc"
            disabled={completion.saving || !stopsReady || awaitingDriver} onConfirm={completeTrip}>
            <Button type="primary" loading={completion.saving} disabled={!stopsReady || awaitingDriver}>Kết thúc chuyến</Button>
          </Popconfirm>}
        </div>
        {canComplete && !stopsReady && <Typography.Paragraph className="trip-controls-hint" type="secondary">
          Cần hoàn tất bàn giao, xác nhận rời từng điểm và đến điểm kết thúc.
        </Typography.Paragraph>}
      </Card>
      {detail.executionSource === 'HUB_WAREHOUSE' && <div className="trip-monitor-section" id="trip-monitor-reports" tabIndex={-1}>
        <TripFieldReports key={detail.id} tripId={detail.id} revision={refresh} canRespond={canRespond} onChanged={refreshReports}/>
      </div>}
      {detail.hubRelayLeg && <Tag color="blue">{detail.hubRelayLeg === 'INBOUND' ? 'Chặng đến kho trung chuyển' : 'Chặng từ kho trung chuyển'}</Tag>}
      <Typography.Title id="trip-monitor-route" className="trip-monitor-section" tabIndex={-1} level={3}>Kế hoạch và thực tế từng điểm</Typography.Title>
      {(detail.status === 'IN_PROGRESS' || detail.status === 'COMPLETED' || detail.routeGeometry) && <TripPosition key={`${branchId}:${detail.id}:${detail.status}`} trip={detail} canManage={!!detail.managingBranch && canRespond(detail.managingBranch.id)} />}
      {detail.timeline?.length ? <Collapse items={[{
        key: 'schedule', label: 'Lịch lái, chờ, phục vụ và nghỉ theo kế hoạch',
        children: <Table rowKey="sequence" size="small" dataSource={detail.timeline} pagination={{ pageSize: 10 }} scroll={{ x: 590 }}
          columns={[
            { title: 'Hoạt động', render: (_, segment) => scheduleLabels[segment.type] ?? segment.type },
            { title: 'Bắt đầu', render: (_, segment) => time(segment.startAt) },
            { title: 'Kết thúc', render: (_, segment) => time(segment.endAt) },
            { title: 'Thời lượng', render: (_, segment) => duration(segment.durationSec) },
          ]} />,
      }]} /> : null}
      {!detail.stops.length && <Empty description="Chưa có điểm dừng" />}
      <Collapse key={detail.id} destroyOnHidden items={detail.stops.map(stop => {
        const timing = stop.timing && timingLabels[stop.timing.status];
        return { key: stop.id, label: <Space wrap>
          <span>{stop.sequence}. {stop.address} · {status(stop.status)}</span>
          {timing && <Tag color={timing.color}>{timing.text}</Tag>}
        </Space>, children: <>
        <p>Kế hoạch đến/rời: {time(stop.plannedArrivalTime)} → {time(stop.plannedDepartureTime)}</p><p>Thực tế đến/rời: {time(stop.actualArrivalTime)} → {time(stop.actualDepartureTime)}</p>
        {stop.timing && !stop.actualArrivalTime && <Typography.Paragraph type="secondary">
            {stop.timing.eta ? `ETA ${time(stop.timing.eta)}${stop.timing.basedOnDepartureAt
              ? ` · Ước tính từ lúc rời kho ${time(stop.timing.basedOnDepartureAt)}` : ' · Dự báo từ GPS'}`
              : !stop.actualArrivalTime && stop.plannedArrivalTime ? `Dự kiến theo kế hoạch ${time(stop.plannedArrivalTime)}`
                : 'Chưa đủ dữ liệu ước tính ETA'}
            {stop.timing.eta && stop.timing.includedRestSec ? ` · Đã tính ${duration(stop.timing.includedRestSec)} nghỉ theo kế hoạch` : ''}
          </Typography.Paragraph>}
        {stop.tasks.map(task => <Card key={task.id} size="small" title={`${status(task.action)} · ${task.package?.packageCode || 'Chưa có định danh kiện'}`} style={{ marginBottom: 12 }}>
          <p>Đơn vận tải: {task.order?.orderNumber || 'Chưa xác định'}. Task: {task.id}.</p>
          {task.cancelledAt && <Tag>Đã hủy nhiệm vụ</Tag>}
          <p>Số lượng kế hoạch: {task.plannedQuantity}; thực tế: {task.actualQuantity ?? 'Chưa ghi nhận'}.</p>
          {task.orderStop && <p>Khung bắt đầu phục vụ: {time(task.orderStop.windowStart)} → {time(task.orderStop.windowEnd)}; {task.orderStop.serviceDurationMinutes} phút ({task.orderStop.windowBasis || 'Chưa rõ cơ sở'}).</p>}
          {detail.executionSource !== 'HUB_WAREHOUSE' && <>
          <p>Pickup: {task.pickupResult ? `${status(task.pickupResult.outcome)} · ${time(task.pickupResult.event.occurredAt)} · ${task.pickupResult.reason || ''}` : 'Chưa có kết quả pickup ở task này'}.</p>
          <p>Custody: {task.deliveryState ? `${status(task.deliveryState.state)} · ${status(task.deliveryState.lastEvent.eventType)} · ${time(task.deliveryState.lastEvent.occurredAt)}` : 'Chưa có trạng thái delivery; xem bằng chứng pickup, không suy từ trạng thái kiện'}.</p>
          {!task.deliveryResults.length && <Typography.Text type="secondary">Chưa có kết quả giao ở task này.</Typography.Text>}
          </>}
          {task.deliveryResults.map(result => <div key={result.id} style={{ borderTop: '1px solid #ddd', paddingBlock: 8 }}>
            <Tag>{status(result.result)}</Tag>Lần {result.deliveryAttempt.attemptNumber} · {time(result.deliveryAttempt.occurredAt)}<p>Người nhận: {result.deliveryAttempt.recipientName || 'Chưa ghi nhận'}. {result.reason && `Lý do: ${result.reason}`}</p>
            {!result.deliveryAttempt.podFiles.length && <span>Chưa có POD</span>}
            <Space wrap>{result.deliveryAttempt.podFiles.map(file => <Button key={file.id} disabled={file.uploadStatus !== 'UPLOADED' || !!file.discardedAt} onClick={() => setPod(file)}>{file.discardedAt ? 'POD không còn khả dụng' : file.uploadStatus === 'UPLOADED' ? 'Mở POD đã xác minh' : `POD: ${status(file.uploadStatus)}`}</Button>)}</Space>
          </div>)}
        </Card>)}
        {detail.executionSource === 'HUB_WAREHOUSE' &&
          <StopPhotos tripId={detail.id} stopId={stop.id} sequence={stop.sequence} revision={refresh} />}
      </> }; })} />
      {detail.executionSource === 'HUB_WAREHOUSE' && <>
        <div id="trip-monitor-evidence" className="trip-monitor-section" tabIndex={-1}>
          <HubMonitoringEvidence key={detail.id} detail={detail} reload={refreshReports} openPod={setPod} />
        </div>
      </>}
      <div className="trip-monitor-section" id="trip-monitor-costs" tabIndex={-1}>
        <TripCosts key={`${detail.id}:${detail.version}`} tripId={detail.id} version={detail.version} mode="monitor"
          canRecord={!!detail.managingBranch && can('trips.publish', { branchId: detail.managingBranch.id }) &&
            (['DISPATCHED', 'IN_PROGRESS', 'COMPLETED'].includes(detail.status) || !!detail.actualStartTime)}
          canReview={!!detail.managingBranch && can('trips.approve', { branchId: detail.managingBranch.id })}
        />
      </div>
      <Typography.Title level={3}>Load Plan đã lưu</Typography.Title>
      {detail.loadPlan ? <Collapse items={detail.loadPlan.steps.map(step => ({ key: step.id, label: `Revision ${detail.loadPlan?.revision} · Bước ${step.stepNumber} · ${step.operationType} · ${detail.loadPlan?.validationStatus}`, children: <><p>Task: {step.tasks.map(t => t.id).join(', ')}</p><Table rowKey="packageId" size="small" pagination={false} dataSource={step.placements} scroll={{ x: 650 }} columns={[{ title: 'Package ID', dataIndex: 'packageId' }, { title: 'Vị trí x,y,z (mm)', render: (_, r) => `${r.xMm}, ${r.yMm}, ${r.zMm}` }, { title: 'Kích thước hiệu dụng (mm)', render: (_, r) => `${r.effectiveLengthMm} × ${r.effectiveWidthMm} × ${r.effectiveHeightMm}` }, { title: 'Hướng', dataIndex: 'orientation' }]} /></> }))} /> : <Empty description="Chưa có Load Plan đã lưu" />}
      <Typography.Title id="trip-monitor-events" className="trip-monitor-section" tabIndex={-1} level={3}>Lịch sử thực thi</Typography.Title>
      {!!detail.gpsHistory?.length && <Collapse items={[{key:'gps-log',label:'Lịch sử GPS · 20 sự kiện gần nhất',
        children:<Table size="small" rowKey="id" dataSource={detail.gpsHistory} pagination={false}
          columns={[{title:'Thời gian',dataIndex:'occurredAt',render:time},
            {title:'Mức',dataIndex:'level',render:v=>v==='HIGH'?'Ưu tiên':'Cảnh báo'},
            {title:'Sự kiện',render:(_,e)=>e.action==='CLOSE'?'Đã đóng · '+(gpsEvents[e.reason]??e.reason):gpsEvents[e.action]??e.action}]}/>
      }]} />}
      {events && <><Table rowKey="id" pagination={false} dataSource={events.items} scroll={{ x: 850 }} columns={[{ title: 'Sự kiện', dataIndex: 'eventType', render: status }, { title: 'Xảy ra', dataIndex: 'occurredAt', render: time }, { title: 'Server nhận', dataIndex: 'receivedAt', render: time }, { title: 'Stop / task', render: (_, r) => `${r.tripStopId || '—'} / ${r.stopTaskId || '—'}` }, { title: 'Snapshot nguồn', dataIndex: 'sourceSnapshotId', render: v => v || 'Chưa có' }]} /><Pagination current={eventPage} pageSize={events.pageSize} total={events.total} showSizeChanger={false} onChange={setEventPage} /></>}
    </>}
    <Modal title="Bằng chứng giao hàng (POD)" open={!!pod} onCancel={() => setPod(null)} footer={<Button onClick={() => setPod(null)}>Đóng</Button>} destroyOnHidden>
      {podError ? <Alert type="error" message={podError} action={<Button onClick={() => setPodRetry(n => n + 1)}>Tải lại POD</Button>} /> : podUrl ? <img src={podUrl} alt="Bằng chứng giao hàng của lần giao đã chọn" style={{ width: '100%', maxHeight: '65vh', objectFit: 'contain' }} onError={() => setPodError('Không đọc được ảnh POD')} /> : <Spin aria-label="Đang kiểm tra và tải POD" />}
    </Modal>
  </main>;
}
