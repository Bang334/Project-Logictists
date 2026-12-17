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
    PlanningObjectiveBreakdown,
    RouteCostBreakdown,
    ScheduledStop,
    SpatialValidationResult,
)
from app.planning_objective import (
    apply_planning_objective,
    plan_lexicographic_key,
    plan_objective_first_key,
)


def _route_cost(active_salary_vnd: int, total_cost_vnd: int) -> RouteCostBreakdown:
    return RouteCostBreakdown(
        base_fuel_cost_vnd=100_000,
        load_fuel_surcharge_vnd=0,
        fuel_cost_vnd=100_000,
        cargo_holding_cost_vnd=0,
        late_delivery_penalty_vnd=0,
        cargo_distance_ton_km=0,
        cargo_time_ton_hours=0,
        vehicle_fixed_cost_vnd=50_000,
        driver_fixed_salary_allocation_vnd=active_salary_vnd,
        driver_trip_pay_vnd=100_000,
        total_cost_vnd=total_cost_vnd,
    )


def test_planning_objective_counts_idle_salary_and_operational_lateness():
    depot = LocationPoint(id="depot", name="Kho", latitude=16.0, longitude=108.0)
    vehicles = []
    drivers = []
    for day in range(3):
        vehicles.append(
            FleetVehicle(
                id=f"vehicle::day:{day}",
                source_vehicle_id="vehicle",
                service_day_index=day,
                plate_number="43C-001",
                length_cm=500,
                width_cm=200,
                height_cm=200,
                payload_limit_kg=3000,
                depot=depot,
                available_start_sec=day * 86_400 + 8 * 3600,
                available_end_sec=day * 86_400 + 17 * 3600,
                fuel_consumption_liters_per_100_km=12,
                fixed_operating_cost_vnd=50_000,
            )
        )
        for driver_id, salary in (("driver-a", 10_000_000), ("driver-b", 12_000_000)):
            drivers.append(
                DriverOption(
                    id=f"{driver_id}::day:{day}",
                    source_driver_id=driver_id,
                    service_day_index=day,
                    full_name=driver_id,
                    fixed_salary_monthly_vnd=salary,
                    trip_base_pay_vnd=100_000,
                    per_km_pay_vnd=1000,
                )
            )

    order = OrderPair(
        id="order",
        source_order_id="source-order",
        order_number="ORD-1",
        pickup_location=LocationPoint(id="pickup", name="P", latitude=16.1, longitude=108.1),
        delivery_location=LocationPoint(id="delivery", name="D", latitude=16.2, longitude=108.2),
        items=[
            CargoItem(
                id="item",
                order_id="order",
                length_cm=50,
                width_cm=50,
                height_cm=50,
                weight_kg=100,
            )
        ],
        ordered_at_sec=0,
    )
    delivery_time = 2 * 86_400 + 12 * 3600
    stops = [
        ScheduledStop(
            sequence=1,
            location_id="pickup",
            location_name="P",
            stop_type="PICKUP",
            order_id="source-order",
            allocation_id="order",
            latitude=16.1,
            longitude=108.1,
            arrival_time_sec=2 * 86_400 + 9 * 3600,
            departure_time_sec=2 * 86_400 + 9 * 3600 + 60,
        ),
        ScheduledStop(
            sequence=2,
            location_id="delivery",
            location_name="D",
            stop_type="DELIVERY",
            order_id="source-order",
            allocation_id="order",
            latitude=16.2,
            longitude=108.2,
            arrival_time_sec=delivery_time,
            departure_time_sec=delivery_time + 60,
        ),
    ]
    route = OptimizedRoute(
        route_id=vehicles[-1].id,
        vehicle_id="vehicle",
        service_day_index=2,
        start_time_sec=stops[0].arrival_time_sec,
        end_time_sec=stops[-1].departure_time_sec,
        plate_number="43C-001",
        vehicle_length_cm=500,
        vehicle_width_cm=200,
        driver_id="driver-a",
        total_distance_km=10,
        total_duration_minutes=181,
        stops=stops,
        spatial_validation=SpatialValidationResult(
            is_valid=True,
            max_weight_kg=100,
            max_area_cm2=2500,
        ),
        cost=_route_cost(active_salary_vnd=200_000, total_cost_vnd=450_000),
    )
    request = FleetOptimizationRequest(
        job_id="objective-test",
        vehicles=vehicles,
        drivers=drivers,
        orders=[order],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_000,
            monthly_working_minutes=10_560,
            delivery_grace_days=1,
            late_delivery_penalty_mode="NONE",
            unassigned_order_penalty_vnd=1_000_000_000,
        ),
        max_time_seconds=10,
        distance_matrix_meters=[[0] * 5 for _ in range(5)],
        duration_matrix_seconds=[[0] * 5 for _ in range(5)],
    )
    plan = FleetOptimizationResponse(
        job_id=request.job_id,
        status="SUCCESS",
        routes=[route],
        total_cost_vnd=450_000,
    )

    objective = apply_planning_objective(request, plan)

    expected_daily_salary = round((10_000_000 + 12_000_000) * 540 / 10_560)
    expected_late_penalty = round(
        200_000 * (delivery_time - 86_400) / 86_400
    )
    assert objective.planning_span_days == 3
    assert objective.driver_active_salary_allocation_vnd == 200_000
    assert objective.driver_calendar_salary_vnd == expected_daily_salary * 3
    request.calendar_work_minutes_by_day = {day: 540 for day in range(3)}
    request.vehicles[-1].available_end_sec -= 2 * 3600
    assert apply_planning_objective(request, plan).driver_calendar_salary_vnd == expected_daily_salary * 3
    assert objective.driver_idle_salary_allocation_vnd == expected_daily_salary * 3 - 200_000
    assert objective.operational_late_penalty_vnd == expected_late_penalty
    assert objective.selection_score_vnd == (
        450_000
        - 200_000
        + expected_daily_salary * 3
        + expected_late_penalty
    )
    assert plan.planning_objective == objective

    rolling = request.model_copy(update={"rolling_next_dispatch_sec": 86400})
    money = apply_planning_objective(rolling, plan.model_copy(deep=True))
    assert money.operational_late_penalty_vnd == expected_late_penalty
    assert money.selection_score_vnd == 450_000 - 200_000 + expected_daily_salary * 3 + expected_late_penalty
    assert money.estimated_late_order_count == 1
    assert money.estimated_late_penalty_vnd == expected_late_penalty

    departure_only = rolling.model_copy(update={
        "vehicles": vehicles[:1], "drivers": drivers[:2],
        "rolling_benchmark_drivers": [*drivers, drivers[0]],
        "rolling_benchmark_vehicles": vehicles,
    })
    cost = apply_planning_objective(departure_only, plan.model_copy(deep=True))
    assert cost.driver_calendar_salary_vnd == expected_daily_salary * 3
    assert cost.selection_score_vnd == money.selection_score_vnd
    assert len(departure_only.drivers) == 2
    departure_only.calendar_work_minutes_by_day = {0: 540, 1: 0, 2: 540}
    assert apply_planning_objective(departure_only, plan.model_copy(deep=True)).driver_calendar_salary_vnd == 2 * expected_daily_salary


def test_plan_ranking_prefers_lower_cost_before_fewer_routes_even_on_single_day():
    def _plan(score: int, cost: int, routes: int, extra_trips: int = 0) -> FleetOptimizationResponse:
        return FleetOptimizationResponse(
            job_id="rank-test",
            status="SUCCESS",
            routes=[],
            total_cost_vnd=cost,
            planning_objective=PlanningObjectiveBreakdown(
                planning_span_days=1,
                operating_cost_vnd=cost,
                driver_active_salary_allocation_vnd=0,
                driver_calendar_salary_vnd=0,
                driver_idle_salary_allocation_vnd=0,
                operational_late_penalty_vnd=0,
                selection_score_vnd=score,
                extra_order_trips=extra_trips,
                split_order_count=extra_trips,
                active_route_count=routes,
                physical_vehicle_count=routes,
            ),
        )

    cheaper_two_routes = _plan(score=400_000, cost=400_000, routes=2)
    costlier_one_route = _plan(score=500_000, cost=500_000, routes=1)
    split_even_cheaper = _plan(score=300_000, cost=300_000, routes=2, extra_trips=1)

    for key_fn in (plan_lexicographic_key, plan_objective_first_key):
        assert key_fn(cheaper_two_routes) < key_fn(costlier_one_route)
        assert key_fn(costlier_one_route) < key_fn(split_even_cheaper)


def test_calendar_salary_stays_fixed_when_active_salary_exceeds_payroll():
    depot = LocationPoint(id="depot", name="Kho", latitude=16.0, longitude=108.0)
    vehicle = FleetVehicle(
        id="vehicle::day:0",
        source_vehicle_id="vehicle",
        service_day_index=0,
        plate_number="43C-001",
        length_cm=500,
        width_cm=200,
        height_cm=200,
        payload_limit_kg=3000,
        depot=depot,
        available_start_sec=8 * 3600,
        available_end_sec=17 * 3600,
        fuel_consumption_liters_per_100_km=12,
        fixed_operating_cost_vnd=50_000,
    )
    driver = DriverOption(
        id="driver-a::day:0",
        source_driver_id="driver-a",
        service_day_index=0,
        full_name="driver-a",
        fixed_salary_monthly_vnd=10_000_000,
        trip_base_pay_vnd=100_000,
        per_km_pay_vnd=1000,
    )
    order = OrderPair(
        id="order",
        source_order_id="source-order",
        order_number="ORD-1",
        pickup_location=LocationPoint(id="pickup", name="P", latitude=16.1, longitude=108.1),
        delivery_location=LocationPoint(id="delivery", name="D", latitude=16.2, longitude=108.2),
        items=[CargoItem(id="item", order_id="order", length_cm=50, width_cm=50, height_cm=50, weight_kg=100)],
        ordered_at_sec=0,
    )
    stops = [
        ScheduledStop(sequence=1, location_id="pickup", location_name="P", latitude=16.1, longitude=108.1, stop_type="PICKUP", order_id="source-order", allocation_id="order", arrival_time_sec=9 * 3600, departure_time_sec=9 * 3600),
        ScheduledStop(sequence=2, location_id="delivery", location_name="D", latitude=16.2, longitude=108.2, stop_type="DELIVERY", order_id="source-order", allocation_id="order", arrival_time_sec=10 * 3600, departure_time_sec=10 * 3600),
    ]
    request = FleetOptimizationRequest(
        job_id="obj-excess",
        vehicles=[vehicle],
        drivers=[driver],
        orders=[order],
        policy=CostPolicy(fuel_price_per_liter_vnd=24_000, monthly_working_minutes=12_480, late_delivery_penalty_mode="FIXED_PER_DAY", late_delivery_penalty_value=0),
        distance_matrix_meters=[[0, 10_000, 20_000], [10_000, 0, 10_000], [20_000, 10_000, 0]],
        duration_matrix_seconds=[[0, 1800, 3600], [1800, 0, 1800], [3600, 1800, 0]],
    )
    # 1-day calendar salary = round(10_000_000 * 540 / 12_480) = 432_692
    expected_calendar = round(10_000_000 * 540 / 12_480)
    plan = FleetOptimizationResponse(
        job_id="obj-excess",
        status="SUCCESS",
        routes=[
            OptimizedRoute(
                vehicle_id="vehicle::day:0",
                plate_number="43C-001",
                vehicle_length_cm=500,
                vehicle_width_cm=200,
                service_day_index=0,
                driver_id="driver-a::day:0",
                depot=depot,
                stops=stops,
                total_distance_km=40.0,
                total_duration_minutes=60.0,
                start_time_sec=8 * 3600,
                end_time_sec=10 * 3600,
                cost=_route_cost(active_salary_vnd=800_000, total_cost_vnd=1_050_000),
                spatial_validation=SpatialValidationResult(is_valid=True),
            )
        ],
        total_cost_vnd=1_050_000,
    )
    objective = apply_planning_objective(request, plan)
    assert objective.driver_calendar_salary_vnd == expected_calendar
    assert objective.driver_idle_salary_allocation_vnd == 0
    assert objective.selection_score_vnd == 1_050_000


def test_out_of_region_guidance_adds_only_to_selection_score_not_operating_cost():
    dn_depot = LocationPoint(id="dep-dn", name="Da Nang", latitude=16.0544, longitude=108.2022, province_code="DN")
    hn_depot = LocationPoint(id="dep-hn", name="Ha Noi", latitude=21.0285, longitude=105.8542, province_code="HN")
    dn_vehicle = FleetVehicle(
        id="veh-dn::day:0",
        source_vehicle_id="veh-dn",
        crew_branch_id="branch-dn",
        service_day_index=0,
        plate_number="43C-001",
        length_cm=500,
        width_cm=200,
        height_cm=200,
        payload_limit_kg=3000,
        depot=dn_depot,
        available_start_sec=8 * 3600,
        available_end_sec=17 * 3600,
        fuel_consumption_liters_per_100_km=18,
        fixed_operating_cost_vnd=125_000,
    )
    hn_vehicle = dn_vehicle.model_copy(
        update={
            "id": "veh-hn::day:0",
            "source_vehicle_id": "veh-hn",
            "crew_branch_id": "branch-hn",
            "plate_number": "29H-001",
            "depot": hn_depot,
        }
    )
    drivers = [
        DriverOption(
            id="drv-dn::day:0",
            source_driver_id="drv-dn",
            crew_branch_id="branch-dn",
            service_day_index=0,
            full_name="Driver DN",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
        DriverOption(
            id="drv-hn::day:0",
            source_driver_id="drv-hn",
            crew_branch_id="branch-hn",
            service_day_index=0,
            full_name="Driver HN",
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=100_000,
            per_km_pay_vnd=1_000,
        ),
    ]
    p_hn = LocationPoint(id="p-hn", name="P HN", latitude=20.95, longitude=106.05, province_code="HY")
    d_hn = LocationPoint(id="d-hn", name="D HN", latitude=20.84, longitude=106.68, province_code="HP")
    order_intra_north = OrderPair(
        id="ord-north",
        source_order_id="ord-north",
        order_number="ORD-N1",
        pickup_location=p_hn,
        delivery_location=d_hn,
        items=[CargoItem(id="it-1", order_id="ord-north", length_cm=50, width_cm=50, height_cm=50, weight_kg=100)],
        ordered_at_sec=0,
    )
    stops = [
        ScheduledStop(
            sequence=1, location_id="p-hn", location_name="P HN", latitude=20.95, longitude=106.05,
            stop_type="PICKUP", order_id="ord-north", allocation_id="ord-north",
            arrival_time_sec=9 * 3600, departure_time_sec=9 * 3600,
        ),
        ScheduledStop(
            sequence=2, location_id="d-hn", location_name="D HN", latitude=20.84, longitude=106.68,
            stop_type="DELIVERY", order_id="ord-north", allocation_id="ord-north",
            arrival_time_sec=11 * 3600, departure_time_sec=11 * 3600,
        ),
    ]
    request = FleetOptimizationRequest(
        job_id="obj-region",
        vehicles=[dn_vehicle, hn_vehicle],
        drivers=drivers,
        orders=[order_intra_north],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_500,
            monthly_working_minutes=12_480,
            late_delivery_penalty_mode="FIXED_PER_DAY",
            late_delivery_penalty_value=0,
            out_of_region_order_penalty_vnd=250_000,
        ),
        distance_matrix_meters=[
            [0, 750_000, 770_000, 810_000],
            [750_000, 0, 35_000, 105_000],
            [770_000, 35_000, 0, 85_000],
            [810_000, 105_000, 85_000, 0],
        ],
        duration_matrix_seconds=[
            [0, 36_000, 37_000, 39_000],
            [36_000, 0, 2_400, 5_400],
            [37_000, 2_400, 0, 4_800],
            [39_000, 5_400, 4_800, 0],
        ],
    )
    dn_served_plan = FleetOptimizationResponse(
        job_id="obj-region",
        status="SUCCESS",
        routes=[
            OptimizedRoute(
                vehicle_id="veh-dn::day:0",
                plate_number="43C-001",
                vehicle_length_cm=500,
                vehicle_width_cm=200,
                service_day_index=0,
                driver_id="drv-dn::day:0",
                depot=dn_depot,
                stops=stops,
                total_distance_km=1600.0,
                total_duration_minutes=1200.0,
                start_time_sec=8 * 3600,
                end_time_sec=12 * 3600,
                cost=_route_cost(active_salary_vnd=0, total_cost_vnd=1_000_000),
                spatial_validation=SpatialValidationResult(is_valid=True),
            )
        ],
        total_cost_vnd=1_000_000,
    )
    obj_dn = apply_planning_objective(request, dn_served_plan)
    assert obj_dn.operating_cost_vnd == 1_000_000
    assert obj_dn.out_of_region_order_count == 1
    assert obj_dn.out_of_region_guidance_vnd == 250_000
    assert obj_dn.selection_score_vnd == 1_250_000

    # Same-region local HN vehicle bears 0 regional penalty
    hn_served_plan = dn_served_plan.model_copy(
        update={
            "routes": [
                dn_served_plan.routes[0].model_copy(
                    update={"vehicle_id": "veh-hn::day:0", "plate_number": "29H-001", "driver_id": "drv-hn::day:0", "depot": hn_depot}
                )
            ]
        }
    )
    obj_hn = apply_planning_objective(request, hn_served_plan)
    assert obj_hn.out_of_region_order_count == 0
    assert obj_hn.out_of_region_guidance_vnd == 0
    assert obj_hn.selection_score_vnd == 1_000_000

    # Day-2+ continuation vehicle ("cont:<driver>") with end_depot=hn_depot maps back to branch-hn
    cont_vehicle = hn_vehicle.model_copy(
        update={
            "id": "veh-hn::cont:2",
            "crew_branch_id": "cont:drv-hn",
            "depot": dn_depot,
            "end_depot": hn_depot,
        }
    )
    cont_req = request.model_copy(update={"vehicles": [dn_vehicle, hn_vehicle, cont_vehicle]})
    cont_plan = hn_served_plan.model_copy(
        update={
            "routes": [
                hn_served_plan.routes[0].model_copy(
                    update={"route_id": "veh-hn::cont:2", "vehicle_id": "veh-hn::cont:2", "depot": dn_depot}
                )
            ]
        }
    )
    obj_cont = apply_planning_objective(cont_req, cont_plan)
    assert obj_cont.out_of_region_order_count == 0
    assert obj_cont.out_of_region_guidance_vnd == 0


def test_unslotted_multiday_corridor_vehicles_do_not_fabricate_day0_calendar_payroll():
    depot = LocationPoint(id="dep-hn", name="Ha Noi", latitude=21.03, longitude=105.85)
    veh = FleetVehicle(
        id="veh-corridor",
        source_vehicle_id="veh-corridor",
        service_day_index=0,
        plate_number="29H-88101",
        length_cm=720,
        width_cm=235,
        height_cm=220,
        payload_limit_kg=15000,
        depot=depot,
        available_start_sec=6 * 3600,
        available_end_sec=58 * 3600,
        fuel_consumption_liters_per_100_km=24.0,
        fixed_operating_cost_vnd=1_800_000,
    )
    drv = DriverOption(
        id="drv-corridor",
        source_driver_id="drv-corridor",
        service_day_index=0,
        full_name="Driver",
        fixed_salary_monthly_vnd=24_000_000,
        trip_base_pay_vnd=900_000,
        per_km_pay_vnd=3500,
    )
    order = OrderPair(
        id="ord-1",
        source_order_id="ord-1",
        order_number="ORD-1",
        pickup_location=depot,
        delivery_location=LocationPoint(id="dep-dn", name="Da Nang", latitude=16.05, longitude=108.20),
        items=[CargoItem(id="item-1", order_id="ord-1", length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ordered_at_sec=0,
    )
    req = FleetOptimizationRequest(
        job_id="corridor-no-slots",
        vehicles=[veh],
        drivers=[drv],
        orders=[order],
        policy=CostPolicy(fuel_price_per_liter_vnd=23_500, monthly_working_minutes=10_560),
        distance_matrix_meters=[[0, 10_000, 760_000], [10_000, 0, 760_000], [760_000, 760_000, 0]],
        duration_matrix_seconds=[[0, 600, 40_000], [600, 0, 40_000], [40_000, 40_000, 0]],
    )
    plan = FleetOptimizationResponse(
        job_id=req.job_id,
        status="SUCCESS",
        routes=[
            OptimizedRoute(
                vehicle_id="veh-corridor",
                plate_number="29H-88101",
                vehicle_length_cm=720,
                vehicle_width_cm=235,
                service_day_index=0,
                driver_id="drv-corridor",
                depot=depot,
                stops=[
                    ScheduledStop(sequence=1, location_id="dep-hn", location_name="HN", stop_type="PICKUP", order_id="ord-1", allocation_id="ord-1", latitude=21.03, longitude=105.85, arrival_time_sec=6 * 3600, departure_time_sec=7 * 3600),
                    ScheduledStop(sequence=2, location_id="dep-dn", location_name="DN", stop_type="DELIVERY", order_id="ord-1", allocation_id="ord-1", latitude=16.05, longitude=108.20, arrival_time_sec=50 * 3600, departure_time_sec=51 * 3600),
                ],
                total_distance_km=760.0,
                total_duration_minutes=2700.0,
                start_time_sec=6 * 3600,
                end_time_sec=51 * 3600,
                cost=_route_cost(active_salary_vnd=4_000_000, total_cost_vnd=15_000_000),
                spatial_validation=SpatialValidationResult(is_valid=True),
            )
        ],
        total_cost_vnd=15_000_000,
    )
    obj = apply_planning_objective(req, plan)
    assert obj.driver_calendar_salary_vnd == 4_000_000
    assert obj.driver_idle_salary_allocation_vnd == 0
    assert obj.selection_score_vnd == 15_000_000



