export type OptimizerStop = {
  sequence: number;
  location_id: string;
  location_name: string;
  stop_type: 'PICKUP' | 'DELIVERY';
  order_id: string;
  allocation_id: string;
  order_stop_id: string;
  hub_location_id?: string | null;
  latitude: number;
  longitude: number;
  arrival_time_sec: number;
  departure_time_sec: number;
  travel_time_sec?: number;
  waiting_time_sec?: number;
  service_time_sec?: number;
  items_loaded: string[];
  items_unloaded: string[];
  current_weight_kg: number;
};

export type OptimizerWeightBalanceMetrics = {
  total_weight_kg: number;
  cg_x_cm: number;
  cg_y_cm: number;
  cg_x_percent: number;
  cg_y_percent: number;
  lateral_offset_cm: number;
  longitudinal_offset_cm: number;
  lateral_imbalance_percent: number;
  longitudinal_imbalance_percent: number;
  left_weight_kg: number;
  right_weight_kg: number;
  front_weight_kg: number;
  rear_weight_kg: number;
  status: 'EMPTY' | 'BALANCED' | 'MODERATE' | 'IMBALANCED';
};

export type OptimizerTimelineSegment = {
  type: 'DRIVE' | 'WAIT' | 'SERVICE' | 'REST_CONTINUOUS' | 'REST_DAILY';
  leg_after_sequence: number;
  stop_sequence: number | null;
  start_time_sec: number;
  end_time_sec: number;
};

type OptimizerAccessPath = {
  item_id: string;
  is_clear: boolean;
  points: Array<{ x: number; y: number; z?: number }>;
  blocker_item_ids: string[];
};

export type OptimizedRouteResult = {
  managing_branch_id?: string;
  route_id: string;
  vehicle_id: string;
  service_day_index: number;
  start_time_sec: number;
  end_time_sec: number;
  plate_number: string;
  vehicle_length_cm: number;
  vehicle_width_cm: number;
  vehicle_height_cm?: number;
  driver_id?: string;
  driver_name?: string;
  driver_license_class?: string;
  total_distance_km: number;
  total_duration_minutes: number;
  return_travel_time_sec?: number;
  return_waiting_time_sec?: number;
  mandatory_rest_sec?: number;
  total_driving_sec?: number;
  timeline?: OptimizerTimelineSegment[] | null;
  rest_breaks?: Array<{
    leg_after_sequence: number;
    reason: 'CONTINUOUS_DRIVING' | 'DAILY_LIMIT';
    start_time_sec: number;
    end_time_sec: number;
    duration_sec: number;
  }>;
  province_hops?: string[];
  depot?: {
    id: string;
    name: string;
    latitude: number;
    longitude: number;
    province_code?: string | null;
    province_name?: string | null;
    warehouse_role?: string | null;
  };
  end_location?: OptimizedRouteResult['depot'] | null;
  stops: OptimizerStop[];
  spatial_validation: {
    demo_stacking?: {
      max_tiers: number;
      lift_clearance_cm: number;
      owner_mode?: 'SAME_CUSTOMER' | 'ANY_CUSTOMER';
      max_top_load_percent?: number;
      enforce_weight_balance?: boolean;
      max_lateral_imbalance_percent?: number | null;
      max_longitudinal_imbalance_percent?: number | null;
    } | null;
    is_valid: boolean;
    violation_code?: string;
    violation_scenario?: string;
    error_message?: string;
    max_weight_kg: number;
    max_area_cm2: number;
    max_lateral_imbalance_percent?: number | null;
    step_states: Array<{
      step_index: number;
      stop_id: string;
      stop_type: string;
      action_description: string;
      placed_items: Array<{
        item_id: string;
        order_id: string;
        x: number;
        y: number;
        length_cm: number;
        width_cm: number;
        height_cm: number;
        weight_kg: number;
        z?: number;
        support_item_id?: string | null;
        cargo_kind?: 'UNCLASSIFIED' | 'STANDARD' | 'FRAGILE' | null;
        no_top_load_requested?: boolean | null;
        floor_rotation_locked?: boolean | null;
      }>;
      current_weight_kg: number;
      current_occupied_area_cm2: number;
      floor_area_cm2: number;
      weight_utilization_percent: number;
      area_utilization_percent: number;
      weight_balance?: OptimizerWeightBalanceMetrics | null;
      is_valid: boolean;
      unload_sequence?: string[];
      package_access_paths: OptimizerAccessPath[];
      unload_paths?: OptimizerAccessPath[];
      error_code?: string;
      error_message?: string;
    }>;
  };
  cost: {
    base_fuel_cost_vnd: number;
    load_fuel_surcharge_vnd: number;
    fuel_cost_vnd: number;
    cargo_holding_cost_vnd: number;
    late_delivery_penalty_vnd: number;
    cargo_distance_ton_km: number;
    cargo_time_ton_hours: number;
    vehicle_fixed_cost_vnd: number;
    driver_fixed_salary_allocation_vnd: number;
    driver_trip_pay_vnd: number;
    toll_cost_vnd?: number;
    overnight_allowance_vnd?: number;
    weight_balance_penalty_vnd?: number;
    transfer_fee_vnd?: number;
    split_fee_vnd?: number;
    total_cost_vnd: number;
  };
  route_geometry?: { type: string; coordinates: number[][] };
};

export type BenchmarkMetric = {
  method_name: string;
  description: string;
  total_cost_vnd: number;
  total_distance_km: number;
  total_duration_minutes: number;
  vehicles_used: number;
  fuel_cost_vnd: number;
  vehicle_fixed_cost_vnd: number;
  driver_cost_vnd: number;
  cargo_holding_cost_vnd: number;
  late_delivery_penalty_vnd: number;
  planning_span_days?: number;
  physical_vehicle_count?: number;
  driver_calendar_salary_vnd?: number;
  driver_idle_salary_allocation_vnd?: number;
  operational_late_penalty_vnd?: number;
  selection_score_vnd?: number;
  is_feasible: boolean;
  violations: string[];
  routes?: OptimizedRouteResult[];
};

export type BenchmarkComparison = {
  or_tools: BenchmarkMetric;
  direct_dedicated: BenchmarkMetric;
  savings_vs_direct_vnd: number | null;
  savings_vs_direct_percent: number | null;
};

export type CandidateCostBreakdown = {
  fuelCostVnd: number;
  vehicleFixedCostVnd: number;
  driverCostVnd: number;
  cargoHoldingCostVnd: number;
  lateDeliveryPenaltyVnd: number;
  tollCostVnd?: number;
  overnightAllowanceVnd?: number;
  weightBalancePenaltyVnd?: number;
  transferFeeVnd?: number;
  splitFeeVnd?: number;
};

export type TransferHandoffResult = {
  order_id: string;
  package_count?: number;
  package_ids: string[];
  warehouse_id: string;
  warehouse_name?: string;
  warehouse_latitude?: number;
  warehouse_longitude?: number;
  inbound_route_id?: string;
  outbound_route_id?: string;
  inbound_driver_id?: string;
  outbound_driver_id?: string;
  inbound_vehicle_plate?: string | null;
  outbound_vehicle_plate?: string | null;
  inbound_allocation_id: string;
  outbound_allocation_id: string;
  received_sec: number;
  ready_sec: number;
  outbound_pickup_sec: number;
  delivered_sec?: number;
  fee_vnd?: number;
};

export type RollingDispatchSummary = {
  readyOrderCount: number;
  estimatedOrderCount: number;
  candidateOrderCount: number;
  scheduledOrderCount: number;
  deferredOrders: FleetOptimizationResult['unassigned_orders'];
  outsideCandidateCount: number;
  deferredLatePenaltyEstimateVnd: number;
};

export type FleetOptimizationResult = {
  package_contract_version?: string;
  job_id: string;
  status: 'SUCCESS' | 'PARTIAL' | 'INFEASIBLE' | 'TIMEOUT' | 'ERROR';
  routes: OptimizedRouteResult[];
  unassigned_orders: Array<{
    order_id: string;
    order_number: string;
    reason_code: string;
    reason_message: string;
  }>;
  transfer_handoffs?: TransferHandoffResult[];
  total_distance_km: number;
  total_duration_minutes: number;
  total_cost_vnd: number;
  rolling_dispatch?: RollingDispatchSummary;
  active_trip_suffixes?: {
    plans: Array<{ tripNumber: string; anchorAddress: string; deliveryStopCount: number; savedDistanceKm: number }>;
    unavailableCount: number;
  };
  remaining_replan?: {
    replacedTripCount: number;
    replannedOrderCount: number;
    newOrderCount: number;
    previousDistanceKm: number;
  };
  deferred_late_penalty_estimate_vnd?: number | null;
  planning_objective?: {
    planning_span_days: number;
    operating_cost_vnd: number;
    driver_active_salary_allocation_vnd: number;
    departure_day_work_sec?: number | null;
    departure_day_driver_count?: number | null;
    departure_day_deliveries?: number;
    estimated_late_order_count?: number | null;
    estimated_late_penalty_vnd?: number | null;
    driver_calendar_salary_vnd: number;
    driver_idle_salary_allocation_vnd: number;
    operational_late_penalty_vnd: number;
    out_of_region_order_count?: number;
    out_of_region_guidance_vnd?: number;
    selection_score_vnd: number;
    extra_order_trips?: number;
    split_order_count?: number;
    max_trips_per_order?: number;
    extra_request_trips?: number;
    active_route_count?: number;
    physical_vehicle_count?: number;
    delivery_visit_count?: number;
  };
  benchmarks?: BenchmarkComparison | null;
  diagnostics: string[];
};

export type FleetOptimizationCandidateResult = {
  rank: number;
  search_strategy: string;
  solver_objective: number;
  is_best_found: boolean;
  comparison_role?: 'ECONOMY' | 'BALANCED' | null;
  peak_driving_sec?: number | null;
  p90_driving_sec?: number | null;
  delivered_p90_sec?: number | null;
  result: FleetOptimizationResult;
};

type DemoTransferHandoff = {
  order_id: string;
  package_ids: string[];
  warehouse_id: string;
  inbound_allocation_id: string;
  outbound_allocation_id: string;
  received_sec: number;
  ready_sec: number;
  outbound_pickup_sec: number;
};

type DemoTransferSchedule = {
  plan: FleetOptimizationResult;
  handoffs: DemoTransferHandoff[];
};

export type FleetOptimizationBatchResult = {
  job_id: string;
  solver_run_count: number;
  fully_served_candidate_count: number;
  candidates: FleetOptimizationCandidateResult[];
  diagnostics?: string[];
  rank_by_objective_first?: boolean;
  no_plan_status?: "TIMEOUT" | "NO_COMPLETE_PLAN" | null;
  stop_reason?: string | null;
  convergence_progress?: {
    phase?: string;
    elapsed_sec?: number;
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
    initial_operating_cost_vnd?: number | null;
    lowest_operating_cost_vnd?: number | null;
    served_count?: number;
    candidate_count?: number;
    last_improved_at?: number | null;
    last_improved_sec_ago?: number | null;
    has_verified_solution?: boolean;
    last_reset_reason?: string | null;
    stop_reason?: string | null;
    score_history?: Array<{
      cycle: number;
      elapsed_sec: number;
      best_score?: number | null;
      operating_cost_vnd?: number | null;
      served_count?: number;
    }>;
  } | null;
  transfer_comparison?: {
    direct_cost_vnd: number;
    selected_cost_vnd: number;
    handoff_count: number;
    transferred_package_count: number;
    schedule?: DemoTransferSchedule | null;
  } | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Normalizes a persisted or SQL-projected cost breakdown object into camelCase fields.
 * Requires the three core route cost components to distinguish unknown data from zero.
 */
export function parseCandidateCostBreakdown(
  raw: unknown,
): CandidateCostBreakdown | undefined {
  if (!isRecord(raw)) return undefined;
  const fuel = raw.fuelCostVnd ?? raw.fuel_cost_vnd;
  const fixed = raw.vehicleFixedCostVnd ?? raw.vehicle_fixed_cost_vnd;
  const driver = raw.driverCostVnd ?? raw.driver_cost_vnd;
  if (!isFiniteNumber(fuel) || !isFiniteNumber(fixed) || !isFiniteNumber(driver)) {
    return undefined;
  }
  const holding = raw.cargoHoldingCostVnd ?? raw.cargo_holding_cost_vnd;
  const latePenalty = raw.lateDeliveryPenaltyVnd ?? raw.late_delivery_penalty_vnd;
  const toll = raw.tollCostVnd ?? raw.toll_cost_vnd;
  const overnight = raw.overnightAllowanceVnd ?? raw.overnight_allowance_vnd;
  const weightBalance = raw.weightBalancePenaltyVnd ?? raw.weight_balance_penalty_vnd;
  const transferFee = raw.transferFeeVnd ?? raw.transfer_fee_vnd;
  const splitFee = raw.splitFeeVnd ?? raw.split_fee_vnd;
  return {
    fuelCostVnd: fuel,
    vehicleFixedCostVnd: fixed,
    driverCostVnd: driver,
    cargoHoldingCostVnd: isFiniteNumber(holding) ? holding : 0,
    lateDeliveryPenaltyVnd: isFiniteNumber(latePenalty) ? latePenalty : 0,
    ...(isFiniteNumber(toll) ? { tollCostVnd: toll } : {}),
    ...(isFiniteNumber(overnight) ? { overnightAllowanceVnd: overnight } : {}),
    ...(isFiniteNumber(weightBalance) ? { weightBalancePenaltyVnd: weightBalance } : {}),
    ...(isFiniteNumber(transferFee) && transferFee > 0 ? { transferFeeVnd: transferFee } : {}),
    ...(isFiniteNumber(splitFee) && splitFee > 0 ? { splitFeeVnd: splitFee } : {}),
  };
}

/**
 * Extracts route operating cost components from an optimization result,
 * preferring the optimizer benchmark metric and falling back to route-level costs.
 */
export function extractCandidateCostBreakdown(
  result: Pick<Partial<FleetOptimizationResult>, 'benchmarks' | 'routes'> | null | undefined,
): CandidateCostBreakdown | undefined {
  if (!result) return undefined;
  const fromBenchmark = parseCandidateCostBreakdown(result.benchmarks?.or_tools);
  if (fromBenchmark) {
    if (Array.isArray(result.routes) && result.routes.length > 0) {
      let tollCostVnd = 0;
      let overnightAllowanceVnd = 0;
      let weightBalancePenaltyVnd = 0;
      let transferFeeVnd = 0;
      let splitFeeVnd = 0;
      let hasRouteCost = false;
      for (const route of result.routes) {
        if (!route?.cost || typeof route.cost !== 'object') continue;
        hasRouteCost = true;
        tollCostVnd += Number(route.cost.toll_cost_vnd ?? 0);
        overnightAllowanceVnd += Number(route.cost.overnight_allowance_vnd ?? 0);
        weightBalancePenaltyVnd += Number(route.cost.weight_balance_penalty_vnd ?? 0);
        transferFeeVnd += Number(route.cost.transfer_fee_vnd ?? 0);
        splitFeeVnd += Number(route.cost.split_fee_vnd ?? 0);
      }
      if (hasRouteCost) {
        return {
          ...fromBenchmark,
          tollCostVnd: fromBenchmark.tollCostVnd ?? tollCostVnd,
          overnightAllowanceVnd: fromBenchmark.overnightAllowanceVnd ?? overnightAllowanceVnd,
          weightBalancePenaltyVnd: fromBenchmark.weightBalancePenaltyVnd ?? weightBalancePenaltyVnd,
          ...(transferFeeVnd > 0 || fromBenchmark.transferFeeVnd ? { transferFeeVnd: fromBenchmark.transferFeeVnd ?? transferFeeVnd } : {}),
          ...(splitFeeVnd > 0 || fromBenchmark.splitFeeVnd ? { splitFeeVnd: fromBenchmark.splitFeeVnd ?? splitFeeVnd } : {}),
        };
      }
    }
    return fromBenchmark;
  }
  if (!Array.isArray(result.routes) || result.routes.length === 0) {
    return undefined;
  }
  let fuelCostVnd = 0;
  let vehicleFixedCostVnd = 0;
  let driverCostVnd = 0;
  let cargoHoldingCostVnd = 0;
  let lateDeliveryPenaltyVnd = 0;
  let tollCostVnd = 0;
  let overnightAllowanceVnd = 0;
  let weightBalancePenaltyVnd = 0;
  let transferFeeVnd = 0;
  let splitFeeVnd = 0;
  let hasAnyRouteCost = false;
  for (const route of result.routes) {
    if (!route?.cost || typeof route.cost !== 'object') continue;
    const {
      fuel_cost_vnd: fuel,
      vehicle_fixed_cost_vnd: fixed,
      driver_fixed_salary_allocation_vnd: fixedSalary,
      driver_trip_pay_vnd: tripPay,
      cargo_holding_cost_vnd: holding,
      late_delivery_penalty_vnd: latePenalty,
      toll_cost_vnd: toll,
      overnight_allowance_vnd: overnight,
      weight_balance_penalty_vnd: weightBalance,
      transfer_fee_vnd: transferFee,
      split_fee_vnd: splitFee,
    } = route.cost;
    if (!isFiniteNumber(fuel) || !isFiniteNumber(fixed)) continue;
    hasAnyRouteCost = true;
    fuelCostVnd += fuel;
    vehicleFixedCostVnd += fixed;
    driverCostVnd +=
      (isFiniteNumber(fixedSalary) ? fixedSalary : 0) +
      (isFiniteNumber(tripPay) ? tripPay : 0);
    cargoHoldingCostVnd += isFiniteNumber(holding) ? holding : 0;
    lateDeliveryPenaltyVnd += isFiniteNumber(latePenalty) ? latePenalty : 0;
    tollCostVnd += isFiniteNumber(toll) ? toll : 0;
    overnightAllowanceVnd += isFiniteNumber(overnight) ? overnight : 0;
    weightBalancePenaltyVnd += isFiniteNumber(weightBalance) ? weightBalance : 0;
    transferFeeVnd += isFiniteNumber(transferFee) ? transferFee : 0;
    splitFeeVnd += isFiniteNumber(splitFee) ? splitFee : 0;
  }
  if (!hasAnyRouteCost) return undefined;
  return {
    fuelCostVnd,
    vehicleFixedCostVnd,
    driverCostVnd,
    cargoHoldingCostVnd,
    lateDeliveryPenaltyVnd,
    tollCostVnd,
    overnightAllowanceVnd,
    weightBalancePenaltyVnd,
    ...(transferFeeVnd > 0 ? { transferFeeVnd } : {}),
    ...(splitFeeVnd > 0 ? { splitFeeVnd } : {}),
  };
}

const VALID_WEIGHT_BALANCE_STATUSES = new Set([
  'EMPTY',
  'BALANCED',
  'MODERATE',
  'IMBALANCED',
]);
const VALID_CARGO_KINDS = new Set(['UNCLASSIFIED', 'STANDARD', 'FRAGILE']);

function assertWeightBalanceMetrics(value: unknown) {
  if (!isRecord(value)) {
    throw new Error('Optimizer trả spatial step.weight_balance không hợp lệ');
  }
  for (const field of [
    'total_weight_kg',
    'cg_x_cm',
    'cg_y_cm',
    'cg_x_percent',
    'cg_y_percent',
    'lateral_imbalance_percent',
    'longitudinal_imbalance_percent',
    'left_weight_kg',
    'right_weight_kg',
    'front_weight_kg',
    'rear_weight_kg',
  ]) {
    if (!isFiniteNumber(value[field]) || Number(value[field]) < 0) {
      throw new Error(`Optimizer trả weight_balance.${field} không hợp lệ`);
    }
  }
  for (const signedField of ['lateral_offset_cm', 'longitudinal_offset_cm']) {
    if (!isFiniteNumber(value[signedField])) {
      throw new Error(`Optimizer trả weight_balance.${signedField} không hợp lệ`);
    }
  }
  if (
    typeof value.status !== 'string' ||
    !VALID_WEIGHT_BALANCE_STATUSES.has(value.status)
  ) {
    throw new Error('Optimizer trả weight_balance.status không hợp lệ');
  }
}

export function assertFleetOptimizationResult(
  value: unknown,
): asserts value is FleetOptimizationResult {
  if (!isRecord(value)) throw new Error('Optimizer response phải là object');
  const validStatuses = ['SUCCESS', 'PARTIAL', 'INFEASIBLE', 'TIMEOUT', 'ERROR'];
  if (typeof value.job_id !== 'string' || !validStatuses.includes(String(value.status))) {
    throw new Error('Optimizer response thiếu job_id/status hợp lệ');
  }
  if (!Array.isArray(value.routes) || !Array.isArray(value.unassigned_orders)) {
    throw new Error('Optimizer response thiếu routes/unassigned_orders');
  }
  for (const field of [
    'total_distance_km',
    'total_duration_minutes',
    'total_cost_vnd',
  ]) {
    if (!isFiniteNumber(value[field]) || Number(value[field]) < 0) {
      throw new Error(`Optimizer response có ${field} không hợp lệ`);
    }
  }
  if (
    !Array.isArray(value.diagnostics) ||
    !value.diagnostics.every((item) => typeof item === 'string')
  ) {
    throw new Error('Optimizer response thiếu diagnostics hợp lệ');
  }
  if (value.planning_objective !== undefined) {
    if (!isRecord(value.planning_objective)) {
      throw new Error('Optimizer planning_objective phải là object');
    }
    for (const field of [
      'planning_span_days',
      'operating_cost_vnd',
      'driver_active_salary_allocation_vnd',
      'driver_calendar_salary_vnd',
      'driver_idle_salary_allocation_vnd',
      'operational_late_penalty_vnd',
      'selection_score_vnd',
    ]) {
      const fieldValue = value.planning_objective[field];
      if (!Number.isInteger(fieldValue) || Number(fieldValue) < 0) {
        throw new Error(`Optimizer planning_objective.${field} không hợp lệ`);
      }
    }
    if (
      Number(value.planning_objective.operating_cost_vnd) !==
      Number(value.total_cost_vnd)
    ) {
      throw new Error('Optimizer planning_objective không khớp tổng chi phí vận hành');
    }
    const activeSalary = Number(
      value.planning_objective.driver_active_salary_allocation_vnd,
    );
    const calendarSalary = Number(
      value.planning_objective.driver_calendar_salary_vnd,
    );
    const idleSalary = Number(
      value.planning_objective.driver_idle_salary_allocation_vnd,
    );
    if (
      calendarSalary < activeSalary ||
      idleSalary !== calendarSalary - activeSalary
    ) {
      throw new Error('Optimizer planning_objective có breakdown lương tài xế không khớp');
    }
    const workSec = value.planning_objective.departure_day_work_sec;
    const workingDrivers = value.planning_objective.departure_day_driver_count;
    if ((workSec != null || workingDrivers != null) &&
        (!Number.isSafeInteger(workSec) || Number(workSec) < 0 ||
         !Number.isSafeInteger(workingDrivers) || Number(workingDrivers) < 0 ||
         Number(workSec) > Number(workingDrivers) * 86400 ||
         Number(workSec) < Number(workingDrivers))) {
      throw new Error('Optimizer trả giờ làm ngày đầu không hợp lệ');
    }
    const deliveredToday = value.planning_objective.departure_day_deliveries;
    if (deliveredToday !== undefined && (!Number.isSafeInteger(deliveredToday) || Number(deliveredToday) < 0)) {
      throw new Error('Optimizer trả số đơn giao ngày đầu không hợp lệ');
    }
    const lateCount = value.planning_objective.estimated_late_order_count;
    const lateEstimate = value.planning_objective.estimated_late_penalty_vnd;
    if ((lateCount != null || lateEstimate != null) &&
        (!Number.isSafeInteger(lateCount) || Number(lateCount) < 0 ||
         !Number.isSafeInteger(lateEstimate) || Number(lateEstimate) < 0 ||
         (lateCount === 0 && lateEstimate !== 0))) {
      throw new Error('Optimizer trả thống kê trễ dự kiến không hợp lệ');
    }
    const outOfRegionGuidance = Number(
      value.planning_objective.out_of_region_guidance_vnd ?? 0,
    );
    if (!Number.isInteger(outOfRegionGuidance) || outOfRegionGuidance < 0) {
      throw new Error('Optimizer planning_objective.out_of_region_guidance_vnd không hợp lệ');
    }
    const expectedSelectionScore =
      Number(value.total_cost_vnd) -
      activeSalary +
      calendarSalary +
      Number(value.planning_objective.operational_late_penalty_vnd) +
      outOfRegionGuidance;
    if (
      Number(value.planning_objective.selection_score_vnd) !==
      expectedSelectionScore
    ) {
      throw new Error('Optimizer planning_objective có điểm xếp hạng không khớp');
    }
    for (const optionalField of [
      'extra_order_trips',
      'split_order_count',
      'max_trips_per_order',
      'extra_request_trips',
      'active_route_count',
      'physical_vehicle_count',
      'delivery_visit_count',
      'out_of_region_order_count',
    ]) {
      const optionalValue = value.planning_objective[optionalField];
      if (
        optionalValue !== undefined &&
        (!Number.isInteger(optionalValue) || Number(optionalValue) < 0)
      ) {
        throw new Error(
          `Optimizer planning_objective.${optionalField} không hợp lệ`,
        );
      }
    }
  }
  const benchmarkRoutes = isRecord(value.benchmarks) && isRecord(value.benchmarks.direct_dedicated)
    ? value.benchmarks.direct_dedicated.routes
    : undefined;
  if (benchmarkRoutes !== undefined && !Array.isArray(benchmarkRoutes)) {
    throw new Error('Optimizer trả danh sách chuyến đơn lẻ không hợp lệ');
  }
  for (const [index, route] of [...value.routes, ...(benchmarkRoutes ?? [])].entries()) {
    if (
      !isRecord(route) ||
      typeof route.route_id !== 'string' ||
      typeof route.vehicle_id !== 'string' ||
      !Array.isArray(route.stops) ||
      !isRecord(route.spatial_validation) ||
      route.spatial_validation.is_valid !== true
    ) {
      throw new Error('Optimizer trả route thiếu dữ liệu hoặc chưa vượt spatial validator');
    }
    const endLocation = route.end_location;
    if (endLocation != null && (!isRecord(endLocation) || typeof endLocation.id !== 'string'
      || typeof endLocation.name !== 'string' || !isFiniteNumber(endLocation.longitude)
      || !isFiniteNumber(endLocation.latitude))) {
      throw new Error('Optimizer trả điểm kết thúc tuyến không hợp lệ');
    }
    for (const field of [
      'service_day_index',
      'start_time_sec',
      'end_time_sec',
      'vehicle_length_cm',
      'vehicle_width_cm',
      'total_distance_km',
      'total_duration_minutes',
    ]) {
      if (!isFiniteNumber(route[field]) || Number(route[field]) < 0) {
        throw new Error(`Optimizer trả route.${field} không hợp lệ`);
      }
    }
    if (
      route.vehicle_height_cm !== undefined &&
      route.vehicle_height_cm !== null &&
      (!isFiniteNumber(route.vehicle_height_cm) || Number(route.vehicle_height_cm) <= 0)
    ) {
      throw new Error('Optimizer trả route.vehicle_height_cm không hợp lệ');
    }
    if (
      !Number.isInteger(route.service_day_index) ||
      Number(route.end_time_sec) < Number(route.start_time_sec) ||
      (index < value.routes.length && route.end_time_sec === route.start_time_sec)
    ) {
      throw new Error('Optimizer trả khung thời gian tuyến không hợp lệ');
    }
    if (
      typeof route.plate_number !== 'string' ||
      (route.driver_id !== undefined && typeof route.driver_id !== 'string') ||
      (route.driver_name !== undefined && typeof route.driver_name !== 'string') ||
      !Array.isArray(route.spatial_validation.step_states)
    ) {
      throw new Error('Optimizer trả thông tin xe/tài xế/spatial không hợp lệ');
    }
    if (
      route.spatial_validation.max_lateral_imbalance_percent !== undefined &&
      route.spatial_validation.max_lateral_imbalance_percent !== null &&
      (!isFiniteNumber(route.spatial_validation.max_lateral_imbalance_percent) ||
        Number(route.spatial_validation.max_lateral_imbalance_percent) < 0)
    ) {
      throw new Error('Optimizer trả max_lateral_imbalance_percent không hợp lệ');
    }
    for (const step of route.spatial_validation.step_states) {
      if (
        !isRecord(step) ||
        !Number.isInteger(step.step_index) ||
        typeof step.stop_id !== 'string' ||
        typeof step.stop_type !== 'string' ||
        typeof step.action_description !== 'string' ||
        !Array.isArray(step.placed_items) ||
        (step.unload_sequence !== undefined &&
          (!Array.isArray(step.unload_sequence) ||
            !step.unload_sequence.every((itemId) => typeof itemId === 'string'))) ||
        !Array.isArray(step.package_access_paths) ||
        step.is_valid !== true
      ) {
        throw new Error('Optimizer trả spatial step không hợp lệ');
      }
      if (step.weight_balance !== undefined && step.weight_balance !== null) {
        assertWeightBalanceMetrics(step.weight_balance);
      }
      const isAccessPath = (path: unknown) => isRecord(path) &&
        typeof path.item_id === 'string' && typeof path.is_clear === 'boolean' &&
        Array.isArray(path.blocker_item_ids) && path.blocker_item_ids.every(id => typeof id === 'string') &&
        Array.isArray(path.points) && path.points.every(point => isRecord(point) &&
          isFiniteNumber(point.x) && isFiniteNumber(point.y) &&
          (point.z === undefined || isFiniteNumber(point.z)));
      if (!step.package_access_paths.every(isAccessPath) ||
          (step.unload_paths !== undefined && (!Array.isArray(step.unload_paths) || !step.unload_paths.every(isAccessPath)))) {
        throw new Error('Optimizer trả đường thao tác kiện không hợp lệ');
      }
      if (Array.isArray(step.unload_paths) && Array.isArray(step.unload_sequence) &&
          (step.unload_paths.length !== step.unload_sequence.length ||
           step.unload_paths.some((path, index) => !isRecord(path) || path.item_id !== (step.unload_sequence as unknown[])[index] ||
             path.is_clear !== true || !Array.isArray(path.points) || !path.points.length))) {
        throw new Error(`Chưa xác minh đủ đường dỡ tại bước ${step.step_index}`);
      }
      for (const placed of step.placed_items) {
        if (!isRecord(placed) || typeof placed.item_id !== 'string') {
          throw new Error('Optimizer trả placement không hợp lệ');
        }
        if ((placed.z !== undefined && (!isFiniteNumber(placed.z) || Number(placed.z) < 0)) ||
          (placed.support_item_id != null && typeof placed.support_item_id !== 'string')) {
          throw new Error('Optimizer trả tầng xếp kiện không hợp lệ');
        }
        if (
          placed.cargo_kind != null &&
          (typeof placed.cargo_kind !== 'string' ||
            !VALID_CARGO_KINDS.has(placed.cargo_kind))
        ) {
          throw new Error('Optimizer trả placement.cargo_kind không hợp lệ');
        }
        if (
          placed.no_top_load_requested != null &&
          typeof placed.no_top_load_requested !== 'boolean'
        ) {
          throw new Error('Optimizer trả placement.no_top_load_requested không hợp lệ');
        }
        if (
          placed.floor_rotation_locked != null &&
          typeof placed.floor_rotation_locked !== 'boolean'
        ) {
          throw new Error('Optimizer trả placement.floor_rotation_locked không hợp lệ');
        }
        for (const field of [
          'x',
          'y',
          'length_cm',
          'width_cm',
          'height_cm',
          'weight_kg',
        ]) {
          if (!isFiniteNumber(placed[field]) || Number(placed[field]) < 0) {
            throw new Error(`Optimizer trả placement.${field} không hợp lệ`);
          }
        }
      }
    }
    let previousDepartureSec = Number(route.start_time_sec);
    for (const stop of route.stops) {
      if (
        !isRecord(stop) ||
        !Number.isInteger(stop.sequence) ||
        typeof stop.location_id !== 'string' ||
        typeof stop.location_name !== 'string' ||
        !['PICKUP', 'DELIVERY'].includes(String(stop.stop_type)) ||
        typeof stop.order_id !== 'string' ||
        typeof stop.allocation_id !== 'string' ||
        typeof stop.order_stop_id !== 'string' ||
        (stop.hub_location_id != null && typeof stop.hub_location_id !== 'string') ||
        !isFiniteNumber(stop.latitude) ||
        !isFiniteNumber(stop.longitude) ||
        !isFiniteNumber(stop.arrival_time_sec) ||
        !isFiniteNumber(stop.departure_time_sec) ||
        !Array.isArray(stop.items_loaded) ||
        !Array.isArray(stop.items_unloaded) ||
        !isFiniteNumber(stop.current_weight_kg)
      ) {
        throw new Error('Optimizer trả điểm dừng không hợp lệ');
      }
      for (const field of ['arrival_time_sec', 'departure_time_sec']) {
        if (!Number.isInteger(stop[field]) || Number(stop[field]) < 0) {
          throw new Error(`Optimizer trả stop.${field} không hợp lệ`);
        }
      }
      const breakdownFields = [
        stop.travel_time_sec,
        stop.waiting_time_sec,
        stop.service_time_sec,
      ];
      const breakdownFieldCount = breakdownFields.filter(
        (field) => field !== undefined,
      ).length;
      if (breakdownFieldCount !== 0 && breakdownFieldCount !== 3) {
        throw new Error('Optimizer trả thiếu trường phân rã thời gian chặng');
      }
      if (breakdownFieldCount === 3) {
        if (
          !breakdownFields.every(
            (field) => Number.isInteger(field) && Number(field) >= 0,
          )
        ) {
          throw new Error('Optimizer trả phân rã thời gian chặng không hợp lệ');
        }
        if (
          Number(stop.arrival_time_sec) - previousDepartureSec !==
            Number(stop.travel_time_sec) + Number(stop.waiting_time_sec) ||
          Number(stop.departure_time_sec) - Number(stop.arrival_time_sec) !==
            Number(stop.service_time_sec)
        ) {
          throw new Error(
            'Optimizer trả phân rã thời gian chặng không khớp mốc điểm dừng',
          );
        }
      }
      previousDepartureSec = Number(stop.departure_time_sec);
    }
    const returnBreakdownFields = [
      route.return_travel_time_sec,
      route.return_waiting_time_sec,
    ];
    const returnBreakdownFieldCount = returnBreakdownFields.filter(
      (field) => field !== undefined,
    ).length;
    if (returnBreakdownFieldCount !== 0 && returnBreakdownFieldCount !== 2) {
      throw new Error('Optimizer trả thiếu trường phân rã chặng về bến');
    }
    if (returnBreakdownFieldCount === 2) {
      if (
        !returnBreakdownFields.every(
          (field) => Number.isInteger(field) && Number(field) >= 0,
        ) ||
        Number(route.end_time_sec) - previousDepartureSec !==
          Number(route.return_travel_time_sec) +
            Number(route.return_waiting_time_sec)
      ) {
        throw new Error('Optimizer trả phân rã chặng về bến không hợp lệ');
      }
    }
    if (!isRecord(route.cost)) {
      throw new Error('Optimizer trả route thiếu bảng phân rã chi phí');
    }
    if (route.mandatory_rest_sec !== undefined) {
      if (!Number.isInteger(route.mandatory_rest_sec) || Number(route.mandatory_rest_sec) < 0) {
        throw new Error('Optimizer trả mandatory_rest_sec không hợp lệ');
      }
    }
    if (route.total_driving_sec !== undefined) {
      if (!Number.isInteger(route.total_driving_sec) || Number(route.total_driving_sec) < 0) {
        throw new Error('Optimizer trả total_driving_sec không hợp lệ');
      }
    }
    if (route.rest_breaks !== undefined) {
      if (!Array.isArray(route.rest_breaks)) {
        throw new Error('Optimizer trả rest_breaks phải là mảng');
      }
      for (const br of route.rest_breaks) {
        if (
          !isRecord(br) ||
          !Number.isInteger(br.leg_after_sequence) ||
          Number(br.leg_after_sequence) < 0 ||
          !['CONTINUOUS_DRIVING', 'DAILY_LIMIT'].includes(String(br.reason)) ||
          !Number.isInteger(br.start_time_sec) ||
          Number(br.start_time_sec) < 0 ||
          !Number.isInteger(br.end_time_sec) ||
          Number(br.end_time_sec) <= Number(br.start_time_sec) ||
          !Number.isInteger(br.duration_sec) ||
          Number(br.duration_sec) <= 0
        ) {
          throw new Error('Optimizer trả rest_break không hợp lệ');
        }
      }
    }
    if (route.timeline != null && (!Array.isArray(route.timeline) ||
        !route.timeline.every(segment => isRecord(segment) &&
          ['DRIVE', 'WAIT', 'SERVICE', 'REST_CONTINUOUS', 'REST_DAILY'].includes(String(segment.type)) &&
          Number.isInteger(segment.leg_after_sequence) &&
          (segment.stop_sequence === null || Number.isInteger(segment.stop_sequence)) &&
          Number.isInteger(segment.start_time_sec) && Number.isInteger(segment.end_time_sec)))) {
      throw new Error('Optimizer trả timeline không hợp lệ');
    }
    if (route.province_hops !== undefined) {
      if (
        !Array.isArray(route.province_hops) ||
        !route.province_hops.every((hop) => typeof hop === 'string' && hop.length > 0)
      ) {
        throw new Error('Optimizer trả province_hops không hợp lệ');
      }
    }
    for (const optionalCostField of [
      'toll_cost_vnd',
      'overnight_allowance_vnd',
      'weight_balance_penalty_vnd',
      'transfer_fee_vnd',
      'split_fee_vnd',
    ]) {
      const optVal = route.cost[optionalCostField];
      if (optVal !== undefined && (typeof optVal !== 'number' || !Number.isFinite(optVal) || optVal < 0)) {
        throw new Error(`Optimizer trả trường chi phí ${optionalCostField} không hợp lệ`);
      }
    }
    for (const field of [
      'base_fuel_cost_vnd',
      'load_fuel_surcharge_vnd',
      'fuel_cost_vnd',
      'cargo_holding_cost_vnd',
      'late_delivery_penalty_vnd',
      'cargo_distance_ton_km',
      'cargo_time_ton_hours',
      'vehicle_fixed_cost_vnd',
      'driver_fixed_salary_allocation_vnd',
      'driver_trip_pay_vnd',
      'total_cost_vnd',
    ]) {
      const fieldValue = route.cost[field];
      if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue)) {
        throw new Error(`Optimizer trả trường chi phí ${field} không hợp lệ`);
      }
    }
  }
  for (const order of value.unassigned_orders) {
    if (
      !isRecord(order) ||
      typeof order.order_id !== 'string' ||
      typeof order.order_number !== 'string' ||
      typeof order.reason_code !== 'string' ||
      typeof order.reason_message !== 'string'
    ) {
      throw new Error('Optimizer trả unassigned_orders không hợp lệ');
    }
  }
  if (value.benchmarks !== undefined && value.benchmarks !== null) {
    if (!isRecord(value.benchmarks)) {
      throw new Error('Optimizer benchmarks phải là object');
    }
    for (const method of [
      'or_tools',
      'direct_dedicated',
    ]) {
      const metric = value.benchmarks[method];
      if (!isRecord(metric)) {
        throw new Error(`Optimizer benchmark ${method} không hợp lệ`);
      }
      if (typeof metric.is_feasible !== 'boolean') {
        throw new Error(`Optimizer benchmark ${method} thiếu is_feasible`);
      }
      if (
        !Array.isArray(metric.violations) ||
        !metric.violations.every((violation) => typeof violation === 'string')
      ) {
        throw new Error(`Optimizer benchmark ${method} thiếu violations hợp lệ`);
      }
      for (const field of [
        'total_cost_vnd',
        'total_distance_km',
        'total_duration_minutes',
        'vehicles_used',
        'fuel_cost_vnd',
        'vehicle_fixed_cost_vnd',
        'driver_cost_vnd',
        'cargo_holding_cost_vnd',
        'late_delivery_penalty_vnd',
      ]) {
        const fieldValue = metric[field];
        if (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue)) {
          throw new Error(`Optimizer benchmark ${method}.${field} không hợp lệ`);
        }
      }
    }
    for (const field of [
      'savings_vs_direct_vnd',
      'savings_vs_direct_percent',
    ]) {
      const fieldValue = value.benchmarks[field];
      if (
        fieldValue !== null &&
        (typeof fieldValue !== 'number' || !Number.isFinite(fieldValue))
      ) {
        throw new Error(`Optimizer benchmark ${field} không hợp lệ`);
      }
    }
  }
  if (value.transfer_handoffs !== undefined) {
    if (!Array.isArray(value.transfer_handoffs)) {
      throw new Error('Optimizer transfer_handoffs phải là mảng');
    }
    if (value.transfer_handoffs.length > 0) {
      assertTransferHandoffEntries(value.transfer_handoffs, value.routes as OptimizedRouteResult[]);
    }
  }
}

function assertTransferHandoffEntries(
  handoffs: unknown[],
  routes: OptimizedRouteResult[],
): number {
  const seenAllocations = new Set<string>();
  let packageCount = 0;
  for (const entry of handoffs) {
    if (
      !isRecord(entry) ||
      typeof entry.order_id !== 'string' || !entry.order_id.trim() ||
      typeof entry.warehouse_id !== 'string' || !entry.warehouse_id.trim() ||
      typeof entry.inbound_allocation_id !== 'string' || !entry.inbound_allocation_id.trim() ||
      typeof entry.outbound_allocation_id !== 'string' || !entry.outbound_allocation_id.trim() ||
      !Array.isArray(entry.package_ids) || !entry.package_ids.length ||
      !entry.package_ids.every((id: unknown) => typeof id === 'string' && id.trim()) ||
      new Set(entry.package_ids).size !== entry.package_ids.length ||
      !isFiniteNumber(entry.received_sec) || !isFiniteNumber(entry.ready_sec) || !isFiniteNumber(entry.outbound_pickup_sec) ||
      entry.received_sec > entry.ready_sec || entry.ready_sec > entry.outbound_pickup_sec
    ) {
      throw new Error('Optimizer batch có sự kiện bàn giao không hợp lệ');
    }

    const { inbound_allocation_id: inbound, outbound_allocation_id: outbound } = entry;
    if (inbound === outbound || seenAllocations.has(inbound) || seenAllocations.has(outbound)) {
      throw new Error('Optimizer batch có chặng bàn giao bị trùng');
    }
    seenAllocations.add(inbound);
    seenAllocations.add(outbound);

    const matchesWarehouse = (stop: OptimizerStop) =>
      stop.hub_location_id === entry.warehouse_id || stop.location_id === entry.warehouse_id;
    const sender = routes.find((route) => route.stops.some((stop) =>
      stop.order_id === entry.order_id && stop.allocation_id === inbound &&
      matchesWarehouse(stop) && stop.stop_type === 'DELIVERY' && stop.departure_time_sec === entry.received_sec));
    const receiver = routes.find((route) => route.stops.some((stop) =>
      stop.order_id === entry.order_id && stop.allocation_id === outbound &&
      matchesWarehouse(stop) && stop.stop_type === 'PICKUP' && stop.arrival_time_sec === entry.outbound_pickup_sec));
    if (!sender || !receiver || sender.vehicle_id === receiver.vehicle_id) {
      throw new Error('Lịch xe không khớp với chuỗi bàn giao của đơn');
    }
    packageCount += entry.package_ids.length;
  }
  return packageCount;
}

function assertDemoTransferSchedule(value: unknown, expectedCount: number, expectedPackages: number) {
  if (!isRecord(value) || !Array.isArray(value.handoffs) || value.handoffs.length !== expectedCount || expectedCount === 0) {
    throw new Error('Optimizer batch thiếu chuỗi bàn giao của lịch trung chuyển');
  }
  const plan = value.plan;
  assertFleetOptimizationResult(plan);
  if (plan.status !== 'SUCCESS' || plan.unassigned_orders.length > 0) {
    throw new Error('Lịch trung chuyển demo phải giao đủ đơn');
  }
  const packageCount = assertTransferHandoffEntries(value.handoffs, plan.routes);
  if (packageCount !== expectedPackages) {
    throw new Error('Số kiện trung chuyển không khớp với chuỗi bàn giao');
  }
}

export function assertFleetOptimizationBatchResult(
  value: unknown,
  rollingDispatch = false,
): asserts value is FleetOptimizationBatchResult {
  if (
    !isRecord(value) ||
    !Number.isInteger(value.solver_run_count) ||
    Number(value.solver_run_count) < 1
  ) {
    throw new Error('Optimizer batch phải có solver_run_count hợp lệ (>= 1)');
  }
  if (
    !Number.isInteger(value.fully_served_candidate_count) ||
    Number(value.fully_served_candidate_count) < 0
  ) {
    throw new Error('Optimizer batch phải có fully_served_candidate_count hợp lệ (>= 0)');
  }
  if (typeof value.job_id !== 'string' || !Array.isArray(value.candidates)) {
    throw new Error('Optimizer batch thiếu job_id/candidates hợp lệ');
  }
  const comparison = value.transfer_comparison;
  if (comparison != null && (
    !isRecord(comparison) ||
    ['direct_cost_vnd', 'selected_cost_vnd', 'handoff_count', 'transferred_package_count'].some(
      (key) => !Number.isSafeInteger(comparison[key]) || Number(comparison[key]) < 0,
    )
  )) {
    throw new Error('Optimizer batch có kết quả so sánh trung chuyển không hợp lệ');
  }
  if (isRecord(comparison) && comparison.schedule != null) {
    assertDemoTransferSchedule(comparison.schedule, Number(comparison.handoff_count), Number(comparison.transferred_package_count));
  }
  if (value.candidates.length === 0 && value.fully_served_candidate_count === 0 &&
      (value.no_plan_status === 'TIMEOUT' || value.no_plan_status === 'NO_COMPLETE_PLAN')) return;
  if (value.candidates.length < 1 || value.candidates.length > 10) {
    throw new Error('Optimizer batch phải có từ 1 đến 10 nghiệm');
  }

  let bestCount = 0;
  const ranks = new Set<number>();

  for (let index = 0; index < value.candidates.length; index += 1) {
    const candidate = value.candidates[index];
    if (
      !isRecord(candidate) ||
      !Number.isInteger(candidate.rank) ||
      Number(candidate.rank) < 1 ||
      typeof candidate.search_strategy !== 'string' ||
      !candidate.search_strategy.trim() ||
      !Number.isInteger(candidate.solver_objective) ||
      Number(candidate.solver_objective) < 0 ||
      typeof candidate.is_best_found !== 'boolean'
    ) {
      throw new Error('Metadata phương án tối ưu của optimizer không hợp lệ');
    }
    const rank = Number(candidate.rank);
    if (ranks.has(rank)) {
      throw new Error('Optimizer trả trùng thứ hạng phương án');
    }
    ranks.add(rank);
    if (rank !== index + 1) {
      throw new Error('Thứ hạng phương án (rank) phải liên tục bắt đầu từ 1');
    }
    if (candidate.is_best_found) bestCount += 1;
    assertFleetOptimizationResult(candidate.result);
    if (
      candidate.result.planning_objective !== undefined &&
      Number(candidate.solver_objective) !==
        Number(candidate.result.planning_objective.selection_score_vnd)
    ) {
      throw new Error(
        `Objective phương án rank #${candidate.rank} không khớp planning_objective`,
      );
    }
    if (candidate.result.job_id !== value.job_id) {
      throw new Error('Optimizer batch chứa kết quả của job khác');
    }
  }

  if (bestCount !== 1 || value.candidates[0].is_best_found !== true) {
    throw new Error('Optimizer batch phải đặt đúng một nghiệm tốt nhất ở vị trí đầu (rank 1)');
  }

  for (const candidate of value.candidates) {
    if (rollingDispatch && candidate.result.status === 'PARTIAL' &&
        candidate.result.routes.length > 0 && candidate.result.unassigned_orders.length > 0 &&
        Number.isSafeInteger(candidate.result.deferred_late_penalty_estimate_vnd) &&
        Number(candidate.result.deferred_late_penalty_estimate_vnd) >= 0) continue;
    if (
      candidate.result.status !== 'SUCCESS' ||
      candidate.result.unassigned_orders.length > 0
    ) {
      throw new Error(
        `Phương án rank #${candidate.rank} không giao đủ 100% đơn (${candidate.result.unassigned_orders.length} đơn chưa xếp); không được xuất hiện trong danh sách so sánh`,
      );
    }
  }

  // Sắp xếp theo thứ tự phân cấp (lexicographic):
  // Mặc định (và mọi bài toán mới): 1) extra_order_trips, 2) solver_objective, 3) total_cost_vnd, 4) active_route_count.
  // Chỉ giữ nhánh routes-first nếu rank_by_objective_first bị tắt tường minh (false).
  for (let index = 1; index < value.candidates.length; index += 1) {
    const prev = value.candidates[index - 1];
    const curr = value.candidates[index];
    if (prev.comparison_role === 'BALANCED') {
      continue;
    }
    if (rollingDispatch) {
      const prevPending = prev.result.unassigned_orders.length;
      const currPending = curr.result.unassigned_orders.length;
      const prevScore = prev.solver_objective + (prev.result.deferred_late_penalty_estimate_vnd ?? 0);
      const currScore = curr.solver_objective + (curr.result.deferred_late_penalty_estimate_vnd ?? 0);
      if (currPending < prevPending || (currPending === prevPending && (
        currScore < prevScore || (currScore === prevScore && (
          curr.result.total_cost_vnd < prev.result.total_cost_vnd ||
          (curr.result.total_cost_vnd === prev.result.total_cost_vnd && curr.result.routes.length < prev.result.routes.length)
        ))
      ))) {
        throw new Error('Danh sách phương án cuốn chiếu chưa được sắp theo số đơn chờ và điểm tối ưu');
      }
      continue;
    }
    const prevObj = prev.result.planning_objective;
    const currObj = curr.result.planning_objective;
    const hasGroupingRanking =
      prevObj?.extra_order_trips !== undefined &&
      currObj?.extra_order_trips !== undefined;
    if (hasGroupingRanking) {
      const prevExtra = Number(prevObj.extra_order_trips);
      const currExtra = Number(currObj.extra_order_trips);
      const prevRoutes = Number(
        prevObj.active_route_count ?? prev.result.routes.length,
      );
      const currRoutes = Number(
        currObj.active_route_count ?? curr.result.routes.length,
      );
      const objectiveFirst = value.rank_by_objective_first !== false;
      const outOfOrder =
        currExtra < prevExtra ||
        (currExtra === prevExtra && (objectiveFirst
          ? curr.solver_objective < prev.solver_objective ||
            (curr.solver_objective === prev.solver_objective &&
              (curr.result.total_cost_vnd < prev.result.total_cost_vnd ||
                (curr.result.total_cost_vnd === prev.result.total_cost_vnd && currRoutes < prevRoutes)))
          : currRoutes < prevRoutes ||
            (currRoutes === prevRoutes && curr.solver_objective < prev.solver_objective)));
      if (outOfOrder) {
        throw new Error(
          'Danh sách phương án chưa được sắp xếp theo objective tăng dần',
        );
      }
    } else if (curr.solver_objective < prev.solver_objective) {
      throw new Error(
        'Danh sách phương án chưa được sắp xếp theo objective tăng dần',
      );
    }
  }
}
