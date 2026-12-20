"""Packing-aware adaptive large-neighborhood search for the lab benchmark.

The solver combines four destroy operators (random, worst-cost, related and
string removal) with greedy/regret-2/regret-3 repair. Operator weights adapt to
accepted improvements. Cheap packing checks prune the search; the returned
solution is independently audited by the production spatial validator.
"""

import copy
import math
import os
import random
import sys
import time
from dataclasses import dataclass
from typing import Any, Callable, Dict, FrozenSet, List, Optional, Sequence, Set, Tuple

project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
if project_root not in sys.path:
    sys.path.insert(0, project_root)

from ..interprovincial import (
    FleetRegionContext,
    InsertionTimeline,
    build_fleet_region_context,
    driver_week_index,
    driver_driving_history,
    max_calendar_driving_seconds,
    calendar_week_origin,
    calendar_week_totals,
    is_order_compatible_with_vehicle_and_warehouses,
    is_order_out_of_vehicle_region,
    resolve_order_intra_region,
    resolve_rest_policy_limits,
)
from ..route_costing import resolve_order_grace_end_sec
from ..planning_objective import (
    has_daily_resource_slots_for_fleet,
    resolve_operational_late_daily_weight_vnd,
)
from ..packing_rules import resolve_weight_balance_thresholds
from ..models import (
    advance_past_curfews,
    materialize_road_matrix,
)
from ..search_policy import resolve_auto_convergence_thresholds
from .models import (
    CostPolicy,
    DriverOption,
    FleetVehicle,
    OptimizationSolution,
    OptimizedRoute,
    OrderPair,
    ScheduledStop,
)
from .route_evaluator import (
    RouteEvaluation,
    clone_route_evaluation,
    clone_stops,
    pack_scheduled_route,
    schedule_and_evaluate_route,
)
from .solution_validator import audit_solution, repair_and_audit_solution
from .greedy_insertion import solve_greedy
from .objective import solution_key
from .legacy_solver import LegacyHybridALNSSolver
from .stop_moves import ranked_stop_moves


@dataclass
class _Insertion:
    order_id: str
    vehicle_index: int
    stops: List[ScheduledStop]
    evaluation: RouteEvaluation
    delta_cost: int


class HybridALNSSolver:
    def __init__(
        self,
        vehicles: List[FleetVehicle],
        drivers: List[DriverOption],
        orders: List[OrderPair],
        policy: CostPolicy,
        distance_matrix: List[List[float]],
        duration_matrix: List[List[float]],
        node_id_to_index: Dict[str, int],
        *,
        time_limit_sec: Optional[float] = 3.0,
        max_iterations: int = 500,
        random_seed: int = 0,
        final_spatial_time_limit_sec: float = 2.0,
        final_repair_time_limit_sec: float = 3.0,
        initial_solution: Optional[OptimizationSolution] = None,
        post_audit_reserve_sec: float = 0.0,
        early_stop_patience: int = 0,
        has_verified_plan: bool = False,
        enable_repair_option_cache: bool = True,
        objective_first: Optional[bool] = None,
        tail_span_guidance_vnd_per_hour: int = 0,
        skip_consolidation: bool = False,
        stop_event: Optional[Any] = None,
        progress_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
        max_refine_after_stop_sec: float = 6.0,
        is_rolling: bool = False,
        required_source_ids: Optional[Sequence[str]] = None,
        audit_on_improvement: bool = False,
        verified_solution_callback: Optional[Callable[[OptimizationSolution], None]] = None,
        small_neighborhood: bool = False,
    ):
        if time_limit_sec is not None and time_limit_sec <= 0:
            raise ValueError("time_limit_sec must be greater than zero")
        if post_audit_reserve_sec < 0 or (time_limit_sec is not None and post_audit_reserve_sec >= time_limit_sec):
            raise ValueError("post_audit_reserve_sec must be nonnegative and smaller than time_limit_sec")
        if final_spatial_time_limit_sec <= 0:
            raise ValueError("final_spatial_time_limit_sec must be greater than zero")
        if len(drivers) < len(vehicles):
            raise ValueError("Mỗi xe ứng viên phải có một tài xế trong benchmark")
        self.vehicles = vehicles
        self.drivers = drivers
        self._week_origin = calendar_week_origin(drivers)
        self._driver_driving_history = driver_driving_history(drivers)
        self.orders = orders
        self.order_by_id = {order.id: order for order in orders}
        self.cargo_by_id = {item.id: item for order in orders for item in order.items}
        self.policy = policy
        self.distance_matrix = materialize_road_matrix(distance_matrix)
        self.duration_matrix = materialize_road_matrix(duration_matrix)
        self.node_id_to_index = node_id_to_index
        self.time_limit_sec: Optional[float] = float(time_limit_sec) if time_limit_sec is not None else None
        self._unbounded: bool = self.time_limit_sec is None
        self._budget_ref: float = float(self.time_limit_sec) if self.time_limit_sec is not None else 120.0
        self.post_audit_reserve_sec = post_audit_reserve_sec
        self.max_iterations = max_iterations
        self.random_seed = random_seed
        self.small_neighborhood = small_neighborhood
        self.final_spatial_time_limit_sec = final_spatial_time_limit_sec
        self.final_repair_time_limit_sec = final_repair_time_limit_sec
        self.initial_solution = initial_solution
        self.early_stop_patience = early_stop_patience
        self.has_verified_plan = has_verified_plan
        self.stopped_for_patience = False
        self.stop_event = stop_event
        self.progress_callback = progress_callback
        self.audit_on_improvement = bool(audit_on_improvement)
        self.verified_solution_callback = verified_solution_callback
        self.max_refine_after_stop_sec = max(0.5, float(max_refine_after_stop_sec))
        self.is_rolling = bool(is_rolling)
        self._required_source_ids: Set[str] = set(required_source_ids or ())
        self._in_post_stop_refine: bool = False
        self._live_best_key: Optional[Tuple[int, int, int, int, int]] = None
        self._last_live_emit_at: float = 0.0
        self.rng = random.Random(random_seed)
        self._route_cache: Dict[
            Tuple[Tuple[object, ...], Tuple[Tuple[str, str], ...]],
            RouteEvaluation,
        ] = {}
        self._quick_route_cache: Dict[
            Tuple[Tuple[object, ...], Tuple[Tuple[str, str], ...]],
            RouteEvaluation,
        ] = {}
        self.enable_repair_option_cache = enable_repair_option_cache
        self._packing_cache: Dict[Tuple[object, ...], Tuple[bool, str, int]] = {}
        self._resource_profile_cache: Dict[int, Tuple[object, ...]] = {}
        self._order_vehicle_compatibility: Dict[Tuple[str, str], bool] = {}
        self._last_elimination_path: List[List[List[ScheduledStop]]] = []
        self._last_split_candidates: List[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ] = []
        self._last_diversified_candidates: List[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ] = []
        max_vehicle_end_sec = max(
            (int(getattr(vehicle, "available_end_sec", 0) or 0) for vehicle in vehicles),
            default=0,
        )
        self._has_multi_day = (
            len({getattr(vehicle, "service_day_index", 0) for vehicle in vehicles}) > 1
            or (
                max_vehicle_end_sec > 86_400
                and (bool(self.policy.calendar_payroll_by_span) or self.is_rolling)
            )
        )
        self._last_tail_split_routes: Optional[List[List[ScheduledStop]]] = None
        self._objective_first = True if objective_first is None else bool(objective_first)
        self._vehicle_guidance_vnd = 0 if self._objective_first else 1_000_000
        self._same_order_guidance_vnd = 2_000_000
        self._day_guidance_vnd = 15_000 if self._has_multi_day else 50_000
        self._tail_span_guidance_vnd_per_hour = max(0, int(tail_span_guidance_vnd_per_hour))
        self._out_of_region_penalty_vnd = max(
            0, int(getattr(self.policy, "out_of_region_order_penalty_vnd", 250_000) or 0)
        )
        self._region_ctx: FleetRegionContext = build_fleet_region_context(
            self.vehicles,
            distance_matrix=self.distance_matrix,
            node_id_to_index=self.node_id_to_index,
            drivers=self.drivers,
        )
        self._order_out_of_region_cache: Dict[Tuple[str, int], int] = {}
        self._skip_consolidation = bool(skip_consolidation)
        self._calendar_salary_cache: Dict[int, int] = {}
        self._allow_empty_insertion_competition = False
        self._compete_with_empty_vehicles = self._objective_first
        self._op_late_daily_weight_vnd = resolve_operational_late_daily_weight_vnd(
            self.policy.unassigned_order_penalty_vnd,
            self.policy.late_delivery_penalty_mode,
        )
        self._grace_end_by_order_id: Dict[str, int] = (
            {order.id: resolve_order_grace_end_sec(order, self.policy) for order in orders}
            if self._op_late_daily_weight_vnd > 0
            else {}
        )
        self._tail_target_end_sec = (
            max(1, int(getattr(self.policy, "delivery_grace_days", 3))) * 86_400
        )
        self._route_pool: List[Tuple[int, List[ScheduledStop]]] = []
        self._route_pool_index: Dict[Tuple[int, FrozenSet[str]], Tuple[int, int]] = {}

        self.destroy_operators: Dict[
            str, Callable[[List[List[ScheduledStop]], int], Tuple[List[List[ScheduledStop]], List[str]]]
        ] = {
            "route": self._destroy_route,
            "small": self._destroy_small_routes,
            "late_day": self._destroy_late_days,
            "expensive_veh": self._destroy_expensive_vehicle,
            "cluster": self._destroy_cluster,
            "worst": self._destroy_worst,
            "related": self._destroy_related,
            "heavy": self._destroy_heavy,
            "string": self._destroy_string,
            "random": self._destroy_random,
        }
        self.repair_operators = ("regret2", "regret3", "greedy")
        self.destroy_weights = {
            "route": 2.0,
            "small": 2.0,
            "late_day": 2.4 if self._has_multi_day else 0.5,
            "expensive_veh": 2.6,
            "cluster": 1.8,
            "worst": 1.5,
            "related": 1.2,
            "heavy": 1.2,
            "string": 1.0,
            "random": 0.8,
        }
        self._split_groups: Dict[str, List[str]] = {}
        for order in orders:
            if order.split_group_id:
                self._split_groups.setdefault(order.split_group_id, []).append(order.id)
        if self._split_groups:
            self.destroy_operators["split_group"] = self._destroy_split_group
            self.destroy_weights["split_group"] = 1.8
        self.repair_weights = {
            "regret2": 1.5,
            "regret3": 1.5,
            "greedy": 0.8,
        }

    @staticmethod
    def _route_key(stops: Sequence[ScheduledStop]) -> Tuple[Tuple[str, str], ...]:
        return tuple((stop.stop_type, stop.order_id or "") for stop in stops)

    def _resource_profile(self, vehicle_index: int) -> Tuple[object, ...]:
        """Return every resource attribute that can change route evaluation.

        Vehicle and depot IDs are intentionally excluded. Benchmark datasets
        often model several interchangeable resources with distinct IDs; the
        matrix rows and economic/physical attributes capture real differences.
        """
        cached = self._resource_profile_cache.get(vehicle_index)
        if cached is not None:
            return cached
        vehicle = self.vehicles[vehicle_index]
        driver = self.drivers[vehicle_index]
        depot_index = self.node_id_to_index[vehicle.depot.id]
        end_depot = getattr(vehicle, "end_depot", None)
        end_depot_index = (
            self.node_id_to_index[end_depot.id]
            if end_depot is not None
            else (depot_index if getattr(vehicle, "return_to_depot", True) else None)
        )
        service_indices = sorted(
            {
                self.node_id_to_index[location.id]
                for order in self.orders
                for location in (order.pickup_location, order.delivery_location)
            }
        )
        toll_matrix = getattr(self.policy, "toll_matrix_vnd", None)
        profile = (
            vehicle.service_day_index,
            vehicle.available_start_sec,
            vehicle.available_end_sec,
            driver.service_day_index,
            bool(getattr(driver, "allows_overnight", False)),
            getattr(driver, "available_end_sec", None),
            getattr(driver, "home_location_id", None),
            getattr(driver, "home_province_code", None),
            bool(getattr(driver, "strict_home_location", False)),
            driver.initial_weekly_driving_sec,
            vehicle.length_cm,
            vehicle.width_cm,
            vehicle.height_cm,
            vehicle.payload_limit_kg,
            vehicle.door_position,
            vehicle.door_width_cm,
            bool(getattr(vehicle, "return_to_depot", True)),
            vehicle.temperature_mode,
            vehicle.allows_hazmat,
            bool(getattr(vehicle, "has_tail_lift", False)),
            float(getattr(vehicle, "toll_factor", 1.0)),
            vehicle.fuel_consumption_liters_per_100_km,
            vehicle.load_fuel_surcharge_percent_at_full_payload,
            vehicle.fixed_operating_cost_vnd,
            tuple(self.distance_matrix[depot_index][index] for index in service_indices),
            tuple(self.duration_matrix[depot_index][index] for index in service_indices),
            tuple(self.distance_matrix[index][end_depot_index] for index in service_indices)
            if end_depot_index is not None
            else (),
            tuple(self.duration_matrix[index][end_depot_index] for index in service_indices)
            if end_depot_index is not None
            else (),
            tuple(toll_matrix[depot_index][index] for index in service_indices)
            if toll_matrix is not None and depot_index < len(toll_matrix)
            else (),
            tuple(toll_matrix[index][end_depot_index] for index in service_indices)
            if toll_matrix is not None and end_depot_index is not None and end_depot_index < len(toll_matrix)
            else (),
            driver.fixed_salary_monthly_vnd,
            driver.trip_base_pay_vnd,
            driver.per_km_pay_vnd,
        )
        self._resource_profile_cache[vehicle_index] = profile
        return profile

    def _order_vehicle_compatible(self, order: OrderPair, vehicle: FleetVehicle) -> bool:
        key = (order.id, vehicle.id)
        compatible = self._order_vehicle_compatibility.get(key)
        if compatible is None:
            compatible = is_order_compatible_with_vehicle_and_warehouses(order, vehicle)
            self._order_vehicle_compatibility[key] = compatible
        return compatible

    def _evaluate_route(
        self,
        vehicle_index: int,
        stops: List[ScheduledStop],
        *,
        allow_layout_search: bool = True,
        scheduled_evaluation: Optional[RouteEvaluation] = None,
    ) -> RouteEvaluation:
        key = (
            self._resource_profile(vehicle_index),
            self._route_key(stops),
            allow_layout_search,
        )
        cached = self._route_cache.get(key)
        if cached is not None:
            return clone_route_evaluation(cached)
        if scheduled_evaluation is not None:
            evaluation = pack_scheduled_route(
                self.vehicles[vehicle_index],
                scheduled_evaluation,
                self.cargo_by_id,
                self.policy,
                allow_layout_search=allow_layout_search,
                packing_cache=self._packing_cache,
            )
        else:
            evaluation = schedule_and_evaluate_route(
                self.vehicles[vehicle_index],
                self.drivers[vehicle_index],
                stops,
                self.order_by_id,
                self.cargo_by_id,
                self.policy,
                self.distance_matrix,
                self.duration_matrix,
                self.node_id_to_index,
                allow_layout_search=allow_layout_search,
                packing_cache=self._packing_cache,
                order_vehicle_compatible=self._order_vehicle_compatible,
            )
        self._route_cache[key] = clone_route_evaluation(evaluation)
        return evaluation

    def _evaluate_route_without_packing(
        self, vehicle_index: int, stops: List[ScheduledStop],
        *, insertion_timeline: Optional[InsertionTimeline] = None,
    ) -> RouteEvaluation:
        """Reject temporal/load-invalid sequences before geometric packing."""
        key = (self._resource_profile(vehicle_index), self._route_key(stops))
        cached = self._quick_route_cache.get(key)
        if cached is not None:
            # Insertion ranking only reads the timeline. The packing pass
            # below evaluates a private copy before returning an option.
            if insertion_timeline is not None:
                return cached
            return clone_route_evaluation(cached)
        evaluation = schedule_and_evaluate_route(
            self.vehicles[vehicle_index],
            self.drivers[vehicle_index],
            stops,
            self.order_by_id,
            self.cargo_by_id,
            self.policy,
            self.distance_matrix,
            self.duration_matrix,
            self.node_id_to_index,
            use_fast_packing=False,
            order_vehicle_compatible=self._order_vehicle_compatible,
            insertion_timeline=insertion_timeline,
        )
        self._quick_route_cache[key] = (
            evaluation
            if insertion_timeline is not None
            else clone_route_evaluation(evaluation)
        )
        return evaluation

    @staticmethod
    def _clone_routes(routes: Sequence[Sequence[ScheduledStop]]) -> List[List[ScheduledStop]]:
        return [clone_stops(route) for route in routes]

    @staticmethod
    def _copy_route_lists(routes: Sequence[Sequence[ScheduledStop]]) -> List[List[ScheduledStop]]:
        return [list(route) for route in routes]

    def _record_single_pool_route(
        self,
        v_idx: int,
        stops: Sequence[ScheduledStop],
        evaluation: Optional[RouteEvaluation] = None,
    ) -> None:
        """Deduplicate and record one feasible route into self._route_pool."""
        if not stops or v_idx >= len(self.vehicles):
            return
        ev = (
            evaluation
            if evaluation is not None and evaluation.feasible and evaluation.cost is not None
            else self._evaluate_route(v_idx, list(stops))
        )
        if not ev.feasible or ev.cost is None:
            return
        orders_served = frozenset(
            stop.order_id
            for stop in ev.stops
            if stop.stop_type == "PICKUP" and stop.order_id
        )
        if not orders_served:
            return
        route_cost = int(ev.cost.total_cost_vnd)
        pool_key = (v_idx, orders_served)
        pool_cap = 2400 if (self._has_multi_day and len(self.orders) >= 80) else 1200
        existing = self._route_pool_index.get(pool_key)
        if existing is not None:
            pos, old_cost = existing
            if route_cost < old_cost:
                self._route_pool[pos] = (v_idx, clone_stops(ev.stops))
                self._route_pool_index[pool_key] = (pos, route_cost)
        elif len(self._route_pool) < pool_cap:
            pos = len(self._route_pool)
            self._route_pool.append((v_idx, clone_stops(ev.stops)))
            self._route_pool_index[pool_key] = (pos, route_cost)

    def _record_pool_routes(
        self, routes: Sequence[Sequence[ScheduledStop]]
    ) -> None:
        """Deduplicate and record feasible single routes into self._route_pool."""
        for v_idx, stops in enumerate(routes):
            if stops:
                self._record_single_pool_route(v_idx, stops)

    def _export_alns_route_pool(
        self, max_routes: Optional[int] = None
    ) -> List[Tuple[str, List[ScheduledStop]]]:
        """Export diverse, cost-efficient ALNS pool routes keyed by vehicle slot ID."""
        effective_max = (
            (280 if (self._has_multi_day and len(self.orders) >= 80) else 160)
            if max_routes is None
            else int(max_routes)
        )
        if not self._route_pool or effective_max <= 0:
            return []
        ranked: List[Tuple[float, int, int, int, FrozenSet[str], List[ScheduledStop]]] = []
        seen_sig: Set[Tuple[int, Tuple[Tuple[str, str], ...]]] = set()
        for v_idx, stops in self._route_pool:
            if not stops or v_idx >= len(self.vehicles):
                continue
            r_key = (v_idx, self._route_key(stops))
            if r_key in seen_sig:
                continue
            ev = self._evaluate_route(v_idx, stops)
            if not ev.feasible or ev.cost is None:
                continue
            orders_served = frozenset(
                s.order_id for s in ev.stops if s.stop_type == "PICKUP" and s.order_id
            )
            if not orders_served:
                continue
            seen_sig.add(r_key)
            r_cost = int(ev.cost.total_cost_vnd)
            late_pen = self._route_operational_late_vnd(ev.stops)
            cost_per_order = (r_cost + late_pen) / max(1, len(orders_served))
            ranked.append((cost_per_order, -len(orders_served), r_cost, v_idx, orders_served, ev.stops))

        ranked.sort(key=lambda row: (row[0], row[1], row[2], row[3]))
        selected_positions: List[int] = []
        selected_set: Set[int] = set()
        by_order_counts: Dict[str, int] = {oid: 0 for oid in self.order_by_id}
        per_order_quota = 3 if effective_max > 160 else 2
        for pos, (_cpo, _neg_cnt, _cost, _v_idx, orders_served, _stops) in enumerate(ranked):
            if any(by_order_counts.get(oid, 0) < per_order_quota for oid in orders_served):
                selected_positions.append(pos)
                selected_set.add(pos)
                for oid in orders_served:
                    if oid in by_order_counts:
                        by_order_counts[oid] += 1
                if len(selected_positions) >= effective_max:
                    break
        if len(selected_positions) < effective_max:
            for pos in range(len(ranked)):
                if pos in selected_set:
                    continue
                selected_positions.append(pos)
                selected_set.add(pos)
                if len(selected_positions) >= effective_max:
                    break

        return [
            (self.vehicles[ranked[pos][3]].id, clone_stops(ranked[pos][5]))
            for pos in selected_positions
        ]

    def _route_cost(self, vehicle_index: int, stops: List[ScheduledStop]) -> int:
        if not stops:
            return 0
        evaluation = self._evaluate_route(vehicle_index, stops)
        if not evaluation.feasible or evaluation.cost is None:
            return self.policy.unassigned_order_penalty_vnd * len(self.orders)
        return evaluation.cost.total_cost_vnd

    def _make_stops(self, order: OrderPair) -> Tuple[ScheduledStop, ScheduledStop]:
        item_ids = [item.id for item in order.items]
        pickup = ScheduledStop(
            sequence=0,
            stop_type="PICKUP",
            location_id=order.pickup_location.id,
            location_name=order.pickup_location.name,
            order_id=order.id,
            order_number=order.order_number,
            items_loaded=item_ids,
        )
        delivery = ScheduledStop(
            sequence=0,
            stop_type="DELIVERY",
            location_id=order.delivery_location.id,
            location_name=order.delivery_location.name,
            order_id=order.id,
            order_number=order.order_number,
            items_unloaded=item_ids,
        )
        return pickup, delivery

    def _candidate_positions(self, route_length: int) -> List[Tuple[int, int]]:
        if route_length <= 20:
            return [
                (pickup, delivery)
                for pickup in range(route_length + 1)
                for delivery in range(pickup + 1, route_length + 2)
            ]
        # Tuyến dài: luôn thử các cặp chèn liền kề (p, p+1) và cửa sổ ghép gối đầu cục bộ
        positions: Set[Tuple[int, int]] = set()
        max_local_span = 6
        for p in range(route_length + 1):
            upper_d = min(route_length + 1, p + max_local_span)
            for d in range(p + 1, upper_d + 1):
                positions.add((p, d))
        positions.add((0, route_length + 1))
        step = max(1, route_length // 5)
        anchors = sorted(set([0, route_length] + list(range(step, route_length, step))))
        for p in anchors:
            for d in anchors:
                if d > p:
                    positions.add((p, min(d, route_length + 1)))
        return sorted(positions)

    def _route_window_and_driving(
        self,
        vehicle_index: int,
        stops: Sequence[ScheduledStop],
        evaluation: Optional[RouteEvaluation] = None,
    ) -> Optional[Tuple[int, int, int]]:
        if not stops:
            return None
        if evaluation is None:
            evaluation = self._evaluate_route_without_packing(vehicle_index, list(stops))
            if not evaluation.feasible:
                return None
        ev_stops = evaluation.stops or stops
        veh = self.vehicles[vehicle_index]
        start_sec = max(
            int(veh.available_start_sec),
            int(ev_stops[0].arrival_time_sec) - int(ev_stops[0].travel_time_sec),
        )
        end_sec = start_sec + int(round(float(evaluation.duration_minutes) * 60.0))
        return start_sec, end_sec, int(getattr(evaluation, "total_driving_sec", 0) or 0)

    def _route_span_day(
        self,
        vehicle_index: int,
        stops: Sequence[ScheduledStop],
        evaluation: Optional[RouteEvaluation] = None,
    ) -> int:
        if not stops:
            return 0
        day_span = self.vehicles[vehicle_index].service_day_index + 1
        win = self._route_window_and_driving(vehicle_index, stops, evaluation)
        if win is not None:
            return max(day_span, 1 + (max(0, int(win[1]) - 1) // 86_400))
        last_dep = int(getattr(stops[-1], "departure_time_sec", 0) or 0)
        return max(day_span, 1 + (max(0, last_dep - 1) // 86_400)) if last_dep > 0 else day_span

    def _route_operational_late_vnd(
        self,
        stops: Sequence[ScheduledStop],
    ) -> int:
        weight = self._op_late_daily_weight_vnd
        if weight <= 0 or not stops:
            return 0
        latest_by_source: Dict[str, int] = {}
        grace_by_source: Dict[str, int] = {}
        for stop in stops:
            if stop.stop_type != "DELIVERY" or not stop.order_id:
                continue
            grace_end = self._grace_end_by_order_id.get(stop.order_id)
            if grace_end is None:
                continue
            order = self.order_by_id.get(stop.order_id)
            source_id = (order.source_order_id or order.id) if order is not None else stop.order_id
            grace_by_source.setdefault(source_id, grace_end)
            prev = latest_by_source.get(source_id)
            if prev is None or stop.arrival_time_sec > prev:
                latest_by_source[source_id] = stop.arrival_time_sec
        total = 0
        for source_id, arr_sec in latest_by_source.items():
            late_sec = max(0, arr_sec - grace_by_source[source_id])
            if late_sec > 0:
                total += round(weight * late_sec / 86_400)
        return total

    def _tail_span_guidance_vnd(
        self,
        vehicle_index: int,
        stops: Sequence[ScheduledStop],
        evaluation: Optional[RouteEvaluation] = None,
    ) -> int:
        rate = self._tail_span_guidance_vnd_per_hour
        if rate <= 0 or not stops:
            return 0
        win = self._route_window_and_driving(vehicle_index, stops, evaluation)
        end_sec = win[1] if win is not None else int(getattr(stops[-1], "departure_time_sec", 0) or 0)
        excess_sec = max(0, int(end_sec) - self._tail_target_end_sec)
        return round(excess_sec / 3600.0 * rate) if excess_sec > 0 else 0

    def _has_cross_day_resource_conflict(
        self,
        routes: Sequence[Sequence[ScheduledStop]],
        candidate_v_idx: int,
        cand_start: int,
        cand_end: int,
        cand_drives: tuple[tuple[int, int], ...],
    ) -> bool:
        """Enforce cross-day physical truck, driver rest, and weekly driving limits."""
        cand_v = self.vehicles[candidate_v_idx]
        cand_day = cand_v.service_day_index
        phys_v = cand_v.source_vehicle_id or cand_v.id
        rest_gap, max_weekly = resolve_rest_policy_limits(
            getattr(self.policy, "driving_rest_policy", None)
        )
        cand_d = self.drivers[candidate_v_idx] if candidate_v_idx < len(self.drivers) else None
        phys_d = (cand_d.source_driver_id or cand_d.id) if cand_d is not None else None
        drives = list(self._driver_driving_history.get(phys_d, ())) + list(cand_drives)

        for other_idx, other_stops in enumerate(routes):
            if not other_stops or other_idx == candidate_v_idx:
                continue
            ov = self.vehicles[other_idx]
            o_phys_v = ov.source_vehicle_id or ov.id
            od = self.drivers[other_idx] if other_idx < len(self.drivers) else None
            o_phys_d = (od.source_driver_id or od.id) if od is not None else None
            same_veh = o_phys_v == phys_v
            same_drv = phys_d is not None and o_phys_d == phys_d
            if not same_veh and not same_drv:
                continue
            if same_veh and ov.service_day_index == cand_day:
                return True
            if same_drv and ov.service_day_index == cand_day:
                return True
            other_eval = self._evaluate_route_without_packing(other_idx, list(other_stops))
            o_win = self._route_window_and_driving(other_idx, other_stops, other_eval) if other_eval.feasible else None
            if o_win is None:
                continue
            o_start, o_end, _ = o_win
            if same_veh and cand_start < o_end and o_start < cand_end:
                return True
            if same_drv:
                if cand_start < o_end + rest_gap and o_start < cand_end + rest_gap:
                    return True
                drives.extend(other_eval.driving_intervals)
        return max_weekly is not None and max_calendar_driving_seconds(drives, self._week_origin) > max_weekly

    def _precompute_cross_day_context(
        self, routes: Sequence[Sequence[ScheduledStop]]
    ) -> Tuple[
        int,
        Optional[int],
        Dict[str, List[int]],
        Dict[str, List[int]],
        Dict[int, Tuple[Optional[Tuple[int, int, int]], tuple[tuple[int, int], ...]]],
    ]:
        rest_gap, max_weekly = resolve_rest_policy_limits(
            getattr(self.policy, "driving_rest_policy", None)
        )
        by_phys_v: Dict[str, List[int]] = {}
        by_phys_d: Dict[str, List[int]] = {}
        for other_idx, other_stops in enumerate(routes):
            if not other_stops:
                continue
            ov = self.vehicles[other_idx]
            by_phys_v.setdefault(ov.source_vehicle_id or ov.id, []).append(other_idx)
            if other_idx < len(self.drivers):
                od = self.drivers[other_idx]
                by_phys_d.setdefault(od.source_driver_id or od.id, []).append(other_idx)
        return rest_gap, max_weekly, by_phys_v, by_phys_d, {}

    def _has_cross_day_conflict_with_ctx(
        self,
        routes: Sequence[Sequence[ScheduledStop]],
        ctx: Tuple[
            int,
            Optional[int],
            Dict[str, List[int]],
            Dict[str, List[int]],
            Dict[int, Tuple[Optional[Tuple[int, int, int]], tuple[tuple[int, int], ...]]],
        ],
        candidate_v_idx: int,
        cand_start: int,
        cand_end: int,
        cand_drives: tuple[tuple[int, int], ...],
    ) -> bool:
        rest_gap, max_weekly, by_phys_v, by_phys_d, eval_cache = ctx
        cand_v = self.vehicles[candidate_v_idx]
        cand_day = cand_v.service_day_index
        phys_v = cand_v.source_vehicle_id or cand_v.id
        cand_d = self.drivers[candidate_v_idx] if candidate_v_idx < len(self.drivers) else None
        phys_d = (cand_d.source_driver_id or cand_d.id) if cand_d is not None else None

        veh_others = by_phys_v.get(phys_v, ())
        drv_others = by_phys_d.get(phys_d, ()) if phys_d is not None else ()
        if not veh_others and not drv_others and max_weekly is None:
            return False

        drives = list(self._driver_driving_history.get(phys_d, ())) + list(cand_drives)
        seen_others: Set[int] = set()
        for other_idx in (*veh_others, *drv_others):
            if other_idx == candidate_v_idx or other_idx in seen_others:
                continue
            seen_others.add(other_idx)
            ov = self.vehicles[other_idx]
            same_veh = (ov.source_vehicle_id or ov.id) == phys_v
            od = self.drivers[other_idx] if other_idx < len(self.drivers) else None
            same_drv = phys_d is not None and od is not None and (od.source_driver_id or od.id) == phys_d
            if same_veh and ov.service_day_index == cand_day:
                return True
            if same_drv and ov.service_day_index == cand_day:
                return True
            cached_other = eval_cache.get(other_idx)
            if cached_other is None:
                other_stops = routes[other_idx]
                other_eval = self._evaluate_route_without_packing(other_idx, list(other_stops))
                o_win = (
                    self._route_window_and_driving(other_idx, other_stops, other_eval)
                    if other_eval.feasible
                    else None
                )
                cached_other = (o_win, other_eval.driving_intervals)
                eval_cache[other_idx] = cached_other
            o_win, o_drives = cached_other
            if o_win is None:
                continue
            o_start, o_end, _ = o_win
            if same_veh and cand_start < o_end and o_start < cand_end:
                return True
            if same_drv:
                if cand_start < o_end + rest_gap and o_start < cand_end + rest_gap:
                    return True
                drives.extend(o_drives)
        return max_weekly is not None and max_calendar_driving_seconds(drives, self._week_origin) > max_weekly

    def _representative_empty_vehicle_indices(
        self, routes: Sequence[Sequence[ScheduledStop]]
    ) -> List[int]:
        """Keep one available empty vehicle per resource profile, prioritizing idle/fresh crews."""
        busy_phys_veh: Set[str] = set()
        busy_phys_drv: Set[str] = set()
        busy_day_veh: Set[Tuple[int, str]] = set()
        busy_day_drv: Set[Tuple[int, str]] = set()
        busy_veh_max_end: Dict[str, int] = {}
        busy_drv_max_end: Dict[str, int] = {}
        busy_drv_weekly_sec: Dict[Tuple[str, int], int] = {}
        rest_gap, max_weekly = resolve_rest_policy_limits(
            getattr(self.policy, "driving_rest_policy", None)
        )
        for idx, route in enumerate(routes):
            if not route:
                continue
            v = self.vehicles[idx]
            phys_v = v.source_vehicle_id or v.id
            busy_phys_veh.add(phys_v)
            busy_day_veh.add((v.service_day_index, phys_v))
            win = self._route_window_and_driving(idx, route)
            if idx < len(self.drivers):
                d = self.drivers[idx]
                phys_d = d.source_driver_id or d.id
                busy_phys_drv.add(phys_d)
                busy_day_drv.add((v.service_day_index, phys_d))
                if win is not None:
                    busy_veh_max_end[phys_v] = max(busy_veh_max_end.get(phys_v, -1), win[1])
                    busy_drv_max_end[phys_d] = max(busy_drv_max_end.get(phys_d, -1), win[1])
                    evaluation = self._evaluate_route_without_packing(idx, list(route))
                    for week, seconds in calendar_week_totals(evaluation.driving_intervals, self._week_origin).items():
                        w_key = (phys_d, week)
                        busy_drv_weekly_sec[w_key] = busy_drv_weekly_sec.get(w_key, 0) + seconds
            elif win is not None:
                busy_veh_max_end[phys_v] = max(busy_veh_max_end.get(phys_v, -1), win[1])

        candidate_empty: List[Tuple[Tuple[int, int, int, int, int, float], int]] = []
        for index, route in enumerate(routes):
            if route:
                continue
            v = self.vehicles[index]
            d = self.drivers[index]
            phys_v = v.source_vehicle_id or v.id
            phys_d = d.source_driver_id or d.id
            if (v.service_day_index, phys_v) in busy_day_veh or (v.service_day_index, phys_d) in busy_day_drv:
                continue
            veh_ready = busy_veh_max_end.get(phys_v, -1)
            if veh_ready >= 0 and veh_ready >= v.available_end_sec - 1800:
                continue
            drv_ready = busy_drv_max_end.get(phys_d, -1)
            if drv_ready >= 0 and drv_ready + rest_gap >= v.available_end_sec - 1800:
                continue
            cand_week = driver_week_index(d, v.service_day_index)
            drv_weekly = busy_drv_weekly_sec.get((phys_d, cand_week), 0) + int(
                getattr(d, "initial_weekly_driving_sec", 0) or 0
            )
            if max_weekly is not None and drv_weekly + 1800 >= max_weekly:
                continue
            sort_k = (
                v.service_day_index,
                0 if phys_d not in busy_phys_drv else 1,
                drv_weekly,
                max(0, drv_ready),
                0 if phys_v not in busy_phys_veh else 1,
                -v.payload_limit_kg,
            )
            candidate_empty.append((sort_k, index))
        candidate_empty.sort(key=lambda row: row[0])

        representatives: List[int] = []
        seen_profiles = set()
        archetype_day_counts: Dict[Tuple[object, ...], int] = {}
        cap_days_per_archetype = len(self.orders) >= 120 and self._has_multi_day
        for _, index in candidate_empty:
            vehicle = self.vehicles[index]
            driver = self.drivers[index]
            end_depot = getattr(vehicle, "end_depot", None)
            phys_v = vehicle.source_vehicle_id or vehicle.id
            phys_d = driver.source_driver_id or driver.id
            cand_week = driver_week_index(driver, vehicle.service_day_index)
            drv_ready_bucket = busy_drv_max_end.get(phys_d, -1) // 14400 if phys_d in busy_phys_drv else -1
            drv_weekly_bucket = (
                busy_drv_weekly_sec.get((phys_d, cand_week), 0) // 14400 if phys_d in busy_phys_drv else -1
            )
            archetype = (
                phys_v in busy_phys_veh,
                phys_d in busy_phys_drv,
                drv_ready_bucket,
                drv_weekly_bucket,
                vehicle.available_end_sec - vehicle.available_start_sec,
                str(getattr(driver, "license_class", "C") or "C"),
                bool(getattr(driver, "allows_overnight", False)),
                getattr(driver, "home_location_id", None),
                getattr(driver, "home_province_code", None),
                bool(getattr(driver, "strict_home_location", False)),
                vehicle.payload_limit_kg,
                vehicle.length_cm,
                vehicle.width_cm,
                vehicle.height_cm,
                bool(getattr(vehicle, "return_to_depot", True)),
                round(vehicle.depot.latitude, 6),
                round(vehicle.depot.longitude, 6),
                round(end_depot.latitude, 6) if end_depot is not None else None,
                round(end_depot.longitude, 6) if end_depot is not None else None,
                vehicle.fuel_consumption_liters_per_100_km,
                vehicle.load_fuel_surcharge_percent_at_full_payload,
                vehicle.fixed_operating_cost_vnd,
                driver.fixed_salary_monthly_vnd,
                driver.trip_base_pay_vnd,
                driver.per_km_pay_vnd,
            )
            profile = (
                vehicle.service_day_index,
                vehicle.available_start_sec,
                driver.service_day_index,
                getattr(driver, "available_end_sec", None),
                *archetype,
            )
            if profile in seen_profiles:
                continue
            if cap_days_per_archetype and archetype_day_counts.get(archetype, 0) >= 2:
                continue
            seen_profiles.add(profile)
            if cap_days_per_archetype:
                archetype_day_counts[archetype] = archetype_day_counts.get(archetype, 0) + 1
            representatives.append(index)
        return representatives

    def _granular_active_vehicle_indices(
        self,
        order_id: str,
        routes: List[List[ScheduledStop]],
        active_indices: List[int],
        max_neighbors: int = 16,
    ) -> List[int]:
        if len(active_indices) <= max_neighbors:
            return active_indices
        order = self.order_by_id[order_id]
        p_node = self.node_id_to_index.get(order.pickup_location.id)
        d_node = self.node_id_to_index.get(order.delivery_location.id)
        if p_node is None or d_node is None:
            return active_indices
        target_src = order.source_order_id or order.id
        dist = self.distance_matrix
        scored: List[Tuple[float, int]] = []
        for v_idx in active_indices:
            cur = routes[v_idx]
            if any(
                s.order_id in self.order_by_id
                and (self.order_by_id[s.order_id].source_order_id or s.order_id) == target_src
                for s in cur
            ):
                scored.append((-1e12, v_idx))
                continue
            veh = self.vehicles[v_idx]
            dep_node = self.node_id_to_index.get(veh.depot.id)
            stop_nodes = [
                n for s in cur if (n := self.node_id_to_index.get(s.location_id)) is not None
            ]
            from_nodes = ([dep_node] if dep_node is not None else []) + stop_nodes
            min_to_p = min((float(dist[n][p_node]) for n in from_nodes), default=0.0)
            end_dep = getattr(veh, "end_depot", None)
            end_node = (
                self.node_id_to_index.get(end_dep.id)
                if end_dep is not None
                else (dep_node if getattr(veh, "return_to_depot", True) else None)
            )
            to_nodes = stop_nodes + ([end_node] if end_node is not None else [])
            min_from_d = min((float(dist[d_node][n]) for n in to_nodes), default=0.0)
            scored.append((min_to_p + min_from_d, v_idx))
        scored.sort(key=lambda item: item[0])
        return [v_idx for _, v_idx in scored[:max_neighbors]]

    def _insertions_for_order(
        self,
        order_id: str,
        routes: List[List[ScheduledStop]],
        deadline: float,
        limit: int = 5,
        *,
        distinct_vehicles: bool = False,
    ) -> List[_Insertion]:
        active_indices = [idx for idx, r in enumerate(routes) if r]
        if len(self.orders) >= 120 and len(active_indices) > 16:
            active_indices = self._granular_active_vehicle_indices(
                order_id, routes, active_indices, max_neighbors=16
            )
        options = self._insertions_on_vehicles(
            order_id,
            routes,
            active_indices,
            deadline,
            limit,
            distinct_vehicles=distinct_vehicles,
        )

        empty_options: List[_Insertion] = []
        empty_indices: List[int] = []
        include_empty = (
            self._allow_empty_insertion_competition
            or self._compete_with_empty_vehicles
            or len(options) < limit
        )
        if include_empty:
            empty_limit = (
                (1 if len(self.orders) >= 120 else limit)
                if (self._allow_empty_insertion_competition or self._compete_with_empty_vehicles)
                else limit - len(options)
            )
            empty_indices = self._representative_empty_vehicle_indices(routes)
            if len(self.orders) >= 120 and len(empty_indices) > 14:
                order = self.order_by_id[order_id]
                p_node = self.node_id_to_index.get(order.pickup_location.id)
                d_node = self.node_id_to_index.get(order.delivery_location.id)
                if p_node is not None and d_node is not None:
                    dist = self.distance_matrix
                    empty_indices = sorted(
                        empty_indices,
                        key=lambda vi: (
                            float(dist[self.node_id_to_index[self.vehicles[vi].depot.id]][p_node])
                            + self.vehicles[vi].service_day_index * 25_000.0
                        ),
                    )[:14]
            empty_options = self._insertions_on_vehicles(
                order_id,
                routes,
                empty_indices,
                deadline,
                empty_limit,
                max_delta=(
                    options[limit - 1].delta_cost
                    if limit > 0 and len(options) >= limit and not self._allow_empty_insertion_competition
                    else None
                ),
                distinct_vehicles=(distinct_vehicles and empty_limit > 1),
            )
            options.extend(empty_options)

        options.sort(key=lambda option: (option.delta_cost, option.evaluation.distance_km))
        selected = options[:limit]
        if self._allow_empty_insertion_competition and empty_options:
            required_empty: List[_Insertion] = []
            seen_empty_vehicles = set()
            for option in empty_options:
                if option.vehicle_index in seen_empty_vehicles:
                    continue
                seen_empty_vehicles.add(option.vehicle_index)
                required_empty.append(option)
            required_empty = required_empty[:limit]
            active_options = [
                option
                for option in options
                if option.vehicle_index not in empty_indices
            ]
            selected = (
                active_options[: max(0, limit - len(required_empty))]
                + required_empty
            )
            selected.sort(
                key=lambda option: (option.delta_cost, option.evaluation.distance_km)
            )
        return selected

    def _prepare_route_prescreen(
        self, vehicle: FleetVehicle, current: List[ScheduledStop]
    ) -> Optional[Tuple[
        int,
        Optional[int],
        List[int],
        List[float],
        List[float],
        List[float],
        List[int],
        List[Optional[str]],
        List[int],
    ]]:
        """Precompute exact O(len(current)) payload, window and prefix departure data."""
        depot_idx = self.node_id_to_index.get(vehicle.depot.id)
        if depot_idx is None:
            return None
        end_depot = getattr(vehicle, "end_depot", None)
        if end_depot is not None:
            end_depot_idx: Optional[int] = self.node_id_to_index.get(end_depot.id)
            if end_depot_idx is None:
                return None
        elif not getattr(vehicle, "return_to_depot", True):
            end_depot_idx = None
        else:
            end_depot_idx = depot_idx
        stop_nodes: List[int] = []
        stop_win_starts: List[float] = []
        stop_win_ends: List[float] = []
        stop_svcs: List[int] = []
        stop_split_groups: List[Optional[str]] = []
        exact_weights: List[float] = []
        cur_w = 0.0
        for s in current:
            n_idx = self.node_id_to_index.get(s.location_id)
            o = self.order_by_id.get(s.order_id or "")
            if n_idx is None or o is None:
                return None
            stop_nodes.append(n_idx)
            stop_split_groups.append(o.split_group_id)
            if s.stop_type == "PICKUP":
                cur_w += o.total_weight_kg
                stop_win_starts.append(float(o.pickup_window_start_sec))
                stop_win_ends.append(float(o.pickup_window_end_sec))
                stop_svcs.append(o.service_seconds("PICKUP"))
            else:
                cur_w -= o.total_weight_kg
                stop_win_starts.append(float(o.delivery_window_start_sec))
                stop_win_ends.append(float(o.delivery_window_end_sec))
                stop_svcs.append(o.service_seconds("DELIVERY"))
            exact_weights.append(cur_w)

        prefix_dep: List[int] = []
        prev_n = depot_idx
        curr_t = 0.0
        for idx_s in range(len(current)):
            n_idx = stop_nodes[idx_s]
            tr = float(self.duration_matrix[prev_n][n_idx])
            if tr < 0:
                break
            if idx_s == 0:
                curr_t = max(float(vehicle.available_start_sec), stop_win_starts[0] - tr)
            arr_s = max(curr_t + tr, stop_win_starts[idx_s])
            s_order = self.order_by_id.get(current[idx_s].order_id or "")
            if s_order is not None:
                s_curfews = (
                    s_order.pickup_curfew_windows
                    if current[idx_s].stop_type == "PICKUP"
                    else s_order.delivery_curfew_windows
                )
                arr_s = advance_past_curfews(
                    arr_s, stop_svcs[idx_s], vehicle.payload_limit_kg, s_curfews
                )
            if arr_s > stop_win_ends[idx_s] + 0.01:
                break
            dep_s = int(round(arr_s)) + stop_svcs[idx_s]
            if dep_s > vehicle.available_end_sec:
                break
            prefix_dep.append(dep_s)
            curr_t = float(dep_s)
            prev_n = n_idx

        return (
            depot_idx,
            end_depot_idx,
            stop_nodes,
            stop_win_starts,
            stop_win_ends,
            exact_weights,
            stop_svcs,
            stop_split_groups,
            prefix_dep,
        )

    def _passes_insertion_prescreen(
        self,
        vehicle: FleetVehicle,
        current: List[ScheduledStop],
        order: OrderPair,
        pickup_pos: int,
        delivery_pos: int,
        pickup_node_idx: int,
        delivery_node_idx: int,
        pickup_svc: int,
        delivery_svc: int,
        ctx: Tuple[
            int,
            Optional[int],
            List[int],
            List[float],
            List[float],
            List[float],
            List[int],
            List[Optional[str]],
            List[int],
        ],
    ) -> bool:
        """Lossless scalar feasibility screen matching schedule_and_evaluate_route."""
        (
            depot_idx,
            end_depot_idx,
            stop_nodes,
            stop_win_starts,
            stop_win_ends,
            exact_weights,
            stop_svcs,
            stop_split_groups,
            prefix_dep,
        ) = ctx
        if pickup_pos > len(prefix_dep):
            return False
        payload_limit = vehicle.payload_limit_kg + 0.01
        order_weight = order.total_weight_kg
        w_before = exact_weights[pickup_pos - 1] if pickup_pos > 0 else 0.0
        if w_before + order_weight > payload_limit:
            return False
        for k in range(pickup_pos, delivery_pos - 1):
            if exact_weights[k] + order_weight > payload_limit:
                return False
        if order.split_group_id:
            sg = order.split_group_id
            for k in range(pickup_pos):
                if stop_split_groups[k] == sg and current[k].stop_type == "DELIVERY":
                    return False
            for k in range(delivery_pos - 1, len(current)):
                if stop_split_groups[k] == sg and current[k].stop_type == "PICKUP":
                    return False

        p_win_start = float(order.pickup_window_start_sec)
        p_win_end = float(order.pickup_window_end_sec)
        d_win_start = float(order.delivery_window_start_sec)
        d_win_end = float(order.delivery_window_end_sec)
        dur = self.duration_matrix
        if pickup_pos == 0:
            t_dp = float(dur[depot_idx][pickup_node_idx])
            if t_dp < 0:
                return False
            dep_depot = max(float(vehicle.available_start_sec), p_win_start - t_dp)
            arr_p = max(dep_depot + t_dp, p_win_start)
        else:
            t_prev_p = float(dur[stop_nodes[pickup_pos - 1]][pickup_node_idx])
            if t_prev_p < 0:
                return False
            arr_p = max(float(prefix_dep[pickup_pos - 1]) + t_prev_p, p_win_start)
        arr_p = advance_past_curfews(
            arr_p, pickup_svc, vehicle.payload_limit_kg, order.pickup_curfew_windows
        )
        if arr_p > p_win_end + 0.01:
            return False
        dep_p = int(round(arr_p)) + pickup_svc
        if dep_p > vehicle.available_end_sec:
            return False

        n_stops = len(current)
        if delivery_pos == pickup_pos + 1:
            t_pd = float(dur[pickup_node_idx][delivery_node_idx])
            if t_pd < 0:
                return False
            arr_d = max(float(dep_p) + t_pd, d_win_start)
            arr_d = advance_past_curfews(
                arr_d, delivery_svc, vehicle.payload_limit_kg, order.delivery_curfew_windows
            )
            if arr_d > d_win_end + 0.01:
                return False
            dep_d = int(round(arr_d)) + delivery_svc
            if dep_d > vehicle.available_end_sec:
                return False
            if pickup_pos < n_stops:
                t_dn = float(dur[delivery_node_idx][stop_nodes[pickup_pos]])
                if t_dn < 0 or float(dep_d) + t_dn > stop_win_ends[pickup_pos] + 0.01:
                    return False
            elif end_depot_idx is not None:
                t_de = float(dur[delivery_node_idx][end_depot_idx])
                if t_de < 0 or float(dep_d) + t_de > vehicle.available_end_sec:
                    return False
        else:
            t_pn = float(dur[pickup_node_idx][stop_nodes[pickup_pos]])
            if t_pn < 0 or float(dep_p) + t_pn > stop_win_ends[pickup_pos] + 0.01:
                return False
            pred_idx = delivery_pos - 2
            min_pred_dep = stop_win_starts[pred_idx] + stop_svcs[pred_idx]
            t_pred_d = float(dur[stop_nodes[pred_idx]][delivery_node_idx])
            if t_pred_d < 0:
                return False
            arr_d_lb = max(min_pred_dep + t_pred_d, d_win_start)
            arr_d_lb = advance_past_curfews(
                arr_d_lb, delivery_svc, vehicle.payload_limit_kg, order.delivery_curfew_windows
            )
            if arr_d_lb > d_win_end + 0.01:
                return False
            dep_d_lb = int(round(arr_d_lb)) + delivery_svc
            if dep_d_lb > vehicle.available_end_sec:
                return False
            after_idx = delivery_pos - 1
            if after_idx < n_stops:
                t_dn = float(dur[delivery_node_idx][stop_nodes[after_idx]])
                if t_dn < 0 or float(dep_d_lb) + t_dn > stop_win_ends[after_idx] + 0.01:
                    return False
            elif end_depot_idx is not None:
                t_de = float(dur[delivery_node_idx][end_depot_idx])
                if t_de < 0 or float(dep_d_lb) + t_de > vehicle.available_end_sec:
                    return False
        return True

    def _insertions_on_vehicles(
        self,
        order_id: str,
        routes: List[List[ScheduledStop]],
        vehicle_indices: Sequence[int],
        deadline: float,
        limit: int,
        *,
        min_full_best_delta: Optional[int] = None,
        max_delta: Optional[int] = None,
        distinct_vehicles: bool = False,
        max_evals: Optional[int] = None,
        empty_gaps_only: bool = False,
    ) -> List[_Insertion]:
        """Return cheapest packing-feasible insertions on explicit vehicles.

        Temporal, capacity and economic checks are cheap.  Sorting those
        candidates first means the geometric packing checker only runs until
        enough best feasible options have been found; accepted insertions are
        still always packing-checked.
        """
        if limit <= 0 or not vehicle_indices:
            return []
        remaining = max(0.0, deadline - time.perf_counter())
        # Leave time to check packing even when the scheduling scan reaches its limit.
        scan_deadline = deadline - min(0.25, remaining * 0.20)
        order = self.order_by_id[order_id]
        pickup, delivery = self._make_stops(order)
        pickup_node_idx = self.node_id_to_index.get(pickup.location_id)
        delivery_node_idx = self.node_id_to_index.get(delivery.location_id)
        pickup_svc = order.service_seconds("PICKUP")
        delivery_svc = order.service_seconds("DELIVERY")
        existing_span = max(
            (
                self._route_span_day(idx, r)
                for idx, r in enumerate(routes)
                if r
            ),
            default=0,
        )
        base_span_salary = self._calendar_salary_for_span(existing_span)
        target_source_id = order.source_order_id or order.id
        quick_candidates: List[Tuple[int, float, int, int, int, RouteEvaluation]] = []
        base_metrics_by_v: Dict[int, Tuple[int, int, int, bool]] = {}
        prescreen_ranked: List[Tuple[int, float, int, int, int]] = []
        cross_day_ctx = self._precompute_cross_day_context(routes)
        dist = self.distance_matrix
        dur = self.duration_matrix
        fuel_price = float(self.policy.fuel_price_per_liter_vnd)
        monthly_work_sec = max(1.0, float(self.policy.monthly_working_minutes) * 60.0)
        for vehicle_index in vehicle_indices:
            if time.perf_counter() >= scan_deadline or self._should_abort_search():
                break
            vehicle = self.vehicles[vehicle_index]
            if order.total_weight_kg > vehicle.payload_limit_kg + 0.01:
                continue
            if not self._order_vehicle_compatible(order, vehicle):
                continue
            if (
                order.pickup_window_end_sec < vehicle.available_start_sec
                or order.delivery_window_start_sec > vehicle.available_end_sec
            ):
                continue
            current = routes[vehicle_index]
            prescreen_ctx = None
            if pickup_node_idx is not None and delivery_node_idx is not None:
                prescreen_ctx = self._prepare_route_prescreen(vehicle, current)
            shares_source_order = any(
                s.order_id in self.order_by_id
                and (self.order_by_id[s.order_id].source_order_id or s.order_id)
                == target_source_id
                for s in current
            )
            current_cost = self._route_cost(vehicle_index, current)
            base_op_late = self._route_operational_late_vnd(current)
            base_tail_guidance = self._tail_span_guidance_vnd(vehicle_index, current)
            base_metrics_by_v[vehicle_index] = (
                current_cost,
                base_op_late,
                base_tail_guidance,
                shares_source_order,
            )
            empty_open_guidance = self._vehicle_guidance_vnd if not current else 0
            out_reg_delta = 0 if shares_source_order else self._order_out_of_region_vnd(order_id, vehicle_index)
            driver = self.drivers[vehicle_index]
            fuel_per_m = (vehicle.fuel_consumption_liters_per_100_km / 100_000.0) * fuel_price
            km_per_m = float(driver.per_km_pay_vnd) / 1000.0
            linear_rate_per_m = fuel_per_m + km_per_m
            salary_per_sec = float(driver.fixed_salary_monthly_vnd) / monthly_work_sec
            empty_fixed_est = (
                (int(vehicle.fixed_operating_cost_vnd) + int(driver.trip_base_pay_vnd))
                if not current
                else 0
            )
            guidance_est = (
                empty_open_guidance
                + (vehicle.service_day_index * self._day_guidance_vnd if not current else 0)
                + out_reg_delta
                - (
                    self._same_order_guidance_vnd
                    if current and order.split_group_id is None and shares_source_order
                    else 0
                )
            )
            stop_nodes = prescreen_ctx[2] if prescreen_ctx is not None else None
            depot_idx = prescreen_ctx[0] if prescreen_ctx is not None else None
            end_depot_idx = prescreen_ctx[1] if prescreen_ctx is not None else None
            n_cur = len(current)
            next_stop_check = 0.0
            if empty_gaps_only:
                # A direct pickup/delivery pair at zero onboard load leaves the
                # packing of every other leg intact. Still validate the full trip.
                gaps = [(0, 1)]
                onboard = 0
                for pos, stop in enumerate(current, 1):
                    onboard += 1 if stop.stop_type == "PICKUP" else -1
                    if onboard == 0:
                        gaps.append((pos, pos + 1))
                positions = gaps
            else:
                positions = self._candidate_positions(n_cur)
            for pickup_pos, delivery_pos in positions:
                now = time.perf_counter()
                if now >= scan_deadline:
                    break
                # A worker's stop event can require IPC. Keep the wall-clock
                # deadline per position and poll the event at short intervals.
                if now >= next_stop_check:
                    if self._should_abort_search():
                        break
                    next_stop_check = now + 0.01
                if (
                    prescreen_ctx is not None
                    and not self._passes_insertion_prescreen(
                        vehicle,
                        current,
                        order,
                        pickup_pos,
                        delivery_pos,
                        pickup_node_idx,
                        delivery_node_idx,
                        pickup_svc,
                        delivery_svc,
                        prescreen_ctx,
                    )
                ):
                    continue
                if (
                    stop_nodes is not None
                    and depot_idx is not None
                    and pickup_node_idx is not None
                    and delivery_node_idx is not None
                ):
                    u_p = depot_idx if pickup_pos == 0 else stop_nodes[pickup_pos - 1]
                    if delivery_pos == pickup_pos + 1:
                        v_next = stop_nodes[pickup_pos] if pickup_pos < n_cur else end_depot_idx
                        ret_dist = dist[delivery_node_idx][v_next] if v_next is not None else 0.0
                        old_dist = dist[u_p][v_next] if v_next is not None else 0.0
                        ret_dur = dur[delivery_node_idx][v_next] if v_next is not None else 0.0
                        old_dur = dur[u_p][v_next] if v_next is not None else 0.0
                        delta_dist_m = float(dist[u_p][pickup_node_idx]) + float(dist[pickup_node_idx][delivery_node_idx]) + float(ret_dist) - float(old_dist)
                        delta_dur_sec = float(dur[u_p][pickup_node_idx]) + float(dur[pickup_node_idx][delivery_node_idx]) + float(ret_dur) - float(old_dur) + pickup_svc + delivery_svc
                    else:
                        v_p = stop_nodes[pickup_pos]
                        u_d = stop_nodes[delivery_pos - 2]
                        v_d = stop_nodes[delivery_pos - 1] if (delivery_pos - 1) < n_cur else end_depot_idx
                        d_old_vd = dist[u_d][v_d] if v_d is not None else 0.0
                        d_new_dv = dist[delivery_node_idx][v_d] if v_d is not None else 0.0
                        t_old_vd = dur[u_d][v_d] if v_d is not None else 0.0
                        t_new_dv = dur[delivery_node_idx][v_d] if v_d is not None else 0.0
                        delta_dist_m = (
                            float(dist[u_p][pickup_node_idx]) + float(dist[pickup_node_idx][v_p]) - float(dist[u_p][v_p])
                            + float(dist[u_d][delivery_node_idx]) + float(d_new_dv) - float(d_old_vd)
                        )
                        delta_dur_sec = (
                            float(dur[u_p][pickup_node_idx]) + float(dur[pickup_node_idx][v_p]) - float(dur[u_p][v_p])
                            + float(dur[u_d][delivery_node_idx]) + float(t_new_dv) - float(t_old_vd)
                            + pickup_svc + delivery_svc
                        )
                    est_delta = (
                        round(delta_dist_m * linear_rate_per_m + max(0.0, delta_dur_sec) * salary_per_sec)
                        + empty_fixed_est
                        + guidance_est
                    )
                else:
                    delta_dist_m = 0.0
                    est_delta = 0
                prescreen_ranked.append((est_delta, delta_dist_m, vehicle_index, pickup_pos, delivery_pos))

        prescreen_ranked.sort(key=lambda item: (item[0], item[1]))
        timelines_by_v: Dict[int, InsertionTimeline] = {}
        options: List[_Insertion] = []
        rejected_for_fallback: List[Tuple[int, int, RouteEvaluation]] = []
        seen_tier1_vehicles: Set[int] = set()
        target_limit = min(limit, len(vehicle_indices)) if distinct_vehicles else limit
        tier1_tested: Set[Tuple[int, int, int]] = set()

        def _evaluate_prescreen_entry(entry: Tuple[int, float, int, int, int]) -> None:
            _est_d, _dm, vehicle_index, pickup_pos, delivery_pos = entry
            current = routes[vehicle_index]
            candidate = (
                current[:pickup_pos]
                + [pickup]
                + current[pickup_pos : delivery_pos - 1]
                + [delivery]
                + current[delivery_pos - 1 :]
            )
            timeline = timelines_by_v.get(vehicle_index)
            if timeline is None:
                timeline = InsertionTimeline()
                timelines_by_v[vehicle_index] = timeline
            quick = self._evaluate_route_without_packing(
                vehicle_index, candidate, insertion_timeline=timeline,
            )
            if not quick.feasible or quick.cost is None:
                return
            current_cost, base_op_late, base_tail_guidance, shares_source_order = base_metrics_by_v[vehicle_index]
            span = max(existing_span, self._route_span_day(vehicle_index, quick.stops, quick))
            calendar_extension = self._calendar_salary_for_span(span) - base_span_salary
            op_late_delta = self._route_operational_late_vnd(quick.stops) - base_op_late
            tail_delta = self._tail_span_guidance_vnd(vehicle_index, quick.stops, quick) - base_tail_guidance
            empty_open_guidance = self._vehicle_guidance_vnd if not current else 0
            delta_val = (
                quick.cost.total_cost_vnd
                - current_cost
                + calendar_extension
                + op_late_delta
                + tail_delta
                + empty_open_guidance
                + out_reg_delta
            )
            if not current:
                delta_val += self.vehicles[vehicle_index].service_day_index * self._day_guidance_vnd
            elif shares_source_order:
                delta_val -= self._same_order_guidance_vnd
            # The full pass can only add a nonnegative balance penalty
            # or remove the split-order discount. Preserve ties for distance.
            if max_delta is not None and delta_val > max_delta:
                return
            cand_win = self._route_window_and_driving(vehicle_index, quick.stops, quick)
            if cand_win is not None and self._has_cross_day_conflict_with_ctx(
                routes, cross_day_ctx, vehicle_index, cand_win[0], cand_win[1], quick.driving_intervals
            ):
                return
            quick_candidates.append(
                (
                    delta_val,
                    quick.distance_km,
                    vehicle_index,
                    pickup_pos,
                    delivery_pos,
                    quick,
                )
            )

        def _run_tier1_on_quick(allow_above_target: bool = False) -> None:
            if target_limit <= 0:
                return
            quick_candidates.sort(key=lambda row: (row[0], row[1]))
            worst_accepted = (
                max(opt.delta_cost for opt in options)
                if options and len(options) >= target_limit
                else None
            )
            for _delta, _distance, vehicle_index, p_pos, d_pos, scheduled in quick_candidates:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    break
                pair_key = (vehicle_index, p_pos, d_pos)
                if pair_key in tier1_tested:
                    continue
                if len(options) >= target_limit:
                    if not allow_above_target or worst_accepted is None or _delta >= worst_accepted:
                        continue
                if distinct_vehicles and vehicle_index in seen_tier1_vehicles:
                    continue
                tier1_tested.add(pair_key)
                evaluation = self._evaluate_route(
                    vehicle_index, scheduled.stops, allow_layout_search=False,
                    scheduled_evaluation=scheduled,
                )
                if not evaluation.feasible or evaluation.cost is None:
                    if len(rejected_for_fallback) < 6:
                        rejected_for_fallback.append((_delta, vehicle_index, scheduled))
                    continue
                current_cost, base_op_late, base_tail_guidance, shares_source = base_metrics_by_v[vehicle_index]
                span = max(existing_span, self._route_span_day(vehicle_index, evaluation.stops, evaluation))
                calendar_extension = self._calendar_salary_for_span(span) - base_span_salary
                op_late_delta = self._route_operational_late_vnd(evaluation.stops) - base_op_late
                tail_delta = self._tail_span_guidance_vnd(vehicle_index, evaluation.stops, evaluation) - base_tail_guidance
                empty_open_guidance = self._vehicle_guidance_vnd if not routes[vehicle_index] else 0
                out_reg_t1 = 0 if shares_source else self._order_out_of_region_vnd(order_id, vehicle_index)
                d_cost = (
                    evaluation.cost.total_cost_vnd
                    - current_cost
                    + calendar_extension
                    + op_late_delta
                    + tail_delta
                    + empty_open_guidance
                    + out_reg_t1
                )
                if not routes[vehicle_index]:
                    d_cost += self.vehicles[vehicle_index].service_day_index * self._day_guidance_vnd
                elif order.split_group_id is None and shares_source:
                    d_cost -= self._same_order_guidance_vnd
                options.append(
                    _Insertion(
                        order_id=order_id,
                        vehicle_index=vehicle_index,
                        stops=evaluation.stops,
                        evaluation=evaluation,
                        delta_cost=d_cost,
                    )
                )
                if distinct_vehicles:
                    seen_tier1_vehicles.add(vehicle_index)
                if len(options) >= target_limit:
                    options.sort(key=lambda opt: (opt.delta_cost, opt.evaluation.distance_km))
                    worst_accepted = options[target_limit - 1].delta_cost

        use_selective = len(self.orders) >= 40 and len(prescreen_ranked) > 40
        if not use_selective:
            skip_empty_over_max = (
                max_delta is not None
                and getattr(self.policy, "toll_matrix_vnd", None) is None
            )
            for entry in prescreen_ranked:
                if time.perf_counter() >= scan_deadline or self._should_abort_search():
                    break
                if skip_empty_over_max and not routes[entry[2]] and entry[0] > max_delta:
                    continue
                _evaluate_prescreen_entry(entry)
            _run_tier1_on_quick()
        else:
            # First batch: top 2 positions across cheapest 16 vehicles + top 32 overall by est_delta.
            first_indices: List[int] = []
            seen_idx: Set[int] = set()
            per_veh_counts: Dict[int, int] = {}
            distinct_vehs_seen: Set[int] = set()
            for idx, entry in enumerate(prescreen_ranked):
                v_i = entry[2]
                if len(distinct_vehs_seen) < 16 or v_i in distinct_vehs_seen:
                    if per_veh_counts.get(v_i, 0) < 2:
                        distinct_vehs_seen.add(v_i)
                        per_veh_counts[v_i] = per_veh_counts.get(v_i, 0) + 1
                        first_indices.append(idx)
                        seen_idx.add(idx)
                        if len(first_indices) >= 32:
                            break
            for idx in range(min(32, len(prescreen_ranked))):
                if idx not in seen_idx:
                    first_indices.append(idx)
                    seen_idx.add(idx)
                if len(first_indices) >= 44:
                    break
            remaining_indices = [
                idx for idx in range(len(prescreen_ranked)) if idx not in seen_idx
            ]
            for idx in first_indices:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    break
                _evaluate_prescreen_entry(prescreen_ranked[idx])
            _run_tier1_on_quick()
            total_evaluated = len(first_indices)
            default_eval_cap = min(56, max(28, target_limit * 18)) if len(self.orders) >= 120 else max(72, target_limit * 24)
            eval_cap = max(1, int(max_evals)) if max_evals is not None else default_eval_cap
            rem_cursor = 0
            while (
                rem_cursor < len(remaining_indices)
                and total_evaluated < eval_cap
                and time.perf_counter() < deadline
                and not self._should_abort_search()
            ):
                need_more = (
                    (len(seen_tier1_vehicles) if distinct_vehicles else len(options))
                    < target_limit
                )
                worst_sel_delta = (
                    options[target_limit - 1].delta_cost
                    if len(options) >= target_limit
                    else None
                )
                next_est = prescreen_ranked[remaining_indices[rem_cursor]][0]
                could_beat = (
                    (not distinct_vehicles)
                    and (worst_sel_delta is not None)
                    and (next_est <= worst_sel_delta + 200_000)
                )
                if not need_more and not could_beat:
                    break
                if (
                    max_delta is not None
                    and getattr(self.policy, "toll_matrix_vnd", None) is None
                    and next_est > max_delta + 200_000
                ):
                    break
                chunk = remaining_indices[rem_cursor : rem_cursor + 24]
                rem_cursor += len(chunk)
                for idx in chunk:
                    if time.perf_counter() >= deadline or self._should_abort_search():
                        break
                    _evaluate_prescreen_entry(prescreen_ranked[idx])
                    total_evaluated += 1
                _run_tier1_on_quick(allow_above_target=True)

        # Tier 2: Bounded spatial fallback on at most 2 top rejected candidates if needed
        effective_best_delta = options[0].delta_cost if options else None
        if min_full_best_delta is not None:
            effective_best_delta = (
                min_full_best_delta
                if effective_best_delta is None
                else min(effective_best_delta, min_full_best_delta)
            )
        has_enough_options = len(options) >= target_limit or min_full_best_delta is not None
        skip_large_greedy_fallback = bool(options) and len(self.orders) >= 80
        need_fallback = (not skip_large_greedy_fallback) and (
            (not has_enough_options)
            or (
                effective_best_delta is not None
                and bool(rejected_for_fallback)
                and rejected_for_fallback[0][0] < effective_best_delta
            )
        )
        max_fb_candidates = 1 if (self.is_rolling and len(self.orders) >= 120) else 2
        if need_fallback and rejected_for_fallback:
            for _r_delta, v_idx, scheduled in rejected_for_fallback[:max_fb_candidates]:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    break
                eval_fb = self._evaluate_route(
                    v_idx, scheduled.stops, allow_layout_search=True,
                    scheduled_evaluation=scheduled,
                )
                if not eval_fb.feasible or eval_fb.cost is None:
                    continue
                c_cost, base_op_late, base_tail_g, shares_source = base_metrics_by_v[v_idx]
                fb_span = max(existing_span, self._route_span_day(v_idx, eval_fb.stops, eval_fb))
                fb_cal_ext = self._calendar_salary_for_span(fb_span) - base_span_salary
                out_reg_fb = (
                    0
                    if (order.split_group_id is None and shares_source)
                    else self._order_out_of_region_vnd(order_id, v_idx)
                )
                fb_cost = (
                    eval_fb.cost.total_cost_vnd
                    - c_cost
                    + fb_cal_ext
                    + (self._route_operational_late_vnd(eval_fb.stops) - base_op_late)
                    + (self._tail_span_guidance_vnd(v_idx, eval_fb.stops, eval_fb) - base_tail_g)
                    + (self._vehicle_guidance_vnd if not routes[v_idx] else 0)
                    + out_reg_fb
                )
                if not routes[v_idx]:
                    fb_cost += self.vehicles[v_idx].service_day_index * self._day_guidance_vnd
                elif order.split_group_id is None and shares_source:
                    fb_cost -= self._same_order_guidance_vnd
                options.append(
                    _Insertion(
                        order_id=order_id,
                        vehicle_index=v_idx,
                        stops=eval_fb.stops,
                        evaluation=eval_fb,
                        delta_cost=fb_cost,
                    )
                )

        options.sort(key=lambda opt: (opt.delta_cost, opt.evaluation.distance_km))
        if distinct_vehicles:
            deduped: List[_Insertion] = []
            seen_final: Set[int] = set()
            for opt in options:
                if opt.vehicle_index in seen_final:
                    continue
                seen_final.add(opt.vehicle_index)
                deduped.append(opt)
                if len(deduped) >= limit:
                    break
            return deduped
        return options[:limit]

    def _complete_pending_orders(
        self, routes: List[List[ScheduledStop]], pending: List[str], deadline: float,
    ) -> bool:
        """Complete leftover warm-start orders before iteration 1 without rebuilding from scratch."""
        if not pending:
            return False
        now = time.perf_counter()
        if math.isfinite(deadline):
            rem = max(0.0, deadline - now)
            if rem < 0.05:
                return False
            has_required_pending = bool(self._required_source_ids) and any(
                ((self.order_by_id[oid].source_order_id or oid) if oid in self.order_by_id else oid)
                in self._required_source_ids
                for oid in pending
            )
            max_cap = (
                5.0
                if (self.is_rolling and not has_required_pending)
                else 14.0
            )
            ratio = 0.22 if (self.is_rolling and not has_required_pending) else 0.45
            end = now + min(rem, min(max_cap, max(1.8, rem * ratio)))
        else:
            end = now + 12.0

        def _order_priority(oid: str) -> Tuple[int, int, float, float, int, str]:
            order = self.order_by_id[oid]
            src_id = order.source_order_id or oid
            is_req = 0 if src_id in self._required_source_ids else 1
            return (is_req, 0 if order.split_group_id else 1, -order.total_volume_m3 if order.split_group_id else 0,
                    -float(order.total_weight_kg), int(order.delivery_window_end_sec), oid)

        ordered_pending = sorted(dict.fromkeys(pending), key=_order_priority)
        changed = False
        remaining: List[str] = []
        # Pass 1: direct per-vehicle scan (active trucks first, then idle slots), no destroy.
        for pos, oid in enumerate(ordered_pending):
            now = time.perf_counter()
            if now >= end or self._should_abort_search():
                remaining.extend(ordered_pending[pos:])
                break
            left = max(1, len(ordered_pending) - pos)
            order_end = min(end, now + max(0.15, (end - now) / left))
            best_opt: Optional[_Insertion] = None
            active_indices = [idx for idx, r in enumerate(routes) if r]
            if self.is_rolling and self.order_by_id[oid].split_group_id and active_indices:
                gaps = self._insertions_on_vehicles(
                    oid, routes, active_indices, now + (order_end - now) * 0.5, 1,
                    empty_gaps_only=True,
                )
                if gaps:
                    best_opt = gaps[0]
            if active_indices and best_opt is None:
                per_truck = max(0.04, (order_end - now) * 0.7 / len(active_indices))
                for idx in active_indices:
                    t_now = time.perf_counter()
                    if t_now >= order_end or self._should_abort_search():
                        break
                    options = self._insertions_on_vehicles(
                        oid, routes, [idx], min(order_end, t_now + per_truck), 1, max_evals=120,
                    )
                    if options:
                        cand = options[0]
                        if best_opt is None or (cand.delta_cost, cand.evaluation.distance_km) < (
                            best_opt.delta_cost, best_opt.evaluation.distance_km,
                        ):
                            best_opt = cand
                            if cand.delta_cost <= 0:
                                break
            if best_opt is None:
                empty_indices = self._representative_empty_vehicle_indices(routes)
                if empty_indices and time.perf_counter() < order_end and not self._should_abort_search():
                    empty_opts = self._insertions_on_vehicles(
                        oid, routes, empty_indices[:14], order_end, 1, max_evals=32,
                    )
                    if empty_opts:
                        best_opt = empty_opts[0]
            if best_opt is not None:
                routes[best_opt.vehicle_index] = best_opt.stops
                changed = True
            else:
                remaining.append(oid)

        pending[:] = remaining
        if self._split_groups and pending:
            cleaned, missing = self._sanitize_split_groups(routes, pending)
            routes[:] = cleaned
            pending[:] = missing

        # Pass 2: for small stubborn leftovers (e.g. 1..12 orders blocked by neighboring
        # stops on tight 3D/schedule routes), locally ruin neighbors and place pending FIRST.
        pass2_required = (
            [
                oid
                for oid in pending
                if (
                    (self.order_by_id[oid].source_order_id or oid)
                    if oid in self.order_by_id
                    else oid
                )
                in self._required_source_ids
            ]
            if self.is_rolling and self._required_source_ids
            else []
        )
        def few_pending_sources() -> bool:
            return len({self.order_by_id[oid].source_order_id or oid for oid in pending}) <= 3

        run_pass2 = (
            bool(pending)
            and time.perf_counter() < end - 0.15
            and (
                (not self.is_rolling and len(pending) <= 12)
                or (self.is_rolling and (few_pending_sources() or bool(pass2_required)))
            )
        )
        if run_pass2:
            pass2_targets = pass2_required if (self.is_rolling and pass2_required) else list(pending)
            max_attempts = min(10, max(4, len(pass2_targets) * 3))
            prev_empty_comp = self._allow_empty_insertion_competition
            self._allow_empty_insertion_competition = True
            try:
                attempt = 0
                while pending and attempt < max_attempts and not self._should_abort_search():
                    now = time.perf_counter()
                    if now >= end - 0.15:
                        break
                    attempt += 1
                    target_id = pass2_targets[(attempt - 1) % len(pass2_targets)]
                    target_order = self.order_by_id.get(target_id)
                    assigned = self._assigned_order_ids(routes)
                    if not assigned or target_order is None:
                        break
                    compatible_assigned = [
                        aid for aid in assigned
                        if any(
                            self._order_vehicle_compatible(self.order_by_id[aid], self.vehicles[vi])
                            for vi, r in enumerate(routes)
                            if r and self._order_vehicle_compatible(target_order, self.vehicles[vi])
                        )
                    ]
                    pool_ids = compatible_assigned or assigned
                    pool_ids.sort(key=lambda aid: self._relatedness(target_id, aid))
                    q = min(len(pool_ids), 4 + (attempt % 3) * 3)
                    removed = pool_ids[:q]
                    cand_routes = self._remove_orders(routes, set(removed))
                    step_end = min(end, now + max(0.25, (end - now) / max(1, max_attempts - attempt + 1)))
                    mid_end = now + (step_end - now) * 0.45
                    cand_routes, still_pending = self._repair(cand_routes, list(pending), "regret2", mid_end)
                    if len(still_pending) >= len(pending):
                        continue
                    cand_routes, unplaced_removed = self._repair(cand_routes, removed, "regret2", step_end)
                    if unplaced_removed and time.perf_counter() < step_end:
                        cand_routes, unplaced_removed = self._repair(cand_routes, unplaced_removed, "greedy", step_end)
                    cand_unassigned = list(dict.fromkeys([*still_pending, *unplaced_removed]))
                    cand_routes, cand_unassigned = self._sanitize_split_groups(
                        cand_routes, cand_unassigned
                    )
                    if len(cand_unassigned) < len(pending):
                        routes[:] = cand_routes
                        pending[:] = cand_unassigned
                        pass2_targets = [oid for oid in pass2_targets if oid in set(pending)]
                        if not pass2_targets and self.is_rolling and not few_pending_sources():
                            break
                        if not pass2_targets:
                            pass2_targets = list(pending)
                        changed = True
            finally:
                self._allow_empty_insertion_competition = prev_empty_comp

        return changed

    def _complete_last_rolling_order(
        self, routes: List[List[ScheduledStop]], pending: List[str], deadline: float,
    ) -> bool:
        if not self.is_rolling or len(pending) != 1 or self._split_groups:
            return False
        return self._complete_pending_orders(routes, pending, deadline)

    def _sanitize_split_groups(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        """Drop dangling stops of partially unassigned split groups cleanly."""
        if not self._split_groups or not unassigned:
            return routes, unassigned
        missing = set(unassigned)
        partial_ids: Set[str] = set()
        for ids in self._split_groups.values():
            if 0 < len(missing.intersection(ids)) < len(ids):
                partial_ids.update(ids)
        if not partial_ids:
            return routes, unassigned
        cleaned_routes = self._remove_orders(routes, partial_ids)
        cleaned_unassigned = list(dict.fromkeys([*unassigned, *sorted(partial_ids)]))
        return cleaned_routes, cleaned_unassigned

    def _repair_alns_move(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        removed: List[str],
        operator: str,
        deadline: float,
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        if not (self.is_rolling and len(self.orders) >= 120):
            rep_routes, rep_unassigned = self._repair(
                routes, list(dict.fromkeys(unassigned + removed)), operator, deadline
            )
            return self._sanitize_split_groups(rep_routes, rep_unassigned)

        deadline = min(deadline, time.perf_counter() + (4.5 if self.is_rolling else 8.0))
        if len(unassigned) <= 8 or (self._split_groups and not self.is_rolling):
            rep_routes, rep_unassigned = self._repair(
                routes, list(dict.fromkeys(unassigned + removed)), operator, deadline
            )
            return self._sanitize_split_groups(rep_routes, rep_unassigned)

        required = []
        waiting = []
        for order_id in unassigned:
            order = self.order_by_id[order_id]
            if (order.source_order_id or order_id) in self._required_source_ids:
                required.append(order_id)
            else:
                waiting.append(order_id)
        # Keep each move small enough to score several alternatives before the next convergence check.
        sample_size = min(len(waiting), max(2, min(4, len(removed))))
        pool = list(dict.fromkeys([*required, *removed, *self.rng.sample(waiting, sample_size)]))
        if self._split_groups:
            pool_set = set(pool)
            extra_siblings = [
                oid
                for ids in self._split_groups.values()
                if pool_set.intersection(ids)
                for oid in ids
                if oid not in pool_set
            ]
            if extra_siblings:
                pool.extend(extra_siblings)
        attempted = set(pool)
        repaired, missing = self._repair(routes, pool, operator, deadline)
        combined_unassigned = [*missing, *(order_id for order_id in unassigned if order_id not in attempted)]
        return self._sanitize_split_groups(repaired, combined_unassigned)

    def _repair(
        self,
        routes: List[List[ScheduledStop]],
        pool: List[str],
        operator: str,
        deadline: float,
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        pending = list(dict.fromkeys(pool))
        unassigned: List[str] = []
        regret_k = 1 if operator == "greedy" else (2 if operator == "regret2" else 3)
        cached_options: Dict[str, List[_Insertion]] = {}
        last_changed_v: Optional[int] = None
        extra_changed_vehicles: Tuple[int, ...] = ()
        last_span: Optional[int] = None
        cached_empty_set: Optional[Set[int]] = None

        while pending and time.perf_counter() < deadline and not self._should_abort_search():
            cur_span = max(
                (self._route_span_day(idx, r) for idx, r in enumerate(routes) if r),
                default=0,
            )
            if last_span is not None and cur_span != last_span:
                cached_options.clear()
                cached_empty_set = None
                extra_changed_vehicles = ()
            last_span = cur_span
            if self._compete_with_empty_vehicles and cached_empty_set is None:
                cached_empty_set = set(self._representative_empty_vehicle_indices(routes))

            use_distinct = regret_k > 1 or len(self.orders) <= 150
            cache_limit = (regret_k + 1) if (use_distinct and len(self.orders) >= 120 and regret_k == 2) else regret_k
            choices = []
            impossible = []
            delta_vehicles = (
                [last_changed_v, *extra_changed_vehicles]
                if last_changed_v is not None
                else []
            )
            delta_vehicle_set = set(delta_vehicles)
            changed_phys_v: Set[str] = set()
            changed_phys_d: Set[str] = set()
            if self._has_multi_day and delta_vehicles:
                for dv in delta_vehicles:
                    v_dv = self.vehicles[dv]
                    changed_phys_v.add(v_dv.source_vehicle_id or v_dv.id)
                    if dv < len(self.drivers):
                        d_dv = self.drivers[dv]
                        changed_phys_d.add(d_dv.source_driver_id or d_dv.id)
            for order_id in pending:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    break
                options: Optional[List[_Insertion]] = None
                if (
                    self.enable_repair_option_cache
                    and last_changed_v is not None
                    and not self._allow_empty_insertion_competition
                ):
                    prev_opts = cached_options.get(order_id)
                    if (
                        prev_opts is not None
                        and not self._has_multi_day
                        and len(prev_opts) >= regret_k
                        and not any(opt.vehicle_index in delta_vehicle_set for opt in prev_opts)
                        and all(
                            bool(routes[opt.vehicle_index])
                            or (cached_empty_set is not None and opt.vehicle_index in cached_empty_set)
                            for opt in prev_opts
                        )
                    ):
                        new_opts = self._insertions_on_vehicles(
                            order_id,
                            routes,
                            delta_vehicles,
                            deadline,
                            len(delta_vehicles) if use_distinct else regret_k,
                            min_full_best_delta=prev_opts[0].delta_cost,
                            max_delta=prev_opts[regret_k - 1].delta_cost,
                            distinct_vehicles=use_distinct,
                        )
                        if not new_opts:
                            options = prev_opts
                        elif any(
                            (n_opt.delta_cost, n_opt.evaluation.distance_km)
                            == (p_opt.delta_cost, p_opt.evaluation.distance_km)
                            for n_opt in new_opts
                            for p_opt in prev_opts
                        ):
                            options = None
                        else:
                            merged = sorted(
                                [*prev_opts, *new_opts],
                                key=lambda option: (option.delta_cost, option.evaluation.distance_km),
                            )
                            if use_distinct:
                                seen_m: Set[int] = set()
                                dedup_m: List[_Insertion] = []
                                for m_opt in merged:
                                    if m_opt.vehicle_index in seen_m:
                                        continue
                                    seen_m.add(m_opt.vehicle_index)
                                    dedup_m.append(m_opt)
                                    if len(dedup_m) >= cache_limit:
                                        break
                                options = dedup_m
                            else:
                                options = merged[:regret_k]
                    elif (
                        prev_opts is not None
                        and use_distinct
                        and len(delta_vehicle_set) <= 2
                    ):
                        # Incremental cache update: keep unaffected vehicle choices and rescan only delta_vehicles.
                        kept_opts = [
                            opt
                            for opt in prev_opts
                            if opt.vehicle_index not in delta_vehicle_set
                            and (
                                not self._has_multi_day
                                or (
                                    (self.vehicles[opt.vehicle_index].source_vehicle_id or self.vehicles[opt.vehicle_index].id) not in changed_phys_v
                                    and (
                                        opt.vehicle_index >= len(self.drivers)
                                        or (self.drivers[opt.vehicle_index].source_driver_id or self.drivers[opt.vehicle_index].id) not in changed_phys_d
                                    )
                                )
                            )
                            and (
                                bool(routes[opt.vehicle_index])
                                or (cached_empty_set is not None and opt.vehicle_index in cached_empty_set)
                            )
                        ]
                        had_all_feasible = len(prev_opts) < cache_limit
                        if len(kept_opts) >= regret_k or had_all_feasible:
                            new_opts = self._insertions_on_vehicles(
                                order_id,
                                routes,
                                delta_vehicles,
                                deadline,
                                len(delta_vehicles),
                                max_delta=(kept_opts[regret_k - 1].delta_cost if len(kept_opts) >= regret_k else None),
                                distinct_vehicles=True,
                            )
                            merged = sorted(
                                [*kept_opts, *new_opts],
                                key=lambda option: (option.delta_cost, option.evaluation.distance_km),
                            )
                            seen_m: Set[int] = set()
                            dedup_m: List[_Insertion] = []
                            for m_opt in merged:
                                if m_opt.vehicle_index in seen_m:
                                    continue
                                seen_m.add(m_opt.vehicle_index)
                                dedup_m.append(m_opt)
                                if len(dedup_m) >= cache_limit:
                                    break
                            # Exact check: if top choices came strictly from unchanged vehicles or all feasible were cached, reuse.
                            if had_all_feasible or (
                                len(dedup_m) >= regret_k
                                and kept_opts
                                and dedup_m[regret_k - 1].delta_cost <= kept_opts[-1].delta_cost
                            ):
                                options = dedup_m
                if options is None:
                    options = self._insertions_for_order(
                        order_id, routes, deadline, cache_limit, distinct_vehicles=use_distinct
                    )
                cached_options[order_id] = options
                if not options:
                    impossible.append(order_id)
                    continue
                best = options[0]
                kth_cost = (
                    options[min(regret_k - 1, len(options) - 1)].delta_cost
                    if len(options) > 1
                    else best.delta_cost + self.policy.unassigned_order_penalty_vnd
                )
                regret = kth_cost - best.delta_cost
                choices.append((regret, -best.delta_cost, order_id, best))

            for order_id in impossible:
                if order_id in pending:
                    pending.remove(order_id)
                    cached_options.pop(order_id, None)
                    unassigned.append(order_id)
            if not choices:
                break
            if operator == "greedy":
                _, _, chosen_id, chosen = max(choices, key=lambda row: row[1])
            else:
                _, _, chosen_id, chosen = max(choices, key=lambda row: (row[0], row[1]))
            was_empty_choice = not routes[chosen.vehicle_index]
            routes[chosen.vehicle_index] = chosen.stops
            last_changed_v = chosen.vehicle_index
            if was_empty_choice and self._compete_with_empty_vehicles:
                if len(self.orders) >= 80:
                    new_empty_set = set(self._representative_empty_vehicle_indices(routes))
                    extra_changed_vehicles = tuple(
                        vi for vi in new_empty_set if cached_empty_set is None or vi not in cached_empty_set
                    )
                    cached_empty_set = new_empty_set
                    chosen_v = self.vehicles[chosen.vehicle_index]
                    chosen_d = self.drivers[chosen.vehicle_index]
                    c_phys_v = chosen_v.source_vehicle_id or chosen_v.id
                    c_phys_d = chosen_d.source_driver_id or chosen_d.id
                    cached_options.pop(chosen_id, None)
                    for oid in list(cached_options.keys()):
                        kept = [
                            opt
                            for opt in cached_options[oid]
                            if opt.vehicle_index != chosen.vehicle_index
                            and (self.vehicles[opt.vehicle_index].source_vehicle_id or self.vehicles[opt.vehicle_index].id) != c_phys_v
                            and (self.drivers[opt.vehicle_index].source_driver_id or self.drivers[opt.vehicle_index].id) != c_phys_d
                            and (bool(routes[opt.vehicle_index]) or opt.vehicle_index in new_empty_set)
                        ]
                        if len(kept) >= regret_k:
                            cached_options[oid] = kept
                        else:
                            cached_options.pop(oid, None)
                else:
                    cached_options.clear()
                    cached_empty_set = None
                    extra_changed_vehicles = ()
            else:
                extra_changed_vehicles = ()
                cached_options.pop(chosen_id, None)
                if self._has_multi_day and cached_options:
                    chosen_v = self.vehicles[chosen.vehicle_index]
                    chosen_d = self.drivers[chosen.vehicle_index]
                    c_phys_v = chosen_v.source_vehicle_id or chosen_v.id
                    c_phys_d = chosen_d.source_driver_id or chosen_d.id
                    for oid in list(cached_options.keys()):
                        kept = [
                            opt
                            for opt in cached_options[oid]
                            if opt.vehicle_index != chosen.vehicle_index
                            and (self.vehicles[opt.vehicle_index].source_vehicle_id or self.vehicles[opt.vehicle_index].id) != c_phys_v
                            and (self.drivers[opt.vehicle_index].source_driver_id or self.drivers[opt.vehicle_index].id) != c_phys_d
                        ]
                        if len(kept) >= regret_k:
                            cached_options[oid] = kept
                        else:
                            cached_options.pop(oid, None)
            pending.remove(chosen_id)

        unassigned.extend(pending)
        return routes, unassigned

    @staticmethod
    def _assigned_order_ids(routes: List[List[ScheduledStop]]) -> List[str]:
        return [
            stop.order_id
            for route in routes
            for stop in route
            if stop.stop_type == "PICKUP" and stop.order_id
        ]

    @staticmethod
    def _remove_orders(
        routes: List[List[ScheduledStop]], order_ids: Set[str]
    ) -> List[List[ScheduledStop]]:
        return [
            [stop for stop in route if stop.order_id not in order_ids]
            for route in routes
        ]

    def _destroy_split_group(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        """Release a whole source and competing pickups so repair can change its vehicles."""
        group = set(self.rng.choice(list(self._split_groups.values())))
        affected = [route for route in routes if any(s.order_id in group for s in route)]
        assigned = self._assigned_order_ids(affected)
        parts = [oid for oid in assigned if oid in group]
        neighbours = [oid for oid in assigned if oid not in group]
        removed = parts + self.rng.sample(neighbours, min(len(neighbours), max(1, remove_count - len(parts))))
        return self._remove_orders(routes, set(removed)), removed

    def _destroy_random(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        assigned = self._assigned_order_ids(routes)
        removed = self.rng.sample(assigned, min(remove_count, len(assigned))) if assigned else []
        return self._remove_orders(routes, set(removed)), removed

    def _destroy_worst(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        if len(self.orders) >= 60:
            dist = self.distance_matrix
            savings = []
            for vehicle_index, route in enumerate(routes):
                if not route:
                    continue
                veh = self.vehicles[vehicle_index]
                drv = self.drivers[vehicle_index]
                dep_idx = self.node_id_to_index.get(veh.depot.id)
                end_dep = getattr(veh, "end_depot", None)
                end_idx = (
                    self.node_id_to_index.get(end_dep.id)
                    if end_dep is not None
                    else (dep_idx if getattr(veh, "return_to_depot", True) else None)
                )
                if dep_idx is None:
                    continue
                stop_nodes = [self.node_id_to_index.get(s.location_id, dep_idx) for s in route]
                full_chain = [dep_idx, *stop_nodes, *([end_idx] if end_idx is not None else [])]
                full_m = sum(float(dist[a][b]) for a, b in zip(full_chain, full_chain[1:]))
                per_km_vnd = (
                    (veh.fuel_consumption_liters_per_100_km / 100.0) * self.policy.fuel_price_per_liter_vnd
                    + drv.per_km_pay_vnd
                )
                order_ids = list(
                    dict.fromkeys(
                        stop.order_id for stop in route if stop.stop_type == "PICKUP" and stop.order_id
                    )
                )
                singleton_fixed = (
                    veh.fixed_operating_cost_vnd + drv.trip_base_pay_vnd
                    if len(order_ids) == 1
                    else 0
                )
                for order_id in order_ids:
                    rem_nodes = [
                        stop_nodes[i] for i, s in enumerate(route) if s.order_id != order_id
                    ]
                    if not rem_nodes:
                        saved_m = full_m
                    else:
                        red_chain = [dep_idx, *rem_nodes, *([end_idx] if end_idx is not None else [])]
                        saved_m = full_m - sum(float(dist[a][b]) for a, b in zip(red_chain, red_chain[1:]))
                    savings.append(((saved_m / 1000.0) * per_km_vnd + singleton_fixed, order_id))
            savings.sort(reverse=True)
            removed = [order_id for _, order_id in savings[:remove_count]]
            return self._remove_orders(routes, set(removed)), removed

        savings = []
        for vehicle_index, route in enumerate(routes):
            current_cost = self._route_cost(vehicle_index, route)
            order_ids = {
                stop.order_id for stop in route if stop.stop_type == "PICKUP" and stop.order_id
            }
            for order_id in order_ids:
                reduced = [stop for stop in route if stop.order_id != order_id]
                savings.append((current_cost - self._route_cost(vehicle_index, reduced), order_id))
        savings.sort(reverse=True)
        removed = [order_id for _, order_id in savings[:remove_count]]
        return self._remove_orders(routes, set(removed)), removed

    def _relatedness(self, first_id: str, second_id: str) -> float:
        first = self.order_by_id[first_id]
        second = self.order_by_id[second_id]
        fp = self.node_id_to_index[first.pickup_location.id]
        sp = self.node_id_to_index[second.pickup_location.id]
        fd = self.node_id_to_index[first.delivery_location.id]
        sd = self.node_id_to_index[second.delivery_location.id]
        spatial = self.distance_matrix[fp][sp] + self.distance_matrix[fd][sd]
        temporal = abs(first.pickup_window_start_sec - second.pickup_window_start_sec)
        weight = abs(first.total_weight_kg - second.total_weight_kg) * 100.0
        return float(spatial) + temporal * 5.0 + weight

    def _destroy_related(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        assigned = self._assigned_order_ids(routes)
        if not assigned:
            return routes, []
        seed = self.rng.choice(assigned)
        related = sorted(assigned, key=lambda order_id: self._relatedness(seed, order_id))
        removed = related[:remove_count]
        return self._remove_orders(routes, set(removed)), removed

    def _destroy_route(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        nonempty_indices = [idx for idx, r in enumerate(routes) if r]
        if not nonempty_indices:
            return routes, []
        candidates = []
        for idx in nonempty_indices:
            order_ids = list(
                dict.fromkeys(
                    stop.order_id
                    for stop in routes[idx]
                    if stop.stop_type == "PICKUP" and stop.order_id
                )
            )
            candidates.append(
                (len(order_ids), -self._route_cost(idx, routes[idx]), idx)
            )
        candidates.sort()
        target_idx = candidates[0][2]
        target_route = routes[target_idx]
        order_ids = list(dict.fromkeys(s.order_id for s in target_route if s.order_id))
        new_routes = self._clone_routes(routes)
        new_routes[target_idx] = []
        return new_routes, order_ids

    def _destroy_small_routes(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        nonempty_indices = [idx for idx, r in enumerate(routes) if r]
        if not nonempty_indices:
            return routes, []
        small_vehicles = [
            idx for idx in nonempty_indices
            if len({s.order_id for s in routes[idx] if s.order_id}) <= 2
        ]
        if not small_vehicles:
            return self._destroy_route(routes, remove_count)
        new_routes = self._clone_routes(routes)
        removed_orders: List[str] = []
        for idx in small_vehicles[:2]:
            for s in new_routes[idx]:
                if s.order_id and s.order_id not in removed_orders:
                    removed_orders.append(s.order_id)
            new_routes[idx] = []
        return new_routes, removed_orders

    def _destroy_expensive_vehicle(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        """Phá tuyến đang dùng xe tốn nhiên liệu/chi phí cố định cao hoặc xe vật lý đơn lẻ."""
        nonempty_indices = [idx for idx, r in enumerate(routes) if r]
        if not nonempty_indices:
            return routes, []
        phys_counts: Dict[str, int] = {}
        for idx in nonempty_indices:
            v = self.vehicles[idx]
            pid = v.source_vehicle_id or v.id
            phys_counts[pid] = phys_counts.get(pid, 0) + 1
        min_fuel = min((self.vehicles[idx].fuel_consumption_liters_per_100_km for idx in nonempty_indices), default=0.0)
        scored: List[Tuple[float, int]] = []
        for idx in nonempty_indices:
            v = self.vehicles[idx]
            pid = v.source_vehicle_id or v.id
            n_orders = max(1, len({s.order_id for s in routes[idx] if s.order_id}))
            fuel_excess = max(0.0, v.fuel_consumption_liters_per_100_km - min_fuel) * 18_000.0
            singleton_bonus = 180_000.0 if phys_counts.get(pid, 0) == 1 else 0.0
            route_penalty = (v.fixed_operating_cost_vnd + fuel_excess + singleton_bonus) / n_orders
            scored.append((route_penalty + fuel_excess * 2.0, idx))
        scored.sort(reverse=True)
        new_routes = self._clone_routes(routes)
        removed_orders: List[str] = []
        target_budget = max(1, remove_count)
        for _, idx in scored:
            route_orders = list(
                dict.fromkeys(
                    s.order_id
                    for s in new_routes[idx]
                    if s.stop_type == "PICKUP" and s.order_id
                )
            )
            if not route_orders:
                continue
            if removed_orders and len(removed_orders) + len(route_orders) > target_budget + 6:
                continue
            for oid in route_orders:
                if oid not in removed_orders:
                    removed_orders.append(oid)
            new_routes[idx] = []
            if len(removed_orders) >= target_budget:
                break
        if not removed_orders:
            return self._destroy_route(routes, remove_count)
        return new_routes, removed_orders

    def _destroy_late_days(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        """Peel tail orders from latest-ending routes so _repair can shift work to parallel trucks."""
        nonempty_indices = [idx for idx, r in enumerate(routes) if r]
        if not nonempty_indices:
            return routes, []
        span_by_idx: Dict[int, int] = {}
        end_by_idx: Dict[int, int] = {}
        for idx in nonempty_indices:
            win = self._route_window_and_driving(idx, routes[idx])
            span_by_idx[idx] = self._route_span_day(idx, routes[idx])
            end_by_idx[idx] = win[1] if win is not None else int(getattr(routes[idx][-1], "departure_time_sec", 0) or 0)
        max_day = max(span_by_idx.values())
        min_day = min(span_by_idx.values())
        if max_day <= 1 and max_day <= min_day:
            return self._destroy_route(routes, remove_count)
        cutoff_day = max(2, max_day - 1) if max_day >= 3 else max_day
        late_indices = [
            idx
            for idx in nonempty_indices
            if span_by_idx[idx] >= cutoff_day or (max_day == min_day and span_by_idx[idx] >= 2)
        ]
        if not late_indices:
            return self._destroy_route(routes, remove_count)
        # Prioritize longest-running tail routes first instead of only smallest routes.
        late_indices.sort(
            key=lambda idx: (
                -span_by_idx[idx],
                -end_by_idx[idx],
                len({s.order_id for s in routes[idx] if s.order_id}),
            )
        )
        new_routes = self._clone_routes(routes)
        removed_orders: List[str] = []
        removed_set: Set[str] = set()
        target_budget = max(1, remove_count)
        for idx in late_indices:
            route = new_routes[idx]
            # Order pickup IDs from the tail backward so early-day trunks remain intact.
            tail_oids = list(
                dict.fromkeys(
                    s.order_id
                    for s in reversed(route)
                    if s.order_id and s.order_id not in removed_set
                )
            )
            if not tail_oids:
                continue
            rem_cap = target_budget - len(removed_orders)
            if rem_cap <= 0:
                break
            take = tail_oids if len(tail_oids) <= rem_cap else tail_oids[:rem_cap]
            for oid in take:
                removed_set.add(oid)
                removed_orders.append(oid)
            if len(removed_orders) >= target_budget:
                break
        if not removed_orders:
            return self._destroy_route(routes, remove_count)
        return self._remove_orders(new_routes, removed_set), removed_orders

    def _destroy_cluster(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        assigned = self._assigned_order_ids(routes)
        if not assigned:
            return routes, []
        seed = self.rng.choice(assigned)
        seed_loc = self.node_id_to_index[self.order_by_id[seed].pickup_location.id]
        cluster_sorted = sorted(
            assigned,
            key=lambda oid: self.distance_matrix[seed_loc][
                self.node_id_to_index[self.order_by_id[oid].pickup_location.id]
            ],
        )
        removed = cluster_sorted[:min(remove_count, len(cluster_sorted))]
        return self._remove_orders(routes, set(removed)), removed

    def _destroy_heavy(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        assigned = self._assigned_order_ids(routes)
        if not assigned:
            return routes, []
        heavy_sorted = sorted(
            assigned,
            key=lambda oid: (
                getattr(self.order_by_id[oid], "total_weight_kg", 0.0),
                getattr(self.order_by_id[oid], "total_volume_m3", 0.0),
            ),
            reverse=True,
        )
        removed = heavy_sorted[:min(remove_count, len(heavy_sorted))]
        return self._remove_orders(routes, set(removed)), removed

    def _destroy_string(
        self, routes: List[List[ScheduledStop]], remove_count: int
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        nonempty = [index for index, route in enumerate(routes) if route]
        if not nonempty:
            return routes, []
        route = routes[self.rng.choice(nonempty)]
        pickup_ids = [
            stop.order_id
            for stop in route
            if stop.stop_type == "PICKUP" and stop.order_id
        ]
        if not pickup_ids:
            return routes, []
        pickup_ids = list(dict.fromkeys(pickup_ids))
        start = self.rng.randrange(len(pickup_ids))
        removed = (pickup_ids[start:] + pickup_ids[:start])[:max(0, remove_count)]
        return self._remove_orders(routes, set(removed)), removed

    def _calendar_salary_for_span(self, span: int) -> int:
        if span <= 0:
            return 0
        payroll = self.policy.calendar_payroll_by_span
        if payroll:
            return payroll[min(span, len(payroll))]
        cached = self._calendar_salary_cache.get(span)
        if cached is not None:
            return cached
        has_daily_slots = has_daily_resource_slots_for_fleet(
            self.vehicles,
            self.drivers,
            getattr(self.policy, "calendar_work_minutes_by_day", None),
            allow_multi_day_without_source=True,
        )
        if not has_daily_slots:
            self._calendar_salary_cache[span] = 0
            return 0
        service_minutes_by_day: Dict[int, float] = {}
        for v in self.vehicles:
            if v.service_day_index >= span:
                continue
            avail_min = max(0.0, (v.available_end_sec - v.available_start_sec) / 60.0)
            if avail_min > service_minutes_by_day.get(v.service_day_index, 0.0):
                service_minutes_by_day[v.service_day_index] = avail_min
        if getattr(self.policy, "calendar_work_minutes_by_day", None):
            service_minutes_by_day.update(self.policy.calendar_work_minutes_by_day)
        salary_vnd = 0
        seen_driver_days: Set[Tuple[str, int]] = set()
        for d in self.drivers:
            day_idx = d.service_day_index
            if day_idx >= span:
                continue
            phys_id = d.source_driver_id or d.id
            key = (phys_id, day_idx)
            if key in seen_driver_days:
                continue
            seen_driver_days.add(key)
            salary_vnd += round(
                d.fixed_salary_monthly_vnd
                * service_minutes_by_day.get(day_idx, 0.0)
                / max(1, self.policy.monthly_working_minutes)
            )
        self._calendar_salary_cache[span] = salary_vnd
        return salary_vnd

    def _economic_plan_cost(
        self, routes: List[List[ScheduledStop]], unassigned: List[str]
    ) -> int:
        routing_cost = active_salary = 0
        for index, route in enumerate(routes):
            if not route:
                continue
            if not self.policy.calendar_payroll_by_span:
                routing_cost += self._route_cost(index, route)
                continue
            evaluation = self._evaluate_route(index, route)
            if not evaluation.feasible or evaluation.cost is None:
                routing_cost += self.policy.unassigned_order_penalty_vnd * len(self.orders)
                continue
            routing_cost += evaluation.cost.total_cost_vnd
            active_salary += evaluation.cost.driver_salary_allocation_vnd
        span = max(
            (
                self._route_span_day(index, route)
                for index, route in enumerate(routes)
                if route
            ),
            default=0,
        )
        calendar_extra = (
            max(0, self._calendar_salary_for_span(span) - self._calendar_salary_for_span(1))
            if span > 1
            else 0
        )
        if self.policy.calendar_payroll_by_span:
            calendar_extra = max(0, self._calendar_salary_for_span(span) - active_salary)
        op_late = sum(
            self._route_operational_late_vnd(route)
            for route in routes
            if route
        )
        unassigned_penalty = len(unassigned) * self.policy.unassigned_order_penalty_vnd
        return routing_cost + calendar_extra + op_late + unassigned_penalty

    def _extra_order_trips(self, routes: List[List[ScheduledStop]]) -> int:
        trips_by_source: Dict[str, Set[int]] = {}
        for v_idx, route in enumerate(routes):
            for stop in route:
                if stop.stop_type != "PICKUP" or not stop.order_id:
                    continue
                order = self.order_by_id.get(stop.order_id)
                source_id = (order.source_order_id or order.id) if order else stop.order_id
                trips_by_source.setdefault(source_id, set()).add(v_idx)
        return sum(max(0, len(v_set) - 1) for v_set in trips_by_source.values())

    def _order_out_of_region_vnd(self, order_id: str, vehicle_index: int) -> int:
        if not self._region_ctx.has_multi_region or self._out_of_region_penalty_vnd <= 0:
            return 0
        key = (order_id, vehicle_index)
        cached = self._order_out_of_region_cache.get(key)
        if cached is not None:
            return cached
        order = self.order_by_id.get(order_id)
        if order is None:
            self._order_out_of_region_cache[key] = 0
            return 0
        p_node = self.node_id_to_index.get(getattr(order.pickup_location, "id", ""))
        d_node = self.node_id_to_index.get(getattr(order.delivery_location, "id", ""))
        val = (
            self._out_of_region_penalty_vnd
            if is_order_out_of_vehicle_region(
                self._region_ctx, order, vehicle_index, p_node, d_node
            )
            else 0
        )
        self._order_out_of_region_cache[key] = val
        return val

    def _route_out_of_region_guidance_vnd(
        self, vehicle_index: int, route: Sequence[ScheduledStop]
    ) -> int:
        if not route or not self._region_ctx.has_multi_region or self._out_of_region_penalty_vnd <= 0:
            return 0
        seen_sources: Set[str] = set()
        total = 0
        for stop in route:
            if stop.stop_type != "PICKUP" or not stop.order_id:
                continue
            order = self.order_by_id.get(stop.order_id)
            src_id = (order.source_order_id or order.id) if order is not None else stop.order_id
            if src_id in seen_sources:
                continue
            seen_sources.add(src_id)
            total += self._order_out_of_region_vnd(stop.order_id, vehicle_index)
        return total

    def _plan_out_of_region_guidance_vnd(
        self, routes: Sequence[Sequence[ScheduledStop]]
    ) -> int:
        if not self._region_ctx.has_multi_region or self._out_of_region_penalty_vnd <= 0:
            return 0
        return sum(
            self._route_out_of_region_guidance_vnd(idx, route)
            for idx, route in enumerate(routes)
            if route
        )

    def _plan_cost(
        self, routes: List[List[ScheduledStop]], unassigned: List[str]
    ) -> int:
        """Search surrogate; final candidates are ranked by lexicographic objective."""
        active_vehicles = sum(bool(route) for route in routes)
        consolidation_guidance = active_vehicles * self._vehicle_guidance_vnd
        grouping_guidance = (
            self._extra_order_trips(routes) * self._same_order_guidance_vnd
        )
        feasibility_guidance = (
            len(unassigned) * self.policy.unassigned_order_penalty_vnd * 2
        )
        day_guidance = sum(
            self.vehicles[index].service_day_index * self._day_guidance_vnd
            for index, route in enumerate(routes)
            if route
        )
        tail_guidance = (
            sum(
                self._tail_span_guidance_vnd(index, route)
                for index, route in enumerate(routes)
                if route
            )
            if self._tail_span_guidance_vnd_per_hour > 0
            else 0
        )
        out_of_region_guidance = self._plan_out_of_region_guidance_vnd(routes)
        return (
            self._economic_plan_cost(routes, unassigned)
            + grouping_guidance
            + consolidation_guidance
            + feasibility_guidance
            + day_guidance
            + tail_guidance
            + out_of_region_guidance
        )

    def _is_stopped(self) -> bool:
        return self.stop_event is not None and bool(self.stop_event.is_set())

    def _should_abort_search(self) -> bool:
        return self._is_stopped() and not self._in_post_stop_refine

    def _emit_live_candidate(
        self,
        routes: List[List[ScheduledStop]],
        unassigned_set: Set[str],
        extra_trips: int,
        econ: int,
        active_cnt: int,
    ) -> None:
        if self.progress_callback is None:
            return
        un_cnt = len(unassigned_set)
        served_cnt = len(self.orders) - un_cnt
        missing_req = 0
        if self.is_rolling:
            if served_cnt <= 0:
                return
            if self._required_source_ids and unassigned_set:
                missing_req = sum(
                    1
                    for uid in unassigned_set
                    if (
                        (self.order_by_id[uid].source_order_id or uid)
                        if uid in self.order_by_id
                        else uid
                    )
                    in self._required_source_ids
                )
            if missing_req > 0:
                return
        elif un_cnt > 0:
            return

        key = (int(missing_req), int(un_cnt), int(extra_trips), int(econ), int(active_cnt))
        prev = self._live_best_key
        if prev is not None and key >= prev:
            return
        now_t = time.perf_counter()
        if prev is not None and prev[:2] == key[:2] and (now_t - self._last_live_emit_at) < 0.25:
            prev_score = max(1, abs(prev[3]))
            if (prev[3] - key[3]) / prev_score < 0.0005:
                return
        self._live_best_key = key
        self._last_live_emit_at = now_t
        # _route_cost includes a sentinel penalty for infeasible routes. Never show it as VND.
        op_cost: Optional[int] = 0
        for index, route in enumerate(routes):
            if route:
                evaluation = self._evaluate_route(index, route)
                if not evaluation.feasible or evaluation.cost is None:
                    op_cost = None
                    break
                op_cost += evaluation.cost.total_cost_vnd
        if op_cost is not None:
            # Include calendar extension and operational late penalty without unassigned sentinels.
            op_cost = max(0, int(econ) - un_cnt * int(self.policy.unassigned_order_penalty_vnd))
        try:
            self.progress_callback(
                {
                    "missing_required_count": int(missing_req),
                    "unassigned_count": int(un_cnt),
                    "served_count": int(served_cnt),
                    "extra_trips": int(extra_trips),
                    "est_sel_score": int(econ),
                    "est_cost_vnd": op_cost,
                    "active_routes": int(active_cnt),
                    "phase": "ALNS",
                    "verified": False,
                }
            )
        except Exception:
            pass

    def _candidate_key(
        self, routes: List[List[ScheduledStop]], unassigned: List[str],
    ) -> Tuple[int, int, int, int]:
        """Order an elite before audit without allowing costs to buy trips."""
        unassigned_set = set(unassigned)
        un_cnt = len(unassigned_set)
        extra_trips = self._extra_order_trips(routes)
        active_cnt = sum(bool(route) for route in routes)
        econ = self._economic_plan_cost(routes, unassigned)
        self._emit_live_candidate(routes, unassigned_set, extra_trips, econ, active_cnt)
        score = econ + self._plan_out_of_region_guidance_vnd(routes)
        if self._objective_first:
            return (un_cnt, extra_trips, score, active_cnt)
        return (un_cnt, extra_trips, active_cnt, score)

    def _polish_seed(
        self, routes: List[List[ScheduledStop]], unassigned: List[str], deadline: float,
    ) -> List[List[ScheduledStop]]:
        """Improve stop order without changing package/vehicle assignments."""
        current = self._clone_routes(routes)
        for _ in range(2):
            if time.perf_counter() >= deadline:
                break
            neighbor = self._best_intra_route_relocation(
                current, unassigned, [i for i,r in enumerate(current) if r], deadline)
            if neighbor is None or self._candidate_key(neighbor[1], neighbor[2]) >= self._candidate_key(current, unassigned):
                break
            current = neighbor[1]
        return current

    def _weighted_choice(self, weights: Dict[str, float]) -> str:
        names = list(weights)
        total = sum(max(0.01, weights[name]) for name in names)
        point = self.rng.random() * total
        for name in names:
            point -= max(0.01, weights[name])
            if point <= 0:
                return name
        return names[-1]

    @staticmethod
    def _update_weight(weights: Dict[str, float], name: str, score: float) -> None:
        weights[name] = 0.8 * weights[name] + 0.2 * score

    def _sequential_construction(
        self,
        order_sequence: Sequence[str],
        deadline: float,
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        routes: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
        unassigned: List[str] = []
        for order_id in order_sequence:
            if time.perf_counter() >= deadline:
                unassigned.append(order_id)
                continue
            options = self._insertions_for_order(
                order_id,
                routes,
                deadline,
                limit=1,
            )
            if not options:
                unassigned.append(order_id)
                continue
            chosen = options[0]
            routes[chosen.vehicle_index] = chosen.stops
        return routes, unassigned

    def _time_wave_order_sequence(self) -> List[str]:
        """Interleave pickup waves while reversing every second wave.

        A plain earliest-window construction tends to fill the vehicle with one
        wave before it sees cargo from the next wave.  Interleaving the waves
        exposes floor-reuse opportunities to the insertion heuristic.  The
        alternating direction avoids giving the same edge of every wave a
        permanent priority while remaining deterministic for a caller seed.
        """
        orders_by_pickup_start: Dict[int, List[str]] = {}
        for order in self.orders:
            orders_by_pickup_start.setdefault(
                order.pickup_window_start_sec,
                [],
            ).append(order.id)
        if len(orders_by_pickup_start) < 2:
            return []

        waves: List[List[str]] = []
        for wave_index, pickup_start in enumerate(sorted(orders_by_pickup_start)):
            wave = list(orders_by_pickup_start[pickup_start])
            if wave_index % 2 == 1:
                wave.reverse()
            waves.append(wave)

        sequence: List[str] = []
        offset = 0
        while any(offset < len(wave) for wave in waves):
            for wave in waves:
                if offset < len(wave):
                    sequence.append(wave[offset])
            offset += 1
        return sequence

    def _build_time_wave_start(
        self,
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        candidate_sequences: List[List[str]] = []

        orders_by_pickup_start: Dict[int, List[str]] = {}
        for order in self.orders:
            orders_by_pickup_start.setdefault(
                order.pickup_window_start_sec,
                [],
            ).append(order.id)

        order_ids = [order.id for order in self.orders]
        by_deadline = [
            order.id
            for order in sorted(
                self.orders,
                key=lambda o: (o.delivery_window_end_sec, o.pickup_window_start_sec),
            )
        ]

        wave_seq = self._time_wave_order_sequence()

        # In a multi-shift relay problem (3-4 distinct shift waves), pickup wave sequence is primary.
        # When pickup windows are fine-grained (> 4), original / deadline order is primary.
        if 3 <= len(orders_by_pickup_start) <= 4 and wave_seq:
            candidate_sequences.append(wave_seq)
            candidate_sequences.append(order_ids)
            candidate_sequences.append(by_deadline)
        else:
            candidate_sequences.append(order_ids)
            candidate_sequences.append(by_deadline)
            if wave_seq:
                candidate_sequences.append(wave_seq)

        # Pickup window sequence
        by_pickup = [
            order.id
            for order in sorted(
                self.orders,
                key=lambda o: (o.pickup_window_start_sec, o.delivery_window_end_sec),
            )
        ]
        if by_pickup not in candidate_sequences:
            candidate_sequences.append(by_pickup)

        best_candidate: Optional[Tuple[int, List[List[ScheduledStop]], List[str]]] = None
        self._last_wave_candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]] = []

        for idx, seq in enumerate(candidate_sequences):
            if idx >= 2 and best_candidate is not None and time.perf_counter() >= deadline:
                break
            routes, unassigned = self._sequential_construction(seq, deadline)
            if unassigned:
                continue
            cand_cost = self._plan_cost(routes, unassigned)
            self._last_wave_candidates.append((cand_cost, copy.deepcopy(routes), list(unassigned)))
            if sum(bool(r) for r in routes) <= 3:
                for _ in range(3):
                    if time.perf_counter() >= deadline:
                        break
                    relocated = self._best_relocation(
                        routes,
                        unassigned,
                        deadline,
                        sample_limit=len(self.orders),
                    )
                    if relocated is None or relocated[0] >= cand_cost:
                        break
                    cand_cost, routes, unassigned = relocated
                    self._last_wave_candidates.append(
                        (cand_cost, copy.deepcopy(routes), list(unassigned))
                    )
            if best_candidate is None or cand_cost < best_candidate[0]:
                best_candidate = (cand_cost, routes, unassigned)
            if sum(bool(r) for r in routes) >= 6:
                break

        return best_candidate


    def _diversified_construction(
        self,
        order_sequence: Sequence[str],
        deadline: float,
        *,
        alpha: float = 0.0,
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        """Construct a start from a wider restricted candidate list."""
        routes: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
        unassigned: List[str] = []
        for order_id in order_sequence:
            if time.perf_counter() >= deadline:
                unassigned.append(order_id)
                continue
            options = self._insertions_for_order(
                order_id,
                routes,
                deadline,
                limit=2 if alpha <= 0.0 else max(4, min(12, len(self.vehicles) * 2)),
            )
            if not options:
                unassigned.append(order_id)
                continue
            best_delta = options[0].delta_cost
            worst_delta = options[-1].delta_cost
            threshold = best_delta + alpha * (worst_delta - best_delta)
            restricted = [
                option for option in options if option.delta_cost <= threshold
            ]
            chosen = self.rng.choice(restricted or [options[0]])
            routes[chosen.vehicle_index] = chosen.stops
        return routes, unassigned

    def _build_diversified_start(
        self, deadline: float
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        sequences = [
            [
                order.id
                for order in sorted(
                    self.orders,
                    key=lambda order: (
                        order.pickup_window_start_sec,
                        order.delivery_window_end_sec,
                    ),
                )
            ],
            [
                order.id
                for order in sorted(
                    self.orders,
                    key=lambda order: sum(
                        item.length_cm * item.width_cm for item in order.items
                    ),
                    reverse=True,
                )
            ],
            [
                order.id
                for order in sorted(
                    self.orders,
                    key=lambda order: order.total_weight_kg,
                    reverse=True,
                )
            ],
        ]
        best_candidate = None
        self._last_diversified_candidates = []
        for sequence in sequences:
            if time.perf_counter() >= deadline:
                break
            routes, unassigned = self._diversified_construction(
                sequence, deadline
            )
            if unassigned:
                continue
            improved = self._best_relocation(
                routes,
                unassigned,
                deadline,
                sample_limit=len(self.orders)
                if sum(bool(r) for r in routes) <= 3
                else min(8, len(self.orders)),
            )
            if improved is not None:
                candidate_cost, routes, unassigned = improved
            else:
                candidate_cost = self._plan_cost(routes, unassigned)
            candidate = (candidate_cost, copy.deepcopy(routes), list(unassigned))
            self._last_diversified_candidates.append(candidate)
            if best_candidate is None or candidate_cost < best_candidate[0]:
                best_candidate = (candidate_cost, routes, unassigned)
        return best_candidate

    def _build_multi_depot_start(
        self, deadline: float
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Evaluate a small deterministic multi-start population for depot choice."""
        order_ids = [order.id for order in self.orders]
        by_deadline = sorted(
            order_ids,
            key=lambda order_id: self.order_by_id[
                order_id
            ].delivery_window_end_sec,
        )
        # Pre-generate the full small population before evaluation so the
        # construction/local-search random stream is stable across budgets.
        randomized_sequences: List[List[str]] = []
        while len(randomized_sequences) < 8:
            chromosome = list(order_ids)
            self.rng.shuffle(chromosome)
            randomized_sequences.append(chromosome)
        # Interleave both halves of the generated population.  Adjacent
        # shuffles can remain in the same depot-assignment basin; under a
        # wall-clock deadline the second half was never evaluated even when it
        # contained the strongest assignment for that caller seed.
        half = len(randomized_sequences) // 2
        priority_indices = list(range(min(2, half)))
        for offset in range(half):
            priority_indices.append(half + offset)
            if 2 + offset < half:
                priority_indices.append(2 + offset)
        diversified_order = [
            randomized_sequences[index]
            for index in priority_indices
        ]
        by_pickup = [
            order.id
            for order in sorted(
                self.orders,
                key=lambda o: (o.pickup_window_start_sec, o.delivery_window_end_sec),
            )
        ]
        # Evaluate structured starts first, then diverse depot assignments
        sequences = [by_deadline, by_pickup, list(order_ids)] + diversified_order

        best_candidate = None
        self._last_multi_depot_candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]] = []
        for sequence in sequences:
            if best_candidate is not None and time.perf_counter() >= deadline:
                break
            routes, unassigned = self._diversified_construction(
                sequence, deadline
            )
            if unassigned:
                continue
            improved = self._best_relocation(
                routes,
                unassigned,
                deadline,
                sample_limit=min(6, len(self.orders)),
            )
            if improved is not None:
                candidate_cost, routes, unassigned = improved
            else:
                candidate_cost = self._plan_cost(routes, unassigned)
            candidate = (candidate_cost, copy.deepcopy(routes), list(unassigned))
            self._last_multi_depot_candidates.append(candidate)
            if best_candidate is None or candidate_cost < best_candidate[0]:
                best_candidate = (candidate_cost, routes, unassigned)

        if best_candidate is not None and time.perf_counter() < deadline:
            cand_cost, routes, unassigned = best_candidate
            active_v = [v_idx for v_idx, r in enumerate(routes) if r]
            if active_v and time.perf_counter() < deadline:
                intra = self._best_intra_route_relocation(
                    routes, unassigned, active_v, deadline
                )
                if intra is not None:
                    best_candidate = intra
                    cand_cost, routes, unassigned = best_candidate
            improved = self._best_relocation(
                routes,
                unassigned,
                deadline,
                sample_limit=min(6, len(self.orders)),
            )
            if improved is not None:
                best_candidate = improved

        return best_candidate

    def _construct_structured_solutions(
        self, deadline: float
    ) -> List[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]] = []
        # 1. seq_tw: Earliest time-window
        seq_tw = [
            order.id
            for order in sorted(
                self.orders,
                key=lambda o: (o.pickup_window_start_sec, o.delivery_window_end_sec),
            )
        ]
        # 2. seq_area: Best-fit decreasing area
        seq_area = [
            order.id
            for order in sorted(
                self.orders,
                key=lambda o: sum(it.length_cm * it.width_cm for it in o.items),
                reverse=True,
            )
        ]
        sequences = [("seq_tw", seq_tw), ("seq_area", seq_area)]
        for _, seq in sequences:
            if time.perf_counter() >= deadline:
                break
            routes, unassigned = self._sequential_construction(seq, deadline)
            if not unassigned:
                cost = self._plan_cost(routes, unassigned)
                candidates.append((cost, routes, unassigned))

        candidates.sort(key=lambda x: x[0])
        return candidates

    def _eliminate_routes(
        self,
        routes: List[List[ScheduledStop]],
        deadline: float,
    ) -> List[List[ScheduledStop]]:
        """Tích cực triệt tiêu các xe ít đơn nhất bằng cách nhồi đơn sang các xe đang hoạt động khác."""
        self._last_elimination_path = [self._clone_routes(routes)]
        if self._skip_consolidation:
            return self._clone_routes(routes)
        improved = True
        current_routes = self._clone_routes(routes)
        self._last_elimination_path = [self._clone_routes(current_routes)]
        while improved and time.perf_counter() < deadline and not self._should_abort_search():
            improved = False
            active_vehicles = [
                (idx, len({s.order_id for s in current_routes[idx] if s.order_id}))
                for idx, r in enumerate(current_routes)
                if r
            ]
            active_vehicles.sort(key=lambda x: x[1])
            for victim_idx, count in active_vehicles:
                if self._should_abort_search() or time.perf_counter() >= deadline:
                    break
                if count > max(12, len(self.orders) // 2):
                    continue
                merged = self._try_eliminate_route(
                    current_routes, victim_idx, deadline, use_regret=False
                )
                if merged is None and time.perf_counter() < deadline:
                    merged = self._try_eliminate_route(
                        current_routes, victim_idx, deadline, use_regret=True
                    )
                if merged is not None:
                    current_routes = merged
                    self._last_elimination_path.append(self._clone_routes(current_routes))
                    improved = True
                    break
        return current_routes

    def _try_eliminate_route(
        self,
        routes: List[List[ScheduledStop]],
        victim_idx: int,
        deadline: float,
        *,
        use_regret: bool,
    ) -> Optional[List[List[ScheduledStop]]]:
        """Try moving every order off one route without reopening empty routes."""
        candidate_routes = self._clone_routes(routes)
        victim_orders = list(
            dict.fromkeys(
                stop.order_id
                for stop in candidate_routes[victim_idx]
                if stop.order_id
            )
        )
        candidate_routes[victim_idx] = []
        pending = victim_orders

        while pending and time.perf_counter() < deadline and not self._should_abort_search():
            target_indices = [
                index
                for index, route in enumerate(candidate_routes)
                if route and index != victim_idx
            ]
            choices: List[Tuple[int, int, str, _Insertion]] = []
            order_ids = pending if use_regret else pending[:1]
            for order_id in order_ids:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    return None
                options = self._insertions_on_vehicles(
                    order_id,
                    candidate_routes,
                    target_indices,
                    deadline,
                    2 if use_regret else 1,
                )
                if not options:
                    if not use_regret:
                        return None
                    continue
                best = options[0]
                kth_cost = (
                    options[1].delta_cost
                    if len(options) > 1
                    else best.delta_cost + self.policy.unassigned_order_penalty_vnd
                )
                choices.append(
                    (kth_cost - best.delta_cost, -best.delta_cost, order_id, best)
                )

            if not choices:
                return None
            if use_regret:
                _, _, chosen_id, chosen = max(
                    choices, key=lambda row: (row[0], row[1])
                )
            else:
                _, _, chosen_id, chosen = choices[0]
            candidate_routes[chosen.vehicle_index] = chosen.stops
            pending.remove(chosen_id)

        return candidate_routes if not pending else None

    def _best_relocation(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: float,
        *,
        sample_limit: int = 8,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Thử di dời 1 đơn hàng sang vị trí tốt hơn để giảm chi phí."""
        incumbent_cost = self._plan_cost(routes, unassigned)
        best_neighbor = None
        assigned = list(dict.fromkeys(self._assigned_order_ids(routes)))
        if sample_limit >= len(assigned):
            prioritized: List[str] = []
            for v_idx, r_stops in enumerate(routes):
                if r_stops:
                    prioritized.extend(self._orders_by_removal_saving(v_idx, r_stops))
            assigned = list(dict.fromkeys(prioritized + assigned))
        else:
            # Focus partial relocation samples on top removal-saving orders plus random diversity.
            ranked_routes = sorted(
                ((self._route_cost(v_idx, r_stops), v_idx, r_stops) for v_idx, r_stops in enumerate(routes) if r_stops),
                reverse=True,
            )
            top_prioritized: List[str] = []
            for _, v_idx, r_stops in ranked_routes[: max(2, min(8, len(ranked_routes)))]:
                top_prioritized.extend(self._orders_by_removal_saving(v_idx, r_stops)[:2])
            self.rng.shuffle(assigned)
            keep_top = max(1, (sample_limit * 2) // 3)
            assigned = list(dict.fromkeys(top_prioritized[:keep_top] + assigned))
        for order_id in assigned[:min(sample_limit, len(assigned))]:
            if time.perf_counter() >= deadline or self._should_abort_search():
                break
            reduced = self._remove_orders(routes, {order_id})
            options = self._insertions_for_order(order_id, reduced, deadline, limit=4)
            for option in options:
                candidate_routes = self._copy_route_lists(reduced)
                candidate_routes[option.vehicle_index] = option.stops
                candidate_cost = self._plan_cost(candidate_routes, unassigned)
                if candidate_cost < incumbent_cost:
                    if best_neighbor is None or candidate_cost < best_neighbor[0]:
                        best_neighbor = (candidate_cost, candidate_routes, list(unassigned))
        return best_neighbor

    def _best_route_split(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Build the cheapest one-order split onto an unused resource.

        This neighborhood deliberately permits a higher route count. It is
        useful after sequence optimization finds a cheap route whose packing
        is too tight for the production spatial validator, and for multi-depot
        cases where a nearby extra vehicle lowers the real economic cost.
        """
        best_split: Optional[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ] = None
        split_candidates: List[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ] = []
        for source_index, source_route in enumerate(routes):
            if time.perf_counter() >= deadline or self._should_abort_search():
                break
            order_ids = list(
                dict.fromkeys(
                    stop.order_id
                    for stop in source_route
                    if stop.stop_type == "PICKUP" and stop.order_id
                )
            )
            if len(order_ids) < 2:
                continue
            for order_id in order_ids:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    break
                reduced = self._remove_orders(routes, {order_id})
                empty_indices = self._representative_empty_vehicle_indices(reduced)
                options = self._insertions_on_vehicles(
                    order_id,
                    reduced,
                    empty_indices,
                    deadline,
                    limit=max(1, len(empty_indices)),
                )
                for option in options:
                    candidate_routes = self._copy_route_lists(reduced)
                    candidate_routes[option.vehicle_index] = option.stops
                    candidate_cost = self._plan_cost(candidate_routes, unassigned)
                    split_candidates.append(
                        (candidate_cost, candidate_routes, list(unassigned))
                    )
                    if best_split is None or candidate_cost < best_split[0]:
                        best_split = (
                            candidate_cost,
                            candidate_routes,
                            list(unassigned),
                        )
        self._last_split_candidates = sorted(
            split_candidates, key=lambda candidate: candidate[0]
        )
        return best_split

    def _orders_by_removal_saving(
        self,
        vehicle_index: int,
        route: List[ScheduledStop],
    ) -> List[str]:
        order_ids = list(
            dict.fromkeys(
                stop.order_id
                for stop in route
                if stop.stop_type == "PICKUP" and stop.order_id
            )
        )
        if len(self.orders) >= 80 and len(order_ids) > 1:
            vehicle = self.vehicles[vehicle_index]
            depot_idx = self.node_id_to_index.get(vehicle.depot.id)
            end_dep = getattr(vehicle, "end_depot", None)
            end_idx = (
                self.node_id_to_index.get(end_dep.id)
                if end_dep is not None
                else (depot_idx if getattr(vehicle, "return_to_depot", True) else None)
            )
            dist = self.distance_matrix
            nodes = [self.node_id_to_index.get(s.location_id) for s in route]
            pos_by_order: Dict[str, List[int]] = {}
            for pos_i, s in enumerate(route):
                if s.order_id:
                    pos_by_order.setdefault(s.order_id, []).append(pos_i)

            def approx_saving(oid: str) -> float:
                saved_m = 0.0
                for pos_i in pos_by_order.get(oid, ()):
                    cur_n = nodes[pos_i]
                    if cur_n is None:
                        continue
                    prev_n = nodes[pos_i - 1] if pos_i > 0 else depot_idx
                    next_n = nodes[pos_i + 1] if pos_i + 1 < len(route) else end_idx
                    if prev_n is not None and next_n is not None:
                        saved_m += dist[prev_n][cur_n] + dist[cur_n][next_n] - dist[prev_n][next_n]
                    elif prev_n is not None:
                        saved_m += dist[prev_n][cur_n]
                return saved_m

            return sorted(order_ids, key=approx_saving, reverse=True)
        route_cost = self._route_cost(vehicle_index, route)
        return sorted(
            order_ids,
            key=lambda order_id: route_cost
            - self._route_cost(
                vehicle_index,
                [stop for stop in route if stop.order_id != order_id],
            ),
            reverse=True,
        )

    def _route_centroid(
        self, vehicle_index: int, route: List[ScheduledStop]
    ) -> Tuple[float, float]:
        if not route:
            depot = self.vehicles[vehicle_index].depot
            return float(depot.latitude), float(depot.longitude)
        lats = 0.0
        lngs = 0.0
        count = 0
        for stop in route:
            order = self.order_by_id.get(stop.order_id or "")
            if order is None:
                continue
            loc = (
                order.pickup_location
                if stop.stop_type == "PICKUP"
                else order.delivery_location
            )
            lats += float(loc.latitude)
            lngs += float(loc.longitude)
            count += 1
        if count == 0:
            depot = self.vehicles[vehicle_index].depot
            return float(depot.latitude), float(depot.longitude)
        return lats / count, lngs / count

    def _best_order_exchange(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str], Tuple[int, int]]]:
        """Try reciprocal 1-for-1, 2-for-1 and 2-for-2 cross-exchanges across nearby routes."""
        best_exchange = None
        attempts = 0
        active_indices = [index for index, route in enumerate(routes) if route]
        if len(active_indices) < 2:
            return None
        order_limit = 8 if len(active_indices) <= 3 else 5
        attempt_limit = (
            40 if len(active_indices) <= 3 else min(220, max(48, len(active_indices) * 8))
        )
        centroids = {
            idx: self._route_centroid(idx, routes[idx]) for idx in active_indices
        }
        route_pairs: List[Tuple[int, float, int, int]] = []
        for pos, first_index in enumerate(active_indices):
            c1 = centroids[first_index]
            d1 = self.vehicles[first_index].service_day_index
            for second_index in active_indices[pos + 1 :]:
                c2 = centroids[second_index]
                d2 = self.vehicles[second_index].service_day_index
                geo = abs(c1[0] - c2[0]) + abs(c1[1] - c2[1])
                route_pairs.append((abs(d1 - d2), geo, first_index, second_index))
        route_pairs.sort(key=lambda item: (item[0], item[1]))

        removed_orders_by_route = {
            idx: self._orders_by_removal_saving(idx, routes[idx])[:order_limit]
            for idx in active_indices
        }
        max_pairs = len(route_pairs) if len(active_indices) <= 8 else min(len(route_pairs), len(active_indices) * 4)
        for _, _, first_index, second_index in route_pairs[:max_pairs]:
            first_orders = removed_orders_by_route[first_index]
            second_orders = removed_orders_by_route[second_index]
            for first_order in first_orders:
                for second_order in second_orders:
                    if time.perf_counter() >= deadline or attempts >= attempt_limit or self._should_abort_search():
                        return best_exchange
                    attempts += 1
                    reduced = self._remove_orders(routes, {first_order, second_order})
                    first_options = self._insertions_on_vehicles(
                        first_order,
                        reduced,
                        [second_index],
                        deadline,
                        limit=2,
                    )
                    if not first_options:
                        continue
                    second_options = self._insertions_on_vehicles(
                        second_order,
                        reduced,
                        [first_index],
                        deadline,
                        limit=2,
                    )
                    if not second_options:
                        continue
                    for opt1 in first_options:
                        for opt2 in second_options:
                            candidate_routes = self._copy_route_lists(reduced)
                            candidate_routes[second_index] = opt1.stops
                            candidate_routes[first_index] = opt2.stops
                            candidate_cost = self._plan_cost(candidate_routes, unassigned)
                            candidate = (
                                candidate_cost,
                                candidate_routes,
                                list(unassigned),
                                (first_index, second_index),
                            )
                            if best_exchange is None or candidate_cost < best_exchange[0]:
                                best_exchange = candidate

            # Segment Cross-Exchange: swap 2-order sequence for 1 or 2 orders across nearby routes
            if len(first_orders) >= 2 and second_orders and attempts < attempt_limit:
                for f_i in range(min(2, len(first_orders) - 1)):
                    pair1 = {first_orders[f_i], first_orders[f_i + 1]}
                    second_groups: List[Set[str]] = [{second_orders[0]}]
                    if len(second_orders) >= 2:
                        second_groups.append({second_orders[0], second_orders[1]})
                    for pair2 in second_groups:
                        if time.perf_counter() >= deadline or attempts >= attempt_limit:
                            return best_exchange
                        attempts += 1
                        reduced2 = self._remove_orders(routes, pair1 | pair2)
                        ins = self._copy_route_lists(reduced2)
                        failed = False
                        for o in pair1:
                            opts = self._insertions_on_vehicles(
                                o, ins, [second_index], deadline, limit=1
                            )
                            if not opts:
                                failed = True
                                break
                            ins[second_index] = opts[0].stops
                        if failed:
                            continue
                        for o in pair2:
                            opts = self._insertions_on_vehicles(
                                o, ins, [first_index], deadline, limit=1
                            )
                            if not opts:
                                failed = True
                                break
                            ins[first_index] = opts[0].stops
                        if failed:
                            continue
                        c_cost = self._plan_cost(ins, unassigned)
                        if best_exchange is None or c_cost < best_exchange[0]:
                            best_exchange = (
                                c_cost,
                                ins,
                                list(unassigned),
                                (first_index, second_index),
                            )
        return best_exchange

    def _first_improving_stop_relocation(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Find a quick improving move with the full pickup/delivery manifest.

        Pair reinsertion cannot reach every useful stop ordering in one move.
        Schedule and price first; only improving moves pay for packing checks.
        The original incumbent remains available if final spatial audit fails.
        """
        incumbent_costs: Dict[int, int] = {}
        moves = ranked_stop_moves(
            [[self.node_id_to_index[stop.location_id] for stop in route] for route in routes],
            [[(stop.order_id or "", stop.stop_type) for stop in route] for route in routes],
            [self.node_id_to_index[vehicle.depot.id] for vehicle in self.vehicles],
            [
                (
                    self.node_id_to_index[vehicle.end_depot.id]
                    if getattr(vehicle, "end_depot", None) is not None
                    else (
                        self.node_id_to_index[vehicle.depot.id]
                        if getattr(vehicle, "return_to_depot", True)
                        else None
                    )
                )
                for vehicle in self.vehicles
            ],
            self.distance_matrix, deadline,
        )
        for _, vehicle_index, source, target in moves:
            if time.perf_counter() >= deadline or self._should_abort_search():
                return None
            route = routes[vehicle_index]
            reduced = route[:source] + route[source + 1:]
            moved = reduced[:target] + [route[source]] + reduced[target:]
            quick = self._evaluate_route_without_packing(vehicle_index, moved)
            if not quick.feasible or quick.cost is None:
                continue
            if vehicle_index not in incumbent_costs:
                incumbent_costs[vehicle_index] = self._route_cost(vehicle_index, route)
            saving = incumbent_costs[vehicle_index] - quick.cost.total_cost_vnd
            if saving <= 0:
                continue
            checked = self._evaluate_route(
                vehicle_index, quick.stops, allow_layout_search=False, scheduled_evaluation=quick,
            )
            if not checked.feasible:
                continue
            candidate = list(routes)
            candidate[vehicle_index] = checked.stops
            # Yield now so the caller can apply and re-probe the changed plan
            # instead of spending the whole budget on one best-improvement scan.
            return (self._plan_cost(candidate, unassigned), candidate, list(unassigned))
        return None

    def _best_intra_route_relocation(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        vehicle_indices: Sequence[int],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        incumbent_cost = self._plan_cost(routes, unassigned)
        best_candidate = None
        for vehicle_index in vehicle_indices:
            current_route = routes[vehicle_index]
            if not current_route:
                continue

            # 1. Fast Adjacent Stop Swap (2-opt stop order)
            for i in range(len(current_route) - 1):
                if time.perf_counter() >= deadline or self._should_abort_search():
                    return best_candidate
                s1 = current_route[i]
                s2 = current_route[i + 1]
                if s1.order_id == s2.order_id and s1.stop_type == "PICKUP" and s2.stop_type == "DELIVERY":
                    continue
                if s1.order_id == s2.order_id and s1.stop_type == "DELIVERY" and s2.stop_type == "PICKUP":
                    continue
                cand_stops = current_route[:i] + [s2, s1] + current_route[i + 2:]
                eval_swap = self._evaluate_route(vehicle_index, cand_stops, allow_layout_search=False)
                if eval_swap.feasible and eval_swap.cost is not None:
                    cand_routes = self._clone_routes(routes)
                    cand_routes[vehicle_index] = eval_swap.stops
                    c_cost = self._plan_cost(cand_routes, unassigned)
                    if c_cost < incumbent_cost:
                        if best_candidate is None or c_cost < best_candidate[0]:
                            best_candidate = (c_cost, cand_routes, list(unassigned))

            # 1b. Merge consecutive single-order cycles (LIFO & FIFO) for shared/nearby shuttles
            dist_m = self.distance_matrix
            for i in range(len(current_route) - 3):
                if time.perf_counter() >= deadline or self._should_abort_search():
                    return best_candidate
                s0, s1, s2, s3 = current_route[i : i + 4]
                if not (
                    s0.stop_type == "PICKUP"
                    and s1.stop_type == "DELIVERY"
                    and s0.order_id
                    and s0.order_id == s1.order_id
                    and s2.stop_type == "PICKUP"
                    and s3.stop_type == "DELIVERY"
                    and s2.order_id
                    and s2.order_id == s3.order_id
                ):
                    continue
                n0 = self.node_id_to_index.get(s0.location_id)
                n1 = self.node_id_to_index.get(s1.location_id)
                n2 = self.node_id_to_index.get(s2.location_id)
                n3 = self.node_id_to_index.get(s3.location_id)
                close_p = (
                    n0 is not None
                    and n2 is not None
                    and float(dist_m[n0][n2]) <= 80_000.0
                )
                close_d = (
                    n1 is not None
                    and n3 is not None
                    and float(dist_m[n1][n3]) <= 80_000.0
                )
                if not (close_p and close_d):
                    continue
                for block in (
                    [s0, s2, s3, s1],
                    [s0, s2, s1, s3],
                    [s2, s0, s1, s3],
                    [s2, s0, s3, s1],
                ):
                    cand_stops = current_route[:i] + block + current_route[i + 4:]
                    eval_merge = self._evaluate_route(vehicle_index, cand_stops, allow_layout_search=False)
                    if eval_merge.feasible and eval_merge.cost is not None:
                        cand_routes = self._clone_routes(routes)
                        cand_routes[vehicle_index] = eval_merge.stops
                        c_cost = self._plan_cost(cand_routes, unassigned)
                        if c_cost < incumbent_cost:
                            if best_candidate is None or c_cost < best_candidate[0]:
                                best_candidate = (c_cost, cand_routes, list(unassigned))

            # 1c. Contiguous Delivery Block LIFO Reversal
            del_i = 0
            while del_i < len(current_route):
                if current_route[del_i].stop_type != "DELIVERY":
                    del_i += 1
                    continue
                del_j = del_i + 1
                while del_j < len(current_route) and current_route[del_j].stop_type == "DELIVERY":
                    del_j += 1
                if 2 <= del_j - del_i <= 6:
                    if time.perf_counter() >= deadline or self._should_abort_search():
                        return best_candidate
                    cand_stops = (
                        current_route[:del_i]
                        + list(reversed(current_route[del_i:del_j]))
                        + current_route[del_j:]
                    )
                    eval_rev = self._evaluate_route(vehicle_index, cand_stops, allow_layout_search=False)
                    if eval_rev.feasible and eval_rev.cost is not None:
                        cand_routes = self._clone_routes(routes)
                        cand_routes[vehicle_index] = eval_rev.stops
                        c_cost = self._plan_cost(cand_routes, unassigned)
                        if c_cost < incumbent_cost:
                            if best_candidate is None or c_cost < best_candidate[0]:
                                best_candidate = (c_cost, cand_routes, list(unassigned))
                del_i = del_j

            # 2. Single Order Removal and Optimal Reinsertion
            order_ids = self._orders_by_removal_saving(vehicle_index, current_route)
            for order_id in order_ids:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    return best_candidate
                reduced = self._remove_orders(routes, {order_id})
                options = self._insertions_on_vehicles(
                    order_id,
                    reduced,
                    [vehicle_index],
                    deadline,
                    limit=6,
                )
                for option in options:
                    candidate_routes = self._clone_routes(reduced)
                    candidate_routes[vehicle_index] = option.stops
                    candidate_cost = self._plan_cost(candidate_routes, unassigned)
                    if candidate_cost < incumbent_cost:
                        if best_candidate is None or candidate_cost < best_candidate[0]:
                            best_candidate = (candidate_cost, candidate_routes, list(unassigned))

            # 3. Intra-route Pair Reinsertion for tightly constrained routes
            if len(order_ids) >= 2 and time.perf_counter() < deadline and not self._should_abort_search():
                for i_pos in range(min(3, len(order_ids))):
                    o1 = order_ids[i_pos]
                    for j_pos in range(i_pos + 1, min(4, len(order_ids))):
                        if time.perf_counter() >= deadline or self._should_abort_search():
                            return best_candidate
                        o2 = order_ids[j_pos]
                        reduced_2 = self._remove_orders(routes, {o1, o2})
                        opts1 = self._insertions_on_vehicles(o1, reduced_2, [vehicle_index], deadline, limit=3)
                        for opt1 in opts1:
                            r_step1 = self._clone_routes(reduced_2)
                            r_step1[vehicle_index] = opt1.stops
                            opts2 = self._insertions_on_vehicles(o2, r_step1, [vehicle_index], deadline, limit=3)
                            for opt2 in opts2:
                                r_step2 = self._clone_routes(r_step1)
                                r_step2[vehicle_index] = opt2.stops
                                cand_cost = self._plan_cost(r_step2, unassigned)
                                if cand_cost < incumbent_cost:
                                    if best_candidate is None or cand_cost < best_candidate[0]:
                                        best_candidate = (cand_cost, r_step2, list(unassigned))
        return best_candidate

    def _best_vehicle_reassignment(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Try reassigning active routes to cheaper empty vehicles or swapping vehicles."""
        current_cost = self._plan_cost(routes, unassigned)
        best_candidate = None
        active_indices = [idx for idx, r in enumerate(routes) if r]
        empty_indices = [idx for idx, r in enumerate(routes) if not r]

        # 1. Try shifting an active route to a cheaper empty vehicle or an already-active physical truck
        active_phys_counts: Dict[str, int] = {}
        for idx_a in active_indices:
            pid = self.vehicles[idx_a].source_vehicle_id or self.vehicles[idx_a].id
            active_phys_counts[pid] = active_phys_counts.get(pid, 0) + 1
        max_active_day = max(
            (self.vehicles[idx_a].service_day_index for idx_a in active_indices),
            default=0,
        )
        checked_empty_types: Set[Tuple] = set()
        for src_idx in active_indices:
            src_v = self.vehicles[src_idx]
            src_phys = src_v.source_vehicle_id or src_v.id
            src_stops = routes[src_idx]
            for tgt_idx in empty_indices:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    return best_candidate
                tgt_v = self.vehicles[tgt_idx]
                tgt_phys = tgt_v.source_vehicle_id or tgt_v.id
                reduces_phys = (
                    active_phys_counts.get(src_phys, 0) <= 1
                    and tgt_phys != src_phys
                    and active_phys_counts.get(tgt_phys, 0) >= 1
                    and tgt_v.service_day_index <= max_active_day
                )
                v_type = (
                    tgt_v.length_cm,
                    tgt_v.width_cm,
                    tgt_v.height_cm,
                    tgt_v.payload_limit_kg,
                    tgt_v.fixed_operating_cost_vnd,
                    tgt_v.depot.id,
                    tgt_v.service_day_index,
                    reduces_phys,
                )
                if v_type in checked_empty_types:
                    continue
                if (
                    not reduces_phys
                    and tgt_v.fixed_operating_cost_vnd >= src_v.fixed_operating_cost_vnd
                    and tgt_v.fuel_consumption_liters_per_100_km >= src_v.fuel_consumption_liters_per_100_km
                    and tgt_v.depot.id == src_v.depot.id
                ):
                    continue

                eval_tgt = self._evaluate_route(tgt_idx, src_stops, allow_layout_search=False)
                if not eval_tgt.feasible or eval_tgt.cost is None:
                    continue

                checked_empty_types.add(v_type)
                cand_routes = self._clone_routes(routes)
                cand_routes[src_idx] = []
                cand_routes[tgt_idx] = eval_tgt.stops
                cand_cost = self._plan_cost(cand_routes, unassigned)
                if cand_cost < current_cost:
                    if best_candidate is None or cand_cost < best_candidate[0]:
                        best_candidate = (cand_cost, cand_routes, list(unassigned))

        # 2. Try swapping vehicles between two active routes with different vehicle profiles
        if len(active_indices) >= 2:
            for i, v1 in enumerate(active_indices):
                for v2 in active_indices[i + 1:]:
                    if time.perf_counter() >= deadline:
                        return best_candidate
                    veh1 = self.vehicles[v1]
                    veh2 = self.vehicles[v2]
                    if (
                        veh1.fixed_operating_cost_vnd == veh2.fixed_operating_cost_vnd
                        and veh1.fuel_consumption_liters_per_100_km == veh2.fuel_consumption_liters_per_100_km
                        and veh1.depot.id == veh2.depot.id
                    ):
                        continue

                    eval1 = self._evaluate_route(v2, routes[v1], allow_layout_search=False)
                    if not eval1.feasible or eval1.cost is None:
                        continue
                    eval2 = self._evaluate_route(v1, routes[v2], allow_layout_search=False)
                    if not eval2.feasible or eval2.cost is None:
                        continue

                    cand_routes = self._clone_routes(routes)
                    cand_routes[v1] = eval2.stops
                    cand_routes[v2] = eval1.stops
                    cand_cost = self._plan_cost(cand_routes, unassigned)
                    if cand_cost < current_cost:
                        if best_candidate is None or cand_cost < best_candidate[0]:
                            best_candidate = (cand_cost, cand_routes, list(unassigned))

        return best_candidate

    def _best_region_cluster_relocation(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Atomically move an out-of-region order cluster onto local vehicles in its own region."""
        if not self._region_ctx.has_multi_region or time.perf_counter() >= deadline or self._should_abort_search():
            return None
        incumbent_cost = self._plan_cost(routes, unassigned)
        incumbent_key = self._candidate_key(routes, unassigned)
        best_candidate: Optional[Tuple[int, List[List[ScheduledStop]], List[str]]] = None
        clusters: List[Tuple[int, int, str, List[str]]] = []

        for src_idx, route in enumerate(routes):
            if not route:
                continue
            src_reg = self._region_ctx.vehicle_region[src_idx]
            if src_reg is None:
                continue
            by_target_reg: Dict[str, List[str]] = {}
            seen_orders: Set[str] = set()
            for stop in route:
                if stop.stop_type != "PICKUP" or not stop.order_id or stop.order_id in seen_orders:
                    continue
                seen_orders.add(stop.order_id)
                order = self.order_by_id.get(stop.order_id)
                if order is None:
                    continue
                p_node = self.node_id_to_index.get(getattr(order.pickup_location, "id", ""))
                d_node = self.node_id_to_index.get(getattr(order.delivery_location, "id", ""))
                t_reg = resolve_order_intra_region(self._region_ctx, order, p_node, d_node)
                if t_reg is not None and t_reg != src_reg:
                    by_target_reg.setdefault(t_reg, []).append(stop.order_id)
            for t_reg, oids in by_target_reg.items():
                clusters.append((-len(oids), src_idx, t_reg, oids))

        if not clusters:
            return None
        clusters.sort(key=lambda item: (item[0], item[1], item[2]))

        for _, src_idx, target_reg, cluster_order_ids in clusters:
            if time.perf_counter() >= deadline or self._should_abort_search():
                break
            first_order = self.order_by_id.get(cluster_order_ids[0])
            first_p_node = (
                self.node_id_to_index.get(getattr(first_order.pickup_location, "id", ""))
                if first_order is not None
                else None
            )
            tgt_candidates = [
                v_idx
                for v_idx, reg in enumerate(self._region_ctx.vehicle_region)
                if v_idx != src_idx and reg == target_reg
            ]
            if not tgt_candidates:
                continue
            tgt_candidates.sort(
                key=lambda vi: (
                    bool(routes[vi]),
                    self.vehicles[vi].service_day_index,
                    (
                        round(float(self.distance_matrix[vi][first_p_node]) / 25_000.0)
                        if first_p_node is not None and vi < len(self.distance_matrix)
                        else 0
                    ),
                    -self.vehicles[vi].payload_limit_kg,
                    self.vehicles[vi].fixed_operating_cost_vnd,
                )
            )
            # Deduplicate identical empty vehicle profiles while keeping distinct depots/active trucks
            filtered_tgts: List[int] = []
            seen_empty_profiles: Set[Tuple[Any, ...]] = set()
            for vi in tgt_candidates:
                if routes[vi]:
                    filtered_tgts.append(vi)
                else:
                    veh = self.vehicles[vi]
                    prof = (
                        veh.depot.id,
                        veh.service_day_index,
                        veh.length_cm,
                        veh.width_cm,
                        veh.height_cm,
                        veh.payload_limit_kg,
                        veh.fixed_operating_cost_vnd,
                        veh.fuel_consumption_liters_per_100_km,
                    )
                    if prof not in seen_empty_profiles:
                        seen_empty_profiles.add(prof)
                        filtered_tgts.append(vi)
            filtered_tgts = filtered_tgts[:8]

            cluster_set = set(cluster_order_ids)
            reduced = self._remove_orders(routes, cluster_set)
            # Order chronologically + group co-located pickup/delivery pairs for LIFO savings
            ordered_cluster = sorted(
                cluster_order_ids,
                key=lambda oid: (
                    self.order_by_id[oid].pickup_location.id,
                    self.order_by_id[oid].delivery_location.id,
                    -self.order_by_id[oid].total_weight_kg,
                    oid,
                ),
            )

            for primary_tgt in filtered_tgts[:4]:
                if time.perf_counter() >= deadline or self._should_abort_search():
                    break
                trial_routes = self._clone_routes(reduced)
                all_reassigned = True
                for oid in ordered_cluster:
                    if time.perf_counter() >= deadline or self._should_abort_search():
                        all_reassigned = False
                        break
                    opts = self._insertions_on_vehicles(
                        oid, trial_routes, [primary_tgt], deadline, limit=1
                    )
                    if not opts:
                        fallback_tgts = [vi for vi in filtered_tgts if vi != primary_tgt]
                        if fallback_tgts:
                            opts = self._insertions_on_vehicles(
                                oid, trial_routes, fallback_tgts, deadline, limit=1
                            )
                    if not opts:
                        all_reassigned = False
                        break
                    trial_routes[opts[0].vehicle_index] = opts[0].stops
                if not all_reassigned:
                    continue
                if any(
                    trial_routes[vi] and len(trial_routes[vi]) >= 4
                    for vi in filtered_tgts
                ):
                    touched = [vi for vi in filtered_tgts if trial_routes[vi]]
                    intra = self._best_intra_route_relocation(
                        trial_routes,
                        unassigned,
                        touched,
                        min(deadline, time.perf_counter() + 1.0),
                    )
                    if intra is not None and intra[0] < self._plan_cost(trial_routes, unassigned):
                        trial_routes = intra[1]
                cand_cost = self._plan_cost(trial_routes, unassigned)
                cand_key = self._candidate_key(trial_routes, unassigned)
                if cand_cost < incumbent_cost and cand_key < incumbent_key:
                    if best_candidate is None or cand_key < self._candidate_key(best_candidate[1], best_candidate[2]):
                        best_candidate = (cand_cost, trial_routes, list(unassigned))
                        incumbent_cost = cand_cost
                        incumbent_key = cand_key

        return best_candidate

    def _refine_pairwise_empty_cycles(
        self,
        routes: List[List[ScheduledStop]],
        deadline: float,
    ) -> List[List[ScheduledStop]]:
        """Refine routes that unload each order before the next pickup.

        Once a spatial repair produces independent one-order load cycles, the
        general pickup/delivery insertion neighborhood does unnecessary
        geometric work.  Optimize the order-pair sequence directly, but rank
        with the quick evaluator and require the normal packing evaluator
        before accepting any move (especially one that changes vehicles).
        """
        active_indices = [index for index, route in enumerate(routes) if route]
        if not active_indices:
            return self._copy_route_lists(routes)

        sequences: List[List[str]] = []
        assigned: Set[str] = set()
        for vehicle_index in active_indices:
            route = routes[vehicle_index]
            if len(route) % 2 != 0:
                return self._copy_route_lists(routes)
            order_ids: List[str] = []
            for position in range(0, len(route), 2):
                pickup = route[position]
                delivery = route[position + 1]
                if (
                    pickup.stop_type != "PICKUP"
                    or delivery.stop_type != "DELIVERY"
                    or not pickup.order_id
                    or pickup.order_id != delivery.order_id
                    or pickup.order_id in assigned
                ):
                    return self._copy_route_lists(routes)
                assigned.add(pickup.order_id)
                order_ids.append(pickup.order_id)
            sequences.append(order_ids)

        def stops_for(order_ids: Sequence[str]) -> List[ScheduledStop]:
            stops: List[ScheduledStop] = []
            for order_id in order_ids:
                stops.extend(self._make_stops(self.order_by_id[order_id]))
            return stops

        def routes_for(
            candidate_sequences: Sequence[Sequence[str]],
        ) -> List[List[ScheduledStop]]:
            candidate_routes = self._copy_route_lists(routes)
            for position, vehicle_index in enumerate(active_indices):
                candidate_routes[vehicle_index] = stops_for(
                    candidate_sequences[position]
                )
            return candidate_routes

        def quick_cost(
            candidate_sequences: Sequence[Sequence[str]],
        ) -> Optional[int]:
            total = 0
            for position, vehicle_index in enumerate(active_indices):
                order_ids = candidate_sequences[position]
                if not order_ids:
                    continue
                evaluation = self._evaluate_route_without_packing(
                    vehicle_index,
                    stops_for(order_ids),
                )
                if not evaluation.feasible or evaluation.cost is None:
                    return None
                total += evaluation.cost.total_cost_vnd
            return total

        current_routes = self._copy_route_lists(routes)
        current_cost = self._economic_plan_cost(current_routes, [])

        while time.perf_counter() < deadline:
            ranked: List[Tuple[int, List[List[str]]]] = []
            seen: Set[Tuple[Tuple[str, ...], ...]] = set()

            def consider(candidate_sequences: List[List[str]]) -> None:
                signature = tuple(tuple(row) for row in candidate_sequences)
                if signature in seen:
                    return
                seen.add(signature)
                candidate_cost = quick_cost(candidate_sequences)
                if candidate_cost is not None and candidate_cost < current_cost:
                    ranked.append((candidate_cost, candidate_sequences))

            for source_index, source in enumerate(sequences):
                for order_position, order_id in enumerate(source):
                    reduced = source[:order_position] + source[order_position + 1 :]
                    for target_index, target in enumerate(sequences):
                        insertion_base = target if target_index != source_index else reduced
                        for insertion_position in range(len(insertion_base) + 1):
                            if time.perf_counter() >= deadline:
                                return current_routes
                            candidate = [list(row) for row in sequences]
                            candidate[source_index] = list(reduced)
                            candidate[target_index] = (
                                insertion_base[:insertion_position]
                                + [order_id]
                                + insertion_base[insertion_position:]
                            )
                            consider(candidate)

                for first in range(len(source)):
                    for second in range(first + 1, len(source)):
                        if time.perf_counter() >= deadline:
                            return current_routes
                        swapped = [list(row) for row in sequences]
                        swapped[source_index][first], swapped[source_index][second] = (
                            swapped[source_index][second],
                            swapped[source_index][first],
                        )
                        consider(swapped)

                        reversed_segment = [list(row) for row in sequences]
                        reversed_segment[source_index] = (
                            source[:first]
                            + list(reversed(source[first : second + 1]))
                            + source[second + 1 :]
                        )
                        consider(reversed_segment)

            for first_index in range(len(sequences)):
                for second_index in range(first_index + 1, len(sequences)):
                    for first_position, first_order in enumerate(
                        sequences[first_index]
                    ):
                        for second_position, second_order in enumerate(
                            sequences[second_index]
                        ):
                            if time.perf_counter() >= deadline:
                                return current_routes
                            exchanged = [list(row) for row in sequences]
                            exchanged[first_index][first_position] = second_order
                            exchanged[second_index][second_position] = first_order
                            consider(exchanged)

            accepted = None
            for _, candidate_sequences in sorted(
                ranked,
                key=lambda candidate: candidate[0],
            )[:64]:
                if time.perf_counter() >= deadline:
                    break
                candidate_routes = routes_for(candidate_sequences)
                candidate_cost = self._economic_plan_cost(candidate_routes, [])
                if candidate_cost < current_cost:
                    accepted = (
                        candidate_cost,
                        candidate_routes,
                        candidate_sequences,
                    )
                    break
            if accepted is None:
                break
            current_cost, current_routes, sequences = accepted

        return current_routes

    def _build_solution(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        solver_name: str,
    ) -> OptimizationSolution:
        optimized_routes: List[OptimizedRoute] = []
        total_cost = 0
        total_distance = 0.0
        reported_unassigned = list(unassigned)
        for vehicle_index, stops in enumerate(routes):
            if not stops:
                continue
            evaluation = self._evaluate_route(vehicle_index, stops)
            if not evaluation.feasible or evaluation.cost is None:
                reported_unassigned.extend(
                    stop.order_id for stop in stops if stop.stop_type == "PICKUP" and stop.order_id
                )
                continue
            route = OptimizedRoute(
                vehicle=self.vehicles[vehicle_index],
                driver=self.drivers[vehicle_index],
                stops=evaluation.stops,
                total_distance_km=evaluation.distance_km,
                total_duration_minutes=evaluation.duration_minutes,
                cost_breakdown=evaluation.cost,
            )
            optimized_routes.append(route)
            total_cost += evaluation.cost.total_cost_vnd
            total_distance += evaluation.distance_km

        reported_unassigned = list(dict.fromkeys(reported_unassigned))
        unassigned_numbers = [self.order_by_id[oid].order_number for oid in reported_unassigned]
        span = max(
            (
                max(
                    r.vehicle.service_day_index + 1,
                    1 + (max(0, int(r.stops[-1].departure_time_sec) - 1) // 86_400)
                    if r.stops
                    else 0,
                )
                for r in optimized_routes
            ),
            default=0,
        )
        # Prefer exact _route_span_day when available (includes end depot return leg).
        route_indices_map = {v.id: i for i, v in enumerate(self.vehicles)}
        span = max(
            (
                self._route_span_day(route_indices_map[r.vehicle.id], r.stops)
                for r in optimized_routes
                if r.vehicle.id in route_indices_map
            ),
            default=span,
        )
        active_salary = sum(r.cost_breakdown.driver_salary_allocation_vnd for r in optimized_routes)
        cal_salary = self._calendar_salary_for_span(span)
        effective_cal_salary = max(active_salary, cal_salary) if cal_salary > 0 else active_salary
        op_late = sum(self._route_operational_late_vnd(r.stops) for r in optimized_routes)
        company_obj = max(0, total_cost - active_salary + effective_cal_salary + op_late)
        return OptimizationSolution(
            solver_name=solver_name,
            execution_time_sec=0.0,
            routes=optimized_routes,
            unassigned_orders=unassigned_numbers,
            real_economic_cost_vnd=total_cost,
            penalized_objective_vnd=(
                total_cost + len(reported_unassigned) * self.policy.unassigned_order_penalty_vnd
            ),
            total_distance_km=round(total_distance, 2),
            fulfillment_rate=round(
                (len(self.orders) - len(reported_unassigned)) / max(1, len(self.orders)) * 100.0,
                1,
            ),
            is_spatial_valid=False,
            spatial_notes="Chưa chạy validator độc lập",
            random_seed=self.random_seed,
            company_objective_vnd=company_obj,
        )

    @staticmethod
    def _select_audit_candidates(
        candidates: Sequence[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ],
        *,
        limit: int = 6,
        max_per_route_count: int = 4,
        fallback: Optional[Tuple[int, List[List[ScheduledStop]], List[str]]] = None,
    ) -> List[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Keep the cheapest candidate from each route-count basin first.

        Spatial feasibility often changes discontinuously when a route is
        removed.  Taking several cheap candidates from one compact (but
        invalid) basin could previously exhaust the audit budget before a
        slightly more expensive, valid route count was checked.
        """
        if limit <= 0:
            return []

        reserve_fallback = 1 if (fallback is not None and limit >= 2) else 0
        main_limit = limit - reserve_fallback
        selected: List[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ] = []
        overflow: List[
            Tuple[int, List[List[ScheduledStop]], List[str]]
        ] = []
        counts: Dict[int, int] = {}
        for candidate in candidates:
            if candidate is fallback:
                continue
            route_count = sum(bool(route) for route in candidate[1])
            if route_count not in counts:
                selected.append(candidate)
                counts[route_count] = 1
                if len(selected) >= main_limit:
                    break
            else:
                overflow.append(candidate)

        if len(selected) < main_limit:
            for candidate in overflow:
                route_count = sum(bool(route) for route in candidate[1])
                if counts.get(route_count, 0) >= max_per_route_count:
                    continue
                selected.append(candidate)
                counts[route_count] = counts.get(route_count, 0) + 1
                if len(selected) >= main_limit:
                    break

        if (
            fallback is not None
            and len(selected) < limit
            and not any(item is fallback for item in selected)
        ):
            selected.append(fallback)
        return selected


    def _populate_parallel_tail_pool(
        self,
        base_routes: Sequence[Sequence[ScheduledStop]],
        elite_candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]],
        best_by_route_count: Dict[int, Tuple[int, List[List[ScheduledStop]], int]],
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]]]]:
        """Peel overloaded or late tail segments onto idle/early drivers to enrich CP-SAT pools."""
        self._last_tail_split_routes = None
        if not self._has_multi_day or len(self.orders) < 40:
            return None
        pool_share = 0.55 if self.max_iterations == 0 else 0.22
        audit_margin = 0.4 if self.max_iterations == 0 else 0.8
        pool_deadline = min(
            deadline - audit_margin,
            time.perf_counter() + min(4.5, max(1.0, (deadline - time.perf_counter()) * pool_share)),
        )
        if time.perf_counter() + 0.3 >= pool_deadline:
            return None
        pool_rem = pool_deadline - time.perf_counter()
        peel_reserve = (
            min(0.95, max(0.55, pool_rem * 0.28))
            if pool_rem >= 1.2
            else min(0.85, max(0.20, pool_rem * 0.25))
        )
        peel_deadline = max(time.perf_counter() + 0.2, pool_deadline - peel_reserve)

        routes = self._clone_routes(base_routes)
        eval_by_idx: Dict[int, RouteEvaluation] = {}
        win_by_idx: Dict[int, Tuple[int, int, int]] = {}
        late_by_idx: Dict[int, int] = {}
        for idx, stops in enumerate(routes):
            if not stops:
                continue
            ev = self._evaluate_route(idx, stops)
            if not ev.feasible or ev.cost is None:
                continue
            win = self._route_window_and_driving(idx, ev.stops, ev)
            if win is None:
                continue
            eval_by_idx[idx] = ev
            win_by_idx[idx] = win
            late_by_idx[idx] = self._route_operational_late_vnd(ev.stops)
            self._record_single_pool_route(idx, ev.stops, evaluation=ev)

        if not win_by_idx:
            return None

        def _split_cycles(stops: Sequence[ScheduledStop]) -> List[List[ScheduledStop]]:
            cycles: List[List[ScheduledStop]] = []
            cur: List[ScheduledStop] = []
            onboard = 0
            for st in stops:
                cur.append(st)
                onboard += len(st.items_loaded) - len(st.items_unloaded)
                if onboard == 0:
                    cycles.append(cur)
                    cur = []
            if cur:
                cycles.append(cur)
            return cycles

        cur_span = max(
            (max(self.vehicles[i].service_day_index, max(0, win_by_idx[i][1] - 1) // 86_400) + 1 for i in win_by_idx),
            default=1,
        )
        goal_span = max(2, cur_span - 1) if cur_span >= 3 else cur_span
        goal_end = goal_span * 86_400 if cur_span >= 3 else min(self._tail_target_end_sec, goal_span * 86_400)
        best_improved: Optional[Tuple[int, List[List[ScheduledStop]]]] = None
        moves = 0

        for _step in range(48):
            if time.perf_counter() >= peel_deadline:
                break
            over = sorted(
                (
                    idx for idx in eval_by_idx
                    if routes[idx] and (win_by_idx[idx][1] > goal_end or late_by_idx[idx] > 0)
                ),
                key=lambda idx: (0 if win_by_idx[idx][1] > goal_end else 1, -win_by_idx[idx][1], -late_by_idx[idx]),
            )
            if not over:
                break

            busy_phys_drv: Set[str] = set()
            busy_day_veh: Set[Tuple[int, str]] = set()
            busy_day_drv: Set[Tuple[int, str]] = set()
            busy_drv_weekly: Dict[Tuple[str, int], int] = {}
            busy_drv_end: Dict[str, int] = {}
            rest_gap, max_weekly = resolve_rest_policy_limits(
                getattr(self.policy, "driving_rest_policy", None)
            )
            for idx in eval_by_idx:
                if not routes[idx]:
                    continue
                v = self.vehicles[idx]
                d = self.drivers[idx]
                pd = d.source_driver_id or d.id
                busy_day_veh.add((v.service_day_index, v.source_vehicle_id or v.id))
                busy_day_drv.add((v.service_day_index, pd))
                busy_phys_drv.add(pd)
                w = win_by_idx[idx]
                busy_drv_end[pd] = max(busy_drv_end.get(pd, -1), w[1])
                for week, seconds in calendar_week_totals(eval_by_idx[idx].driving_intervals, self._week_origin).items():
                    wk = (pd, week)
                    busy_drv_weekly[wk] = busy_drv_weekly.get(wk, 0) + seconds

            over_span_count = sum(
                1 for idx in eval_by_idx if routes[idx] and win_by_idx[idx][1] > goal_end
            )
            day_salary_saving = (
                max(0, self._calendar_salary_for_span(cur_span) - self._calendar_salary_for_span(goal_span))
                if cur_span >= 3
                else 0
            )
            early_cap = min(goal_end - 21_600, 72 * 3600)
            target_slots: List[Tuple[int, int, int, int, int]] = []
            for v_idx, rt in enumerate(routes):
                v = self.vehicles[v_idx]
                if v.service_day_index >= max(2, goal_span):
                    continue
                if not rt:
                    pv = v.source_vehicle_id or v.id
                    d = self.drivers[v_idx]
                    pd = d.source_driver_id or d.id
                    if (v.service_day_index, pv) in busy_day_veh or (v.service_day_index, pd) in busy_day_drv:
                        continue
                    d_end = busy_drv_end.get(pd, -1)
                    if d_end >= 0 and d_end + rest_gap >= v.available_end_sec - 1800:
                        continue
                    wk_sec = busy_drv_weekly.get((pd, driver_week_index(d, v.service_day_index)), 0) + int(
                        getattr(d, "initial_weekly_driving_sec", 0) or 0
                    )
                    if max_weekly is not None and wk_sec + 1800 >= max_weekly:
                        continue
                    drv_idle = 0 if pd not in busy_phys_drv else 1
                    nov = 0 if not getattr(d, "allows_overnight", False) else 1
                    target_slots.append((drv_idle, wk_sec, nov, v.service_day_index, v_idx))
                elif v_idx in win_by_idx and win_by_idx[v_idx][1] <= early_cap:
                    ord_cnt = sum(1 for st in rt if st.stop_type == "PICKUP")
                    if ord_cnt < 20:
                        target_slots.append((1, 0, 2, v.service_day_index, v_idx))
            if not target_slots:
                break

            accepted_step = None
            for src_idx in over[:5]:
                if time.perf_counter() >= peel_deadline:
                    break
                src_rt = routes[src_idx]
                src_ev = eval_by_idx[src_idx]
                src_start, src_end, _ = win_by_idx[src_idx]
                src_late = late_by_idx[src_idx]
                src_cost = int(src_ev.cost.total_cost_vnd)
                src_km = float(src_ev.distance_km)
                cycs = _split_cycles(src_rt)
                if not cycs or len(src_rt) <= 2:
                    continue

                removals: List[Tuple[float, int, str, List[ScheduledStop], List[ScheduledStop]]] = []
                if len(cycs) >= 2:
                    for ci, cyc in enumerate(cycs):
                        cyc_km = 0.0
                        for j in range(len(cyc) - 1):
                            n1 = self.node_id_to_index.get(cyc[j].location_id)
                            n2 = self.node_id_to_index.get(cyc[j + 1].location_id)
                            if n1 is not None and n2 is not None:
                                cyc_km += float(self.distance_matrix[n1][n2])
                        red = [st for k, c in enumerate(cycs) if k != ci for st in c]
                        removals.append((-ci * 50_000.0 - cyc_km, 0, "cycle", cyc, red))

                oid_pos: Dict[str, List[int]] = {}
                for pos_i, st in enumerate(src_rt):
                    if st.order_id:
                        oid_pos.setdefault(st.order_id, []).append(pos_i)
                src_depot_n = self.node_id_to_index[self.vehicles[src_idx].depot.id]
                for oid, idxs in oid_pos.items():
                    detour = 0.0
                    for ip in idxs:
                        ni = self.node_id_to_index.get(src_rt[ip].location_id)
                        pn = self.node_id_to_index.get(src_rt[ip - 1].location_id) if ip > 0 else src_depot_n
                        nn = self.node_id_to_index.get(src_rt[ip + 1].location_id) if ip + 1 < len(src_rt) else src_depot_n
                        if pn is not None and ni is not None and nn is not None:
                            detour += float(self.duration_matrix[pn][ni] + self.duration_matrix[ni][nn] - self.duration_matrix[pn][nn])
                    moved = [src_rt[j] for j in idxs]
                    red = [st for st in src_rt if st.order_id != oid]
                    if red:
                        last_pos = max(idxs)
                        removals.append((-(detour + last_pos * 150.0), 1, "order", moved, red))
                removals.sort(key=lambda r: (r[1], r[0]))

                for _, _, rem_kind, moved_stops, red_src in removals[:12]:
                    if time.perf_counter() >= peel_deadline:
                        break
                    ev_src = self._evaluate_route(src_idx, red_src)
                    if not ev_src.feasible or ev_src.cost is None:
                        continue
                    win_src = self._route_window_and_driving(src_idx, ev_src.stops, ev_src)
                    if win_src is None:
                        continue
                    new_src_late = self._route_operational_late_vnd(ev_src.stops)
                    late_peel_step = max(20_000, self._op_late_daily_weight_vnd // 5)
                    if not (
                        (src_end > goal_end and win_src[1] < src_end - 600)
                        or (src_late > 0 and new_src_late < src_late - late_peel_step)
                    ):
                        continue

                    moved_oids = list(
                        dict.fromkeys(
                            st.order_id for st in moved_stops if st.stop_type == "PICKUP" and st.order_id
                        )
                    )
                    if not moved_oids:
                        continue
                    first_order = self.order_by_id[moved_oids[0]]
                    p_n = self.node_id_to_index[first_order.pickup_location.id]

                    active_near: List[Tuple[float, int, int, int, int, int]] = []
                    empty_near: List[Tuple[float, int, int, int, int, int]] = []
                    for drv_idle, wk_sec, nov, t_day, tgt_idx in target_slots:
                        if tgt_idx == src_idx:
                            continue
                        tv = self.vehicles[tgt_idx]
                        if any(
                            self.order_by_id[oid].total_weight_kg > tv.payload_limit_kg + 0.01
                            or not self._order_vehicle_compatible(self.order_by_id[oid], tv)
                            for oid in moved_oids
                        ):
                            continue
                        if not routes[tgt_idx]:
                            t_n = self.node_id_to_index[tv.depot.id]
                            d_est = float(self.distance_matrix[t_n][p_n])
                            max_d = 450_000.0 if nov == 1 else 320_000.0
                            if d_est <= max_d:
                                empty_near.append((d_est, drv_idle, wk_sec, nov, t_day, tgt_idx))
                        else:
                            d_est = min(
                                float(self.distance_matrix[self.node_id_to_index[s.location_id]][p_n])
                                for s in routes[tgt_idx]
                                if s.location_id in self.node_id_to_index
                            )
                            if d_est <= 300_000.0:
                                active_near.append((d_est, drv_idle, wk_sec, nov, t_day, tgt_idx))
                    active_near.sort()
                    empty_near.sort()
                    if not empty_near and not active_near:
                        for drv_idle, wk_sec, nov, t_day, tgt_idx in target_slots:
                            if tgt_idx == src_idx or routes[tgt_idx]:
                                continue
                            tv = self.vehicles[tgt_idx]
                            if any(
                                self.order_by_id[oid].total_weight_kg > tv.payload_limit_kg + 0.01
                                or not self._order_vehicle_compatible(self.order_by_id[oid], tv)
                                for oid in moved_oids
                            ):
                                continue
                            t_n = self.node_id_to_index[tv.depot.id]
                            d_est = float(self.distance_matrix[t_n][p_n])
                            if d_est <= 900_000.0:
                                empty_near.append((d_est, drv_idle, wk_sec, nov, t_day, tgt_idx))
                        empty_near.sort()
                    # Prioritize idle/empty trucks first to offload long late tails cleanly,
                    # then include nearby active short routes so small pickups can coalesce.
                    cand_targets = empty_near[:12] + active_near[:6]

                    trial_routes = list(routes)
                    trial_routes[src_idx] = ev_src.stops
                    seen_empty_prof: Set[Tuple[int, Tuple[object, ...]]] = set()
                    for d_est, drv_idle, _, _, _, tgt_idx in cand_targets:
                        if time.perf_counter() >= peel_deadline:
                            break
                        tgt_rt = routes[tgt_idx]
                        e_prof: Optional[Tuple[int, Tuple[object, ...]]] = None
                        if not tgt_rt:
                            e_prof = (drv_idle, self._resource_profile(tgt_idx))
                            if e_prof in seen_empty_prof:
                                continue

                        ev_tgt: Optional[RouteEvaluation] = None
                        if len(moved_oids) == 1:
                            ins_opts = self._insertions_on_vehicles(
                                moved_oids[0], trial_routes, [tgt_idx], peel_deadline, limit=1
                            )
                            if ins_opts:
                                ev_tgt = ins_opts[0].evaluation
                        else:
                            cand_stops = clone_stops(tgt_rt) + clone_stops(moved_stops)
                            cand_ev = self._evaluate_route(tgt_idx, cand_stops)
                            if cand_ev.feasible and cand_ev.cost is not None:
                                ev_tgt = cand_ev
                        if ev_tgt is None or not ev_tgt.feasible or ev_tgt.cost is None:
                            if e_prof is not None:
                                seen_empty_prof.add(e_prof)
                            continue

                        win_tgt = self._route_window_and_driving(tgt_idx, ev_tgt.stops, ev_tgt)
                        if win_tgt is None:
                            if e_prof is not None:
                                seen_empty_prof.add(e_prof)
                            continue
                        if src_end > goal_end and win_tgt[1] > goal_end:
                            continue
                        if src_end <= goal_end and win_tgt[1] >= src_end - 1800:
                            continue
                        if self._has_cross_day_resource_conflict(
                            trial_routes, src_idx, win_src[0], win_src[1], ev_src.driving_intervals
                        ):
                            continue
                        if self._has_cross_day_resource_conflict(
                            trial_routes, tgt_idx, win_tgt[0], win_tgt[1], ev_tgt.driving_intervals
                        ):
                            continue
                        if e_prof is not None:
                            seen_empty_prof.add(e_prof)

                        old_tgt_km = float(eval_by_idx[tgt_idx].distance_km) if tgt_idx in eval_by_idx else 0.0
                        delta_km = (float(ev_src.distance_km) + float(ev_tgt.distance_km)) - (src_km + old_tgt_km)
                        over_drop_h = (
                            (max(0, src_end - goal_end) - max(0, win_src[1] - goal_end)) / 3600.0
                            if (cur_span >= 3 and src_end > goal_end)
                            else 0.0
                        )
                        max_added_km = 450.0 if over_drop_h > 0.0 else 320.0
                        if delta_km > max_added_km:
                            continue

                        def _op_non_salary_cost(ev_obj: RouteEvaluation) -> int:
                            assert ev_obj.cost is not None
                            base_v = int(ev_obj.cost.total_cost_vnd)
                            if self.policy.calendar_payroll_by_span:
                                return base_v - int(ev_obj.cost.driver_salary_allocation_vnd or 0)
                            return base_v

                        new_tgt_late = self._route_operational_late_vnd(ev_tgt.stops)
                        old_src_op = _op_non_salary_cost(src_ev)
                        old_tgt_op = _op_non_salary_cost(eval_by_idx[tgt_idx]) if tgt_idx in eval_by_idx else 0
                        old_tgt_late = late_by_idx.get(tgt_idx, 0)
                        delta_cost = _op_non_salary_cost(ev_src) + _op_non_salary_cost(ev_tgt) - old_src_op - old_tgt_op
                        delta_late = new_src_late + new_tgt_late - src_late - old_tgt_late
                        span_credit = 0.0
                        if over_drop_h > 0.0 and over_span_count > 0:
                            src_over_h = max(0.25, (src_end - goal_end) / 3600.0)
                            frac = min(1.0, over_drop_h / src_over_h)
                            per_route_day_credit = day_salary_saving / max(1, over_span_count)
                            span_credit = max(
                                over_drop_h * 500_000.0,
                                min(8_000_000.0, frac * per_route_day_credit),
                            )
                        score = float(delta_cost + delta_late) - span_credit
                        threshold = -50_000.0 if over_drop_h > 0.0 else -150_000.0
                        if score < threshold and (accepted_step is None or score < accepted_step[0]):
                            accepted_step = (
                                score, src_idx, ev_src, win_src, new_src_late,
                                tgt_idx, ev_tgt, win_tgt, new_tgt_late,
                            )
                if accepted_step is not None:
                    break

            if accepted_step is None:
                break
            _, s_i, ev_s, w_s, l_s, t_i, ev_t, w_t, l_t = accepted_step
            routes[s_i] = clone_stops(ev_s.stops)
            routes[t_i] = clone_stops(ev_t.stops)
            eval_by_idx[s_i], win_by_idx[s_i], late_by_idx[s_i] = ev_s, w_s, l_s
            eval_by_idx[t_i], win_by_idx[t_i], late_by_idx[t_i] = ev_t, w_t, l_t
            self._record_single_pool_route(s_i, routes[s_i], evaluation=ev_s)
            self._record_single_pool_route(t_i, routes[t_i], evaluation=ev_t)
            moves += 1

            now_span = max(
                (max(self.vehicles[i].service_day_index, max(0, win_by_idx[i][1] - 1) // 86_400) + 1 for i in win_by_idx if routes[i]),
                default=1,
            )
            if moves % 4 == 0 or now_span < cur_span:
                plan_cost = self._plan_cost(routes, [])
                elite_candidates.append((plan_cost, self._clone_routes(routes), []))
                rc = sum(bool(r) for r in routes)
                econ = self._economic_plan_cost(routes, [])
                prev_rc = best_by_route_count.get(rc)
                if prev_rc is None or econ < prev_rc[0]:
                    best_by_route_count[rc] = (econ, self._clone_routes(routes), plan_cost)
                if self._candidate_key(routes, []) < self._candidate_key(base_routes, []):
                    if best_improved is None or self._candidate_key(routes, []) < self._candidate_key(best_improved[1], []):
                        best_improved = (plan_cost, self._clone_routes(routes))
                if now_span < cur_span:
                    cur_span = now_span
                    if cur_span <= 2:
                        break
                    goal_span = cur_span - 1
                    goal_end = goal_span * 86_400

        coal_deadline = min(
            deadline - 0.45,
            max(pool_deadline, time.perf_counter() + 0.75),
        )
        coal_moves = self._coalesce_small_routes_in_pool(
            routes,
            eval_by_idx,
            win_by_idx,
            late_by_idx,
            cur_span,
            coal_deadline,
        )
        moves += coal_moves

        if moves > 0:
            self._last_tail_split_routes = self._clone_routes(routes)
            plan_cost = self._plan_cost(routes, [])
            elite_candidates.append((plan_cost, self._clone_routes(routes), []))
            rc = sum(bool(r) for r in routes)
            econ = self._economic_plan_cost(routes, [])
            prev_rc = best_by_route_count.get(rc)
            if prev_rc is None or econ < prev_rc[0]:
                best_by_route_count[rc] = (econ, self._clone_routes(routes), plan_cost)
            if self._candidate_key(routes, []) < self._candidate_key(base_routes, []):
                if best_improved is None or self._candidate_key(routes, []) < self._candidate_key(best_improved[1], []):
                    best_improved = (plan_cost, self._clone_routes(routes))
        return best_improved

    def _coalesce_small_routes_in_pool(
        self,
        routes: List[List[ScheduledStop]],
        eval_by_idx: Dict[int, RouteEvaluation],
        win_by_idx: Dict[int, Tuple[int, int, int]],
        late_by_idx: Dict[int, int],
        max_allowed_span: int,
        deadline: float,
    ) -> int:
        """Merge tiny 1-3 order routes into nearby active trucks when net cost drops."""
        coal_moves = 0
        span_cap = max(1, max_allowed_span)
        for _ in range(16):
            if time.perf_counter() >= deadline:
                break
            small_sources: List[Tuple[int, float, int]] = []
            for s_idx, s_rt in enumerate(routes):
                if not s_rt or s_idx not in eval_by_idx or s_idx not in win_by_idx:
                    continue
                s_ev = eval_by_idx[s_idx]
                if s_ev.cost is None:
                    continue
                s_win = win_by_idx[s_idx]
                s_ords = sum(1 for st in s_rt if st.stop_type == "PICKUP")
                if 1 <= s_ords <= 3 and (s_win[1] - s_win[0]) <= 16 * 3600:
                    small_sources.append((s_ords, float(s_ev.distance_km), s_idx))
            if not small_sources:
                break
            small_sources.sort()

            best_merge: Optional[
                Tuple[int, int, RouteEvaluation, Tuple[int, int, int], int, int]
            ] = None
            for src_ords, _, src_idx in small_sources[:8]:
                if time.perf_counter() >= deadline:
                    break
                src_rt = routes[src_idx]
                src_oids = list(
                    dict.fromkeys(
                        st.order_id for st in src_rt if st.stop_type == "PICKUP" and st.order_id
                    )
                )
                if not src_oids:
                    continue
                src_nodes = [
                    self.node_id_to_index[st.location_id]
                    for st in src_rt
                    if st.location_id in self.node_id_to_index
                ]
                if not src_nodes:
                    continue
                src_ev = eval_by_idx[src_idx]
                src_cost = int(src_ev.cost.total_cost_vnd)
                src_late = late_by_idx.get(src_idx, 0)

                tgt_cands: List[Tuple[float, int, int]] = []
                for tgt_idx, tgt_rt in enumerate(routes):
                    if tgt_idx == src_idx or not tgt_rt:
                        continue
                    if tgt_idx not in eval_by_idx or tgt_idx not in win_by_idx:
                        continue
                    tgt_ev = eval_by_idx[tgt_idx]
                    if tgt_ev.cost is None:
                        continue
                    tgt_ords = sum(1 for st in tgt_rt if st.stop_type == "PICKUP")
                    if tgt_ords + src_ords > 12:
                        continue
                    tv = self.vehicles[tgt_idx]
                    if any(
                        self.order_by_id[oid].total_weight_kg > tv.payload_limit_kg + 0.01
                        or not self._order_vehicle_compatible(
                            self.order_by_id[oid], tv
                        )
                        for oid in src_oids
                    ):
                        continue
                    tgt_nodes = [
                        self.node_id_to_index[st.location_id]
                        for st in tgt_rt
                        if st.location_id in self.node_id_to_index
                    ]
                    if not tgt_nodes:
                        continue
                    min_dist = min(
                        float(self.distance_matrix[sn][tn])
                        for sn in src_nodes
                        for tn in tgt_nodes
                    )
                    if min_dist <= 120_000.0:
                        tgt_cands.append((min_dist, tgt_ords, tgt_idx))
                tgt_cands.sort()

                trial_routes = list(routes)
                trial_routes[src_idx] = []
                for _, _, tgt_idx in tgt_cands[:5]:
                    if time.perf_counter() >= deadline:
                        break
                    cand_evals: List[RouteEvaluation] = []
                    # 1) Sequential best-position insertion of src orders into tgt route
                    seq_routes = list(trial_routes)
                    seq_ev: Optional[RouteEvaluation] = None
                    seq_ok = True
                    for oid in src_oids:
                        ins_opts = self._insertions_on_vehicles(
                            oid, seq_routes, [tgt_idx], deadline, limit=1
                        )
                        if not ins_opts:
                            seq_ok = False
                            break
                        seq_ev = ins_opts[0].evaluation
                        seq_routes[tgt_idx] = seq_ev.stops
                    if seq_ok and seq_ev is not None and seq_ev.feasible and seq_ev.cost is not None:
                        cand_evals.append(seq_ev)

                    # 2) Appended cycle when multiple orders already form a tight sub-tour
                    if len(src_oids) > 1:
                        app_stops = clone_stops(routes[tgt_idx]) + clone_stops(src_rt)
                        app_ev = self._evaluate_route(tgt_idx, app_stops)
                        if app_ev.feasible and app_ev.cost is not None:
                            cand_evals.append(app_ev)

                    old_tgt_cost = int(eval_by_idx[tgt_idx].cost.total_cost_vnd)
                    old_tgt_late = late_by_idx.get(tgt_idx, 0)
                    old_total = src_cost + src_late + old_tgt_cost + old_tgt_late
                    for ev_tgt in cand_evals:
                        win_tgt = self._route_window_and_driving(tgt_idx, ev_tgt.stops, ev_tgt)
                        if win_tgt is None:
                            continue
                        new_span = (
                            max(
                                self.vehicles[tgt_idx].service_day_index,
                                max(0, win_tgt[1] - 1) // 86_400,
                            )
                            + 1
                        )
                        if new_span > span_cap:
                            continue
                        if self._has_cross_day_resource_conflict(
                            trial_routes, tgt_idx, win_tgt[0], win_tgt[1], ev_tgt.driving_intervals
                        ):
                            continue
                        new_tgt_late = self._route_operational_late_vnd(ev_tgt.stops)
                        new_total = int(ev_tgt.cost.total_cost_vnd) + new_tgt_late
                        delta_total = new_total - old_total
                        if delta_total <= -50_000:
                            if best_merge is None or delta_total < best_merge[0]:
                                best_merge = (
                                    delta_total,
                                    src_idx,
                                    ev_tgt,
                                    win_tgt,
                                    new_tgt_late,
                                    tgt_idx,
                                )
                if best_merge is not None:
                    break

            if best_merge is None:
                break
            _, s_i, ev_t, w_t, l_t, t_i = best_merge
            routes[s_i] = []
            eval_by_idx.pop(s_i, None)
            win_by_idx.pop(s_i, None)
            late_by_idx.pop(s_i, None)
            routes[t_i] = clone_stops(ev_t.stops)
            eval_by_idx[t_i], win_by_idx[t_i], late_by_idx[t_i] = ev_t, w_t, l_t
            self._record_single_pool_route(t_i, routes[t_i], evaluation=ev_t)
            coal_moves += 1
        return coal_moves

    def _solve_set_partitioning(
        self,
        elite_candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]],
        time_limit_sec: float = 0.5,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        """Combine elite routes from different iterations into a lower-cost plan using CP-SAT."""
        try:
            from ortools.sat.python import cp_model
        except ImportError:
            return None

        all_order_ids = set(self.order_by_id.keys())
        if not all_order_ids:
            return None

        seen_route_signatures = set()
        unique_routes: List[Tuple[int, List[ScheduledStop], Set[str], int]] = []

        pool_sources: List[Tuple[int, List[ScheduledStop]]] = []
        for _, plan_routes, _ in elite_candidates:
            for vehicle_index, stops in enumerate(plan_routes):
                if stops:
                    pool_sources.append((vehicle_index, stops))
        pool_sources.extend(getattr(self, "_route_pool", []))

        for vehicle_index, stops in pool_sources:
            if not stops:
                continue
            route_key = (vehicle_index, self._route_key(stops))
            if route_key in seen_route_signatures:
                continue
            seen_route_signatures.add(route_key)
            orders_served = {
                stop.order_id
                for stop in stops
                if stop.stop_type == "PICKUP" and stop.order_id
            }
            if not orders_served:
                continue
            cost = self._route_cost(vehicle_index, stops) + self._route_operational_late_vnd(stops)
            unique_routes.append((vehicle_index, stops, orders_served, cost))

        if not unique_routes:
            return None

        order_to_routes: Dict[str, List[int]] = {order_id: [] for order_id in all_order_ids}
        for route_idx, (_, _, orders_served, _) in enumerate(unique_routes):
            for order_id in orders_served:
                if order_id in order_to_routes:
                    order_to_routes[order_id].append(route_idx)

        if any(len(route_indices) == 0 for route_indices in order_to_routes.values()):
            return None

        model = cp_model.CpModel()
        route_vars = [model.NewBoolVar(f"r_{i}") for i in range(len(unique_routes))]

        for order_id, route_indices in order_to_routes.items():
            model.Add(sum(route_vars[r_i] for r_i in route_indices) == 1)

        vehicle_to_routes: Dict[int, List[int]] = {}
        for route_idx, (v_idx, _, _, _) in enumerate(unique_routes):
            vehicle_to_routes.setdefault(v_idx, []).append(route_idx)
        for v_idx, route_indices in vehicle_to_routes.items():
            if len(route_indices) > 1:
                model.Add(sum(route_vars[r_i] for r_i in route_indices) <= 1)

        day_plate_to_routes: Dict[Tuple[int, str], List[int]] = {}
        day_driver_to_routes: Dict[Tuple[int, str], List[int]] = {}
        by_phys_veh: Dict[str, List[Tuple[int, int, int, int]]] = {}
        by_phys_drv: Dict[str, List[Tuple[int, int, int, int, int]]] = {}
        drives_by_driver: dict[str, list[tuple[int, tuple[tuple[int, int], ...]]]] = {}
        rest_gap, max_weekly = resolve_rest_policy_limits(
            getattr(self.policy, "driving_rest_policy", None)
        )
        for route_idx, (v_idx, stops, _, _) in enumerate(unique_routes):
            vehicle = self.vehicles[v_idx]
            phys_v = vehicle.source_vehicle_id or vehicle.plate_number or vehicle.id
            plate_key = (vehicle.service_day_index, phys_v)
            day_plate_to_routes.setdefault(plate_key, []).append(route_idx)
            win = self._route_window_and_driving(v_idx, stops)
            if win is not None:
                by_phys_veh.setdefault(phys_v, []).append(
                    (route_idx, vehicle.service_day_index, win[0], win[1])
                )
            if v_idx < len(self.drivers):
                driver = self.drivers[v_idx]
                phys_d = driver.source_driver_id or driver.id
                driver_key = (driver.service_day_index, phys_d)
                day_driver_to_routes.setdefault(driver_key, []).append(route_idx)
                if win is not None:
                    by_phys_drv.setdefault(phys_d, []).append(
                        (route_idx, vehicle.service_day_index, win[0], win[1], win[2])
                    )
                    if max_weekly is not None:
                        evaluation = self._evaluate_route_without_packing(v_idx, list(stops))
                        drives_by_driver.setdefault(phys_d, []).append((route_idx, evaluation.driving_intervals))
        for day_key, route_indices in day_plate_to_routes.items():
            if len(route_indices) > 1:
                model.Add(sum(route_vars[r_i] for r_i in route_indices) <= 1)
        for driver_key, route_indices in day_driver_to_routes.items():
            if len(route_indices) > 1:
                model.Add(sum(route_vars[r_i] for r_i in route_indices) <= 1)
        for v_entries in by_phys_veh.values():
            if len(v_entries) <= 1:
                continue
            for a_i in range(len(v_entries)):
                ra, da, sa, ea = v_entries[a_i]
                for b_i in range(a_i + 1, len(v_entries)):
                    rb, db, sb, eb = v_entries[b_i]
                    if da != db and sa < eb and sb < ea:
                        model.Add(route_vars[ra] + route_vars[rb] <= 1)
        for d_entries in by_phys_drv.values():
            if len(d_entries) <= 1:
                continue
            for a_i in range(len(d_entries)):
                ra, da, sa, ea, _ = d_entries[a_i]
                for b_i in range(a_i + 1, len(d_entries)):
                    rb, db, sb, eb, _ = d_entries[b_i]
                    if da != db and sa < eb + rest_gap and sb < ea + rest_gap:
                        model.Add(route_vars[ra] + route_vars[rb] <= 1)
        if max_weekly is not None:
            for driver_id, entries in drives_by_driver.items():
                history = self._driver_driving_history.get(driver_id, [])
                prior = calendar_week_totals(history, self._week_origin)
                by_week: Dict[int, List[Tuple[int, int]]] = {}
                for idx, drives in entries:
                    for week, seconds in calendar_week_totals(drives, self._week_origin).items():
                        by_week.setdefault(week, []).append((idx, seconds))
                for week, coefficients in by_week.items():
                    remaining = max(0, max_weekly - prior.get(week, 0))
                    if sum(seconds for _, seconds in coefficients) > remaining:
                        model.Add(sum(seconds * route_vars[idx] for idx, seconds in coefficients if seconds) <= remaining)

        span_terms = []
        max_span = max(
            (self._route_span_day(v_idx, stops) for v_idx, stops, _, _ in unique_routes),
            default=1,
        )
        if max_span >= 2 and self._calendar_salary_for_span(1) > 0:
            span_ge: Dict[int, cp_model.IntVar] = {}
            for s in range(2, max_span + 1):
                span_ge[s] = model.NewBoolVar(f"sp_span_ge_{s}")
                if s > 2:
                    model.Add(span_ge[s - 1] >= span_ge[s])
            for r_i, (v_idx, stops, _, _) in enumerate(unique_routes):
                req_span = self._route_span_day(v_idx, stops)
                if req_span >= 2:
                    model.Add(span_ge[req_span] >= route_vars[r_i])
            for s in range(2, max_span + 1):
                delta = max(0, self._calendar_salary_for_span(s) - self._calendar_salary_for_span(s - 1))
                if delta > 0:
                    span_terms.append(delta * span_ge[s])

        model.Minimize(
            sum(c_r * route_vars[r_i] for r_i, (_, _, _, c_r) in enumerate(unique_routes))
            + sum(span_terms)
        )

        solver = cp_model.CpSolver()
        solver.parameters.max_time_in_seconds = time_limit_sec
        solver.parameters.num_workers = 1
        status = solver.Solve(model)

        if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
            assembled_routes: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
            for route_idx, (v_idx, stops, _, _) in enumerate(unique_routes):
                if solver.Value(route_vars[route_idx]) == 1:
                    assembled_routes[v_idx] = copy.deepcopy(stops)
            assigned_orders = set(self._assigned_order_ids(assembled_routes))
            unassigned = [order_id for order_id in all_order_ids if order_id not in assigned_orders]
            if not unassigned:
                total_cost = self._plan_cost(assembled_routes, unassigned)
                return (total_cost, assembled_routes, unassigned)
        return None

    def solve(self) -> OptimizationSolution:
        started_at = time.perf_counter()
        budget_ref = self._budget_ref
        hard_finish_deadline: Optional[float] = (
            started_at + float(self.time_limit_sec)
            if self.time_limit_sec is not None
            else None
        )
        deadline: Optional[float] = (
            hard_finish_deadline - self.post_audit_reserve_sec
            if hard_finish_deadline is not None
            else None
        )
        has_complete_warm_start = self.initial_solution is not None and not self.initial_solution.unassigned_orders
        refine_warm_start = has_complete_warm_start and (self.early_stop_patience > 0 or self.audit_on_improvement)
        verified_rolling_start = bool(
            self.is_rolling and self.has_verified_plan and len(self.orders) >= 50
            and self.initial_solution is not None and self.initial_solution.routes
        )
        # Khởi tạo nghiệm xuất phát bằng Greedy Insertion nhanh cho lô < 50 đơn.
        # Khi đã có initial_solution đủ/gần đủ đơn ở lô >= 50 đơn (từ Savings) hoặc
        # budget ngắn, dùng trực tiếp để tránh mất ngân sách chạy lại solve_greedy.
        use_initial_directly = bool(
            self.initial_solution is not None
            and (
                verified_rolling_start
                or (
                    not self.initial_solution.unassigned_orders
                    and ((self.time_limit_sec is not None and self.time_limit_sec < 8.0) or refine_warm_start or self.max_iterations == 0)
                )
                or (
                    len(self.orders) >= 50
                    and (
                        not self.initial_solution.unassigned_orders
                        or len(self.initial_solution.routes) >= 2
                    )
                    and len(self.initial_solution.unassigned_orders)
                    <= max(15, len(self.orders) // (4 if len(self.orders) >= 120 else 10))
                )
            )
        )
        if self.has_verified_plan and self.initial_solution is not None:
            demo_stacking = getattr(self.policy, "demo_stacking", None)
            enforce_wb, max_lat_wb, max_lon_wb = resolve_weight_balance_thresholds(
                demo_stacking, self.policy
            )
            wb_rate = int(getattr(self.policy, "weight_balance_penalty_vnd_per_percent", 0) or 0)
            if not enforce_wb and wb_rate == 0:
                stacking_key = (
                    None
                    if demo_stacking is None
                    else (
                        demo_stacking.max_tiers,
                        demo_stacking.lift_clearance_cm,
                        demo_stacking.owner_mode,
                        getattr(demo_stacking, "max_top_load_percent", 30),
                    )
                )
                for r in self.initial_solution.routes:
                    if not r.stops:
                        continue
                    rv = r.vehicle
                    stops_sig = tuple(
                        (
                            st.stop_type,
                            st.order_id or "",
                            tuple(st.items_loaded),
                            tuple(st.items_unloaded),
                        )
                        for st in r.stops
                    )
                    for als in (True, False):
                        pk = (
                            float(rv.length_cm),
                            float(rv.width_cm),
                            float(rv.height_cm),
                            float(rv.payload_limit_kg),
                            rv.door_position,
                            getattr(rv, "door_width_cm", None),
                            stacking_key,
                            enforce_wb,
                            max_lat_wb,
                            max_lon_wb,
                            wb_rate,
                            als,
                            stops_sig,
                        )
                        self._packing_cache[pk] = (True, "", 0)
        if use_initial_directly:
            sol_pure_greedy = self.initial_solution
        else:
            greedy_cap = started_at + max(0.25, budget_ref * 0.30)
            greedy_seed_deadline = min(deadline, greedy_cap) if deadline is not None else greedy_cap
            sol_pure_greedy = solve_greedy(
                self.vehicles,
                self.drivers,
                self.orders,
                self.policy,
                self.distance_matrix,
                self.duration_matrix,
                self.node_id_to_index,
                deadline=greedy_seed_deadline,
            )
        veh_id_to_idx = {v.id: idx for idx, v in enumerate(self.vehicles)}
        greedy_routes: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
        for r in sol_pure_greedy.routes:
            v_idx = veh_id_to_idx.get(r.vehicle.id, 0)
            greedy_routes[v_idx] = clone_stops(r.stops)
        greedy_assigned = set(self._assigned_order_ids(greedy_routes))
        greedy_unassigned = [order.id for order in self.orders if order.id not in greedy_assigned]

        # So sánh giữa initial_solution (nếu có từ ngoài) và pure greedy để chọn nghiệm tốt hơn
        sol_gr = sol_pure_greedy
        if self.initial_solution is not None:
            init_routes_temp: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
            for r in self.initial_solution.routes:
                v_idx = veh_id_to_idx.get(r.vehicle.id, 0)
                init_routes_temp[v_idx] = clone_stops(r.stops)
            init_assigned = set(self._assigned_order_ids(init_routes_temp))
            init_unassigned = [order.id for order in self.orders if order.id not in init_assigned]
            if self._candidate_key(init_routes_temp, init_unassigned) < self._candidate_key(greedy_routes, greedy_unassigned):
                sol_gr = self.initial_solution

        routes: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
        for r in sol_gr.routes:
            v_idx = veh_id_to_idx.get(r.vehicle.id, 0)
            routes[v_idx] = clone_stops(r.stops)

        assigned = set(self._assigned_order_ids(routes))
        unassigned = [order.id for order in self.orders if order.id not in assigned]
        current_routes = self._clone_routes(routes)
        current_unassigned = list(unassigned)
        depot_profiles = {
            (
                round(vehicle.depot.latitude, 6),
                round(vehicle.depot.longitude, 6),
                bool(getattr(vehicle, "return_to_depot", True)),
                round(vehicle.end_depot.latitude, 6) if vehicle.end_depot is not None else None,
                round(vehicle.end_depot.longitude, 6) if vehicle.end_depot is not None else None,
            )
            for vehicle in self.vehicles
        }
        vehicle_profiles = {
            (
                vehicle.length_cm,
                vehicle.width_cm,
                vehicle.height_cm,
                vehicle.payload_limit_kg,
                vehicle.fixed_operating_cost_vnd,
                getattr(vehicle, "temperature_mode", "DRY"),
                bool(getattr(vehicle, "allows_hazmat", False)),
                bool(getattr(vehicle, "has_tail_lift", False)),
                float(getattr(vehicle, "toll_factor", 1.0)),
            )
            for vehicle in self.vehicles
        }
        has_multi_depot = len(depot_profiles) > 1
        init_budget_pct = 0.32 if has_multi_depot else 0.25
        init_slice = started_at + min(budget_ref * init_budget_pct, max(0.05, budget_ref - 0.2))
        init_deadline = min(deadline, init_slice) if deadline is not None else init_slice
        refine_reserve_sec = (
            min(max(0.8, budget_ref * 0.16), 20.0)
            if budget_ref >= 5.0
            else budget_ref * 0.16
        )
        alns_floor_reserve = (
            max(refine_reserve_sec + 0.6, budget_ref * 0.42)
            if budget_ref >= 2.0
            else min(budget_ref * 0.55, refine_reserve_sec + budget_ref * 0.30)
        )
        elim_cap = started_at + budget_ref * 0.45
        elim_deadline = max(
            started_at,
            min(deadline - alns_floor_reserve, elim_cap) if deadline is not None else elim_cap,
        )
        current_routes = self._polish_seed(
            current_routes, current_unassigned,
            min(init_deadline, time.perf_counter() + min(0.3, budget_ref * 0.08)),
        )
        current_cost = self._plan_cost(current_routes, current_unassigned)
        initial_active_route_count = sum(bool(route) for route in current_routes)

        elite_candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]] = []
        elite_candidates.append((current_cost, self._clone_routes(current_routes), list(current_unassigned)))
        if not greedy_unassigned and greedy_routes != current_routes:
            greedy_cost = self._plan_cost(greedy_routes, greedy_unassigned)
            elite_candidates.append((greedy_cost, self._clone_routes(greedy_routes), list(greedy_unassigned)))
        phase_deadline: float = (
            deadline
            if deadline is not None
            else (started_at + budget_ref)
        )
        if not self.small_neighborhood and self.has_verified_plan and not current_unassigned and len(self.orders) >= 20 and self.max_iterations > 0:
            now = time.perf_counter()
            retry_budget = min(2.5, max(0.0, (phase_deadline - now) * 0.25))
            if retry_budget >= 0.25:
                # Try once before consolidation can consume the ALNS share.
                # The caller keeps an independently verified plan during this search.
                count = min(18, round(len(self.orders) * 0.30))
                destroy = self.rng.choice(["cluster", "string", "worst"])
                trial_routes, removed = self.destroy_operators[destroy](current_routes, count)
                trial_routes, trial_missing = self._repair(
                    trial_routes, removed, "regret2", min(phase_deadline, now + retry_budget),
                )
                if not trial_missing and time.perf_counter() < phase_deadline:
                    trial_cost = self._plan_cost(trial_routes, trial_missing)
                    elite_candidates.append((trial_cost, copy.deepcopy(trial_routes), []))
                    if self._candidate_key(trial_routes, []) < self._candidate_key(current_routes, []):
                        current_routes, current_cost = trial_routes, trial_cost
        used_diversified_start = False
        should_skip_heavy_starts = bool(
            self.initial_solution is not None
            and (budget_ref <= 4.0 or refine_warm_start or self.max_iterations == 0)
            and not current_unassigned
        )
        if (
            not should_skip_heavy_starts
            and not current_unassigned
            and len(depot_profiles) == 1
            and len(vehicle_profiles) == 1
            and initial_active_route_count >= 2
            and budget_ref >= 2.0
            and time.perf_counter() < init_deadline
        ):
            wave_cap = 3.0 if len(self.orders) >= 14 else 1.5
            wave_frac = 0.70 if len(self.orders) >= 14 else 0.35
            wave_deadline = min(
                init_deadline,
                time.perf_counter() + min(wave_cap, max(0.0, init_deadline - time.perf_counter()) * wave_frac),
            )
            wave_start = self._build_time_wave_start(wave_deadline)
            for w_cand in getattr(self, "_last_wave_candidates", []):
                elite_candidates.append(
                    (
                        w_cand[0],
                        copy.deepcopy(w_cand[1]),
                        list(w_cand[2]),
                    )
                )
            if wave_start is not None:
                wave_cost, wave_routes, wave_unassigned = wave_start
                elite_candidates.append(
                    (
                        wave_cost,
                        copy.deepcopy(wave_routes),
                        list(wave_unassigned),
                    )
                )
                if self._candidate_key(wave_routes, wave_unassigned) < self._candidate_key(current_routes, current_unassigned):
                    current_cost = wave_cost
                    current_routes = copy.deepcopy(wave_routes)
                    current_unassigned = list(wave_unassigned)
                    used_diversified_start = True

        if (
            not should_skip_heavy_starts
            and not current_unassigned
            and len(depot_profiles) == 1
            and len(vehicle_profiles) > 1
            and (
                initial_active_route_count < 8
                or (len(self.vehicles) <= 16 and len(vehicle_profiles) <= 3)
            )
            and budget_ref >= 2.0
            and time.perf_counter() < init_deadline
        ):
            warm_deadline = min(
                init_deadline,
                time.perf_counter() + max(0.0, init_deadline - time.perf_counter()),
            )
            warm_routes, warm_unassigned = self._sequential_construction(
                [order.id for order in self.orders],
                warm_deadline,
            )
            if not warm_unassigned:
                warm_cost = self._plan_cost(warm_routes, warm_unassigned)
                elite_candidates.append(
                    (warm_cost, copy.deepcopy(warm_routes), [])
                )
                for _ in range(3):
                    if time.perf_counter() >= warm_deadline:
                        break
                    relocated_warm = self._best_relocation(
                        warm_routes,
                        warm_unassigned,
                        warm_deadline,
                        sample_limit=len(self.orders),
                    )
                    if relocated_warm is None or relocated_warm[0] >= warm_cost:
                        break
                    warm_cost, warm_routes, warm_unassigned = relocated_warm
                    elite_candidates.append(
                        (warm_cost, copy.deepcopy(warm_routes), [])
                    )
                if self._candidate_key(warm_routes, warm_unassigned) < self._candidate_key(current_routes, current_unassigned):
                    if (
                        sum(bool(r) for r in warm_routes) <= 2
                        and initial_active_route_count >= 4
                    ):
                        self._eliminate_routes(
                            routes,
                            min(
                                phase_deadline,
                                time.perf_counter()
                                + min(1.8, budget_ref * 0.30),
                            ),
                        )
                        for path_routes in self._last_elimination_path[1:]:
                            path_cost = self._plan_cost(path_routes, [])
                            elite_candidates.append(
                                (path_cost, copy.deepcopy(path_routes), [])
                            )
                    current_routes = copy.deepcopy(warm_routes)
                    current_unassigned = []
                    current_cost = warm_cost

        active_route_count = sum(bool(route) for route in current_routes)
        has_multi_day = any(v.service_day_index > 0 for v in self.vehicles)
        if (
            not should_skip_heavy_starts
            and not current_unassigned
            and len(self.orders) >= 10
            and len(depot_profiles) > 1
            and active_route_count >= 2
            and budget_ref >= 2.0
            and time.perf_counter() < init_deadline
        ):
            md_cap = 4.5 if has_multi_day else 3.5
            md_frac = 0.85 if has_multi_day else 0.75
            multi_depot_deadline = min(
                init_deadline,
                time.perf_counter()
                + min(
                    md_cap,
                    max(0.0, init_deadline - time.perf_counter()) * md_frac,
                ),
            )
            multi_depot = self._build_multi_depot_start(
                multi_depot_deadline
            )
            for md_cand in getattr(self, "_last_multi_depot_candidates", []):
                elite_candidates.append(
                    (
                        md_cand[0],
                        copy.deepcopy(md_cand[1]),
                        list(md_cand[2]),
                    )
                )
            if multi_depot is not None:
                multi_cost, multi_routes, multi_unassigned = multi_depot
                elite_candidates.append(
                    (
                        multi_cost,
                        copy.deepcopy(multi_routes),
                        list(multi_unassigned),
                    )
                )
                if self._candidate_key(multi_routes, multi_unassigned) < self._candidate_key(current_routes, current_unassigned):
                    current_cost = multi_cost
                    current_routes = copy.deepcopy(multi_routes)
                    current_unassigned = list(multi_unassigned)
                    used_diversified_start = True
                if sum(bool(r) for r in multi_routes) >= 3 and time.perf_counter() < init_deadline:
                    elim_md = self._eliminate_routes(multi_routes, init_deadline)
                    cost_md = self._plan_cost(elim_md, multi_unassigned)
                    if self._candidate_key(elim_md, multi_unassigned) < self._candidate_key(current_routes, current_unassigned):
                        current_cost = cost_md
                        current_routes = copy.deepcopy(elim_md)
                        current_unassigned = list(multi_unassigned)
                        elite_candidates.append((current_cost, copy.deepcopy(current_routes), list(current_unassigned)))

        active_route_count = sum(bool(route) for route in current_routes)
        if (
            not should_skip_heavy_starts
            and not current_unassigned
            and len(self.orders) >= 10
            and len(depot_profiles) == 1
            and active_route_count >= 2
            and budget_ref >= 2.0
            and time.perf_counter() < init_deadline
        ):
            if (
                len(depot_profiles) == 1
                and len(vehicle_profiles) == 1
                and budget_ref >= 20.0
            ):
                diversified_cap = 8.0
                diversified_frac = 0.60
            elif (
                len(depot_profiles) == 1
                and len(vehicle_profiles) == 1
                and active_route_count >= 5
            ):
                diversified_cap = 1.2
                diversified_frac = 0.35
            elif len(self.orders) >= 25:
                diversified_cap = 1.5
                diversified_frac = 0.30
            else:
                diversified_cap = 3.5
                diversified_frac = 0.60
            diversified_deadline = min(
                init_deadline,
                time.perf_counter()
                + min(diversified_cap, max(0.0, init_deadline - time.perf_counter()) * diversified_frac),
            )
            diversified = self._build_diversified_start(diversified_deadline)
            for div_cand in self._last_diversified_candidates:
                elite_candidates.append(
                    (
                        div_cand[0],
                        copy.deepcopy(div_cand[1]),
                        list(div_cand[2]),
                    )
                )
            if diversified is not None:
                diversified_cost, diversified_routes, diversified_unassigned = diversified
                elite_candidates.append(
                    (
                        diversified_cost,
                        copy.deepcopy(diversified_routes),
                        list(diversified_unassigned),
                    )
                )
                if self._candidate_key(diversified_routes, diversified_unassigned) < self._candidate_key(current_routes, current_unassigned):
                    current_cost = diversified_cost
                    current_routes = copy.deepcopy(diversified_routes)
                    current_unassigned = list(diversified_unassigned)
                    used_diversified_start = True

        # Với nghiệm chưa đủ đơn, ưu tiên dựng lại khả thi. Với nghiệm đầy đủ
        # nhưng còn nhiều tuyến, dành một phần budget cho gom tuyến có định hướng.
        # An audited rolling plan can legitimately defer orders. Rebuilding it here
        # would consume the shared convergence window before the first ALNS move.
        if current_unassigned and not verified_rolling_start:
            struct_deadline = min(
                phase_deadline,
                started_at + min(max(0.6, budget_ref * 0.10), budget_ref * 0.18),
            )
            struct_candidates = self._construct_structured_solutions(struct_deadline)
            if struct_candidates:
                best_struct_cost, best_struct_routes, best_struct_unassigned = struct_candidates[0]
                if self._candidate_key(best_struct_routes, best_struct_unassigned) < self._candidate_key(current_routes, current_unassigned):
                    current_routes = copy.deepcopy(best_struct_routes)
                    current_unassigned = list(best_struct_unassigned)
                    current_cost = best_struct_cost
                    elite_candidates.append(
                        (current_cost, copy.deepcopy(current_routes), list(current_unassigned))
                    )

            elim_deadline = min(
                phase_deadline,
                started_at + min(max(1.2, budget_ref * 0.25), 24.0),
            )
            elim_routes = self._eliminate_routes(current_routes, elim_deadline)
            elim_cost = self._plan_cost(elim_routes, current_unassigned)
            if self._candidate_key(elim_routes, current_unassigned) < self._candidate_key(current_routes, current_unassigned):
                current_routes = copy.deepcopy(elim_routes)
                current_cost = elim_cost
                elite_candidates.append(
                    (current_cost, copy.deepcopy(current_routes), list(current_unassigned))
                )
        elim_deadline = min(
            phase_deadline,
            started_at + min(max(1.2, budget_ref * 0.25), 24.0),
        )
        cur_span_init = max(
            (self._route_span_day(idx, r) for idx, r in enumerate(current_routes) if r),
            default=1,
        )
        avoid_route_crush = (
            self._has_multi_day
            and len(self.orders) >= 80
            and cur_span_init >= 4
            and any(not r for r in current_routes)
        )
        should_consolidate = (
            not (refine_warm_start and not current_unassigned and len(self.orders) >= 80)
            and (
                not refine_warm_start
                or any(len(route) == 2 for route in current_routes if route)
                or (not self.small_neighborhood and self.max_iterations > 0 and not avoid_route_crush)
            )
        )
        elif_cond = should_consolidate and sum(bool(route) for route in current_routes) >= 2
        if not current_unassigned and elif_cond:
            consolidation_remaining = max(
                0.0,
                phase_deadline - time.perf_counter(),
            )
            if (
                len(depot_profiles) == 1
                and len(vehicle_profiles) > 1
                and budget_ref >= 20.0
            ):
                consolidation_cap = min(22.0, max(8.0, budget_ref * 0.25))
                consolidation_fraction = 0.45
            elif (
                len(depot_profiles) == 1
                and len(vehicle_profiles) == 1
                and (
                    sum(bool(route) for route in current_routes) >= 5
                    or (initial_active_route_count >= 8 and budget_ref >= 10.0)
                )
            ):
                consolidation_cap = min(18.0, max(6.0, budget_ref * 0.25))
                consolidation_fraction = 0.85
            elif (len(depot_profiles) > 1 or len(self.orders) >= 25) and budget_ref >= 2.0:
                consolidation_cap = min(16.0, max(5.0, budget_ref * 0.25))
                consolidation_fraction = 0.85
            else:
                consolidation_cap = 4.0
                consolidation_fraction = 0.45
            consolidation_deadline = min(
                elim_deadline,
                time.perf_counter()
                + min(
                    consolidation_cap * consolidation_fraction,
                    max(0.0, elim_deadline - time.perf_counter()),
                ),
            )
            # Gom tuyến cho các ứng viên Đa kho nếu có (đặc biệt hiệu quả cho hub-spoke)
            last_md = getattr(self, "_last_multi_depot_candidates", [])
            if last_md and time.perf_counter() < consolidation_deadline and not self._should_abort_search():
                best_md_cand = min(
                    [c for c in last_md if not c[2] and sum(bool(r) for r in c[1]) >= 3],
                    key=lambda c: self._candidate_key(c[1], c[2]),
                    default=None,
                )
                if best_md_cand is not None:
                    md_elim = self._eliminate_routes(
                        best_md_cand[1],
                        consolidation_deadline,
                    )
                    for path_routes in self._last_elimination_path[1:]:
                        path_cost = self._plan_cost(path_routes, [])
                        elite_candidates.append((path_cost, copy.deepcopy(path_routes), []))
                    md_elim_cost = self._plan_cost(md_elim, [])
                    if self._candidate_key(md_elim, []) < self._candidate_key(current_routes, current_unassigned):
                        current_routes = copy.deepcopy(md_elim)
                        current_unassigned = []
                        current_cost = md_elim_cost
                        elite_candidates.append((current_cost, copy.deepcopy(current_routes), []))

            if (
                not greedy_unassigned
                and greedy_routes != current_routes
                and not avoid_route_crush
                and not self._should_abort_search()
                and (
                    (len(depot_profiles) > 1 and not has_multi_day)
                    or len(self.orders) >= 25
                )
            ):
                greedy_consolidated = self._eliminate_routes(
                    greedy_routes,
                    consolidation_deadline,
                )
                for path_routes in self._last_elimination_path[1:]:
                    path_cost = self._plan_cost(path_routes, [])
                    elite_candidates.append(
                        (
                            path_cost,
                            copy.deepcopy(path_routes),
                            [],
                        )
                    )
                greedy_cons_cost = self._plan_cost(greedy_consolidated, [])
                if self._candidate_key(greedy_consolidated, []) < self._candidate_key(current_routes, current_unassigned):
                    current_routes = copy.deepcopy(greedy_consolidated)
                    current_unassigned = []
                    current_cost = greedy_cons_cost
                    elite_candidates.append(
                        (current_cost, copy.deepcopy(current_routes), [])
                    )
            if not self._should_abort_search() and not avoid_route_crush:
                consolidated_routes = self._eliminate_routes(
                    current_routes,
                    consolidation_deadline,
                )
                for path_routes in self._last_elimination_path[1:]:
                    path_cost = self._plan_cost(path_routes, current_unassigned)
                    elite_candidates.append(
                        (
                            path_cost,
                            copy.deepcopy(path_routes),
                            list(current_unassigned),
                        )
                    )
                consolidated_cost = self._plan_cost(
                    consolidated_routes,
                    current_unassigned,
                )
                if self._candidate_key(consolidated_routes, current_unassigned) < self._candidate_key(current_routes, current_unassigned):
                    current_routes = self._clone_routes(consolidated_routes)
                    current_cost = consolidated_cost
                    elite_candidates.append(
                        (current_cost, self._clone_routes(current_routes), list(current_unassigned))
                    )
            if (
                not self.small_neighborhood
                and self.max_iterations > 0
                and not self._should_abort_search()
                and time.perf_counter() + 0.2 < phase_deadline
            ):
                veh_reassigned = self._best_vehicle_reassignment(
                    current_routes,
                    current_unassigned,
                    min(phase_deadline, time.perf_counter() + min(3.0, max(0.2, budget_ref * 0.06))),
                )
                if (
                    veh_reassigned is not None
                    and self._candidate_key(veh_reassigned[1], veh_reassigned[2])
                    < self._candidate_key(current_routes, current_unassigned)
                ):
                    current_cost, current_routes, current_unassigned = veh_reassigned
                    elite_candidates.append(
                        (current_cost, copy.deepcopy(current_routes), list(current_unassigned))
                    )
                if self._region_ctx.has_multi_region and time.perf_counter() + 0.2 < phase_deadline:
                    reg_reloc = self._best_region_cluster_relocation(
                        current_routes,
                        current_unassigned,
                        min(phase_deadline, time.perf_counter() + min(4.0, max(0.25, budget_ref * 0.08))),
                    )
                    if (
                        reg_reloc is not None
                        and self._candidate_key(reg_reloc[1], reg_reloc[2])
                        < self._candidate_key(current_routes, current_unassigned)
                    ):
                        current_cost, current_routes, current_unassigned = reg_reloc
                        elite_candidates.append(
                            (current_cost, copy.deepcopy(current_routes), list(current_unassigned))
                        )

        # Intensification sớm: relocation có chi phí thấp hơn ruin/recreate đầy đủ
        # và đặc biệt hiệu quả với các case nhỏ hoặc đang dùng thừa xe. Giới hạn
        # phần ngân sách này để vòng ALNS chính vẫn luôn có thời gian chạy.
        intensify_fraction = 0.20 if len(self.orders) <= 8 else 0.0
        intensify_deadline = min(
            phase_deadline,
            started_at + min(4.0, budget_ref * intensify_fraction),
        )
        while (
            not current_unassigned
            and time.perf_counter() < intensify_deadline
            and not self._should_abort_search()
        ):
            relocated = self._best_relocation(
                current_routes,
                current_unassigned,
                intensify_deadline,
                sample_limit=min(8, len(self.orders)),
            )
            if relocated is None:
                break
            current_cost, current_routes, current_unassigned = relocated
            elite_candidates.append(
                (current_cost, self._clone_routes(current_routes), list(current_unassigned))
            )

        # Preserve route-count preference in global ALNS while still generating
        # spatially safer +1 route split alternatives into elite_candidates.
        if sum(bool(route) for route in current_routes) <= 3:
            remaining_search_time = max(0.0, phase_deadline - time.perf_counter())
            economic_deadline = min(
                phase_deadline,
                time.perf_counter() + min(2.0, remaining_search_time * 0.35),
            )
            while not current_unassigned and time.perf_counter() < economic_deadline and not self._should_abort_search():
                relocated = self._best_relocation(
                    current_routes,
                    current_unassigned,
                    economic_deadline,
                    sample_limit=min(16, len(self.orders)),
                )
                if relocated is None:
                    break
                if self._candidate_key(relocated[1], relocated[2]) >= self._candidate_key(current_routes, current_unassigned):
                    break
                current_cost, current_routes, current_unassigned = relocated
                elite_candidates.append(
                    (current_cost, copy.deepcopy(current_routes), list(current_unassigned))
                )

            if budget_ref >= 8.0 or len(depot_profiles) > 1:
                split_remaining = max(0.0, phase_deadline - time.perf_counter())
                split_deadline = min(
                    phase_deadline,
                    time.perf_counter() + min(1.5, split_remaining * 0.30),
                )
                split_candidate = self._best_route_split(
                    current_routes,
                    current_unassigned,
                    split_deadline,
                )
                if split_candidate is not None:
                    for candidate_cost, candidate_routes, candidate_unassigned in (
                        self._last_split_candidates[:8]
                    ):
                        elite_candidates.append(
                            (
                                candidate_cost,
                                copy.deepcopy(candidate_routes),
                                list(candidate_unassigned),
                            )
                        )
                    split_cost, split_routes, split_unassigned = split_candidate
                    if self._candidate_key(split_routes, split_unassigned) < self._candidate_key(current_routes, current_unassigned):
                        current_cost = split_cost
                        current_routes = self._clone_routes(split_routes)
                        current_unassigned = list(split_unassigned)

        if (
            current_unassigned
            and not self._skip_consolidation
            and (self.max_iterations > 0 or self.has_verified_plan)
            and (verified_rolling_start or self.initial_solution is not None)
            and self._complete_pending_orders(
                current_routes, current_unassigned, deadline if deadline is not None else math.inf,
            )
        ):
            current_cost = self._plan_cost(current_routes, current_unassigned)
        fallback_compact_routes = self._clone_routes(current_routes)
        fallback_compact_unassigned = list(current_unassigned)
        best_routes = self._clone_routes(current_routes)
        best_unassigned = list(current_unassigned)
        best_cost = current_cost
        best_nonempty = sum(1 for r in best_routes if r)
        base_init_temp = max(1.0, current_cost * 0.025)
        initial_temp = base_init_temp
        reheat_temp = 0.0
        positive_deltas: List[int] = []
        best_by_route_count: Dict[int, Tuple[int, List[List[ScheduledStop]], int]] = {}
        if not best_unassigned:
            best_by_route_count[best_nonempty] = (
                self._economic_plan_cost(best_routes, best_unassigned),
                self._clone_routes(best_routes),
                best_cost,
            )

        iteration = 0
        last_improved_iteration = 0
        last_intensify_iteration = 0
        stagnant_iters = 0
        attempted_reloc_sigs: Set[Tuple] = set()
        attempted_elim_sigs: Set[Tuple] = set()
        attempted_veh_sigs: Set[Tuple] = set()
        attempted_region_sigs: Set[Tuple] = set()
        attempted_tail_split_sigs: Set[Tuple] = set()
        attempted_ls_sigs: Set[Tuple] = set()
        attempted_sp_sigs: Set[Tuple] = set()
        last_sp_at = time.perf_counter()
        alns_deadline: Optional[float] = (
            max(time.perf_counter(), deadline - refine_reserve_sec)
            if deadline is not None
            else None
        )
        alns_started_at = time.perf_counter()
        alns_duration: Optional[float] = (
            max(0.05, alns_deadline - alns_started_at)
            if alns_deadline is not None
            else None
        )

        def _op_deadline(horizon_sec: float = 8.0) -> float:
            target = time.perf_counter() + max(0.05, horizon_sec)
            if alns_deadline is not None:
                return min(alns_deadline, target)
            return target

        audited_incumbent = None
        audited_key = None
        unchanged = 0
        audited_signatures = set()
        last_live_audit_at = 0.0
        live_audit_interval_sec = 5.0 if len(self.orders) >= 120 else (3.0 if len(self.orders) >= 40 else 0.8)
        deferred_live_best: Optional[Tuple[List[List[ScheduledStop]], List[str]]] = None
        auto_convergence = (
            None
            if (self.is_rolling or self.early_stop_patience or self.stop_event is not None or self.time_limit_sec is None)
            else resolve_auto_convergence_thresholds(
                order_count=len(self.orders),
                item_count=sum(len(order.items) for order in self.orders),
                time_limit_seconds=float(self.time_limit_sec),
            )
        )
        last_best_improved_at = alns_started_at
        reheat_cycles_without_improvement = 0
        unbounded_infeasible_cycles = 0
        valid_auto_sigs: Set[Tuple] = set()
        invalid_auto_sigs: Set[Tuple] = set()

        def should_stop_on_convergence() -> bool:
            nonlocal reheat_cycles_without_improvement
            if auto_convergence is None or best_unassigned:
                return False
            small_batch_stagnated = (
                len(self.orders) <= 15
                and stagnant_iters >= max(4, auto_convergence.min_stagnation_cycles * 4)
            )
            if (
                reheat_cycles_without_improvement < auto_convergence.min_stagnation_cycles
                and not small_batch_stagnated
            ):
                return False
            now = time.perf_counter()
            if (
                now - alns_started_at < auto_convergence.min_explore_seconds
                or now - last_best_improved_at < auto_convergence.idle_seconds
            ):
                return False
            signature = tuple(self._route_key(route) for route in best_routes)
            if signature in valid_auto_sigs:
                return True
            if signature in invalid_auto_sigs:
                return False
            remaining = (alns_deadline - now) if alns_deadline is not None else 4.0
            if remaining <= 0.15:
                return False
            solution = self._build_solution(
                best_routes, [], "Hybrid ALNS (tự dừng khi hội tụ)"
            )
            audit = audit_solution(
                solution,
                self.vehicles,
                self.drivers,
                self.orders,
                self.policy,
                self.distance_matrix,
                self.duration_matrix,
                self.node_id_to_index,
                spatial_time_limit_sec=min(self.final_spatial_time_limit_sec, remaining),
            )
            if not audit.is_valid or audit.served_order_count != len(self.orders):
                invalid_auto_sigs.add(signature)
                reheat_cycles_without_improvement = 0
                return False
            valid_auto_sigs.add(signature)
            audited_signatures.add(signature)
            elite_candidates.append((best_cost, self._clone_routes(best_routes), []))
            return True

        def observe_candidate(
            candidate_routes: List[List[ScheduledStop]],
            candidate_unassigned: List[str],
            *,
            force_live_audit: bool = False,
        ) -> bool:
            nonlocal audited_incumbent, audited_key, unchanged, last_live_audit_at
            nonlocal deferred_live_best
            run_patience = bool(self.early_stop_patience)
            run_live = bool(self.audit_on_improvement and not run_patience)
            if not run_patience and not run_live:
                return False
            now_obs = time.perf_counter()
            if alns_deadline is not None and now_obs >= alns_deadline:
                return False
            if self._is_stopped():
                return False
            if run_live and not force_live_audit and deferred_live_best is not None:
                if (now_obs - last_live_audit_at) < live_audit_interval_sec:
                    return False
                candidate_routes, candidate_unassigned = deferred_live_best
                deferred_live_best = None
            if candidate_unassigned:
                if not (run_live and self.is_rolling):
                    return False
                if (
                    not self.has_verified_plan
                    and iteration < 3
                    and (now_obs - alns_started_at) < 10.0
                    and self.max_iterations > 0
                ):
                    if deferred_live_best is None:
                        deferred_live_best = candidate_routes, candidate_unassigned
                    return False
                cand_un_set = set(candidate_unassigned)
                if len(cand_un_set) >= len(self.orders):
                    return False
                if self._required_source_ids and any(
                    (
                        (self.order_by_id[uid].source_order_id or uid)
                        if uid in self.order_by_id
                        else uid
                    )
                    in self._required_source_ids
                    for uid in cand_un_set
                ):
                    return False
            signature = tuple(self._route_key(route) for route in candidate_routes)
            if run_live and signature in audited_signatures:
                return False
            if (
                run_live
                and audited_incumbent is not None
                and (now_obs - last_live_audit_at) < live_audit_interval_sec
            ):
                if not force_live_audit:
                    return False
                if len(self.orders) >= 40:
                    cand_un_cnt = len(set(candidate_unassigned))
                    aud_un_cnt = len(getattr(audited_incumbent, "unassigned_orders", ()))
                    aud_econ = getattr(audited_incumbent, "real_economic_cost_vnd", None) or 0
                    cand_econ = self._economic_plan_cost(candidate_routes, candidate_unassigned)
                    gain_ratio = 0.992 if len(self.orders) >= 120 else 0.9975
                    big_gain = (
                        cand_un_cnt < aud_un_cnt
                        or (aud_econ > 0 and cand_econ <= aud_econ * gain_ratio)
                    )
                    if not big_gain:
                        # Audit this incumbent when the window opens, even if subsequent
                        # iterations only find weaker alternatives.
                        deferred_live_best = candidate_routes, candidate_unassigned
                        return False
            if run_live and force_live_audit:
                deferred_live_best = None
            if signature not in audited_signatures:
                solution = self._build_solution(candidate_routes, candidate_unassigned, "Hybrid ALNS (audit trong lúc tìm kiếm)")
                remaining = (alns_deadline - time.perf_counter()) if alns_deadline is not None else 4.0
                if (not self.is_rolling and solution.unassigned_orders) or remaining <= 0:
                    return False
                live_obs_cap = max(8.0, len(candidate_routes) * 1.3)
                spatial_cap_obs = min(self.final_spatial_time_limit_sec, live_obs_cap if run_live else remaining, remaining)
                repair_cap_obs = min(self.final_repair_time_limit_sec, live_obs_cap if run_live else remaining, remaining)
                if run_live:
                    repair_and_audit_solution(
                        solution, self.vehicles, self.drivers, self.orders, self.policy,
                        self.distance_matrix, self.duration_matrix, self.node_id_to_index,
                        spatial_time_limit_sec=spatial_cap_obs,
                        repair_time_limit_sec=repair_cap_obs,
                    )
                    audit_ok = bool(
                        solution.solution_audited
                        and solution.is_contract_valid
                        and solution.is_temporally_valid
                        and solution.is_spatial_valid
                        and (solution.fulfillment_rate >= 99.9 or (self.is_rolling and solution.routes))
                    )
                else:
                    audit = audit_solution(
                        solution, self.vehicles, self.drivers, self.orders, self.policy,
                        self.distance_matrix, self.duration_matrix, self.node_id_to_index,
                        spatial_time_limit_sec=spatial_cap_obs,
                    )
                    audit_ok = bool(audit.is_valid and audit.served_order_count == len(self.orders))
                last_live_audit_at = time.perf_counter()
                if not audit_ok:
                    return False
                audited_signatures.add(signature)
                key = solution_key(solution, self.orders, objective_first=self._objective_first)
                if audited_key is None or key < audited_key:
                    audited_incumbent = solution
                    audited_key = key
                    unchanged = 0
                    if self.verified_solution_callback is not None:
                        try:
                            self.verified_solution_callback(solution)
                        except Exception:
                            pass
                    return False
                if run_live and self.verified_solution_callback is not None:
                    try:
                        self.verified_solution_callback(solution)
                    except Exception:
                        pass
            if not run_patience:
                return False
            unchanged += 1
            self.stopped_for_patience = unchanged >= self.early_stop_patience
            return self.stopped_for_patience

        def _accept_intensify_candidate(
            cand_cost: int, cand_routes: List[List[ScheduledStop]], cand_unassigned: List[str],
        ) -> bool:
            nonlocal best_cost, best_routes, best_unassigned, current_cost, current_routes
            nonlocal current_unassigned, best_nonempty, last_improved_iteration, stagnant_iters
            nonlocal last_best_improved_at, reheat_cycles_without_improvement, unbounded_infeasible_cycles
            best_cost, best_routes, best_unassigned = cand_cost, cand_routes, cand_unassigned
            current_cost, current_routes, current_unassigned = (
                best_cost,
                self._clone_routes(best_routes),
                list(best_unassigned),
            )
            best_nonempty = sum(1 for r in best_routes if r)
            if len(best_unassigned) == 0:
                elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                econ = self._economic_plan_cost(best_routes, best_unassigned)
                prev_rc = best_by_route_count.get(best_nonempty)
                if prev_rc is None or econ < prev_rc[0]:
                    best_by_route_count[best_nonempty] = (econ, self._clone_routes(best_routes), best_cost)
            last_improved_iteration = iteration
            stagnant_iters = 0
            last_best_improved_at = time.perf_counter()
            reheat_cycles_without_improvement = 0
            unbounded_infeasible_cycles = 0
            return observe_candidate(best_routes, best_unassigned, force_live_audit=True)

        if not best_unassigned or self.max_iterations == 0:
            observe_candidate(best_routes, best_unassigned, force_live_audit=True)

        while not self._is_stopped() and iteration < self.max_iterations and (
            alns_deadline is None
            or time.perf_counter() < alns_deadline
            or (
                iteration == 0
                and hard_finish_deadline is not None
                and time.perf_counter() < hard_finish_deadline - max(0.05, self.post_audit_reserve_sec)
            )
        ):
            iteration += 1
            assigned_count = len(self._assigned_order_ids(current_routes))
            if assigned_count == 0:
                break

            elapsed_alns = max(0.0, time.perf_counter() - alns_started_at)
            if alns_duration is not None and alns_duration <= 180.0:
                progress = min(1.0, elapsed_alns / alns_duration)
            else:
                # Cyclic cooling period keeps SA adaptive during unbounded or long runs.
                cool_period = 90.0
                progress = (elapsed_alns % cool_period) / cool_period
            if len(positive_deltas) >= 6:
                sorted_deltas = sorted(positive_deltas)
                median_delta = sorted_deltas[len(sorted_deltas) // 2]
                calib_temp = -median_delta / math.log(0.75)
                initial_temp = min(
                    base_init_temp * 2.5,
                    max(max(1.0, base_init_temp * 0.35), calib_temp),
                )
            final_temp = max(1.0, initial_temp * 0.02)
            scheduled_temp = max(
                final_temp,
                initial_temp * (final_temp / max(1.0, initial_temp)) ** progress,
            )
            temperature = max(scheduled_temp, reheat_temp)
            reheat_temp *= 0.88

            deep_stagnant_limit = max(24, min(48, assigned_count * 2))
            if stagnant_iters >= deep_stagnant_limit:
                stagnant_iters = 0
                reheat_cycles_without_improvement += 1
                if self._unbounded and best_unassigned and not self.is_rolling and reheat_cycles_without_improvement >= 5:
                    break
                if should_stop_on_convergence():
                    break
                reheat_temp = max(reheat_temp, initial_temp * 0.45)
                temperature = max(temperature, reheat_temp)
                elite_choices = list(best_by_route_count.values())
                if elite_choices and self.rng.random() < 0.5:
                    _, chosen_routes, chosen_cost = self.rng.choice(elite_choices)
                    current_routes = self._clone_routes(chosen_routes)
                    current_unassigned = []
                    current_cost = chosen_cost
                else:
                    current_routes = self._clone_routes(best_routes)
                    current_unassigned = list(best_unassigned)
                    current_cost = best_cost
                destroy_name = (
                    self.rng.choice(["related", "string", "worst", "cluster"])
                    if best_nonempty <= 1
                    else self.rng.choice(["route", "small", "cluster", "worst"])
                )
            elif iteration - last_intensify_iteration >= (8 if len(self.orders) >= 120 else 10):
                last_intensify_iteration = iteration
                best_sig = tuple(self._route_key(r) for r in best_routes)
                best_span_now = max(
                    (self._route_span_day(idx, r) for idx, r in enumerate(best_routes) if r),
                    default=1,
                )
                has_idle_now = any(not r for r in best_routes)

                if (
                    self._has_multi_day
                    and not self.small_neighborhood
                    and not best_unassigned
                    and len(self.orders) >= 40
                    and best_span_now >= 3
                    and best_sig not in attempted_tail_split_sigs
                ):
                    attempted_tail_split_sigs.add(best_sig)
                    tail_step_dl = _op_deadline(5.5)
                    tail_res = self._populate_parallel_tail_pool(
                        best_routes, elite_candidates, best_by_route_count, tail_step_dl
                    )
                    if (
                        tail_res is not None
                        and self._candidate_key(tail_res[1], []) < self._candidate_key(best_routes, best_unassigned)
                    ):
                        if _accept_intensify_candidate(tail_res[0], tail_res[1], []):
                            break
                        continue
                    if (
                        self._last_tail_split_routes is not None
                        and sum(bool(r) for r in self._last_tail_split_routes) > best_nonempty
                    ):
                        # Explore from the parallelized multi-truck tail split instead of stalling in collapsed routes.
                        current_routes = self._clone_routes(self._last_tail_split_routes)
                        current_unassigned = []
                        current_cost = self._plan_cost(current_routes, [])
                        reheat_temp = max(reheat_temp, initial_temp * 0.35)

                if not self.small_neighborhood and best_sig not in attempted_veh_sigs:
                    attempted_veh_sigs.add(best_sig)
                    reassigned = self._best_vehicle_reassignment(
                        best_routes, best_unassigned, _op_deadline(3.0)
                    )
                    if (
                        reassigned is not None
                        and self._candidate_key(reassigned[1], reassigned[2])
                        < self._candidate_key(best_routes, best_unassigned)
                    ):
                        if _accept_intensify_candidate(*reassigned):
                            break
                        continue

                if self._region_ctx.has_multi_region and not self.small_neighborhood and best_sig not in attempted_region_sigs:
                    attempted_region_sigs.add(best_sig)
                    reg_reloc = self._best_region_cluster_relocation(
                        best_routes, best_unassigned, _op_deadline(3.0)
                    )
                    if (
                        reg_reloc is not None
                        and self._candidate_key(reg_reloc[1], reg_reloc[2])
                        < self._candidate_key(best_routes, best_unassigned)
                    ):
                        if _accept_intensify_candidate(*reg_reloc):
                            break
                        continue

                if best_sig not in attempted_reloc_sigs:
                    attempted_reloc_sigs.add(best_sig)
                    reloc_sample = 12 if len(self.orders) >= 120 else 6
                    relocated = self._best_relocation(
                        best_routes, best_unassigned, _op_deadline(3.5), sample_limit=reloc_sample
                    )
                    if relocated is not None and self._candidate_key(relocated[1], relocated[2]) < self._candidate_key(best_routes, best_unassigned):
                        if _accept_intensify_candidate(*relocated):
                            break
                        continue

                now_ls = time.perf_counter()
                if (
                    not self.small_neighborhood
                    and not best_unassigned
                    and (stagnant_iters >= 4 or (now_ls - last_best_improved_at) >= 16.0)
                    and best_sig not in attempted_ls_sigs
                ):
                    attempted_ls_sigs.add(best_sig)
                    stop_dl = _op_deadline(2.0)
                    work_routes = self._clone_routes(best_routes)
                    ls_changed = False
                    for _ in range(4):
                        if time.perf_counter() >= stop_dl or self._should_abort_search():
                            break
                        moved = self._first_improving_stop_relocation(work_routes, best_unassigned, stop_dl)
                        if moved is None:
                            break
                        work_routes = moved[1]
                        ls_changed = True
                    if ls_changed and self._candidate_key(work_routes, best_unassigned) < self._candidate_key(best_routes, best_unassigned):
                        if _accept_intensify_candidate(self._plan_cost(work_routes, best_unassigned), work_routes, list(best_unassigned)):
                            break
                        continue

                    active_now_idx = [i for i, r in enumerate(best_routes) if r]
                    if len(active_now_idx) > 1 and (alns_deadline is None or alns_deadline - time.perf_counter() >= 1.5):
                        ex_res = self._best_order_exchange(best_routes, best_unassigned, _op_deadline(2.8))
                        if ex_res is not None:
                            ex_c, ex_r, ex_u, ex_aff = ex_res
                            intra_ex = self._best_intra_route_relocation(ex_r, ex_u, ex_aff, _op_deadline(1.2))
                            if intra_ex is not None and self._candidate_key(intra_ex[1], intra_ex[2]) < self._candidate_key(ex_r, ex_u):
                                ex_c, ex_r, ex_u = intra_ex
                            if self._candidate_key(ex_r, ex_u) < self._candidate_key(best_routes, best_unassigned):
                                if _accept_intensify_candidate(ex_c, ex_r, ex_u):
                                    break
                                continue

                    if active_now_idx and (alns_deadline is None or alns_deadline - time.perf_counter() >= 1.0):
                        intra_res = self._best_intra_route_relocation(best_routes, best_unassigned, active_now_idx, _op_deadline(1.8))
                        if intra_res is not None and self._candidate_key(intra_res[1], intra_res[2]) < self._candidate_key(best_routes, best_unassigned):
                            if _accept_intensify_candidate(*intra_res):
                                break
                            continue

                if (
                    not self.small_neighborhood
                    and not best_unassigned
                    and len(elite_candidates) >= 3
                    and best_sig not in attempted_sp_sigs
                    and (time.perf_counter() - last_sp_at) >= 22.0
                    and (alns_deadline is None or alns_deadline - time.perf_counter() >= 3.0)
                ):
                    attempted_sp_sigs.add(best_sig)
                    last_sp_at = time.perf_counter()
                    sp_cand = self._solve_set_partitioning(elite_candidates, time_limit_sec=2.5)
                    if (
                        sp_cand is not None
                        and not sp_cand[2]
                        and self._candidate_key(sp_cand[1], sp_cand[2]) < self._candidate_key(best_routes, best_unassigned)
                    ):
                        if _accept_intensify_candidate(*sp_cand):
                            break
                        continue

                skip_elim_in_span = (
                    self._has_multi_day
                    and len(self.orders) >= 80
                    and best_span_now >= 4
                    and has_idle_now
                )
                if best_nonempty >= 2 and not skip_elim_in_span and best_sig not in attempted_elim_sigs:
                    attempted_elim_sigs.add(best_sig)
                    step_dl = _op_deadline(8.0)
                    elim_cap = min(
                        step_dl,
                        time.perf_counter() + min(8.0, max(0.08, (step_dl - time.perf_counter()) * 0.25)),
                    )
                    elim_routes = self._eliminate_routes(best_routes, elim_cap)
                    cand_cost = self._plan_cost(elim_routes, best_unassigned)
                    if self._candidate_key(elim_routes, best_unassigned) < self._candidate_key(best_routes, best_unassigned):
                        if _accept_intensify_candidate(cand_cost, elim_routes, list(best_unassigned)):
                            break
                        continue

                if best_nonempty <= 1:
                    destroy_name = self.rng.choice(["related", "string", "worst", "cluster"])
                elif self._has_multi_day and best_span_now >= 3:
                    destroy_name = self.rng.choice(["late_day", "cluster", "worst", "expensive_veh"])
                else:
                    destroy_name = self.rng.choice(["route", "small", "cluster"])
            else:
                destroy_name = self._weighted_choice(self.destroy_weights)
                if best_nonempty <= 1 and destroy_name in ("route", "small"):
                    destroy_name = self.rng.choice(["related", "string", "worst", "random"])

            if best_nonempty <= 1:
                max_rem = min(max(3, assigned_count // 3), max(1, int(assigned_count * 0.25)))
            elif stagnant_iters >= 12:
                raw_upper = max(10, int(assigned_count * 0.14)) if budget_ref >= 20.0 else 10
                upper_rem = min(14, raw_upper) if len(self.orders) >= 120 else raw_upper
                max_rem = min(upper_rem, max(3, int(assigned_count * 0.45)))
            else:
                raw_base = max(6, int(assigned_count * 0.08)) if budget_ref >= 20.0 else 6
                base_upper = min(10, raw_base) if len(self.orders) >= 120 else raw_base
                max_rem = min(base_upper, max(2, int(assigned_count * 0.35)))
            remove_count = self.rng.randint(1, max(1, max_rem))
            if (
                (self.has_verified_plan or audited_incumbent is not None)
                and not current_unassigned
                and assigned_count >= 20
                and stagnant_iters >= 6
                and iteration % 4 == 0
                and (alns_deadline is None or alns_deadline - time.perf_counter() >= 0.25)
            ):
                destroy_name = self.rng.choice(["late_day", "cluster", "string", "worst"] if self._has_multi_day else ["cluster", "string", "worst"])
                remove_count = min(12 if len(self.orders) >= 120 else 18, round(assigned_count * 0.20))
            if self.small_neighborhood:
                destroy_name = ("string", "related", "random")[(self.random_seed + iteration) % 3]
                remove_count = min(assigned_count, 1 + (self.random_seed + iteration // 3) % 3)
            repair_name = self._weighted_choice(self.repair_weights)
            destroyed, removed = self.destroy_operators[destroy_name](
                self._clone_routes(current_routes), remove_count
            )
            candidate_routes, candidate_unassigned = self._repair_alns_move(
                destroyed,
                current_unassigned,
                removed,
                repair_name,
                alns_deadline if alns_deadline is not None else math.inf,
            )
            if self._split_groups and candidate_unassigned:
                candidate_routes, candidate_unassigned = self._sanitize_split_groups(
                    candidate_routes, candidate_unassigned
                )
                missing = set(candidate_unassigned)
                if any(0 < len(missing.intersection(ids)) < len(ids) for ids in self._split_groups.values()):
                    # Never let a partially served source replace the incumbent.
                    continue
            if self.is_rolling and best_unassigned and len(candidate_unassigned) == 1:
                self._complete_last_rolling_order(
                    candidate_routes, candidate_unassigned,
                    alns_deadline if alns_deadline is not None else math.inf,
                )
            candidate_cost = self._plan_cost(candidate_routes, candidate_unassigned)
            cand_nonempty = sum(1 for r in candidate_routes if r)
            delta = candidate_cost - current_cost
            if delta > 0 and len(positive_deltas) < 24:
                positive_deltas.append(delta)
            if self.is_rolling and len(candidate_unassigned) != len(current_unassigned):
                # Annealing may trade cost, but must not reopen a served order for savings.
                accepted = len(candidate_unassigned) < len(current_unassigned)
            else:
                accepted = delta <= 0 or self.rng.random() < math.exp(
                    -delta / max(1.0, temperature)
                )
            score = 0.2
            improved_best = False
            if accepted:
                current_routes = candidate_routes
                current_unassigned = candidate_unassigned
                current_cost = candidate_cost
                score = 1.0
                self._record_pool_routes(candidate_routes)
                if delta < 0:
                    score = 3.0
                if (not self._objective_first and cand_nonempty < best_nonempty and len(candidate_unassigned) == 0):
                    score = 10.0

                if len(candidate_unassigned) == 0:
                    econ = self._economic_plan_cost(candidate_routes, candidate_unassigned)
                    if self._objective_first and econ < self._economic_plan_cost(best_routes, best_unassigned):
                        score = 10.0
                    prev_rc = best_by_route_count.get(cand_nonempty)
                    if prev_rc is None or econ < prev_rc[0]:
                        best_by_route_count[cand_nonempty] = (
                            econ,
                            self._clone_routes(candidate_routes),
                            candidate_cost,
                        )
                        elite_candidates.append(
                            (candidate_cost, self._clone_routes(candidate_routes), list(candidate_unassigned))
                        )

                if self._candidate_key(candidate_routes, candidate_unassigned) < self._candidate_key(best_routes, best_unassigned):
                    best_routes = self._clone_routes(candidate_routes)
                    best_unassigned = list(candidate_unassigned)
                    best_cost = candidate_cost
                    best_nonempty = cand_nonempty
                    score = max(score, 6.0)
                    last_improved_iteration = iteration
                    stagnant_iters = 0
                    last_best_improved_at = time.perf_counter()
                    reheat_cycles_without_improvement = 0
                    unbounded_infeasible_cycles = 0
                    improved_best = True
                    if len(best_unassigned) == 0:
                        elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))

            if not improved_best:
                stagnant_iters += 1

            self._update_weight(self.destroy_weights, destroy_name, score)
            self._update_weight(self.repair_weights, repair_name, score)
            if (
                self._is_stopped()
                or (improved_best and observe_candidate(best_routes, best_unassigned, force_live_audit=True))
                or (not improved_best and observe_candidate(candidate_routes, candidate_unassigned))
                or should_stop_on_convergence()
            ):
                break

        if (
            not self._is_stopped()
            and self._has_multi_day
            and len(self.orders) >= 40
            and not best_unassigned
            and (deadline is None or time.perf_counter() + (0.9 if self.max_iterations == 0 else 1.8) < deadline)
        ):
            tail_improved = self._populate_parallel_tail_pool(
                best_routes, elite_candidates, best_by_route_count, deadline if deadline is not None else (time.perf_counter() + 4.0)
            )
            if tail_improved is not None:
                ti_cost, ti_routes = tail_improved
                if self._candidate_key(ti_routes, []) < self._candidate_key(best_routes, best_unassigned):
                    best_cost = ti_cost
                    best_routes = ti_routes

        # 1. CP-SAT Set Partitioning over Route Pool to recombine optimal routes
        if len(elite_candidates) >= 2:
            sp_time_limit = min(5.0 if self._has_multi_day else 4.0, max(0.05, budget_ref * 0.08))
            if self._is_stopped():
                sp_time_limit = min(sp_time_limit, 2.0)
            if self.post_audit_reserve_sec and deadline is not None:
                sp_time_limit = min(sp_time_limit, max(0.0, deadline - time.perf_counter()))
            sp_result = (self._solve_set_partitioning(elite_candidates, time_limit_sec=sp_time_limit)
                if sp_time_limit > 0 else None)
            if sp_result is not None:
                sp_cost, sp_routes, sp_unassigned = sp_result
                if len(sp_unassigned) == 0:
                    elite_candidates.insert(0, (sp_cost, sp_routes, sp_unassigned))
                    if self._candidate_key(sp_routes, sp_unassigned) < self._candidate_key(best_routes, best_unassigned):
                        best_cost = sp_cost
                        best_routes = self._clone_routes(sp_routes)
                        best_unassigned = list(sp_unassigned)
                        observe_candidate(best_routes, best_unassigned, force_live_audit=True)

        # 2. Pha tinh chỉnh kinh tế bảo toàn số chuyến và chất lượng gom đơn
        if deadline is None or hard_finish_deadline is None:
            refine_deadline = time.perf_counter() + min(6.0, self.max_refine_after_stop_sec if self._is_stopped() else 6.0)
        elif self.post_audit_reserve_sec:
            refine_cap = (
                started_at + budget_ref * 0.50
                if budget_ref < 2.0
                else deadline
            )
            refine_deadline = min(deadline, refine_cap)
        else:
            audit_reserve_floor = min(0.22, max(0.06, budget_ref * 0.50))
            refine_deadline = max(
                time.perf_counter(),
                min(hard_finish_deadline - audit_reserve_floor, deadline - audit_reserve_floor),
            )
        stop_refine_cutoff: Optional[float] = None

        def _cap_refine_deadline(cur_deadline: float) -> float:
            nonlocal stop_refine_cutoff
            if self._is_stopped():
                if stop_refine_cutoff is None:
                    stop_refine_cutoff = time.perf_counter() + self.max_refine_after_stop_sec
                return min(cur_deadline, stop_refine_cutoff)
            return cur_deadline

        refine_deadline = _cap_refine_deadline(refine_deadline)
        self._in_post_stop_refine = True
        try:
            while time.perf_counter() < _cap_refine_deadline(refine_deadline):
                refine_deadline = _cap_refine_deadline(refine_deadline)
                improved_in_round = False
                active_vehicles_now = [idx for idx, r in enumerate(best_routes) if r]

                # 2.0 Reassign routes to cheaper/already-active physical vehicles first so later moves price on lean trucks.
                if time.perf_counter() < refine_deadline:
                    veh_deadline = _cap_refine_deadline(min(
                        refine_deadline,
                        time.perf_counter() + max(0.05, (refine_deadline - time.perf_counter()) * 0.20),
                    ))
                    reassigned = self._best_vehicle_reassignment(best_routes, best_unassigned, veh_deadline)
                    if reassigned is not None and self._candidate_key(reassigned[1], reassigned[2]) < self._candidate_key(best_routes, best_unassigned):
                        best_cost, best_routes, best_unassigned = reassigned
                        elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                        improved_in_round = True
                        active_vehicles_now = [idx for idx, r in enumerate(best_routes) if r]
                    if self._region_ctx.has_multi_region and time.perf_counter() + 0.1 < refine_deadline:
                        reg_deadline = _cap_refine_deadline(min(
                            refine_deadline,
                            time.perf_counter() + max(0.08, (refine_deadline - time.perf_counter()) * 0.25),
                        ))
                        reg_reloc = self._best_region_cluster_relocation(best_routes, best_unassigned, reg_deadline)
                        if reg_reloc is not None and self._candidate_key(reg_reloc[1], reg_reloc[2]) < self._candidate_key(best_routes, best_unassigned):
                            best_cost, best_routes, best_unassigned = reg_reloc
                            elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                            improved_in_round = True
                            active_vehicles_now = [idx for idx, r in enumerate(best_routes) if r]

                # Give cheap stop moves a bounded share before pair reinsertion.
                stop_deadline = _cap_refine_deadline(min(refine_deadline, time.perf_counter() + max(0.01, (refine_deadline - time.perf_counter()) * 0.28)))
                while time.perf_counter() < _cap_refine_deadline(stop_deadline):
                    moved = self._first_improving_stop_relocation(best_routes, best_unassigned, _cap_refine_deadline(stop_deadline))
                    if moved is None:
                        break
                    best_cost, best_routes, best_unassigned = moved
                    elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                    improved_in_round = True

                # 2.1 Best order exchange (Corridor Cross-Exchange) + intra-route on changed pair
                if len(active_vehicles_now) > 1 and time.perf_counter() < _cap_refine_deadline(refine_deadline):
                    ex_deadline = _cap_refine_deadline(min(
                        refine_deadline,
                        time.perf_counter() + max(0.05, (refine_deadline - time.perf_counter()) * 0.35),
                    ))
                    exchanged = self._best_order_exchange(best_routes, best_unassigned, ex_deadline)
                    if exchanged is not None:
                        ex_cost, ex_routes, ex_unassigned, aff = exchanged
                        ref = self._best_intra_route_relocation(ex_routes, ex_unassigned, aff, ex_deadline)
                        if ref is not None and self._candidate_key(ref[1], ref[2]) < self._candidate_key(ex_routes, ex_unassigned):
                            ex_cost, ex_routes, ex_unassigned = ref
                        if self._candidate_key(ex_routes, ex_unassigned) < self._candidate_key(best_routes, best_unassigned):
                            best_cost, best_routes, best_unassigned = ex_cost, ex_routes, ex_unassigned
                            elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                            improved_in_round = True

                # 2.2 Intra-route relocation for active routes (includes Adjacent Stop Swap & Pair Reinsertion)
                if active_vehicles_now and time.perf_counter() < _cap_refine_deadline(refine_deadline):
                    intra_deadline = _cap_refine_deadline(min(
                        refine_deadline,
                        time.perf_counter() + max(0.05, (refine_deadline - time.perf_counter()) * 0.50),
                    ))
                    refined_intra = self._best_intra_route_relocation(
                        best_routes, best_unassigned, active_vehicles_now, intra_deadline
                    )
                    if refined_intra is not None and self._candidate_key(refined_intra[1], refined_intra[2]) < self._candidate_key(best_routes, best_unassigned):
                        best_cost, best_routes, best_unassigned = refined_intra
                        elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                        improved_in_round = True

                # 2.3 Best relocation
                if time.perf_counter() < _cap_refine_deadline(refine_deadline):
                    relocated = self._best_relocation(
                        best_routes,
                        best_unassigned,
                        _cap_refine_deadline(refine_deadline),
                        sample_limit=min(len(self.orders), max(20, int(len(self.orders) * 0.35))),
                    )
                    if relocated is not None and self._candidate_key(relocated[1], relocated[2]) < self._candidate_key(best_routes, best_unassigned):
                        best_cost, best_routes, best_unassigned = relocated
                        elite_candidates.append((best_cost, self._clone_routes(best_routes), list(best_unassigned)))
                        improved_in_round = True

                if not improved_in_round:
                    break
        finally:
            self._in_post_stop_refine = False

        # Bảo đảm nghiệm kinh tế tốt nhất ở từng mức số chuyến đều góp mặt trước khi lọc.
        for _econ_cost, rc_routes, rc_plan_cost in best_by_route_count.values():
            elite_candidates.append((rc_plan_cost, self._clone_routes(rc_routes), []))
        for _cand_cost, cand_routes, _cand_unassigned in elite_candidates:
            self._record_pool_routes(cand_routes)

        # Lọc các ứng viên duy nhất trong elite candidates đã giao đủ 100% đơn
        unique_candidates: List[Tuple[int, List[List[ScheduledStop]], List[str]]] = []
        seen_signatures = set()
        for cand in sorted(
            elite_candidates,
            key=lambda candidate: self._candidate_key(candidate[1], candidate[2]),
        ):
            if len(cand[2]) > 0:
                continue
            sig = tuple(self._route_key(r) for r in cand[1])
            if sig in seen_signatures:
                continue
            seen_signatures.add(sig)
            unique_candidates.append(cand)

        # Preserve route-count diversity in the bounded spatial audit. A cheap
        # but geometrically invalid compact basin must not crowd every safer
        # intermediate consolidation state out of the six audit slots.
        greedy_signature = tuple(self._route_key(route) for route in greedy_routes)
        greedy_fallback = next((candidate for candidate in unique_candidates
            if tuple(self._route_key(route) for route in candidate[1]) == greedy_signature), None)
        audit_candidates = self._select_audit_candidates(unique_candidates, fallback=greedy_fallback)

        # Repair can turn a cheap fast-check candidate into a materially more
        # expensive valid plan. Audit the bounded elite set and compare the
        # post-repair economic costs instead of returning the first valid row.
        valid_elite_solutions: List[OptimizationSolution] = []
        if audited_incumbent is not None:
            valid_elite_solutions.append(audited_incumbent)
        stop_audit_deadline: Optional[float] = (
            time.perf_counter() + 8.0 if self._is_stopped() else None
        )
        for rank, (_, cand_routes, cand_unassigned) in enumerate(audit_candidates, start=1):
            stopped_now = self._is_stopped()
            if stopped_now and stop_audit_deadline is None:
                stop_audit_deadline = time.perf_counter() + 8.0
            if stopped_now and valid_elite_solutions and (
                rank > 1 or time.perf_counter() >= stop_audit_deadline  # type: ignore[operator]
            ):
                break
            rem_audit = (hard_finish_deadline - time.perf_counter()) if hard_finish_deadline is not None else 12.0
            if stopped_now and stop_audit_deadline is not None:
                rem_audit = min(rem_audit, max(0.25 if not valid_elite_solutions else 0.0, stop_audit_deadline - time.perf_counter()))
            if rem_audit <= 0.05 and (valid_elite_solutions or rank > 1):
                break
            spatial_cap = min(self.final_spatial_time_limit_sec, max(0.05, rem_audit * 0.45))
            repair_cap = min(self.final_repair_time_limit_sec, max(0.05, rem_audit * 0.45))
            if rank == 1 and not valid_elite_solutions and rem_audit <= 0.05:
                spatial_cap = min(self.final_spatial_time_limit_sec, 0.25)
                repair_cap = min(self.final_repair_time_limit_sec, 0.25)
            solution = self._build_solution(
                cand_routes,
                cand_unassigned,
                f"Hybrid ALNS (adaptive, {iteration} iters, elite #{rank})",
            )
            repair_and_audit_solution(
                solution,
                self.vehicles,
                self.drivers,
                self.orders,
                self.policy,
                self.distance_matrix,
                self.duration_matrix,
                self.node_id_to_index,
                spatial_time_limit_sec=spatial_cap,
                repair_time_limit_sec=repair_cap,
            )
            is_valid = bool(
                solution.solution_audited
                and solution.is_contract_valid
                and solution.is_temporally_valid
                and solution.is_spatial_valid
                and solution.fulfillment_rate >= 99.9
            )
            if is_valid:
                valid_elite_solutions.append(solution)
                if self._is_stopped():
                    break

        if valid_elite_solutions:
            best_valid_solution = min(
                valid_elite_solutions,
                key=lambda solution: solution_key(
                    solution, self.orders, objective_first=self._objective_first
                ),
            )
            should_refine_pairwise = bool(
                not self._is_stopped()
                and budget_ref >= 20.0
                and len(depot_profiles) == 1
                and len(vehicle_profiles) > 1
                and len(self.orders) <= 20
                and 1 < len(best_valid_solution.routes) <= 5
            )
            if should_refine_pairwise:
                vehicle_index = {
                    vehicle.id: index
                    for index, vehicle in enumerate(self.vehicles)
                }
                audited_routes: List[List[ScheduledStop]] = [
                    [] for _vehicle in self.vehicles
                ]
                for route in best_valid_solution.routes:
                    audited_routes[vehicle_index[route.vehicle.id]] = (
                        clone_stops(route.stops)
                    )
                refinement_deadline = time.perf_counter() + min(
                    8.0,
                    self.final_repair_time_limit_sec,
                )
                refined_routes = self._refine_pairwise_empty_cycles(
                    audited_routes,
                    refinement_deadline,
                )
                if self._economic_plan_cost(refined_routes, []) < (
                    best_valid_solution.real_economic_cost_vnd
                ):
                    refined_solution = self._build_solution(
                        refined_routes,
                        [],
                        f"{best_valid_solution.solver_name} + pairwise refinement",
                    )
                    repair_and_audit_solution(
                        refined_solution,
                        self.vehicles,
                        self.drivers,
                        self.orders,
                        self.policy,
                        self.distance_matrix,
                        self.duration_matrix,
                        self.node_id_to_index,
                        spatial_time_limit_sec=self.final_spatial_time_limit_sec,
                        repair_time_limit_sec=self.final_repair_time_limit_sec,
                    )
                    refined_valid = bool(
                        refined_solution.solution_audited
                        and refined_solution.is_contract_valid
                        and refined_solution.is_temporally_valid
                        and refined_solution.is_spatial_valid
                        and refined_solution.fulfillment_rate >= 99.9
                    )
                    if (
                        refined_valid
                        and refined_solution.real_economic_cost_vnd
                        < best_valid_solution.real_economic_cost_vnd
                    ):
                        best_valid_solution = refined_solution
            best_valid_solution.execution_time_sec = round(
                time.perf_counter() - started_at, 3
            )
            # The audit portfolio is already bounded. The production caller
            # prices calendar salary/lateness, which this lightweight model
            # does not know; do not truncate audited alternatives by its cost.
            alns_pool = self._export_alns_route_pool()
            setattr(best_valid_solution, "_candidate_solutions", valid_elite_solutions)
            setattr(best_valid_solution, "_alns_route_pool", alns_pool)
            return best_valid_solution

        # Bảo vệ toàn vẹn: nếu tất cả elite không đạt, thử audit fallback_compact trước khi về sol_gr
        fallback_sol = self._build_solution(
            fallback_compact_routes,
            fallback_compact_unassigned,
            f"Hybrid ALNS (compact fallback, {iteration} iters)",
        )
        rem_fb = (hard_finish_deadline - time.perf_counter()) if hard_finish_deadline is not None else 8.0
        if rem_fb > 0.10:
            repair_and_audit_solution(
                fallback_sol,
                self.vehicles,
                self.drivers,
                self.orders,
                self.policy,
                self.distance_matrix,
                self.duration_matrix,
                self.node_id_to_index,
                spatial_time_limit_sec=min(self.final_spatial_time_limit_sec, max(0.05, rem_fb * 0.45)),
                repair_time_limit_sec=min(self.final_repair_time_limit_sec, max(0.05, rem_fb * 0.45)),
            )
            if (
                fallback_sol.solution_audited
                and fallback_sol.is_contract_valid
                and fallback_sol.is_temporally_valid
                and fallback_sol.is_spatial_valid
                and fallback_sol.fulfillment_rate >= 99.9
            ):
                fallback_sol.execution_time_sec = round(time.perf_counter() - started_at, 3)
                setattr(fallback_sol, "_alns_route_pool", self._export_alns_route_pool())
                return fallback_sol

        # Fallback an toàn cuối cùng về nghiệm Greedy
        if sol_gr is not None:
            fallback = copy.deepcopy(sol_gr)
            rem_gr = (hard_finish_deadline - time.perf_counter()) if hard_finish_deadline is not None else 8.0
            if not fallback.solution_audited and rem_gr > 0.10:
                repair_and_audit_solution(
                    fallback,
                    self.vehicles,
                    self.drivers,
                    self.orders,
                    self.policy,
                    self.distance_matrix,
                    self.duration_matrix,
                    self.node_id_to_index,
                    spatial_time_limit_sec=min(self.final_spatial_time_limit_sec, max(0.05, rem_gr * 0.45)),
                    repair_time_limit_sec=min(self.final_repair_time_limit_sec, max(0.05, rem_gr * 0.45)),
                )
            sol_gr_valid = bool(
                fallback.solution_audited
                and fallback.is_contract_valid
                and fallback.is_temporally_valid
                and fallback.is_spatial_valid
                and fallback.fulfillment_rate >= 99.9
            )
            if sol_gr_valid:
                fallback.solver_name = f"Hybrid ALNS (safe fallback, {iteration} iters)"
                fallback.execution_time_sec = round(time.perf_counter() - started_at, 3)
                setattr(fallback, "_alns_route_pool", self._export_alns_route_pool())
                return fallback

        # Nghiệm mặc định
        default_sol = self._build_solution(
            best_routes,
            best_unassigned,
            f"Hybrid ALNS (adaptive, {iteration} iters)",
        )
        rem_def = (hard_finish_deadline - time.perf_counter()) if hard_finish_deadline is not None else 8.0
        if rem_def > 0.10:
            repair_and_audit_solution(
                default_sol,
                self.vehicles,
                self.drivers,
                self.orders,
                self.policy,
                self.distance_matrix,
                self.duration_matrix,
                self.node_id_to_index,
                spatial_time_limit_sec=min(self.final_spatial_time_limit_sec, max(0.05, rem_def * 0.45)),
                repair_time_limit_sec=min(self.final_repair_time_limit_sec, max(0.05, rem_def * 0.45)),
            )
        default_sol.execution_time_sec = round(time.perf_counter() - started_at, 3)
        setattr(default_sol, "_alns_route_pool", self._export_alns_route_pool())
        return default_sol


def solve_hybrid_alns(
    vehicles: List[FleetVehicle],
    drivers: List[DriverOption],
    orders: List[OrderPair],
    policy: CostPolicy,
    distance_matrix: List[List[float]],
    duration_matrix: List[List[float]],
    node_id_to_index: Dict[str, int],
    *,
    time_limit_sec: Optional[float] = 3.0,
    max_iterations: int = 500,
    random_seed: int = 0,
    final_spatial_time_limit_sec: float = 2.0,
    final_repair_time_limit_sec: float = 3.0,
    initial_solution: Optional[OptimizationSolution] = None,
    operator_weights_out: Optional[Dict[str, Dict[str, float]]] = None,
    search_profile: str = "historical_portfolio",
    post_audit_reserve_sec: float = 0.0,
    early_stop_patience: int = 0,
    has_verified_plan: bool = False,
    tail_span_guidance_vnd_per_hour: int = 0,
    skip_consolidation: bool = False,
    stop_event: Optional[Any] = None,
    progress_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
    max_refine_after_stop_sec: float = 6.0,
    is_rolling: bool = False,
    required_source_ids: Optional[Sequence[str]] = None,
    audit_on_improvement: bool = False,
    verified_solution_callback: Optional[Callable[[OptimizationSolution], None]] = None,
    small_neighborhood: bool = False,
) -> OptimizationSolution:
    if time_limit_sec is not None and time_limit_sec <= 0:
        raise ValueError("time_limit_sec must be greater than zero")
    if post_audit_reserve_sec < 0 or (time_limit_sec is not None and post_audit_reserve_sec >= time_limit_sec):
        raise ValueError("post_audit_reserve_sec must be nonnegative and smaller than time_limit_sec")
    if search_profile == "algo_lab_legacy_v1" and post_audit_reserve_sec:
        raise ValueError("The legacy profile does not support a post-audit search reserve")
    if search_profile not in {
        "historical_portfolio",
        "algo_lab_legacy_v1",
        "evolved",
    }:
        raise ValueError(
            "search_profile must be 'historical_portfolio', "
            "'algo_lab_legacy_v1' or 'evolved'"
        )

    started_at = time.perf_counter()
    overall_deadline: Optional[float] = (started_at + float(time_limit_sec)) if time_limit_sec is not None else None
    greedy_cap = started_at + (max(0.25, float(time_limit_sec) * 0.35) if time_limit_sec is not None else 12.0)
    greedy_deadline = min(overall_deadline, greedy_cap) if overall_deadline is not None else greedy_cap
    hybrid_initial = initial_solution
    if search_profile in {"historical_portfolio", "algo_lab_legacy_v1"}:
        # The lab benchmark built this shared seed before timing each search.
        # Preserve that experiment contract so ALNS does not lose its entire
        # search budget to deterministic packing construction on dense cases.
        hybrid_initial = hybrid_initial or solve_greedy(
            vehicles,
            drivers,
            orders,
            policy,
            distance_matrix,
            duration_matrix,
            node_id_to_index,
            deadline=greedy_deadline,
        )

    objective_first_flag = True
    if search_profile == "historical_portfolio":
        search_profile = "evolved"

    if search_profile == "algo_lab_legacy_v1":
        legacy_solver = LegacyHybridALNSSolver(
            vehicles,
            drivers,
            orders,
            policy,
            distance_matrix,
            duration_matrix,
            node_id_to_index,
            time_limit_sec=(float(time_limit_sec) if time_limit_sec is not None else 120.0),
            max_iterations=max_iterations,
            random_seed=random_seed,
            final_spatial_time_limit_sec=final_spatial_time_limit_sec,
            final_repair_time_limit_sec=final_repair_time_limit_sec,
            initial_solution=hybrid_initial,
        )
        solution = legacy_solver.solve()
        if operator_weights_out is not None:
            operator_weights_out["destroy"] = dict(legacy_solver.destroy_weights)
            operator_weights_out["repair"] = dict(legacy_solver.repair_weights)
        return solution

    hybrid_initial = hybrid_initial or solve_greedy(
        vehicles,
        drivers,
        orders,
        policy,
        distance_matrix,
        duration_matrix,
        node_id_to_index,
        deadline=greedy_deadline,
    )
    nominal_alns_budget: Optional[float] = float(time_limit_sec) if time_limit_sec is not None else None
    best_seed_solution: Optional[OptimizationSolution] = None

    depot_profiles = {
        (
            round(vehicle.depot.latitude, 6),
            round(vehicle.depot.longitude, 6),
            bool(getattr(vehicle, "return_to_depot", True)),
            round(vehicle.end_depot.latitude, 6) if vehicle.end_depot is not None else None,
            round(vehicle.end_depot.longitude, 6) if vehicle.end_depot is not None else None,
        )
        for vehicle in vehicles
    }
    vehicle_profiles = {
        (
            vehicle.length_cm,
            vehicle.width_cm,
            vehicle.height_cm,
            vehicle.payload_limit_kg,
            vehicle.fixed_operating_cost_vnd,
            getattr(vehicle, "temperature_mode", "DRY"),
            bool(getattr(vehicle, "allows_hazmat", False)),
            bool(getattr(vehicle, "has_tail_lift", False)),
            float(getattr(vehicle, "toll_factor", 1.0)),
        )
        for vehicle in vehicles
    }
    cargo_item_count = sum(len(order.items) for order in orders)
    dense_cargo_seed = bool(
        time_limit_sec is not None
        and time_limit_sec >= 30.0
        and orders
        and cargo_item_count >= len(orders) * 10
        and len(vehicle_profiles) == 1
    )
    compact_trap_seed = bool(
        time_limit_sec is not None
        and time_limit_sec >= 20.0
        and len(depot_profiles) == 1
        and len(vehicle_profiles) == 1
        and 4 <= len(hybrid_initial.routes) <= 6
    )
    use_sa_seed = (dense_cargo_seed or compact_trap_seed) and time_limit_sec is not None
    if use_sa_seed and overall_deadline is not None and time_limit_sec is not None:
        from .advanced_metaheuristics import (
            solve_simulated_annealing,
        )

        if dense_cargo_seed:
            seed_runs = [
                (random_seed, min(max(12.0, time_limit_sec * 0.35), time_limit_sec * 0.40)),
            ]
        else:
            seed_runs = [
                (random_seed + 4, time_limit_sec * 0.95),
            ]
        if early_stop_patience:
            seed_runs = [
                (seed, min(budget, max(12.0, time_limit_sec * 0.30)))
                for seed, budget in seed_runs
            ]

        valid_seed_solutions: List[OptimizationSolution] = []
        construction_fraction = 0.30 if dense_cargo_seed else 0.95
        for seed, seed_budget in seed_runs:
            rem_sa = overall_deadline - time.perf_counter()
            if rem_sa <= 0.10:
                break
            seed_solution = solve_simulated_annealing(
                vehicles,
                drivers,
                orders,
                policy,
                distance_matrix,
                duration_matrix,
                node_id_to_index,
                time_limit_sec=min(seed_budget, rem_sa),
                random_seed=seed,
                final_spatial_time_limit_sec=final_spatial_time_limit_sec,
                final_repair_time_limit_sec=final_repair_time_limit_sec,
                initial_solution=hybrid_initial,
                construction_fraction=construction_fraction,
            )
            if (
                seed_solution.solution_audited
                and seed_solution.is_contract_valid
                and seed_solution.is_temporally_valid
                and seed_solution.is_spatial_valid
                and seed_solution.fulfillment_rate >= 99.9
                and not seed_solution.unassigned_orders
                and solution_key(seed_solution, orders, objective_first=objective_first_flag) < solution_key(hybrid_initial, orders, objective_first=objective_first_flag)
            ):
                valid_seed_solutions.append(seed_solution)
        if valid_seed_solutions:
            best_seed_solution = min(
                valid_seed_solutions,
                key=lambda candidate: solution_key(candidate, orders, objective_first=objective_first_flag),
            )
            hybrid_initial = best_seed_solution
        nominal_alns_budget = time_limit_sec - sum(
            budget for _seed, budget in seed_runs
        )

    alns_budget: Optional[float] = (
        max(0.05, min(nominal_alns_budget, overall_deadline - time.perf_counter()))
        if nominal_alns_budget is not None and overall_deadline is not None
        else None
    )
    effective_post_audit_reserve = (
        0.0
        if alns_budget is None
        else (min(post_audit_reserve_sec, max(0.0, alns_budget * 0.45)) if alns_budget > 0.05 else 0.0)
    )
    alns_solver = HybridALNSSolver(
        vehicles,
        drivers,
        orders,
        policy,
        distance_matrix,
        duration_matrix,
        node_id_to_index,
        time_limit_sec=alns_budget,
        max_iterations=max_iterations,
        random_seed=random_seed,
        final_spatial_time_limit_sec=final_spatial_time_limit_sec,
        final_repair_time_limit_sec=final_repair_time_limit_sec,
        initial_solution=hybrid_initial,
        post_audit_reserve_sec=effective_post_audit_reserve,
        early_stop_patience=early_stop_patience,
        has_verified_plan=has_verified_plan,
        objective_first=objective_first_flag,
        tail_span_guidance_vnd_per_hour=tail_span_guidance_vnd_per_hour,
        skip_consolidation=skip_consolidation,
        stop_event=stop_event,
        progress_callback=progress_callback,
        max_refine_after_stop_sec=max_refine_after_stop_sec,
        is_rolling=is_rolling,
        required_source_ids=required_source_ids,
        audit_on_improvement=audit_on_improvement,
        verified_solution_callback=verified_solution_callback,
        small_neighborhood=small_neighborhood,
    )
    solution = alns_solver.solve()
    exported_pool = list(getattr(solution, "_alns_route_pool", []))
    if operator_weights_out is not None:
        operator_weights_out["destroy"] = dict(alns_solver.destroy_weights)
        operator_weights_out["repair"] = dict(alns_solver.repair_weights)
    if (
        best_seed_solution is not None
        and solution_key(best_seed_solution, orders, objective_first=objective_first_flag) < solution_key(solution, orders, objective_first=objective_first_flag)
    ):
        seed_pool = list(getattr(best_seed_solution, "_alns_route_pool", []))
        solution = copy.deepcopy(best_seed_solution)
        if exported_pool or seed_pool:
            setattr(solution, "_alns_route_pool", exported_pool or seed_pool)
    if use_sa_seed:
        solution.solver_name = (
            f"Hybrid adaptive SA seed | {solution.solver_name}"
        )
        solution.random_seed = random_seed
        solution.execution_time_sec = round(time.perf_counter() - started_at, 3)
    solution._stopped_for_patience = bool(
        getattr(alns_solver, "stopped_for_patience", False)
    )
    return solution
