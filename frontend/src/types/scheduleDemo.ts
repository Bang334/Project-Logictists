import type { FloorStepStateUI } from './index';

export interface ScheduleDemoOrder {
  id: string;
  code: string;
  destination: string;
  window_start_sec: number;
  window_end_sec: number;
  is_new: boolean;
  package_count: number;
  total_weight_kg?: number;
}

export interface ScheduleDemoNewOrder extends ScheduleDemoOrder {
  pickup: string;
  packages: {
    id: string;
    description: string;
    length_cm: number;
    width_cm: number;
    height_cm: number;
    weight_kg: number;
  }[];
}

export type ScheduleDemoTransferRole = 'HANDOFF_OUT' | 'HANDOFF_IN';

export interface ScheduleDemoStop {
  splitPart?: { index: number; total: number; otherVehicles: string[] };
  stop_type: 'PICKUP' | 'DELIVERY';
  order_id: string;
  location_name: string;
  at_sec: number;
  finished_sec: number;
  package_count: number;
  latitude?: number;
  longitude?: number;
  transfer_role?: ScheduleDemoTransferRole;
}

export interface ScheduleDemoHandoff {
  order_id: string;
  package_count: number;
  package_ids?: string[];
  warehouse_id: string;
  warehouse_name: string;
  warehouse_latitude: number;
  warehouse_longitude: number;
  inbound_route_id: string;
  outbound_route_id: string;
  inbound_driver_id: string;
  outbound_driver_id: string;
  inbound_vehicle_plate?: string;
  outbound_vehicle_plate?: string;
  received_sec: number;
  ready_sec: number;
  outbound_pickup_sec: number;
  delivered_sec: number;
  fee_vnd?: number;
}

export type ScheduleDemoRestReason = 'CONTINUOUS_DRIVING' | 'DAILY_LIMIT';

export interface ScheduleDemoRestBreak {
  leg_after_sequence: number;
  reason: ScheduleDemoRestReason;
  start_time_sec: number;
  end_time_sec: number;
  duration_sec: number;
}

export type ScheduleDemoTimelineSegmentType =
  | 'DRIVE'
  | 'WAIT'
  | 'SERVICE'
  | 'REST_CONTINUOUS'
  | 'REST_DAILY';

export interface ScheduleDemoTimelineSegment {
  type: ScheduleDemoTimelineSegmentType;
  leg_after_sequence: number;
  stop_sequence?: number | null;
  start_time_sec: number;
  end_time_sec: number;
}

export interface ScheduleDemoShift {
  id: string;
  driver_id: string;
  start_sec: number;
  end_sec: number;
  total_driving_sec?: number;
  mandatory_rest_sec?: number;
  rest_breaks?: ScheduleDemoRestBreak[];
  timeline?: ScheduleDemoTimelineSegment[];
  total_distance_meters?: number;
  cost_vnd?: number;
  cost_breakdown?: DemoCost;
  vehicle_plate?: string;
  depot_name?: string;
  depot_latitude?: number;
  depot_longitude?: number;
  end_location?: { name: string; latitude: number; longitude: number };
  packing?: {
    length_cm: number;
    width_cm: number;
    height_cm: number;
    max_top_load_percent?: number | null;
    steps: FloorStepStateUI[];
  };
  stops?: ScheduleDemoStop[];
  deliveries: { order_id: string; at_sec: number; finished_sec: number; package_count: number }[];
  locked: boolean;
  onboard_count: number;
}

export interface ScheduleDemoPlan {
  shifts: ScheduleDemoShift[];
  handoffs?: ScheduleDemoHandoff[];
  min_inter_trip_rest_sec?: number;
}

export interface ScheduleDemoDatasetOption {
  id: string;
  label: string;
  dataset_name: string;
  order_count: number;
  package_count: number;
}

export interface ScheduleDemoResult {
  day: number;
  snapshot_id: string;
  dataset_id?: string;
  dataset_name: string;
  package_count: number;
  replan_candidate_count: number;
  drivers: { id: string; name: string }[];
  orders: ScheduleDemoOrder[];
  catalog: ScheduleDemoOrder[];
  demo_new_orders?: ScheduleDemoNewOrder[];
  plan: ScheduleDemoPlan;
  completed_order_ids: string[];
  daily_dispatch?: boolean;
  pending_order_ids?: string[];
  dispatch_status?: typeof DISPATCH_STATUSES[number];
}

const DISPATCH_STATUSES = ['TIMEOUT', 'NO_COMPLETE_PLAN', 'NO_AVAILABLE_CREW'] as const;

export interface ScheduleDemoStep {
  sourceJobId?: string;
  day: number;
  previousSnapshotId: string;
  addedOrderIds: string[];
  datasetId?: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const seconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export interface ScheduleDemoInput {
  dataset_id?: string;
  dataset_name: string;
  order_count: number;
  package_count: number;
  search_budget_sec: number;
  max_time_sec?: number;
  stop_mode?: 'CONVERGENCE' | 'FIXED_CEILING';
  available_datasets?: ScheduleDemoDatasetOption[];
}

export interface ScheduleDemoConvergencePoint {
  cycle: number;
  elapsed_sec: number;
  best_score?: number | null;
  operating_cost_vnd?: number | null;
  served_count?: number;
}

export interface ScheduleDemoProgress {
  elapsed_sec: number;
  search_budget_sec: number;
  max_time_sec: number;
  step_index: number;
  progress_percent: number;
  stage_title: string;
  stage_detail: string;
  pool_order_count?: number;
  duration_sec?: number;
  stop_mode?: 'CONVERGENCE' | 'FIXED_CEILING';
  phase?: string | null;
  is_single_pass?: boolean;
  min_explore_sec?: number;
  stagnant_sec?: number;
  patience_sec?: number;
  safety_limit_sec?: number | null;
  active_routes?: number;
  cycle?: number;
  min_cycles?: number;
  stagnant_cycles?: number;
  patience?: number;
  restart_count?: number;
  max_restarts?: number;
  best_score?: number | null;
  best_operating_cost_vnd?: number | null;
  day1_cost_vnd?: number | null;
  future_cost_vnd?: number | null;
  initial_operating_cost_vnd?: number | null;
  lowest_operating_cost_vnd?: number | null;
  served_count?: number;
  last_improved_at?: number | null;
  last_improved_sec_ago?: number | null;
  has_verified_solution?: boolean;
  last_reset_reason?: string | null;
  stop_reason?: string | null;
  score_history?: ScheduleDemoConvergencePoint[];
}

const JOB_STATUSES = ['RUNNING', 'SUCCEEDED', 'STOP_REQUESTED', 'CANCEL_REQUESTED', 'CANCELLED', 'TIMEOUT', 'NO_COMPLETE_PLAN', 'FAILED'] as const;

export const demoCostLabels = {
  base_fuel_cost_vnd: 'Nhiên liệu cơ bản',
  load_fuel_surcharge_vnd: 'Nhiên liệu tăng thêm theo tải',
  vehicle_fixed_cost_vnd: 'Chi phí cố định của xe',
  driver_fixed_salary_allocation_vnd: 'Lương cố định phân bổ theo chuyến',
  driver_trip_pay_vnd: 'Tiền công theo chuyến và quãng đường',
  overtime_pay_vnd: 'Tiền tăng ca',
  toll_cost_vnd: 'Phí đường bộ',
  overnight_allowance_vnd: 'Phụ cấp nghỉ đêm',
  cargo_holding_cost_vnd: 'Chi phí giữ hàng trên xe',
  late_delivery_penalty_vnd: 'Phạt giao trễ tính vào chi phí',
  transfer_fee_vnd: 'Phí trung chuyển qua kho',
  split_fee_vnd: 'Phí tách đơn / chia kiện',
};

export type DemoCost = Partial<Record<keyof typeof demoCostLabels, number>>;
type DemoObjective = { driver_idle_salary_allocation_vnd: number; operational_late_penalty_vnd: number; selection_score_vnd: number };

const REQUIRED_COST_KEYS = (Object.keys(demoCostLabels) as (keyof typeof demoCostLabels)[])
  .filter(key => key !== 'transfer_fee_vnd' && key !== 'split_fee_vnd' && key !== 'overtime_pay_vnd');

function parseDemoCost(value: unknown): DemoCost | undefined {
  if (!isRecord(value)) return undefined;
  if (!REQUIRED_COST_KEYS.every(key => seconds(value[key]))) return undefined;
  if (value.transfer_fee_vnd !== undefined && value.transfer_fee_vnd !== null && !seconds(value.transfer_fee_vnd)) {
    return undefined;
  }
  if (value.split_fee_vnd !== undefined && value.split_fee_vnd !== null && !seconds(value.split_fee_vnd)) {
    return undefined;
  }
  const result: DemoCost = {};
  if (value.overtime_pay_vnd != null) {
    if (!seconds(value.overtime_pay_vnd)) return undefined;
    result.overtime_pay_vnd = value.overtime_pay_vnd;
  }
  for (const key of REQUIRED_COST_KEYS) {
    result[key] = value[key] as number;
  }
  if (seconds(value.transfer_fee_vnd)) {
    result.transfer_fee_vnd = value.transfer_fee_vnd;
  }
  if (seconds(value.split_fee_vnd)) {
    result.split_fee_vnd = value.split_fee_vnd;
  }
  return result;
}

function parseDemoObjective(value: unknown): DemoObjective | undefined {
  if (!isRecord(value)) return undefined;
  const { driver_idle_salary_allocation_vnd, operational_late_penalty_vnd, selection_score_vnd } = value;
  if (!seconds(driver_idle_salary_allocation_vnd) || !seconds(operational_late_penalty_vnd) || !seconds(selection_score_vnd)) return undefined;
  return { driver_idle_salary_allocation_vnd, operational_late_penalty_vnd, selection_score_vnd };
}

export interface ScheduleDemoJob {
  id: string;
  status: typeof JOB_STATUSES[number];
  progress?: ScheduleDemoProgress;
  candidates: { number: number; trip_count: number; driver_count: number; orders_day_one: number; cost_vnd: number;
    scheduled_order_count?: number; transfer_order_count?: number;
    comparison_role?: 'ECONOMY' | 'BALANCED';
    peak_driving_sec?: number; p90_driving_sec?: number; delivered_p90_sec?: number;
    cost_breakdown?: DemoCost; planning_objective?: DemoObjective }[];
}

function parseOperatingCost(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function parseScheduleDemoProgress(value: unknown): ScheduleDemoProgress | undefined {
  if (!isRecord(value)) return undefined;
  if (
    !seconds(value.elapsed_sec) ||
    !seconds(value.search_budget_sec) ||
    !seconds(value.max_time_sec) ||
    !seconds(value.step_index) ||
    !seconds(value.progress_percent) ||
    !nonempty(value.stage_title) ||
    typeof value.stage_detail !== 'string'
  ) {
    return undefined;
  }
  return {
    elapsed_sec: value.elapsed_sec,
    search_budget_sec: value.search_budget_sec,
    max_time_sec: value.max_time_sec,
    step_index: Math.min(3, Math.max(0, value.step_index)),
    progress_percent: Math.min(100, Math.max(0, value.progress_percent)),
    stage_title: value.stage_title,
    stage_detail: value.stage_detail,
    pool_order_count: seconds(value.pool_order_count) ? value.pool_order_count : undefined,
    duration_sec:
      typeof value.duration_sec === 'number' && Number.isFinite(value.duration_sec) && value.duration_sec >= 0
        ? value.duration_sec
        : undefined,
    stop_mode:
      value.stop_mode === 'CONVERGENCE' || value.stop_mode === 'FIXED_CEILING'
        ? value.stop_mode
        : undefined,
    phase: typeof value.phase === 'string' ? value.phase : undefined,
    is_single_pass: typeof value.is_single_pass === 'boolean' ? value.is_single_pass : undefined,
    min_explore_sec: typeof value.min_explore_sec === 'number' && Number.isFinite(value.min_explore_sec) ? value.min_explore_sec : undefined,
    stagnant_sec: typeof value.stagnant_sec === 'number' && Number.isFinite(value.stagnant_sec) ? value.stagnant_sec : undefined,
    patience_sec: typeof value.patience_sec === 'number' && Number.isFinite(value.patience_sec) ? value.patience_sec : undefined,
    safety_limit_sec: typeof value.safety_limit_sec === 'number' && Number.isFinite(value.safety_limit_sec) ? value.safety_limit_sec : null,
    active_routes: typeof value.active_routes === 'number' && Number.isFinite(value.active_routes) ? value.active_routes : undefined,
    cycle: typeof value.cycle === 'number' && Number.isFinite(value.cycle) ? value.cycle : undefined,
    min_cycles: typeof value.min_cycles === 'number' && Number.isFinite(value.min_cycles) ? value.min_cycles : undefined,
    stagnant_cycles: typeof value.stagnant_cycles === 'number' && Number.isFinite(value.stagnant_cycles) ? value.stagnant_cycles : undefined,
    patience: typeof value.patience === 'number' && Number.isFinite(value.patience) ? value.patience : undefined,
    restart_count: typeof value.restart_count === 'number' && Number.isFinite(value.restart_count) ? value.restart_count : undefined,
    max_restarts: typeof value.max_restarts === 'number' && Number.isFinite(value.max_restarts) ? value.max_restarts : undefined,
    best_score: typeof value.best_score === 'number' && Number.isFinite(value.best_score) ? value.best_score : null,
    best_operating_cost_vnd: parseOperatingCost(value.best_operating_cost_vnd),
    day1_cost_vnd: parseOperatingCost(value.day1_cost_vnd),
    future_cost_vnd: parseOperatingCost(value.future_cost_vnd),
    initial_operating_cost_vnd: parseOperatingCost(value.initial_operating_cost_vnd),
    lowest_operating_cost_vnd: parseOperatingCost(value.lowest_operating_cost_vnd),
    served_count: typeof value.served_count === 'number' && Number.isFinite(value.served_count) ? value.served_count : undefined,
    last_improved_at:
      typeof value.last_improved_at === 'number' && Number.isFinite(value.last_improved_at)
        ? value.last_improved_at
        : null,
    last_improved_sec_ago:
      typeof value.last_improved_sec_ago === 'number' && Number.isFinite(value.last_improved_sec_ago)
        ? value.last_improved_sec_ago
        : null,
    has_verified_solution: typeof value.has_verified_solution === 'boolean' ? value.has_verified_solution : undefined,
    last_reset_reason: typeof value.last_reset_reason === 'string' ? value.last_reset_reason : null,
    stop_reason: typeof value.stop_reason === 'string' ? value.stop_reason : null,
    score_history: Array.isArray(value.score_history)
      ? (value.score_history as unknown[])
          .filter((item): item is ScheduleDemoConvergencePoint => isRecord(item) && typeof item.cycle === 'number' && typeof item.elapsed_sec === 'number')
      : undefined,
  };
}

export type ScheduleDemoReplanJob = { id: string; progress?: ScheduleDemoProgress } & (
  | { status: 'RUNNING' | 'STOP_REQUESTED' | 'CANCEL_REQUESTED' | 'CANCELLED' }
  | { status: 'SUCCEEDED'; result: ScheduleDemoResult }
);

export function parseScheduleDemoReplanJob(value: unknown): ScheduleDemoReplanJob {
  if (!isRecord(value) || !nonempty(value.id)) throw new Error('Lượt tối ưu lại không hợp lệ.');
  const progress = parseScheduleDemoProgress(value.progress);
  if (value.status === 'RUNNING' || value.status === 'STOP_REQUESTED' || value.status === 'CANCEL_REQUESTED' || value.status === 'CANCELLED') {
    return { id: value.id, status: value.status, progress };
  }
  if (value.status === 'SUCCEEDED') return { id: value.id, status: 'SUCCEEDED', result: parseScheduleDemo(value.result), progress };
  throw new Error('Trạng thái tối ưu lại không hợp lệ.');
}

function parseDatasetOption(value: unknown): ScheduleDemoDatasetOption | undefined {
  if (!isRecord(value) || !nonempty(value.id) || !nonempty(value.label) || !nonempty(value.dataset_name) ||
      !seconds(value.order_count) || !seconds(value.package_count)) {
    return undefined;
  }
  return {
    id: value.id,
    label: value.label,
    dataset_name: value.dataset_name,
    order_count: value.order_count,
    package_count: value.package_count,
  };
}

export function parseScheduleDemoInput(value: unknown): ScheduleDemoInput {
  if (!isRecord(value) || !nonempty(value.dataset_name) || !seconds(value.order_count) ||
      !seconds(value.package_count) || !seconds(value.search_budget_sec)) throw new Error('Thiếu dữ liệu tệp demo.');
  const availableDatasets = Array.isArray(value.available_datasets)
    ? value.available_datasets.map(parseDatasetOption).filter((item): item is ScheduleDemoDatasetOption => item !== undefined)
    : undefined;
  return {
    ...(nonempty(value.dataset_id) ? { dataset_id: value.dataset_id } : {}),
    dataset_name: value.dataset_name,
    order_count: value.order_count,
    package_count: value.package_count,
    search_budget_sec: value.search_budget_sec,
    max_time_sec: seconds(value.max_time_sec) && value.max_time_sec > 0 ? value.max_time_sec : undefined,
    ...(value.stop_mode === 'CONVERGENCE' || value.stop_mode === 'FIXED_CEILING' ? { stop_mode: value.stop_mode } : {}),
    ...(availableDatasets && availableDatasets.length > 0 ? { available_datasets: availableDatasets } : {}),
  };
}

export function parseScheduleDemoJob(value: unknown): ScheduleDemoJob {
  if (!isRecord(value) || !nonempty(value.id) || !Array.isArray(value.candidates)) throw new Error('Lượt tối ưu không hợp lệ.');
  const status = JOB_STATUSES.find(item => item === value.status);
  const progress = parseScheduleDemoProgress(value.progress);
  const candidates = (value.candidates as unknown[]).map((item): ScheduleDemoJob['candidates'][number] => {
    if (!isRecord(item) || !seconds(item.number) || !seconds(item.trip_count) || !seconds(item.driver_count) ||
        !seconds(item.orders_day_one) || !seconds(item.cost_vnd)) throw new Error('Phương án demo không hợp lệ.');
    return { number: item.number, trip_count: item.trip_count, driver_count: item.driver_count,
      orders_day_one: item.orders_day_one, cost_vnd: item.cost_vnd,
      scheduled_order_count: seconds(item.scheduled_order_count) ? item.scheduled_order_count : undefined,
      transfer_order_count: seconds(item.transfer_order_count) ? item.transfer_order_count : undefined,
      comparison_role: item.comparison_role === 'ECONOMY' || item.comparison_role === 'BALANCED' ? item.comparison_role : undefined,
      peak_driving_sec: seconds(item.peak_driving_sec) ? item.peak_driving_sec : undefined,
      p90_driving_sec: seconds(item.p90_driving_sec) ? item.p90_driving_sec : undefined,
      delivered_p90_sec: seconds(item.delivered_p90_sec) ? item.delivered_p90_sec : undefined,
      cost_breakdown: parseDemoCost(item.cost_breakdown), planning_objective: parseDemoObjective(item.planning_objective) };
  });
  if (!status || (status === 'SUCCEEDED' && !candidates.length)) throw new Error('Lượt tối ưu không hợp lệ.');
  return { id: value.id, status, progress, candidates };
}
const isDriver = (item: unknown): item is ScheduleDemoResult['drivers'][number] =>
  isRecord(item) && nonempty(item.id) && nonempty(item.name);
const isOrder = (item: unknown): item is ScheduleDemoOrder =>
  isRecord(item) && nonempty(item.id) && nonempty(item.code) && nonempty(item.destination) &&
  seconds(item.package_count) && item.package_count >= 1 &&
  seconds(item.window_start_sec) && seconds(item.window_end_sec) && item.window_start_sec <= item.window_end_sec &&
  typeof item.is_new === 'boolean' &&
  (item.total_weight_kg === undefined || item.total_weight_kg === null ||
    (typeof item.total_weight_kg === 'number' && Number.isFinite(item.total_weight_kg) && item.total_weight_kg >= 0));

const isNewOrder = (item: unknown): item is ScheduleDemoNewOrder =>
  isRecord(item) && isOrder(item) && nonempty(item.pickup) &&
  Array.isArray(item.packages) && item.packages.length === item.package_count &&
  item.packages.every(pkg => isRecord(pkg) && nonempty(pkg.id) && nonempty(pkg.description) &&
    [pkg.length_cm, pkg.width_cm, pkg.height_cm, pkg.weight_kg].every(
      value => typeof value === 'number' && Number.isFinite(value) && value > 0,
    )) && new Set(item.packages.map(pkg => pkg.id)).size === item.packages.length;

export function parseScheduleDemo(value: unknown): ScheduleDemoResult {
  if (!isRecord(value) || !seconds(value.day) || value.day < 1 || value.day > 7 ||
      !nonempty(value.snapshot_id) ||
      !nonempty(value.dataset_name) || !seconds(value.package_count) ||
      !seconds(value.replan_candidate_count) || !Array.isArray(value.drivers) ||
      !Array.isArray(value.catalog) || !Array.isArray(value.orders) || !Array.isArray(value.completed_order_ids)) {
    throw new Error('Dữ liệu lịch demo không hợp lệ.');
  }
  const drivers = value.drivers as unknown[];
  const orders = value.orders as unknown[];
  const catalog = value.catalog as unknown[];
  const demoNewOrders = value.demo_new_orders ?? [];
  if (!drivers.length || !drivers.every(isDriver) || !orders.length || !orders.every(isOrder) || !catalog.every(isOrder)) {
    throw new Error('Dữ liệu đơn hoặc tài xế mẫu không hợp lệ.');
  }
  if (!Array.isArray(demoNewOrders) || !demoNewOrders.every(isNewOrder)
    || new Set(demoNewOrders.map(item => item.id)).size !== demoNewOrders.length) {
    throw new Error('Danh sách đơn phát sinh demo không hợp lệ.');
  }
  const driverIds = new Set(drivers.map(item => item.id));
  const orderIds = new Set(orders.map(item => item.id));
  const completedIds = new Set(value.completed_order_ids);
  if (drivers.length !== driverIds.size || orders.length !== orderIds.size || catalog.length !== new Set(catalog.map(item => item.id)).size ||
      completedIds.size !== value.completed_order_ids.length ||
      !value.completed_order_ids.every(id => typeof id === 'string' && orderIds.has(id))) {
    throw new Error('Danh sách đơn hoặc tài xế mẫu bị trùng.');
  }
  const pending: unknown = value.pending_order_ids;
  if (value.daily_dispatch === true && (!Array.isArray(pending) || new Set(pending).size !== pending.length ||
      !pending.every(id => typeof id === 'string' && orderIds.has(id) && !completedIds.has(id)))) {
    throw new Error('Danh sách đơn chờ phân của demo không hợp lệ.');
  }

  const orderMap = new Map(orders.map(item => [item.id, item]));

  const finiteCoord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const validLatLngPair = (lat: unknown, lng: unknown): boolean => {
    const latMissing = lat === undefined || lat === null;
    const lngMissing = lng === undefined || lng === null;
    if (latMissing && lngMissing) return true;
    if (latMissing !== lngMissing) return false;
    return finiteCoord(lat) && finiteCoord(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180;
  };
  const optionalSeconds = (v: unknown) => v === undefined || v === null || seconds(v);
  const optionalString = (v: unknown) => v === undefined || v === null || typeof v === 'string';

  const isValidTransferRoleForStop = (role: unknown, stopType: unknown): boolean => {
    if (role === undefined || role === null) return true;
    if (role === 'HANDOFF_OUT') return stopType === 'DELIVERY';
    if (role === 'HANDOFF_IN') return stopType === 'PICKUP';
    return false;
  };

  function readHandoff(item: unknown): item is ScheduleDemoHandoff {
    if (!isRecord(item)) return false;
    if (!nonempty(item.order_id) || !orderIds.has(item.order_id) || !seconds(item.package_count) || item.package_count < 1) return false;
    if (item.package_ids !== undefined) {
      if (!Array.isArray(item.package_ids) || !item.package_ids.every(nonempty)) return false;
      if (new Set(item.package_ids).size !== item.package_ids.length) return false;
      if (item.package_ids.length > 0 && item.package_ids.length !== item.package_count) return false;
    }
    if (!nonempty(item.warehouse_id) || !nonempty(item.warehouse_name) ||
        !finiteCoord(item.warehouse_latitude) || !finiteCoord(item.warehouse_longitude) ||
        !validLatLngPair(item.warehouse_latitude, item.warehouse_longitude)) return false;
    if (!nonempty(item.inbound_route_id) || !nonempty(item.outbound_route_id) ||
        !nonempty(item.inbound_driver_id) || !driverIds.has(item.inbound_driver_id) ||
        !nonempty(item.outbound_driver_id) || !driverIds.has(item.outbound_driver_id)) return false;
    if (!optionalString(item.inbound_vehicle_plate) || !optionalString(item.outbound_vehicle_plate)) return false;
    if (!seconds(item.received_sec) || !seconds(item.ready_sec) ||
        !seconds(item.outbound_pickup_sec) || !seconds(item.delivered_sec)) return false;
    if (item.received_sec > item.ready_sec || item.ready_sec > item.outbound_pickup_sec ||
        item.outbound_pickup_sec > item.delivered_sec) return false;
    if (!optionalSeconds(item.fee_vnd)) return false;
    return true;
  }

  const isRestReason = (v: unknown): v is ScheduleDemoRestReason =>
    v === 'CONTINUOUS_DRIVING' || v === 'DAILY_LIMIT';
  const isTimelineType = (v: unknown): v is ScheduleDemoTimelineSegmentType =>
    v === 'DRIVE' || v === 'WAIT' || v === 'SERVICE' || v === 'REST_CONTINUOUS' || v === 'REST_DAILY';

  function readPlan(plan: unknown): plan is ScheduleDemoPlan {
    if (!isRecord(plan) || !Array.isArray(plan.shifts)) return false;
    if (plan.handoffs !== undefined && (!Array.isArray(plan.handoffs) || !plan.handoffs.every(readHandoff))) return false;
    if (!optionalSeconds(plan.min_inter_trip_rest_sec)) return false;
    const listed = new Set<string>();
    return (plan.shifts as unknown[]).every(shift => {
      if (!isRecord(shift) || !nonempty(shift.id) || !nonempty(shift.driver_id) || !driverIds.has(shift.driver_id) ||
          typeof shift.locked !== 'boolean' || !seconds(shift.onboard_count) || listed.has(shift.id) ||
          !seconds(shift.start_sec) || !seconds(shift.end_sec) || !Array.isArray(shift.deliveries)) return false;
      if (shift.total_driving_sec !== undefined && !seconds(shift.total_driving_sec)) return false;
      if (!optionalSeconds(shift.mandatory_rest_sec)) return false;
      if (!optionalSeconds(shift.total_distance_meters) || !optionalSeconds(shift.cost_vnd)) return false;
      if (!optionalString(shift.vehicle_plate) || !optionalString(shift.depot_name)) return false;
      if (!validLatLngPair(shift.depot_latitude, shift.depot_longitude)) return false;
      const endLocation = shift.end_location;
      if (endLocation != null && (!isRecord(endLocation) || typeof endLocation.name !== 'string' ||
        !finiteCoord(endLocation.latitude) || !finiteCoord(endLocation.longitude) ||
        !validLatLngPair(endLocation.latitude, endLocation.longitude))) return false;
      const packing = shift.packing;
      if (packing != null && (!isRecord(packing) ||
        ![packing.length_cm, packing.width_cm, packing.height_cm].every(value => finiteCoord(value) && value > 0) ||
        !Array.isArray(packing.steps) || !packing.steps.length || !packing.steps.every((step: unknown) =>
          isRecord(step) && typeof step.stop_id === 'string' && typeof step.action_description === 'string' &&
          step.is_valid === true && Array.isArray(step.placed_items) && step.placed_items.every((item: unknown) =>
            isRecord(item) && nonempty(item.item_id) && nonempty(item.order_id) &&
            [item.x, item.y, item.z, item.length_cm, item.width_cm, item.height_cm, item.weight_kg].every(finiteCoord)
          )
        ))) return false;
      listed.add(shift.id);
      const start = shift.start_sec;
      const end = shift.end_sec;
      if (end <= start) return false;
      if (shift.rest_breaks !== undefined) {
        if (!Array.isArray(shift.rest_breaks)) return false;
        const restsValid = (shift.rest_breaks as unknown[]).every(item =>
          isRecord(item) &&
          seconds(item.leg_after_sequence) &&
          isRestReason(item.reason) &&
          seconds(item.start_time_sec) &&
          seconds(item.end_time_sec) &&
          seconds(item.duration_sec) &&
          item.duration_sec > 0 &&
          item.end_time_sec > item.start_time_sec &&
          item.start_time_sec >= start &&
          item.end_time_sec <= end,
        );
        if (!restsValid) return false;
      }
      if (shift.timeline !== undefined) {
        if (!Array.isArray(shift.timeline)) return false;
        const timelineValid = (shift.timeline as unknown[]).every(item =>
          isRecord(item) &&
          isTimelineType(item.type) &&
          seconds(item.leg_after_sequence) &&
          (item.stop_sequence === undefined || item.stop_sequence === null || seconds(item.stop_sequence)) &&
          seconds(item.start_time_sec) &&
          seconds(item.end_time_sec) &&
          item.end_time_sec > item.start_time_sec &&
          item.start_time_sec >= start &&
          item.end_time_sec <= end,
        );
        if (!timelineValid) return false;
      }
      const deliveriesValid = (shift.deliveries as unknown[]).every(delivery => {
        if (!isRecord(delivery) || !nonempty(delivery.order_id) || !orderIds.has(delivery.order_id) ||
            !seconds(delivery.at_sec) || !seconds(delivery.finished_sec) || !seconds(delivery.package_count) || delivery.package_count < 1 ||
            delivery.at_sec < start || delivery.finished_sec < delivery.at_sec || delivery.finished_sec > end) return false;
        return true;
      });
      if (!deliveriesValid) return false;
      if (shift.stops !== undefined) {
        if (!Array.isArray(shift.stops)) return false;
        const stopsValid = (shift.stops as unknown[]).every(stop => {
          if (!isRecord(stop) || (stop.stop_type !== 'PICKUP' && stop.stop_type !== 'DELIVERY') ||
              !nonempty(stop.order_id) || !orderIds.has(stop.order_id) || !nonempty(stop.location_name) ||
              !seconds(stop.at_sec) || !seconds(stop.finished_sec) || !seconds(stop.package_count) || stop.package_count < 1 ||
              !validLatLngPair(stop.latitude, stop.longitude) ||
              !isValidTransferRoleForStop(stop.transfer_role, stop.stop_type) ||
              stop.at_sec < start || stop.finished_sec < stop.at_sec || stop.finished_sec > end) return false;
          return true;
        });
        if (!stopsValid) return false;
      }
      return true;
    });
  }
  if (!readPlan(value.plan)) {
    throw new Error('Phương án demo thiếu lịch giao hợp lệ.');
  }
  const normalizedOrders: ScheduleDemoOrder[] = orders.map(order => ({
    ...order,
    total_weight_kg: typeof order.total_weight_kg === 'number' ? order.total_weight_kg : undefined,
  }));
  const normalizedCatalog: ScheduleDemoOrder[] = catalog.map(order => ({
    ...order,
    total_weight_kg: typeof order.total_weight_kg === 'number' ? order.total_weight_kg : undefined,
  }));
  const normalizedHandoffs: ScheduleDemoHandoff[] | undefined = value.plan.handoffs?.map(handoff => ({
    ...handoff,
    inbound_vehicle_plate: typeof handoff.inbound_vehicle_plate === 'string' && handoff.inbound_vehicle_plate ? handoff.inbound_vehicle_plate : undefined,
    outbound_vehicle_plate: typeof handoff.outbound_vehicle_plate === 'string' && handoff.outbound_vehicle_plate ? handoff.outbound_vehicle_plate : undefined,
    fee_vnd: typeof handoff.fee_vnd === 'number' ? handoff.fee_vnd : undefined,
  }));
  const normalizedShifts: ScheduleDemoShift[] = value.plan.shifts.map(shift => ({
    ...shift,
    total_driving_sec: shift.total_driving_sec ?? 0,
    mandatory_rest_sec: typeof shift.mandatory_rest_sec === 'number' ? shift.mandatory_rest_sec : undefined,
    rest_breaks: shift.rest_breaks ? shift.rest_breaks.map(item => ({ ...item })) : undefined,
    timeline: shift.timeline ? shift.timeline.map(item => ({ ...item })) : undefined,
    total_distance_meters: typeof shift.total_distance_meters === 'number' ? shift.total_distance_meters : undefined,
    cost_vnd: typeof shift.cost_vnd === 'number' ? shift.cost_vnd : undefined,
    cost_breakdown: parseDemoCost(shift.cost_breakdown),
    vehicle_plate: typeof shift.vehicle_plate === 'string' && shift.vehicle_plate ? shift.vehicle_plate : undefined,
    depot_name: typeof shift.depot_name === 'string' && shift.depot_name ? shift.depot_name : undefined,
    depot_latitude: finiteCoord(shift.depot_latitude) ? shift.depot_latitude : undefined,
    depot_longitude: finiteCoord(shift.depot_longitude) ? shift.depot_longitude : undefined,
    end_location: shift.end_location ?? undefined,
    packing: shift.packing ?? undefined,
    stops: shift.stops
      ? shift.stops.map(stop => ({
        ...stop,
        latitude: finiteCoord(stop.latitude) ? stop.latitude : undefined,
        longitude: finiteCoord(stop.longitude) ? stop.longitude : undefined,
        transfer_role: stop.transfer_role === 'HANDOFF_OUT' || stop.transfer_role === 'HANDOFF_IN' ? stop.transfer_role : undefined,
      }))
      : shift.deliveries.map(delivery => ({
        stop_type: 'DELIVERY' as const,
        order_id: delivery.order_id,
        location_name: orderMap.get(delivery.order_id)?.destination ?? delivery.order_id,
        at_sec: delivery.at_sec,
        finished_sec: delivery.finished_sec,
        package_count: delivery.package_count,
      })),
  }));
  // Only deliveries to the customer count. A handoff at a hub is not a second part.
  const deliveries = new Map<string, { shift: ScheduleDemoShift; stop: ScheduleDemoStop }[]>();
  for (const shift of normalizedShifts) {
    for (const stop of shift.stops ?? []) {
      delete stop.splitPart;
      if (stop.stop_type !== 'DELIVERY' || stop.transfer_role) continue;
      const parts = deliveries.get(stop.order_id) ?? [];
      parts.push({ shift, stop });
      deliveries.set(stop.order_id, parts);
    }
  }
  for (const parts of deliveries.values()) {
    if (new Set(parts.map(p => p.shift.id)).size < 2) continue;
    parts.sort((a, b) => a.stop.finished_sec - b.stop.finished_sec ||
      a.stop.at_sec - b.stop.at_sec || (a.shift.vehicle_plate ?? '').localeCompare(b.shift.vehicle_plate ?? '', 'vi') ||
      a.shift.id.localeCompare(b.shift.id));
    parts.forEach(({ shift, stop }, i) => {
      const splitPart = {
        index: i + 1, total: parts.length,
        otherVehicles: parts.flatMap(p => p.shift !== shift && p.shift.vehicle_plate ? [p.shift.vehicle_plate] : []),
      };
      stop.splitPart = splitPart;
      const pickup = shift.stops?.find(s => s.stop_type === 'PICKUP' && s.order_id === stop.order_id && !s.splitPart);
      if (pickup) pickup.splitPart = splitPart;
    });
  }
  return { day: value.day, snapshot_id: value.snapshot_id,
    ...(nonempty(value.dataset_id) ? { dataset_id: value.dataset_id } : {}),
    dataset_name: value.dataset_name, package_count: value.package_count,
    replan_candidate_count: value.replan_candidate_count, drivers,
    orders: normalizedOrders, catalog: normalizedCatalog, demo_new_orders: demoNewOrders,
    plan: {
      shifts: normalizedShifts,
      ...(normalizedHandoffs ? { handoffs: normalizedHandoffs } : {}),
      ...(typeof value.plan.min_inter_trip_rest_sec === 'number'
        ? { min_inter_trip_rest_sec: value.plan.min_inter_trip_rest_sec }
        : {}),
    },
    completed_order_ids: value.completed_order_ids,
    ...(value.daily_dispatch === true ? { daily_dispatch: true,
      pending_order_ids: normalizedOrders.filter(order => Array.isArray(pending) && pending.includes(order.id)).map(order => order.id),
      dispatch_status: DISPATCH_STATUSES.find(status => status === value.dispatch_status) } : {}) };
}
