import type { PackageHandling } from './orders';
import type { WeightBalanceMetrics } from '../utils/weightBalance';

export type { WeightBalanceMetrics };

export interface User {
  role?: 'ADMIN' | 'DISPATCHER' | 'STAFF' | 'CUSTOMER' | 'DRIVER';
  phone?: string | null;
  locationId?: string | null;
  id: string;
  username: string;
  fullName: string;
  grants: Array<{ role: string; scopeType: 'COMPANY' | 'BRANCH' | 'LOCATION'; branchId: string | null; locationId?: string | null; permissions: string[] }>;
  warehouseIds?: string[];
  branches: Array<{ id: string; code: string; name: string }>;
  companyScope: boolean;
  permissions: string[];
}
export function parseUser(value: unknown): User {
  if (!value || typeof value !== 'object') throw new Error('Invalid profile');
  const v = value as Record<string, unknown>;
  const strings = (x: unknown): x is string[] => Array.isArray(x) && x.every(i => typeof i === 'string');
  if (typeof v.id !== 'string' || typeof v.username !== 'string' || typeof v.fullName !== 'string' || typeof v.companyScope !== 'boolean' || !strings(v.permissions)
      || !Array.isArray(v.branches) || !v.branches.every(b => b && typeof b.id === 'string' && typeof b.code === 'string' && typeof b.name === 'string')
      || !Array.isArray(v.grants) || !v.grants.every(g => g && typeof g.role === 'string' && ['COMPANY', 'BRANCH', 'LOCATION'].includes(g.scopeType) && (g.branchId === null || typeof g.branchId === 'string') && strings(g.permissions)
        && (g.scopeType !== 'LOCATION' || (g.role === 'WAREHOUSE_OPERATOR' && typeof g.locationId === 'string' && !!g.locationId && typeof g.branchId === 'string' && !!g.branchId)))) throw new Error('Invalid profile');
  return value as User;
}

export interface Branch {
  active?: boolean;
  updatedAt?: string;
  id: string;
  code: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  phone?: string;
  timezone: string;
  fuelPricePerLiter?: string;
  monthlyWorkingMinutes?: number;
  deliveryGraceDays?: number;
  lateDeliveryPenaltyMode?: 'NONE' | 'FIXED_PER_DAY' | 'PERCENT_ORDER_VALUE_PER_DAY';
  lateDeliveryPenaltyValue?: string;
  _count?: {
    vehicles: number;
    drivers: number;
  };
}

export interface Location {
  id: string;
  code: string;
  name: string;
  type: 'STORE' | 'CENTRAL_WAREHOUSE' | 'PICKUP_POINT';
  managingBranchId?: string | null;
  address: string;
  latitude: number;
  longitude: number;
  capabilities?: string[] | null;
  totalHoldingSlots: number;
  availableHoldingSlots: number;

active?: boolean;
provinceCode?: string | null;
provinceName?: string | null;
warehouseRole?: string | null;
}

export interface Vehicle {
  updatedAt: string;
  id: string;
  plateNumber: string;
  model: string;
  vehicleType: string;
  vehicleTypeId: string;
  vehicleTypeRecord: VehicleType;
  homeBranchId: string;
  homeBranch?: Branch;
  payloadCapacityKg: number;
  volumeCapacityM3: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  fuelConsumptionLitersPer100Km?: string;
  loadFuelSurchargePercentAtFullPayload?: string;
  fixedOperatingCostPerTrip?: string;
  status: 'AVAILABLE' | 'MAINTENANCE' | 'ON_TRIP' | 'DECOMMISSIONED';
  homeDepotLocationId?: string;
  homeDepotLocation?: Location;
  planningDepotLocation?: Pick<Location, 'id' | 'code' | 'name' | 'address' | 'latitude' | 'longitude'>;
  currentLatitude?: number;
  currentLongitude?: number;
  lastLocationAt?: string;
  warehousePresentSince?: string | null;

returnToDepot?: boolean;
endDepotLocationId?: string | null;
}

export interface HubVehicleUseCandidate {
  id: string;
  plateNumber: string;
  locationId: string;
  locationName: string;
  warehousePresentSince: string;
  approvedAt: string | null;
  tripNumber: string | null;
}

export interface VehicleType {
  id: string;
  code: string;
  name: string;
  payloadCapacityKg: number;
  volumeCapacityM3: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  fuelConsumptionLitersPer100Km: string;
  loadFuelSurchargePercentAtFullPayload: string;
  fixedOperatingCostPerTrip: string;
  requiredLicenseCategory?: string | null;
  handlingCapabilities?: unknown;
  active: boolean;

temperatureMode?: 'DRY' | 'CHILLED' | 'FROZEN' | 'ISOTHERMAL' | 'HAZMAT';
hasTailLift?: boolean;
tollFactor?: string | number;
}

export interface Driver {
  updatedAt: string;
  id: string;
  fullName: string;
  citizenId?: string;
  phone: string;
  licenseNumber?: string;
  licenseClass: string;
  licenseExpiry: string;
  homeBranchId: string;
  homeBranch?: Branch;
  status: 'AVAILABLE' | 'ON_DUTY' | 'ON_LEAVE' | 'RESTING';
  fixedSalaryMonthly?: string;
  tripBasePay?: string;
  perKmPay?: string;

homeLocationId?: string | null;
homeProvinceCode?: string | null;
strictHomeLocation?: boolean;
allowsOvernight?: boolean;
}

export interface OrderPackage extends PackageHandling {
  id: string; orderId: string; orderItemId: string; packageCode: string;
  lengthMm: number; widthMm: number; heightMm: number; weightG: string;
  pickupStopId: string | null; deliveryStopId: string | null; status: string; version: number;

custodyLocationId?: string | null;
returnedToHubAt?: string | null;
deliveryAttemptCount?: number;
custodyLocation?: {
    id: string;
    code: string;
    name: string;
    address: string;
    latitude: number;
    longitude: number;
  } | null;
}

export interface OrderItem {
  id: string;
  sku?: string;
  description: string;
  packageType: string;
  quantity: number;
  weightKg: number;
  lengthCm: number | null;
  widthCm: number | null;
  heightCm: number | null;
  volumeM3: number;
  packages: OrderPackage[];
}

export interface OrderStop {
  locationId?: string | null;
  contactEmail?: string | null;
  id: string;
  orderId: string;
  type: 'PICKUP' | 'DELIVERY';
  sequence: number;
  address: string;
  latitude: number;
  longitude: number;
  contactName: string;
  contactPhone: string;
  windowBasis?: string | null;
  windowStart?: string | null;
  windowEnd?: string | null;
  serviceDurationMinutes: number;

}

export interface Order {
  transportMode?: 'HUB_TO_HUB' | null;
  reviewStatus?: 'SUBMITTED' | 'NEEDS_INFORMATION' | 'APPROVED' | 'REJECTED' | null;
  reviewNote?: string | null;
  serviceConfirmedAt?: string | null;
  cancellationAllowed?: boolean;
  cancellation?: { reason: string | null; actorUserId: string | null; actorName: string | null; occurredAt: string } | null;
  protectionFeeVnd?: number;
  id: string;
  orderNumber: string;
  customerId: string;
  branchId: string;
  branch?: {
    id: string;
    code: string;
    name: string;
  };
  customer: {
    id: string;
    code: string;
    name: string;
    phone?: string;
  };
  status: 'DRAFT' | 'CONFIRMED' | 'ASSIGNED' | 'IN_TRANSIT' | 'COMPLETED' | 'CANCELLED';
  totalWeightKg: number;
  totalVolumeM3: number;
  totalPackages: number;
  version: number;
  packageDataStatus: "COMPLETE" | "LEGACY_REVIEW" | "INTAKE_REVIEW";
  totalWeightG: string | null;
  totalVolumeMm3: string | null;
  operationalTimezone: string;
  notes?: string;
  orderedAt: string;
  totalAmount: string;
  stops: OrderStop[];
  items: OrderItem[];
  createdAt: string;
}

export interface TripStop {
  locationId?: string | null;
  deliveryAttempts?: { id: string; occurredAt: string; failureReason: string | null }[];
  id: string;
  sequence: number;
  stopType: 'DEPOT_START' | 'PICKUP' | 'DELIVERY' | 'DEPOT_END';
  address: string;
  latitude: number;
  longitude: number;
  contactName?: string;
  contactPhone?: string;
  plannedArrivalTime?: string;
  plannedDepartureTime?: string;
  status: string;
  tasks: Array<{
    id: string;
    orderId?: string;
    orderStopId?: string;
    action: 'LOAD' | 'UNLOAD';
    plannedQuantity: number;
    actualQuantity?: number;
    order?: Pick<Order, 'id' | 'orderNumber' | 'customer' | 'items'>;
  }>;

skipReason?: string | null;
hubLocationId?: string | null;
hubLocation?: {
    id: string;
    code: string;
    name: string;
    address: string;
  } | null;
}

export interface Trip {
  hubRelayLeg?: 'INBOUND' | 'OUTBOUND' | null;
  approvedPlanVersion?: number | null;
  id: string;
  tripNumber: string;
  version: number;
  vehicleId: string;
  vehicle: Vehicle;
  status: 'DRAFT' | 'PLANNED' | 'DISPATCHED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';
  plannedStartTime: string;
  plannedEndTime: string;
  totalDistanceKm: number;
  totalDurationMinutes: number;
  routeGeometry?: string;
  notes?: string;
  planningSnapshot?: {
    hubPartialRecovery?: boolean;
    startLocation?: { locationId?: string; address: string; latitude: number; longitude: number };
    endLocation?: { locationId?: string; address: string; latitude: number; longitude: number };
  };
  stops: TripStop[];
  assignments: Array<{
    id: string;
    driver: Driver;
    role: string;
  }>;
  createdAt: string;
}

export interface LegLoadStatus {
  stopIndex: number;
  stopAddress: string;
  stopType: 'PICKUP' | 'DELIVERY';
  action: 'LOAD' | 'UNLOAD';
  deltaWeightKg: number;
  deltaVolumeM3: number;
  currentWeightKg: number;
  currentVolumeM3: number;
  weightUtilizationPercent: number;
  volumeUtilizationPercent: number;
}

export interface LoadProfileResult {
  isValid: boolean;
  loadProfile: LegLoadStatus[];
  maxWeightKg: number;
  maxVolumeM3: number;
  errors: string[];
}

export interface PlacedItemUI {
  item_id: string;
  order_id: string;
  x: number;
  y: number;
  z?: number;
  support_item_id?: string | null;
  length_cm: number;
  width_cm: number;
  height_cm: number;
  weight_kg: number;
  max_top_load_g?: number | null;
  cargo_kind?: 'UNCLASSIFIED' | 'STANDARD' | 'FRAGILE' | null;
  no_top_load_requested?: boolean | null;
  floor_rotation_locked?: boolean | null;
}

export interface PackageAccessPathUI {
  item_id: string;
  is_clear: boolean;
  points: Array<{ x: number; y: number; z?: number }>;
  blocker_item_ids: string[];
}

export interface FloorStepStateUI {
  step_index: number;
  stop_id: string;
  stop_type: string;
  action_description: string;
  placed_items: PlacedItemUI[];
  current_weight_kg: number;
  current_occupied_area_cm2: number;
  floor_area_cm2: number;
  weight_utilization_percent: number;
  area_utilization_percent: number;
  weight_balance?: WeightBalanceMetrics | null;
  is_valid: boolean;
  unload_sequence?: string[];
  package_access_paths?: PackageAccessPathUI[];
}

export interface SpatialValidationUI {
  demo_stacking?: {
    max_tiers: number;
    lift_clearance_cm: number;
    owner_mode?: 'SAME_CUSTOMER' | 'ANY_CUSTOMER';
    max_top_load_percent?: number;
  } | null;
  is_valid: boolean;
  violation_code?: string;
  violation_scenario?: string;
  error_message?: string;
  max_weight_kg: number;
  max_area_cm2: number;
  max_lateral_imbalance_percent?: number;
  step_states: FloorStepStateUI[];
}

export interface OptimizedStopUI {
  location_id: string;
  location_name: string;
  order_id?: string;
  allocation_id?: string;
  order_stop_id?: string;
  hub_location_id?: string | null;
  stop_type: 'PICKUP' | 'DELIVERY';
  sequence: number;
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
}

export interface OptimizationResultUI {
  job_id: string;
  status: 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'INFEASIBLE' | 'TIMEOUT';
  total_distance_km: number;
  total_duration_minutes: number;
  stops: OptimizedStopUI[];
  unassigned_order_ids: string[];
  spatial_validation?: SpatialValidationUI;
  diagnostics: string[];
}

export interface RouteCostBreakdownUI {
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
  overtime_pay_vnd?: number;
  total_cost_vnd: number;
  toll_cost_vnd?: number;
  overnight_allowance_vnd?: number;
  weight_balance_penalty_vnd?: number;
  transfer_fee_vnd?: number;
  split_fee_vnd?: number;
}

export interface OptimizedRouteUI {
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
  timeline?: {
    type: 'DRIVE' | 'WAIT' | 'SERVICE' | 'REST_CONTINUOUS' | 'REST_DAILY';
    leg_after_sequence: number;
    stop_sequence: number | null;
    start_time_sec: number;
    end_time_sec: number;
  }[] | null;
  return_waiting_time_sec?: number;
  depot?: {
    id: string;
    name: string;
    latitude: number;
    longitude: number;
  };
  end_location?: OptimizedRouteUI['depot'] | null;
  stops: OptimizedStopUI[];
  spatial_validation: SpatialValidationUI;
  cost?: RouteCostBreakdownUI;
  route_geometry?: { type: 'LineString'; coordinates: [number, number][]; waypoint_indices?: number[] };

managing_branch_id?: string;
province_hops?: string[];
rest_breaks?: Array<{
    leg_after_sequence: number;
    reason: 'CONTINUOUS_DRIVING' | 'DAILY_LIMIT';
    start_time_sec: number;
    end_time_sec: number;
    duration_sec: number;
  }>;
}

export interface BenchmarkMetricUI {
  routes?: OptimizedRouteUI[];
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
}

export interface BenchmarkComparisonUI {
  or_tools: BenchmarkMetricUI;
  direct_dedicated: BenchmarkMetricUI;
  savings_vs_direct_vnd: number | null;
  savings_vs_direct_percent: number | null;
}

export interface PlanningObjectiveBreakdownUI {
  departure_day_work_sec?: number | null;
  departure_day_driver_count?: number | null;
  departure_day_deliveries?: number;
  estimated_late_order_count?: number | null;
  estimated_late_penalty_vnd?: number | null;
  planning_span_days: number;
  driver_calendar_salary_vnd: number;
  driver_idle_salary_allocation_vnd: number;
  operational_late_penalty_vnd: number;
  selection_score_vnd: number;
  extra_order_trips?: number;
  split_order_count?: number;
  max_trips_per_order?: number;
  extra_request_trips?: number;
  active_route_count?: number;
  physical_vehicle_count?: number;
  delivery_visit_count?: number;
}

export interface FleetOptimizationResultUI {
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
  rolling_dispatch?: {
    readyOrderCount: number;
    estimatedOrderCount: number;
    candidateOrderCount: number;
    scheduledOrderCount: number;
    deferredOrders: FleetOptimizationResultUI['unassigned_orders'];
    outsideCandidateCount: number;
    deferredLatePenaltyEstimateVnd: number;
  };
  job_id: string;
  status: 'SUCCESS' | 'PARTIAL' | 'INFEASIBLE' | 'TIMEOUT' | 'ERROR';
  routes: OptimizedRouteUI[];
  unassigned_orders: Array<{
    order_id: string;
    order_number: string;
    reason_code: string;
    reason_message: string;
  }>;
  total_distance_km: number;
  total_duration_minutes: number;
  total_cost_vnd: number;
  planning_objective?: PlanningObjectiveBreakdownUI;
  benchmarks?: BenchmarkComparisonUI;
  transfer_handoffs?: DemoTransferHandoffUI[];
  diagnostics: string[];
}

export type AutomaticDispatchScheduleModeUI = 'CURRENT_TIME' | 'NEXT_DAY';

export interface RunAutomaticOptimizationPayloadUI {
  rollingDispatch?: boolean;
  reoptimizeRemaining?: boolean;
  companyWide?: boolean;
  transportMode?: 'HUB_TO_HUB';
  idempotencyKey: string;
  branchId?: string;
  scheduleMode?: AutomaticDispatchScheduleModeUI;
  customStartTime?: string;
  searchBudgetSeconds?: number;
}

export interface OptimizationProposalUI {
  transportMode?: 'HUB_TO_HUB';
  branchId: string;
  planningEpochIso: string;
  scheduleMode?: AutomaticDispatchScheduleModeUI;
  expiresAt: string;
  resources: {
    orders: Array<{ id: string; version: number }>;
    vehicles: Array<{ id: string; updatedAt: string; vehicleTypeUpdatedAt: string }>;
    drivers: Array<{ id: string; updatedAt: string }>;
  };
  result: FleetOptimizationResultUI;
}

export type OptimizationJobStatusUI =
  | 'PENDING'
  | 'RUNNING'
  | 'STOP_REQUESTED'
  | 'RETRYING'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'SUCCEEDED'
  | 'PARTIAL'
  | 'INFEASIBLE'
  | 'TIMEOUT'
  | 'FAILED'
  | 'APPLYING'
  | 'APPLIED';

export type OptimizationProgressStageUI =
  | 'QUEUED'
  | 'LOADING_INPUT'
  | 'BUILDING_MATRIX'
  | 'SEARCHING_SOLUTIONS'
  | 'BUILDING_ROUTE_GEOMETRY'
  | 'SAVING_RESULTS'
  | 'COMPLETED';

export interface ConvergenceScorePointUI {
  cycle: number;
  elapsed_sec: number;
  best_score?: number | null;
  operating_cost_vnd?: number | null;
  served_count?: number;
}

export interface OptimizationJobProgressUI {
  stage: OptimizationProgressStageUI;
  updatedAt: string | null;
  details: {
    orderCount?: number;
    packageCount?: number;
    physicalVehicleCount?: number;
    driverCount?: number;
    serviceSlotCount?: number;
    candidateCount?: number;
    routingProvider?: 'VALHALLA' | 'MAPBOX';
    searchBudgetSeconds?: number;
    maxSolverSeconds?: number;
    stopMode?: 'CONVERGENCE' | 'FIXED_CEILING';
    safetyLimitSeconds?: number;
    phase?: string;
    elapsedSec?: number;
    isSinglePass?: boolean;
    minExploreSec?: number;
    stagnantSec?: number;
    patienceSec?: number;
    safetyLimitSec?: number;
    activeRoutes?: number;
    cycle?: number;
    minCycles?: number;
    stagnantCycles?: number;
    patience?: number;
    restartCount?: number;
    maxRestarts?: number;
    bestScore?: number | null;
    operatingCostBasis?: 'ROUTES';
    bestOperatingCostVnd?: number | null;
    bestCostWithLateness?: {
      totalVnd: number;
      latePenaltyVnd: number;
      operationalLatePenaltyVnd: number;
    } | null;
    initialOperatingCostVnd?: number | null;
    lowestOperatingCostVnd?: number | null;
    servedCount?: number;
    lastImprovedAt?: number | null;
    lastImprovedSecAgo?: number | null;
    hasVerifiedSolution?: boolean;
    lastResetReason?: string | null;
    stopReason?: string | null;
    stopRequested?: boolean;
    scoreHistory?: ConvergenceScorePointUI[];
  };
}

export interface DemoTransferHandoffUI {
  order_id: string;
  package_ids: string[];
  package_count?: number;
  warehouse_id: string;
  warehouse_name?: string;
  warehouse_latitude?: number;
  warehouse_longitude?: number;
  inbound_route_id?: string;
  outbound_route_id?: string;
  inbound_driver_id?: string;
  outbound_driver_id?: string;
  inbound_vehicle_plate?: string;
  outbound_vehicle_plate?: string;
  inbound_allocation_id: string;
  outbound_allocation_id: string;
  received_sec: number;
  ready_sec: number;
  outbound_pickup_sec: number;
  delivered_sec?: number;
  fee_vnd?: number;
}

export interface DemoTransferScheduleUI {
  plan: FleetOptimizationResultUI;
  handoffs: DemoTransferHandoffUI[];
}

export interface DemoTransferComparisonUI {
  directCostVnd: number;
  selectedCostVnd: number;
  handoffCount: number;
  transferredPackageCount: number;
  schedule?: DemoTransferScheduleUI;
}

export interface AutomaticOptimizationResponseUI {
  rollingDispatch?: boolean;
  transferComparison?: DemoTransferComparisonUI;
  transportMode?: 'HUB_TO_HUB' | null;
  id: string;
  branchId: string;
  status: OptimizationJobStatusUI;
  appliedCandidateNumber?: number | null;
  schemaVersion: string;
  planningEpochIso: string | null;
  scheduleMode: AutomaticDispatchScheduleModeUI | null;
  searchBudgetSeconds: number | null;
  progress: OptimizationJobProgressUI | null;
  result: FleetOptimizationResultUI | null;
  candidates: OptimizationCandidateSummaryUI[];
  error: { code: string; message: string | null } | null;
  attemptCount: number;
  startedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;

earliestDepartureAt?: string | null;
}

export interface CandidateCostBreakdownUI {
  fuelCostVnd: number;
  vehicleFixedCostVnd: number;
  driverCostVnd: number;
  cargoHoldingCostVnd: number;
  lateDeliveryPenaltyVnd: number;
  overnightAllowanceVnd?: number;
  weightBalancePenaltyVnd?: number;
  transferFeeVnd?: number;
  splitFeeVnd?: number;
}

export interface OptimizationCandidateSummaryUI {
  candidateNumber: number;
  rank?: number;
  searchStrategy?: string;
  improvementSequence: number;
  solverObjective: number;
  planningSpanDays: number;
  driverCalendarSalaryVnd: number;
  driverIdleSalaryAllocationVnd: number;
  operationalLatePenaltyVnd: number;
  departureDayWorkSec?: number;
  departureDayDriverCount?: number;
  departureDayDeliveries?: number;
  estimatedLateOrderCount?: number;
  estimatedLatePenaltyVnd?: number;
  isBestFound: boolean;
  comparisonRole?: 'ECONOMY' | 'BALANCED' | null;
  peakDrivingSec?: number | null;
  p90DrivingSec?: number | null;
  deliveredP90Sec?: number | null;
  feasibilityStatus: string;
  totalCostVnd: number;
  totalDistanceKm: number;
  totalDurationMinutes: number;
  routeCount: number;
  unassignedOrderCount: number;
  deferredOrderCount?: number;
  extraOrderTrips?: number;
  splitOrderCount?: number;
  maxTripsPerOrder?: number;
  extraRequestTrips?: number;
  activeRouteCount?: number;
  physicalVehicleCount?: number;
  deliveryVisitCount?: number;
  costBreakdown?: CandidateCostBreakdownUI;
}

export interface OptimizationCandidateDetailUI {
  candidateNumber: number;
  result: FleetOptimizationResultUI;
  summary: OptimizationCandidateSummaryUI;
}

export interface ApplyOptimizationResponseUI {
  jobId: string;
  status: 'APPLIED';
  appliedAt: string;
  publishedTripCount?: number;
  pendingActiveTripCount?: number;
  skippedActiveTripCount?: number;
  trips: Array<{
    id: string;
    tripNumber: string;
    vehicleId: string;
    driverId: string;
    orderIds: string[];
    plannedStartTime: string;
    plannedEndTime: string;
  }>;
}

export interface DemoCaseSummaryUI {
  supports_stacking?: boolean;
  id: string;
  filename: string;
  name: string;
  category: 'NOVEL' | 'SCENARIO' | 'REAL_DATA';
  category_name: string;
  description: string;
  orders_count: number;
  vehicles_count: number;
  drivers_count: number;
  total_weight_kg: number;
  total_volume_cbm: number;
  fleet_payload_kg?: number;
  fleet_volume_cbm?: number;
  suggested_time_limit_sec: number;
}

export interface RunDemoOptimizationPayloadUI {
  branchId?: string;
  demoStackingEnabled?: boolean;
  demoStackingOwnerMode?: DemoStackingOwnerMode;
  caseId?: string;
  timeBudgetSeconds?: number;
  customRequest?: any;
}

export type DemoStackingOwnerMode = 'SAME_CUSTOMER' | 'ANY_CUSTOMER';

export interface DemoRunProgressUI {
  elapsed_sec: number;
  search_budget_sec: number;
  max_time_sec: number;
  step_index: number;
  progress_percent: number;
  stage_title: string;
  stage_detail: string;
  order_count?: number | null;
  vehicle_count?: number | null;
  package_count?: number | null;
  duration_sec?: number | null;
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
  initial_operating_cost_vnd?: number | null;
  lowest_operating_cost_vnd?: number | null;
  served_count?: number;
  last_improved_at?: number | null;
  last_improved_sec_ago?: number | null;
  has_verified_solution?: boolean;
  last_reset_reason?: string | null;
  stop_reason?: string | null;
  score_history?: ConvergenceScorePointUI[];
}

export type DemoRunJobStatusUI =
  | 'RUNNING'
  | 'SUCCEEDED'
  | 'STOP_REQUESTED'
  | 'CANCEL_REQUESTED'
  | 'CANCELLED'
  | 'FAILED';

export interface DemoRunJobResponseUI {
  id: string;
  status: DemoRunJobStatusUI;
  progress?: DemoRunProgressUI | null;
  result?: DemoOptimizationResponseUI | null;
  error?: string | null;
}

export interface DemoOptimizationResponseUI extends AutomaticOptimizationResponseUI {
  candidateResults?: Record<number, FleetOptimizationResultUI>;
  isDemo?: boolean;
}


export interface CreateLoadRestrictionZonePayload {
  branchId: string;
  name: string;
  description?: string;
  active?: boolean;
  maxPayloadKg: number;
  polygon: number[][][];
  curfewWindows: CurfewWindowConfig[];
}

export interface LoadRestrictionZone {
  id: string;
  branchId: string;
  name: string;
  description?: string | null;
  active: boolean;
  maxPayloadKg: number;
  polygon: number[][][];
  curfewWindows: CurfewWindowConfig[];
  createdAt: string;
  updatedAt: string;
}

export interface CurfewWindowConfig {
  startTime: string;
  endTime: string;
}

export interface WarehouseSummary {
  id: string;
  code: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  active: boolean;
  type: 'CENTRAL_WAREHOUSE';
  transferReceivingProfile?: TransferReceivingProfile | null;
  managingBranchId: string | null;
  managingBranch?: { id: string; code: string; name: string } | null;
  custodyPackageCount: number;
  custodyTotalWeightKg: number;
  custodyPackages: WarehouseCustodyPackage[];
}

export interface TransferReceivingProfile {
  opensAt: string;
  closesAt: string;
  handlingMinutes: number;
  feeVndPerHandoff: number;
}

export interface WarehouseCustodyPackage {
  id: string;
  packageCode: string;
  weightKg: number;
  lengthMm: number;
  widthMm: number;
  heightMm: number;
  cargoKind: string;
  returnedToHubAt: string | null;
  deliveryAttemptCount: number;
  description: string;
  orderId: string;
  orderNumber: string;
  orderStatus: string;
  customer: { id: string; name: string; phone: string | null } | null;
  deliveryStop: { id: string; address: string; latitude: number; longitude: number } | null;
}

export type UpdateLoadRestrictionZonePayload = Partial<Omit<CreateLoadRestrictionZonePayload, 'branchId'>>;
