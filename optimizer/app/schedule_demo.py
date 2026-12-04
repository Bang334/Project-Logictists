"""Plan the isolated 267-order demo and keep daily versions in JSON files."""

import gzip
import json
import logging
import os
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from threading import BoundedSemaphore, Event, Lock
from time import monotonic
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, HTTPException
from pydantic import Field, ValidationError, model_validator

from .inprogress_evaluator import _build_placed_nodes, _try_place_unpicked_items, _try_unload_stop_items
from .interprovincial import (
    DriverRestState,
    is_order_compatible_with_vehicle_and_warehouses,
    route_stops_have_cargo_conflict,
    schedule_route_timeline,
)
from .models import (
    CargoItem,
    DemoStackingPolicy,
    FleetOptimizationRequest,
    OptimizedRoute,
    OrderPair,
    PlacedItem,
    PlacedOnboardItem,
    ScheduledStop,
    StopAction,
    StrictContractModel,
    VehicleFloor,
)
from .multi_start import MultiStartFleetOptimizer
from .spatial_validator import SpatialValidator
from .stacking_unequal import _PlacedNode, validate_unequal_stacked_stops

router = APIRouter(prefix='/demo/driver-schedule', tags=['Driver schedule demo'])
DAY = 86_400
TEMPLATES = {
    'MOI-01': 'ORD-DAD-005',
    'MOI-02': 'STRESS-DAD-20261118-O-023',
    'MOI-03': 'STRESS-DAD-20261118-O-009',
    'MOI-04': 'STRESS-DAD-20261118-O-015',
}
_SOLVER_SLOTS = BoundedSemaphore(2)
_INITIAL_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix='schedule-demo')
_JOB_LOCK = Lock()
_LOG = logging.getLogger(__name__)
DEFAULT_REPLAY = Path(__file__).resolve().parents[1] / 'benchmarks/cases/schedule_demo_267_replay.json.gz'
SOURCE_ORDERS = DEFAULT_REPLAY.with_name('deploy_267_orders.json')


def shift_start(day: int) -> int:
    return (day - 1) * DAY + 8 * 3600


def shift_end(day: int) -> int:
    return (day - 1) * DAY + 17 * 3600


class ReplayStop(StrictContractModel):
    location_name: str
    stop_type: Literal['PICKUP', 'DELIVERY']
    order_id: str
    arrival_time_sec: int
    departure_time_sec: int
    items_loaded: list[str]
    items_unloaded: list[str]
    placed_items: list[PlacedItem] = Field(default_factory=list)


class ReplayRoute(StrictContractModel):
    route_id: str
    vehicle_id: str
    driver_id: str
    start_time_sec: int
    end_time_sec: int
    total_driving_sec: int
    stops: list[ReplayStop]


class DemoScheduleOrder(StrictContractModel):
    id: str
    code: str
    destination: str
    window_start_sec: int
    window_end_sec: int
    package_count: int
    is_new: bool


class DemoScheduleDriver(StrictContractModel):
    id: str
    name: str


class DemoDelivery(StrictContractModel):
    order_id: str
    at_sec: int
    finished_sec: int
    package_count: int


class DemoStop(StrictContractModel):
    stop_type: Literal['PICKUP', 'DELIVERY']
    order_id: str
    location_name: str
    at_sec: int
    finished_sec: int
    package_count: int


class DemoShift(StrictContractModel):
    id: str
    driver_id: str
    start_sec: int
    end_sec: int
    total_driving_sec: int = 0
    stops: list[DemoStop] = Field(default_factory=list)
    deliveries: list[DemoDelivery]
    locked: bool
    onboard_count: int


class DemoSchedulePlan(StrictContractModel):
    shifts: list[DemoShift]


class DemoScheduleResult(StrictContractModel):
    day: int
    snapshot_id: UUID | None
    dataset_name: str
    package_count: int
    replan_candidate_count: int
    drivers: list[DemoScheduleDriver]
    orders: list[DemoScheduleOrder]
    catalog: list[DemoScheduleOrder]
    plan: DemoSchedulePlan
    completed_order_ids: list[str]


class DemoReplanRequest(StrictContractModel):
    day: int = Field(ge=2, le=5, strict=True)
    previous_snapshot_id: UUID
    owner_id: str = Field(min_length=1, max_length=128)
    added_order_ids: list[str] = Field(max_length=4)

    @model_validator(mode='after')
    def supported_orders(self):
        if len(set(self.added_order_ids)) != len(self.added_order_ids) or set(self.added_order_ids) - TEMPLATES.keys():
            raise ValueError('Chọn mã đơn phát sinh hợp lệ và không trùng nhau')
        return self


class DemoAddition(StrictContractModel):
    day: int = Field(ge=2, le=5)
    code: str


class DemoSnapshot(StrictContractModel):
    replay_version: str
    owner_id: str
    day: int
    additions: tuple[DemoAddition, ...]
    routes: tuple[ReplayRoute, ...]
    replan_candidate_count: int = 0
    applied: bool = True


@dataclass(frozen=True)
class Replay:
    request: FleetOptimizationRequest
    template_indexes: dict[str, int]
    branch: str
    version: str


def verify_manifest(routes: tuple[ReplayRoute, ...], orders: list[OrderPair]) -> None:
    expected = Counter((order.id, package.id) for order in orders for package in order.items)
    pickups = Counter((stop.order_id, package) for route in routes for stop in route.stops for package in stop.items_loaded)
    deliveries = Counter((stop.order_id, package) for route in routes for stop in route.stops for package in stop.items_unloaded)
    if expected != pickups or expected != deliveries:
        raise ValueError('Replay manifest does not match the solver request')


@lru_cache(maxsize=1)
def load_replay() -> Replay:
    filename = Path(os.environ.get('TMS_SCHEDULE_DEMO_REPLAY', str(DEFAULT_REPLAY)))
    try:
        with gzip.open(filename, 'rt', encoding='utf-8') as stream:
            data = json.load(stream)
        source = json.loads(SOURCE_ORDERS.read_text(encoding='utf-8-sig'))
        source_by_id = {order['id']: order for order in source['orders']}
        for order in data['request']['orders']:
            row = source_by_id.get(order['id'])
            if row is None or {**row, 'ordered_at_sec': order['ordered_at_sec']} != order:
                raise ValueError('The saved plan and the order file use different orders')
        # Keep the matrix's row order while taking the order facts and release
        # times directly from the source file, independent of any old plan.
        request = FleetOptimizationRequest.model_validate({
            'job_id': 'schedule-demo-267', **data['request'],
            'orders': [source_by_id[order['id']] for order in data['request']['orders']],
            'max_time_seconds': source['max_time_seconds'], 'search_time_seconds': source['search_time_seconds'],
        })
        if len(request.orders) != 267 or sum(len(order.items) for order in request.orders) != 1993:
            raise ValueError('Unexpected replay size')
        template_indexes = {code: next(index for index, order in enumerate(request.orders) if order.order_number == source)
                            for code, source in TEMPLATES.items()}
        pickup = request.orders[template_indexes[next(iter(TEMPLATES))]].pickup_location
        branches = {vehicle.crew_branch_id for vehicle in request.vehicles if vehicle.crew_branch_id and
                    (vehicle.depot.latitude, vehicle.depot.longitude) == (pickup.latitude, pickup.longitude)}
        if len(branches) != 1:
            raise ValueError('Missing crew branch for demo orders')
        return Replay(request, template_indexes, next(iter(branches)),
                      sha256(filename.read_bytes() + SOURCE_ORDERS.read_bytes()).hexdigest())
    except (OSError, KeyError, IndexError, StopIteration, TypeError, ValueError, ValidationError) as error:
        raise HTTPException(503, 'Không đọc được lịch gốc của bộ demo 267 đơn.') from error


def new_order(source: OrderPair, day: int, code: str) -> OrderPair:
    order_id = f'N{day}-{code}'
    start = shift_start(day)
    return source.model_copy(update={
        'id': order_id, 'order_number': order_id, 'source_order_id': order_id, 'source_order_number': order_id,
        'ordered_at_sec': start, 'pickup_window_start_sec': max(source.pickup_window_start_sec, start),
        'delivery_window_start_sec': max(source.delivery_window_start_sec, start),
        'items': [item.model_copy(update={'id': f'{order_id}-kien-{index + 1}', 'order_id': order_id,
                                         'order_item_id': f'{order_id}-dong-{index + 1}'}) for index, item in enumerate(source.items)],
    })


def added_orders(replay: Replay, additions: tuple[DemoAddition, ...]) -> list[OrderPair]:
    return [new_order(replay.request.orders[replay.template_indexes[item.code]], item.day, item.code) for item in additions]


def project_route(route: OptimizedRoute) -> ReplayRoute:
    step_states = route.spatial_validation.step_states if route.spatial_validation else []
    stops = []
    for index, stop in enumerate(route.stops):
        placed = list(step_states[index].placed_items) if index < len(step_states) else []
        stops.append(ReplayStop(
            location_name=stop.location_name,
            stop_type=stop.stop_type,
            order_id=stop.order_id,
            arrival_time_sec=stop.arrival_time_sec,
            departure_time_sec=stop.departure_time_sec,
            items_loaded=list(stop.items_loaded),
            items_unloaded=list(stop.items_unloaded),
            placed_items=placed,
        ))
    return ReplayRoute(
        route_id=route.route_id,
        vehicle_id=route.vehicle_id,
        driver_id=route.driver_id,
        start_time_sec=route.start_time_sec,
        end_time_sec=route.end_time_sec,
        total_driving_sec=route.total_driving_sec,
        stops=stops,
    )


def _vehicle_floor(vehicle) -> VehicleFloor:
    return VehicleFloor(
        id=vehicle.id,
        plate_number=vehicle.plate_number,
        length_cm=vehicle.length_cm,
        width_cm=vehicle.width_cm,
        height_cm=vehicle.height_cm,
        door_width_cm=vehicle.door_width_cm,
        payload_limit_kg=vehicle.payload_limit_kg,
    )


def _extract_onboard_nodes_after_prefix(
    route: ReplayRoute,
    prefix_len: int,
    vehicle,
    items_by_id: dict[str, CargoItem],
    stacking: DemoStackingPolicy | None,
) -> dict[str, _PlacedNode] | None:
    """Return exact frozen 3D placements of onboard cargo right after prefix_stops (never shifting cargo)."""
    prefix = route.stops[:prefix_len]
    onboard_ids = {p for s in prefix for p in s.items_loaded} - {p for s in prefix for p in s.items_unloaded}
    if not onboard_ids:
        return {}
    anchor_stop = prefix[-1]
    raw_placed = anchor_stop.placed_items
    if not raw_placed or {p.item_id for p in raw_placed} != onboard_ids:
        vf = _vehicle_floor(vehicle)
        validator = SpatialValidator(vf)
        actions = [
            StopAction(
                stop_id=f's-{i}',
                sequence=i + 1,
                stop_type=stop.stop_type,
                address=stop.location_name,
                items_to_load=[items_by_id[pid] for pid in stop.items_loaded],
                items_to_unload=list(stop.items_unloaded),
            )
            for i, stop in enumerate(route.stops)
        ]
        res = validate_unequal_stacked_stops(stacking, vf, actions, validator) if stacking else validator.validate_plan(actions)
        if not res.is_valid or len(res.step_states) < prefix_len:
            return None
        raw_placed = res.step_states[prefix_len - 1].placed_items
        if {p.item_id for p in raw_placed} != onboard_ids:
            return None
    entries = [
        PlacedOnboardItem(
            item=items_by_id[p.item_id],
            x=p.x,
            y=p.y,
            z=p.z,
            placed_length_cm=p.length_cm,
            placed_width_cm=p.width_cm,
            placed_height_cm=p.height_cm,
            support_item_id=p.support_item_id,
        )
        for p in raw_placed
        if p.item_id in items_by_id
    ]
    if len(entries) != len(onboard_ids):
        return None
    return _build_placed_nodes(entries)


def _validate_suffix_with_frozen_onboard(
    vehicle,
    stacking: DemoStackingPolicy | None,
    frozen_nodes: dict[str, _PlacedNode],
    suffix_stops: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]],
    items_by_id: dict[str, CargoItem],
    deadline: float | None = None,
) -> tuple[bool, list[list[PlacedItem]]]:
    """Validate a post-A1 stop suffix without EVER shifting already-onboard 3D cargo."""
    vf = _vehicle_floor(vehicle)
    validator = SpatialValidator(vf)
    unload_step: dict[str, int] = {}
    for step_idx, (_, _, _, unloaded) in enumerate(suffix_stops, start=1):
        for pid in unloaded:
            unload_step[pid] = step_idx
    max_step = len(suffix_stops) + 1
    current = dict(frozen_nodes)
    step_placements: list[list[PlacedItem]] = []
    for step_idx, (stop_type, _, loaded, unloaded) in enumerate(suffix_stops, start=1):
        if deadline is not None and monotonic() > deadline:
            return False, []
        if stop_type == 'PICKUP' and loaded:
            if len(loaded) > 15:
                return False, []
            new_items = [items_by_id[pid] for pid in loaded]
            placed = _try_place_unpicked_items(
                validator, vf, stacking, current, new_items, unload_step, max_step, max(unload_step.values(), default=max_step)
            )
            if placed is None:
                return False, []
            current = placed
        elif stop_type == 'DELIVERY' and unloaded:
            ok, sequence, _ = _try_unload_stop_items(validator, current, unloaded, deadline=deadline)
            if not ok:
                return False, []
            for pid in sequence:
                del current[pid]
        step_placements.append([node.placed for node in current.values()])
    if current:
        return False, []
    return True, step_placements


def _simulate_full_route(
    original: FleetOptimizationRequest,
    vehicle,
    vehicle_index: int,
    stop_specs: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]],
    order_by_id: dict[str, OrderPair],
    order_node_index_by_id: dict[str, int],
    initial_start_sec: int,
    initial_weekly_driving_sec: int = 0,
):
    scheduled_inputs: list[ScheduledStop] = []
    for seq, (stop_type, order_id, loaded, unloaded) in enumerate(stop_specs, start=1):
        order = order_by_id[order_id]
        loc = order.pickup_location if stop_type == 'PICKUP' else order.delivery_location
        scheduled_inputs.append(ScheduledStop(
            sequence=seq,
            location_id=loc.id,
            location_name=loc.name,
            latitude=loc.latitude,
            longitude=loc.longitude,
            stop_type=stop_type,
            order_id=order_id,
            arrival_time_sec=initial_start_sec,
            departure_time_sec=initial_start_sec,
            items_loaded=loaded,
            items_unloaded=unloaded,
        ))

    def resolve_node(stop: ScheduledStop) -> int | None:
        base = order_node_index_by_id.get(stop.order_id)
        if base is None:
            return None
        return base + (0 if stop.stop_type == 'PICKUP' else 1)

    return schedule_route_timeline(
        vehicle=vehicle,
        vehicle_index=vehicle_index,
        stops=scheduled_inputs,
        order_by_id=order_by_id,
        distance_matrix=original.distance_matrix_meters,
        duration_matrix=original.duration_matrix_seconds,
        stop_node_resolver=resolve_node,
        end_node_index=vehicle_index,
        rest_policy=original.policy.driving_rest_policy,
        apply_jit_start=False,
        initial_start_sec=initial_start_sec,
        initial_rest_state=DriverRestState(total_driving_sec=initial_weekly_driving_sec),
    )


def _optimize_active_onboard_routes(
    replay: Replay,
    routes: list[ReplayRoute],
    day: int,
    new_orders_list: list[OrderPair],
    order_by_id: dict[str, OrderPair],
    order_node_index_by_id: dict[str, int],
    items_by_id: dict[str, CargoItem],
) -> tuple[list[ReplayRoute], set[str]]:
    """Stage 1: Re-optimize active multi-day trips AFTER locked A1 while keeping onboard A,B,C fixed in 3D.

    - Preserves all past stops (<= checkpoint) and the committed next stop A1 identically.
    - Never shifts or repacks onboard cargo A, B, C.
    - Can insert a new order D after A1 (including while A, B, C remain onboard) ONLY if 3D non-shifting
      placement + unobstructed unload + Vietnam driving/rest + time windows all pass AND detour is cheaper
      than dispatching a fresh depot vehicle.
    - Can also 2-opt reorder pure post-A1 delivery stops if strictly shorter and 3D/time valid.
    """
    original = replay.request
    checkpoint = (day - 1) * DAY
    vehicles_by_id = {v.id: v for v in original.vehicles}
    vehicle_idx_by_id = {v.id: i for i, v in enumerate(original.vehicles)}
    updated_routes = list(routes)
    absorbed_new_ids: set[str] = set()

    # Precompute standalone depot roundtrip distance for each new order (to judge detour savings)
    branch_vehicle_idx = next(
        (i for i, v in enumerate(original.vehicles) if v.crew_branch_id == replay.branch),
        0,
    )
    standalone_dist_m: dict[str, float] = {}
    for order in new_orders_list:
        p_node = order_node_index_by_id[order.id]
        d_node = p_node + 1
        standalone_dist_m[order.id] = float(
            original.distance_matrix_meters[branch_vehicle_idx][p_node]
            + original.distance_matrix_meters[p_node][d_node]
            + original.distance_matrix_meters[d_node][branch_vehicle_idx]
        )

    stage1_deadline = monotonic() + 3.0
    dist_mat = original.distance_matrix_meters

    def spec_node(spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]) -> int:
        return order_node_index_by_id[spec[1]] + (0 if spec[0] == 'PICKUP' else 1)

    for r_idx, route in enumerate(updated_routes):
        if monotonic() > stage1_deadline:
            break
        if not (route.start_time_sec < checkpoint < route.end_time_sec):
            continue
        vehicle = vehicles_by_id.get(route.route_id)
        if vehicle is None:
            continue
        v_idx = vehicle_idx_by_id[route.route_id]
        past = [s for s in route.stops if s.departure_time_sec <= checkpoint]
        rem = [s for s in route.stops if s.departure_time_sec > checkpoint]
        if len(rem) <= 1:
            continue
        prefix_len = len(past) + 1  # past + locked A1
        prefix_stops = route.stops[:prefix_len]
        suffix_stops = route.stops[prefix_len:]
        onboard_at_a1 = {p for s in prefix_stops for p in s.items_loaded} - {p for s in prefix_stops for p in s.items_unloaded}
        if not onboard_at_a1:
            continue  # Handled by Stage 2 full fleet continuation solver!

        prefix_specs: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]] = [
            (s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in prefix_stops
        ]
        current_suffix_specs: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]] = [
            (s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in suffix_stops
        ]
        # Lazy frozen-3D extraction: only reconstruct Day-1 3D placements if a detour/swap candidate passes O(1) filter
        frozen_nodes_cache: list[dict[str, _PlacedNode] | None] = []

        def get_frozen_nodes() -> dict[str, _PlacedNode] | None:
            if not frozen_nodes_cache:
                frozen_nodes_cache.append(
                    _extract_onboard_nodes_after_prefix(route, prefix_len, vehicle, items_by_id, original.demo_stacking)
                )
            return frozen_nodes_cache[0]

        baseline_sim = None
        current_dist_m = 0.0
        route_changed = False
        best_sim = None
        best_suffix_placements: list[list[PlacedItem]] | None = None

        def ensure_baseline() -> bool:
            nonlocal baseline_sim, current_dist_m, best_sim
            if baseline_sim is not None:
                return baseline_sim.feasible
            baseline_sim = _simulate_full_route(
                original, vehicle, v_idx, prefix_specs + current_suffix_specs,
                order_by_id, order_node_index_by_id, route.start_time_sec,
            )
            if baseline_sim.feasible:
                current_dist_m = baseline_sim.total_distance_meters
                best_sim = baseline_sim
            return baseline_sim.feasible

        # 1) Try inserting compatible new orders D after A1 without shifting A, B, C (O(1) detour pre-filter!)
        for order_d in new_orders_list:
            if monotonic() > stage1_deadline:
                break
            if order_d.id in absorbed_new_ids or len(order_d.items) > 15:
                continue
            if not is_order_compatible_with_vehicle_and_warehouses(order_d, vehicle):
                continue
            pickup_spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]] = (
                'PICKUP', order_d.id, [it.id for it in order_d.items], []
            )
            delivery_spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]] = (
                'DELIVERY', order_d.id, [], [it.id for it in order_d.items]
            )
            p_node = order_node_index_by_id[order_d.id]
            d_node = p_node + 1
            max_detour = standalone_dist_m[order_d.id] * 0.85
            chain_nodes = [spec_node(prefix_specs[-1])] + [spec_node(s) for s in current_suffix_specs] + [v_idx]
            n_suf = len(current_suffix_specs)

            # Fast O(1) triangle-inequality candidate ranking
            ranked_pairs: list[tuple[float, int, int]] = []
            for p_pos in range(n_suf + 1):
                prev_p, next_p = chain_nodes[p_pos], chain_nodes[p_pos + 1]
                p_detour_adj = float(dist_mat[prev_p][p_node] + dist_mat[p_node][d_node] + dist_mat[d_node][next_p] - dist_mat[prev_p][next_p])
                if p_detour_adj < max_detour:
                    ranked_pairs.append((p_detour_adj, p_pos, p_pos))
                p_detour_split = float(dist_mat[prev_p][p_node] + dist_mat[p_node][next_p] - dist_mat[prev_p][next_p])
                if p_detour_split >= max_detour:
                    continue
                for d_pos in range(p_pos + 1, n_suf + 1):
                    prev_d, next_d = chain_nodes[d_pos], chain_nodes[d_pos + 1]
                    d_detour = float(dist_mat[prev_d][d_node] + dist_mat[d_node][next_d] - dist_mat[prev_d][next_d])
                    est = p_detour_split + d_detour
                    if est < max_detour:
                        ranked_pairs.append((est, p_pos, d_pos))

            if not ranked_pairs:
                continue
            if not ensure_baseline():
                break
            frozen_nodes = get_frozen_nodes()
            if frozen_nodes is None:
                break

            ranked_pairs.sort()
            best_insertion = None
            for _, p_pos, d_pos in ranked_pairs[:4]:
                if monotonic() > stage1_deadline:
                    break
                cand_suf = list(current_suffix_specs)
                cand_suf.insert(p_pos, pickup_spec)
                cand_suf.insert(d_pos + 1, delivery_spec)
                sim = _simulate_full_route(
                    original, vehicle, v_idx, prefix_specs + cand_suf,
                    order_by_id, order_node_index_by_id, route.start_time_sec,
                )
                if not sim.feasible:
                    continue
                if any(
                    sim.scheduled_stops[i].arrival_time_sec != prefix_stops[i].arrival_time_sec
                    or sim.scheduled_stops[i].departure_time_sec != prefix_stops[i].departure_time_sec
                    for i in range(prefix_len)
                ):
                    continue
                detour_m = sim.total_distance_meters - current_dist_m
                if detour_m >= max_detour:
                    continue
                if route_stops_have_cargo_conflict(sim.scheduled_stops, order_by_id):
                    continue
                ok_3d, placements_3d = _validate_suffix_with_frozen_onboard(
                    vehicle, original.demo_stacking, frozen_nodes, cand_suf, items_by_id,
                    deadline=min(stage1_deadline, monotonic() + 0.5),
                )
                if not ok_3d:
                    continue
                best_insertion = (detour_m, cand_suf, sim, placements_3d)
                break
            if best_insertion is not None:
                _, current_suffix_specs, best_sim, best_suffix_placements = best_insertion
                current_dist_m = best_sim.total_distance_meters
                absorbed_new_ids.add(order_d.id)
                route_changed = True

        # 2) Also check 2-opt swap on pure consecutive onboard deliveries right after A1 (O(1) distance pre-check!)
        pure_deliv_end = 0
        while pure_deliv_end < len(current_suffix_specs) and current_suffix_specs[pure_deliv_end][0] == 'DELIVERY':
            pure_deliv_end += 1
        if pure_deliv_end >= 2 and monotonic() <= stage1_deadline:
            chain_nodes = [spec_node(prefix_specs[-1])] + [spec_node(s) for s in current_suffix_specs] + [v_idx]
            for left in range(pure_deliv_end - 1):
                for right in range(left + 1, pure_deliv_end):
                    if monotonic() > stage1_deadline:
                        break
                    cand_chain = list(chain_nodes)
                    cand_chain[left + 1], cand_chain[right + 1] = cand_chain[right + 1], cand_chain[left + 1]
                    old_d = sum(float(dist_mat[chain_nodes[i]][chain_nodes[i + 1]]) for i in range(len(chain_nodes) - 1))
                    new_d = sum(float(dist_mat[cand_chain[i]][cand_chain[i + 1]]) for i in range(len(cand_chain) - 1))
                    if new_d >= old_d - 100.0:
                        continue
                    if not ensure_baseline():
                        break
                    frozen_nodes = get_frozen_nodes()
                    if frozen_nodes is None:
                        break
                    cand_suf = list(current_suffix_specs)
                    cand_suf[left], cand_suf[right] = cand_suf[right], cand_suf[left]
                    sim = _simulate_full_route(
                        original, vehicle, v_idx, prefix_specs + cand_suf,
                        order_by_id, order_node_index_by_id, route.start_time_sec,
                    )
                    if not sim.feasible or sim.total_distance_meters >= current_dist_m - 100.0:
                        continue
                    if any(
                        sim.scheduled_stops[i].arrival_time_sec != prefix_stops[i].arrival_time_sec
                        or sim.scheduled_stops[i].departure_time_sec != prefix_stops[i].departure_time_sec
                        for i in range(prefix_len)
                    ):
                        continue
                    ok_3d, placements_3d = _validate_suffix_with_frozen_onboard(
                        vehicle, original.demo_stacking, frozen_nodes, cand_suf, items_by_id,
                        deadline=min(stage1_deadline, monotonic() + 0.5),
                    )
                    if ok_3d:
                        current_suffix_specs = cand_suf
                        current_dist_m = sim.total_distance_meters
                        best_sim = sim
                        best_suffix_placements = placements_3d
                        route_changed = True
                        chain_nodes = cand_chain

        if route_changed and best_sim is not None and best_suffix_placements is not None:
            new_stops = list(prefix_stops)
            for idx_s, sim_stop in enumerate(best_sim.scheduled_stops[prefix_len:]):
                new_stops.append(ReplayStop(
                    location_name=sim_stop.location_name,
                    stop_type=sim_stop.stop_type,
                    order_id=sim_stop.order_id,
                    arrival_time_sec=sim_stop.arrival_time_sec,
                    departure_time_sec=sim_stop.departure_time_sec,
                    items_loaded=list(sim_stop.items_loaded),
                    items_unloaded=list(sim_stop.items_unloaded),
                    placed_items=best_suffix_placements[idx_s],
                ))
            updated_routes[r_idx] = ReplayRoute(
                route_id=route.route_id,
                vehicle_id=route.vehicle_id,
                driver_id=route.driver_id,
                start_time_sec=route.start_time_sec,
                end_time_sec=best_sim.route_end_sec,
                total_driving_sec=best_sim.total_driving_sec,
                stops=new_stops,
            )

    return updated_routes, absorbed_new_ids


def _find_a1_empty_split(route: ReplayRoute, checkpoint: int) -> tuple[list[ReplayStop], list[ReplayStop]] | None:
    """Split an active multi-day route immediately after committed stop A1 when onboard cargo empties at A1."""
    past = [s for s in route.stops if s.departure_time_sec <= checkpoint]
    rem = [s for s in route.stops if s.departure_time_sec > checkpoint]
    if len(rem) <= 1:
        return None
    prefix = past + [rem[0]]
    suffix = rem[1:]
    onboard = {p for s in prefix for p in s.items_loaded} - {p for s in prefix for p in s.items_unloaded}
    if onboard:
        return None
    if {s.order_id for s in prefix} & {s.order_id for s in suffix}:
        return None
    return prefix, suffix


def eligible_routes(replay: Replay, routes: tuple[ReplayRoute, ...], day: int) -> tuple[tuple[ReplayRoute, ...], tuple[ReplayRoute, ...]]:
    vehicles = {vehicle.id: vehicle for vehicle in replay.request.vehicles}
    candidate_ids = {index for index, route in enumerate(routes) if route.start_time_sec >= shift_start(day)
                     and route.end_time_sec <= shift_end(day) and vehicles[route.route_id].crew_branch_id == replay.branch}
    while candidate_ids:
        fixed_orders = {stop.order_id for index, route in enumerate(routes) if index not in candidate_ids for stop in route.stops}
        eligible = {index for index in candidate_ids if all(stop.order_id not in fixed_orders for stop in routes[index].stops)}
        if eligible == candidate_ids:
            break
        candidate_ids = eligible
    return (tuple(route for index, route in enumerate(routes) if index in candidate_ids),
            tuple(route for index, route in enumerate(routes) if index not in candidate_ids))


def _solve_rolling_horizon_pool(
    replay: Replay,
    routes: list[ReplayRoute],
    day: int,
    order_catalog: list[OrderPair],
    order_indexes: list[int],
    remaining_new_ids: set[str],
    broad_multi_day: bool,
) -> tuple[tuple[ReplayRoute, ...], int] | None:
    """Run MultiStartFleetOptimizer over released post-A1 suffixes + future routes + remaining new orders."""
    original = replay.request
    checkpoint = (day - 1) * DAY
    start_of_shift, end_of_shift = shift_start(day), shift_end(day)
    vehicles_by_id = {v.id: v for v in original.vehicles}
    vehicle_idx_by_id = {v.id: i for i, v in enumerate(original.vehicles)}
    order_idx_by_id = {o.id: idx for idx, o in zip(order_indexes, order_catalog)}
    order_by_id = {o.id: o for o in order_catalog}
    drivers_by_source: dict[str, list] = defaultdict(list)
    for d in original.drivers:
        drivers_by_source[d.source_driver_id or d.id].append(d)

    active_splits: dict[int, tuple[list[ReplayStop], list[ReplayStop]]] = {}
    future_ids: set[int] = set()
    for idx, route in enumerate(routes):
        v = vehicles_by_id.get(route.route_id)
        if v is None or v.crew_branch_id != replay.branch:
            continue
        if broad_multi_day:
            if route.start_time_sec >= checkpoint:
                future_ids.add(idx)
            elif route.start_time_sec < checkpoint < route.end_time_sec:
                split = _find_a1_empty_split(route, checkpoint)
                if split is not None:
                    active_splits[idx] = split
        else:
            if route.start_time_sec >= start_of_shift and route.end_time_sec <= end_of_shift:
                future_ids.add(idx)

    while True:
        fixed_orders: set[str] = set()
        for idx, route in enumerate(routes):
            if idx in future_ids:
                continue
            kept_stops = active_splits[idx][0] if idx in active_splits else route.stops
            for stop in kept_stops:
                fixed_orders.add(stop.order_id)
        new_future = {idx for idx in future_ids if all(s.order_id not in fixed_orders for s in routes[idx].stops)}
        new_splits = {idx: sp for idx, sp in active_splits.items() if all(s.order_id not in fixed_orders for s in sp[1])}
        if new_future == future_ids and set(new_splits) == set(active_splits):
            break
        future_ids, active_splits = new_future, new_splits

    released_order_ids: set[str] = set()
    for idx in future_ids:
        released_order_ids.update(s.order_id for s in routes[idx].stops)
    for _, suf in active_splits.values():
        released_order_ids.update(s.order_id for s in suf)

    target_ids = released_order_ids | remaining_new_ids
    if not target_ids:
        return tuple(routes), 0

    order_inputs = [(idx, o) for idx, o in zip(order_indexes, order_catalog) if o.id in target_ids]
    orders = [o for _, o in order_inputs]

    fixed_routes = [route for idx, route in enumerate(routes) if idx not in future_ids and idx not in active_splits]
    vehicle_busy: dict[str, list[ReplayRoute]] = defaultdict(list)
    driver_busy: dict[str, list[ReplayRoute]] = defaultdict(list)
    for route in fixed_routes:
        vehicle_busy[route.vehicle_id].append(route)
        driver_busy[route.driver_id].append(route)

    rest = original.policy.driving_rest_policy
    gap = rest.min_inter_trip_rest_sec if rest and rest.enabled else 0
    driver_weeks = {(d.source_driver_id or d.id, d.service_day_index): d.calendar_week_index for d in original.drivers}

    def stop_node_index(stop: ReplayStop) -> int:
        oi = order_idx_by_id[stop.order_id]
        return len(original.vehicles) + 2 * oi + (0 if stop.stop_type == 'PICKUP' else 1)

    def stop_location(stop: ReplayStop):
        o = order_by_id[stop.order_id]
        return o.pickup_location if stop.stop_type == 'PICKUP' else o.delivery_location

    vehicles = []
    vehicle_nodes: list[int] = []
    drivers = []
    cont_vehicle_ids: set[str] = set()
    cont_driver_ids: set[str] = set()
    cont_meta: dict[str, tuple[ReplayRoute, list[ReplayStop], int, int]] = {}
    extra_end_nodes: dict[str, int] = {}

    for idx, (prefix, _) in active_splits.items():
        route = routes[idx]
        orig_v = vehicles_by_id[route.route_id]
        orig_v_idx = vehicle_idx_by_id[route.route_id]
        phys_v = orig_v.source_vehicle_id or orig_v.id
        phys_d = route.driver_id
        cont_vehicle_ids.add(phys_v)
        cont_driver_ids.add(phys_d)
        anchor = prefix[-1]
        anchor_day_idx = max(day - 1, anchor.departure_time_sec // DAY)
        cont_branch = f'cont:{phys_d}'
        prev_n = orig_v_idx
        prefix_drive = 0
        for s in prefix:
            sn = stop_node_index(s)
            prefix_drive += int(original.duration_matrix_seconds[prev_n][sn])
            prev_n = sn
        prefix_drive = min(prefix_drive, route.total_driving_sec)
        cont_vid = f'{orig_v.id}::cont:{day}'
        cont_v = orig_v.model_copy(update={
            'id': cont_vid,
            'source_vehicle_id': phys_v,
            'crew_branch_id': cont_branch,
            'service_day_index': anchor_day_idx,
            'available_start_sec': anchor.departure_time_sec,
            'available_end_sec': max(orig_v.available_end_sec, route.end_time_sec + DAY),
            'depot': stop_location(anchor),
            'end_depot': orig_v.depot,
            'return_to_depot': True,
            'fixed_operating_cost_vnd': 0,
        })
        vehicles.append(cont_v)
        vehicle_nodes.append(stop_node_index(anchor))
        extra_end_nodes[cont_vid] = orig_v_idx
        cont_meta[cont_vid] = (route, prefix, prefix_drive, orig_v_idx)

        base_d = next((d for d in drivers_by_source[phys_d] if d.service_day_index == anchor_day_idx), drivers_by_source[phys_d][0])
        reserved_drive = prefix_drive + sum(
            fr.total_driving_sec for fr in driver_busy[phys_d]
            if driver_weeks.get((phys_d, fr.start_time_sec // DAY)) == base_d.calendar_week_index
        )
        drivers.append(base_d.model_copy(update={
            'id': f'{phys_d}::cont:{day}',
            'source_driver_id': phys_d,
            'crew_branch_id': cont_branch,
            'service_day_index': anchor_day_idx,
            'allows_overnight': True,
            'available_end_sec': None,
            'trip_base_pay_vnd': 0,
            'initial_weekly_driving_sec': base_d.initial_weekly_driving_sec + reserved_drive,
        }))

    if broad_multi_day:
        max_horizon_day = max(
            day - 1,
            *(routes[idx].start_time_sec // DAY for idx in future_ids),
            *(pre[-1].departure_time_sec // DAY for pre, _ in active_splits.values()),
        )
        for vi, v in enumerate(original.vehicles):
            if v.crew_branch_id != replay.branch or not (day - 1 <= v.service_day_index <= max_horizon_day):
                continue
            phys_v = v.source_vehicle_id or v.id
            if phys_v in cont_vehicle_ids:
                continue
            s0 = max(v.service_day_index * DAY + 8 * 3600, v.available_start_sec)
            if any(fr.end_time_sec > s0 and fr.start_time_sec < v.available_end_sec for fr in vehicle_busy[phys_v]):
                continue
            vehicles.append(v.model_copy(update={'available_start_sec': s0}))
            vehicle_nodes.append(vi)

        for d in original.drivers:
            if d.crew_branch_id != replay.branch or not (day - 1 <= d.service_day_index <= max_horizon_day):
                continue
            phys_d = d.source_driver_id or d.id
            if phys_d in cont_driver_ids:
                continue
            s0 = d.service_day_index * DAY + 8 * 3600
            busy = driver_busy[phys_d]
            if any(fr.end_time_sec + gap > s0 and fr.start_time_sec - gap < (d.available_end_sec or s0 + 4 * DAY) for fr in busy):
                continue
            reserved_drive = sum(
                fr.total_driving_sec for fr in busy
                if driver_weeks.get((phys_d, fr.start_time_sec // DAY)) == d.calendar_week_index
            )
            drivers.append(d.model_copy(update={'initial_weekly_driving_sec': d.initial_weekly_driving_sec + reserved_drive}))
    else:
        def available_end(available: int, busy: list[ReplayRoute], min_gap: int) -> int:
            end = min(end_of_shift, available)
            for fr in busy:
                if fr.end_time_sec + min_gap <= start_of_shift:
                    continue
                end = min(end, fr.start_time_sec - min_gap)
            return end

        for vi, v in enumerate(original.vehicles):
            if v.crew_branch_id != replay.branch or v.service_day_index != day - 1:
                continue
            end = available_end(v.available_end_sec, vehicle_busy[v.source_vehicle_id or v.id], 0)
            start = max(start_of_shift, v.available_start_sec)
            if end > start:
                vehicle_nodes.append(vi)
                vehicles.append(v.model_copy(update={'available_start_sec': start, 'available_end_sec': end}))

        for d in original.drivers:
            if d.crew_branch_id != replay.branch or d.service_day_index != day - 1:
                continue
            phys_d = d.source_driver_id or d.id
            busy = driver_busy[phys_d]
            end = available_end(d.available_end_sec or end_of_shift, busy, gap)
            if end <= start_of_shift:
                continue
            reserved_drive = sum(
                fr.total_driving_sec for fr in busy
                if driver_weeks.get((phys_d, fr.start_time_sec // DAY)) == d.calendar_week_index
            )
            drivers.append(d.model_copy(update={
                'available_end_sec': end,
                'allows_overnight': False,
                'initial_weekly_driving_sec': d.initial_weekly_driving_sec + reserved_drive,
            }))

    if not vehicles or not drivers:
        return None

    known_keys: set[str] = set()
    known_coords: set[tuple[float, float]] = set()
    for v in vehicles:
        for k in (v.depot.id, v.depot.source_location_id, v.depot.warehouse_location_id):
            if k:
                known_keys.add(k)
        known_coords.add((round(v.depot.latitude, 6), round(v.depot.longitude, 6)))
    for o in orders:
        for loc in (o.pickup_location, o.delivery_location):
            for k in (loc.id, loc.source_location_id, loc.warehouse_location_id):
                if k:
                    known_keys.add(k)
            known_coords.add((round(loc.latitude, 6), round(loc.longitude, 6)))

    extra_nodes: list[int] = []
    seen_extra: set[str] = set()
    for v in vehicles:
        if v.end_depot is None:
            continue
        key = v.end_depot.warehouse_location_id or v.end_depot.source_location_id or v.end_depot.id
        end_keys = {k for k in (v.end_depot.id, v.end_depot.source_location_id, v.end_depot.warehouse_location_id) if k}
        coord = (round(v.end_depot.latitude, 6), round(v.end_depot.longitude, 6))
        if not (end_keys & known_keys) and coord not in known_coords and key not in seen_extra:
            seen_extra.add(key)
            extra_nodes.append(extra_end_nodes[v.id])

    nodes = (
        vehicle_nodes
        + [node for oi, _ in order_inputs for node in (len(original.vehicles) + 2 * oi, len(original.vehicles) + 2 * oi + 1)]
        + extra_nodes
    )
    request = FleetOptimizationRequest.model_validate({
        'job_id': f'schedule-demo-{uuid4()}',
        'orders': orders,
        'vehicles': vehicles,
        'drivers': drivers,
        'policy': original.policy,
        'demo_stacking': original.demo_stacking,
        'calendar_work_minutes_by_day': original.calendar_work_minutes_by_day,
        'max_time_seconds': 20 if broad_multi_day else 12,
        'search_time_seconds': 14 if broad_multi_day else 8,
        'hybrid_seed_count': 1,
        **original.matrix_payload_for_nodes(nodes),
    })
    if not _SOLVER_SLOTS.acquire(blocking=False):
        raise HTTPException(429, 'Demo đang bận chạy tối ưu. Vui lòng thử lại.')
    try:
        batch = MultiStartFleetOptimizer(request).solve(max_candidates=1)
    finally:
        _SOLVER_SLOTS.release()

    if not batch.candidates:
        return None
    plan = batch.candidates[0].result
    if plan.status != 'SUCCESS' or plan.unassigned_orders or any(not route.spatial_validation.is_valid for route in plan.routes):
        return None

    projected = [project_route(route) for route in plan.routes]
    verify_manifest(tuple(projected), orders)

    # Stitch continuation routes back onto their locked past + A1 prefixes
    final_routes: list[ReplayRoute] = list(fixed_routes)
    used_cont_ids: set[str] = set()
    for p_route in projected:
        if p_route.route_id in cont_meta:
            old_route, prefix, prefix_drive, _ = cont_meta[p_route.route_id]
            used_cont_ids.add(p_route.route_id)
            final_routes.append(ReplayRoute(
                route_id=old_route.route_id,
                vehicle_id=old_route.vehicle_id,
                driver_id=old_route.driver_id,
                start_time_sec=old_route.start_time_sec,
                end_time_sec=max(prefix[-1].departure_time_sec, p_route.end_time_sec),
                total_driving_sec=prefix_drive + p_route.total_driving_sec,
                stops=list(prefix) + list(p_route.stops),
            ))
        else:
            final_routes.append(p_route)

    # Unused continuation vehicles finish cleanly after locked A1 and return to home depot
    for cont_vid, (old_route, prefix, prefix_drive, orig_v_idx) in cont_meta.items():
        if cont_vid in used_cont_ids:
            continue
        anchor = prefix[-1]
        return_dur = int(original.duration_matrix_seconds[stop_node_index(anchor)][orig_v_idx])
        final_routes.append(ReplayRoute(
            route_id=old_route.route_id,
            vehicle_id=old_route.vehicle_id,
            driver_id=old_route.driver_id,
            start_time_sec=old_route.start_time_sec,
            end_time_sec=anchor.departure_time_sec + max(0, return_dur),
            total_driving_sec=prefix_drive + max(0, return_dur),
            stops=list(prefix),
        ))

    verify_manifest(tuple(final_routes), order_catalog)
    return tuple(final_routes), len(released_order_ids)


def replan(replay: Replay, previous: DemoSnapshot, day: int, additions: tuple[DemoAddition, ...]) -> DemoSnapshot:
    original = replay.request
    all_additions = previous.additions + additions
    updated_snapshot = {'day': day, 'additions': all_additions, 'replan_candidate_count': 0}
    if not additions:
        return previous.model_copy(update=updated_snapshot)

    order_catalog = original.orders + added_orders(replay, all_additions)
    order_indexes = list(range(len(original.orders))) + [replay.template_indexes[item.code] for item in all_additions]
    order_by_id = {o.id: o for o in order_catalog}
    order_node_index_by_id = {o.id: len(original.vehicles) + 2 * idx for idx, o in zip(order_indexes, order_catalog)}
    items_by_id = {it.id: it for o in order_catalog for it in o.items}
    new_ids = {f'N{item.day}-{item.code}' for item in additions}
    new_orders_list = [order_by_id[oid] for oid in sorted(new_ids)]

    # Stage 1: Re-optimize active multi-day trips that still carry onboard A,B,C after A1 (zero shifting of A,B,C)
    stage1_routes, absorbed_new_ids = _optimize_active_onboard_routes(
        replay, list(previous.routes), day, new_orders_list, order_by_id, order_node_index_by_id, items_by_id
    )
    remaining_new_ids = new_ids - absorbed_new_ids

    # Stage 2: Full rolling-horizon optimization (post-A1 empty suffixes + all future multi-day branch routes + remaining new orders)
    solved = _solve_rolling_horizon_pool(
        replay, stage1_routes, day, order_catalog, order_indexes, remaining_new_ids, broad_multi_day=True
    )
    if solved is None:
        # Fallback to same-day branch pool if broad multi-day search hits time budget
        solved = _solve_rolling_horizon_pool(
            replay, stage1_routes, day, order_catalog, order_indexes, remaining_new_ids, broad_multi_day=False
        )
    if solved is None:
        raise HTTPException(409, 'Chưa tìm được lịch giao đủ cho các đơn phát sinh đã chọn.')

    final_routes, replan_count = solved
    return previous.model_copy(update={**updated_snapshot, 'routes': final_routes, 'replan_candidate_count': replan_count})


def to_schedule(routes: tuple[ReplayRoute, ...], checkpoint: int) -> DemoSchedulePlan:
    shifts = []
    for route in routes:
        completed_stops = [stop for stop in route.stops if stop.departure_time_sec <= checkpoint]
        loaded = {package for stop in completed_stops for package in stop.items_loaded}
        loaded.difference_update(package for stop in completed_stops for package in stop.items_unloaded)
        stops = [
            DemoStop(
                stop_type=stop.stop_type,
                order_id=stop.order_id,
                location_name=stop.location_name,
                at_sec=stop.arrival_time_sec,
                finished_sec=stop.departure_time_sec,
                package_count=len(stop.items_loaded) if stop.stop_type == 'PICKUP' else len(stop.items_unloaded),
            )
            for stop in route.stops
            if stop.items_loaded or stop.items_unloaded
        ]
        deliveries = [DemoDelivery(order_id=stop.order_id, at_sec=stop.arrival_time_sec, finished_sec=stop.departure_time_sec,
                                   package_count=len(stop.items_unloaded)) for stop in route.stops if stop.items_unloaded]
        locked = route.start_time_sec < checkpoint < route.end_time_sec
        shifts.append(DemoShift(id=f'{route.route_id}-{route.start_time_sec}-{route.driver_id}', driver_id=route.driver_id,
                                start_sec=route.start_time_sec, end_sec=route.end_time_sec,
                                total_driving_sec=route.total_driving_sec, stops=stops, deliveries=deliveries,
                                locked=locked, onboard_count=len(loaded) if locked else 0))
    return DemoSchedulePlan(shifts=sorted(shifts, key=lambda shift: (shift.start_sec, shift.driver_id)))


def snapshot_path(snapshot_id: UUID) -> Path:
    directory = Path(os.environ.get('TMS_SCHEDULE_DEMO_SESSION_DIR', str(Path(tempfile.gettempdir()) / 'tms-schedule-demo-v4')))
    return directory / f'{snapshot_id}.json.gz'


def read_snapshot(snapshot_id: UUID, owner_id: str, replay: Replay) -> DemoSnapshot | None:
    try:
        with gzip.open(snapshot_path(snapshot_id), 'rb') as stream:
            snapshot = DemoSnapshot.model_validate_json(stream.read())
    except FileNotFoundError:
        return None
    except (OSError, ValidationError) as error:
        raise HTTPException(503, 'Không đọc được lịch demo đã lưu.') from error
    if snapshot.owner_id != owner_id or snapshot.replay_version != replay.version:
        return None
    return snapshot


def save_snapshot(snapshot_id: UUID, snapshot: DemoSnapshot) -> None:
    path = snapshot_path(snapshot_id)
    staged: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            staged = Path(temp.name)
            temp.write(gzip.compress(snapshot.model_dump_json().encode('utf-8'), mtime=0))
        # Publish a whole file once so concurrent retries can read the same winning result.
        os.link(staged, path)
    except FileExistsError:
        pass
    except OSError as error:
        raise HTTPException(503, 'Không lưu được tiến độ demo trên máy chạy bộ tối ưu.') from error
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def build_demo(replay: Replay, snapshot: DemoSnapshot, snapshot_id: UUID | None = None) -> DemoScheduleResult:
    request = replay.request
    plan = to_schedule(snapshot.routes, (snapshot.day - 1) * DAY)
    completion_by_order = defaultdict(int)
    for shift in plan.shifts:
        for visit in shift.deliveries:
            completion_by_order[visit.order_id] = max(completion_by_order[visit.order_id], visit.finished_sec)
    completed = sorted(order_id for order_id, finish in completion_by_order.items() if finish <= snapshot.day * DAY)
    drivers = {driver.source_driver_id or driver.id: driver.full_name for driver in request.drivers}
    additions = added_orders(replay, snapshot.additions)

    def describe_order(order: OrderPair, is_new: bool, template: str | None = None) -> DemoScheduleOrder:
        return DemoScheduleOrder(id=template or order.id, code=template or order.order_number, destination=order.delivery_location.name,
                                 window_start_sec=order.delivery_window_start_sec, window_end_sec=order.delivery_window_end_sec,
                                 package_count=len(order.items), is_new=is_new)

    return DemoScheduleResult(
        day=snapshot.day, snapshot_id=snapshot_id, dataset_name='deploy_267_orders.json', package_count=sum(len(order.items) for order in request.orders),
        replan_candidate_count=snapshot.replan_candidate_count,
        drivers=[DemoScheduleDriver(id=driver_id, name=name) for driver_id, name in sorted(drivers.items(), key=lambda row: row[1])],
        orders=[describe_order(order, False) for order in request.orders] + [describe_order(order, True) for order in additions],
        catalog=[describe_order(request.orders[index], True, code) for code, index in replay.template_indexes.items()],
        plan=plan, completed_order_ids=completed,
    )


@router.post('/replan', response_model=DemoScheduleResult)
def replan_driver_schedule_demo(request: DemoReplanRequest):
    replay = load_replay()
    previous = read_snapshot(request.previous_snapshot_id, request.owner_id, replay)
    if previous is None or not previous.applied or previous.day + 1 != request.day:
        raise HTTPException(409, 'Lịch ngày trước không còn hoặc không đúng thứ tự. Hãy mở lại lượt demo.')
    codes = sorted(request.added_order_ids)
    snapshot_id = uuid5(NAMESPACE_URL, json.dumps([replay.version, request.owner_id, request.day, str(request.previous_snapshot_id), codes]))
    saved = read_snapshot(snapshot_id, request.owner_id, replay)
    if saved is None:
        updated = replan(replay, previous, request.day, tuple(DemoAddition(day=request.day, code=code) for code in codes))
        save_snapshot(snapshot_id, updated.model_copy(update={'applied': not codes}))
        saved = read_snapshot(snapshot_id, request.owner_id, replay)
        if saved is None:
            raise HTTPException(503, 'Không đọc được lịch demo vừa lưu.')
    return build_demo(replay, saved, snapshot_id)


class DemoInput(StrictContractModel):
    dataset_name: str = SOURCE_ORDERS.name
    order_count: int
    package_count: int
    search_budget_sec: int


class DemoJobCommand(StrictContractModel):
    owner_id: str = Field(min_length=1, max_length=128)


class StartDemoJob(DemoJobCommand):
    request_id: UUID


class ApplyDemoJob(DemoJobCommand):
    candidate_number: int = Field(ge=1, le=3, strict=True)


@router.post('/snapshots/{snapshot_id}/apply', response_model=DemoScheduleResult)
def apply_driver_schedule_demo_day(snapshot_id: UUID, request: DemoJobCommand):
    replay = load_replay()
    proposal = read_snapshot(snapshot_id, request.owner_id, replay)
    if proposal is None or proposal.applied:
        raise HTTPException(409, 'Phương án trong ngày không còn hoặc đã áp dụng.')
    applied_id = uuid5(snapshot_id, 'applied')
    save_snapshot(applied_id, proposal.model_copy(update={'applied': True}))
    return build_demo(replay, proposal, applied_id)


class DemoCandidate(StrictContractModel):
    number: int
    trip_count: int
    driver_count: int
    orders_day_one: int
    cost_vnd: int


DemoJobStatus = Literal['RUNNING', 'SUCCEEDED', 'CANCEL_REQUESTED', 'CANCELLED', 'TIMEOUT', 'NO_COMPLETE_PLAN', 'FAILED']


class DemoJobView(StrictContractModel):
    id: UUID
    status: DemoJobStatus
    candidates: list[DemoCandidate]


@dataclass
class DemoJob:
    owner_id: str
    cancel: Event
    status: DemoJobStatus = 'RUNNING'
    candidates: tuple[tuple[DemoCandidate, DemoSnapshot], ...] = ()

    def view(self, job_id: UUID) -> DemoJobView:
        return DemoJobView(id=job_id, status=self.status, candidates=[row for row, _ in self.candidates])


_JOBS: dict[UUID, DemoJob] = {}


def _solve_initial_demo(replay: Replay, job_id: UUID, job: DemoJob) -> None:
    status: DemoJobStatus = 'FAILED'
    candidates: list[tuple[DemoCandidate, DemoSnapshot]] = []
    try:
        request = replay.request.model_copy(deep=True, update={'job_id': f'demo-{job_id}'})
        batch = MultiStartFleetOptimizer(request, cancel_event=job.cancel).solve(max_candidates=3)
        status = 'TIMEOUT' if batch.no_plan_status == 'TIMEOUT' else 'NO_COMPLETE_PLAN'
        for candidate in batch.candidates:
            plan = candidate.result
            if plan.status != 'SUCCESS' or plan.unassigned_orders or any(not route.spatial_validation.is_valid for route in plan.routes):
                continue
            routes = tuple(project_route(route) for route in plan.routes)
            verify_manifest(routes, request.orders)
            total = Counter(stop.order_id for route in routes for stop in route.stops for _ in stop.items_unloaded)
            within_day = Counter(stop.order_id for route in routes for stop in route.stops
                                 if stop.departure_time_sec <= DAY for _ in stop.items_unloaded)
            summary = DemoCandidate(number=len(candidates) + 1, trip_count=len(routes), driver_count=len({route.driver_id for route in routes}),
                                    orders_day_one=sum(within_day[code] == quantity for code, quantity in total.items()),
                                    cost_vnd=round(plan.total_cost_vnd))
            snapshot = DemoSnapshot(replay_version=replay.version, owner_id=job.owner_id, day=1, additions=(), routes=routes)
            candidates.append((summary, snapshot))
        if candidates:
            status = 'SUCCEEDED'
    except Exception:
        _LOG.exception('Initial demo optimization failed for %s', job_id)
        status = 'FAILED'
    finally:
        with _JOB_LOCK:
            job.status = 'CANCELLED' if job.cancel.is_set() else status
            job.candidates = tuple(candidates) if job.status == 'SUCCEEDED' else ()


@router.get('', response_model=DemoInput)
def get_driver_schedule_demo():
    request = load_replay().request
    return DemoInput(order_count=len(request.orders), package_count=sum(len(order.items) for order in request.orders),
                     search_budget_sec=request.search_time_seconds or request.max_time_seconds)


@router.post('/jobs', response_model=DemoJobView, status_code=202)
def start_driver_schedule_demo(request: StartDemoJob):
    replay = load_replay()
    job_id = uuid5(NAMESPACE_URL, f'schedule-demo:{request.owner_id}:{request.request_id}')
    with _JOB_LOCK:
        previous = _JOBS.get(job_id)
        if previous is not None:
            return previous.view(job_id)
        if any(job.status in ('RUNNING', 'CANCEL_REQUESTED') for job in _JOBS.values()):
            raise HTTPException(429, 'Đang có lượt tối ưu 267 đơn. Hãy đợi lượt đó kết thúc.')
        while len(_JOBS) >= 12:
            del _JOBS[next(iter(_JOBS))]
        job = DemoJob(owner_id=request.owner_id, cancel=Event())
        _JOBS[job_id] = job
        _INITIAL_EXECUTOR.submit(_solve_initial_demo, replay, job_id, job)
        return job.view(job_id)


def find_demo_job(job_id: UUID, owner_id: str) -> DemoJob:
    job = _JOBS.get(job_id)
    if job is None or job.owner_id != owner_id:
        raise HTTPException(404, 'Lượt tối ưu demo không còn. Bạn có thể bắt đầu lại.')
    return job


@router.get('/jobs/{job_id}', response_model=DemoJobView)
def get_driver_schedule_demo_job(job_id: UUID, owner_id: str):
    with _JOB_LOCK:
        return find_demo_job(job_id, owner_id).view(job_id)


@router.post('/jobs/{job_id}/cancel', response_model=DemoJobView)
def cancel_driver_schedule_demo_job(job_id: UUID, request: DemoJobCommand):
    with _JOB_LOCK:
        job = find_demo_job(job_id, request.owner_id)
        if job.status == 'RUNNING':
            job.cancel.set()
            job.status = 'CANCEL_REQUESTED'
        return job.view(job_id)


@router.post('/jobs/{job_id}/apply', response_model=DemoScheduleResult)
def apply_driver_schedule_demo_job(job_id: UUID, request: ApplyDemoJob):
    replay = load_replay()
    snapshot_id = uuid5(job_id, f'demo-candidate-{request.candidate_number}')
    saved = read_snapshot(snapshot_id, request.owner_id, replay)
    if saved is None:
        with _JOB_LOCK:
            job = find_demo_job(job_id, request.owner_id)
            if job.status != 'SUCCEEDED' or request.candidate_number > len(job.candidates):
                raise HTTPException(409, 'Phương án demo chưa sẵn sàng.')
            _, saved = job.candidates[request.candidate_number - 1]
        save_snapshot(snapshot_id, saved)
    return build_demo(replay, saved, snapshot_id)
