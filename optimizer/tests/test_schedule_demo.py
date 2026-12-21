from collections import Counter
import gzip
import json
from threading import Event
from time import monotonic, sleep
from types import SimpleNamespace
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from pydantic import TypeAdapter
import pytest

from app import schedule_demo
from app.main import app
from app.models import DrivingRestPolicy
from app.schedule_demo import DAY, DemoCandidate, DemoSnapshot, ReplayRoute, load_replay, read_snapshot
from test_benchmark_contract import comparison_request

ENDPOINT = '/demo/driver-schedule'


def test_ten_simulated_orders_share_the_day_two_request_and_keep_unique_packages(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    base = comparison_request()
    base.vehicles = [vehicle.model_copy(update={'service_day_index': 1}) for vehicle in base.vehicles]
    base.drivers = [driver.model_copy(update={'service_day_index': 1}) for driver in base.drivers]
    source_job_id, seed_id, snapshot_id = uuid4(), uuid4(), uuid4()
    owner = 'demo-test'
    seed = schedule_demo.RollingDemoSeed(
        owner_id=owner, request=base,
        service_windows=((28800, 61200), (DAY + 28800, DAY + 61200)),
    )
    schedule_demo._save_demo_file(schedule_demo._rolling_seed_path(seed_id), seed)
    previous = DemoSnapshot(
        replay_version=str(seed_id), owner_id=owner, day=1, additions=(), routes=(),
        daily_dispatch=True, rolling_seed_id=seed_id, rolling_job_id=source_job_id,
    )
    schedule_demo.save_snapshot(snapshot_id, previous)
    client = TestClient(app)
    response = client.get(f'{ENDPOINT}/rolling-snapshots/{snapshot_id}',
                          params={'owner_id': owner, 'source_job_id': str(source_job_id)})
    assert response.status_code == 200
    preview = response.json()['demo_new_orders']
    assert len(preview) == 10
    assert sorted(order['package_count'] for order in preview) == [3, 3, 4, 4, 5, 5, 6, 6, 7, 7]
    assert {item['length_cm'] for order in preview for item in order['packages']} >= {31, 42, 165, 235}
    expected_packages = {package['id'] for order in preview for package in order['packages']}
    assert len(expected_packages) == sum(order['package_count'] for order in preview)
    captured = []

    def capture(request, **_):
        captured.append(request)
        return SimpleNamespace(solve=lambda **_: SimpleNamespace(candidates=[], no_plan_status='TIMEOUT'))

    monkeypatch.setattr(schedule_demo, '_create_multi_start_optimizer', capture)
    response = client.post(f'{ENDPOINT}/replan', json={
        'owner_id': owner, 'source_job_id': str(source_job_id), 'previous_snapshot_id': str(snapshot_id),
        'day': 2, 'added_order_ids': [order['id'] for order in preview],
        'solver_settings': {'max_time_seconds': 10},
    })
    assert response.status_code == 200, response.text
    result = response.json()
    request, = captured
    demo_orders = [order for order in request.orders if order.id.startswith('N2-DEMO-')]
    assert {order.id for order in demo_orders} == {order['code'] for order in preview}
    assert {item.id for order in demo_orders for item in order.items} == expected_packages
    assert not set(request.rolling_required_order_ids).intersection(order.id for order in demo_orders)
    assert set(result['pending_order_ids']) == {order['id'] for order in result['orders']}
    assert len(result['orders']) == len(base.orders) + 10


def test_day_two_templates_follow_unlocked_visits_and_survive_partial_selection():
    base = comparison_request()
    a = base.vehicles[0].depot
    b = a.model_copy(update={'longitude': 107})
    base.orders[0] = base.orders[0].model_copy(update={'pickup_location': b, 'delivery_location': a})
    base.orders[1] = base.orders[1].model_copy(update={'pickup_location': a, 'delivery_location': b})
    replay = schedule_demo.Replay(base, {}, 'test', '1')
    start, _ = replay.window(2)

    def stop(point, at):
        return schedule_demo.ReplayStop(
            location_name=point.name, latitude=point.latitude, longitude=point.longitude,
            stop_type='DELIVERY', order_id='part-0' if point == a else 'part-1',
            arrival_time_sec=at, departure_time_sec=at + 5,
            items_loaded=[], items_unloaded=[],
        )

    route = ReplayRoute(
        route_id='r', vehicle_id='v', driver_id='driver', start_time_sec=0, end_time_sec=start + 500,
        total_driving_sec=400, stops=[stop(b, DAY - 100), stop(b, start), stop(a, start + 100),
                                      stop(b, start + 200), stop(a, start + 300)],
    )
    previous = DemoSnapshot(replay_version='1', owner_id='test', day=1, additions=(),
                            routes=(route,), daily_dispatch=True)
    codes = schedule_demo.DEMO_NEW_ORDER_CODES
    preview = schedule_demo._requested_additions(replay, previous, 2, codes)
    assert [replay.addition_index(item) for item in preview] == [1] * 10
    partial = schedule_demo._requested_additions(replay, previous, 2, [codes[0]])
    assert partial == preview[:1]
    saved = previous.model_copy(update={'day': 2, 'additions': partial})
    restored = DemoSnapshot.model_validate_json(saved.model_dump_json())
    order, = schedule_demo.added_orders(replay, restored.additions)
    assert (order.pickup_location, order.delivery_location) == (a, b)
    legacy = schedule_demo.DemoAddition.model_validate({'day': 2, 'code': codes[0]})
    assert replay.addition_index(legacy) == 0

    # Reloading at B makes B -> A a genuine return leg, unlike a repeated
    # delivery-only visit. A return that finishes after the shift is excluded.
    reload_b = stop(b, start + 210).model_copy(update={
        'stop_type': 'PICKUP', 'order_id': 'part-0', 'items_loaded': ['box'],
    })
    last = stop(a, start + 300).model_copy(update={'items_unloaded': ['box']})
    loop = route.model_copy(update={'stops': [*route.stops[:-1], reload_b, last]})
    with_return = previous.model_copy(update={'routes': (loop,)})
    templates = schedule_demo._day_two_templates(replay, with_return)
    assert [templates[code] for code in codes[:2]] == [0, 1]
    _, end = replay.window(2)
    late = loop.model_copy(update={'stops': [*loop.stops[:-1], stop(a, end + 1)]})
    assert set(schedule_demo._day_two_templates(
        replay, previous.model_copy(update={'routes': (late,)}),
    ).values()) == {1}


def test_varied_demo_cargo_stacks_and_saved_source_manifests_keep_their_dimensions():
    from app.models import DemoStackingPolicy, VehicleFloor

    base = comparison_request()
    replay = schedule_demo.Replay(base, {}, '', 'test')
    legacy = schedule_demo.DemoAddition.model_validate({'day': 2, 'code': 'DEMO-01'})
    old_order, new_order = schedule_demo.added_orders(
        replay, (legacy, schedule_demo.DemoAddition.for_request(2, 'DEMO-01')),
    )
    assert [(item.length_cm, item.width_cm, item.height_cm) for item in old_order.items] == [
        (item.length_cm, item.width_cm, item.height_cm) for item in base.orders[0].items[:3]
    ]
    vehicle = VehicleFloor(id='stack-truck', plate_number='DEMO', length_cm=175, width_cm=120,
                           height_cm=130, payload_limit_kg=400)
    items = {item.id: item for item in new_order.items}
    suffix = [('PICKUP', new_order.id, list(items), []), ('DELIVERY', new_order.id, [], list(items))]
    ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(
        vehicle, DemoStackingPolicy(max_tiers=3, lift_clearance_cm=5, owner_mode='ANY_CUSTOMER'),
        {}, suffix, items, monotonic() + 5,
    )
    assert ok
    assert {item.item_id for item in placements[0]} == set(items)
    assert any(item.z > 0 and item.support_item_id for item in placements[0])
    assert placements[1] == []
    assert not schedule_demo._validate_suffix_with_frozen_onboard(vehicle, None, {}, suffix, items)[0]


def test_optimize_all_uses_remaining_sunday_hours_and_resumes_exhausted_driver_on_monday():
    request = comparison_request()
    hour = 3600
    week_start = -6 * DAY
    vehicle = request.vehicles[0]
    request.vehicles = [vehicle.model_copy(update={
        'id': f'vehicle-{day}', 'source_vehicle_id': vehicle.id, 'service_day_index': day,
        'available_start_sec': day * DAY + 8 * hour, 'available_end_sec': day * DAY + 17 * hour,
        'return_to_depot': False,
    }) for day in (0, 1)]
    driver = request.drivers[0]
    request.drivers = [driver.model_copy(update={
        'id': f'{driver_id}-{day}', 'source_driver_id': driver_id, 'service_day_index': day,
        'week_start_sec': week_start, 'calendar_week_index': day,
        'initial_weekly_driving_sec': used_hours * hour,
    }) for day, driver_id, used_hours in [(0, 'exhausted', 48), (0, 'available', 46), (1, 'exhausted', 0)]]
    request.orders = [order.model_copy(update={
        'source_order_id': None, 'split_group_id': None,
        'items': [item.model_copy(update={'order_id': order.id}) for item in order.items],
        'delivery_location': order.delivery_location.model_copy(update={'longitude': vehicle.depot.longitude + 0.5}),
        'pickup_window_start_sec': day * DAY + 8 * hour, 'pickup_window_end_sec': day * DAY + 12 * hour,
        'delivery_window_start_sec': day * DAY + 8 * hour, 'delivery_window_end_sec': day * DAY + 16 * hour,
    }) for day, order in enumerate(request.orders)]
    depot_nodes = {0, 1, 2, 4}
    request.distance_matrix_meters = [[60_000 if (i in depot_nodes) != (j in depot_nodes) else 0 for j in range(6)] for i in range(6)]
    request.duration_matrix_seconds = [[hour if distance else 0 for distance in row] for row in request.distance_matrix_meters]
    request.policy.driving_rest_policy = DrivingRestPolicy(week_start_sec=week_start, max_weekly_driving_sec=48 * hour)
    replay = schedule_demo.Replay(request, {}, '', 'qa-weekly')
    job = schedule_demo.DemoJob(owner_id='qa-weekly', cancel=Event(), optimize_all=True,
                               solver_settings=schedule_demo.DemoSolverSettings(stop_mode='FIXED_CEILING',
                                                                                 max_time_seconds=10))

    schedule_demo._solve_initial_demo(replay, uuid4(), job)

    assert job.status == 'SUCCEEDED'
    candidate, snapshot = job.candidates[0]
    assert candidate.scheduled_order_count == 2
    routes = sorted(snapshot.routes, key=lambda route: route.start_time_sec)
    assert [(route.service_day_index, route.driver_id) for route in routes] == [(0, 'available'), (1, 'exhausted')]
    for route in routes:
        assert route.end_location == vehicle.depot
        assert route.total_driving_sec == 2 * hour
        assert sum(segment.end_time_sec - segment.start_time_sec for segment in route.timeline
                   if segment.type == 'DRIVE' and segment.start_time_sec >= route.stops[-1].departure_time_sec) == hour


def apply_first_day(client, monkeypatch, owner='demo-test'):
    # This fixture limits the workflow test to state transitions. Real fleet
    # solving is exercised separately with the full 500-order job.
    def fake_initial_solver(replay, _job_id, job):
        assert len(replay.request.orders) == 500
        with gzip.open(schedule_demo.DEFAULT_REPLAY, 'rt', encoding='utf-8') as file:
            routes = TypeAdapter(tuple[ReplayRoute, ...]).validate_python(json.load(file)['routes'])
        job.candidates = ((DemoCandidate(number=1, trip_count=len(routes), driver_count=42, orders_day_one=80, cost_vnd=1),
                           DemoSnapshot(replay_version=replay.version, owner_id=job.owner_id, day=1, additions=(), routes=routes)),)
        job.status = 'SUCCEEDED'

    monkeypatch.setattr(schedule_demo, '_solve_initial_demo', fake_initial_solver)
    command = {'owner_id': owner, 'request_id': str(uuid4())}
    pending = client.post(f'{ENDPOINT}/jobs', json=command)
    assert pending.status_code == 202
    job_id = pending.json()['id']
    assert client.post(f'{ENDPOINT}/jobs', json=command).json()['id'] == job_id
    assert client.get(f'{ENDPOINT}/jobs/{job_id}', params={'owner_id': 'wrong-user'}).status_code == 404
    deadline = monotonic() + 5
    while client.get(f'{ENDPOINT}/jobs/{job_id}', params={'owner_id': owner}).json()['status'] != 'SUCCEEDED':
        assert monotonic() < deadline
        sleep(0.02)
    assert client.post(f'{ENDPOINT}/jobs/{job_id}/apply', json={'owner_id': owner, 'candidate_number': 2}).status_code == 409
    result = client.post(f'{ENDPOINT}/jobs/{job_id}/apply', json={'owner_id': owner, 'candidate_number': 1})
    assert result.status_code == 200
    return result.json()


def delivered(shifts):
    counts = Counter()
    for shift in shifts:
        for visit in shift['deliveries']:
            counts[visit['order_id']] += visit['package_count']
    return counts


def advance(client, previous, codes, owner='demo-test', **fields):
    return client.post('/demo/driver-schedule/replan', json={
        'day': previous['day'] + 1,
        'previous_snapshot_id': previous['snapshot_id'],
        'owner_id': owner,
        'added_order_ids': codes,
        **fields,
    })


@pytest.mark.parametrize('search_seconds', [None, 22])
def test_demo_initial_and_replan_share_solver_settings(tmp_path, monkeypatch, search_seconds):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    initial_solver = schedule_demo._solve_initial_demo
    previous = apply_first_day(client, monkeypatch)
    monkeypatch.setattr(schedule_demo, '_solve_initial_demo', initial_solver)
    monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', lambda _replay, routes, *_: (routes, set()))
    requests = []

    class RecordingOptimizer:
        def __init__(self, request, **_):
            requests.append(request)

        def solve(self, *, max_candidates):
            return SimpleNamespace(no_plan_status='NO_COMPLETE_PLAN', candidates=[])

    monkeypatch.setattr(schedule_demo, 'MultiStartFleetOptimizer', RecordingOptimizer)
    settings = dict(max_time_seconds=30, search_time_seconds=search_seconds, hybrid_seed_count=3, early_stop_patience=7)
    assert client.post(f'{ENDPOINT}/jobs', json={
        'owner_id': 'demo-test', 'request_id': str(uuid4()), 'solver_settings': settings,
    }).status_code == 202
    deadline = monotonic() + 5
    while not requests:
        assert monotonic() < deadline
        sleep(0.02)
    assert 0 < len(requests[0].orders) < 500
    assert {vehicle.service_day_index for vehicle in requests[0].vehicles} == {0}
    assert requests[0].max_time_seconds == 30

    assert advance(client, previous, ['MOI-01'], solver_settings=settings).status_code == 409
    assert len(requests) == 3  # Initial search, rolling horizon, same-day fallback.
    assert 0 < requests[2].max_time_seconds <= requests[1].max_time_seconds <= 30
    assert all(request.search_time_seconds == search_seconds for request in requests)
    assert all(request.hybrid_seed_count == 3 and request.early_stop_patience == 7 for request in requests)
    assert advance(client, previous, ['MOI-01'], solver_settings={**settings, 'max_time_seconds': 4}).status_code == 422


def test_daily_dispatch_reconsiders_original_backlog_without_sample_orders(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    first = apply_first_day(client, monkeypatch)
    replay = load_replay()
    snapshot_id = UUID(first['snapshot_id'])
    snapshot = read_snapshot(snapshot_id, 'demo-test', replay)
    assert snapshot is not None
    kept = snapshot.routes[:1]
    monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', lambda _replay, routes, *_, **__: (routes, set()))
    monkeypatch.setattr(schedule_demo, '_absorb_small_departures_into_active_routes',
                        lambda *a, **kw: pytest.fail('Order allocation must be searched inside ALNS'))
    replacement_id = uuid4()
    day_one = snapshot.model_copy(update={'daily_dispatch': True, 'routes': kept})
    schedule_demo.save_snapshot(replacement_id, day_one)
    settings = {'max_time_seconds': 30, 'search_time_seconds': 22}
    request = schedule_demo.DemoReplanRequest(day=2, previous_snapshot_id=replacement_id, owner_id='demo-test',
                                              added_order_ids=[], solver_settings=settings)
    stale_id, _ = schedule_demo.replan_snapshot_key(request, replay, daily_dispatch=False)
    schedule_demo.save_snapshot(stale_id, day_one.model_copy(update={'day': 2, 'applied': False}))
    issued = []

    class TimedOutOptimizer:
        def __init__(self, request, *, cancel_event=None):
            issued.append(request)

        def solve(self, *, max_candidates):
            return SimpleNamespace(no_plan_status='TIMEOUT', candidates=[])

    monkeypatch.setattr(schedule_demo, 'MultiStartFleetOptimizer', TimedOutOptimizer)
    proposal = advance(client, {**first, 'snapshot_id': str(replacement_id)}, [], solver_settings=settings).json()
    assert proposal['snapshot_id'] != str(stale_id)
    assert read_snapshot(stale_id, 'demo-test', replay) is not None
    assert len(issued) == 1 and {v.service_day_index for v in issued[0].vehicles} == {1}
    # The standalone pass only initializes the joint search and must leave
    # most of the configured window for the continuing vehicles' ALNS.
    assert 1 <= issued[0].search_time_seconds < 22
    assert set(order.id for order in issued[0].orders).isdisjoint(schedule_demo.planned_order_ids(kept))
    assert proposal['daily_dispatch'] and proposal['dispatch_status'] == 'TIMEOUT'
    assert set(proposal['pending_order_ids']) == {o.id for o in replay.request.orders} - schedule_demo.planned_order_ids(kept)
    response = client.post(f'{ENDPOINT}/snapshots/{proposal["snapshot_id"]}/apply', json={'owner_id': 'demo-test'})
    assert response.status_code == 200
    applied = read_snapshot(UUID(response.json()['snapshot_id']), 'demo-test', replay)
    assert applied is not None and applied.applied and applied.routes == kept


def test_demo_accumulates_days_and_resets_to_the_same_500_orders(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    baseline = client.get(ENDPOINT).json()
    assert (baseline['order_count'], baseline['package_count']) == (500, 2542)
    assert 'plan' not in baseline and not list(tmp_path.iterdir())
    original = apply_first_day(client, monkeypatch)
    before = delivered(original['plan']['shifts'])
    assert (original['day'], len(before), before.total()) == (1, 500, 2542)
    assert len(original['completed_order_ids']) == 80
    assert original['snapshot_id']
    assert all(shift['stops'] and shift['total_driving_sec'] >= 0 for shift in original['plan']['shifts'])
    multi_day_day1_pickups_only = [
        shift for shift in original['plan']['shifts']
        if shift['start_sec'] < DAY < shift['end_sec']
        and not any(visit['finished_sec'] <= DAY for visit in shift['deliveries'])
    ]
    assert multi_day_day1_pickups_only
    assert any(
        any(stop['stop_type'] == 'PICKUP' and stop['at_sec'] < DAY and stop['location_name'] for stop in shift['stops'])
        for shift in multi_day_day1_pickups_only
    )
    assert all(
        any(stop['stop_type'] == 'PICKUP' and stop['location_name'] for stop in shift['stops'])
        and any(stop['stop_type'] == 'DELIVERY' and stop['location_name'] for stop in shift['stops'])
        for shift in original['plan']['shifts']
    )

    codes = ['MOI-01', 'MOI-02', 'MOI-03', 'MOI-04']
    # Use a fixed integration-test preset while exercising the real solver on all four replans.
    settings = dict(search_time_seconds=14, max_time_seconds=35, hybrid_seed_count=1, early_stop_patience=0)
    previous = original
    previous_routes = read_snapshot(UUID(original['snapshot_id']), 'demo-test', load_replay()).routes
    for day in range(2, 6):
        response = advance(client, previous, codes, solver_settings=settings)
        assert response.status_code == 200, response.text
        draft = response.json()
        if day < 5:
            assert advance(client, draft, []).status_code == 409
        applied = client.post(f'{ENDPOINT}/snapshots/{draft["snapshot_id"]}/apply', json={'owner_id': 'demo-test'})
        assert applied.status_code == 200
        comparison = applied.json()
        assert comparison['day'] == day
        assert previous['snapshot_id'] != comparison['snapshot_id']
        expected_additions = {f'N{day}-{code}' for code in codes}
        after = delivered(comparison['plan']['shifts'])
        assert after.keys() == before.keys() | expected_additions
        assert all(after[order_id] == count for order_id, count in before.items())
        assert {order['id']: order['package_count'] for order in comparison['orders']} == after
        after_by_id = {shift['id']: shift for shift in comparison['plan']['shifts']}
        checkpoint = (day - 1) * DAY
        for shift in previous['plan']['shifts']:
            if shift['end_sec'] <= checkpoint:
                assert after_by_id[shift['id']]['stops'] == shift['stops']
                assert after_by_id[shift['id']]['end_sec'] == shift['end_sec']
            elif shift['start_sec'] < checkpoint < shift['end_sec']:
                updated_shift = after_by_id[shift['id']]
                past_stops = [stop for stop in shift['stops'] if stop['finished_sec'] <= checkpoint]
                future_stops = [stop for stop in shift['stops'] if stop['finished_sec'] > checkpoint]
                locked_prefix = past_stops + (future_stops[:1] if future_stops else [])
                assert updated_shift['stops'][:len(locked_prefix)] == locked_prefix
        assert len({visit['order_id'] for shift in comparison['plan']['shifts'] for visit in shift['deliveries']
                    if visit['order_id'] in expected_additions and visit['at_sec'] >= (day - 1) * DAY + 8 * 3600}) == len(codes)
        assert set(previous['completed_order_ids']) <= set(comparison['completed_order_ids'])
        saved = read_snapshot(UUID(comparison['snapshot_id']), 'demo-test', load_replay())
        assert saved is not None
        for idx_a, route_a in enumerate(saved.routes):
            for route_b in saved.routes[idx_a + 1:]:
                overlaps = route_a.start_time_sec < route_b.end_time_sec and route_b.start_time_sec < route_a.end_time_sec
                assert not overlaps or (route_a.vehicle_id != route_b.vehicle_id and route_a.driver_id != route_b.driver_id)
        assert advance(client, previous, codes[::-1], solver_settings=settings).json() == draft
        if day == 2:
            assert any(shift['locked'] and shift['onboard_count'] > 0 for shift in comparison['plan']['shifts'])
            assert advance(client, comparison, [], owner='different-user').status_code == 409
            load_replay.cache_clear()
        previous, before, previous_routes = comparison, after, saved.routes
    assert len(list(tmp_path.glob('*.json.gz'))) == 9
    assert client.get(ENDPOINT).json() == baseline
    assert len(delivered(previous['plan']['shifts'])) == 516


def test_demo_can_advance_without_adding_and_rejects_missing_days(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    first = apply_first_day(client, monkeypatch)
    second = advance(client, first, []).json()
    assert len(second['orders']) == len(first['orders'])
    assert delivered(first['plan']['shifts']) == delivered(second['plan']['shifts'])
    assert advance(client, {**second, 'day': 3}, []).status_code == 409
    for codes in [['not-a-demo-order'], ['MOI-01', 'MOI-01']]:
        assert advance(client, first, codes).status_code == 422


def test_replan_job_can_be_polled_and_retried_without_duplicate_work(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    first = apply_first_day(client, monkeypatch)
    released = Event()
    original_replan = schedule_demo.replan_driver_schedule_demo
    calls = []

    def gated_replan(request):
        calls.append(request)
        assert released.wait(timeout=5)
        return original_replan(request)

    monkeypatch.setattr(schedule_demo, 'replan_driver_schedule_demo', gated_replan)
    path = f'{ENDPOINT}/replan/jobs'
    command = dict(day=2, owner_id='demo-test', previous_snapshot_id=first['snapshot_id'], added_order_ids=[],
                   solver_settings=dict(max_time_seconds=120, search_time_seconds=None))
    try:
        submitted = client.post(path, json=command)
        assert submitted.status_code == 202
        pending = submitted.json()
        assert pending['status'] == 'RUNNING' and pending['result'] is None
        assert client.post(path, json=command).json() == pending
        job_path = f'{path}/{pending["id"]}'
        assert client.get(job_path, params={'owner_id': 'another-owner'}).status_code == 404
    finally:
        released.set()
    deadline = monotonic() + 5
    while True:
        view = client.get(job_path, params={'owner_id': 'demo-test'}).json()
        if view['status'] == 'SUCCEEDED':
            break
        assert monotonic() < deadline
        sleep(0.02)
    assert view['result']['day'] == 2
    assert delivered(view['result']['plan']['shifts']) == delivered(first['plan']['shifts'])
    assert len(calls) == 1 and calls[0].solver_settings.max_time_seconds == 120
    assert client.post(path, json=command).json() == view


def test_replan_cancel_stays_pending_until_worker_exits_and_can_retry(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    first = apply_first_day(client, monkeypatch)
    released = Event()
    original_replan = schedule_demo.replan_driver_schedule_demo

    def gated_replan(request):
        assert released.wait(timeout=5)
        return original_replan(request)

    monkeypatch.setattr(schedule_demo, 'replan_driver_schedule_demo', gated_replan)
    path = f'{ENDPOINT}/replan/jobs'
    command = dict(day=2, owner_id='demo-test', previous_snapshot_id=first['snapshot_id'],
                   added_order_ids=[], solver_settings=dict(max_time_seconds=51))
    baseline_snapshots = set(tmp_path.glob('*.json.gz'))

    def wait_for_status(job_path, status):
        end = monotonic() + 5
        while monotonic() < end:
            view = client.get(job_path, params={'owner_id': 'demo-test'}).json()
            if view['status'] == status:
                return view
            sleep(0.02)
        pytest.fail(f'Expected {status}, received {view}')

    pending = client.post(path, json=command).json()
    job_path = f'{path}/{pending["id"]}'
    try:
        assert pending['status'] == 'RUNNING'
        assert client.post(job_path + '/cancel', json={'owner_id': 'other'}).status_code == 404
        for _ in range(2):
            assert client.post(job_path + '/cancel', json={'owner_id': 'demo-test'}).json()['status'] == 'CANCEL_REQUESTED'
        assert client.post(path, json=command).json()['id'] == pending['id']
    finally:
        released.set()
    assert wait_for_status(job_path, 'CANCELLED')['result'] is None
    assert set(tmp_path.glob('*.json.gz')) == baseline_snapshots

    replacement = client.post(path, json=command).json()
    assert replacement['id'] != pending['id']
    replacement_path = f'{path}/{replacement["id"]}'
    finished = wait_for_status(replacement_path, 'SUCCEEDED')
    assert finished['result']['day'] == 2
    assert client.post(replacement_path + '/cancel', json={'owner_id': 'demo-test'}).json()['status'] == 'SUCCEEDED'
    assert client.get(job_path, params={'owner_id': 'demo-test'}).json()['status'] == 'CANCELLED'


def test_frozen_onboard_3d_stops_pickup_search_at_deadline(monkeypatch):
    from app import inprogress_evaluator
    from app.models import CargoItem, VehicleFloor
    from app.spatial_validator import SpatialValidator

    vehicle = VehicleFloor(id='v1', plate_number='43C-001', length_cm=400, width_cm=200,
                           height_cm=200, payload_limit_kg=5000)
    item = CargoItem(id='pkg-new', order_id='ord-new', length_cm=100, width_cm=100, height_cm=100, weight_kg=400)
    clock = 10.0
    path_calls = 0
    monkeypatch.setattr(schedule_demo, 'monotonic', lambda: clock)
    monkeypatch.setattr(inprogress_evaluator, 'monotonic', lambda: clock)

    def path_with_expiring_budget(_validator, _target, _obstacles, *, has_time=None):
        nonlocal clock, path_calls
        path_calls += 1
        assert has_time is not None and has_time()
        clock = 10.5
        return True, None

    monkeypatch.setattr(SpatialValidator, 'is_path_to_door_clear', path_with_expiring_budget)
    route = [('PICKUP', 'ord-new', ['pkg-new'], []), ('DELIVERY', 'ord-new', [], ['pkg-new'])]
    assert schedule_demo._validate_suffix_with_frozen_onboard(
        vehicle, None, {}, route, {'pkg-new': item}, deadline=10.5,
    ) == (False, [])
    assert path_calls == 1


@pytest.mark.parametrize('hint_x', [None, 300.0, 0.0, 10000.0])
def test_frozen_onboard_3d_rejects_blocking_and_preserves_coordinates(hint_x):
    from app.inprogress_evaluator import _build_placed_nodes
    from app.models import CargoItem, PlacedOnboardItem, VehicleFloor
    from app.schedule_demo import _validate_suffix_with_frozen_onboard

    # Truck bed: L=400cm, W=200cm, H=200cm, rear door at x=400.
    vehicle = VehicleFloor(id='v1', plate_number='43C-001', length_cm=400, width_cm=200, height_cm=200, door_width_cm=200, payload_limit_kg=5000)
    # Cargo A & B already onboard and fixed at x=0..150 and x=150..300 covering full width (W=180cm)
    item_a = CargoItem(id='pkg-a', order_id='ord-a', length_cm=150, width_cm=180, height_cm=100, weight_kg=400)
    item_b = CargoItem(id='pkg-b', order_id='ord-b', length_cm=150, width_cm=180, height_cm=100, weight_kg=400)
    item_d = CargoItem(id='pkg-d', order_id='ord-d', length_cm=90, width_cm=180, height_cm=100, weight_kg=300)
    items_by_id = {'pkg-a': item_a, 'pkg-b': item_b, 'pkg-d': item_d}

    frozen = _build_placed_nodes([
        PlacedOnboardItem(item=item_a, x=0.0, y=0.0, z=0.0, placed_length_cm=150.0, placed_width_cm=180.0, placed_height_cm=100.0),
        PlacedOnboardItem(item=item_b, x=150.0, y=0.0, z=0.0, placed_length_cm=150.0, placed_width_cm=180.0, placed_height_cm=100.0),
    ])
    hints = {'pkg-d': schedule_demo.PlacedItem(
        item_id='pkg-d', order_id='ord-d', x=hint_x, y=0, z=0,
        length_cm=90, width_cm=180, height_cm=100, weight_kg=300,
    )} if hint_x is not None else None

    # Case 1: Pick up D near the rear door (x=300..390), then try to unload B BEFORE D -> D blocks B! Must REJECT (no shifting!).
    blocked_ok, _ = _validate_suffix_with_frozen_onboard(
        vehicle, None, frozen,
        [
            ('PICKUP', 'ord-d', ['pkg-d'], []),
            ('DELIVERY', 'ord-b', [], ['pkg-b']),
            ('DELIVERY', 'ord-d', [], ['pkg-d']),
            ('DELIVERY', 'ord-a', [], ['pkg-a']),
        ],
        items_by_id, preferred_placements=hints,
    )
    assert blocked_ok is False

    # Case 2: Pick up D near the rear door (x=300..390), unload D FIRST, then unload B, then A -> VALID and A,B never move!
    clear_ok, placements = _validate_suffix_with_frozen_onboard(
        vehicle, None, frozen,
        [
            ('PICKUP', 'ord-d', ['pkg-d'], []),
            ('DELIVERY', 'ord-d', [], ['pkg-d']),
            ('DELIVERY', 'ord-b', [], ['pkg-b']),
            ('DELIVERY', 'ord-a', [], ['pkg-a']),
        ],
        items_by_id, preferred_placements=hints,
    )
    assert clear_ok is True
    by_id_step0 = {p.item_id: p for p in placements[0]}
    assert (by_id_step0['pkg-a'].x, by_id_step0['pkg-a'].y, by_id_step0['pkg-a'].z) == (0.0, 0.0, 0.0)
    assert (by_id_step0['pkg-b'].x, by_id_step0['pkg-b'].y, by_id_step0['pkg-b'].z) == (150.0, 0.0, 0.0)
    assert by_id_step0['pkg-d'].x >= 300.0


def test_saved_packing_guides_long_suffix_without_reconstructing_it_from_scratch():
    from pathlib import Path
    from app.models import CargoItem, DemoStackingPolicy, PlacedItem, PlacedOnboardItem, VehicleFloor

    data = json.loads((Path(__file__).parent / 'fixtures/long_packing_tail.json').read_text())
    vehicle = VehicleFloor.model_validate(data['vehicle'])
    stacking = DemoStackingPolicy.model_validate(data['stacking'])
    items = {it['id']: CargoItem.model_validate(it) for it in data['items']}
    frozen = schedule_demo._build_placed_nodes([PlacedOnboardItem.model_validate(it) for it in data['frozen']])
    suffix = [tuple(stop) for stop in data['suffix']]
    hints = {pl['item_id']: PlacedItem.model_validate(pl) for pl in data['hints']}
    assert len(suffix) > 20
    ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(
        vehicle, stacking, frozen, suffix, items, monotonic() + 0.5,
        preferred_placements=hints,
    )
    assert ok, 'A recorded feasible long tail must remain usable within the ALNS repair budget'
    assert len(placements) == len(suffix) and placements[-1] == []


@pytest.mark.parametrize(('old_length', 'stacking', 'separate_cost', 'expected', 'stacked'), [
    (50, False, 100_000, ('old', 'new', 'new', 'old'), False),
    (65, False, 100_000, ('old', 'old', 'new', 'new'), False),
    (65, True, 100_000, ('old', 'new', 'new', 'old'), True),
    (65, False, 0, ('old', 'old'), False),
])
def test_daily_insertion_compares_middle_tail_and_separate_using_locked_load(
    old_length, stacking, separate_cost, expected, stacked,
):
    from app.models import PlacedItem
    from app.schedule_demo import Replay, ReplayStop, _optimize_active_onboard_routes, _simulate_full_route
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    orders = [order.model_copy(update={
        'id': oid, 'source_order_id': None, 'split_group_id': None,
        'items': [order.items[0].model_copy(update={'id': oid + '-box', 'order_id': oid,
                  'length_cm': length, 'weight_kg': weight, 'max_top_load_g': 3000})],
    }) for order, oid, length, weight in zip(base.orders, ('old', 'new'), (old_length, 40), (10, 1), strict=True)]
    old, new = orders
    vehicles = [base.vehicles[0], base.vehicles[0].model_copy(update={'id': 'spare', 'service_day_index': 1})]
    drivers = [base.drivers[0], base.drivers[0].model_copy(update={'id': 'spare-driver', 'service_day_index': 1})]
    positions = [0, 0, 1000, 8000, 1100, 1200]
    distances = [[abs(a - b) for b in positions] for a in positions]
    request = base.model_copy(update={
        'orders': orders, 'vehicles': vehicles, 'drivers': drivers,
        'distance_matrix_meters': distances, 'duration_matrix_seconds': [[d // 10 for d in row] for row in distances],
        'demo_stacking': base.demo_stacking if stacking else None,
    })
    orders_by_id = {order.id: order for order in orders}
    indexes = {'old': 2, 'new': 4}
    old_placement = PlacedItem(item_id='old-box', order_id='old', x=0, y=0, z=0, length_cm=old_length,
                               width_cm=50, height_cm=20, weight_kg=10)

    def route(vehicle_index, order, start, pickup_placements):
        vehicle = vehicles[vehicle_index]
        item_id = order.items[0].id
        sim = _simulate_full_route(request, vehicle, vehicle_index,
                                   [('PICKUP', order.id, [item_id], []), ('DELIVERY', order.id, [], [item_id])],
                                   orders_by_id, indexes, start)
        assert sim.feasible
        stops = [ReplayStop(location_name=stop.location_name, order_id=order.id, stop_type=stop.stop_type,
                           arrival_time_sec=stop.arrival_time_sec, departure_time_sec=stop.departure_time_sec,
                           items_loaded=stop.items_loaded, items_unloaded=stop.items_unloaded, placed_items=placed)
                 for stop, placed in zip(sim.scheduled_stops, [pickup_placements, []], strict=True)]
        return ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[vehicle_index].id,
                           start_time_sec=start, end_time_sec=sim.route_end_sec, total_driving_sec=sim.total_driving_sec,
                           stops=stops)

    active = route(0, old, DAY - 50, [old_placement])
    # The published appointment at the anchor includes waiting. A suffix must
    # start at the saved departure from that point, not recompute the approach.
    if old_length == 50:
        stop = active.stops[0]
        active.stops[0] = stop.model_copy(update={'arrival_time_sec': stop.arrival_time_sec + 150,
                                                  'departure_time_sec': stop.departure_time_sec + 150})
    separate = route(1, new, DAY + 28800, [old_placement.model_copy(update={
        'item_id': 'new-box', 'order_id': 'new', 'length_cm': 40, 'weight_kg': 1,
    })])
    items = {item.id: item for order in orders for item in order.items}
    routes, inserted = _optimize_active_onboard_routes(
        Replay(request, {}, 'test', 'test'), [active, separate], 2, [new], orders_by_id, indexes,
        items, monotonic() + 3,
        include_empty_suffix=True, departure_options={'new': (separate, separate_cost)},
    )
    assert tuple(stop.order_id for stop in routes[0].stops) == expected
    assert routes[0].stops[0] == active.stops[0]
    assert inserted == ({'new'} if len(expected) > 2 else set())
    assert (len(routes) == 1) == bool(inserted)
    if old_length == 50:
        assert routes[0].stops[1].arrival_time_sec == active.stops[0].departure_time_sec + distances[2][4] // 10
    if stacked:
        placed = {item.item_id: item for item in routes[0].stops[1].placed_items}
        assert (placed['old-box'].x, placed['old-box'].y, placed['old-box'].z) == (0, 0, 0)
        assert placed['new-box'].z == 20 and placed['new-box'].support_item_id == 'old-box'
    schedule_demo.verify_manifest(tuple(routes), orders)


@pytest.mark.parametrize('pickup_locked', [False, True])
def test_daily_transfer_keeps_locked_pickups_on_the_original_vehicle(pickup_locked):
    from app.schedule_demo import Replay, _optimize_active_onboard_routes, _project_timeline, _simulate_full_route
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    orders = [base.orders[0].model_copy(update={
        'id': oid, 'source_order_id': None, 'split_group_id': None,
        'items': [base.orders[0].items[0].model_copy(update={'id': f'{oid}-box', 'order_id': oid})],
    }) for oid in ('old', 'move', 'side')]
    by_id = {order.id: order for order in orders}
    indexes = {'old': 2, 'move': 4, 'side': 6}
    items = {item.id: item for order in orders for item in order.items}
    vehicles = [base.vehicles[0], base.vehicles[0].model_copy(update={'id': 'spare', 'service_day_index': 1})]
    drivers = [base.drivers[0], base.drivers[0].model_copy(update={'id': 'spare-driver', 'service_day_index': 1})]
    positions = [0, 0, 1000, 8000, 1100, 1200, 1100, 1200]
    distances = [[abs(a - b) for b in positions] for a in positions]
    request = base.model_copy(update={
        'orders': orders, 'vehicles': vehicles, 'drivers': drivers, 'demo_stacking': None,
        'distance_matrix_meters': distances, 'duration_matrix_seconds': [[d // 10 for d in row] for row in distances],
    })

    def make_route(slot, order_ids, start):
        vehicle = vehicles[slot]
        route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[slot].id,
                           start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
        specs = [spec for oid in order_ids for spec in [('PICKUP', oid, [f'{oid}-box'], []),
                                                        ('DELIVERY', oid, [], [f'{oid}-box'])]]
        sim = _simulate_full_route(request, vehicle, slot, specs, by_id, indexes, start)
        assert sim.feasible
        ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(vehicle, None, {}, specs, items)
        assert ok
        return _project_timeline(route, sim, [], placements)

    donor = make_route(0, ['move', 'old'] if pickup_locked else ['old', 'move'], DAY - 50)
    spare = make_route(1, ['side'], DAY + 28800)
    replay = Replay(request, {}, 'test', 'test')
    fixed, required = schedule_demo._release_daily_unpicked(
        replay, (donor,), 2, by_id, indexes, items, monotonic() + 3,
    )
    assert required == ({'old'} if pickup_locked else {'move'})
    joint = schedule_demo._daily_request(replay, 2, fixed, orders, indexes, required,
                                         schedule_demo.DemoSolverSettings(max_time_seconds=30), monotonic() + 10)
    assert joint is not None and set(joint.rolling_required_order_ids) == required
    assert {order.id for order in joint.orders} == ({'old', 'side'} if pickup_locked else {'move', 'side'})
    assert fixed[0].stops[0] == donor.stops[0]
    optimized = schedule_demo._daily_fleet_alns(
        replay, (donor, spare), 2, {'move', 'side'},
        {**by_id, 'side': by_id['side'].model_copy(update={'allowed_source_vehicle_ids': ['spare']})},
        indexes, items,
        monotonic() + 1, lambda: False,
    )
    assert optimized[0].stops[0] == donor.stops[0]
    assert ('move' in schedule_demo.planned_order_ids([optimized[0]])) == pickup_locked
    schedule_demo.verify_manifest(optimized, orders)
    # A new departure can take work even if Savings did not use that driver.
    side = by_id['side'].model_copy(update={'allowed_source_vehicle_ids': ['spare']})
    expanded = schedule_demo._daily_fleet_alns(
        replay, (donor,), 2, {'side'}, {**by_id, 'side': side}, indexes, items,
        monotonic() + 1, lambda: False, available=joint,
    )
    assert len(expanded) == 2 and expanded[1].driver_id == 'spare-driver'
    assert schedule_demo.planned_order_ids([expanded[1]]) == {'side'}
    assert expanded[0] == donor
    assert schedule_demo._daily_fleet_alns(
        replay, (donor,), 2, {'side'}, by_id, indexes, items,
        monotonic() + 1, lambda: True, available=joint,
    ) == (donor,)
    routes, moved = _optimize_active_onboard_routes(
        replay, [donor, spare], 2, [by_id['move']], by_id, indexes, items,
        monotonic() + 3, include_empty_suffix=True, departure_options={'move': (donor, None)},
        new_departures=(spare,),
    )
    assert routes[0].stops[0] == donor.stops[0]
    if pickup_locked:
        assert routes == [donor, spare] and not moved
    else:
        assert moved == {'move'}
        assert schedule_demo.planned_order_ids([routes[0]]) == {'old'}
        assert schedule_demo.planned_order_ids([routes[1]]) == {'move', 'side'}
    schedule_demo.verify_manifest(tuple(routes), orders)


@pytest.mark.parametrize('stacking', [False, True])
@pytest.mark.parametrize(('stop_before_gain', 'repair_delay'), [(False, 0), (True, 0), (False, 2)])
def test_daily_stop_uses_joint_active_schedule_in_step_two(monkeypatch, stacking, stop_before_gain, repair_delay):
    base = comparison_request()
    orders = [base.orders[0].model_copy(update={
        'id': oid, 'source_order_id': None, 'split_group_id': None,
        'items': [base.orders[0].items[0].model_copy(update={'id': f'{oid}-box', 'order_id': oid})],
    }) for oid in ('old', 'move', 'new')]
    vehicles = [base.vehicles[0], base.vehicles[0].model_copy(update={'id': 'spare', 'service_day_index': 1})]
    drivers = [base.drivers[0], base.drivers[0].model_copy(update={'id': 'spare-driver', 'service_day_index': 1})]
    positions = [0, 0, 1000, 8000, 1100, 1200, 1100, 1200]
    distances = [[abs(a - b) for b in positions] for a in positions]
    base = base.model_copy(update={
        'orders': orders, 'vehicles': vehicles, 'drivers': drivers,
        'demo_stacking': base.demo_stacking if stacking else None,
        'distance_matrix_meters': distances,
        'duration_matrix_seconds': [[d // 10 for d in row] for row in distances],
    })
    by_id = {o.id: o for o in orders}
    indexes = {o.id: 2 + 2 * i for i, o in enumerate(orders)}
    items = {item.id: item for o in orders for item in o.items}
    specs = [(kind, oid, [f'{oid}-box'] if kind == 'PICKUP' else [],
              [f'{oid}-box'] if kind == 'DELIVERY' else [])
             for oid in ('old', 'move') for kind in ('PICKUP', 'DELIVERY')]
    sim = schedule_demo._simulate_full_route(base, vehicles[0], 0, specs, by_id, indexes, DAY - 50)
    assert sim.feasible
    ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(
        vehicles[0], base.demo_stacking, {}, specs, items)
    assert ok
    route = schedule_demo._project_timeline(ReplayRoute(
        route_id=vehicles[0].id, vehicle_id=vehicles[0].id, driver_id=drivers[0].id,
        start_time_sec=DAY - 50, end_time_sec=DAY - 50, total_driving_sec=0, stops=[],
    ), sim, [], placements)
    replay = schedule_demo.Replay(base, {}, 'test', 'test')
    previous = DemoSnapshot(replay_version=replay.version, owner_id='u', day=1,
                            additions=(), routes=(route,), daily_dispatch=True)
    # No standalone seed: the continuing crew itself must serve the new order.
    monkeypatch.setattr(schedule_demo, 'MultiStartFleetOptimizer',
                        lambda *a, **kw: SimpleNamespace(solve=lambda **_: SimpleNamespace(
                            candidates=[], no_plan_status='TIMEOUT')))
    stop = Event()
    stage = []
    telemetry = []
    job_id = uuid4()
    job = schedule_demo.DemoReplanJob(owner_id='u', snapshot_key=uuid4(), stop=stop)
    monkeypatch.setitem(schedule_demo._REPLAN_JOBS, job_id, job)
    client = TestClient(app)
    stop_url = f'{ENDPOINT}/replan/jobs/{job_id}/stop'
    assert client.post(stop_url, json={'owner_id': 'u'}).status_code == 409
    assert client.post(stop_url, json={'owner_id': 'other'}).status_code == 404

    if repair_delay:
        # A valid insertion can outlast the old 1.5s neighbourhood limit.
        insert = schedule_demo._optimize_active_onboard_routes
        elapsed = 0

        def delayed_insert(*args, **kwargs):
            nonlocal elapsed
            elapsed = repair_delay
            return insert(*args, **kwargs)

        monkeypatch.setattr(schedule_demo, 'monotonic', lambda: monotonic() + elapsed)
        monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', delayed_insert)

    def progress(payload):
        telemetry.append(payload)
        if payload.get('phase') == 'ALNS' and payload.get('served_count') == (1 if stop_before_gain else 2):
            assert stage[-1] == 1
            job.convergence = dict(payload)
            job.step_index = stage[-1]
            for _ in range(2):
                response = client.post(stop_url, json={'owner_id': 'u'})
                assert response.status_code == 200
                assert response.json()['status'] == 'STOP_REQUESTED'

    result = schedule_demo.replan(
        replay, previous, 2, (), schedule_demo.DemoSolverSettings(max_time_seconds=20),
        stop_event=stop, convergence_hook=progress,
        progress_hook=lambda index, *_: stage.append(index),
    )
    assert stop.is_set(), 'Step 2 must search old editable orders and new orders together'
    assert result.replan_candidate_count == 2
    assert schedule_demo.planned_order_ids(result.routes) == (
        {'old', 'move'} if stop_before_gain else {'old', 'move', 'new'})
    old_route = next(r for r in result.routes if r.route_id == route.route_id)
    assert old_route.stops[0] == route.stops[0]
    assert telemetry[-1]['candidate_count'] == 2
    assert telemetry[-1]['served_count'] == (1 if stop_before_gain else 2)
    if not stop_before_gain:
        assert next(event['cycle'] for event in telemetry if event['served_count'] == 2) == 1
    assert telemetry[-1]['best_score'] is not None
    schedule_demo.verify_manifest(result.routes, orders[:2] if stop_before_gain else orders)
    assert not schedule_demo._daily_resource_conflicts(base, result.routes)


def test_replan_caps_backlog_before_seeding_or_dispatch(monkeypatch):
    replay = load_replay()
    orders = replay.request.orders
    selected = []

    class Captured(Exception):
        pass

    def capture(request, **kwargs):
        selected.extend(request.orders)
        raise Captured()

    monkeypatch.setattr(schedule_demo, '_create_multi_start_optimizer', capture)
    monkeypatch.setattr(schedule_demo, 'compute_fleet_scaled_rolling_caps', lambda **kwargs: (219, 80000))
    previous = DemoSnapshot(replay_version=replay.version, owner_id='u', day=1, additions=(),
                            routes=(), daily_dispatch=True)
    with pytest.raises(Captured):
        schedule_demo._replan_daily(replay, previous, 2, (), schedule_demo.DemoSolverSettings())
    assert len(selected) == 219 < len(orders)


def test_daily_request_scales_overnight_capacity_and_package_cap():
    replay = load_replay()
    base = replay.request
    indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}

    tight = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(max_time_seconds=120, search_time_seconds=60),
        monotonic() + 120,
    )
    standard = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(max_time_seconds=200, search_time_seconds=132),
        monotonic() + 200,
    )
    assert tight is not None and standard is not None
    # Overnight-capable drivers expand the Day-1 candidate pool well beyond the 9h shift clamp (138).
    assert len(standard.orders) > 180
    assert sum(len(o.items) for o in standard.orders) <= 132 * 17
    # Tighter search budget scales the 3D-audit package cap down proportionally.
    assert sum(len(o.items) for o in tight.orders) <= 60 * 17
    assert len(tight.orders) < len(standard.orders)


@pytest.mark.parametrize('day, expected', [(1, 254), (2, 285), (3, 320)])
def test_daily_request_reserves_reopened_orders_and_budgets_remaining_crews(day, expected):
    replay = load_replay()
    base = replay.request
    indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}
    required = {o.id for o in base.orders[:10]}
    request = schedule_demo._daily_request(
        replay, day, (), base.orders, indexes, required, schedule_demo.DemoSolverSettings(),
        monotonic() + 120, reopened_ids=required,
    )
    assert request is not None
    selected = {o.id for o in request.orders}
    assert required <= selected
    assert len(selected) == len(request.orders) == expected


def test_regional_empty_return_reuses_driver_after_rest_and_preserves_manifest():
    replay = load_replay('lk200')
    base = replay.request
    vehicle, driver = base.vehicles[3], base.drivers[3]
    orders = {o.id: o for o in base.orders}
    indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}
    by_number = {o.order_number: o for o in base.orders}
    specs = []
    for n in (46, 45, -46, -45, 48, 165, -165, -48, 78, -78, 111, -111, 79, -79, 127, -127, 167, -167):
        order = by_number[f'LK200-{abs(n):03}']
        ids = [item.id for item in order.items]
        specs.append(('PICKUP', order.id, ids, []) if n > 0 else ('DELIVERY', order.id, [], ids))
    start = replay.window(1)[0]
    sim = schedule_demo._simulate_full_route(base, vehicle, 3, specs, orders, indexes, start)
    assert sim.feasible and sim.route_end_sec > DAY
    placed = [[] for _ in specs]
    cost = schedule_demo._demo_timeline_breakdown(base, vehicle, driver, 3, sim, placed, orders, indexes)
    original = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.source_vehicle_id,
                           driver_id=driver.source_driver_id, start_time_sec=start, end_time_sec=sim.route_end_sec,
                           total_driving_sec=sim.total_driving_sec, stops=[])
    route = schedule_demo._project_timeline(original, sim, [], placed).model_copy(update={
        'cost_vnd': cost.total_cost_vnd, 'cost_breakdown': schedule_demo._route_cost_to_demo_cost(cost),
    })

    def split(routes, checkpoint=0):
        return schedule_demo._regional_returns(replay, routes, checkpoint, orders, indexes, monotonic() + 2)
    pair = split((route,))[route.route_id]
    left, right = (part[0] for part in pair)
    assert left.end_time_sec <= 19 * 3600 and right.start_time_sec == replay.window(2)[0]
    assert left.driver_id == right.driver_id and left.vehicle_id == right.vehicle_id
    assert left.route_id != right.route_id and right.end_time_sec <= 2 * DAY
    assert not schedule_demo._daily_resource_conflicts(base, (left, right))
    assert left.cost_vnd + right.cost_vnd < route.cost_vnd
    assert [(s.stop_type, s.order_id, s.items_loaded, s.items_unloaded)
            for s in left.stops + right.stops] == specs
    assert not split((route,), DAY)
    assert not split((route, right))
    assert not split((route.model_copy(update={'cost_vnd': 1}),))
    assert not split((route.model_copy(update={'stops': [
        s.model_copy(update={'transfer_role': 'HANDOFF_OUT'}) if i == 3 else s
        for i, s in enumerate(route.stops)]}),))


def test_lk200_convergence_matches_backend_crew_selection_and_reconsiders_backlog():
    replay = load_replay('lk200')
    base = replay.request
    indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}
    settings = schedule_demo.DemoSolverSettings()
    first = schedule_demo._daily_request(replay, 1, (), base.orders, indexes, set(), settings, monotonic() + 120)
    assert first is not None
    # Reference result from sizeRollingDispatch on the same road matrix and day-one shifts.
    deferred = {f'LK200-{i:03}' for i in (51, 59, 71, 84, 88, 92, 116, 127, 131, 132, 139, 140,
                                          141, 148, 152, 159, 161, 163, 165, 167, 171, 172, 179,
                                          180, 183, 187, 191, 199)}
    assert [o.id for o in first.orders] == [o.id for o in base.orders if o.order_number not in deferred]
    assert sum(len(o.items) for o in first.orders) == 525
    backlog = [o for o in base.orders if o.order_number in deferred]
    second = schedule_demo._daily_request(replay, 2, (), backlog, indexes, set(), settings, monotonic() + 120)
    assert second is not None
    # Every deferred order must be reconsidered. The second shift also has finite capacity.
    remaining = {f'LK200-{i:03}' for i in (116, 132, 140, 152, 171, 191)}
    assert {o.order_number for o in second.orders} == deferred - remaining
    third = schedule_demo._daily_request(replay, 3, (), [o for o in backlog if o.order_number in remaining],
                                         indexes, set(), settings, monotonic() + 120)
    assert third is not None and {o.order_number for o in third.orders} == remaining - {'LK200-171'}
    fourth = schedule_demo._daily_request(replay, 4, (), [o for o in backlog if o.order_number == 'LK200-171'],
                                          indexes, set(), settings, monotonic() + 120)
    assert fourth is not None and [o.order_number for o in fourth.orders] == ['LK200-171']


@pytest.mark.parametrize('stop_early', [False, True])
@pytest.mark.parametrize('omit_commitment', [False, True])
def test_daily_reallocation_compares_the_same_backlog_without_losing_committed_cargo(monkeypatch, omit_commitment, stop_early):
    from app.models import OptimizedRoute, SpatialValidationResult
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    orders = [base.orders[0].model_copy(update={
        'id': oid, 'source_order_id': None, 'split_group_id': None,
        'items': [base.orders[0].items[0].model_copy(update={'id': f'{oid}-box', 'order_id': oid})],
    }) for oid in ('onboard', 'locked', 'released', 'wait-1', 'wait-2')]
    vehicles = [base.vehicles[0], base.vehicles[0].model_copy(update={'id': 'spare', 'service_day_index': 1})]
    drivers = [base.drivers[0], base.drivers[0].model_copy(update={'id': 'spare-driver', 'service_day_index': 1})]
    positions = [0, 120_000, 100, 1000, 800, 900, 120_000, 121_000, 120_000, 121_000, 121_000, 122_000]
    distances = [[abs(a - b) for b in positions] for a in positions]
    base = base.model_copy(update={
        'orders': orders, 'vehicles': vehicles, 'drivers': drivers,
        'distance_matrix_meters': distances, 'duration_matrix_seconds': [[d // 10 for d in row] for row in distances],
    })
    by_id = {order.id: order for order in orders}
    indexes = {order.id: len(vehicles) + 2 * i for i, order in enumerate(orders)}
    items = {item.id: item for order in orders for item in order.items}
    replay = schedule_demo.Replay(base, {}, 'test', 'test')

    def make_route(slot, operations, start):
        vehicle = vehicles[slot]
        specs = [(kind, oid, [f'{oid}-box'] if kind == 'PICKUP' else [], [f'{oid}-box'] if kind == 'DELIVERY' else [])
                 for kind, oid in operations]
        sim = schedule_demo._simulate_full_route(base, vehicle, slot, specs, by_id, indexes, start)
        assert sim.feasible
        ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(vehicle, base.demo_stacking, {}, specs, items)
        assert ok
        route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[slot].id,
                            start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
        packed_route = schedule_demo._project_timeline(route, sim, [], placements)
        packing = schedule_demo._packing_view(packed_route, vehicle, base.demo_stacking)
        assert packing is not None
        return OptimizedRoute(
            route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[slot].id,
            service_day_index=vehicle.service_day_index, start_time_sec=start, end_time_sec=sim.route_end_sec,
            plate_number=vehicle.plate_number, vehicle_length_cm=vehicle.length_cm, vehicle_width_cm=vehicle.width_cm,
            total_distance_km=sim.total_distance_meters / 1000, total_duration_minutes=(sim.route_end_sec - start) / 60,
            total_driving_sec=sim.total_driving_sec, stops=sim.scheduled_stops,
            spatial_validation=SpatialValidationResult(is_valid=True, step_states=packing.steps),
        )

    def pairs(order_ids):
        return [(kind, oid) for oid in order_ids for kind in ('PICKUP', 'DELIVERY')]

    previous_route = schedule_demo.project_route(make_route(0, [
        ('PICKUP', 'onboard'), ('PICKUP', 'locked'), ('DELIVERY', 'locked'), ('DELIVERY', 'onboard'),
        *pairs(['released']),
    ], DAY - 50))
    assert schedule_demo._locked_prefix_length(previous_route, DAY) == 2
    assert {item.item_id for item in previous_route.stops[1].placed_items} == {'onboard-box', 'locked-box'}
    previous = DemoSnapshot(replay_version=replay.version, owner_id='u', day=1, additions=(),
                            routes=(previous_route,), daily_dispatch=True)
    issued = []
    stop = schedule_demo.Event()

    class FleetSolver:
        def __init__(self, request, *, cancel_event=None):
            self.request = request
            issued.append(request)

        def solve(self, *, max_candidates):
            if stop_early:
                stop.set()
            selected = [order.id for order in self.request.orders if order.id != 'released' or not omit_commitment]
            route = make_route(1, pairs(selected), replay.window(2)[0])
            return SimpleNamespace(candidates=[SimpleNamespace(result=SimpleNamespace(routes=[route]))])

    # The old fleet would select only one waiting order. Size once after reopening the pickup.
    def pool_limits(*, required_order_count, **kwargs):
        return (3, 2) if required_order_count else (1, 1)

    monkeypatch.setattr(schedule_demo, 'compute_fleet_scaled_rolling_caps', pool_limits)
    monkeypatch.setattr(schedule_demo, 'MultiStartFleetOptimizer', FleetSolver)
    monkeypatch.setattr(schedule_demo, 'refine_plan_with_transfers', lambda _request, plan, **_: (plan, ()))
    monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', lambda _replay, routes, *_, **__: (routes, set()))

    result = schedule_demo.replan(
        replay, previous, 2, (), schedule_demo.DemoSolverSettings(max_time_seconds=30), stop_event=stop,
    )

    joint = issued[0]
    assert result.replan_candidate_count == 3
    if stop_early:
        assert len(issued) == 1
    else:
        assert len(issued) == 2
        assert {order.id for order in issued[1].orders} == {'wait-1', 'wait-2'}
    assert {order.id for order in joint.orders} == {'wait-1', 'wait-2', 'released'}
    assert joint.rolling_required_order_ids == ['released']
    assert result.routes[0].stops[:2] == previous_route.stops[:2]
    assert result.routes[0].stops[2].placed_items == [
        item for item in previous_route.stops[1].placed_items if item.item_id == 'onboard-box'
    ]
    if stop_early and omit_commitment:
        assert result.routes == previous.routes
        schedule_demo.verify_manifest(result.routes, orders[:3])
        return
    reallocated = any('released' in schedule_demo.planned_order_ids([r])
                      for r in result.routes if r.route_id != previous_route.route_id)
    assert reallocated is (not omit_commitment)
    schedule_demo.verify_manifest(result.routes, orders)


def test_replan_daily_skips_full_fleet_solve_when_no_waiting_orders(monkeypatch):
    from app.schedule_demo import DemoSnapshot, Replay, _project_timeline, _replan_daily, _simulate_full_route
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    order = base.orders[0].model_copy(update={
        'id': 'only-order', 'source_order_id': None, 'split_group_id': None,
        'items': [base.orders[0].items[0].model_copy(update={'id': 'only-box', 'order_id': 'only-order'})],
    })
    vehicle = base.vehicles[0]
    driver = base.drivers[0]
    request = base.model_copy(update={
        'orders': [order], 'vehicles': [vehicle], 'drivers': [driver], 'demo_stacking': None,
        'distance_matrix_meters': [[0, 1000, 3000], [1000, 0, 2000], [3000, 2000, 0]],
        'duration_matrix_seconds': [[0, 100, 300], [100, 0, 200], [300, 200, 0]],
    })
    route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=driver.id,
                        start_time_sec=DAY - 50, end_time_sec=DAY - 50, total_driving_sec=0, stops=[])
    specs = [('PICKUP', order.id, ['only-box'], []), ('DELIVERY', order.id, [], ['only-box'])]
    sim = _simulate_full_route(request, vehicle, 0, specs, {order.id: order}, {order.id: 1}, DAY - 50)
    assert sim.feasible
    ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(vehicle, None, {}, specs, {'only-box': order.items[0]})
    assert ok
    active_route = _project_timeline(route, sim, [], placements)
    assert active_route.start_time_sec < DAY < active_route.end_time_sec

    called = False

    class ForbiddenOptimizer:
        def __init__(self, *args, **kwargs):
            nonlocal called
            called = True

    monkeypatch.setattr(schedule_demo, 'MultiStartFleetOptimizer', ForbiddenOptimizer)
    snap = DemoSnapshot(replay_version='v', owner_id='u', day=1, additions=(), routes=(active_route,), daily_dispatch=True)
    next_snap = _replan_daily(
        Replay(request, {}, 'test', 'v'), snap, 2, (),
        schedule_demo.DemoSolverSettings(max_time_seconds=60, search_time_seconds=30),
    )
    assert not called
    assert next_snap.day == 2
    assert schedule_demo.planned_order_ids(next_snap.routes) == {'only-order'}


@pytest.mark.parametrize('day', [2, 3])
def test_daily_active_crew_takes_backlog_and_new_order_before_departures(day, monkeypatch):
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    checkpoint = (day - 1) * DAY
    orders = [
        base.orders[0].model_copy(update={
            'id': oid, 'source_order_id': None, 'split_group_id': None,
            'ordered_at_sec': placed, 'pickup_window_start_sec': placed,
            'items': [base.orders[0].items[0].model_copy(update={'id': oid, 'order_id': oid})],
        })
        for oid, placed in [('old', 0), ('backlog', 1), ('new', checkpoint), ('future', checkpoint + DAY)]
    ]
    matrix = [[abs(a - b) for a in range(9)] for b in range(9)]
    request = base.model_copy(update={
        'vehicles': [base.vehicles[0].model_copy(update={'service_day_index': day - 2})],
        'drivers': [base.drivers[0].model_copy(update={'service_day_index': day - 2})],
        'orders': orders, 'distance_matrix_meters': matrix,
        'duration_matrix_seconds': [[100 * n for n in row] for row in matrix],
    })
    vehicle = request.vehicles[0]
    start = checkpoint - 50
    route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=request.drivers[0].id,
                        start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
    specs = [('PICKUP', 'old', ['old'], []), ('DELIVERY', 'old', [], ['old'])]
    sim = schedule_demo._simulate_full_route(request, vehicle, 0, specs, {'old': orders[0]}, {'old': 1}, start)
    ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(
        vehicle, request.demo_stacking, {}, specs, {'old': orders[0].items[0]},
    )
    assert ok and sim.feasible
    active = schedule_demo._project_timeline(route, sim, [], placements)
    previous = schedule_demo.DemoSnapshot(replay_version='v', owner_id='u', day=day - 1, additions=(),
                                          routes=(active,), daily_dispatch=True)
    monkeypatch.setattr(schedule_demo, '_create_multi_start_optimizer',
                        lambda *a, **kw: pytest.fail('No spare departure needed'))
    result = schedule_demo._replan_daily(
        schedule_demo.Replay(request, {}, 'test', 'v'), previous, day, (),
        schedule_demo.DemoSolverSettings(max_time_seconds=30),
    )
    assert result.replan_candidate_count == 2
    assert result.dispatch_status is None
    assert len(result.routes) == 1 and result.routes[0].stops[0] == active.stops[0]
    schedule_demo.verify_manifest(result.routes, orders[:3])


@pytest.mark.parametrize('second_allowed', [True, False])
@pytest.mark.parametrize('bulky', [False, True])
def test_active_split_needs_every_package_on_a_compatible_route(second_allowed, bulky):
    base = comparison_request()
    vehicles = [base.vehicles[0].model_copy(update={'id': name}) for name in ('v1', 'v2')]
    drivers = [base.drivers[0].model_copy(update={'id': name}) for name in ('d1', 'd2')]
    orders = {}
    for oid, weights in [('a', [10]), ('b', [10]), ('large', [600, 600])]:
        orders[oid] = base.orders[0].model_copy(update={
            'id': oid, 'source_order_id': None, 'split_group_id': None,
            'allowed_source_vehicle_ids': ['v1'] if oid == 'large' and not second_allowed else None,
            'items': [base.orders[0].items[0].model_copy(update={
                'id': f'{oid}-{n}', 'order_id': oid, 'weight_kg': weight,
            }) for n, weight in enumerate(weights)],
        })
    if bulky:
        for item in orders['large'].items:
            item.weight_kg = 10
            item.length_cm = 60
            item.height_cm = 90
    matrix = [[abs(a - b) * 100 for a in range(8)] for b in range(8)]
    request = base.model_copy(update={
        'vehicles': vehicles, 'drivers': drivers, 'orders': list(orders.values()),
        'distance_matrix_meters': matrix, 'duration_matrix_seconds': matrix,
    })
    indexes = {'a': 2, 'b': 4, 'large': 6}
    items = {it.id: it for order in orders.values() for it in order.items}
    fixed = []
    for n, oid in enumerate(('a', 'b')):
        vehicle = vehicles[n]
        start = DAY - 50
        route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[n].id,
                            start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
        specs = [('PICKUP', oid, [f'{oid}-0'], []), ('DELIVERY', oid, [], [f'{oid}-0'])]
        sim = schedule_demo._simulate_full_route(request, vehicle, n, specs, orders, indexes, start)
        ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(
            vehicle, request.demo_stacking, {}, specs, items,
        )
        assert sim.feasible and ok
        fixed.append(schedule_demo._project_timeline(route, sim, [], placements))
    routes, added = schedule_demo._seed_active_freight(
        schedule_demo.Replay(request, {}, 'test', 'v'), tuple(fixed), 2, [orders['large']],
        orders, indexes, items, monotonic() + 10, lambda: False,
    )
    if second_allowed:
        assert added == {'large'}
        assert all('large' in schedule_demo.planned_order_ids([r]) for r in routes)
        schedule_demo.verify_manifest(tuple(routes), list(orders.values()))
    else:
        assert not added and routes == fixed

    stop = Event()
    progress = []

    def stop_after_allocation(payload):
        progress.append(payload)
        if payload['served_count'] == 1:
            stop.set()

    optimized = schedule_demo._daily_fleet_alns(
        schedule_demo.Replay(request, {}, 'test', 'v'), tuple(fixed), 2, {'large'},
        orders, indexes, items, monotonic() + 2, stop.is_set,
        convergence_hook=stop_after_allocation,
    )
    assert progress[0]['phase'] == 'ALNS' and progress[0]['served_count'] == 0
    if second_allowed:
        assert stop.is_set()
        assert next(p['cycle'] for p in progress if p['served_count']) == 1
        assert progress[-1]['served_count'] == progress[-1]['candidate_count'] == 1
        assert all('large' in schedule_demo.planned_order_ids([r]) for r in optimized)
        schedule_demo.verify_manifest(optimized, list(orders.values()))
    else:
        assert not stop.is_set() and optimized == tuple(fixed)
    assert all(after.stops[0] == before.stops[0] for after, before in zip(optimized, fixed, strict=True))


def test_absorb_small_departures_eliminates_two_order_trip_when_cheaper():
    from app.schedule_demo import (
        Replay,
        _absorb_small_departures_into_active_routes,
        _project_timeline,
        _simulate_full_route,
    )
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    orders = [
        base.orders[0].model_copy(update={
            'id': oid, 'source_order_id': None, 'split_group_id': None,
            'items': [base.orders[0].items[0].model_copy(update={'id': f'{oid}-box', 'order_id': oid})],
        })
        for oid in ('old', 'n1', 'n2')
    ]
    by_id = {o.id: o for o in orders}
    indexes = {'old': 2, 'n1': 4, 'n2': 6}
    items = {it.id: it for o in orders for it in o.items}
    v0 = base.vehicles[0].model_copy(update={'id': 'v0', 'source_vehicle_id': 'v0', 'fixed_operating_cost_vnd': 500_000})
    v1 = base.vehicles[0].model_copy(update={'id': 'v1', 'source_vehicle_id': 'v1', 'service_day_index': 1, 'fixed_operating_cost_vnd': 500_000})
    d0 = base.drivers[0].model_copy(update={'id': 'd0', 'source_driver_id': 'd0', 'trip_base_pay_vnd': 300_000})
    d1 = base.drivers[0].model_copy(update={'id': 'd1', 'source_driver_id': 'd1', 'service_day_index': 1, 'trip_base_pay_vnd': 300_000})
    # Positions along a straight corridor so inserting n1 & n2 into v0 costs negligible detour
    # compared to opening v1 (800k+ fixed + trip pay).
    positions = [0, 0, 1000, 5000, 5100, 5200, 5300, 5400]
    distances = [[abs(a - b) for b in positions] for a in positions]
    request = base.model_copy(update={
        'orders': orders, 'vehicles': [v0, v1], 'drivers': [d0, d1], 'demo_stacking': None,
        'distance_matrix_meters': distances, 'duration_matrix_seconds': [[d // 10 for d in row] for row in distances],
    })

    def build_route(slot, oids, start):
        veh = [v0, v1][slot]
        drv = [d0, d1][slot]
        route = ReplayRoute(route_id=veh.id, vehicle_id=veh.id, driver_id=drv.id,
                            start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
        specs = [spec for oid in oids for spec in [('PICKUP', oid, [f'{oid}-box'], []),
                                                   ('DELIVERY', oid, [], [f'{oid}-box'])]]
        sim = _simulate_full_route(request, veh, slot, specs, by_id, indexes, start)
        assert sim.feasible
        ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(veh, None, {}, specs, items)
        assert ok
        return _project_timeline(route, sim, [], placements)

    active = build_route(0, ['old'], DAY - 50)
    small_dep = build_route(1, ['n1', 'n2'], DAY + 28800)
    replay = Replay(request, {}, 'test', 'test')

    # Case 1: donor_cost is high (includes fixed + trip pay) -> absorbs both n1 & n2 atomically and removes small_dep.
    updated, absorbed, removed = _absorb_small_departures_into_active_routes(
        replay, [active, small_dep], 2, {id(small_dep): 1_200_000}, by_id, indexes, items, monotonic() + 5,
    )
    assert removed == {id(small_dep)}
    assert absorbed == {'n1', 'n2'}
    assert len(updated) == 1
    assert updated[0].stops[0] == active.stops[0]
    assert schedule_demo.planned_order_ids(updated) == {'old', 'n1', 'n2'}
    schedule_demo.verify_manifest(tuple(updated), orders)

    # Case 2: donor_cost too small -> rolls back atomically, keeping both trips intact.
    kept, absorbed2, removed2 = _absorb_small_departures_into_active_routes(
        replay, [active, small_dep], 2, {id(small_dep): 1}, by_id, indexes, items, monotonic() + 5,
    )
    assert not removed2 and not absorbed2
    assert kept == [active, small_dep]


def test_lk200_cargo_and_day_one_availability():
    replay = load_replay('lk200')
    req = replay.request
    assert len({v.source_vehicle_id for v in req.vehicles}) == 24
    assert len({d.source_driver_id for d in req.drivers}) == 24
    assert len({p.warehouse_location_id for o in req.orders
                for p in (o.pickup_location, o.delivery_location)}) == 38
    assert {len(o.items) for o in req.orders} == set(range(1, 6))
    start, _ = replay.window(1)
    assert len(req.orders) == 200
    assert all(o.ordered_at_sec <= start
               and o.pickup_window_start_sec <= start <= o.pickup_window_end_sec
               and o.delivery_window_start_sec <= start <= o.delivery_window_end_sec
               for o in req.orders)
    first_day = [o.pickup_location.warehouse_location_id for o in req.orders]
    depots = {d.home_location_id for d in req.drivers}
    assert len(depots) == 24
    assert all(first_day.count(depot) >= 2 for depot in depots)
    capacity = max(v.payload_limit_kg for v in req.vehicles)
    assert [o.order_number for o in req.orders
            if sum(p.weight_kg for p in o.items) > capacity] == ['LK200-014']
    volume = max(v.length_cm * v.width_cm * v.height_cm for v in req.vehicles)
    ratios = [p.length_cm * p.width_cm * p.height_cm / volume for o in req.orders for p in o.items]
    assert min(ratios) >= 0.05
    assert 0.30 <= max(ratios) <= 0.40


def test_dataset_200_loads_30_warehouses_17_crews_and_supports_job_apply(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)

    meta_500 = client.get(ENDPOINT).json()
    assert meta_500['dataset_id'] == '500'
    assert [item['id'] for item in meta_500['available_datasets']] == ['500', '200', 'rolling_500_20_30', 'lk200']

    meta_rolling = client.get(ENDPOINT, params={'dataset_id': 'rolling_500_20_30'}).json()
    assert (meta_rolling['dataset_id'], meta_rolling['dataset_name']) == (
        'rolling_500_20_30',
        'rolling_500_orders_20_warehouses_30_crews.json',
    )
    assert (meta_rolling['order_count'], meta_rolling['package_count']) == (500, 2542)
    replay_rolling = load_replay('rolling_500_20_30')
    assert len({v.source_vehicle_id or v.id for v in replay_rolling.request.vehicles}) == 30
    assert len({d.source_driver_id or d.id for d in replay_rolling.request.drivers}) == 30
    assert replay_rolling.template_indexes == {}
    assert replay_rolling.branch == ''

    meta_200 = client.get(ENDPOINT, params={'dataset_id': '200'}).json()
    assert (meta_200['dataset_id'], meta_200['dataset_name']) == ('200', 'deploy_200_orders.json')
    assert (meta_200['order_count'], meta_200['package_count']) == (200, 800)
    assert client.get(ENDPOINT, params={'dataset_id': 'unknown'}).status_code == 400

    replay_200 = load_replay('200')
    warehouses = {
        loc.warehouse_location_id
        for order in replay_200.request.orders
        for loc in (order.pickup_location, order.delivery_location)
    }
    assert len(warehouses) == 30
    assert len({v.source_vehicle_id or v.id for v in replay_200.request.vehicles}) == 17
    assert len({d.source_driver_id or d.id for d in replay_200.request.drivers}) == 17

    def fake_initial_200(replay, _job_id, job):
        assert replay.dataset_id == '200'
        assert len(replay.request.orders) == 200
        job.candidates = ((
            DemoCandidate(number=1, trip_count=0, driver_count=0, orders_day_one=0, cost_vnd=0),
            DemoSnapshot(
                replay_version=replay.version,
                owner_id=job.owner_id,
                day=1,
                additions=(),
                routes=(),
                daily_dispatch=True,
            ),
        ),)
        job.status = 'SUCCEEDED'

    monkeypatch.setattr(schedule_demo, '_solve_initial_demo', fake_initial_200)
    pending = client.post(f'{ENDPOINT}/jobs', json={'owner_id': 'demo-200', 'request_id': str(uuid4()), 'dataset_id': '200'})
    assert pending.status_code == 202
    job_id = pending.json()['id']
    deadline = monotonic() + 5
    while client.get(f'{ENDPOINT}/jobs/{job_id}', params={'owner_id': 'demo-200'}).json()['status'] != 'SUCCEEDED':
        assert monotonic() < deadline
        sleep(0.02)
    applied = client.post(f'{ENDPOINT}/jobs/{job_id}/apply', json={'owner_id': 'demo-200', 'candidate_number': 1})
    assert applied.status_code == 200
    body = applied.json()
    assert body['dataset_id'] == '200'
    assert body['dataset_name'] == 'deploy_200_orders.json'
    assert len(body['orders']) == 200
    assert len(body['drivers']) == 17


def test_rolling_100_database_snapshot_loads_and_matches_jobs_without_changing_list(tmp_path, monkeypatch):
    from random import Random

    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)

    meta_500 = client.get(ENDPOINT).json()
    assert [item['id'] for item in meta_500['available_datasets']] == ['500', '200', 'rolling_500_20_30', 'lk200']

    replay_100 = load_replay('rolling_100_10_8')
    req_100 = replay_100.request
    assert len(req_100.orders) == 100
    assert sum(len(order.items) for order in req_100.orders) == 340
    assert all(
        item.length_cm * item.width_cm * item.height_cm > 500_000
        for order in req_100.orders
        for item in order.items
    )
    assert len({v.source_vehicle_id or v.id for v in req_100.vehicles}) == 8
    assert len({d.source_driver_id or d.id for d in req_100.drivers}) == 8
    warehouses = {
        loc.warehouse_location_id
        for order in req_100.orders
        for loc in (order.pickup_location, order.delivery_location)
    }
    assert len(warehouses) == 10
    assert replay_100.template_indexes == {}
    assert replay_100.branch == ''
    timed_pickups = {
        order.order_number: (order.pickup_window_start_sec, order.pickup_window_end_sec)
        for order in req_100.orders
        if (order.pickup_window_start_sec, order.pickup_window_end_sec) != (0, 604800)
    }
    assert timed_pickups == {'RL100-003': (36000, 39600), 'RL100-012': (50400, 54000)}
    assert all(
        order.delivery_window_start_sec == 0
        and order.delivery_window_end_sec == 604800
        for order in req_100.orders
    )

    indexes = {order.id: len(req_100.vehicles) + 2 * i for i, order in enumerate(req_100.orders)}
    deadline = monotonic() + 60.0
    sizing_inputs = []
    calculate_caps = schedule_demo.compute_fleet_scaled_rolling_caps

    def capture_sizing(**kwargs):
        sizing_inputs.append(kwargs)
        return calculate_caps(**kwargs)

    with monkeypatch.context() as sizing:
        sizing.setattr(schedule_demo, 'compute_fleet_scaled_rolling_caps', capture_sizing)
        default_daily = schedule_demo._daily_request(
            replay_100, 1, (), req_100.orders, indexes, set(),
            schedule_demo.DemoSolverSettings(stop_mode='CONVERGENCE', max_time_seconds=3600),
            deadline,
        )
    assert default_daily is not None
    assert default_daily.convergence_patience_seconds == 80
    (capacity,) = sizing_inputs
    assert capacity['matched_crew_count'] == 7
    assert capacity['candidate_multiplier'] == 3
    assert len(default_daily.orders) == min(len(req_100.orders), capacity['estimated_order_count'] * 3)
    assert all(order.ordered_at_sec <= 0 for order in req_100.orders)
    assert max(vehicle.payload_limit_kg for vehicle in req_100.vehicles) == 8000
    assert any(
        len(order.items) == 10 and all(item.weight_kg == 1000 for item in order.items)
        for order in default_daily.orders
    )

    custom_daily = schedule_demo._daily_request(
        replay_100,
        1,
        (),
        req_100.orders,
        indexes,
        set(),
        schedule_demo.DemoSolverSettings(
            stop_mode='CONVERGENCE',
            max_time_seconds=3600,
            convergence_patience_seconds=20,
        ),
        deadline,
    )
    assert custom_daily is not None
    assert custom_daily.convergence_patience_seconds == 20

    def fake_initial_100(replay, _job_id, job):
        assert replay.dataset_id == 'rolling_100_10_8'
        assert len(replay.request.orders) == 100
        assert job.max_time_sec == schedule_demo.DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS
        job.candidates = ((
            DemoCandidate(number=1, trip_count=0, driver_count=0, orders_day_one=0, cost_vnd=0),
            DemoSnapshot(
                replay_version=replay.version,
                owner_id=job.owner_id,
                day=1,
                additions=(),
                routes=(),
                daily_dispatch=True,
            ),
        ),)
        job.status = 'SUCCEEDED'

    monkeypatch.setattr(schedule_demo, '_solve_initial_demo', fake_initial_100)
    shuffled_orders = [o.model_dump(mode='json') for o in req_100.orders]
    Random(100).shuffle(shuffled_orders)
    pending = client.post(
        f'{ENDPOINT}/jobs',
        json={
            'owner_id': 'demo-db-100',
            'request_id': str(uuid4()),
            'database_orders': shuffled_orders,
        },
    )
    assert pending.status_code == 202
    job_id = pending.json()['id']
    wait_until = monotonic() + 5
    while client.get(f'{ENDPOINT}/jobs/{job_id}', params={'owner_id': 'demo-db-100'}).json()['status'] != 'SUCCEEDED':
        assert monotonic() < wait_until
        sleep(0.02)
    applied = client.post(f'{ENDPOINT}/jobs/{job_id}/apply', json={'owner_id': 'demo-db-100', 'candidate_number': 1})
    assert applied.status_code == 200
    body = applied.json()
    assert body['dataset_id'] == 'rolling_100_10_8'
    assert body['dataset_name'] == 'rolling_100_orders_10_warehouses_8_crews.json'
    assert len(body['orders']) == 100
    assert len(body['drivers']) == 8
    _, day_two_settings = schedule_demo.replan_snapshot_key(
        schedule_demo.DemoReplanRequest(
            day=2, previous_snapshot_id=body['snapshot_id'], owner_id='demo-db-100',
            added_order_ids=[], solver_settings=schedule_demo.DemoSolverSettings(
                stop_mode='CONVERGENCE', convergence_patience_seconds=32,
            ),
        ),
        replay_100,
        daily_dispatch=True,
    )
    assert day_two_settings.convergence_patience_seconds == 32

    with monkeypatch.context() as rehearsal:
        def capture_day_two_pool(_request, _routes, remaining_ids, first_service_day, *args, **kwargs):
            assert remaining_ids == {order.id for order in req_100.orders}
            assert first_service_day == 1
            return None

        rehearsal.setattr(schedule_demo, '_solve_demo_future_orders', capture_day_two_pool)
        result = schedule_demo.replan(
            replay_100,
            DemoSnapshot(replay_version=replay_100.version, owner_id='demo-db-100',
                         day=1, additions=(), routes=(), daily_dispatch=True),
            2, (), day_two_settings,
        )
        assert result.replan_candidate_count == 100
        assert result.dispatch_status == 'NO_COMPLETE_PLAN'


def test_rolling_100_plans_entire_day_one_release_over_actual_crew_slots(monkeypatch):
    from threading import Event
    from types import SimpleNamespace

    replay = load_replay('rolling_100_10_8')
    submitted = []
    completion_requests = []

    def capture(request, **kwargs):
        submitted.append(request)
        candidates = [
            SimpleNamespace(result=schedule_demo.FleetOptimizationResponse(job_id=request.job_id, status='PARTIAL')),
        ]
        return SimpleNamespace(solve=lambda **kwargs: SimpleNamespace(
            candidates=candidates, convergence_progress=None, stop_reason=None, no_plan_status=None,
        ))

    monkeypatch.setattr(schedule_demo, '_create_multi_start_optimizer', capture)

    def capture_completion(request, plan, *args):
        assert plan.status == 'PARTIAL'
        completion_requests.append(request)
        return None

    monkeypatch.setattr(schedule_demo, '_complete_release_batch', capture_completion)
    job = schedule_demo.DemoJob('demo-db-100', Event(), dataset_id=replay.dataset_id)
    schedule_demo._solve_initial_demo(replay, uuid4(), job)

    (request,) = submitted
    (remainder,) = completion_requests
    assert 0 < len(request.orders) < len(replay.request.orders)
    assert request.rolling_next_dispatch_sec is not None
    assert len({v.source_vehicle_id for v in request.vehicles}) == 7
    assert {order.id for order in remainder.orders} == {order.id for order in request.orders}
    assert remainder.rolling_next_dispatch_sec is None
    assert any(vehicle.service_day_index == 1 for vehicle in remainder.vehicles)
    assert job.status == 'NO_COMPLETE_PLAN'


def test_to_schedule_exports_rest_breaks_timeline_and_inter_trip_rest_from_500_replay():
    import gzip
    import json

    replay = load_replay('500')
    raw = json.loads(gzip.decompress(schedule_demo.DEFAULT_REPLAY.read_bytes()).decode('utf-8'))
    routes = tuple(schedule_demo.ReplayRoute.model_validate(item) for item in raw['routes'])
    plan = schedule_demo.to_schedule(routes, DAY, replay=replay)

    assert plan.min_inter_trip_rest_sec > 0
    assert len(plan.shifts) == len(routes)

    shifts_with_rest = [shift for shift in plan.shifts if shift.rest_breaks]
    assert shifts_with_rest
    for shift in shifts_with_rest:
        assert shift.mandatory_rest_sec == sum(item.duration_sec for item in shift.rest_breaks)
        assert shift.mandatory_rest_sec > 0
        rest_segments = [seg for seg in shift.timeline if seg.type in ('REST_CONTINUOUS', 'REST_DAILY')]
        assert len(rest_segments) == len(shift.rest_breaks)
        for br, seg in zip(shift.rest_breaks, rest_segments, strict=True):
            assert (seg.start_time_sec, seg.end_time_sec) == (br.start_time_sec, br.end_time_sec)
            expected_type = 'REST_DAILY' if br.reason == 'DAILY_LIMIT' else 'REST_CONTINUOUS'
            assert seg.type == expected_type


def test_project_route_preserves_rest_breaks_and_timeline():
    from app.models import (
        LocationPoint,
        OptimizedRoute,
        RestBreakRecord,
        ScheduledStop,
        SpatialValidationResult,
    )

    route = OptimizedRoute(
        route_id='v-1',
        vehicle_id='v-1',
        driver_id='d-1',
        service_day_index=0,
        start_time_sec=28_800,
        end_time_sec=48_600,
        plate_number='43C-001.01',
        vehicle_length_cm=500,
        vehicle_width_cm=200,
        total_distance_km=120.0,
        total_duration_minutes=330.0,
        return_travel_time_sec=3600,
        end_location=LocationPoint(id='end', name='Kho kết thúc', latitude=16.1, longitude=108.3),
        mandatory_rest_sec=900,
        total_driving_sec=14_400 + 3600,
        rest_breaks=[
            RestBreakRecord(
                leg_after_sequence=0,
                reason='CONTINUOUS_DRIVING',
                start_time_sec=43_200,
                end_time_sec=44_100,
                duration_sec=900,
            ),
        ],
        stops=[
            ScheduledStop(
                sequence=1,
                location_id='loc-1',
                location_name='Kho Giao',
                stop_type='PICKUP',
                order_id='ord-1',
                latitude=16.05,
                longitude=108.2,
                arrival_time_sec=44_100,
                departure_time_sec=45_000,
                travel_time_sec=14_400,
                service_time_sec=900,
                items_loaded=['pkg-1'],
            ),
        ],
        spatial_validation=SpatialValidationResult(is_valid=True),
    )

    projected = schedule_demo.project_route(route)
    assert projected.mandatory_rest_sec == 900
    assert len(projected.rest_breaks) == 1
    assert [seg.type for seg in projected.timeline] == ['DRIVE', 'REST_CONTINUOUS', 'SERVICE', 'DRIVE']

    plan = schedule_demo.to_schedule((projected,), DAY)
    assert len(plan.shifts) == 1
    shift = plan.shifts[0]
    assert shift.end_location == route.end_location
    assert shift.end_sec == route.end_time_sec
    assert shift.mandatory_rest_sec == 900
    assert len(shift.rest_breaks) == 1
    assert [(seg.type, seg.start_time_sec, seg.end_time_sec) for seg in shift.timeline] == [
        ('DRIVE', 28_800, 43_200),
        ('REST_CONTINUOUS', 43_200, 44_100),
        ('SERVICE', 44_100, 45_000),
        ('DRIVE', 45_000, 48_600),
    ]


@pytest.mark.parametrize('mode', ['return', 'custom', 'open'])
def test_saved_demo_route_resolves_endpoint_from_vehicle_and_stops(mode):
    from dataclasses import replace

    replay = load_replay('200')
    vehicle = replay.request.vehicles[0]
    order = replay.request.orders[0]
    delivery = order.delivery_location
    vehicle = vehicle.model_copy(update={
        'return_to_depot': mode == 'return',
        'end_depot': vehicle.depot.model_copy(update={'name': 'Kho kết thúc riêng'}) if mode == 'custom' else None,
    })
    replay = replace(replay, request=replay.request.model_copy(update={
        'vehicles': [vehicle, *replay.request.vehicles[1:]],
    }))
    route = ReplayRoute(
        route_id=vehicle.id,
        vehicle_id=vehicle.source_vehicle_id or vehicle.id,
        driver_id='saved-driver',
        start_time_sec=28_800,
        end_time_sec=48_600,
        total_driving_sec=14_400,
        stops=[schedule_demo.ReplayStop(
            location_name=delivery.name,
            stop_type='DELIVERY',
            order_id=order.id,
            arrival_time_sec=44_100,
            departure_time_sec=45_000,
            items_loaded=[],
            items_unloaded=[order.items[0].id],
        )],
    )

    shift = schedule_demo.to_schedule((route,), DAY, replay).shifts[0]

    expected = {'return': vehicle.depot, 'custom': vehicle.end_depot, 'open': delivery}[mode]
    assert expected is not None and shift.end_location is not None
    assert (shift.end_location.name, shift.end_location.latitude, shift.end_location.longitude) == (
        expected.name, expected.latitude, expected.longitude,
    )


def test_rolling_seed_continues_day_one_with_remaining_order_on_day_two(tmp_path, monkeypatch):
    from uuid import uuid4
    from fastapi import HTTPException
    from app.demo import get_demo_case_payload
    from app.models import FleetOptimizationRequest
    from app.multi_start import MultiStartFleetOptimizer

    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    sample = FleetOptimizationRequest.model_validate(get_demo_case_payload('demo_3d_danang_complex'))
    first, second = sample.orders[:2]
    second = second.model_copy(update={'ordered_at_sec': DAY, 'pickup_window_start_sec': DAY})
    base_payload = sample.model_dump()

    def select_orders(orders):
        return FleetOptimizationRequest.model_validate({
            **base_payload, 'orders': orders, 'max_time_seconds': 12, 'search_time_seconds': 8,
            **sample.matrix_payload_for_nodes(list(range(1 + 2 * len(orders)))),
        })

    day_one = MultiStartFleetOptimizer(select_orders([first])).solve(max_candidates=1).candidates[0].result
    base_two = select_orders([first, second])
    vehicles_two = list(base_two.vehicles) + [
        v.model_copy(update={
            'id': f'{v.id}::day:1',
            'source_vehicle_id': v.source_vehicle_id or v.id,
            'service_day_index': 1,
            'available_start_sec': v.available_start_sec + DAY,
            'available_end_sec': v.available_end_sec + DAY,
        })
        for v in base_two.vehicles
    ]
    drivers_two = list(base_two.drivers) + [
        d.model_copy(update={
            'id': f'{d.id}::day:1',
            'source_driver_id': d.source_driver_id or d.id,
            'service_day_index': 1,
            'available_end_sec': d.available_end_sec + DAY if d.available_end_sec is not None else None,
        })
        for d in base_two.drivers
    ]
    nodes_two = list(range(len(base_two.vehicles))) * 2 + list(range(len(base_two.vehicles), len(base_two.distance_matrix_meters)))
    seed_request = FleetOptimizationRequest.model_validate({
        **base_two.model_dump(exclude={'vehicles', 'drivers', 'distance_matrix_meters', 'duration_matrix_seconds', 'toll_matrix_vnd', 'matrix_node_indexes'}),
        **base_two.matrix_payload_for_nodes(nodes_two),
        'vehicles': vehicles_two,
        'drivers': drivers_two,
        'calendar_work_minutes_by_day': {day: base_two.calendar_work_minutes_by_day[0] for day in range(2) if 0 in base_two.calendar_work_minutes_by_day},
    })
    source_job_id = uuid4()
    payload = schedule_demo.ImportRollingDemo(
        job_id=source_job_id, candidate_number=1, owner_id='demo-user',
        request=seed_request, service_windows=((0, 34_200), (DAY, DAY + 34_200)),
        routes=day_one.routes,
    )
    api = TestClient(app)
    imported = api.post(f'{ENDPOINT}/rolling-seeds', json=payload.model_dump(mode='json'))
    assert imported.status_code == 200, imported.text
    day_one_result = schedule_demo.DemoScheduleResult.model_validate(imported.json())

    assert day_one_result.pending_order_ids == [second.id]
    live = api.post(f'{ENDPOINT}/rolling-seeds', json={**payload.model_dump(mode='json'), 'live_order_ids': [second.id]})
    assert live.status_code == 200, live.text
    assert live.json()['demo_new_orders'] == []
    assert [o['id'] for o in live.json()['orders'] if o['is_new']] == [second.id]
    assert live.json()['pending_order_ids'] == [second.id]
    invalid = api.post(f'{ENDPOINT}/rolling-seeds', json={**payload.model_dump(mode='json'), 'live_order_ids': ['missing']})
    assert invalid.status_code == 409
    assert day_one_result.plan.shifts[0].packing is not None
    with pytest.raises(HTTPException) as unauthorized:
        schedule_demo._resolve_replay_for_snapshot(day_one_result.snapshot_id, 'other-user', source_job_id=source_job_id)
    assert unauthorized.value.status_code == 404
    with pytest.raises(HTTPException):
        schedule_demo._resolve_replay_for_snapshot(day_one_result.snapshot_id, 'demo-user')
    replan_request = schedule_demo.DemoReplanRequest(
        day=2, previous_snapshot_id=day_one_result.snapshot_id, owner_id='demo-user', added_order_ids=[],
        source_job_id=source_job_id,
    )
    next_day = api.post(f'{ENDPOINT}/replan', json=replan_request.model_dump(mode='json'))
    assert next_day.status_code == 200, next_day.text
    proposal = schedule_demo.DemoScheduleResult.model_validate(next_day.json())
    assert proposal.day == 2
    assert proposal.pending_order_ids == []
    assert proposal.plan.shifts[0] == day_one_result.plan.shifts[0]
    next_shift = proposal.plan.shifts[1]
    assert next_shift.start_sec >= DAY
    assert next_shift.packing is not None
    assert len(next_shift.packing.steps) == len(next_shift.stops) == 2
    assert next_shift.packing.steps[0].placed_items
    assert next_shift.packing.steps[-1].placed_items == []
    applied_response = api.post(
        f'{ENDPOINT}/snapshots/{proposal.snapshot_id}/apply',
        json={'owner_id': 'demo-user', 'source_job_id': str(source_job_id)},
    )
    assert applied_response.status_code == 200, applied_response.text
    applied = schedule_demo.DemoScheduleResult.model_validate(applied_response.json())
    assert applied.day == 2
    assert applied.plan == proposal.plan
    assert schedule_demo.get_rolling_snapshot(applied.snapshot_id, 'demo-user', source_job_id) == applied

    # Reloading the web page imports the same candidate again.
    reopened = api.post(f'{ENDPOINT}/rolling-seeds', json=payload.model_dump(mode='json'))
    assert reopened.status_code == 200, reopened.text
    fresh = schedule_demo.DemoScheduleResult.model_validate(reopened.json())
    assert fresh.plan == day_one_result.plan
    assert fresh.snapshot_id != day_one_result.snapshot_id
    retry = replan_request.model_copy(update={'previous_snapshot_id': fresh.snapshot_id})
    from unittest.mock import patch
    with patch.object(schedule_demo, 'replan', wraps=schedule_demo.replan) as solve:
        result = api.post(f'{ENDPOINT}/replan', json=retry.model_dump(mode='json'))
        repeated = api.post(f'{ENDPOINT}/replan', json=retry.model_dump(mode='json'))
        assert solve.call_count == 1
    assert result.status_code == 200, result.text
    assert repeated.json() == result.json()
    assert result.json()['snapshot_id'] != str(proposal.snapshot_id)
    assert result.json()['day'] == 2
    assert schedule_demo.get_rolling_snapshot(applied.snapshot_id, 'demo-user', source_job_id) == applied


def test_to_schedule_exports_3d_packing_without_service_windows():
    replay = load_replay('rolling_500_20_30')
    vehicle = replay.request.vehicles[0]
    order = replay.request.orders[0]
    pkg = order.items[0]
    placed = schedule_demo.PlacedItem(
        item_id=pkg.id,
        order_id=order.id,
        x=0,
        y=0,
        z=0,
        length_cm=pkg.length_cm,
        width_cm=pkg.width_cm,
        height_cm=pkg.height_cm,
        weight_kg=pkg.weight_kg,
        cargo_kind=pkg.cargo_kind,
        no_top_load_requested=pkg.no_top_load_requested,
    )
    route = ReplayRoute(
        route_id=vehicle.id,
        vehicle_id=vehicle.source_vehicle_id or vehicle.id,
        driver_id=replay.request.drivers[0].id,
        start_time_sec=28_800,
        end_time_sec=40_000,
        total_driving_sec=7_200,
        stops=[
            schedule_demo.ReplayStop(
                location_name=order.pickup_location.name,
                stop_type='PICKUP',
                order_id=order.id,
                arrival_time_sec=30_000,
                departure_time_sec=30_600,
                items_loaded=[p.id for p in order.items],
                items_unloaded=[],
                placed_items=[
                    placed.model_copy(update={
                        'item_id': p.id,
                        'length_cm': p.length_cm,
                        'width_cm': p.width_cm,
                        'height_cm': p.height_cm,
                        'weight_kg': p.weight_kg,
                    })
                    for p in order.items
                ],
            ),
            schedule_demo.ReplayStop(
                location_name=order.delivery_location.name,
                stop_type='DELIVERY',
                order_id=order.id,
                arrival_time_sec=35_000,
                departure_time_sec=35_600,
                items_loaded=[],
                items_unloaded=[p.id for p in order.items],
                placed_items=[],
            ),
        ],
    )

    assert replay.service_windows == ()
    plan = schedule_demo.to_schedule((route,), DAY, replay)
    packing = plan.shifts[0].packing
    assert packing is not None
    assert packing.length_cm == vehicle.length_cm
    assert packing.width_cm == vehicle.width_cm
    assert packing.height_cm == vehicle.height_cm
    assert len(packing.steps) == 2
    assert len(packing.steps[0].placed_items) == len(order.items)
    assert packing.steps[1].placed_items == []


def test_stopping_replan_keeps_active_suffix_stage_visible():
    job = schedule_demo.DemoReplanJob(
        owner_id='u1', snapshot_key=schedule_demo.uuid4(), day=2, step_index=2,
        stage_title='Ghép đuôi xe', convergence={'phase': 'FINALIZING', 'has_verified_solution': True},
    )
    job.stop.set()
    view = job.view(schedule_demo.uuid4())
    assert view.status == 'STOP_REQUESTED'
    assert view.progress.step_index == 2
    assert view.progress.stage_title == 'Ghép đuôi xe'


def test_replan_progress_enters_verification_on_backend_phase():
    job = schedule_demo.DemoReplanJob(
        owner_id='u1', snapshot_key=schedule_demo.uuid4(), day=2, step_index=1,
        convergence={
            'phase': 'POLISHING_3D', 'stagnant_sec': 80.02, 'patience_sec': 80.0,
            'has_verified_solution': True, 'served_count': 130, 'best_operating_cost_vnd': 424_255_121,
        },
    )

    pending = job.view(schedule_demo.uuid4())

    assert pending.status == 'RUNNING'
    assert pending.progress is not None
    assert pending.progress.step_index == 3
    assert pending.progress.phase == 'POLISHING_3D'
    assert pending.progress.stagnant_sec == 80.02
    assert pending.progress.best_operating_cost_vnd == 424_255_121


def test_replan_two_pass_keeps_baseline_telemetry_and_clears_intermediate_converged():
    emitted: list[dict[str, object]] = []
    job_id = schedule_demo.uuid4()
    job = schedule_demo.DemoReplanJob(
        owner_id='u1',
        snapshot_key=schedule_demo.uuid4(),
        day=2,
        stop_mode='CONVERGENCE',
    )

    def update_convergence(payload: dict[str, object]) -> None:
        job.convergence = dict(payload)
        if job.cancel.is_set():
            job.stop_reason = 'CANCELLED'
        elif job.stop.is_set():
            job.stop_reason = 'USER_STOP'
        else:
            job.stop_reason = payload.get('stop_reason')  # type: ignore[assignment]
        emitted.append(dict(payload))

    relay = schedule_demo._ReplanConvergenceRelay(update_convergence)
    pass1_cb = relay.callback(is_followup=False)
    assert pass1_cb is not None
    pass1_cb({
        'phase': 'ALNS',
        'elapsed_sec': 185.0,
        'has_verified_solution': True,
        'served_count': 40,
        'active_routes': 6,
        'best_score': 50_000_000,
        'best_operating_cost_vnd': 48_000_000,
        'lowest_operating_cost_vnd': 47_500_000,
        'last_improved_at': 105.0,
        'last_improved_sec_ago': 80.0,
    })
    pass1_cb({
        'phase': 'COMPLETED',
        'stop_reason': 'CONVERGED',
        'elapsed_sec': 195.0,
        'has_verified_solution': True,
        'served_count': 40,
        'active_routes': 6,
        'best_score': 50_000_000,
        'best_operating_cost_vnd': 48_000_000,
        'lowest_operating_cost_vnd': 48_000_000,
        'last_improved_at': 115.0,
        'last_improved_sec_ago': 80.0,
    })
    assert job.stop_reason is None
    assert emitted[-1]['phase'] == 'FINALIZING'

    # Transition to Pass 2 (joint reallocation): starts with P1_CONSTRUCT & has_verified_solution=False
    relay.begin_followup_pass()
    job.step_index = 1
    pass2_cb = relay.callback(is_followup=True)
    assert pass2_cb is not None
    pass2_cb({
        'phase': 'P1_CONSTRUCT',
        'elapsed_sec': 4.0,
        'has_verified_solution': False,
        'served_count': 0,
        'active_routes': 0,
        'best_score': None,
        'best_operating_cost_vnd': None,
        'lowest_operating_cost_vnd': None,
    })
    view = job.view(job_id)
    assert view.status == 'RUNNING'
    assert view.progress is not None
    assert view.progress.stop_reason is None
    assert view.progress.has_verified_solution is True
    assert view.progress.progress_percent >= 62
    assert view.progress.phase == 'DIVERSIFYING'
    assert view.progress.served_count == 40
    assert view.progress.best_operating_cost_vnd == 48_000_000
    assert view.progress.elapsed_sec >= 0
    assert view.progress.last_improved_at == 115.0
    assert view.progress.last_improved_sec_ago == 84.0

    # Pass 2 finds a strictly better verified plan -> telemetry switches to Pass 2 values cleanly
    pass2_cb({
        'phase': 'ALNS',
        'elapsed_sec': 45.0,
        'has_verified_solution': True,
        'served_count': 42,
        'active_routes': 6,
        'best_score': 49_000_000,
        'best_operating_cost_vnd': 47_000_000,
        'lowest_operating_cost_vnd': 46_800_000,
        'last_improved_at': 42.0,
        'last_improved_sec_ago': 3.0,
    })
    view2 = job.view(job_id)
    assert view2.progress is not None
    assert view2.progress.phase == 'ALNS'
    assert view2.progress.served_count == 42
    assert view2.progress.best_operating_cost_vnd == 47_000_000
    assert view2.progress.last_improved_at == 237.0
    assert view2.progress.last_improved_sec_ago == 3.0
    assert view2.progress.stop_reason is None

    # With a different frozen prefix, the smaller subproblem's cost is not a full-plan saving.
    fallback = relay.callback(is_followup=True, retained_count=20)
    assert fallback is not None
    fallback({'phase': 'ALNS', 'elapsed_sec': 51.0, 'has_verified_solution': True, 'served_count': 20, 'best_score': 100})
    assert emitted[-1]['best_score'] == 50_000_000
    assert emitted[-1]['last_improved_sec_ago'] == 131.0
    fallback({'phase': 'ALNS', 'has_verified_solution': True, 'served_count': 23, 'best_score': 100})
    assert emitted[-1]['served_count'] == 43


def test_overnight_wait_splits_into_wait_and_daily_sleep_across_timeline_and_anchor():
    from app.interprovincial import (
        DriverRestState,
        apply_driver_rest_credit,
        schedule_route_timeline,
    )
    from app.models import CostPolicy, DrivingRestPolicy, LocationPoint, OrderPair, CargoItem, FleetVehicle, ScheduledStop
    from app.route_timeline import schedule_segments

    depot = LocationPoint(id='dep', name='Depot', latitude=21.0, longitude=105.8)
    loc1 = LocationPoint(id='p1', name='Pick 1', latitude=21.1, longitude=105.9)
    loc2 = LocationPoint(id='d1', name='Deliv 1', latitude=21.2, longitude=106.0)
    veh = FleetVehicle(
        id='v1', plate_number='29H-001', length_cm=500, width_cm=200, height_cm=200,
        payload_limit_kg=5000, depot=depot, return_to_depot=False,
        available_start_sec=28_800, available_end_sec=200_000,
        fuel_consumption_liters_per_100_km=20.0, fixed_operating_cost_vnd=100_000,
    )
    order = OrderPair(
        id='o1', order_number='O-NIGHT', pickup_location=loc1, delivery_location=loc2,
        items=[CargoItem(id='c1', order_id='o1', length_cm=50, width_cm=50, height_cm=50, weight_kg=100)],
        pickup_window_start_sec=28_800, pickup_window_end_sec=200_000,
        delivery_window_start_sec=DAY + 5 * 3600 + 15 * 60,  # Day 2 05:15
        delivery_window_end_sec=200_000,
        pickup_service_time_sec=600, delivery_service_time_sec=600,
    )
    order_by_id = {'o1': order}
    node_map = {'p1': 1, 'd1': 2}
    # Reach delivery at 19:40. Its 05:15 opening must not interrupt 22:00–06:00 sleep.
    veh_evening = veh.model_copy(update={'available_start_sec': 19 * 3600})
    order_evening = order.model_copy(update={'pickup_window_start_sec': 19 * 3600})
    order_by_id['o1'] = order_evening
    dist = [[0, 10_000, 30_000], [10_000, 0, 20_000], [30_000, 20_000, 0]]
    dur = [[0, 600, 3_600], [600, 0, 1_200], [3_600, 1_200, 0]]  # 19:00 -> 19:10 pickup -> leave 19:20 -> drive 20m -> 19:40 -> wait until 05:15!
    rest_policy = DrivingRestPolicy(
        night_rest_window_start_sec=22 * 3600,
        night_rest_window_end_sec=6 * 3600,
        daily_rest_duration_sec=8 * 3600,
    )
    stops = [
        ScheduledStop(sequence=1, stop_type='PICKUP', location_id='p1', location_name='Pick 1', order_id='o1',
                      latitude=21.1, longitude=105.9, arrival_time_sec=0, departure_time_sec=0, items_loaded=['c1']),
        ScheduledStop(sequence=2, stop_type='DELIVERY', location_id='d1', location_name='Deliv 1', order_id='o1',
                      latitude=21.2, longitude=106.0, arrival_time_sec=0, departure_time_sec=0, items_unloaded=['c1']),
    ]
    sim = schedule_route_timeline(
        vehicle=veh_evening, vehicle_index=0, stops=stops, order_by_id=order_by_id,
        distance_matrix=dist, duration_matrix=dur, stop_node_resolver=lambda s: node_map[s.location_id],
        end_node_index=None, rest_policy=rest_policy, apply_jit_start=False,
    )
    assert sim.feasible
    assert len(sim.rest_breaks) == 1
    br = sim.rest_breaks[0]
    assert br.reason == 'DAILY_LIMIT'
    assert br.duration_sec == 8 * 3600
    assert br.start_time_sec == 22 * 3600
    assert br.end_time_sec == DAY + 6 * 3600
    assert sim.scheduled_stops[1].arrival_time_sec == DAY + 6 * 3600
    assert sim.mandatory_rest_sec == 8 * 3600

    timeline = schedule_segments(sim.route_start_sec, sim.route_end_sec, sim.scheduled_stops,
                                 sim.return_travel_time_sec, sim.rest_breaks)
    assert timeline is not None
    assert [(seg.type, seg.end_time_sec - seg.start_time_sec) for seg in timeline] == [
        ('DRIVE', 600),
        ('SERVICE', 600),
        ('DRIVE', 1_200),
        ('WAIT', 8_400),       # 19:40 -> 22:00
        ('REST_DAILY', 28_800), # 22:00 -> 06:00
        ('SERVICE', 600),
    ]

    # Full night window [22:00..06:00] inside [17:50..07:00] produces WAIT -> REST_DAILY -> WAIT
    long_order = order_evening.model_copy(
        update={'pickup_window_start_sec': 17 * 3600, 'delivery_window_start_sec': DAY + 7 * 3600}
    )
    sim2 = schedule_route_timeline(
        vehicle=veh_evening.model_copy(update={'available_start_sec': 17 * 3600 + 20 * 60}),
        vehicle_index=0, stops=stops, order_by_id={'o1': long_order},
        distance_matrix=dist, duration_matrix=dur, stop_node_resolver=lambda s: node_map[s.location_id],
        end_node_index=None, rest_policy=rest_policy, apply_jit_start=False,
    )
    assert sim2.feasible and len(sim2.rest_breaks) == 1
    assert (sim2.rest_breaks[0].start_time_sec, sim2.rest_breaks[0].end_time_sec) == (22 * 3600, DAY + 6 * 3600)
    tl2 = schedule_segments(sim2.route_start_sec, sim2.route_end_sec, sim2.scheduled_stops,
                            sim2.return_travel_time_sec, sim2.rest_breaks)
    assert tl2 is not None
    assert [seg.type for seg in tl2] == ['DRIVE', 'SERVICE', 'DRIVE', 'WAIT', 'REST_DAILY', 'WAIT', 'SERVICE']


def test_reschedule_two_allocations_on_same_truck_handles_each_package_once():
    base = comparison_request()
    order = base.orders[0]
    handling = dict(handling_sec_per_package=30, handling_sec_per_ton=100, docking_time_sec=60)
    order = order.model_copy(update={
        'items': [order.items[0], order.items[0].model_copy(update={'id': 'heavy', 'weight_kg': 200})],
        'pickup_location': order.pickup_location.model_copy(update=handling),
        'delivery_location': order.delivery_location.model_copy(update=handling),
    })
    light = order.items[0].id
    specs = [('PICKUP', order.id, [light], []), ('PICKUP', order.id, ['heavy'], []),
             ('DELIVERY', order.id, [], ['heavy']), ('DELIVERY', order.id, [], [light])]
    sim = schedule_demo._simulate_full_route(base, base.vehicles[0], 0, specs,
                                             {order.id: order}, {order.id: 1}, 21600)
    assert sim.feasible
    # Dock once per warehouse, then handle only the packages of the current allocation.
    assert [s.service_time_sec for s in sim.scheduled_stops] == [108, 67, 133, 54]
    assert [s.departure_time_sec - s.arrival_time_sec for s in sim.scheduled_stops] == [108, 67, 133, 54]


@pytest.mark.parametrize('allowance, service_minutes, expected_pay', [
    (0, 30, 0), (10_000, 30, 0), (350_000, 30, 45_000),
    (350_000, 120, 180_000), (350_000, 121, 0),
])
def test_overtime_requires_earlier_delivery_and_net_savings(allowance, service_minutes, expected_pay):
    base = comparison_request()
    vehicle = base.vehicles[0].model_copy(update={'return_to_depot': False, 'available_start_sec': 21600})
    driver = base.drivers[0].model_copy(update={'fixed_salary_monthly_vnd': 10_560_000})
    order = base.orders[0].model_copy(update={
        'source_order_id': None, 'split_group_id': None,
        'pickup_service_time_sec': 3600, 'delivery_service_time_sec': service_minutes * 60,
    })
    rest = DrivingRestPolicy(max_daily_work_sec=36000, max_overtime_minutes=120,
                             rest_allowance_during_service=False, overnight_allowance_vnd=allowance,
                             night_rest_window_start_sec=79200, night_rest_window_end_sec=21600)
    base = base.model_copy(update={
        'vehicles': [vehicle], 'drivers': [driver], 'orders': [order],
        'policy': base.policy.model_copy(update={'driving_rest_policy': rest, 'late_delivery_penalty_mode': 'NONE',
                                                 'monthly_working_minutes': 10560}),
        'duration_matrix_seconds': [[0, 14400, 0], [0, 0, 18000], [0, 0, 0]],
        'distance_matrix_meters': [[0, 140000, 0], [0, 0, 180000], [0, 0, 0]],
    })
    orders, indexes = {order.id: order}, {order.id: 1}
    item = order.items[0].id
    specs = [('PICKUP', order.id, [item], []), ('DELIVERY', order.id, [], [item])]
    sim = schedule_demo._simulate_full_route(base, vehicle, 0, specs, orders, indexes, 21600)
    assert sim.feasible and sim.scheduled_stops[-1].arrival_time_sec == DAY + 21600
    assert sum(br.reason == 'CONTINUOUS_DRIVING' for br in sim.rest_breaks) == 2
    route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=driver.id,
                        start_time_sec=21600, end_time_sec=21600, total_driving_sec=0, stops=[])
    saved = schedule_demo._project_timeline(route, sim, [], [[], []])
    changes = schedule_demo._profitable_overtime(base, (saved,), 0, orders, indexes)
    if not expected_pay:
        assert not changes
        return
    revised, _, cost = changes[route.route_id]
    assert revised.end_time_sec < DAY
    assert cost.driver_trip_pay_vnd == cost.overtime_pay_vnd == expected_pay
    assert revised.cost_breakdown.overtime_pay_vnd == expected_pay
    assert revised.cost_breakdown.driver_trip_pay_vnd == 0
    assert schedule_demo._overtime_seconds(revised.timeline, rest) == {0: service_minutes * 60}
    replay = schedule_demo.Replay(base, {}, 'test', 'v')
    assert schedule_demo._demo_recorded_plan_cost(replay, (revised,), orders, indexes, monotonic() + 2) == cost.total_cost_vnd


@pytest.mark.parametrize('can_finish', [True, False])
def test_daily_replan_retimes_sleeping_crew_with_cargo_at_midnight(can_finish):
    base = comparison_request()
    order = base.orders[0].model_copy(update={
        'source_order_id': None, 'split_group_id': None,
        'delivery_window_start_sec': DAY + 5 * 3600,
        'delivery_window_end_sec': DAY + (7 * 3600 if can_finish else 5 * 3600 + 1800),
    })
    base = base.model_copy(update={'orders': [order]})
    vehicle = base.vehicles[0]
    orders, indexes = {order.id: order}, {order.id: 1}
    item = order.items[0]
    specs = [('PICKUP', order.id, [item.id], []), ('DELIVERY', order.id, [], [item.id])]
    start = 19 * 3600
    route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=base.drivers[0].id,
                        start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
    sim = schedule_demo._simulate_full_route(base, vehicle, 0, specs, orders, indexes, start)
    assert sim.feasible
    ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(vehicle, None, {}, specs, {item.id: item})
    assert ok
    legacy = schedule_demo._project_timeline(route, sim, [], placements)
    assert legacy.stops[1].arrival_time_sec == DAY + 5 * 3600
    snapshot = schedule_demo.DemoSnapshot(replay_version='v', owner_id='u', day=1, additions=(),
                                          routes=(legacy,), daily_dispatch=True)
    policy = DrivingRestPolicy(night_rest_window_start_sec=22 * 3600, night_rest_window_end_sec=6 * 3600)
    replay = schedule_demo.Replay(base.model_copy(update={
        'policy': base.policy.model_copy(update={'driving_rest_policy': policy}),
    }), {}, 'test', 'v')
    settings = schedule_demo.DemoSolverSettings(max_time_seconds=5)
    if not can_finish:
        with pytest.raises(schedule_demo.HTTPException, match='khung ngủ'):
            schedule_demo._replan_daily(replay, snapshot, 2, (), settings)
        return
    result = schedule_demo._replan_daily(replay, snapshot, 2, (), settings)
    repaired, = result.routes
    assert repaired.stops[0] == legacy.stops[0]
    assert repaired.stops[0].placed_items and repaired.stops[1].items_unloaded == [item.id]
    assert repaired.stops[1].arrival_time_sec == DAY + 6 * 3600
    assert schedule_demo._demo_recorded_plan_cost(replay, result.routes, orders, indexes, monotonic() + 2) is not None


def test_to_schedule_splits_saved_long_wait_segments_into_wait_and_daily_sleep():
    from app.models import RouteTimelineSegment

    replay = load_replay('200')
    vehicle = replay.request.vehicles[0]
    driver = replay.request.drivers[0]
    order = replay.request.orders[0]
    saved_route = ReplayRoute(
        route_id=vehicle.id,
        vehicle_id=vehicle.source_vehicle_id or vehicle.id,
        driver_id=driver.source_driver_id or driver.id,
        service_day_index=0,
        start_time_sec=28_800,
        end_time_sec=DAY + 8 * 3600,
        total_driving_sec=4 * 3600,
        mandatory_rest_sec=0,
        cost_vnd=1_000_000,
        rest_breaks=[],
        timeline=[
            RouteTimelineSegment(type='DRIVE', leg_after_sequence=0, stop_sequence=1, start_time_sec=28_800, end_time_sec=36_000),
            RouteTimelineSegment(type='SERVICE', leg_after_sequence=0, stop_sequence=1, start_time_sec=36_000, end_time_sec=36_600),
            RouteTimelineSegment(type='DRIVE', leg_after_sequence=1, stop_sequence=2, start_time_sec=36_600, end_time_sec=72_909),
            RouteTimelineSegment(type='WAIT', leg_after_sequence=1, stop_sequence=2, start_time_sec=72_909, end_time_sec=DAY + 6 * 3600),
            RouteTimelineSegment(type='SERVICE', leg_after_sequence=1, stop_sequence=2, start_time_sec=DAY + 6 * 3600, end_time_sec=DAY + 8 * 3600),
        ],
        stops=[
            schedule_demo.ReplayStop(
                location_name=order.pickup_location.name, stop_type='PICKUP', order_id=order.id,
                arrival_time_sec=36_000, departure_time_sec=36_600, items_loaded=[order.items[0].id], items_unloaded=[],
            ),
            schedule_demo.ReplayStop(
                location_name=order.delivery_location.name, stop_type='DELIVERY', order_id=order.id,
                arrival_time_sec=DAY + 6 * 3600, departure_time_sec=DAY + 8 * 3600, items_loaded=[], items_unloaded=[order.items[0].id],
            ),
        ],
    )
    plan = schedule_demo.to_schedule((saved_route,), DAY, replay=replay)
    shift = plan.shifts[0]
    assert shift.mandatory_rest_sec == 8 * 3600
    assert len(shift.rest_breaks) == 1
    assert [(s.type, s.start_time_sec, s.end_time_sec) for s in shift.timeline] == [
        ('DRIVE', 28_800, 36_000),
        ('SERVICE', 36_000, 36_600),
        ('DRIVE', 36_600, 72_909),
        ('WAIT', 72_909, 22 * 3600),
        ('REST_DAILY', 22 * 3600, DAY + 6 * 3600),
        ('SERVICE', DAY + 6 * 3600, DAY + 8 * 3600),
    ]


@pytest.mark.parametrize('stop_after_search', [False, True])
def test_replan_daily_switches_cleanly_to_baseline_when_joint_pass_finds_no_plan(monkeypatch, stop_after_search):
    from types import SimpleNamespace
    from app.models import OptimizedRoute, SpatialValidationResult
    from test_benchmark_contract import comparison_request

    base = comparison_request()
    orders = [base.orders[0].model_copy(update={
        'id': oid, 'source_order_id': None, 'split_group_id': None,
        'items': [base.orders[0].items[0].model_copy(update={'id': f'{oid}-box', 'order_id': oid})],
    }) for oid in ('onboard', 'locked', 'released', 'wait-1', 'wait-2')]
    vehicles = [base.vehicles[0], base.vehicles[0].model_copy(update={'id': 'spare', 'service_day_index': 1})]
    drivers = [base.drivers[0], base.drivers[0].model_copy(update={'id': 'spare-driver', 'service_day_index': 1})]
    positions = [0, 120_000, 100, 1000, 800, 900, 120_000, 121_000, 120_000, 121_000, 121_000, 122_000]
    distances = [[abs(a - b) for b in positions] for a in positions]
    base = base.model_copy(update={
        'orders': orders, 'vehicles': vehicles, 'drivers': drivers,
        'distance_matrix_meters': distances, 'duration_matrix_seconds': [[d // 10 for d in row] for row in distances],
    })
    by_id = {order.id: order for order in orders}
    indexes = {order.id: len(vehicles) + 2 * i for i, order in enumerate(orders)}
    items = {item.id: item for order in orders for item in order.items}
    replay = schedule_demo.Replay(base, {}, 'test', 'test')

    def make_route(slot, operations, start):
        vehicle = vehicles[slot]
        specs = [(kind, oid, [f'{oid}-box'] if kind == 'PICKUP' else [], [f'{oid}-box'] if kind == 'DELIVERY' else [])
                 for kind, oid in operations]
        sim = schedule_demo._simulate_full_route(base, vehicle, slot, specs, by_id, indexes, start)
        assert sim.feasible
        ok, placements = schedule_demo._validate_suffix_with_frozen_onboard(vehicle, base.demo_stacking, {}, specs, items)
        assert ok
        route = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[slot].id,
                            start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
        packed_route = schedule_demo._project_timeline(route, sim, [], placements)
        packing = schedule_demo._packing_view(packed_route, vehicle, base.demo_stacking)
        assert packing is not None
        return OptimizedRoute(
            route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=drivers[slot].id,
            service_day_index=vehicle.service_day_index, start_time_sec=start, end_time_sec=sim.route_end_sec,
            plate_number=vehicle.plate_number, vehicle_length_cm=vehicle.length_cm, vehicle_width_cm=vehicle.width_cm,
            total_distance_km=sim.total_distance_meters / 1000, total_duration_minutes=(sim.route_end_sec - start) / 60,
            total_driving_sec=sim.total_driving_sec, stops=sim.scheduled_stops,
            spatial_validation=SpatialValidationResult(is_valid=True, step_states=packing.steps),
        )

    def pairs(order_ids):
        return [(kind, oid) for oid in order_ids for kind in ('PICKUP', 'DELIVERY')]

    previous_route = schedule_demo.project_route(make_route(0, [
        ('PICKUP', 'onboard'), ('PICKUP', 'locked'), ('DELIVERY', 'locked'), ('DELIVERY', 'onboard'),
        *pairs(['released']),
    ], DAY - 50))
    previous = DemoSnapshot(replay_version=replay.version, owner_id='u', day=1, additions=(),
                            routes=(previous_route,), daily_dispatch=True)
    issued = []
    progress_events = []
    convergence_events = []
    stop = schedule_demo.Event()

    class FleetSolver:
        def __init__(self, request, *, cancel_event=None, stop_event=None, progress_callback=None):
            self.request = request
            self.progress_callback = progress_callback
            issued.append(request)

        def solve(self, *, max_candidates):
            ids = {order.id for order in self.request.orders}
            if 'released' in ids:
                if self.progress_callback is not None:
                    self.progress_callback({
                        'phase': 'FINDING_FIRST_SOLUTION',
                        'elapsed_sec': 12.0,
                        'candidate_count': len(ids),
                        'has_verified_solution': False,
                        'patience_sec': 0.0,
                        'stagnant_sec': 0.0,
                    })
                return SimpleNamespace(candidates=[])
            if self.progress_callback is not None:
                self.progress_callback({
                    'phase': 'ALNS',
                    'elapsed_sec': 5.0,
                    'candidate_count': len(ids),
                    'has_verified_solution': True,
                    'served_count': len(ids),
                    'active_routes': 1,
                    'best_score': 500_000,
                    'best_operating_cost_vnd': 500_000,
                    'lowest_operating_cost_vnd': 500_000,
                    'patience_sec': 80.0,
                    'stagnant_sec': 0.0,
                })
            if stop_after_search:
                stop.set()
            route = make_route(1, pairs(['wait-1', 'wait-2']), replay.window(2)[0])
            return SimpleNamespace(candidates=[SimpleNamespace(result=SimpleNamespace(routes=[route]))])

    monkeypatch.setattr(schedule_demo, 'compute_fleet_scaled_rolling_caps',
                        lambda *, required_order_count, **kwargs: (3, 2) if required_order_count else (2, 1))
    monkeypatch.setattr(schedule_demo, 'MultiStartFleetOptimizer', FleetSolver)
    monkeypatch.setattr(schedule_demo, 'refine_plan_with_transfers', lambda _request, plan, **_: (plan, ()))
    editable = []
    clock = monotonic()
    monkeypatch.setattr(schedule_demo, 'monotonic', lambda: clock)

    def capture_suffix(_replay, routes, day, orders, *args, **kwargs):
        nonlocal clock
        clock += 0.5
        editable.extend(order.id for order in orders)
        return routes, set()

    monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', capture_suffix)

    result = schedule_demo.replan(
        replay,
        previous,
        2,
        (),
        schedule_demo.DemoSolverSettings(max_time_seconds=600),
        stop_event=stop,
        progress_hook=lambda stage, title, detail, cand_cnt=0: progress_events.append((stage, title, detail, cand_cnt)),
        convergence_hook=lambda payload: convergence_events.append(dict(payload)),
    )

    assert len(issued) == 2
    assert issued[0].first_verified_timeout_seconds is not None
    assert issued[0].safety_limit_seconds < 80
    assert issued[1].first_verified_timeout_seconds is None

    if stop_after_search:
        assert not editable  # A stop before joint search skips all repair attempts.
    else:
        assert 'released' in editable
    assert not {'onboard', 'locked'}.intersection(editable)
    seed_counts = [cand for stage, _title, _detail, cand in progress_events if stage == 0 and cand is not None]
    assert seed_counts == [3, 2]
    stage_one_counts = [cand for stage, _title, _detail, cand in progress_events if stage == 1]
    assert stage_one_counts == [3]
    assert convergence_events[0]['phase'] == 'ALNS'
    assert convergence_events[-1]['phase'] == 'FINALIZING'
    assert convergence_events[-1]['stop_reason'] == ('USER_STOP' if stop_after_search else 'CONVERGED')
    assert convergence_events[-1]['has_verified_solution'] is True
    # The old editable commitment stays in the main pool even when both seed
    # passes fail to reassign it. The locked/onboard orders are outside this pool.
    assert convergence_events[-1]['served_count'] == 3
    assert convergence_events[-1]['candidate_count'] == 3

    assert result.replan_candidate_count == 3
    assert 'released' in schedule_demo.planned_order_ids([result.routes[0]])
    assert {'wait-1', 'wait-2'}.issubset(schedule_demo.planned_order_ids(result.routes))
    schedule_demo.verify_manifest(result.routes, orders)


@pytest.mark.parametrize('reverse', [False, True])
def test_daily_repair_selects_lower_marginal_cost_across_compatible_trucks(reverse):
    base = comparison_request()
    vehicles = [base.vehicles[0].model_copy(update={
        'id': name, 'service_day_index': 1, 'fixed_operating_cost_vnd': price,
    }) for name, price in [('expensive', 900000), ('cheap', 100000)]]
    drivers = [base.drivers[0].model_copy(update={'id': v.id, 'service_day_index': 1}) for v in vehicles]
    order = base.orders[0].model_copy(update={'source_order_id': None, 'split_group_id': None})
    request = base.model_copy(update={'vehicles': vehicles, 'drivers': drivers, 'orders': [order]})
    replay = schedule_demo.Replay(request, {}, 'test', 'rank')
    start = replay.window(2)[0]
    slots = tuple(ReplayRoute(
        route_id=v.id, vehicle_id=v.id, driver_id=v.id, start_time_sec=start,
        end_time_sec=start, total_driving_sec=0, stops=[],
    ) for v in vehicles)
    result, added = schedule_demo._seed_active_freight(
        replay, slots[::-1] if reverse else slots, 2, [order], {order.id: order}, {order.id: 2},
        {item.id: item for item in order.items}, monotonic() + 5, lambda: False,
    )
    assert added == {order.id}
    assert [route.vehicle_id for route in result if route.stops] == ['cheap']
    schedule_demo.verify_manifest(tuple(result), [order])


@pytest.mark.parametrize('cheaper', [True, False])
def test_advance_only_unlocked_departure_when_fleet_cost_falls(monkeypatch, cheaper):
    base = comparison_request()
    vehicle = base.vehicles[0].model_copy(update={'service_day_index': 1, 'available_start_sec': DAY + 32400})
    driver = base.drivers[0].model_copy(update={'service_day_index': 1})
    order = base.orders[0].model_copy(update={'source_order_id': None, 'split_group_id': None})
    request = base.model_copy(update={'vehicles': [vehicle], 'drivers': [driver], 'orders': [order]})
    replay = schedule_demo.Replay(request, {}, 'test', 'departure')
    start = DAY + 16 * 3600
    slot = ReplayRoute(route_id=vehicle.id, vehicle_id=vehicle.id, driver_id=driver.id,
                       start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[])
    orders, indexes = {order.id: order}, {order.id: 1}
    routes, added = schedule_demo._seed_active_freight(
        replay, (slot,), 2, [order], orders, indexes,
        {item.id: item for item in order.items}, monotonic() + 5, lambda: False,
    )
    assert added == {order.id}
    monkeypatch.setattr(schedule_demo, '_demo_recorded_plan_cost',
                        lambda _, plan, *args: plan[0].start_time_sec if cheaper else 1)
    result = schedule_demo._advance_daily_departures(
        replay, tuple(routes), 2, orders, indexes, monotonic() + 5, lambda: False,
    )
    assert result[0].start_time_sec == (vehicle.available_start_sec if cheaper else start)
    assert [s.placed_items for s in result[0].stops] == [s.placed_items for s in routes[0].stops]
    assert schedule_demo._advance_daily_departures(
        replay, tuple(routes), 3, orders, indexes, monotonic() + 5, lambda: False,
    ) == tuple(routes)


def test_first_daily_repair_discards_incomplete_pre_split_group(monkeypatch):
    request = comparison_request()
    replay = schedule_demo.Replay(request, {}, 'test', 'split')
    orders = {order.id: order for order in request.orders}
    attempted = []

    def partial_insert(_replay, routes, day, pending, *args, **kwargs):
        attempted.extend(order.id for order in pending)
        return routes, {pending[0].id}

    monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', partial_insert)
    routes, added = schedule_demo._seed_active_freight(
        replay, (), 2, request.orders, orders, {}, {}, monotonic() + 5, lambda: False,
    )
    assert attempted == list(orders)
    assert not routes and not added


@pytest.mark.parametrize(('budget', 'reason', 'expected_cycles'), [
    (100, 'CONVERGED', 200),
    (45, 'SAFETY_LIMIT', 180),
])
def test_daily_alns_stops_on_the_clock_instead_of_an_iteration_cap(monkeypatch, budget, reason, expected_cycles):
    request = comparison_request()
    order = request.orders[0]
    now = 0.0

    def unsuccessful_repair(*args, **kwargs):
        nonlocal now
        now += 0.25
        return [], set()

    monkeypatch.setattr(schedule_demo, 'monotonic', lambda: now)
    monkeypatch.setattr(schedule_demo, '_optimize_active_onboard_routes', unsuccessful_repair)
    progress = []
    routes = schedule_demo._daily_fleet_alns(
        schedule_demo.Replay(request, {}, 'test', 'clock'), (), 2, {order.id},
        {order.id: order}, {order.id: len(request.vehicles)}, {}, budget,
        lambda: False, convergence_hook=progress.append, patience_sec=50,
    )
    assert routes == ()
    assert progress[-1]['cycle'] == expected_cycles
    assert progress[-1]['stagnant_sec'] == min(budget, 50)
    assert progress[-1]['stop_reason'] == reason


