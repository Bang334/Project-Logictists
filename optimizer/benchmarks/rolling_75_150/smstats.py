import json, sys
from bench import d, save
from app import schedule_demo as s
from app.planning_objective import calendar_salary_for_span
from app.models import FleetOptimizationResponse
from app.route_costing import bind_request_grace_context, resolve_order_grace_end_sec
from collections import Counter

def verify(key: str) -> None:
    data = json.loads((d / f'res{key}.json').read_bytes())
    b = FleetOptimizationResponse.model_validate(data['candidates'][0]['result'])
    assert all((x.spatial_validation.is_valid for x in b.routes))
    base = json.loads((d / f'sm{key[:2]}full.json').read_bytes())
    seed = s.RollingDemoSeed.model_validate(dict(request=base, service_windows=json.loads((d / 'windows.json').read_bytes()), owner_id='comparison'))
    q = seed.request
    rep = s.Replay(q, {}, '', 'compare', service_windows=seed.service_windows)
    bind_request_grace_context(q)
    orders = {o.id: o for o in q.orders}
    dead = {k: resolve_order_grace_end_sec(o, q.policy) for k, o in orders.items()}
    gap, week = s.resolve_rest_policy_limits(q.policy.driving_rest_policy)
    settings = s.DemoSolverSettings(stop_mode='FIXED_CEILING', max_time_seconds=12, safety_limit_seconds=12, hybrid_seed_count=2)
    snap = s.DemoSnapshot(replay_version='compare', owner_id='comparison', day=1, additions=(), routes=tuple((s.project_route(rt) for rt in b.routes)), handoffs=tuple((s.DemoTransferHandoff.model_validate(t.model_dump()) for t in b.transfer_handoffs)), daily_dispatch=True)
    ids = set()
    out = []
    for day in range(1, 8):
        p = d / f'rs{key}_{day}.json'
        if day > 1:
            if p.exists():
                snap = s.DemoSnapshot.model_validate_json(p.read_bytes())
            else:
                snap = s.replan(rep, snap, day, (), settings)
        old = ids
        ids = s.planned_order_ids(snap.routes)
        assert old <= ids <= orders.keys()
        s.verify_manifest(snap.routes, [orders[i] for i in ids], snap.handoffs)
        assert not s.check_cross_day_resource_conflicts(snap.routes, {v.id: v for v in q.vehicles}, min_inter_trip_rest_sec=gap, max_weekly_driving_sec=week, driver_by_id={v.id: v for v in q.drivers})
        a = s.to_schedule(snap.routes, day * 86400, rep, handoffs=snap.handoffs)
        spans = max(((x.end_sec - 1) // 86400 + 1 for x in a.shifts))
        assert all((sum(x.cost_breakdown.model_dump().values()) == x.cost_vnd for x in a.shifts))
        direct = sum((x.cost_vnd - x.cost_breakdown.driver_fixed_salary_allocation_vnd for x in a.shifts))
        salary = calendar_salary_for_span(q, spans)
        done, ends, work = (Counter(), Counter(), Counter())
        for x in a.shifts:
            for t in x.deliveries:
                done[t.order_id] = max(done[t.order_id], t.finished_sec)
                ends[t.order_id] = max(ends[t.order_id], t.at_sec)
            for t in x.timeline:
                if t.type in ['SERVICE', 'DRIVE'] and t.start_time_sec < 86400:
                    work[x.driver_id] += min(t.end_time_sec, 86400) - t.start_time_sec
        assert set(ends) == ids and spans <= 7 and (max(done.values()) <= 604800)
        row = dict(key=key, day=day, scheduled=len(ids), span=spans, drivers=len(work), hours=round(sum(work.values()) / 3600, 2), first=sum((t <= 86400 for t in done.values())), direct=direct, salary=salary, total=direct + salary, late=sum((ends.get(k, rep.window(7)[1]) > dead[k] for k in orders)), km=round(sum((x.total_distance_meters for x in a.shifts)) / 1000), elapsed=round(data['convergence_progress']['elapsed_sec']), status=snap.dispatch_status)
        print(row, flush=True)
        out.append(row)
        snap = snap.model_copy(update={'applied': True})
        save(p, snap.model_dump_json())
        if len(ids) == len(orders):
            break
    save(d / f'st{key}.json', json.dumps(out))
if __name__ == '__main__':
    verify(sys.argv[1])
