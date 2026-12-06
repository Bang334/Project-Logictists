"""Pack the paired request and a previously computed baseline for the local demo."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from app.road_matrix_repair import repair_pareto_dominated_matrix_pairs


def order_fingerprint(orders: list[dict]) -> str:
    # The saved solver run used a different calendar origin for the same orders.
    rows = sorted(({k: v for k, v in row.items() if k != 'ordered_at_sec'} for row in orders),
                  key=lambda row: row['id'])
    return hashlib.sha256(json.dumps(rows, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def read(path: Path) -> dict:
    return json.loads(path.read_text(encoding='utf-8-sig'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for field in ('source', 'prepared', 'baseline', 'output'):
        parser.add_argument(field, type=Path)
    args = parser.parse_args()
    original = read(args.source)
    request = read(args.prepared)['payload']
    result = read(args.baseline)['candidates'][0]['result']
    fingerprint = order_fingerprint(original['orders'])
    if fingerprint != order_fingerprint(request['orders']) or len(original['orders']) != 500:
        parser.error('The prepared request does not use the same 500 orders')
    if result['status'] != 'SUCCESS' or result['unassigned_orders'] or result['job_id'] != request['job_id']:
        parser.error('Expected a successful baseline from this prepared request')
    route_keys = ('route_id', 'vehicle_id', 'driver_id', 'start_time_sec', 'end_time_sec', 'total_driving_sec')
    stop_keys = ('location_name', 'stop_type', 'order_id', 'arrival_time_sec', 'departure_time_sec', 'items_loaded', 'items_unloaded')
    routes = []
    for route in result['routes']:
        if not route['spatial_validation']['is_valid']:
            parser.error('The baseline has a route without valid packing')
        routes.append({**{key: route[key] for key in route_keys},
                       'stops': [{key: stop[key] for key in stop_keys} for stop in route['stops']]})
    request_fields = ('orders', 'vehicles', 'drivers', 'policy', 'demo_stacking', 'calendar_work_minutes_by_day',
                      'distance_matrix_meters', 'duration_matrix_seconds', 'matrix_node_indexes', 'toll_matrix_vnd')
    repaired_request = {k: request[k] for k in request_fields if k in request}
    if 'distance_matrix_meters' in repaired_request and 'duration_matrix_seconds' in repaired_request:
        repair_pareto_dominated_matrix_pairs(
            repaired_request['distance_matrix_meters'],
            repaired_request['duration_matrix_seconds'],
        )
    payload = {'order_fingerprint': fingerprint, 'request': repaired_request, 'routes': routes}
    args.output.write_bytes(gzip.compress(json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0))
    print(f'{len(original["orders"])} orders, {len(routes)} verified routes, {args.output.stat().st_size} bytes')


if __name__ == '__main__':
    main()
