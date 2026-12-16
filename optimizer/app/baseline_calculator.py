from collections import defaultdict
from dataclasses import dataclass, field, replace
import time
from typing import Any, Dict, List, Optional, Set, Tuple

from ortools.constraint_solver import pywrapcp, routing_enums_pb2

from .interprovincial import (
    DriverRestState,
    apply_driver_rest_credit,
    driver_week_index,
    estimate_driving_rest_lower_bound_sec,
    extract_province_hops,
    is_driver_compatible_with_vehicle,
    is_order_compatible_with_vehicle_and_warehouses,
    is_rest_policy_enabled,
    location_identity,
    needs_interprovincial_timeline,
    resolve_rest_policy_limits,
    resolve_vehicle_end_location,
    resolve_vehicle_end_node_index,
    schedule_route_timeline,
    stop_effective_service_seconds,
)
from .models import (
    materialize_road_matrix,
    BenchmarkComparisonResponse,
    BenchmarkMetric,
    DriverOption,
    FleetOptimizationRequest,
    FleetVehicle,
    OptimizedRoute,
    OrderPair,
    RestBreakRecord,
    RouteCostBreakdown,
    ScheduledStop,
    SpatialValidationResult,
    StopAction,
    advance_past_curfews,
    can_driver_drive_vehicle,
)
from .packing_rules import resolve_can_rotate, resolve_weight_balance_thresholds
from .planning_objective import (
    calendar_salary_for_span,
    operational_late_penalty_for_stops,
    route_schedule_span_days,
)
from .route_costing import bind_request_grace_context, build_route_cost_breakdown
from .spatial_validator import SpatialValidator
from .stacking import (
    effective_floor_capacity_cm2,
    enforce_spatial_weight_balance_if_needed,
    sync_route_stacking_unloads,
    validate_stop_actions,
)

DIRECT_DESCRIPTION = "Mỗi chuyến chở một đơn. Xe và tài xế có thể chạy nhiều chuyến nối tiếp trong ca."


@dataclass
class _EvaluatedRoute:
    vehicle: FleetVehicle
    stops: List[ScheduledStop]
    distance_meters: float
    duration_seconds: float
    start_time_sec: int
    spatial_validation: Optional[SpatialValidationResult] = None
    violations: List[str] = field(default_factory=list)
    return_travel_time_sec: int = 0
    return_waiting_time_sec: int = 0
    mandatory_rest_sec: int = 0
    total_driving_sec: int = 0
    rest_breaks: List[RestBreakRecord] = field(default_factory=list)
    province_hops: List[str] = field(default_factory=list)
    last_stop_rest_state: Optional[DriverRestState] = None
    end_rest_state: Optional[DriverRestState] = None


class _DirectRoutingTimeout(TimeoutError):
    """The routing search used its slice before finding a first schedule."""


class _DirectDeadlineExceeded(TimeoutError):
    """The comparison used its overall time budget."""


class BaselineCostCalculator:
    """Build comparable baselines using the production feasibility rules."""

    def __init__(
        self,
        request: FleetOptimizationRequest,
        nodes: List[dict],
        *,
        deadline: Optional[float] = None,
        cancel_event: Optional[Any] = None,
    ):
        self.deadline = deadline
        self._horizon_deadline: Optional[float] = None
        self.cancel_event = cancel_event
        self.request = request
        bind_request_grace_context(self.request)
        self.nodes = nodes
        self.vehicles = request.vehicles
        self.drivers = request.drivers
        self.orders = request.orders
        self.order_by_id = {order.id: order for order in request.orders}
        self.item_weight_by_id = {item.id: item.weight_kg for order in self.orders for item in order.items}
        self._spatial_cache: Dict[Tuple, SpatialValidationResult] = {}
        self._spatial_cache_budget: Dict[Tuple, Tuple[float, int]] = {}

    def _remaining_seconds(self) -> Optional[float]:
        if self.cancel_event is not None and self.cancel_event.is_set():
            raise TimeoutError("Job tối ưu đã bị hủy")
        deadline = self._horizon_deadline if self._horizon_deadline is not None else self.deadline
        if deadline is None:
            return None
        remaining = deadline - time.perf_counter()
        if remaining <= 0:
            raise _DirectDeadlineExceeded("Hết thời gian tính phương án đối chuẩn")
        return remaining

    @staticmethod
    def _actions_for_order(order: OrderPair) -> List[StopAction]:
        return [
            StopAction(
                stop_id=order.pickup_location.id,
                sequence=1,
                stop_type="PICKUP",
                address=order.pickup_location.name,
                latitude=order.pickup_location.latitude,
                longitude=order.pickup_location.longitude,
                items_to_load=order.items,
            ),
            StopAction(
                stop_id=order.delivery_location.id,
                sequence=2,
                stop_type="DELIVERY",
                address=order.delivery_location.name,
                latitude=order.delivery_location.latitude,
                longitude=order.delivery_location.longitude,
                items_to_unload=[item.id for item in order.items],
            ),
        ]

    def _evaluate_actions(
        self,
        vehicle: FleetVehicle,
        vehicle_index: int,
        actions: List[StopAction],
        *,
        order_index: int,
        start_node_index: Optional[int] = None,
        start_time_sec: Optional[int] = None,
        return_to_depot: bool = True,
        spatial_time_limit_seconds: Optional[float] = None,
        spatial_max_search_nodes: int = 2000,
        initial_rest_state: Optional[DriverRestState] = None,
    ) -> _EvaluatedRoute:
        remaining = self._remaining_seconds()
        current_node = vehicle_index if start_node_index is None else start_node_index
        start_time = vehicle.available_start_sec if start_time_sec is None else start_time_sec
        current_time = start_time
        current_weight = 0.0
        total_distance = 0.0
        scheduled: List[ScheduledStop] = []
        violations: List[str] = []

        order = self.orders[order_index]
        if not is_order_compatible_with_vehicle_and_warehouses(order, vehicle):
            violations.append(
                f"COMPATIBILITY:{order.order_number} không tương thích xe hoặc kho"
            )
        pickup_index = len(self.vehicles) + 2 * order_index
        prev_loc_key: Optional[str] = None
        for action in actions:
            node_index = pickup_index if action.stop_type == "PICKUP" else pickup_index + 1
            travel_seconds = round(self.request.duration_matrix_seconds[current_node][node_index])
            leg_start = round(current_time)
            total_distance += self.request.distance_matrix_meters[current_node][node_index]
            physical_arrival = current_time + travel_seconds
            if action.stop_type == "PICKUP":
                window_start, window_end = order.pickup_window_start_sec, order.pickup_window_end_sec
                curfews = order.pickup_curfew_windows
            else:
                window_start, window_end = order.delivery_window_start_sec, order.delivery_window_end_sec
                curfews = order.delivery_curfew_windows
            loc_key_self = location_identity(
                order.pickup_location if action.stop_type == "PICKUP" else order.delivery_location
            )
            service_time_sec, prev_loc_key = stop_effective_service_seconds(
                order, action.stop_type, prev_loc_key or loc_key_self
            )
            arrival = advance_past_curfews(
                max(physical_arrival, float(window_start)),
                service_time_sec,
                vehicle.payload_limit_kg,
                curfews,
            )
            if arrival > window_end:
                violations.append(f"TIME_WINDOW:{order.order_number} vượt khung phục vụ tại điểm {action.stop_type}")
            if arrival > vehicle.available_end_sec:
                violations.append(
                    f"VEHICLE_AVAILABILITY:{vehicle.plate_number} vượt giờ khả dụng"
                )

            current_weight += sum(item.weight_kg for item in action.items_to_load)
            current_weight -= sum(
                self.item_weight_by_id.get(item_id, 0.0)
                for item_id in action.items_to_unload
            )
            if current_weight > vehicle.payload_limit_kg + 1e-6:
                violations.append(
                    f"PAYLOAD:{vehicle.plate_number} vượt tải trọng tại {order.order_number}"
                )
            if current_weight < -1e-6:
                violations.append(
                    f"LOAD_STATE:{order.order_number} dỡ kiện chưa có trên xe"
                )

            rounded_arrival = round(arrival)
            departure = rounded_arrival + service_time_sec
            scheduled.append(
                ScheduledStop(
                    sequence=len(scheduled) + 1,
                    location_id=action.stop_id,
                    location_name=action.address,
                    stop_type=action.stop_type,
                    order_id=order.source_order_id or order.id,
                    allocation_id=order.id,
                    order_stop_id=(order.pickup_location.source_location_id if action.stop_type == "PICKUP"
                                   else order.delivery_location.source_location_id) or action.stop_id,
                    latitude=action.latitude,
                    longitude=action.longitude,
                    arrival_time_sec=rounded_arrival,
                    departure_time_sec=departure,
                    travel_time_sec=max(0, round(physical_arrival) - leg_start),
                    waiting_time_sec=max(0, rounded_arrival - round(physical_arrival)),
                    service_time_sec=service_time_sec,
                    items_loaded=[item.id for item in action.items_to_load],
                    items_unloaded=action.items_to_unload,
                    current_weight_kg=round(max(0.0, current_weight), 3),
                )
            )
            current_time = departure
            current_node = node_index

        end_node_idx: Optional[int] = None
        return_travel = 0
        return_waiting = 0
        mandatory_rest_sec = 0
        total_driving_sec = 0
        rest_breaks: List[RestBreakRecord] = []
        last_stop_rest_state = None
        end_rest_state = None
        if return_to_depot:
            end_node_idx = resolve_vehicle_end_node_index(
                self.vehicles, self.orders, vehicle_index, vehicle
            )
            if end_node_idx is not None:
                total_distance += self.request.distance_matrix_meters[current_node][end_node_idx]
                return_travel = round(self.request.duration_matrix_seconds[current_node][end_node_idx])
                current_time += return_travel
        total_driving_sec = (
            sum(int(getattr(st, "travel_time_sec", 0) or 0) for st in scheduled)
            + int(return_travel or 0)
        )
        if current_time > vehicle.available_end_sec and not violations:
            violations.append(f"VEHICLE_AVAILABILITY:{vehicle.plate_number} kết thúc chuyến sau giờ khả dụng")

        if not violations:
            rest_policy = getattr(self.request.policy, "driving_rest_policy", None)
            if needs_interprovincial_timeline(self.request, vehicle):
                timeline = schedule_route_timeline(
                    vehicle=vehicle,
                    vehicle_index=vehicle_index if start_node_index is None else start_node_index,
                    stops=scheduled,
                    order_by_id=self.order_by_id,
                    distance_matrix=self.request.distance_matrix_meters,
                    duration_matrix=self.request.duration_matrix_seconds,
                    stop_node_resolver=lambda s: (
                        pickup_index if s.stop_type == "PICKUP" else pickup_index + 1
                    ),
                    end_node_index=end_node_idx if return_to_depot else None,
                    rest_policy=rest_policy,
                    apply_jit_start=False,
                    initial_start_sec=start_time,
                    initial_rest_state=initial_rest_state,
                )
                if not timeline.feasible:
                    violations.append(f"VEHICLE_AVAILABILITY:{timeline.reason}")
                else:
                    for idx_s, t_stop in enumerate(timeline.scheduled_stops):
                        scheduled[idx_s] = t_stop.model_copy(
                            update={"current_weight_kg": scheduled[idx_s].current_weight_kg}
                        )
                    current_time = timeline.route_end_sec
                    total_distance = timeline.total_distance_meters
                    return_travel = timeline.return_travel_time_sec
                    return_waiting = timeline.return_waiting_time_sec
                    mandatory_rest_sec = timeline.mandatory_rest_sec
                    total_driving_sec = timeline.total_driving_sec
                    rest_breaks = timeline.rest_breaks
                    last_stop_rest_state = timeline.last_stop_rest_state
                    end_rest_state = timeline.end_rest_state

        # Fast checks: Nếu đã vi phạm tải trọng, trạng thái dỡ hoặc thời gian, bỏ qua xếp dỡ hình học nặng
        if not violations:
            vehicle_floor_area = vehicle.length_cm * vehicle.width_cm
            # 1. Kiểm tra kích thước từng kiện so với thùng xe
            for action in actions:
                for item in action.items_to_load:
                    if item.height_cm > vehicle.height_cm + 1e-6:
                        violations.append(
                            f"SPATIAL:ITEM_EXCEEDS_VEHICLE_DIMENSIONS: Kiện [{item.id}] cao hơn chiều cao thùng xe"
                        )
                        break
                    min_item_dim = min(item.length_cm, item.width_cm)
                    max_item_dim = max(item.length_cm, item.width_cm)
                    if min_item_dim > max(vehicle.length_cm, vehicle.width_cm) + 1e-6 or max_item_dim > max(vehicle.length_cm, vehicle.width_cm) + 1e-6:
                        violations.append(
                            f"SPATIAL:ITEM_EXCEEDS_VEHICLE_DIMENSIONS: Kiện [{item.id}] có kích thước vượt sàn xe"
                        )
                        break
                if violations:
                    break

        if not violations:
            # 2. Kiểm tra diện tích chiếm dụng đồng thời tại các điểm dừng
            current_area = 0.0
            item_area_by_id = {
                item.id: item.length_cm * item.width_cm
                for action in actions
                for item in action.items_to_load
            }
            vehicle_floor_area = effective_floor_capacity_cm2(vehicle, self.request.demo_stacking)
            for action in actions:
                current_area += sum(item.length_cm * item.width_cm for item in action.items_to_load)
                current_area -= sum(item_area_by_id.get(item_id, 0.0) for item_id in action.items_to_unload)
                if current_area > vehicle_floor_area + 1e-6:
                    violations.append(
                        f"SPATIAL:FLOOR_AREA_EXCEEDED: Tổng diện tích hàng ({current_area:.0f}cm2) vượt diện tích sàn xe ({vehicle_floor_area:.0f}cm2)"
                    )
                    break

        # 3. Thẩm định hình học chi tiết (chỉ chạy khi chưa có vi phạm nào và giới hạn budget 2,000 nodes cho baseline)
        spatial = None
        if not violations:
            cache_key = (
                tuple(
                    (
                        a.stop_id,
                        a.stop_type,
                        tuple(item.id for item in a.items_to_load),
                        tuple(a.items_to_unload),
                    )
                    for a in actions
                ),
                vehicle.length_cm,
                vehicle.width_cm,
                vehicle.height_cm,
                vehicle.door_position,
                vehicle.door_width_cm,
                vehicle.payload_limit_kg,
            )
            cached = self._spatial_cache.get(cache_key)
            time_limit = remaining
            if spatial_time_limit_seconds is not None:
                time_limit = min(time_limit, spatial_time_limit_seconds) if time_limit is not None else spatial_time_limit_seconds
            prev_time, prev_nodes = self._spatial_cache_budget.get(cache_key, (0.0, 0))
            needs_recheck = cached is None or (
                not cached.is_valid
                and cached.violation_code == "PLACEMENT_SEARCH_LIMIT_REACHED"
                and (
                    time_limit is None
                    or time_limit > prev_time + 0.05
                    or spatial_max_search_nodes > prev_nodes
                )
            )
            if needs_recheck:
                enforce_wb, _, _ = resolve_weight_balance_thresholds(
                    self.request.demo_stacking, self.request.policy
                )
                raw_spatial = validate_stop_actions(
                    self.request.demo_stacking,
                    vehicle,
                    actions,
                    max_search_nodes=spatial_max_search_nodes,
                    max_time_seconds=time_limit,
                    skip_unequal_if_equal_valid=not enforce_wb,
                )
                self._spatial_cache[cache_key] = enforce_spatial_weight_balance_if_needed(
                    self.request.demo_stacking,
                    raw_spatial,
                    cost_policy=self.request.policy,
                )
                self._spatial_cache_budget[cache_key] = (
                    float(time_limit) if time_limit is not None else float("inf"),
                    spatial_max_search_nodes,
                )
            spatial = self._spatial_cache[cache_key]
            if self.request.demo_stacking is not None:
                scheduled = sync_route_stacking_unloads(scheduled, spatial)
            if not spatial.is_valid:
                violations.append(f"SPATIAL:{spatial.error_message or spatial.violation_code or 'Bố trí xếp/dỡ không hợp lệ'}")
        resolved_end_loc = (
            resolve_vehicle_end_location(vehicle, scheduled, self.order_by_id)
            if return_to_depot
            else order.delivery_location
        )
        province_hops = extract_province_hops(
            vehicle, scheduled, self.order_by_id, resolved_end_loc
        )
        return _EvaluatedRoute(
            vehicle=vehicle,
            stops=scheduled,
            distance_meters=total_distance,
            duration_seconds=current_time - start_time,
            start_time_sec=start_time,
            spatial_validation=spatial,
            violations=violations,
            return_travel_time_sec=return_travel,
            return_waiting_time_sec=return_waiting,
            mandatory_rest_sec=mandatory_rest_sec,
            total_driving_sec=total_driving_sec,
            rest_breaks=rest_breaks,
            province_hops=province_hops,
            last_stop_rest_state=last_stop_rest_state,
            end_rest_state=end_rest_state,
        )

    @staticmethod
    def _is_driver_compatible(driver: DriverOption, vehicle: FleetVehicle) -> bool:
        return is_driver_compatible_with_vehicle(
            driver,
            vehicle.model_copy(update={"service_day_index": driver.service_day_index}),
        )

    def _route_cost(
        self, route: _EvaluatedRoute, driver: DriverOption,
        start_node_index: int, return_to_depot: bool,
    ) -> RouteCostBreakdown:
        step_balances = [
            st.weight_balance
            for st in (
                route.spatial_validation.step_states
                if route.spatial_validation is not None
                else ()
            )
            if getattr(st, "weight_balance", None) is not None
        ]
        return build_route_cost_breakdown(
            self.request,
            self.nodes,
            self.order_by_id,
            route.vehicle,
            driver,
            route.stops,
            route.distance_meters / 1000,
            route.duration_seconds / 60,
            start_node_index=start_node_index,
            return_to_depot=return_to_depot,
            rest_breaks=route.rest_breaks,
            step_balances=step_balances,
        )

    def _unavailable_direct(self, reason: str) -> BenchmarkMetric:
        return BenchmarkMetric(
            method_name="Direct Dedicated (Đơn lẻ)",
            description=DIRECT_DESCRIPTION,
            total_cost_vnd=0,
            total_distance_km=0,
            total_duration_minutes=0,
            vehicles_used=0,
            fuel_cost_vnd=0,
            vehicle_fixed_cost_vnd=0,
            driver_cost_vnd=0,
            cargo_holding_cost_vnd=0,
            late_delivery_penalty_vnd=0,
            is_feasible=False,
            violations=[reason],
        )

    def _calendar_salary_for_direct_span(
        self,
        planning_span_days: int,
        active_salary_vnd: int,
    ) -> int:
        if planning_span_days <= 0:
            return 0
        existing_max_day = max(
            (v.service_day_index for v in self.vehicles),
            default=0,
        )
        existing_span = existing_max_day + 1
        if planning_span_days <= existing_span:
            cal = calendar_salary_for_span(self.request, planning_span_days)
            return cal if cal > 0 else active_salary_vnd
        base_cal = calendar_salary_for_span(self.request, existing_span)
        if base_cal <= 0:
            return active_salary_vnd
        prev_cal = (
            calendar_salary_for_span(self.request, existing_span - 1)
            if existing_span > 1
            else 0
        )
        daily_rate = max(0, base_cal - prev_cal) or round(base_cal / existing_span)
        extra_days = planning_span_days - existing_span
        return base_cal + extra_days * daily_rate

    def _pair_vehicles_with_drivers_by_day(
        self,
        vehicle_slots: List[Tuple[int, FleetVehicle]],
        driver_slots: List[DriverOption],
    ) -> List[Tuple[int, FleetVehicle, DriverOption]]:
        drivers_by_day: Dict[int, List[DriverOption]] = defaultdict(list)
        for driver in driver_slots:
            drivers_by_day[driver.service_day_index].append(driver)

        vehicles_by_day: Dict[int, List[Tuple[int, FleetVehicle]]] = defaultdict(list)
        for matrix_v_idx, vehicle in vehicle_slots:
            vehicles_by_day[vehicle.service_day_index].append((matrix_v_idx, vehicle))

        paired_slots: List[Tuple[int, FleetVehicle, DriverOption]] = []
        for day_idx, day_vehicles in sorted(vehicles_by_day.items()):
            day_drivers = drivers_by_day.get(day_idx, [])
            if not day_drivers:
                continue
            # Sort vehicles by most restrictive compatibility first (fewest compatible drivers, then largest payload)
            compat_drivers_map: Dict[str, List[DriverOption]] = {}
            for _, v in day_vehicles:
                compat = [
                    d
                    for d in day_drivers
                    if self._is_driver_compatible(d, v)
                    and (d.available_end_sec is None or int(d.available_end_sec) > v.available_start_sec)
                ]
                day_cutoff = (day_idx + 1) * 86_400
                v_is_overnight = v.available_end_sec > day_cutoff
                compat.sort(
                    key=lambda d: (
                        0
                        if v_is_overnight == (d.available_end_sec is None or int(d.available_end_sec) > day_cutoff)
                        else 1,
                        d.fixed_salary_monthly_vnd,
                        d.trip_base_pay_vnd,
                        d.per_km_pay_vnd,
                        d.id,
                    )
                )
                compat_drivers_map[v.id] = compat

            ordered_vehicles = sorted(
                day_vehicles,
                key=lambda item: (
                    len(compat_drivers_map[item[1].id]),
                    -item[1].payload_limit_kg,
                    item[1].id,
                ),
            )
            used_driver_ids = set()
            used_vehicle_ids = set()
            for matrix_v_idx, v in ordered_vehicles:
                vehicle_id = v.source_vehicle_id or v.id
                if vehicle_id in used_vehicle_ids:
                    continue
                chosen_driver = next(
                    (
                        d
                        for d in compat_drivers_map[v.id]
                        if (d.source_driver_id or d.id) not in used_driver_ids
                    ),
                    None,
                )
                if chosen_driver is not None:
                    used_vehicle_ids.add(vehicle_id)
                    used_driver_ids.add(
                        chosen_driver.source_driver_id or chosen_driver.id
                    )
                    paired_slots.append((matrix_v_idx, v, chosen_driver))

        # A truck or driver with overlapping service slots cannot be assigned twice.
        # Keep the earliest continuous slot (including overnight multi-day shifts)
        # and skip later slots that overlap an already-kept window for the same
        # physical vehicle or driver.
        busy_until_vehicle: Dict[str, int] = {}
        busy_until_driver: Dict[str, int] = {}
        non_overlapping = []
        for matrix_idx, vehicle, driver in sorted(
            paired_slots,
            key=lambda slot: (slot[1].available_start_sec, slot[1].service_day_index, slot[1].id),
        ):
            vehicle_id = vehicle.source_vehicle_id or vehicle.id
            driver_id = driver.source_driver_id or driver.id
            driver_end = (
                int(driver.available_end_sec)
                if driver.available_end_sec is not None
                else vehicle.available_end_sec
            )
            end = min(vehicle.available_end_sec, driver_end)
            if vehicle.available_start_sec >= end:
                continue
            if vehicle.available_start_sec < busy_until_vehicle.get(vehicle_id, vehicle.available_start_sec):
                continue
            if vehicle.available_start_sec < busy_until_driver.get(driver_id, vehicle.available_start_sec):
                continue
            non_overlapping.append((matrix_idx, vehicle.model_copy(update={"available_end_sec": end}), driver))
            busy_until_vehicle[vehicle_id] = end
            busy_until_driver[driver_id] = end
        return non_overlapping

    @staticmethod
    def _floor_profile(vehicle: FleetVehicle) -> Tuple:
        return (
            vehicle.length_cm, vehicle.width_cm, vehicle.height_cm, vehicle.payload_limit_kg,
            vehicle.door_position, vehicle.door_width_cm,
        )

    def _passes_direct_load_bounds(self, order: OrderPair, vehicle: FleetVehicle) -> bool:
        if sum(item.weight_kg for item in order.items) > vehicle.payload_limit_kg + 1e-6:
            return False
        if sum(item.length_cm * item.width_cm for item in order.items) > effective_floor_capacity_cm2(vehicle, self.request.demo_stacking) + 1e-6:
            return False
        return all(
            item.height_cm <= vehicle.height_cm + 1e-6
            and (
                (item.length_cm <= vehicle.length_cm + 1e-6 and item.width_cm <= vehicle.width_cm + 1e-6)
                or (
                    resolve_can_rotate(item)
                    and item.width_cm <= vehicle.length_cm + 1e-6
                    and item.length_cm <= vehicle.width_cm + 1e-6
                )
            )
            for item in order.items
        )

    def _evaluate_direct_slot_routes(
        self,
        paired_slots: List[Tuple[int, FleetVehicle, DriverOption]],
        matrix_nodes: List[int],
        slot_route_nodes: List[List[int]],
        order_actions: List[List[StopAction]],
        rejected_loads: Set[Tuple[str, Tuple]],
        *,
        spatial_time_limit_seconds: float = 2.0,
        forbidden_slots: Optional[Dict[int, Set[int]]] = None,
    ) -> Tuple[Optional[List[OptimizedRoute]], bool]:
        """Evaluate node sequences per slot using timeline and 3D audits."""
        slot_count = len(paired_slots)
        routes: List[OptimizedRoute] = []
        has_invalid_load = False
        rest_policy = self.request.policy.driving_rest_policy
        rest_gap, _ = resolve_rest_policy_limits(rest_policy)
        last_driver_shift: Dict[str, Tuple[int, int, DriverRestState]] = {}
        for slot, (matrix_idx, vehicle, driver) in enumerate(paired_slots):
            nodes_seq = slot_route_nodes[slot]
            departure = vehicle.available_start_sec
            start_point = vehicle.depot
            start_node = matrix_idx
            driver_id = driver.source_driver_id or driver.id
            week = driver_week_index(driver, vehicle.service_day_index)
            rest_state = DriverRestState(total_driving_sec=driver.initial_weekly_driving_sec)
            previous_shift = last_driver_shift.get(driver_id)
            if nodes_seq and previous_shift is not None and is_rest_policy_enabled(rest_policy):
                previous_end, previous_week, previous_state = previous_shift
                gap = departure - previous_end
                if gap < rest_gap:
                    if forbidden_slots is not None:
                        forbidden_slots[(nodes_seq[0] - slot_count) // 2].add(slot)
                    return None, has_invalid_load
                rest_state = replace(previous_state)
                apply_driver_rest_credit(rest_state, gap, 0, rest_policy)
                if previous_week != week:
                    rest_state.total_driving_sec = driver.initial_weekly_driving_sec
            for pos in range(0, len(nodes_seq), 2):
                pickup_node = nodes_seq[pos]
                order_index = (pickup_node - slot_count) // 2
                order = self.orders[order_index]
                last_trip = pos + 2 >= len(nodes_seq)
                should_return = last_trip and (
                    getattr(vehicle, "return_to_depot", True)
                    or vehicle.end_depot is not None
                )
                trip = self._evaluate_actions(
                    vehicle,
                    matrix_idx,
                    order_actions[order_index],
                    order_index=order_index,
                    start_node_index=start_node,
                    start_time_sec=departure,
                    return_to_depot=should_return,
                    spatial_time_limit_seconds=spatial_time_limit_seconds,
                    initial_rest_state=rest_state,
                )
                spatial = trip.spatial_validation
                if trip.violations or spatial is None or not spatial.is_valid:
                    if not trip.violations or not all(
                        reason.startswith("SPATIAL:") for reason in trip.violations
                    ):
                        if forbidden_slots is not None:
                            forbidden_slots[order_index].add(slot)
                        return None, has_invalid_load
                    if spatial is None or spatial.violation_code != "PLACEMENT_SEARCH_LIMIT_REACHED":
                        rejected_loads.add((order.id, self._floor_profile(vehicle)))
                    has_invalid_load = True
                    departure += round(trip.duration_seconds)
                    start_point = order.delivery_location
                    start_node = matrix_nodes[pickup_node + 1]
                    continue
                end_time = departure + round(trip.duration_seconds)
                end_loc = (
                    resolve_vehicle_end_location(vehicle, trip.stops, self.order_by_id)
                    if last_trip
                    else order.delivery_location
                )
                routes.append(
                    OptimizedRoute(
                        route_id=f"direct:{vehicle.id}:{order.id}",
                        vehicle_id=vehicle.source_vehicle_id or vehicle.id,
                        managing_branch_id=vehicle.crew_branch_id,
                        service_day_index=vehicle.service_day_index,
                        start_time_sec=departure,
                        end_time_sec=end_time,
                        return_travel_time_sec=trip.return_travel_time_sec,
                        return_waiting_time_sec=trip.return_waiting_time_sec,
                        mandatory_rest_sec=trip.mandatory_rest_sec,
                        total_driving_sec=trip.total_driving_sec,
                        rest_breaks=trip.rest_breaks,
                        province_hops=trip.province_hops,
                        plate_number=vehicle.plate_number,
                        vehicle_length_cm=vehicle.length_cm,
                        vehicle_width_cm=vehicle.width_cm,
                        vehicle_height_cm=vehicle.height_cm,
                        driver_id=driver.source_driver_id or driver.id,
                        driver_name=driver.full_name,
                        driver_license_class=driver.license_class,
                        total_distance_km=trip.distance_meters / 1000,
                        total_duration_minutes=trip.duration_seconds / 60,
                        depot=start_point,
                        end_location=end_loc,
                        stops=trip.stops,
                        spatial_validation=spatial,
                        cost=self._route_cost(trip, driver, start_node, should_return),
                    )
                )
                departure = end_time
                rest_state = trip.last_stop_rest_state
                if not last_trip and rest_gap > 0 and rest_state is not None:
                    departure += rest_gap
                    rest_state = replace(rest_state)
                    apply_driver_rest_credit(rest_state, rest_gap, 0, rest_policy)
                if last_trip and trip.end_rest_state is not None:
                    last_driver_shift[driver_id] = (end_time, week, trip.end_rest_state)
                start_point = order.delivery_location
                start_node = matrix_nodes[pickup_node + 1]
        return (None if has_invalid_load else routes), has_invalid_load

    def _build_direct_seed_schedule(
        self,
        paired_slots: List[Tuple[int, FleetVehicle, DriverOption]],
        matrix_nodes: List[int],
        service_seconds: List[int],
        order_actions: List[List[StopAction]],
        allowed_by_order: List[List[int]],
        rejected_loads: Set[Tuple[str, Tuple]],
    ) -> Optional[Tuple[List[List[int]], List[OptimizedRoute]]]:
        """Construct and verify an exact cross-branch Direct seed with local repair."""
        slot_count = len(paired_slots)
        durations = materialize_road_matrix(self.request.duration_matrix_seconds)
        distances = materialize_road_matrix(self.request.distance_matrix_meters)
        rest_policy = getattr(self.request.policy, "driving_rest_policy", None)
        rest_enabled = is_rest_policy_enabled(rest_policy)
        rest_gap, max_weekly = resolve_rest_policy_limits(rest_policy)

        order_meta: List[Tuple[int, int, int, int, int, int, int]] = []
        for oi, order in enumerate(self.orders):
            if not allowed_by_order[oi]:
                return None
            pn = slot_count + 2 * oi
            mp, md = matrix_nodes[pn], matrix_nodes[pn + 1]
            lt = round(durations[mp][md])
            lr = estimate_driving_rest_lower_bound_sec(lt, rest_policy) if rest_enabled else 0
            order_meta.append((pn, service_seconds[pn], service_seconds[pn + 1], mp, md, lt, lr))

        end_node_by_slot = [
            resolve_vehicle_end_node_index(self.vehicles, self.orders, mi, v)
            for mi, v, _ in paired_slots
        ]
        floor_profiles = [self._floor_profile(vehicle) for _, vehicle, _ in paired_slots]

        forbidden_slots: Dict[int, Set[int]] = defaultdict(set)
        timed_out_profiles: Set[Tuple[str, Tuple]] = set()
        spread_work = (
            len(self.orders) >= 80
            and len({vehicle.service_day_index for _, vehicle, _ in paired_slots}) >= 3
        )
        slots_by_driver: Dict[str, List[int]] = defaultdict(list)
        for slot_idx, (_, _, drv) in enumerate(paired_slots):
            slots_by_driver[drv.source_driver_id or drv.id].append(slot_idx)

        def _violates_driver_slot_rest_gap(
            slot_idx: int,
            projected_end_sec: int,
            slot_ends: Dict[int, int],
        ) -> bool:
            if not rest_enabled or rest_gap <= 0:
                return False
            _, veh, drv = paired_slots[slot_idx]
            for other_slot in slots_by_driver.get(drv.source_driver_id or drv.id, ()):
                if other_slot == slot_idx or other_slot not in slot_ends:
                    continue
                if other_slot < slot_idx:
                    if veh.available_start_sec - slot_ends[other_slot] < rest_gap:
                        return True
                elif paired_slots[other_slot][1].available_start_sec - projected_end_sec < rest_gap:
                    return True
            return False

        def _slot_priority(vehicle: FleetVehicle, end_sec: int) -> Tuple[int, int]:
            elapsed_sec = end_sec - vehicle.available_start_sec
            if spread_work:
                return elapsed_sec, vehicle.service_day_index
            return vehicle.service_day_index, elapsed_sec

        def _surviving_slot_count(order_idx: int) -> int:
            order_obj = self.orders[order_idx]
            blocked = forbidden_slots[order_idx]
            return sum(
                1
                for slot_idx in allowed_by_order[order_idx]
                if slot_idx not in blocked
                and (order_obj.id, floor_profiles[slot_idx]) not in rejected_loads
                and (order_obj.id, floor_profiles[slot_idx]) not in timed_out_profiles
            )

        def _timing_pass(sort_mode: int) -> Optional[List[List[int]]]:
            slot_state = [
                {"cur_node": mi, "cur_time": v.available_start_sec, "nodes": []}
                for mi, v, _ in paired_slots
            ]
            timing_week_driving: Dict[Tuple[str, int], int] = {}
            timing_slot_ends: Dict[int, int] = {}
            indices = list(range(len(self.orders)))
            if sort_mode == 0:
                indices.sort(
                    key=lambda i: (
                        _surviving_slot_count(i),
                        self.orders[i].delivery_window_end_sec,
                        -order_meta[i][5],
                        i,
                    )
                )
            else:
                indices.sort(
                    key=lambda i: (
                        self.orders[i].delivery_window_end_sec,
                        _surviving_slot_count(i),
                        -order_meta[i][5],
                        i,
                    )
                )
            for oi in indices:
                order = self.orders[oi]
                pn, ps, ds, mp, md, lt, lr = order_meta[oi]
                blocked = forbidden_slots[oi]
                best = None
                for slot in allowed_by_order[oi]:
                    if slot in blocked:
                        continue
                    _, v, driver = paired_slots[slot]
                    if (
                        (order.id, floor_profiles[slot]) in rejected_loads
                        or (order.id, floor_profiles[slot]) in timed_out_profiles
                    ):
                        continue
                    st = slot_state[slot]
                    t_drive = round(durations[st["cur_node"]][mp])
                    t_rest = (
                        estimate_driving_rest_lower_bound_sec(t_drive, rest_policy)
                        if rest_enabled
                        else 0
                    )
                    arr_p = max(order.pickup_window_start_sec, st["cur_time"] + t_drive + t_rest)
                    if arr_p > order.pickup_window_end_sec:
                        continue
                    arr_d = max(order.delivery_window_start_sec, arr_p + ps + lt + lr)
                    if arr_d > order.delivery_window_end_sec:
                        continue
                    end_d = arr_d + ds
                    emi = end_node_by_slot[slot]
                    ret_d = 0
                    ret_t = 0
                    if emi is not None:
                        ret_d = round(durations[md][emi])
                        ret_t = ret_d + (
                            estimate_driving_rest_lower_bound_sec(ret_d, rest_policy)
                            if rest_enabled
                            else 0
                        )
                    if end_d + ret_t > v.available_end_sec:
                        continue
                    if _violates_driver_slot_rest_gap(slot, end_d + ret_t, timing_slot_ends):
                        continue
                    if max_weekly is not None:
                        drv_key = (driver.source_driver_id or driver.id, driver_week_index(driver, v.service_day_index))
                        if timing_week_driving.get(drv_key, driver.initial_weekly_driving_sec) + t_drive + lt + ret_d > max_weekly:
                            continue
                    dist_m = distances[st["cur_node"]][mp] + distances[mp][md]
                    rate = (
                        v.fuel_consumption_liters_per_100_km
                        * self.request.policy.fuel_price_per_liter_vnd
                        / 100
                        + driver.per_km_pay_vnd
                    )
                    score = (
                        *_slot_priority(v, end_d),
                        dist_m * rate,
                        v.payload_limit_kg,
                    )
                    if best is None or score < best[0]:
                        best = (score, slot, end_d, md, t_drive + lt, end_d + ret_t)
                if best is None:
                    return None
                _, slot, end_d, md, drive_add, slot_end_with_ret = best
                st = slot_state[slot]
                st["nodes"].extend([pn, pn + 1])
                st["cur_node"] = md
                st["cur_time"] = end_d
                timing_slot_ends[slot] = slot_end_with_ret
                _, sel_v, sel_d = paired_slots[slot]
                sel_key = (sel_d.source_driver_id or sel_d.id, driver_week_index(sel_d, sel_v.service_day_index))
                timing_week_driving[sel_key] = timing_week_driving.get(sel_key, sel_d.initial_weekly_driving_sec) + drive_add
            return [st["nodes"] for st in slot_state]

        slot_route_nodes = [[] for _ in paired_slots] if spread_work else _timing_pass(0)
        if slot_route_nodes is None:
            rem = self._remaining_seconds()
            if rem is None or rem >= 3.0:
                slot_route_nodes = _timing_pass(1)
        if slot_route_nodes is None:
            return None

        def _evaluate_seed_trip(
            slot_idx: int,
            order_idx: int,
            start_node: int,
            departure_sec: int,
            should_return: bool,
            rest_state: Optional[DriverRestState],
        ) -> Optional[_EvaluatedRoute]:
            mi, veh, _ = paired_slots[slot_idx]
            order_obj = self.orders[order_idx]
            pf = self._floor_profile(veh)
            limit = min(1.5, 0.04 + 0.01 * len(order_obj.items))
            probe_nodes = 600 if len(self.orders) >= 80 else 2000
            trip = self._evaluate_actions(
                veh,
                mi,
                order_actions[order_idx],
                order_index=order_idx,
                start_node_index=start_node,
                start_time_sec=departure_sec,
                return_to_depot=should_return,
                spatial_time_limit_seconds=limit,
                spatial_max_search_nodes=probe_nodes,
                initial_rest_state=rest_state,
            )
            spatial = trip.spatial_validation
            if (
                spatial is not None
                and not spatial.is_valid
                and spatial.violation_code == "PLACEMENT_SEARCH_LIMIT_REACHED"
                and len(order_obj.items) >= 40
                and limit < 2.0
            ):
                rem = self._remaining_seconds()
                if rem is None or rem >= 2.0:
                    retry_limit = 2.0 if rem is None else min(2.0, rem * 0.4)
                    trip = self._evaluate_actions(
                        veh,
                        mi,
                        order_actions[order_idx],
                        order_index=order_idx,
                        start_node_index=start_node,
                        start_time_sec=departure_sec,
                        return_to_depot=should_return,
                        spatial_time_limit_seconds=retry_limit,
                        spatial_max_search_nodes=2000,
                        initial_rest_state=rest_state,
                    )
                    spatial = trip.spatial_validation
            if trip.violations or spatial is None or not spatial.is_valid:
                if trip.violations and all(r.startswith("SPATIAL:") for r in trip.violations):
                    if spatial is None or spatial.violation_code != "PLACEMENT_SEARCH_LIMIT_REACHED":
                        rejected_loads.add((order_obj.id, pf))
                    else:
                        forbidden_slots[order_idx].add(slot_idx)
                        rem = self._remaining_seconds()
                        if rem is None or rem >= 2.0:
                            timed_out_profiles.add((order_obj.id, pf))
                else:
                    forbidden_slots[order_idx].add(slot_idx)
                return None
            return trip

        for attempt in range(max(4, len(self.orders) // 8)):
            self._remaining_seconds()
            constraint_snapshot = (
                len(rejected_loads)
                + len(timed_out_profiles)
                + sum(len(v) for v in forbidden_slots.values())
            )
            unplaced = list(range(len(self.orders))) if spread_work and attempt == 0 else []
            slot_end_state: List[Tuple[int, int, Optional[DriverRestState]]] = []
            driver_week_driving: Dict[Tuple[str, int], int] = {}
            slot_return_driving: Dict[int, int] = {}
            slot_final_end: Dict[int, int] = {}
            for slot, (mi, v, drv) in enumerate(paired_slots):
                drv_key = (drv.source_driver_id or drv.id, driver_week_index(drv, v.service_day_index))
                driver_week_driving.setdefault(drv_key, drv.initial_weekly_driving_sec)
                nodes_seq = slot_route_nodes[slot]
                kept_nodes: List[int] = []
                dep = v.available_start_sec
                sn = mi
                rest_state = None
                drop_rest = False
                for pos in range(0, len(nodes_seq), 2):
                    pn = nodes_seq[pos]
                    oi = (pn - slot_count) // 2
                    if drop_rest:
                        unplaced.append(oi)
                        continue
                    order = self.orders[oi]
                    pf = self._floor_profile(v)
                    if (
                        (order.id, pf) in rejected_loads
                        or (order.id, pf) in timed_out_profiles
                        or slot in forbidden_slots[oi]
                    ):
                        unplaced.append(oi)
                        drop_rest = True
                        continue
                    last_trip = pos + 2 >= len(nodes_seq)
                    should_ret = last_trip and (
                        getattr(v, "return_to_depot", True) or v.end_depot is not None
                    )
                    eval_rest = rest_state
                    if eval_rest is None and driver_week_driving[drv_key] > drv.initial_weekly_driving_sec:
                        eval_rest = DriverRestState(total_driving_sec=driver_week_driving[drv_key])
                    trip_dep = dep
                    trip = _evaluate_seed_trip(slot, oi, sn, trip_dep, should_ret, eval_rest)
                    if trip is None:
                        unplaced.append(oi)
                        drop_rest = True
                        continue
                    kept_nodes.extend([pn, pn + 1])
                    prev_ret = slot_return_driving.get(slot, 0)
                    slot_return_driving[slot] = int(trip.return_travel_time_sec or 0)
                    driver_week_driving[drv_key] += int(trip.total_driving_sec) - prev_ret
                    if last_trip:
                        slot_final_end[slot] = trip_dep + round(trip.duration_seconds)
                    dep = (
                        trip.stops[-1].departure_time_sec
                        if trip.stops
                        else (trip_dep + round(trip.duration_seconds))
                    )
                    sn = matrix_nodes[pn + 1]
                    rest_state = trip.last_stop_rest_state
                    if rest_gap > 0 and rest_state is not None:
                        dep += rest_gap
                        rest_state = replace(rest_state)
                        apply_driver_rest_credit(rest_state, rest_gap, 0, rest_policy)
                slot_route_nodes[slot] = kept_nodes
                slot_end_state.append((sn, dep, rest_state))

            if not unplaced:
                routes, _ = self._evaluate_direct_slot_routes(
                    paired_slots,
                    matrix_nodes,
                    slot_route_nodes,
                    order_actions,
                    rejected_loads,
                    spatial_time_limit_seconds=2.0,
                    forbidden_slots=forbidden_slots,
                )
                if routes is not None:
                    return slot_route_nodes, routes
                post_eval_constraints = (
                    len(rejected_loads)
                    + len(timed_out_profiles)
                    + sum(len(v) for v in forbidden_slots.values())
                )
                if post_eval_constraints == constraint_snapshot:
                    break
                continue

            unplaced.sort(
                key=lambda i: (
                    -len(self.orders[i].items) if spread_work else 0,
                    _surviving_slot_count(i),
                    self.orders[i].delivery_window_end_sec,
                    -order_meta[i][5],
                    i,
                )
            )
            repaired_all = True
            for oi in unplaced:
                self._remaining_seconds()
                order = self.orders[oi]
                pn, ps, ds, mp, md, lt, lr = order_meta[oi]
                candidates = []
                for slot in allowed_by_order[oi]:
                    if slot in forbidden_slots[oi]:
                        continue
                    mi, v, driver = paired_slots[slot]
                    pf = floor_profiles[slot]
                    if (order.id, pf) in rejected_loads or (order.id, pf) in timed_out_profiles:
                        continue
                    sn, dep, _ = slot_end_state[slot]
                    t_drive = round(durations[sn][mp])
                    t_rest = (
                        estimate_driving_rest_lower_bound_sec(t_drive, rest_policy)
                        if rest_enabled
                        else 0
                    )
                    arr_p = max(order.pickup_window_start_sec, dep + t_drive + t_rest)
                    if arr_p > order.pickup_window_end_sec:
                        continue
                    arr_d = max(order.delivery_window_start_sec, arr_p + ps + lt + lr)
                    if arr_d > order.delivery_window_end_sec:
                        continue
                    end_d = arr_d + ds
                    emi = end_node_by_slot[slot]
                    ret_d = 0
                    ret_t = 0
                    if emi is not None:
                        ret_d = round(durations[md][emi])
                        ret_t = ret_d + (
                            estimate_driving_rest_lower_bound_sec(ret_d, rest_policy)
                            if rest_enabled
                            else 0
                        )
                    if end_d + ret_t > v.available_end_sec:
                        continue
                    if _violates_driver_slot_rest_gap(slot, end_d + ret_t, slot_final_end):
                        continue
                    if max_weekly is not None:
                        drv_key = (driver.source_driver_id or driver.id, driver_week_index(driver, v.service_day_index))
                        if (
                            driver_week_driving.get(drv_key, driver.initial_weekly_driving_sec)
                            - slot_return_driving.get(slot, 0)
                            + t_drive
                            + lt
                            + ret_d
                            > max_weekly
                        ):
                            continue
                    dist_m = distances[sn][mp] + distances[mp][md]
                    rate = (
                        v.fuel_consumption_liters_per_100_km
                        * self.request.policy.fuel_price_per_liter_vnd
                        / 100
                        + driver.per_km_pay_vnd
                    )
                    candidates.append(
                        (
                            (
                                -v.length_cm * v.width_cm if spread_work and len(order.items) >= 20 else 0,
                                *_slot_priority(v, end_d),
                                dist_m * rate,
                                v.payload_limit_kg,
                            ),
                            slot,
                        )
                    )
                candidates.sort()
                placed_slot = None
                for _, slot in candidates:
                    mi, v, drv = paired_slots[slot]
                    pf = self._floor_profile(v)
                    if (order.id, pf) in rejected_loads or (order.id, pf) in timed_out_profiles:
                        continue
                    sn, dep, rest_state = slot_end_state[slot]
                    should_ret = bool(
                        getattr(v, "return_to_depot", True) or v.end_depot is not None
                    )
                    drv_key = (drv.source_driver_id or drv.id, driver_week_index(drv, v.service_day_index))
                    eval_rest = rest_state
                    if eval_rest is None and driver_week_driving.get(drv_key, drv.initial_weekly_driving_sec) > drv.initial_weekly_driving_sec:
                        eval_rest = DriverRestState(total_driving_sec=driver_week_driving[drv_key])
                    trip = _evaluate_seed_trip(slot, oi, sn, dep, should_ret, eval_rest)
                    if trip is None:
                        continue
                    placed_slot = slot
                    slot_route_nodes[slot].extend([pn, pn + 1])
                    prev_ret = slot_return_driving.get(slot, 0)
                    slot_return_driving[slot] = int(trip.return_travel_time_sec or 0)
                    driver_week_driving[drv_key] = (
                        driver_week_driving.get(drv_key, drv.initial_weekly_driving_sec)
                        + int(trip.total_driving_sec)
                        - prev_ret
                    )
                    slot_final_end[slot] = dep + round(trip.duration_seconds)
                    next_dep = trip.stops[-1].departure_time_sec if trip.stops else (dep + round(trip.duration_seconds))
                    next_rest = trip.last_stop_rest_state
                    if rest_gap > 0 and next_rest is not None:
                        next_dep += rest_gap
                        next_rest = replace(next_rest)
                        apply_driver_rest_credit(next_rest, rest_gap, 0, rest_policy)
                    slot_end_state[slot] = (md, next_dep, next_rest)
                    break
                if placed_slot is None:
                    repaired_all = False
                    break
            if not repaired_all:
                new_constraints = (
                    len(rejected_loads)
                    + len(timed_out_profiles)
                    + sum(len(v) for v in forbidden_slots.values())
                )
                if new_constraints > constraint_snapshot or (spread_work and attempt == 0):
                    rebuilt = _timing_pass(0) or _timing_pass(1)
                    if rebuilt is not None:
                        slot_route_nodes = rebuilt
                        continue
                return None
        return None

    def _solve_direct_schedule(
        self,
        paired_slots: List[Tuple[int, FleetVehicle, DriverOption]],
        rejected_loads: Set[Tuple[str, Tuple]],
        routing_budget_ms: int,
    ) -> Optional[List[OptimizedRoute]]:
        if not paired_slots:
            return None

        # Every pickup must be followed immediately by its own delivery. Between
        # orders, the empty vehicle drives directly to the next pickup.
        rest_policy = getattr(self.request.policy, "driving_rest_policy", None)
        rest_enabled = is_rest_policy_enabled(rest_policy)
        slot_count = len(paired_slots)
        matrix_nodes = [matrix_idx for matrix_idx, _, _ in paired_slots]
        service_seconds = [0] * slot_count
        order_actions = [self._actions_for_order(order) for order in self.orders]
        for order_index, (order, actions) in enumerate(zip(self.orders, order_actions)):
            pickup_index = len(self.vehicles) + 2 * order_index
            matrix_nodes.extend((pickup_index, pickup_index + 1))
            p_svc, p_key = stop_effective_service_seconds(order, actions[0].stop_type, None)
            d_svc, _ = stop_effective_service_seconds(order, actions[1].stop_type, p_key)
            service_seconds.append(p_svc)
            service_seconds.append(d_svc)
        order_node_end = len(matrix_nodes)

        def _order_transit(origin_node: int, dest_node: int) -> int:
            drive = round(self.request.duration_matrix_seconds[matrix_nodes[origin_node]][matrix_nodes[dest_node]])
            return drive + (estimate_driving_rest_lower_bound_sec(drive, rest_policy) if rest_enabled else 0)

        minimum_work = sum(
            service_seconds[node] + service_seconds[node + 1] + _order_transit(node, node + 1)
            for node in range(slot_count, order_node_end, 2)
        )
        if minimum_work > sum(vehicle.available_end_sec - vehicle.available_start_sec for _, vehicle, _ in paired_slots):
            return None

        start_nodes = list(range(slot_count))
        end_nodes: List[int] = []
        dummy_end_solver_node: Optional[int] = None
        for slot, (matrix_idx, vehicle, _) in enumerate(paired_slots):
            end_matrix_idx = resolve_vehicle_end_node_index(
                self.vehicles, self.orders, matrix_idx, vehicle
            )
            if end_matrix_idx is None:
                if dummy_end_solver_node is None:
                    dummy_end_solver_node = len(matrix_nodes)
                    matrix_nodes.append(-1)
                    service_seconds.append(0)
                end_nodes.append(dummy_end_solver_node)
            elif end_matrix_idx == matrix_idx:
                end_nodes.append(slot)
            else:
                solver_end = len(matrix_nodes)
                matrix_nodes.append(end_matrix_idx)
                service_seconds.append(0)
                end_nodes.append(solver_end)

        manager = pywrapcp.RoutingIndexManager(len(matrix_nodes), slot_count, start_nodes, end_nodes)
        routing = pywrapcp.RoutingModel(manager)
        durations = materialize_road_matrix(self.request.duration_matrix_seconds)
        distances = materialize_road_matrix(self.request.distance_matrix_meters)

        def travel(from_index: int, to_index: int) -> int:
            origin, destination = manager.IndexToNode(from_index), manager.IndexToNode(to_index)
            if dummy_end_solver_node is not None and (destination == dummy_end_solver_node or origin == dummy_end_solver_node):
                return 0
            drive = round(durations[matrix_nodes[origin]][matrix_nodes[destination]])
            rest_lb = estimate_driving_rest_lower_bound_sec(drive, rest_policy) if rest_enabled else 0
            return service_seconds[origin] + drive + rest_lb

        horizon = max(vehicle.available_end_sec for _, vehicle, _ in paired_slots)
        time_index = routing.RegisterTransitCallback(travel)
        routing.AddDimension(time_index, horizon, horizon, False, "DirectShift")
        schedule = routing.GetDimensionOrDie("DirectShift")

        toll_matrix = getattr(self.request, "toll_matrix_vnd", None)
        for slot, (_, vehicle, driver) in enumerate(paired_slots):
            fuel_per_km = vehicle.fuel_consumption_liters_per_100_km * self.request.policy.fuel_price_per_liter_vnd / 100
            per_km = fuel_per_km + driver.per_km_pay_vnd
            trip_cost = vehicle.fixed_operating_cost_vnd + driver.trip_base_pay_vnd
            toll_factor = float(getattr(vehicle, "toll_factor", 1.0) or 1.0)

            def cost(
                from_index: int,
                to_index: int,
                rate: float = per_km,
                fixed: int = trip_cost,
                t_factor: float = toll_factor,
            ) -> int:
                origin, destination = manager.IndexToNode(from_index), manager.IndexToNode(to_index)
                if dummy_end_solver_node is not None and (destination == dummy_end_solver_node or origin == dummy_end_solver_node):
                    return 0
                m_from = matrix_nodes[origin]
                m_to = matrix_nodes[destination]
                meters = distances[m_from][m_to]
                # Retain distance as a tie-breaker when different legs round to the same VND.
                arc_cost = round(meters * (rate + 1))
                if (
                    toll_matrix is not None
                    and m_from < len(toll_matrix)
                    and m_to < len(toll_matrix[m_from])
                ):
                    arc_cost += round(float(toll_matrix[m_from][m_to]) * t_factor * 1000)
                is_pickup = slot_count <= origin < order_node_end and (origin - slot_count) % 2 == 0
                return arc_cost + (fixed * 1000 if is_pickup else 0)

            routing.SetArcCostEvaluatorOfVehicle(routing.RegisterTransitCallback(cost), slot)
            day_penalty_vnd = max(
                5_000_000,
                min(50_000_000, self.request.policy.unassigned_order_penalty_vnd),
            )
            excess_day = max(0, vehicle.service_day_index - getattr(self, "_min_required_day", 0))
            day_delay_scaled = day_penalty_vnd * excess_day * 1000
            if day_delay_scaled > 0:
                routing.SetFixedCostOfVehicle(day_delay_scaled, slot)
            start, end = routing.Start(slot), routing.End(slot)
            schedule.CumulVar(start).SetValue(vehicle.available_start_sec)
            schedule.CumulVar(end).SetRange(vehicle.available_start_sec, vehicle.available_end_sec)
            routing.AddVariableMinimizedByFinalizer(schedule.CumulVar(end))

        allowed_by_order: List[List[int]] = []
        compat_cache: Dict[Tuple[Any, ...], bool] = {}
        for order_index, order in enumerate(self.orders):
            self._remaining_seconds()
            pickup_node = slot_count + order_index * 2
            pickup = manager.NodeToIndex(pickup_node)
            delivery = manager.NodeToIndex(pickup_node + 1)
            allowed = []
            profile_eligibility = {}
            pickup_service = service_seconds[pickup_node]
            delivery_service = service_seconds[pickup_node + 1]
            loaded_travel = round(durations[matrix_nodes[pickup_node]][matrix_nodes[pickup_node + 1]])
            loaded_rest = estimate_driving_rest_lower_bound_sec(loaded_travel, rest_policy) if rest_enabled else 0
            allowed_v_ids = getattr(order, "allowed_source_vehicle_ids", None) or ()
            for slot, (_, vehicle, _) in enumerate(paired_slots):
                compat_key = (
                    vehicle.source_vehicle_id or vehicle.id,
                    vehicle.id if vehicle.id in allowed_v_ids else None,
                    getattr(vehicle, "temperature_mode", "DRY"),
                    bool(getattr(vehicle, "allows_hazmat", False)),
                    vehicle.payload_limit_kg,
                    vehicle.length_cm,
                    bool(getattr(vehicle, "has_tail_lift", False)),
                )
                is_compat = compat_cache.get(compat_key)
                if is_compat is None:
                    is_compat = is_order_compatible_with_vehicle_and_warehouses(order, vehicle)
                    compat_cache[compat_key] = is_compat
                if not is_compat:
                    continue
                earliest_pickup = max(order.pickup_window_start_sec, vehicle.available_start_sec)
                earliest_delivery = max(
                    order.delivery_window_start_sec,
                    earliest_pickup + pickup_service + loaded_travel + loaded_rest,
                )
                if (earliest_pickup > order.pickup_window_end_sec
                    or earliest_delivery > order.delivery_window_end_sec
                    or earliest_delivery + delivery_service > vehicle.available_end_sec):
                    continue
                profile = self._floor_profile(vehicle)
                if (order.id, profile) in rejected_loads:
                    continue
                if profile not in profile_eligibility:
                    profile_eligibility[profile] = self._passes_direct_load_bounds(order, vehicle)
                if profile_eligibility[profile]:
                    allowed.append(slot)
            compat_cache.clear()
            if not allowed or order.pickup_window_start_sec > horizon or order.delivery_window_start_sec > horizon:
                return None
            allowed_by_order.append(allowed)
            schedule.CumulVar(pickup).SetRange(order.pickup_window_start_sec, min(horizon, order.pickup_window_end_sec))
            schedule.CumulVar(delivery).SetRange(order.delivery_window_start_sec, min(horizon, order.delivery_window_end_sec))
            routing.VehicleVar(pickup).SetValues(allowed)
            routing.VehicleVar(delivery).SetValues(allowed)
            routing.AddPickupAndDelivery(pickup, delivery)
            routing.solver().Add(routing.NextVar(pickup) == delivery)

        def _extract_ortools_routes(sol) -> Tuple[Optional[List[OptimizedRoute]], bool]:
            slot_nodes: List[List[int]] = []
            for slot in range(slot_count):
                nodes_seq: List[int] = []
                index = sol.Value(routing.NextVar(routing.Start(slot)))
                while not routing.IsEnd(index):
                    p_node = manager.IndexToNode(index)
                    d_index = sol.Value(routing.NextVar(index))
                    nodes_seq.extend([p_node, manager.IndexToNode(d_index)])
                    index = sol.Value(routing.NextVar(d_index))
                slot_nodes.append(nodes_seq)
            return self._evaluate_direct_slot_routes(
                paired_slots,
                matrix_nodes,
                slot_nodes,
                order_actions,
                rejected_loads,
            )

        if len(self.orders) >= 40:
            seeded = self._build_direct_seed_schedule(
                paired_slots,
                matrix_nodes,
                service_seconds,
                order_actions,
                allowed_by_order,
                rejected_loads,
            )
            if seeded is None:
                return None
            seed_node_routes, seed_routes = seeded
            try:
                remaining = self._remaining_seconds()
            except _DirectDeadlineExceeded:
                return seed_routes
            if remaining is None:
                polish_ms = min(routing_budget_ms, 3000)
            elif remaining >= 3.5:
                polish_ms = min(
                    routing_budget_ms,
                    3000 if len(self.orders) >= 80 else routing_budget_ms,
                    max(1000, int((remaining - 2.0) * 600)),
                )
            else:
                polish_ms = 0
            if polish_ms >= 1000:
                init_params = pywrapcp.DefaultRoutingSearchParameters()
                routing.CloseModelWithParameters(init_params)
                assignment = routing.ReadAssignmentFromRoutes(seed_node_routes, True)
                if assignment is not None:
                    gls_params = pywrapcp.DefaultRoutingSearchParameters()
                    gls_params.local_search_metaheuristic = (
                        routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
                    )
                    gls_params.solution_limit = 20
                    gls_params.time_limit.FromMilliseconds(polish_ms)
                    improved = routing.SolveFromAssignmentWithParameters(assignment, gls_params)
                    if improved is not None:
                        try:
                            polished_routes, _ = _extract_ortools_routes(improved)
                        except _DirectDeadlineExceeded:
                            return seed_routes
                        if polished_routes is not None:
                            return polished_routes
            return seed_routes

        params = pywrapcp.DefaultRoutingSearchParameters()
        params.first_solution_strategy = routing_enums_pb2.FirstSolutionStrategy.PARALLEL_CHEAPEST_INSERTION
        params.local_search_metaheuristic = routing_enums_pb2.LocalSearchMetaheuristic.GUIDED_LOCAL_SEARCH
        params.solution_limit = 20 if len(self.orders) >= 20 else 30
        remaining = self._remaining_seconds()
        params.time_limit.FromMilliseconds(routing_budget_ms if remaining is None else max(1, min(routing_budget_ms, int(remaining * 1000))))
        solution = routing.SolveWithParameters(params)
        if solution is None:
            if routing.status() == routing_enums_pb2.RoutingSearchStatus.ROUTING_FAIL_TIMEOUT:
                raise _DirectRoutingTimeout
            return None
        routes, has_invalid_load = _extract_ortools_routes(solution)
        if routes is None and rest_enabled and not has_invalid_load:
            seeded = self._build_direct_seed_schedule(
                paired_slots,
                matrix_nodes,
                service_seconds,
                order_actions,
                allowed_by_order,
                rejected_loads,
            )
            if seeded is not None:
                return seeded[1]
        return routes

    def compute_direct_dedicated(self) -> BenchmarkMetric:
        """Schedule sequential single-order trips in the available truck and driver shifts."""
        if not self.orders or not self.vehicles or not self.drivers:
            return self._unavailable_direct("INPUT:Không có đủ đơn, xe hoặc tài xế để đối chuẩn")

        slots = self._pair_vehicles_with_drivers_by_day(list(enumerate(self.vehicles)), self.drivers)
        days = sorted({vehicle.service_day_index for _, vehicle, _ in slots})
        routes = None
        rejected_loads: Set[Tuple[str, Tuple]] = set()
        # Try up to 2 days first, add a midpoint horizon for 4+ day spans so
        # multi-week fleets do not jump straight to the full planning tail.
        if len(days) > 3:
            horizons = list(dict.fromkeys([*days[:2], days[len(days) // 2], days[-1]]))
        else:
            horizons = days[:2] + (days[-1:] if len(days) > 2 else [])
        search_timed_out = False
        self._min_required_day = 0
        try:
            for index, day_limit in enumerate(horizons):
                self._horizon_deadline = None
                try:
                    overall_remaining = self._remaining_seconds()
                    day_slots = [slot for slot in slots if slot[1].service_day_index <= day_limit]
                    is_last_horizon = index == len(horizons) - 1
                    if len(self.orders) >= 80 and overall_remaining is not None and not is_last_horizon:
                        # Keep enough time to evaluate a wider schedule if a shorter one stalls.
                        self._horizon_deadline = time.perf_counter() + overall_remaining / (len(horizons) - index)
                    while True:
                        prior_rejections = len(rejected_loads)
                        remaining = self._remaining_seconds()
                        budget_ms = 4500 if len(self.orders) >= 80 else 1500
                        full_budget_ms = budget_ms
                        if remaining is not None and len(self.orders) >= 80 and index > 0:
                            # Share the remaining time with later horizons and the cargo audit,
                            # capping only the final horizon's fast GLS polish (~6-11s) with retry fallback.
                            full_budget_ms = max(
                                1, int(remaining * 800)
                            )
                            if is_last_horizon:
                                fast_cap_ms = max(
                                    6000, min(11_000, len(self.orders) * 60)
                                )
                                budget_ms = min(full_budget_ms, fast_cap_ms)
                            else:
                                budget_ms = full_budget_ms
                        try:
                            routes = self._solve_direct_schedule(day_slots, rejected_loads, budget_ms)
                        except _DirectRoutingTimeout:
                            if not (
                                len(self.orders) >= 80
                                and is_last_horizon
                                and budget_ms < full_budget_ms
                            ):
                                raise
                            retry_remaining = self._remaining_seconds()
                            if retry_remaining < 2.0:
                                raise
                            retry_budget_ms = max(1, int(retry_remaining * 800))
                            routes = self._solve_direct_schedule(day_slots, rejected_loads, retry_budget_ms)
                        if routes or len(self.orders) >= 40 or len(rejected_loads) == prior_rejections:
                            break
                    if not routes:
                        self._remaining_seconds()
                except _DirectRoutingTimeout:
                    search_timed_out = True
                    self._min_required_day = day_limit + 1
                    continue
                except _DirectDeadlineExceeded:
                    search_timed_out = True
                    if self._horizon_deadline is not None:
                        self._min_required_day = day_limit + 1
                        continue
                    return self._unavailable_direct("TIMEOUT:Hết thời gian tính phương án đối chuẩn.")
                except TimeoutError:
                    return self._unavailable_direct("CANCELLED:Đã dừng tính phương án đối chuẩn.")
                if routes:
                    break
                self._min_required_day = day_limit + 1
        finally:
            self._min_required_day = 0
            self._horizon_deadline = None
        if not routes:
            if search_timed_out:
                return self._unavailable_direct("TIMEOUT:Chưa tìm được lịch đơn lẻ trong thời gian tìm kiếm.")
            return self._unavailable_direct("ASSIGNMENT_UNAVAILABLE:Chưa tìm được lịch chuyến đơn lẻ giao đủ trong các ca khả dụng.")

        costs = [route.cost for route in routes if route.cost is not None]
        fuel = sum(cost.fuel_cost_vnd for cost in costs)
        fixed = sum(cost.vehicle_fixed_cost_vnd for cost in costs)
        active_driver_salary = sum(
            cost.driver_fixed_salary_allocation_vnd for cost in costs
        )
        driver_trip_pay = sum(cost.driver_trip_pay_vnd for cost in costs)
        driver_cost = active_driver_salary + driver_trip_pay
        holding = sum(cost.cargo_holding_cost_vnd for cost in costs)
        late_penalty = sum(
            cost.late_delivery_penalty_vnd for cost in costs
        )
        total_route_cost_vnd = sum(cost.total_cost_vnd for cost in costs)
        planning_span_days = route_schedule_span_days(routes)
        physical_vehicle_count = len({route.vehicle_id for route in routes})
        calendar_salary_vnd = self._calendar_salary_for_direct_span(
            planning_span_days,
            active_driver_salary,
        )
        idle_salary_vnd = max(0, calendar_salary_vnd - active_driver_salary)
        operational_late_penalty_vnd = operational_late_penalty_for_stops(
            self.request,
            [route.stops for route in routes],
            order_by_id=self.order_by_id,
        )
        selection_score_vnd = (
            total_route_cost_vnd + idle_salary_vnd + operational_late_penalty_vnd
        )

        return BenchmarkMetric(
            method_name="Direct Dedicated (Đơn lẻ)",
            description=DIRECT_DESCRIPTION,
            total_cost_vnd=total_route_cost_vnd,
            total_distance_km=round(
                sum(route.total_distance_km for route in routes), 2
            ),
            total_duration_minutes=round(
                sum(route.total_duration_minutes for route in routes), 2
            ),
            vehicles_used=len(routes),
            fuel_cost_vnd=fuel,
            vehicle_fixed_cost_vnd=fixed,
            driver_cost_vnd=driver_cost,
            cargo_holding_cost_vnd=holding,
            late_delivery_penalty_vnd=late_penalty,
            planning_span_days=planning_span_days,
            physical_vehicle_count=physical_vehicle_count,
            driver_calendar_salary_vnd=calendar_salary_vnd,
            driver_idle_salary_allocation_vnd=idle_salary_vnd,
            operational_late_penalty_vnd=operational_late_penalty_vnd,
            selection_score_vnd=selection_score_vnd,
            is_feasible=True,
            violations=[],
            routes=routes,
        )

    @staticmethod
    def _savings(
        baseline: BenchmarkMetric, optimized_cost: int
    ) -> Tuple[Optional[int], Optional[float]]:
        if not baseline.is_feasible or baseline.total_cost_vnd <= 0:
            return None, None
        difference = baseline.total_cost_vnd - optimized_cost
        return difference, round(difference / baseline.total_cost_vnd * 100, 2)

    def build_comparison(
        self,
        ortools_routes: List[OptimizedRoute],
        ortools_total_cost_vnd: int,
        ortools_total_distance_km: float,
        ortools_total_duration_minutes: float,
        ortools_is_feasible: bool = True,
        ortools_violations: Optional[List[str]] = None,
        *,
        direct_metric: Optional[BenchmarkMetric] = None,
    ) -> BenchmarkComparisonResponse:
        if direct_metric is None:
            direct_metric = self.compute_direct_dedicated()
        ortools_fuel = sum(route.cost.fuel_cost_vnd for route in ortools_routes if route.cost)
        ortools_fixed = sum(
            route.cost.vehicle_fixed_cost_vnd for route in ortools_routes if route.cost
        )
        ortools_active_driver_salary = sum(
            route.cost.driver_fixed_salary_allocation_vnd
            for route in ortools_routes
            if route.cost
        )
        ortools_driver = sum(
            route.cost.driver_fixed_salary_allocation_vnd
            + route.cost.driver_trip_pay_vnd
            for route in ortools_routes
            if route.cost
        )
        ortools_holding = sum(
            route.cost.cargo_holding_cost_vnd for route in ortools_routes if route.cost
        )
        ortools_late_penalty = sum(
            route.cost.late_delivery_penalty_vnd
            for route in ortools_routes
            if route.cost
        )
        ortools_span_days = route_schedule_span_days(ortools_routes)
        vehicle_by_id = {v.id: v for v in self.vehicles}
        ortools_phys_vehicles = len(
            {
                (
                    vehicle_by_id[route.vehicle_id].source_vehicle_id
                    or route.vehicle_id
                )
                if route.vehicle_id in vehicle_by_id
                else route.vehicle_id.split("::day:")[0]
                for route in ortools_routes
            }
        )
        ortools_calendar_salary = (
            self._calendar_salary_for_direct_span(
                ortools_span_days,
                ortools_active_driver_salary,
            )
            if ortools_routes
            else 0
        )
        ortools_idle_salary = max(
            0, ortools_calendar_salary - ortools_active_driver_salary
        )
        ortools_operational_late = operational_late_penalty_for_stops(
            self.request, [route.stops for route in ortools_routes], order_by_id=self.order_by_id,
        )
        ortools_selection_score = ortools_total_cost_vnd + ortools_idle_salary + ortools_operational_late

        ortools_metric = BenchmarkMetric(
            method_name="Google OR-Tools Metaheuristic",
            description="Nghiệm khả thi tốt nhất tìm thấy trong giới hạn thời gian",
            total_cost_vnd=ortools_total_cost_vnd,
            total_distance_km=round(ortools_total_distance_km, 2),
            total_duration_minutes=round(ortools_total_duration_minutes, 2),
            vehicles_used=len(ortools_routes),
            fuel_cost_vnd=ortools_fuel,
            vehicle_fixed_cost_vnd=ortools_fixed,
            driver_cost_vnd=ortools_driver,
            cargo_holding_cost_vnd=ortools_holding,
            late_delivery_penalty_vnd=ortools_late_penalty,
            planning_span_days=ortools_span_days,
            physical_vehicle_count=ortools_phys_vehicles,
            driver_calendar_salary_vnd=ortools_calendar_salary,
            driver_idle_salary_allocation_vnd=ortools_idle_salary,
            operational_late_penalty_vnd=ortools_operational_late,
            selection_score_vnd=ortools_selection_score,
            is_feasible=ortools_is_feasible,
            violations=ortools_violations or [],
        )
        direct_saving, direct_percent = self._savings(
            direct_metric, ortools_total_cost_vnd
        )
        return BenchmarkComparisonResponse(
            or_tools=ortools_metric,
            direct_dedicated=direct_metric,
            savings_vs_direct_vnd=direct_saving,
            savings_vs_direct_percent=direct_percent,
        )
