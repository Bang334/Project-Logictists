import { demoScenarios, demoCases } from '../demoScenarios';
import React, { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import axios from 'axios';
import { DispatchScheduleControls } from '../components/DispatchScheduleControls';
import {
  Alert,
  Button,
  Card,
  Col,
  Collapse,
  Descriptions,
  Empty,
  Input,
  Modal,
  Row,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  App as AntdApp,
  Tooltip,
  Timeline,
  Segmented,
  Tabs,
  Popover,
  DatePicker,
  Popconfirm,
} from 'antd';
import dayjs from 'dayjs';
import utc from 'dayjs/plugin/utc';
import timezone from 'dayjs/plugin/timezone';
import {
  BranchesOutlined,
  CarOutlined,
  CheckCircleOutlined,
  NodeIndexOutlined,
  ThunderboltOutlined,
  UserOutlined,
  ArrowLeftOutlined,
  ArrowRightOutlined,
  BankOutlined,
  CloseOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  FullscreenOutlined,
  FullscreenExitOutlined,
  ClockCircleOutlined,
  ScheduleOutlined,
  UnorderedListOutlined,
  InboxOutlined,
  ExportOutlined,
  ApartmentOutlined,
  InfoCircleOutlined,
  EditOutlined,
  EyeOutlined,
  EnvironmentOutlined,
  DeleteOutlined,
  ReloadOutlined,
  SettingOutlined,
  SwapOutlined,
} from '@ant-design/icons';
import { branchesApi, driversApi, mapboxApi, ordersApi, settingsApi, tripsApi, vehiclesApi, zonesApi, type AvailableDispatchOrdersSummary } from '../api/client';
import { getRealtimeSocket } from '../api/realtime';
import MapboxMap, { MAP_ROUTE_COLORS, MapMarker, type MapSimulationControls, type SimulationPositionSource } from '../components/MapboxMap';
import FloorPackingVisualizer from '../components/FloorPackingVisualizer';
import { BenchmarkCostComparisonCard } from '../components/BenchmarkCostComparisonCard';
import { EditDriverModal } from '../components/EditDriverModal';
import { EditVehicleModal } from '../components/EditVehicleModal';
import { HubReadyOrderDrawer, HubReadyPackageTable, readyWarehouseLabel } from '../components/HubReadyOrderDrawer';
import type { HubReadyOrder } from '../types/hub';
import { ExpandableText } from '../components/ExpandableText';
import { OptimizationJobProgressCard } from '../components/OptimizationJobProgressCard';
import DemoOptimizationProgressCard from '../components/DemoOptimizationProgressCard';
import { DemoScenarioControlCard } from '../components/DemoScenarioControlCard';
import { mapDemoDatasetToPreDispatchResources } from '../utils/demoPreviewAdapter';
import { HubTransferSummaryCard } from '../components/HubTransferSummaryCard';
import {
  AutomaticOptimizationResponseUI,
  DemoRunProgressUI,
  RunDemoOptimizationPayloadUI,
  Branch,
  Driver,
  OptimizedRouteUI,
  OptimizationCandidateSummaryUI,
  FleetOptimizationResultUI,
  PlanningObjectiveBreakdownUI,
  RunAutomaticOptimizationPayloadUI,
  Vehicle,
} from '../types';
import {
  deriveSearchBudgetSeconds,
  EffectiveSettings,
  STACKING_OWNER_MODE_LABELS,
} from '../types/settings';
import { useAuth } from '../context/AuthContext';
import { canOpenTab } from '../utils/navigationAccess';
import {
  calculateDistanceKm,
  calculateStopMilestonesKm,
  getStepIndexForDistance,
  buildRouteProfile,
  interpolateAlongRoute,
} from '../utils/geoSimulation';
import {
  clearAutoDispatchState,
  dismissAutoDispatchState,
  getAutoDispatchState,
  isAutoDispatchJobDismissed,
  saveAutoDispatchState,
  saveLastSelectedBranch,
} from '../utils/autoDispatchStorage';
import { buildDriverSchedule } from '../utils/driverSchedule';
import { getDriverLicenseMeta } from '../utils/driverLicense';
import { buildRouteStopLabels } from '../utils/routeStopLabels';
import { summarizeDriverActivity } from '../utils/dispatchDriverActivity';
import { formatDecimal } from '../utils/format';

const DriverScheduleDemoPage = lazy(() => import('./DriverScheduleDemoPage'));

dayjs.extend(utc);
dayjs.extend(timezone);
const PLANNING_CLOCK_FORMAT = 'YYYY-MM-DDTHH:mm:ss.SSS';

// The picker edits a wall clock. A UTC-backed value keeps its calendar fields
// independent of the browser's timezone until we interpret them for the branch.
const planningClock = (instant: dayjs.Dayjs, zone: string) =>
  dayjs.utc(instant.tz(zone).format(PLANNING_CLOCK_FORMAT));
const planningInstant = (clock: dayjs.Dayjs, zone: string) =>
  dayjs.tz(clock.format(PLANNING_CLOCK_FORMAT), zone).toISOString();

const { Text, Title, Paragraph } = Typography;
const currency = new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' });
const getRouteKey = (route: OptimizedRouteUI) => route.route_id;
const getStopAction = (stop: OptimizedRouteUI['stops'][number]) => {
  if (stop.hub_location_id) {
    return stop.stop_type === 'PICKUP'
      ? 'Nhận trung chuyển tại kho'
      : 'Bàn giao trung chuyển vào kho';
  }
  return stop.stop_type === 'PICKUP' ? 'Nhận hàng' : 'Trả hàng';
};
const DIRECT_COMPARISON = 0;
const ACTIVE_OPTIMIZATION_STATUSES = new Set(['PENDING', 'RUNNING', 'STOP_REQUESTED', 'RETRYING', 'CANCEL_REQUESTED']);
const DEMO_CUSTOM_JSON_SCOPE = 'demo:custom-json';
const DEMO_CASE_PREFIX = 'demo:case:';
const DATABASE_DEMO_SCOPE = 'demo:database-500';
const ROLLING_500_20_30_DEMO_SCOPE = 'demo:dataset:rolling_500_20_30';

function RouteDetails({ route, render }: { route: OptimizedRouteUI; render: (route: OptimizedRouteUI) => React.ReactNode }) {
  return <>{render(route)}</>;
}

interface AutomaticDispatchPageProps {
  onNavigate?: (tab: string) => void;
  scheduleDemoOpen?: boolean;
}

const AutomaticDispatchPage: React.FC<AutomaticDispatchPageProps> = ({
  onNavigate,
  scheduleDemoOpen,
}) => {
  const { message } = AntdApp.useApp();
  const { user, can, branchId, setBranchId, scopeVersion } = useAuth();
  const [localScheduleDemoOpen, setLocalScheduleDemoOpen] = useState(false);
  const showScheduleDemo = scheduleDemoOpen ?? localScheduleDemoOpen;
  const scheduleDemoMainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (showScheduleDemo) scheduleDemoMainRef.current?.focus();
  }, [showScheduleDemo]);
  const changeScheduleDemo = (open: boolean) => {
    if (scheduleDemoOpen !== undefined && onNavigate) {
      onNavigate(open ? 'demo-lich-tai-xe' : 'dispatch-auto');
    } else {
      setLocalScheduleDemoOpen(open);
    }
  };
  const [branches, setBranches] = useState<Branch[]>([]);
  const canOptimizeCompany = Boolean(user?.companyScope && can('trips.plan'));
  const selectedBranchId = branchId ?? (canOptimizeCompany ? 'ALL' : undefined);
  const companyWide = selectedBranchId === 'ALL';
  const setSelectedBranchId = setBranchId;
  const isRestoredFromStorage = false;
  const [loadingBranches, setLoadingBranches] = useState(true);
  const [counts, setCounts] = useState({ orders: 0, vehicles: 0, drivers: 0, packages: 0 });
  const [driverRefresh, setDriverRefresh] = useState(0);
  const [driverCountError, setDriverCountError] = useState(false);
  const [orderCargoTotals, setOrderCargoTotals] = useState<{ weightKg: number; volumeM3: number } | null>(null);
  const [availableOrders, setAvailableOrders] = useState<HubReadyOrder[]>([]);
  const [availableVehicles, setAvailableVehicles] = useState<Vehicle[]>([]);
  const [availableDrivers, setAvailableDrivers] = useState<Driver[]>([]);
  const [loadingCounts, setLoadingCounts] = useState({ orders: true, vehicles: true, drivers: true });
  const countRequest = useRef(0);
  const [optimization, setOptimization] = useState<AutomaticOptimizationResponseUI | null>(null);
  const [selectedCandidateNumber, setSelectedCandidateNumber] = useState(1);
  const [lastNonDirectCandidateNumber, setLastNonDirectCandidateNumber] = useState(1);
  const [selectedCandidateResult, setSelectedCandidateResult] = useState<FleetOptimizationResultUI | null>(null);
  const [loadedCandidateResults, setLoadedCandidateResults] = useState<Record<number, FleetOptimizationResultUI>>({});
  const [loadingCandidate, setLoadingCandidate] = useState(false);
  const candidateRequest = useRef<symbol | null>(null);
  const applyingRequest = useRef(false);
  const [exportingCandidates, setExportingCandidates] = useState(false);
  const [submittingOptimization, setSubmittingOptimization] = useState<'BATCH' | 'ALL' | null>(null);
  const [requestingStop, setRequestingStop] = useState(false);
  const [requestingCancellation, setRequestingCancellation] = useState(false);
  const [applying, setApplying] = useState(false);
  const [costReasonPrompt, setCostReasonPrompt] = useState<{ jobId: string; candidateNumber: number; amount: number } | null>(null);
  const [costReason, setCostReason] = useState('');
  const [appliedTripCount, setAppliedTripCount] = useState<number | null>(null);
  const [selectedVehicleForMap, setSelectedVehicleForMap] = useState<string | 'ALL'>('ALL');
  const [expandedRouteKeys, setExpandedRouteKeys] = useState<string[]>([]);
  const [timelineDayFilter, setTimelineDayFilter] = useState<Record<string, number | 'ALL'>>({});
  const [enableSim, setEnableSim] = useState<boolean>(false);
  const simulationControlsRef = useRef<MapSimulationControls>(null);
  const [mapPlaying, setMapPlaying] = useState(false);
  const [directRoadAttempt, setDirectRoadAttempt] = useState(0);
  const [directRoad, setDirectRoad] = useState<{
    route: OptimizedRouteUI;
    attempt: number;
    coordinates: [number, number][] | null;
  }>();
  const [activeStepIndex, setActiveStepIndex] = useState<number>(0);
  const displayedStepRef = useRef(0);
  useLayoutEffect(() => {
    displayedStepRef.current = activeStepIndex;
  }, [activeStepIndex]);
  const [mapStopSelection, setMapStopSelection] = useState<{ route: OptimizedRouteUI; step: number }>();
  const [mapLayoutMode, setMapLayoutMode] = useState<'HALF' | 'FULL'>('HALF');
  const [customStartTime, setCustomStartTime] = useState<dayjs.Dayjs | null>(null);
  const editedStartTime = useRef<{ branchId: string | null; value: dayjs.Dayjs }>();

  // Phạm vi đang chọn: null = Chi nhánh thực tế / Toàn công ty, 'demo:*' = Chế độ Demo tích hợp
  const [demoScope, setDemoScope] = useState<string | null>(null);
  const demoScopeRef = useRef<string | null>(null);
  useLayoutEffect(() => {
    demoScopeRef.current = demoScope;
  }, [demoScope]);
  const pageMode: 'BRANCH' | 'DEMO' = demoScope ? 'DEMO' : 'BRANCH';
  const isCustomDemoUpload = demoScope === DEMO_CUSTOM_JSON_SCOPE;
  const selectedDemoCaseId = demoScope?.startsWith(DEMO_CASE_PREFIX)
    ? demoScope.slice(DEMO_CASE_PREFIX.length)
    : demoCases[0].id;
  const selectedScopeValue = demoScope ?? selectedBranchId;
  const [effectiveSettings, setEffectiveSettings] = useState<EffectiveSettings | null>(null);
  const [restrictedZones, setRestrictedZones] = useState<import('../types').LoadRestrictionZone[]>([]);
  const [demoCandidatesMap, setDemoCandidatesMap] = useState<Record<number, FleetOptimizationResultUI> | null>(null);
  const [runningDemo, setRunningDemo] = useState<boolean>(false);
  const [demoProgress, setDemoProgress] = useState<DemoRunProgressUI | null>(null);
  const [demoPollFailed, setDemoPollFailed] = useState<boolean>(false);
  const [demoStopping, setDemoStopping] = useState<boolean>(false);
  const [demoCanceling, setDemoCanceling] = useState<boolean>(false);
  const demoRunAbortRef = useRef<AbortController | null>(null);
  const demoRunJobIdRef = useRef<string | null>(null);
  const [customDemoJson, setCustomDemoJson] = useState<any | null>(null);
  const [customDemoFileName, setCustomDemoFileName] = useState<string>('');

  useEffect(() => () => {
    demoRunAbortRef.current?.abort();
  }, []);

  // Modal chỉnh sửa tài xế, xe và xem đơn hàng
  const [selectedDriverForEdit, setSelectedDriverForEdit] = useState<Driver | null>(null);
  const [isEditDriverModalOpen, setIsEditDriverModalOpen] = useState<boolean>(false);

  const [selectedVehicleForEdit, setSelectedVehicleForEdit] = useState<Vehicle | null>(null);
  const [isEditVehicleModalOpen, setIsEditVehicleModalOpen] = useState<boolean>(false);

  const [selectedOrderForDrawer, setSelectedOrderForDrawer] = useState<HubReadyOrder | null>(null);

  const selectedBranch = useMemo(
    () => branches.find((branch) => branch.id === selectedBranchId),
    [branches, selectedBranchId],
  );
  const planningTimezone = selectedBranch?.timezone || (companyWide ? branches[0]?.timezone : undefined) || 'Asia/Ho_Chi_Minh';
  const requestedStartTime = customStartTime ?? planningClock(dayjs(), planningTimezone).add(1, 'day').startOf('day').hour(8);
  const planningStartAt = planningInstant(requestedStartTime, planningTimezone);

  const restoreRequestIdRef = useRef<number>(0);
  const optimizationRequestRef = useRef<{
    payload: RunAutomaticOptimizationPayloadUI;
    selectedStartTime?: string;
  } | null>(null);

  const restoreStateForBranch = useCallback(
    async (branchId: string, reqId: number): Promise<boolean> => {
      const stored = getAutoDispatchState(branchId);
      let job: AutomaticOptimizationResponseUI | null = null;
      let storedInvalid = false;
      if (stored) {
        try {
          const response = await tripsApi.getAutomaticOptimizationJob(stored.optimizationJobId);
          if (response.data.branchId === branchId && response.data.transportMode === 'HUB_TO_HUB' && response.data.status !== 'CANCELLED') {
            job = response.data;
          } else {
            storedInvalid = true;
          }
        } catch (error) {
          if (axios.isAxiosError(error) && (error.response?.status === 404 || error.response?.status === 403)) {
            storedInvalid = true;
          }
          // Keep the stored pointer if the server is temporarily unavailable.
        }
      }
      if (restoreRequestIdRef.current !== reqId) return false;

      if (!job) {
        try {
          const response = await tripsApi.getLatestAutomaticOptimizationJob(branchId, 'HUB_TO_HUB');
          job = response.data || null;
          if (!job && storedInvalid) {
            clearAutoDispatchState(branchId);
          }
        } catch {
          return false;
        }
      }
      if (restoreRequestIdRef.current !== reqId || !job || job.branchId !== branchId || job.transportMode !== 'HUB_TO_HUB') return false;
      const dismissed = isAutoDispatchJobDismissed(branchId, job.createdAt);
      if (dismissed && job.status !== 'CANCEL_REQUESTED') return false;

      const preferences = stored?.optimizationJobId === job.id ? stored : null;
      const savedStart = preferences?.useCustomTime && preferences.customStartTimeStr
        ? dayjs(preferences.customStartTimeStr) : null;
      const edited = editedStartTime.current;
      const restoredStart = edited?.branchId === branchId ? edited.value
        : savedStart?.isValid() && savedStart.isAfter(dayjs())
          ? planningClock(savedStart, planningTimezone) : null;
      setOptimization(job);
      setAppliedTripCount(preferences?.appliedTripCount ?? null);
      setCustomStartTime(restoredStart);
      if (!dismissed) saveAutoDispatchState({
        branchId,
        optimizationJobId: job.id,
        appliedTripCount: preferences?.appliedTripCount ?? null,
        scheduleMode: 'CURRENT_TIME',
        customStartTimeStr: restoredStart ? planningInstant(restoredStart, planningTimezone) : null,
        useCustomTime: restoredStart !== null,
        selectedVehicleForMap: preferences?.selectedVehicleForMap,
        savedAt: new Date().toISOString(),
      });
      return true;
    },
    [planningTimezone],
  );

  const loadCounts = useCallback(async (branchId: string, isCurrent: () => boolean) => {
    const request = ++countRequest.current;
    const current = () => request === countRequest.current && isCurrent();
    setLoadingCounts(previous => ({ ...previous, orders: true, vehicles: true }));
    setDriverRefresh(value => value + 1);
    async function load<T>(
      key: 'orders' | 'vehicles', label: string,
      fetch: Promise<{ data: T[]; summary?: AvailableDispatchOrdersSummary }>,
      update: (rows: T[], summary?: AvailableDispatchOrdersSummary) => void,
    ) {
      try {
        const response = await fetch;
        if (current()) update(response.data, response.summary);
      } catch {
        if (current()) message.error(`Không tải được ${label} cho tối ưu tự động`);
      } finally {
        if (current()) setLoadingCounts(previous => ({ ...previous, [key]: false }));
      }
    }
    await Promise.all([
      load('orders', 'đơn hàng', ordersApi.getAvailableForDispatch(branchId, 'HUB_TO_HUB', 'AUTOMATIC', { limit: 2000 }), (rows, summary) => {
        const direct = rows.filter(order => !order.hubRelayLeg && !order.hubPartialRecovery);
        setAvailableOrders(direct);
        if (direct.length !== rows.length) summary = undefined;
        setOrderCargoTotals(
          direct.length === rows.length && summary
            ? { weightKg: summary.totalWeightKg, volumeM3: summary.totalVolumeM3 }
            : {
                weightKg: direct.reduce((sum, order) => sum + (Number(order.totalWeightKg) || 0), 0),
                volumeM3: direct.reduce((sum, order) => sum + (Number(order.totalVolumeM3) || 0), 0),
              },
        );
        setCounts(previous => ({
          ...previous,
          orders: summary ? summary.totalOrders : direct.length,
          packages: summary ? summary.totalPackages : direct.reduce((sum, order) => sum + order.totalPackages, 0),
        }));
      }),
      load('vehicles', 'danh sách xe', vehiclesApi.getAvailable(branchId, 'HUB_TO_HUB'), rows => {
        setAvailableVehicles(rows);
        setCounts(previous => ({ ...previous, vehicles: rows.length }));
      }),
    ]);
  }, [message]);

  useEffect(() => {
    if (!selectedBranchId) return;
    let current = true;
    setLoadingCounts(previous => ({ ...previous, drivers: true }));
    setDriverCountError(false);
    void driversApi.getAvailable(selectedBranchId, 'HUB_TO_HUB', planningStartAt).then(({ data }) => {
      if (!current) return;
      setAvailableDrivers(data);
      setCounts(previous => ({ ...previous, drivers: data.length }));
    }).catch(() => {
      if (!current) return;
      setAvailableDrivers([]);
      setDriverCountError(true);
    }).finally(() => {
      if (current) setLoadingCounts(previous => ({ ...previous, drivers: false }));
    });
    return () => { current = false; };
  }, [driverRefresh, planningStartAt, selectedBranchId]);

  useEffect(() => {
    let active = true;
    const loadBranches = async () => {
      try {
        setLoadingBranches(true);
        const response = await branchesApi.getAll();
        if (!active) return;
        const allowedBranches = response.data;
        setBranches(allowedBranches);

      } catch {
        if (active) message.error('Không tải được danh sách chi nhánh');
      } finally {
        if (active) setLoadingBranches(false);
      }
    };
    void loadBranches();
    return () => {
      active = false;
    };
  }, [user?.id, message]);

  useEffect(() => {
    if (!settingsApi?.getEffective) return;
    let active = true;
    settingsApi
      .getEffective(companyWide ? undefined : selectedBranchId)
      .then((response) => {
        if (!active) return;
        setEffectiveSettings(response.data);
      })
      .catch(() => {
        if (active) setEffectiveSettings(null);
      });
    return () => {
      active = false;
    };
  }, [selectedBranchId, companyWide, scopeVersion]);

  useEffect(() => {
    if (!selectedBranchId || !zonesApi?.list) {
      setRestrictedZones([]);
      return;
    }
    let active = true;
    zonesApi
      .list(companyWide ? undefined : selectedBranchId)
      .then((res) => {
        if (active) setRestrictedZones((res.data || []).filter((z) => z.active));
      })
      .catch(() => {
        if (active) setRestrictedZones([]);
      });
    return () => {
      active = false;
    };
  }, [selectedBranchId, companyWide, scopeVersion]);

  useEffect(() => {
    const currentReqId = ++restoreRequestIdRef.current;
    if (editedStartTime.current?.branchId !== selectedBranchId) {
      editedStartTime.current = undefined;
      setCustomStartTime(null);
    }
    if (!selectedBranchId) {
      ++countRequest.current;
      setLoadingCounts({ orders: false, vehicles: false, drivers: false });
      setOptimization(null);
      setAppliedTripCount(null);
      return;
    }
    saveLastSelectedBranch(selectedBranchId);
    let active = true;

    // Reset sạch sẽ phương án của chi nhánh cũ ngay khi đổi chi nhánh
    if (!demoScopeRef.current) {
      setOptimization(null);
      setAppliedTripCount(null);
      setSelectedVehicleForMap('ALL');
      setEnableSim(false);
      setActiveStepIndex(0);
      void restoreStateForBranch(selectedBranchId, currentReqId);
    }
    void loadCounts(selectedBranchId, () => active);
    return () => {
      active = false;
    };
  }, [loadCounts, selectedBranchId, restoreStateForBranch]);

  const activeOptimizationJobId = optimization?.id;
  const appliedCandidateNumber = optimization?.appliedCandidateNumber ?? null;
  const activeOptimizationStatus = optimization?.status;
  const activeOptimizationBranchId = optimization?.branchId;
  const starting = submittingOptimization !== null || runningDemo || (
    activeOptimizationBranchId === selectedBranchId &&
    ACTIVE_OPTIMIZATION_STATUSES.has(activeOptimizationStatus ?? '')
  );
  const canceling = requestingCancellation || activeOptimizationStatus === 'CANCEL_REQUESTED';
  const optimizationDisabled =
    !selectedBranchId || loadingBranches || loadingCounts.orders || loadingCounts.vehicles || loadingCounts.drivers ||
    applying || starting || canceling;

  const exportedJsonUrlsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const map = exportedJsonUrlsRef.current;
    return () => {
      map.forEach(url => URL.revokeObjectURL(url));
      map.clear();
    };
  }, []);

  useEffect(() => {
    if (!optimization || ACTIVE_OPTIMIZATION_STATUSES.has(optimization.status) || !optimization.result) return;
    const exportKey = `${optimization.id}:${optimization.status}`;
    if (exportedJsonUrlsRef.current.has(exportKey)) return;
    const epochMs = optimization.planningEpochIso ? Date.parse(optimization.planningEpochIso) : Number.NaN;
    const toIso = (sec: number) => (Number.isFinite(epochMs) ? new Date(epochMs + sec * 1000).toISOString() : null);
    const driverAssignments = optimization.result.routes.map(route => ({
      driver_id: route.driver_id ?? null,
      driver_name: route.driver_name ?? null,
      driver_license_class: route.driver_license_class ?? null,
      vehicle_id: route.vehicle_id,
      plate_number: route.plate_number,
      route_id: route.route_id,
      service_day_index: route.service_day_index,
      start_time_sec: route.start_time_sec,
      end_time_sec: route.end_time_sec,
      start_time_iso: toIso(route.start_time_sec),
      end_time_iso: toIso(route.end_time_sec),
      total_distance_km: route.total_distance_km,
      total_duration_minutes: route.total_duration_minutes,
      rest_breaks: route.rest_breaks ?? [],
      timeline: route.timeline ?? null,
      return_travel_time_sec: route.return_travel_time_sec,
      return_waiting_time_sec: route.return_waiting_time_sec,
      stops: route.stops.map(stop => ({
        sequence: stop.sequence,
        stop_type: stop.stop_type,
        order_id: stop.order_id ?? null,
        location_name: stop.location_name,
        arrival_time_sec: stop.arrival_time_sec,
        departure_time_sec: stop.departure_time_sec,
        travel_time_sec: stop.travel_time_sec,
        waiting_time_sec: stop.waiting_time_sec,
        service_time_sec: stop.service_time_sec,
        items_loaded: stop.items_loaded,
        items_unloaded: stop.items_unloaded,
        current_weight_kg: stop.current_weight_kg,
      })),
    }));
    const payload = {
      jobId: optimization.id,
      branchId: optimization.branchId,
      status: optimization.status,
      planningEpochIso: optimization.planningEpochIso,
      totalRoutes: driverAssignments.length,
      totalDrivers: new Set(driverAssignments.map(r => r.driver_id).filter(Boolean)).size,
      driverAssignments,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    exportedJsonUrlsRef.current.set(exportKey, url);
    console.info(
      `[AutomaticDispatch] File JSON phân công tài xế (${optimization.id} · ${optimization.status}):`,
      url,
      `| File trên máy: logs/driver-assignments-${optimization.id}.json`,
    );
  }, [optimization]);

  const updateOptimizationSnapshot = useCallback((snapshot: AutomaticOptimizationResponseUI) => {
    setOptimization(current => {
      if (current?.id !== snapshot.id) return current;
      if (ACTIVE_OPTIMIZATION_STATUSES.has(snapshot.status) &&
        (!ACTIVE_OPTIMIZATION_STATUSES.has(current.status) ||
          (current.status === 'CANCEL_REQUESTED' && snapshot.status !== 'CANCEL_REQUESTED'))) return current;
      return snapshot;
    });
  }, []);

  const resetOptimizationView = useCallback(() => {
    restoreRequestIdRef.current += 1;
    optimizationRequestRef.current = null;
    setOptimization(null);
    setSelectedCandidateNumber(1);
    setLastNonDirectCandidateNumber(1);
    setSelectedCandidateResult(null);
    setLoadedCandidateResults({});
    setAppliedTripCount(null);
    setSelectedVehicleForMap('ALL');
    setEnableSim(false);
    setActiveStepIndex(0);
    setMapStopSelection(undefined);
  }, []);

  useEffect(() => {
    if (requestingCancellation || !optimization || ACTIVE_OPTIMIZATION_STATUSES.has(optimization.status)
      || !isAutoDispatchJobDismissed(optimization.branchId, optimization.createdAt)) return;
    resetOptimizationView();
    message.success('Đã đóng phương án. Bạn có thể chạy tối ưu mới.');
  }, [message, optimization, requestingCancellation, resetOptimizationView]);

  useEffect(() => {
    const initialCandidate = appliedCandidateNumber ?? 1;
    setSelectedCandidateNumber(initialCandidate);
    setLastNonDirectCandidateNumber(initialCandidate);
    setSelectedCandidateResult(null);
    setLoadedCandidateResults({});
    candidateRequest.current = null;
    setLoadingCandidate(false);
    const stored = activeOptimizationBranchId ? getAutoDispatchState(activeOptimizationBranchId) : null;
    setSelectedVehicleForMap(stored && stored.optimizationJobId === activeOptimizationJobId
      ? stored.selectedVehicleForMap ?? 'ALL'
      : 'ALL');
    setEnableSim(false);
    setActiveStepIndex(0);
  }, [activeOptimizationBranchId, activeOptimizationJobId, appliedCandidateNumber]);

  useEffect(() => {
    if (!activeOptimizationJobId || !activeOptimizationStatus) return;
    // BẢO VỆ: Nếu optimization không thuộc selectedBranchId đang chọn, dừng polling ngay lập tức
    if (activeOptimizationBranchId !== selectedBranchId) {
      return;
    }

    if (!ACTIVE_OPTIMIZATION_STATUSES.has(activeOptimizationStatus)) return;

    let cancelled = false;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const response = await tripsApi.getAutomaticOptimizationJob(activeOptimizationJobId);
        if (cancelled) return;
        // BẢO VỆ: Chỉ setOptimization nếu response thuộc đúng selectedBranchId đang chọn
        if (response.data.branchId === selectedBranchId) {
          updateOptimizationSnapshot(response.data);
          if (ACTIVE_OPTIMIZATION_STATUSES.has(response.data.status)) {
            timer = window.setTimeout(poll, 1500);
          } else {
            if (response.data.status === 'SUCCEEDED' && response.data.result
              && !isAutoDispatchJobDismissed(selectedBranchId, response.data.createdAt)) {
              message.success('Phương án tối ưu đã sẵn sàng để kiểm tra');
            } else if (response.data.error?.message) {
              message.error(response.data.error.message);
            }
          }
        }
      } catch {
        if (!cancelled) timer = window.setTimeout(poll, 3000);
      }
    };
    timer = window.setTimeout(poll, 500);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    activeOptimizationBranchId,
    activeOptimizationJobId,
    activeOptimizationStatus,
    message,
    selectedBranchId,
    updateOptimizationSnapshot,
  ]);

  useEffect(() => {
    if (!activeOptimizationJobId || !selectedBranchId) return;
    const socket = getRealtimeSocket();
    if (!socket) return;
    const seenEventIds = new Set<string>();
    let disposed = false;
    const reloadSnapshot = async () => {
      try {
        const response = await tripsApi.getAutomaticOptimizationJob(
          activeOptimizationJobId,
        );
        if (!disposed && response.data.branchId === selectedBranchId) {
          updateOptimizationSnapshot(response.data);
        }
      } catch {
        // Polling effect remains the bounded fallback when realtime reload fails.
      }
    };
    const onConnect = () => {
      void reloadSnapshot();
    };
    const onJobUpdate = (event: {
      eventId?: string;
      jobId?: string;
      status?: string;
    }) => {
      if (event.jobId !== activeOptimizationJobId) return;
      if (event.eventId) {
        if (seenEventIds.has(event.eventId)) return;
        seenEventIds.add(event.eventId);
      }
      void reloadSnapshot();
    };
    socket.on('connect', onConnect);
    socket.on('optimization:job-updated', onJobUpdate);
    if (socket.connected && ACTIVE_OPTIMIZATION_STATUSES.has(activeOptimizationStatus ?? '')) {
      void reloadSnapshot();
    }
    return () => {
      disposed = true;
      socket.off('connect', onConnect);
      socket.off('optimization:job-updated', onJobUpdate);
    };
  }, [activeOptimizationJobId, activeOptimizationStatus, selectedBranchId, updateOptimizationSnapshot]);

  const startOptimization = async (mode: 'BATCH' | 'ALL') => {
    if (optimizationDisabled || !selectedBranchId) return;
    try {
      setSubmittingOptimization(mode);
      setAppliedTripCount(null);
      const selectedStartTime = planningInstant(requestedStartTime, planningTimezone);
      const branchId = companyWide ? undefined : selectedBranchId;
      const rollingDispatch = mode === 'BATCH' ? true : undefined;
      const previous = optimizationRequestRef.current;
      const payload: RunAutomaticOptimizationPayloadUI =
        previous && previous.payload.branchId === branchId &&
        previous.payload.rollingDispatch === rollingDispatch &&
        previous.selectedStartTime === selectedStartTime
          ? previous.payload
          : {
              transportMode: 'HUB_TO_HUB',
              idempotencyKey: crypto.randomUUID(),
              ...(companyWide ? { companyWide: true } : { branchId }),
              ...(rollingDispatch ? { rollingDispatch } : {}),
              reoptimizeRemaining: true,
              scheduleMode: 'CURRENT_TIME',
              customStartTime: selectedStartTime,
            };
      optimizationRequestRef.current = { payload, selectedStartTime };
      const response = await tripsApi.runAutomaticOptimization(payload);
      optimizationRequestRef.current = null;
      restoreRequestIdRef.current += 1;
      setOptimization(response.data);

      saveAutoDispatchState({
        branchId: selectedBranchId,
        optimizationJobId: response.data.id,
        appliedTripCount: null,
        scheduleMode: 'CURRENT_TIME',
        customStartTimeStr: selectedStartTime,
        useCustomTime: true,
        selectedVehicleForMap: 'ALL',
        savedAt: new Date().toISOString(),
      });

      message.success('Đã gửi yêu cầu tối ưu tuyến.');
    } catch (error: any) {
      message.error(error.response?.data?.message || 'Không thể bắt đầu tối ưu tự động');
    } finally {
      setSubmittingOptimization(null);
    }
  };

  const applyOptimization = async (reason?: string) => {
    if (!optimization || optimization.status !== 'SUCCEEDED' || selectedCandidateNumber === DIRECT_COMPARISON
      || candidateRequest.current || applyingRequest.current || appliedTripCount !== null) return;
    if (optimization.branchId !== selectedBranchId) {
      message.error(
        'Phương án tối ưu không thuộc chi nhánh đang chọn! Vui lòng chọn lại hoặc chạy tối ưu mới.',
      );
      setOptimization(null);
      return;
    }
    if (higherCostDelta > 0 && !reason) {
      setCostReason('');
      setCostReasonPrompt({ jobId: optimization.id, candidateNumber: selectedCandidateNumber, amount: higherCostDelta });
      return;
    }
    const job = optimization;
    const candidateNumber = selectedCandidateNumber;
    const candidateResult = selectedCandidateResult ?? job.result;
    const requestId = restoreRequestIdRef.current;
    try {
      applyingRequest.current = true;
      setApplying(true);
      const response = await tripsApi.applyAutomaticOptimization(
        job.id,
        candidateNumber,
        reason,
      );
      if (restoreRequestIdRef.current !== requestId) return;
      setCostReasonPrompt(null);
      const tripCount = response.data.trips.length;
      setAppliedTripCount(tripCount);
      setOptimization(current => current?.id === job.id
        ? { ...current, status: 'APPLIED', appliedCandidateNumber: candidateNumber, result: candidateResult }
        : current);

      if (selectedBranchId) {
        saveAutoDispatchState({
          branchId: selectedBranchId,
          optimizationJobId: optimization.id,
          appliedTripCount: tripCount,
          scheduleMode: 'CURRENT_TIME',
          customStartTimeStr: planningInstant(requestedStartTime, planningTimezone),
          useCustomTime: true,
          selectedVehicleForMap,
          savedAt: new Date().toISOString(),
        });
      }

      const pending = response.data.pendingActiveTripCount ?? 0;
      message.success([
        tripCount ? `Đã tạo ${tripCount} chuyến và phân công tài xế.` : '',
        pending ? `Đã duyệt ${pending} thay đổi cho chuyến đang chạy. Hệ thống kiểm tra lại khi tài xế xác nhận xong điểm hiện tại.` : '',
      ].filter(Boolean).join(' '));
      if (response.data.skippedActiveTripCount) {
        message.warning(`${response.data.skippedActiveTripCount} chuyến đang chạy đã đổi tiến độ. Hãy chạy lại nếu cần sắp tuyến cho các chuyến đó.`);
      }
      if (selectedBranchId) {
        const currentReqId = restoreRequestIdRef.current;
        await loadCounts(selectedBranchId, () => restoreRequestIdRef.current === currentReqId);
      }
    } catch (error: any) {
      message.error(
        error.response?.data?.message ||
        'Không thể áp dụng phương án; hãy chạy tối ưu lại',
      );
    } finally {
      applyingRequest.current = false;
      setApplying(false);
    }
  };

  const stopAutomaticOptimization = async () => {
    if (!optimization || optimization.status !== 'RUNNING' || requestingStop) return;
    setRequestingStop(true);
    try {
      const { data } = await tripsApi.stopAutomaticOptimization(optimization.id);
      updateOptimizationSnapshot(data);
      message.info('Đã gửi yêu cầu dừng tìm kiếm và giữ phương án tốt nhất.');
    } catch (error: unknown) {
      if (axios.isAxiosError(error) && error.response?.status === 409) {
        try {
          const { data: latest } = await tripsApi.getAutomaticOptimizationJob(optimization.id);
          updateOptimizationSnapshot(latest);
        } catch {
          // ignore
        }
      }
      message.warning(
        (axios.isAxiosError(error) && error.response?.data?.message) ||
          'Chưa có phương án hợp lệ để dừng và giữ kết quả.',
      );
    } finally {
      setRequestingStop(false);
    }
  };

  const clearOptimization = async () => {
    if (requestingCancellation) return;
    if (optimization && ACTIVE_OPTIMIZATION_STATUSES.has(optimization.status)) {
      setRequestingCancellation(true);
      try {
        const { data } = await tripsApi.cancelAutomaticOptimization(optimization.id);
        dismissAutoDispatchState(optimization.branchId, optimization.createdAt);
        updateOptimizationSnapshot(data);
      } catch (error: unknown) {
        if (axios.isAxiosError(error) && error.response?.status === 409) {
          try {
            const { data: latest } = await tripsApi.getAutomaticOptimizationJob(optimization.id);
            updateOptimizationSnapshot(latest);
            if (latest.status === 'CANCELLED') {
              dismissAutoDispatchState(optimization.branchId, optimization.createdAt);
            } else if (!ACTIVE_OPTIMIZATION_STATUSES.has(latest.status)) {
              message.info('Lượt tối ưu vừa kết thúc trước khi hủy; đã cập nhật kết quả mới nhất.');
            } else {
              message.warning('Trạng thái lượt tối ưu vừa thay đổi. Vui lòng thử hủy lại.');
            }
            return;
          } catch {
            // Fall through to generic error message below if refreshing latest job fails
          }
        }
        message.error(axios.isAxiosError(error) && error.response?.data?.message
          || 'Chưa hủy được lượt tối ưu. Vui lòng thử lại.');
      } finally {
        setRequestingCancellation(false);
      }
      return;
    }
    if (optimization) dismissAutoDispatchState(optimization.branchId, optimization.createdAt);
    else if (selectedBranchId) clearAutoDispatchState(selectedBranchId);
    resetOptimizationView();
    message.success('Đã đóng phương án. Bạn có thể chạy tối ưu mới.');
  };

  const changeScopeSelection = (nextScope: string) => {
    restoreRequestIdRef.current += 1;
    setOptimization(null);
    demoRunAbortRef.current?.abort();
    demoRunAbortRef.current = null;
    demoRunJobIdRef.current = null;
    setRunningDemo(false);
    setDemoProgress(null);
    setDemoPollFailed(false);
    setDemoStopping(false);
    setDemoCanceling(false);
    setSelectedCandidateNumber(1);
    setLastNonDirectCandidateNumber(1);
    setSelectedCandidateResult(null);
    setLoadedCandidateResults({});
    setDemoCandidatesMap(null);
    setAppliedTripCount(null);
    setSelectedVehicleForMap('ALL');
    setEnableSim(false);
    setActiveStepIndex(0);

    if (nextScope.startsWith('demo:')) {
      setDemoScope(nextScope);
      return;
    }

    const returningFromDemoToSameBranch = demoScope !== null && nextScope === selectedBranchId;
    setDemoScope(null);
    if (returningFromDemoToSameBranch) {
      const reqId = ++restoreRequestIdRef.current;
      void restoreStateForBranch(nextScope, reqId);
      return;
    }

    setCounts({ orders: 0, vehicles: 0, drivers: 0, packages: 0 });
    setAvailableOrders([]);
    setAvailableVehicles([]);
    setAvailableDrivers([]);
    setSelectedBranchId?.(nextScope === 'ALL' ? undefined : nextScope);
    saveLastSelectedBranch(nextScope);
  };

  const stopDemoOptimization = async () => {
    const activeJobId = demoRunJobIdRef.current;
    if (!runningDemo || !activeJobId || demoStopping || typeof tripsApi.stopDemoOptimizationJob !== 'function') return;
    setDemoStopping(true);
    try {
      const res = await tripsApi.stopDemoOptimizationJob(activeJobId);
      if (res.data?.progress) {
        setDemoProgress(res.data.progress);
      }
      message.info('Đã gửi yêu cầu dừng và lấy phương án tốt nhất cho kịch bản Demo.');
    } catch (error: unknown) {
      setDemoStopping(false);
      message.warning(
        (axios.isAxiosError(error) && error.response?.data?.message) ||
          'Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.',
      );
    }
  };

  const cancelDemoOptimization = async () => {
    if (!runningDemo || demoCanceling) return;
    setDemoCanceling(true);
    const activeJobId = demoRunJobIdRef.current;
    if (activeJobId && typeof tripsApi.cancelDemoOptimizationJob === 'function') {
      try {
        const res = await tripsApi.cancelDemoOptimizationJob(activeJobId);
        if (res.data?.progress) {
          setDemoProgress(res.data.progress);
        }
        return;
      } catch {
        // Fall back to client-side abort if cancel endpoint fails
      }
    }
    demoRunAbortRef.current?.abort();
  };

  const startDemoOptimization = async () => {
    const selectedDemo = demoScenarios.find(demo => demo.summary.id === selectedDemoCaseId);
    if (!isCustomDemoUpload && !selectedDemo) {
      message.warning('Vui lòng chọn kịch bản demo');
      return;
    }
    if (isCustomDemoUpload && !customDemoJson) {
      message.warning('Vui lòng nạp file JSON kịch bản riêng');
      return;
    }
    demoRunAbortRef.current?.abort();
    const controller = new AbortController();
    demoRunAbortRef.current = controller;
    demoRunJobIdRef.current = null;
    try {
      setRunningDemo(true);
      setDemoProgress(null);
      setDemoPollFailed(false);
      setDemoStopping(false);
      setDemoCanceling(false);
      setOptimization(null);
      setDemoCandidatesMap(null);
      setSelectedCandidateResult(null);
      setLoadedCandidateResults({});
      setSelectedCandidateNumber(1);
      setLastNonDirectCandidateNumber(1);
      setSelectedVehicleForMap('ALL');
      setActiveStepIndex(0);
      setEnableSim(false);

      const payload: RunDemoOptimizationPayloadUI = {
        ...(selectedBranchId && !companyWide ? { branchId: selectedBranchId } : {}),
        caseId: isCustomDemoUpload ? undefined : selectedDemoCaseId,
        customRequest: isCustomDemoUpload ? customDemoJson
          : selectedDemo?.useServerCatalog ? undefined : selectedDemo?.request,
      };

      const res = await tripsApi.runDemoOptimization(payload, {
        signal: controller.signal,
        onJobId: (jobId) => {
          if (demoRunAbortRef.current === controller) {
            demoRunJobIdRef.current = jobId;
          }
        },
        onProgress: (nextProgress) => {
          if (demoRunAbortRef.current === controller) {
            setDemoProgress(nextProgress);
          }
        },
        onPollError: (failed) => {
          if (demoRunAbortRef.current === controller) {
            setDemoPollFailed(failed);
          }
        },
      });
      if (demoRunAbortRef.current !== controller) return;
      setOptimization(res.data);
      if (res.data.candidateResults) {
        setDemoCandidatesMap(res.data.candidateResults);
      }
      const caseName = isCustomDemoUpload
        ? customDemoFileName || 'JSON tùy chỉnh'
        : (demoCases.find((c) => c.id === selectedDemoCaseId)?.name || selectedDemoCaseId);
      message.success(`Đã tối ưu thành công kịch bản: ${caseName}`);
    } catch (err: any) {
      if (demoRunAbortRef.current !== controller) return;
      if (axios.isCancel(err)) {
        message.info('Đã dừng lượt tối ưu demo');
      } else {
        message.error(err.response?.data?.message || err.message || 'Không thể chạy tối ưu demo');
      }
    } finally {
      if (demoRunAbortRef.current === controller) {
        demoRunAbortRef.current = null;
        demoRunJobIdRef.current = null;
        setRunningDemo(false);
        setDemoCanceling(false);
        setDemoPollFailed(false);
        setDemoProgress(null);
      }
    }
  };

  const clearDemoOptimization = () => {
    setOptimization(null);
    demoRunAbortRef.current?.abort();
    demoRunAbortRef.current = null;
    demoRunJobIdRef.current = null;
    setRunningDemo(false);
    setDemoProgress(null);
    setDemoPollFailed(false);
    setDemoStopping(false);
    setDemoCanceling(false);
    setSelectedCandidateNumber(1);
    setLastNonDirectCandidateNumber(1);
    setSelectedCandidateResult(null);
    setLoadedCandidateResults({});
    setSelectedVehicleForMap('ALL');
    setActiveStepIndex(0);
    setEnableSim(false);
    setDemoCandidatesMap(null);
    message.success('Đã làm mới dữ liệu thử nghiệm Demo');
  };

  const isOptimizationValid = Boolean(
    pageMode === 'DEMO'
      ? Boolean(optimization && (optimization.branchId === 'demo-branch' || (optimization as any).isDemo))
      : Boolean(optimization && selectedBranchId && optimization.branchId === selectedBranchId),
  );
  const isApplied = appliedTripCount !== null || (isOptimizationValid && optimization?.status === 'APPLIED');
  const optimizerResult = isOptimizationValid
    ? selectedCandidateResult ?? optimization?.result
    : null;
  const directMetric = optimizerResult?.benchmarks?.direct_dedicated ?? optimization?.result?.benchmarks?.direct_dedicated;
  const directRoutes = directMetric?.is_feasible ? directMetric.routes : undefined;
  const showingDirect = selectedCandidateNumber === DIRECT_COMPARISON && Boolean(directRoutes?.length);
  const result = useMemo(() => showingDirect && optimizerResult && directMetric && directRoutes?.length ? {
    ...optimizerResult,
    routes: directRoutes,
    unassigned_orders: [],
    transfer_handoffs: [],
    total_cost_vnd: directMetric.total_cost_vnd,
    total_distance_km: directMetric.total_distance_km,
    total_duration_minutes: directMetric.total_duration_minutes,
    diagnostics: [],
  } : optimizerResult, [showingDirect, optimizerResult, directMetric, directRoutes]);
  const driverActivity = useMemo(
    () => summarizeDriverActivity(result?.routes ?? []),
    [result],
  );
  const directCandidate: OptimizationCandidateSummaryUI | undefined = directMetric && directRoutes?.length ? {
    candidateNumber: DIRECT_COMPARISON,
    searchStrategy: 'Chuyến đơn lẻ',
    improvementSequence: 0,
    solverObjective: directMetric.selection_score_vnd || directMetric.total_cost_vnd,
    planningSpanDays: directMetric.planning_span_days ?? 0,
    driverCalendarSalaryVnd: directMetric.driver_calendar_salary_vnd ?? 0,
    driverIdleSalaryAllocationVnd: directMetric.driver_idle_salary_allocation_vnd ?? 0,
    operationalLatePenaltyVnd: directMetric.operational_late_penalty_vnd ?? 0,
    isBestFound: false,
    feasibilityStatus: 'SUCCESS',
    totalCostVnd: directMetric.total_cost_vnd,
    totalDistanceKm: directMetric.total_distance_km,
    totalDurationMinutes: directMetric.total_duration_minutes,
    routeCount: directRoutes.length,
    physicalVehicleCount: directMetric.physical_vehicle_count ?? new Set(directRoutes.map(route => route.vehicle_id)).size,
    deliveryVisitCount: directRoutes.reduce((total, route) => total + route.stops.filter(stop => stop.stop_type === 'DELIVERY').length, 0),
    unassignedOrderCount: 0,
  } : undefined;
  const completeCandidates = optimization?.candidates.filter(candidate =>
    candidate.unassignedOrderCount === 0 && !candidate.deferredOrderCount && Number.isFinite(candidate.totalCostVnd)) ?? [];
  const comparableCandidate = completeCandidates.find(candidate => candidate.candidateNumber === selectedCandidateNumber);
  const unassignedOrderIds = new Set(result?.unassigned_orders.map(order => order.order_id));
  const plannedOrderIds = new Set(result?.routes.flatMap(route => route.stops.flatMap(stop =>
    stop.stop_type === 'DELIVERY' && stop.order_id && !unassignedOrderIds.has(stop.order_id) ? [stop.order_id] : [])));
  const candidateOrderCount = plannedOrderIds.size + unassignedOrderIds.size;
  const candidateCoverage = candidateOrderCount ? `Dự kiến phục vụ ${plannedOrderIds.size}/${candidateOrderCount} đơn ứng viên` : 'Phạm vi đơn chưa được ghi trong kết quả này';
  const higherCostDelta = comparableCandidate
    ? comparableCandidate.totalCostVnd - Math.min(...completeCandidates.map(candidate => candidate.totalCostVnd))
    : 0;
  const displayedCandidateNumber =
    selectedCandidateNumber === DIRECT_COMPARISON
      ? lastNonDirectCandidateNumber
      : selectedCandidateNumber;
  const comparisonCandidateResults = useMemo(() => {
    const merged: Record<number, FleetOptimizationResultUI> = {
      ...(demoCandidatesMap ?? {}),
      ...loadedCandidateResults,
    };
    if (optimization?.result) {
      merged[appliedCandidateNumber ?? 1] = optimization.result;
    }
    if (selectedCandidateResult && selectedCandidateNumber !== DIRECT_COMPARISON) {
      merged[selectedCandidateNumber] = selectedCandidateResult;
    }
    return merged;
  }, [
    demoCandidatesMap,
    loadedCandidateResults,
    appliedCandidateNumber,
    optimization?.result,
    selectedCandidateNumber,
    selectedCandidateResult,
  ]);
  const activePlanningObjective = useMemo<PlanningObjectiveBreakdownUI | null>(() => {
    if (!optimizerResult) return null;
    if (optimizerResult.planning_objective && optimizerResult.planning_objective.selection_score_vnd > 0) {
      return optimizerResult.planning_objective;
    }
    const matchedCandidate = optimization?.candidates.find(
      (candidate) => candidate.candidateNumber === displayedCandidateNumber,
    ) ?? optimization?.candidates[0];
    if (
      matchedCandidate &&
      matchedCandidate.solverObjective > 0 &&
      matchedCandidate.planningSpanDays > 0
    ) {
      return {
        planning_span_days: matchedCandidate.planningSpanDays,
        driver_calendar_salary_vnd: matchedCandidate.driverCalendarSalaryVnd,
        driver_idle_salary_allocation_vnd: matchedCandidate.driverIdleSalaryAllocationVnd,
        operational_late_penalty_vnd: matchedCandidate.operationalLatePenaltyVnd,
        selection_score_vnd: matchedCandidate.solverObjective,
        physical_vehicle_count: matchedCandidate.physicalVehicleCount,
        active_route_count: matchedCandidate.activeRouteCount,
      };
    }
    return null;
  }, [displayedCandidateNumber, optimizerResult, optimization]);
  const transferredOrderIds = useMemo(
    () => new Set((result?.transfer_handoffs ?? []).map((handoff) => handoff.order_id)),
    [result],
  );
  const splitOrderRouteCounts = useMemo(() => {
    const routeKeysByOrder = new Map<string, Set<string>>();
    for (const route of result?.routes ?? []) {
      const routeKey = getRouteKey(route);
      for (const stop of route.stops) {
        if (!stop.order_id) continue;
        const routeKeys = routeKeysByOrder.get(stop.order_id) ?? new Set<string>();
        routeKeys.add(routeKey);
        routeKeysByOrder.set(stop.order_id, routeKeys);
      }
    }
    return new Map(
      [...routeKeysByOrder.entries()]
        .filter(([, routeKeys]) => routeKeys.size > 1)
        .map(([orderId, routeKeys]) => [orderId, routeKeys.size]),
    );
  }, [result]);

  const selectCandidate = async (candidateNumber: number) => {
    if (!optimization || candidateRequest.current || applyingRequest.current || candidateNumber === selectedCandidateNumber) return;
    if (candidateNumber === DIRECT_COMPARISON) {
      if (!directRoutes?.length) return;
      setSelectedCandidateNumber(DIRECT_COMPARISON);
      setSelectedVehicleForMap(getRouteKey(directRoutes[0]));
      setActiveStepIndex(0);
      setEnableSim(false);
      return;
    }
    if (pageMode === 'DEMO' && demoCandidatesMap && demoCandidatesMap[candidateNumber]) {
      setSelectedCandidateNumber(candidateNumber);
      setLastNonDirectCandidateNumber(candidateNumber);
      setSelectedCandidateResult(demoCandidatesMap[candidateNumber]);
      setSelectedVehicleForMap('ALL');
      setActiveStepIndex(0);
      setEnableSim(false);
      return;
    }
    const request = Symbol();
    const restoreId = restoreRequestIdRef.current;
    candidateRequest.current = request;
    try {
      setLoadingCandidate(true);
      const response = await tripsApi.getAutomaticOptimizationCandidate(
        optimization.id,
        candidateNumber,
      );
      if (candidateRequest.current !== request || restoreRequestIdRef.current !== restoreId) return;
      setSelectedCandidateNumber(candidateNumber);
      setLastNonDirectCandidateNumber(candidateNumber);
      setSelectedCandidateResult(response.data.result);
      setLoadedCandidateResults((prev) => ({
        ...prev,
        [candidateNumber]: response.data.result,
      }));
      setSelectedVehicleForMap('ALL');
      setActiveStepIndex(0);
      setEnableSim(false);
    } catch (error: any) {
      if (candidateRequest.current === request && restoreRequestIdRef.current === restoreId) {
        message.error(error.response?.data?.message || 'Không tải được phương án đã chọn');
      }
    } finally {
      if (candidateRequest.current === request) {
        candidateRequest.current = null;
        setLoadingCandidate(false);
      }
    }
  };

  const exportCandidates = async () => {
    if (!optimization) return;
    try {
      setExportingCandidates(true);
      const response = await tripsApi.exportAutomaticOptimizationCandidates(optimization.id);
      const url = URL.createObjectURL(response.data);
      const link = document.createElement('a');
      link.href = url;
      link.download = `phuong-an-toi-uu-${optimization.id}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (error: any) {
      message.error(error.response?.data?.message || 'Không thể xuất file Excel');
    } finally {
      setExportingCandidates(false);
    }
  };
  const formatRouteStart = (route: OptimizedRouteUI) =>
    dayjs(optimization?.planningEpochIso)
      .add(route.start_time_sec, 'second')
      .format('DD/MM/YYYY HH:mm');

  // Lọc danh sách tuyến hiển thị trên bản đồ (xem tất cả hoặc xem riêng 1 xe)
  const activeRoutesForMap = useMemo(() => {
    if (!result) return [];
    if (selectedVehicleForMap === 'ALL') {
      return result.routes;
    }
    return result.routes.filter((route) => getRouteKey(route) === selectedVehicleForMap);
  }, [result, selectedVehicleForMap]);

  const selectedRouteInfo = useMemo(() => {
    if (!result || selectedVehicleForMap === 'ALL') return null;
    return result.routes.find((route) => getRouteKey(route) === selectedVehicleForMap) || null;
  }, [result, selectedVehicleForMap]);

  useEffect(() => {
    if (!showingDirect || !selectedRouteInfo) return;
    const route = selectedRouteInfo;
    const controller = new AbortController();
    const loadRoad = async () => {
      const depot = route.depot;
      const end = route.end_location ?? depot;
      const waypoints: [number, number][] = depot ? [
        [depot.longitude, depot.latitude],
        ...route.stops.map((stop): [number, number] => [stop.longitude, stop.latitude]),
      ] : [];
      const last = waypoints[waypoints.length - 1];
      if (last && end && (last[0] !== end.longitude || last[1] !== end.latitude)) {
        waypoints.push([end.longitude, end.latitude]);
      }
      const road = await mapboxApi.getDrivingRouteThrough(waypoints, controller.signal);
      if (!controller.signal.aborted) {
        setDirectRoad({ route, attempt: directRoadAttempt, coordinates: road?.coordinates ?? null });
      }
    };
    void loadRoad();
    return () => controller.abort();
  }, [showingDirect, selectedRouteInfo, directRoadAttempt]);

  const currentDirectRoad = directRoad?.route === selectedRouteInfo && directRoad.attempt === directRoadAttempt
    ? directRoad : undefined;
  const loadingDirectRoad = showingDirect && Boolean(selectedRouteInfo) && !currentDirectRoad;
  const selectMapRoute = useCallback((routeKey: string, stepIndex?: number) => {
    setSelectedVehicleForMap(routeKey);
    setActiveStepIndex(stepIndex ?? 0);
    setEnableSim(false);
    const route = stepIndex === undefined ? undefined : result?.routes.find(item => getRouteKey(item) === routeKey);
    setMapStopSelection(route && stepIndex !== undefined ? { route, step: stepIndex } : undefined);
  }, [result]);

  const currentActiveRoute = selectedRouteInfo;

  useEffect(() => {
    const routes = result?.routes ?? [];
    if (routes.length === 0) {
      setExpandedRouteKeys([]);
      return;
    }
    if (selectedVehicleForMap !== 'ALL') {
      const matched = routes.find((route) => getRouteKey(route) === selectedVehicleForMap);
      if (matched) {
        setExpandedRouteKeys([getRouteKey(matched)]);
        return;
      }
    }
    setExpandedRouteKeys((prev) => {
      const validPrev = prev.filter((key) => routes.some((route) => getRouteKey(route) === key));
      return validPrev.length > 0 ? validPrev : [getRouteKey(routes[0])];
    });
  }, [result, selectedVehicleForMap]);

  const resolveDepot = useCallback((route: OptimizedRouteUI) => {
    if (route.depot) return route.depot;
    const firstRouteCoordinate = route.route_geometry?.coordinates?.[0];
    if (firstRouteCoordinate) {
      return {
        id: `fallback-${firstRouteCoordinate[0]}-${firstRouteCoordinate[1]}`,
        name: 'Công ty / chi nhánh',
        longitude: firstRouteCoordinate[0],
        latitude: firstRouteCoordinate[1],
      };
    }
    return null;
  }, []);

  const getRouteCoordinates = useCallback(
    (route: OptimizedRouteUI): [number, number][] => {
      if (showingDirect) return currentDirectRoad?.route === route ? currentDirectRoad.coordinates ?? [] : [];
      if (route.route_geometry?.coordinates && route.route_geometry.coordinates.length >= 2) {
        return route.route_geometry.coordinates;
      }
      const depot = resolveDepot(route);
      const coords: [number, number][] = [];
      if (depot) coords.push([depot.longitude, depot.latitude]);
      (route.stops || []).forEach((s) => coords.push([s.longitude, s.latitude]));
      const end = route.end_location ?? ((route.return_travel_time_sec ?? 0) > 0 ? depot : null);
      const last = coords[coords.length - 1];
      if (end && (!last || last[0] !== end.longitude || last[1] !== end.latitude)) {
        coords.push([end.longitude, end.latitude]);
      }
      return coords;
    },
    [showingDirect, currentDirectRoad, resolveDepot],
  );

  const routeProfileForSim = useMemo(() => {
    if (!currentActiveRoute) return null;
    const coords = getRouteCoordinates(currentActiveRoute);
    if (coords.length < 2) return null;
    return buildRouteProfile(coords);
  }, [currentActiveRoute, getRouteCoordinates]);

  const canSimulate = (routeProfileForSim?.totalDistanceKm ?? 0) > 0;
  const isSimulating = enableSim && canSimulate;
  const stopSimulation = useCallback(() => setEnableSim(false), []);

  // Cột mốc cự ly (km) cho từng điểm dừng: đảm bảo chỉ khi xe thực sự chạm điểm dừng mới chất/dỡ hàng
  const stopMilestonesKm = useMemo(() => {
    if (!routeProfileForSim || !currentActiveRoute?.stops) return [];
    return calculateStopMilestonesKm(routeProfileForSim, currentActiveRoute.stops,
      showingDirect ? undefined : currentActiveRoute.route_geometry?.waypoint_indices);
  }, [routeProfileForSim, currentActiveRoute, showingDirect]);

  const stopCoordinatesOnRoute = useMemo(() => {
    if (!routeProfileForSim || routeProfileForSim.totalDistanceKm <= 0) return [];
    return stopMilestonesKm.map(distance =>
      interpolateAlongRoute(routeProfileForSim, distance / routeProfileForSim.totalDistanceKm).coord,
    );
  }, [routeProfileForSim, stopMilestonesKm]);

  const hasReturnLeg = (currentActiveRoute?.return_travel_time_sec ?? 0) > 0;
  const simulationFocus = useMemo(() => {
    if (!mapStopSelection || mapStopSelection.route !== currentActiveRoute) return undefined;
    const { route, step } = mapStopSelection;
    const depot = resolveDepot(route);
    const location = step === 0 ? depot : route.stops[step - 1] ?? route.end_location ?? depot;
    if (!location) return undefined;

    const distance = step === 0 ? 0 : stopMilestonesKm[step - 1] ?? routeProfileForSim?.totalDistanceKm ?? 0;
    const total = routeProfileForSim?.totalDistanceKm ?? 0;
    return {
      coordinate: stopCoordinatesOnRoute[step - 1] ?? [location.longitude, location.latitude] as [number, number],
      progress: total > 0 ? distance / total : 0,
    };
  }, [mapStopSelection, currentActiveRoute, resolveDepot, routeProfileForSim, stopMilestonesKm, stopCoordinatesOnRoute]);
  const showSimulation = isSimulating || Boolean(simulationFocus);
  const changePackingStep = useCallback((step: number) => {
    if (showSimulation && canSimulate && currentActiveRoute) {
      selectMapRoute(getRouteKey(currentActiveRoute), step);
    } else {
      setActiveStepIndex(step);
    }
  }, [showSimulation, canSimulate, currentActiveRoute, selectMapRoute]);
  const toggleMapPlayback = useCallback(() => simulationControlsRef.current?.togglePlayback(), []);
  const journeyArrowClass = (step: number) => {
    if (!showSimulation) return 'journey-arrow';
    if (step <= activeStepIndex) return 'journey-arrow journey-arrow-traveled';
    if (step === activeStepIndex + 1) return 'journey-arrow journey-arrow-next';
    return 'journey-arrow';
  };

  const syncSimulationStep = useCallback((progress: number, _coordinate: [number, number], _speed: number, traveledKm: number, source: SimulationPositionSource) => {
    const step = progress === 1 && hasReturnLeg
      ? stopMilestonesKm.length + 1
      : getStepIndexForDistance(stopMilestonesKm, traveledKm);
    if (step === displayedStepRef.current) return;
    if (source === 'animation') {
      flushSync(() => setActiveStepIndex(step));
      return;
    }
    setActiveStepIndex(step);
  }, [hasReturnLeg, stopMilestonesKm]);

  const selectMapMarker = useCallback((marker: MapMarker) => {
    const route = marker.type === 'DEPOT' ? currentActiveRoute : result?.routes[marker.routeIndex ?? -1];
    const step = marker.type === 'DEPOT' ? 0 : marker.sequence;
    if (route && step !== undefined) selectMapRoute(getRouteKey(route), step);
  }, [currentActiveRoute, result, selectMapRoute]);

  const selectedStopLabels = useMemo(
    () => currentActiveRoute ? buildRouteStopLabels(currentActiveRoute.stops) : [],
    [currentActiveRoute],
  );

  const mapMarkers = useMemo(() => {
    const depotMarkers = new Map<string, MapMarker>();
    const stopMarkers: MapMarker[] = [];
    const depotRouteCounts = new Map<string, number>();

    const getDepotKey = (depot: NonNullable<ReturnType<typeof resolveDepot>>) =>
      `${depot.id}-${depot.longitude}-${depot.latitude}`;

    activeRoutesForMap.forEach((route) => {
      const depot = resolveDepot(route);
      if (!depot) return;
      const depotKey = getDepotKey(depot);
      depotRouteCounts.set(depotKey, (depotRouteCounts.get(depotKey) || 0) + 1);
    });

    activeRoutesForMap.forEach((route) => {
      const originalIndex =
        result?.routes.findIndex((item) => getRouteKey(item) === getRouteKey(route)) ?? 0;
      const routeColor = MAP_ROUTE_COLORS[originalIndex % MAP_ROUTE_COLORS.length];
      const depot = resolveDepot(route);

      if (depot) {
        const depotKey = getDepotKey(depot);
        if (!depotMarkers.has(depotKey)) {
          depotMarkers.set(depotKey, {
            id: `depot-${depotKey}`,
            latitude: depot.latitude,
            longitude: depot.longitude,
            title: `${showingDirect ? 'Điểm xuất phát' : 'Công ty / chi nhánh'}: ${depot.name}`,
            subtitle: `${depotRouteCounts.get(depotKey) || 1} tuyến xe`,
            type: 'DEPOT',
            color: '#0f3d5e',
          });
        }
      }

      stopMarkers.push(
        ...route.stops.map((stop, index) => {
          // For the selected route, the pin and the cargo change use the same road waypoint.
          const roadCoordinate = route === currentActiveRoute ? stopCoordinatesOnRoute[index] : undefined;
          const [longitude, latitude] = roadCoordinate ?? [stop.longitude, stop.latitude];
          const stopLabel = route === currentActiveRoute ? selectedStopLabels[index] : undefined;
          const offsetMetres = roadCoordinate
            ? Math.round(calculateDistanceKm(stop.latitude, stop.longitude, latitude, longitude) * 1000)
            : 0;
          return {
            id: `${getRouteKey(route)}-${stop.sequence}-${stop.location_id}`,
            latitude,
            longitude,
            title: `${route.plate_number} (${route.driver_name}) · ${getStopAction(stop)}${stopLabel ? ` ${stopLabel}` : ''}`,
            subtitle: offsetMetres > 15
              ? `${stop.location_name} · Điểm dừng trên tuyến cách địa chỉ ${formatDecimal(offsetMetres, 0)} m`
              : stop.location_name,
            type: stop.stop_type,
            sequence: stop.sequence,
            stopLabel,
            routeIndex: originalIndex,
            color: routeColor,
            plateNumber: route.plate_number,
            driverName: route.driver_name,
          };
        }),
      );
    });

    return [...depotMarkers.values(), ...stopMarkers];
  }, [activeRoutesForMap, currentActiveRoute, result, resolveDepot, selectedStopLabels, showingDirect, stopCoordinatesOnRoute]);

  const routeGeometry = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: activeRoutesForMap
        .map((route) => {
          const originalIndex =
            result?.routes.findIndex((item) => getRouteKey(item) === getRouteKey(route)) ?? 0;
          const coords = getRouteCoordinates(route);
          if (coords.length < 2) return null;
          return {
            type: 'Feature' as const,
            properties: { routeIndex: originalIndex },
            geometry: {
              type: 'LineString' as const,
              coordinates: coords,
            },
          };
        })
        .filter((f): f is { type: 'Feature'; properties: { routeIndex: number }; geometry: { type: 'LineString'; coordinates: [number, number][] } } => f !== null),
    }),
    [activeRoutesForMap, result, getRouteCoordinates],
  );

  const [routeViewMode, setRouteViewMode] = useState<Record<string, 'TIMELINE' | 'TABLE'>>({});

  const renderVehiclePopover = (route: OptimizedRouteUI) => {
    const v = availableVehicles.find(
      (item) => item.id === route.vehicle_id || item.plateNumber === route.plate_number,
    );
    return (
      <div style={{ width: 330, padding: '4px 2px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid #f1f5f9',
            paddingBottom: 8,
            marginBottom: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 8,
                background: '#eff6ff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#2563eb',
              }}
            >
              <CarOutlined style={{ fontSize: 18 }} />
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, color: '#1e293b' }}>
                {v?.plateNumber || route.plate_number}
              </div>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                {v?.model || 'Xe tải vận chuyển'} {v?.vehicleType ? `· ${v.vehicleType}` : ''}
              </div>
            </div>
          </div>
          <Tag color="success" style={{ margin: 0, fontWeight: 600 }}>
            {v?.status || 'SẴN SÀNG'}
          </Tag>
        </div>

        <Row gutter={[10, 8]} style={{ fontSize: 12 }}>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Tải trọng thiết kế:</div>
            <strong style={{ color: '#15803d' }}>
              {(v?.payloadCapacityKg || 0).toLocaleString()} kg
            </strong>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Thể tích lòng thùng:</div>
            <strong style={{ color: '#0f766e' }}>
              {v?.volumeCapacityM3 ? `${v.volumeCapacityM3.toFixed(1)} m³` : 'N/A'}
            </strong>
          </Col>
          <Col span={24}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Kích thước thùng (D × R × C):</div>
            <div style={{ fontFamily: 'monospace', fontWeight: 600, color: '#334155' }}>
              {v
                ? `${v.lengthCm} × ${v.widthCm} × ${v.heightCm} cm`
                : `${route.vehicle_length_cm} × ${route.vehicle_width_cm} cm`}
            </div>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Định mức tiêu hao:</div>
            <div>
              <b>{v?.fuelConsumptionLitersPer100Km || 12} L / 100km</b>
            </div>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Chi phí xe cố định:</div>
            <div>
              <b>{currency.format(Number(v?.fixedOperatingCostPerTrip) || 0)}</b>
            </div>
          </Col>
          {(v?.homeBranch || selectedBranch) && (
            <Col span={24}>
              <div style={{ color: '#64748b', fontSize: 11 }}>Bãi đậu / Chi nhánh:</div>
              <div style={{ color: '#1e40af', fontWeight: 500 }}>
                🏢 {v?.homeBranch?.name || selectedBranch?.name}
              </div>
            </Col>
          )}
        </Row>

        {v && can('vehicles.manage') && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 8,
              borderTop: '1px dashed #e2e8f0',
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedVehicleForEdit(v);
                setIsEditVehicleModalOpen(true);
              }}
              style={{ padding: 0 }}
            >
              Chỉnh sửa thông số xe
            </Button>
          </div>
        )}
      </div>
    );
  };

  const renderDriverPopover = (route: OptimizedRouteUI) => {
    const d = availableDrivers.find(
      (item) =>
        (route.driver_id && item.id === route.driver_id) ||
        (route.driver_name && item.fullName === route.driver_name),
    );
    return (
      <div style={{ width: 330, padding: '4px 2px' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderBottom: '1px solid #f1f5f9',
            paddingBottom: 8,
            marginBottom: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: '50%',
                background: '#e0e7ff',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#4338ca',
                fontWeight: 700,
                fontSize: 14,
              }}
            >
              {(d?.fullName || route.driver_name || 'T')?.charAt(0)}
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, color: '#1e293b' }}>
                {d?.fullName || route.driver_name}
              </div>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                📞 {d?.phone || 'Chưa cập nhật SĐT'}
              </div>
            </div>
          </div>
          <Tag
            color={getDriverLicenseMeta(d?.licenseClass || route.driver_license_class).color}
            style={{ margin: 0, fontWeight: 700 }}
          >
            {getDriverLicenseMeta(d?.licenseClass || route.driver_license_class).label}
          </Tag>
        </div>

        <Row gutter={[10, 8]} style={{ fontSize: 12 }}>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Số GPLX:</div>
            <strong style={{ color: '#1e293b', fontFamily: 'monospace' }}>
              {d?.licenseNumber || 'Đang cập nhật'}
            </strong>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Hạn GPLX:</div>
            <div>
              {d?.licenseExpiry ? dayjs(d.licenseExpiry).format('DD/MM/YYYY') : 'Còn hiệu lực'}
            </div>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Số CCCD/CMND:</div>
            <div style={{ fontFamily: 'monospace', color: '#334155' }}>
              {d?.citizenId || 'Đang cập nhật'}
            </div>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Phạm vi lái xe:</div>
            <div style={{ color: '#0369a1', fontWeight: 500 }}>
              {getDriverLicenseMeta(d?.licenseClass || route.driver_license_class).shortScopeText}
            </div>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Thù lao mở chuyến:</div>
            <strong>{currency.format(Number(d?.tripBasePay) || 180000)}</strong>
          </Col>
          <Col span={12}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Phụ trội lăn bánh:</div>
            <strong>{currency.format(Number(d?.perKmPay) || 1200)}/km</strong>
          </Col>
          <Col span={24}>
            <div style={{ color: '#64748b', fontSize: 11 }}>Lương cứng cơ bản:</div>
            <div>{currency.format(Number(d?.fixedSalaryMonthly) || 12000000)} / tháng</div>
          </Col>
        </Row>

        {d && can('drivers.manage') && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 8,
              borderTop: '1px dashed #e2e8f0',
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <Button
              type="link"
              size="small"
              icon={<EditOutlined />}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedDriverForEdit(d);
                setIsEditDriverModalOpen(true);
              }}
              style={{ padding: 0 }}
            >
              Chỉnh sửa hồ sơ tài xế
            </Button>
          </div>
        )}
      </div>
    );
  };

  const renderRoute = (route: OptimizedRouteUI) => {
    const routeKey = getRouteKey(route);
    const isThisRouteActive = currentActiveRoute ? getRouteKey(currentActiveRoute) === routeKey : false;
    const schedule = buildDriverSchedule(route);
    const restMinutes = Number(formatDecimal(schedule.restDurationMinutes));
    const restHours = Math.floor(restMinutes / 60);
    const remainingRestMinutes = Number(formatDecimal(restMinutes % 60));
    const currentViewMode = routeViewMode[routeKey] || 'TIMELINE';
    const baseEpoch = optimization?.planningEpochIso ? dayjs(optimization.planningEpochIso) : dayjs();
    const epochDayStart = baseEpoch.startOf('day');
    const getCalendarDayIndex = (sec: number) =>
      Math.max(0, baseEpoch.add(sec, 'second').startOf('day').diff(epochDayStart, 'day'));
    const formatEpochDate = (sec: number) => baseEpoch.add(sec, 'second').format('DD/MM');
    const formatEpochDateFull = (sec: number) => baseEpoch.add(sec, 'second').format('DD/MM/YYYY');
    const formatEpochClock = (sec: number) => baseEpoch.add(sec, 'second').format('HH:mm');

    const dayBucketsMap = new Map<number, { dayIdx: number; dateLabel: string; fullDateLabel: string; stopCount: number }>();
    for (const item of schedule.items) {
      const dayIdx = getCalendarDayIndex(item.startTimeSec);
      const existing = dayBucketsMap.get(dayIdx);
      if (existing) {
        if (item.stopIndex !== undefined) existing.stopCount += 1;
      } else {
        dayBucketsMap.set(dayIdx, {
          dayIdx,
          dateLabel: formatEpochDate(item.startTimeSec),
          fullDateLabel: formatEpochDateFull(item.startTimeSec),
          stopCount: item.stopIndex !== undefined ? 1 : 0,
        });
      }
    }
    const dayBuckets = Array.from(dayBucketsMap.values()).sort((a, b) => a.dayIdx - b.dayIdx);
    const isMultiDay = dayBuckets.length > 1;
    const activeDayFilter = timelineDayFilter[routeKey] ?? 'ALL';
    const visibleScheduleItems =
      activeDayFilter === 'ALL'
        ? schedule.items
        : schedule.items.filter((item) => getCalendarDayIndex(item.startTimeSec) === activeDayFilter);

    return (
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={10}>
          <div
            style={{
              background: '#ffffff',
              borderRadius: 10,
              border: isThisRouteActive ? '2px solid #3b82f6' : '1px solid #e2e8f0',
              boxShadow: isThisRouteActive
                ? '0 4px 14px rgba(59, 130, 246, 0.12)'
                : '0 1px 3px rgba(0,0,0,0.03)',
              padding: '14px 16px',
              transition: 'all 0.25s ease',
            }}
          >
            {/* Header: Hover Xe & Tài Xế + Trạng thái bản đồ */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                paddingBottom: 12,
                borderBottom: '1px solid #f1f5f9',
              }}
            >
              <Space size={8} wrap>
                <Tag color="geekblue">Ngày {route.service_day_index + 1} · {formatRouteStart(route)}</Tag>
                {/* Hover vào Xe */}
                <Popover
                  content={renderVehiclePopover(route)}
                  title={null}
                  trigger="hover"
                  placement="bottomLeft"
                >
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '5px 11px',
                      borderRadius: 7,
                      background: '#eff6ff',
                      border: '1px solid #bfdbfe',
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                    }}
                  >
                    <CarOutlined style={{ color: '#2563eb', fontSize: 15 }} />
                    <span
                      style={{
                        fontWeight: 700,
                        color: '#1e40af',
                        fontSize: 13,
                        letterSpacing: '0.2px',
                      }}
                    >
                      {route.plate_number}
                    </span>
                    <InfoCircleOutlined style={{ fontSize: 11, color: '#3b82f6', opacity: 0.7 }} />
                  </div>
                </Popover>

                {/* Hover vào Tài Xế */}
                <Popover
                  content={renderDriverPopover(route)}
                  title={null}
                  trigger="hover"
                  placement="bottomLeft"
                >
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 7,
                      padding: '5px 11px',
                      borderRadius: 7,
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      cursor: 'pointer',
                      transition: 'all 0.2s',
                    }}
                  >
                    <UserOutlined style={{ color: '#4338ca', fontSize: 14 }} />
                    <span style={{ fontWeight: 600, color: '#1e293b', fontSize: 13 }}>
                      {route.driver_name}
                    </span>
                    {route.driver_license_class && (
                      <Tag
                        color={getDriverLicenseMeta(route.driver_license_class).color}
                        style={{
                          margin: 0,
                          fontSize: 10,
                          padding: '0 5px',
                          lineHeight: '16px',
                          borderRadius: 4,
                          fontWeight: 700,
                        }}
                      >
                        {getDriverLicenseMeta(route.driver_license_class).label}
                      </Tag>
                    )}
                    <InfoCircleOutlined style={{ fontSize: 11, color: '#94a3b8', opacity: 0.7 }} />
                  </div>
                </Popover>
              </Space>

              {/* Tag trạng thái đồng bộ với bản đồ/sơ đồ sàn */}
              {isThisRouteActive ? (
                <Tag
                  color="processing"
                  icon={<CheckCircleOutlined />}
                  style={{ margin: 0, borderRadius: 6, fontWeight: 600 }}
                >
                  Đang xem trên bản đồ
                </Tag>
              ) : (
                <Tag
                  style={{
                    margin: 0,
                    borderRadius: 6,
                    cursor: 'pointer',
                    background: '#f8fafc',
                    borderColor: '#cbd5e1',
                    color: '#475569',
                    fontSize: 11,
                  }}
                  onClick={() => {
                    selectMapRoute(routeKey);
                    const targetEl =
                      document.getElementById('floor-visualizer-section') ||
                      document.getElementById('map-card-section');
                    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }}
                >
                  <span style={{ color: '#2563eb' }}>Xem trên bản đồ ↑</span>
                </Tag>
              )}
            </div>

            {/* Chỉ số vận hành nhanh (4 ô) */}
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                gap: 8,
                marginTop: 12,
              }}
            >
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #f1f5f9',
                  borderRadius: 7,
                  padding: '7px 6px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 11, color: '#64748b' }}>Quãng đường</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginTop: 2 }}>
                  {formatDecimal(route.total_distance_km)} km
                </div>
              </div>
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #f1f5f9',
                  borderRadius: 7,
                  padding: '7px 6px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 11, color: '#64748b' }}>Thời gian</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#0f172a', marginTop: 2 }}>
                  {route.total_duration_minutes >= 120
                    ? `${(route.total_duration_minutes / 60).toFixed(1)} giờ`
                    : `${formatDecimal(route.total_duration_minutes)} phút`}
                </div>
                {route.total_duration_minutes >= 120 && (
                  <div style={{ fontSize: 10, color: '#94a3b8' }}>
                    {Math.round(route.total_duration_minutes).toLocaleString('vi-VN')} phút
                  </div>
                )}
              </div>
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #f1f5f9',
                  borderRadius: 7,
                  padding: '7px 6px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 11, color: '#64748b' }}>Luân chuyển</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#0f766e', marginTop: 2 }}>
                  {(route.cost?.cargo_distance_ton_km || 0).toLocaleString('vi-VN')}{' '}
                  <span style={{ fontSize: 10, fontWeight: 500 }}>t-km</span>
                </div>
              </div>
              <div
                style={{
                  background: '#f8fafc',
                  border: '1px solid #f1f5f9',
                  borderRadius: 7,
                  padding: '7px 6px',
                  textAlign: 'center',
                }}
              >
                <div style={{ fontSize: 11, color: '#64748b' }}>Giữ tải</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#0369a1', marginTop: 2 }}>
                  {(route.cost?.cargo_time_ton_hours || 0).toLocaleString('vi-VN')}{' '}
                  <span style={{ fontSize: 10, fontWeight: 500 }}>t-h</span>
                </div>
              </div>
            </div>

            {/* Bảng Chi Tiết Dự Toán Chi Phí Tuyến */}
            <div
              style={{
                marginTop: 12,
                border: '1px solid #e2e8f0',
                borderRadius: 8,
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  background: '#f8fafc',
                  padding: '6px 12px',
                  borderBottom: '1px solid #e2e8f0',
                  fontSize: 11,
                  fontWeight: 600,
                  color: '#475569',
                  textTransform: 'uppercase',
                  letterSpacing: '0.4px',
                }}
              >
                Chi tiết dự toán chi phí tuyến
              </div>
              <div
                style={{
                  padding: '8px 12px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  fontSize: 12,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ color: '#475569' }}>Tổng chi phí nhiên liệu:</span>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>
                      Nền: {currency.format(route.cost?.base_fuel_cost_vnd || 0)} · Tải: {currency.format(route.cost?.load_fuel_surcharge_vnd || 0)}
                    </div>
                  </div>
                  <strong style={{ color: '#1e293b' }}>
                    {currency.format(route.cost?.fuel_cost_vnd || 0)}
                  </strong>
                </div>

                <div style={{ height: 1, background: '#f1f5f9' }} />

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: '#475569' }}>Chi phí vận hành xe & khấu hao:</span>
                  <strong style={{ color: '#1e293b' }}>
                    {currency.format(route.cost?.vehicle_fixed_cost_vnd || 0)}
                  </strong>
                </div>

                <div style={{ height: 1, background: '#f1f5f9' }} />

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ color: '#475569' }}>Lương & thù lao tài xế:</span>
                    <div style={{ fontSize: 11, color: '#94a3b8' }}>
                      Lương phụ (chuyến/km): {currency.format(route.cost?.driver_trip_pay_vnd || 0)} · Lương cứng: {currency.format(route.cost?.driver_fixed_salary_allocation_vnd || 0)}
                    </div>
                  </div>
                  <strong style={{ color: '#1e293b' }}>
                    {currency.format(
                      (route.cost?.driver_trip_pay_vnd || 0) +
                      (route.cost?.driver_fixed_salary_allocation_vnd || 0),
                    )}
                  </strong>
                </div>

                {(route.cost?.overnight_allowance_vnd || 0) > 0 && (
                  <>
                    <div style={{ height: 1, background: '#f1f5f9' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ color: '#475569' }}>Phụ cấp qua đêm tài xế:</span>
                      <strong style={{ color: '#b45309' }}>
                        {currency.format(route.cost?.overnight_allowance_vnd || 0)}
                      </strong>
                    </div>
                  </>
                )}

                {(route.cost?.toll_cost_vnd || 0) > 0 && (
                  <>
                    <div style={{ height: 1, background: '#f1f5f9' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ color: '#475569' }}>Phí cầu đường / trạm BOT:</span>
                      <strong style={{ color: '#1e293b' }}>
                        {currency.format(route.cost?.toll_cost_vnd || 0)}
                      </strong>
                    </div>
                  </>
                )}

                {(route.cost?.transfer_fee_vnd || 0) > 0 && (
                  <>
                    <div style={{ height: 1, background: '#f1f5f9' }} />
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ color: '#475569' }}>Phí bốc xếp trung chuyển kho Hub:</span>
                      <strong style={{ color: '#b45309' }}>
                        {currency.format(route.cost?.transfer_fee_vnd || 0)}
                      </strong>
                    </div>
                  </>
                )}

                <div style={{ height: 1, background: '#f1f5f9' }} />

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: '#475569' }}>Chi phí vốn giữ hàng dự toán:</span>
                  <strong style={{ color: '#1e293b' }}>
                    {currency.format(route.cost?.cargo_holding_cost_vnd || 0)}
                  </strong>
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ color: '#475569' }}>Phạt giao trễ dự kiến:</span>
                  <strong style={{ color: '#dc2626' }}>
                    {currency.format(route.cost?.late_delivery_penalty_vnd || 0)}
                  </strong>
                </div>
              </div>

              {/* Dải banner Tổng dự toán tuyến */}
              <div
                style={{
                  background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)',
                  borderTop: '1px solid #bbf7d0',
                  padding: '9px 12px',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: 11,
                      color: '#15803d',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.4px',
                    }}
                  >
                    Tổng dự toán tuyến xe
                  </div>
                  <div style={{ fontSize: 11, color: '#16a34a' }}>Đã tối ưu đa mục tiêu (Hybrid ALNS)</div>
                </div>
                <div style={{ fontSize: 17, fontWeight: 800, color: '#15803d' }}>
                  {currency.format(route.cost?.total_cost_vnd || 0)}
                </div>
              </div>
            </div>

            {/* KHỐI KẾ HOẠCH CA LÀM VIỆC CỦA TÀI XẾ (BR07) */}
            <div
              style={{
                marginTop: 12,
                padding: '10px 12px',
                backgroundColor: '#f8fafc',
                borderRadius: 8,
                border: '1px solid #e2e8f0',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 8,
                }}
              >
                <Space size={6}>
                  <ClockCircleOutlined style={{ color: '#2563eb' }} />
                  <strong style={{ fontSize: 13, color: '#0f172a' }}>Kế Hoạch Ca Làm Việc</strong>
                </Space>
                <Tag color={schedule.hasUnclassifiedTransit ? 'warning' : 'processing'} style={{ margin: 0, fontWeight: 600 }}>
                  {schedule.hasUnclassifiedTransit ? 'Kết quả cũ: chưa tách chạy/chờ' : 'Theo mốc thời gian optimizer'}
                </Tag>
              </div>
              <Row gutter={[8, 8]} style={{ fontSize: 12 }}>
                <Col span={12}>
                  <span style={{ color: '#64748b' }}>Ca làm việc:</span>
                  <div>
                    <b>
                      {isMultiDay
                        ? `${formatEpochDate(route.start_time_sec)} ${formatEpochClock(route.start_time_sec)} — ${formatEpochDate(route.end_time_sec)} ${formatEpochClock(route.end_time_sec)}`
                        : `${schedule.startTime} — ${schedule.endTime}`}
                    </b>{' '}
                    ({schedule.totalWorkDuration})
                  </div>
                </Col>
                <Col span={12}>
                  <span style={{ color: '#64748b' }}>Thời gian lái xe:</span>
                  <div>
                    <b>{schedule.drivingDuration}</b> ({formatDecimal(route.total_distance_km)} km)
                  </div>
                </Col>
                <Col span={8}>
                  <span style={{ color: '#64748b' }}>Bốc/dỡ tại kho:</span>
                  <div>
                    <b>{schedule.serviceDuration}</b> ({route.stops.length} điểm)
                  </div>
                </Col>
                <Col span={8}>
                  <span style={{ color: '#64748b' }}>Chờ khung giờ:</span>
                  <div>
                    <b>{schedule.waitingDurationMinutes} phút</b>
                  </div>
                </Col>
                <Col span={8}>
                  <span style={{ color: '#64748b' }}>Nghỉ bắt buộc:</span>
                  <div>
                    <b>
                      {restHours > 0
                        ? `${restHours}g${remainingRestMinutes > 0 ? ` ${remainingRestMinutes}p` : ''}`
                        : `${restMinutes} phút`}
                    </b>
                  </div>
                </Col>
              </Row>
            </div>
          </div>
        </Col>

        <Col xs={24} lg={14}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <div>
              <strong style={{ fontSize: 13, color: '#0f172a' }}>
                {currentViewMode === 'TIMELINE' ? 'Lịch Trình Chi Tiết Của Tài Xế (Timeline):' : `Lộ Trình Dừng Đỗ (${route.stops.length} điểm):`}
              </strong>
              <div style={{ fontSize: 11, color: '#64748b' }}>
                Bấm vào bất kỳ mốc nào để đồng bộ ngay lên sơ đồ xếp hàng 3D & bản đồ phía trên
              </div>
            </div>
            <Segmented
              size="small"
              value={currentViewMode}
              onChange={(val) => setRouteViewMode((prev) => ({ ...prev, [routeKey]: val as 'TIMELINE' | 'TABLE' }))}
              options={[
                { value: 'TIMELINE', label: '⏱️ Lịch trình thời gian', icon: <ScheduleOutlined /> },
                { value: 'TABLE', label: '📋 Bảng điểm dừng', icon: <UnorderedListOutlined /> },
              ]}
            />
          </div>

          {currentViewMode === 'TIMELINE' && isMultiDay && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
              <Button
                size="small"
                type={activeDayFilter === 'ALL' ? 'primary' : 'default'}
                onClick={() => setTimelineDayFilter((prev) => ({ ...prev, [routeKey]: 'ALL' }))}
              >
                Tất cả ({dayBuckets.length} ngày)
              </Button>
              {dayBuckets.map((bucket) => (
                <Button
                  key={bucket.dayIdx}
                  size="small"
                  type={activeDayFilter === bucket.dayIdx ? 'primary' : 'default'}
                  onClick={() => setTimelineDayFilter((prev) => ({ ...prev, [routeKey]: bucket.dayIdx }))}
                >
                  Ngày {bucket.dayIdx + 1} · {bucket.dateLabel}
                  {bucket.stopCount > 0 ? ` (${bucket.stopCount})` : ''}
                </Button>
              ))}
            </div>
          )}

          {currentViewMode === 'TIMELINE' ? (
            <div style={{ maxHeight: 560, overflowY: 'auto', paddingTop: 14, paddingBottom: 10, paddingRight: 14, paddingLeft: 4 }}>
              <Timeline
                className="driver-schedule-timeline"
                mode="left"
                items={(() => {
                  const timelineItems: any[] = [];
                  let lastRenderedDayIdx: number | null = null;
                  visibleScheduleItems.forEach((item) => {
                    const itemDayIdx = getCalendarDayIndex(item.startTimeSec);
                    if (isMultiDay && activeDayFilter === 'ALL' && itemDayIdx !== lastRenderedDayIdx) {
                      lastRenderedDayIdx = itemDayIdx;
                      timelineItems.push({
                        key: `day-divider-${routeKey}-${itemDayIdx}`,
                        color: 'blue',
                        dot: <ScheduleOutlined style={{ fontSize: 14, color: '#1d4ed8' }} />,
                        label: (
                          <Tag color="blue" style={{ margin: 0, fontWeight: 700, fontSize: 11 }}>
                            Ngày {itemDayIdx + 1}
                          </Tag>
                        ),
                        children: (
                          <div
                            style={{
                              padding: '5px 10px',
                              borderRadius: 6,
                              background: '#eff6ff',
                              border: '1px solid #bfdbfe',
                              fontSize: 12,
                              fontWeight: 700,
                              color: '#1e40af',
                              marginBottom: 4,
                            }}
                          >
                            Lịch trình Ngày {itemDayIdx + 1} · {formatEpochDateFull(item.startTimeSec)}
                          </div>
                        ),
                      });
                    }
                    const isStopActive = isThisRouteActive && item.stopIndex !== undefined && activeStepIndex === item.stopIndex + 1;
                    const isLongRest = item.type === 'REST' && item.durationMinutes >= 120;
                    const isLongWait = item.type === 'WAIT' && item.durationMinutes >= 120;
                    timelineItems.push({
                      key: item.id,
                      label: (
                        <div style={{ fontSize: 12, fontWeight: 600, color: '#1e40af', textAlign: 'right' }}>
                          {isMultiDay && (
                            <div style={{ fontSize: 10, fontWeight: 600, color: '#64748b' }}>
                              {formatEpochDate(item.startTimeSec)}
                            </div>
                          )}
                          {formatEpochClock(item.startTimeSec)}
                          {item.durationMinutes > 0 && (
                            <div style={{ fontSize: 11, fontWeight: 400, color: '#64748b' }}>
                              {isMultiDay && getCalendarDayIndex(item.endTimeSec) !== itemDayIdx
                                ? `${formatEpochDate(item.endTimeSec)} ${formatEpochClock(item.endTimeSec)}`
                                : formatEpochClock(item.endTimeSec)}
                            </div>
                          )}
                        </div>
                      ),
                      color: item.type === 'WAIT' || item.type === 'REST'
                        ? 'gold'
                        : item.type === 'TRAVEL' || item.type === 'TRANSIT'
                          ? 'blue'
                          : item.type === 'DEPOT_START' || item.type === 'DEPOT_END'
                            ? 'blue'
                            : item.actionType === 'PICKUP'
                              ? 'green'
                              : 'orange',
                      dot: item.type === 'WAIT' || item.type === 'REST' ? (
                        <ClockCircleOutlined style={{ fontSize: 15, color: '#d97706' }} />
                      ) : item.type === 'TRAVEL' ? (
                        <CarOutlined style={{ fontSize: 15, color: '#2563eb' }} />
                      ) : item.type === 'TRANSIT' ? (
                        <ArrowRightOutlined style={{ fontSize: 15, color: '#64748b' }} />
                      ) : item.type === 'DEPOT_START' || item.type === 'DEPOT_END' ? (
                        <BankOutlined style={{ fontSize: 15, color: '#2563eb' }} />
                      ) : item.actionType === 'PICKUP' ? (
                        <InboxOutlined style={{ fontSize: 15, color: '#16a34a' }} />
                      ) : (
                        <ExportOutlined style={{ fontSize: 15, color: '#ea580c' }} />
                      ),
                      children: (
                        <div
                          onClick={() => {
                            if (item.stopIndex !== undefined) {
                              selectMapRoute(routeKey, item.stopIndex + 1);
                              const targetEl = document.getElementById('floor-visualizer-section') || document.getElementById('map-card-section');
                              targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }
                          }}
                          style={{
                            cursor: item.stopIndex !== undefined ? 'pointer' : 'default',
                            padding: '8px 12px',
                            borderRadius: 6,
                            border: isStopActive
                              ? '1.5px solid #2563eb'
                              : isLongRest || isLongWait
                                ? '1px solid #fcd34d'
                                : '1px solid #e2e8f0',
                            backgroundColor: isStopActive
                              ? '#eff6ff'
                              : item.type === 'WAIT' || item.type === 'REST'
                                ? '#fefce8'
                                : item.type === 'TRAVEL' || item.type === 'TRANSIT'
                                  ? '#f8fafc'
                                  : '#ffffff',
                            marginBottom: 6,
                            transition: 'all 0.15s ease',
                            boxShadow: isStopActive ? '0 0 0 2px rgba(37,99,235,0.15)' : undefined,
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                            <Space size={6} wrap>
                              <strong style={{ fontSize: 13, color: '#0f172a' }}>{item.title}</strong>
                              {isLongRest && (
                                <Tag color="gold" style={{ margin: 0, fontSize: 11 }}>
                                  Nghỉ dài / qua đêm
                                </Tag>
                              )}
                              {isLongWait && (
                                <Tag color="orange" style={{ margin: 0, fontSize: 11 }}>
                                  Chờ khung giờ
                                </Tag>
                              )}
                              {item.orderNumber && (
                                <Tag color="geekblue" style={{ margin: 0, fontSize: 11 }}>
                                  {item.orderNumber}
                                </Tag>
                              )}
                              {item.deltaPackages !== undefined && (
                                <Tag color={item.deltaPackages > 0 ? 'success' : 'volcano'} style={{ margin: 0, fontSize: 11 }}>
                                  {item.deltaPackages > 0 ? `+${item.deltaPackages}` : item.deltaPackages} kiện
                                </Tag>
                              )}
                            </Space>
                            <Tag color="default" style={{ margin: 0, fontSize: 11 }}>
                              {item.durationMinutes === 0
                                ? 'Mốc thời gian'
                                : item.durationMinutes >= 120
                                  ? `${item.type === 'TRAVEL' ? 'Di chuyển' : item.type === 'REST' ? 'Nghỉ' : 'Chờ'} ${(item.durationMinutes / 60).toFixed(1)}h`
                                  : item.type === 'TRAVEL'
                                    ? `Di chuyển ${item.durationMinutes}p`
                                    : item.type === 'REST'
                                      ? `Nghỉ ${item.durationMinutes}p`
                                      : item.type === 'WAIT'
                                        ? `Chờ ${item.durationMinutes}p`
                                        : item.type === 'TRANSIT'
                                          ? `Di chuyển/chờ ${item.durationMinutes}p`
                                          : `Thao tác ${item.durationMinutes}p`}
                            </Tag>
                          </div>
                          {item.address && (
                            <div style={{ fontSize: 12, color: '#475569', marginTop: 2 }}>
                              <EnvironmentOutlined /> {item.address}
                            </div>
                          )}
                          <div style={{ fontSize: 11, color: '#64748b', marginTop: 3 }}>
                            {item.notes}
                          </div>
                        </div>
                      ),
                    });
                  });
                  return timelineItems;
                })()}
              />
            </div>
          ) : (
            <Table
              size="small"
              pagination={false}
              rowKey="sequence"
              dataSource={route.stops}
              onRow={(_, index) => ({
                onClick: () => {
                  if (index !== undefined) {
                    selectMapRoute(routeKey, index + 1);
                    const targetEl = document.getElementById('floor-visualizer-section') || document.getElementById('map-card-section');
                    targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                  }
                },
                style: {
                  cursor: 'pointer',
                  backgroundColor:
                    isThisRouteActive && activeStepIndex === (index ?? -1) + 1 ? '#eff6ff' : undefined,
                  fontWeight: isThisRouteActive && activeStepIndex === (index ?? -1) + 1 ? 600 : 'normal',
                },
              })}
              columns={[
                { title: '#', dataIndex: 'sequence', width: 38 },
                {
                  title: 'Khung giờ',
                  key: 'time_window',
                  width: 110,
                  render: (_: any, stop, idx) => {
                    const matchedItem = schedule.items.find((it) => it.stopIndex === idx);
                    return (
                      <div>
                        <strong style={{ fontSize: 12, color: '#1e40af' }}>{matchedItem?.startTimeStr || '08:00'}</strong>
                        <div style={{ fontSize: 11, color: '#64748b' }}>Đến: {matchedItem?.endTimeStr || '08:20'}</div>
                      </div>
                    );
                  },
                },
                {
                  title: 'Thao tác',
                  dataIndex: 'stop_type',
                  width: 96,
                  render: (value: string, stop) =>
                    stop.hub_location_id ? (
                      <Tag color={value === 'PICKUP' ? 'cyan' : 'volcano'} style={{ margin: 0 }}>
                        {value === 'PICKUP' ? 'NHẬN HUB' : 'GIAO HUB'}
                      </Tag>
                    ) : (
                      <Tag color={value === 'PICKUP' ? 'green' : 'orange'} style={{ margin: 0 }}>
                        {value === 'PICKUP' ? 'NHẬN' : 'GIAO'}
                      </Tag>
                    ),
                },
                {
                  title: 'Đơn hàng',
                  dataIndex: 'order_id',
                  width: 115,
                  render: (val: string, _stop, idx) => {
                    const matchedItem = schedule.items.find((it) => it.stopIndex === idx);
                    const isHubTransfer = Boolean(val && transferredOrderIds.has(val));
                    const splitAcross = val ? splitOrderRouteCounts.get(val) : undefined;
                    return (
                      <Space size={4} wrap>
                        <Tag color="geekblue" style={{ margin: 0, fontSize: 11 }}>
                          {matchedItem?.orderNumber || (val ? val.slice(-6).toUpperCase() : `Đơn #${idx + 1}`)}
                        </Tag>
                        {isHubTransfer ? (
                          <Tag color="orange" style={{ margin: 0, fontSize: 10 }}>
                            Trung chuyển Hub
                          </Tag>
                        ) : splitAcross ? (
                          <Tag color="purple" style={{ margin: 0, fontSize: 10 }}>
                            Chia {splitAcross} xe
                          </Tag>
                        ) : null}
                      </Space>
                    );
                  },
                },
                {
                  title: 'Biến động',
                  key: 'delta',
                  width: 85,
                  render: (_: any, stop) => (
                    <Tag color={stop.stop_type === 'PICKUP' ? 'success' : 'volcano'} style={{ margin: 0 }}>
                      {stop.stop_type === 'PICKUP'
                        ? `+${stop.items_loaded?.length || 0}`
                        : `-${stop.items_unloaded?.length || 0}`}{' '}
                      kiện
                    </Tag>
                  ),
                },
                {
                  title: 'Địa điểm',
                  dataIndex: 'location_name',
                  ellipsis: true,
                },
                {
                  title: 'Tải sau điểm',
                  dataIndex: 'current_weight_kg',
                  width: 95,
                  render: (value: number) => `${value.toFixed(0)} kg`,
                },
              ]}
            />
          )}
        </Col>
      </Row>
    );
  };

  const demoPreviewResources = useMemo(() => {
    if (pageMode !== 'DEMO') return null;
    const rawDataset = isCustomDemoUpload
      ? customDemoJson
      : (demoScenarios.find((d) => d.summary.id === selectedDemoCaseId)?.request as any);
    return mapDemoDatasetToPreDispatchResources(rawDataset);
  }, [pageMode, isCustomDemoUpload, customDemoJson, selectedDemoCaseId]);

  const renderPreDispatchResourcePreview = () => {
    const isDemoPreview = pageMode === 'DEMO';
    const previewOrders = isDemoPreview ? (demoPreviewResources?.orders ?? []) : availableOrders;
    const previewVehicles = isDemoPreview ? (demoPreviewResources?.vehicles ?? []) : availableVehicles;
    const previewDrivers = isDemoPreview ? (demoPreviewResources?.drivers ?? []) : availableDrivers;
    const previewPackageCount = isDemoPreview ? (demoPreviewResources?.packageCount ?? 0) : counts.packages;
    const previewOrderCount = isDemoPreview ? previewOrders.length : (counts.orders || previewOrders.length);

    if (
      isDemoPreview &&
      previewOrders.length === 0 &&
      previewVehicles.length === 0 &&
      previewDrivers.length === 0
    ) {
      return null;
    }

    const totalOrderWeight = isDemoPreview
      ? previewOrders.reduce((sum, o) => sum + (Number(o.totalWeightKg) || 0), 0)
      : (orderCargoTotals?.weightKg ?? previewOrders.reduce((sum, o) => sum + (Number(o.totalWeightKg) || 0), 0));
    const totalOrderVolume = isDemoPreview
      ? previewOrders.reduce((sum, o) => sum + (Number(o.totalVolumeM3) || 0), 0)
      : (orderCargoTotals?.volumeM3 ?? previewOrders.reduce((sum, o) => sum + (Number(o.totalVolumeM3) || 0), 0));
    const totalVehicleCapacityKg = previewVehicles.reduce((sum, v) => sum + (Number(v.payloadCapacityKg) || 0), 0);
    const totalVehicleCapacityM3 = previewVehicles.reduce((sum, v) => sum + (Number(v.volumeCapacityM3) || 0), 0);

    const weightRatio = totalVehicleCapacityKg > 0 ? (totalOrderWeight / totalVehicleCapacityKg) * 100 : 0;
    const volumeRatio = totalVehicleCapacityM3 > 0 ? (totalOrderVolume / totalVehicleCapacityM3) * 100 : 0;
    const isWeightSafe = totalOrderWeight <= totalVehicleCapacityKg;
    const isVolumeSafe = totalOrderVolume <= totalVehicleCapacityM3;

    return (
      <Card
        className="card-elevation"
        style={{
          borderRadius: 12,
          border: '1px solid #e2e8f0',
          boxShadow: '0 4px 20px -2px rgba(0, 0, 0, 0.05)',
        }}
        styles={{ body: { padding: '24px' } }}
      >
        {/* Banner tóm tắt cân đối cung - cầu trước điều phối */}
        <div
          style={{
            background: 'linear-gradient(135deg, #f0f9ff 0%, #e0f2fe 100%)',
            border: '1px solid #bae6fd',
            borderRadius: 10,
            padding: '16px 20px',
            marginBottom: 20,
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 16,
          }}
        >
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
              <ApartmentOutlined style={{ fontSize: 18, color: '#0284c7' }} />
              <Text strong style={{ fontSize: 16, color: '#0369a1' }}>
                Tổng Hợp Nguồn Lực Chuẩn Bị Tối Ưu
              </Text>
              {isDemoPreview ? (
                <Tag color="purple">DEMO</Tag>
              ) : (
                selectedBranch && <Tag color="blue">{selectedBranch.code}</Tag>
              )}
              <Tag color={isWeightSafe && isVolumeSafe ? 'success' : 'warning'} icon={isWeightSafe && isVolumeSafe ? <CheckCircleOutlined /> : <InfoCircleOutlined />} style={{ marginLeft: 4 }}>
                {isWeightSafe && isVolumeSafe ? 'CÂN ĐỐI TẢI TRỌNG AN TOÀN' : 'CÓ NGUY CƠ VƯỢT TẢI'}
              </Tag>
            </div>
            <div style={{ fontSize: 13, color: '#475569' }}>
              Kiểm tra danh sách đơn hàng (kèm kiện con), thông số xe tải và danh sách tài xế trực ca dưới đây trước khi kích hoạt thuật toán tối ưu Hybrid ALNS.
            </div>
          </div>

          <Space size="middle" wrap>
            <div
              style={{
                background: '#ffffff',
                padding: '8px 16px',
                borderRadius: 10,
                border: '1px solid #bae6fd',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                boxShadow: '0 2px 8px rgba(3, 105, 161, 0.06)',
              }}
            >
              <div
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 8,
                  background: isWeightSafe ? '#dcfce7' : '#fee2e2',
                  color: isWeightSafe ? '#15803d' : '#b91c1c',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 16,
                  fontWeight: 700,
                }}
              >
                ⚖️
              </div>
              <div>
                <div style={{ fontSize: 11, color: '#64748b', fontWeight: 500 }}>Tải trọng / Sức chở</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: isWeightSafe ? '#166534' : '#b91c1c' }}>
                  {totalOrderWeight.toLocaleString()} / {totalVehicleCapacityKg.toLocaleString()} kg
                  <span style={{ fontSize: 11, fontWeight: 400, marginLeft: 4 }}>({weightRatio.toFixed(0)}%)</span>
                </div>
              </div>
            </div>

            <div
              style={{
                background: '#ffffff',
                padding: '8px 16px',
                borderRadius: 10,
                border: '1px solid #bae6fd',
                display: 'flex',
                alignItems: 'center',
                gap: 12,
                boxShadow: '0 2px 8px rgba(3, 105, 161, 0.06)',
              }}
            >
              <div
                style={{
                  width: 36,
                  height: 36,
                  borderRadius: 8,
                  background: isVolumeSafe ? '#dcfce7' : '#fee2e2',
                  color: isVolumeSafe ? '#15803d' : '#b91c1c',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontSize: 16,
                  fontWeight: 700,
                }}
              >
                📦
              </div>
              <div>
                <div style={{ fontSize: 11, color: '#64748b', fontWeight: 500 }}>Thể tích / Dung tích</div>
                <div style={{ fontSize: 13, fontWeight: 700, color: isVolumeSafe ? '#166534' : '#b91c1c' }}>
                  {totalOrderVolume.toFixed(1)} / {totalVehicleCapacityM3.toFixed(1)} m³
                  <span style={{ fontSize: 11, fontWeight: 400, marginLeft: 4 }}>({volumeRatio.toFixed(0)}%)</span>
                </div>
              </div>
            </div>
          </Space>
        </div>

        {/* Tabs hiển thị 3 nguồn lực: Đơn hàng + Kiện con, Đội xe, Tài xế */}
        <Tabs
          defaultActiveKey="orders"
          type="card"
          items={[
            {
              key: 'orders',
              label: (
                <span style={{ fontWeight: 600 }}>
                  <InboxOutlined /> Đơn hàng sẵn sàng ({previewOrderCount})
                </span>
              ),
              children: (
                <div>
                  <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <Text type="secondary" style={{ fontSize: 13 }}>
                      Bấm vào biểu tượng <Text strong style={{ color: '#2563eb' }}>[+]</Text> đầu mỗi dòng để xem chi tiết kích thước từng kiện hàng vật lý.
                    </Text>
                    <Tag color="blue">Tổng cộng: {previewPackageCount} kiện hàng</Tag>
                  </div>
                  <Table<HubReadyOrder>
                    dataSource={previewOrders}
                    rowKey="id"
                    pagination={{ pageSize: 5, showSizeChanger: true, pageSizeOptions: ['5', '10', '20'] }}
                    size="middle"
                    expandable={{
                      expandedRowRender: (record) => <HubReadyPackageTable packages={record.packages} />,
                    }}
                    columns={[
                      {
                        title: 'Mã đơn hàng',
                        dataIndex: 'orderNumber',
                        key: 'orderNumber',
                        width: 140,
                        render: (val) => (
                          <Tag color="geekblue" style={{ fontWeight: 700, fontSize: 12, padding: '2px 8px' }}>
                            {val}
                          </Tag>
                        ),
                      },
                      {
                        title: 'Điểm lấy hàng (Pickup)',
                        key: 'pickup',
                        width: 220,
                        render: (_, r) => {
                          const p = r.stops?.find((s) => s.type === 'PICKUP');
                          return (
                            <div style={{ maxWidth: 195 }}>
                              <div style={{ fontSize: 12, fontWeight: 500, color: '#166534' }}>
                                <EnvironmentOutlined /> {p && 'warehouseCode' in p ? readyWarehouseLabel(p) : 'Kho nguồn'}
                              </div>
                              <ExpandableText
                                text={p?.address || 'Tại chi nhánh / kho'}
                                maxChars={24}
                                maxWidth={190}
                                style={{ fontSize: 11, color: '#64748b', lineHeight: 1.3 }}
                              />
                            </div>
                          );
                        },
                      },
                      {
                        title: 'Điểm giao hàng (Delivery)',
                        key: 'delivery',
                        width: 220,
                        render: (_, r) => {
                          const d = r.stops?.find((s) => s.type === 'DELIVERY');
                          return (
                            <div style={{ maxWidth: 210 }}>
                              <div style={{ fontSize: 12, fontWeight: 500, color: '#c2410c' }}>
                                🏁 {d && 'warehouseCode' in d ? readyWarehouseLabel(d) : 'Kho đích'}
                              </div>
                              <ExpandableText
                                text={d?.address || 'Chưa cập nhật'}
                                maxChars={26}
                                maxWidth={205}
                                style={{ fontSize: 11, color: '#64748b', lineHeight: 1.3 }}
                              />
                            </div>
                          );
                        },
                      },
                      {
                        title: 'Kiện vật lý',
                        dataIndex: 'totalPackages',
                        key: 'packages',
                        width: 100,
                        align: 'center',
                        render: (val) => <Tag color="purple">{val} kiện</Tag>,
                      },
                      {
                        title: 'Tổng khối lượng',
                        dataIndex: 'totalWeightKg',
                        key: 'weight',
                        width: 125,
                        render: (val) => (
                          <strong style={{ color: '#0f766e', fontSize: 13 }}>{val?.toLocaleString()} kg</strong>
                        ),
                      },
                      {
                        title: 'Tổng thể tích',
                        dataIndex: 'totalVolumeM3',
                        key: 'volume',
                        width: 110,
                        render: (val) => `${val?.toFixed(2)} m³`,
                      },
                      {
                        title: 'Thao tác',
                        key: 'actions',
                        width: 110,
                        align: 'center',
                        render: (_, record) => !('items' in record) && (
                          <Button
                            type="link"
                            size="small"
                            icon={<EyeOutlined />}
                            onClick={() => setSelectedOrderForDrawer(record)}
                          >
                            Lộ trình
                          </Button>
                        ),
                      },
                    ]}
                  />
                </div>
              ),
            },
            {
              key: 'vehicles',
              label: (
                <span style={{ fontWeight: 600 }}>
                  <CarOutlined /> Đội xe đủ điều kiện ({previewVehicles.length})
                </span>
              ),
              children: (
                <Table<Omit<Vehicle, 'updatedAt'>>
                  dataSource={previewVehicles}
                  rowKey="id"
                  pagination={false}
                  size="middle"
                  columns={[
                    {
                      title: 'Biển số xe',
                      dataIndex: 'plateNumber',
                      key: 'plateNumber',
                      width: 140,
                      render: (val) => (
                        <Tag color="blue" style={{ fontWeight: 700, fontSize: 13, padding: '3px 10px' }}>
                          {val}
                        </Tag>
                      ),
                    },
                    {
                      title: 'Dòng xe / Phân loại',
                      dataIndex: 'model',
                      key: 'model',
                      render: (val, r) => (
                        <div>
                          <div style={{ fontWeight: 600, color: '#1e293b' }}>{val}</div>
                          <Tag color="cyan" style={{ fontSize: 11, marginTop: 2 }}>{r.vehicleType}</Tag>
                        </div>
                      ),
                    },
                    {
                      title: 'Tải trọng & Yêu cầu GPLX',
                      dataIndex: 'payloadCapacityKg',
                      key: 'payload',
                      width: 175,
                      render: (val, r) => {
                        const vType = (r.vehicleType || r.model || '').toLowerCase();
                        const isTractor = ['container', 'đầu kéo', 'sơ mi', 'rơ moóc'].some((kw) => vType.includes(kw));
                        const reqLabel = isTractor
                          ? 'Yêu cầu CE'
                          : r.payloadCapacityKg <= 3500
                            ? 'Yêu cầu B+'
                            : r.payloadCapacityKg <= 7500
                              ? 'Yêu cầu C1+'
                              : 'Yêu cầu C+';
                        const reqColor = isTractor
                          ? 'magenta'
                          : r.payloadCapacityKg <= 3500
                            ? 'green'
                            : r.payloadCapacityKg <= 7500
                              ? 'gold'
                              : 'orange';
                        return (
                          <div>
                            <strong style={{ color: '#166534', fontSize: 13 }}>{val?.toLocaleString()} kg</strong>
                            <div style={{ marginTop: 3 }}>
                              <Tag color={reqColor} style={{ fontSize: 11, margin: 0 }}>
                                {reqLabel}
                              </Tag>
                            </div>
                          </div>
                        );
                      },
                    },
                    {
                      title: 'Kích thước lòng thùng (Dài × Rộng × Cao)',
                      key: 'dimensions',
                      render: (_, r) => (
                        <span style={{ fontFamily: 'monospace', fontSize: 12 }}>
                          {r.lengthCm} × {r.widthCm} × {r.heightCm} cm
                        </span>
                      ),
                    },
                    {
                      title: 'Thể tích thùng',
                      dataIndex: 'volumeCapacityM3',
                      key: 'volume',
                      width: 120,
                      render: (val) => `${val?.toFixed(1)} m³`,
                    },
                    {
                      title: 'Định mức tiêu hao',
                      dataIndex: 'fuelConsumptionLitersPer100Km',
                      key: 'fuel',
                      width: 150,
                      render: (val) => `${val || '12'} L / 100km`,
                    },
                    {
                      title: 'Phí cố định/chuyến',
                      dataIndex: 'fixedOperatingCostPerTrip',
                      key: 'fixedCost',
                      width: 150,
                      render: (val) => currency.format(Number(val) || 0),
                    },
                    {
                      title: 'Trạng thái',
                      dataIndex: 'status',
                      key: 'status',
                      width: 130,
                      render: () => <Tag color="success">SẴN SÀNG</Tag>,
                    },
                    {
                      title: 'Thao tác',
                      key: 'actions',
                      width: 100,
                      align: 'center',
                      render: (_, record) => can('vehicles.manage') && (
                        <Button
                          type="primary"
                          ghost
                          size="small"
                          disabled={isDemoPreview || !can('vehicles.manage')} icon={<EditOutlined />}
                          onClick={() => {
                            const vehicle = availableVehicles.find(item => item.id === record.id);
                            if (!vehicle) return;
                            setSelectedVehicleForEdit(vehicle);
                            setIsEditVehicleModalOpen(true);
                          }}
                        >
                          Sửa
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
            {
              key: 'drivers',
              label: (
                <span style={{ fontWeight: 600 }}>
                  <UserOutlined /> Đội ngũ tài xế ({previewDrivers.length})
                </span>
              ),
              children: (
                <Table<Omit<Driver, 'updatedAt'>>
                  dataSource={previewDrivers}
                  rowKey="id"
                  pagination={false}
                  size="middle"
                  columns={[
                    {
                      title: 'Họ và tên',
                      dataIndex: 'fullName',
                      key: 'fullName',
                      render: (val) => (
                        <Space>
                          <div
                            style={{
                              width: 32,
                              height: 32,
                              borderRadius: '50%',
                              background: '#e0e7ff',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              color: '#4338ca',
                              fontWeight: 700,
                              fontSize: 13,
                            }}
                          >
                            {val?.charAt(0) || 'T'}
                          </div>
                          <div>
                            <div style={{ fontWeight: 600, color: '#1e293b' }}>{val}</div>
                          </div>
                        </Space>
                      ),
                    },
                    {
                      title: 'Số điện thoại',
                      dataIndex: 'phone',
                      key: 'phone',
                      render: (val) => <span style={{ color: '#2563eb', fontWeight: 500 }}>{val}</span>,
                    },
                    {
                      title: 'Hạng GPLX',
                      dataIndex: 'licenseClass',
                      key: 'licenseClass',
                      width: 160,
                      render: (val) => {
                        const licMeta = getDriverLicenseMeta(val);
                        return (
                          <div>
                            <Tag color={licMeta.color} style={{ fontWeight: 700, margin: 0 }}>{licMeta.label}</Tag>
                            <div style={{ fontSize: 11, color: '#64748b', marginTop: 2 }}>{licMeta.scopeText}</div>
                          </div>
                        );
                      },
                    },
                    {
                      title: 'Số GPLX',
                      dataIndex: 'licenseNumber',
                      key: 'licenseNumber',
                    },
                    {
                      title: 'Lương cơ bản / chuyến',
                      dataIndex: 'tripBasePay',
                      key: 'tripBasePay',
                      render: (val) => currency.format(Number(val) || 0),
                    },
                    {
                      title: 'Phụ trội / km',
                      dataIndex: 'perKmPay',
                      key: 'perKmPay',
                      render: (val) => `${currency.format(Number(val) || 0)}/km`,
                    },
                    {
                      title: 'Trạng thái',
                      dataIndex: 'status',
                      key: 'status',
                      width: 130,
                      render: () => <Tag color="success">SẴN SÀNG</Tag>,
                    },
                    {
                      title: 'Thao tác',
                      key: 'actions',
                      width: 100,
                      align: 'center',
                      render: (_, record) => can('drivers.manage') && (
                        <Button
                          type="primary"
                          ghost
                          size="small"
                          disabled={isDemoPreview || !can('drivers.manage')} icon={<EditOutlined />}
                          onClick={() => {
                            const driver = availableDrivers.find(item => item.id === record.id);
                            if (!driver) return;
                            setSelectedDriverForEdit(driver);
                            setIsEditDriverModalOpen(true);
                          }}
                        >
                          Sửa
                        </Button>
                      ),
                    },
                  ]}
                />
              ),
            },
          ]}
        />
      </Card>
    );
  };

  const hasCandidateComparison = Boolean(optimization && (optimization.candidates.length > 0 || directCandidate));
  const isTransferDemoResult = optimization?.id.startsWith('demo-transfer_workshop_60-');
  const transferSchedule = pageMode === 'DEMO' && !showingDirect && selectedCandidateNumber === 1
    ? optimization?.transferComparison?.schedule
    : undefined;
  const scheduleControls = result && !starting && !loadingCandidate && (
    <DispatchScheduleControls
      key={`${optimization?.id}:${selectedCandidateNumber}`}
      result={result}
      orders={pageMode === 'BRANCH' ? availableOrders : []}
      planningEpochIso={isTransferDemoResult ? null : optimization?.planningEpochIso}
      deliveryGraceDays={
        pageMode === 'BRANCH'
          ? (effectiveSettings?.costPenalty.deliveryGraceDays ?? selectedBranch?.deliveryGraceDays ?? null)
          : null
      }
      transferSchedule={transferSchedule}
      planLabel={showingDirect ? 'Chuyến đơn lẻ' : `Phương án #${displayedCandidateNumber}`}
    />
  );

  const branchScopeOptions = useMemo(() => {
    const base = [
      ...(canOptimizeCompany ? [{ value: 'ALL', label: '🌐 Toàn công ty' }] : []),
      ...branches.map((branch) => ({
        value: branch.id,
        label: `${branch.code} · ${branch.name}`,
      })),
    ];
    if (
      selectedBranchId &&
      selectedBranchId !== 'ALL' &&
      !branches.some((branch) => branch.id === selectedBranchId)
    ) {
      base.push({ value: selectedBranchId, label: '🏢 Chi nhánh hiện tại' });
    }
    return base;
  }, [branches, canOptimizeCompany, selectedBranchId]);

  const scopeSelectOptions = useMemo(() => {
    const demoGroupOptions = [
      { value: DATABASE_DEMO_SCOPE, label: 'Bộ demo 500 đơn từ database' },
      { value: ROLLING_500_20_30_DEMO_SCOPE, label: 'Bộ demo cuốn chiếu 500 đơn · 20 kho (30 xe/tài xế)' },
      ...demoCases.map((c) => ({
        value: `${DEMO_CASE_PREFIX}${c.id}`,
        label: `🧪 Demo: ${c.name} (${c.orders_count} đơn · ${c.vehicles_count} xe)`,
      })),
      {
        value: DEMO_CUSTOM_JSON_SCOPE,
        label: '📂 Demo: Tải lên tệp JSON riêng',
      },
    ];

    return [
      ...(branchScopeOptions.length > 0
        ? [
            {
              label: <span style={{ fontWeight: 700, color: '#0f5593' }}>🏢 Vận hành thực tế</span>,
              options: branchScopeOptions,
            },
          ]
        : []),
      {
        label: <span style={{ fontWeight: 700, color: '#7c3aed' }}>🧪 Kịch bản Demo & Mô phỏng</span>,
        options: demoGroupOptions,
      },
    ];
  }, [branchScopeOptions]);

  const scopeSelect = (
    <div className="dispatch-filter-field">
      <Text type="secondary" className="dispatch-field-label">
        Phạm vi tối ưu
      </Text>
      <Select
        aria-label="Chọn chi nhánh điều phối tự động"
        className="dispatch-scope-select"
        value={selectedScopeValue}
        loading={loadingBranches}
        disabled={starting || applying}
        placeholder="Chọn phạm vi tối ưu hoặc kịch bản Demo"
        showSearch
        optionFilterProp="label"
        popupMatchSelectWidth={false}
        onChange={changeScopeSelection}
        options={scopeSelectOptions}
      />
    </div>
  );

  if (showScheduleDemo && user) {
    return (
      <main
        id="main-content"
        ref={scheduleDemoMainRef}
        tabIndex={-1}
        className="dispatch-page"
        aria-label="Tối ưu theo đợt · Demo lịch tài xế"
      >
        <div className="dispatch-page-header">
          <Space wrap>
            <Button icon={<ArrowLeftOutlined />} onClick={() => changeScheduleDemo(false)}>
              Quay lại điều phối
            </Button>
            <Text type="secondary">Điều phối tự động / Tối ưu theo đợt</Text>
          </Space>
        </div>
        <Alert
          showIcon
          type="info"
          message="Demo dùng dữ liệu mẫu. Áp dụng trong demo chỉ cập nhật lịch mô phỏng."
          style={{ marginBottom: 16 }}
        />
        <Suspense fallback={<Spin aria-label="Đang tải demo lịch tài xế" />}>
          <DriverScheduleDemoPage embedded source="file" userId={user.id} />
        </Suspense>
      </main>
    );
  }

  if ((demoScope === DATABASE_DEMO_SCOPE || demoScope === ROLLING_500_20_30_DEMO_SCOPE) && user) {
    const isRollingDataset = demoScope === ROLLING_500_20_30_DEMO_SCOPE;
    return (
      <main className="dispatch-page" aria-label="Điều phối tự động">
        <div className="dispatch-page-header">
          <div className="dispatch-header-filters">{scopeSelect}</div>
        </div>
        <Suspense fallback={<Spin aria-label="Đang tải demo lịch tài xế" />}>
          <DriverScheduleDemoPage
            key={isRollingDataset ? 'rolling_500_20_30' : 'database'}
            embedded
            source={isRollingDataset ? 'file' : 'database'}
            initialDatasetId={isRollingDataset ? 'rolling_500_20_30' : undefined}
            userId={user.id}
          />
        </Suspense>
      </main>
    );
  }

  return (
    <main className="dispatch-page" aria-labelledby="automatic-dispatch-title">
      <div className="dispatch-page-header dispatch-toolbar-card">
        <div className="dispatch-toolbar-top">
          <div className="dispatch-header-filters">
            {scopeSelect}
            {pageMode === 'BRANCH' && (
              <div className="dispatch-filter-field">
                <Text type="secondary" className="dispatch-field-label">
                  Ngày, giờ khởi hành yêu cầu
                </Text>
                <DatePicker
                  aria-label="Ngày, giờ khởi hành yêu cầu"
                  className="dispatch-start-picker"
                  showTime={{ format: 'HH:mm', minuteStep: 5 }}
                  format="DD/MM/YYYY HH:mm"
                  allowClear={false}
                  value={requestedStartTime}
                  presets={[
                    { label: 'Bây giờ', value: () => planningClock(dayjs(), planningTimezone) },
                    {
                      label: '08:00 hôm nay',
                      value: () => planningClock(dayjs(), planningTimezone).startOf('day').hour(8),
                    },
                    {
                      label: '08:00 ngày mai',
                      value: () => planningClock(dayjs(), planningTimezone).add(1, 'day').startOf('day').hour(8),
                    },
                  ]}
                  onChange={(value) => {
                    if (!value) return;
                    editedStartTime.current = { branchId: selectedBranchId ?? null, value };
                    setCustomStartTime(value);
                  }}
                  disabled={loadingBranches || starting || applying}
                />
              </div>
            )}
          </div>
          <div className="dispatch-header-actions">
          {pageMode === 'DEMO' ? (
            <>
              {Boolean(result) && (
                <Button danger icon={<DeleteOutlined />} onClick={clearDemoOptimization} disabled={runningDemo}>
                  Xóa kết quả Demo
                </Button>
              )}
              <Button
                type="primary"
                icon={<ThunderboltOutlined aria-hidden="true" style={{ fontSize: 16, color: '#fbbf24' }} />}
                loading={runningDemo}
                onClick={() => void startDemoOptimization()}
                style={{
                  background: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)',
                  boxShadow: '0 4px 14px rgba(109, 40, 217, 0.25)',
                  border: 'none',
                  fontWeight: 700,
                  padding: '0 20px',
                  borderRadius: 8,
                }}
              >
                Chạy tối ưu Demo
              </Button>
            </>
          ) : (
            <>
              <Button
                loading={submittingOptimization === 'BATCH'}
                disabled={optimizationDisabled}
                onClick={() => void startOptimization('BATCH')}
              >
                Tối ưu theo đợt
              </Button>
              <Button
                type="primary"
                icon={<ThunderboltOutlined aria-hidden="true" style={{ fontSize: 16, color: '#fbbf24' }} />}
                loading={submittingOptimization === 'ALL'}
                disabled={optimizationDisabled}
                onClick={() => void startOptimization('ALL')}
                style={{
                  background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
                  boxShadow: '0 4px 14px rgba(37, 99, 235, 0.28)',
                  border: 'none',
                  fontWeight: 600,
                  padding: '0 18px',
                  borderRadius: 8,
                }}
              >
                {canceling
                  ? 'Đang hủy lượt tối ưu…'
                  : (optimization?.status === 'STOP_REQUESTED' || requestingStop)
                    ? 'Đang lấy phương án tốt nhất…'
                    : 'Tối ưu tất cả'}
              </Button>
              <Button
                icon={<CheckCircleOutlined />}
                loading={applying}
                disabled={
                  showingDirect ||
                  !isOptimizationValid ||
                  !optimization ||
                  !result ||
                  (result.routes.length === 0 && !result.active_trip_suffixes?.plans.length) ||
                  optimization.status !== 'SUCCEEDED' ||
                  loadingCandidate ||
                  isApplied ||
                  starting
                }
                onClick={() => void applyOptimization()}
              >
                {showingDirect
                  ? 'Chuyến đơn lẻ · Chỉ xem'
                  : isApplied
                    ? (result?.active_trip_suffixes?.plans.length && !result.routes.length
                      ? 'Đã duyệt phương án sau điểm hiện tại'
                      : appliedCandidateNumber ? `Đã áp dụng phương án #${appliedCandidateNumber}` : 'Đã áp dụng lượt tối ưu')
                    : result?.remaining_replan
                      ? `Thay lịch chưa phát hành · #${selectedCandidateNumber}`
                      : `Áp dụng phương án #${selectedCandidateNumber}`}
              </Button>
              <Modal title="Lý do chọn phương án có chi phí cao hơn" open={!!costReasonPrompt}
                okText="Áp dụng phương án" cancelText="Quay lại" confirmLoading={applying}
                okButtonProps={{ disabled: loadingCandidate || !costReason.trim() || costReasonPrompt?.jobId !== optimization?.id ||
                  costReasonPrompt?.candidateNumber !== selectedCandidateNumber }}
                onCancel={() => { if (!applying) setCostReasonPrompt(null); }}
                onOk={() => void applyOptimization(costReason.trim())}>
                {costReasonPrompt && <Typography.Paragraph>
                  Chênh {currency.format(costReasonPrompt.amount)} so với phương án đủ đơn có chi phí chạy chuyến thấp nhất trong cùng lượt tối ưu.
                </Typography.Paragraph>}
                <Input.TextArea aria-label="Lý do chọn phương án" value={costReason} maxLength={500}
                  onChange={event => setCostReason(event.target.value)} />
              </Modal>
              {isApplied && (
                <>
                  {Boolean(result?.routes.length) && <Button
                    type="primary"
                    icon={<ArrowRightOutlined />}
                    style={{ background: '#059669', borderColor: '#059669' }}
                    onClick={() => {
                      if (onNavigate) onNavigate('dispatch-manual');
                      else window.location.hash = 'dispatch-manual';
                    }}
                  >
                    Mở Bàn điều phối để Phát hành
                  </Button>}
                  <Button
                    icon={<ReloadOutlined />}
                    onClick={clearOptimization}
                    disabled={applying}
                    style={{
                      borderColor: '#10b981',
                      color: '#059669',
                      fontWeight: 600,
                    }}
                  >
                    Bắt đầu đợt điều phối mới
                  </Button>
                </>
              )}
              {!isApplied && isOptimizationValid && optimization && (
                ['FAILED', 'TIMEOUT', 'CANCELLED', 'INFEASIBLE'].includes(optimization.status) ? (
                  <Button
                    danger
                    icon={<DeleteOutlined />}
                    onClick={clearOptimization}
                    disabled={applying}
                  >
                    Xóa phương án lỗi
                  </Button>
                ) : (
                  <Popconfirm
                    title="Xóa phương án đề xuất này?"
                    description={starting ? 'Lượt đang chạy sẽ được hủy trước khi đóng phương án.' : 'Phương án sẽ được đóng trên màn hình để bạn có thể tối ưu lại.'}
                    onConfirm={clearOptimization}
                    okText="Xóa phương án"
                    cancelText="Hủy"
                    disabled={applying || requestingCancellation}
                  >
                    <Button
                      danger
                      icon={<DeleteOutlined />}
                      disabled={applying || requestingCancellation}
                    >
                      Xóa phương án
                    </Button>
                  </Popconfirm>
                )
              )}
            </>
          )}
          </div>
        </div>
        {pageMode === 'BRANCH' && (
          <div className="dispatch-filter-meta">
            <Text type="secondary" className="dispatch-meta-note">
              Múi giờ lập kế hoạch · {planningTimezone}. Hệ thống sẽ đối chiếu với ca làm việc.
            </Text>
            {optimization?.earliestDepartureAt && (
              <Text strong className="dispatch-meta-note">
                Mốc sớm nhất của phương án đang xem · {new Date(optimization.earliestDepartureAt).toLocaleString('vi-VN', {
                  timeZone: planningTimezone, dateStyle: 'short', timeStyle: 'short',
                })}
              </Text>
            )}
          </div>
        )}
      </div>

      {pageMode === 'DEMO' && (
        <DemoScenarioControlCard
          embeddedInHeader
          cases={demoCases}
          loadingCases={false}
          selectedCaseId={selectedDemoCaseId}
          onSelectCaseId={(caseId) => changeScopeSelection(`${DEMO_CASE_PREFIX}${caseId}`)}
          running={runningDemo}
          onRunDemo={startDemoOptimization}
          onClearDemo={clearDemoOptimization}
          transferComparison={!isCustomDemoUpload && optimization?.id.startsWith(`demo-${selectedDemoCaseId}-`)
            ? optimization.transferComparison : undefined}
          hasResult={Boolean(result)}
          isCustomUpload={isCustomDemoUpload}
          onToggleCustomUpload={(isCustom) =>
            changeScopeSelection(isCustom ? DEMO_CUSTOM_JSON_SCOPE : `${DEMO_CASE_PREFIX}${selectedDemoCaseId}`)
          }
          customFileName={customDemoFileName}
          onCustomJsonLoaded={(json, fileName) => {
            setCustomDemoJson(json);
            setCustomDemoFileName(fileName);
            message.success(`Đã nạp file: ${fileName}`);
          }}
        />
      )}

      {effectiveSettings && (
        <Card size="small" style={{ marginBottom: 16, background: '#f8fafc', borderRadius: 10 }}>
          <div className="dispatch-effective-policy-row">
            <Space wrap size={[6, 6]} className="dispatch-effective-policy-tags">
              <Text strong style={{ fontSize: 13 }}>
                Cấu hình hiệu lực:
              </Text>
              <Tooltip
                title={
                  effectiveSettings.stacking.enabled
                    ? `Xếp chồng: Bật · ${STACKING_OWNER_MODE_LABELS[effectiveSettings.stacking.ownerMode]} · Tối đa ${effectiveSettings.stacking.maxTiers} tầng · Tải đè ≤ ${effectiveSettings.stacking.maxTopLoadPercent}%`
                    : 'Xếp chồng: Tắt (chỉ xếp 1 lớp)'
                }
              >
                <Tag color={effectiveSettings.stacking.enabled ? 'green' : 'default'}>
                  {effectiveSettings.stacking.enabled
                    ? `Xếp chồng: ${effectiveSettings.stacking.ownerMode === 'ANY_CUSTOMER' ? 'Khác khách' : 'Cùng khách'} · ≤${effectiveSettings.stacking.maxTiers}T · Đè ≤${effectiveSettings.stacking.maxTopLoadPercent}%`
                    : 'Xếp chồng: Tắt (1 lớp)'}
                </Tag>
              </Tooltip>
              <Tag color="blue">
                Theo đợt: tối thiểu 60s · dừng sau 60s không cải thiện
              </Tag>
              <Tag color="blue">
                {(effectiveSettings.optimization.stopMode ?? 'CONVERGENCE') === 'CONVERGENCE' &&
                effectiveSettings.optimization.defaultSearchBudgetSeconds === 0
                  ? `Tất cả: hội tụ mức ${effectiveSettings.optimization.earlyStopPatience ?? 3}`
                  : `Tất cả: trần ${effectiveSettings.optimization.maxTimeSeconds}s (tìm ≤ ${deriveSearchBudgetSeconds(effectiveSettings.optimization.maxTimeSeconds)}s)`}
              </Tag>
              <Tag>Seed: {effectiveSettings.optimization.hybridSeedCount || 'Tự động'}</Tag>
              <Tag color={effectiveSettings.optimization.planningMode === 'BALANCED' ? 'purple' : 'default'}>
                {effectiveSettings.optimization.planningMode === 'BALANCED' ? 'Cân bằng giờ lái' : 'Tiết kiệm'}
              </Tag>
            </Space>
            {onNavigate && canOpenTab(user, 'settings', can, branchId) && (
              <Button
                size="small"
                type="link"
                icon={<SettingOutlined />}
                style={{ flexShrink: 0, paddingInline: 4 }}
                onClick={() => onNavigate('settings')}
              >
                Mở Cấu hình chung
              </Button>
            )}
          </div>
        </Card>
      )}

      {pageMode === 'BRANCH' && !loadingBranches && branches.length === 0 && (
        <Alert
          type="warning"
          showIcon
          message="Tài khoản chưa có chi nhánh khả dụng để điều phối"
          style={{ marginBottom: 16 }}
        />
      )}

      {pageMode === 'DEMO' && runningDemo && (
        <DemoOptimizationProgressCard
          caseName={
            isCustomDemoUpload
              ? customDemoFileName || 'JSON tùy chỉnh'
              : (demoCases.find((c) => c.id === selectedDemoCaseId)?.name || selectedDemoCaseId)
          }
          progress={demoProgress}
          status={demoCanceling ? 'CANCEL_REQUESTED' : demoStopping ? 'STOP_REQUESTED' : 'RUNNING'}
          fallbackStopMode={effectiveSettings?.optimization.stopMode ?? 'CONVERGENCE'}
          fallbackMaxTimeSec={effectiveSettings?.optimization.maxTimeSeconds ?? 3600}
          fallbackSearchBudgetSec={
            effectiveSettings?.optimization.stopMode === 'FIXED_CEILING'
              ? deriveSearchBudgetSeconds(effectiveSettings.optimization.maxTimeSeconds)
              : 0
          }
          ordersCount={
            isCustomDemoUpload
              ? (Array.isArray(customDemoJson?.orders) ? customDemoJson.orders.length : undefined)
              : demoCases.find((c) => c.id === selectedDemoCaseId)?.orders_count
          }
          vehiclesCount={
            isCustomDemoUpload
              ? (Array.isArray(customDemoJson?.vehicles) ? customDemoJson.vehicles.length : undefined)
              : demoCases.find((c) => c.id === selectedDemoCaseId)?.vehicles_count
          }
          isStopping={demoStopping}
          isCanceling={demoCanceling}
          pollFailed={demoPollFailed}
          onStopAndTakeBest={() => void stopDemoOptimization()}
          onCancel={() => void cancelDemoOptimization()}
        />
      )}

      {isOptimizationValid && optimization && !result && (
        <OptimizationJobProgressCard
          job={optimization}
          onStopAndTakeBest={() => void stopAutomaticOptimization()}
          isStopping={requestingStop}
          onCancel={clearOptimization}
          isCanceling={canceling}
        />
      )}

      {isOptimizationValid && result?.active_trip_suffixes && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="Tái tối ưu sau điểm đang phục vụ"
          description={<div>
            {result.active_trip_suffixes.plans.map(plan => (
              <div key={plan.tripNumber}>
                {plan.tripNumber} · sau {plan.anchorAddress} · {plan.deliveryStopCount} điểm giao · giảm dự kiến {formatDecimal(plan.savedDistanceKm)} km
              </div>
            ))}
            {result.active_trip_suffixes.plans.length > 0 && (
              <div>Tuyến mới có hiệu lực sau khi tài xế xác nhận xong điểm hiện tại và hệ thống đối chiếu lại lịch cùng các kiện trên xe.</div>
            )}
            {result.active_trip_suffixes.unavailableCount > 0 && (
              <div>{result.active_trip_suffixes.unavailableCount} chuyến gặp lỗi khi kiểm tra tuyến hoặc bố trí hàng.</div>
            )}
            {!result.routes.length && result.diagnostics.map(detail => <div key={detail}>{detail}</div>)}
          </div>}
        />
      )}
      {isOptimizationValid && result && (['INFEASIBLE', 'TIMEOUT'].includes(optimization?.status ?? '') || (result.routes.length === 0 && !result.active_trip_suffixes?.plans.length)) && (
        <Alert
          type={result.routes.length === 0 ? 'warning' : 'info'}
          showIcon
          message={
            result.routes.length === 0
              ? 'Không thể tạo tuyến đường khả thi cho ca làm việc này'
              : `Kết quả ${optimization?.status}`
          }
          description={
            <div>
              {result.diagnostics.length > 0 && (
                <div style={{ marginBottom: 4 }}>
                  <Text strong>Chẩn đoán tầng Hybrid-first:</Text> {result.diagnostics.join(' · ')}
                </div>
              )}
              {result.routes.length === 0 && (
                <Text type="secondary">
                  Toàn bộ đơn hàng chưa thể ghép vào tuyến. Hãy chỉnh "Ngày, giờ bắt đầu tối ưu" sang ca ngày tiếp theo hoặc về 08:00 sáng để xe và tài xế có trọn vẹn ca làm việc.
                </Text>
              )}
            </div>
          }
          style={{ marginBottom: 16 }}
        />
      )}

      {/* 4 Thẻ Thống Kê Nguồn Lực - Thiết Kế Hiện Đại Có Màu Sắc & Icon Badge */}
      {pageMode === 'BRANCH' && (
        <Row gutter={[14, 14]} style={{ marginBottom: 20 }}>
          {/* Thẻ 1: Đơn sẵn sàng */}
          <Col xs={12} sm={12} lg={6}>
            <Card
              loading={loadingCounts.orders}
              bordered={false}
              style={{
                borderRadius: 12,
                background: 'linear-gradient(135deg, #ffffff 0%, #f0f7ff 100%)',
                border: '1px solid #bfdbfe',
                boxShadow: '0 4px 14px -2px rgba(37, 99, 235, 0.08)',
                transition: 'all 0.3s ease',
              }}
              styles={{ body: { padding: '18px 20px' } }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: '#64748b', marginBottom: 4 }}>
                    Đơn sẵn sàng
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span style={{ fontSize: 28, fontWeight: 800, color: '#1e40af', lineHeight: 1 }}>
                      {counts.orders}
                    </span>
                    <span style={{ fontSize: 12, color: '#3b82f6', fontWeight: 600 }}>đơn</span>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Tag color="blue" style={{ margin: 0, fontSize: 11, borderRadius: 4, padding: '1px 8px' }}>
                      Chờ điều phối
                    </Tag>
                  </div>
                </div>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: 'linear-gradient(135deg, #dbeafe 0%, #bfdbfe 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#1d4ed8',
                    fontSize: 24,
                    boxShadow: '0 2px 10px rgba(37, 99, 235, 0.2)',
                  }}
                >
                  <BranchesOutlined />
                </div>
              </div>
            </Card>
          </Col>

          {/* Thẻ 2: Kiện vật lý */}
          <Col xs={12} sm={12} lg={6}>
            <Card
              loading={loadingCounts.orders}
              bordered={false}
              style={{
                borderRadius: 12,
                background: 'linear-gradient(135deg, #ffffff 0%, #faf5ff 100%)',
                border: '1px solid #e9d5ff',
                boxShadow: '0 4px 14px -2px rgba(147, 51, 234, 0.08)',
                transition: 'all 0.3s ease',
              }}
              styles={{ body: { padding: '18px 20px' } }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: '#64748b', marginBottom: 4 }}>
                    Kiện vật lý
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span style={{ fontSize: 28, fontWeight: 800, color: '#6b21a8', lineHeight: 1 }}>
                      {counts.packages}
                    </span>
                    <span style={{ fontSize: 12, color: '#9333ea', fontWeight: 600 }}>kiện</span>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Tag color="purple" style={{ margin: 0, fontSize: 11, borderRadius: 4, padding: '1px 8px' }}>
                      Tổng kiện con
                    </Tag>
                  </div>
                </div>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: 'linear-gradient(135deg, #f3e8ff 0%, #e9d5ff 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#7e22ce',
                    fontSize: 24,
                    boxShadow: '0 2px 10px rgba(147, 51, 234, 0.2)',
                  }}
                >
                  <InboxOutlined />
                </div>
              </div>
            </Card>
          </Col>

          {/* Thẻ 3: Xe đủ điều kiện */}
          <Col xs={12} sm={12} lg={6}>
            <Card
              loading={loadingCounts.vehicles}
              bordered={false}
              style={{
                borderRadius: 12,
                background: 'linear-gradient(135deg, #ffffff 0%, #f0fdf4 100%)',
                border: '1px solid #bbf7d0',
                boxShadow: '0 4px 14px -2px rgba(22, 163, 74, 0.08)',
                transition: 'all 0.3s ease',
              }}
              styles={{ body: { padding: '18px 20px' } }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: '#64748b', marginBottom: 4 }}>
                    Xe đủ điều kiện
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span style={{ fontSize: 28, fontWeight: 800, color: '#15803d', lineHeight: 1 }}>
                      {counts.vehicles}
                    </span>
                    <span style={{ fontSize: 12, color: '#16a34a', fontWeight: 600 }}>xe tải</span>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Tag color={counts.vehicles ? 'success' : 'warning'} style={{ margin: 0, fontSize: 11, borderRadius: 4, padding: '1px 8px' }}>
                      {counts.vehicles ? 'Đã xác nhận tại kho, đủ số đo cửa' : 'Kiểm tra xác nhận tại kho và số đo cửa'}
                    </Tag>
                  </div>
                </div>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: 'linear-gradient(135deg, #dcfce7 0%, #bbf7d0 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#15803d',
                    fontSize: 24,
                    boxShadow: '0 2px 10px rgba(22, 163, 74, 0.2)',
                  }}
                >
                  <CarOutlined />
                </div>
              </div>
            </Card>
          </Col>

          {/* Thẻ 4: Tài xế khả dụng */}
          <Col xs={12} sm={12} lg={6}>
            <Card
              loading={loadingCounts.drivers}
              bordered={false}
              style={{
                borderRadius: 12,
                background: 'linear-gradient(135deg, #ffffff 0%, #fffbeb 100%)',
                border: '1px solid #fde68a',
                boxShadow: '0 4px 14px -2px rgba(217, 119, 6, 0.08)',
                transition: 'all 0.3s ease',
              }}
              styles={{ body: { padding: '18px 20px' } }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ fontSize: 13, fontWeight: 500, color: '#64748b', marginBottom: 4 }}>
                    Tài xế khả dụng
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span style={{ fontSize: 28, fontWeight: 800, color: '#b45309', lineHeight: 1 }}>
                      {driverCountError ? '—' : counts.drivers}
                    </span>
                    <span style={{ fontSize: 12, color: '#d97706', fontWeight: 600 }}>tài xế</span>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <Tag color="warning" style={{ margin: 0, fontSize: 11, borderRadius: 4, padding: '1px 8px' }}>
                      {driverCountError ? 'Chưa tải được' : 'Trong ca lúc bắt đầu'}
                    </Tag>
                  </div>
                </div>
                <div
                  style={{
                    width: 52,
                    height: 52,
                    borderRadius: 14,
                    background: 'linear-gradient(135deg, #fef3c7 0%, #fde68a 100%)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#b45309',
                    fontSize: 24,
                    boxShadow: '0 2px 10px rgba(217, 119, 6, 0.2)',
                  }}
                >
                  <UserOutlined />
                </div>
              </div>
            </Card>
          </Col>
        </Row>
      )}

      {isApplied && optimization?.error?.code === 'OPTIMIZATION_RESULT_UNAVAILABLE' && (
        <Alert type="error" showIcon message={optimization.error.message} />
      )}
      {result && (result.routes.length > 0 || !result.active_trip_suffixes?.plans.length) ? (
        <>
          {!hasCandidateComparison && scheduleControls && (
            <div style={{ marginBottom: 12 }}>{scheduleControls}</div>
          )}
          {optimizerResult?.benchmarks && (
            <BenchmarkCostComparisonCard
              benchmarks={optimizerResult.benchmarks}
              optimizationStatus={optimizerResult.status}
              unassignedOrderCount={optimizerResult.unassigned_orders.length}
              planningObjective={activePlanningObjective}
              candidates={optimization?.candidates}
              candidateResults={comparisonCandidateResults}
              selectedCandidateNumber={selectedCandidateNumber}
              displayedCandidateNumber={displayedCandidateNumber}
              onSelectDirect={directCandidate ? () => void selectCandidate(DIRECT_COMPARISON) : undefined}
              showingDirect={showingDirect}
            />
          )}
          {optimization && hasCandidateComparison && (
            <Card
              title="So sánh phương án điều phối"
              role="region"
              aria-label="So sánh phương án điều phối"
              extra={
                pageMode === 'BRANCH' && optimization.candidates.length > 0 && <Button
                  icon={<ExportOutlined />}
                  loading={exportingCandidates}
                  onClick={exportCandidates}
                >
                  Xuất Excel
                </Button>
              }
              className="dispatch-candidate-card"
            >
              {isApplied && appliedCandidateNumber === null && (
                <Alert type="info" showIcon style={{ marginBottom: 12 }}
                  message="Lượt tối ưu cũ chưa lưu số phương án đã áp dụng." />
              )}
              {result.remaining_replan && (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 12 }}
                  message={`Lịch cũ ${result.remaining_replan.replacedTripCount} chuyến · ${formatDecimal(result.remaining_replan.previousDistanceKm)} km. Phương án mới ${result.routes.length} chuyến · ${formatDecimal(result.total_distance_km)} km.`}
                  description={`Phương án mới gồm ${result.remaining_replan.replannedOrderCount} đơn đã có lịch và ${result.remaining_replan.newOrderCount} đơn chờ.`}
                />
              )}
              {result.rolling_dispatch ? (
                <Alert
                  type="info"
                  showIcon
                  style={{ marginBottom: 12 }}
                  message={`Dự kiến xếp ${result.rolling_dispatch.scheduledOrderCount}/${result.rolling_dispatch.candidateOrderCount} đơn ứng viên`}
                  description={[
                    `${result.rolling_dispatch.deferredOrders.length} ứng viên chờ đợt sau`,
                    `${result.rolling_dispatch.outsideCandidateCount} đơn ngoài đợt xét`,
                    `${result.rolling_dispatch.readyOrderCount} đơn sẵn sàng`,
                    result.rolling_dispatch.deferredLatePenaltyEstimateVnd > 0
                      ? `Phạt trễ ước tính của ứng viên chờ: ${result.rolling_dispatch.deferredLatePenaltyEstimateVnd.toLocaleString('vi-VN')} đ`
                      : '',
                  ].filter(Boolean).join(' · ')}
                />
              ) : optimization.candidates.length > 0 && (
                <Alert
                  type={unassignedOrderIds.size ? 'warning' : 'info'}
                  showIcon
                  message={candidateCoverage}
                  description={unassignedOrderIds.size
                    ? 'Xem mục Đơn chưa xếp để kiểm tra nguyên nhân trước khi áp dụng.'
                    : `${optimization.candidates.length} phương án để so sánh. Các số liệu là dự kiến theo kế hoạch.`}
                  style={{ marginBottom: 12 }}
                />
              )}
              {(scheduleControls || driverActivity.length > 0) && (
                <Space wrap style={{ marginBottom: 12 }}>
                  {scheduleControls}
                  {driverActivity.length > 0 && <Text strong>Cao điểm tài xế có chuyến đồng thời</Text>}
                  {driverActivity.map(({ day, peak }) => (
                    <Tag key={day}>Ngày {day} · {peak} tài xế</Tag>
                  ))}
                </Space>
              )}
              <Table
                className="dispatch-candidate-table"
                size="small"
                rowKey="candidateNumber"
                loading={loadingCandidate}
                pagination={false}
                scroll={{ x: 760 }}
                expandable={{ fixed: 'left', expandedRowRender: candidate => {
                  const best = optimization.candidates[0];
                  const comparable = !candidate.unassignedOrderCount && !candidate.deferredOrderCount
                    && candidate.candidateNumber !== DIRECT_COMPARISON;
                  const usesHubTransfer = Boolean(candidate.searchStrategy?.toLowerCase().includes('trung chuyển'))
                    || (candidate.costBreakdown?.transferFeeVnd ?? 0) > 0
                    || (candidate.candidateNumber === selectedCandidateNumber && (result.transfer_handoffs?.length ?? 0) > 0);
                  return <Descriptions size="small" column={{ xs: 1, md: 2 }} items={[
                    { key: 'strategy', label: 'Chiến lược tìm kiếm', children: <Space wrap>
                      {candidate.searchStrategy || `Lần #${candidate.improvementSequence}`}
                      {usesHubTransfer && <Tag color="orange" icon={<SwapOutlined />}>Trung chuyển Hub</Tag>}
                    </Space> },
                    { key: 'distance', label: 'Lộ trình dự kiến', children: `${formatDecimal(candidate.totalDistanceKm)} km · ${formatDecimal(candidate.totalDurationMinutes)} phút` },
                    { key: 'salary', label: 'Lương chờ lịch', children: currency.format(candidate.driverIdleSalaryAllocationVnd) },
                    { key: 'penalty', label: 'Điểm phạt trễ vận hành', children: currency.format(candidate.operationalLatePenaltyVnd) },
                    { key: 'direct', label: 'Chênh dự toán so với chạy từng đơn', children: comparable && directCandidate && !result.rolling_dispatch
                      ? currency.format(candidate.totalCostVnd - directCandidate.totalCostVnd) : '—' },
                    { key: 'rank', label: 'Chênh điểm chi phí với #1', children: !candidate.unassignedOrderCount && best && !best.unassignedOrderCount
                      && (!result.rolling_dispatch || candidate.deferredOrderCount === best.deferredOrderCount)
                      ? currency.format(candidate.solverObjective - best.solverObjective) : '—' },
                  ]} />;
                } }}
                dataSource={directCandidate ? [...optimization.candidates, directCandidate] : optimization.candidates}
                rowClassName={(candidate) =>
                  candidate.candidateNumber === selectedCandidateNumber
                    ? 'dispatch-candidate-selected'
                    : ''
                }
                onRow={(candidate) => ({
                  onClick: () => void selectCandidate(candidate.candidateNumber),
                  style: { cursor: 'pointer' },
                })}
                columns={[
                  {
                    title: 'Hạng',
                    dataIndex: 'candidateNumber',
                    fixed: 'left',
                    width: 96,
                    render: (value: number) =>
                      value === DIRECT_COMPARISON ? <Tag color="blue">Đối chuẩn</Tag>
                        : <Space size={2} wrap>
                          {value === 1 ? <Tag color="green">#1 tốt nhất</Tag> : `#${value}`}
                          {value === appliedCandidateNumber && <Tag color="blue">Đã áp dụng</Tag>}
                        </Space>,
                  },
                  {
                    title: 'Chi phí chạy chuyến',
                    dataIndex: 'totalCostVnd',
                    render: (value: number, candidate) => (
                      <Space direction="vertical" size={0}>
                        <Text strong style={{ whiteSpace: 'nowrap' }}>{currency.format(value)}</Text>
                        {candidate.driverIdleSalaryAllocationVnd > 0 && (
                          <Text type="secondary" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
                            +{currency.format(candidate.driverIdleSalaryAllocationVnd)} lương chờ lịch
                          </Text>
                        )}
                      </Space>
                    ),
                  },
                  {
                    title: 'Điểm chi phí xếp hạng',
                    dataIndex: 'solverObjective',
                    render: (value: number, candidate) => (
                      <Tooltip
                        title={`Chi phí chạy chuyến ${currency.format(candidate.totalCostVnd)} + Lương tài xế chờ lịch ${currency.format(candidate.driverIdleSalaryAllocationVnd)} (Tổng lương lịch ${candidate.planningSpanDays} ngày: ${currency.format(candidate.driverCalendarSalaryVnd)}) + Penalty trễ vận hành ${currency.format(candidate.operationalLatePenaltyVnd)}`}
                      >
                        <Space direction="vertical" size={0}>
                          <Text strong style={{ color: '#047857', whiteSpace: 'nowrap' }}>{currency.format(value)}</Text>
                          <Text type="secondary" style={{ fontSize: 12 }}>
                            {candidate.planningSpanDays > 0
                              ? `Hoàn tất trong ${candidate.planningSpanDays} ngày · Lương lịch ${currency.format(candidate.driverCalendarSalaryVnd)}`
                              : 'Kết quả cũ chưa có breakdown'}
                          </Text>
                        </Space>
                      </Tooltip>
                    ),
                  },
                  {
                    title: 'Gom đơn & Xe',
                    key: 'grouping',
                    render: (_, candidate) => {
                      const extraTrips = candidate.extraOrderTrips ?? 0;
                      const splitOrders = candidate.splitOrderCount ?? 0;
                      const physicalVehicles =
                        candidate.physicalVehicleCount ?? candidate.routeCount;
                      const visits = candidate.deliveryVisitCount ?? 0;
                      return (
                        <Space size={4} wrap>
                          {candidate.candidateNumber === DIRECT_COMPARISON ? (
                            <Tag>Không ghép đơn</Tag>
                          ) : extraTrips === 0 ? (
                            <Tag color="cyan" style={{ margin: 0 }}>
                              Gom 1 chuyến/đơn
                            </Tag>
                          ) : (
                            <Tooltip
                              title={`${splitOrders} đơn phải tách chuyến (+${extraTrips} chuyến bổ sung)`}
                            >
                              <Tag color="purple" style={{ margin: 0 }}>
                                {splitOrders} đơn tách (+{extraTrips} chuyến)
                              </Tag>
                            </Tooltip>
                          )}
                          <Tag color="blue" style={{ margin: 0 }}>
                            {candidate.routeCount} chuyến / {physicalVehicles} xe
                          </Tag>
                          {visits > 0 && (
                            <Tag color="default" style={{ margin: 0 }}>
                              {visits} lần giao
                            </Tag>
                          )}
                        </Space>
                      );
                    },
                  },
                  {
                    title: result.rolling_dispatch ? 'Đơn chờ đợt sau' : 'Đơn chưa xếp',
                    dataIndex: 'unassignedOrderCount',
                    render: (value: number, candidate) => {
                      if (result.rolling_dispatch) {
                        const deferred = candidate.deferredOrderCount ??
                          (candidate.candidateNumber === selectedCandidateNumber ? result.rolling_dispatch.deferredOrders.length : undefined);
                        return deferred === undefined ? '—' : <Tag color={deferred ? 'warning' : 'success'}>{deferred} đơn</Tag>;
                      }
                      return value === 0 ? (
                        <Tag color="success">0 (Đủ 100%)</Tag>
                      ) : (
                        <Tag color="error">{value} đơn</Tag>
                      );
                    },
                  },
                  {
                    title: 'Xem',
                    render: (_, candidate) => (
                      <Button
                        size="small"
                        onClick={(event) => { event.stopPropagation(); void selectCandidate(candidate.candidateNumber); }}
                        aria-pressed={candidate.candidateNumber === selectedCandidateNumber}
                        aria-label={candidate.candidateNumber === DIRECT_COMPARISON ? 'So sánh Chuyến đơn lẻ' : `So sánh phương án #${candidate.candidateNumber}`}
                        type={candidate.candidateNumber === selectedCandidateNumber ? 'primary' : 'default'}
                      >
                        {candidate.candidateNumber === selectedCandidateNumber ? 'Đang chọn' : 'So sánh'}
                      </Button>
                    ),
                  },
                ]}
              />
            </Card>
          )}
          {(result.transfer_handoffs?.length ?? 0) > 0 && (
            <HubTransferSummaryCard
              handoffs={result.transfer_handoffs!}
              routes={result.routes}
              orders={availableOrders}
              planningEpochIso={isTransferDemoResult ? null : optimization?.planningEpochIso}
              onSelectRoute={(routeKey, stepIndex) => {
                selectMapRoute(routeKey, stepIndex);
                const targetEl =
                  document.getElementById('floor-visualizer-section') ||
                  document.getElementById('map-card-section');
                targetEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }}
            />
          )}
          <Row gutter={[16, 16]} align="stretch" className="automatic-dispatch-pair-row" style={{ marginBottom: 16 }}>
            <Col xs={24} xl={mapLayoutMode === 'FULL' ? 24 : 12} className="automatic-dispatch-pair-col">
              <Card
                id="map-card-section"
                styles={{
                  header: { padding: '10px 14px', minHeight: 58, borderBottom: '1px solid #f1f5f9' },
                  body: { padding: '12px 14px' },
                }}
                title={
                  <Space wrap size={[6, 6]} style={{ paddingBlock: 2 }}>
                    <NodeIndexOutlined style={{ color: '#1677ff', fontSize: 16 }} />
                    <span>Bản đồ lộ trình</span>
                    {showingDirect && <Tag color="blue" style={{ margin: 0 }}>Chuyến đơn lẻ · Tuyến đường Valhalla</Tag>}
                    {optimization?.scheduleMode === 'CURRENT_TIME' ? (
                      <Tag color="cyan" icon={<ClockCircleOutlined />} style={{ margin: 0 }}>
                        {optimization.earliestDepartureAt
                          ? `Khởi hành từ ${new Date(optimization.earliestDepartureAt).toLocaleString('vi-VN', {
                            timeZone: planningTimezone, dateStyle: 'short', timeStyle: 'short',
                          })}`
                          : 'Khởi hành theo giờ yêu cầu và ca làm việc'}
                      </Tag>
                    ) : optimization?.scheduleMode === 'NEXT_DAY' ? (
                      <Tag color="purple" icon={<ScheduleOutlined />} style={{ margin: 0 }}>
                        Khởi hành từ ca ngày tiếp theo
                      </Tag>
                    ) : null}
                    {isRestoredFromStorage && (
                      <Tooltip title="Phương án này được tự động khôi phục từ phiên làm việc trước khi bạn chuyển tab hoặc tải lại trang">
                        <Tag color="geekblue" icon={<CheckCircleOutlined />} style={{ margin: 0 }}>
                          Đã khôi phục từ phiên trước
                        </Tag>
                      </Tooltip>
                    )}
                  </Space>
                }
                extra={
                  <Tooltip title={mapLayoutMode === 'HALF' ? 'Mở rộng bản đồ' : 'Thu về bố cục hai cột'}>
                    <Button
                      size="small"
                      type={mapLayoutMode === 'FULL' ? 'primary' : 'default'}
                      icon={mapLayoutMode === 'HALF' ? <FullscreenOutlined /> : <FullscreenExitOutlined />}
                      aria-label={mapLayoutMode === 'HALF' ? 'Mở rộng bản đồ' : 'Thu nhỏ bản đồ'}
                      onClick={() => setMapLayoutMode(mapLayoutMode === 'HALF' ? 'FULL' : 'HALF')}
                    >
                      {mapLayoutMode === 'HALF' ? 'Mở rộng' : 'Thu gọn'}
                    </Button>
                  </Tooltip>
                }
                className="card-elevation"
              >
                <div className="automatic-map-toolbar">
                  <div className="automatic-map-filter">
                    <Text strong>Tuyến xe</Text>
                    <Select
                      aria-label="Chọn tuyến xe hiển thị trên bản đồ"
                      value={selectedVehicleForMap}
                      onChange={(routeKey) => selectMapRoute(routeKey)}
                      size="small"
                      popupMatchSelectWidth={false}
                      options={[
                        {
                          value: 'ALL',
                          label: `Tất cả các xe (${result.routes.length})`,
                        },
                        ...result.routes.map((route, index) => ({
                          value: getRouteKey(route),
                          label: (
                            <span>
                              <span
                                className="route-color-dot"
                                style={{
                                  backgroundColor: MAP_ROUTE_COLORS[index % MAP_ROUTE_COLORS.length],
                                }}
                                aria-hidden="true"
                              />
                              Ngày {route.service_day_index + 1} · {route.plate_number} · {route.driver_name || 'Chưa có tài xế'}
                              {showingDirect && ` · ${dayjs(optimization?.planningEpochIso).add(route.start_time_sec, 'second').format('HH:mm')}`}
                            </span>
                          ),
                        })),
                      ]}
                    />
                  </div>
                  <Button
                    type={showSimulation ? 'default' : 'primary'}
                    icon={showSimulation ? <PauseCircleOutlined /> : <PlayCircleOutlined />}
                    loading={loadingDirectRoad}
                    disabled={!canSimulate && !showSimulation}
                    onClick={() => {
                      setMapStopSelection(undefined);
                      if (!showSimulation) setActiveStepIndex(0);
                      setEnableSim(!showSimulation);
                    }}
                  >
                    {showSimulation ? 'Dừng mô phỏng' : 'Mô phỏng xe'}
                  </Button>
                </div>

                {!selectedRouteInfo && <Alert type="info" showIcon message="Chọn một tuyến xe để xem sơ đồ xếp dỡ và mô phỏng." />}
                {showingDirect && currentDirectRoad?.coordinates === null && (
                  <Alert type="error" showIcon message="Không tải được tuyến đường từ Valhalla."
                    action={<Button size="small" onClick={() => setDirectRoadAttempt(attempt => attempt + 1)}>Thử lại</Button>} />
                )}

                <div className="automatic-map-legend" aria-label="Chú giải bản đồ">
                  <span className="map-legend-item map-legend-depot">
                    <BankOutlined /> {showingDirect ? 'Điểm xuất phát' : 'Công ty'}
                  </span>
                  <ArrowRightOutlined aria-hidden="true" />
                  <span className="map-legend-item map-legend-sequence">1 · 2 · 3 · … Điểm dừng</span>
                  <span className="map-legend-item map-legend-pickup">Nhận hàng</span>
                  <span className="map-legend-item map-legend-delivery">Giao hàng</span>
                  {showSimulation && canSimulate && <>
                    <span className="map-legend-item map-legend-traveled">Đã đi</span>
                    <span className="map-legend-item map-legend-next-leg">Chặng kế tiếp</span>
                    <span className="map-legend-item map-legend-pending">Chưa đi</span>
                  </>}
                </div>

                {selectedRouteInfo && (
                  <div className="automatic-route-focus">
                    <div className="automatic-route-summary">
                      <Space wrap>
                        <Tag color="processing">
                          Đang xem riêng: <b>{selectedRouteInfo.plate_number}</b>
                        </Tag>
                        <Text>Khởi hành: <b>{formatRouteStart(selectedRouteInfo)}</b></Text>
                        <Text>Tài xế: <b>{selectedRouteInfo.driver_name}</b></Text>
                        <Text>Quãng đường: <b>{formatDecimal(selectedRouteInfo.total_distance_km)} km</b></Text>
                        <Text>Thời gian: <b>{formatDecimal(selectedRouteInfo.total_duration_minutes)} phút</b></Text>
                        <Text>Điểm dừng: <b>{selectedRouteInfo.stops.length} điểm</b></Text>
                        <Text>Chi phí: <b>{currency.format(selectedRouteInfo.cost?.total_cost_vnd || 0)}</b></Text>
                      </Space>
                      <Button
                        size="small"
                        type="text"
                        icon={<CloseOutlined />}
                        onClick={() => selectMapRoute('ALL')}
                      >
                        Xem tất cả
                      </Button>
                    </div>

                    <div className="automatic-route-journey" aria-label="Thứ tự lộ trình">
                      <Tooltip title={selectedRouteInfo.depot?.name || 'Công ty / chi nhánh'}>
                        <button
                          type="button"
                          aria-current={activeStepIndex === 0 ? 'step' : undefined}
                          className={`journey-node journey-node-depot ${activeStepIndex === 0 ? 'journey-node-active' : ''}`}
                          onClick={() => selectMapRoute(getRouteKey(selectedRouteInfo), 0)}
                        >
                          <BankOutlined />
                          <span>{showingDirect ? 'Xuất phát' : 'Công ty'}</span>
                        </button>
                      </Tooltip>
                      {selectedRouteInfo.stops.map((stop, index) => (
                        <React.Fragment key={`${getRouteKey(selectedRouteInfo)}-${stop.sequence}-${stop.location_id}`}>
                          <ArrowRightOutlined className={journeyArrowClass(stop.sequence)} aria-hidden="true" />
                          <Tooltip title={`${getStopAction(stop)} ${selectedStopLabels[index]} · ${stop.location_name}`}>
                            <button
                              type="button"
                              aria-label={`${getStopAction(stop)} ${selectedStopLabels[index]} tại ${stop.location_name}, điểm dừng ${stop.sequence}`}
                              aria-current={activeStepIndex === stop.sequence ? 'step' : undefined}
                              className={`journey-node ${stop.stop_type === 'PICKUP' ? 'journey-node-pickup' : 'journey-node-delivery'} ${activeStepIndex === stop.sequence ? 'journey-node-active' : ''}`}
                              onClick={() => selectMapRoute(getRouteKey(selectedRouteInfo), stop.sequence)}
                            >
                              {selectedStopLabels[index]}
                            </button>
                          </Tooltip>
                        </React.Fragment>
                      ))}
                      {hasReturnLeg && <>
                        <ArrowRightOutlined className={journeyArrowClass(selectedRouteInfo.stops.length + 1)} aria-hidden="true" />
                        <button
                          type="button"
                          aria-current={activeStepIndex > selectedRouteInfo.stops.length ? 'step' : undefined}
                          className={`journey-node journey-node-return ${activeStepIndex > selectedRouteInfo.stops.length ? 'journey-node-active' : ''}`}
                          onClick={() => selectMapRoute(getRouteKey(selectedRouteInfo), selectedRouteInfo.stops.length + 1)}
                        >
                          <BankOutlined />
                          <span>Về bến</span>
                        </button>
                      </>}
                    </div>
                  </div>
                )}
                <MapboxMap
                  markers={mapMarkers}
                  routeGeometry={routeGeometry}
                  loading={loadingDirectRoad}
                  loadingMessage="Đang tải bản đồ và tuyến đường bộ thực tế…"
                  height={mapLayoutMode === 'FULL' ? 620 : 480}
                  enableSimulation={showSimulation}
                  autoPlaySimulation={isSimulating}
                  followSimulationVehicle
                  simulationFocus={simulationFocus}
                  simulationMilestonesKm={stopMilestonesKm}
                  vehiclePlate={currentActiveRoute?.plate_number}
                  driverName={currentActiveRoute?.driver_name}
                  onSimulationProgress={syncSimulationStep}
                  onSimulationStop={stopSimulation}
                  simulationControlsRef={simulationControlsRef}
                  onSimulationPlayingChange={setMapPlaying}
                  onMarkerClick={selectMapMarker}
                  groupCoincidentStops={Boolean(currentActiveRoute)}
                  completedStopSequence={showSimulation ? activeStepIndex : 0}
                  restrictedZones={pageMode === 'BRANCH' ? restrictedZones : []}
                />
              </Card>
            </Col>
            <Col
              xs={24}
              xl={mapLayoutMode === 'FULL' ? 0 : 12}
              className="automatic-dispatch-pair-col"
              style={{ display: mapLayoutMode === 'FULL' ? 'none' : 'flex' }}
            >
              {currentActiveRoute ? <FloorPackingVisualizer
                key={JSON.stringify([activeOptimizationJobId, selectedCandidateNumber, showingDirect, currentActiveRoute.route_id])}
                route={currentActiveRoute}
                vehicle={availableVehicles.find(vehicle => vehicle.id === currentActiveRoute.vehicle_id)}
                allRoutes={result.routes}
                onSelectRoute={(routeKey) => selectMapRoute(routeKey)}
                vehicleDimensions={{
                  lengthCm: currentActiveRoute.vehicle_length_cm || 0,
                  widthCm: currentActiveRoute.vehicle_width_cm || 0,
                  heightCm:
                    currentActiveRoute.vehicle_height_cm ||
                    availableVehicles.find((vehicle) => vehicle.id === currentActiveRoute.vehicle_id)
                      ?.heightCm ||
                    undefined,
                }}
                stepStates={currentActiveRoute.spatial_validation?.step_states || []}
                isValid={currentActiveRoute.spatial_validation?.is_valid ?? true}
                maxTopLoadPercent={
                  currentActiveRoute.spatial_validation?.demo_stacking?.max_top_load_percent ??
                  effectiveSettings?.stacking.maxTopLoadPercent ??
                  30
                }
                violations={
                  currentActiveRoute.spatial_validation?.error_message
                    ? [currentActiveRoute.spatial_validation.error_message]
                    : []
                }
                selectedStepIndex={activeStepIndex}
                onStepChange={changePackingStep}
                isSimulating={showSimulation && canSimulate}
                simulationPlayback={{ playing: mapPlaying, onToggle: toggleMapPlayback }}
                pairedWithMap={mapLayoutMode === 'HALF'}
              /> : <Card title="Sơ đồ xếp dỡ thùng xe" className="card-elevation">
                <Empty description="Chọn một tuyến xe trên bản đồ để xem hàng trên xe." />
              </Card>}
            </Col>
          </Row>

          {result.routes.length === 0 ? (
            <Card
              style={{
                marginTop: 16,
                borderRadius: 12,
                border: '1px solid #fed7aa',
                background: 'linear-gradient(135deg, #fffbeb 0%, #fff7ed 100%)',
              }}
            >
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={
                  <div style={{ maxWidth: 720, margin: '0 auto', textAlign: 'left' }}>
                    <Title level={5} style={{ color: '#c2410c', textAlign: 'center', marginBottom: 12 }}>
                      <ClockCircleOutlined style={{ marginRight: 8 }} />
                      0 tuyến đường được tạo — Toàn bộ {result.unassigned_orders.length} đơn chưa thể xếp vào ca làm việc này
                    </Title>
                    <Paragraph type="secondary" style={{ marginBottom: 14, textAlign: 'center' }}>
                      Tầng tối ưu Hybrid ALNS (Packing-aware ALNS + Dynamic 2D Spatial Validator) không tìm thấy phương án ghép tuyến khả thi do ràng buộc khung giờ làm việc hoặc giới hạn tài nguyên.
                    </Paragraph>

                    {result.diagnostics.length > 0 && (
                      <div
                        style={{
                          background: '#ffffff',
                          borderRadius: 8,
                          padding: '12px 16px',
                          border: '1px solid #fed7aa',
                          marginBottom: 14,
                        }}
                      >
                        <Text strong style={{ color: '#9a3412', display: 'block', marginBottom: 6 }}>
                          🔍 Chẩn đoán từ tầng tối ưu Hybrid-first:
                        </Text>
                        <ul style={{ paddingLeft: 20, margin: 0, color: '#475569', fontSize: 13 }}>
                          {result.diagnostics.map((diag, idx) => (
                            <li key={idx} style={{ marginBottom: 3 }}>
                              {diag}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <Alert
                      type="info"
                      showIcon
                      message="Gợi ý khắc phục cho điều phối viên:"
                      description={
                        <ul style={{ paddingLeft: 20, margin: '4px 0 0', fontSize: 13, lineHeight: '1.6' }}>
                          <li>
                            <strong>Hết ca làm việc hôm nay:</strong> Nếu bạn đang điều phối vào cuối buổi chiều (gần 17:00), xe và tài xế không còn đủ thời gian di chuyển. Hãy chọn <strong>"Ngày tiếp theo (ca mai)"</strong> hoặc bật <strong>"Chỉnh giờ cụ thể"</strong> về <strong>08:00 sáng</strong> trên thanh công cụ.
                          </li>
                          <li>
                            <strong>Thời gian chờ của đơn:</strong> Đơn cũ vẫn được xếp giao; sau khoảng miễn phạt, chi phí trễ tăng theo thời gian. Không cần dời ngày đặt đơn.
                          </li>
                        </ul>
                      }
                    />
                  </div>
                }
              />
            </Card>
          ) : (
            <Collapse
              activeKey={expandedRouteKeys}
              onChange={(keys) => setExpandedRouteKeys(Array.isArray(keys) ? keys : [keys])}
              items={(() => {
                const activeKey = currentActiveRoute ? getRouteKey(currentActiveRoute) : null;
                const orderedRoutes = activeKey
                  ? [
                      ...result.routes.filter((route) => getRouteKey(route) === activeKey),
                      ...result.routes.filter((route) => getRouteKey(route) !== activeKey),
                    ]
                  : result.routes;
                return orderedRoutes.map((route) => {
                  const key = getRouteKey(route);
                  const isActive = activeKey === key;
                  const startDate = dayjs(optimization?.planningEpochIso).add(route.start_time_sec, 'second');
                  const endDate = dayjs(optimization?.planningEpochIso).add(route.end_time_sec, 'second');
                  const spanDays = Math.max(1, endDate.startOf('day').diff(startDate.startOf('day'), 'day') + 1);
                  return {
                    key,
                    label: (
                      <Space wrap size={8}>
                        {isActive && (
                          <Tag color={isSimulating ? 'success' : 'processing'} style={{ margin: 0, fontWeight: 700 }}>
                            {isSimulating ? 'Đang chạy demo' : 'Đang xem trên bản đồ'}
                          </Tag>
                        )}
                        <span style={{ fontWeight: isActive ? 700 : 500 }}>
                          {spanDays > 1
                            ? `${startDate.format('DD/MM')} → ${endDate.format('DD/MM')} (${spanDays} ngày)`
                            : `Ngày ${route.service_day_index + 1} (${startDate.format('DD/MM')})`}{' '}
                          · {route.plate_number} · {route.driver_name} (Hạng {route.driver_license_class || 'C'}) · {currency.format(route.cost?.total_cost_vnd || 0)}
                        </span>
                      </Space>
                    ),
                    children: <RouteDetails route={route} render={renderRoute} />,
                  };
                });
              })()}
            />
          )}

          {result.rolling_dispatch && result.rolling_dispatch.deferredOrders.length > 0 && (
            <Card title="Ứng viên chờ đợt sau" style={{ marginBottom: 16 }}>
              <Table
                size="small"
                rowKey="order_id"
                dataSource={result.rolling_dispatch.deferredOrders}
                pagination={{ pageSize: 10, hideOnSinglePage: true }}
                columns={[
                  { title: 'Mã đơn', dataIndex: 'order_number' },
                  { title: 'Trạng thái', dataIndex: 'reason_message' },
                ]}
              />
            </Card>
          )}
          {result.unassigned_orders.length > 0 && (
            <Alert
              type="warning"
              showIcon
              style={{ marginTop: 16 }}
              message={
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%' }}>
                  <Text strong>{result.unassigned_orders.length} đơn chưa được xếp tuyến</Text>
                  <Tag color="orange">Chi tiết đơn chưa xếp tuyến</Tag>
                </div>
              }
              description={
                <div style={{ maxHeight: 240, overflowY: 'auto', marginTop: 8, paddingRight: 6 }}>
                  {result.unassigned_orders.map((order) => (
                    <div
                      key={order.order_id}
                      style={{
                        padding: '4px 0',
                        borderBottom: '1px dashed #fed7aa',
                        fontSize: 13,
                      }}
                    >
                      <Text strong>{order.order_number}</Text>:{' '}
                      <Text type="secondary">{order.reason_message}</Text>
                    </div>
                  ))}
                </div>
              }
            />
          )}
        </>
      ) : !optimization ? (
        renderPreDispatchResourcePreview()
      ) : null}

      {/* Modal Chỉnh Sửa Hồ Sơ & Trạng Thái Tài Xế */}
      <EditDriverModal
        open={isEditDriverModalOpen}
        driver={selectedDriverForEdit}
        branches={branches}
        onCancel={() => {
          setIsEditDriverModalOpen(false);
          setSelectedDriverForEdit(null);
        }}
        onSuccess={() => {
          setIsEditDriverModalOpen(false);
          setSelectedDriverForEdit(null);
          if (selectedBranchId) {
            loadCounts(selectedBranchId, () => true);
          }
        }}
      />

      {/* Modal Chỉnh Sửa Phương Tiện / Xe Tải */}
      <EditVehicleModal
        open={isEditVehicleModalOpen}
        vehicle={selectedVehicleForEdit}
        branches={branches}
        onCancel={() => {
          setIsEditVehicleModalOpen(false);
          setSelectedVehicleForEdit(null);
        }}
        onSuccess={() => {
          setIsEditVehicleModalOpen(false);
          setSelectedVehicleForEdit(null);
          if (selectedBranchId) {
            loadCounts(selectedBranchId, () => true);
          }
        }}
      />

      <HubReadyOrderDrawer order={selectedOrderForDrawer} onClose={() => setSelectedOrderForDrawer(null)} />
    </main>
  );
};

export default AutomaticDispatchPage;
