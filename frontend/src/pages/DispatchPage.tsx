import dayjs, { Dayjs } from 'dayjs';
import { useAuth } from '../context/AuthContext';
import { canOpenTab } from '../utils/navigationAccess';
import { getRealtimeSocket } from '../api/realtime';
import React, { startTransition, useCallback, useMemo, useEffect, useRef, useState } from 'react';
import {
  Row,
  Col,
  Card,
  Select,
  Checkbox,
  Button,
  Tag,
  Typography,
  Space,
  Divider,
  Progress,
  Table,
  Spin,
  Alert,
  DatePicker,
  Form,
  Input,
  Modal,
  Popconfirm,
  App as AntdApp,
} from 'antd';
import {
  CompassOutlined,
  CarOutlined,
  UserOutlined,
  CheckCircleOutlined,
  SendOutlined,
  ThunderboltOutlined,
  ArrowUpOutlined,
  ArrowDownOutlined,
  PlayCircleOutlined,
  PauseCircleOutlined,
} from '@ant-design/icons';
import type { ManualPlanningDriver, ManualShiftRequest } from '../api/client';
import { suggestManualStops } from '../utils/manualDispatchRoute';
import { apiErrorMessage, branchesApi, vehiclesApi, driversApi, ordersApi, tripsApi, mapboxApi } from '../api/client';
import {
  Vehicle,
  Driver,
  Trip,
  Branch,
  LoadProfileResult,
  LegLoadStatus,
  OptimizationResultUI,
} from '../types';
import type { HubReadyOrder } from '../types/hub';
import { readyWarehouseLabel } from '../components/HubReadyOrderDrawer';
import MapboxMap, { type MapMarker } from '../components/MapboxMap';
import FloorPackingVisualizer from '../components/FloorPackingVisualizer';
import WarehouseSelect from '../components/WarehouseSelect';
import TripCosts from '../components/TripCosts';
import { formatDecimal } from '../utils/format';
import { ResourceAvailabilityNotice } from '../components/ResourceAvailabilityNotice';
import { HubVehicleUseApprovals } from '../components/HubVehicleUseApprovals';
import { useHubMutation } from '../utils/useHubResource';
import { calculateDistanceKm, buildRouteProfile, calculateStopMilestonesKm, getStepIndexForDistance } from '../utils/geoSimulation';

const { Title, Text } = Typography;
const loadNumber = new Intl.NumberFormat('vi-VN', { maximumFractionDigits: 3 });
const loadPercent = new Intl.NumberFormat('vi-VN', { style: 'percent', maximumFractionDigits: 2 });

function formatLoadPercent(percent: number) {
  if (percent > 0 && percent < 0.01) return '<0,01%';
  if (percent > 100 && percent < 100.005) return '>100%';
  return loadPercent.format(percent / 100);
}

function ManualShiftApprovals({ requests, error, loading, saving, reload, onDecision }: {
  requests: ManualShiftRequest[]; error: string; loading: boolean; saving: boolean; reload: () => void;
  onDecision: (id: string, decision: 'APPROVED' | 'REJECTED') => Promise<void>;
}) {
  const time = (value: string) => new Date(value).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' });
  return <details style={{ marginBottom: 16 }} onToggle={event => { if (event.currentTarget.open) reload(); }}>
    <summary>Yêu cầu bổ sung ca{requests.length ? ` (${requests.length} chờ duyệt)` : ''}</summary>
    <Button onClick={reload}>Tải lại yêu cầu ca</Button>
    {error && <Alert type="error" showIcon message={error} />}
    <Table rowKey="id" size="small" dataSource={requests} loading={loading} pagination={false} scroll={{ x: 700 }}
      locale={{ emptyText: error ? 'Chưa tải được yêu cầu ca' : 'Không có yêu cầu ca chờ duyệt' }} columns={[
      { title: 'Tài xế và kho', render: (_, row) => <>{row.driver.fullName} · {row.warehouse.name}</> },
      { title: 'Khung giờ', render: (_, row) => <>{time(row.startsAt)} → {time(row.endsAt)}</> },
      { title: 'Lý do', dataIndex: 'reason' },
      { title: 'Thao tác', render: (_, row) => <Space wrap>
        <Popconfirm title="Tài xế có thể nhận việc tại kho đúng giờ?" okText="Duyệt ca" cancelText="Quay lại"
          disabled={saving} onConfirm={() => onDecision(row.id, 'APPROVED')}><Button disabled={saving}>Duyệt ca</Button></Popconfirm>
        <Popconfirm title="Từ chối yêu cầu bổ sung ca này?" okText="Từ chối" cancelText="Quay lại"
          disabled={saving} onConfirm={() => onDecision(row.id, 'REJECTED')}><Button danger disabled={saving}>Từ chối</Button></Popconfirm>
      </Space> },
    ]} />
  </details>;
}

const DispatchPage: React.FC<{ publishView?: boolean }> = ({ publishView = false }) => {
  const createCommandRef = useRef<{ payloadHash: string; key: string } | null>(null);
  const { message } = AntdApp.useApp();
  const { can, branchId, user } = useAuth();
  const publishMutation = useHubMutation();
  const [pendingPublish, setPendingPublish] = useState<{ id: string; version: number; tripNumber: string }>();
  const canPlan = !publishView && can('trips.plan');
  const approvalOnly = !publishView && !canPlan && can('trips.approve');
  const canLoadPlanningInputs = canPlan && Boolean(branchId);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [windowVehicles, setWindowVehicles] = useState<Vehicle[]>([]);
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [manualDrivers, setManualDrivers] = useState<ManualPlanningDriver[]>([]);
  const [driversLoading, setDriversLoading] = useState(false);
  const [driverRefresh, setDriverRefresh] = useState(0);
  const [driverLoadError, setDriverLoadError] = useState('');
  const [shiftDriver, setShiftDriver] = useState<ManualPlanningDriver>();
  const [shiftForm] = Form.useForm<{ reason: string }>();
  const shiftMutation = useHubMutation();
  const [shiftRequests, setShiftRequests] = useState<ManualShiftRequest[]>([]);
  const [shiftError, setShiftError] = useState('');
  const [shiftLoading, setShiftLoading] = useState(false);
  const [shiftRevision, setShiftRevision] = useState(0);
  const [orders, setOrders] = useState<HubReadyOrder[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [loading, setLoading] = useState(false);
  const dataRequest = useRef(0);
  const [loadError, setLoadError] = useState('');
  const [mapBranch, setMapBranch] = useState<Branch | null>(null);
  const [branchMapError, setBranchMapError] = useState('');
  const [branchMapRetry, setBranchMapRetry] = useState(0);
  const [submitting, setSubmitting] = useState(false);

  // Form State
  const [selectedVehicleId, setSelectedVehicleId] = useState<string>('');
  const [selectedDriverId, setSelectedDriverId] = useState<string>('');
  const [selectedOrderIds, setSelectedOrderIds] = useState<string[]>([]);
  const [plannedTimes, setPlannedTimes] = useState<[Dayjs, Dayjs]>([
    dayjs().add(30, 'minute'),
    dayjs().add(8, 'hour'),
  ]);
  const [startLocation, setStartLocation] = useState<{
    locationId?: string;
    address: string;
    latitude: number;
    longitude: number;
  } | null>(null);
  const [endLocation, setEndLocation] = useState<{
    locationId?: string;
    address: string;
    latitude: number;
    longitude: number;
  } | null>(null);

  // Selected Trip & Active Analysis State
  const [activeTrip, setActiveTrip] = useState<Trip | null>(null);
  const [requestedTripId] = useState(() => new URLSearchParams(window.location.search).get('trip'));
  const [editingTripId, setEditingTripId] = useState<string | null>(null);
  const [loadProfile, setLoadProfile] = useState<LoadProfileResult | null>(null);
  const retainedStops = (trips.find((trip) => trip.id === activeTrip?.id) ?? activeTrip)
    ?.stops.filter((stop) => stop.deliveryAttempts?.length) ?? [];
  const [loadProfileError, setLoadProfileError] = useState('');
  const [profileLoading, setProfileLoading] = useState(false);
  const profileRequest = useRef(0);
  const [optimizing, setOptimizing] = useState(false);
  const [optimization, setOptimization] = useState<{ inputKey: string; result: OptimizationResultUI } | null>(null);
  const [orderedStopIds, setOrderedStopIds] = useState<string[]>([]);
  const [draftRouteGeometry, setDraftRouteGeometry] = useState<any>(null);
  const [draftRouteStats, setDraftRouteStats] = useState<{ distanceKm: number; durationMinutes: number } | null>(null);
  const [draftRouteError, setDraftRouteError] = useState<string | null>(null);
  const [enableSim, setEnableSim] = useState<boolean>(false);
  const [packingStep, setPackingStep] = useState(0);
  const optimizationInputKey = JSON.stringify([branchId, selectedVehicleId, selectedOrderIds]);
  const latestOptimizationInput = useRef(optimizationInputKey);
  useEffect(() => {
    latestOptimizationInput.current = optimizationInputKey;
  }, [optimizationInputKey]);

  const planningStartAt = plannedTimes[0].toISOString();
  const planningEndAt = plannedTimes[1].toISOString();
  const departureId = startLocation?.locationId;
  const canApproveShifts = !publishView && Boolean(branchId && can('trips.approve', { branchId }));
  useEffect(() => {
    if (!branchId || !canApproveShifts || shiftRevision === 0) return;
    let live = true;
    setShiftRequests([]);
    setShiftError('');
    setShiftLoading(true);
    void driversApi.manualShiftRequests(branchId).then(({ data }) => {
      if (live) setShiftRequests(data);
    }).catch(error => { if (live) setShiftError(apiErrorMessage(error)); })
      .finally(() => { if (live) setShiftLoading(false); });
    return () => { live = false; };
  }, [branchId, canApproveShifts, shiftRevision]);
  useEffect(() => {
    if (!canLoadPlanningInputs || !branchId || (!editingTripId && !departureId)) {
      setManualDrivers([]);
      setWindowVehicles([]);
      setDriversLoading(false);
      setDriverLoadError('');
      return;
    }
    let current = true;
    setDriversLoading(true);
    setDriverLoadError('');
    const loadDrivers = async () => {
      try {
        if (editingTripId) {
          const { data } = await driversApi.getAvailable(branchId, 'HUB_TO_HUB', planningStartAt);
          if (!current) return;
          setDrivers(data);
        } else if (departureId) {
          const [{ data }, { data: availableVehicles }] = await Promise.all([
            driversApi.manualPlanning(branchId, departureId, planningStartAt, planningEndAt),
            vehiclesApi.getAvailable(branchId, 'HUB_TO_HUB', planningStartAt, planningEndAt),
          ]);
          if (!current) return;
          setManualDrivers(data);
          setWindowVehicles(availableVehicles);
          setSelectedVehicleId(id => availableVehicles.some(vehicle => vehicle.id === id
            && vehicle.planningDepotLocation?.id === departureId) ? id : '');
          setSelectedDriverId(id => data.some(driver => driver.id === id && driver.eligibility === 'COVERED') ? id : '');
        }
      } catch (error) {
        if (!current) return;
        setDrivers([]);
        setManualDrivers([]);
        setWindowVehicles([]);
        setDriverLoadError(apiErrorMessage(error));
      } finally {
        if (current) setDriversLoading(false);
      }
    };
    void loadDrivers();
    return () => { current = false; };
  }, [branchId, canLoadPlanningInputs, departureId, driverRefresh, editingTripId, planningStartAt, planningEndAt]);

  const [orderSearch, setOrderSearch] = useState('');
  const [visibleCount, setVisibleCount] = useState(50);
  const filteredOrders = useMemo(() => {
    const search = orderSearch.trim().toLowerCase();
    return search ? orders.filter(order => order.orderNumber.toLowerCase().includes(search)) : orders;
  }, [orders, orderSearch]);

  const loadManualOrders = async (request: number) => {
    const rows: HubReadyOrder[] = [];
    if (!canLoadPlanningInputs) return rows;
    let total: number | undefined;
    do {
      const page = await ordersApi.getAvailableForDispatch(branchId, 'HUB_TO_HUB', 'MANUAL', { limit: 250, offset: rows.length });
      if (request !== dataRequest.current) return [];
      const count = page.summary?.totalOrders ?? page.data.length;
      if ((total !== undefined && total !== count) || (!page.data.length && rows.length < count)) {
        throw new Error('Danh sách đơn đã thay đổi. Vui lòng tải lại.');
      }
      total = count;
      rows.push(...page.data);
    } while (rows.length < total);
    if (rows.length !== total || new Set(rows.map(row => row.id)).size !== total) {
      throw new Error('Danh sách đơn đã thay đổi. Vui lòng tải lại.');
    }
    return rows;
  };

  const fetchData = async () => {
    const request = ++dataRequest.current;
    try {
      setLoading(true);
      setLoadError('');
      setDriverRefresh(value => value + 1);
      const [vRes, oRes, tRes] = await Promise.all([
        canLoadPlanningInputs ? vehiclesApi.getAvailable(branchId, 'HUB_TO_HUB') : { data: [] },
        loadManualOrders(request),
        tripsApi.getAll(publishView || approvalOnly ? 'PLANNED' : undefined),
      ]);
      if (request !== dataRequest.current) return;
      setVehicles(vRes.data);
      setOrders(oRes);
      const visibleTrips = publishView || approvalOnly
        ? tRes.data.filter(trip => trip.status === 'PLANNED' && (!approvalOnly || trip.approvedPlanVersion !== trip.version))
        : tRes.data;
      setTrips(visibleTrips);

      if (!editingTripId) setSelectedVehicleId(id => vRes.data.some(vehicle => vehicle.id === id) ? id : '');
      const selected = visibleTrips.find(trip => trip.id === (activeTrip?.id ?? requestedTripId)) ?? visibleTrips[0];
      setActiveTrip(selected ?? null);
      if (selected) {
        fetchLoadProfile(selected.id);
      } else {
        profileRequest.current++;
        setLoadProfile(null);
        setLoadProfileError('');
        setProfileLoading(false);
      }
    } catch (error) {
      if (request !== dataRequest.current) return;
      setLoadError(apiErrorMessage(error));
      message.error('Lỗi khi tải dữ liệu điều phối');
    } finally {
      if (request === dataRequest.current) setLoading(false);
    }
  };

  useEffect(() => {
    const requests = dataRequest;
    const profiles = profileRequest;
    fetchData();
    return () => { requests.current++; profiles.current++; };
    // Initial load only; later refreshes are triggered explicitly after mutations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let live = true;
    setMapBranch(null);
    setBranchMapError('');
    if (!branchId) return;
    void branchesApi.getById(branchId).then(({ data }) => {
      if (!Number.isFinite(data.latitude) || !Number.isFinite(data.longitude)
        || Math.abs(data.latitude) > 90 || Math.abs(data.longitude) > 180) {
        throw new Error('Chi nhánh chưa có tọa độ hợp lệ.');
      }
      if (live) setMapBranch(data);
    }).catch(error => { if (live) setBranchMapError(apiErrorMessage(error)); });
    return () => { live = false; };
  }, [branchId, branchMapRetry]);

  const refreshDataRef = useRef(fetchData);
  refreshDataRef.current = fetchData;
  useEffect(() => {
    const socket = getRealtimeSocket();
    if (!socket) return;
    let live = true;
    const refreshTrips = () => { void refreshDataRef.current(); };
    const joinBranch = () => {
      if (!branchId) { refreshTrips(); return; }
      // Reload after joining so an approval during reconnect is included in the snapshot.
      socket.timeout(5000).emit('join:branch', branchId, () => { if (live) refreshTrips(); });
    };
    socket.on('trip:updated', refreshTrips);
    socket.on('hub:order-updated', refreshTrips);
    socket.on('hub:planning-queue-updated', refreshTrips);
    socket.on('connect', joinBranch);
    if (socket.connected) joinBranch();
    return () => {
      live = false;
      socket.off('trip:updated', refreshTrips);
      socket.off('hub:order-updated', refreshTrips);
      socket.off('hub:planning-queue-updated', refreshTrips);
      socket.off('connect', joinBranch);
    };
  }, [branchId]);

  const fetchLoadProfile = async (tripId: string) => {
    const request = ++profileRequest.current;
    setLoadProfile(null); setLoadProfileError(''); setProfileLoading(true);
    try {
      const res = await tripsApi.getLoadProfile(tripId);
      if (request === profileRequest.current) setLoadProfile(res.data);
    } catch (err) {
      if (request === profileRequest.current) setLoadProfileError(apiErrorMessage(err));
    } finally { if (request === profileRequest.current) setProfileLoading(false); }
  };

  const handleSelectTrip = (trip: Trip) => {
    setEnableSim(false);
    setActiveTrip(trip);
    fetchLoadProfile(trip.id);
  };

  const handleStartEdit = (trip: Trip) => {
    setEnableSim(false);
    setOptimization(null);
    const operationalStops = trip.stops
      .filter((stop) => stop.stopType === 'PICKUP' || stop.stopType === 'DELIVERY')
      .sort((a, b) => a.sequence - b.sequence);
    const orderIds = Array.from(new Set(
      operationalStops.flatMap((stop) => stop.tasks.map((task) => task.orderId).filter(Boolean)),
    )) as string[];
    const startStop = trip.stops.find((stop) => stop.stopType === 'DEPOT_START');
    const endStop = trip.stops.find((stop) => stop.stopType === 'DEPOT_END');

    setEditingTripId(trip.id);
    setActiveTrip(trip);
    setSelectedVehicleId(trip.vehicleId);
    setSelectedDriverId(trip.assignments.find((assignment) => assignment.role === 'PRIMARY')?.driver.id ?? '');
    setSelectedOrderIds(orderIds);
    setOrderedStopIds(
      operationalStops
        .map((stop) => stop.tasks.find((task) => task.orderStopId)?.orderStopId)
        .filter((stopId): stopId is string => Boolean(stopId)),
    );
    setPlannedTimes([dayjs(trip.plannedStartTime), dayjs(trip.plannedEndTime)]);
    setStartLocation(trip.planningSnapshot?.startLocation ? { ...trip.planningSnapshot.startLocation, locationId: trip.planningSnapshot.startLocation.locationId ?? startStop?.locationId ?? undefined } : (startStop ? {
      locationId: startStop.locationId ?? undefined,
      address: startStop.address,
      latitude: startStop.latitude,
      longitude: startStop.longitude,
    } : null));
    setEndLocation(trip.planningSnapshot?.endLocation ? { ...trip.planningSnapshot.endLocation, locationId: trip.planningSnapshot.endLocation.locationId ?? endStop?.locationId ?? undefined } : (endStop ? {
      locationId: endStop.locationId ?? undefined,
      address: endStop.address,
      latitude: endStop.latitude,
      longitude: endStop.longitude,
    } : null));
  };

  const handleUpdateTripPlan = async () => {
    if (!activeTrip || editingTripId !== activeTrip.id) return;
    if (!selectedVehicleId || !selectedDriverId || !startLocation || !endLocation) {
      return message.warning('Vui lòng chọn đủ xe, tài xế, điểm đầu và điểm cuối');
    }
    try {
      setSubmitting(true);
      const res = await tripsApi.updatePlan(activeTrip.id, {
        expectedVersion: activeTrip.version,
        vehicleId: selectedVehicleId,
        driverId: selectedDriverId,
        plannedStartTime: plannedTimes[0].toISOString(),
        plannedEndTime: plannedTimes[1].toISOString(),
        startLocation,
        endLocation,
        orderedStopIds,
        notes: activeTrip.notes,
      });
      setActiveTrip(res.data);
      setEditingTripId(null);
      await fetchLoadProfile(res.data.id);
      await fetchData();
      message.success(`Đã lưu Trip Plan ${res.data.tripNumber}`);
    } catch (err: any) {
      message.error(err.response?.data?.message || 'Không thể cập nhật Trip Plan');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCreateTrip = async () => {
    if (!branchId) return message.warning('Hãy chọn chi nhánh làm việc trên thanh điều hướng');
    if (!selectedVehicleId) {
      return message.warning('Vui lòng chọn xe tải thực hiện chuyến đi');
    }
    if (!selectedDriverId) {
      return message.warning('Vui lòng phân công tài xế');
    }
    if (selectedOrderIds.length === 0) {
      return message.warning('Vui lòng chọn ít nhất một đơn hàng để ghép vào chuyến');
    }
    if (!startLocation || !endLocation) {
      return message.warning('Vui lòng xác nhận điểm đầu và điểm cuối độc lập của chuyến');
    }
    if (!plannedTimes[0].isBefore(plannedTimes[1])) {
      return message.warning('Thời gian bắt đầu phải trước thời gian kết thúc');
    }

    const selectedOrder = orders.find(order => selectedOrderIds.includes(order.id));
    const relayLeg = selectedOrder?.hubRelayLeg;
    const partialRecovery = selectedOrder?.hubPartialRecovery;
    const payloadHash = JSON.stringify({
      selectedVehicleId,
      selectedDriverId,
      selectedOrderIds,
      orderedStopIds,
      plannedStartTime: plannedTimes[0].toISOString(),
      plannedEndTime: plannedTimes[1].toISOString(),
      startLocation,
      endLocation,
      relayLeg,
      partialRecovery,
    });
    if (createCommandRef.current?.payloadHash !== payloadHash) {
      createCommandRef.current = { payloadHash, key: crypto.randomUUID() };
    }

    try {
      setSubmitting(true);
      const res = await tripsApi.create({
        idempotencyKey: createCommandRef.current.key,
        vehicleId: selectedVehicleId,
        driverId: selectedDriverId,
        plannedStartTime: plannedTimes[0].toISOString(),
        plannedEndTime: plannedTimes[1].toISOString(),
        startLocation,
        endLocation,
        orderIds: selectedOrderIds,
        ...(relayLeg === 'OUTBOUND' ? { hubRelayLeg: relayLeg } : {}),
        ...(partialRecovery ? { hubPartialRecovery: true } : {}),
        orderedStopIds,
        notes: 'Chuyến ghép đơn điều phối thủ công',
      });

      message.success(`Đã tạo thành công chuyến đi ${res.data.tripNumber}!`);
      setActiveTrip(res.data);
      createCommandRef.current = null;
      setSelectedOrderIds([]);
      setOrderedStopIds([]);
      setSelectedVehicleId('');
      setSelectedDriverId('');
      setOptimization(null);
      fetchLoadProfile(res.data.id);
      fetchData();
    } catch (err: any) {
      message.error(err.response?.data?.message || 'Không thể tạo chuyến đi do vi phạm quy tắc');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApproveTrip = async (costRevision?: string) => {
    if (!activeTrip) return;
    try {
      setSubmitting(true);
      await tripsApi.approve(activeTrip.id, activeTrip.version, costRevision);
      message.success('Đã duyệt phiên bản kế hoạch');
      void fetchData();
    } catch (error) {
      message.error(apiErrorMessage(error));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePublishTrip = async (trip: { id: string; version: number; tripNumber: string }) => {
    const { id, version } = trip;
    const response = await publishMutation.run('publish-trip', { id, version },
      key => tripsApi.publish(id, version, key), user?.id);
    if (response.ok) {
      setPendingPublish(undefined);
      void message.success(`Đã phát hành chuyến ${response.value.data.tripNumber}`);
      void fetchData();
    } else if (response.status === undefined || response.status >= 500) {
      setPendingPublish(trip);
    } else {
      setPendingPublish(undefined);
    }
  };

  const handleRunOptimization = async () => {
    if (!branchId) return message.warning('Hãy chọn chi nhánh làm việc trên thanh điều hướng');
    if (!selectedVehicleId) {
      return message.warning('Vui lòng chọn xe tải để tối ưu tuyến');
    }
    if (selectedOrderIds.length === 0) {
      return message.warning('Vui lòng chọn ít nhất 1 đơn hàng để tối ưu');
    }
    if (orders.some(order => (order.hubRelayLeg || order.hubPartialRecovery) && selectedOrderIds.includes(order.id))) {
      return message.info('Dùng Lập chuyến để chọn xe, tài xế và lịch cho chặng này.');
    }

    try {
      setOptimizing(true);
      const res = await tripsApi.optimize({ vehicleId: selectedVehicleId, orderIds: selectedOrderIds });
      if (latestOptimizationInput.current !== optimizationInputKey) return;
      setOptimization({ inputKey: optimizationInputKey, result: res.data });
      setPackingStep(0);
      if (res.data.status === 'SUCCESS') {
        setOrderedStopIds(res.data.stops.map((stop) => stop.order_stop_id ?? stop.location_id));
        message.success(
          `Thuật toán tối ưu đã lập tuyến thành công! Cự ly: ${formatDecimal(res.data.total_distance_km)} km, thời gian: ${formatDecimal(res.data.total_duration_minutes)} phút, xếp dỡ 2D hợp lệ.`
        );
      } else {
        message.warning(`Kết quả tối ưu: ${res.data.status}`);
      }
    } catch (err: any) {
      message.error(err.response?.data?.message || 'Lỗi khi gọi Optimization Engine (FastAPI)');
    } finally {
      setOptimizing(false);
    }
  };

  const handleOrderToggle = (order: HubReadyOrder, checked: boolean) => {
    if (checked) {
      if (selectedOrderIds.length && (order.hubRelayLeg || order.hubPartialRecovery
        || orders.some(row => selectedOrderIds.includes(row.id) && (row.hubRelayLeg || row.hubPartialRecovery)))) {
        void message.warning('Chặng trung chuyển hoặc phần kiện cần xếp lại phải lập chuyến riêng.');
        return;
      }
    }
    const next = checked ? [...selectedOrderIds, order.id] : selectedOrderIds.filter(id => id !== order.id);
    setSelectedOrderIds(next);
    setOrderedStopIds(suggestManualStops(orders.filter(row => next.includes(row.id))));
    setOptimization(null);
  };

  const moveStop = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= orderedStopIds.length) return;
    const next = [...orderedStopIds];
    [next[index], next[target]] = [next[target], next[index]];
    if (!editingTripId && chosenOrders.some(order => {
      const orderStops = [...order.stops].sort((a, b) => a.sequence - b.sequence);
      return orderStops.some((stop, i) => i > 0 && next.indexOf(stop.id) < next.indexOf(orderStops[i - 1].id));
    })) {
      void message.warning('Điểm lấy hàng phải đứng trước điểm giao của cùng đơn.');
      return;
    }
    setOptimization(null);
    setOrderedStopIds(next);
  };

  const editingVehicle = editingTripId === activeTrip?.id ? activeTrip.vehicle : undefined;

  // Tính tổng trọng tải tạm tính của các đơn đang chọn
  const chosenOrders = useMemo(
    () => orders.filter((o) => selectedOrderIds.includes(o.id)),
    [orders, selectedOrderIds],
  );
  const estimatedWeight = chosenOrders.reduce((sum, o) => sum + o.totalWeightKg, 0);
  const estimatedVolume = chosenOrders.reduce((sum, o) => sum + o.totalVolumeM3, 0);

  const selectedStopById = useMemo(() => {
    const map = new Map<string, {
      id: string;
      type: 'PICKUP' | 'DELIVERY';
      locationId?: string | null;
      address: string;
      latitude: number;
      longitude: number;
      orderNumber: string;
    }>(
      chosenOrders.flatMap((order) =>
        order.stops.map((stop) => ({
          ...stop,
          orderNumber: order.orderNumber,
        })),
      ).map((stop) => [stop.id, stop]),
    );
    if (editingTripId === activeTrip?.id) {
      activeTrip.stops
        .filter((stop) => stop.stopType === 'PICKUP' || stop.stopType === 'DELIVERY')
        .forEach((stop) => {
          const task = stop.tasks.find((candidate) => candidate.orderStopId);
          if (task?.orderStopId) {
            map.set(task.orderStopId, {
              id: task.orderStopId,
              locationId: stop.locationId,
              type: stop.stopType === 'PICKUP' ? 'PICKUP' : 'DELIVERY',
              address: stop.address,
              latitude: stop.latitude,
              longitude: stop.longitude,
              orderNumber: task.order?.orderNumber ?? 'Đơn đã phân công',
            });
          }
        });
    }
    return map;
  }, [activeTrip, chosenOrders, editingTripId]);

  const endpointOptions = useMemo(() => {
    const pickups = new Map<string, { label: string; location: NonNullable<typeof startLocation> }>();
    const deliveries = new Map<string, { label: string; location: NonNullable<typeof endLocation> }>();
    for (const id of orderedStopIds) {
      const stop = selectedStopById.get(id);
      if (!stop?.locationId) continue;
      const warehouse = chosenOrders.flatMap(order => order.stops).find(row => row.id === id);
      const label = warehouse ? readyWarehouseLabel(warehouse) : stop.address;
      const location = { locationId: stop.locationId, address: stop.address, latitude: stop.latitude, longitude: stop.longitude };
      (stop.type === 'PICKUP' ? pickups : deliveries).set(stop.locationId, { label, location });
    }
    return { pickups, deliveries };
  }, [chosenOrders, orderedStopIds, selectedStopById]);

  useEffect(() => {
    if (editingTripId) return;
    const { pickups, deliveries } = endpointOptions;
    setStartLocation(current => current?.locationId && pickups.has(current.locationId)
      ? current : pickups.values().next().value?.location ?? null);
    const finalDelivery = [...orderedStopIds].reverse().map(id => selectedStopById.get(id))
      .find(stop => stop?.type === 'DELIVERY');
    setEndLocation(current => current?.locationId && deliveries.has(current.locationId)
      ? current : finalDelivery?.locationId ? deliveries.get(finalDelivery.locationId)?.location ?? null : null);
  }, [editingTripId, endpointOptions, orderedStopIds, selectedStopById]);

  const eligibleVehicles = editingTripId ? vehicles : windowVehicles.filter(vehicle =>
    departureId && vehicle.planningDepotLocation?.id === departureId);
  const vehicleOptions = editingVehicle && !eligibleVehicles.some(vehicle => vehicle.id === editingVehicle.id)
    ? [editingVehicle, ...eligibleVehicles] : eligibleVehicles;
  const selectedVehicle = vehicleOptions.find(vehicle => vehicle.id === selectedVehicleId);
  const nearbyVehicles = !editingTripId && startLocation ? windowVehicles.flatMap(vehicle => {
    const depot = vehicle.planningDepotLocation;
    if (!depot || depot.id === departureId) return [];
    const distanceKm = calculateDistanceKm(
      startLocation.latitude, startLocation.longitude, depot.latitude, depot.longitude,
    );
    return distanceKm <= 50 ? [{ vehicle, distanceKm }] : [];
  }).sort((a, b) => a.distanceKm - b.distanceKm) : [];
  const coveredDrivers = manualDrivers.filter(driver => driver.eligibility === 'COVERED');
  const driversNeedingShift = manualDrivers.filter(driver => driver.eligibility === 'NEEDS_SHIFT');
  const selectedCoveredDriver = coveredDrivers.some(driver => driver.id === selectedDriverId);
  const planningBlockers = !editingTripId ? [
    ...(!selectedOrderIds.length ? ['Chọn ít nhất một đơn.'] : []),
    ...(!startLocation || !endLocation ? ['Chọn kho xuất phát và kho kết thúc.'] : []),
    ...(driversLoading ? ['Đang kiểm tra xe và ca tài xế.'] : driverLoadError ? ['Tải lại tài nguyên để kiểm tra xe và tài xế.']
      : departureId ? [
        ...(!selectedVehicle ? [vehicleOptions.length ? 'Chọn xe tải.' : 'Chưa có xe phù hợp tại kho xuất phát.'] : []),
        ...(!selectedCoveredDriver ? [coveredDrivers.length ? 'Chọn tài xế có ca phù hợp.'
          : driversNeedingShift.length ? 'Cần bổ sung ca cho tài xế.' : 'Chưa có tài xế phù hợp.'] : []),
      ] : []),
  ] : [];
  const sendShiftRequest = async ({ reason }: { reason: string }) => {
    if (!branchId || !departureId || !shiftDriver || driversLoading || driverLoadError
      || !driversNeedingShift.some(driver => driver.id === shiftDriver.id)) return;
    const body = { branchId, warehouseId: departureId, driverId: shiftDriver.id,
      startsAt: planningStartAt, endsAt: planningEndAt, reason: reason.trim() };
    const result = await shiftMutation.run('request-manual-shift', body, key => driversApi.requestManualShift(body, key));
    if (result.ok) {
      setShiftDriver(undefined);
      void message.success('Đã gửi yêu cầu. Chờ trưởng điều phối duyệt, sau đó tải lại tài nguyên.');
    }
  };
  const decideShift = async (id: string, decision: 'APPROVED' | 'REJECTED') => {
    if (!branchId || !canApproveShifts) return;
    const result = await shiftMutation.run('decide-manual-shift', { id, branchId, decision },
      key => driversApi.decideManualShift(id, branchId, decision, key));
    if (result.ok || result.status === 409) setShiftRevision(value => value + 1);
    if (result.ok) {
      setDriverRefresh(value => value + 1);
      void message.success(decision === 'APPROVED' ? 'Đã duyệt ca bổ sung' : 'Đã từ chối yêu cầu ca');
    }
  };

  // Tự động kết nối tuyến đường qua dịch vụ routing ngay khi người dùng chọn đơn / đổi thứ tự điểm dừng
  useEffect(() => {
    setEnableSim(false);
    setPackingStep(0);
    setDraftRouteGeometry(null);
    setDraftRouteStats(null);
    setDraftRouteError(null);
    if (selectedStopById.size === 0 || orderedStopIds.length === 0) {
      return;
    }

    const rawCoords: [number, number][] = [];

    if (selectedVehicle?.currentLongitude != null && selectedVehicle.currentLatitude != null) {
      rawCoords.push([selectedVehicle.currentLongitude, selectedVehicle.currentLatitude]);
    }
    if (startLocation) {
      rawCoords.push([startLocation.longitude, startLocation.latitude]);
    }

    // Các điểm dừng theo thứ tự đã sắp xếp
    orderedStopIds.forEach((stopId) => {
      const stop = selectedStopById.get(stopId);
      if (stop) {
        rawCoords.push([stop.longitude, stop.latitude]);
      }
    });
    if (endLocation) {
      rawCoords.push([endLocation.longitude, endLocation.latitude]);
    }

    const coords: [number, number][] = [];
    for (const pt of rawCoords) {
      const prev = coords[coords.length - 1];
      if (!prev || Math.abs(prev[0] - pt[0]) > 1e-6 || Math.abs(prev[1] - pt[1]) > 1e-6) {
        coords.push(pt);
      }
    }

    if (coords.length < 2) {
      setDraftRouteGeometry(null);
      setDraftRouteStats(null);
      return;
    }

    const controller = new AbortController();
    void mapboxApi.getDrivingRouteThrough(coords, controller.signal).then(route => {
      if (controller.signal.aborted) return;
      if (!route) {
        setDraftRouteGeometry(null);
        setDraftRouteStats(null);
        setDraftRouteError('Không tính được đường qua các điểm đã chọn.');
        return;
      }
      setDraftRouteGeometry({ type: 'LineString', coordinates: route.coordinates });
      setDraftRouteStats({ distanceKm: Math.round(route.distanceMeters / 100) / 10, durationMinutes: Math.round(route.durationSeconds / 60) });
      setDraftRouteError(null);
    });
    return () => controller.abort();
  }, [
    chosenOrders,
    endLocation,
    orderedStopIds,
    selectedStopById,
    selectedVehicle?.currentLatitude,
    selectedVehicle?.currentLongitude,
    startLocation,
  ]);

  const hasDraft = chosenOrders.length > 0;
  const savedGeometry = useMemo(() => {
    if (!activeTrip?.routeGeometry) return null;
    try {
      return JSON.parse(activeTrip.routeGeometry);
    } catch {
      return null;
    }
  }, [activeTrip?.routeGeometry]);
  const routeGeometry = hasDraft ? draftRouteGeometry : savedGeometry;
  const optimizationResult = hasDraft && optimization?.inputKey === optimizationInputKey
    && optimization.result.stops.length === orderedStopIds.length
    && optimization.result.stops.every((stop, index) => stop.location_id === orderedStopIds[index])
    ? optimization.result : null;
  const packingMilestonesKm = useMemo(() => {
    if (!optimizationResult || draftRouteGeometry?.type !== 'LineString' || draftRouteGeometry.coordinates?.length < 2) return [];
    return calculateStopMilestonesKm(buildRouteProfile(draftRouteGeometry.coordinates), optimizationResult.stops);
  }, [draftRouteGeometry, optimizationResult]);
  const syncPackingStep = useCallback((_progress: number, _coordinate: [number, number], _speed: number, traveledKm: number) => {
    if (packingMilestonesKm.length) {
      const step = getStepIndexForDistance(packingMilestonesKm, traveledKm);
      startTransition(() => setPackingStep(step));
    }
  }, [packingMilestonesKm]);
  const stopSimulation = useCallback(() => setEnableSim(false), []);
  const canSimulate = routeGeometry?.type === 'LineString'
    && Array.isArray(routeGeometry.coordinates)
    && routeGeometry.coordinates.length >= 2;
  const isSimulating = enableSim && canSimulate;
  const toggleSimulation = () => {
    if (!isSimulating) setPackingStep(0);
    setEnableSim(!isSimulating);
  };

  // Chuẩn bị markers hiển thị trên Mapbox Map
  const mapMarkers = useMemo(() => {
    const markers: MapMarker[] = [];

    if (hasDraft) {
      if (startLocation) {
        markers.push({
          id: 'draft-depot',
          latitude: startLocation.latitude,
          longitude: startLocation.longitude,
          title: 'Điểm bắt đầu chuyến',
          subtitle: startLocation.address,
          type: 'DEPOT',
        });
      }
      const stopById = new Map(chosenOrders.flatMap((order) => order.stops).map((stop) => [stop.id, stop]));
      orderedStopIds.forEach((stopId, index) => {
        const stop = stopById.get(stopId);
        if (!stop) return;
        markers.push({
          id: stop.id,
          latitude: stop.latitude,
          longitude: stop.longitude,
          title: `${index + 1}. ${stop.type === 'PICKUP' ? 'Nhận hàng' : 'Giao hàng'}`,
          subtitle: stop.address,
          type: stop.type,
          sequence: index + 1,
        });
      });
      if (endLocation) {
        markers.push({
          id: 'draft-end',
          latitude: endLocation.latitude,
          longitude: endLocation.longitude,
          title: 'Điểm kết thúc chuyến',
          subtitle: endLocation.address,
          type: 'DEPOT',
        });
      }
    } else if (activeTrip) {
      activeTrip.stops.forEach((stop) => {
        const { stopType } = stop;
        const action = {
          DEPOT_START: 'Xuất phát',
          DEPOT_END: 'Kết thúc chuyến',
          PICKUP: 'Lấy hàng',
          DELIVERY: 'Giao hàng',
        }[stopType];
        const isCargoStop = stopType === 'PICKUP' || stopType === 'DELIVERY';
        markers.push({
          id: stop.id,
          latitude: stop.latitude,
          longitude: stop.longitude,
          title: isCargoStop ? `Điểm ${stop.sequence} · ${action}` : action,
          subtitle: stop.address,
          type: isCargoStop ? stopType : 'DEPOT',
          sequence: stop.sequence,
        });
      });
    }
    return markers;
  }, [activeTrip, chosenOrders, endLocation, hasDraft, orderedStopIds, startLocation]);

  const loadColumns = [
    {
      title: 'Chặng / Điểm Dừng',
      key: 'stop',
      render: (_: unknown, r: LegLoadStatus) => (
        <div>
          <Tag color={r.stopType === 'PICKUP' ? 'green' : 'orange'}>
            #{r.stopIndex} {r.action === 'LOAD' ? 'BỐC HÀNG (+)' : 'DỠ HÀNG (-)'}
          </Tag>
          <div style={{ fontSize: '12px', marginTop: '4px', maxWidth: 260 }}>{r.stopAddress}</div>
        </div>
      ),
    },
    {
      title: 'Tải Trọng Trên Xe (kg)',
      key: 'weight',
      render: (_: unknown, r: LegLoadStatus) => (
        <div>
          <strong>{loadNumber.format(r.currentWeightKg)} kg</strong>
          <Progress
            percent={r.weightUtilizationPercent}
            format={() => formatLoadPercent(r.weightUtilizationPercent)}
            size="small"
            status={r.weightUtilizationPercent > 100 ? 'exception' : 'active'}
          />
        </div>
      ),
    },
    {
      title: 'Thể Tích (m³)',
      key: 'volume',
      render: (_: unknown, r: LegLoadStatus) => (
        <div>
          <span>{loadNumber.format(r.currentVolumeM3)} m³</span>
          <Progress
            percent={r.volumeUtilizationPercent}
            format={() => formatLoadPercent(r.volumeUtilizationPercent)}
            size="small"
            strokeColor="#10b981"
            status={r.volumeUtilizationPercent > 100 ? 'exception' : 'normal'}
          />
        </div>
      ),
    },
  ];

  if (loading && trips.length === 0) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', height: '60vh', gap: '16px' }}>
        <Spin size="large" />
        <Text type="secondary">Đang tải bàn điều phối...</Text>
      </div>
    );
  }

  return (
    <div className="tms-page dispatch-planning">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
        <div>
          <Title level={4} style={{ margin: 0 }}>
            <CompassOutlined style={{ color: '#1d4ed8', marginRight: '8px' }} />
            {approvalOnly ? 'Duyệt kế hoạch liên kho' : publishView ? 'Duyệt và phát hành lại chuyến' : 'Lập kế hoạch liên kho'}
          </Title>
          <Text type="secondary">
            {approvalOnly
              ? 'Kiểm tra tuyến và phương án xếp/dỡ trước khi duyệt kế hoạch của Điều phối viên.'
              : publishView ? 'Kiểm tra tuyến, tài xế và dự toán trước khi phát hành lại chuyến.'
              : 'Chọn đơn, sắp thứ tự điểm dừng, gán xe và tài xế để lập kế hoạch.'}
          </Text>
        </div>
      </div>

      {publishView && pendingPublish && <Alert type="warning" showIcon
        message={`Chưa nhận được xác nhận phát hành chuyến ${pendingPublish.tripNumber}.`}
        action={<Button loading={publishMutation.saving} onClick={() => void handlePublishTrip(pendingPublish)}>Kiểm tra lại phát hành</Button>} />}
      {publishView && !pendingPublish && publishMutation.error && <Alert type="error" showIcon message={publishMutation.error} />}
      {!publishView && branchId && can('trips.approve') && <HubVehicleUseApprovals branchId={branchId} />}
      {canApproveShifts && <ManualShiftApprovals requests={shiftRequests} error={shiftError || shiftMutation.error} loading={shiftLoading}
        saving={shiftMutation.saving} reload={() => setShiftRevision(value => value + 1)} onDecision={decideShift} />}
      <Modal title="Yêu cầu bổ sung ca" open={!!shiftDriver} footer={null}
        onCancel={() => { if (!shiftMutation.saving) setShiftDriver(undefined); }}>
        {shiftMutation.error && <Alert type="error" showIcon message={shiftMutation.error} />}
        {shiftDriver && <Form form={shiftForm} layout="vertical" onFinish={sendShiftRequest} disabled={shiftMutation.saving}>
          <Form.Item label="Tài xế cần bổ sung ca">
            <Select aria-label="Tài xế cần bổ sung ca" value={shiftDriver.id} options={driversNeedingShift.map(driver => ({
              value: driver.id, label: `${driver.fullName} · ${formatDecimal(driver.distanceKm)} km`,
            }))} onChange={id => setShiftDriver(driversNeedingShift.find(driver => driver.id === id))} />
          </Form.Item>
          <Typography.Paragraph>{startLocation?.address} · {plannedTimes[0].format('DD/MM/YYYY HH:mm')} – {plannedTimes[1].format('DD/MM/YYYY HH:mm')}</Typography.Paragraph>
          <Form.Item name="reason" label="Lý do bổ sung ca" rules={[{ required: true, whitespace: true, max: 1000 }]}>
            <Input.TextArea maxLength={1000} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={shiftMutation.saving}
            disabled={driversLoading || !!driverLoadError || !driversNeedingShift.some(driver => driver.id === shiftDriver.id)}>Gửi yêu cầu duyệt ca</Button>
        </Form>}
      </Modal>
      <Row gutter={[20, 20]}>
        {/* CỘT TRÁI: BÀN LẬP CHUYẾN & DANH SÁCH ĐƠN HÀNG */}
        <Col xs={24} xl={10}>
          {canPlan && !branchId && <Alert type="info" showIcon message="Chọn chi nhánh làm việc để lập kế hoạch." style={{ marginBottom: 20 }} />}
          {canLoadPlanningInputs && <Card
            title={editingTripId ? "Chỉnh kế hoạch chuyến" : "Lập kế hoạch thủ công"}
            variant="borderless"
            className="card-elevation"
            style={{ marginBottom: '20px' }}
          >
            <div>
              {editingTripId && (
                <Alert
                  type="info"
                  showIcon
                  message="Đang chỉnh Trip Plan"
                  description="Danh sách đơn đã được khóa theo chuyến; có thể đổi xe, tài xế, thời gian, điểm đầu/cuối và thứ tự dừng."
                  style={{ marginBottom: 12 }}
                />
              )}
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                <span style={{ fontWeight: 600, fontSize: '13px' }}>
                  Chọn đơn hàng cần ghép{!loadError && ` (${orders.length} đơn sẵn sàng)`}
                </span>
                <span style={{ fontSize: '12px', color: '#64748b' }}>
                  Đã chọn: <strong>{selectedOrderIds.length}</strong> đơn
                </span>
              </div>

              {loadError ? <Alert type="error" showIcon message="Không tải được dữ liệu lập kế hoạch" description={loadError}
                action={<Button onClick={() => void fetchData()} loading={loading}>Thử lại</Button>} /> : orders.length === 0 ? (
                <Alert type="info" message="Chưa có đơn sẵn sàng lập chuyến." showIcon />
              ) : (
                <div style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px' }}>
                  <Input.Search allowClear placeholder="Tìm theo mã đơn" aria-label="Tìm theo mã đơn" value={orderSearch}
                    onChange={event => { setOrderSearch(event.target.value); setVisibleCount(50); }} />
                  {!filteredOrders.length && <Text type="secondary">Không tìm thấy mã đơn.</Text>}
                  {filteredOrders.slice(0, visibleCount).map((o) => (
                    <div
                      key={o.id}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        padding: '8px',
                        borderBottom: '1px solid #f1f5f9',
                      }}
                    >
                      <Checkbox
                        aria-label={o.orderNumber}
                        checked={selectedOrderIds.includes(o.id)}
                        disabled={Boolean(editingTripId)}
                        onChange={(e) => handleOrderToggle(o, e.target.checked)}
                      >
                        <div>
                          <strong style={{ color: '#0284c7' }}>{o.orderNumber}</strong>
                          {o.hubRelayLeg && <Tag color="blue" style={{ marginLeft: 8 }}>{o.hubRelayLeg === 'INBOUND' ? 'Chặng đến kho trung chuyển' : 'Chặng từ kho trung chuyển'}</Tag>}
                          {o.hubPartialRecovery && <Tag color="blue" style={{ marginLeft: 8 }}>Kiện cần xếp lại</Tag>}
                          <span style={{ marginLeft: '8px', color: '#475569', fontSize: '12px' }}>
                            {o.stops.map(readyWarehouseLabel).join(' → ')}
                          </span>
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748b' }}>
                          {o.totalPackages} kiện · {o.totalWeightKg} kg · {o.totalVolumeM3} m³
                        </div>
                      </Checkbox>
                    </div>
                  ))}
                  {filteredOrders.length > visibleCount && <Button block type="link" onClick={() => setVisibleCount(n => n + 50)}>
                    Xem thêm ({filteredOrders.length - visibleCount} đơn còn lại)
                  </Button>}
                </div>
              )}
            </div>

            {orderedStopIds.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <Text strong>Thứ tự lấy và giao gợi ý</Text>
                {!editingTripId && <Button size="small" style={{ marginLeft: 8 }} onClick={() => {
                  setOrderedStopIds(suggestManualStops(chosenOrders));
                  setOptimization(null);
                }}>Khôi phục thứ tự gợi ý</Button>}
                <div className="dispatch-stop-list" style={{ marginTop: 8 }}>
                  {orderedStopIds.map((stopId, index) => {
                    const stop = selectedStopById.get(stopId);
                    if (!stop) return null;
                    return (
                      <div className="dispatch-stop-row" key={stopId}>
                        <Tag color={stop.type === 'PICKUP' ? 'green' : 'orange'}>
                          {index + 1}. {stop.type === 'PICKUP' ? 'NHẬN' : 'GIAO'}
                        </Tag>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <Text strong>{stop.orderNumber}</Text>
                          <div className="dispatch-stop-address">{stop.address}</div>
                        </div>
                        <Space size={4}>
                          <Button
                            aria-label={`Đưa điểm ${index + 1} lên trước`}
                            icon={<ArrowUpOutlined />}
                            disabled={index === 0}
                            onClick={() => moveStop(index, -1)}
                          />
                          <Button
                            aria-label={`Đưa điểm ${index + 1} xuống sau`}
                            icon={<ArrowDownOutlined />}
                            disabled={index === orderedStopIds.length - 1}
                            onClick={() => moveStop(index, 1)}
                          />
                        </Space>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <Divider />
            <div style={{ marginBottom: 16 }}>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: 6, fontSize: 13 }}>
                Khung thời gian kế hoạch
              </label>
              <DatePicker.RangePicker
                showTime
                format="DD/MM/YYYY HH:mm"
                placeholder={['Giờ xuất phát', 'Giờ đến']}
                value={plannedTimes}
                onChange={(values) => {
                  if (values?.[0] && values[1]) setPlannedTimes([values[0], values[1]]);
                }}
                style={{ width: '100%' }}
              />
            </div>

            <div className="dispatch-warehouse-fields">
              <div>
                <Text strong>Kho xuất phát</Text>
                <Select
                  aria-label="Kho xuất phát"
                  style={{ width: '100%' }}
                  placeholder="Chọn đơn để xem kho lấy hàng"
                  showSearch optionFilterProp="label"
                  value={departureId}
                  disabled={Boolean(editingTripId) || !endpointOptions.pickups.size}
                  options={editingTripId && startLocation ? [{ value: departureId, label: startLocation.address }]
                    : [...endpointOptions.pickups].map(([value, option]) => ({ value, label: option.label }))}
                  onChange={id => {
                    setStartLocation(endpointOptions.pickups.get(id)?.location ?? null);
                    setManualDrivers([]);
                    setSelectedDriverId('');
                    setSelectedVehicleId('');
                    setOptimization(null);
                  }}
                />
              </div>
              <div>
                <Text strong>Kho kết thúc</Text>
                {editingTripId
                  ? <WarehouseSelect label="Kho kết thúc chuyến" value={endLocation?.locationId} selectedLabel={endLocation?.address}
                    onWarehouse={w => setEndLocation({ locationId: w.id, address: w.address, latitude: w.latitude, longitude: w.longitude })} />
                  : <Select
                    aria-label="Kho kết thúc"
                    style={{ width: '100%' }}
                    placeholder="Chọn đơn để xem kho giao hàng"
                    showSearch optionFilterProp="label"
                    value={endLocation?.locationId}
                    disabled={!endpointOptions.deliveries.size}
                    options={[...endpointOptions.deliveries].map(([value, option]) => ({ value, label: option.label }))}
                    onChange={id => setEndLocation(endpointOptions.deliveries.get(id)?.location ?? null)}
                  />}
              </div>
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px', fontSize: '13px' }}>
                <UserOutlined /> Tài xế khả dụng
              </label>
              <Select
                style={{ width: '100%' }}
                value={selectedDriverId || undefined}
                onChange={setSelectedDriverId}
                placeholder="Chọn tài xế"
                loading={driversLoading}
                disabled={driversLoading || (!editingTripId && !departureId)}
                notFoundContent="Chưa có tài xế đủ điều kiện cho khung giờ này"
              >
                {editingTripId ? drivers.map((d) => (
                  <Select.Option key={d.id} value={d.id}>
                    {d.fullName} — Bằng {d.licenseClass} ({d.phone})
                  </Select.Option>
                )) : coveredDrivers.map(driver => (
                  <Select.Option key={driver.id} value={driver.id}>
                    {driver.fullName} — Bằng {driver.licenseClass} · {formatDecimal(driver.distanceKm)} km
                  </Select.Option>
                ))}
              </Select>
              {driverLoadError && <Alert type="error" showIcon message={driverLoadError}
                action={<Button onClick={() => setDriverRefresh(value => value + 1)}>Tải lại tài nguyên</Button>} />}
            </div>

            <div style={{ marginBottom: '16px' }}>
              <label style={{ display: 'block', fontWeight: 600, marginBottom: '6px', fontSize: '13px' }}>
                <CarOutlined /> Xe khả dụng tại kho xuất phát
              </label>
              <Select
                style={{ width: '100%' }}
                value={selectedVehicle?.id}
                onChange={(id: string) => {
                  setSelectedVehicleId(id);
                  const depot = vehicles.find(vehicle => vehicle.id === id)?.planningDepotLocation;
                  if (editingTripId && depot) setStartLocation({ locationId: depot.id, address: depot.address, latitude: depot.latitude, longitude: depot.longitude });
                }}
                placeholder="Chọn xe tải"
                loading={loading || driversLoading}
                disabled={(!editingTripId && !departureId) || driversLoading || (!!editingVehicle && editingVehicle.homeBranchId !== branchId)}
              >
                {vehicleOptions.map((v) => (
                  <Select.Option key={v.id} value={v.id}>
                    {v.plateNumber} — {v.planningDepotLocation?.name ?? v.model} ({v.payloadCapacityKg.toLocaleString()} kg / {v.volumeCapacityM3} m³)
                  </Select.Option>
                ))}
              </Select>
              {departureId && !loading && !vehicleOptions.length && <Typography.Text type="secondary">
                Chưa có xe khả dụng tại kho xuất phát.{canOpenTab(user, 'warehouses', can, branchId) && <> <a href="/warehouses">Mở tra cứu kho để đối soát vị trí xe</a></>}
              </Typography.Text>}
              {nearbyVehicles.length > 0 && (
                <details style={{ marginTop: 8 }}>
                  <summary>{nearbyVehicles.length} xe khả dụng trong bán kính 50 km cần điều chuyển</summary>
                  <ul>{nearbyVehicles.map(({ vehicle, distanceKm }) => (
                    <li key={vehicle.id}>{vehicle.plateNumber} · {vehicle.planningDepotLocation?.name} · {formatDecimal(distanceKm)} km</li>
                  ))}</ul>
                </details>
              )}
              {selectedVehicle && (
                <div style={{ fontSize: '12px', color: '#64748b', marginTop: '4px' }}>
                  Chi nhánh sở hữu: {selectedVehicle.homeBranch?.name} | Kích thước thùng: {selectedVehicle.lengthCm}x
                  {selectedVehicle.widthCm}x{selectedVehicle.heightCm} cm
                </div>
              )}
            </div>

            {selectedVehicle && selectedDriverId && <ResourceAvailabilityNotice vehicleId={selectedVehicle.id} driverId={selectedDriverId}
              startsAt={planningStartAt} endsAt={planningEndAt} />}
            {selectedVehicle && selectedOrderIds.length > 0 && (
              <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '6px', marginTop: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px' }}>
                  <span>Tải trọng tạm tính:</span>
                  <strong>
                    {estimatedWeight} / {selectedVehicle.payloadCapacityKg} kg (
                    {Math.round((estimatedWeight / selectedVehicle.payloadCapacityKg) * 100)}%)
                  </strong>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', marginTop: '4px' }}>
                  <span>Thể tích tạm tính:</span>
                  <strong>
                    {estimatedVolume.toFixed(1)} / {selectedVehicle.volumeCapacityM3} m³ (
                    {Math.round((estimatedVolume / selectedVehicle.volumeCapacityM3) * 100)}%)
                  </strong>
                </div>
              </div>
            )}

            <Space direction="vertical" className="dispatch-form-actions" style={{ width: '100%', marginTop: '16px' }}>
              <Button
                type="default"
                size="large"
                block
                icon={<ThunderboltOutlined style={{ color: '#d97706' }} />}
                onClick={handleRunOptimization}
                loading={optimizing}
                disabled={!selectedVehicle || selectedOrderIds.length === 0}
                hidden={Boolean(editingTripId)}
                style={{
                  borderColor: '#f59e0b',
                  color: '#92400e',
                  background: '#fef3c7',
                  fontWeight: 600,
                }}
              >
                Kiểm tra tuyến và xếp dỡ
              </Button>

              {planningBlockers.length > 0 && <ul id="manual-trip-blockers" style={{ margin: 0, paddingInlineStart: 20 }}>
                {planningBlockers.map(reason => <li key={reason}>{reason}</li>)}
              </ul>}
              {!editingTripId && departureId && !driversLoading && !driverLoadError && !selectedCoveredDriver &&
                driversNeedingShift.length > 0 && <Button onClick={() => {
                  shiftMutation.clearError(); shiftForm.resetFields(); setShiftDriver(driversNeedingShift[0]);
                }}>Yêu cầu bổ sung ca</Button>}
              <Button
                type="primary"
                size="large"
                block
                icon={<SendOutlined />}
                onClick={editingTripId ? handleUpdateTripPlan : handleCreateTrip}
                loading={submitting}
                disabled={!editingTripId && planningBlockers.length > 0}
                aria-describedby={planningBlockers.length ? 'manual-trip-blockers' : undefined}
              >
                {editingTripId
                  ? 'Lưu Chỉnh Sửa Trip Plan'
                  : 'Tạo chuyến'}
              </Button>
              {editingTripId && (
                <Button block onClick={() => setEditingTripId(null)} disabled={submitting}>
                  Hủy chỉnh sửa
                </Button>
              )}
            </Space>
          </Card>}

          {/* DANH SÁCH CÁC CHUYẾN ĐI ĐÃ TẠO */}
          <Card title={publishView ? 'Chuyến chờ duyệt hoặc phát hành lại' : approvalOnly ? 'Kế hoạch chờ duyệt' : 'Chuyến đi đang quản lý'}
            extra={<Button onClick={() => void fetchData()} loading={loading}>Tải lại</Button>} variant="borderless" className="card-elevation">
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {loadError ? <Alert type="error" showIcon message="Không tải được danh sách chuyến" description={loadError}
                action={<Button onClick={() => void fetchData()}>Thử lại</Button>} />
                : !loading && !trips.length && <Text type="secondary">{publishView
                  ? 'Chưa có chuyến chờ duyệt hoặc phát hành lại.'
                  : approvalOnly ? 'Chưa có kế hoạch chờ duyệt.' : 'Chưa có chuyến đi.'}</Text>}
              {trips.map((t) => (
                <div
                  key={t.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={activeTrip?.id === t.id}
                  onClick={() => handleSelectTrip(t)}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); handleSelectTrip(t); } }}
                  style={{
                    padding: '12px',
                    borderRadius: '6px',
                    border: activeTrip?.id === t.id ? '2px solid #2563eb' : '1px solid #e2e8f0',
                    background: activeTrip?.id === t.id ? '#eff6ff' : '#ffffff',
                    cursor: 'pointer',
                    transition: 'all 0.2s',
                  }}
                >
                  <div className="dispatch-trip-card-heading">
                    <strong className="dispatch-trip-code" style={{ color: '#1d4ed8', fontSize: '14px' }}>{t.tripNumber}</strong>
                    <Tag color={t.status === 'DISPATCHED' ? 'cyan' : 'gold'}>{t.status === 'PLANNED'
                      ? t.approvedPlanVersion === t.version ? 'Đã duyệt' : 'Chờ duyệt'
                      : t.status}</Tag>
                  </div>
                  {t.stops.some((stop) => stop.deliveryAttempts?.length) && (
                    <Tag color="volcano">Chờ điều phối · Có kiện giao chưa thành công còn trên xe</Tag>
                  )}
                  <div style={{ fontSize: '12px', color: '#475569', marginTop: '4px' }}>
                    Xe: <strong>{t.vehicle.plateNumber}</strong> ({t.vehicle.model}) | Tài xế:{' '}
                    <strong>{t.assignments.find(assignment => assignment.role === 'PRIMARY')?.driver.fullName}</strong>
                  </div>
                  <div style={{ display: 'flex', gap: '16px', fontSize: '12px', color: '#64748b', marginTop: '6px' }}>
                    <span>Cự ly tuyến <strong>{formatDecimal(t.totalDistanceKm)} km</strong></span>
                    <span>Thời gian: <strong>{formatDecimal(t.totalDurationMinutes)} phút</strong></span>
                    <span>Số chặng: <strong>{t.stops.length} điểm</strong></span>
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </Col>

        {/* CỘT PHẢI: BẢN ĐỒ MAPBOX & PHÂN TÍCH TẢI TRỌNG TỪNG CHẶNG */}
        <Col xs={24} xl={14}>
          <Card
            title={
              chosenOrders.length > 0 ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <span>Bản đồ phương án</span>
                  <Space wrap>
                    <Tag color="blue">{orderedStopIds.length} điểm dừng</Tag>
                    {draftRouteStats && (
                      <>
                        <Tag color="green">~{formatDecimal(draftRouteStats.distanceKm)} km</Tag>
                        <Tag color="purple">~{formatDecimal(draftRouteStats.durationMinutes)} phút</Tag>
                      </>
                    )}
                    <Button
                      type={isSimulating ? 'default' : 'primary'}
                      size="small"
                      icon={isSimulating ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                      disabled={!canSimulate || !selectedVehicle}
                      onClick={toggleSimulation}
                    >
                      {isSimulating ? 'Dừng mô phỏng' : 'Mô phỏng xe'}
                    </Button>
                  </Space>
                </div>
              ) : activeTrip ? (
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                  <div className="dispatch-map-title">
                    <span>Bản đồ lộ trình</span>
                    <Text type="secondary" className="dispatch-trip-code">{activeTrip.tripNumber}</Text>
                  </div>
                  <Space wrap>
                    <Tag color="blue">{formatDecimal(activeTrip.totalDistanceKm)} km</Tag>
                    <Tag color="purple">~{formatDecimal(activeTrip.totalDurationMinutes)} phút</Tag>
                    <Button
                      type={isSimulating ? 'default' : 'primary'}
                      size="small"
                      icon={isSimulating ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                      disabled={!canSimulate}
                      onClick={toggleSimulation}
                    >
                      {isSimulating ? 'Dừng mô phỏng' : 'Mô phỏng xe'}
                    </Button>
                    {canLoadPlanningInputs && !activeTrip.hubRelayLeg && !activeTrip.planningSnapshot?.hubPartialRecovery && ['DRAFT', 'PLANNED'].includes(activeTrip.status) && (
                      <Button size="small" onClick={() => handleStartEdit(activeTrip)}>Chỉnh sửa kế hoạch</Button>
                    )}
                    {publishView && activeTrip.status === 'PLANNED' && can('trips.publish') && (
                      <Button
                        type="primary"
                        size="small"
                        icon={<CheckCircleOutlined aria-hidden="true" />}
                        disabled={activeTrip.approvedPlanVersion !== activeTrip.version || !!pendingPublish}
                        onClick={() => void handlePublishTrip(activeTrip)}
                        loading={publishMutation.saving}
                        style={{ background: '#059669', borderColor: '#059669' }}
                      >
                        Phát hành lại chuyến
                      </Button>
                    )}
                  </Space>
                </div>
              ) : 'Bản đồ chi nhánh — chưa chọn chuyến'
            }
            variant="borderless"
            className="card-elevation dispatch-detail-card"
            style={{ marginBottom: '20px' }}
          >
            {!hasDraft && activeTrip && <TripCosts
              key={`${activeTrip.id}:${activeTrip.version}`}
              tripId={activeTrip.id} version={activeTrip.version} mode="plan"
              canEstimate={(publishView || canPlan) && can('trips.publish') && ['DRAFT', 'PLANNED'].includes(activeTrip.status) &&
                activeTrip.approvedPlanVersion !== activeTrip.version}
              approve={activeTrip.status === 'PLANNED' && can('trips.approve') &&
                activeTrip.approvedPlanVersion !== activeTrip.version ? handleApproveTrip : undefined}
            />}
            {draftRouteError && chosenOrders.length > 0 && (
              <Alert
                type="error"
                showIcon
                message={draftRouteError}
                style={{ marginBottom: 12 }}
              />
            )}
            {!hasDraft && !activeTrip && <Alert type="info" showIcon
              message="Chưa có tuyến chuyến để hiển thị"
              description={mapBranch && mapBranch.id === branchId
                ? `Bản đồ đang hiển thị khu vực ${mapBranch.name}. Khi chọn kế hoạch, bản đồ sẽ hiển thị các điểm lấy/giao và tuyến của chuyến đó.`
                : 'Chọn kế hoạch trong danh sách bên trái để xem tuyến chuyến.'}
              style={{ marginBottom: 12 }} />}
            {!hasDraft && !activeTrip && branchMapError ? <Alert type="warning" showIcon
              message="Không tải được vị trí chi nhánh" description={branchMapError}
              action={<Button onClick={() => setBranchMapRetry(value => value + 1)}>Thử lại</Button>} />
              : !hasDraft && !activeTrip && (!mapBranch || mapBranch.id !== branchId)
                ? (branchId ? <Spin aria-label="Đang tải vị trí chi nhánh" /> : <Text type="secondary">Chọn chi nhánh để xem khu vực trên bản đồ.</Text>)
                : <MapboxMap
              key={hasDraft || activeTrip ? 'trip-map' : `branch-map-${branchId}`}
              emptyCenter={mapBranch && mapBranch.id === branchId ? [mapBranch.longitude, mapBranch.latitude] : undefined}
              markers={mapMarkers}
              routeGeometry={routeGeometry}
              height={460}
              enableSimulation={isSimulating}
              autoPlaySimulation={isSimulating}
              vehiclePlate={hasDraft ? selectedVehicle?.plateNumber : activeTrip?.vehicle?.plateNumber}
              driverName={hasDraft
                ? drivers.find(d => d.id === selectedDriverId)?.fullName
                : activeTrip?.assignments.find(assignment => assignment.role === 'PRIMARY')?.driver.fullName}
              onSimulationProgress={syncPackingStep}
              onSimulationStop={stopSimulation}
            />}
          </Card>

          {/* KẾT QUẢ TỐI ƯU TUYẾN & MÔ PHỎNG XẾP DỠ MẶT SÀN 2D (HYBRID ALNS / DYNAMIC 2D SPATIAL VALIDATOR) */}
          {optimizationResult && (
            <div style={{ marginBottom: '20px' }}>
              <FloorPackingVisualizer
                key={optimizationResult.job_id}
                vehicle={selectedVehicle}
                maxTopLoadPercent={optimizationResult.spatial_validation?.demo_stacking?.max_top_load_percent ?? 30}
                selectedStepIndex={packingStep}
                onStepChange={setPackingStep}
                isSimulating={isSimulating && packingMilestonesKm.length > 0}
                stepStates={optimizationResult.spatial_validation?.step_states || []}
                isValid={optimizationResult.spatial_validation?.is_valid ?? true}
                violations={
                  optimizationResult.spatial_validation?.error_message
                    ? [optimizationResult.spatial_validation.error_message]
                    : []
                }
              />
            </div>
          )}

          {/* BIỂU ĐỒ PHÂN TÍCH TẢI TRỌNG TỪNG CHẶNG (BR04 INVARIANT VERIFICATION) */}
          {profileLoading && <Spin tip="Đang tải dữ liệu tải trọng" />}
          {retainedStops.length > 0 && (
            <Alert
              type="warning"
              showIcon
              message="Chờ điều phối"
              description={retainedStops.map((stop) => (
                <div key={stop.id}>
                  {stop.address} · {stop.deliveryAttempts?.length} kiện còn trên xe
                </div>
              ))}
            />
          )}
          {retainedStops.length === 0 && loadProfileError && <Alert type="warning" showIcon message={loadProfileError} action={<Button onClick={() => activeTrip && void fetchLoadProfile(activeTrip.id)}>Thử lại</Button>} />}
          {retainedStops.length === 0 && loadProfile && (
            <Card
              title={
                <Space wrap>
                  <span>Tải trọng từng chặng</span>
                  <Tag color={loadProfile.isValid ? 'green' : 'red'}>{loadProfile.isValid ? 'BR03 và BR04 đạt' : 'Cần kiểm tra'}</Tag>
                </Space>
              }
              variant="borderless"
              className="card-elevation dispatch-detail-card"
            >
              <Alert
                type={loadProfile.isValid ? 'success' : 'error'}
                showIcon
                message={loadProfile.isValid ? 'Đã kiểm tra tải trọng và thứ tự lấy/giao' : 'Kế hoạch chưa đạt kiểm tra tải trọng'}
                description={
                  <div style={{ fontSize: '13px' }}>
                    Tải tối đa <strong>{loadNumber.format(loadProfile.maxWeightKg)} kg</strong>
                    {activeTrip && <> trên {loadNumber.format(activeTrip.vehicle.payloadCapacityKg)} kg tải trọng xe</>}.
                    {' '}Thể tích tối đa <strong>{loadNumber.format(loadProfile.maxVolumeM3)} m³</strong>
                    {activeTrip && <> trên {loadNumber.format(activeTrip.vehicle.volumeCapacityM3)} m³ dung tích xe</>}.
                    {!loadProfile.isValid && loadProfile.errors.length > 0 && (
                      <ul>{loadProfile.errors.map(error => <li key={error}>{error}</li>)}</ul>
                    )}
                  </div>
                }
                style={{ marginBottom: '16px' }}
              />

              <Table
                dataSource={loadProfile.loadProfile}
                columns={loadColumns}
                rowKey="stopIndex"
                pagination={false}
                scroll={{ x: 420 }}
                size="small"
              />
            </Card>
          )}
        </Col>
      </Row>

    </div>
  );
};

export default DispatchPage;
