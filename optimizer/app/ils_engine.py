"""Packing-aware Iterated Local Search for the production fleet contract.

The algorithm keeps the production validator as the source of truth.  Its
neighborhood only contains pickup/delivery relocations that pass payload,
time-window, vehicle-availability and fast packing checks; the returned plan
is then audited again by ``SpatialValidator``.
"""

import copy
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

from .alns_engine import ALNSFleetOptimizer
from .baseline_calculator import BaselineCostCalculator
from .models import FleetOptimizationRequest, FleetOptimizationResponse, ScheduledStop
from .planning_objective import (
    apply_planning_objective,
    plan_cost_with_lateness,
    plan_lexicographic_key,
    plan_objective_first_key,
)
from .search_policy import resolve_auto_convergence_thresholds, should_stop_perturbation_loop
from .spatial_cache import scoped_spatial_cache


class PackingAwareILSOptimizer(ALNSFleetOptimizer):
    """Best-improvement relocation with ruin/recreate perturbations."""

    _is_rolling: bool = False
    _required_source_ids: Set[str] = set()

    def __init__(
        self,
        request: FleetOptimizationRequest,
        max_iterations: int = 150,
        time_budget_seconds: Optional[float] = None,
        random_seed: int = 0,
        include_benchmarks: bool = True,
        should_split_orders: bool = True,
        stop_event: Optional[Any] = None,
        progress_callback: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> None:
        super().__init__(
            request,
            max_iterations=max_iterations,
            time_budget_seconds=time_budget_seconds,
            random_seed=random_seed,
            should_split_orders=should_split_orders,
        )
        self.include_benchmarks = include_benchmarks
        self.stop_event = stop_event
        self.progress_callback = progress_callback
        self._is_rolling = getattr(request, "rolling_next_dispatch_sec", None) is not None
        self._required_source_ids: Set[str] = set(getattr(request, "rolling_required_order_ids", ()) or ())
        self._live_best_key: Optional[Tuple[int, int, int, int, int]] = None
        self._last_live_emit_at: float = 0.0

    def _is_stopped(self) -> bool:
        stop_ev = getattr(self, "stop_event", None)
        return stop_ev is not None and bool(stop_ev.is_set())

    def _emit_live_candidate(
        self,
        key: Tuple[int, int, int, int],
        *,
        operating_cost_vnd: Optional[int],
        unassigned_ids: Optional[Sequence[str]] = None,
        phase: str = "ILS",
    ) -> None:
        cb = getattr(self, "progress_callback", None)
        if cb is None:
            return
        unassigned_set = set(unassigned_ids or ())
        order_by_id = getattr(self, "order_by_id", {})
        all_sources = {
            (getattr(o, "source_order_id", None) or o.id)
            for o in getattr(self, "orders", ())
        }
        unassigned_sources = {
            (
                (getattr(order_by_id[uid], "source_order_id", None) or uid)
                if uid in order_by_id
                else uid
            )
            for uid in unassigned_set
        }
        un_cnt = len(unassigned_sources) if unassigned_ids is not None else int(key[0])
        total_orders = len(all_sources) or len(getattr(self, "orders", ()))
        served_cnt = max(0, total_orders - un_cnt)
        missing_req = 0
        is_rolling = bool(getattr(self, "_is_rolling", False))
        if is_rolling:
            if served_cnt <= 0:
                return
            req_sources = getattr(self, "_required_source_ids", None) or set()
            if req_sources and unassigned_set:
                missing_req = sum(
                    1
                    for uid in unassigned_set
                    if (
                        (getattr(order_by_id[uid], "source_order_id", None) or uid)
                        if uid in order_by_id
                        else uid
                    )
                    in req_sources
                )
            if missing_req > 0:
                return
        elif un_cnt > 0:
            return

        live_key = (int(missing_req), un_cnt, int(key[1]), int(key[2]), int(key[3]))
        prev = getattr(self, "_live_best_key", None)
        if prev is not None and live_key >= prev:
            return
        now_t = time.perf_counter()
        if prev is not None and prev[:2] == live_key[:2] and (now_t - getattr(self, "_last_live_emit_at", 0.0)) < 0.25:
            prev_score = max(1, abs(prev[3]))
            if (prev[3] - live_key[3]) / prev_score < 0.0005:
                return
        self._live_best_key = live_key
        self._last_live_emit_at = now_t
        try:
            cb(
                {
                    "missing_required_count": int(missing_req),
                    "unassigned_count": un_cnt,
                    "served_count": int(served_cnt),
                    "extra_trips": int(key[1]),
                    "est_sel_score": int(key[2]),
                    "est_cost_vnd": operating_cost_vnd,
                    "active_routes": int(key[3]),
                    "phase": phase,
                    "verified": False,
                }
            )
        except Exception:
            pass

    def _is_rolling_plan_viable(self, resp: FleetOptimizationResponse) -> bool:
        if not getattr(resp, "routes", None):
            return False
        unassigned = list(getattr(resp, "unassigned_orders", ()) or ())
        if not self._is_rolling:
            return getattr(resp, "status", None) == "SUCCESS" and not unassigned
        if getattr(resp, "status", None) not in ("SUCCESS", "PARTIAL"):
            return False
        order_by_id = getattr(self, "order_by_id", {})
        split_groups: Dict[str, Set[str]] = {}
        for o in getattr(self, "orders", ()):
            if getattr(o, "split_group_id", None):
                split_groups.setdefault(o.split_group_id, set()).add(o.id)
        if split_groups:
            un_ids = {getattr(uo, "order_id", "") for uo in unassigned}
            if any(0 < len(un_ids.intersection(ids)) < len(ids) for ids in split_groups.values()):
                return False
        if not self._required_source_ids:
            return True
        return not any(
            (
                (
                    order_by_id[getattr(uo, "order_id", "")].source_order_id
                    or getattr(uo, "order_id", "")
                )
                if getattr(uo, "order_id", "") in order_by_id
                else getattr(uo, "order_id", "")
            )
            in self._required_source_ids
            for uo in unassigned
        )

    def _emit_verified_response(
        self,
        resp: FleetOptimizationResponse,
        *,
        phase: str,
    ) -> None:
        cb = getattr(self, "progress_callback", None)
        if cb is None or not self._is_rolling_plan_viable(resp):
            return
        unassigned = list(getattr(resp, "unassigned_orders", ()) or ())
        order_by_id = getattr(self, "order_by_id", {})
        all_sources = {
            (getattr(o, "source_order_id", None) or o.id)
            for o in getattr(self, "orders", ())
        }
        unassigned_sources = {
            (
                (order_by_id[getattr(uo, "order_id", "")].source_order_id or getattr(uo, "order_id", ""))
                if getattr(uo, "order_id", "") in order_by_id
                else getattr(uo, "order_id", "")
            )
            for uo in unassigned
            if getattr(uo, "order_id", "")
        }
        total_sources = len(all_sources) or len(getattr(self, "orders", ()))
        unassigned_source_count = len(unassigned_sources)
        served_source_count = max(0, total_sources - unassigned_source_count)
        apply_planning_objective(self.objective_request, resp)
        obj = getattr(resp, "planning_objective", None)
        sel_score = int(obj.selection_score_vnd) if obj is not None else int(getattr(resp, "total_cost_vnd", 0))
        cost_with_lateness = plan_cost_with_lateness(resp)
        extra_trips = int(obj.extra_order_trips) if obj is not None else 0
        balance_peak_sec: Optional[int] = None
        if getattr(self.objective_request, "planning_mode", "ECONOMY") == "BALANCED":
            from .demo_workload import measure_demo_workload

            wl = measure_demo_workload(self.objective_request, resp)
            if wl is not None:
                balance_peak_sec = int(wl.peak_driving_sec)
        try:
            cb(
                {
                    "missing_required_count": 0,
                    "unassigned_count": unassigned_source_count,
                    "served_count": served_source_count,
                    "unassigned_source_count": unassigned_source_count,
                    "served_source_count": served_source_count,
                    "extra_trips": extra_trips,
                    "est_sel_score": sel_score,
                    "est_cost_vnd": resp.total_cost_vnd,
                    "cost_with_lateness": cost_with_lateness,
                    "active_routes": len(resp.routes),
                    "balance_peak_sec": balance_peak_sec,
                    "phase": phase,
                    "verified": True,
                }
            )
        except Exception:
            pass

    @staticmethod
    def _assigned_order_ids(routes: List[List[ScheduledStop]]) -> List[str]:
        return list(
            dict.fromkeys(
                stop.allocation_id or stop.order_id
                for route in routes
                for stop in route
                if stop.stop_type == "PICKUP"
                and (stop.allocation_id or stop.order_id)
            )
        )

    @staticmethod
    def _remove_order(
        routes: List[List[ScheduledStop]], order_id: str
    ) -> List[List[ScheduledStop]]:
        return [
            [
                stop
                for stop in route
                if (stop.allocation_id or stop.order_id) != order_id
            ]
            for route in routes
        ]

    def _candidate_key(
        self, routes: List[List[ScheduledStop]], unassigned: List[str]
    ) -> Tuple[int, int, int, int]:
        order_routes: Dict[str, Set[int]] = {}
        for v_idx, stops in enumerate(routes):
            for st in stops:
                if getattr(st, "stop_type", None) == "PICKUP":
                    oid = getattr(st, "allocation_id", None) or getattr(st, "order_id", None)
                    order_by_id = getattr(self, "order_by_id", {})
                    if oid in order_by_id:
                        parent_id = getattr(order_by_id[oid], "source_order_id", None) or oid
                        order_routes.setdefault(parent_id, set()).add(v_idx)
        extra_trips = sum(max(0, len(v_set) - 1) for v_set in order_routes.values())
        active_routes = sum(bool(r) for r in routes)
        if type(self) is PackingAwareILSOptimizer and getattr(self, "progress_callback", None) is not None:
            _, economic, _, operating = self._plan_cost_components(routes, unassigned)
            key = (len(unassigned), extra_trips, economic, active_routes)
            self._emit_live_candidate(key, operating_cost_vnd=operating, unassigned_ids=unassigned, phase="ILS")
            return key
        eval_res = self._evaluate_plan_cost(routes, unassigned)
        total_economic = eval_res[1] if len(eval_res) > 1 else eval_res[0]
        return (len(unassigned), extra_trips, total_economic, active_routes)

    def _best_relocation(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        started_at: float,
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        current_key = self._candidate_key(routes, unassigned)
        best_neighbor = None
        assigned = self._assigned_order_ids(routes)
        self.rng.shuffle(assigned)

        for order_id in assigned[: min(12, len(assigned))]:
            if time.perf_counter() >= deadline or self._is_stopped():
                break
            reduced = self._remove_order(routes, order_id)
            candidate_routes, failed = self._repair_greedy_insert(
                copy.deepcopy(reduced),
                [order_id],
                start_time=started_at,
                deadline=deadline,
            )
            candidate_unassigned = list(dict.fromkeys(unassigned + failed))
            candidate_key = self._candidate_key(
                candidate_routes, candidate_unassigned
            )
            if candidate_key >= current_key:
                continue
            if best_neighbor is None or candidate_key < best_neighbor[0]:
                candidate_cost, _, _ = self._evaluate_plan_cost(
                    candidate_routes, candidate_unassigned
                )
                best_neighbor = (
                    candidate_key,
                    candidate_cost,
                    candidate_routes,
                    candidate_unassigned,
                )
        if best_neighbor is not None:
            return (best_neighbor[1], best_neighbor[2], best_neighbor[3])
        return None

    def _try_route_elimination(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        started_at: float,
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        active_indices = sorted(
            [i for i, r in enumerate(routes) if r],
            key=lambda i: len([st for st in routes[i] if st.stop_type == "PICKUP"]),
        )
        if len(active_indices) < 2:
            return None
        current_key = self._candidate_key(routes, unassigned)
        for cand_v in active_indices[:2]:
            if time.perf_counter() >= deadline or self._is_stopped():
                break
            cand_orders = list(dict.fromkeys(st.allocation_id or st.order_id for st in routes[cand_v] if st.stop_type == "PICKUP"))
            reduced = copy.deepcopy(routes)
            reduced[cand_v] = []
            rep_routes, failed = self._repair_greedy_insert(
                reduced,
                cand_orders,
                start_time=started_at,
                randomize=False,
                deadline=deadline,
            )
            if not failed:
                c_key = self._candidate_key(rep_routes, unassigned)
                if c_key < current_key:
                    cost, _, _ = self._evaluate_plan_cost(rep_routes, unassigned)
                    return (cost, rep_routes, list(unassigned))
        return None

    def _try_order_swap_1_1(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        started_at: float,
        deadline: float,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        active_indices = [i for i, r in enumerate(routes) if r]
        if len(active_indices) < 2:
            return None
        current_key = self._candidate_key(routes, unassigned)
        best_cand = None
        for i, v1 in enumerate(active_indices):
            for v2 in active_indices[i + 1:]:
                orders1 = list(dict.fromkeys(st.allocation_id or st.order_id for st in routes[v1] if st.stop_type == "PICKUP"))[:4]
                orders2 = list(dict.fromkeys(st.allocation_id or st.order_id for st in routes[v2] if st.stop_type == "PICKUP"))[:4]
                for o1 in orders1:
                    for o2 in orders2:
                        if time.perf_counter() >= deadline or self._is_stopped():
                            if best_cand is not None:
                                return (best_cand[1], best_cand[2], best_cand[3])
                            return None
                        red = self._remove_order(routes, o1)
                        red = self._remove_order(red, o2)
                        red2, f1 = self._repair_greedy_insert(
                            copy.deepcopy(red),
                            [o1],
                            start_time=started_at,
                            deadline=deadline,
                        )
                        if f1:
                            continue
                        red3, f2 = self._repair_greedy_insert(
                            red2,
                            [o2],
                            start_time=started_at,
                            deadline=deadline,
                        )
                        if f2:
                            continue
                        c_key = self._candidate_key(red3, unassigned)
                        if c_key < current_key:
                            if best_cand is None or c_key < best_cand[0]:
                                cost, _, _ = self._evaluate_plan_cost(red3, unassigned)
                                best_cand = (c_key, cost, red3, list(unassigned))
        if best_cand is not None:
            return (best_cand[1], best_cand[2], best_cand[3])
        return None

    def _try_vehicle_reassignment(
        self,
        routes: List[List[ScheduledStop]],
        unassigned: List[str],
        deadline: Optional[float] = None,
    ) -> Optional[Tuple[int, List[List[ScheduledStop]], List[str]]]:
        current_cost, _, _ = self._evaluate_plan_cost(routes, unassigned)
        current_key = self._candidate_key(routes, unassigned)
        best_cand = None
        active_indices = [i for i, r in enumerate(routes) if r]
        empty_indices = [i for i, r in enumerate(routes) if not r]
        if not active_indices or not empty_indices:
            return None

        for src_i in active_indices:
            src_v = self.vehicles[src_i]
            stops = routes[src_i]
            w = 0.0
            max_w = 0.0
            for st in stops:
                oid = st.allocation_id or st.order_id
                ord_obj = self.order_by_id.get(oid) if oid else None
                if ord_obj:
                    w += ord_obj.total_weight_kg if st.stop_type == "PICKUP" else -ord_obj.total_weight_kg
                    if w > max_w:
                        max_w = w
            for tgt_i in empty_indices:
                if (deadline is not None and time.perf_counter() >= deadline) or self._is_stopped():
                    break
                tgt_v = self.vehicles[tgt_i]
                max_routes = getattr(self.request.policy, "max_routes_per_day", None)
                if (
                    max_routes is not None
                    and tgt_v.service_day_index != src_v.service_day_index
                    and sum(
                        1
                        for idx, r in enumerate(routes)
                        if r and self.vehicles[idx].service_day_index == tgt_v.service_day_index
                    )
                    >= max_routes
                ):
                    continue
                if (
                    tgt_v.service_day_index >= src_v.service_day_index
                    and tgt_v.fixed_operating_cost_vnd >= src_v.fixed_operating_cost_vnd
                    and tgt_v.fuel_consumption_liters_per_100_km >= src_v.fuel_consumption_liters_per_100_km
                ):
                    continue
                if max_w > tgt_v.payload_limit_kg + 0.01:
                    continue
                if not self._can_activate_vehicle(routes, tgt_i, vacated_v_indices={src_i}) or any(
                    not self._order_allows_vehicle(self.order_by_id[s.allocation_id or s.order_id], tgt_v)
                    for s in stops
                    if s.stop_type == "PICKUP" and (s.allocation_id or s.order_id) in self.order_by_id
                ):
                    continue
                if self._schedule_stops(tgt_i, stops) is not None and self._validate_stops_cached(tgt_i, stops):
                    cand_routes = list(routes)
                    cand_routes[src_i] = []
                    cand_routes[tgt_i] = stops
                    c_cost, _, _ = self._evaluate_plan_cost(cand_routes, unassigned)
                    c_key = self._candidate_key(cand_routes, unassigned)
                    if c_key < current_key:
                        if best_cand is None or c_key < best_cand[0]:
                            best_cand = (c_key, c_cost, cand_routes, list(unassigned))
        if best_cand is not None:
            return (best_cand[1], best_cand[2], best_cand[3])
        return None

    def solve(self, hard_deadline: Optional[float] = None) -> FleetOptimizationResponse:
        with scoped_spatial_cache():
            return self._solve_with_cache(hard_deadline=hard_deadline)

    def _solve_with_cache(
        self, hard_deadline: Optional[float] = None
    ) -> FleetOptimizationResponse:
        started_at = time.perf_counter()
        deadline: Optional[float] = (
            started_at + float(self.time_limit_sec)
            if self.time_limit_sec is not None
            else None
        )
        is_rolling = bool(getattr(self, "_is_rolling", False))
        req = getattr(self, "request", None)
        fixed_rolling = is_rolling and getattr(req, "stop_mode", None) == "FIXED_CEILING"
        if hard_deadline is not None:
            remaining_total = max(0.5, hard_deadline - started_at)
            audit_reserve = (
                min(30.0 if fixed_rolling else 5.0, max(1.0, remaining_total * 0.20))
                if remaining_total >= 4.0
                else remaining_total * 0.15
            )
            capped_deadline = max(started_at + 0.25, hard_deadline - audit_reserve)
            deadline = capped_deadline if deadline is None else min(deadline, capped_deadline)
        current_routes: List[List[ScheduledStop]] = [
            [] for _ in self.vehicles
        ]
        self._allow_layout_search = False
        greedy_deadline = deadline if deadline is not None else (started_at + 12.0)
        current_routes, current_unassigned = self._repair_greedy_insert(
            current_routes,
            [order.id for order in self.orders],
            start_time=started_at,
            randomize=False,
            deadline=greedy_deadline,
        )
        current_cost, _, _ = self._evaluate_plan_cost(
            current_routes, current_unassigned
        )
        current_key = self._candidate_key(current_routes, current_unassigned)
        best_routes = copy.deepcopy(current_routes)
        best_unassigned = list(current_unassigned)
        best_cost = current_cost
        best_key = current_key
        initial_routes = copy.deepcopy(current_routes)
        initial_unassigned = list(current_unassigned)
        iteration = 0
        perturbation = 0
        auto_convergence = (
            None
            if fixed_rolling or getattr(self, "stop_event", None) is not None or self.time_limit_sec is None
            else resolve_auto_convergence_thresholds(
                order_count=len(self.orders),
                item_count=sum(len(getattr(order, "items", ()) or ()) for order in self.orders),
                time_limit_seconds=float(self.time_limit_sec),
            )
        )
        last_improved_at = started_at
        last_live_audit_at = 0.0
        live_audited_once = False
        unbounded_infeasible_cycles = 0

        def _maybe_audit_and_backup_live(force: bool = False) -> None:
            nonlocal last_live_audit_at, live_audited_once
            if getattr(self, "stop_event", None) is None or self._is_stopped():
                return
            if not self._is_rolling and best_unassigned:
                return
            now_t = time.perf_counter()
            if not force and live_audited_once and (now_t - last_live_audit_at) < 5.0:
                return
            if deadline is not None and (deadline - now_t) <= 0.5:
                return
            if deadline is not None:
                live_budget = min(4.0, max(1.0, (deadline - now_t) * 0.35))
            elif self._is_rolling:
                live_budget = min(24.0, max(4.0, sum(bool(route) for route in best_routes) * 0.8))
            else:
                live_budget = 4.0
            try:
                live_resp = self._build_final_response(
                    best_routes,
                    best_unassigned,
                    include_benchmarks=False,
                    spatial_time_budget_seconds=live_budget,
                )
            except Exception:
                return
            last_live_audit_at = time.perf_counter()
            if self._is_rolling_plan_viable(live_resp):
                live_audited_once = True
                from .plan_backup import save_verified_plan_backup

                save_verified_plan_backup(
                    self.request,
                    strategy_key=f"ils-seed-{self.random_seed}-live",
                    strategy_label=f"Packing-aware ILS (seed {self.random_seed})",
                    plan=live_resp,
                )
                self._emit_verified_response(live_resp, phase="ILS")

        _maybe_audit_and_backup_live(force=True)

        elite_candidates = [
            (best_key, copy.deepcopy(best_routes), list(best_unassigned))
        ]

        while iteration < self.max_iterations and (deadline is None or time.perf_counter() < deadline) and not self._is_stopped():
            iteration += 1
            step_deadline = deadline if deadline is not None else (time.perf_counter() + 8.0)
            neighbor = self._best_relocation(
                current_routes,
                current_unassigned,
                started_at,
                step_deadline,
            )
            if self._is_stopped():
                if neighbor is not None:
                    n_key = self._candidate_key(neighbor[1], neighbor[2])
                    if n_key < best_key:
                        best_key, best_cost, best_routes, best_unassigned = n_key, neighbor[0], copy.deepcopy(neighbor[1]), list(neighbor[2])
                        elite_candidates.append((best_key, copy.deepcopy(best_routes), list(best_unassigned)))
                break
            if neighbor is not None:
                current_cost, current_routes, current_unassigned = neighbor
                current_key = self._candidate_key(current_routes, current_unassigned)
                if current_key < best_key:
                    best_key = current_key
                    best_cost = current_cost
                    best_routes = copy.deepcopy(current_routes)
                    best_unassigned = list(current_unassigned)
                    perturbation = 0
                    last_improved_at = time.perf_counter()
                    elite_candidates.append(
                        (best_key, copy.deepcopy(best_routes), list(best_unassigned))
                    )
                    _maybe_audit_and_backup_live()
                continue

            elim = None if self._is_stopped() else self._try_route_elimination(
                current_routes, current_unassigned, started_at, step_deadline
            )
            if elim is not None:
                current_cost, current_routes, current_unassigned = elim
                current_key = self._candidate_key(current_routes, current_unassigned)
                if current_key < best_key:
                    best_key = current_key
                    best_cost = current_cost
                    best_routes = copy.deepcopy(current_routes)
                    best_unassigned = list(current_unassigned)
                    perturbation = 0
                    last_improved_at = time.perf_counter()
                    elite_candidates.append(
                        (best_key, copy.deepcopy(best_routes), list(best_unassigned))
                    )
                    _maybe_audit_and_backup_live()
                if self._is_stopped():
                    break
                continue

            swapped = None if self._is_stopped() else self._try_order_swap_1_1(
                current_routes, current_unassigned, started_at, step_deadline
            )
            if swapped is not None:
                current_cost, current_routes, current_unassigned = swapped
                current_key = self._candidate_key(current_routes, current_unassigned)
                if current_key < best_key:
                    best_key = current_key
                    best_cost = current_cost
                    best_routes = copy.deepcopy(current_routes)
                    best_unassigned = list(current_unassigned)
                    perturbation = 0
                    last_improved_at = time.perf_counter()
                    elite_candidates.append(
                        (best_key, copy.deepcopy(best_routes), list(best_unassigned))
                    )
                    _maybe_audit_and_backup_live()
                if self._is_stopped():
                    break
                continue

            reassigned = None if self._is_stopped() else self._try_vehicle_reassignment(
                current_routes, current_unassigned, deadline=step_deadline
            )
            if reassigned is not None:
                current_cost, current_routes, current_unassigned = reassigned
                current_key = self._candidate_key(current_routes, current_unassigned)
                if current_key < best_key:
                    best_key = current_key
                    best_cost = current_cost
                    best_routes = copy.deepcopy(current_routes)
                    best_unassigned = list(current_unassigned)
                    perturbation = 0
                    last_improved_at = time.perf_counter()
                    elite_candidates.append(
                        (best_key, copy.deepcopy(best_routes), list(best_unassigned))
                    )
                    _maybe_audit_and_backup_live()
                if self._is_stopped():
                    break
                continue

            assigned_count = len(self._assigned_order_ids(best_routes))
            if assigned_count == 0 or (deadline is not None and time.perf_counter() >= deadline) or self._is_stopped():
                break

            perturbation += 1
            if deadline is None and best_unassigned and not self._is_rolling:
                unbounded_infeasible_cycles += 1
                if unbounded_infeasible_cycles >= 12:
                    break
            else:
                unbounded_infeasible_cycles = 0
            if (
                self._is_stopped()
                or should_stop_perturbation_loop(
                    auto_convergence,
                    has_unassigned=bool(best_unassigned),
                    perturbation=perturbation,
                    order_count=len(self.orders),
                    started_at=started_at,
                    last_improved_at=last_improved_at,
                    now=time.perf_counter(),
                )
            ):
                break
            removal_ratio = min(0.4, 0.15 + 0.05 * perturbation)
            remove_count = min(
                assigned_count,
                max(2, round(assigned_count * removal_ratio)),
            )
            perturbed, removed = self._destroy_random(
                copy.deepcopy(best_routes), remove_count
            )
            current_routes, failed = self._repair_greedy_insert(
                perturbed,
                list(dict.fromkeys(best_unassigned + removed)),
                start_time=started_at,
                deadline=step_deadline,
            )
            current_unassigned = failed
            current_cost, _, _ = self._evaluate_plan_cost(
                current_routes, current_unassigned
            )
            current_key = self._candidate_key(current_routes, current_unassigned)
            if current_key < best_key:
                best_key = current_key
                best_cost = current_cost
                best_routes = copy.deepcopy(current_routes)
                best_unassigned = list(current_unassigned)
                perturbation = 0
                unbounded_infeasible_cycles = 0
                last_improved_at = time.perf_counter()
                elite_candidates.append(
                    (best_key, copy.deepcopy(best_routes), list(best_unassigned))
                )
                _maybe_audit_and_backup_live()

        reassigned = (
            None
            if self._is_stopped()
            else self._try_vehicle_reassignment(
                best_routes,
                best_unassigned,
                deadline=(deadline if deadline is not None else time.perf_counter() + 4.0),
            )
        )
        if reassigned is not None:
            best_cost, best_routes, best_unassigned = reassigned
            best_key = self._candidate_key(best_routes, best_unassigned)
            elite_candidates.insert(0, (best_key, copy.deepcopy(best_routes), list(best_unassigned)))

        # Select up to 3 distinct elite candidates
        elite_candidates.sort(key=lambda x: x[0])
        unique_elites = []
        seen_sig = set()
        for cand in elite_candidates:
            sig = tuple(tuple(getattr(st, "allocation_id", None) or getattr(st, "order_id", None) or str(st) for st in r) for r in cand[1])
            if sig not in seen_sig:
                seen_sig.add(sig)
                unique_elites.append(cand)
            if len(unique_elites) >= 3:
                break

        def _safe_build(
            c_routes, c_unassigned, *, include_benchmarks=True, spatial_budget=None
        ):
            try:
                return self._build_final_response(
                    c_routes,
                    c_unassigned,
                    include_benchmarks=include_benchmarks and getattr(self, "include_benchmarks", True),
                    spatial_time_budget_seconds=spatial_budget,
                    absolute_spatial_deadline=hard_deadline,
                )
            except TypeError:
                return self._build_final_response(c_routes, c_unassigned)

        base_spatial_ref = float(self.time_limit_sec) if self.time_limit_sec is not None else 20.0
        remaining_spatial = (
            max(0.5, hard_deadline - time.perf_counter())
            if hard_deadline is not None
            else base_spatial_ref * 0.35
        )
        if self._is_stopped():
            remaining_spatial = min(remaining_spatial, 8.0)
        stop_audit_deadline = time.perf_counter() + 8.0 if self._is_stopped() else None
        # A plan shares this budget across all vehicles. Keep the absolute
        # deadline and the short manual-stop path intact.
        audit_cap = 30.0 if fixed_rolling and stop_audit_deadline is None and hard_deadline is not None else 3.0
        spatial_budget = min(audit_cap, max(0.5, min(max(base_spatial_ref * 0.35, 1.5), remaining_spatial)))
        valid_responses: List[FleetOptimizationResponse] = []
        for idx, (_key, cand_routes, cand_unassigned) in enumerate(unique_elites):
            if self._is_stopped() and stop_audit_deadline is not None:
                if valid_responses and (idx > 0 and time.perf_counter() >= stop_audit_deadline):
                    break
                spatial_budget = min(spatial_budget, max(0.5, stop_audit_deadline - time.perf_counter()))
            resp = _safe_build(
                cand_routes,
                cand_unassigned,
                include_benchmarks=False,
                spatial_budget=spatial_budget,
            )
            if getattr(self, "request", None) is not None and self._is_rolling_plan_viable(resp):
                valid_responses.append(resp)
                from .plan_backup import save_verified_plan_backup

                save_verified_plan_backup(
                    self.request,
                    strategy_key=f"ils-seed-{self.random_seed}-audited",
                    strategy_label=f"Packing-aware ILS (seed {self.random_seed})",
                    plan=resp,
                )
                self._emit_verified_response(resp, phase="POLISHING_3D")
                if self._is_stopped():
                    break
            elif not valid_responses:
                valid_responses.append(resp)
            if self._is_stopped() and stop_audit_deadline is not None and time.perf_counter() >= stop_audit_deadline and valid_responses:
                break

        if not valid_responses:
            response = _safe_build(best_routes, best_unassigned)
        else:
            if hasattr(self, "request") and getattr(self.request, "vehicles", None):
                for candidate_resp in valid_responses:
                    apply_planning_objective(self.request, candidate_resp)
            response = min(
                valid_responses,
                key=lambda r: (
                    len({getattr(o, "order_id", str(o)) for o in getattr(r, "unassigned_orders", [])}),
                    *plan_objective_first_key(r),
                ),
            )
            setattr(response, "_audited_alternatives", [r for r in valid_responses if r is not response])

        if getattr(self, "include_benchmarks", True) and getattr(response, "benchmarks", None) is None and hasattr(self, "request") and getattr(self.request, "vehicles", None):
            try:
                nodes = []
                for v in getattr(self, "vehicles", []):
                    nodes.append({"id": v.depot.id, "latitude": v.depot.latitude, "longitude": v.depot.longitude})
                for o in getattr(self, "orders", []):
                    nodes.append({"id": o.pickup_location.id, "latitude": o.pickup_location.latitude, "longitude": o.pickup_location.longitude, "order": o})
                    nodes.append({"id": o.delivery_location.id, "latitude": o.delivery_location.latitude, "longitude": o.delivery_location.longitude, "order": o})
                calc = BaselineCostCalculator(self.request, nodes)
                response.benchmarks = calc.build_comparison(
                    getattr(response, "routes", []),
                    getattr(response, "total_cost_vnd", 0),
                    round(getattr(response, "total_distance_km", 0.0), 2),
                    round(getattr(response, "total_duration_minutes", 0.0), 2),
                    ortools_is_feasible=(getattr(response, "status", "") == "SUCCESS"),
                )
            except Exception as error:
                if hasattr(response, "diagnostics") and isinstance(response.diagnostics, list):
                    response.diagnostics.append(f"Không tính được benchmark phương án: {error}")

        response.diagnostics = [
            diagnostic
            for diagnostic in response.diagnostics
            if not diagnostic.startswith("ALNS hoàn tất:")
        ] + [
            "Packing-aware ILS hoàn tất "
            f"{iteration} vòng với seed {self.random_seed}: "
            f"{len(response.routes)} tuyến hợp lệ, "
            f"{len(response.unassigned_orders)} đơn chưa phân công.",
            "Kết quả là best-found trong ngân sách thời gian, không chứng minh tối ưu toàn cục.",
        ]
        return response
