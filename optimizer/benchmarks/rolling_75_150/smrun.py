import sys, json, time
from bench import d, save

def solve(key: str) -> None:
    f, x, y = key.split('-')[:3]
    raw = json.loads((d / f'sm{f}.json').read_bytes())
    raw.update(construction_patience_seconds=int(x), convergence_patience_seconds=int(y))
    from app import main as m
    r = m.FleetOptimizationRequest.model_validate(raw)
    start = time.monotonic()
    m.start_fleet_job(r, 1)
    job = m._FLEET_JOBS[r.job_id]
    while job['status'] in ('QUEUED', 'RUNNING', 'PENDING'):
        p = job.get('progress') or {}
        print(round(time.monotonic() - start), *[p.get(k) for k in ('phase', 'lowest_operating_cost_vnd', 'served_count', 'stagnant_sec', 'stop_reason')], flush=True)
        time.sleep(2)
    print(job['status'], job.get('error'))
    assert job.get('result')
    save(d / f'res{key}.json', json.dumps(job['result']))
if __name__ == '__main__':
    solve(sys.argv[1])
