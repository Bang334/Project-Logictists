"""Clarke-Wright parallel savings & physical-fleet-aware route constructor."""

from __future__ import annotations

import math
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from ..interprovincial import (
    build_vehicle_end_node_indices,
    is_order_out_of_vehicle_region,
    location_identity,
    resolve_order_intra_region,
)
from ..models import OrderPair, ScheduledStop, materialize_road_matrix
from ..planning_objective import operational_late_daily_weight_vnd, route_operational_late_penalty
from ..route_costing import resolve_order_grace_end_sec
from ..stacking import effective_floor_capacity_cm2


@dataclass
class _Chain:
    chain_id: int
    order_ids: List[str]
    stops: List[ScheduledStop]
    day_index: int
    depot_id: str
    proto_v_idx: int
    peak_weight_kg: float
    total_weight_kg: float
    min_allowed_payload_kg: float
    route_end_sec: int


def _order_depot_travel_score(
    engine: Any,
    order: OrderPair,
    depot_v_idx: int,
    end_idx: Optional[int],
) -> Tuple[float, float, float]:
    p_node, d_node = engine.order_node_indices[order.id]
    dist_m = materialize_road_matrix(engine.request.distance_matrix_meters)
    return (
        float(dist_m[depot_v_idx][p_node]),
        float(dist_m[p_node][d_node]),
        0.0 if end_idx is None else float(dist_m[d_node][end_idx]),
    )


def _overlap_distance_m(
    dist_m: Sequence[Sequence[float]],
    depot_idx: int,
    p_a: int,
    d_a: int,
    p_b: int,
    d_b: int,
    end_idx: Optional[int] = -1,
) -> float:
    resolved_end = depot_idx if end_idx == -1 else end_idx
    tail_a = 0.0 if resolved_end is None else dist_m[d_a][resolved_end]
    tail_b = 0.0 if resolved_end is None else dist_m[d_b][resolved_end]
    return min(
        dist_m[depot_idx][p_a] + dist_m[p_a][p_b] + dist_m[p_b][d_a] + dist_m[d_a][d_b] + tail_b,
        dist_m[depot_idx][p_a] + dist_m[p_a][p_b] + dist_m[p_b][d_b] + dist_m[d_b][d_a] + tail_a,
        dist_m[depot_idx][p_b] + dist_m[p_b][p_a] + dist_m[p_a][d_b] + dist_m[d_b][d_a] + tail_a,
        dist_m[depot_idx][p_b] + dist_m[p_b][p_a] + dist_m[p_a][d_a] + dist_m[d_a][d_b] + tail_b,
    )


_SAVINGS_LAMBDA_PROFILES: Tuple[Tuple[float, float, bool], ...] = (
    (1.00, 1.05, True),    # 0: balanced sequential + overlap
    (0.88, 1.02, False),   # 1: sequential-priority compact chains
    (0.94, 1.12, True),    # 2: corridor overlap focus
    (0.82, 0.94, True),    # 3: aggressive merging to cut route count
    (1.10, 0.96, False),   # 4: overlap-first low detour
    (0.76, 0.88, False),   # 5: deep sequential chain consolidation
    (1.04, 0.92, True),    # 6: overlap-favored tight corridors
    (0.90, 0.86, True),    # 7: aggressive overlap
)


def _seed_lambdas(engine: Any) -> Tuple[float, float, bool]:
    seed = abs(int(getattr(engine, "random_seed", 0)))
    if seed < len(_SAVINGS_LAMBDA_PROFILES):
        return _SAVINGS_LAMBDA_PROFILES[seed]
    rng = getattr(engine, "rng", None)
    if rng is not None:
        return (
            rng.uniform(0.76, 1.16),
            rng.uniform(0.84, 1.18),
            bool(seed % 2 == 0),
        )
    return _SAVINGS_LAMBDA_PROFILES[seed % len(_SAVINGS_LAMBDA_PROFILES)]


def _chain_peak_weight_kg(engine: Any, stops: Sequence[ScheduledStop]) -> float:
    cur = 0.0
    peak = 0.0
    for st in stops:
        oid = st.allocation_id or st.order_id or ""
        delta = engine._order_weight_by_id.get(oid, 0.0)
        if st.stop_type == "PICKUP":
            cur += delta
            if cur > peak:
                peak = cur
        else:
            cur = max(0.0, cur - delta)
    return peak


def _vehicle_base_operating_score(engine: Any, v_idx: int) -> float:
    v = engine.vehicles[v_idx]
    return float(v.fixed_operating_cost_vnd) + float(v.fuel_consumption_liters_per_100_km) * 12_000.0


def build_savings_routes(
    engine: Any,
    vehicle_indices: Sequence[int],
    deadline: float,
    *,
    preserve_day_chains: bool = False,
    prioritize_non_overnight_day_assign: bool = False,
    fit_cache: Optional[Dict[Tuple[str, Tuple[Any, ...]], bool]] = None,
    lambda_seq_override: Optional[float] = None,
    lambda_ovl_override: Optional[float] = None,
    prefer_overlap_override: Optional[bool] = None,
    order_sort_variant: Optional[int] = None,
    max_orders_per_chain: int = 14,
) -> Tuple[List[List[ScheduledStop]], List[str]]:
    """Construct routes via parallel Clarke-Wright savings with physical-fleet reuse.

    Stage 1 seeds single-order chains on the most cost-effective prototype able to carry them.
    Stage 2 merges chains via sequential & multi-order corridor-overlap savings.
    Stage 3 places largest chains first onto physical trucks (reusing economical trucks across
    days when multi-day span is inevitable), reserving room for leftover insertion in Stage 4.
    """
    routes: List[List[ScheduledStop]] = [[] for _ in engine.vehicles]
    if not engine.orders or not vehicle_indices:
        return routes, [o.id for o in engine.orders]

    now = time.perf_counter()
    if now >= deadline:
        return routes, [o.id for o in engine.orders]

    vehicles_by_day: Dict[int, List[int]] = {}
    for v_idx in vehicle_indices:
        v = engine.vehicles[v_idx]
        if engine._vehicle_has_compatible_driver(v):
            vehicles_by_day.setdefault(v.service_day_index, []).append(v_idx)
    if not vehicles_by_day:
        return routes, [o.id for o in engine.orders]

    sorted_days = sorted(vehicles_by_day)
    protos_by_day: Dict[int, List[int]] = {}
    for d in sorted_days:
        vehicles_by_day[d].sort(
            key=lambda idx: (
                _vehicle_base_operating_score(engine, idx),
                -engine.vehicles[idx].payload_limit_kg,
                -(engine.vehicles[idx].length_cm * engine.vehicles[idx].width_cm),
            )
        )
        seen_proto: Set[Tuple[object, ...]] = set()
        protos: List[int] = []
        # Group economic fuel/cost tier first, breaking ties by largest payload/floor capacity for merging headroom.
        for idx in sorted(
            vehicles_by_day[d],
            key=lambda i: (
                round(engine.vehicles[i].fuel_consumption_liters_per_100_km / 2.0),
                round(engine.vehicles[i].fixed_operating_cost_vnd / 80_000.0),
                -engine.vehicles[i].payload_limit_kg,
                -(engine.vehicles[i].length_cm * engine.vehicles[i].width_cm),
            ),
        ):
            v = engine.vehicles[idx]
            end_depot = getattr(v, "end_depot", None)
            pkey = (
                v.depot.id,
                bool(getattr(v, "return_to_depot", True)),
                end_depot.id if end_depot is not None else None,
                v.payload_limit_kg,
                v.length_cm,
                v.width_cm,
                v.height_cm,
            )
            if pkey not in seen_proto:
                seen_proto.add(pkey)
                protos.append(idx)
        protos_by_day[d] = protos

    end_node_by_vehicle: Optional[Sequence[Optional[int]]] = getattr(
        engine, "_end_node_index_by_vehicle", None
    )
    if end_node_by_vehicle is None or len(end_node_by_vehicle) != len(engine.vehicles):
        end_node_by_vehicle = build_vehicle_end_node_indices(
            engine.vehicles,
            engine.orders,
            getattr(engine, "_node_id_to_index", None),
        )

    day_shift_cutoff_by_day: Dict[int, int] = {}
    drivers = getattr(engine, "drivers", ()) or ()
    for d in sorted_days:
        day_tight_ends = [
            int(drv.available_end_sec)
            for drv in drivers
            if getattr(drv, "service_day_index", 0) == d
            and getattr(drv, "available_end_sec", None) is not None
            and not getattr(drv, "allows_overnight", False)
        ]
        has_wide = any(
            getattr(drv, "service_day_index", 0) == d
            and (
                getattr(drv, "available_end_sec", None) is None
                or bool(getattr(drv, "allows_overnight", False))
            )
            for drv in drivers
        )
        if day_tight_ends and has_wide:
            day_shift_cutoff_by_day[d] = max(day_tight_ends)
    has_mixed_overnight = bool(day_shift_cutoff_by_day)

    if fit_cache is None:
        fit_cache = {}
    dist_m = materialize_road_matrix(engine.request.distance_matrix_meters)
    dur_s = materialize_road_matrix(engine.request.duration_matrix_seconds)
    order_areas = {
        o.id: sum(it.length_cm * it.width_cm for it in o.items)
        for o in engine.orders
    }

    total_budget = max(0.2, deadline - now)
    is_large_batch = len(engine.orders) >= 50 and total_budget >= 8.0
    is_very_large_batch = len(engine.orders) >= 200 and total_budget >= 15.0
    if is_very_large_batch:
        fit_ratio, fit_cap, fit_min = (0.22, 5.5, 0.5)
        merge_ratio, merge_cap, merge_min = (0.34, 7.5, 1.0)
        assign_ratio, assign_cap, assign_min = (0.62, 13.5, 1.5)
    elif is_large_batch:
        fit_ratio, fit_cap, fit_min = (0.24, 5.5, 0.35)
        merge_ratio, merge_cap, merge_min = (0.34, 6.5, 0.55)
        assign_ratio, assign_cap, assign_min = (0.64, 12.0, 0.75)
    else:
        fit_ratio, fit_cap, fit_min = (0.14, 2.0, 0.35)
        merge_ratio, merge_cap, merge_min = (0.24, 2.4, 0.55)
        assign_ratio, assign_cap, assign_min = (0.38, 3.8, 0.75)
    fit_deadline = min(deadline, now + min(fit_cap, max(fit_min, total_budget * fit_ratio)))
    merge_deadline = min(deadline, now + min(merge_cap, max(merge_min, total_budget * merge_ratio)))
    assign_deadline = min(deadline, now + min(assign_cap, max(assign_min, total_budget * assign_ratio)))

    distinct_proto_depots = {
        (round(engine.vehicles[vi].depot.latitude, 5), round(engine.vehicles[vi].depot.longitude, 5))
        for d in sorted_days
        for vi in protos_by_day[d]
    }
    has_multi_depot_protos = len(distinct_proto_depots) > 1

    # 1. Seed each order onto its earliest feasible day & best depot/capacity/cost prototype.
    chains: Dict[int, _Chain] = {}
    order_to_chain: Dict[str, int] = {}
    unassignable: List[str] = []
    sort_mode = (
        abs(int(order_sort_variant)) % 4
        if order_sort_variant is not None
        else abs(int(getattr(engine, "random_seed", 0))) % 4
    )
    ref_v0 = engine.vehicles[vehicle_indices[0]]
    ref_lat = ref_v0.depot.latitude
    ref_lng = ref_v0.depot.longitude
    if sort_mode == 1:
        # Bulky / heavy orders first within the same urgency bucket so floor layout packs cleanly.
        ordered_input = sorted(
            engine.orders,
            key=lambda o: (
                o.pickup_window_end_sec // 86_400,
                min(o.delivery_window_end_sec, resolve_order_grace_end_sec(o, engine.policy)) // 86_400,
                -order_areas[o.id],
                -engine._order_weight_by_id[o.id],
                o.id,
            ),
        )
    elif sort_mode == 2:
        # Corridor sweep angle around depot inside each day bucket.
        ordered_input = sorted(
            engine.orders,
            key=lambda o: (
                o.pickup_window_end_sec // 86_400,
                min(o.delivery_window_end_sec, resolve_order_grace_end_sec(o, engine.policy)) // 86_400,
                round(math.atan2(o.delivery_location.latitude - ref_lat, o.delivery_location.longitude - ref_lng), 2),
                o.delivery_window_end_sec,
                o.id,
            ),
        )
    elif sort_mode == 3 and getattr(engine, "rng", None) is not None:
        ordered_input = sorted(
            engine.orders,
            key=lambda o: (
                o.pickup_window_end_sec // 86_400,
                min(o.delivery_window_end_sec, resolve_order_grace_end_sec(o, engine.policy)) // 86_400,
                engine.rng.random(),
                o.id,
            ),
        )
    else:
        ordered_input = sorted(
            engine.orders,
            key=lambda o: (
                o.pickup_window_end_sec // 86_400,
                min(o.delivery_window_end_sec, resolve_order_grace_end_sec(o, engine.policy)),
                o.pickup_window_end_sec,
                o.id,
            ),
        )
    # Build chains for commitments first. Waiting orders can use the remaining
    # capacity in the insertion pass without competing in the quadratic merge.
    required = getattr(engine.request, "rolling_required_order_ids", ())
    required_sources = set(required)
    required_ids = {
        o.id for o in ordered_input if (o.source_order_id or o.id) in required_sources
    } if required_sources else set()
    for order in ordered_input:
        if required_ids and order.id not in required_ids:
            unassignable.append(order.id)
            continue
        if time.perf_counter() >= fit_deadline:
            unassignable.append(order.id)
            continue
        p_tpl, d_tpl = engine._stop_templates_by_order_id[order.id]
        base_stops = [p_tpl.model_copy(), d_tpl.model_copy()]
        placed_chain = False
        w_o = engine._order_weight_by_id[order.id]
        p_node_o, d_node_o = engine.order_node_indices[order.id]
        for d in sorted_days:
            spatially_checked: Set[Tuple[Any, ...]] = set()
            day_protos = (
                sorted(
                    protos_by_day[d],
                    key=lambda vi: (
                        round(
                            (
                                float(dist_m[vi][p_node_o])
                                + (
                                    0.0
                                    if end_node_by_vehicle[vi] is None
                                    else float(dist_m[d_node_o][end_node_by_vehicle[vi]]) * 0.25
                                )
                            )
                            / 25_000.0
                        ),
                        -engine.vehicles[vi].payload_limit_kg,
                        -(engine.vehicles[vi].length_cm * engine.vehicles[vi].width_cm),
                        _vehicle_base_operating_score(engine, vi),
                    ),
                )
                if has_multi_depot_protos
                else protos_by_day[d]
            )
            for v_idx in day_protos:
                v = engine.vehicles[v_idx]
                if not engine._order_allows_vehicle(order, v):
                    continue
                if w_o > v.payload_limit_kg + 0.01:
                    continue
                sched = engine._schedule_stops(v_idx, base_stops)
                if sched is None:
                    continue
                if not engine._single_order_fits_vehicle_floor(
                    v_idx, order.id, base_stops, fit_deadline, spatially_checked, fit_cache=fit_cache
                ):
                    continue
                cid = len(chains)
                chains[cid] = _Chain(
                    chain_id=cid,
                    order_ids=[order.id],
                    stops=sched[0],
                    day_index=d,
                    depot_id=v.depot.id,
                    proto_v_idx=v_idx,
                    peak_weight_kg=w_o,
                    total_weight_kg=w_o,
                    min_allowed_payload_kg=w_o,
                    route_end_sec=int(sched[0][-1].departure_time_sec),
                )
                order_to_chain[order.id] = cid
                placed_chain = True
                break
            if placed_chain:
                break
        if not placed_chain:
            unassignable.append(order.id)

    overnight_needed_orders: Set[str] = {
        oid
        for oid, cid in order_to_chain.items()
        if (
            chains[cid].day_index in day_shift_cutoff_by_day
            and chains[cid].route_end_sec > day_shift_cutoff_by_day[chains[cid].day_index]
        )
    }

    # 2. Compute Clarke-Wright sequential and corridor-overlap edges per order separately.
    default_lambda_seq, default_lambda_ovl, default_prefer_overlap = _seed_lambdas(engine)
    lambda_seq = float(lambda_seq_override) if lambda_seq_override is not None else default_lambda_seq
    lambda_ovl = float(lambda_ovl_override) if lambda_ovl_override is not None else default_lambda_ovl
    prefer_overlap = (
        bool(prefer_overlap_override)
        if prefer_overlap_override is not None
        else default_prefer_overlap
    )
    edges: List[Tuple[float, str, str, str]] = []
    # Some seeds group parallel hauls before chaining deliveries to new pickups.
    # Use road distances so distant depots do not dominate the overlap ranking.
    corridor_first = engine._construction_only and engine.random_seed % 2 == 0 and is_large_batch
    chains_by_day: Dict[int, List[_Chain]] = {}
    for ch in chains.values():
        chains_by_day.setdefault(ch.day_index, []).append(ch)

    seq_k = 14
    ovl_k = 18
    chain_travel_cache: Dict[int, Tuple[float, float, float]] = {}
    for ch in chains.values():
        oid_c = ch.order_ids[0]
        dep_c = ch.proto_v_idx
        chain_travel_cache[ch.chain_id] = _order_depot_travel_score(
            engine, engine.order_by_id[oid_c], dep_c, end_node_by_vehicle[dep_c]
        )

    for _day_idx, day_chains in chains_by_day.items():
        if len(day_chains) < 2:
            continue
        if time.perf_counter() >= merge_deadline:
            break
        for i_idx, ch_a in enumerate(day_chains):
            if (i_idx & 15) == 0 and time.perf_counter() >= merge_deadline:
                break
            oid_a = ch_a.order_ids[0]
            ord_a = engine.order_by_id[oid_a]
            dep_a = ch_a.proto_v_idx
            p_a, d_a = engine.order_node_indices[oid_a]
            dep_to_pa, pa_to_da, da_to_dep = chain_travel_cache[ch_a.chain_id]
            veh_a = engine.vehicles[dep_a]
            max_area_a = effective_floor_capacity_cm2(veh_a, engine.request.demo_stacking)
            earl_pa = max(ord_a.pickup_window_start_sec, veh_a.available_start_sec)
            finish_da = ch_a.route_end_sec
            w_a = ch_a.total_weight_kg
            area_a = order_areas[oid_a]
            end_a = end_node_by_vehicle[dep_a]

            local_seq: List[Tuple[float, str, str, str]] = []
            local_ovl: List[Tuple[float, str, str, str]] = []
            for j_idx, ch_b in enumerate(day_chains):
                if i_idx == j_idx:
                    continue
                oid_b = ch_b.order_ids[0]
                ord_b = engine.order_by_id[oid_b]
                dep_b = ch_b.proto_v_idx
                p_b, d_b = engine.order_node_indices[oid_b]
                dep_to_pb, pb_to_db, db_to_dep = chain_travel_cache[ch_b.chain_id]
                veh_b = engine.vehicles[dep_b]
                w_b = ch_b.total_weight_kg

                if finish_da + dur_s[d_a][p_b] <= ord_b.pickup_window_end_sec:
                    s_ab = (da_to_dep + dep_to_pb) - lambda_seq * float(dist_m[d_a][p_b])
                    if s_ab > 0:
                        local_seq.append((s_ab, "seq", oid_a, oid_b))

                area_mult = 2.4 if engine.request.demo_stacking is not None else 1.05
                if (
                    i_idx < j_idx
                    and w_a + w_b <= max(veh_a.payload_limit_kg, veh_b.payload_limit_kg) + 1e-6
                    and area_a + order_areas[oid_b] <= max_area_a * area_mult + 1.0
                ):
                    earl_pb = max(ord_b.pickup_window_start_sec, veh_b.available_start_sec)
                    if earl_pa <= ord_b.delivery_window_end_sec and earl_pb <= ord_a.delivery_window_end_sec:
                        sep_dist = dep_to_pa + pa_to_da + da_to_dep + dep_to_pb + pb_to_db + db_to_dep
                        ovl_dist = _overlap_distance_m(dist_m, dep_a, p_a, d_a, p_b, d_b, end_idx=end_a)
                        s_ovl = sep_dist - lambda_ovl * ovl_dist
                        if corridor_first:
                            shared = min(pa_to_da, pb_to_db)
                            detour = min(dist_m[p_a][p_b], dist_m[p_b][p_a]) + min(
                                dist_m[d_a][d_b], dist_m[d_b][d_a]
                            )
                            if shared > detour and ovl_dist < sep_dist:
                                s_ovl = max(s_ovl, shared - detour) * (2.0 - detour / shared)
                        if s_ovl > 0:
                            local_ovl.append((s_ovl * (1.18 if prefer_overlap else 0.92), "ovl", oid_a, oid_b))
            local_seq.sort(key=lambda e: e[0], reverse=True)
            local_ovl.sort(key=lambda e: e[0], reverse=True)
            edges.extend(local_seq[:seq_k])
            edges.extend(local_ovl[:ovl_k])

    edges.sort(key=lambda e: e[0], reverse=True)
    chain_order_cap = max(4, int(max_orders_per_chain))

    def _find_common_proto(
        day_idx: int,
        orders_in_chain: List[OrderPair],
        peak_w: float,
        preferred_v_idx: Optional[int] = None,
    ) -> Optional[int]:
        if preferred_v_idx is not None:
            vp = engine.vehicles[preferred_v_idx]
            if peak_w <= vp.payload_limit_kg + 0.01 and all(
                engine._order_allows_vehicle(o, vp) for o in orders_in_chain
            ):
                return preferred_v_idx
        first_p_node = engine.order_node_indices[orders_in_chain[0].id][0]
        region_ctx_proto = getattr(engine, "_region_ctx", None)
        cand_list = (
            sorted(
                protos_by_day[day_idx],
                key=lambda vi: (
                    sum(
                        1
                        for o in orders_in_chain
                        if region_ctx_proto is not None
                        and region_ctx_proto.has_multi_region
                        and is_order_out_of_vehicle_region(
                            region_ctx_proto, o, vi, *engine.order_node_indices[o.id]
                        )
                    ),
                    round(float(dist_m[vi][first_p_node]) / 25_000.0),
                    -engine.vehicles[vi].payload_limit_kg,
                    -(engine.vehicles[vi].length_cm * engine.vehicles[vi].width_cm),
                    _vehicle_base_operating_score(engine, vi),
                ),
            )
            if has_multi_depot_protos
            else protos_by_day[day_idx]
        )
        for cand_v in cand_list:
            v = engine.vehicles[cand_v]
            if peak_w > v.payload_limit_kg + 0.01:
                continue
            if all(engine._order_allows_vehicle(o, v) for o in orders_in_chain):
                return cand_v
        return None

    ovl_checks = 0
    price_lateness = operational_late_daily_weight_vnd(engine.request) > 0
    max_ovl_checks = max(180, len(engine.orders) * 2)
    region_ctx = getattr(engine, "_region_ctx", None)
    global_ovl_cap = (
        max(120, int(max_ovl_checks * 0.60))
        if (region_ctx is not None and region_ctx.has_multi_region)
        else max_ovl_checks
    )
    per_region_ovl_cap = (
        max(60, max_ovl_checks // max(2, len(region_ctx.region_depot_coords)))
        if (region_ctx is not None and region_ctx.has_multi_region)
        else 0
    )
    intra_region_ovl_checks: Dict[str, int] = {}

    for _, kind, oid_a, oid_b in edges:
        if time.perf_counter() >= merge_deadline:
            break
        cid_a = order_to_chain.get(oid_a)
        cid_b = order_to_chain.get(oid_b)
        if cid_a is None or cid_b is None or cid_a == cid_b:
            continue
        ch_a = chains.get(cid_a)
        ch_b = chains.get(cid_b)
        if ch_a is None or ch_b is None:
            continue
        if len(ch_a.order_ids) + len(ch_b.order_ids) > chain_order_cap:
            continue

        if kind == "seq":
            if ch_a.order_ids[-1] != oid_a or ch_b.order_ids[0] != oid_b:
                continue
            last_node_a = engine.order_node_indices[ch_a.order_ids[-1]][1]
            first_node_b = engine.order_node_indices[ch_b.order_ids[0]][0]
            first_ord_b = engine.order_by_id[ch_b.order_ids[0]]
            if ch_a.route_end_sec + dur_s[last_node_a][first_node_b] > first_ord_b.pickup_window_end_sec:
                continue
            combined_orders = [engine.order_by_id[oid] for oid in ch_a.order_ids + ch_b.order_ids]
            peak_w = max(ch_a.peak_weight_kg, ch_b.peak_weight_kg)
            common_v = _find_common_proto(
                ch_a.day_index, combined_orders, peak_w, preferred_v_idx=ch_a.proto_v_idx
            )
            if common_v is None:
                continue
            merged_stops = ch_a.stops + ch_b.stops
            sched = engine._schedule_stops(common_v, merged_stops)
            if sched is None:
                continue
            day_cut = day_shift_cutoff_by_day.get(ch_a.day_index)
            if (
                has_mixed_overnight
                and day_cut is not None
                and ch_a.route_end_sec <= day_cut
                and ch_b.route_end_sec <= day_cut
                and int(sched[1]) > day_cut
            ):
                # Preserve day-shift chains below the non-overnight cutoff so overnight slots stay free.
                continue
            if common_v != ch_a.proto_v_idx or common_v != ch_b.proto_v_idx:
                if not engine._validate_stops_cached(common_v, sched[0]):
                    continue
            ch_a.order_ids.extend(ch_b.order_ids)
            ch_a.stops = sched[0]
            ch_a.proto_v_idx = common_v
            ch_a.peak_weight_kg = peak_w
            ch_a.total_weight_kg += ch_b.total_weight_kg
            ch_a.route_end_sec = int(sched[0][-1].departure_time_sec)
            for oid in ch_b.order_ids:
                order_to_chain[oid] = cid_a
            chains.pop(cid_b, None)
        elif kind == "ovl":
            ovl_reg: Optional[str] = None
            if region_ctx is not None and region_ctx.has_multi_region:
                reg_a = resolve_order_intra_region(
                    region_ctx, engine.order_by_id[oid_a], *engine.order_node_indices[oid_a]
                )
                reg_b = resolve_order_intra_region(
                    region_ctx, engine.order_by_id[oid_b], *engine.order_node_indices[oid_b]
                )
                if reg_a is not None and reg_a == reg_b:
                    ovl_reg = reg_a
                    if intra_region_ovl_checks.get(ovl_reg, 0) >= per_region_ovl_cap:
                        continue
                elif ovl_checks >= global_ovl_cap:
                    continue
            elif ovl_checks >= max_ovl_checks:
                continue
            # Allow multi-order chains to absorb small overlapping chains (1..3 orders).
            if len(ch_b.order_ids) > len(ch_a.order_ids):
                ch_a, ch_b = ch_b, ch_a
                oid_a, oid_b = oid_b, oid_a
            if len(ch_b.order_ids) > 3:
                continue
            combined_orders = [engine.order_by_id[oid] for oid in ch_a.order_ids + ch_b.order_ids]
            combined_w = ch_a.peak_weight_kg + ch_b.peak_weight_kg
            common_v = _find_common_proto(
                ch_a.day_index, combined_orders, combined_w, preferred_v_idx=ch_a.proto_v_idx
            )
            if common_v is None:
                continue
            if ovl_reg is not None:
                intra_region_ovl_checks[ovl_reg] = intra_region_ovl_checks.get(ovl_reg, 0) + 1
            else:
                ovl_checks += 1

            cur_stops = list(ch_a.stops)
            base_dist = (
                engine._calc_route_distance_km(common_v, ch_a.stops)
                + engine._calc_route_distance_km(common_v, ch_b.stops)
            )
            anchor_p = next(
                (i for i, st in enumerate(cur_stops) if st.stop_type == "PICKUP" and (st.allocation_id or st.order_id) == oid_a),
                max(0, len(cur_stops) - 2),
            )
            anchor_d = next(
                (i for i, st in enumerate(cur_stops) if st.stop_type == "DELIVERY" and (st.allocation_id or st.order_id) == oid_a),
                max(1, len(cur_stops) - 1),
            )
            merged_ok = True
            for absorb_oid in ch_b.order_ids:
                ord_abs = engine.order_by_id[absorb_oid]
                max_d = len(cur_stops) + 1
                best_step: Optional[Tuple[float, int, List[ScheduledStop]]] = None
                p_candidates = sorted({pos for pos in (anchor_p, anchor_p + 1) if 0 <= pos <= len(cur_stops)})
                # Fuel is a lower bound on fuel plus nonnegative lateness.
                fuel_per_km = engine.vehicles[common_v].fuel_consumption_liters_per_100_km * engine.policy.fuel_price_per_liter_vnd / 100
                positions = sorted(
                    (engine._estimate_insertion_delta_km(common_v, cur_stops, ord_abs, p, d), p, d)
                    for p in p_candidates
                    for d in {
                        cand_d
                        for cand_d in (
                            p + 1,
                            min(max_d, p + 2),
                            anchor_d + 1,
                            anchor_d + 2,
                            max_d,
                        )
                        if p < cand_d <= max_d
                    }
                )
                for delta, p_pos, d_pos in positions:
                    fuel_delta = delta * fuel_per_km
                    if best_step is not None and (fuel_delta >= best_step[0] or time.perf_counter() >= merge_deadline):
                        break
                    ok, cand_stops = engine._can_insert_order(
                        common_v, cur_stops, ord_abs, p_pos, d_pos, check_packing=False
                    )
                    if not ok:
                        continue
                    if not price_lateness:
                        best_step = (delta, p_pos, cand_stops)
                        break
                    # Insertion returns stop templates, which can still have zero arrival times.
                    timed = engine._schedule_stops(common_v, cand_stops)
                    if timed is None:
                        continue
                    score = fuel_delta + route_operational_late_penalty(engine.request, timed[0], engine.order_by_id)
                    if best_step is None or score < best_step[0]:
                        best_step = (score, p_pos, timed[0])
                if best_step is None:
                    merged_ok = False
                    break
                cur_stops = best_step[2]
                anchor_p = best_step[1]
                anchor_d = next(
                    (i for i, st in enumerate(cur_stops) if st.stop_type == "DELIVERY" and (st.allocation_id or st.order_id) == absorb_oid),
                    anchor_d,
                )

            if not merged_ok:
                continue
            final_dist = engine._calc_route_distance_km(common_v, cur_stops)
            if final_dist >= base_dist - 0.15:
                continue
            seg = engine._extract_active_cycle(cur_stops, max(0, min(anchor_p, len(cur_stops) - 1)))
            if not engine._segment_fits_floor_bound(common_v, seg):
                continue
            sched = engine._schedule_stops(common_v, cur_stops)
            day_cut = day_shift_cutoff_by_day.get(ch_a.day_index)
            if (
                sched is not None
                and has_mixed_overnight
                and day_cut is not None
                and (
                    (ch_a.route_end_sec <= day_cut and ch_b.route_end_sec <= day_cut)
                    or (preserve_day_chains and min(ch_a.route_end_sec, ch_b.route_end_sec) <= day_cut)
                )
                and int(sched[1]) > day_cut
            ):
                continue
            if sched is not None and engine._validate_stops_cached(common_v, sched[0]):
                ch_a.order_ids.extend(ch_b.order_ids)
                ch_a.stops = sched[0]
                ch_a.proto_v_idx = common_v
                ch_a.peak_weight_kg = _chain_peak_weight_kg(engine, sched[0])
                ch_a.total_weight_kg += ch_b.total_weight_kg
                ch_a.route_end_sec = int(sched[0][-1].departure_time_sec)
                for oid in ch_b.order_ids:
                    order_to_chain[oid] = ch_a.chain_id
                chains.pop(ch_b.chain_id, None)

    # 3. Assign largest chains first onto physical trucks, avoiding costly gas-guzzlers when multi-day is forced.
    route_limit = engine.request.policy.max_routes_per_day
    routes_by_day: Dict[int, int] = {}
    used_physical_vehicles: Set[str] = set()
    leftover_orders: List[str] = list(unassignable)

    all_chains = sorted(
        chains.values(),
        key=lambda c: (
            0
            if (
                has_mixed_overnight
                and any(oid in overnight_needed_orders for oid in c.order_ids)
            )
            else 1,
            -len(c.order_ids),
            c.day_index,
            -c.total_weight_kg,
        ),
    )
    first_day = sorted_days[0]
    first_day_cap = len(vehicles_by_day[first_day])
    if route_limit is not None:
        first_day_cap = min(first_day_cap, route_limit)
    multi_day_forced = len(sorted_days) > 1 and len(all_chains) > first_day_cap

    matched_drv_map = getattr(engine, "_matched_driver_index_by_vehicle", None) or {}
    non_ov_slots_set = {
        vi
        for vi, di in matched_drv_map.items()
        if di < len(drivers) and not bool(getattr(drivers[di], "allows_overnight", False))
    }

    def _assign_chain(
        ch: _Chain,
        *,
        ch_must_overnight: bool = False,
        non_ov_only: bool = False,
    ) -> bool:
        ch_orders = [engine.order_by_id[oid] for oid in ch.order_ids]
        chain_weight = max(
            _chain_peak_weight_kg(engine, ch.stops),
            max((engine._order_weight_by_id[oid] for oid in ch.order_ids), default=0.0),
        )
        candidate_days = (
            [d for d in sorted_days if d <= ch.day_index + 1]
            if multi_day_forced
            else [d for d in sorted_days if d >= ch.day_index]
        )
        if not candidate_days:
            candidate_days = list(sorted_days)

        depot_dist_cache: Dict[Any, float] = {}
        candidates: List[Tuple[int, int, float, int, float, int]] = []
        for target_day in candidate_days:
            if route_limit is not None and routes_by_day.get(target_day, 0) >= route_limit:
                continue
            for v_idx in vehicles_by_day.get(target_day, []):
                if routes[v_idx]:
                    continue
                if non_ov_only and v_idx not in non_ov_slots_set:
                    continue
                if not engine._can_activate_vehicle(routes, v_idx):
                    continue
                v = engine.vehicles[v_idx]
                if chain_weight > v.payload_limit_kg + 0.01:
                    continue
                if not all(engine._order_allows_vehicle(o, v) for o in ch_orders):
                    continue
                phys_id = v.source_vehicle_id or v.id
                reuse_priority = 0 if (phys_id in used_physical_vehicles or target_day == first_day) else 1
                day_drv_pref = 0
                if prioritize_non_overnight_day_assign and has_mixed_overnight and non_ov_slots_set:
                    day_cut_t = day_shift_cutoff_by_day.get(target_day)
                    if (
                        not ch_must_overnight
                        and day_cut_t is not None
                        and ch.route_end_sec <= day_shift_cutoff_by_day.get(ch.day_index, day_cut_t)
                    ):
                        day_drv_pref = 0 if v_idx in non_ov_slots_set else 1
                dist_key = (
                    v.depot.id,
                    getattr(v, "return_to_depot", True),
                    location_identity(v.end_depot) if v.end_depot is not None else None,
                )
                dist_km = depot_dist_cache.get(dist_key)
                if dist_km is None:
                    dist_km = engine._calc_route_distance_km(v_idx, ch.stops)
                    depot_dist_cache[dist_key] = dist_km
                est_cost = (
                    v.fixed_operating_cost_vnd
                    + (v.fuel_consumption_liters_per_100_km / 100.0) * dist_km * engine.policy.fuel_price_per_liter_vnd
                )
                out_pen = int(getattr(engine.policy, "out_of_region_order_penalty_vnd", 250_000) or 0)
                out_reg_cost = 0
                if region_ctx is not None and region_ctx.has_multi_region and out_pen > 0:
                    seen_out_src: Set[str] = set()
                    for ch_ord in ch_orders:
                        pn, dn = engine.order_node_indices[ch_ord.id]
                        if is_order_out_of_vehicle_region(region_ctx, ch_ord, v_idx, pn, dn):
                            seen_out_src.add(ch_ord.source_order_id or ch_ord.id)
                    out_reg_cost = len(seen_out_src) * out_pen
                candidates.append(
                    (
                        0 if multi_day_forced else target_day,
                        day_drv_pref,
                        est_cost + out_reg_cost + (0.0 if phys_id in used_physical_vehicles else 140_000.0),
                        reuse_priority,
                        -v.payload_limit_kg,
                        v_idx,
                    )
                )
        candidates.sort()
        failed_profiles: Set[Tuple[object, ...]] = set()
        for _, _, _, _, _, v_idx in candidates:
            if time.perf_counter() >= assign_deadline:
                return False
            v = engine.vehicles[v_idx]
            profile = (
                v.service_day_index,
                v.depot.id,
                v.payload_limit_kg,
                v.length_cm,
                v.width_cm,
                v.height_cm,
                v.available_start_sec,
                v.available_end_sec,
                v_idx in non_ov_slots_set,
            )
            if profile in failed_profiles:
                continue
            sched = engine._schedule_stops(v_idx, ch.stops)
            if sched is None or not engine._validate_stops_cached(v_idx, sched[0]):
                failed_profiles.add(profile)
                continue
            if not engine._can_accept_vehicle_route_resources(
                routes, v_idx, sched[0], cand_end=sched[1]
            ):
                continue
            routes[v_idx] = sched[0]
            target_day = v.service_day_index
            routes_by_day[target_day] = routes_by_day.get(target_day, 0) + 1
            used_physical_vehicles.add(v.source_vehicle_id or v.id)
            return True
        return False

    assigned_routes_count = 0
    for ch in all_chains:
        # Keep non-overnight singletons deferred so Stage 4 packs them into active routes first;
        # overnight-mandatory singletons reserve overnight slots when mixed shifts exist.
        ch_must_overnight = has_mixed_overnight and any(
            oid in overnight_needed_orders for oid in ch.order_ids
        )
        has_idle_non_ov = (
            prioritize_non_overnight_day_assign
            and not ch_must_overnight
            and any(
                not routes[vi] and vi in non_ov_slots_set
                for vi in vehicles_by_day.get(ch.day_index, ())
            )
        )
        if len(ch.order_ids) == 1 and assigned_routes_count >= 1 and not ch_must_overnight and not has_idle_non_ov:
            leftover_orders.extend(ch.order_ids)
            continue
        use_non_ov_only = bool(len(ch.order_ids) == 1 and has_idle_non_ov)
        if time.perf_counter() >= assign_deadline or not _assign_chain(
            ch, ch_must_overnight=ch_must_overnight, non_ov_only=use_non_ov_only
        ):
            leftover_orders.extend(ch.order_ids)
        else:
            assigned_routes_count += 1

    # 4. Delegate remaining singletons to active-cycle overlap/tail insertion with cross-day economical truck reuse.
    if leftover_orders and time.perf_counter() < deadline:
        leftover_set = set(leftover_orders)
        ordered_leftover = [o for o in engine._ordered_seed_orders() if o.id in leftover_set]
        seen_leftover = {o.id for o in ordered_leftover}
        for oid in leftover_orders:
            if oid not in seen_leftover:
                ordered_leftover.append(engine.order_by_id[oid])
        if has_mixed_overnight and overnight_needed_orders:
            ordered_leftover.sort(
                key=lambda o: 0 if o.id in overnight_needed_orders else 1
            )
        if required_ids:
            ordered_leftover.sort(key=lambda o: o.id not in required_ids)
        missing = engine._append_delivery_cycles(
            routes,
            vehicle_indices,
            deadline,
            allow_overlap=True,
            orders_override=ordered_leftover,
            cross_day_economy=True,
        )
        return routes, missing

    assigned_set = set(engine._assigned_order_ids(routes))
    missing = [o.id for o in engine.orders if o.id not in assigned_set]
    return routes, missing
