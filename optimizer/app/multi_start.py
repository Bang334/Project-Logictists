"""Hybrid-first fleet optimization with Direct feasible safety net.

Tiny problems use exhaustive search. Larger problems spend their selected
budget on independent packing-aware Hybrid ALNS seeds (with optional parallel
ILS and CP-SAT cross-seed recombination), validate every result, and fall back
to the Direct feasible safety net if no complete plan is found.
"""

import concurrent.futures
import math
import multiprocessing
import os
import queue
import threading
import time
from typing import Any, Callable, Dict, List, Mapping, Optional, Sequence, Set, Tuple

_POST_STOP_READY_GRACE_SEC = 20.0
_POST_STOP_HARD_GRACE_SEC = 60.0

from .convergence import (
    ConvergenceMonitor,
    StopReason,
    resolve_convergence_policy,
    snapshot_progress_from_batch,
)
from .plan_backup import (
    cleanup_verified_plan_backups,
    load_verified_plan_backups,
    save_verified_plan_backup,
)

from .interprovincial import (
    check_cross_day_resource_conflicts,
    estimate_driving_rest_lower_bound_sec,
    is_order_compatible_with_vehicle_and_warehouses,
    resolve_rest_policy_limits,
    stop_effective_service_seconds,
)
from .rolling_capacity import departure_work, preferred_index
from .demo_workload import annotate_batch_candidates, keep_balanced_demo_plan
from .models import (
    BenchmarkMetric,
    FleetOptimizationBatchResponse,
    FleetOptimizationCandidate,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    OptimizedRoute,
    PlanCostWithLateness,
    PlanningObjectiveBreakdown,
    ScheduledStop,
    UnassignedOrder,
    materialize_road_matrix,
)
from .routing_solver import FleetRoutingSolver
from .request_preprocessor import (
    balanced_split_seed,
    find_oversized_splittable_order_ids,
    prune_unserviceable_virtual_resources,
    request_with_vehicle_slots,
    split_orders_within_deadline,
    volume_cm3,
)
from .residual_order_split import (
    assign_residual_orders_dynamically,
    build_expanded_request_for_plan,
    partition_phase1_request,
    remove_split_source,
    repair_split_legs,
)
from .search_policy import (
    AdaptiveSearchPolicy,
    derive_search_policy,
    effective_safety_limit_seconds,
)
from .search_strategies import (
    DEFAULT_SEARCH_STRATEGY,
    SEARCH_STRATEGIES,
    SearchStrategy,
)
from .hybrid_alns_engine import LARGE_SEED_ORDER_COUNT, PackingAwareHybridALNSOptimizer
from .ils_engine import PackingAwareILSOptimizer
from .driver_matcher import DriverMatcher
from .cross_seed_partitioning import (
    route_pool_signature,
    solve_cross_seed_set_partitioning,
)
from .ortools_seed import extract_ortools_seed_pool
from .planning_objective import (
    apply_planning_objective,
    plan_cost_with_lateness,
    plan_lexicographic_key,
    plan_objective_first_key,
    route_schedule_span_days,
)
from .baseline_calculator import BaselineCostCalculator
from .fleet_sharding import should_shard_fleet_request, solve_sharded_fleet
from .spatial_cache import scoped_spatial_cache
from .route_costing import bind_request_grace_context, calculate_late_delivery_penalty

_REAL_HYBRID_OPTIMIZER = PackingAwareHybridALNSOptimizer
_REAL_HYBRID_SOLVE = PackingAwareHybridALNSOptimizer.solve
_REAL_ILS_OPTIMIZER = PackingAwareILSOptimizer
# Order splitting is a prerequisite reduction before routing search. Keep only a
# generous hard safety ceiling against max_time_seconds so normal batches finish
# splitting completely while a pathological 3D split still cannot hang the whole job.
ORDER_SPLIT_SAFETY_CEILING_SHARE = 0.5
ORDER_SPLIT_BUDGET_SHARE = ORDER_SPLIT_SAFETY_CEILING_SHARE
DIRECT_BENCHMARK_BUDGET_SECONDS = 20.0
MAX_PARALLEL_HYBRID_SEEDS = 3


def _estimate_hybrid_lower_bound_days(request: FleetOptimizationRequest) -> int:
    """Ước lượng cận dưới số ngày tối thiểu hoàn toàn dựa trên năng lực ca và thời gian đơn hàng."""
    days = sorted({v.service_day_index for v in request.vehicles})
    if len(days) <= 1 or not request.orders:
        return len(days)
    vehicles_by_day: Dict[int, List] = {}
    for v in request.vehicles:
        vehicles_by_day.setdefault(v.service_day_index, []).append(v)
    route_limit = request.policy.max_routes_per_day
    first_day = days[0]
    first_day_vehicles = vehicles_by_day[first_day]
    if route_limit is not None:
        first_day_vehicles = sorted(
            first_day_vehicles,
            key=lambda v: v.available_end_sec - v.available_start_sec,
            reverse=True,
        )[:route_limit]
    daily_capacity_sec = max(
        1,
        sum(max(0, v.available_end_sec - v.available_start_sec) for v in first_day_vehicles),
    )
    nv = len(request.vehicles)
    dur = materialize_road_matrix(request.duration_matrix_seconds)
    rest_policy = getattr(request.policy, "driving_rest_policy", None)
    min_work_sec = 0.0
    earliest_span_needed = 1
    for i, order in enumerate(request.orders):
        p_idx = nv + 2 * i
        d_idx = p_idx + 1
        p_srv, p_key = stop_effective_service_seconds(order, "PICKUP", None)
        d_srv, _ = stop_effective_service_seconds(order, "DELIVERY", p_key)
        leg_sec = dur[p_idx][d_idx] if p_idx < len(dur) and d_idx < len(dur[p_idx]) else 0.0
        rest_lb = estimate_driving_rest_lower_bound_sec(leg_sec, rest_policy)
        min_work_sec += max(0.0, p_srv + d_srv + leg_sec + rest_lb)
        for day in days:
            d_vs = vehicles_by_day[day]
            if any(
                is_order_compatible_with_vehicle_and_warehouses(order, v)
                and (t_p := max(v.available_start_sec, order.pickup_window_start_sec))
                <= min(v.available_end_sec, order.pickup_window_end_sec)
                and (t_d := max(t_p + p_srv + leg_sec + rest_lb, order.delivery_window_start_sec))
                <= order.delivery_window_end_sec
                and t_d + d_srv <= v.available_end_sec
                for v in d_vs
            ):
                earliest_span_needed = max(earliest_span_needed, days.index(day) + 1)
                break
    work_lb = math.ceil(min_work_sec / daily_capacity_sec)
    return max(1, min(len(days), max(work_lb, earliest_span_needed)))


def _extract_safe_ortools_seed_pool(
    request: FleetOptimizationRequest,
    *,
    seed: int,
    available_budget: float,
    min_budget: float = 3.0,
) -> Optional[List[List[List[ScheduledStop]]]]:
    """Extract a compact OR-Tools PDPTW warm-start pool when problem shape fits fast routing."""
    max_items_per_order = max((len(o.items) for o in request.orders), default=0)
    if (
        seed % 2 != 0
        or not (2 <= len(request.orders) <= 60)
        or len(request.vehicles) > 32
        or max_items_per_order >= 20
        or available_budget < min_budget
    ):
        return None
    ortools_budget = min(1.5, available_budget * 0.15)
    extracted_pool, seed_meta = extract_ortools_seed_pool(
        request,
        routing_seconds=ortools_budget,
        stagnation_seconds=0.22,
        should_split_orders=False,
    )
    if extracted_pool and int(seed_meta.get("seed_served_orders") or 0) >= max(
        2, len(request.orders) // 2
    ):
        return extracted_pool
    return None


def _alt_route_dedup_key(route: OptimizedRoute) -> Tuple:
    cost_vnd = route.cost.total_cost_vnd if route.cost is not None else None
    return (
        route_pool_signature(route),
        cost_vnd,
        int(route.start_time_sec),
        int(route.end_time_sec),
    )


def _extract_distinct_alternative_route_dicts(
    chosen_plan: FleetOptimizationResponse,
    extra_complete_plans: Sequence[FleetOptimizationResponse],
) -> List[dict]:
    """Return deduplicated valid alternative route dicts not already on chosen_plan."""
    if not extra_complete_plans:
        return []
    seen_keys: Set[Tuple] = {
        _alt_route_dedup_key(route) for route in getattr(chosen_plan, "routes", ())
    }
    alt_route_dicts: List[dict] = []
    for alt_plan in extra_complete_plans:
        for route in getattr(alt_plan, "routes", ()):
            if not getattr(route, "stops", None):
                continue
            if route.cost is None or not (route.spatial_validation and route.spatial_validation.is_valid):
                continue
            r_key = _alt_route_dedup_key(route)
            if r_key in seen_keys:
                continue
            seen_keys.add(r_key)
            alt_route_dicts.append(route.model_dump())
    return alt_route_dicts


def _collect_worker_audited_plans(
    primary_plan: FleetOptimizationResponse,
    objective_request: FleetOptimizationRequest,
    expected_items: Dict[str, Set[str]],
    max_routes_per_day: Optional[int],
    compare_horizons: bool,
) -> Tuple[FleetOptimizationResponse, PlanningObjectiveBreakdown, List[FleetOptimizationResponse]]:
    """Select the best already-audited candidate and keep other complete audited plans."""
    alternatives = getattr(primary_plan, "_audited_alternatives", ())
    if not alternatives:
        obj = apply_planning_objective(objective_request, primary_plan)
        return primary_plan, obj, []

    pool: List[FleetOptimizationResponse] = []
    seen_ids: Set[int] = set()
    for candidate in (primary_plan, *alternatives):
        if not getattr(candidate, "routes", None) or id(candidate) in seen_ids:
            continue
        seen_ids.add(id(candidate))
        pool.append(candidate)
    if not pool:
        obj = apply_planning_objective(objective_request, primary_plan)
        return primary_plan, obj, []

    rest_policy = getattr(objective_request.policy, "driving_rest_policy", None)
    rest_gap, max_weekly_driving = resolve_rest_policy_limits(rest_policy)
    veh_map = {v.id: v for v in objective_request.vehicles}
    drv_map = {d.id: d for d in objective_request.drivers}
    if objective_request.rolling_next_dispatch_sec is not None:
        ranked = sorted(
            (valid for plan in pool if (valid := _rolling_plan(objective_request, plan)) is not None),
            key=_rolling_key,
        )
        if ranked:
            distinct = {}
            for plan in ranked:
                distinct.setdefault(_plan_signature(plan), plan)
            winner, *others = list(distinct.values())[:3]
            return winner, apply_planning_objective(objective_request, winner), others
    complete_pool = [
        plan
        for plan in pool
        if is_fully_served(
            plan,
            set(expected_items),
            max_routes_per_day=max_routes_per_day,
            expected_items=expected_items,
            vehicle_by_id=veh_map,
            min_inter_trip_rest_sec=rest_gap,
            max_weekly_driving_sec=max_weekly_driving,
            driver_by_id=drv_map,
        )
    ]
    ranked_pool = complete_pool or pool
    objs = {id(plan): apply_planning_objective(objective_request, plan) for plan in ranked_pool}
    key_fn = plan_objective_first_key
    winner = min(
        ranked_pool,
        key=key_fn if complete_pool else lambda plan: (len(plan.unassigned_orders), key_fn(plan)),
    )
    extra_complete_plans = [plan for plan in complete_pool if plan is not winner]
    return winner, objs[id(winner)], extra_complete_plans


def _select_worker_best_plan(
    primary_plan: FleetOptimizationResponse,
    objective_request: FleetOptimizationRequest,
    expected_items: Dict[str, Set[str]],
    max_routes_per_day: Optional[int],
    compare_horizons: bool,
) -> Tuple[FleetOptimizationResponse, PlanningObjectiveBreakdown]:
    """Select the best already-audited candidate produced by a worker."""
    winner, obj, _ = _collect_worker_audited_plans(
        primary_plan,
        objective_request,
        expected_items,
        max_routes_per_day,
        compare_horizons,
    )
    return winner, obj


def _can_seed_run_daytime_only(request: FleetOptimizationRequest) -> bool:
    """Return True only when every order can plausibly fit in daytime-only shifts."""
    if not any(driver.allows_overnight for driver in request.drivers):
        return False
    daytime_req = _daytime_seed_request(request)
    if daytime_req is request:
        return False
    dur = materialize_road_matrix(daytime_req.duration_matrix_seconds)
    nv = len(daytime_req.vehicles)
    rest_policy = getattr(daytime_req.policy, "driving_rest_policy", None)
    driver_ends_by_slot: Dict[Tuple[int, Optional[str]], int] = {}
    for d in daytime_req.drivers:
        if not d.allows_overnight and d.available_end_sec is not None:
            key = (d.service_day_index, d.crew_branch_id)
            driver_ends_by_slot[key] = max(driver_ends_by_slot.get(key, 0), d.available_end_sec)
    for i, order in enumerate(daytime_req.orders):
        p_idx = nv + 2 * i
        d_idx = p_idx + 1
        p_srv, p_key = stop_effective_service_seconds(order, "PICKUP", None)
        d_srv, _ = stop_effective_service_seconds(order, "DELIVERY", p_key)
        leg_sec = dur[p_idx][d_idx] if p_idx < len(dur) and d_idx < len(dur[p_idx]) else 0.0
        rest_lb = estimate_driving_rest_lower_bound_sec(leg_sec, rest_policy)
        order_weight = order.total_weight_kg
        feasible = False
        for v_idx, v in enumerate(daytime_req.vehicles):
            if order_weight > v.payload_limit_kg:
                continue
            if not is_order_compatible_with_vehicle_and_warehouses(order, v):
                continue
            day_limit = driver_ends_by_slot.get((v.service_day_index, v.crew_branch_id))
            if day_limit is None and v.crew_branch_id is not None:
                day_limit = driver_ends_by_slot.get((v.service_day_index, None))
            shift_end = min(v.available_end_sec, day_limit) if day_limit is not None else v.available_end_sec
            to_p_sec = dur[v_idx][p_idx] if v_idx < len(dur) and p_idx < len(dur[v_idx]) else 0.0
            ret_sec = (
                dur[d_idx][v_idx]
                if getattr(v, "return_to_depot", True) and d_idx < len(dur) and v_idx < len(dur[d_idx])
                else 0.0
            )
            t_p = max(v.available_start_sec + to_p_sec, order.pickup_window_start_sec)
            if t_p > min(shift_end, order.pickup_window_end_sec):
                continue
            t_d = max(t_p + p_srv + leg_sec + rest_lb, order.delivery_window_start_sec)
            if t_d > order.delivery_window_end_sec:
                continue
            if t_d + d_srv + ret_sec <= shift_end:
                feasible = True
                break
        if not feasible:
            return False
    return True


def _daytime_seed_request(request: FleetOptimizationRequest) -> FleetOptimizationRequest:
    """Keep one search seed focused on ordinary shifts in a mixed fleet."""
    if not any(driver.allows_overnight for driver in request.drivers):
        return request
    day_ends: Dict[Tuple[int, Optional[str]], int] = {}
    for driver in request.drivers:
        if not driver.allows_overnight and driver.available_end_sec is not None:
            key = (driver.service_day_index, driver.crew_branch_id)
            day_ends[key] = max(day_ends.get(key, 0), driver.available_end_sec)
    if not day_ends:
        return request

    vehicles = []
    for vehicle in request.vehicles:
        end = day_ends.get((vehicle.service_day_index, vehicle.crew_branch_id))
        if end is not None and vehicle.available_start_sec < end < vehicle.available_end_sec:
            vehicle = vehicle.model_copy(update={"available_end_sec": end})
        vehicles.append(vehicle)
    drivers = []
    for driver in request.drivers:
        end = day_ends.get((driver.service_day_index, driver.crew_branch_id))
        if driver.allows_overnight and end is not None:
            driver = driver.model_copy(update={
                "available_end_sec": min(end, driver.available_end_sec)
                if driver.available_end_sec is not None else end,
                "allows_overnight": False,
            })
        drivers.append(driver)
    return request.model_copy(update={"vehicles": vehicles, "drivers": drivers})


def _make_worker_queue_callback(
    worker_label: str,
    total_orders: int,
    progress_queue: Optional[Any],
) -> Optional[Callable[[Dict[str, Any]], None]]:
    """Build a process/thread-safe telemetry callback forwarding live worker improvements."""
    if progress_queue is None:
        return None

    def _cb(payload: Dict[str, Any]) -> None:
        try:
            progress_queue.put_nowait(
                {
                    "kind": "BEST",
                    "worker": worker_label,
                    "total_orders": int(payload.get("total_orders", total_orders)),
                    "missing_required_count": int(payload.get("missing_required_count", 0)),
                    "unassigned_count": int(payload.get("unassigned_count", 0)),
                    "served_count": int(
                        payload.get(
                            "served_count",
                            max(0, int(total_orders) - int(payload.get("unassigned_count", 0))),
                        )
                    ),
                    "extra_trips": int(payload.get("extra_trips", 0)),
                    "est_sel_score": int(payload.get("est_sel_score", 0)),
                    "est_cost_vnd": payload.get("est_cost_vnd"),
                    "cost_with_lateness": payload.get("cost_with_lateness"),
                    "active_routes": int(payload.get("active_routes", 0)),
                    "balance_peak_sec": payload.get("balance_peak_sec"),
                    "phase": str(payload.get("phase") or "ALNS"),
                    "verified": payload.get("verified") is True,
                    "joint": bool(payload.get("joint")),
                }
            )
        except Exception:
            pass

    return _cb


def _joint_split_seed(
    full: FleetOptimizationRequest, plan: FleetOptimizationResponse,
    holdouts: Set[str], seed: int, deadline: float, should_stop: Optional[Callable[[], bool]],
) -> Optional[Tuple[FleetOptimizationRequest, FleetOptimizationResponse]]:
    """Repair the Savings seed before ALNS. Each restart can repartition the same packages."""
    if plan.transfer_handoffs or not plan.routes:
        return None
    existing = sorted({s.order_id for r in plan.routes for s in r.stops
                       if s.order_id and "::split:" in (s.allocation_id or "")})
    previous = None
    if existing and holdouts.issubset(existing):
        previous = (build_expanded_request_for_plan(full, plan), plan)
        if seed % 2 == 0:
            return previous
        source = existing[(seed // 2) % len(existing)]
        reduced = remove_split_source(previous[0], plan, source, deadline)
        if reduced is None:
            return previous
        plan = reduced
    is_rolling_req = full.rolling_next_dispatch_sec is not None
    primary_variant = seed % 3 + 1
    # The first repair may change both the number of allocations and their sizes.
    if is_rolling_req and not existing and holdouts:
        max_volume = max((volume_cm3(v) for v in full.vehicles), default=0.0)
        if any(o.id in holdouts and sum(map(volume_cm3, o.items)) > max_volume for o in full.orders):
            fallback = None
            for extra in (primary_variant != 2, primary_variant == 2):
                now = time.perf_counter()
                if now >= deadline or (should_stop and should_stop()):
                    break
                partition = balanced_split_seed(full, holdouts, deadline, extra_part=extra)
                if partition is None:
                    continue
                if fallback is None:
                    fallback = partition
                trial = repair_split_legs(partition, plan, now + (deadline - now) * 0.65, should_stop)
                if trial is not None:
                    checked = _rolling_plan(partition, trial)
                    if checked is not None and not checked.unassigned_orders and _is_plan_complete_for_request(full, checked):
                        return partition, checked
            if fallback is not None and primary_variant != 3:
                return _pending_split_seed(fallback, plan.model_copy())
    # Dynamic insertion may spend its entire budget on the frozen Savings routes.
    # Leave time to partition unplaced orders before ALNS starts moving stops.
    insertion_deadline = deadline
    if is_rolling_req:
        remaining_sec = max(0.0, deadline - time.perf_counter())
        insertion_deadline -= min(4.0, remaining_sec * 0.3)
    repaired, expanded, summary = assign_residual_orders_dynamically(
        full, plan, holdout_order_ids=holdouts, allow_non_oversized_unassigned=not is_rolling_req,
        rolling=is_rolling_req, deadline=insertion_deadline,
        partition_variant=primary_variant, should_stop=should_stop,
    )
    if (
        (not summary.split_order_ids or summary.rolled_back_order_ids)
        and primary_variant != 0
        and time.perf_counter() + 2.5 < insertion_deadline
        and not (should_stop and should_stop())
    ):
        if summary.split_order_ids and summary.rolled_back_order_ids:
            retry_holdouts = set(summary.rolled_back_order_ids)
            retry_plan = repaired
        else:
            retry_holdouts = set(holdouts)
            retry_plan = plan
        retry_repaired, retry_expanded, retry_summary = assign_residual_orders_dynamically(
            full, retry_plan, holdout_order_ids=retry_holdouts, allow_non_oversized_unassigned=not is_rolling_req,
            rolling=is_rolling_req, deadline=insertion_deadline,
            partition_variant=0, should_stop=should_stop,
        )
        if retry_summary.split_order_ids and (
            not summary.split_order_ids
            or len(retry_summary.rolled_back_order_ids) < len(summary.rolled_back_order_ids)
        ):
            repaired, expanded, summary = retry_repaired, retry_expanded, retry_summary
    if previous is not None and (not summary.split_order_ids or summary.rolled_back_order_ids):
        return previous
    # If frozen Savings routes cannot directly absorb every oversized holdout, keep
    # those holdouts pre-split in the request as pending orders so ALNS can rearrange
    # routes and place orders before iteration 1 instead of dropping them.
    # Never force-split regular deferred rolling backlog orders.
    if summary.rolled_back_order_ids:
        rolled_sources = set(summary.rolled_back_order_ids)
    elif not summary.split_order_ids:
        rolled_sources = set(holdouts)
    else:
        rolled_sources = set()
    if is_rolling_req:
        rolled_sources &= set(holdouts)
    remaining = {
        o.id for o in expanded.orders
        if (o.source_order_id or o.id) in rolled_sources and "::split:" not in o.id
    }
    if remaining and not (should_stop and should_stop()) and (not is_rolling_req or time.perf_counter() < deadline):
        presplit_deadline = (
            min(deadline, time.perf_counter() + 4.0)
            if is_rolling_req
            else max(deadline, time.perf_counter() + 4.0)
        )
        presplit = split_orders_within_deadline(
            expanded,
            force_split_order_ids=remaining,
            target_order_ids=remaining,
            deadline=presplit_deadline,
        )
        expanded = presplit.request
    if previous is not None and is_rolling_req:
        checked = _rolling_plan(expanded, repaired)
        if (checked is None or checked.unassigned_orders or not _is_plan_complete_for_request(full, checked)
                or _rolling_key(checked) >= _rolling_key(previous[1])):
            return previous
        return expanded, checked
    return _pending_split_seed(expanded, repaired)


def _pending_split_seed(
    expanded: FleetOptimizationRequest, repaired: FleetOptimizationResponse,
) -> Tuple[FleetOptimizationRequest, FleetOptimizationResponse]:
    placed_ids = {
        (s.allocation_id or s.order_id)
        for r in repaired.routes
        for s in r.stops
        if s.stop_type == "PICKUP" and (s.allocation_id or s.order_id)
    }
    missing_orders = [o for o in expanded.orders if o.id not in placed_ids]
    repaired.unassigned_orders = [
        UnassignedOrder(
            order_id=o.id,
            order_number=o.order_number,
            reason_code="UNASSIGNED",
            reason_message="Chờ ALNS sắp xếp trước vòng đầu.",
        )
        for o in missing_orders
    ]
    repaired.status = "PARTIAL" if repaired.unassigned_orders else "SUCCESS"
    return expanded, repaired


def _solve_hybrid_worker_bundle(
    request_dict: dict,
    objective_request_dict: dict,
    seed: int,
    time_budget: Optional[float],
    warm_plan: Optional[dict] = None,
    parent_deadline_epoch: Optional[float] = None,
    stop_event_proxy: Optional[Any] = None,
    progress_queue: Optional[Any] = None,
    construction_only: bool = False,
    small_neighborhood: bool = False,
    joint_holdouts: Optional[Set[str]] = None,
) -> Tuple[int, Optional[dict], Optional[dict], List[dict], Optional[str]]:
    """Run Hybrid ALNS worker and return winner plus distinct audited alternative routes."""
    try:
        request = FleetOptimizationRequest(**request_dict)
        objective_request = FleetOptimizationRequest(**objective_request_dict)
        raw_source_ids = {o.source_order_id or o.id for o in objective_request.orders}
        raw_required_source_ids = {
            (o.source_order_id or o.id)
            for o in objective_request.orders
            if (o.source_order_id or o.id)
            in set(getattr(objective_request, "rolling_required_order_ids", ()) or ())
        }
        live_cb = _make_worker_queue_callback(
            f"hybrid-seed-{seed}", len(request.orders), progress_queue
        )
        worker_deadline: Optional[float] = (
            time.perf_counter() + max(0.5, float(time_budget))
            if time_budget is not None
            else None
        )
        if parent_deadline_epoch is not None:
            remaining_wall = max(0.25, float(parent_deadline_epoch) - time.time() - 0.45)
            cap_dl = time.perf_counter() + remaining_wall
            worker_deadline = cap_dl if worker_deadline is None else min(worker_deadline, cap_dl)
        initial_plan = (
            FleetOptimizationResponse.model_validate(warm_plan)
            if warm_plan is not None and not construction_only
            else None
        )
        raw_backup_request = request
        joint_start = None
        joint_full = None
        if joint_holdouts and initial_plan is not None:
            now = time.perf_counter()
            is_rolling_req = objective_request.rolling_next_dispatch_sec is not None
            split_cap = (
                min(10.0, max(4.0, len(joint_holdouts) * 4.0))
                if is_rolling_req
                else min(40.0, max(16.0, len(joint_holdouts) * 7.0))
            )
            split_deadline = now + min(split_cap, (worker_deadline - now) * 0.45) if worker_deadline else now + split_cap
            joint = _joint_split_seed(
                objective_request, initial_plan, joint_holdouts, seed, split_deadline,
                stop_event_proxy.is_set if stop_event_proxy is not None else None,
            )
            if joint is not None:
                joint_full = objective_request
                request, initial_plan = joint
                objective_request = request
                joint_start = initial_plan
                # Allocation counts differ from source counts, so remap fully placed
                # verified updates onto the source-order count before reporting progress.
                joint_source_ids = {o.source_order_id or o.id for o in request.orders}
                raw_source_count = len(raw_source_ids)
                joint_source_count = len(joint_source_ids)
                missing_sources = max(0, raw_source_count - joint_source_count)
                missing_required_sources = len(raw_required_source_ids - joint_source_ids)
                base_live_cb = live_cb

                def _joint_live_cb(payload: Dict[str, Any]) -> None:
                    if base_live_cb is None or payload.get("verified") is not True:
                        return
                    worker_unassigned = int(payload.get("unassigned_count", 0))
                    is_rolling = objective_request.rolling_next_dispatch_sec is not None
                    if not is_rolling:
                        if worker_unassigned > 0 or missing_sources > 0:
                            return
                        base_live_cb(
                            {
                                **payload,
                                "total_orders": raw_source_count,
                                "missing_required_count": missing_required_sources,
                                "unassigned_count": missing_sources,
                                "served_count": joint_source_count,
                                "joint": True,
                            }
                        )
                        return
                    worker_missing_req = int(payload.get("missing_required_count", 0))
                    if worker_missing_req > 0 or missing_required_sources > 0:
                        return
                    unassigned_sources = int(
                        payload.get("unassigned_source_count", worker_unassigned)
                    ) + missing_sources
                    unassigned_sources = min(
                        raw_source_count,
                        max(missing_sources, unassigned_sources),
                    )
                    served_sources = int(
                        payload.get(
                            "served_source_count",
                            max(0, raw_source_count - unassigned_sources),
                        )
                    )
                    served_sources = min(raw_source_count, max(0, served_sources))
                    if served_sources <= 0:
                        return
                    base_live_cb(
                        {
                            **payload,
                            "total_orders": raw_source_count,
                            "missing_required_count": 0,
                            "unassigned_count": unassigned_sources,
                            "served_count": served_sources,
                            "joint": True,
                        }
                    )

                live_cb = _joint_live_cb if base_live_cb is not None else None
            else:
                objective_request = request
        expected_items = {order.id: {item.id for item in order.items} for order in request.orders}
        distinct_days = sorted({v.service_day_index for v in request.vehicles})
        compare_horizons = len(distinct_days) > 1
        has_multi_day_horizon = compare_horizons or (
            request.rolling_next_dispatch_sec is not None
            and max((int(v.available_end_sec) for v in request.vehicles), default=0) > 86_400
        )
        compact_days_hint = (
            _estimate_hybrid_lower_bound_days(request)
            if not construction_only and seed == 0 and compare_horizons and 12 <= len(request.orders) < 80
            else None
        )

        # Với seed 0 trên bài toán đa ngày khi chưa có warm_plan: tự dò từ cận dưới
        # số ngày tối thiểu bằng chính Hybrid ALNS (tăng +1 nếu chưa đủ 100% đơn)
        # thay vì cắt cứng theo Direct OR-Tools.
        solver_request = request
        compact_fallback_plan: Optional[FleetOptimizationResponse] = None
        if compact_days_hint is not None and initial_plan is None and compact_days_hint < len(distinct_days):
            probe_days = compact_days_hint
            while probe_days < len(distinct_days):
                if stop_event_proxy is not None and stop_event_proxy.is_set():
                    break
                rem = (worker_deadline - time.perf_counter()) if worker_deadline is not None else 15.0
                if rem < 2.0:
                    break
                allowed_day_set = set(distinct_days[:probe_days])
                slots = [i for i, v in enumerate(request.vehicles) if v.service_day_index in allowed_day_set]
                compact_req = request_with_vehicle_slots(request, slots)
                if compact_req is None:
                    probe_days += 1
                    continue
                probe_share = (
                    0.35
                    if probe_days == 1 and len(distinct_days) >= 3
                    else (0.50 if probe_days < len(distinct_days) - 1 else 0.72)
                )
                probe_budget = min(rem, max(3.0, rem * probe_share))
                probe_hybrid = PackingAwareHybridALNSOptimizer(
                    compact_req,
                    time_budget_seconds=probe_budget,
                    random_seed=seed,
                    should_split_orders=False,
                    include_benchmarks=False,
                    stop_event=stop_event_proxy,
                    progress_callback=live_cb,
                )
                probe_plan = probe_hybrid.solve(
                    hard_deadline=(
                        min(worker_deadline, time.perf_counter() + probe_budget)
                        if worker_deadline is not None
                        else (time.perf_counter() + probe_budget)
                    )
                )
                req_rest_gap_probe, req_max_weekly_probe = resolve_rest_policy_limits(
                    getattr(request.policy, "driving_rest_policy", None)
                )
                req_drv_map_probe = {d.id: d for d in request.drivers}
                if is_fully_served(
                    probe_plan,
                    set(expected_items),
                    request.policy.max_routes_per_day,
                    expected_items,
                    vehicle_by_id={v.id: v for v in request.vehicles},
                    min_inter_trip_rest_sec=req_rest_gap_probe,
                    max_weekly_driving_sec=req_max_weekly_probe,
                    driver_by_id=req_drv_map_probe,
                ):
                    chosen_probe, obj, extra_probe = _collect_worker_audited_plans(
                        probe_plan,
                        objective_request,
                        expected_items,
                        request.policy.max_routes_per_day,
                        compare_horizons,
                    )
                    alt_dicts = _extract_distinct_alternative_route_dicts(chosen_probe, extra_probe)
                    probe_stubs = getattr(probe_plan, "_alns_pool_route_dicts", None)
                    if probe_stubs:
                        alt_dicts.extend(probe_stubs)
                    return seed, chosen_probe.model_dump(), obj.model_dump(), alt_dicts, None
                if probe_plan.routes and compact_fallback_plan is None:
                    compact_fallback_plan = probe_plan
                probe_days += 1

        # Nếu bất kỳ seed nào nhận được warm_plan đã hoàn tất trong K ngày (< tổng số ngày mở),
        # giữ bước tinh chỉnh tập trung trên đúng K ngày đó để mọi seed tối ưu công bằng.
        req_veh_map = {v.id: v for v in request.vehicles}
        req_drv_map = {d.id: d for d in request.drivers}
        req_rest_gap, req_max_weekly = resolve_rest_policy_limits(
            getattr(request.policy, "driving_rest_policy", None)
        )
        if (
            initial_plan is not None
            and initial_plan.routes
            and not construction_only
            and len(distinct_days) > 1
            and is_fully_served(
                initial_plan,
                set(expected_items),
                request.policy.max_routes_per_day,
                expected_items,
                vehicle_by_id=req_veh_map,
                min_inter_trip_rest_sec=req_rest_gap,
                max_weekly_driving_sec=req_max_weekly,
                driver_by_id=req_drv_map,
            )
        ):
            warm_days = max(r.service_day_index + 1 for r in initial_plan.routes)
            if 1 <= warm_days < len(distinct_days):
                allowed_day_set = set(distinct_days[:warm_days])
                slots = [i for i, v in enumerate(request.vehicles) if v.service_day_index in allowed_day_set]
                narrowed = request_with_vehicle_slots(request, slots)
                if narrowed is not None:
                    solver_request = narrowed

        rem_budget = (
            max(0.5, worker_deadline - time.perf_counter())
            if worker_deadline is not None
            else 15.0
        )
        # Diversify the daytime search only when every order can plausibly run in daytime shifts;
        # otherwise spread large multi-day searches across parallel-fleet & economic seeds.
        daytime_seed = (
            (seed % 6 == 1 if construction_only else seed in (1, 2))
            and initial_plan is None
            and len(request.orders) >= 80
            and _can_seed_run_daytime_only(solver_request)
        )
        if daytime_seed:
            solver_request = _daytime_seed_request(solver_request)
        diversification_mode = "standard"
        if not daytime_seed and has_multi_day_horizon and len(request.orders) >= 80:
            if seed < 3:
                if seed == 1:
                    diversification_mode = "fleet_parallel"
                elif seed == 2:
                    diversification_mode = "economic_diverse"
            else:
                mode_slot = (seed - 3) % 3
                if mode_slot == 0:
                    diversification_mode = "economic_diverse"
                elif mode_slot == 1:
                    diversification_mode = "fleet_parallel"
        stopped_already = stop_event_proxy is not None and stop_event_proxy.is_set()
        ortools_seed_pool = (
            _extract_safe_ortools_seed_pool(
                solver_request,
                seed=seed,
                available_budget=min(rem_budget, 12.0),
                min_budget=5.0,
            )
            if not construction_only and initial_plan is None and len(solver_request.orders) >= 4 and not stopped_already
            else None
        )
        if ortools_seed_pool is not None and worker_deadline is not None:
            rem_budget = max(0.5, worker_deadline - time.perf_counter())

        initial_is_verified = False
        if initial_plan is not None:
            if request.rolling_next_dispatch_sec is not None:
                initial_is_verified = (
                    bool(initial_plan.routes)
                    and all(
                        route.spatial_validation is not None and bool(route.spatial_validation.is_valid)
                        for route in initial_plan.routes
                    )
                )
            else:
                initial_is_verified = is_fully_served(
                    initial_plan,
                    set(expected_items),
                    solver_request.policy.max_routes_per_day,
                    expected_items,
                    vehicle_by_id=req_veh_map,
                    min_inter_trip_rest_sec=req_rest_gap,
                    max_weekly_driving_sec=req_max_weekly,
                    driver_by_id=req_drv_map,
                )

        if (joint_full is not None and joint_start is not None and joint_holdouts
                and joint_full.rolling_next_dispatch_sec is not None
                and not joint_start.unassigned_orders and not stopped_already
                and _is_plan_complete_for_request(joint_full, joint_start)):
            checked = _rolling_plan(request, joint_start)
            if checked is not None and not checked.unassigned_orders:
                # Preserve the entire first repair before releasing a split group.
                # The alternative has its own allocation map and must be audited
                # against that map before the native ALNS can use it.
                joint_start = initial_plan = checked
                if live_cb is not None and save_verified_plan_backup(
                    raw_backup_request, strategy_key=f"hybrid-seed-{seed}-first-repair",
                    strategy_label=f"ALNS {seed}", plan=checked,
                ) is not None:
                    live_cb({
                        "verified": True, "phase": "ALNS", "unassigned_count": 0,
                        "served_source_count": len(raw_source_ids), "active_routes": len(checked.routes),
                        "est_sel_score": _rolling_key(checked)[1], "est_cost_vnd": checked.total_cost_vnd,
                        "cost_with_lateness": plan_cost_with_lateness(checked),
                    })
                now = time.perf_counter()
                retry_end = now + min(4.0, max(0.0, (worker_deadline - now) * 0.25) if worker_deadline else 4.0)
                if retry_end > now + 0.5 and not (stop_event_proxy and stop_event_proxy.is_set()):
                    alternative = _joint_split_seed(
                        joint_full, checked, joint_holdouts, 2 * seed + 1, retry_end,
                        stop_event_proxy.is_set if stop_event_proxy is not None else None,
                    )
                    if alternative is not None and alternative[1] is not checked:
                        candidate_request, candidate = alternative
                        if (_is_plan_complete_for_request(joint_full, candidate)
                                and _rolling_key(candidate) < _rolling_key(checked)):
                            request = solver_request = objective_request = candidate_request
                            joint_start = initial_plan = candidate
                            expected_items = {o.id: {item.id for item in o.items} for o in request.orders}
        hybrid = PackingAwareHybridALNSOptimizer(
            solver_request,
            time_budget_seconds=(rem_budget if worker_deadline is not None else None),
            random_seed=seed,
            initial_plan=initial_plan,
            initial_plan_is_verified=initial_is_verified,
            ortools_seed_pool=ortools_seed_pool,
            should_split_orders=False,
            include_benchmarks=False,
            diversification_mode=diversification_mode,
            stop_event=stop_event_proxy,
            progress_callback=live_cb,
            **({"construction_only": True} if construction_only else {}),
            **({"small_neighborhood": True} if small_neighborhood and initial_is_verified else {}),
            **({"backup_request": raw_backup_request} if raw_backup_request is not solver_request else {}),
        )
        explicit_safety = effective_safety_limit_seconds(request)
        if explicit_safety is not None and worker_deadline is not None:
            safety_sec = float(explicit_safety)
            budget_num = float(time_budget) if time_budget is not None else safety_sec
            headroom = max(0.0, safety_sec - budget_num)
            max_ceiling = time.perf_counter() + max(0.5, safety_sec) - 1.0
            if parent_deadline_epoch is not None:
                max_ceiling = min(max_ceiling, worker_deadline)
            audit_grace = (
                min(10.0 if len(request.orders) >= 50 else 6.0, headroom * 0.5)
                if warm_plan is None and not request.early_stop_patience and budget_num >= 40.0 and headroom >= 12.0
                else 0.0
            )
            hybrid_hard_deadline: Optional[float] = min(max_ceiling, worker_deadline + audit_grace)
            if parent_deadline_epoch is not None:
                hybrid_hard_deadline = min(hybrid_hard_deadline, worker_deadline)
                rem_for_worker = max(0.25, worker_deadline - time.perf_counter())
                hybrid_limit = getattr(hybrid, "time_limit_sec", None)
                if hybrid_limit is not None and hybrid_limit > rem_for_worker:
                    hybrid.time_limit_sec = rem_for_worker
        elif worker_deadline is not None:
            hybrid_hard_deadline = worker_deadline
            rem_for_worker = max(0.25, worker_deadline - time.perf_counter())
            hybrid_limit = getattr(hybrid, "time_limit_sec", None)
            if hybrid_limit is not None and hybrid_limit > rem_for_worker:
                hybrid.time_limit_sec = rem_for_worker
        else:
            hybrid_hard_deadline = None
        plan = hybrid.solve(hard_deadline=hybrid_hard_deadline)
        if joint_start is not None:
            if not plan.routes:
                plan = joint_start
            elif plan is not joint_start:
                object.__setattr__(plan, "_audited_alternatives", [joint_start, *getattr(plan, "_audited_alternatives", ())])
        if not plan.routes and compact_fallback_plan is not None:
            plan = compact_fallback_plan
        if not plan.routes:
            return seed, None, None, [], f"Packing-aware Hybrid ALNS (seed {seed}) không trả về tuyến."
        chosen_plan, obj, extra_plans = _collect_worker_audited_plans(
            plan,
            objective_request,
            expected_items,
            request.policy.max_routes_per_day,
            compare_horizons,
        )
        if objective_request.rolling_next_dispatch_sec is not None:
            alt_dicts = [extra.model_dump() for extra in extra_plans]
            pool_stubs = getattr(plan, "_alns_pool_route_dicts", None)
            if pool_stubs:
                alt_dicts.extend(pool_stubs)
        else:
            alt_dicts = _extract_distinct_alternative_route_dicts(chosen_plan, extra_plans)
            pool_stubs = getattr(plan, "_alns_pool_route_dicts", None)
            if pool_stubs:
                alt_dicts.extend(pool_stubs)
        return seed, chosen_plan.model_dump(), obj.model_dump(), alt_dicts, None
    except Exception as exc:
        return seed, None, None, [], str(exc)


def _run_hybrid_seed_worker(
    request_dict: dict,
    objective_request_dict: dict,
    seed: int,
    time_budget: float,
    warm_plan: Optional[dict] = None,
) -> Tuple[int, Optional[dict], Optional[dict], Optional[str]]:
    """Worker function for concurrent Hybrid ALNS seeds compatible with Windows spawn."""
    seed_id, plan_dict, obj_dict, _alts, error = _solve_hybrid_worker_bundle(
        request_dict,
        objective_request_dict,
        seed,
        time_budget,
        warm_plan,
    )
    return seed_id, plan_dict, obj_dict, error


def _run_hybrid_pool_worker(
    request_dict: dict,
    objective_request_dict: dict,
    seed: int,
    time_budget: Optional[float],
    warm_plan: Optional[dict] = None,
    parent_deadline_epoch: Optional[float] = None,
    stop_event_proxy: Optional[Any] = None,
    progress_queue: Optional[Any] = None,
    construction_only: bool = False,
    small_neighborhood: bool = False,
    joint_holdouts: Optional[Set[str]] = None,
) -> Tuple[int, Optional[dict], Optional[dict], List[dict], Optional[str]]:
    """Pool worker wrapper carrying deduplicated audited alternative routes across IPC."""
    extra_kw: Dict[str, Any] = {}
    if stop_event_proxy is not None:
        extra_kw["stop_event_proxy"] = stop_event_proxy
    if progress_queue is not None:
        extra_kw["progress_queue"] = progress_queue
    if construction_only:
        extra_kw["construction_only"] = True
    if joint_holdouts:
        extra_kw["joint_holdouts"] = joint_holdouts
    if small_neighborhood:
        extra_kw["small_neighborhood"] = True
    return _solve_hybrid_worker_bundle(
        request_dict,
        objective_request_dict,
        seed,
        time_budget,
        warm_plan,
        parent_deadline_epoch=parent_deadline_epoch,
        **extra_kw,
    )


_REAL_HYBRID_WORKER = _run_hybrid_seed_worker


def _solve_ils_worker_bundle(
    request_dict: dict,
    objective_request_dict: dict,
    seed: int,
    time_budget: Optional[float],
    parent_deadline_epoch: Optional[float] = None,
    stop_event_proxy: Optional[Any] = None,
    progress_queue: Optional[Any] = None,
) -> Tuple[int, Optional[dict], Optional[dict], List[dict], Optional[str]]:
    """Run ILS worker and return winner plus distinct audited alternative routes."""
    try:
        with scoped_spatial_cache():
            request = FleetOptimizationRequest(**request_dict)
            objective_request = FleetOptimizationRequest(**objective_request_dict)
            live_cb = _make_worker_queue_callback(
                f"ils-seed-{seed}", len(request.orders), progress_queue
            )
            effective_budget: Optional[float] = max(0.5, float(time_budget)) if time_budget is not None else None
            if parent_deadline_epoch is not None:
                cap_bud = max(0.25, float(parent_deadline_epoch) - time.time() - 0.45)
                effective_budget = cap_bud if effective_budget is None else min(effective_budget, cap_bud)
            worker_deadline: Optional[float] = (
                time.perf_counter() + effective_budget
                if effective_budget is not None
                else None
            )
            optimizer = PackingAwareILSOptimizer(
                request,
                max_iterations=2000 if effective_budget is None else 400,
                time_budget_seconds=effective_budget,
                random_seed=seed,
                include_benchmarks=False,
                should_split_orders=False,
                stop_event=stop_event_proxy,
                progress_callback=live_cb,
            )
            plan = optimizer.solve(hard_deadline=worker_deadline)
            if not plan.routes:
                return seed, None, None, [], f"Packing-aware ILS (seed {seed}) không trả về tuyến."
            expected_items = {order.id: {item.id for item in order.items} for order in request.orders}
            compare_horizons = len({v.service_day_index for v in request.vehicles}) > 1
            chosen_plan, obj, extra_plans = _collect_worker_audited_plans(
                plan,
                objective_request,
                expected_items,
                request.policy.max_routes_per_day,
                compare_horizons,
            )
            alt_dicts = (
                [extra.model_dump() for extra in extra_plans]
                if objective_request.rolling_next_dispatch_sec is not None
                else _extract_distinct_alternative_route_dicts(chosen_plan, extra_plans)
            )
            return seed, chosen_plan.model_dump(), obj.model_dump(), alt_dicts, None
    except Exception as exc:
        return seed, None, None, [], str(exc)


def _run_ils_seed_worker(
    request_dict: dict,
    objective_request_dict: dict,
    seed: int,
    time_budget: float,
) -> Tuple[int, Optional[dict], Optional[dict], Optional[str]]:
    """Worker function for concurrent Packing-aware ILS compatible with Windows spawn."""
    seed_id, plan_dict, obj_dict, _alts, error = _solve_ils_worker_bundle(
        request_dict,
        objective_request_dict,
        seed,
        time_budget,
    )
    return seed_id, plan_dict, obj_dict, error


def _run_ils_pool_worker(
    request_dict: dict,
    objective_request_dict: dict,
    seed: int,
    time_budget: float,
    parent_deadline_epoch: Optional[float] = None,
    stop_event_proxy: Optional[Any] = None,
    progress_queue: Optional[Any] = None,
) -> Tuple[int, Optional[dict], Optional[dict], List[dict], Optional[str]]:
    """Pool ILS worker wrapper carrying deduplicated audited alternative routes across IPC."""
    extra_kw: Dict[str, Any] = {}
    if stop_event_proxy is not None:
        extra_kw["stop_event_proxy"] = stop_event_proxy
    if progress_queue is not None:
        extra_kw["progress_queue"] = progress_queue
    return _solve_ils_worker_bundle(
        request_dict,
        objective_request_dict,
        seed,
        time_budget,
        parent_deadline_epoch=parent_deadline_epoch,
        **extra_kw,
    )


_REAL_ILS_WORKER = _run_ils_seed_worker


def _run_direct_span_worker(
    request_dict: dict,
    objective_request_dict: dict,
    direct_dict: dict,
    target_days: int,
    time_budget: float,
) -> Tuple[int, Optional[dict], Optional[dict], Optional[str]]:
    """Refine a feasible direct-dedicated schedule within its target day span."""
    try:
        with scoped_spatial_cache():
            request = FleetOptimizationRequest(**request_dict)
            objective_request = FleetOptimizationRequest(**objective_request_dict)
            direct_metric = BenchmarkMetric.model_validate(direct_dict)
            slots = [
                idx
                for idx, vehicle in enumerate(request.vehicles)
                if vehicle.service_day_index < target_days
            ]
            optimizer = MultiStartFleetOptimizer(request)
            deadline = time.perf_counter() + max(0.5, float(time_budget))
            plan = optimizer._search_direct_span(slots, direct_metric, deadline)
            if plan is None or not plan.routes:
                return (
                    target_days,
                    None,
                    None,
                    "Packing-aware Hybrid ALNS (Direct warm-start) không trả về tuyến.",
                )
            obj = apply_planning_objective(objective_request, plan)
            return target_days, plan.model_dump(), obj.model_dump(), None
    except Exception as exc:
        return target_days, None, None, str(exc)


def _plan_signature(plan: FleetOptimizationResponse) -> Tuple:
    """Distinct structural signature to deduplicate identical routes."""
    return tuple(
        sorted(
            (
                route.service_day_index,
                route.route_id or route.vehicle_id,
                tuple(
                    (
                        stop.stop_type,
                        stop.allocation_id or stop.order_id,
                        tuple(sorted(stop.items_loaded or stop.items_unloaded)),
                    )
                    for stop in route.stops
                ),
            )
            for route in plan.routes
        )
    )


def _candidate_lexicographic_key(
    item: Tuple[SearchStrategy, FleetOptimizationResponse, int],
) -> Tuple[int, int, int, int, int]:
    _, plan, objective = item
    breakdown = plan.planning_objective
    if breakdown is not None:
        extra_order_trips = breakdown.extra_order_trips
        active_route_count = (
            breakdown.active_route_count
            if breakdown.active_route_count > 0 or not plan.routes
            else len(plan.routes)
        )
        physical_vehicle_count = (
            breakdown.physical_vehicle_count
            if breakdown.physical_vehicle_count > 0 or not plan.routes
            else len({r.vehicle_id for r in plan.routes if r.vehicle_id})
        )
    else:
        trips_by_order: Dict[str, Set[str]] = {}
        for idx, route in enumerate(plan.routes):
            r_key = route.route_id or f"{route.vehicle_id}::{idx}"
            for stop in route.stops:
                oid = stop.order_id or (
                    stop.allocation_id.split("::split:")[0]
                    if stop.allocation_id
                    else ""
                )
                if oid:
                    trips_by_order.setdefault(oid, set()).add(r_key)
        extra_order_trips = sum(
            max(0, len(r_keys) - 1) for r_keys in trips_by_order.values()
        )
        active_route_count = len(plan.routes)
        physical_vehicle_count = len(
            {r.vehicle_id for r in plan.routes if r.vehicle_id}
        )
    return (
        extra_order_trips,
        active_route_count,
        objective,
        plan.total_cost_vnd,
        physical_vehicle_count,
    )


def _candidate_selection_key(
    item: Tuple[SearchStrategy, FleetOptimizationResponse, int], compare_horizons: bool = True,
) -> Tuple[int, ...]:
    grouping, routes, objective, operating, vehicles = _candidate_lexicographic_key(item)
    return grouping, objective, operating, routes, vehicles


def _handoff_allocations(plan: FleetOptimizationResponse) -> Optional[Dict[str, str]]:
    """Allow reloading a package only across a complete, named warehouse handoff."""
    allocations: Dict[str, str] = {}
    for h in plan.transfer_handoffs:
        inbound, outbound = h.inbound_allocation_id, h.outbound_allocation_id
        if (not inbound or not outbound or inbound == outbound or inbound in allocations
                or outbound in allocations or h.inbound_route_id == h.outbound_route_id):
            return None
        allocations[inbound] = allocations[outbound] = h.order_id
        legs = []
        for aid, rid, driver in ((inbound, h.inbound_route_id, h.inbound_driver_id),
                                 (outbound, h.outbound_route_id, h.outbound_driver_id)):
            pair = [(r, s) for r in plan.routes for s in r.stops if s.allocation_id == aid]
            if len(pair) != 2 or any(r.route_id != rid or r.driver_id != driver or s.order_id != h.order_id
                                     for r, s in pair):
                return None
            pickup, delivery = pair[0][1], pair[1][1]
            if (pickup.stop_type != "PICKUP" or delivery.stop_type != "DELIVERY"
                    or pickup.items_unloaded or delivery.items_loaded
                    or len(pickup.items_loaded) != h.package_count
                    or len(set(pickup.items_loaded)) != h.package_count
                    or sorted(pickup.items_loaded) != sorted(delivery.items_unloaded)):
                return None
            legs.append((pickup, delivery))
        (start, deposit), (reload, end) = legs
        if (deposit.hub_location_id != h.warehouse_id or reload.hub_location_id != h.warehouse_id
                or sorted(start.items_loaded) != sorted(reload.items_loaded)
                or (h.package_ids and sorted(h.package_ids) != sorted(start.items_loaded))
                or not (deposit.departure_time_sec == h.received_sec <= h.ready_sec
                        <= h.outbound_pickup_sec == reload.arrival_time_sec)
                or end.departure_time_sec != h.delivered_sec):
            return None
    return allocations


def is_fully_served(
    plan: FleetOptimizationResponse,
    all_order_ids: Set[str],
    max_routes_per_day: Optional[int] = None,
    expected_items: Optional[Dict[str, Set[str]]] = None,
    *,
    vehicle_by_id: Optional[Dict[str, Any]] = None,
    min_inter_trip_rest_sec: int = 0,
    max_weekly_driving_sec: Optional[int] = None,
    driver_by_id: Optional[Dict[str, Any]] = None,
) -> bool:
    """Check whether a plan delivers 100% of requested orders without violations."""
    if plan.status != "SUCCESS":
        return False
    if plan.unassigned_orders:
        return False
    if not all(
        route.spatial_validation and route.spatial_validation.is_valid
        for route in plan.routes
    ):
        return False

    transfers = _handoff_allocations(plan)
    if transfers is None:
        return False
    reloads = {h.outbound_allocation_id for h in plan.transfer_handoffs}
    served_order_ids: Set[str] = set()
    global_loaded_items: Set[str] = set()
    for route in plan.routes:
        previous_departure_sec = route.start_time_sec
        route_loaded_items: Set[str] = set()
        route_unloaded_items: Set[str] = set()
        for stop in route.stops:
            time_breakdown = (
                stop.travel_time_sec,
                stop.waiting_time_sec,
                stop.service_time_sec,
            )
            if any(value is not None for value in time_breakdown):
                if any(value is None for value in time_breakdown):
                    return False
                if (
                    stop.arrival_time_sec - previous_departure_sec
                    != stop.travel_time_sec + stop.waiting_time_sec
                    or stop.departure_time_sec - stop.arrival_time_sec
                    != stop.service_time_sec
                ):
                    return False
            previous_departure_sec = stop.departure_time_sec
            raw_id = stop.allocation_id or stop.order_id
            allocation_id = transfers.get(raw_id, raw_id)
            if allocation_id and stop.stop_type == "DELIVERY":
                served_order_ids.add(allocation_id)
            if expected_items is not None:
                permitted = expected_items.get(allocation_id, set())
                if not set(stop.items_loaded + stop.items_unloaded).issubset(permitted):
                    return False
            if stop.stop_type == "PICKUP":
                for item_id in stop.items_loaded:
                    if item_id in route_loaded_items or (raw_id not in reloads and item_id in global_loaded_items):
                        return False
                    route_loaded_items.add(item_id)
                    if raw_id not in reloads:
                        global_loaded_items.add(item_id)
            elif stop.stop_type == "DELIVERY":
                for item_id in stop.items_unloaded:
                    if item_id not in route_loaded_items or item_id in route_unloaded_items:
                        return False
                    route_unloaded_items.add(item_id)
        if route_loaded_items != route_unloaded_items:
            return False

        return_breakdown = (
            route.return_travel_time_sec,
            route.return_waiting_time_sec,
        )
        if any(value is not None for value in return_breakdown):
            if any(value is None for value in return_breakdown):
                return False
            if (
                route.end_time_sec - previous_departure_sec
                != route.return_travel_time_sec + route.return_waiting_time_sec
            ):
                return False

    if expected_items is not None and global_loaded_items != set().union(*expected_items.values()):
        return False
    if served_order_ids != all_order_ids:
        return False

    # Bất biến TMS: Chống trùng xe/tài xế trong ngày và chồng lịch xuyên ngày / thiếu giờ nghỉ giữa 2 chuyến
    # Chỉ kích hoạt khi có ngữ cảnh fleet (vehicle_by_id) hoặc chính sách nghỉ giữa chuyến,
    # giữ tương thích cho các unit test mock cũ dùng giờ tương đối theo ngày.
    if (
        vehicle_by_id is not None
        or min_inter_trip_rest_sec > 0
        or max_weekly_driving_sec is not None
    ):
        if check_cross_day_resource_conflicts(
            plan.routes,
            vehicle_by_id or {},
            min_inter_trip_rest_sec=min_inter_trip_rest_sec,
            max_weekly_driving_sec=max_weekly_driving_sec,
            driver_by_id=driver_by_id,
        ):
            return False

    if max_routes_per_day is not None:
        routes_per_day: Dict[int, int] = {}
        for route in plan.routes:
            day_idx = route.service_day_index
            routes_per_day[day_idx] = routes_per_day.get(day_idx, 0) + 1
            if routes_per_day[day_idx] > max_routes_per_day:
                return False

    return True


def _is_plan_complete_for_request(
    base_request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
    *,
    max_routes_per_day: Optional[int] = None,
    vehicle_by_id: Optional[Dict[str, Any]] = None,
    min_inter_trip_rest_sec: int = 0,
    max_weekly_driving_sec: Optional[int] = None,
    driver_by_id: Optional[Dict[str, Any]] = None,
) -> bool:
    """Validate 100% order/package coverage allowing mixed static/dynamic ``::split:<n>`` layouts."""
    expanded = build_expanded_request_for_plan(base_request, plan)
    base_expected_by_source: Dict[str, Set[str]] = {}
    for o in base_request.orders:
        src = o.source_order_id or o.id
        base_expected_by_source.setdefault(src, set()).update(it.id for it in o.items)

    expanded_by_source: Dict[str, Set[str]] = {}
    for o in expanded.orders:
        src = o.source_order_id or o.id
        part_items = {it.id for it in o.items}
        existing_set = expanded_by_source.setdefault(src, set())
        if existing_set & part_items:
            return False
        existing_set.update(part_items)

    if expanded_by_source != base_expected_by_source:
        return False

    plan_order_ids = {o.id for o in expanded.orders}
    plan_expected_items = {o.id: {it.id for it in o.items} for o in expanded.orders}
    return is_fully_served(
        plan,
        plan_order_ids,
        max_routes_per_day=max_routes_per_day,
        expected_items=plan_expected_items,
        vehicle_by_id=vehicle_by_id,
        min_inter_trip_rest_sec=min_inter_trip_rest_sec,
        max_weekly_driving_sec=max_weekly_driving_sec,
        driver_by_id=driver_by_id,
    )


def _rolling_plan(
    request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
) -> Optional[FleetOptimizationResponse]:
    if not plan.routes or plan.status not in ("SUCCESS", "PARTIAL"):
        return None
    departure_day = min((vehicle.service_day_index for vehicle in request.vehicles), default=0)
    if any(route.service_day_index != departure_day for route in plan.routes):
        return None
    request = build_expanded_request_for_plan(request, plan)
    transfers = _handoff_allocations(plan)
    if transfers is None:
        return None
    served = {transfers.get(stop.allocation_id, stop.allocation_id or stop.order_id)
              for route in plan.routes for stop in route.stops if stop.stop_type == "DELIVERY"}
    orders = {order.id: order for order in request.orders}
    if not served or not served.issubset(orders):
        return None
    served_sources = {orders[oid].source_order_id or oid for oid in served}
    if not set(request.rolling_required_order_ids).issubset(served_sources):
        return None
    if any((order.source_order_id or order.id) in served_sources and order.id not in served
           for order in request.orders):
        return None
    expected = {oid: {item.id for item in orders[oid].items} for oid in served}
    rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
    checked = plan.model_copy(update={"status": "SUCCESS", "unassigned_orders": []})
    if not is_fully_served(
        checked, set(expected), request.policy.max_routes_per_day, expected,
        vehicle_by_id={vehicle.id: vehicle for vehicle in request.vehicles},
        min_inter_trip_rest_sec=rest, max_weekly_driving_sec=weekly,
        driver_by_id={driver.id: driver for driver in request.drivers},
    ):
        return None
    bind_request_grace_context(request)
    deferred: Dict[str, UnassignedOrder] = {}
    fees: Dict[str, int] = {}
    for index, order in enumerate(request.orders):
        if order.id in served:
            continue
        source = order.source_order_id or order.id
        deferred[source] = UnassignedOrder(
            order_id=source, order_number=order.source_order_number or order.order_number,
            reason_code="DEFERRED_ROLLING_DISPATCH",
            reason_message="Chờ đợt điều phối tiếp theo.",
        )
        pickup_node = len(request.vehicles) + index * 2
        seconds = request.duration_matrix_seconds[pickup_node][pickup_node + 1]
        if request.rolling_next_dispatch_sec is not None and math.isfinite(seconds) and seconds >= 0:
            fee = calculate_late_delivery_penalty(
                order, int(request.rolling_next_dispatch_sec + seconds), request.policy,
            )
            fees[source] = max(fee, fees.get(source, 0))
    checked.status = "PARTIAL" if deferred else "SUCCESS"
    checked.unassigned_orders = list(deferred.values())
    checked.benchmarks = None
    checked.deferred_late_penalty_estimate_vnd = sum(fees.values())
    apply_planning_objective(request, checked)
    return checked


def _rolling_key(plan: FleetOptimizationResponse) -> Tuple[int, ...]:
    # Calendar salary is already included. Deferred costs are estimates only.
    obj = plan.planning_objective
    seconds, drivers = departure_work(plan) or (0, 0)
    return (len(plan.unassigned_orders), obj.selection_score_vnd if obj else plan.total_cost_vnd,
            -seconds, -drivers)


def _rematch_drivers(request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
                     stats: Dict[str, Any]) -> FleetOptimizationResponse:
    """Keep the audited timetable and cargo intact, including when CP-SAT found no merge."""
    stats.update(driver_status="ineligible", driver_saving_vnd=0, driver_changes=0,
                 driver_before_vnd=plan.total_cost_vnd)
    if (not request.drivers or plan.transfer_handoffs or not plan.routes
            or any(r.cost is None for r in plan.routes)):
        return plan
    trial = plan.model_copy(deep=True)
    try:
        DriverMatcher(request).assign_drivers_to_routes(trial.routes)
    except ValueError as exc:
        stats.update(driver_status="infeasible", driver_reason=str(exc))
        return plan
    changes = sum(a.driver_id != b.driver_id for a, b in zip(plan.routes, trial.routes))
    stats.update(driver_status="unchanged", driver_attempted_changes=changes)
    if not changes:
        return plan
    trial.total_cost_vnd = sum(r.cost.total_cost_vnd for r in trial.routes if r.cost)
    if request.rolling_next_dispatch_sec is not None:
        checked = _rolling_plan(request, trial)
    else:
        rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
        checked = trial if _is_plan_complete_for_request(
            request, trial, max_routes_per_day=request.policy.max_routes_per_day,
            vehicle_by_id={v.id: v for v in request.vehicles},
            driver_by_id={d.id: d for d in request.drivers},
            min_inter_trip_rest_sec=rest, max_weekly_driving_sec=weekly,
        ) else None
        if checked is not None:
            apply_planning_objective(build_expanded_request_for_plan(request, checked), checked)
    if checked is None:
        stats["driver_status"] = "invalid"
        return plan
    if checked.total_cost_vnd >= plan.total_cost_vnd or _rolling_key(checked) >= _rolling_key(plan):
        stats["driver_status"] = "no_improvement"
        return plan
    stats.update(driver_status="accepted", driver_changes=changes,
                 driver_saving_vnd=plan.total_cost_vnd - checked.total_cost_vnd)
    return checked


def _post_search_note(info: Dict[str, Any]) -> str:
    cp = (f"CP-SAT chạy {info['cp_calls']} lần, giảm chi phí vận hành "
          f"{info['cp_with_matching_saving_vnd']} đ (đã gồm ghép tài xế)"
          if info.get("cp_calls") else "CP-SAT không chạy")
    status = {
        "accepted": "đã áp dụng", "unchanged": "giữ nguyên tài xế",
        "infeasible": "không ghép được", "invalid": "không qua kiểm tra",
        "no_improvement": "không cải thiện", "deadline": "hết thời gian",
        "ineligible": "không đủ điều kiện",
    }.get(info.get("driver_status"), "chưa chạy")
    polish = (f" Tinh chỉnh sau ghép giảm {info['polish_saving_vnd']} đ."
              if "polish_saving_vnd" in info else "")
    return (f"{cp}.{polish} Phân công lại độc lập ({status}), đổi {info.get('driver_changes', 0)} tuyến, "
            f"giảm thêm {info.get('driver_saving_vnd', 0)} đ.")


def _plan_days(plan: FleetOptimizationResponse) -> int:
    return route_schedule_span_days(plan.routes)


def select_ranked_candidates(
    evaluated_runs: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]],
    all_order_ids: Set[str],
    max_candidates: int = 3,
    max_routes_per_day: Optional[int] = None,
    expected_items: Optional[Dict[str, Set[str]]] = None,
    compare_horizons: bool = False,
    *,
    vehicle_by_id: Optional[Dict[str, Any]] = None,
    min_inter_trip_rest_sec: int = 0,
    max_weekly_driving_sec: Optional[int] = None,
    driver_by_id: Optional[Dict[str, Any]] = None,
    base_request: Optional[FleetOptimizationRequest] = None,
) -> Tuple[List[FleetOptimizationCandidate], int, List[str]]:
    """Pure selection and ranking function to allow isolated unit testing.

    Returns:
        (candidates, fully_served_count, diagnostics)
    """
    diagnostics: List[str] = []
    if base_request is not None:
        fully_served_runs = [
            (strategy, plan, objective)
            for strategy, plan, objective in evaluated_runs
            if _is_plan_complete_for_request(
                base_request,
                plan,
                max_routes_per_day=max_routes_per_day,
                vehicle_by_id=vehicle_by_id,
                min_inter_trip_rest_sec=min_inter_trip_rest_sec,
                max_weekly_driving_sec=max_weekly_driving_sec,
                driver_by_id=driver_by_id,
            )
        ]
    else:
        fully_served_runs = [
            (strategy, plan, objective)
            for strategy, plan, objective in evaluated_runs
            if is_fully_served(
                plan,
                all_order_ids,
                max_routes_per_day=max_routes_per_day,
                expected_items=expected_items,
                vehicle_by_id=vehicle_by_id,
                min_inter_trip_rest_sec=min_inter_trip_rest_sec,
                max_weekly_driving_sec=max_weekly_driving_sec,
                driver_by_id=driver_by_id,
            )
        ]
    fully_served_count = len(fully_served_runs)

    if fully_served_runs:
        def rank(item):
            return _candidate_selection_key(item, compare_horizons)

        fully_served_runs.sort(key=rank)
        if compare_horizons:
            # Reserve a place for the best verified plan of each duration before
            # filling unused places with other route arrangements.
            representatives = {}
            for item in fully_served_runs:
                representatives.setdefault(_plan_days(item[1]), item)
            first = fully_served_runs[0]
            other_days = sorted((d for d in representatives if d != _plan_days(first[1])),
                                key=lambda d: (abs(d - _plan_days(first[1])), d))
            preferred = [first, *(representatives[d] for d in other_days[:max_candidates - 1])]
            fully_served_runs = sorted(preferred, key=rank) + fully_served_runs

        distinct_candidates: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]] = []
        seen_signatures: Set[Tuple] = set()

        for strategy, plan, objective in fully_served_runs:
            sig = _plan_signature(plan)
            if sig in seen_signatures:
                continue
            seen_signatures.add(sig)
            distinct_candidates.append((strategy, plan, objective))
            if len(distinct_candidates) >= max_candidates:
                break

        distinct_candidates.sort(key=rank)
        if len(distinct_candidates) < max_candidates:
            diagnostics.append(
                f"Đã tìm thấy {fully_served_count} lượt giao đủ 100% đơn, trong đó có "
                f"{len(distinct_candidates)} phương án có lộ trình khác biệt."
            )

        candidates = [
            FleetOptimizationCandidate(
                rank=index + 1,
                search_strategy=strategy.label,
                solver_objective=objective,
                is_best_found=(index == 0),
                result=plan,
            )
            for index, (strategy, plan, objective) in enumerate(distinct_candidates)
        ]
        return candidates, fully_served_count, diagnostics

    return [], 0, ["Chưa tìm được lịch giao đủ toàn bộ đơn và kiện trong ngân sách tìm kiếm."]


class MultiStartFleetOptimizer:
    """Manages Hybrid seed runs, ILS, CP-SAT recombination, validation, ranking, and Direct safety net."""

    def __init__(
        self,
        request: FleetOptimizationRequest,
        strategies: Optional[List[SearchStrategy]] = None,
        cancel_event: Optional[Any] = None,
        stop_event: Optional[Any] = None,
        progress_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
        *,
        _allow_sharding: bool = True,
        _allow_process_pool: bool = True,
        _skip_preprocessing: bool = False,
        _include_benchmarks: bool = True,
        preserve_demo_balance: bool = False,
    ):
        self._created_at = time.perf_counter()
        self.cancel_event = cancel_event
        self.stop_event = stop_event
        self.progress_callback = progress_callback
        self._allow_sharding = _allow_sharding
        self._allow_process_pool = _allow_process_pool
        self._include_benchmarks = _include_benchmarks
        self.preserve_demo_balance = (
            preserve_demo_balance or getattr(request, "planning_mode", "ECONOMY") == "BALANCED"
        )
        if _skip_preprocessing:
            self.request = request
            self.raw_pruned_request = request
            self.holdout_order_ids: Set[str] = set()
            self.all_orders_held_out = False
            self._presplit_deadline: Optional[float] = None
            self.pruned_virtual_vehicle_count = 0
            self.split_order_count = 0
            self.unchecked_split_order_count = 0
        else:
            pruned_request, self.pruned_virtual_vehicle_count = (
                prune_unserviceable_virtual_resources(request)
            )
            max_ceiling_sec = max(1.0, float(effective_safety_limit_seconds(pruned_request) or 60))
            split_deadline = self._created_at + (
                max_ceiling_sec * ORDER_SPLIT_SAFETY_CEILING_SHARE
            )
            self.raw_pruned_request = pruned_request
            self._presplit_deadline = split_deadline
            holdout_ids, unchecked_cnt = find_oversized_splittable_order_ids(
                pruned_request, deadline=split_deadline
            )
            self.holdout_order_ids = holdout_ids
            self.unchecked_split_order_count = unchecked_cnt
            if holdout_ids:
                phase1_req, _ = partition_phase1_request(pruned_request, holdout_ids)
                if phase1_req is not None:
                    self.request = phase1_req
                    self.all_orders_held_out = False
                    self.split_order_count = len(holdout_ids)
                else:
                    split_outcome = split_orders_within_deadline(
                        pruned_request, deadline=split_deadline
                    )
                    self.request = split_outcome.request
                    self.all_orders_held_out = True
                    self.split_order_count = split_outcome.split_order_count
                    self.unchecked_split_order_count = max(
                        unchecked_cnt, split_outcome.unchecked_order_count
                    )
            else:
                self.request = pruned_request
                self.all_orders_held_out = False
                self.split_order_count = 0
        self.last_cross_seed_telemetry: Optional[Dict[str, Any]] = None
        self._solve_ceiling_deadline: Optional[float] = None
        self.objective_request = self.request
        self.policy: AdaptiveSearchPolicy = derive_search_policy(self.request)
        physical_vehicle_ids = {
            vehicle.source_vehicle_id or vehicle.id
            for vehicle in self.request.vehicles
        }
        self.use_exhaustive_search = (
            strategies is None
            and request.rolling_next_dispatch_sec is None
            and request.hybrid_seed_count == 0
            and 1 <= len(self.request.orders) <= 3
            and len(physical_vehicle_ids) <= 2
        )
        self.strategies = (
            list(strategies)
            if strategies is not None
            else list(SEARCH_STRATEGIES[: self.policy.strategy_count])
        )

    def _prioritize_today(
        self, entries: List[Tuple[SearchStrategy, FleetOptimizationResponse]], ceiling: Optional[float],
    ) -> None:
        if self._should_halt_workers():
            return
        now = time.perf_counter()
        deadline = min(now + 14.0, ceiling - 2.0) if ceiling is not None else now + 14.0
        strategy, reference = entries[0]
        full = getattr(self, "raw_pruned_request", self.request)
        if (deadline - now >= 2 and not reference.unassigned_orders
                and len(reference.routes) < len(self.request.vehicles)
                and any(rt.end_time_sec > (rt.service_day_index + 1) * 86400 for rt in reference.routes)):
            with scoped_spatial_cache():
                engine = PackingAwareHybridALNSOptimizer(
                    build_expanded_request_for_plan(full, reference), max_iterations=0, include_benchmarks=False, should_split_orders=False,
                )
                for trial in engine.departure_day_alternatives(reference, deadline):
                    checked = _rolling_plan(full, trial)
                    if checked is not None and not checked.unassigned_orders:
                        entries.append((strategy, checked))
            entries.sort(key=lambda entry: _rolling_key(entry[1]))
        chosen = preferred_index(full, [plan for _, plan in entries])
        entries.insert(0, entries.pop(chosen))

    def _is_cancelled(self) -> bool:
        return bool(self.cancel_event is not None and self.cancel_event.is_set())

    def _is_stop_requested(self) -> bool:
        return bool(self.stop_event is not None and self.stop_event.is_set())

    def _should_halt_workers(self) -> bool:
        return self._is_cancelled() or self._is_stop_requested()

    def _emit_progress(self, payload: Dict[str, Any]) -> None:
        if self.progress_callback is not None:
            try:
                self.progress_callback(payload)
            except Exception:
                pass

    def _cancelled_response(
        self,
        run_count: int = 1,
        convergence_progress: Optional[Dict[str, Any]] = None,
    ) -> FleetOptimizationBatchResponse:
        return FleetOptimizationBatchResponse(
            job_id=self.request.job_id,
            solver_run_count=max(1, run_count),
            fully_served_candidate_count=0,
            candidates=[],
            no_plan_status="NO_COMPLETE_PLAN",
            stop_reason="CANCELLED",
            convergence_progress=convergence_progress,
            diagnostics=["Job tối ưu đã bị hủy."],
        )

    def attach_rolling_benchmarks(
        self, candidates: List[FleetOptimizationCandidate], deadline: float,
    ) -> None:
        base_bench_req = getattr(self, "raw_pruned_request", self.objective_request)
        if base_bench_req.rolling_next_dispatch_sec is None or not self._include_benchmarks or not candidates:
            return
        for candidate in candidates:
            plan = candidate.result
            request = build_expanded_request_for_plan(base_bench_req, plan)
            def coordinate(point):
                return round(point.latitude, 6), round(point.longitude, 6)

            locations = [vehicle.depot for vehicle in request.vehicles]
            locations.extend(point for order in request.orders for point in
                             (order.pickup_location, order.delivery_location))
            by_coordinate = {coordinate(point): i for i, point in enumerate(locations)}
            for vehicle in request.vehicles:
                end = vehicle.end_depot
                if end is not None and coordinate(end) not in by_coordinate:
                    by_coordinate[coordinate(end)] = len(locations)
                    locations.append(end)
            vehicles = [vehicle for vehicle in (request.rolling_benchmark_vehicles or request.vehicles)
                        if coordinate(vehicle.depot) in by_coordinate and
                        (vehicle.end_depot is None or coordinate(vehicle.end_depot) in by_coordinate)]
            served = {stop.allocation_id or stop.order_id for route in plan.routes for stop in route.stops
                      if stop.stop_type == "DELIVERY"}
            served_sources = {stop.order_id for route in plan.routes for stop in route.stops
                              if stop.stop_type == "DELIVERY" and stop.order_id}
            order_indexes = [i for i, order in enumerate(request.orders)
                             if order.id in served or (order.source_order_id or order.id) in served_sources]
            matched = {key for i in order_indexes
                       for key in (request.orders[i].id, request.orders[i].source_order_id)}
            if not order_indexes or not (served.issubset(matched) or served_sources.issubset(matched)) or self._is_cancelled():
                continue
            node_indexes = [by_coordinate[coordinate(vehicle.depot)] for vehicle in vehicles]
            for i in order_indexes:
                pickup = len(request.vehicles) + 2 * i
                node_indexes.extend((pickup, pickup + 1))
            selected_coordinates = {coordinate(locations[i]) for i in node_indexes}
            for vehicle in vehicles:
                end = vehicle.end_depot
                if end is not None and coordinate(end) not in selected_coordinates:
                    selected_coordinates.add(coordinate(end))
                    node_indexes.append(by_coordinate[coordinate(end)])
            try:
                subset = FleetOptimizationRequest.model_validate({
                    **request.model_dump(exclude={"distance_matrix_meters", "duration_matrix_seconds",
                                                  "toll_matrix_vnd", "matrix_node_indexes",
                                                  "rolling_benchmark_vehicles", "rolling_benchmark_drivers"}),
                    "vehicles": vehicles,
                    "drivers": request.rolling_benchmark_drivers or request.drivers,
                    "orders": [request.orders[i] for i in order_indexes],
                    **request.matrix_payload_for_nodes(node_indexes),
                })
                calculator = BaselineCostCalculator(
                    subset, FleetRoutingSolver(subset, should_split_orders=False).nodes,
                    deadline=min(deadline, time.perf_counter() + 45),
                    cancel_event=self.cancel_event,
                )
                direct = calculator.compute_direct_dedicated()
            except (ValueError, IndexError) as error:
                plan.diagnostics.append(f"Không dựng được dữ liệu đối chuẩn từng đơn: {error}")
                continue
            plan.benchmarks = calculator.build_comparison(
                plan.routes, plan.total_cost_vnd, plan.total_distance_km,
                plan.total_duration_minutes, direct_metric=direct,
            )

    def _direct_benchmark(self, *, use_full_ceiling: bool = False) -> Tuple[BaselineCostCalculator, BenchmarkMetric]:
        full_ceiling = bool(use_full_ceiling or getattr(self, "_direct_use_full_ceiling", False))
        nodes = FleetRoutingSolver(self.objective_request, should_split_orders=False).nodes
        order_count = len(self.objective_request.orders)
        floor_sec = DIRECT_BENCHMARK_BUDGET_SECONDS if order_count >= 50 else max(6.0, order_count * 0.4)
        scaled_sec = max(floor_sec, order_count * 0.25)
        max_cap = max(60.0, min(90.0, float(self.objective_request.max_time_seconds or 120) * 0.38))
        budget = min(max_cap, scaled_sec)
        if self._solve_ceiling_deadline is not None and (order_count >= 50 or full_ceiling):
            remaining_ceiling = max(2.0, self._solve_ceiling_deadline - time.perf_counter())
            budget = remaining_ceiling if full_ceiling else min(budget, remaining_ceiling)
        elif self._solve_ceiling_deadline is not None:
            remaining_ceiling = self._solve_ceiling_deadline - time.perf_counter()
            if remaining_ceiling < 0.7:
                return (
                    BaselineCostCalculator(
                        self.objective_request,
                        nodes,
                        deadline=time.perf_counter() + 0.05,
                        cancel_event=self.cancel_event,
                    ),
                    BenchmarkMetric(
                        method_name="Direct Dedicated (Đơn lẻ)",
                        description="Mỗi chuyến chở một đơn. Xe và tài xế có thể chạy nhiều chuyến nối tiếp trong ca.",
                        total_cost_vnd=0,
                        total_distance_km=0.0,
                        total_duration_minutes=0.0,
                        vehicles_used=0,
                        fuel_cost_vnd=0,
                        vehicle_fixed_cost_vnd=0,
                        driver_cost_vnd=0,
                        is_feasible=False,
                        violations=["TIMEOUT: Không đủ thời gian còn lại để chạy phương án đối chuẩn đơn lẻ."],
                    ),
                )
            cap_small = 1.5 if order_count <= 15 else budget
            budget = min(budget, cap_small, max(0.5, remaining_ceiling - 0.1))
        calculator = BaselineCostCalculator(
            self.objective_request,
            nodes,
            deadline=time.perf_counter() + budget,
            cancel_event=self.cancel_event,
        )
        return calculator, calculator.compute_direct_dedicated()

    @staticmethod
    def _materialize_direct_plan(
        target_request: FleetOptimizationRequest,
        direct: BenchmarkMetric,
        deadline: float,
        *,
        refine: bool = True,
    ) -> Optional[FleetOptimizationResponse]:
        # Each Direct trip carries one order. Its chronological pickup/delivery
        # sequence seeds a single Hybrid route for the same physical truck/day.
        order_by_id = {o.id: o for o in target_request.orders}
        trips_by_shift = {}
        for trip in direct.routes:
            trips_by_shift.setdefault((trip.vehicle_id, trip.service_day_index), []).append(trip)
        seed_routes = []
        audited_trips = {}
        routes_by_slot = []
        for vehicle in target_request.vehicles:
            trips = trips_by_shift.get((vehicle.source_vehicle_id or vehicle.id, vehicle.service_day_index))
            if trips:
                sorted_trips = sorted(trips, key=lambda r: r.start_time_sec)
                source_groups: Dict[str, List[OptimizedRoute]] = {}
                for trip in sorted_trips:
                    first_stop = trip.stops[0] if trip.stops else None
                    alloc_id = (first_stop.allocation_id or first_stop.order_id) if first_stop else None
                    order_obj = order_by_id.get(alloc_id) if alloc_id else None
                    group_key = (
                        (order_obj.source_order_id or order_obj.id)
                        if order_obj is not None
                        else (trip.route_id or str(id(trip)))
                    )
                    source_groups.setdefault(group_key, []).append(trip)
                has_split_overlap = any(len(group) > 1 for group in source_groups.values())
                if not has_split_overlap:
                    audited_trips[vehicle.id] = sorted_trips
                    stops = [stop for trip in sorted_trips for stop in trip.stops]
                else:
                    stops = []
                    for group in source_groups.values():
                        stops.extend(
                            stop for trip in group for stop in trip.stops if stop.stop_type == "PICKUP"
                        )
                        # LIFO delivery order keeps rear-door unloading unblocked when
                        # split parts are combined on one vehicle.
                        stops.extend(
                            stop for trip in reversed(group) for stop in trip.stops if stop.stop_type == "DELIVERY"
                        )
                seed_routes.append(sorted_trips[0].model_copy(update={
                    "route_id": vehicle.id,
                    "stops": [stop.model_copy(update={"sequence": i}) for i, stop in enumerate(stops, 1)],
                }))
            routes_by_slot.append(seed_routes[-1].stops if trips else [])
        remaining = deadline - time.perf_counter()
        if remaining < 0.5:
            return None
        initial = FleetOptimizationResponse(job_id=target_request.job_id, status="PARTIAL", routes=seed_routes)
        engine = PackingAwareHybridALNSOptimizer(
            target_request, time_budget_seconds=remaining, initial_plan=initial,
            should_split_orders=False, include_benchmarks=False,
        )
        verified = engine._build_final_response(
            routes_by_slot, [], include_benchmarks=False, audited_direct_trips=audited_trips,
            spatial_time_budget_seconds=max(0.25, deadline - time.perf_counter()),
            absolute_spatial_deadline=deadline,
        )
        expected_items = {o.id: {i.id for i in o.items} for o in target_request.orders}
        order_ids = set(expected_items)
        max_routes_per_day = target_request.policy.max_routes_per_day
        target_veh_map = {v.id: v for v in target_request.vehicles}
        target_drv_map = {d.id: d for d in target_request.drivers}
        target_rest_gap, target_max_weekly = resolve_rest_policy_limits(
            getattr(target_request.policy, "driving_rest_policy", None)
        )
        if not is_fully_served(
            verified,
            order_ids,
            max_routes_per_day,
            expected_items,
            vehicle_by_id=target_veh_map,
            min_inter_trip_rest_sec=target_rest_gap,
            max_weekly_driving_sec=target_max_weekly,
            driver_by_id=target_drv_map,
        ):
            return None
        best_plan = verified
        if refine:
            improved = engine.refine_direct_span(verified, audited_trips, deadline)
            if (
                improved is not verified
                and is_fully_served(
                    improved,
                    order_ids,
                    max_routes_per_day,
                    expected_items,
                    vehicle_by_id=target_veh_map,
                    min_inter_trip_rest_sec=target_rest_gap,
                    max_weekly_driving_sec=target_max_weekly,
                    driver_by_id=target_drv_map,
                )
            ):
                best_plan = improved
            if len(target_request.orders) >= 10 and (deadline - time.perf_counter()) >= 1.2:
                polished = engine._polish_audited_response(best_plan, deadline)
                if (
                    polished is not best_plan
                    and is_fully_served(
                        polished,
                        order_ids,
                        max_routes_per_day,
                        expected_items,
                        vehicle_by_id=target_veh_map,
                        min_inter_trip_rest_sec=target_rest_gap,
                        max_weekly_driving_sec=target_max_weekly,
                        driver_by_id=target_drv_map,
                    )
                ):
                    return polished
        return best_plan

    def _search_direct_span(
        self, slots: List[int], direct: BenchmarkMetric, deadline: float,
    ) -> Optional[FleetOptimizationResponse]:
        limited = request_with_vehicle_slots(self.request, slots)
        if limited is None:
            return None
        best_plan = self._materialize_direct_plan(limited, direct, deadline, refine=True)
        if best_plan is not None:
            return best_plan
        remaining = deadline - time.perf_counter()
        if remaining < 0.5:
            return None
        return PackingAwareHybridALNSOptimizer(
            limited, time_budget_seconds=remaining, should_split_orders=False, include_benchmarks=False,
        ).solve(hard_deadline=deadline)

    def _direct_benchmark_for(
        self,
        target_request: FleetOptimizationRequest,
        *,
        use_full_ceiling: bool = False,
    ) -> Tuple[BaselineCostCalculator, BenchmarkMetric]:
        prev_req = self.objective_request
        try:
            self.objective_request = target_request
            return (
                self._direct_benchmark(use_full_ceiling=True)
                if use_full_ceiling
                else self._direct_benchmark()
            )
        finally:
            self.objective_request = prev_req

    def _collect_phase1_base_plans(
        self,
        evaluated_runs: Sequence[Tuple[SearchStrategy, FleetOptimizationResponse, int]],
        rolling_checked: Optional[Mapping[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]]] = None,
        *,
        is_rolling: bool = False,
    ) -> List[FleetOptimizationResponse]:
        pool: List[FleetOptimizationResponse] = []
        if is_rolling and rolling_checked:
            pool.extend(
                plan
                for _, plan in sorted(rolling_checked.values(), key=lambda entry: _rolling_key(entry[1]))
            )
        else:
            sorted_eval = sorted(
                evaluated_runs,
                key=lambda item: (
                    len(item[1].unassigned_orders),
                    0 if item[1].status == "SUCCESS" else 1,
                    item[2],
                ),
            )
            pool.extend(plan for _, plan, _ in sorted_eval)
        if getattr(self, "all_orders_held_out", False):
            pool.insert(
                0,
                FleetOptimizationResponse(
                    job_id=self.request.job_id,
                    status="PARTIAL",
                    routes=[],
                    unassigned_orders=[],
                    total_distance_km=0.0,
                    total_duration_minutes=0.0,
                    total_cost_vnd=0,
                ),
            )
        distinct: List[FleetOptimizationResponse] = []
        seen_sigs: Set[Tuple] = set()
        for plan in pool:
            sig = _plan_signature(plan)
            if sig in seen_sigs:
                continue
            seen_sigs.add(sig)
            distinct.append(plan)
        return distinct

    def _apply_phase2_residual_and_fallback(
        self,
        *,
        base_plans: Sequence[FleetOptimizationResponse],
        evaluated_runs: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]],
        rolling_checked_by_sig: Optional[Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]]] = None,
        is_rolling: bool = False,
        deadline: Optional[float] = None,
        allow_presplit_fallback: bool = True,
    ) -> bool:
        """Run Phase 2 dynamic residual order splitting (+ bounded pre-split fallback competition)."""
        base_req = getattr(self, "raw_pruned_request", self.request)
        holdouts: Set[str] = set(getattr(self, "holdout_order_ids", ()))
        all_held_out = bool(getattr(self, "all_orders_held_out", False))
        rem_budget = (deadline - time.perf_counter()) if deadline is not None else 20.0
        if self._is_cancelled() or rem_budget < 0.25:
            return False

        multi_pkg_sources = {
            o.source_order_id or o.id
            for o in base_req.orders
            if len(o.items) > 1
        }

        def _needs_phase2(plan: FleetOptimizationResponse) -> bool:
            if all_held_out:
                return True
            served_srcs = {
                stop.order_id or (stop.allocation_id or "").split("::split:", 1)[0]
                for route in plan.routes
                for stop in route.stops
                if stop.stop_type == "DELIVERY"
            }
            return any(src not in served_srcs for src in multi_pkg_sources)

        if base_plans and not _needs_phase2(base_plans[0]):
            return False
        target_bases = [p for p in base_plans if _needs_phase2(p)][:2]
        if not target_bases:
            return False

        veh_map = {v.id: v for v in base_req.vehicles}
        drv_map = {d.id: d for d in base_req.drivers}
        rest_gap, max_weekly = resolve_rest_policy_limits(
            getattr(base_req.policy, "driving_rest_policy", None)
        )

        dyn_strategy = SearchStrategy(
            "phase2-dynamic-residual-split",
            "Tách động theo sức chứa dư (Cơ chế B)",
            DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
            DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
        )
        added_any = False
        dyn_covered_holdouts = False

        large = len(base_req.orders) > 50
        ceiling = 60.0 if len(base_req.orders) > 100 else 18.0
        share = 0.55 if allow_presplit_fallback and not large else 0.90
        phase2_budget = min(ceiling, max(0.8, rem_budget * share))
        phase2_dl = time.perf_counter() + phase2_budget
        if deadline is not None:
            phase2_dl = min(phase2_dl, deadline)

        for base_p in target_bases:
            if time.perf_counter() >= phase2_dl or self._is_cancelled():
                break
            if all_held_out and any("::split:" in (st.allocation_id or "") for r in base_p.routes for st in r.stops):
                continue
            dyn_plan, dyn_req, summary = assign_residual_orders_dynamically(
                base_req,
                base_p,
                holdout_order_ids=holdouts,
                allow_non_oversized_unassigned=True,
                deadline=phase2_dl,
                should_stop=self._should_halt_workers,
                rolling=is_rolling,
            )
            if is_rolling:
                checked_dyn = _rolling_plan(dyn_req, dyn_plan)
                if checked_dyn is not None and rolling_checked_by_sig is not None:
                    rolling_checked_by_sig.setdefault(
                        _plan_signature(checked_dyn), (dyn_strategy, checked_dyn)
                    )
                    added_any = True
                    served_srcs = {
                        st.order_id or (st.allocation_id or "").split("::split:", 1)[0]
                        for r in checked_dyn.routes
                        for st in r.stops
                        if st.stop_type == "DELIVERY"
                    }
                    if holdouts.issubset(served_srcs):
                        dyn_covered_holdouts = True
            else:
                if _is_plan_complete_for_request(
                    base_req,
                    dyn_plan,
                    max_routes_per_day=base_req.policy.max_routes_per_day,
                    vehicle_by_id=veh_map,
                    min_inter_trip_rest_sec=rest_gap,
                    max_weekly_driving_sec=max_weekly,
                    driver_by_id=drv_map,
                ):
                    score = (
                        int(dyn_plan.planning_objective.selection_score_vnd)
                        if dyn_plan.planning_objective is not None
                        else int(dyn_plan.total_cost_vnd)
                    )
                    evaluated_runs.append((dyn_strategy, dyn_plan, score))
                    added_any = True
                    dyn_covered_holdouts = True

        # Competing / safety-net legacy pre-split fallback when oversized orders existed.
        rem_after = (deadline - time.perf_counter()) if deadline is not None else 12.0
        if (
            allow_presplit_fallback
            and holdouts
            and not all_held_out
            and not self._is_cancelled()
            and (
                (not large and (not dyn_covered_holdouts or rem_after >= 2.2))
                or (large and not dyn_covered_holdouts and len(base_req.orders) <= 200 and rem_after >= 2.0)
            )
            and rem_after >= 1.2
        ):
            pre_outcome = split_orders_within_deadline(
                base_req,
                deadline=time.perf_counter() + min(2.0, rem_after * 0.35),
            )
            rem_solve = (deadline - time.perf_counter()) if deadline is not None else 10.0
            if pre_outcome.split_order_count > 0 and rem_solve >= 1.0:
                fb_sec = max(1, int(min(12.0, rem_solve - 0.2)))
                fb_req = pre_outcome.request.model_copy(
                    update={
                        "stop_mode": "FIXED_CEILING",
                        "max_time_seconds": fb_sec,
                        "safety_limit_seconds": fb_sec,
                        "search_time_seconds": fb_sec,
                        "hybrid_seed_count": 1,
                    }
                )
                try:
                    fb_opt = MultiStartFleetOptimizer(
                        fb_req,
                        cancel_event=self.cancel_event,
                        stop_event=self.stop_event,
                        _allow_sharding=False,
                        _allow_process_pool=False,
                        _skip_preprocessing=True,
                        _include_benchmarks=False,
                        preserve_demo_balance=self.preserve_demo_balance,
                    )
                    fb_batch = fb_opt.solve(max_candidates=2)
                    fb_strategy = SearchStrategy(
                        "phase2-presplit-fallback",
                        "Tách trước tuyến (đối chứng/dự phòng)",
                        DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                        DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                    )
                    for cand in fb_batch.candidates:
                        cand_plan = cand.result
                        if is_rolling:
                            valid_fb = _rolling_plan(pre_outcome.request, cand_plan)
                            if valid_fb is not None and rolling_checked_by_sig is not None:
                                rolling_checked_by_sig.setdefault(
                                    _plan_signature(valid_fb), (fb_strategy, valid_fb)
                                )
                                added_any = True
                        else:
                            if _is_plan_complete_for_request(
                                base_req,
                                cand_plan,
                                max_routes_per_day=base_req.policy.max_routes_per_day,
                                vehicle_by_id=veh_map,
                                min_inter_trip_rest_sec=rest_gap,
                                max_weekly_driving_sec=max_weekly,
                                driver_by_id=drv_map,
                            ):
                                obj_fb = apply_planning_objective(pre_outcome.request, cand_plan)
                                evaluated_runs.append((fb_strategy, cand_plan, obj_fb.selection_score_vnd))
                                added_any = True
                except Exception:
                    pass

        return added_any

    def _preprocessing_timeout_notes(self) -> List[str]:
        if not self.unchecked_split_order_count:
            return []
        return [
            f"Bỏ qua kiểm tra tách đơn cho {self.unchecked_split_order_count} đơn "
            "nhiều kiện vì vượt giới hạn thời gian tiền xử lý; các đơn này "
            "giữ nguyên và vẫn được kiểm chứng xếp hàng khi tìm tuyến."
        ]

    def solve(self, max_candidates: int = 3) -> FleetOptimizationBatchResponse:
        with scoped_spatial_cache():
            return self._solve_with_cache(max_candidates=max_candidates)

    def _solve_convergence_loop(self, max_candidates: int = 3) -> FleetOptimizationBatchResponse:
        """Run cycle-based global convergence search until CONVERGED, USER_STOP, CANCELLED, or SAFETY_LIMIT."""
        job_started_at = getattr(self, "_created_at", time.perf_counter())
        self_veh_map = {v.id: v for v in self.request.vehicles}
        self_drv_map = {d.id: d for d in self.request.drivers}
        self_rest_gap, self_max_weekly = resolve_rest_policy_limits(
            getattr(self.request.policy, "driving_rest_policy", None)
        )
        expected_items = {o.id: {i.id for i in o.items} for o in self.request.orders}
        all_order_ids = set(expected_items)
        compare_horizons = len({v.service_day_index for v in self.request.vehicles}) > 1
        is_rolling = self.request.rolling_next_dispatch_sec is not None

        req_patience = (
            self.request.convergence_patience
            if self.request.convergence_patience is not None
            else (self.request.early_stop_patience if self.request.early_stop_patience > 0 else None)
        )
        physical_vehicle_ids = {v.source_vehicle_id or v.id for v in self.request.vehicles}
        conv_policy = resolve_convergence_policy(
            order_count=len(self.request.orders),
            item_count=sum(len(o.items) for o in self.request.orders),
            physical_vehicle_count=max(1, len(physical_vehicle_ids)),
            stop_mode="CONVERGENCE",
            requested_max_time_seconds=self.request.max_time_seconds,
            requested_safety_limit_seconds=self.request.safety_limit_seconds,
            requested_min_cycles=self.request.convergence_min_cycles,
            requested_patience=req_patience,
            requested_min_delta=self.request.convergence_min_delta,
            requested_max_restarts=self.request.convergence_max_restarts,
            requested_min_explore_seconds=self.request.convergence_min_explore_seconds,
            requested_patience_seconds=self.request.convergence_patience_seconds,
        )
        monitor = ConvergenceMonitor(conv_policy, started_at=job_started_at, rolling_cost_only=is_rolling)
        staged_search = self.request.use_savings_initialization or self.request.construction_patience_seconds is not None
        constructing = staged_search
        handoff_at: Optional[float] = None
        alns_entered_at: Optional[float] = None
        phase_last_improved_at = job_started_at
        warm_plan: Optional[dict] = None
        if staged_search:
            monitor.state.patience_sec = 0.0
            monitor.state.min_explore_sec = 0.0
        safety_deadline: Optional[float] = (
            job_started_at + conv_policy.safety_limit_seconds
            if conv_policy.safety_limit_seconds is not None
            else None
        )
        self._solve_ceiling_deadline = safety_deadline
        self._emit_progress(monitor.state.to_payload())

        if self._is_cancelled():
            return self._cancelled_response(1, convergence_progress=monitor.state.to_payload())

        exhaustive_fallback_diagnostic: Optional[str] = None
        if self.use_exhaustive_search:
            monitor.set_phase("FINDING_FIRST_SOLUTION")
            self._emit_progress(monitor.state.to_payload())
            exhaustive = FleetRoutingSolver(
                self.request,
                time_budget_seconds=min(5.0, conv_policy.bootstrap_budget_seconds),
                should_split_orders=False,
            ).solve_exhaustive_tiny_candidates(max_candidates=max_candidates)
            exhaustive.plans[:] = [
                plan for plan in exhaustive.plans
                if is_fully_served(
                    plan,
                    all_order_ids,
                    max_routes_per_day=self.request.policy.max_routes_per_day,
                    expected_items=expected_items,
                    vehicle_by_id=self_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=self_drv_map,
                )
            ]
            if exhaustive.plans:
                for plan in exhaustive.plans:
                    apply_planning_objective(self.objective_request, plan)
                ranked_plans = sorted(exhaustive.plans, key=plan_objective_first_key)
                if not getattr(self, "holdout_order_ids", None):
                    candidates = [
                        FleetOptimizationCandidate(
                            rank=index + 1,
                            search_strategy="Vét cạn tuyến nhỏ",
                            solver_objective=plan.planning_objective.selection_score_vnd,
                            is_best_found=(index == 0),
                            result=plan,
                        )
                        for index, plan in enumerate(ranked_plans)
                    ]
                    candidates = annotate_batch_candidates(self.objective_request, candidates)
                    best_plan = candidates[0].result
                    best_obj = best_plan.planning_objective.selection_score_vnd if best_plan.planning_objective else best_plan.total_cost_vnd
                    monitor.observe_cycle(
                        has_verified_solution=True,
                        tier_key=(0, best_plan.planning_objective.extra_order_trips if best_plan.planning_objective else 0),
                        score=int(best_obj),
                        tiebreak=(int(best_plan.total_cost_vnd), len(best_plan.routes)),
                        operating_cost_vnd=int(best_plan.total_cost_vnd),
                        served_count=len(all_order_ids),
                        candidate_count=len(candidates),
                    )
                    conv_payload = snapshot_progress_from_batch(
                        monitor=monitor, candidates=candidates, stop_reason="PROVEN_OPTIMAL",
                    )
                    self._emit_progress(conv_payload)
                    diagnostics = [
                        f"Vét cạn tuyến nhỏ đã chứng minh phương án tối ưu cho {len(self.request.orders)} đơn.",
                        f"Đã loại sớm {self.pruned_virtual_vehicle_count} khung xe-ngày không thể tự phục vụ bất kỳ đơn nào.",
                        *exhaustive.plans[0].diagnostics,
                    ]
                    return FleetOptimizationBatchResponse(
                        job_id=self.request.job_id,
                        solver_run_count=1,
                        fully_served_candidate_count=len(candidates),
                        stop_reason="PROVEN_OPTIMAL",
                        convergence_progress=conv_payload,
                        candidates=candidates,
                        diagnostics=diagnostics,
                    )
                ex_evaluated: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]] = []
                self._apply_phase2_residual_and_fallback(
                    base_plans=ranked_plans,
                    evaluated_runs=ex_evaluated,
                    is_rolling=False,
                    deadline=safety_deadline or (time.perf_counter() + 12.0),
                    allow_presplit_fallback=True,
                )
                ex_req = getattr(self, "raw_pruned_request", self.request)
                ex_veh_map = {v.id: v for v in ex_req.vehicles}
                ex_drv_map = {d.id: d for d in ex_req.drivers}
                ex_cands, ex_cnt, ex_diags = select_ranked_candidates(
                    ex_evaluated,
                    {o.id for o in ex_req.orders},
                    max_candidates=max_candidates,
                    max_routes_per_day=ex_req.policy.max_routes_per_day,
                    compare_horizons=compare_horizons,
                    vehicle_by_id=ex_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=ex_drv_map,
                    base_request=ex_req,
                )
                if ex_cands:
                    ex_cands = annotate_batch_candidates(ex_req, ex_cands)
                    best_p = ex_cands[0].result
                    best_o = best_p.planning_objective.selection_score_vnd if best_p.planning_objective else best_p.total_cost_vnd
                    conv_payload = snapshot_progress_from_batch(
                        monitor=monitor, candidates=ex_cands, stop_reason="CONVERGED",
                    )
                    self._emit_progress(conv_payload)
                    return FleetOptimizationBatchResponse(
                        job_id=self.request.job_id,
                        solver_run_count=max(1, len(ex_evaluated)),
                        fully_served_candidate_count=ex_cnt,
                        rank_by_objective_first=True,
                        stop_reason="CONVERGED",
                        convergence_progress=conv_payload,
                        candidates=ex_cands,
                        diagnostics=[
                            f"Vét cạn pha 1 + Tách động pha 2 cho {len(ex_req.orders)} đơn.",
                            *ex_diags,
                        ],
                    )
            exhaustive_fallback_diagnostic = (
                "Vét cạn chưa tìm được phương án giao đủ đơn; chuyển sang tìm kiếm hội tụ Hybrid ALNS."
            )

        cpu_count = os.cpu_count() or 1
        is_tiny_or_small_fast = (
            len(self.request.orders) <= 8
            and sum(len(o.items) for o in self.request.orders) <= 40
        )
        run_concurrent_ils = (
            not staged_search
            and getattr(self, "_allow_process_pool", True)
            and _run_hybrid_seed_worker is _REAL_HYBRID_WORKER
            and PackingAwareILSOptimizer is _REAL_ILS_OPTIMIZER
            and not is_tiny_or_small_fast
            and len(self.request.orders) > 8
            and cpu_count >= 2
            and (conv_policy.safety_limit_seconds is None or conv_policy.safety_limit_seconds >= 8.0)
        )
        worker_cap = (
            max(MAX_PARALLEL_HYBRID_SEEDS, min(5, max(4, cpu_count - 1)))
            if cpu_count >= 5
            else (max(MAX_PARALLEL_HYBRID_SEEDS, min(4, cpu_count)) if run_concurrent_ils else MAX_PARALLEL_HYBRID_SEEDS)
        )
        if self.request.hybrid_seed_count:
            hybrid_seeds = tuple(range(self.request.hybrid_seed_count))
        elif is_tiny_or_small_fast:
            hybrid_seeds = (0,)
        elif staged_search and cpu_count >= 5 and len(self.request.orders) > 8:
            hybrid_seeds = tuple(range(worker_cap))
        elif cpu_count >= 4 and len(self.request.orders) > 8:
            hybrid_seeds = (0, 1, 2)
        elif cpu_count > 2 and len(self.request.orders) > 8:
            hybrid_seeds = (0, 1)
        else:
            hybrid_seeds = (0,)

        use_process_pool = (
            getattr(self, "_allow_process_pool", True)
            and not is_tiny_or_small_fast
            and (len(hybrid_seeds) > 1 or run_concurrent_ils)
            and (conv_policy.safety_limit_seconds is None or conv_policy.safety_limit_seconds >= 8.0)
        )

        worker_specs: List[Tuple[str, int]] = [("hybrid", s) for s in hybrid_seeds]
        if run_concurrent_ils:
            worker_specs.append(("ils", 3))
        parallel_workers = min(len(worker_specs), worker_cap) if use_process_pool else 1

        # Horizon inside single workers stays unbounded unless explicit safety_limit_seconds was passed;
        # global stop_event halts all workers cleanly on CONVERGED / USER_STOP / CANCELLED.
        worker_budget: Optional[float]
        if is_tiny_or_small_fast and self.request.convergence_min_explore_seconds is None:
            worker_budget = (
                min(conv_policy.safety_limit_seconds, 12.0)
                if conv_policy.safety_limit_seconds is not None
                else 12.0
            )
        elif conv_policy.safety_limit_seconds is None:
            worker_budget = None
        else:
            sa_horizon = max(900.0, conv_policy.patience_seconds * 8.0)
            worker_budget = min(
                sa_horizon,
                max(4.0, conv_policy.safety_limit_seconds - min(12.0, conv_policy.safety_limit_seconds * 0.08)),
            )

        base_request_dict = {
            **self.request.model_dump(),
            "early_stop_patience": 0,
            "search_time_seconds": int(max(4, round(worker_budget))) if worker_budget is not None else None,
            "max_time_seconds": int(max(5, round(conv_policy.safety_limit_seconds))) if conv_policy.safety_limit_seconds is not None else None,
            "safety_limit_seconds": int(max(5, round(conv_policy.safety_limit_seconds))) if conv_policy.safety_limit_seconds is not None else None,
        }
        objective_request_dict = self.objective_request.model_dump()
        joint_payload = self.raw_pruned_request.model_dump() if self.holdout_order_ids and not self.all_orders_held_out else None
        # Savings excludes oversized orders. Count original orders at the handoff,
        # including those whose allocations have yet to be inserted.
        staged_total_orders = len({o.source_order_id or o.id for o in self.raw_pruned_request.orders})
        evaluated_runs: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]] = []
        rolling_checked_by_sig: Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]] = {}

        # Keep split plans out of the unsplit route pool and Savings seeds. Recombine
        # their audited routes separately against a single allocation-to-package mapping.
        joint_plans: Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]] = {}
        final_pool = False

        def remember_rolling_plan(
            strategy: SearchStrategy, plan: FleetOptimizationResponse, *, split: bool = False,
        ) -> None:
            # Equal stop sequences can still have different drivers, timetables and costs.
            signature = _plan_signature(plan)
            pool = joint_plans if split else rolling_checked_by_sig
            previous = pool.get(signature)
            if previous is None or _rolling_key(plan) < _rolling_key(previous[1]):
                pool[signature] = (strategy, plan)

        extra_routes_by_key: Dict[Tuple, OptimizedRoute] = {}
        alns_stubs_by_key: Dict[Tuple, OptimizedRoute] = {}
        search_errors: List[str] = []
        total_solver_runs = 0
        cross_seed_applied = False
        last_cross_telemetry: Optional[Dict[str, Any]] = None
        last_balanced_economy_sig: Optional[Tuple] = None
        last_direct_calculator: Optional[BaselineCostCalculator] = None
        last_direct_metric: Optional[BenchmarkMetric] = None

        def _record_route_pool(plan: FleetOptimizationResponse, alt_dicts: Sequence[dict]) -> None:
            for alt_plan in getattr(plan, "_audited_alternatives", ()):
                for route in getattr(alt_plan, "routes", ()):
                    extra_routes_by_key.setdefault(_alt_route_dedup_key(route), route)
            for route_dict in getattr(plan, "_alns_pool_route_dicts", ()):
                clean_dict = {k: v for k, v in route_dict.items() if k != "_pool_stub"}
                try:
                    stub_route = OptimizedRoute.model_validate(clean_dict)
                except Exception:
                    continue
                if is_rolling:
                    dep_day = min((v.service_day_index for v in self.request.vehicles), default=0)
                    if stub_route.service_day_index != dep_day:
                        continue
                r_key = _alt_route_dedup_key(stub_route)
                if r_key not in extra_routes_by_key and r_key not in alns_stubs_by_key:
                    if len(alns_stubs_by_key) >= 360:
                        alns_stubs_by_key.pop(next(iter(alns_stubs_by_key)))
                    alns_stubs_by_key[r_key] = stub_route
            for route_dict in alt_dicts:
                if not isinstance(route_dict, dict):
                    continue
                is_stub = bool(route_dict.get("_pool_stub"))
                clean_dict = {k: v for k, v in route_dict.items() if k != "_pool_stub"} if is_stub else route_dict
                try:
                    route_obj = OptimizedRoute.model_validate(clean_dict)
                except Exception:
                    continue
                if is_stub and is_rolling:
                    dep_day = min((v.service_day_index for v in self.request.vehicles), default=0)
                    if route_obj.service_day_index != dep_day:
                        continue
                r_key = _alt_route_dedup_key(route_obj)
                if is_stub:
                    if r_key not in extra_routes_by_key and r_key not in alns_stubs_by_key:
                        if len(alns_stubs_by_key) >= 360:
                            alns_stubs_by_key.pop(next(iter(alns_stubs_by_key)))
                        alns_stubs_by_key[r_key] = route_obj
                else:
                    extra_routes_by_key.setdefault(r_key, route_obj)

        def _ingest_plan(
            strat_key: str,
            strat_label: str,
            plan: FleetOptimizationResponse,
            planning_obj: Optional[PlanningObjectiveBreakdown],
            alt_dicts: Sequence[dict],
        ) -> None:
            nonlocal total_solver_runs
            total_solver_runs += 1
            if planning_obj is not None:
                plan.planning_objective = planning_obj
            else:
                planning_obj = apply_planning_objective(self.objective_request, plan)
            if joint_payload and any("::split:" in (s.allocation_id or "") for r in plan.routes for s in r.stops):
                checked = _rolling_plan(self.raw_pruned_request, plan) if is_rolling else plan
                if checked is None or (not is_rolling and not _is_plan_complete_for_request(
                    self.raw_pruned_request, checked, max_routes_per_day=self.request.policy.max_routes_per_day,
                    vehicle_by_id=self_veh_map, min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly, driver_by_id=self_drv_map,
                )):
                    return
                strategy = SearchStrategy(
                    strat_key, f"{strat_label} · Tối ưu cùng đơn tách",
                    DEFAULT_SEARCH_STRATEGY.first_solution_strategy, DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                )
                if not is_rolling:
                    # Checkpoints can still carry the score of the reduced construction request.
                    apply_planning_objective(build_expanded_request_for_plan(self.raw_pruned_request, checked), checked)
                remember_rolling_plan(strategy, checked, split=True)
                if is_rolling:
                    for alt in alt_dicts:
                        if not isinstance(alt, dict) or "routes" not in alt:
                            continue  # Route stubs do not carry a complete split assignment.
                        try:
                            candidate = FleetOptimizationResponse.model_validate(alt)
                        except ValueError:
                            continue
                        if (valid := _rolling_plan(self.raw_pruned_request, candidate)) is not None:
                            remember_rolling_plan(strategy, valid, split=True)
                return
            _record_route_pool(plan, alt_dicts)
            strategy = SearchStrategy(
                strat_key,
                strat_label,
                DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
            )
            if is_rolling:
                rolling_alts = []
                for alt in alt_dicts:
                    if isinstance(alt, dict) and not alt.get("_pool_stub"):
                        try:
                            rolling_alts.append(FleetOptimizationResponse.model_validate(alt))
                        except Exception:
                            pass
                for cand_plan in (plan, *getattr(plan, "_audited_alternatives", ()), *rolling_alts):
                    valid = _rolling_plan(self.request, cand_plan)
                    if valid is not None:
                        remember_rolling_plan(strategy, valid)
                        for r in valid.routes:
                            extra_routes_by_key.setdefault(_alt_route_dedup_key(r), r)
            else:
                evaluated_runs.append((strategy, plan, planning_obj.selection_score_vnd))
                for extra_plan in getattr(plan, "_audited_alternatives", ()):
                    if is_fully_served(
                        extra_plan,
                        all_order_ids,
                        max_routes_per_day=self.request.policy.max_routes_per_day,
                        expected_items=expected_items,
                        vehicle_by_id=self_veh_map,
                        min_inter_trip_rest_sec=self_rest_gap,
                        max_weekly_driving_sec=self_max_weekly,
                        driver_by_id=self_drv_map,
                    ):
                        extra_obj = apply_planning_objective(self.objective_request, extra_plan)
                        evaluated_runs.append((strategy, extra_plan, extra_obj.selection_score_vnd))

        best_complete: Optional[FleetOptimizationResponse] = None

        def _current_verified_summary() -> Tuple[bool, Optional[Tuple[int, ...]], Optional[int], Optional[Tuple[int, ...]], Optional[int], int, int, Optional[FleetOptimizationResponse]]:
            nonlocal best_complete
            if is_rolling:
                if not rolling_checked_by_sig and not joint_plans:
                    return False, None, None, None, None, 0, 0, None
                excluded = len(self.holdout_order_ids) if joint_payload and not final_pool else 0
                def coverage_key(entry: Tuple[SearchStrategy, FleetOptimizationResponse]) -> Tuple[int, ...]:
                    missing, *rest = _rolling_key(entry[1])
                    return (missing + excluded, *rest)
                choices = [(coverage_key(entry), entry[1]) for entry in rolling_checked_by_sig.values()]
                choices.extend((_rolling_key(p), p) for _, p in joint_plans.values())
                (unassigned_cnt, score, *_), best_plan = min(choices, key=lambda pair: pair[0])
                cost = int(score)
                return (
                    True,
                    (0, unassigned_cnt),
                    score,
                    (cost, len(best_plan.routes)),
                    int(best_plan.total_cost_vnd),
                    len(self.raw_pruned_request.orders) - unassigned_cnt,
                    len(choices),
                    best_plan,
                )
            complete_runs = [
                run for run in evaluated_runs
                if is_fully_served(
                    run[1],
                    all_order_ids,
                    max_routes_per_day=self.request.policy.max_routes_per_day,
                    expected_items=expected_items,
                    vehicle_by_id=self_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=self_drv_map,
                )
            ]
            if joint_plans:
                if complete_runs:
                    best_complete = min(complete_runs, key=lambda item: _candidate_selection_key(item, compare_horizons))[1]
                complete_runs = [(s, p, p.planning_objective.selection_score_vnd) for s, p in joint_plans.values()]
            if not complete_runs:
                return False, None, None, None, None, 0, 0, None
            best_run = min(complete_runs, key=lambda item: _candidate_selection_key(item, compare_horizons))
            _, best_plan, best_obj = best_run
            if not joint_plans:
                best_complete = best_plan
            grouping, obj_score, operating, routes_cnt, veh_cnt = _candidate_selection_key(best_run, compare_horizons)
            distinct_sigs = {_plan_signature(r[1]) for r in complete_runs}
            return (
                True,
                (0, int(grouping)),
                int(obj_score),
                (int(operating), int(routes_cnt), int(veh_cnt)),
                int(best_plan.total_cost_vnd),
                len(self.raw_pruned_request.orders) if joint_plans else len(all_order_ids),
                len(distinct_sigs),
                best_plan,
            )

        def _run_cross_seed_and_polish() -> None:
            nonlocal cross_seed_applied, last_cross_telemetry, last_balanced_economy_sig
            if len(self.request.orders) < 8 or self._is_cancelled():
                return
            rem_safety = (safety_deadline - time.perf_counter()) if safety_deadline is not None else 300.0
            if rem_safety < 2.2:
                return
            use_split_pool = bool(joint_plans)
            cross_request = self.objective_request
            cross_expected = expected_items
            rolling_request = self.request
            rolling_pool = joint_plans if use_split_pool else rolling_checked_by_sig
            if is_rolling:
                if not rolling_pool:
                    return
                pre_strategy, pre_plan = min(rolling_pool.values(), key=lambda entry: _rolling_key(entry[1]))
                if use_split_pool:
                    rolling_request = self.raw_pruned_request
                    cross_request = build_expanded_request_for_plan(rolling_request, pre_plan)
                    cross_expected = {order.id: {item.id for item in order.items} for order in cross_request.orders}
                # A rolling dispatch may legitimately defer orders. Recombine
                # routes for the incumbent's served orders without losing any.
                deferred_ids = {order.order_id for order in pre_plan.unassigned_orders}
                if deferred_ids:
                    cross_expected = {
                        order.id: {item.id for item in order.items}
                        for order in cross_request.orders
                        if (order.source_order_id or order.id) not in deferred_ids
                    }
                complete_plans = [
                    plan for _, plan in rolling_pool.values()
                    if {order.order_id for order in plan.unassigned_orders} == deferred_ids
                ]
                # Audited routes are filtered by exact allocation and package set in the CP pool.
                extra_routes = list(extra_routes_by_key.values())
                alns_stubs = [] if use_split_pool else list(alns_stubs_by_key.values())
                can_recombine = bool(complete_plans) and (len(complete_plans) >= 2 or extra_routes or alns_stubs)
                if not use_split_pool and not can_recombine:
                    return
                pre_key = _rolling_key(pre_plan)
                pre_score = int(pre_plan.planning_objective.selection_score_vnd) if pre_plan.planning_objective else int(pre_plan.total_cost_vnd)
            else:
                complete_runs = [
                    run for run in evaluated_runs
                    if is_fully_served(
                        run[1],
                        all_order_ids,
                        max_routes_per_day=self.request.policy.max_routes_per_day,
                        expected_items=expected_items,
                        vehicle_by_id=self_veh_map,
                        min_inter_trip_rest_sec=self_rest_gap,
                        max_weekly_driving_sec=self_max_weekly,
                        driver_by_id=self_drv_map,
                    )
                ]
                extra_routes = list(extra_routes_by_key.values())
                alns_stubs = list(alns_stubs_by_key.values())
                if use_split_pool:
                    # The construction pool omits held-out orders. Compare full ALNS plans instead.
                    complete_runs = [(s, p, p.planning_objective.selection_score_vnd)
                                     for s, p in joint_plans.values()]
                    alns_stubs = []
                if not complete_runs or (not use_split_pool and len(complete_runs) < 2 and not extra_routes and not alns_stubs):
                    return
                best_pre_run = min(complete_runs, key=lambda run: _candidate_selection_key(run, compare_horizons))
                pre_strategy, pre_plan, pre_score = best_pre_run
                if use_split_pool:
                    cross_request = build_expanded_request_for_plan(self.raw_pruned_request, pre_plan)
                    cross_expected = {o.id: {i.id for i in o.items} for o in cross_request.orders}
                best_existing_key = _candidate_selection_key(best_pre_run, compare_horizons)
                complete_plans = [r[1] for r in complete_runs]

            def show_cp_phase() -> None:
                if monitor.state.phase != "CROSS_SEED_RECOMBINATION":
                    monitor.set_phase("CROSS_SEED_RECOMBINATION")
                    self._emit_progress(monitor.state.to_payload())

            cross_started = time.perf_counter()
            pass2a_cap = conv_policy.cross_seed_budget_seconds
            pass2a_rem = (
                min(pass2a_cap, max(0.5, safety_deadline - time.perf_counter() - 1.5))
                if safety_deadline is not None
                else pass2a_cap
            )
            audit_stats: Dict[str, int] = {}
            pool_stats: Dict[str, int] = {}
            pass2a_res = (
                solve_cross_seed_set_partitioning(
                    cross_request,
                    complete_plans,
                    cross_expected,
                    compare_horizons=False if is_rolling else compare_horizons,
                    extra_routes=extra_routes,
                    time_limit_sec=pass2a_rem,
                    should_stop=self._is_cancelled,
                    allow_single_plan=use_split_pool,
                    stats=audit_stats,
                    on_solve=show_cp_phase,
                )
                if (use_split_pool or len(complete_plans) >= 2 or extra_routes) and pass2a_rem >= 0.8 and not self._is_cancelled()
                else None
            )
            pass2b_res = None
            pass2b_rem = (
                min(conv_policy.cross_seed_budget_seconds, max(0.0, safety_deadline - time.perf_counter() - 1.5))
                if safety_deadline is not None
                else conv_policy.cross_seed_budget_seconds
            )
            if not self._is_cancelled() and alns_stubs and pass2b_rem >= 1.2:
                from .alns_engine import ALNSFleetOptimizer

                slot_idx_map = {v.id: i for i, v in enumerate(self.objective_request.vehicles)}
                auditor_holder: Dict[str, Any] = {"opt": None}

                def _route_auditor(cand_route: OptimizedRoute) -> Optional[OptimizedRoute]:
                    slot_id = cand_route.route_id or cand_route.vehicle_id
                    v_idx = slot_idx_map.get(slot_id)
                    if v_idx is None:
                        return None
                    if auditor_holder["opt"] is None:
                        auditor_holder["opt"] = ALNSFleetOptimizer(self.objective_request)
                    return auditor_holder["opt"].audit_pool_route_stub(
                        v_idx, list(cand_route.stops), max_time_seconds=0.8,
                    )

                with scoped_spatial_cache():
                    pass2b_res = solve_cross_seed_set_partitioning(
                        self.objective_request,
                        complete_plans,
                        cross_expected,
                        compare_horizons=False if is_rolling else compare_horizons,
                        extra_routes=extra_routes,
                        alns_pool_stubs=alns_stubs,
                        route_auditor=_route_auditor,
                        time_limit_sec=pass2b_rem,
                        max_audit_retries=2 if is_rolling else 3,
                        should_stop=self._is_cancelled,
                        stats=pool_stats,
                        on_solve=show_cp_phase,
                    )

            merged_winner: Optional[FleetOptimizationResponse] = None
            best_merge_cand = None
            best_merge_key = None
            winning_pass = None
            improved_vs_pre = False
            telemetry: Dict[str, Any] = {
                "pre_merge_strategy": pre_strategy.label,
                "source_orders": len({o.source_order_id or o.id for o in cross_request.orders if o.id in cross_expected}),
                "cp_calls": audit_stats.get("cp_calls", 0) + pool_stats.get("cp_calls", 0),
                "pre_merge_score": int(pre_score),
                "pre_merge_operating_cost": int(pre_plan.total_cost_vnd),
                "pre_merge_routes": len(pre_plan.routes),
                "complete_seed_count": len(complete_plans),
                "extra_route_count": len(extra_routes),
                "pool_stub_count": len(alns_stubs),
                "pass2a_score": None,
                "pass2b_score": None,
                "winning_pass": None,
                "post_merge_score": None,
                "post_merge_operating_cost": None,
                "post_merge_routes": None,
                "delta_score": None,
                "accepted": False,
                "elapsed_sec": 0.0,
            }
            for pass_name, strat_key, strat_label, res in (
                ("pass2a_audited", "packing-aware-cross-seed-cpsat", "Packing-aware Cross-Seed CP-SAT", pass2a_res),
                ("pass2b_alns_pool", "packing-aware-cross-seed-alns-pool-cpsat", "Packing-aware Cross-Seed ALNS-Pool CP-SAT", pass2b_res),
            ):
                if res is None:
                    continue
                c_plan, c_obj = res
                if is_rolling:
                    valid_merge = _rolling_plan(rolling_request, c_plan)
                    if valid_merge is None:
                        continue
                    c_score = int(valid_merge.planning_objective.selection_score_vnd) if valid_merge.planning_objective else int(valid_merge.total_cost_vnd)
                    telemetry["pass2a_score" if pass_name == "pass2a_audited" else "pass2b_score"] = c_score
                    m_strat = SearchStrategy(strat_key, strat_label, DEFAULT_SEARCH_STRATEGY.first_solution_strategy, DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic)
                    remember_rolling_plan(m_strat, valid_merge, split=use_split_pool)
                    m_key = _rolling_key(valid_merge)
                    if best_merge_key is None or m_key < best_merge_key:
                        best_merge_key = m_key
                        merged_winner = valid_merge
                        winning_pass = pass_name
                else:
                    if not is_fully_served(
                        c_plan,
                        set(cross_expected),
                        max_routes_per_day=self.request.policy.max_routes_per_day,
                        expected_items=cross_expected,
                        vehicle_by_id=self_veh_map,
                        min_inter_trip_rest_sec=self_rest_gap,
                        max_weekly_driving_sec=self_max_weekly,
                        driver_by_id=self_drv_map,
                    ):
                        continue
                    c_score = int(c_obj.selection_score_vnd)
                    telemetry["pass2a_score" if pass_name == "pass2a_audited" else "pass2b_score"] = c_score
                    m_strat = SearchStrategy(strat_key, strat_label, DEFAULT_SEARCH_STRATEGY.first_solution_strategy, DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic)
                    c_cand = (m_strat, c_plan, c_obj.selection_score_vnd)
                    c_key = _candidate_selection_key(c_cand, compare_horizons)
                    if best_merge_key is None or c_key < best_merge_key:
                        best_merge_key = c_key
                        best_merge_cand = c_cand
                        merged_winner = c_plan
                        winning_pass = pass_name

            if merged_winner is not None and best_merge_key is not None:
                improved_vs_pre = (best_merge_key < pre_key) if is_rolling else (best_merge_key < best_existing_key)
                m_score = int(merged_winner.planning_objective.selection_score_vnd) if merged_winner.planning_objective else int(merged_winner.total_cost_vnd)
                telemetry["post_merge_score"] = m_score
                telemetry["post_merge_operating_cost"] = int(merged_winner.total_cost_vnd)
                telemetry["post_merge_routes"] = len(merged_winner.routes)
                telemetry["delta_score"] = m_score - int(pre_score)
                if improved_vs_pre:
                    if not is_rolling and best_merge_cand is not None:
                        evaluated_runs.append(best_merge_cand)
                    cross_seed_applied = True
                    telemetry["accepted"] = True
                    telemetry["winning_pass"] = winning_pass

            accepted_cost = merged_winner.total_cost_vnd if improved_vs_pre else pre_plan.total_cost_vnd
            telemetry["cp_with_matching_saving_vnd"] = pre_plan.total_cost_vnd - accepted_cost
            matching = pool_stats if winning_pass == "pass2b_alns_pool" else audit_stats
            telemetry["cp_internal_matching_saving_vnd"] = matching.get("matching_saving_vnd", 0) if improved_vs_pre else 0
            if merged_winner is not None or use_split_pool:
                # A split incumbent can be polished even when no compatible cross-seed merge exists.
                rem_polish = (
                    min(conv_policy.polish_budget_seconds, max(0.0, safety_deadline - time.perf_counter() - 1.2))
                    if safety_deadline is not None
                    else conv_policy.polish_budget_seconds
                )
                if staged_search:
                    rem_polish = min(rem_polish, 12.0)
                min_polish = 5.0 if len(cross_request.orders) >= 150 else 2.2
                if (
                    not self._is_stop_requested()
                    and (use_split_pool or len(cross_request.orders) >= 40)
                    and rem_polish >= min_polish
                    and not self._is_cancelled()
                ):
                    monitor.set_phase("POLISHING_3D")
                    self._emit_progress(monitor.state.to_payload())
                    polish_src = merged_winner if merged_winner is not None and improved_vs_pre else pre_plan
                    polish_req = cross_request if use_split_pool else self.request
                    if not is_rolling:
                        distinct_p_days = sorted({v.service_day_index for v in self.request.vehicles})
                        m_span = max(
                            (max(r.service_day_index + 1, max(0, int(r.end_time_sec) - 1) // 86_400 + 1) for r in polish_src.routes),
                            default=1,
                        )
                        if 1 <= m_span < len(distinct_p_days):
                            allowed_days = set(distinct_p_days[:m_span])
                            p_slots = [i for i, v in enumerate(self.request.vehicles) if v.service_day_index in allowed_days]
                            narrowed_p = request_with_vehicle_slots(polish_req, p_slots)
                            if narrowed_p is not None:
                                polish_req = narrowed_p
                    try:
                        polish_opt = PackingAwareHybridALNSOptimizer(
                            polish_req,
                            max_iterations=0,
                            time_budget_seconds=rem_polish,
                            random_seed=91,
                            initial_plan=polish_src,
                            initial_plan_is_verified=True,
                            include_benchmarks=False,
                            should_split_orders=False,
                            diversification_mode="fleet_parallel",
                        )
                        polish_hard = (
                            min(safety_deadline - 0.3, time.perf_counter() + rem_polish + 0.8)
                            if safety_deadline is not None
                            else (time.perf_counter() + rem_polish + 0.8)
                        )
                        polish_raw = polish_opt.solve(hard_deadline=polish_hard)
                        if polish_raw.routes and not self._is_cancelled():
                            if is_rolling:
                                valid_p = _rolling_plan(rolling_request, polish_raw)
                                if valid_p is not None:
                                    p_strat = SearchStrategy(
                                        "packing-aware-split-polish" if use_split_pool else "packing-aware-cross-seed-cpsat-polish",
                                        "Packing-aware Split Plan Polish" if use_split_pool else "Packing-aware Cross-Seed CP-SAT + Polish",
                                        DEFAULT_SEARCH_STRATEGY.first_solution_strategy, DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                                    )
                                    remember_rolling_plan(p_strat, valid_p, split=use_split_pool)
                                    polish_reference_key = min(pre_key, best_merge_key) if best_merge_key is not None else pre_key
                                    if _rolling_key(valid_p) < polish_reference_key:
                                        telemetry["polish_saving_vnd"] = accepted_cost - valid_p.total_cost_vnd
                            else:
                                p_chosen, p_obj, _ = _collect_worker_audited_plans(
                                    polish_raw, cross_request, cross_expected,
                                    self.request.policy.max_routes_per_day, compare_horizons,
                                )
                                if is_fully_served(
                                    p_chosen, set(cross_expected),
                                    max_routes_per_day=self.request.policy.max_routes_per_day,
                                    expected_items=cross_expected,
                                    vehicle_by_id=self_veh_map,
                                    min_inter_trip_rest_sec=self_rest_gap,
                                    max_weekly_driving_sec=self_max_weekly,
                                    driver_by_id=self_drv_map,
                                ):
                                    p_cand = (
                                        SearchStrategy("packing-aware-post-merge-polish", "Packing-aware Post-Merge Hybrid Polish", DEFAULT_SEARCH_STRATEGY.first_solution_strategy, DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic),
                                        p_chosen, p_obj.selection_score_vnd,
                                    )
                                    reference = min(best_existing_key, best_merge_key) if best_merge_key else best_existing_key
                                    if _candidate_selection_key(p_cand, compare_horizons) < reference:
                                        evaluated_runs.append(p_cand)
                                        telemetry["polish_saving_vnd"] = accepted_cost - p_chosen.total_cost_vnd
                    except Exception as exc:
                        telemetry["polish_error"] = type(exc).__name__

            telemetry["elapsed_sec"] = round(time.perf_counter() - cross_started, 4)
            last_cross_telemetry = telemetry
            self.last_cross_seed_telemetry = telemetry

            if (
                not self._is_stop_requested()
                and is_rolling
                and self.preserve_demo_balance
                and rolling_pool
                and not self._is_cancelled()
            ):
                econ_strat, econ_ref = min(
                    rolling_pool.values(),
                    key=lambda entry: (
                        -len({stop.order_id for route in entry[1].routes for stop in route.stops if stop.order_id}),
                        entry[1].total_cost_vnd,
                    ),
                )
                econ_sig = _plan_signature(econ_ref)
                if econ_sig != last_balanced_economy_sig:
                    bal_dl = (
                        min(safety_deadline - 2.0, time.perf_counter() + 14.0)
                        if safety_deadline is not None
                        else (time.perf_counter() + 14.0)
                    )
                    if bal_dl - time.perf_counter() >= 2.0:
                        with scoped_spatial_cache():
                            bal_req = build_expanded_request_for_plan(rolling_request, econ_ref) if use_split_pool else self.request
                            bal_opt = PackingAwareHybridALNSOptimizer(
                                bal_req, max_iterations=0, include_benchmarks=False, should_split_orders=False,
                            )
                            balanced = bal_opt.try_rebalance_verified_plan(econ_ref, bal_dl)
                        if balanced is not None and (checked_bal := _rolling_plan(rolling_request, balanced)) is not None:
                            remember_rolling_plan(econ_strat, checked_bal, split=use_split_pool)
                            last_balanced_economy_sig = econ_sig

        executor: Optional[concurrent.futures.Executor] = None
        manager: Optional[Any] = None
        worker_stop_event: Any = None
        telemetry_queue: Any = None
        stop_reason: StopReason = "CONVERGED"
        search_stopped_sec = 0.0
        termination_needed = False
        had_worker_timeout = False
        ingested_worker_keys: Set[Tuple[str, int]] = set()

        def _ingest_worker_bundle(kind: str, eff_seed: int, bundle: Any) -> bool:
            nonlocal had_worker_timeout
            key = (kind, eff_seed)
            if key in ingested_worker_keys:
                return False
            ingested_worker_keys.add(key)
            label_prefix = (
                f"Packing-aware Hybrid ALNS (seed {eff_seed})"
                if kind == "hybrid"
                else f"Packing-aware ILS (seed {eff_seed})"
            )
            key_prefix = (
                f"packing-aware-hybrid-alns-seed-{eff_seed}"
                if kind == "hybrid"
                else f"packing-aware-ils-seed-{eff_seed}"
            )
            try:
                _, plan_dict, obj_dict, alt_route_dicts, err = bundle
                if err or plan_dict is None or obj_dict is None:
                    raise RuntimeError(err or "Không có phương án đã kiểm chứng")
                s_plan = FleetOptimizationResponse.model_validate(plan_dict)
                p_obj = PlanningObjectiveBreakdown.model_validate(obj_dict)
                _ingest_plan(key_prefix, label_prefix, s_plan, p_obj, alt_route_dicts)
                return True
            except Exception as exc:
                err_msg = str(exc)
                lowered = err_msg.lower()
                if "timeout" in lowered or "hết thời gian" in lowered:
                    had_worker_timeout = True
                if kind == "hybrid":
                    search_errors.append(f"{label_prefix}: {err_msg}")
                return False

        def _drain_live_queue(*, record_history: bool = True) -> bool:
            improved_any = False
            while telemetry_queue is not None:
                try:
                    ev = telemetry_queue.get_nowait()
                except Exception:
                    break
                if not isinstance(ev, dict) or ev.get("kind") != "BEST":
                    continue
                missing_req = int(ev.get("missing_required_count", 0))
                un_cnt = int(ev.get("unassigned_count", 0))
                if joint_payload and not final_pool and not ev.get("joint"):
                    excluded = len(self.holdout_order_ids)
                    required_in_holdout = len(
                        set(getattr(self.request, "rolling_required_order_ids", ()) or ())
                        & self.holdout_order_ids
                    )
                    missing_req += required_in_holdout
                    un_cnt += excluded
                extra_tr = int(ev.get("extra_trips", 0))
                est_sel = int(ev.get("est_sel_score", 0))
                est_op = ev.get("est_cost_vnd")
                cost_with_lateness = ev.get("cost_with_lateness")
                if type(est_op) is not int or est_op < 0:
                    est_op = None
                act_routes = int(ev.get("active_routes", 0))
                tot_orders = int(ev.get("total_orders", len(self.request.orders)))
                served_cnt = int(ev.get("served_count", max(0, tot_orders - un_cnt)))
                phase_str = str(ev.get("phase") or "ALNS")
                is_verified = ev.get("verified") is True
                bal_peak = ev.get("balance_peak_sec")
                is_complete = (
                    (missing_req == 0 and served_cnt > 0) if is_rolling else (un_cnt == 0)
                )
                if is_rolling and (not is_complete or type(ev.get("est_sel_score")) is not int or est_sel < 0):
                    continue
                tier_key = (missing_req, un_cnt) if is_rolling else (un_cnt, extra_tr)
                previous_low = monitor.state.lowest_operating_cost_vnd
                effective_phase = phase_str
                if not constructing and phase_str == "ALNS" and served_cnt < staged_total_orders:
                    rolling_grace_elapsed = (
                        is_rolling
                        and handoff_at is not None
                        and (time.perf_counter() - job_started_at - handoff_at)
                        >= min(25.0, max(8.0, conv_policy.patience_seconds * 0.35))
                    )
                    if joint_payload or not rolling_grace_elapsed:
                        effective_phase = "CONSTRUCTION_HANDOFF"
                imp, _sig = monitor.observe_live_best(
                    tier_key=tier_key,
                    score=est_sel,
                    tiebreak=(est_op if est_op is not None else est_sel, act_routes),
                    operating_cost_vnd=est_op,
                    served_count=served_cnt,
                    active_routes=act_routes,
                    is_complete=is_complete,
                    verified=is_verified,
                    balance_peak_sec=(int(bal_peak) if isinstance(bal_peak, (int, float)) else None),
                    phase="P1_CONSTRUCT" if constructing else effective_phase,
                    record_history=record_history,
                    cost_with_lateness=(
                        cost_with_lateness if isinstance(cost_with_lateness, PlanCostWithLateness) else None
                    ),
                )
                if imp or previous_low != monitor.state.lowest_operating_cost_vnd:
                    improved_any = True
            return improved_any

        try:
            monitor.set_phase("P1_CONSTRUCT" if constructing else "FINDING_FIRST_SOLUTION")
            self._emit_progress(monitor.state.to_payload())

            if use_process_pool:
                mp_ctx = multiprocessing.get_context("spawn")
                manager = mp_ctx.Manager()
                telemetry_queue = manager.Queue()
                worker_stop_event = manager.Event()
                executor = concurrent.futures.ProcessPoolExecutor(
                    max_workers=parallel_workers, mp_context=mp_ctx,
                )
            else:
                telemetry_queue = queue.Queue()
                worker_stop_event = threading.Event()
                executor = concurrent.futures.ThreadPoolExecutor(
                    max_workers=max(1, len(worker_specs)),
                )

            worker_wall_deadline = (
                time.time() + max(2.0, safety_deadline - time.perf_counter() - 2.0)
                if use_process_pool and safety_deadline is not None
                else None
            )
            futures: Dict[concurrent.futures.Future, Tuple[str, int]] = {}

            construction_worker_budget: Optional[float] = worker_budget
            if staged_search:
                # Bound the work of one Savings batch so the job also has time for ALNS.
                base_p1_budget = 48.0 if len(self.request.orders) >= 200 else 40.0
                construction_worker_budget = (
                    (base_p1_budget if len(self.request.orders) >= 200 else 32.0)
                    if len(self.request.orders) >= LARGE_SEED_ORDER_COUNT
                    else 15.0
                )
                if worker_budget is not None:
                    construction_worker_budget = min(worker_budget, construction_worker_budget)
                if safety_deadline is not None:
                    remaining = safety_deadline - time.perf_counter()
                    construction_worker_budget = min(construction_worker_budget, max(0.5, remaining * 0.60))

            def verified_start(*, require_complete: bool = False, alternate_seed: Optional[int] = None) -> Optional[dict]:
                if is_rolling and rolling_checked_by_sig:
                    pool = [
                        p for _, p in rolling_checked_by_sig.values()
                        if not require_complete or not p.unassigned_orders
                    ]
                    if not pool:
                        return None
                    if alternate_seed is not None and len(pool) > 1:
                        ranked = sorted(pool, key=_rolling_key)
                        return ranked[1 + alternate_seed % (len(ranked) - 1)].model_dump()
                    return min(pool, key=_rolling_key).model_dump()
                return best_complete.model_dump() if best_complete is not None else None

            parallel_alns = staged_search and use_process_pool and len(self.request.orders) >= LARGE_SEED_ORDER_COUNT
            deep_workers: set[concurrent.futures.Future] = set()
            deep_target = max(1, parallel_workers - 1) if parallel_workers >= 4 else parallel_workers
            alns_submitted_count = 0

            def submit_worker(kind: str, eff_seed: int) -> concurrent.futures.Future:
                nonlocal alns_submitted_count
                if kind == "hybrid":
                    is_fresh_explorer = (
                        not constructing
                        and parallel_alns
                        and len(self.request.orders) >= 80
                        and conv_policy.patience_seconds >= 15.0
                        and (alns_submitted_count % 3 == 2)
                    )
                    if not constructing:
                        alns_submitted_count += 1
                    start_plan = None if (constructing or is_fresh_explorer) else warm_plan
                    budget = construction_worker_budget if constructing else worker_budget
                    small_neighborhood = False
                    if parallel_alns and not constructing and not is_fresh_explorer:
                        # Keep most workers on the best audited seed while another explores
                        # a different starting point.
                        start_plan = verified_start() or warm_plan
                    if is_fresh_explorer and joint_payload:
                        # Vary both the Savings seed and the partition of the held-out orders.
                        start_plan = verified_start(alternate_seed=eff_seed) or warm_plan
                    joint = bool(joint_payload and start_plan and not constructing)
                    if joint:
                        # Periodically intensify from the best complete allocation; keep
                        # fresh starts so the first feasible partition cannot lock the fleet.
                        if joint_plans and alns_submitted_count % 3 == 1:
                            incumbent = min((p for _, p in joint_plans.values()), key=_rolling_key)
                            if not incumbent.unassigned_orders:
                                start_plan = incumbent.model_dump()
                    is_refresher = bool(
                        parallel_alns
                        and not constructing
                        and not is_fresh_explorer
                        and len(deep_workers) >= deep_target
                        and start_plan
                        and not start_plan.get("unassigned_orders")
                    )
                    if is_refresher:
                        # Joint workers run a residual split pass first; give refresher
                        # slots extra ALNS headroom while keeping deep workers unbounded.
                        refresher_cap = 65.0 if joint else 45.0
                        budget = min(budget, refresher_cap) if budget is not None else refresher_cap
                    fut = executor.submit(
                        _run_hybrid_pool_worker,
                        base_request_dict,
                        joint_payload if joint else objective_request_dict,
                        eff_seed,
                        budget,
                        start_plan,
                        worker_wall_deadline,
                        worker_stop_event,
                        telemetry_queue,
                        **({"joint_holdouts": self.holdout_order_ids} if joint else {}),
                        **({"construction_only": True} if constructing else {}),
                        **({"small_neighborhood": True} if small_neighborhood else {}),
                    )
                    if parallel_alns and not constructing and not small_neighborhood and not is_refresher:
                        deep_workers.add(fut)
                else:
                    fut = executor.submit(
                        _run_ils_pool_worker,
                        base_request_dict,
                        objective_request_dict,
                        eff_seed,
                        worker_budget,
                        worker_wall_deadline,
                        worker_stop_event,
                        telemetry_queue,
                    )
                futures[fut] = (kind, eff_seed)
                return fut

            initial_specs = worker_specs[:parallel_workers] if staged_search else worker_specs
            pending = {submit_worker(kind, seed) for kind, seed in initial_specs}
            next_seed = max(seed for _, seed in initial_specs) + 1
            last_progress_emit_at = time.perf_counter()
            stop_fired_at: Optional[float] = None
            stop_explicit = False
            first_verified_timed_out = False
            p1_first_complete_at: Optional[float] = None
            p1_complete_workers = 0

            while pending:
                if self._is_cancelled():
                    worker_stop_event.set()
                    termination_needed = True
                    return self._cancelled_response(total_solver_runs, convergence_progress=monitor.state.to_payload())

                previous_significant = monitor.last_significant_at
                improved_now = _drain_live_queue(record_history=not stop_explicit)
                done_now, pending = concurrent.futures.wait(
                    pending,
                    timeout=0.35,
                    return_when=concurrent.futures.FIRST_COMPLETED,
                )
                for fut in done_now:
                    deep_workers.discard(fut)
                    kind, eff_seed = futures.pop(fut)
                    try:
                        bundle = fut.result()
                    except Exception as exc:
                        ingested_worker_keys.add((kind, eff_seed))
                        err_msg = str(exc)
                        lowered = err_msg.lower()
                        if "timeout" in lowered or "hết thời gian" in lowered:
                            had_worker_timeout = True
                        if kind == "hybrid":
                            search_errors.append(f"Packing-aware Hybrid ALNS (seed {eff_seed}): {err_msg}")
                    else:
                        if _ingest_worker_bundle(kind, eff_seed, bundle):
                            if constructing and kind == "hybrid" and verified_start(require_complete=True) is not None:
                                p1_complete_workers += 1
                            has_v_now, t_k, s_v, tie_now, op_now, srv_now, cand_now, verified_plan = _current_verified_summary()
                            if has_v_now and t_k is not None and s_v is not None and verified_plan is not None:
                                bundle_phase = "P1_CONSTRUCT" if constructing else "ALNS"
                                if not constructing and srv_now < staged_total_orders:
                                    rolling_grace = (
                                        is_rolling
                                        and handoff_at is not None
                                        and (now_perf - job_started_at - handoff_at)
                                        >= min(25.0, max(8.0, conv_policy.patience_seconds * 0.35))
                                    )
                                    if joint_payload or not rolling_grace:
                                        bundle_phase = "CONSTRUCTION_HANDOFF"
                                bundle_imp, _ = monitor.observe_live_best(
                                    tier_key=t_k,
                                    score=s_v,
                                    tiebreak=tie_now,
                                    operating_cost_vnd=op_now,
                                    served_count=srv_now,
                                    active_routes=(tie_now[1] if tie_now and len(tie_now) >= 2 else monitor.state.active_routes),
                                    is_complete=True,
                                    phase=bundle_phase,
                                    record_history=(not stop_explicit),
                                    cost_with_lateness=plan_cost_with_lateness(verified_plan),
                                )
                                monitor.state.candidate_count = max(monitor.state.candidate_count, cand_now)
                                improved_now = improved_now or bundle_imp

                if self._is_cancelled():
                    worker_stop_event.set()
                    termination_needed = True
                    return self._cancelled_response(total_solver_runs, convergence_progress=monitor.state.to_payload())

                improved_now = _drain_live_queue(record_history=not stop_explicit) or improved_now
                now_perf = time.perf_counter()
                if not stop_explicit:
                    if staged_search:
                        safety_expired = safety_deadline is not None and now_perf >= safety_deadline
                        first_cap = self.request.first_verified_timeout_seconds
                        first_cap_expired = (
                            monitor.first_complete_at is None
                            and first_cap is not None
                            and (now_perf - job_started_at) >= float(first_cap)
                        )
                        if safety_expired:
                            tick_action = "STOP_SAFETY_LIMIT"
                        elif first_cap_expired:
                            first_verified_timed_out = True
                            tick_action = "STOP_SAFETY_LIMIT"
                        else:
                            tick_action = "CONTINUE"
                        if constructing:
                            monitor.set_phase("P1_CONSTRUCT")
                            can_handoff = (
                                not safety_expired
                                and not first_cap_expired
                                and not self._is_stop_requested()
                                and len(pending) < parallel_workers
                            )
                            complete_start = verified_start(require_complete=True) if can_handoff else None
                            if complete_start is not None and p1_first_complete_at is None:
                                p1_first_complete_at = now_perf
                            p1_settle_ready = True
                            if (
                                pending
                                and complete_start is not None
                                and p1_first_complete_at is not None
                                and len(self.request.orders) >= 80
                                and conv_policy.patience_seconds >= 15.0
                                and (worker_budget is None or worker_budget >= 15.0)
                            ):
                                settle_cap = min(14.0, max(3.0, (construction_worker_budget or 20.0) * 0.35))
                                p1_quorum = parallel_workers if parallel_workers <= 3 else max(3, parallel_workers - 1)
                                p1_settle_ready = (
                                    p1_complete_workers >= p1_quorum
                                    or (now_perf - p1_first_complete_at) >= settle_cap
                                )
                            if can_handoff and p1_settle_ready and (complete_start is not None or not pending):
                                warm_plan = complete_start if complete_start is not None else verified_start()
                                handoff_at = now_perf - job_started_at
                                constructing = False
                                phase_last_improved_at = now_perf
                                monitor.last_significant_at = now_perf
                                if monitor.first_complete_at is not None and monitor.state.served_count >= staged_total_orders:
                                    alns_entered_at = now_perf
                                    monitor.state.patience_sec = conv_policy.patience_seconds
                                    monitor.state.stagnant_sec = 0.0
                                    monitor.set_phase("ALNS")
                                elif monitor.first_complete_at is not None:
                                    monitor.state.patience_sec = 0.0
                                    monitor.state.stagnant_sec = 0.0
                                    monitor.set_phase("CONSTRUCTION_HANDOFF")
                                else:
                                    monitor.state.patience_sec = 0.0
                                    monitor.state.stagnant_sec = 0.0
                                    monitor.set_phase("FINDING_FIRST_SOLUTION")
                                while len(pending) < parallel_workers:
                                    pending.add(submit_worker("hybrid", next_seed))
                                    next_seed += 1
                                improved_now = True
                        else:
                            if monitor.last_significant_at != previous_significant:
                                phase_last_improved_at = now_perf
                            first_verified_at = monitor.first_complete_at
                            rolling_grace_ready = (
                                is_rolling
                                and handoff_at is not None
                                and (now_perf - job_started_at - handoff_at)
                                >= min(6.0, max(1.5, conv_policy.patience_seconds * 0.08))
                            )
                            completing_split = bool(joint_payload and monitor.state.served_count < staged_total_orders)
                            alns_ready = first_verified_at is not None and (
                                monitor.state.served_count >= staged_total_orders
                                or (rolling_grace_ready and not completing_split)
                            )
                            if alns_ready:
                                if alns_entered_at is None:
                                    alns_entered_at = now_perf
                                    phase_last_improved_at = max(phase_last_improved_at, alns_entered_at)
                                else:
                                    phase_last_improved_at = max(phase_last_improved_at, first_verified_at, alns_entered_at)
                                idle = max(0.0, now_perf - phase_last_improved_at)
                                monitor.last_significant_at = phase_last_improved_at
                                monitor.state.patience_sec = conv_policy.patience_seconds
                                monitor.state.stagnant_sec = round(min(idle, conv_policy.patience_seconds), 2)
                                monitor.set_phase("ALNS")
                            elif first_verified_at is not None:
                                idle = 0.0
                                monitor.last_significant_at = now_perf
                                monitor.state.patience_sec = 0.0
                                monitor.state.stagnant_sec = 0.0
                                monitor.set_phase("CONSTRUCTION_HANDOFF")
                                # Bound unsuccessful repairs even in convergence mode.
                                # A partial seed never starts the cost-improvement phase.
                                if (completing_split and not safety_expired and not first_cap_expired
                                        and now_perf - phase_last_improved_at >= conv_policy.patience_seconds):
                                    tick_action = "STOP_CONVERGED"
                            else:
                                idle = 0.0
                                monitor.last_significant_at = now_perf
                                monitor.state.patience_sec = 0.0
                                monitor.state.stagnant_sec = 0.0
                                monitor.set_phase("FINDING_FIRST_SOLUTION")
                            if not safety_expired and not first_cap_expired and alns_ready and idle >= conv_policy.patience_seconds:
                                tick_action = "STOP_CONVERGED"
                            elif (tick_action == "CONTINUE" and not safety_expired and not first_cap_expired
                                  and not self._is_stop_requested()):
                                if parallel_alns:
                                    while len(pending) < parallel_workers:
                                        pending.add(submit_worker("hybrid", next_seed))
                                        next_seed += 1
                                elif not pending:
                                    pending.add(submit_worker("hybrid", next_seed))
                                    next_seed += 1
                    else:
                        if monitor.first_complete_at is None:
                            monitor.set_phase("FINDING_FIRST_SOLUTION")
                        elif (now_perf - monitor.started_at) < conv_policy.min_explore_seconds:
                            monitor.set_phase("EXPLORING")
                        else:
                            monitor.set_phase("CONVERGING")

                        tick_action = monitor.evaluate_single_pass_tick()
                        first_cap = self.request.first_verified_timeout_seconds
                        if (
                            tick_action == "CONTINUE"
                            and monitor.first_complete_at is None
                            and first_cap is not None
                            and (now_perf - job_started_at) >= float(first_cap)
                        ):
                            first_verified_timed_out = True
                            tick_action = "STOP_SAFETY_LIMIT"
                        if (
                            not pending
                            and is_rolling
                            and safety_deadline is None
                            and self.request.convergence_min_explore_seconds is not None
                            and _current_verified_summary()[0]
                            and not self._is_stop_requested()
                            and tick_action == "CONTINUE"
                        ):
                            # A seed can exhaust its moves before the global idle window elapses.
                            pending.add(submit_worker("hybrid", next_seed))
                            next_seed += 1
                    if pending or staged_search:
                        if self._is_stop_requested():
                            stop_reason = "USER_STOP"
                            stop_explicit = True
                            stop_fired_at = now_perf
                            search_stopped_sec = round(now_perf - job_started_at, 2)
                            worker_stop_event.set()
                            monitor.freeze_stagnation(at=now_perf)
                            monitor.set_phase("POLISHING_3D")
                            improved_now = True
                        elif tick_action == "STOP_CONVERGED":
                            stop_reason = "CONVERGED"
                            stop_explicit = True
                            stop_fired_at = now_perf
                            search_stopped_sec = round(now_perf - job_started_at, 2)
                            worker_stop_event.set()
                            monitor.freeze_stagnation(at=now_perf)
                            monitor.set_phase("POLISHING_3D")
                            improved_now = True
                        elif tick_action == "STOP_SAFETY_LIMIT":
                            stop_reason = "SAFETY_LIMIT"
                            stop_explicit = True
                            stop_fired_at = now_perf
                            search_stopped_sec = round(now_perf - job_started_at, 2)
                            worker_stop_event.set()
                            monitor.freeze_stagnation(at=now_perf)
                            monitor.set_phase(
                                "FINALIZING"
                                if first_verified_timed_out and not _current_verified_summary()[0]
                                else "POLISHING_3D"
                            )
                            improved_now = True
                else:
                    # Stagnation stays frozen once post-stop 3D verification begins;
                    # enforce a finite grace cutoff instead of waiting for safety_deadline.
                    if stop_fired_at is not None:
                        post_stop_elapsed = now_perf - stop_fired_at
                        has_ready_bundle = _current_verified_summary()[0]
                        if (
                            (first_verified_timed_out and not has_ready_bundle and post_stop_elapsed > 5.0)
                            or (has_ready_bundle and post_stop_elapsed > _POST_STOP_READY_GRACE_SEC)
                            or post_stop_elapsed > _POST_STOP_HARD_GRACE_SEC
                        ):
                            termination_needed = True
                            break

                if improved_now or (now_perf - last_progress_emit_at) >= 1.5:
                    self._emit_progress(monitor.state.to_payload())
                    last_progress_emit_at = now_perf
                if stop_explicit and self._is_stop_requested() and _current_verified_summary()[0]:
                    stop_reason = "USER_STOP"
                    termination_needed = bool(pending)
                    break

            _drain_live_queue(record_history=not stop_explicit)
            if not stop_explicit:
                search_stopped_sec = round(time.perf_counter() - job_started_at, 2)

            if self._is_cancelled():
                termination_needed = True
                return self._cancelled_response(total_solver_runs, convergence_progress=monitor.state.to_payload())

            has_ver, tier_k, score_v, tie_k, op_cost, srv_cnt, cand_cnt, _ = _current_verified_summary()

            # Workers may still be unwinding after stop. Include their audited
            # checkpoints in the same final route pool used after convergence.
            if self._is_stop_requested():
                stop_reason = "USER_STOP"
            if not self._is_cancelled():
                for b_key, b_label, b_plan, b_obj in load_verified_plan_backups(self.request):
                    _ingest_plan(b_key, f"{b_label} (khôi phục checkpoint)", b_plan, b_obj, ())
                has_ver, tier_k, score_v, tie_k, op_cost, srv_cnt, cand_cnt, _ = _current_verified_summary()

            # Direct feasible safety net rescue if workers produced no complete audited plan.
            if not has_ver and not is_rolling and not self._is_cancelled() and stop_reason != "USER_STOP":
                rem_left = (safety_deadline - time.perf_counter()) if safety_deadline is not None else 20.0
                if rem_left >= 1.5:
                    self._direct_use_full_ceiling = True
                    try:
                        last_direct_calculator, last_direct_metric = self._direct_benchmark()
                    finally:
                        self._direct_use_full_ceiling = False
                    if last_direct_metric is not None and last_direct_metric.is_feasible and last_direct_metric.routes:
                        direct_dl = (
                            max(time.perf_counter() + 1.0, safety_deadline)
                            if safety_deadline is not None
                            else (time.perf_counter() + 15.0)
                        )
                        direct_plan = self._materialize_direct_plan(
                            self.objective_request,
                            last_direct_metric,
                            direct_dl,
                            refine=(rem_left >= 6.0),
                        )
                        if direct_plan is not None and is_fully_served(
                            direct_plan, all_order_ids, self.request.policy.max_routes_per_day, expected_items,
                            vehicle_by_id=self_veh_map, min_inter_trip_rest_sec=self_rest_gap,
                            max_weekly_driving_sec=self_max_weekly, driver_by_id=self_drv_map,
                        ):
                            direct_plan.diagnostics = [
                                "Phương án dự phòng ưu tiên khả thi (Direct/Tuần tự): đã kiểm chứng 100% 3D, tải trọng và giờ nghỉ lái.",
                                *direct_plan.diagnostics,
                            ]
                            direct_obj = apply_planning_objective(self.objective_request, direct_plan)
                            evaluated_runs.append((
                                SearchStrategy("feasible-safety-net-direct", "Dự phòng khả thi (ưu tiên đủ đơn)", DEFAULT_SEARCH_STRATEGY.first_solution_strategy, DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic),
                                direct_plan,
                                direct_obj.selection_score_vnd,
                            ))
                            has_ver, tier_k, score_v, tie_k, op_cost, srv_cnt, cand_cnt, _ = _current_verified_summary()

            if self._is_cancelled():
                return self._cancelled_response(total_solver_runs, convergence_progress=monitor.state.to_payload())

            phase2_ran = False
            if not has_ver and not self._is_cancelled() and stop_reason != "USER_STOP":
                p1_bases = self._collect_phase1_base_plans(
                    evaluated_runs, rolling_checked_by_sig, is_rolling=is_rolling
                )
                p2_dl = safety_deadline or (time.perf_counter() + (60.0 if len(self.raw_pruned_request.orders) > 100 else 18.0))
                if self._apply_phase2_residual_and_fallback(
                    base_plans=p1_bases,
                    evaluated_runs=evaluated_runs,
                    rolling_checked_by_sig=rolling_checked_by_sig if is_rolling else None,
                    is_rolling=is_rolling,
                    deadline=p2_dl,
                    allow_presplit_fallback=True,
                ):
                    has_ver, tier_k, score_v, tie_k, op_cost, srv_cnt, cand_cnt, _ = _current_verified_summary()
                phase2_ran = True

            if not has_ver:
                had_live_verified = bool(monitor.state.has_verified_solution)
                user_stopped = stop_reason == "USER_STOP"
                timed_out = (
                    stop_reason == "SAFETY_LIMIT"
                    or (safety_deadline is not None and time.perf_counter() >= safety_deadline - 1.5)
                    or termination_needed
                    or had_worker_timeout
                    or stop_explicit
                    or had_live_verified
                    or (staged_search and stop_reason == "CONVERGED")
                )
                if user_stopped:
                    final_reason: StopReason = "USER_STOP"
                    no_plan_status: str = "TIMEOUT"
                elif timed_out:
                    final_reason = "SAFETY_LIMIT"
                    no_plan_status = "TIMEOUT"
                elif len(search_errors) >= max(1, len(worker_specs)):
                    final_reason = "ERROR"
                    no_plan_status = "NO_COMPLETE_PLAN"
                else:
                    final_reason = "INFEASIBLE"
                    no_plan_status = "NO_COMPLETE_PLAN"
                conv_payload = snapshot_progress_from_batch(
                    monitor=monitor, candidates=(), stop_reason=final_reason,
                )
                self._emit_progress(conv_payload)
                extra_diag = (
                    ["Tìm kiếm đã ghi nhận ứng viên nhưng hết thời gian kiểm chứng 3D trước khi đóng gói phương án hoàn chỉnh."]
                    if (had_live_verified and not user_stopped)
                    else []
                )
                return FleetOptimizationBatchResponse(
                    job_id=self.request.job_id,
                    solver_run_count=max(1, total_solver_runs),
                    fully_served_candidate_count=0,
                    no_plan_status=no_plan_status,
                    stop_reason=final_reason,
                    convergence_progress=conv_payload,
                    candidates=[],
                    diagnostics=[
                        *extra_diag,
                        *search_errors[:3],
                        *self._preprocessing_timeout_notes(),
                    ],
                )

            _run_cross_seed_and_polish()
            if self._is_cancelled():
                return self._cancelled_response(total_solver_runs, convergence_progress=monitor.state.to_payload())

            if joint_payload:
                if is_rolling:
                    normalized = list(rolling_checked_by_sig.values())
                    rolling_checked_by_sig.clear()
                    for strat, current in normalized:
                        checked = _rolling_plan(self.raw_pruned_request, current)
                        if checked is not None:
                            remember_rolling_plan(strat, checked)
                    for strat, current in joint_plans.values():
                        remember_rolling_plan(strat, current)
                    joint_plans.clear()
                else:
                    evaluated_runs.extend((s, p, p.planning_objective.selection_score_vnd)
                                          for s, p in joint_plans.values())
                final_pool = True
            if not phase2_ran and not self._is_cancelled() and stop_reason != "USER_STOP":
                p1_bases = self._collect_phase1_base_plans(
                    evaluated_runs, rolling_checked_by_sig, is_rolling=is_rolling
                )
                p2_dl = safety_deadline or (time.perf_counter() + (60.0 if len(self.raw_pruned_request.orders) > 100 else 18.0))
                self._apply_phase2_residual_and_fallback(
                    base_plans=p1_bases,
                    evaluated_runs=evaluated_runs,
                    rolling_checked_by_sig=rolling_checked_by_sig if is_rolling else None,
                    is_rolling=is_rolling,
                    deadline=p2_dl,
                    allow_presplit_fallback=True,
                )

            has_ver, tier_k, score_v, tie_k, op_cost, srv_cnt, cand_cnt, verified_plan = _current_verified_summary()
            if has_ver and tier_k is not None and score_v is not None and verified_plan is not None:
                monitor.observe_live_best(
                    tier_key=tier_k,
                    score=score_v,
                    tiebreak=tie_k,
                    operating_cost_vnd=op_cost,
                    served_count=srv_cnt,
                    active_routes=(tie_k[1] if tie_k and len(tie_k) >= 2 else monitor.state.active_routes),
                    is_complete=True,
                    record_history=(not stop_explicit),
                    cost_with_lateness=plan_cost_with_lateness(verified_plan),
                )
                monitor.state.candidate_count = max(monitor.state.candidate_count, cand_cnt)
        finally:
            if worker_stop_event is not None:
                try:
                    worker_stop_event.set()
                except Exception:
                    pass
            if executor is not None:
                if termination_needed and use_process_pool:
                    processes = getattr(executor, "_processes", None)
                    if processes:
                        for proc in list(processes.values()):
                            if proc.is_alive():
                                proc.terminate()
                    executor.shutdown(wait=False, cancel_futures=True)
                else:
                    executor.shutdown(wait=not termination_needed, cancel_futures=termination_needed)
            if manager is not None:
                try:
                    manager.shutdown()
                except Exception:
                    pass
            cleanup_verified_plan_backups(self.request)

        # Finalize top distinct verified candidates
        conv_note = (
            f"Tìm kiếm hội tụ ({stop_reason}): kết thúc khám phá ở {search_stopped_sec:.1f}s "
            f"(tối thiểu {conv_policy.min_explore_seconds:.0f}s, kiên nhẫn đứng yên {conv_policy.patience_seconds:.0f}s), "
            f"kiểm chứng 3D hoàn tất ở {time.perf_counter() - job_started_at:.1f}s."
        )
        if handoff_at is not None:
            conv_note = (
                f"Chuyển từ Savings sang ALNS ở giây {handoff_at:.1f}. "
                f"ALNS dừng sau {conv_policy.patience_seconds:g}s không cải thiện "
                f"({stop_reason}; kết thúc tìm kiếm ở {search_stopped_sec:.1f}s)."
            )
        if is_rolling:
            final_base_req = getattr(self, "raw_pruned_request", self.request)
            if getattr(self, "holdout_order_ids", None):
                normalized_rolling: Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]] = {}
                for strat, r_plan in rolling_checked_by_sig.values():
                    rechecked = _rolling_plan(final_base_req, r_plan)
                    if rechecked is not None:
                        normalized_rolling.setdefault(_plan_signature(rechecked), (strat, rechecked))
                entries = sorted(normalized_rolling.values(), key=lambda entry: _rolling_key(entry[1]))
            else:
                entries = sorted(rolling_checked_by_sig.values(), key=lambda entry: _rolling_key(entry[1]))
            if max_candidates == 1 and entries and not self.preserve_demo_balance:
                self._prioritize_today(entries, safety_deadline)
            indexes = (
                keep_balanced_demo_plan(final_base_req, [plan for _, plan in entries], max_candidates)
                if self.preserve_demo_balance
                else range(min(len(entries), max_candidates))
            )
            candidates: List[FleetOptimizationCandidate] = []
            if indexes and not self._is_cancelled():
                stats = last_cross_telemetry if last_cross_telemetry is not None else {"cp_calls": 0}
                self.last_cross_seed_telemetry = stats
                strategy, incumbent = entries[indexes[0]]
                if safety_deadline is None or time.perf_counter() < safety_deadline:
                    entries[indexes[0]] = (strategy, _rematch_drivers(final_base_req, incumbent, stats))
                else:
                    stats["driver_status"] = "deadline"
            for rank, index in enumerate(indexes, start=1):
                strategy, plan = entries[index]
                expanded_plan_req = build_expanded_request_for_plan(final_base_req, plan)
                objective = apply_planning_objective(expanded_plan_req, plan)
                candidates.append(FleetOptimizationCandidate(
                    rank=rank,
                    search_strategy=strategy.label,
                    is_best_found=(rank == 1),
                    solver_objective=objective.selection_score_vnd,
                    result=plan,
                ))
            candidates = annotate_batch_candidates(final_base_req, candidates)
            if candidates:
                win_plan = candidates[0].result
                win_obj = win_plan.planning_objective
                monitor.state.best_score = int(win_obj.selection_score_vnd) if win_obj else int(win_plan.total_cost_vnd)
                monitor.record_operating_cost(
                    len(final_base_req.orders) - len(win_plan.unassigned_orders),
                    int(win_plan.total_cost_vnd), leader=True,
                )
                monitor.state.active_routes = len(win_plan.routes)
                monitor.state.best_cost_with_lateness = plan_cost_with_lateness(win_plan)
            conv_payload = snapshot_progress_from_batch(
                monitor=monitor, candidates=candidates, stop_reason=stop_reason,
            )
            self._emit_progress(conv_payload)
            batch_diags = [conv_note]
            if self.last_cross_seed_telemetry:
                batch_diags.append(_post_search_note(self.last_cross_seed_telemetry))
            if cross_seed_applied:
                batch_diags.append("Tổ hợp chéo đa seed: CP-SAT đã ghép các tuyến 3D hợp lệ từ các nhánh tìm kiếm độc lập để cải thiện nghiệm.")
            if exhaustive_fallback_diagnostic:
                batch_diags.append(exhaustive_fallback_diagnostic)
            if self.pruned_virtual_vehicle_count:
                batch_diags.append(f"Đã loại sớm {self.pruned_virtual_vehicle_count} khung xe-ngày không thể tự phục vụ bất kỳ đơn nào.")
            if self.unchecked_split_order_count:
                batch_diags.extend(self._preprocessing_timeout_notes())
            return FleetOptimizationBatchResponse(
                job_id=self.request.job_id,
                solver_run_count=max(1, total_solver_runs),
                fully_served_candidate_count=sum(plan.status == "SUCCESS" for _, plan in entries),
                stop_reason=stop_reason,
                convergence_progress=conv_payload,
                candidates=candidates,
                diagnostics=batch_diags,
            )

        final_base_req = getattr(self, "raw_pruned_request", self.request)
        candidates, fully_served_count, rank_diags = select_ranked_candidates(
            evaluated_runs,
            all_order_ids,
            max_candidates=max_candidates,
            max_routes_per_day=self.request.policy.max_routes_per_day,
            compare_horizons=compare_horizons,
            expected_items=expected_items,
            vehicle_by_id=self_veh_map,
            min_inter_trip_rest_sec=self_rest_gap,
            max_weekly_driving_sec=self_max_weekly,
            driver_by_id=self_drv_map,
            base_request=final_base_req if (getattr(self, "holdout_order_ids", None) or any("::split:" in (st.allocation_id or "") for _, p, _ in evaluated_runs for r in p.routes for st in r.stops)) else None,
        )
        if candidates and not self._is_cancelled():
            stats = last_cross_telemetry if last_cross_telemetry is not None else {"cp_calls": 0}
            self.last_cross_seed_telemetry = stats
            if safety_deadline is None or time.perf_counter() < safety_deadline:
                chosen = candidates[0]
                matched = _rematch_drivers(final_base_req, chosen.result, stats)
                if matched is not chosen.result:
                    candidates[0] = chosen.model_copy(update={
                        "result": matched, "solver_objective": matched.planning_objective.selection_score_vnd,
                    })
            else:
                stats["driver_status"] = "deadline"
        if (
            getattr(self, "_include_benchmarks", True)
            and candidates
            and not self._is_stop_requested()
            and (safety_deadline is None or safety_deadline - time.perf_counter() >= 1.5)
        ):
            bench_req = build_expanded_request_for_plan(final_base_req, candidates[0].result)
            if last_direct_calculator is None or getattr(self, "holdout_order_ids", None):
                last_direct_calculator, last_direct_metric = self._direct_benchmark_for(bench_req)
            if last_direct_calculator is not None and last_direct_metric is not None:
                for cand in candidates:
                    plan = cand.result
                    plan.benchmarks = last_direct_calculator.build_comparison(
                        plan.routes,
                        plan.total_cost_vnd,
                        plan.total_distance_km,
                        plan.total_duration_minutes,
                        ortools_is_feasible=(plan.status == "SUCCESS"),
                        direct_metric=last_direct_metric,
                    )
        candidates = annotate_batch_candidates(final_base_req, candidates)
        if candidates:
            win_plan = candidates[0].result
            win_obj = win_plan.planning_objective
            monitor.state.best_score = int(win_obj.selection_score_vnd) if win_obj else int(win_plan.total_cost_vnd)
            monitor.record_operating_cost(
                len({o.source_order_id or o.id for o in final_base_req.orders}) - len(win_plan.unassigned_orders),
                int(win_plan.total_cost_vnd), leader=True,
            )
            monitor.state.active_routes = len(win_plan.routes)
            monitor.state.best_cost_with_lateness = plan_cost_with_lateness(win_plan)
        conv_payload = snapshot_progress_from_batch(
            monitor=monitor, candidates=candidates, stop_reason=stop_reason,
        )
        self._emit_progress(conv_payload)
        batch_diags = [conv_note]
        if self.last_cross_seed_telemetry:
            batch_diags.append(_post_search_note(self.last_cross_seed_telemetry))
        if cross_seed_applied:
            batch_diags.append("Tổ hợp chéo đa seed: CP-SAT đã ghép các tuyến 3D hợp lệ từ các nhánh tìm kiếm độc lập để cải thiện nghiệm.")
        if exhaustive_fallback_diagnostic:
            batch_diags.append(exhaustive_fallback_diagnostic)
        if self.pruned_virtual_vehicle_count:
            batch_diags.append(f"Đã loại sớm {self.pruned_virtual_vehicle_count} khung xe-ngày không thể tự phục vụ bất kỳ đơn nào.")
        if self.unchecked_split_order_count:
            batch_diags.extend(self._preprocessing_timeout_notes())
        if search_errors:
            batch_diags.append(f"Có {len(search_errors)} lượt Hybrid gặp lỗi: {'; '.join(search_errors[:2])}")
        batch_diags.extend(rank_diags)
        return FleetOptimizationBatchResponse(
            job_id=self.request.job_id,
            solver_run_count=max(1, total_solver_runs),
            fully_served_candidate_count=fully_served_count,
            rank_by_objective_first=True,
            no_plan_status=None if candidates else "NO_COMPLETE_PLAN",
            stop_reason=stop_reason,
            convergence_progress=conv_payload,
            candidates=candidates,
            diagnostics=batch_diags,
        )

    def _solve_with_cache(self, max_candidates: int = 3) -> FleetOptimizationBatchResponse:
        if (
            getattr(self, "_allow_sharding", True)
            and PackingAwareHybridALNSOptimizer is _REAL_HYBRID_OPTIMIZER
            and should_shard_fleet_request(self.request)
        ):
            sharded_batch = solve_sharded_fleet(self, max_candidates=max_candidates)
            if sharded_batch is not None:
                return sharded_batch
        is_class_mocked = PackingAwareHybridALNSOptimizer is not _REAL_HYBRID_OPTIMIZER
        is_solve_mocked = PackingAwareHybridALNSOptimizer.solve is not _REAL_HYBRID_SOLVE
        pool_mocked = getattr(concurrent.futures.ProcessPoolExecutor, "__name__", "") != "ProcessPoolExecutor"
        worker_mocked = _run_hybrid_seed_worker is not _REAL_HYBRID_WORKER
        explicit_ceiling_request = (
            self.request.search_time_seconds is not None
            and self.request.convergence_patience is None
            and self.request.convergence_min_cycles is None
            and self.request.convergence_max_restarts is None
            and not self.request.early_stop_patience
        )
        if (
            getattr(self.request, "stop_mode", "CONVERGENCE") == "CONVERGENCE"
            and not explicit_ceiling_request
            and not is_class_mocked
            and not is_solve_mocked
            and not pool_mocked
            and not worker_mocked
        ):
            return self._solve_convergence_loop(max_candidates=max_candidates)
        is_mocked = is_class_mocked

        job_started_at = getattr(self, "_created_at", time.perf_counter())
        search_budget_seconds = float(self.policy.time_budget_seconds)
        adaptive_search = self.request.early_stop_patience > 0
        explicit_safety_cap = effective_safety_limit_seconds(self.request)
        fallback_ceiling = float(explicit_safety_cap or self.request.max_time_seconds or 3600)
        job_budget = fallback_ceiling if adaptive_search else search_budget_seconds
        job_deadline = job_started_at + job_budget
        self._solve_ceiling_deadline = (
            job_started_at + float(explicit_safety_cap)
            if explicit_safety_cap is not None
            else None
        )
        exhaustive_fallback_diagnostic: Optional[str] = None
        self_veh_map = {v.id: v for v in self.request.vehicles}
        self_drv_map = {d.id: d for d in self.request.drivers}
        self_rest_gap, self_max_weekly = resolve_rest_policy_limits(
            getattr(self.request.policy, "driving_rest_policy", None)
        )
        if self.use_exhaustive_search:
            exhaustive_started_at = time.monotonic()
            exhaustive = FleetRoutingSolver(
                self.request,
                time_budget_seconds=self.policy.time_budget_seconds,
                should_split_orders=False,
            ).solve_exhaustive_tiny_candidates(max_candidates=max_candidates)
            expected_items = {o.id: {i.id for i in o.items} for o in self.request.orders}
            exhaustive.plans[:] = [
                plan for plan in exhaustive.plans
                if is_fully_served(
                    plan,
                    set(expected_items),
                    max_routes_per_day=self.request.policy.max_routes_per_day,
                    expected_items=expected_items,
                    vehicle_by_id=self_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=self_drv_map,
                )
            ]
            if exhaustive.plans:
                for plan in exhaustive.plans:
                    apply_planning_objective(self.objective_request, plan)
                ranked_plans = sorted(
                    exhaustive.plans,
                    key=plan_objective_first_key,
                )
                if not getattr(self, "holdout_order_ids", None):
                    candidates = [
                        FleetOptimizationCandidate(
                            rank=index + 1,
                            search_strategy="Vét cạn tuyến nhỏ",
                            solver_objective=plan.planning_objective.selection_score_vnd,
                            is_best_found=(index == 0),
                            result=plan,
                        )
                        for index, plan in enumerate(ranked_plans)
                    ]
                    diagnostics = [
                        (
                            "Vét cạn đã thay thế multi-start OR-Tools cho bài toán "
                            f"{len(self.request.orders)} đơn, "
                            f"ngân sách chung {self.policy.time_budget_seconds} giây."
                        ),
                        (
                            f"Đã loại sớm {self.pruned_virtual_vehicle_count} khung xe-ngày "
                            "không thể tự phục vụ bất kỳ đơn nào."
                        ),
                    ]
                    diagnostics.extend(exhaustive.plans[0].diagnostics)
                    candidates = annotate_batch_candidates(self.objective_request, candidates)
                    return FleetOptimizationBatchResponse(
                        job_id=self.request.job_id,
                        solver_run_count=1,
                        fully_served_candidate_count=len(candidates),
                        stop_reason="PROVEN_OPTIMAL",
                        candidates=candidates,
                        diagnostics=diagnostics,
                    )
                ex_req = getattr(self, "raw_pruned_request", self.request)
                ex_evaluated: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]] = []
                compare_ex_horizons = len({v.service_day_index for v in ex_req.vehicles}) > 1
                self._apply_phase2_residual_and_fallback(
                    base_plans=ranked_plans,
                    evaluated_runs=ex_evaluated,
                    is_rolling=False,
                    deadline=self._solve_ceiling_deadline or job_deadline,
                    allow_presplit_fallback=not is_mocked,
                )
                ex_cands, ex_cnt, ex_diags = select_ranked_candidates(
                    ex_evaluated,
                    {o.id for o in ex_req.orders},
                    max_candidates=max_candidates,
                    max_routes_per_day=ex_req.policy.max_routes_per_day,
                    compare_horizons=compare_ex_horizons,
                    vehicle_by_id={v.id: v for v in ex_req.vehicles},
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id={d.id: d for d in ex_req.drivers},
                    base_request=ex_req,
                )
                if ex_cands:
                    ex_cands = annotate_batch_candidates(ex_req, ex_cands)
                    return FleetOptimizationBatchResponse(
                        job_id=self.request.job_id,
                        solver_run_count=max(1, len(ex_evaluated)),
                        fully_served_candidate_count=ex_cnt,
                        rank_by_objective_first=True,
                        stop_reason="CONVERGED",
                        candidates=ex_cands,
                        diagnostics=[
                            f"Vét cạn pha 1 + Tách động pha 2 cho {len(ex_req.orders)} đơn.",
                            *ex_diags,
                        ],
                    )
            search_budget_seconds = max(
                0.1,
                self.policy.time_budget_seconds
                - (time.monotonic() - exhaustive_started_at),
            )
            exhaustive_fallback_diagnostic = (
                "Vét cạn chưa tìm được phương án giao đủ đơn; "
                "chuyển sang Hybrid-first trong phần ngân sách còn lại."
            )

        request_dict = self.request.model_dump()
        all_order_ids = {order.id for order in self.request.orders}
        evaluated_runs: List[Tuple[SearchStrategy, FleetOptimizationResponse, int]] = []
        pooled_alt_route_dicts: List[dict] = []
        search_errors: List[str] = []
        calculator = None
        direct_metric = None
        short_plan = None
        target_days = 0
        if self._is_cancelled():
            return self._cancelled_response()
        cpu_count = os.cpu_count() or 1
        if self.request.hybrid_seed_count:
            hybrid_seeds = tuple(range(self.request.hybrid_seed_count))
        elif not is_mocked and cpu_count >= 4 and search_budget_seconds >= 40.0 and len(self.request.orders) > 8:
            hybrid_seeds = (0, 1, 2)
        elif (
            cpu_count > 2
            and len(self.request.orders) < 80
            and sum(len(o.items) for o in self.request.orders) < 500
            and search_budget_seconds >= 48.0
            and len(self.request.orders) > 8
        ):
            hybrid_seeds = (0, 1)
        else:
            hybrid_seeds = (0,)
        hybrid_run_budget = search_budget_seconds / len(hybrid_seeds)
        seed_budget_detail = f"{hybrid_run_budget:g} giây/seed"

        compare_horizons = len({v.service_day_index for v in self.request.vehicles}) > 1
        timed_out_seed_plan: Optional[FleetOptimizationResponse] = None
        budget_headroom = fallback_ceiling - search_budget_seconds
        has_parallel_headroom = (
            budget_headroom >= 6.0
            or (
                fallback_ceiling >= 28.0
                and (job_deadline - time.perf_counter()) >= 24.0
                and (cpu_count >= 4 or len(hybrid_seeds) == 1)
            )
        )
        run_concurrent_ils = (
            getattr(self, "_allow_process_pool", True)
            and not is_mocked
            and _run_hybrid_seed_worker is _REAL_HYBRID_WORKER
            and PackingAwareILSOptimizer is _REAL_ILS_OPTIMIZER
            and len(self.request.orders) >= 4
            and cpu_count >= 2
            and search_budget_seconds >= 8.0
            and has_parallel_headroom
        )
        pool_mocked = getattr(concurrent.futures.ProcessPoolExecutor, "__name__", "") != "ProcessPoolExecutor"
        max_ceiling_rem = max(0.0, job_started_at + fallback_ceiling - time.perf_counter())
        # Windows ProcessPoolExecutor spawn + OR-Tools import takes ~2.5-4s; stay in-process on tight short runs.
        allow_windows_spawn = os.name != "nt" or pool_mocked or max_ceiling_rem >= 10.5 or run_concurrent_ils
        use_process_pool = (
            getattr(self, "_allow_process_pool", True)
            and (
                adaptive_search
                or len(hybrid_seeds) > 1
                or run_concurrent_ils
            )
            and not is_mocked
            and allow_windows_spawn
        )

        expected_items = {order.id: {item.id for item in order.items} for order in self.request.orders}
        if use_process_pool:
            objective_request_dict = self.objective_request.model_dump()
            remaining_parallel = max(1.0, job_deadline - time.perf_counter())
            max_ceiling = (
                self._solve_ceiling_deadline
                or (
                    job_started_at + float(self.request.max_time_seconds)
                    if self.request.max_time_seconds is not None
                    else job_deadline
                )
            )
            self._solve_ceiling_deadline = max_ceiling
            spawn_audit_grace = (
                20.0 if len(self.request.orders) >= 150
                else (12.0 if len(self.request.orders) >= 50 else 8.0)
            )
            planned_pool_deadline = (
                job_deadline
                if adaptive_search
                else max(job_deadline, min(max_ceiling, job_deadline + spawn_audit_grace))
            )
            planned_pool_remaining = max(1.0, planned_pool_deadline - time.perf_counter())
            # Reserve time inside pool_deadline for ProcessPool spawn, 3D audit grace, and IPC return
            # when headroom is tight (e.g. Attempt 2 with search_time_seconds == max_time_seconds).
            pool_return_reserve = (
                min(22.0, max(12.0, len(self.request.orders) * 0.08), planned_pool_remaining * 0.25)
                if len(self.request.orders) >= 50
                else (
                    min(12.0, max(4.0, len(self.request.orders) * 0.15), planned_pool_remaining * 0.20)
                    if len(self.request.orders) >= 15
                    else 0.0
                )
            )
            spawn_overhead = 2.5 if (os.name == "nt" and not pool_mocked and planned_pool_remaining > 6.5) else 0.0
            effective_run_budget = min(
                remaining_parallel,
                max(1.0, planned_pool_remaining - pool_return_reserve - spawn_overhead),
                remaining_parallel * 0.9 if adaptive_search
                else (
                    search_budget_seconds
                    if len(hybrid_seeds) == 1
                    else max(hybrid_run_budget, search_budget_seconds * 0.92)
                ),
            )
            worker_slots_needed = (
                len(hybrid_seeds)
                + (1 if run_concurrent_ils else 0)
            )
            worker_cap = (
                max(MAX_PARALLEL_HYBRID_SEEDS, min(8, max(4, cpu_count - 1)))
                if cpu_count >= 5
                else (
                    max(MAX_PARALLEL_HYBRID_SEEDS, min(4, cpu_count))
                    if run_concurrent_ils
                    else MAX_PARALLEL_HYBRID_SEEDS
                )
            )
            parallel_workers = min(worker_slots_needed, worker_cap)
            total_waves = (
                math.ceil(worker_slots_needed / max(1, parallel_workers))
                if len(hybrid_seeds) >= 2 and worker_slots_needed > parallel_workers
                else 1
            )
            equal_seed_budget = effective_run_budget / total_waves
            seed_budget_detail = f"{equal_seed_budget:g} giây/seed"
            if run_concurrent_ils:
                seed_budget_detail = f"{equal_seed_budget:g} giây/luồng (+ Packing-aware ILS song song)"
            if total_waves > 1:
                seed_budget_detail = (
                    f"{equal_seed_budget:g} giây/seed (ngang nhau cho cả {len(hybrid_seeds)} seed, "
                    f"tối đa {parallel_workers} tiến trình đồng thời)"
                )
            executor = concurrent.futures.ProcessPoolExecutor(max_workers=parallel_workers)
            best_by_seed = {}
            hybrid_pool_callable = (
                _run_hybrid_pool_worker
                if _run_hybrid_seed_worker is _REAL_HYBRID_WORKER
                else _run_hybrid_seed_worker
            )
            ils_pool_callable = (
                _run_ils_pool_worker
                if _run_ils_seed_worker is _REAL_ILS_WORKER
                else _run_ils_seed_worker
            )
            if adaptive_search:
                pool_deadline = job_deadline
            else:
                spawn_audit_grace = (
                20.0 if len(self.request.orders) >= 150
                else (12.0 if len(self.request.orders) >= 50 else 8.0)
            )
                max_ceiling = (
                self._solve_ceiling_deadline
                or (
                    job_started_at + float(self.request.max_time_seconds)
                    if self.request.max_time_seconds is not None
                    else job_deadline
                )
            )
                pool_deadline = max(job_deadline, min(max_ceiling, job_deadline + spawn_audit_grace))
            pool_wall_deadline = (
                time.time() + max(0.5, pool_deadline - time.perf_counter() - 0.45)
            )
            try:
                futures = {}
                for seed in hybrid_seeds:
                    initial = short_plan.model_dump() if seed == 0 and short_plan is not None else None
                    budget = equal_seed_budget
                    min_bootstrap = 12.0 if len(self.request.orders) >= 50 and budget >= 20.0 else 0.0
                    bootstrap_budget = min(
                        budget,
                        max(min_bootstrap, min(search_budget_seconds, equal_seed_budget) * 0.85),
                    )
                    use_checkpoint_split = adaptive_search or (
                        len(self.request.orders) >= 120
                        and budget >= 60.0
                        and not self.request.early_stop_patience
                    )
                    refine_budget = budget - bootstrap_budget if use_checkpoint_split else 0
                    extra_pool_args = (
                        (pool_wall_deadline,)
                        if hybrid_pool_callable is _run_hybrid_pool_worker
                        else ()
                    )
                    # Return an audited checkpoint before a longer refinement can
                    # exhaust its time. The parent keeps it across worker timeouts.
                    if refine_budget >= 2:
                        future = executor.submit(
                            hybrid_pool_callable,
                            {**request_dict, "early_stop_patience": 0},
                            objective_request_dict, seed, bootstrap_budget, initial,
                            *extra_pool_args,
                        )
                    else:
                        refine_budget = 0
                        future = executor.submit(
                            hybrid_pool_callable, request_dict, objective_request_dict, seed, budget, initial,
                            *extra_pool_args,
                        )
                    futures[future] = ("hybrid", seed, refine_budget)

                if run_concurrent_ils:
                    spawn_audit_grace = (
                20.0 if len(self.request.orders) >= 150
                else (12.0 if len(self.request.orders) >= 50 else 8.0)
            )
                    max_ceiling = (
                self._solve_ceiling_deadline
                or (
                    job_started_at + float(self.request.max_time_seconds)
                    if self.request.max_time_seconds is not None
                    else job_deadline
                )
            )
                    ils_budget = min(
                        max(2.0, max_ceiling - time.perf_counter() - 1.0),
                        max(1.0, planned_pool_remaining - pool_return_reserve)
                        if pool_return_reserve > 0.0
                        else search_budget_seconds + min(4.0, spawn_audit_grace * 0.4),
                    )
                    if total_waves > 1:
                        ils_budget = min(ils_budget, equal_seed_budget)
                    extra_ils_args = (
                        (pool_wall_deadline,)
                        if ils_pool_callable is _run_ils_pool_worker
                        else ()
                    )
                    ils_future = executor.submit(
                        ils_pool_callable, request_dict, objective_request_dict, 0, ils_budget,
                        *extra_ils_args,
                    )
                    futures[ils_future] = ("ils", 0, 0)

                cancelled_run = False
                while futures:
                    if self._is_cancelled():
                        cancelled_run = True
                        break
                    rem_wait = max(0.0, pool_deadline - time.perf_counter())
                    if rem_wait <= 0.0:
                        break
                    done, _ = concurrent.futures.wait(
                        futures, timeout=min(0.5, rem_wait),
                        return_when=concurrent.futures.FIRST_COMPLETED,
                    )
                    if not done:
                        if self._is_cancelled():
                            cancelled_run = True
                            break
                        if time.perf_counter() >= pool_deadline:
                            break
                        continue
                    for future in sorted(
                        done,
                        key=lambda item: (0 if futures[item][0] == "hybrid" else 1, futures[item][1]),
                    ):
                        family, seed, refine_budget = futures.pop(future)
                        warm_plan = None
                        if family == "hybrid":
                            label_prefix = f"Packing-aware Hybrid ALNS (seed {seed})"
                            key_prefix = f"packing-aware-hybrid-alns-seed-{seed}"
                        elif family == "direct_span":
                            label_prefix = "Packing-aware Hybrid ALNS (Direct warm-start)"
                            key_prefix = "hybrid-direct-span"
                        else:
                            label_prefix = f"Packing-aware ILS (seed {seed})"
                            key_prefix = f"packing-aware-ils-seed-{seed}"
                        try:
                            raw_result = future.result()
                            if len(raw_result) == 5:
                                _, plan_dict, obj_dict, alt_route_dicts, error = raw_result
                            else:
                                _, plan_dict, obj_dict, error = raw_result
                                alt_route_dicts = ()
                            if error or plan_dict is None or obj_dict is None:
                                raise RuntimeError(error or "Không có phương án đã kiểm chứng")
                            solver_plan = FleetOptimizationResponse.model_validate(plan_dict)
                            planning_obj = PlanningObjectiveBreakdown.model_validate(obj_dict)
                            solver_plan.planning_objective = planning_obj
                            if alt_route_dicts and self.request.rolling_next_dispatch_sec is None:
                                pooled_alt_route_dicts.extend(alt_route_dicts)
                            strategy = SearchStrategy(
                                key_prefix,
                                label_prefix,
                                DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                                DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                            )
                            candidate = (strategy, solver_plan, planning_obj.selection_score_vnd)
                            if self.request.rolling_next_dispatch_sec is not None:
                                rolling_alts = []
                                for alt in alt_route_dicts:
                                    if isinstance(alt, dict) and alt.get("_pool_stub"):
                                        pooled_alt_route_dicts.append(alt)
                                    else:
                                        rolling_alts.append(FleetOptimizationResponse.model_validate(alt))
                                setattr(solver_plan, "_audited_alternatives", rolling_alts)
                                evaluated_runs.append(candidate)
                            complete = is_fully_served(
                                solver_plan,
                                all_order_ids,
                                self.request.policy.max_routes_per_day,
                                expected_items,
                                vehicle_by_id=self_veh_map,
                                min_inter_trip_rest_sec=self_rest_gap,
                                max_weekly_driving_sec=self_max_weekly,
                                driver_by_id=self_drv_map,
                            )
                            rank = (
                                not complete,
                                len(solver_plan.unassigned_orders),
                                *_candidate_selection_key(candidate, compare_horizons),
                            )
                            bucket = (family, seed, _plan_days(solver_plan))
                            previous = best_by_seed.get(bucket)
                            if previous is None or rank <= previous[0]:
                                best_by_seed[bucket] = (rank, candidate)
                            else:
                                previous[1][1].diagnostics.extend(
                                    note for note in solver_plan.diagnostics if note.startswith(f"Seed {seed} dừng sớm")
                                )
                            if complete and family == "hybrid":
                                warm_plan = plan_dict
                        except Exception as error:
                            if family == "hybrid" or not any(k[0] == "hybrid" for k in best_by_seed):
                                search_errors.append(f"{label_prefix}: {error}")

                        if family == "hybrid":
                            remaining_refine_budget = min(refine_budget, job_deadline - time.perf_counter())
                            if remaining_refine_budget >= 2:
                                extra_refine_args = (
                                    (pool_wall_deadline,)
                                    if hybrid_pool_callable is _run_hybrid_pool_worker
                                    else ()
                                )
                                refinement = executor.submit(
                                    hybrid_pool_callable, request_dict, objective_request_dict,
                                    seed, remaining_refine_budget, warm_plan,
                                    *extra_refine_args,
                                )
                                futures[refinement] = ("hybrid", seed, 0)

                for future, (family, seed, _) in futures.items():
                    future.cancel()
                    if family == "hybrid":
                        search_errors.append(f"Packing-aware Hybrid ALNS (seed {seed}): vượt quá giới hạn thời gian.")
                if self.request.rolling_next_dispatch_sec is None:
                    evaluated_runs.extend(best_by_seed[key][1] for key in sorted(best_by_seed))
            finally:
                processes = getattr(executor, "_processes", None)
                if processes:
                    for proc in list(processes.values()):
                        if proc.is_alive():
                            proc.terminate()
                executor.shutdown(wait=False, cancel_futures=True)
        else:
            seq_safety_reserve = (
                min(20.0, max(6.0, len(self.request.orders) * 0.08), max(0.0, (self._solve_ceiling_deadline - time.perf_counter()) * 0.20))
                if (
                    not is_mocked
                    and self._solve_ceiling_deadline is not None
                    and len(self.request.orders) >= 15
                    and self.request.max_time_seconds is not None
                    and fallback_ceiling >= 20.0
                )
                else 0.0
            )
            seq_deadline = max(time.perf_counter() + 1.0, job_deadline - seq_safety_reserve) if seq_safety_reserve > 0.0 else job_deadline
            for seed_index, seed in enumerate(hybrid_seeds):
                if self._is_cancelled():
                    break
                remaining_for_seed = seq_deadline - time.perf_counter()
                if remaining_for_seed <= 0.5 and not is_mocked:
                    search_errors.append(
                        f"Hết ngân sách trước khi chạy Packing-aware Hybrid ALNS (seed {seed})."
                    )
                    break
                remaining_seed_count = max(1, len(hybrid_seeds) - seed_index)
                seed_budget = (
                    hybrid_run_budget
                    if is_mocked
                    else min(hybrid_run_budget, max(0.5, remaining_for_seed / remaining_seed_count))
                )
                seed_deadline = time.perf_counter() + seed_budget
                try:
                    ortools_seed_pool = (
                        _extract_safe_ortools_seed_pool(
                            self.request,
                            seed=seed,
                            available_budget=seed_budget,
                            min_budget=3.0,
                        )
                        if not is_mocked
                        else None
                    )
                    effective_budget = (
                        seed_budget
                        if is_mocked
                        else max(0.5, min(seed_budget, seed_deadline - time.perf_counter()))
                    )
                    hybrid = PackingAwareHybridALNSOptimizer(
                        self.request,
                        time_budget_seconds=effective_budget,
                        random_seed=seed,
                        initial_plan=short_plan if seed == 0 else None,
                        ortools_seed_pool=ortools_seed_pool,
                        should_split_orders=False,
                        include_benchmarks=False,
                    )
                    if is_mocked:
                        hybrid_plan = hybrid.solve()
                    else:
                        effective_hard_deadline = min(seq_deadline, seed_deadline)
                        hybrid_plan = hybrid.solve(hard_deadline=effective_hard_deadline)
                    if not hybrid_plan.routes:
                        if getattr(hybrid_plan, "status", None) == "TIMEOUT" and timed_out_seed_plan is None:
                            timed_out_seed_plan = hybrid_plan
                        search_errors.append(
                            f"Packing-aware Hybrid ALNS (seed {seed}) không trả về tuyến."
                        )
                        continue
                    chosen_hybrid, planning_objective, extra_complete_plans = _collect_worker_audited_plans(
                        hybrid_plan,
                        self.objective_request,
                        expected_items,
                        self.request.policy.max_routes_per_day,
                        compare_horizons,
                    )
                    if extra_complete_plans:
                        setattr(chosen_hybrid, "_audited_alternatives", extra_complete_plans)
                    seq_pool_stubs = getattr(hybrid_plan, "_alns_pool_route_dicts", None)
                    if seq_pool_stubs:
                        setattr(chosen_hybrid, "_alns_pool_route_dicts", seq_pool_stubs)
                    hybrid_strategy = SearchStrategy(
                        f"packing-aware-hybrid-alns-seed-{seed}",
                        f"Packing-aware Hybrid ALNS (seed {seed})",
                        DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                        DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                    )
                    evaluated_runs.append(
                        (
                            hybrid_strategy,
                            chosen_hybrid,
                            planning_objective.selection_score_vnd,
                        )
                    )
                except Exception as exc:
                    search_errors.append(
                        f"Packing-aware Hybrid ALNS (seed {seed}): {exc}"
                    )

        hybrid_success_count = len({
            strategy.key
            for strategy, _, _ in evaluated_runs
            if strategy.key.startswith("packing-aware-hybrid-alns-seed-")
        })
        ils_success_count = len({
            strategy.key
            for strategy, _, _ in evaluated_runs
            if strategy.key.startswith("packing-aware-ils-seed-")
        })
        if self._is_cancelled():
            return self._cancelled_response(len(evaluated_runs))
        if self.request.rolling_next_dispatch_sec is not None:
            checked_plans = sorted(
                (
                    (strategy, valid)
                    for strategy, primary, _ in evaluated_runs
                    for plan in (primary, *getattr(primary, "_audited_alternatives", ()))
                    if (valid := _rolling_plan(self.request, plan)) is not None
                ),
                key=lambda entry: _rolling_key(entry[1]),
            )
            if not checked_plans and not self._is_cancelled():
                rolling_p2_map: Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]] = {}
                p1_bases = self._collect_phase1_base_plans(evaluated_runs, is_rolling=False)
                self._apply_phase2_residual_and_fallback(
                    base_plans=p1_bases,
                    evaluated_runs=evaluated_runs,
                    rolling_checked_by_sig=rolling_p2_map,
                    is_rolling=True,
                    deadline=self._solve_ceiling_deadline or job_deadline,
                    allow_presplit_fallback=not is_mocked,
                )
                if rolling_p2_map:
                    checked_plans = sorted(rolling_p2_map.values(), key=lambda entry: _rolling_key(entry[1]))
            if not checked_plans:
                return FleetOptimizationBatchResponse(
                    job_id=self.request.job_id, solver_run_count=max(1, len(hybrid_seeds)),
                    fully_served_candidate_count=0, candidates=[],
                    no_plan_status="TIMEOUT" if time.perf_counter() >= job_deadline else "NO_COMPLETE_PLAN",
                    diagnostics=search_errors[:3],
                )
            rolling_diagnostics: List[str] = []
            cross_seed_telemetry: Optional[Dict[str, Any]] = None
            if not is_mocked and not self._is_cancelled() and len(self.request.orders) >= 8:
                departure_day = min((vehicle.service_day_index for vehicle in self.request.vehicles), default=0)
                complete_by_sig: Dict[Tuple, FleetOptimizationResponse] = {}
                extra_routes: List[OptimizedRoute] = []
                seen_extra_keys: Set[Tuple] = set()
                for _, valid_plan in checked_plans:
                    if valid_plan.status == "SUCCESS":
                        complete_by_sig.setdefault(_plan_signature(valid_plan), valid_plan)
                    for route in valid_plan.routes:
                        r_key = _alt_route_dedup_key(route)
                        if r_key not in seen_extra_keys:
                            seen_extra_keys.add(r_key)
                            extra_routes.append(route)
                alns_pool_stubs: List[OptimizedRoute] = []
                seen_stub_keys: Set[Tuple] = set(seen_extra_keys)
                for _s, primary_plan, _sc in evaluated_runs:
                    for route_dict in getattr(primary_plan, "_alns_pool_route_dicts", ()):
                        clean_dict = {k: v for k, v in route_dict.items() if k != "_pool_stub"}
                        stub_route = OptimizedRoute.model_validate(clean_dict)
                        if stub_route.service_day_index != departure_day:
                            continue
                        r_key = _alt_route_dedup_key(stub_route)
                        if r_key not in seen_stub_keys:
                            seen_stub_keys.add(r_key)
                            alns_pool_stubs.append(stub_route)
                for route_dict in pooled_alt_route_dicts:
                    if not isinstance(route_dict, dict) or not route_dict.get("_pool_stub"):
                        continue
                    clean_dict = {k: v for k, v in route_dict.items() if k != "_pool_stub"}
                    stub_route = OptimizedRoute.model_validate(clean_dict)
                    if stub_route.service_day_index != departure_day:
                        continue
                    r_key = _alt_route_dedup_key(stub_route)
                    if r_key not in seen_stub_keys:
                        seen_stub_keys.add(r_key)
                        alns_pool_stubs.append(stub_route)

                complete_plans = list(complete_by_sig.values())
                ceiling_dl = (
                    self._solve_ceiling_deadline
                    or (job_started_at + float(self.request.max_time_seconds) if self.request.max_time_seconds is not None else job_deadline)
                )
                if complete_plans and (len(complete_plans) >= 2 or extra_routes or alns_pool_stubs) and (ceiling_dl - time.perf_counter()) >= 3.0:
                    pre_strategy, pre_plan = checked_plans[0]
                    pre_key = _rolling_key(pre_plan)
                    pre_score = int(pre_plan.planning_objective.selection_score_vnd) if pre_plan.planning_objective else int(pre_plan.total_cost_vnd)
                    cross_started = time.perf_counter()
                    cross_seed_applied = False
                    best_rolling_plan = pre_plan
                    best_rolling_key = pre_key
                    cross_seed_telemetry = {
                        "pre_merge_strategy": pre_strategy.label,
                        "pre_merge_score": pre_score,
                        "pre_merge_operating_cost": int(pre_plan.total_cost_vnd),
                        "pre_merge_routes": len(pre_plan.routes),
                        "complete_seed_count": len(complete_plans),
                        "extra_route_count": len(extra_routes),
                        "pool_stub_count": len(alns_pool_stubs),
                        "pass2a_score": None,
                        "pass2b_score": None,
                        "winning_pass": None,
                        "post_merge_score": None,
                        "post_merge_operating_cost": None,
                        "post_merge_routes": None,
                        "delta_score": None,
                        "accepted": False,
                        "elapsed_sec": 0.0,
                    }

                    pass2a_rem = min(2.5, max(0.5, ceiling_dl - time.perf_counter() - 2.0))
                    pass2a_result = (
                        solve_cross_seed_set_partitioning(
                            self.objective_request,
                            complete_plans,
                            expected_items,
                            compare_horizons=False,
                            extra_routes=extra_routes,
                            time_limit_sec=pass2a_rem,
                            should_stop=self._is_cancelled,
                        )
                        if (len(complete_plans) >= 2 or extra_routes) and pass2a_rem >= 0.8 and not self._is_cancelled()
                        else None
                    )
                    pass2b_result = None
                    pass2b_rem = min(4.0, max(0.0, ceiling_dl - time.perf_counter() - 2.0))
                    if alns_pool_stubs and pass2b_rem >= 1.5 and not self._is_cancelled():
                        from .alns_engine import ALNSFleetOptimizer

                        slot_idx_map = {v.id: i for i, v in enumerate(self.objective_request.vehicles)}
                        auditor_holder: Dict[str, Any] = {"opt": None}

                        def _rolling_route_auditor(cand_route: OptimizedRoute) -> Optional[OptimizedRoute]:
                            slot_id = cand_route.route_id or cand_route.vehicle_id
                            v_idx = slot_idx_map.get(slot_id)
                            if v_idx is None:
                                return None
                            if auditor_holder["opt"] is None:
                                auditor_holder["opt"] = ALNSFleetOptimizer(self.objective_request)
                            return auditor_holder["opt"].audit_pool_route_stub(
                                v_idx,
                                list(cand_route.stops),
                                max_time_seconds=0.8,
                            )

                        with scoped_spatial_cache():
                            pass2b_result = solve_cross_seed_set_partitioning(
                                self.objective_request,
                                complete_plans,
                                expected_items,
                                compare_horizons=False,
                                extra_routes=extra_routes,
                                alns_pool_stubs=alns_pool_stubs,
                                route_auditor=_rolling_route_auditor,
                                time_limit_sec=pass2b_rem,
                                max_audit_retries=2,
                                should_stop=self._is_cancelled,
                            )

                    for pass_name, strat_key, strat_label, res in (
                        (
                            "pass2a_audited",
                            "packing-aware-cross-seed-cpsat",
                            "Packing-aware Cross-Seed CP-SAT",
                            pass2a_result,
                        ),
                        (
                            "pass2b_alns_pool",
                            "packing-aware-cross-seed-alns-pool-cpsat",
                            "Packing-aware Cross-Seed ALNS-Pool CP-SAT",
                            pass2b_result,
                        ),
                    ):
                        if res is None:
                            continue
                        c_plan, _ = res
                        valid_merge = _rolling_plan(self.request, c_plan)
                        if valid_merge is None:
                            continue
                        c_score = int(valid_merge.planning_objective.selection_score_vnd) if valid_merge.planning_objective else int(valid_merge.total_cost_vnd)
                        if pass_name == "pass2a_audited":
                            cross_seed_telemetry["pass2a_score"] = c_score
                        else:
                            cross_seed_telemetry["pass2b_score"] = c_score
                        merge_strategy = SearchStrategy(
                            strat_key,
                            strat_label,
                            DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                            DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                        )
                        checked_plans.append((merge_strategy, valid_merge))
                        merge_key = _rolling_key(valid_merge)
                        if merge_key < best_rolling_key:
                            best_rolling_key = merge_key
                            best_rolling_plan = valid_merge
                            cross_seed_applied = True
                            cross_seed_telemetry["accepted"] = True
                            cross_seed_telemetry["winning_pass"] = pass_name
                            cross_seed_telemetry["post_merge_score"] = c_score
                            cross_seed_telemetry["post_merge_operating_cost"] = int(valid_merge.total_cost_vnd)
                            cross_seed_telemetry["post_merge_routes"] = len(valid_merge.routes)
                            cross_seed_telemetry["delta_score"] = c_score - pre_score

                    rem_ceiling = ceiling_dl - time.perf_counter()
                    polish_budget = min(15.0, max(0.0, rem_ceiling - 1.5))
                    min_polish_budget = 6.0 if len(self.objective_request.orders) >= 150 else 2.5
                    if (
                        len(self.objective_request.orders) >= 40
                        and best_rolling_plan.status == "SUCCESS"
                        and polish_budget >= min_polish_budget
                        and not self._is_cancelled()
                    ):
                        try:
                            polish_opt = PackingAwareHybridALNSOptimizer(
                                self.request,
                                max_iterations=0,
                                time_budget_seconds=polish_budget,
                                random_seed=91,
                                initial_plan=best_rolling_plan,
                                initial_plan_is_verified=True,
                                include_benchmarks=False,
                                should_split_orders=False,
                                diversification_mode="fleet_parallel",
                            )
                            polish_hard_dl = min(ceiling_dl - 0.3, time.perf_counter() + polish_budget + 0.8)
                            polish_raw = polish_opt.solve(hard_deadline=polish_hard_dl)
                            if polish_raw.routes and not self._is_cancelled():
                                valid_polish = _rolling_plan(self.request, polish_raw)
                                if valid_polish is not None:
                                    polish_strategy = SearchStrategy(
                                        "packing-aware-cross-seed-cpsat-polish",
                                        "Packing-aware Cross-Seed CP-SAT + Polish",
                                        DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                                        DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                                    )
                                    checked_plans.append((polish_strategy, valid_polish))
                                    polish_key = _rolling_key(valid_polish)
                                    if polish_key < best_rolling_key:
                                        best_rolling_key = polish_key
                                        best_rolling_plan = valid_polish
                                        cross_seed_applied = True
                                        p_score = int(valid_polish.planning_objective.selection_score_vnd) if valid_polish.planning_objective else int(valid_polish.total_cost_vnd)
                                        cross_seed_telemetry["accepted"] = True
                                        cross_seed_telemetry["winning_pass"] = "post_merge_polish"
                                        cross_seed_telemetry["post_merge_score"] = p_score
                                        cross_seed_telemetry["post_merge_operating_cost"] = int(valid_polish.total_cost_vnd)
                                        cross_seed_telemetry["post_merge_routes"] = len(valid_polish.routes)
                                        cross_seed_telemetry["delta_score"] = p_score - pre_score
                        except Exception as exc:
                            cross_seed_telemetry["post_merge_polish_error"] = str(exc)

                    cross_seed_telemetry["elapsed_sec"] = round(time.perf_counter() - cross_started, 4)
                    if cross_seed_applied:
                        rolling_diagnostics.append(
                            "Tổ hợp chéo đa seed: CP-SAT đã ghép các tuyến 3D hợp lệ từ nhiều seed để cải thiện nghiệm."
                        )
                    checked_plans.sort(key=lambda entry: _rolling_key(entry[1]))
            self.last_cross_seed_telemetry = cross_seed_telemetry
            ceiling = (
                self._solve_ceiling_deadline
                or (job_started_at + float(self.request.max_time_seconds) if self.request.max_time_seconds is not None else job_deadline)
            )
            if checked_plans and self.preserve_demo_balance and not is_mocked and not self._is_cancelled():
                deadline = min(ceiling - 8.0, time.perf_counter() + 25.0)
                if deadline - time.perf_counter() >= 2.0:
                    strategy, reference = min(
                        checked_plans,
                        key=lambda entry: (
                            -len({stop.order_id for route in entry[1].routes for stop in route.stops if stop.order_id}),
                            entry[1].total_cost_vnd,
                        ),
                    )
                    with scoped_spatial_cache():
                        optimizer = PackingAwareHybridALNSOptimizer(
                            self.request, max_iterations=0, include_benchmarks=False, should_split_orders=False,
                        )
                        balanced = optimizer.try_rebalance_verified_plan(reference, deadline)
                    if balanced is not None and (checked := _rolling_plan(self.request, balanced)) is not None:
                        checked_plans.append((strategy, checked))
                        checked_plans.sort(key=lambda entry: _rolling_key(entry[1]))
            final_roll_req = getattr(self, "raw_pruned_request", self.request)
            rolling_checked_map: Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]] = {
                _plan_signature(plan): (strategy, plan)
                for strategy, plan in checked_plans
            }
            if not self._is_cancelled():
                p2_roll_dl = ceiling - 0.5 if ceiling is not None else (time.perf_counter() + 18.0)
                if self._apply_phase2_residual_and_fallback(
                    base_plans=[p for _, p in checked_plans],
                    evaluated_runs=evaluated_runs,
                    rolling_checked_by_sig=rolling_checked_map,
                    is_rolling=True,
                    deadline=p2_roll_dl,
                    allow_presplit_fallback=not is_mocked,
                ):
                    checked_plans = sorted(rolling_checked_map.values(), key=lambda entry: _rolling_key(entry[1]))
            if getattr(self, "holdout_order_ids", None):
                rechecked_distinct: Dict[Tuple, Tuple[SearchStrategy, FleetOptimizationResponse]] = {}
                for strategy, plan in checked_plans:
                    rechecked = _rolling_plan(final_roll_req, plan)
                    if rechecked is not None:
                        rechecked_distinct.setdefault(_plan_signature(rechecked), (strategy, rechecked))
                entries = sorted(rechecked_distinct.values(), key=lambda entry: _rolling_key(entry[1]))
            else:
                distinct = {}
                for strategy, plan in checked_plans:
                    distinct.setdefault(_plan_signature(plan), (strategy, plan))
                entries = list(distinct.values())
            if max_candidates == 1 and entries and not self.preserve_demo_balance:
                self._prioritize_today(entries, ceiling)
            indexes = (
                keep_balanced_demo_plan(final_roll_req, [plan for _, plan in entries], max_candidates)
                if self.preserve_demo_balance else range(min(len(entries), max_candidates))
            )
            candidates = []
            for rank, index in enumerate(indexes, start=1):
                strategy, plan = entries[index]
                expanded_plan_req = build_expanded_request_for_plan(final_roll_req, plan)
                objective = apply_planning_objective(expanded_plan_req, plan)
                candidates.append(FleetOptimizationCandidate(
                    rank=rank, search_strategy=strategy.label, is_best_found=rank == 1,
                    solver_objective=objective.selection_score_vnd, result=plan,
                ))
            candidates = annotate_batch_candidates(final_roll_req, candidates)
            return FleetOptimizationBatchResponse(
                job_id=self.request.job_id, solver_run_count=max(1, len(evaluated_runs)),
                fully_served_candidate_count=sum(plan.status == "SUCCESS" for _, plan in entries),
                candidates=candidates,
                diagnostics=rolling_diagnostics,
            )

        def _has_complete_candidate() -> bool:
            return any(
                is_fully_served(
                    plan,
                    all_order_ids,
                    self.request.policy.max_routes_per_day,
                    expected_items,
                    vehicle_by_id=self_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=self_drv_map,
                )
                for _, plan, _ in evaluated_runs
            )

        def _has_split_complete_candidate() -> bool:
            base_req = getattr(self, "raw_pruned_request", self.request)
            return any(
                _is_plan_complete_for_request(
                    base_req,
                    plan,
                    max_routes_per_day=self.request.policy.max_routes_per_day,
                    vehicle_by_id=self_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=self_drv_map,
                )
                for _, plan, _ in evaluated_runs
            )

        if not _has_complete_candidate() and not self._is_cancelled():
            p1_bases = self._collect_phase1_base_plans(evaluated_runs, is_rolling=False)
            p2_dl = self._solve_ceiling_deadline or job_deadline
            self._apply_phase2_residual_and_fallback(
                base_plans=p1_bases,
                evaluated_runs=evaluated_runs,
                is_rolling=False,
                deadline=p2_dl,
                allow_presplit_fallback=not is_mocked,
            )

        if not _has_complete_candidate() and not _has_split_complete_candidate():
            remaining_search = job_deadline - time.perf_counter()
            if not is_mocked and not self._is_cancelled():
                ceiling_deadline = self._solve_ceiling_deadline or job_deadline
                remaining_ceiling = ceiling_deadline - time.perf_counter()
                if remaining_ceiling >= 1.0:
                    self._direct_use_full_ceiling = True
                    try:
                        calculator, direct_metric = self._direct_benchmark()
                    finally:
                        self._direct_use_full_ceiling = False
                    if direct_metric is not None and direct_metric.is_feasible and direct_metric.routes:
                        safety_deadline = max(time.perf_counter() + 1.0, ceiling_deadline)
                        direct_plan = self._materialize_direct_plan(
                            self.objective_request,
                            direct_metric,
                            safety_deadline,
                            refine=(remaining_ceiling >= 6.0),
                        )
                        if (
                            direct_plan is not None
                            and is_fully_served(
                                direct_plan,
                                all_order_ids,
                                self.request.policy.max_routes_per_day,
                                expected_items,
                                vehicle_by_id=self_veh_map,
                                min_inter_trip_rest_sec=self_rest_gap,
                                max_weekly_driving_sec=self_max_weekly,
                                driver_by_id=self_drv_map,
                            )
                        ):
                            direct_plan.diagnostics = [
                                "Phương án dự phòng ưu tiên khả thi (Direct/Tuần tự): hết ngân sách tối ưu sâu nên xuất lịch khả thi đã kiểm chứng 100% 3D, tải trọng và giờ nghỉ lái; chi phí và số chuyến chưa tối ưu sâu.",
                                *direct_plan.diagnostics,
                            ]
                            direct_obj = apply_planning_objective(self.objective_request, direct_plan)
                            evaluated_runs.append(
                                (
                                    SearchStrategy(
                                        "feasible-safety-net-direct",
                                        "Dự phòng khả thi (ưu tiên đủ đơn)",
                                        DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                                        DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                                    ),
                                    direct_plan,
                                    direct_obj.selection_score_vnd,
                                )
                            )

            if not _has_complete_candidate() and not _has_split_complete_candidate():
                if (
                    timed_out_seed_plan is not None
                    or remaining_search < 1.5
                    or (
                        direct_metric is not None
                        and any(v.startswith("TIMEOUT:") for v in direct_metric.violations)
                    )
                ):
                    return FleetOptimizationBatchResponse(
                        job_id=self.request.job_id,
                        solver_run_count=len(hybrid_seeds),
                        fully_served_candidate_count=0,
                        candidates=[],
                        no_plan_status="TIMEOUT",
                        diagnostics=[
                            f"Hết ngân sách tối ưu ({job_budget:g} giây): chưa kiểm chứng được phương án khả thi.",
                            *(direct_metric.violations[:2] if direct_metric is not None else ()),
                            *search_errors[:2],
                            *self._preprocessing_timeout_notes(),
                        ],
                    )
                if direct_metric is not None:
                    return FleetOptimizationBatchResponse(
                        job_id=self.request.job_id,
                        solver_run_count=len(hybrid_seeds),
                        fully_served_candidate_count=0,
                        candidates=[],
                        no_plan_status="NO_COMPLETE_PLAN",
                        diagnostics=[
                            *direct_metric.violations[:2],
                            *search_errors[:2],
                            *self._preprocessing_timeout_notes(),
                        ],
                    )
                details = "; ".join(search_errors)
                raise RuntimeError(
                    "Hybrid-first không trả được nghiệm: "
                    + details
                )

        cross_seed_applied = False
        cross_seed_telemetry: Optional[Dict[str, Any]] = None
        if not is_mocked and not self._is_cancelled() and len(self.request.orders) >= 8:
            complete_runs = [
                run for run in evaluated_runs
                if is_fully_served(
                    run[1],
                    all_order_ids,
                    max_routes_per_day=self.request.policy.max_routes_per_day,
                    expected_items=expected_items,
                    vehicle_by_id=self_veh_map,
                    min_inter_trip_rest_sec=self_rest_gap,
                    max_weekly_driving_sec=self_max_weekly,
                    driver_by_id=self_drv_map,
                )
            ]
            extra_routes: List[OptimizedRoute] = []
            seen_extra_keys: Set[Tuple] = set()
            for _, run_plan, _ in complete_runs:
                for alt_plan in getattr(run_plan, "_audited_alternatives", ()):
                    for route in getattr(alt_plan, "routes", ()):
                        r_key = _alt_route_dedup_key(route)
                        if r_key not in seen_extra_keys:
                            seen_extra_keys.add(r_key)
                            extra_routes.append(route)
            alns_pool_stubs: List[OptimizedRoute] = []
            seen_stub_keys: Set[Tuple] = set(seen_extra_keys)
            for _s, plan_obj, _sc in complete_runs:
                for route_dict in getattr(plan_obj, "_alns_pool_route_dicts", ()):
                    clean_dict = {k: v for k, v in route_dict.items() if k != "_pool_stub"}
                    stub_route = OptimizedRoute.model_validate(clean_dict)
                    r_key = _alt_route_dedup_key(stub_route)
                    if r_key not in seen_stub_keys:
                        seen_stub_keys.add(r_key)
                        alns_pool_stubs.append(stub_route)
            for route_dict in pooled_alt_route_dicts:
                is_stub_dict = bool(route_dict.get("_pool_stub"))
                clean_dict = {k: v for k, v in route_dict.items() if k != "_pool_stub"} if is_stub_dict else route_dict
                route = OptimizedRoute.model_validate(clean_dict)
                r_key = _alt_route_dedup_key(route)
                if is_stub_dict:
                    if r_key not in seen_stub_keys and r_key not in seen_extra_keys:
                        seen_stub_keys.add(r_key)
                        alns_pool_stubs.append(route)
                else:
                    if r_key not in seen_extra_keys:
                        seen_extra_keys.add(r_key)
                        extra_routes.append(route)

            if complete_runs and (len(complete_runs) >= 2 or extra_routes or alns_pool_stubs):
                best_pre_run = min(
                    complete_runs,
                    key=lambda run: _candidate_selection_key(run, compare_horizons),
                )
                pre_strategy, pre_plan, pre_score = best_pre_run
                best_existing_key = _candidate_selection_key(best_pre_run, compare_horizons)
                cross_started = time.perf_counter()

                pass2a_result = None
                if (len(complete_runs) >= 2 or extra_routes) and not self._is_cancelled():
                    pass2a_result = solve_cross_seed_set_partitioning(
                        self.objective_request,
                        [run[1] for run in complete_runs],
                        expected_items,
                        compare_horizons=compare_horizons,
                        extra_routes=extra_routes,
                        time_limit_sec=2.5 if (compare_horizons and len(self.objective_request.orders) >= 80) else 1.5,
                        should_stop=self._is_cancelled,
                    )

                pass2b_result = None
                if alns_pool_stubs and not self._is_cancelled():
                    from .alns_engine import ALNSFleetOptimizer

                    slot_idx_map = {v.id: i for i, v in enumerate(self.objective_request.vehicles)}
                    auditor_holder: Dict[str, Any] = {"opt": None}

                    def _route_auditor(cand_route: OptimizedRoute) -> Optional[OptimizedRoute]:
                        slot_id = cand_route.route_id or cand_route.vehicle_id
                        v_idx = slot_idx_map.get(slot_id)
                        if v_idx is None:
                            return None
                        if auditor_holder["opt"] is None:
                            auditor_holder["opt"] = ALNSFleetOptimizer(self.objective_request)
                        return auditor_holder["opt"].audit_pool_route_stub(
                            v_idx,
                            list(cand_route.stops),
                            max_time_seconds=0.8,
                        )

                    with scoped_spatial_cache():
                        pass2b_result = solve_cross_seed_set_partitioning(
                            self.objective_request,
                            [run[1] for run in complete_runs],
                            expected_items,
                            compare_horizons=compare_horizons,
                            extra_routes=extra_routes,
                            alns_pool_stubs=alns_pool_stubs,
                            route_auditor=_route_auditor,
                            time_limit_sec=5.0 if (compare_horizons and len(self.objective_request.orders) >= 80) else 4.0,
                            max_audit_retries=3,
                            should_stop=self._is_cancelled,
                        )

                cross_elapsed = time.perf_counter() - cross_started
                cross_seed_telemetry = {
                    "pre_merge_strategy": pre_strategy.label,
                    "pre_merge_score": int(pre_score),
                    "pre_merge_operating_cost": int(pre_plan.total_cost_vnd),
                    "pre_merge_routes": len(pre_plan.routes),
                    "complete_seed_count": len(complete_runs),
                    "extra_route_count": len(extra_routes),
                    "pool_stub_count": len(alns_pool_stubs),
                    "pass2a_score": None,
                    "pass2b_score": None,
                    "winning_pass": None,
                    "post_merge_score": None,
                    "post_merge_operating_cost": None,
                    "post_merge_routes": None,
                    "delta_score": None,
                    "accepted": False,
                    "elapsed_sec": round(cross_elapsed, 4),
                }

                valid_merges = []
                for pass_name, strat_key, strat_label, res in (
                    (
                        "pass2a_audited",
                        "packing-aware-cross-seed-cpsat",
                        "Packing-aware Cross-Seed CP-SAT",
                        pass2a_result,
                    ),
                    (
                        "pass2b_alns_pool",
                        "packing-aware-cross-seed-alns-pool-cpsat",
                        "Packing-aware Cross-Seed ALNS-Pool CP-SAT",
                        pass2b_result,
                    ),
                ):
                    if res is None:
                        continue
                    c_plan, c_obj = res
                    if not is_fully_served(
                        c_plan,
                        all_order_ids,
                        max_routes_per_day=self.request.policy.max_routes_per_day,
                        expected_items=expected_items,
                        vehicle_by_id=self_veh_map,
                        min_inter_trip_rest_sec=self_rest_gap,
                        max_weekly_driving_sec=self_max_weekly,
                        driver_by_id=self_drv_map,
                    ):
                        continue
                    c_score = int(c_obj.selection_score_vnd)
                    if pass_name == "pass2a_audited":
                        cross_seed_telemetry["pass2a_score"] = c_score
                    else:
                        cross_seed_telemetry["pass2b_score"] = c_score
                    c_cand = (
                        SearchStrategy(
                            strat_key,
                            strat_label,
                            DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                            DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                        ),
                        c_plan,
                        c_obj.selection_score_vnd,
                    )
                    valid_merges.append((pass_name, c_cand))

                if valid_merges:
                    best_pass_name, best_merge_cand = min(
                        valid_merges,
                        key=lambda item: _candidate_selection_key(item[1], compare_horizons),
                    )
                    best_merge_plan = best_merge_cand[1]
                    post_score = int(best_merge_cand[2])
                    cross_seed_telemetry["post_merge_score"] = post_score
                    cross_seed_telemetry["post_merge_operating_cost"] = int(best_merge_plan.total_cost_vnd)
                    cross_seed_telemetry["post_merge_routes"] = len(best_merge_plan.routes)
                    cross_seed_telemetry["delta_score"] = post_score - int(pre_score)
                    if _candidate_selection_key(best_merge_cand, compare_horizons) < best_existing_key:
                        evaluated_runs.append(best_merge_cand)
                        cross_seed_applied = True
                        cross_seed_telemetry["accepted"] = True
                        cross_seed_telemetry["winning_pass"] = best_pass_name

                    if (
                        len(self.objective_request.orders) >= 40
                        and not self._is_cancelled()
                    ):
                        ceiling_dl = self._solve_ceiling_deadline or job_deadline
                        rem_ceiling = ceiling_dl - time.perf_counter()
                        polish_budget = min(15.0, max(0.0, rem_ceiling - 1.5))
                        min_polish_budget = (
                            6.0 if len(self.objective_request.orders) >= 150 else 2.5
                        )
                        if polish_budget >= min_polish_budget:
                            polish_source = (
                                best_merge_plan
                                if _candidate_selection_key(best_merge_cand, compare_horizons) < best_existing_key
                                else pre_plan
                            )
                            cur_best_key = min(
                                _candidate_selection_key(best_merge_cand, compare_horizons),
                                best_existing_key,
                            )
                            distinct_polish_days = sorted({v.service_day_index for v in self.request.vehicles})
                            merge_span = max(
                                (
                                    max(
                                        r.service_day_index + 1,
                                        max(0, int(r.end_time_sec) - 1) // 86_400 + 1,
                                    )
                                    for r in polish_source.routes
                                ),
                                default=1,
                            )
                            polish_request = self.request
                            if 1 <= merge_span < len(distinct_polish_days):
                                allowed_polish_days = set(distinct_polish_days[:merge_span])
                                polish_slots = [
                                    i
                                    for i, v in enumerate(self.request.vehicles)
                                    if v.service_day_index in allowed_polish_days
                                ]
                                narrowed_polish = request_with_vehicle_slots(self.request, polish_slots)
                                if narrowed_polish is not None:
                                    polish_request = narrowed_polish
                            try:
                                polish_opt = PackingAwareHybridALNSOptimizer(
                                    polish_request,
                                    max_iterations=0,
                                    time_budget_seconds=polish_budget,
                                    random_seed=91,
                                    initial_plan=polish_source,
                                    initial_plan_is_verified=True,
                                    include_benchmarks=False,
                                    should_split_orders=False,
                                    diversification_mode="fleet_parallel",
                                )
                                polish_hard_dl = min(ceiling_dl - 0.3, time.perf_counter() + polish_budget + 0.8)
                                polish_raw = polish_opt.solve(hard_deadline=polish_hard_dl)
                                if polish_raw.routes and not self._is_cancelled():
                                    polish_chosen, polish_obj, _ = _collect_worker_audited_plans(
                                        polish_raw,
                                        self.objective_request,
                                        expected_items,
                                        self.request.policy.max_routes_per_day,
                                        compare_horizons,
                                    )
                                    if is_fully_served(
                                        polish_chosen,
                                        all_order_ids,
                                        max_routes_per_day=self.request.policy.max_routes_per_day,
                                        expected_items=expected_items,
                                        vehicle_by_id=self_veh_map,
                                        min_inter_trip_rest_sec=self_rest_gap,
                                        max_weekly_driving_sec=self_max_weekly,
                                        driver_by_id=self_drv_map,
                                    ):
                                        polish_cand = (
                                            SearchStrategy(
                                                "packing-aware-post-merge-polish",
                                                "Packing-aware Post-Merge Hybrid Polish",
                                                DEFAULT_SEARCH_STRATEGY.first_solution_strategy,
                                                DEFAULT_SEARCH_STRATEGY.local_search_metaheuristic,
                                            ),
                                            polish_chosen,
                                            polish_obj.selection_score_vnd,
                                        )
                                        cross_seed_telemetry["post_merge_polish_score"] = int(
                                            polish_obj.selection_score_vnd
                                        )
                                        if _candidate_selection_key(polish_cand, compare_horizons) < cur_best_key:
                                            evaluated_runs.append(polish_cand)
                                            cross_seed_applied = True
                                            cross_seed_telemetry["accepted"] = True
                                            cross_seed_telemetry["winning_pass"] = "post_merge_polish"
                                            cross_seed_telemetry["post_merge_score"] = int(
                                                polish_obj.selection_score_vnd
                                            )
                                            cross_seed_telemetry["post_merge_operating_cost"] = int(
                                                polish_chosen.total_cost_vnd
                                            )
                                            cross_seed_telemetry["post_merge_routes"] = len(polish_chosen.routes)
                                            cross_seed_telemetry["delta_score"] = int(
                                                polish_obj.selection_score_vnd
                                            ) - int(pre_score)
                            except Exception as exc:
                                cross_seed_telemetry["post_merge_polish_error"] = str(exc)
        self.last_cross_seed_telemetry = cross_seed_telemetry

        final_base_req = getattr(self, "raw_pruned_request", self.request)
        if not self._is_cancelled():
            p1_bases = self._collect_phase1_base_plans(evaluated_runs, is_rolling=False)
            p2_dl = self._solve_ceiling_deadline or job_deadline
            self._apply_phase2_residual_and_fallback(
                base_plans=p1_bases,
                evaluated_runs=evaluated_runs,
                is_rolling=False,
                deadline=p2_dl,
                allow_presplit_fallback=not is_mocked,
            )

        has_split_or_holdout = bool(
            getattr(self, "holdout_order_ids", None)
            or any(
                "::split:" in (st.allocation_id or "")
                for _, p, _ in evaluated_runs
                for r in p.routes
                for st in r.stops
            )
        )
        candidates, fully_served_count, diagnostics = select_ranked_candidates(
            evaluated_runs,
            all_order_ids,
            max_candidates=max_candidates,
            max_routes_per_day=self.request.policy.max_routes_per_day,
            compare_horizons=compare_horizons,
            expected_items=expected_items,
            vehicle_by_id=self_veh_map,
            min_inter_trip_rest_sec=self_rest_gap,
            max_weekly_driving_sec=self_max_weekly,
            driver_by_id=self_drv_map,
            base_request=final_base_req if has_split_or_holdout else None,
        )

        if (
            getattr(self, "_include_benchmarks", True)
            and any(candidate.result.routes for candidate in candidates)
            and (calculator is None or getattr(self, "holdout_order_ids", None))
        ):
            bench_req = build_expanded_request_for_plan(final_base_req, candidates[0].result)
            calculator, direct_metric = self._direct_benchmark_for(bench_req)
        candidates = annotate_batch_candidates(final_base_req, candidates)
        if calculator is not None and direct_metric is not None:
            for candidate in candidates:
                plan = candidate.result
                plan.benchmarks = calculator.build_comparison(
                    plan.routes,
                    plan.total_cost_vnd,
                    plan.total_distance_km,
                    plan.total_duration_minutes,
                    ortools_is_feasible=plan.status == "SUCCESS",
                    direct_metric=direct_metric,
                )
        batch_diagnostics = [
            (
                "Hybrid-first: "
                f"đã nhận {hybrid_success_count}/{len(hybrid_seeds)} "
                "nghiệm Hybrid có tuyến; "
                f"độ phức tạp {self.policy.complexity_score}, "
                f"ngân sách tổng {job_budget:g} giây, "
                f"{seed_budget_detail}."
            ),
        ]
        if ils_success_count:
            batch_diagnostics.append(
                "Đa họ thuật toán: đã đánh giá thêm Packing-aware ILS song song "
                "và xếp hạng chung theo chuẩn tối ưu sản xuất."
            )
        if cross_seed_applied:
            batch_diagnostics.append(
                "Tổ hợp chéo đa seed: CP-SAT đã ghép các tuyến 3D hợp lệ từ nhiều seed để cải thiện nghiệm."
            )
        if cross_seed_telemetry is not None:
            post_part = (
                f"post_merge={cross_seed_telemetry['post_merge_score']} (r={cross_seed_telemetry['post_merge_routes']}), "
                f"delta={cross_seed_telemetry['delta_score']:+d}"
                if cross_seed_telemetry["post_merge_score"] is not None
                else "post_merge=NONE"
            )
            batch_diagnostics.append(
                "Cross-seed CP-SAT telemetry: "
                f"pre_best={cross_seed_telemetry['pre_merge_score']} ({cross_seed_telemetry['pre_merge_strategy']}, r={cross_seed_telemetry['pre_merge_routes']}), "
                f"{post_part}, accepted={cross_seed_telemetry['accepted']}, time={cross_seed_telemetry['elapsed_sec']:.4f}s."
            )
        if adaptive_search:
            batch_diagnostics.append(
                f"Ngưỡng {self.request.early_stop_patience} phương án hợp lệ không cải thiện "
                "được áp dụng riêng cho từng seed."
            )
        if exhaustive_fallback_diagnostic:
            batch_diagnostics.append(exhaustive_fallback_diagnostic)
        if self.pruned_virtual_vehicle_count:
            batch_diagnostics.append(
                f"Đã loại sớm {self.pruned_virtual_vehicle_count} khung xe-ngày "
                "không thể tự phục vụ bất kỳ đơn nào."
            )
        if self.unchecked_split_order_count:
            batch_diagnostics.extend(self._preprocessing_timeout_notes())
        if search_errors:
            batch_diagnostics.append(
                f"Có {len(search_errors)} lượt Hybrid gặp lỗi: "
                f"{'; '.join(search_errors[:2])}"
            )
        batch_diagnostics.extend(diagnostics)

        return FleetOptimizationBatchResponse(
            job_id=self.request.job_id,
            solver_run_count=len(evaluated_runs),
            fully_served_candidate_count=fully_served_count,
            rank_by_objective_first=True,
            no_plan_status=None if candidates else "NO_COMPLETE_PLAN",
            candidates=candidates,
            diagnostics=batch_diagnostics,
        )


_REAL_DIRECT_SPAN_METHOD = MultiStartFleetOptimizer._search_direct_span
