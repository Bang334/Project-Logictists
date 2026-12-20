"""Replay the first dispatch with real ALNS workers. Run from optimizer with python -m benchmarks.check_three_seeds."""

from collections import Counter
import json
from time import monotonic

from app import schedule_demo


def main() -> None:
    replay = schedule_demo.load_replay("rolling_100_10_8")
    base = replay.request
    settings = schedule_demo.DemoSolverSettings(
        hybrid_seed_count=3, convergence_patience_seconds=20, safety_limit_seconds=180,
    )
    indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}
    start = monotonic()
    request = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(), settings, start + 180,
    )
    if request is None:
        raise RuntimeError("No dispatch selected")
    request = request.model_copy(update={
        **settings.request_fields(180), "construction_patience_seconds": 15.0,
    })
    optimizer = schedule_demo._create_multi_start_optimizer(request, preserve_demo_balance=True)
    batch = optimizer.solve(max_candidates=3)
    stats = optimizer.last_cross_seed_telemetry or {}
    if not batch.candidates:
        raise RuntimeError(f"No candidate ({batch.stop_reason})")
    expected = Counter(item.id for order in request.orders for item in order.items)
    rows = []
    for candidate in batch.candidates:
        plan = candidate.result
        stops = [stop for route in plan.routes for stop in route.stops]
        if (Counter(i for s in stops for i in s.items_loaded) != expected
                or Counter(i for s in stops for i in s.items_unloaded) != expected
                or any(not r.spatial_validation or not r.spatial_validation.is_valid for r in plan.routes)
                or sum(r.cost.total_cost_vnd for r in plan.routes) != plan.total_cost_vnd):
            raise RuntimeError(f"Shipment, spatial or cost mismatch at rank {candidate.rank}")
        rows.append(dict(strategy=candidate.search_strategy, routes=len(plan.routes),
                         km=plan.total_distance_km, operating_vnd=plan.total_cost_vnd,
                         score_vnd=candidate.solver_objective))
    print(json.dumps(dict(seconds=round(monotonic() - start, 2), stop=batch.stop_reason,
                          orders=len(request.orders), packages=sum(expected.values()),
                          candidates=rows, post_search=stats), indent=2, ensure_ascii=False))
    if stats.get("source_orders") != len(request.orders) or not stats.get("cp_calls"):
        raise RuntimeError("CP-SAT did not run against the full dispatch")
    if stats.get("driver_status") not in {"accepted", "unchanged", "no_improvement"}:
        raise RuntimeError("Independent driver matching did not return a feasible assignment")


if __name__ == "__main__":
    main()
