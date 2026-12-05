export interface ScheduleDemoOrder {
  id: string;
  code: string;
  destination: string;
  window_start_sec: number;
  window_end_sec: number;
  is_new: boolean;
  package_count: number;
}

export interface ScheduleDemoStop {
  stop_type: 'PICKUP' | 'DELIVERY';
  order_id: string;
  location_name: string;
  at_sec: number;
  finished_sec: number;
  package_count: number;
  latitude?: number;
  longitude?: number;
}

export interface ScheduleDemoShift {
  id: string;
  driver_id: string;
  start_sec: number;
  end_sec: number;
  total_driving_sec?: number;
  total_distance_meters?: number;
  cost_vnd?: number;
  cost_breakdown?: DemoCost;
  vehicle_plate?: string;
  depot_name?: string;
  depot_latitude?: number;
  depot_longitude?: number;
  stops?: ScheduleDemoStop[];
  deliveries: { order_id: string; at_sec: number; finished_sec: number; package_count: number }[];
  locked: boolean;
  onboard_count: number;
}

export interface ScheduleDemoPlan {
  shifts: ScheduleDemoShift[];
}

export interface ScheduleDemoResult {
  day: number;
  snapshot_id: string;
  dataset_name: string;
  package_count: number;
  replan_candidate_count: number;
  drivers: { id: string; name: string }[];
  orders: ScheduleDemoOrder[];
  catalog: ScheduleDemoOrder[];
  plan: ScheduleDemoPlan;
  completed_order_ids: string[];
  daily_dispatch?: boolean;
  pending_order_ids?: string[];
  dispatch_status?: typeof DISPATCH_STATUSES[number];
}

const DISPATCH_STATUSES = ['TIMEOUT', 'NO_COMPLETE_PLAN', 'NO_AVAILABLE_CREW'] as const;

export interface ScheduleDemoStep {
  day: number;
  previousSnapshotId: string;
  addedOrderIds: string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const seconds = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

export interface ScheduleDemoInput {
  dataset_name: string;
  order_count: number;
  package_count: number;
  search_budget_sec: number;
}

const JOB_STATUSES = ['RUNNING', 'SUCCEEDED', 'CANCEL_REQUESTED', 'CANCELLED', 'TIMEOUT', 'NO_COMPLETE_PLAN', 'FAILED'] as const;

export const demoCostLabels = {
  base_fuel_cost_vnd: 'Nhiên liệu cơ bản',
  load_fuel_surcharge_vnd: 'Nhiên liệu tăng thêm theo tải',
  vehicle_fixed_cost_vnd: 'Chi phí cố định của xe',
  driver_fixed_salary_allocation_vnd: 'Lương cố định phân bổ theo chuyến',
  driver_trip_pay_vnd: 'Tiền công theo chuyến và quãng đường',
  toll_cost_vnd: 'Phí đường bộ',
  overnight_allowance_vnd: 'Phụ cấp nghỉ đêm',
  cargo_holding_cost_vnd: 'Chi phí giữ hàng trên xe',
  late_delivery_penalty_vnd: 'Phạt giao trễ tính vào chi phí',
  weight_balance_penalty_vnd: 'Điểm phạt mất cân bằng tải quy đổi',
};

export type DemoCost = Partial<Record<keyof typeof demoCostLabels, number>>;
type DemoObjective = { driver_idle_salary_allocation_vnd: number; operational_late_penalty_vnd: number; selection_score_vnd: number };

function parseDemoCost(value: unknown): DemoCost | undefined {
  if (!isRecord(value)) return undefined;
  const entries = Object.keys(demoCostLabels).map(key => [key, value[key]]);
  return entries.every(([, amount]) => seconds(amount)) ? Object.fromEntries(entries) : undefined;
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
  candidates: { number: number; trip_count: number; driver_count: number; orders_day_one: number; cost_vnd: number;
    scheduled_order_count?: number; cost_breakdown?: DemoCost; planning_objective?: DemoObjective }[];
}

export function parseScheduleDemoReplanJob(value: unknown) {
  if (!isRecord(value) || !nonempty(value.id)) throw new Error('Lượt tối ưu lại không hợp lệ.');
  if (value.status === 'RUNNING') return { id: value.id, status: 'RUNNING' as const };
  if (value.status === 'SUCCEEDED') return { id: value.id, status: 'SUCCEEDED' as const, result: parseScheduleDemo(value.result) };
  throw new Error('Trạng thái tối ưu lại không hợp lệ.');
}

export function parseScheduleDemoInput(value: unknown): ScheduleDemoInput {
  if (!isRecord(value) || !nonempty(value.dataset_name) || !seconds(value.order_count) ||
      !seconds(value.package_count) || !seconds(value.search_budget_sec)) throw new Error('Thiếu dữ liệu tệp demo.');
  return { dataset_name: value.dataset_name, order_count: value.order_count,
    package_count: value.package_count, search_budget_sec: value.search_budget_sec };
}

export function parseScheduleDemoJob(value: unknown): ScheduleDemoJob {
  if (!isRecord(value) || !nonempty(value.id) || !Array.isArray(value.candidates)) throw new Error('Lượt tối ưu không hợp lệ.');
  const status = JOB_STATUSES.find(item => item === value.status);
  const candidates = (value.candidates as unknown[]).map(item => {
    if (!isRecord(item) || !seconds(item.number) || !seconds(item.trip_count) || !seconds(item.driver_count) ||
        !seconds(item.orders_day_one) || !seconds(item.cost_vnd)) throw new Error('Phương án demo không hợp lệ.');
    return { number: item.number, trip_count: item.trip_count, driver_count: item.driver_count,
      orders_day_one: item.orders_day_one, cost_vnd: item.cost_vnd,
      scheduled_order_count: seconds(item.scheduled_order_count) ? item.scheduled_order_count : undefined,
      cost_breakdown: parseDemoCost(item.cost_breakdown), planning_objective: parseDemoObjective(item.planning_objective) };
  });
  if (!status || (status === 'SUCCEEDED' && !candidates.length)) throw new Error('Lượt tối ưu không hợp lệ.');
  return { id: value.id, status, candidates };
}
const isDriver = (item: unknown): item is ScheduleDemoResult['drivers'][number] =>
  isRecord(item) && nonempty(item.id) && nonempty(item.name);
const isOrder = (item: unknown): item is ScheduleDemoOrder =>
  isRecord(item) && nonempty(item.id) && nonempty(item.code) && nonempty(item.destination) && seconds(item.package_count) &&
  seconds(item.window_start_sec) && seconds(item.window_end_sec) && item.window_start_sec <= item.window_end_sec &&
  typeof item.is_new === 'boolean';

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
  if (!drivers.length || !drivers.every(isDriver) || !orders.length || !orders.every(isOrder) || !catalog.every(isOrder)) {
    throw new Error('Dữ liệu đơn hoặc tài xế mẫu không hợp lệ.');
  }
  const driverIds = new Set(drivers.map(item => item.id));
  const orderIds = new Set(orders.map(item => item.id));
  if (drivers.length !== driverIds.size || orders.length !== orderIds.size || catalog.length !== new Set(catalog.map(item => item.id)).size ||
      !value.completed_order_ids.every(id => orderIds.has(id))) throw new Error('Danh sách đơn hoặc tài xế mẫu bị trùng.');
  const pending: unknown = value.pending_order_ids;
  const completedIds = new Set(value.completed_order_ids);
  if (value.daily_dispatch === true && (!Array.isArray(pending) || new Set(pending).size !== pending.length ||
      !pending.every(id => typeof id === 'string' && orderIds.has(id) && !completedIds.has(id)))) {
    throw new Error('Danh sách đơn chờ phân của demo không hợp lệ.');
  }

  const orderMap = new Map(orders.map(item => [item.id, item]));

  const finiteCoord = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const optionalNumber = (v: unknown) => v === undefined || v === null || finiteCoord(v);
  const optionalSeconds = (v: unknown) => v === undefined || v === null || seconds(v);
  const optionalString = (v: unknown) => v === undefined || v === null || typeof v === 'string';

  function readPlan(plan: unknown): plan is ScheduleDemoPlan {
    if (!isRecord(plan) || !Array.isArray(plan.shifts)) return false;
    const listed = new Set<string>();
    return (plan.shifts as unknown[]).every(shift => {
      if (!isRecord(shift) || !nonempty(shift.id) || !nonempty(shift.driver_id) || !driverIds.has(shift.driver_id) ||
          typeof shift.locked !== 'boolean' || !seconds(shift.onboard_count) || listed.has(shift.id) ||
          !seconds(shift.start_sec) || !seconds(shift.end_sec) || !Array.isArray(shift.deliveries)) return false;
      if (shift.total_driving_sec !== undefined && !seconds(shift.total_driving_sec)) return false;
      if (!optionalSeconds(shift.total_distance_meters) || !optionalSeconds(shift.cost_vnd)) return false;
      if (!optionalString(shift.vehicle_plate) || !optionalString(shift.depot_name)) return false;
      if (!optionalNumber(shift.depot_latitude) || !optionalNumber(shift.depot_longitude)) return false;
      listed.add(shift.id);
      const start = shift.start_sec;
      const end = shift.end_sec;
      if (end <= start) return false;
      const deliveriesValid = (shift.deliveries as unknown[]).every(delivery => {
        if (!isRecord(delivery) || !nonempty(delivery.order_id) || !orderIds.has(delivery.order_id) ||
            !seconds(delivery.at_sec) || !seconds(delivery.finished_sec) || !seconds(delivery.package_count) ||
            delivery.at_sec < start || delivery.finished_sec < delivery.at_sec || delivery.finished_sec > end) return false;
        return true;
      });
      if (!deliveriesValid) return false;
      if (shift.stops !== undefined) {
        if (!Array.isArray(shift.stops)) return false;
        const stopsValid = (shift.stops as unknown[]).every(stop => {
          if (!isRecord(stop) || (stop.stop_type !== 'PICKUP' && stop.stop_type !== 'DELIVERY') ||
              !nonempty(stop.order_id) || !orderIds.has(stop.order_id) || !nonempty(stop.location_name) ||
              !seconds(stop.at_sec) || !seconds(stop.finished_sec) || !seconds(stop.package_count) ||
              !optionalNumber(stop.latitude) || !optionalNumber(stop.longitude) ||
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
  const normalizedShifts: ScheduleDemoShift[] = value.plan.shifts.map(shift => ({
    ...shift,
    total_driving_sec: shift.total_driving_sec ?? 0,
    total_distance_meters: typeof shift.total_distance_meters === 'number' ? shift.total_distance_meters : undefined,
    cost_vnd: typeof shift.cost_vnd === 'number' ? shift.cost_vnd : undefined,
    cost_breakdown: parseDemoCost(shift.cost_breakdown),
    vehicle_plate: typeof shift.vehicle_plate === 'string' && shift.vehicle_plate ? shift.vehicle_plate : undefined,
    depot_name: typeof shift.depot_name === 'string' && shift.depot_name ? shift.depot_name : undefined,
    depot_latitude: finiteCoord(shift.depot_latitude) ? shift.depot_latitude : undefined,
    depot_longitude: finiteCoord(shift.depot_longitude) ? shift.depot_longitude : undefined,
    stops: shift.stops
      ? shift.stops.map(stop => ({
        ...stop,
        latitude: finiteCoord(stop.latitude) ? stop.latitude : undefined,
        longitude: finiteCoord(stop.longitude) ? stop.longitude : undefined,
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
  return { day: value.day, snapshot_id: value.snapshot_id,
    dataset_name: value.dataset_name, package_count: value.package_count,
    replan_candidate_count: value.replan_candidate_count, drivers, orders, catalog,
    plan: { shifts: normalizedShifts },
    completed_order_ids: value.completed_order_ids,
    ...(value.daily_dispatch === true ? { daily_dispatch: true,
      pending_order_ids: orders.filter(order => Array.isArray(pending) && pending.includes(order.id)).map(order => order.id),
      dispatch_status: DISPATCH_STATUSES.find(status => status === value.dispatch_status) } : {}) };
}
