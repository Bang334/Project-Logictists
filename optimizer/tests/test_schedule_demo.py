from collections import Counter
import gzip
import json
from time import monotonic, sleep
from uuid import UUID, uuid4

from fastapi.testclient import TestClient
from pydantic import TypeAdapter

from app import schedule_demo
from app.main import app
from app.schedule_demo import DAY, DemoCandidate, DemoSnapshot, ReplayRoute, load_replay, read_snapshot

ENDPOINT = '/demo/driver-schedule'


def apply_first_day(client, monkeypatch, owner='demo-test'):
    # This fixture limits the workflow test to state transitions. Real fleet
    # solving is exercised separately with the full 267-order job.
    def fake_initial_solver(replay, _job_id, job):
        assert len(replay.request.orders) == 267
        with gzip.open(schedule_demo.DEFAULT_REPLAY, 'rt', encoding='utf-8') as file:
            routes = TypeAdapter(tuple[ReplayRoute, ...]).validate_python(json.load(file)['routes'])
        job.candidates = ((DemoCandidate(number=1, trip_count=len(routes), driver_count=47, orders_day_one=93, cost_vnd=1),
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


def advance(client, previous, codes, owner='demo-test'):
    return client.post('/demo/driver-schedule/replan', json={
        'day': previous['day'] + 1,
        'previous_snapshot_id': previous['snapshot_id'],
        'owner_id': owner,
        'added_order_ids': codes,
    })


def test_demo_accumulates_days_and_resets_to_the_same_267_orders(tmp_path, monkeypatch):
    monkeypatch.setenv('TMS_SCHEDULE_DEMO_SESSION_DIR', str(tmp_path))
    client = TestClient(app)
    baseline = client.get(ENDPOINT).json()
    assert (baseline['order_count'], baseline['package_count']) == (267, 1993)
    assert 'plan' not in baseline and not list(tmp_path.iterdir())
    original = apply_first_day(client, monkeypatch)
    before = delivered(original['plan']['shifts'])
    assert (original['day'], len(before), before.total()) == (1, 267, 1993)
    assert len(original['completed_order_ids']) == 93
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
    previous = original
    previous_routes = read_snapshot(UUID(original['snapshot_id']), 'demo-test', load_replay()).routes
    for day in range(2, 6):
        response = advance(client, previous, codes)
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
        for shift in previous['plan']['shifts']:
            if shift['start_sec'] < (day - 1) * DAY:
                assert after_by_id[shift['id']]['deliveries'] == shift['deliveries']
                assert after_by_id[shift['id']]['end_sec'] == shift['end_sec']
        assert len({visit['order_id'] for shift in comparison['plan']['shifts'] for visit in shift['deliveries']
                    if visit['order_id'] in expected_additions and visit['at_sec'] >= (day - 1) * DAY + 8 * 3600}) == len(codes)
        assert set(previous['completed_order_ids']) <= set(comparison['completed_order_ids'])
        saved = read_snapshot(UUID(comparison['snapshot_id']), 'demo-test', load_replay())
        fixed = set(route.route_id for route in previous_routes if route.start_time_sec < (day - 1) * DAY)
        assert saved is not None
        for updated in (route for route in saved.routes if route not in previous_routes):
            for earlier in (route for route in previous_routes if route.route_id in fixed):
                overlaps = updated.start_time_sec < earlier.end_time_sec and earlier.start_time_sec < updated.end_time_sec
                assert not overlaps or (updated.vehicle_id != earlier.vehicle_id and updated.driver_id != earlier.driver_id)
        assert advance(client, previous, codes[::-1]).json() == draft
        if day == 2:
            assert any(shift['locked'] and shift['onboard_count'] > 0 for shift in comparison['plan']['shifts'])
            assert advance(client, comparison, [], owner='different-user').status_code == 409
            load_replay.cache_clear()
        previous, before, previous_routes = comparison, after, saved.routes
    assert len(list(tmp_path.glob('*.json.gz'))) == 9
    assert client.get(ENDPOINT).json() == baseline
    assert len(delivered(previous['plan']['shifts'])) == 283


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
