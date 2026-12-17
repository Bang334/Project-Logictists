from app.convergence import ConvergenceMonitor, resolve_convergence_policy
from app.multi_start import _rolling_key
from app.models import FleetOptimizationResponse, PlanningObjectiveBreakdown


def test_rolling_clock_only_restarts_for_more_orders_or_lower_money():
    policy = resolve_convergence_policy(order_count=186, item_count=989, physical_vehicle_count=30)
    now = 0.0
    monitor = ConvergenceMonitor(policy, clock=lambda: now, rolling_cost_only=True)

    def offer(cost, routes, extra, served=186, verified=True):
        return monitor.observe_live_best(
            tier_key=(0, 186-served, extra), score=cost, tiebreak=(cost, routes),
            served_count=served, active_routes=routes, operating_cost_vnd=cost,
            verified=verified, balance_peak_sec=routes * 3600,
        )

    assert offer(253747318, 20, 1) == (True, True)
    now = 23.0
    assert offer(253747318, 18, 0) == (False, False)
    assert offer(272010273, 16, 0) == (False, False)
    assert offer(230000000, 16, 0, served=185) == (False, False)
    assert offer(220000000, 15, 0, verified=False) == (False, False)
    assert monitor.last_significant_at == 0
    assert monitor.state.lowest_operating_cost_vnd == 253747318
    assert offer(240131041, 21, 2) == (True, True)
    assert monitor.last_significant_at == now
    assert monitor.state.last_reset_reason == "COST_IMPROVED"
    assert monitor.state.active_routes == 21
    assert monitor.state.lowest_operating_cost_vnd == 240131041


def test_rolling_improvement_can_reduce_lateness_even_when_fleet_cost_increases():
    policy = resolve_convergence_policy(order_count=240, item_count=1283, physical_vehicle_count=30)
    monitor = ConvergenceMonitor(policy, rolling_cost_only=True)
    for cost, penalty in [(300_000, 200_000), (350_000, 50_000)]:
        assert monitor.observe_live_best(
            tier_key=(0, 0), score=cost + penalty, tiebreak=(), served_count=240,
            active_routes=20, operating_cost_vnd=cost, verified=True,
        ) == (True, True)
    assert monitor.state.best_score == 400_000
    assert monitor.state.best_operating_cost_vnd == 350_000
    assert monitor.state.lowest_operating_cost_vnd == 300_000


def test_rolling_rank_keeps_more_trips_when_calendar_inclusive_cost_is_lower():
    def plan(cost, idle, routes):
        return FleetOptimizationResponse(
            job_id="cost", status="SUCCESS", total_cost_vnd=cost,
            planning_objective=PlanningObjectiveBreakdown(
                planning_span_days=2, operating_cost_vnd=cost,
                driver_calendar_salary_vnd=idle, driver_idle_salary_allocation_vnd=idle,
                driver_active_salary_allocation_vnd=0, selection_score_vnd=cost+idle,
                active_route_count=routes,
            ),
        )
    assert _rolling_key(plan(240, 1, 21)) < _rolling_key(plan(230, 20, 18))
    assert _rolling_key(plan(240, 1, 21)) == _rolling_key(plan(240, 1, 18))
