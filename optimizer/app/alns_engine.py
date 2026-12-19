"""Adaptive Large Neighborhood Search (ALNS) Core Optimizer for Fleet Routing.

Production-grade optimizer integrating:
1. Dynamic 2D Non-stackable Packing & LIFO Door Clearance (T21-T27 compliant).
2. Intelligent Vehicle Selection & Fleet Sizing (Consolidates orders into larger vehicles when cost-effective).
3. Driver-to-Vehicle Wage Optimization via Hungarian Matching (O(V^3) < 1ms).
4. Multi-day and Vehicle-restriction awareness (service_day_index, allowed_source_vehicle_ids).
5. Full contract compliance with FleetOptimizationResponse, RouteCostBreakdown, SpatialValidationResult, and BenchmarkComparisonResponse.
"""

import copy
import math
import random
import time
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from .baseline_calculator import BaselineCostCalculator
from .driver_matcher import DriverMatcher
from .interprovincial import (
    InsertionTimeline,
    ScheduledTimelineResult,
    build_vehicle_end_node_indices,
    calculate_route_overnight_allowance_vnd,
    calculate_route_toll_vnd,
    check_cross_day_resource_conflicts,
    WEEK_SEC,
    calendar_week_origin,
    calendar_week_totals,
    driver_week_totals,
    route_week_totals,
    is_driver_compatible_with_vehicle,
    is_driver_eligible_for_route_end,
    is_order_compatible_with_vehicle_and_warehouses,
    location_identity,
    resolve_rest_policy_limits,
    resolve_vehicle_end_location,
    resolve_vehicle_end_node_index,
    route_stops_have_cargo_conflict,
    schedule_route_timeline,
    build_fleet_region_context,
    is_order_out_of_vehicle_region,
    out_of_region_order_metrics,
)
from .models import (
    materialize_road_matrix,
    BenchmarkComparisonResponse,
    BenchmarkMetric,
    CargoItem,
    DemoStackingPolicy,
    FloorState,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    PackageAccessPath,
    PlacedItem,
    RestBreakRecord,
    RouteCostBreakdown,
    ScheduledStop,
    SpatialValidationResult,
    StopAction,
    UnassignedOrder,
    advance_past_curfews,
    can_driver_drive_vehicle,
)
from .planning_objective import calendar_salary_for_span, operational_late_penalty_for_stops
from .packing_rules import calculate_route_weight_balance_penalty_vnd, resolve_can_rotate
from .route_costing import (
    bind_request_grace_context,
    calculate_driver_cost,
    calculate_late_delivery_penalty,
    calculate_route_economic_metrics,
    compute_order_detour_holding_cost_vnd,
)
from .request_preprocessor import split_infeasible_orders_across_fleet
from .hybrid_alns.packing_checker import bounded_spatial_fallback
from .spatial_validator import SpatialValidator
from .stacking import (
    enforce_spatial_weight_balance_if_needed,
    fast_validate_stacked_route,
    sync_route_stacking_unloads,
    validate_stop_actions,
)


_CACHE_MISS = object()


class FastLIFOPackingChecker:
    """Microsecond-fast non-stackable 2D floor packing with LIFO door clearance check."""

    def __init__(self, vehicle: FleetVehicle, *, demo_stacking: Optional[DemoStackingPolicy] = None):
        self.vehicle = vehicle
        self.demo_stacking = demo_stacking
        self.bed_l = vehicle.length_cm
        self.bed_w = vehicle.width_cm
        self.door_w = (
            float(vehicle.door_width_cm)
            if getattr(vehicle, "door_width_cm", None) is not None
            else None
        )
        self.bed_area = self.bed_l * self.bed_w
        self.payload = vehicle.payload_limit_kg

    def validate_route_stops(
        self,
        candidate_stops: List[ScheduledStop],
        cargo_by_id: Dict[str, CargoItem],
    ) -> Tuple[bool, str]:
        if self.demo_stacking is not None:
            return fast_validate_stacked_route(
                self.vehicle,
                candidate_stops,
                cargo_by_id,
                self.demo_stacking,
                allow_layout_search=False,
            )
        placed_boxes: List[Dict] = []
        onboard_weight = 0.0

        for stop in candidate_stops:
            if stop.stop_type == "PICKUP":
                for item_id in stop.items_loaded:
                    item = cargo_by_id.get(item_id)
                    if not item:
                        continue
                    onboard_weight += item.weight_kg
                    if onboard_weight > self.payload + 0.01:
                        return False, "Vượt tải trọng xe"

                    placed = self._place_box(item, placed_boxes)
                    if placed is None:
                        return False, "Không đủ diện tích sàn hoặc bị kẹt góc"
                    placed_boxes.append(placed)

            elif stop.stop_type == "DELIVERY":
                # Packages unloaded at the same stop may leave one by one.  The
                # former input-order loop treated a nearer package from the same
                # delivery as a permanent blocker and rejected most multi-item
                # orders.  Remove door-nearest packages first, without moving any
                # package that remains onboard after this stop.
                onboard_ids = {box["id"] for box in placed_boxes}
                missing_ids = [
                    item_id
                    for item_id in stop.items_unloaded
                    if item_id not in onboard_ids
                ]
                if missing_ids:
                    return False, "Dỡ kiện chưa có trên xe"
                target_boxes = [
                    box for box in placed_boxes if box["id"] in stop.items_unloaded
                ]
                target_boxes.sort(
                    key=lambda box: box["x"] + box["l"], reverse=True
                )
                for target_box in target_boxes:

                    # LIFO door clearance: Check if path from rear door (x = bed_l) to target box is blocked
                    for other in placed_boxes:
                        if other["id"] == target_box["id"]:
                            continue
                        if other["x"] > target_box["x"] + 0.01:
                            if not (other["y"] + other["w"] <= target_box["y"] + 0.01 or other["y"] >= target_box["y"] + target_box["w"] - 0.01):
                                return False, "Bị hàng dỡ sau chặn lối ra cửa đuôi"

                    placed_boxes = [
                        box for box in placed_boxes if box["id"] != target_box["id"]
                    ]
                    item = cargo_by_id.get(target_box["id"])
                    if item:
                        onboard_weight = max(0.0, onboard_weight - item.weight_kg)

        return True, "Hợp lệ"

    def _place_box(self, item: CargoItem, placed_boxes: List[Dict]) -> Optional[Dict]:
        total_used_area = sum(b["l"] * b["w"] for b in placed_boxes)
        box_area = item.length_cm * item.width_cm
        if total_used_area + box_area > self.bed_area + 0.01:
            return None

        orientations = [(item.length_cm, item.width_cm)]
        if resolve_can_rotate(item) and abs(item.length_cm - item.width_cm) > 0.1:
            orientations.append((item.width_cm, item.length_cm))

        candidate_positions = [(0.0, 0.0)]
        for b in placed_boxes:
            candidate_positions.append((b["x"] + b["l"], b["y"]))
            candidate_positions.append((b["x"], b["y"] + b["w"]))

        candidate_positions.sort(key=lambda p: (p[0], p[1]))

        for l_dim, w_dim in orientations:
            if (
                l_dim > self.bed_l + 0.01
                or w_dim > self.bed_w + 0.01
                or (self.door_w is not None and w_dim > self.door_w + 0.01)
            ):
                continue

            for x_cand, y_cand in candidate_positions:
                if x_cand + l_dim <= self.bed_l + 0.01 and y_cand + w_dim <= self.bed_w + 0.01:
                    overlap = False
                    for other in placed_boxes:
                        if not (
                            x_cand + l_dim <= other["x"] + 0.01
                            or x_cand >= other["x"] + other["l"] - 0.01
                            or y_cand + w_dim <= other["y"] + 0.01
                            or y_cand >= other["y"] + other["w"] - 0.01
                        ):
                            overlap = True
                            break
                    if not overlap:
                        return {
                            "id": item.id,
                            "order_id": item.order_id,
                            "x": x_cand,
                            "y": y_cand,
                            "l": l_dim,
                            "w": w_dim,
                            "weight": item.weight_kg,
                        }
        return None


class ALNSFleetOptimizer:
    """Production ALNS Fleet Routing Optimizer with LIFO Door Clearance & Driver Matching."""

    def __init__(
        self,
        request: FleetOptimizationRequest,
        max_iterations: int = 150,
        time_budget_seconds: Optional[float] = None,
        random_seed: int = 0,
        should_split_orders: bool = True,
    ):
        self.objective_request = request
        if should_split_orders:
            request, _ = split_infeasible_orders_across_fleet(request)
        self.request = request
        bind_request_grace_context(self.objective_request)
        if self.request is not self.objective_request:
            bind_request_grace_context(self.request)
        self.vehicles = request.vehicles
        self.drivers = request.drivers
        self.orders = request.orders
        self.policy = request.policy

        self.max_iterations = max_iterations
        if time_budget_seconds is not None:
            self.time_limit_sec: Optional[float] = float(time_budget_seconds)
        elif request.max_time_seconds is not None:
            self.time_limit_sec = float(min(request.max_time_seconds, 15.0))
        else:
            self.time_limit_sec = None
        self.random_seed = random_seed
        self.rng = random.Random(random_seed)

        self.order_by_id = {o.id: o for o in self.orders}
        self._order_weight_by_id = {
            o.id: sum(it.weight_kg for it in o.items) for o in self.orders
        }
        self.cargo_by_id = {it.id: it for o in self.orders for it in o.items}
        self.vehicle_by_id = {v.id: v for v in self.vehicles}
        self.order_node_indices = {
            order.id: (len(self.vehicles) + 2 * index, len(self.vehicles) + 2 * index + 1)
            for index, order in enumerate(self.orders)
        }

        self.checkers = [FastLIFOPackingChecker(v, demo_stacking=request.demo_stacking) for v in self.vehicles]
        self._packing_cache: Dict[
            Tuple[Tuple[object, ...], Tuple[Tuple[str, str], ...]], bool
        ] = {}
        self._end_node_index_by_vehicle: List[Optional[int]] = build_vehicle_end_node_indices(
            self.vehicles, self.orders
        )
        self._phys_vehicle_id_by_idx: List[str] = [
            (v.source_vehicle_id or v.id) for v in self.vehicles
        ]
        self._phys_vehicle_slots: Dict[str, List[int]] = {}
        for idx, pid in enumerate(self._phys_vehicle_id_by_idx):
            self._phys_vehicle_slots.setdefault(pid, []).append(idx)
        self._route_span_cache: Dict[
            Tuple[int, Tuple[Tuple[str, str], ...]], Optional[Tuple[int, int, int]]
        ] = {}
        loc_node_map: Dict[str, int] = {
            v.depot.id: idx for idx, v in enumerate(self.vehicles) if getattr(v, "depot", None)
        }
        for o in self.orders:
            pn, dn = self.order_node_indices[o.id]
            if getattr(o, "pickup_location", None):
                loc_node_map.setdefault(o.pickup_location.id, pn)
            if getattr(o, "delivery_location", None):
                loc_node_map.setdefault(o.delivery_location.id, dn)
        raw_dm = getattr(request, "distance_matrix_meters", None)
        self._region_ctx = build_fleet_region_context(
            self.vehicles,
            distance_matrix=materialize_road_matrix(raw_dm) if raw_dm is not None else None,
            node_id_to_index=loc_node_map,
            drivers=self.drivers,
        )
        self._loc_node_map = loc_node_map

    def _stop_node_index(self, stop: ScheduledStop) -> Optional[int]:
        """Resolve a stop to its exact matrix node, even when locations repeat."""
        allocation_id = stop.allocation_id or stop.order_id
        indices = self.order_node_indices.get(allocation_id or "")
        if indices is None:
            return None
        return indices[0] if stop.stop_type == "PICKUP" else indices[1]

    @staticmethod
    def _adjust_first_stop_waiting_for_jit_start(
        vehicle: FleetVehicle,
        stops: List[ScheduledStop],
    ) -> Tuple[int, List[ScheduledStop]]:
        """Move pre-opening wait to the depot start time without double-counting it.

        Keeping the original stop waiting while shifting ``start_time_sec`` forward
        violates ``arrival - previous_departure = travel + waiting`` in ``is_fully_served``.
        """
        first_stop = stops[0]
        route_start_sec = max(
            vehicle.available_start_sec,
            first_stop.arrival_time_sec - first_stop.travel_time_sec,
        )
        first_stop_waiting_sec = max(
            0,
            first_stop.arrival_time_sec
            - route_start_sec
            - first_stop.travel_time_sec,
        )
        if first_stop_waiting_sec == first_stop.waiting_time_sec:
            return route_start_sec, stops
        adjusted_stops = list(stops)
        adjusted_stops[0] = first_stop.model_copy(
            update={"waiting_time_sec": first_stop_waiting_sec}
        )
        return route_start_sec, adjusted_stops

    def _schedule_stops_detailed(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
        *,
        apply_jit_start: bool = False,
        insertion_timeline: Optional[InsertionTimeline] = None,
    ) -> Optional[ScheduledTimelineResult]:
        if route_stops_have_cargo_conflict(stops, self.order_by_id):
            return None
        vehicle = self.vehicles[v_idx]
        timeline = schedule_route_timeline(
            vehicle=vehicle,
            vehicle_index=v_idx,
            stops=stops,
            order_by_id=self.order_by_id,
            distance_matrix=materialize_road_matrix(self.request.distance_matrix_meters),
            duration_matrix=materialize_road_matrix(self.request.duration_matrix_seconds),
            stop_node_resolver=self._stop_node_index,
            end_node_index=self._end_node_index_by_vehicle[v_idx],
            rest_policy=getattr(self.policy, "driving_rest_policy", None),
            apply_jit_start=apply_jit_start,
            insertion_timeline=insertion_timeline,
        )
        if not timeline.feasible:
            return None
        if apply_jit_start and timeline.scheduled_stops:
            sig = tuple(
                (st.allocation_id or st.order_id or "", st.stop_type)
                for st in stops
                if st.allocation_id or st.order_id
            )
            self._route_span_cache[(v_idx, sig)] = (
                timeline.route_start_sec,
                timeline.route_end_sec,
                timeline.total_driving_sec,
            )
        return timeline

    def _schedule_stops(
        self, v_idx: int, stops: List[ScheduledStop]
    ) -> Optional[Tuple[List[ScheduledStop], int, int]]:
        """Apply travel, waiting, rest breaks, docking and time windows."""
        timeline = self._schedule_stops_detailed(v_idx, stops, apply_jit_start=False)
        if timeline is None:
            return None
        return (
            timeline.scheduled_stops,
            timeline.route_end_sec,
            timeline.return_travel_time_sec,
        )

    def _validate_stops_cached(self, v_idx: int, cand_stops: List[ScheduledStop]) -> bool:
        v = self.vehicles[v_idx]
        cache_key = (
            getattr(self, "_allow_layout_search", True),
            (
                v.length_cm,
                v.width_cm,
                v.height_cm,
                v.payload_limit_kg,
                v.door_position,
                v.door_width_cm,
            ),
            tuple(
                (st.allocation_id or st.order_id or "", st.stop_type)
                for st in cand_stops
                if st.allocation_id or st.order_id
            ),
        )
        if cache_key in self._packing_cache:
            return self._packing_cache[cache_key]

        valid, reason = self.checkers[v_idx].validate_route_stops(cand_stops, self.cargo_by_id)
        allow_layout_search = getattr(self, "_allow_layout_search", True)
        if not valid and (allow_layout_search or len(cand_stops) > 24):
            can_retry_spatial = True
            if reason and (
                "tải trọng" in reason
                or "chiều cao" in reason
                or "kích thước hoặc khối lượng" in reason
                or "bốc lên nhiều lần" in reason
                or "chưa có trên xe" in reason
                or "không tìm thấy" in reason.lower()
            ):
                can_retry_spatial = False
            elif self.request.demo_stacking is not None:
                box_vol = float(v.length_cm) * float(v.width_cm) * float(v.height_cm)
                onboard_vol = 0.0
                for st in cand_stops:
                    if st.stop_type == "PICKUP":
                        for cid in st.items_loaded:
                            it = self.cargo_by_id.get(cid)
                            if it is not None:
                                onboard_vol += (
                                    float(it.length_cm) * float(it.width_cm) * float(it.height_cm)
                                )
                        if onboard_vol > box_vol + 1e-3:
                            can_retry_spatial = False
                            break
                    elif st.stop_type == "DELIVERY":
                        for cid in st.items_unloaded:
                            it = self.cargo_by_id.get(cid)
                            if it is not None:
                                onboard_vol = max(
                                    0.0,
                                    onboard_vol
                                    - float(it.length_cm) * float(it.width_cm) * float(it.height_cm),
                                )
            if can_retry_spatial:
                # Independent pickup-delivery cycles separated by an empty cargo bay
                # share no onboard cargo, so validating per cycle keeps dynamic 3D
                # constraints intact while sharing cycle cache entries and avoiding
                # false >24-stop rejections even in fast screening mode.
                cycles: List[List[ScheduledStop]] = []
                current_cycle: List[ScheduledStop] = []
                onboard_ids = set()
                saw_cargo = False
                for st in cand_stops:
                    current_cycle.append(st)
                    if st.stop_type == "PICKUP":
                        for cid in st.items_loaded:
                            onboard_ids.add(cid)
                            saw_cargo = True
                    elif st.stop_type == "DELIVERY":
                        for cid in st.items_unloaded:
                            onboard_ids.discard(cid)
                            saw_cargo = True
                    if saw_cargo and not onboard_ids:
                        cycles.append(current_cycle)
                        current_cycle = []
                        saw_cargo = False
                if current_cycle and saw_cargo:
                    cycles.append(current_cycle)

                if len(cycles) >= 2 and all(len(cyc) < len(cand_stops) for cyc in cycles):
                    valid = all(self._validate_stops_cached(v_idx, cyc) for cyc in cycles)
                elif allow_layout_search:
                    valid = bounded_spatial_fallback(
                        v,
                        cand_stops,
                        self.cargo_by_id,
                        demo_stacking=self.request.demo_stacking,
                        cost_policy=self.policy,
                    )
        self._packing_cache[cache_key] = valid
        return valid

    def _calc_route_distance_km(self, v_idx: int, stops: List[ScheduledStop]) -> float:
        if not stops:
            return 0.0
        distances = materialize_road_matrix(self.request.distance_matrix_meters)
        v = self.vehicles[v_idx]
        depot_idx = v_idx
        total_meters = 0.0
        prev = depot_idx
        for st in stops:
            cur = self._stop_node_index(st)
            if cur is None:
                return float("inf")
            if prev < len(distances) and cur < len(distances[prev]):
                total_meters += distances[prev][cur]
            prev = cur
        end_idx = self._end_node_index_by_vehicle[v_idx]
        if end_idx is not None and prev < len(distances) and end_idx < len(distances[prev]):
            total_meters += distances[prev][end_idx]
        return total_meters / 1000.0

    def _driver_rate_floor_for_vehicle(
        self, v_idx: int
    ) -> Optional[Tuple[int, int, int, float]]:
        """Return cheapest compatible (trip_base, per_km, monthly_fixed, overnight_rate) for v_idx."""
        drivers = getattr(self, "drivers", None) or ()
        vehicles = getattr(self, "vehicles", None) or ()
        if not drivers or v_idx >= len(vehicles):
            return None
        sig = (len(drivers), len(vehicles))
        cache = getattr(self, "_driver_rate_floor_cache", None)
        if cache is None or getattr(self, "_driver_rate_floor_sig", None) != sig:
            cache = {}
            self._driver_rate_floor_cache = cache
            self._driver_rate_floor_sig = sig
        if v_idx in cache:
            return cache[v_idx]

        v = vehicles[v_idx]
        day_drivers = [
            d for d in drivers if getattr(d, "service_day_index", 0) == v.service_day_index
        ]
        pool = day_drivers or list(drivers)
        compat = [d for d in pool if is_driver_compatible_with_vehicle(d, v)]
        if not compat and day_drivers:
            compat = [d for d in drivers if is_driver_compatible_with_vehicle(d, v)]
        if not compat:
            cache[v_idx] = None
            return None

        best = min(
            compat,
            key=lambda d: (
                int(getattr(d, "trip_base_pay_vnd", 0) or 0),
                int(getattr(d, "per_km_pay_vnd", 0) or 0),
                int(getattr(d, "fixed_salary_monthly_vnd", 0) or 0),
            ),
        )
        policy = getattr(self, "policy", None)
        rest_policy = getattr(policy, "driving_rest_policy", None)
        overnight_vnd = (
            int(getattr(rest_policy, "overnight_allowance_vnd", 0) or 0)
            if rest_policy is not None and bool(getattr(rest_policy, "enabled", False))
            else 0
        )
        monthly_mins = max(1, int(getattr(policy, "monthly_working_minutes", 10_560) or 10_560))
        rate = (
            int(getattr(best, "trip_base_pay_vnd", 0) or 0),
            int(getattr(best, "per_km_pay_vnd", 0) or 0),
            overnight_vnd,
            float(int(getattr(best, "fixed_salary_monthly_vnd", 0) or 0)) / monthly_mins,
        )
        cache[v_idx] = rate
        return rate

    def _evaluate_plan_cost(
        self, routes_stops: List[List[ScheduledStop]], unassigned_ids: List[str]
    ) -> Tuple[int, int, float]:
        penalized, economic, distance, _ = self._plan_cost_components(routes_stops, unassigned_ids)
        return penalized, economic, distance

    def _plan_cost_components(
        self, routes_stops: List[List[ScheduledStop]], unassigned_ids: List[str]
    ) -> Tuple[int, int, float, Optional[int]]:
        """Return the existing ranking costs and a separate route-only estimate for progress."""
        total_economic = 0
        total_km = 0.0
        req = getattr(self, "request", None)
        distances = (
            materialize_road_matrix(req.distance_matrix_meters)
            if req is not None and getattr(req, "distance_matrix_meters", None) is not None
            else None
        )
        durations = (
            materialize_road_matrix(req.duration_matrix_seconds)
            if req is not None and getattr(req, "duration_matrix_seconds", None) is not None
            else None
        )
        toll_matrix = getattr(req, "toll_matrix_vnd", None) if req is not None else None
        end_indices = getattr(self, "_end_node_index_by_vehicle", None)
        order_by_id = getattr(self, "order_by_id", {})
        order_weights = getattr(self, "_order_weight_by_id", {})
        detour_fixed = int(getattr(self.policy, "cargo_detour_fixed_vnd_per_km", 500) or 0)
        detour_rate = float(getattr(self.policy, "cargo_detour_value_rate_per_km", 0.00001) or 0.0)
        fuel_price = self.policy.fuel_price_per_liter_vnd
        late_mode = getattr(self.policy, "late_delivery_penalty_mode", "NONE")
        can_walk_matrix = (
            distances is not None
            and durations is not None
            and hasattr(self, "_stop_node_index")
            and hasattr(self, "order_node_indices")
        )

        for v_idx, stops in enumerate(routes_stops):
            if not stops:
                continue
            v = self.vehicles[v_idx]
            surcharge_pct = float(getattr(v, "load_fuel_surcharge_percent_at_full_payload", 0.0) or 0.0)
            payload_cap = max(1.0, float(v.payload_limit_kg))
            consumption_per_m = float(v.fuel_consumption_liters_per_100_km) / 100_000.0
            fixed_cost = v.fixed_operating_cost_vnd

            if not can_walk_matrix:
                dist_km = self._calc_route_distance_km(v_idx, stops)
                total_km += dist_km
                liters = (v.fuel_consumption_liters_per_100_km / 100.0) * dist_km
                fuel_cost = round(liters * fuel_price)
                onboard_weight = 0.0
                load_fuel_surcharge = 0
                for st in stops:
                    oid = getattr(st, "allocation_id", None) or getattr(st, "order_id", None)
                    ord_pair = order_by_id.get(oid) if oid else None
                    if ord_pair:
                        if getattr(st, "stop_type", "") == "PICKUP":
                            onboard_weight += ord_pair.total_weight_kg
                        elif getattr(st, "stop_type", "") == "DELIVERY":
                            onboard_weight = max(0.0, onboard_weight - ord_pair.total_weight_kg)
                    load_ratio = min(1.0, max(0.0, onboard_weight / payload_cap))
                    load_fuel_surcharge += round(
                        fuel_cost * (surcharge_pct / 100.0) * load_ratio / max(1, len(stops))
                    )
                driver_est = 150_000 + round(1_200 * dist_km)
                total_economic += (fuel_cost + load_fuel_surcharge + fixed_cost + driver_est)
                continue

            # Exact leg-by-leg distance, load-weighted fuel surcharge, detour holding & toll metrics.
            prev_node = v_idx
            route_dist_m = 0.0
            route_dur_sec = 0.0
            first_leg_dur = 0.0
            return_dur = 0.0
            base_fuel_liters = 0.0
            surcharge_liters = 0.0
            onboard_weight = 0.0
            raw_toll_vnd = 0.0
            late_penalty = 0
            pickup_dist_m: Dict[str, float] = {}
            delivery_dist_m: Dict[str, float] = {}
            pickup_node_idx: Dict[str, int] = {}
            delivery_node_idx: Dict[str, int] = {}
            has_scheduled_times = False
            n_dist = len(distances)
            n_dur = len(durations)
            n_toll = len(toll_matrix) if toll_matrix is not None else 0

            for idx_st, st in enumerate(stops):
                cur_node = self._stop_node_index(st)
                if cur_node is None or prev_node >= n_dist or cur_node >= len(distances[prev_node]):
                    route_dist_m = float("inf")
                    break
                leg_m = float(distances[prev_node][cur_node])
                leg_s = (
                    float(durations[prev_node][cur_node])
                    if prev_node < n_dur and cur_node < len(durations[prev_node])
                    else 0.0
                )
                if idx_st == 0:
                    first_leg_dur = leg_s
                route_dist_m += leg_m
                route_dur_sec += leg_s
                leg_liters = leg_m * consumption_per_m
                base_fuel_liters += leg_liters
                if surcharge_pct > 0.0 and onboard_weight > 0.0:
                    load_ratio = min(1.0, max(0.0, onboard_weight / payload_cap))
                    surcharge_liters += leg_liters * (surcharge_pct / 100.0) * load_ratio
                if toll_matrix is not None and prev_node < n_toll and cur_node < len(toll_matrix[prev_node]):
                    raw_toll_vnd += float(toll_matrix[prev_node][cur_node])

                oid = getattr(st, "allocation_id", None) or getattr(st, "order_id", None)
                w = order_weights.get(oid) if oid else None
                if w is None and oid and oid in order_by_id:
                    w = order_by_id[oid].total_weight_kg
                st_type = getattr(st, "stop_type", "")
                arr_sec = int(getattr(st, "arrival_time_sec", 0) or 0)
                dep_sec = int(getattr(st, "departure_time_sec", 0) or 0)
                if arr_sec > 0 or dep_sec > 0:
                    has_scheduled_times = True
                if st_type == "PICKUP":
                    if w:
                        onboard_weight += w
                    if oid:
                        pickup_dist_m.setdefault(oid, route_dist_m)
                        pickup_node_idx.setdefault(oid, cur_node)
                elif st_type == "DELIVERY":
                    if w:
                        onboard_weight = max(0.0, onboard_weight - w)
                    if oid:
                        delivery_dist_m[oid] = route_dist_m
                        delivery_node_idx[oid] = cur_node
                        if late_mode != "NONE" and arr_sec > 0 and oid in order_by_id:
                            late_penalty += calculate_late_delivery_penalty(
                                order_by_id[oid], arr_sec, self.policy
                            )
                prev_node = cur_node

            if route_dist_m == float("inf"):
                total_km += float("inf")
                total_economic += 10_000_000_000
                continue

            end_node = end_indices[v_idx] if end_indices is not None and v_idx < len(end_indices) else v_idx
            if end_node is not None and prev_node < n_dist and end_node < len(distances[prev_node]):
                ret_m = float(distances[prev_node][end_node])
                return_dur = (
                    float(durations[prev_node][end_node])
                    if prev_node < n_dur and end_node < len(durations[prev_node])
                    else 0.0
                )
                route_dist_m += ret_m
                route_dur_sec += return_dur
                ret_liters = ret_m * consumption_per_m
                base_fuel_liters += ret_liters
                if surcharge_pct > 0.0 and onboard_weight > 0.0:
                    load_ratio = min(1.0, max(0.0, onboard_weight / payload_cap))
                    surcharge_liters += ret_liters * (surcharge_pct / 100.0) * load_ratio
                if toll_matrix is not None and prev_node < n_toll and end_node < len(toll_matrix[prev_node]):
                    raw_toll_vnd += float(toll_matrix[prev_node][end_node])

            dist_km = route_dist_m / 1000.0
            total_km += dist_km
            fuel_cost = round(base_fuel_liters * fuel_price)
            load_fuel_surcharge = round(surcharge_liters * fuel_price)

            holding_cost = 0
            if detour_fixed > 0 or detour_rate > 0.0:
                for oid, d_dist_m in delivery_dist_m.items():
                    ord_pair = order_by_id.get(oid)
                    if ord_pair is None:
                        continue
                    onboard_km = max(0.0, (d_dist_m - pickup_dist_m.get(oid, 0.0)) / 1000.0)
                    p_node = pickup_node_idx.get(oid)
                    d_node = delivery_node_idx.get(oid)
                    direct_km = (
                        float(ord_pair.direct_distance_km)
                        if getattr(ord_pair, "direct_distance_km", None) and float(ord_pair.direct_distance_km) > 0
                        else (
                            float(distances[p_node][d_node]) / 1000.0
                            if p_node is not None and d_node is not None and p_node < n_dist and d_node < len(distances[p_node])
                            else 0.0
                        )
                    )
                    holding_cost += compute_order_detour_holding_cost_vnd(
                        onboard_km=onboard_km,
                        direct_km=direct_km,
                        order_value_vnd=float(getattr(ord_pair, "order_value_vnd", 0) or 0),
                        fixed_vnd_per_km=detour_fixed,
                        value_rate_per_km=detour_rate,
                    )

            toll_cost_vnd = (
                max(0, round(raw_toll_vnd * float(getattr(v, "toll_factor", 1.0) or 1.0)))
                if toll_matrix is not None
                else 0
            )

            rate = self._driver_rate_floor_for_vehicle(v_idx)
            if rate is not None:
                trip_base, per_km, overnight_unit, fixed_per_min = rate
                if has_scheduled_times:
                    route_start_sec = max(
                        float(v.available_start_sec),
                        float(stops[0].arrival_time_sec) - first_leg_dur,
                    )
                    route_end_sec = max(
                        route_start_sec,
                        float(stops[-1].departure_time_sec) + return_dur,
                    )
                    dur_minutes = max(0.0, (route_end_sec - route_start_sec) / 60.0)
                else:
                    svc_est_sec = len(stops) * 900.0
                    dur_minutes = (route_dur_sec + svc_est_sec) / 60.0
                driver_est = (
                    round(fixed_per_min * dur_minutes)
                    + trip_base
                    + round(per_km * round(dist_km, 2))
                )
                overnight_est = (
                    max(0, self._route_span_day(v_idx, stops) - (v.service_day_index + 1))
                    * overnight_unit
                    if overnight_unit > 0
                    else 0
                )
            else:
                driver_est = 150_000 + round(1_200 * dist_km)
                overnight_est = 0

            total_economic += (
                fuel_cost
                + load_fuel_surcharge
                + holding_cost
                + fixed_cost
                + driver_est
                + toll_cost_vnd
                + overnight_est
                + late_penalty
            )

        obj_req = getattr(self, "objective_request", getattr(self, "request", None))
        span = max(
            (
                self._route_span_day(v_idx, stops)
                for v_idx, stops in enumerate(routes_stops)
                if stops
            ),
            default=0,
        )
        if span > 1 and obj_req is not None:
            total_economic += max(
                0,
                calendar_salary_for_span(obj_req, span)
                - calendar_salary_for_span(obj_req, 1),
            )
        if obj_req is not None and self.policy.late_delivery_penalty_mode == "NONE":
            total_economic += operational_late_penalty_for_stops(
                obj_req,
                routes_stops,
                order_by_id=self.order_by_id,
            )
        out_region_penalty = int(getattr(self.policy, "out_of_region_order_penalty_vnd", 250_000) or 0)
        out_region_guidance = 0
        region_ctx = getattr(self, "_region_ctx", None)
        if region_ctx is not None and region_ctx.has_multi_region and out_region_penalty > 0:
            _, out_region_guidance = out_of_region_order_metrics(
                region_ctx,
                [(v_idx, stops) for v_idx, stops in enumerate(routes_stops) if stops],
                self.order_by_id,
                out_region_penalty,
                node_id_to_index=getattr(self, "_loc_node_map", None),
            )
        # Infeasible legs have a search penalty, not an operating cost; keep late penalties included.
        operating_cost = total_economic if math.isfinite(total_km) else None

        penalized = (
            total_economic
            + out_region_guidance
            + len(unassigned_ids) * self.policy.unassigned_order_penalty_vnd
        )
        return penalized, total_economic, total_km, operating_cost

    def _order_allows_vehicle(self, order: OrderPair, vehicle: FleetVehicle) -> bool:
        """Enforces allowlist, thermal mode, warehouse truck limits & lift gear."""
        return is_order_compatible_with_vehicle_and_warehouses(order, vehicle)

    def _vehicle_has_compatible_driver(self, vehicle: FleetVehicle) -> bool:
        return any(
            is_driver_compatible_with_vehicle(driver, vehicle)
            for driver in self.drivers
        )

    def _compat_day_driver_data(self):
        sig = (len(self.drivers), len(self.vehicles), id(is_driver_compatible_with_vehicle))
        if getattr(self, "_driver_compat_cache_sig", None) == sig:
            return self._day_drivers_count_map, self._compat_day_driver_pos_by_v_idx
        drivers_by_day: Dict[int, List] = {}
        for driver in self.drivers:
            drivers_by_day.setdefault(getattr(driver, "service_day_index", 0), []).append(driver)
        self._day_drivers_by_day = drivers_by_day
        self._day_drivers_count_map = {day: len(ds) for day, ds in drivers_by_day.items()}
        self._day_driver_ends_map = {
            day: tuple(getattr(d, "available_end_sec", None) for d in ds)
            for day, ds in drivers_by_day.items()
        }
        self._day_driver_phys_map = {
            day: tuple(str(getattr(d, "source_driver_id", None) or d.id) for d in ds)
            for day, ds in drivers_by_day.items()
        }
        self._compat_day_driver_pos_by_v_idx = [
            tuple(
                d_idx
                for d_idx, driver in enumerate(drivers_by_day.get(v.service_day_index, ()))
                if is_driver_compatible_with_vehicle(driver, v)
            )
            for v in self.vehicles
        ]
        self._driver_compat_cache_sig = sig
        return self._day_drivers_count_map, self._compat_day_driver_pos_by_v_idx

    def _route_span_and_drive(
        self,
        v_idx: int,
        stops: Sequence[ScheduledStop],
    ) -> Optional[Tuple[int, int, int]]:
        """Return cached (jit_start_sec, route_end_sec, total_driving_sec) for stops on v_idx."""
        if not stops:
            return None
        sig = tuple(
            (st.allocation_id or st.order_id or "", st.stop_type)
            for st in stops
            if st.allocation_id or st.order_id
        )
        cache_key = (v_idx, sig)
        cached = self._route_span_cache.get(cache_key, _CACHE_MISS)
        if cached is not _CACHE_MISS:
            return cached  # type: ignore[return-value]
        timeline = self._schedule_stops_detailed(v_idx, list(stops), apply_jit_start=True)
        if timeline is None:
            self._route_span_cache[cache_key] = None
            return None
        return self._route_span_cache.get(cache_key)

    def _route_span_day(
        self,
        v_idx: int,
        stops: Sequence[ScheduledStop],
    ) -> int:
        """Return 1-based horizon day reached by stops on v_idx (including overnight/end depot)."""
        if not stops:
            return 0
        day_span = self.vehicles[v_idx].service_day_index + 1
        span = self._route_span_and_drive(v_idx, stops)
        if span is not None:
            return max(day_span, 1 + (max(0, int(span[1]) - 1) // 86_400))
        last_dep = int(getattr(stops[-1], "departure_time_sec", 0) or 0)
        return max(day_span, 1 + (max(0, last_dep - 1) // 86_400)) if last_dep > 0 else day_span

    def _has_physical_vehicle_conflict(
        self,
        routes_stops: Sequence[Sequence[ScheduledStop]],
        candidate_v_idx: int,
        cand_start_sec: int,
        cand_end_sec: int,
        *,
        vacated_v_indices: Optional[Set[int]] = None,
        additional_updates: Optional[Dict[int, Sequence[ScheduledStop]]] = None,
    ) -> bool:
        """Check same-day slot reuse and cross-day time overlap on the same physical vehicle."""
        cand_v = self.vehicles[candidate_v_idx]
        cand_day = cand_v.service_day_index
        phys_id = self._phys_vehicle_id_by_idx[candidate_v_idx]
        vacated = vacated_v_indices or set()
        for other_idx in self._phys_vehicle_slots.get(phys_id, ()):
            if other_idx == candidate_v_idx or other_idx in vacated:
                continue
            other_stops = (
                additional_updates[other_idx]
                if additional_updates and other_idx in additional_updates
                else routes_stops[other_idx]
            )
            if not other_stops:
                continue
            if self.vehicles[other_idx].service_day_index == cand_day:
                return True
            other_span = self._route_span_and_drive(other_idx, other_stops)
            if other_span is None:
                continue
            other_start, other_end, _ = other_span
            if cand_start_sec < other_end and other_start < cand_end_sec:
                return True
        return False

    def _vehicle_indices_coverable_by_drivers(
        self,
        day_index: int,
        vehicle_indices: Sequence[int],
        *,
        route_end_by_v_idx: Optional[Dict[int, int]] = None,
        blocked_phys_drivers: Optional[Set[str]] = None,
    ) -> bool:
        """Verify 1-to-1 driver cover for all active routes on a service day."""
        unique_v_indices = list(dict.fromkeys(vehicle_indices))
        if not unique_v_indices:
            return True
        if len(unique_v_indices) == 1 and route_end_by_v_idx is None and not blocked_phys_drivers:
            return self._vehicle_has_compatible_driver(self.vehicles[unique_v_indices[0]])
        day_driver_counts, compat_by_v = self._compat_day_driver_data()
        n_day_drivers = day_driver_counts.get(day_index, 0)
        if n_day_drivers < len(unique_v_indices):
            return False
        day_ends = self._day_driver_ends_map.get(day_index, ())
        day_phys = self._day_driver_phys_map.get(day_index, ())
        adj: List[Tuple[int, ...]] = []
        for v_idx in unique_v_indices:
            compat = compat_by_v[v_idx]
            if route_end_by_v_idx is not None or blocked_phys_drivers:
                r_end = route_end_by_v_idx.get(v_idx) if route_end_by_v_idx else None
                filtered = tuple(
                    d_idx
                    for d_idx in compat
                    if (
                        r_end is None
                        or day_ends[d_idx] is None
                        or int(r_end) <= int(day_ends[d_idx])
                    )
                    and (not blocked_phys_drivers or day_phys[d_idx] not in blocked_phys_drivers)
                )
                compat = filtered
            if not compat:
                return False
            adj.append(compat)
        if all(len(c) >= len(unique_v_indices) for c in adj):
            return True
        order = sorted(range(len(unique_v_indices)), key=lambda i: len(adj[i]))
        driver_owner = [-1] * n_day_drivers

        def augment(pos: int, visited: Set[int]) -> bool:
            for d_idx in adj[pos]:
                if d_idx in visited:
                    continue
                visited.add(d_idx)
                prev = driver_owner[d_idx]
                if prev == -1 or augment(prev, visited):
                    driver_owner[d_idx] = pos
                    return True
            return False

        return all(augment(pos, set()) for pos in order)

    def _can_activate_vehicle(
        self,
        routes_stops: Sequence[Sequence[ScheduledStop]],
        candidate_v_idx: int,
        vacated_v_indices: Optional[Set[int]] = None,
    ) -> bool:
        """Check single-driver compatibility, same-day fleet driver cover and physical truck overlap."""
        candidate_v = self.vehicles[candidate_v_idx]
        if not self._vehicle_has_compatible_driver(candidate_v):
            return False
        day_index = candidate_v.service_day_index
        vacated = vacated_v_indices or set()
        phys_id = self._phys_vehicle_id_by_idx[candidate_v_idx]
        for other_idx in self._phys_vehicle_slots.get(phys_id, ()):
            if other_idx == candidate_v_idx or other_idx in vacated or not routes_stops[other_idx]:
                continue
            if self.vehicles[other_idx].service_day_index == day_index:
                return False
            other_span = self._route_span_and_drive(other_idx, routes_stops[other_idx])
            if other_span is not None:
                o_start, o_end, _ = other_span
                if (
                    candidate_v.available_start_sec < o_end
                    and o_start < candidate_v.available_start_sec + 1
                    and candidate_v.available_end_sec <= o_end
                ):
                    return False
        day_active = [
            idx
            for idx, route in enumerate(routes_stops)
            if route
            and idx not in vacated
            and self.vehicles[idx].service_day_index == day_index
        ]
        if candidate_v_idx not in day_active:
            day_active.append(candidate_v_idx)
        return self._vehicle_indices_coverable_by_drivers(day_index, day_active)

    def _check_multi_day_driver_matching(
        self,
        active_by_day: Dict[int, List[Tuple[int, int, int, int, float]]],
        rest_gap: int,
        max_weekly_driving: Optional[int],
        split_driving: Optional[Dict[int, Dict[int, int]]] = None,
    ) -> bool:
        """Verify day-by-day bipartite driver matching matching DriverMatcher constraints."""
        if not self.drivers:
            return True
        import numpy as np
        from scipy.optimize import linear_sum_assignment

        INF_PENALTY = 10**15
        self._compat_day_driver_data()
        _, compat_by_v = self._compat_day_driver_data()
        compat_sets = [set(c) for c in compat_by_v]
        monthly_mins = max(1, int(getattr(self.policy, "monthly_working_minutes", 10560) or 10560))

        driver_intervals: Dict[str, List[Tuple[int, int]]] = {}
        origin = calendar_week_origin(self.drivers)
        driver_weekly_driving = driver_week_totals(self.drivers, origin) if max_weekly_driving is not None else {}
        by_vehicle = dict(split_driving or {})

        for day in sorted(active_by_day):
            day_entries = active_by_day[day]
            if not day_entries:
                continue
            day_drivers = self._day_drivers_by_day.get(day, ())
            n_r = len(day_entries)
            n_d = len(day_drivers)
            if n_d < n_r:
                return False
            day_ends = self._day_driver_ends_map[day]
            day_phys = self._day_driver_phys_map[day]

            cost_matrix = np.full((n_r, n_d), INF_PENALTY, dtype=np.int64)
            for r_pos, (v_idx, r_start, r_end, r_drive, dist_km) in enumerate(day_entries):
                dur_min = round((r_end - r_start) / 60.0, 1)
                v_compat = compat_sets[v_idx]
                if max_weekly_driving is not None and v_idx not in by_vehicle:
                    by_vehicle[v_idx] = calendar_week_totals([], origin, [(r_start, r_end, r_drive)])
                for d_pos in v_compat:
                    d_end = day_ends[d_pos]
                    if d_end is not None and r_end > d_end:
                        continue
                    phys_drv = day_phys[d_pos]
                    ivs = driver_intervals.get(phys_drv)
                    if ivs and any(r_start < p_e + rest_gap and p_s < r_end + rest_gap for p_s, p_e in ivs):
                        continue
                    if max_weekly_driving is not None:
                        if any(driver_weekly_driving.get((phys_drv, week), 0) + seconds > max_weekly_driving
                               for week, seconds in by_vehicle[v_idx].items()):
                            continue
                    drv = day_drivers[d_pos]
                    fixed_alloc = round(drv.fixed_salary_monthly_vnd * dur_min / monthly_mins)
                    trip_pay = drv.trip_base_pay_vnd + round(drv.per_km_pay_vnd * dist_km)
                    cost_matrix[r_pos, d_pos] = fixed_alloc + trip_pay

            row_ind, col_ind = linear_sum_assignment(cost_matrix)
            if len(row_ind) != n_r or any(
                cost_matrix[r_i, c_j] >= INF_PENALTY for r_i, c_j in zip(row_ind, col_ind)
            ):
                return False

            if len(active_by_day) > 1 or max_weekly_driving is not None:
                for r_i, c_j in zip(row_ind, col_ind):
                    _v, r_start, r_end, r_drive, _km = day_entries[r_i]
                    phys_drv = day_phys[c_j]
                    driver_intervals.setdefault(phys_drv, []).append((r_start, r_end))
                    if max_weekly_driving is not None:
                        for week, seconds in by_vehicle[_v].items():
                            w_key = (phys_drv, week)
                            driver_weekly_driving[w_key] = driver_weekly_driving.get(w_key, 0) + seconds

        return True

    def _can_accept_vehicle_route_resources(
        self,
        routes_stops: Sequence[Sequence[ScheduledStop]],
        candidate_v_idx: int,
        cand_stops: Sequence[ScheduledStop],
        *,
        cand_start: Optional[int] = None,
        cand_end: Optional[int] = None,
        cand_drive: Optional[int] = None,
        vacated_v_indices: Optional[Set[int]] = None,
        additional_updates: Optional[Dict[int, Sequence[ScheduledStop]]] = None,
    ) -> bool:
        """Guard against physical truck cross-day overlap and DriverMatcher shift/license overflow."""
        vacated = vacated_v_indices or set()
        if cand_stops:
            if cand_start is None or cand_end is None or cand_drive is None:
                span = self._route_span_and_drive(candidate_v_idx, cand_stops)
                if span is None:
                    return False
                cand_start, cand_end, cand_drive = span
            if self._has_physical_vehicle_conflict(
                routes_stops,
                candidate_v_idx,
                cand_start,
                cand_end,
                vacated_v_indices=vacated,
                additional_updates=additional_updates,
            ):
                return False

        if additional_updates:
            for upd_idx, upd_stops in additional_updates.items():
                if not upd_stops or upd_idx in vacated:
                    continue
                upd_span = self._route_span_and_drive(upd_idx, upd_stops)
                if upd_span is None:
                    return False
                # Verify against candidate_v_idx and remaining routes.
                combined_extra = dict(additional_updates)
                if cand_stops:
                    combined_extra[candidate_v_idx] = cand_stops
                if self._has_physical_vehicle_conflict(
                    routes_stops,
                    upd_idx,
                    upd_span[0],
                    upd_span[1],
                    vacated_v_indices=vacated,
                    additional_updates=combined_extra,
                ):
                    return False

        if not self.drivers:
            return True

        cand_day = self.vehicles[candidate_v_idx].service_day_index
        rest_gap, max_weekly_driving = resolve_rest_policy_limits(
            getattr(self.policy, "driving_rest_policy", None)
        )

        active_spans: List[Tuple[int, int, int, int, int, float]] = []
        active_by_day: Dict[int, List[Tuple[int, int, int, int, float]]] = {}
        day_end_map: Dict[int, int] = {}
        has_cross_day_driver_overlap = max_weekly_driving is not None
        day_bounds: Dict[int, List[int]] = {}

        for v_idx in range(len(self.vehicles)):
            if v_idx == candidate_v_idx:
                stops = cand_stops
                span = (cand_start, cand_end, cand_drive) if cand_stops else None
            elif v_idx in vacated:
                continue
            elif additional_updates and v_idx in additional_updates:
                stops = additional_updates[v_idx]
                span = self._route_span_and_drive(v_idx, stops) if stops else None
            else:
                stops = routes_stops[v_idx]
                span = self._route_span_and_drive(v_idx, stops) if stops else None
            if not stops or span is None:
                continue
            s_sec, e_sec, d_sec = span
            v_day = self.vehicles[v_idx].service_day_index
            entry = (v_idx, s_sec, e_sec, d_sec, 0.0)
            active_by_day.setdefault(v_day, []).append(entry)
            active_spans.append((v_day, *entry))
            if v_day == cand_day:
                day_end_map[v_idx] = e_sec
            b = day_bounds.get(v_day)
            if b is None:
                day_bounds[v_day] = [s_sec, e_sec]
            else:
                if s_sec < b[0]:
                    b[0] = s_sec
                if e_sec > b[1]:
                    b[1] = e_sec

        if cand_day in day_end_map:
            if not self._vehicle_indices_coverable_by_drivers(
                cand_day,
                list(day_end_map.keys()),
                route_end_by_v_idx=day_end_map,
            ):
                return False

        if not has_cross_day_driver_overlap and len(day_bounds) > 1:
            sorted_d = sorted(day_bounds)
            for idx_d in range(len(sorted_d) - 1):
                da = sorted_d[idx_d]
                db = sorted_d[idx_d + 1]
                if day_bounds[da][1] + rest_gap > day_bounds[db][0]:
                    has_cross_day_driver_overlap = True
                    break

        if not has_cross_day_driver_overlap:
            return True

        # Recompute exact distances only when cross-day linear_sum_assignment needs exact tie-breaking.
        from types import SimpleNamespace

        exact_by_day: Dict[int, List[Tuple[int, int, int, int, float]]] = {}
        split_driving: Dict[int, Dict[int, int]] = {}
        origin = calendar_week_origin(self.drivers)
        for v_day, v_idx, s_sec, e_sec, d_sec, _ in active_spans:
            stops = (
                cand_stops
                if v_idx == candidate_v_idx
                else (additional_updates[v_idx] if additional_updates and v_idx in additional_updates else routes_stops[v_idx])
            )
            dist_km = round(self._calc_route_distance_km(v_idx, list(stops)), 2)
            if max_weekly_driving is not None and (s_sec - origin) // WEEK_SEC != (e_sec - 1 - origin) // WEEK_SEC:
                timeline = self._schedule_stops_detailed(v_idx, list(stops), apply_jit_start=True)
                if timeline is None:
                    return False
                split_driving[v_idx] = route_week_totals(SimpleNamespace(
                    start_time_sec=timeline.route_start_sec, end_time_sec=timeline.route_end_sec,
                    stops=timeline.scheduled_stops, return_travel_time_sec=timeline.return_travel_time_sec,
                    rest_breaks=timeline.rest_breaks, total_driving_sec=timeline.total_driving_sec,
                ), origin)
            exact_by_day.setdefault(v_day, []).append((v_idx, s_sec, e_sec, d_sec, dist_km))
        return self._check_multi_day_driver_matching(
            exact_by_day, rest_gap, max_weekly_driving, split_driving
        )

    def _can_insert_order(
        self,
        v_idx: int,
        current_stops: List[ScheduledStop],
        order: OrderPair,
        p_pos: int,
        d_pos: int,
        check_packing: bool = True,
    ) -> Tuple[bool, List[ScheduledStop]]:
        v = self.vehicles[v_idx]

        # Check vehicle restriction
        if not self._order_allows_vehicle(order, v):
            return False, []
        if not self._vehicle_has_compatible_driver(v):
            return False, []

        p_stop = ScheduledStop(
            sequence=0,
            stop_type="PICKUP",
            location_id=order.pickup_location.id,
            location_name=order.pickup_location.name,
            order_id=order.id,
            allocation_id=order.id,
            latitude=order.pickup_location.latitude,
            longitude=order.pickup_location.longitude,
            arrival_time_sec=0,
            departure_time_sec=0,
            service_time_sec=order.service_seconds("PICKUP"),
            items_loaded=[it.id for it in order.items],
            items_unloaded=[],
        )
        d_stop = ScheduledStop(
            sequence=0,
            stop_type="DELIVERY",
            location_id=order.delivery_location.id,
            location_name=order.delivery_location.name,
            order_id=order.id,
            allocation_id=order.id,
            latitude=order.delivery_location.latitude,
            longitude=order.delivery_location.longitude,
            arrival_time_sec=0,
            departure_time_sec=0,
            service_time_sec=order.service_seconds("DELIVERY"),
            items_loaded=[],
            items_unloaded=[it.id for it in order.items],
        )

        cand_stops = (
            current_stops[:p_pos]
            + [p_stop]
            + current_stops[p_pos : d_pos - 1]
            + [d_stop]
            + current_stops[d_pos - 1 :]
        )

        if route_stops_have_cargo_conflict(cand_stops, self.order_by_id):
            return False, []

        # 1. Capacity check along the route
        w = 0.0
        order_weights = self._order_weight_by_id
        for st in cand_stops:
            if st.stop_type == "PICKUP":
                w += order_weights.get(st.order_id, 0.0)
            elif st.stop_type == "DELIVERY":
                w -= order_weights.get(st.order_id, 0.0)
            st.current_weight_kg = w
            if w > v.payload_limit_kg + 0.01:
                return False, []

        # 2. Reject cheap temporal failures before the more expensive packing
        # check. Multi-day snapshots contain many vehicle-day copies that cannot
        # serve a given order, so the former order wasted most of the ALNS budget
        # packing routes that the schedule would reject immediately.
        if self._schedule_stops(v_idx, cand_stops) is None:
            return False, []

        # 3. Packing & LIFO door clearance check.
        if check_packing and not self._validate_stops_cached(v_idx, cand_stops):
            return False, []

        return True, cand_stops

    def _repair_greedy_insert(
        self,
        routes_stops: List[List[ScheduledStop]],
        unassigned_ids: List[str],
        start_time: Optional[float] = None,
        randomize: bool = True,
        deadline: Optional[float] = None,
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        still_unassigned = []
        orders_to_insert = [self.order_by_id[oid] for oid in unassigned_ids]
        if randomize:
            self.rng.shuffle(orders_to_insert)
        else:
            orders_to_insert.sort(
                key=lambda order: (
                    order.source_order_id or order.id,
                    -sum(item.weight_kg for item in order.items),
                    -sum(item.length_cm * item.width_cm for item in order.items),
                    (order.delivery_window_end_sec - order.pickup_window_start_sec),
                ),
            )

        effective_deadline = deadline
        if start_time is not None and self.time_limit_sec is not None:
            start_deadline = start_time + self.time_limit_sec
            effective_deadline = (
                min(effective_deadline, start_deadline)
                if effective_deadline is not None
                else start_deadline
            )

        for order_idx, order in enumerate(orders_to_insert):
            stopped_cb = getattr(self, "_is_stopped", None)
            if (callable(stopped_cb) and stopped_cb()) or (
                effective_deadline is not None and time.perf_counter() >= effective_deadline
            ):
                still_unassigned.extend(o.id for o in orders_to_insert[order_idx:])
                break

            best_incremental_cost = float("inf")
            best_v_idx: Optional[int] = None
            best_cand_stops: Optional[List[ScheduledStop]] = None
            checked_empty_types: Set[Tuple] = set()
            obj_req = getattr(self, "objective_request", getattr(self, "request", None))
            existing_span = max(
                (
                    self._route_span_day(idx, r)
                    for idx, r in enumerate(routes_stops)
                    if r
                ),
                default=0,
            )
            calendar_by_span = {
                existing_span: calendar_salary_for_span(obj_req, existing_span)
                if obj_req is not None
                else 0
            }

            timed_out = False
            for v_idx in range(len(self.vehicles)):
                stopped_cb = getattr(self, "_is_stopped", None)
                if (callable(stopped_cb) and stopped_cb()) or (
                    effective_deadline is not None and time.perf_counter() >= effective_deadline
                ):
                    timed_out = True
                    break
                curr_stops = routes_stops[v_idx]
                v = self.vehicles[v_idx]

                if not self._order_allows_vehicle(order, v):
                    continue
                span = max(existing_span, v.service_day_index + 1)
                if span not in calendar_by_span:
                    calendar_by_span[span] = (
                        calendar_salary_for_span(obj_req, span)
                        if obj_req is not None
                        else 0
                    )
                calendar_extension = (
                    calendar_by_span[span] - calendar_by_span[existing_span]
                )

                if len(curr_stops) == 0:
                    if (v.fixed_operating_cost_vnd + 150_000 + calendar_extension) >= best_incremental_cost:
                        continue
                    max_routes = getattr(self.request.policy, "max_routes_per_day", None)
                    if (
                        max_routes is not None
                        and sum(
                            1
                            for idx, stops in enumerate(routes_stops)
                            if stops and self.vehicles[idx].service_day_index == v.service_day_index
                        )
                        >= max_routes
                    ):
                        continue
                    if not self._can_activate_vehicle(routes_stops, v_idx):
                        continue
                    v_type = (
                        v.payload_limit_kg,
                        v.length_cm,
                        v.width_cm,
                        v.height_cm,
                        v.depot.id,
                        v.service_day_index,
                    )
                    if v_type in checked_empty_types:
                        continue
                    checked_empty_types.add(v_type)

                n = len(curr_stops)
                if n <= 12:
                    positions = [(i, j) for i in range(n + 1) for j in range(i + 1, n + 2)]
                else:
                    anchor_indices = sorted({0, n // 4, n // 2, (3 * n) // 4, max(0, n - 2), n})
                    pos_set = set()
                    for i in anchor_indices:
                        for j in [i + 1, (i + 1 + n) // 2, n + 1]:
                            if j > i and j <= n + 1:
                                pos_set.add((i, j))
                    pos_set.add((n, n + 1))
                    pos_set.add((0, n + 1))
                    positions = sorted(pos_set)

                base_dist = self._calc_route_distance_km(v_idx, curr_stops)
                base_op_late = (
                    operational_late_penalty_for_stops(
                        obj_req, (curr_stops,), order_by_id=self.order_by_id
                    )
                    if obj_req is not None and self.policy.late_delivery_penalty_mode == "NONE"
                    else 0
                )
                target_source = order.source_order_id or order.id
                shares_source_order = any(
                    (self.order_by_id[st.allocation_id or st.order_id].source_order_id or st.order_id) == target_source
                    for st in curr_stops
                    if (st.allocation_id or st.order_id) in self.order_by_id
                )

                for i, j in positions:
                    if effective_deadline is not None and time.perf_counter() >= effective_deadline:
                        timed_out = True
                        break
                    # Screen schedule and incremental cost before paying the
                    # expensive 3D packing check on non-competitive candidates.
                    feasible, cand_stops = self._can_insert_order(
                        v_idx, curr_stops, order, i, j, check_packing=False
                    )
                    if not feasible:
                        continue
                    cand_span = max(existing_span, self._route_span_day(v_idx, cand_stops))
                    if cand_span not in calendar_by_span:
                        calendar_by_span[cand_span] = (
                            calendar_salary_for_span(obj_req, cand_span)
                            if obj_req is not None
                            else 0
                        )
                    cand_cal_ext = calendar_by_span[cand_span] - calendar_by_span[existing_span]
                    cand_op_late_delta = (
                        operational_late_penalty_for_stops(
                            obj_req, (cand_stops,), order_by_id=self.order_by_id
                        )
                        - base_op_late
                        if obj_req is not None and self.policy.late_delivery_penalty_mode == "NONE"
                        else 0
                    )
                    cand_dist = self._calc_route_distance_km(v_idx, cand_stops)
                    inc_dist = cand_dist - base_dist

                    inc_fuel = (v.fuel_consumption_liters_per_100_km / 100.0) * inc_dist * self.policy.fuel_price_per_liter_vnd
                    inc_fixed = v.fixed_operating_cost_vnd if len(curr_stops) == 0 else 0
                    inc_driver = (150_000 if len(curr_stops) == 0 else 0) + round(1_200 * inc_dist)
                    inc_cost = inc_fuel + inc_fixed + inc_driver + cand_cal_ext + cand_op_late_delta
                    if shares_source_order:
                        inc_cost -= 50_000

                    if inc_cost >= best_incremental_cost:
                        continue
                    if not self._validate_stops_cached(v_idx, cand_stops):
                        continue
                    if not self._can_accept_vehicle_route_resources(
                        routes_stops, v_idx, cand_stops
                    ):
                        continue
                    best_incremental_cost = inc_cost
                    best_v_idx = v_idx
                    best_cand_stops = cand_stops
                if timed_out:
                    break

            if best_v_idx is not None and best_cand_stops is not None:
                routes_stops[best_v_idx] = best_cand_stops
            else:
                still_unassigned.append(order.id)
            if timed_out:
                still_unassigned.extend(o.id for o in orders_to_insert[order_idx + 1 :])
                break

        return routes_stops, still_unassigned

    def _destroy_random(
        self,
        routes_stops: List[List[ScheduledStop]],
        num_remove: int,
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        all_assigned = []
        for v_idx, stops in enumerate(routes_stops):
            for st in stops:
                if st.stop_type == "PICKUP" and st.order_id:
                    all_assigned.append((st.order_id, v_idx))

        if not all_assigned:
            return routes_stops, []

        remove_orders = {
            item[0]
            for item in self.rng.sample(
                all_assigned, min(num_remove, len(all_assigned))
            )
        }

        new_routes = []
        for stops in routes_stops:
            filtered = [s for s in stops if s.order_id not in remove_orders]
            new_routes.append(filtered)

        return new_routes, list(remove_orders)

    def _destroy_small_route(
        self, routes_stops: List[List[ScheduledStop]]
    ) -> Tuple[List[List[ScheduledStop]], List[str]]:
        active_routes = [(v_idx, stops) for v_idx, stops in enumerate(routes_stops) if stops]
        if len(active_routes) <= 1:
            return self._destroy_random(routes_stops, 2)

        active_routes.sort(key=lambda item: len({s.order_id for s in item[1] if s.order_id}))
        victim_v_idx, victim_stops = active_routes[0]

        removed_ids = list({s.order_id for s in victim_stops if s.order_id})
        new_routes = copy.deepcopy(routes_stops)
        new_routes[victim_v_idx] = []

        return new_routes, removed_ids

    def solve(self) -> FleetOptimizationResponse:
        start_time = time.perf_counter()

        # 1. Initial Feasible Solution
        current_routes: List[List[ScheduledStop]] = [[] for _ in self.vehicles]
        all_order_ids = [o.id for o in self.orders]
        current_routes, current_unassigned = self._repair_greedy_insert(
            current_routes, all_order_ids, start_time=None
        )

        best_routes = copy.deepcopy(current_routes)
        best_unassigned = list(current_unassigned)
        best_penalized, _, _ = self._evaluate_plan_cost(
            best_routes, best_unassigned
        )
        curr_penalized = best_penalized

        # 2. Simulated Annealing Optimization Loop
        temperature = 400_000.0
        cooling_rate = 0.95
        iteration = 0

        while iteration < self.max_iterations:
            if self.time_limit_sec is not None and time.perf_counter() - start_time >= self.time_limit_sec:
                break
            iteration += 1

            if self.rng.random() < 0.35 and any(r for r in current_routes):
                destroyed_routes, removed_ids = self._destroy_small_route(current_routes)
            else:
                num_remove = self.rng.randint(
                    1, max(1, min(3, len(self.orders) // 3))
                )
                destroyed_routes, removed_ids = self._destroy_random(
                    copy.deepcopy(current_routes), num_remove
                )

            pool = list(set(current_unassigned + removed_ids))

            repaired_routes, new_unassigned = self._repair_greedy_insert(
                destroyed_routes, pool, start_time=start_time
            )
            new_penalized, _, _ = self._evaluate_plan_cost(repaired_routes, new_unassigned)

            delta = new_penalized - curr_penalized
            if delta < 0 or (
                temperature > 1e-4
                and self.rng.random() < math.exp(-delta / max(1.0, temperature))
            ):
                current_routes = repaired_routes
                current_unassigned = new_unassigned
                curr_penalized = new_penalized

                if new_penalized < best_penalized:
                    best_penalized = new_penalized
                    best_routes = copy.deepcopy(repaired_routes)
                    best_unassigned = list(new_unassigned)

            temperature *= cooling_rate

        # 3. Post-process & Format Final Response
        return self._build_final_response(best_routes, best_unassigned)

    def _spatial_cargo_item(self, item_id: str) -> CargoItem:
        item = self.cargo_by_id[item_id]
        can_rotate = resolve_can_rotate(
            item,
            d11_default=True,
        )
        return item if item.can_rotate == can_rotate else item.model_copy(
            update={"can_rotate": can_rotate}
        )

    def _validate_spatial_actions(
        self,
        vehicle_index: int,
        actions: List[StopAction],
        max_time_seconds: Optional[float] = None,
    ) -> SpatialValidationResult:
        validator_kwargs: Dict[str, Any] = {"max_search_nodes": 20_000}
        if max_time_seconds is not None:
            validator_kwargs["max_time_seconds"] = max_time_seconds
        res = validate_stop_actions(
            self.request.demo_stacking,
            self.vehicles[vehicle_index],
            actions,
            **validator_kwargs,
        )
        return enforce_spatial_weight_balance_if_needed(
            self.request.demo_stacking, res, cost_policy=self.policy
        )

    @staticmethod
    def _join_direct_cycles(
        trips: List[OptimizedRoute], stops: List[ScheduledStop],
    ) -> Optional[SpatialValidationResult]:
        """Reuse this solve's audited layouts only at consecutive empty-truck boundaries."""
        if not trips or len(stops) != 2 * len(trips):
            return None
        states = []
        for index, trip in enumerate(trips):
            audit = trip.spatial_validation
            pair = stops[2 * index:2 * index + 2]
            if (not audit.is_valid or len(audit.step_states) != 2 or len(trip.stops) != 2
                    or audit.step_states[-1].placed_items
                    or [s.stop_type for s in pair] != ["PICKUP", "DELIVERY"]
                    or set(pair[0].items_loaded) != set(pair[1].items_unloaded)):
                return None
            for step, original, actual in zip(audit.step_states, trip.stops, pair):
                if (not step.is_valid or step.stop_id != actual.location_id
                        or original.allocation_id != actual.allocation_id
                        or original.items_loaded != actual.items_loaded
                        or original.items_unloaded != actual.items_unloaded):
                    return None
                states.append(step.model_copy(update={"step_index": len(states) + 1}))
        audits = [trip.spatial_validation for trip in trips]
        imbalance = [a.max_lateral_imbalance_percent for a in audits if a.max_lateral_imbalance_percent is not None]
        return SpatialValidationResult(
            is_valid=True, step_states=states, demo_stacking=audits[0].demo_stacking,
            max_weight_kg=max(a.max_weight_kg for a in audits),
            max_area_cm2=max(a.max_area_cm2 for a in audits),
            max_lateral_imbalance_percent=max(imbalance, default=None),
        )

    def _economic_nodes(self) -> List[Dict[str, Any]]:
        cached = getattr(self, "_cached_economic_nodes", None)
        if cached is not None:
            return cached
        nodes: List[Dict[str, Any]] = []
        for v in self.vehicles:
            nodes.append({"id": v.depot.id, "latitude": v.depot.latitude, "longitude": v.depot.longitude})
        for o in self.orders:
            nodes.append(
                {
                    "id": o.pickup_location.id,
                    "latitude": o.pickup_location.latitude,
                    "longitude": o.pickup_location.longitude,
                    "order": o,
                }
            )
            nodes.append(
                {
                    "id": o.delivery_location.id,
                    "latitude": o.delivery_location.latitude,
                    "longitude": o.delivery_location.longitude,
                    "order": o,
                }
            )
        self._cached_economic_nodes = nodes
        return nodes

    def _prepare_scheduled_route_with_timeline(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
    ) -> Tuple[
        Optional[
            Tuple[
                Tuple[FleetVehicle, List[ScheduledStop], List[StopAction], int, int, float, float, int],
                ScheduledTimelineResult,
            ]
        ],
        List[str],
        Optional[str],
    ]:
        """Validate vehicle allowance + schedule + format stops/actions with full timeline metadata."""
        v = self.vehicles[v_idx]
        route_order_ids = [
            stop.allocation_id or stop.order_id
            for stop in stops
            if stop.stop_type == "PICKUP" and (stop.allocation_id or stop.order_id)
        ]
        disallowed_order_ids = [
            order_id
            for order_id in set(route_order_ids)
            if order_id in self.order_by_id
            and not self._order_allows_vehicle(self.order_by_id[order_id], v)
        ]
        if disallowed_order_ids:
            return (
                None,
                disallowed_order_ids,
                f"Bộ tìm kiếm loại tuyến {v.plate_number} vì có đơn không cho phép xe vật lý hoặc không tương thích kho.",
            )
        if route_stops_have_cargo_conflict(stops, self.order_by_id):
            return (
                None,
                list(route_order_ids),
                f"Bộ tìm kiếm loại tuyến {v.plate_number} vì có hai nhóm hàng không được chở chung.",
            )

        timeline = self._schedule_stops_detailed(v_idx, stops, apply_jit_start=True)
        if timeline is None:
            return (
                None,
                list(route_order_ids),
                f"Bộ tìm kiếm loại tuyến {v.plate_number} vì không còn thỏa time window/ca xe/nghỉ lái khi kiểm tra cuối.",
            )

        scheduled_stops = timeline.scheduled_stops
        order_by_id = self.order_by_id
        curr_weight = 0.0
        formatted_stops: List[ScheduledStop] = []
        stop_actions: List[StopAction] = []

        for st in scheduled_stops:
            key_oid = st.allocation_id or st.order_id
            order_obj = order_by_id[key_oid]
            order_weight = sum(it.weight_kg for it in order_obj.items)
            if st.stop_type == "PICKUP":
                curr_weight += order_weight
            else:
                curr_weight = max(0.0, curr_weight - order_weight)

            f_stop = st.model_copy(
                update={
                    "order_id": order_obj.source_order_id or st.order_id,
                    "order_stop_id": (
                        order_obj.pickup_location.source_location_id
                        if st.stop_type == "PICKUP"
                        else order_obj.delivery_location.source_location_id
                    )
                    or st.order_stop_id
                    or st.location_id,
                    "current_weight_kg": round(curr_weight, 2),
                }
            )
            formatted_stops.append(f_stop)

            action_items_load = [
                self._spatial_cargo_item(item_id)
                for item_id in st.items_loaded
                if item_id in self.cargo_by_id
            ]
            stop_actions.append(
                StopAction(
                    stop_id=st.location_id,
                    sequence=st.sequence,
                    stop_type=st.stop_type,
                    address=st.location_name,
                    latitude=st.latitude,
                    longitude=st.longitude,
                    items_to_load=action_items_load,
                    items_to_unload=st.items_unloaded,
                )
            )

        route_dist_km = timeline.total_distance_meters / 1000.0
        route_start_sec = timeline.route_start_sec
        route_end_sec = timeline.route_end_sec
        return_travel_sec = timeline.return_travel_time_sec
        route_dur_min = round((route_end_sec - route_start_sec) / 60.0, 1)
        prepared = (
            v,
            formatted_stops,
            stop_actions,
            route_start_sec,
            route_end_sec,
            route_dist_km,
            route_dur_min,
            return_travel_sec,
        )
        return (prepared, timeline), [], None

    def _prepare_scheduled_route(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
    ) -> Tuple[
        Optional[Tuple[FleetVehicle, List[ScheduledStop], List[StopAction], int, int, float, float, int]],
        List[str],
        Optional[str],
    ]:
        """Validate vehicle allowance + schedule + format stops/actions for one route."""
        wrapped, failed_orders, fail_diag = self._prepare_scheduled_route_with_timeline(
            v_idx, stops
        )
        if wrapped is None:
            return None, failed_orders, fail_diag
        return wrapped[0], [], None

    def _finalize_optimized_route(
        self,
        v: FleetVehicle,
        formatted_stops: List[ScheduledStop],
        route_start_sec: int,
        route_end_sec: int,
        route_dist_km: float,
        route_dur_min: float,
        return_travel_sec: int,
        spatial_res: Optional[SpatialValidationResult],
        *,
        nodes: Optional[List[Dict[str, Any]]] = None,
        timeline: Optional[ScheduledTimelineResult] = None,
    ) -> OptimizedRoute:
        eco_nodes = nodes if nodes is not None else self._economic_nodes()
        order_by_id = self.order_by_id
        base_fuel, load_fuel, holding_cost, ton_km, ton_hrs = calculate_route_economic_metrics(
            self.request, eco_nodes, order_by_id, v, formatted_stops
        )
        fuel_cost = base_fuel + load_fuel
        late_penalty = sum(
            calculate_late_delivery_penalty(
                order_by_id[stop.allocation_id or stop.order_id],
                stop.arrival_time_sec,
                self.policy,
            )
            for stop in formatted_stops
            if stop.stop_type == "DELIVERY"
            and (stop.allocation_id or stop.order_id) in order_by_id
        )
        v_idx = next(
            (idx for idx, veh in enumerate(self.vehicles) if veh.id == v.id),
            None,
        )
        end_node_idx = (
            self._end_node_index_by_vehicle[v_idx]
            if v_idx is not None
            else None
        )
        toll_cost_vnd = (
            calculate_route_toll_vnd(
                getattr(self.request, "toll_matrix_vnd", None),
                v_idx,
                v,
                formatted_stops,
                self._stop_node_index,
                end_node_index=end_node_idx,
            )
            if v_idx is not None
            else 0
        )
        overnight_allowance_vnd = calculate_route_overnight_allowance_vnd(
            list(timeline.rest_breaks) if timeline is not None else (),
            getattr(self.policy, "driving_rest_policy", None),
        )
        step_balances = [
            st.weight_balance
            for st in (spatial_res.step_states if spatial_res is not None else ())
            if getattr(st, "weight_balance", None) is not None
        ]
        weight_balance_penalty_vnd = calculate_route_weight_balance_penalty_vnd(
            step_balances,
            self.policy,
            getattr(self.request, "demo_stacking", None),
        )
        total_driving_sec = (
            timeline.total_driving_sec
            if timeline is not None
            else (
                sum(int(getattr(st, "travel_time_sec", 0) or 0) for st in formatted_stops)
                + int(return_travel_sec or 0)
            )
        )
        cost_bd = RouteCostBreakdown(
            base_fuel_cost_vnd=base_fuel,
            load_fuel_surcharge_vnd=load_fuel,
            fuel_cost_vnd=fuel_cost,
            cargo_holding_cost_vnd=holding_cost,
            late_delivery_penalty_vnd=late_penalty,
            cargo_distance_ton_km=ton_km,
            cargo_time_ton_hours=ton_hrs,
            vehicle_fixed_cost_vnd=v.fixed_operating_cost_vnd,
            driver_fixed_salary_allocation_vnd=0,
            driver_trip_pay_vnd=0,
            toll_cost_vnd=toll_cost_vnd,
            overnight_allowance_vnd=overnight_allowance_vnd,
            weight_balance_penalty_vnd=weight_balance_penalty_vnd,
            total_cost_vnd=(
                fuel_cost
                + v.fixed_operating_cost_vnd
                + holding_cost
                + late_penalty
                + toll_cost_vnd
                + overnight_allowance_vnd
                + weight_balance_penalty_vnd
            ),
        )
        end_location = resolve_vehicle_end_location(v, formatted_stops, order_by_id)
        return OptimizedRoute(
            route_id=v.id,
            vehicle_id=v.source_vehicle_id or v.id,
            plate_number=v.plate_number,
            vehicle_length_cm=v.length_cm,
            vehicle_width_cm=v.width_cm,
            vehicle_height_cm=v.height_cm,
            service_day_index=v.service_day_index,
            start_time_sec=route_start_sec,
            end_time_sec=route_end_sec,
            total_distance_km=round(route_dist_km, 2),
            total_duration_minutes=route_dur_min,
            return_travel_time_sec=return_travel_sec,
            return_waiting_time_sec=(
                timeline.return_waiting_time_sec if timeline is not None else 0
            ),
            mandatory_rest_sec=(
                timeline.mandatory_rest_sec if timeline is not None else 0
            ),
            total_driving_sec=total_driving_sec,
            rest_breaks=list(timeline.rest_breaks) if timeline is not None else [],
            province_hops=list(timeline.province_hops) if timeline is not None else [],
            depot=v.depot,
            end_location=end_location,
            stops=formatted_stops,
            spatial_validation=spatial_res,
            cost=cost_bd,
        )

    def build_pool_route_stub(
        self, v_idx: int, stops: List[ScheduledStop]
    ) -> Optional[OptimizedRoute]:
        """Build a production-priced route stub without full SpatialValidator audit."""
        if not stops or v_idx < 0 or v_idx >= len(self.vehicles):
            return None
        wrapped, _unassigned, _diag = self._prepare_scheduled_route_with_timeline(v_idx, stops)
        if wrapped is None:
            return None
        prepared, timeline = wrapped
        (
            v,
            formatted_stops,
            _stop_actions,
            route_start_sec,
            route_end_sec,
            route_dist_km,
            route_dur_min,
            return_travel_sec,
        ) = prepared
        return self._finalize_optimized_route(
            v,
            formatted_stops,
            route_start_sec,
            route_end_sec,
            route_dist_km,
            route_dur_min,
            return_travel_sec,
            SpatialValidationResult(
                is_valid=False,
                violation_code="UNAUDITED_POOL_STUB",
                error_message="Tuyến ứng viên từ bể ALNS chưa audit 3D.",
                step_states=[],
            ),
            timeline=timeline,
        )

    def audit_pool_route_stub(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
        *,
        max_time_seconds: float = 0.8,
    ) -> Optional[OptimizedRoute]:
        """Run full production SpatialValidator audit on a single selected pool stub."""
        route, _ = self.audit_route_with_reason(v_idx, stops, max_time_seconds=max_time_seconds)
        return route

    def audit_route_timeline_with_reason(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
    ) -> Tuple[Optional[Tuple[Any, Any]], str]:
        """Validate vehicle allowance, cargo conflict, and 1D route timeline without 3D packing."""
        if not stops or v_idx < 0 or v_idx >= len(self.vehicles):
            return None, "invalid_route"
        wrapped, _unassigned, _diag = self._prepare_scheduled_route_with_timeline(v_idx, stops)
        if wrapped is None:
            if route_stops_have_cargo_conflict(stops, self.order_by_id):
                return None, "cargo_conflict"
            if any(
                (order := self.order_by_id.get(stop.allocation_id or stop.order_id or "")) is not None
                and not self._order_allows_vehicle(order, self.vehicles[v_idx])
                for stop in stops if stop.stop_type == "PICKUP"
            ):
                return None, "vehicle_or_warehouse"
            return None, "timeline"
        return wrapped, "valid"

    def audit_route_spatial_from_timeline(
        self,
        v_idx: int,
        wrapped: Tuple[Any, Any],
        *,
        max_time_seconds: float,
        cached_spatial: Optional[SpatialValidationResult] = None,
    ) -> Tuple[Optional[OptimizedRoute], str, Optional[SpatialValidationResult]]:
        """Run 3D spatial validation (or reuse a proven identical result) and finalize route."""
        if max_time_seconds <= 0 and cached_spatial is None:
            return None, "deadline", None
        prepared, timeline = wrapped
        (
            v,
            formatted_stops,
            stop_actions,
            route_start_sec,
            route_end_sec,
            route_dist_km,
            route_dur_min,
            return_travel_sec,
        ) = prepared
        spatial_res = (
            cached_spatial
            if cached_spatial is not None
            else self._validate_spatial_actions(
                v_idx, stop_actions, max_time_seconds=max_time_seconds
            )
        )
        if self.request.demo_stacking is not None:
            formatted_stops = sync_route_stacking_unloads(formatted_stops, spatial_res)
        if not spatial_res.is_valid:
            return None, spatial_res.violation_code or "packing", spatial_res
        return self._finalize_optimized_route(
            v,
            formatted_stops,
            route_start_sec,
            route_end_sec,
            route_dist_km,
            route_dur_min,
            return_travel_sec,
            spatial_res,
            timeline=timeline,
        ), "valid", spatial_res

    def audit_route_with_reason(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
        *,
        max_time_seconds: float,
    ) -> Tuple[Optional[OptimizedRoute], str]:
        """Audit a route and expose the failed phase for experiments."""
        if max_time_seconds <= 0:
            return None, "deadline"
        wrapped, reason = self.audit_route_timeline_with_reason(v_idx, stops)
        if wrapped is None:
            return None, reason
        route, final_reason, _ = self.audit_route_spatial_from_timeline(
            v_idx, wrapped, max_time_seconds=max_time_seconds
        )
        return route, final_reason

    @staticmethod
    def _approx_geo_meters(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
        avg_lat_rad = math.radians((lat1 + lat2) * 0.5)
        dy = (lat2 - lat1) * 111_320.0
        dx = (lon2 - lon1) * 111_320.0 * math.cos(avg_lat_rad)
        return math.hypot(dx, dy)

    def _salvage_pair_deadhead_m(
        self,
        distances: Optional[Sequence[Sequence[float]]],
        v_idx: int,
        order: OrderPair,
    ) -> float:
        """Estimate deadhead meters (depot -> pickup + delivery -> end location) for salvage."""
        p_node, d_node = self.order_node_indices[order.id]
        end_node = self._end_node_index_by_vehicle[v_idx]
        if (
            distances
            and v_idx < len(distances)
            and p_node < len(distances[v_idx])
        ):
            deadhead = float(distances[v_idx][p_node])
            if (
                end_node is not None
                and d_node < len(distances)
                and end_node < len(distances[d_node])
            ):
                deadhead += float(distances[d_node][end_node])
            return deadhead
        v = self.vehicles[v_idx]
        deadhead = self._approx_geo_meters(
            v.depot.latitude,
            v.depot.longitude,
            order.pickup_location.latitude,
            order.pickup_location.longitude,
        )
        end_loc = resolve_vehicle_end_location(v)
        if end_loc is not None:
            deadhead += self._approx_geo_meters(
                order.delivery_location.latitude,
                order.delivery_location.longitude,
                end_loc.latitude,
                end_loc.longitude,
            )
        return deadhead

    def _order_fits_vehicle_basic(self, order: OrderPair, vehicle: FleetVehicle) -> bool:
        """Fast capacity/dimension/compatibility screen for empty-vehicle salvage ranking."""
        if not self._order_allows_vehicle(order, vehicle):
            return False
        weight = sum(it.weight_kg for it in order.items)
        if weight > vehicle.payload_limit_kg + 1e-6:
            return False
        vol = sum(it.length_cm * it.width_cm * it.height_cm for it in order.items)
        veh_vol = vehicle.length_cm * vehicle.width_cm * vehicle.height_cm
        if vol > veh_vol + 1e-6:
            return False
        for it in order.items:
            if it.height_cm > vehicle.height_cm + 1e-6:
                return False
            fits_lwh = it.length_cm <= vehicle.length_cm + 1e-6 and it.width_cm <= vehicle.width_cm + 1e-6
            fits_wlh = it.width_cm <= vehicle.length_cm + 1e-6 and it.length_cm <= vehicle.width_cm + 1e-6
            if it.allowed_orientations is not None:
                allow_lwh = "LWH" in it.allowed_orientations
                allow_wlh = "WLH" in it.allowed_orientations
                if not ((allow_lwh and fits_lwh) or (allow_wlh and fits_wlh)):
                    return False
            elif it.can_rotate:
                if not (fits_lwh or fits_wlh):
                    return False
            elif not fits_lwh:
                return False
        return True

    def _is_vehicle_available_for_salvage(
        self,
        empty_v_idx: int,
        used_v_indices: Set[int],
        optimized_routes: Sequence[OptimizedRoute],
    ) -> bool:
        v = self.vehicles[empty_v_idx]
        if empty_v_idx in used_v_indices or not self._vehicle_has_compatible_driver(v):
            return False
        phys_id = v.source_vehicle_id or v.id
        rest_gap, _ = resolve_rest_policy_limits(
            getattr(self.policy, "driving_rest_policy", None)
        )
        if any(
            (
                r.vehicle_id == phys_id
                and (
                    r.service_day_index == v.service_day_index
                    or (
                        v.available_start_sec < r.end_time_sec + rest_gap
                        and r.start_time_sec < v.available_end_sec + rest_gap
                    )
                )
            )
            for r in optimized_routes
        ):
            return False
        max_routes = getattr(self.request.policy, "max_routes_per_day", None)
        if (
            max_routes is not None
            and sum(
                1
                for idx in used_v_indices
                if self.vehicles[idx].service_day_index == v.service_day_index
            )
            >= max_routes
        ):
            return False
        if not self._vehicle_indices_coverable_by_drivers(
            v.service_day_index,
            [
                idx
                for idx in used_v_indices
                if self.vehicles[idx].service_day_index == v.service_day_index
            ]
            + [empty_v_idx],
        ):
            return False
        return True

    def _rescue_spatial_failed_route(
        self,
        v_idx: int,
        stops: List[ScheduledStop],
        spatial_res: SpatialValidationResult,
        *,
        route_audit_deadline: Optional[float] = None,
    ) -> Optional[Tuple[Any, Any, SpatialValidationResult, List[str]]]:
        """Rescue multi-order routes failing 3D/LIFO checks by isolating blocking order(s)."""
        route_order_ids = list(
            dict.fromkeys(
                stop.allocation_id or stop.order_id
                for stop in stops
                if stop.stop_type == "PICKUP" and (stop.allocation_id or stop.order_id)
            )
        )
        if len(route_order_ids) < 2:
            return None

        err_text = (spatial_res.error_message or "").lower()
        rescue_cap = 1.2
        if route_audit_deadline is not None:
            rem_total = route_audit_deadline - time.perf_counter()
            if rem_total <= 0.12:
                return None
            rescue_cap = min(rescue_cap, max(0.12, rem_total * 0.45))
        rescue_deadline = time.perf_counter() + rescue_cap

        def _drop_priority(oid: str) -> Tuple[int, float, int]:
            order = self.order_by_id.get(oid)
            mentioned = 1 if (oid.lower() in err_text or (order and (order.order_number or "").lower() in err_text)) else 0
            weight = float(sum(it.weight_kg for it in order.items)) if order else 0.0
            items_cnt = len(order.items) if order else 0
            return (mentioned, weight, items_cnt)

        ranked_drops = sorted(route_order_ids, key=_drop_priority, reverse=True)
        for drop_oid in ranked_drops[:6]:
            rem = rescue_deadline - time.perf_counter()
            if rem <= 0.08:
                break
            cand_stops = [
                s for s in stops if (s.allocation_id or s.order_id) != drop_oid
            ]
            if not cand_stops:
                continue
            cand_wrapped, _, _ = self._prepare_scheduled_route_with_timeline(v_idx, cand_stops)
            if cand_wrapped is None:
                continue
            cand_prep, cand_tl = cand_wrapped
            cand_spatial = self._validate_spatial_actions(
                v_idx, cand_prep[2], max_time_seconds=min(0.45, rem),
            )
            if cand_spatial.is_valid:
                return cand_prep, cand_tl, cand_spatial, [drop_oid]

        if len(route_order_ids) >= 4 and (rescue_deadline - time.perf_counter()) >= 0.20:
            candidate_groups: List[List[str]] = [
                ranked_drops[:2],
                list(route_order_ids[len(route_order_ids) // 2 :]),
            ]
            for dropped in candidate_groups:
                rem = rescue_deadline - time.perf_counter()
                if rem <= 0.08:
                    break
                dropped_set = set(dropped)
                cand_stops = [
                    s for s in stops if (s.allocation_id or s.order_id) not in dropped_set
                ]
                if not cand_stops:
                    continue
                cand_wrapped, _, _ = self._prepare_scheduled_route_with_timeline(v_idx, cand_stops)
                if cand_wrapped is None:
                    continue
                cand_prep, cand_tl = cand_wrapped
                cand_spatial = self._validate_spatial_actions(
                    v_idx, cand_prep[2], max_time_seconds=min(0.45, rem),
                )
                if cand_spatial.is_valid:
                    return cand_prep, cand_tl, cand_spatial, list(dropped)
        return None

    def _build_final_response(
        self,
        routes_stops: List[List[ScheduledStop]],
        unassigned_ids: List[str],
        *,
        include_benchmarks: bool = True,
        spatial_time_budget_seconds: Optional[float] = None,
        audited_direct_trips: Optional[Dict[str, List[OptimizedRoute]]] = None,
        polish_checkpoint: Optional[Tuple[float, FleetOptimizationResponse]] = None,
        absolute_spatial_deadline: Optional[float] = None,
        allow_route_salvage: bool = True,
    ) -> FleetOptimizationResponse:
        optimized_routes: List[OptimizedRoute] = []
        total_dist_km = 0.0
        total_dur_min = 0.0
        total_cost_vnd = 0
        final_unassigned_ids = list(dict.fromkeys(unassigned_ids))
        diagnostics: List[str] = []
        salvage_budget_exhausted = False

        split_groups: Dict[str, Set[str]] = {}
        for o in self.orders:
            if o.split_group_id:
                split_groups.setdefault(o.split_group_id, set()).add(o.id)
        if split_groups:
            assigned_in_stops = {
                stop.allocation_id or stop.order_id
                for stops in routes_stops
                for stop in stops
                if stop.stop_type == "PICKUP" and (stop.allocation_id or stop.order_id)
            } - set(final_unassigned_ids)
            incomplete_split_ids: Set[str] = set()
            for group_ids in split_groups.values():
                if group_ids.intersection(assigned_in_stops) and not group_ids.issubset(
                    assigned_in_stops
                ):
                    incomplete_split_ids.update(group_ids)
            if incomplete_split_ids:
                routes_stops = [
                    [
                        st
                        for st in stops
                        if (st.allocation_id or st.order_id) not in incomplete_split_ids
                    ]
                    for stops in routes_stops
                ]
                for oid in incomplete_split_ids:
                    if oid not in final_unassigned_ids:
                        final_unassigned_ids.append(oid)
                diagnostics.append(
                    "Thu hồi phần đơn tách chưa được phân bổ đủ kiện (all-or-nothing split policy)."
                )

        order_by_id = self.order_by_id
        nodes = self._economic_nodes()

        spatial_deadline = (
            time.perf_counter() + spatial_time_budget_seconds
            if spatial_time_budget_seconds is not None
            else None
        )
        if polish_checkpoint is not None:
            spatial_deadline = polish_checkpoint[0]
        if absolute_spatial_deadline is not None:
            spatial_deadline = (
                min(spatial_deadline, absolute_spatial_deadline)
                if spatial_deadline is not None else absolute_spatial_deadline
            )
        has_multi_order_route = any(
            sum(1 for stop in stops if stop.stop_type == "PICKUP") >= 2
            for stops in routes_stops
            if stops
        )
        salvage_ratio = 0.25 if has_multi_order_route else 0.12
        salvage_reserve = (
            min(4.0, spatial_time_budget_seconds * salvage_ratio)
            if allow_route_salvage
            and polish_checkpoint is None
            and spatial_time_budget_seconds is not None
            and spatial_time_budget_seconds >= 3.0
            else 0.0
        )
        route_audit_deadline = (
            spatial_deadline - salvage_reserve
            if spatial_deadline is not None
            else None
        )
        route_item_counts = {
            v_idx: sum(
                len(order_by_id[stop.allocation_id or stop.order_id].items)
                for stop in stops
                if stop.stop_type == "PICKUP"
                and (stop.allocation_id or stop.order_id) in order_by_id
            )
            for v_idx, stops in enumerate(routes_stops)
            if stops
        }
        remaining_route_items = dict(route_item_counts)

        for v_idx, stops in enumerate(routes_stops):
            if not stops:
                continue
            route_items = route_item_counts.get(v_idx, 0)
            if polish_checkpoint is not None and time.perf_counter() >= polish_checkpoint[0]:
                return polish_checkpoint[1]
            wrapped, failed_orders, fail_diag = self._prepare_scheduled_route_with_timeline(v_idx, stops)
            if wrapped is None:
                v = self.vehicles[v_idx]
                final_unassigned_ids.extend(failed_orders)
                remaining_route_items.pop(v_idx, None)
                if fail_diag:
                    diagnostics.append(fail_diag)
                continue
            prepared, timeline = wrapped
            (
                v,
                formatted_stops,
                stop_actions,
                route_start_sec,
                route_end_sec,
                route_dist_km,
                route_dur_min,
                return_travel_sec,
            ) = prepared

            # Spatial validation using production validator
            spatial_route_budget = None
            if route_audit_deadline is not None:
                remaining_seconds = max(
                    0.01, route_audit_deadline - time.perf_counter()
                )
                remaining_route_count = len(remaining_route_items)
                uniform_share = remaining_seconds / max(1, min(remaining_route_count, 8))
                weighted_share = 0.0
                if route_items >= 40:
                    remaining_heavy_items = sum(
                        cnt for cnt in remaining_route_items.values() if cnt >= 40
                    )
                    light_routes = sum(
                        1 for cnt in remaining_route_items.values() if cnt < 40
                    )
                    reserve_for_light = min(remaining_seconds * 0.20, light_routes * 0.03)
                    available_for_heavy = max(0.35, remaining_seconds - reserve_for_light)
                    weighted_share = available_for_heavy * (
                        route_items / max(1, remaining_heavy_items)
                    )
                elif route_items >= 20:
                    total_rem_items = sum(remaining_route_items.values())
                    weighted_share = remaining_seconds * (route_items / max(1, total_rem_items))
                max_route_cap = 3.0 if route_items >= 80 else (2.0 if route_items >= 40 else 1.2)
                spatial_route_budget = min(
                    max_route_cap,
                    max(0.35, uniform_share, weighted_share),
                )
            spatial_res = self._join_direct_cycles(audited_direct_trips.get(v.id, []), formatted_stops) if audited_direct_trips else None
            if spatial_res is None:
                if polish_checkpoint is not None:
                    remaining = spatial_deadline - time.perf_counter()
                    if remaining <= 0:
                        return polish_checkpoint[1]
                    spatial_route_budget = min(spatial_route_budget, remaining)
                if absolute_spatial_deadline is not None:
                    spatial_route_budget = min(
                        spatial_route_budget, max(0.0, route_audit_deadline - time.perf_counter())
                    )
                if spatial_route_budget == 0.0:
                    spatial_res = SpatialValidationResult(
                        is_valid=False, violation_code="PLACEMENT_SEARCH_LIMIT_REACHED",
                    )
                else:
                    spatial_res = self._validate_spatial_actions(
                        v_idx, stop_actions, max_time_seconds=spatial_route_budget,
                    )
            if polish_checkpoint is not None and time.perf_counter() >= polish_checkpoint[0]:
                return polish_checkpoint[1]
            if self.request.demo_stacking is not None:
                formatted_stops = sync_route_stacking_unloads(formatted_stops, spatial_res)
            remaining_route_items.pop(v_idx, None)
            if not spatial_res.is_valid:
                if polish_checkpoint is not None and not polish_checkpoint[1].unassigned_orders:
                    return polish_checkpoint[1]
                rescued = (
                    self._rescue_spatial_failed_route(
                        v_idx,
                        stops,
                        spatial_res,
                        route_audit_deadline=route_audit_deadline,
                    )
                    if allow_route_salvage
                    else None
                )
                if rescued is None:
                    final_unassigned_ids.extend(
                        stop.allocation_id or stop.order_id
                        for stop in formatted_stops
                        if stop.stop_type == "PICKUP"
                        and (stop.allocation_id or stop.order_id)
                    )
                    diagnostics.append(
                        f"Bộ tìm kiếm loại tuyến {v.plate_number}: "
                        f"{spatial_res.error_message or spatial_res.violation_code or 'bố trí không hợp lệ'}."
                    )
                    continue
                rescued_prep, timeline, spatial_res, dropped_oids = rescued
                (
                    v,
                    formatted_stops,
                    stop_actions,
                    route_start_sec,
                    route_end_sec,
                    route_dist_km,
                    route_dur_min,
                    return_travel_sec,
                ) = rescued_prep
                if self.request.demo_stacking is not None:
                    formatted_stops = sync_route_stacking_unloads(formatted_stops, spatial_res)
                final_unassigned_ids.extend(dropped_oids)
                diagnostics.append(
                    f"Cứu tuyến {v.plate_number}: tách {len(dropped_oids)} đơn để giữ phần còn lại hợp lệ 3D."
                )

            opt_route = self._finalize_optimized_route(
                v,
                formatted_stops,
                route_start_sec,
                route_end_sec,
                route_dist_km,
                route_dur_min,
                return_travel_sec,
                spatial_res,
                nodes=nodes,
                timeline=timeline,
            )
            optimized_routes.append(opt_route)

            total_dist_km += route_dist_km
            total_dur_min += route_dur_min

        # 3.5. Salvage unassigned orders to available empty vehicles
        if polish_checkpoint is not None and final_unassigned_ids:
            checkpoint_unassigned_sources = {
                (
                    self.order_by_id[u.order_id].source_order_id or u.order_id
                    if u.order_id in self.order_by_id
                    else u.order_id
                )
                for u in polish_checkpoint[1].unassigned_orders
            }
            final_unassigned_sources = {
                (
                    self.order_by_id[oid].source_order_id or oid
                    if oid in self.order_by_id
                    else oid
                )
                for oid in final_unassigned_ids
            }
            if len(final_unassigned_sources) > len(checkpoint_unassigned_sources):
                return polish_checkpoint[1]
        if allow_route_salvage and final_unassigned_ids:
            used_v_indices = {
                idx
                for idx, v in enumerate(self.vehicles)
                if any(r.route_id == v.id for r in optimized_routes)
            }
            unassigned_candidates = [
                oid for oid in final_unassigned_ids if oid in self.order_by_id
            ]
            unassigned_candidates.sort(
                key=lambda oid: (
                    sum(it.weight_kg for it in self.order_by_id[oid].items),
                    sum(it.length_cm * it.width_cm for it in self.order_by_id[oid].items),
                ),
                reverse=True,
            )
            salvaged_order_ids: Set[str] = set()

            # Không salvage đơn lẻ nếu nó thuộc về một split group không khả thi
            incomplete_split_groups: Set[str] = set()
            for gid, member_ids in split_groups.items():
                assigned_members = {
                    st.allocation_id or st.order_id
                    for r in optimized_routes
                    for st in r.stops
                    if st.stop_type == "PICKUP" and (st.allocation_id or st.order_id) in member_ids
                }
                unassigned_members = member_ids - assigned_members
                if unassigned_members and not unassigned_members.issubset(set(unassigned_candidates)):
                    incomplete_split_groups.add(gid)

            active_max_day = max(
                (self.vehicles[idx].service_day_index for idx in used_v_indices),
                default=0,
            )
            raw_dm = getattr(self.request, "distance_matrix_meters", None)
            salvage_distances = materialize_road_matrix(raw_dm) if raw_dm is not None else None
            distinct_depots = len({v.depot.id for v in self.vehicles if getattr(v, "depot", None)})
            use_local_pass = bool(self._region_ctx.has_multi_region or distinct_depots > 1)
            salvage_passes = ("local", "fallback") if use_local_pass else ("fallback",)

            for pass_mode in salvage_passes:
                if spatial_deadline is not None and time.perf_counter() >= spatial_deadline:
                    salvage_budget_exhausted = True
                    break
                remaining_oids = [
                    oid
                    for oid in unassigned_candidates
                    if oid not in salvaged_order_ids
                    and not (
                        self.order_by_id[oid].split_group_id
                        and self.order_by_id[oid].split_group_id in incomplete_split_groups
                    )
                ]
                if not remaining_oids:
                    break

                available_empty = [
                    idx
                    for idx in range(len(self.vehicles))
                    if self._is_vehicle_available_for_salvage(idx, used_v_indices, optimized_routes)
                ]
                if not available_empty:
                    break

                # Precompute nearest feasible eligible empty vehicle per remaining order so local
                # depots claim nearby/in-region cargo before a larger remote empty truck grabs it.
                best_pair_by_oid: Dict[str, Tuple[int, int, int, float]] = {}
                vehicle_best_pair: Dict[int, Tuple[int, float]] = {}
                for v_idx in available_empty:
                    v_obj = self.vehicles[v_idx]
                    v_day_tier = (1 if v_obj.service_day_index > active_max_day else 0, v_obj.service_day_index)
                    best_for_v: Optional[Tuple[int, float]] = None
                    for oid in remaining_oids:
                        o_obj = self.order_by_id[oid]
                        if not self._order_fits_vehicle_basic(o_obj, v_obj):
                            continue
                        p_node, d_node = self.order_node_indices[oid]
                        out_reg = 1 if is_order_out_of_vehicle_region(
                            self._region_ctx, o_obj, v_idx, p_node, d_node
                        ) else 0
                        dh_m = self._salvage_pair_deadhead_m(salvage_distances, v_idx, o_obj)
                        cand_pair = (out_reg, dh_m)
                        if best_for_v is None or cand_pair < best_for_v:
                            best_for_v = cand_pair
                        cand_best = (v_day_tier[0], v_day_tier[1], out_reg, dh_m)
                        prev_best = best_pair_by_oid.get(oid)
                        if prev_best is None or cand_best < prev_best:
                            best_pair_by_oid[oid] = cand_best
                    if best_for_v is not None:
                        vehicle_best_pair[v_idx] = best_for_v

                empty_vehicle_order = sorted(
                    available_empty,
                    key=lambda idx: (
                        1 if self.vehicles[idx].service_day_index > active_max_day else 0,
                        self.vehicles[idx].service_day_index,
                        vehicle_best_pair.get(idx, (2, float("inf")))[0],
                        round(vehicle_best_pair.get(idx, (2, 1e12))[1], -4),
                        -self.vehicles[idx].payload_limit_kg,
                        -(
                            self.vehicles[idx].length_cm
                            * self.vehicles[idx].width_cm
                            * self.vehicles[idx].height_cm
                        ),
                    ),
                )

                for empty_v_idx in empty_vehicle_order:
                    v = self.vehicles[empty_v_idx]
                    if spatial_deadline is not None and time.perf_counter() >= spatial_deadline:
                        salvage_budget_exhausted = True
                        break
                    if not self._is_vehicle_available_for_salvage(empty_v_idx, used_v_indices, optimized_routes):
                        continue

                    v_day_tier = (1 if v.service_day_index > active_max_day else 0, v.service_day_index)
                    ranked_candidates: List[Tuple[Tuple[int, float, float, float], str]] = []
                    for oid in remaining_oids:
                        if oid in salvaged_order_ids:
                            continue
                        order_obj = self.order_by_id[oid]
                        if not self._order_allows_vehicle(order_obj, v):
                            continue
                        p_node, d_node = self.order_node_indices[oid]
                        out_reg = 1 if is_order_out_of_vehicle_region(
                            self._region_ctx, order_obj, empty_v_idx, p_node, d_node
                        ) else 0
                        dh_m = self._salvage_pair_deadhead_m(salvage_distances, empty_v_idx, order_obj)
                        if pass_mode == "local":
                            if self._region_ctx.has_multi_region and out_reg:
                                continue
                            best_for_oid = best_pair_by_oid.get(oid)
                            if best_for_oid is not None:
                                b_tier0, b_tier1, b_out_reg, b_dh_m = best_for_oid
                                if (b_tier0, b_tier1) <= v_day_tier and (
                                    b_out_reg < out_reg
                                    or (b_out_reg == out_reg and dh_m > b_dh_m + 20_000.0)
                                ):
                                    continue
                        o_weight = sum(it.weight_kg for it in order_obj.items)
                        o_area = sum(it.length_cm * it.width_cm for it in order_obj.items)
                        ranked_candidates.append(
                            ((out_reg, round(dh_m, -3), -o_weight, -o_area), oid)
                        )
                    ranked_candidates.sort(key=lambda item: item[0])

                    current_salvaged_stops: List[ScheduledStop] = []
                    validated_schedule = None
                    candidate_salvaged_oids: Set[str] = set()
                    consecutive_failures = 0
                    for _, oid in ranked_candidates:
                        if spatial_deadline is not None and time.perf_counter() >= spatial_deadline:
                            salvage_budget_exhausted = True
                            break
                        if oid in salvaged_order_ids:
                            continue
                        order_obj = self.order_by_id[oid]
                        if order_obj.split_group_id and order_obj.split_group_id in incomplete_split_groups:
                            continue
                        if not self._order_allows_vehicle(order_obj, v):
                            continue
                        p_stop = ScheduledStop(
                            sequence=0,
                            stop_type="PICKUP",
                            location_id=order_obj.pickup_location.id,
                            location_name=order_obj.pickup_location.name or "Pickup",
                            order_id=order_obj.id,
                            allocation_id=order_obj.id,
                            latitude=order_obj.pickup_location.latitude,
                            longitude=order_obj.pickup_location.longitude,
                            arrival_time_sec=0,
                            departure_time_sec=0,
                            items_loaded=[it.id for it in order_obj.items],
                            items_unloaded=[],
                        )
                        d_stop = ScheduledStop(
                            sequence=0,
                            stop_type="DELIVERY",
                            location_id=order_obj.delivery_location.id,
                            location_name=order_obj.delivery_location.name or "Delivery",
                            order_id=order_obj.id,
                            allocation_id=order_obj.id,
                            latitude=order_obj.delivery_location.latitude,
                            longitude=order_obj.delivery_location.longitude,
                            arrival_time_sec=0,
                            departure_time_sec=0,
                            items_loaded=[],
                            items_unloaded=[it.id for it in order_obj.items],
                        )
                        test_stops = current_salvaged_stops + [p_stop, d_stop]
                        sched_test = self._schedule_stops(empty_v_idx, test_stops)
                        if sched_test is None:
                            continue
                        test_actions = []
                        for s_idx, st in enumerate(sched_test[0], start=1):
                            items_load = [
                                self._spatial_cargo_item(item_id)
                                for item_id in st.items_loaded
                                if item_id in self.cargo_by_id
                            ]
                            test_actions.append(
                                StopAction(
                                    stop_id=st.location_id,
                                    sequence=s_idx,
                                    stop_type=st.stop_type,
                                    address=st.location_name,
                                    items_to_load=items_load,
                                    items_to_unload=st.items_unloaded,
                                )
                            )
                        per_try_cap = 0.4 if current_salvaged_stops else 0.8
                        remaining = per_try_cap if spatial_deadline is None else min(per_try_cap, spatial_deadline - time.perf_counter())
                        if remaining <= 0:
                            salvage_budget_exhausted = True
                            break
                        sp_test = self._validate_spatial_actions(empty_v_idx, test_actions, max_time_seconds=remaining)
                        if sp_test.is_valid:
                            current_salvaged_stops = list(sched_test[0])
                            validated_schedule = (sched_test, sp_test)
                            candidate_salvaged_oids.add(oid)
                            consecutive_failures = 0
                        elif current_salvaged_stops:
                            consecutive_failures += 1
                            if consecutive_failures >= 2:
                                break

                    if validated_schedule is not None:
                        wrapped_s, _, _ = self._prepare_scheduled_route_with_timeline(
                            empty_v_idx, current_salvaged_stops
                        )
                        if wrapped_s is None:
                            continue
                        prepared_s, timeline_s = wrapped_s
                        (
                            _v_s,
                            f_stops,
                            _actions_s,
                            r_start,
                            r_end,
                            r_dist,
                            r_dur,
                            r_ret,
                        ) = prepared_s
                        sp_final = validated_schedule[1]
                        if self.request.demo_stacking is not None:
                            f_stops = sync_route_stacking_unloads(f_stops, sp_final)
                        opt_r = self._finalize_optimized_route(
                            v,
                            f_stops,
                            r_start,
                            r_end,
                            r_dist,
                            r_dur,
                            r_ret,
                            sp_final,
                            nodes=nodes,
                            timeline=timeline_s,
                        )
                        rest_gap_s, max_weekly_s = resolve_rest_policy_limits(
                            getattr(self.policy, "driving_rest_policy", None)
                        )
                        if check_cross_day_resource_conflicts(
                            optimized_routes + [opt_r],
                            {veh.id: veh for veh in self.vehicles},
                            min_inter_trip_rest_sec=rest_gap_s,
                            max_weekly_driving_sec=max_weekly_s,
                            driver_by_id={d.id: d for d in self.request.drivers},
                        ):
                            continue
                        if self.request.drivers:
                            try:
                                DriverMatcher(self.request).assign_drivers_to_routes(
                                    optimized_routes + [opt_r]
                                )
                            except ValueError:
                                continue
                        used_v_indices.add(empty_v_idx)
                        salvaged_order_ids.update(candidate_salvaged_oids)
                        optimized_routes.append(opt_r)
                        total_dist_km += r_dist
                        total_dur_min += r_dur
                        diagnostics.append(
                            f"Đã mở thêm xe trống {v.plate_number} cứu thành công {len(current_salvaged_stops)//2} đơn hàng."
                        )

            final_unassigned_ids = [oid for oid in final_unassigned_ids if oid not in salvaged_order_ids]

        # Phòng thủ trước split_groups: loại bỏ tuyến trùng lịch xe vật lý xuyên ngày / chưa đủ nghỉ giữa 2 chuyến
        if len(optimized_routes) > 1:
            rest_gap, max_weekly_driving = resolve_rest_policy_limits(
                getattr(self.policy, "driving_rest_policy", None)
            )
            vehicle_by_id_map = {v.id: v for v in self.vehicles}
            driver_by_id_map = {d.id: d for d in self.request.drivers}
            accepted_routes: List[OptimizedRoute] = []
            dropped_for_overlap = False
            for r in sorted(
                optimized_routes,
                key=lambda rt: (rt.service_day_index, rt.start_time_sec, rt.end_time_sec, rt.route_id or rt.vehicle_id),
            ):
                if check_cross_day_resource_conflicts(
                    accepted_routes + [r],
                    vehicle_by_id_map,
                    min_inter_trip_rest_sec=rest_gap,
                    max_weekly_driving_sec=max_weekly_driving,
                    driver_by_id=driver_by_id_map,
                ):
                    dropped_for_overlap = True
                    for st in r.stops:
                        oid = st.allocation_id or st.order_id
                        if st.stop_type == "PICKUP" and oid and oid not in final_unassigned_ids:
                            final_unassigned_ids.append(oid)
                else:
                    accepted_routes.append(r)
            if dropped_for_overlap:
                optimized_routes = accepted_routes
                total_dist_km = sum(r.total_distance_km for r in optimized_routes)
                total_dur_min = sum(r.total_duration_minutes for r in optimized_routes)
                diagnostics.append(
                    "Đã thu hồi tuyến trùng lịch xe vật lý xuyên ngày hoặc chưa đủ thời gian nghỉ giữa chuyến."
                )

        # Kiểm tra all-or-nothing cho split_groups trên toàn bộ optimized_routes
        if split_groups:
            assigned_members = {
                st.allocation_id or st.order_id
                for r in optimized_routes
                for st in r.stops
                if st.stop_type == "PICKUP"
            }
            broken_split_oids: Set[str] = set()
            for gid, member_ids in split_groups.items():
                m_served = member_ids.intersection(assigned_members)
                if m_served and len(m_served) < len(member_ids):
                    broken_split_oids.update(member_ids)

            if broken_split_oids:
                filtered_routes = []
                for r in optimized_routes:
                    route_oids = {
                        st.allocation_id or st.order_id
                        for st in r.stops
                        if st.stop_type == "PICKUP"
                    }
                    if route_oids.intersection(broken_split_oids):
                        for oid in route_oids:
                            if oid not in final_unassigned_ids:
                                final_unassigned_ids.append(oid)
                    else:
                        filtered_routes.append(r)
                optimized_routes = filtered_routes
                total_dist_km = sum(r.total_distance_km for r in optimized_routes)
                total_dur_min = sum(r.total_duration_minutes for r in optimized_routes)
                diagnostics.append(
                    "Đã hủy bỏ các tuyến chứa đơn tách chưa được giao đủ tất cả các phần (all-or-nothing split policy)."
                )

        # 4. Optimal Driver Assignment (Hungarian Algorithm < 1ms)
        driver_matcher = DriverMatcher(self.request)
        try:
            optimized_routes = driver_matcher.assign_drivers_to_routes(optimized_routes)
        except ValueError as err:
            diagnostics.append(f"Thu hồi tuyến vượt giới hạn tài xế hợp lệ: {err}")
            remaining_routes = list(optimized_routes)
            while remaining_routes:
                drop_idx = min(
                    range(len(remaining_routes)),
                    key=lambda idx: (
                        len({
                            stop.allocation_id or stop.order_id
                            for stop in remaining_routes[idx].stops
                            if stop.stop_type == "PICKUP"
                        }),
                        -remaining_routes[idx].cost.total_cost_vnd,
                    ),
                )
                dropped = remaining_routes.pop(drop_idx)
                for st in dropped.stops:
                    if st.stop_type == "PICKUP":
                        oid = st.allocation_id or st.order_id
                        if oid and oid not in final_unassigned_ids:
                            final_unassigned_ids.append(oid)
                try:
                    remaining_routes = driver_matcher.assign_drivers_to_routes(remaining_routes)
                    break
                except ValueError:
                    continue
            optimized_routes = remaining_routes
            total_dist_km = sum(r.total_distance_km for r in optimized_routes)
            total_dur_min = sum(r.total_duration_minutes for r in optimized_routes)

        for r in optimized_routes:
            if r.cost:
                total_cost_vnd += r.cost.total_cost_vnd

        final_unassigned_ids = list(dict.fromkeys(final_unassigned_ids))
        unassigned_objects: List[UnassignedOrder] = []
        seen_unassigned_sources: Set[str] = set()
        for oid in final_unassigned_ids:
            ord_obj = self.order_by_id.get(oid)
            source_id = (ord_obj.source_order_id or ord_obj.id) if ord_obj else oid
            if source_id in seen_unassigned_sources:
                continue
            seen_unassigned_sources.add(source_id)
            num_str = (
                (ord_obj.source_order_number or ord_obj.order_number)
                if ord_obj
                else oid
            )
            unassigned_objects.append(
                UnassignedOrder(
                    order_id=source_id,
                    order_number=num_str,
                    reason_code="UNASSIGNED",
                    reason_message=(
                        "Chưa có tuyến đã kiểm chứng cho đơn này. Lượt thử ghép các đơn còn lại đã hết thời gian."
                        if salvage_budget_exhausted
                        else "Chưa có tuyến đã kiểm chứng cho đơn này. Chưa xác định được ràng buộc cụ thể."
                    ),
                )
            )

        status_str = (
            "SUCCESS"
            if not unassigned_objects
            else "PARTIAL"
            if optimized_routes
            else "TIMEOUT"
            if salvage_budget_exhausted
            else "INFEASIBLE"
        )

        # 5. Compute Direct Dedicated Baseline Comparison
        benchmarks = None
        if include_benchmarks:
            try:
                calc = BaselineCostCalculator(self.request, nodes)
                benchmarks = calc.build_comparison(
                    optimized_routes,
                    total_cost_vnd,
                    round(total_dist_km, 2),
                    round(total_dur_min, 2),
                    ortools_is_feasible=(status_str == "SUCCESS"),
                )
            except Exception as error:
                diagnostics.append(f"Không tính được benchmark phương án: {error}")

        return FleetOptimizationResponse(
            job_id=self.request.job_id,
            status=status_str,
            routes=optimized_routes,
            unassigned_orders=unassigned_objects,
            total_distance_km=round(total_dist_km, 2),
            total_duration_minutes=round(total_dur_min, 2),
            total_cost_vnd=total_cost_vnd,
            benchmarks=benchmarks,
            diagnostics=diagnostics
            + [
                f"ALNS hoàn tất: {len(optimized_routes)} tuyến hợp lệ, "
                f"{len(unassigned_objects)} đơn chưa phân công."
            ],
        )
