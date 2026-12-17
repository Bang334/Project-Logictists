from app.models import (
    CargoItem,
    CostPolicy,
    DriverOption,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    RouteCostBreakdown,
    ScheduledStop,
    SpatialValidationResult,
)
from app.planning_objective import apply_planning_objective
from app.route_costing import (
    calculate_late_delivery_penalty,
    resolve_order_grace_end_sec,
)


def _policy(mode: str, value: float) -> CostPolicy:
    return CostPolicy(
        fuel_price_per_liter_vnd=23_000,
        monthly_working_minutes=10_560,
        delivery_grace_days=2,
        late_delivery_penalty_mode=mode,
        late_delivery_penalty_value=value,
    )


def _order(order_value_vnd: int = 2_000_000) -> OrderPair:
    return OrderPair.model_construct(
        id="order-1",
        order_number="ORD-1",
        ordered_at_sec=0,
        order_value_vnd=order_value_vnd,
    )


def test_no_penalty_during_first_two_days():
    assert calculate_late_delivery_penalty(
        _order(),
        delivery_time_sec=2 * 86_400,
        policy=_policy("FIXED_PER_DAY", 120_000),
    ) == 0


def test_fixed_penalty_grows_with_time_after_grace_period():
    policy = _policy("FIXED_PER_DAY", 120_000)

    assert calculate_late_delivery_penalty(
        _order(), delivery_time_sec=3 * 86_400, policy=policy
    ) == 120_000
    assert calculate_late_delivery_penalty(
        _order(), delivery_time_sec=4 * 86_400, policy=policy
    ) == 240_000


def test_old_order_keeps_elapsed_waiting_time_across_planning_days():
    order = _order()
    order.ordered_at_sec = -4 * 86_400
    policy = _policy('FIXED_PER_DAY', 120_000)
    assert calculate_late_delivery_penalty(order, 0, policy) == 240_000
    assert calculate_late_delivery_penalty(order, 12 * 3600, policy) == 300_000
    assert calculate_late_delivery_penalty(order, 86_400, policy) == 360_000


def test_disabled_financial_penalty_does_not_charge_an_old_order():
    order = _order()
    order.ordered_at_sec = -4 * 86_400
    assert calculate_late_delivery_penalty(order, 86_400, _policy('NONE', 120_000)) == 0


def test_distance_based_grace_adds_travel_days_without_mutating_model_dump():
    depot = LocationPoint(id="depot", name="Kho", latitude=16.0, longitude=108.0)
    vehicle = FleetVehicle(
        id="veh-1",
        plate_number="43C-001",
        length_cm=500,
        width_cm=200,
        height_cm=200,
        payload_limit_kg=5000,
        depot=depot,
        available_start_sec=0,
        available_end_sec=9 * 3600,
        fuel_consumption_liters_per_100_km=12.0,
        fixed_operating_cost_vnd=100_000,
    )
    driver = DriverOption(
        id="drv-1",
        full_name="Tai xe 1",
        fixed_salary_monthly_vnd=0,
        trip_base_pay_vnd=0,
        per_km_pay_vnd=0,
    )
    orders = [
        OrderPair(
            id="short",
            order_number="ORD-SHORT",
            pickup_location=depot.model_copy(update={"id": "p-short"}),
            delivery_location=depot.model_copy(update={"id": "d-short"}),
            items=[CargoItem(id="i1", order_id="short", length_cm=50, width_cm=50, height_cm=50, weight_kg=50)],
            service_time_sec=0,
            ordered_at_sec=0,
            pickup_window_end_sec=10 * 86_400,
            delivery_window_end_sec=10 * 86_400,
        ),
        OrderPair(
            id="far",
            order_number="ORD-FAR",
            pickup_location=depot.model_copy(update={"id": "p-far"}),
            delivery_location=depot.model_copy(update={"id": "d-far"}),
            items=[CargoItem(id="i2", order_id="far", length_cm=50, width_cm=50, height_cm=50, weight_kg=50)],
            service_time_sec=0,
            ordered_at_sec=0,
            pickup_window_end_sec=10 * 86_400,
            delivery_window_end_sec=10 * 86_400,
        ),
    ]
    # node order: [0: veh-1, 1: p-short, 2: d-short, 3: p-far, 4: d-far]
    size = 5
    distances = [[0.0] * size for _ in range(size)]
    durations = [[0.0] * size for _ in range(size)]
    distances[1][2] = 20_000.0   # 20 km -> ~0.05 days
    durations[1][2] = 1_440.0    # 50 km/h
    distances[3][4] = 450_000.0  # 450 km -> +1.0 day at 450 km/day
    durations[3][4] = 32_400.0   # 50 km/h * 9h = 450 km/day -> +1.0 day grace

    req = FleetOptimizationRequest(
        job_id="grace-distance-test",
        vehicles=[vehicle],
        drivers=[driver],
        orders=orders,
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_500,
            monthly_working_minutes=10_560,
            delivery_grace_days=3,
            late_delivery_penalty_mode="FIXED_PER_DAY",
            late_delivery_penalty_value=100_000,
        ),
        distance_matrix_meters=distances,
        duration_matrix_seconds=durations,
    )
    dumped = req.model_dump()
    assert "direct_distance_km" in dumped["orders"][0] and dumped["orders"][0]["direct_distance_km"] is None
    assert dumped["policy"]["average_daily_distance_km"] is None

    # Avg daily distance = 50 km/h * 9h = 450 km/day
    short_grace = resolve_order_grace_end_sec(req.orders[0], req.policy)
    far_grace = resolve_order_grace_end_sec(req.orders[1], req.policy)
    assert short_grace == 3 * 86_400 + round(20.0 / 450.0 * 86_400)
    assert far_grace == 4 * 86_400

    # Delivering at day 4 exact charges lateness only on short order, 0 on far 450km order
    assert calculate_late_delivery_penalty(req.orders[0], 4 * 86_400, req.policy) > 90_000
    assert calculate_late_delivery_penalty(req.orders[1], 4 * 86_400, req.policy) == 0

    # Also verify operational objective mode NONE applies identical distance grace
    req.policy.late_delivery_penalty_mode = "NONE"
    req.policy.late_delivery_penalty_value = 0
    far_stop = ScheduledStop(
        sequence=1, location_id="d-far", location_name="Far", stop_type="DELIVERY",
        order_id="far", allocation_id="far", latitude=16.0, longitude=108.0,
        arrival_time_sec=4 * 86_400, departure_time_sec=4 * 86_400,
    )
    route = OptimizedRoute(
        route_id="r1", vehicle_id="veh-1", plate_number="43C-001",
        vehicle_length_cm=500, vehicle_width_cm=200, driver_id="drv-1",
        total_distance_km=450.0, total_duration_minutes=540.0, stops=[far_stop],
        spatial_validation=SpatialValidationResult(is_valid=True),
        cost=RouteCostBreakdown(
            base_fuel_cost_vnd=0, load_fuel_surcharge_vnd=0, fuel_cost_vnd=0,
            cargo_holding_cost_vnd=0, late_delivery_penalty_vnd=0,
            cargo_distance_ton_km=0, cargo_time_ton_hours=0,
            vehicle_fixed_cost_vnd=0, driver_fixed_salary_allocation_vnd=0,
            driver_trip_pay_vnd=0, total_cost_vnd=0,
        ),
    )
    plan = FleetOptimizationResponse(
        job_id=req.job_id, status="SUCCESS", routes=[route], total_cost_vnd=0,
    )
    obj = apply_planning_objective(req, plan)
    assert obj.operational_late_penalty_vnd == 0

    # One day already elapsed before dispatch. The road allowance is 450/450 days.
    req.orders[1].ordered_at_sec = -86_400
    req.rolling_next_dispatch_sec = 86_400
    assert resolve_order_grace_end_sec(req.orders[1], req.policy) == 3 * 86_400
    req.policy.late_delivery_penalty_mode = "FIXED_PER_DAY"
    req.policy.late_delivery_penalty_value = 100_000
    financial = apply_planning_objective(req, plan)
    assert financial.estimated_late_order_count == 1
    assert financial.operational_late_penalty_vnd == 0
    assert plan.total_cost_vnd == 100_000
    assert financial.selection_score_vnd == 100_000 + financial.driver_idle_salary_allocation_vnd


def test_default_operational_late_penalty_is_200k_per_day_and_grows_with_lateness():
    from app.planning_objective import operational_late_daily_weight_vnd

    depot = LocationPoint(id="depot", name="Kho", latitude=16.0, longitude=108.0)
    vehicle = FleetVehicle(
        id="veh-1", plate_number="43C-001", length_cm=500, width_cm=200, height_cm=200,
        payload_limit_kg=5000, depot=depot, available_start_sec=0, available_end_sec=9 * 3600,
        fuel_consumption_liters_per_100_km=12.0, fixed_operating_cost_vnd=100_000,
    )
    driver = DriverOption(
        id="drv-1", full_name="Tai xe 1",
        fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=0,
    )
    order = OrderPair(
        id="ord-1", order_number="ORD-1",
        pickup_location=depot.model_copy(update={"id": "p1"}),
        delivery_location=depot.model_copy(update={"id": "d1"}),
        items=[CargoItem(id="i1", order_id="ord-1", length_cm=50, width_cm=50, height_cm=50, weight_kg=50)],
        service_time_sec=0, ordered_at_sec=0,
        pickup_window_end_sec=10 * 86_400, delivery_window_end_sec=10 * 86_400,
    )
    req = FleetOptimizationRequest(
        job_id="op-200k-test", vehicles=[vehicle], drivers=[driver], orders=[order],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_500, monthly_working_minutes=10_560,
            delivery_grace_days=2, average_daily_distance_km=500.0,
            late_delivery_penalty_mode="NONE", unassigned_order_penalty_vnd=1_000_000_000,
        ),
        distance_matrix_meters=[[0.0] * 3 for _ in range(3)],
        duration_matrix_seconds=[[0.0] * 3 for _ in range(3)],
    )
    assert operational_late_daily_weight_vnd(req) == 200_000

    def eval_at(delivery_sec: int):
        stop = ScheduledStop(
            sequence=1, location_id="d1", location_name="D1", stop_type="DELIVERY",
            order_id="ord-1", allocation_id="ord-1", latitude=16.0, longitude=108.0,
            arrival_time_sec=delivery_sec, departure_time_sec=delivery_sec,
        )
        route = OptimizedRoute(
            route_id="r1", vehicle_id="veh-1", plate_number="43C-001",
            vehicle_length_cm=500, vehicle_width_cm=200, driver_id="drv-1",
            total_distance_km=0.0, total_duration_minutes=0.0, stops=[stop],
            spatial_validation=SpatialValidationResult(is_valid=True),
            cost=RouteCostBreakdown(
                base_fuel_cost_vnd=0, load_fuel_surcharge_vnd=0, fuel_cost_vnd=0,
                cargo_holding_cost_vnd=0, late_delivery_penalty_vnd=0,
                cargo_distance_ton_km=0, cargo_time_ton_hours=0,
                vehicle_fixed_cost_vnd=0, driver_fixed_salary_allocation_vnd=0,
                driver_trip_pay_vnd=0, total_cost_vnd=50_000,
            ),
        )
        plan = FleetOptimizationResponse(
            job_id=req.job_id, status="SUCCESS", routes=[route], total_cost_vnd=50_000,
        )
        return apply_planning_objective(req, plan)

    day1_late = eval_at(3 * 86_400)
    day2_late = eval_at(4 * 86_400)
    assert day1_late.operational_late_penalty_vnd == 200_000
    assert day1_late.selection_score_vnd == 250_000
    assert day2_late.operational_late_penalty_vnd == 400_000
    assert day2_late.selection_score_vnd == 450_000
    assert day2_late.operational_late_penalty_vnd > day1_late.operational_late_penalty_vnd


def test_default_cost_policies_align_at_200k_per_day():
    from app.hybrid_alns.models import CostPolicy as HybridCostPolicy

    api_policy = CostPolicy(fuel_price_per_liter_vnd=23_500, monthly_working_minutes=10_560)
    hybrid_policy = HybridCostPolicy()
    assert api_policy.late_delivery_penalty_mode == "FIXED_PER_DAY"
    assert api_policy.late_delivery_penalty_value == 200_000
    assert hybrid_policy.late_delivery_penalty_mode == "FIXED_PER_DAY"
    assert hybrid_policy.late_delivery_penalty_value == 200_000
