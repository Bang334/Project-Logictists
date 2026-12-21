from time import perf_counter

from app.alns_engine import ALNSFleetOptimizer
from app.driver_matcher import DriverMatcher
from app.models import (
    CargoItem,
    CostPolicy,
    DriverOption,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    LocationPoint,
    OrderPair,
    WarehouseOperatingWindow,
)
from app.planning_objective import apply_planning_objective
from app.transfer_trial import (
    TrialWarehouse,
    TransferMove,
    _stop_for,
    evaluate_transfer,
    search_transfers,
)


def _case(receiver_starts_at_hub=True):
    origin = LocationPoint(id="origin", name="Origin", latitude=10, longitude=106)
    hub = LocationPoint(
        id="hub", name="Hub", latitude=10, longitude=107,
        operating_windows=[WarehouseOperatingWindow(start_sec=0, end_sec=86400)],
    )
    customer = LocationPoint(id="customer", name="Customer", latitude=10, longitude=108)
    orders = [
        OrderPair(
            id=oid, order_number=oid, pickup_location=start, delivery_location=customer,
            service_time_sec=120,
            items=[CargoItem(
                id=f"item-{oid}", order_id=oid, length_cm=100, width_cm=100,
                height_cm=100, weight_kg=100,
            )],
        )
        for oid, start in [("A", origin), ("B", hub)]
    ]
    vehicles = [
        FleetVehicle(
            id=f"V{day}", plate_number=f"V{day}", depot=depot, service_day_index=day,
            available_start_sec=day * 86400, available_end_sec=(day + 1) * 86400,
            length_cm=500, width_cm=220, height_cm=250, payload_limit_kg=1000,
            fuel_consumption_liters_per_100_km=10, fixed_operating_cost_vnd=0,
        )
        for day, depot in enumerate((origin, hub if receiver_starts_at_hub else origin))
    ]
    drivers = [
        DriverOption(
            id=f"D{day}", full_name=f"D{day}", service_day_index=day,
            fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=0,
        )
        for day in range(2)
    ]
    km = [0, 5 if receiver_starts_at_hub else 0, 0, 50, 5, 50]
    request = FleetOptimizationRequest(
        job_id="trial", vehicles=vehicles, drivers=drivers, orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=22000, monthly_working_minutes=10000),
        distance_matrix_meters=[[abs(a - b) * 1000 for b in km] for a in km],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in km] for a in km],
    )
    engine = ALNSFleetOptimizer(request, should_split_orders=False)
    routes = [
        engine.audit_pool_route_stub(i, [_stop_for(o, "PICKUP"), _stop_for(o, "DELIVERY")])
        for i, o in enumerate(orders)
    ]
    assert all(routes)
    DriverMatcher(request).assign_drivers_to_routes(routes)
    base = FleetOptimizationResponse(
        job_id=request.job_id, status="SUCCESS", routes=routes,
        total_cost_vnd=sum(route.cost.total_cost_vnd for route in routes),
    )
    apply_planning_objective(request, base)
    warehouse = TrialWarehouse(
        location=hub, unload_seconds=60, load_seconds=60, processing_seconds=300,
        max_dwell_seconds=2 * 86400, fee_per_order_vnd=1500,
    )
    return request, base, warehouse


def test_small_vehicle_requires_lower_cost_and_verified_loading():
    from app.schedule_demo_transfers import reduce_vehicle_cost

    request, base, _ = _case()
    big, small = request.vehicles
    small.service_day_index = 0
    small.available_start_sec = 0
    small.available_end_sec = big.available_end_sec
    small.payload_limit_kg = 500
    small.fuel_consumption_liters_per_100_km = 4
    request.orders = request.orders[:1]
    request.distance_matrix_meters = [row[:4] for row in request.distance_matrix_meters[:4]]
    request.duration_matrix_seconds = [row[:4] for row in request.duration_matrix_seconds[:4]]
    base.routes = base.routes[:1]
    base.total_cost_vnd = base.routes[0].cost.total_cost_vnd
    apply_planning_objective(request, base)
    cheaper = reduce_vehicle_cost(request, base, perf_counter() + 2)
    assert cheaper.routes[0].vehicle_id == small.id
    assert cheaper.routes[0].spatial_validation.is_valid
    assert cheaper.total_cost_vnd < base.total_cost_vnd
    assert base.routes[0].vehicle_id == big.id
    small.fixed_operating_cost_vnd = 1_000_000
    assert reduce_vehicle_cost(request, base, perf_counter() + 2) is base
    small.fixed_operating_cost_vnd = 0
    small.height_cm = 80
    assert reduce_vehicle_cost(request, base, perf_counter() + 2) is base
    small.height_cm = 250
    small.payload_limit_kg = 90
    assert reduce_vehicle_cost(request, base, perf_counter() + 2) is base
    assert reduce_vehicle_cost(request, base, perf_counter() - 1) is base


def test_bounded_search_keeps_time_for_transfer_without_changing_source():
    from app.schedule_demo_transfers import reserve_transfer_time

    request, _, _ = _case()
    request = request.model_copy(update={"safety_limit_seconds": 240, "max_time_seconds": 240})
    search = reserve_transfer_time(request)
    assert search.safety_limit_seconds == search.max_time_seconds == 222
    assert request.safety_limit_seconds == 240
    unbounded = request.model_copy(update={"safety_limit_seconds": None, "max_time_seconds": 3600,
                                           "stop_mode": "CONVERGENCE"})
    assert reserve_transfer_time(unbounded) is unbounded


def test_receiver_can_collect_on_return_to_hub_after_first_departure(monkeypatch):
    from app import transfer_trial

    request, base, warehouse = _case()
    receiver = base.routes[1]
    receiver.stops = receiver.stops + receiver.stops
    anchors = set()

    def record_attempt(request, base, move, deadline, **kwargs):
        if move.receiver == 1:
            anchors.add(move.receiver_hub_stop)
        return None, "handoff_window", False

    monkeypatch.setattr(transfer_trial, "_evaluate_transfer_core", record_attempt)
    search_transfers(request, base, [warehouse], perf_counter() + 2, 10)
    assert None in anchors and 2 in anchors


def test_receiver_retries_earlier_delivery_after_spatial_timeout(monkeypatch):
    from app import transfer_trial

    request, base, warehouse = _case()
    attempts = []
    original = transfer_trial._evaluate_transfer_core

    def limited(request, base, move, deadline, **kwargs):
        attempts.append(move.deliver_before_next_pickup)
        if not move.deliver_before_next_pickup:
            return None, "outbound_PLACEMENT_SEARCH_LIMIT_REACHED", True
        return original(request, base, move, deadline, **kwargs)

    monkeypatch.setattr(transfer_trial, "_evaluate_transfer_core", limited)
    trial, reasons = search_transfers(request, base, [warehouse], perf_counter() + 3, 2)
    assert attempts == [False, True]
    assert trial is not None, reasons
    assert trial.plan.total_cost_vnd < base.total_cost_vnd
    assert all(route.spatial_validation.is_valid for route in trial.plan.routes)


def test_transfer_finds_cheaper_two_day_schedule_and_counts_only_customer_delivery():
    request, base, warehouse = _case()
    baseline = base.model_dump()

    transfer, outcomes = search_transfers(request, base, [warehouse], perf_counter() + 3, 5)

    assert transfer is not None, outcomes
    assert transfer.plan.total_cost_vnd < base.total_cost_vnd
    assert transfer.plan.total_cost_vnd == sum(route.cost.total_cost_vnd for route in transfer.plan.routes)
    assert transfer.plan.planning_objective.extra_order_trips == 0
    assert transfer.plan.planning_objective.delivery_visit_count == 2
    assert transfer.transfer_fee_vnd == 1500
    assert len(transfer.handoffs) == 1
    handoff = transfer.handoffs[0]
    assert handoff.package_ids == ("item-A",)
    assert handoff.received_sec < handoff.ready_sec <= handoff.outbound_pickup_sec
    assert handoff.received_sec < 86400 <= handoff.outbound_pickup_sec
    assert base.model_dump() == baseline


def test_consecutive_deliveries_only_save_distance_when_transferred_together():
    request, _, warehouse = _case()
    a, b = request.orders
    c = a.model_copy(update={
        "id": "C", "order_number": "C",
        "items": [a.items[0].model_copy(update={"id": "item-C", "order_id": "C"})],
    })
    # The hub is off the direct road. Moving just one delivery adds a 15 km detour.
    nodes = [0, 1, 0, 2, 1, 2, 0, 2]
    km = [[0, 20, 50], [20, 0, 45], [50, 45, 0]]
    request = request.model_copy(update={
        "orders": [a, b, c],
        "distance_matrix_meters": [[km[x][y] * 1000 for y in nodes] for x in nodes],
        "duration_matrix_seconds": [[km[x][y] * 60 for y in nodes] for x in nodes],
    })
    engine = ALNSFleetOptimizer(request, should_split_orders=False)
    routes = [
        engine.audit_pool_route_stub(0, [
            _stop_for(a, "PICKUP"), _stop_for(c, "PICKUP"),
            _stop_for(c, "DELIVERY"), _stop_for(a, "DELIVERY"),
        ]),
        engine.audit_pool_route_stub(1, [_stop_for(b, "PICKUP"), _stop_for(b, "DELIVERY")]),
    ]
    assert all(routes)
    DriverMatcher(request).assign_drivers_to_routes(routes)
    base = FleetOptimizationResponse(job_id=request.job_id, status="SUCCESS", routes=routes,
                                     total_cost_vnd=sum(r.cost.total_cost_vnd for r in routes))
    apply_planning_objective(request, base)
    trial, reasons = search_transfers(request, base, [warehouse], perf_counter() + 4, 10)
    assert trial is not None, reasons
    assert {h.order_id for h in trial.handoffs} == {"A", "C"}
    assert trial.transfer_fee_vnd == 2 * warehouse.fee_per_order_vnd
    assert trial.plan.total_cost_vnd < base.total_cost_vnd


def test_transfer_can_pick_up_at_warehouse_already_on_outbound_route():
    request, base, warehouse = _case(receiver_starts_at_hub=False)

    transfer, outcomes = search_transfers(request, base, [warehouse], perf_counter() + 3, 5)

    assert transfer is not None, outcomes
    handoff = transfer.handoffs[0]
    outbound = transfer.plan.routes[1]
    assert outbound.depot.id == "origin"
    assert outbound.stops[0].order_id == "B"
    assert outbound.stops[1].allocation_id == handoff.outbound_allocation_id
    assert outbound.stops[1].current_weight_kg == 200


def test_transfer_keeps_control_if_storage_expires_or_transfer_is_more_expensive():
    request, base, warehouse = _case()
    for updates, expected in [
        ({"max_dwell_seconds": 600}, "handoff_window"),
        ({"fee_per_order_vnd": 5_000_000}, "no_improvement"),
    ]:
        move = TransferMove(0, 1, warehouse.model_copy(update=updates), ("A",))
        result, reason = evaluate_transfer(request, base, move, perf_counter() + 3)
        assert result is None
        assert reason == expected


def test_transfer_resolves_receiver_vehicle_depot_when_route_depot_is_omitted():
    origin = LocationPoint(id="origin", name="Origin", latitude=10, longitude=106)
    hub = LocationPoint(
        id="hub", name="Hub", latitude=10, longitude=107,
        operating_windows=[WarehouseOperatingWindow(start_sec=0, end_sec=86400)],
    )
    near_hub = LocationPoint(id="near-hub", name="Near Hub", latitude=10.02, longitude=107.02)
    customer = LocationPoint(id="customer", name="Customer", latitude=10, longitude=108)
    orders = [
        OrderPair(
            id="A", order_number="A", pickup_location=origin, delivery_location=customer,
            service_time_sec=120,
            items=[CargoItem(id="item-A", order_id="A", length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
        OrderPair(
            id="B", order_number="B", pickup_location=near_hub, delivery_location=customer,
            service_time_sec=120,
            items=[CargoItem(id="item-B", order_id="B", length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
    ]
    vehicles = [
        FleetVehicle(
            id="V0", plate_number="V0", depot=origin, service_day_index=0,
            available_start_sec=0, available_end_sec=86400,
            length_cm=500, width_cm=220, height_cm=250, payload_limit_kg=1000,
            fuel_consumption_liters_per_100_km=10, fixed_operating_cost_vnd=0,
        ),
        FleetVehicle(
            id="V1", plate_number="V1", depot=hub, service_day_index=1,
            available_start_sec=86400, available_end_sec=172800,
            length_cm=500, width_cm=220, height_cm=250, payload_limit_kg=1000,
            fuel_consumption_liters_per_100_km=10, fixed_operating_cost_vnd=0,
        ),
    ]
    drivers = [
        DriverOption(
            id=f"D{day}", full_name=f"D{day}", service_day_index=day,
            fixed_salary_monthly_vnd=0, trip_base_pay_vnd=0, per_km_pay_vnd=0,
        )
        for day in range(2)
    ]
    km = [0, 5, 0, 50, 6, 50]
    request = FleetOptimizationRequest(
        job_id="trial-depot-fallback", vehicles=vehicles, drivers=drivers, orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=22000, monthly_working_minutes=10000),
        distance_matrix_meters=[[abs(a - b) * 1000 for b in km] for a in km],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in km] for a in km],
    )
    engine = ALNSFleetOptimizer(request, should_split_orders=False)
    routes = [
        engine.audit_pool_route_stub(i, [_stop_for(o, "PICKUP"), _stop_for(o, "DELIVERY")]).model_copy(
            update={"depot": None}
        )
        for i, o in enumerate(orders)
    ]
    DriverMatcher(request).assign_drivers_to_routes(routes)
    base = FleetOptimizationResponse(
        job_id=request.job_id, status="SUCCESS", routes=routes,
        total_cost_vnd=sum(route.cost.total_cost_vnd for route in routes),
    )
    apply_planning_objective(request, base)
    warehouse = TrialWarehouse(
        location=hub, unload_seconds=60, load_seconds=60, processing_seconds=300,
        max_dwell_seconds=2 * 86400, fee_per_order_vnd=1500,
    )

    transfer, outcomes = search_transfers(request, base, [warehouse], perf_counter() + 3, 5)

    assert transfer is not None, outcomes
    assert len(transfer.handoffs) == 1
    assert transfer.handoffs[0].warehouse_id == "hub"


def test_phase1_cost_lower_bound_skips_3d_for_non_improving_transfer(monkeypatch):
    from app.alns_engine import ALNSFleetOptimizer

    request, base, warehouse = _case()
    expensive_hub = warehouse.model_copy(update={"fee_per_order_vnd": 5_000_000})
    spatial_calls = 0
    original = ALNSFleetOptimizer.audit_route_spatial_from_timeline

    def counted_spatial(self, v_idx, wrapped, *, max_time_seconds, cached_spatial=None):
        nonlocal spatial_calls
        spatial_calls += 1
        return original(
            self, v_idx, wrapped, max_time_seconds=max_time_seconds, cached_spatial=cached_spatial
        )

    monkeypatch.setattr(ALNSFleetOptimizer, "audit_route_spatial_from_timeline", counted_spatial)
    transfer, outcomes = search_transfers(request, base, [expensive_hub], perf_counter() + 3, 5)

    assert transfer is None
    assert outcomes.get("no_improvement", 0) >= 1
    assert spatial_calls == 0
