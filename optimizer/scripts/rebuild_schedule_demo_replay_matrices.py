"""Rebuild demo replay road matrices with Valhalla top_speed=100 and Pareto repair."""

from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import gzip
import json
import os
from pathlib import Path
import sys
import urllib.request

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.interprovincial import DriverRestState, resolve_vehicle_end_node_index, schedule_route_timeline
from app.models import FleetOptimizationRequest, ScheduledStop
from app.road_matrix_repair import (
    count_pareto_dominated_matrix_pairs,
    repair_pareto_dominated_matrix_pairs,
)

VALHALLA_TOP_SPEED_KPH = 100
DEFAULT_REPLAY_NAMES = (
    'schedule_demo_267_replay.json.gz',
    'schedule_demo_300_replay.json.gz',
    'schedule_demo_400_replay.json.gz',
    'schedule_demo_500_replay.json.gz',
)


def _post_valhalla(base_url: str, path: str, body: dict) -> dict:
    payload = {
        **body,
        'costing': 'auto',
        'costing_options': {'auto': {'top_speed': VALHALLA_TOP_SPEED_KPH}},
        'units': 'kilometers',
    }
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}{path}",
        data=json.dumps(payload).encode('utf-8'),
        headers={'Content-Type': 'application/json'},
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read().decode('utf-8'))


def extract_unique_coordinates(request_dict: dict) -> list[dict[str, float]]:
    node_idx = request_dict['matrix_node_indexes']
    nv = len(request_dict['vehicles'])
    coords: dict[int, dict[str, float]] = {}
    for i, vehicle in enumerate(request_dict['vehicles']):
        depot = vehicle['depot']
        coords[node_idx[i]] = {'lat': depot['latitude'], 'lon': depot['longitude']}
    for i, order in enumerate(request_dict['orders']):
        for key, offset in (('pickup_location', 0), ('delivery_location', 1)):
            loc = order[key]
            coords[node_idx[nv + 2 * i + offset]] = {'lat': loc['latitude'], 'lon': loc['longitude']}
    expected = max(node_idx) + 1
    if len(coords) != expected:
        raise ValueError(f'Missing matrix coordinates: got {len(coords)} expected {expected}')
    return [coords[idx] for idx in range(expected)]


def fetch_valhalla_matrix(
    base_url: str,
    points: list[dict[str, float]],
    *,
    block_size: int = 29,
    max_workers: int = 4,
) -> tuple[list[list[int]], list[list[int]]]:
    n = len(points)
    dist = [[0] * n for _ in range(n)]
    dur = [[0] * n for _ in range(n)]
    blocks = [
        (r0, min(n, r0 + block_size), c0, min(n, c0 + block_size))
        for r0 in range(0, n, block_size)
        for c0 in range(0, n, block_size)
    ]

    def run_block(block: tuple[int, int, int, int]) -> tuple[tuple[int, int, int, int], list[list[int]], list[list[int]]]:
        r0, r1, c0, c1 = block
        raw = _post_valhalla(
            base_url,
            '/sources_to_targets',
            {'sources': points[r0:r1], 'targets': points[c0:c1], 'verbose': False},
        )
        st = raw['sources_to_targets']
        d_blk, t_blk = st['distances'], st['durations']
        out_d = [[0] * (c1 - c0) for _ in range(r1 - r0)]
        out_t = [[0] * (c1 - c0) for _ in range(r1 - r0)]
        for i in range(r1 - r0):
            for j in range(c1 - c0):
                d_val, t_val = d_blk[i][j], t_blk[i][j]
                if d_val is None or t_val is None:
                    rt = _post_valhalla(base_url, '/route', {'locations': [points[r0 + i], points[c0 + j]]})
                    summary = rt['trip']['summary']
                    out_d[i][j] = round(summary['length'] * 1000)
                    out_t[i][j] = round(summary['time'])
                else:
                    out_d[i][j] = round(d_val * 1000)
                    out_t[i][j] = round(t_val)
        return block, out_d, out_t

    with ThreadPoolExecutor(max_workers=max_workers) as pool:
        for (r0, r1, c0, c1), out_d, out_t in pool.map(run_block, blocks):
            for i in range(r1 - r0):
                for j in range(c1 - c0):
                    dist[r0 + i][c0 + j] = out_d[i][j]
                    dur[r0 + i][c0 + j] = out_t[i][j]

    return dist, dur


def _resimulate_baseline_routes(payload: dict) -> tuple[int, int]:
    """Refresh stored baseline route stop timestamps so they remain timeline-consistent."""
    raw_req = dict(payload['request'])
    if isinstance(raw_req.get('policy'), dict):
        raw_policy = dict(raw_req['policy'])
        raw_policy.pop('cargo_holding_cost_vnd_per_ton_hour', None)
        if raw_policy.get('late_delivery_penalty_mode') == 'PERCENT_ORDER_VALUE_PER_DAY':
            raw_policy['late_delivery_penalty_mode'] = 'NONE'
            raw_policy['late_delivery_penalty_value'] = 0
        raw_req['policy'] = raw_policy
    req = FleetOptimizationRequest.model_validate({'job_id': 'rebuild-replay', **raw_req})
    vehicles_by_id = {v.id: (i, v) for i, v in enumerate(req.vehicles)}
    drivers_by_slot = {(d.source_driver_id or d.id, d.service_day_index): d for d in req.drivers}
    orders_by_id = {o.id: o for o in req.orders}
    order_node_index = {o.id: len(req.vehicles) + 2 * i for i, o in enumerate(req.orders)}

    def resolve_node(stop: ScheduledStop) -> int | None:
        base = order_node_index.get(stop.order_id)
        if base is None:
            return None
        return base + (0 if stop.stop_type == 'PICKUP' else 1)

    updated_count = 0
    infeasible_count = 0
    for route in payload['routes']:
        v_idx, vehicle = vehicles_by_id[route['route_id']]
        day_idx = route['start_time_sec'] // 86_400
        driver = drivers_by_slot[(route['driver_id'], day_idx)]
        end_node = resolve_vehicle_end_node_index(req.vehicles, req.orders, v_idx, vehicle)
        onboard_weight = 0.0
        inputs: list[ScheduledStop] = []
        for seq, st in enumerate(route['stops'], start=1):
            order = orders_by_id[st['order_id']]
            loaded = set(st['items_loaded'])
            unloaded = set(st['items_unloaded'])
            onboard_weight += sum(it.weight_kg for it in order.items if it.id in loaded)
            onboard_weight -= sum(it.weight_kg for it in order.items if it.id in unloaded)
            loc = order.pickup_location if st['stop_type'] == 'PICKUP' else order.delivery_location
            inputs.append(
                ScheduledStop(
                    sequence=seq,
                    location_id=loc.id,
                    location_name=loc.name,
                    latitude=loc.latitude,
                    longitude=loc.longitude,
                    stop_type=st['stop_type'],
                    order_id=st['order_id'],
                    arrival_time_sec=route['start_time_sec'],
                    departure_time_sec=route['start_time_sec'],
                    items_loaded=st['items_loaded'],
                    items_unloaded=st['items_unloaded'],
                    current_weight_kg=max(0.0, onboard_weight),
                )
            )
        sim = schedule_route_timeline(
            vehicle=vehicle,
            vehicle_index=v_idx,
            stops=inputs,
            order_by_id=orders_by_id,
            distance_matrix=req.distance_matrix_meters,
            duration_matrix=req.duration_matrix_seconds,
            stop_node_resolver=resolve_node,
            end_node_index=end_node,
            rest_policy=req.policy.driving_rest_policy,
            apply_jit_start=False,
            initial_start_sec=route['start_time_sec'],
            initial_rest_state=DriverRestState(total_driving_sec=driver.initial_weekly_driving_sec),
        )
        if not sim.feasible:
            infeasible_count += 1
            continue
        route['end_time_sec'] = sim.route_end_sec
        route['total_driving_sec'] = sim.total_driving_sec
        for st, sim_st in zip(route['stops'], sim.scheduled_stops, strict=True):
            st['arrival_time_sec'] = sim_st.arrival_time_sec
            st['departure_time_sec'] = sim_st.departure_time_sec
        updated_count += 1
    return updated_count, infeasible_count


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        '--valhalla-url',
        default=os.environ.get('VALHALLA_URL', 'http://127.0.0.1:8002'),
    )
    parser.add_argument('files', nargs='*')
    args = parser.parse_args()

    cases_dir = Path(__file__).resolve().parents[1] / 'benchmarks' / 'cases'
    targets = [Path(f) for f in args.files] if args.files else [cases_dir / name for name in DEFAULT_REPLAY_NAMES]

    cached_matrices: dict[str, tuple[list[list[int]], list[list[int]]]] = {}
    for target in targets:
        with gzip.open(target, 'rt', encoding='utf-8') as fp:
            payload = json.load(fp)
        points = extract_unique_coordinates(payload['request'])
        cache_key = json.dumps(points, sort_keys=True)
        if cache_key not in cached_matrices:
            dist, dur = fetch_valhalla_matrix(args.valhalla_url, points)
            before = count_pareto_dominated_matrix_pairs(dist, dur)
            repairs = repair_pareto_dominated_matrix_pairs(dist, dur)
            after = count_pareto_dominated_matrix_pairs(dist, dur)
            print(f'Fetched {len(points)}x{len(points)} Valhalla top_speed={VALHALLA_TOP_SPEED_KPH}: dominated {before} -> {after} ({repairs} updates)')
            cached_matrices[cache_key] = (dist, dur)
        dist, dur = cached_matrices[cache_key]
        payload['request']['distance_matrix_meters'] = [row[:] for row in dist]
        payload['request']['duration_matrix_seconds'] = [row[:] for row in dur]
        updated, infeasible = _resimulate_baseline_routes(payload)
        target.write_bytes(
            gzip.compress(json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8'), mtime=0)
        )
        print(f'Updated {target.name}: {updated} routes resimulated, {infeasible} infeasible')


if __name__ == '__main__':
    main()
