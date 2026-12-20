from collections import Counter
from time import monotonic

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
from app.schedule_demo import (
    DAY,
    DemoAddition,
    DemoCandidateCost,
    DemoSnapshot,
    DemoSolverSettings,
    Replay,
    _replan_daily,
    _route_cost_to_demo_cost,
    load_replay,
    new_order,
    project_route,
    replan,
    to_schedule,
    verify_manifest,
)
from app.schedule_demo_transfers import refine_plan_with_transfers
from app.transfer_trial import _stop_for


def _build_two_day_transfer_problem():
    origin = LocationPoint(id='origin', name='Kho Gốc', latitude=10.0, longitude=106.0)
    hub = LocationPoint(
        id='hub',
        name='Kho Trung Chuyển H',
        latitude=10.0,
        longitude=107.0,
        warehouse_location_id='hub',
        warehouse_role='HUB',
        operating_windows=[WarehouseOperatingWindow(start_sec=0, end_sec=86_400)],
    )
    customer = LocationPoint(id='customer', name='Kho Đích', latitude=10.0, longitude=108.0)
    deferred_dest = LocationPoint(id='far', name='Kho Chưa Phục Vụ', latitude=12.0, longitude=109.0)

    orders = [
        OrderPair(
            id='A',
            order_number='DH-A',
            pickup_location=origin,
            delivery_location=customer,
            service_time_sec=120,
            items=[CargoItem(id='item-A', order_id='A', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
        OrderPair(
            id='B',
            order_number='DH-B',
            pickup_location=hub,
            delivery_location=customer,
            service_time_sec=120,
            items=[CargoItem(id='item-B', order_id='B', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
        OrderPair(
            id='DEFERRED',
            order_number='DH-WAIT',
            pickup_location=origin,
            delivery_location=deferred_dest,
            service_time_sec=120,
            items=[CargoItem(id='item-W', order_id='DEFERRED', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
    ]
    vehicles = [
        FleetVehicle(
            id='V0',
            source_vehicle_id='V0',
            plate_number='29C-001',
            crew_branch_id='test',
            depot=origin,
            service_day_index=0,
            available_start_sec=0,
            available_end_sec=86_400,
            length_cm=500,
            width_cm=220,
            height_cm=250,
            payload_limit_kg=1000,
            fuel_consumption_liters_per_100_km=10,
            fixed_operating_cost_vnd=0,
        ),
        FleetVehicle(
            id='V1',
            source_vehicle_id='V1',
            plate_number='29C-002',
            crew_branch_id='test',
            depot=hub,
            service_day_index=1,
            available_start_sec=86_400,
            available_end_sec=2 * 86_400,
            length_cm=500,
            width_cm=220,
            height_cm=250,
            payload_limit_kg=1000,
            fuel_consumption_liters_per_100_km=10,
            fixed_operating_cost_vnd=0,
        ),
        FleetVehicle(
            id='V0::d2',
            source_vehicle_id='V0',
            plate_number='29C-001',
            crew_branch_id='test',
            depot=origin,
            service_day_index=1,
            available_start_sec=86_400,
            available_end_sec=2 * 86_400,
            length_cm=500,
            width_cm=220,
            height_cm=250,
            payload_limit_kg=1000,
            fuel_consumption_liters_per_100_km=10,
            fixed_operating_cost_vnd=0,
        ),
    ]
    drivers = [
        DriverOption(
            id='D0',
            source_driver_id='D0',
            crew_branch_id='test',
            full_name='Tài xế Gom',
            service_day_index=0,
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=0,
            per_km_pay_vnd=0,
        ),
        DriverOption(
            id='D1',
            source_driver_id='D1',
            crew_branch_id='test',
            full_name='Tài xế Chặng Sau',
            service_day_index=1,
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=0,
            per_km_pay_vnd=0,
        ),
        DriverOption(
            id='D0::d2',
            source_driver_id='D0',
            crew_branch_id='test',
            full_name='Tài xế Gom',
            service_day_index=1,
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=0,
            per_km_pay_vnd=0,
        ),
    ]
    # Nodes: V0(0), V1(5), V0::d2(0), A_p(0), A_d(50), B_p(5), B_d(50), DEF_p(0), DEF_d(200)
    km = [0, 5, 0, 0, 50, 5, 50, 0, 200]
    request = FleetOptimizationRequest(
        job_id='demo-transfer-test',
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=22_000, monthly_working_minutes=10_000),
        distance_matrix_meters=[[abs(a - b) * 1000 for b in km] for a in km],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in km] for a in km],
    )
    engine = ALNSFleetOptimizer(request, should_split_orders=False)
    routes = [
        engine.audit_pool_route_stub(0, [_stop_for(orders[0], 'PICKUP'), _stop_for(orders[0], 'DELIVERY')]),
        engine.audit_pool_route_stub(1, [_stop_for(orders[1], 'PICKUP'), _stop_for(orders[1], 'DELIVERY')]),
    ]
    assert all(routes)
    DriverMatcher(request).assign_drivers_to_routes(routes)
    partial_plan = FleetOptimizationResponse(
        job_id=request.job_id,
        status='PARTIAL',
        routes=routes,
        total_cost_vnd=sum(r.cost.total_cost_vnd for r in routes),
    )
    apply_planning_objective(request, partial_plan)
    return request, partial_plan


def test_demo_transfer_refines_partial_plan_and_preserves_handoff_across_replan():
    request, partial_plan = _build_two_day_transfer_problem()
    refined, handoffs = refine_plan_with_transfers(request, partial_plan, budget_seconds=5.0)

    assert len(handoffs) == 1
    assert refined.total_cost_vnd < partial_plan.total_cost_vnd
    handoff = handoffs[0]
    assert handoff.order_id == 'A'
    assert handoff.package_count == 1
    assert handoff.warehouse_id == 'hub'
    assert handoff.inbound_driver_id == 'D0'
    assert handoff.outbound_driver_id == 'D1'
    assert handoff.received_sec <= handoff.ready_sec <= handoff.outbound_pickup_sec <= handoff.delivered_sec

    routes = tuple(project_route(route) for route in refined.routes)
    served_orders = [o for o in request.orders if o.id in {'A', 'B'}]
    verify_manifest(routes, served_orders, handoffs=handoffs)

    # Cost breakdown including transfer_fee_vnd must sum to exact total_cost_vnd
    demo_costs = [_route_cost_to_demo_cost(r.cost) for r in refined.routes]
    assert all(c is not None for c in demo_costs)
    totals = {field: sum(getattr(c, field) for c in demo_costs) for field in DemoCandidateCost.model_fields}
    assert totals['transfer_fee_vnd'] == handoff.fee_vnd > 0
    assert sum(totals.values()) == refined.total_cost_vnd

    # Schedule projection counts customer deliveries once while exposing both HANDOFF_OUT and HANDOFF_IN stops
    replay = Replay(request, {}, 'test', 'v1')
    schedule = to_schedule(routes, 0, replay=replay, handoffs=handoffs)
    assert len(schedule.handoffs) == 1
    delivered_counts = Counter()
    for shift in schedule.shifts:
        for delivery in shift.deliveries:
            delivered_counts[delivery.order_id] += delivery.package_count
    assert delivered_counts == Counter({'A': 1, 'B': 1})
    transfer_roles = [stop.transfer_role for shift in schedule.shifts for stop in shift.stops if stop.transfer_role]
    assert sorted(transfer_roles) == ['HANDOFF_IN', 'HANDOFF_OUT']

    # Rolling replan to Day 2 preserves the transfer trips and manifest intact
    snap_day1 = DemoSnapshot(
        replay_version='v1',
        owner_id='u1',
        day=1,
        additions=(),
        routes=routes,
        handoffs=handoffs,
        daily_dispatch=True,
    )
    snap_day2 = _replan_daily(
        replay,
        snap_day1,
        2,
        (),
        DemoSolverSettings(max_time_seconds=10, search_time_seconds=5),
    )
    assert snap_day2.day == 2
    assert snap_day2.dispatch_status is None
    assert snap_day2.handoffs == handoffs
    verify_manifest(snap_day2.routes, request.orders, handoffs=snap_day2.handoffs)


def test_rolling_100_supports_a_cost_saving_handoff_on_its_road_matrix():
    base = load_replay('rolling_100_10_8').request
    order_indexes = [
        next(i for i, order in enumerate(base.orders) if order.order_number == number)
        for number in ('RL100-003', 'RL100-012')
    ]
    vehicle_indexes = [
        next(i for i, vehicle in enumerate(base.vehicles)
             if vehicle.service_day_index == 0 and vehicle.depot.province_code == province)
        for province in ('HN', 'BN')
    ]
    nodes = vehicle_indexes + [
        len(base.vehicles) + 2 * index + offset for index in order_indexes for offset in (0, 1)
    ]
    request = FleetOptimizationRequest(
        job_id='demo-100-transfer',
        orders=[base.orders[i] for i in order_indexes],
        vehicles=[base.vehicles[i] for i in vehicle_indexes],
        drivers=[driver for driver in base.drivers if driver.service_day_index == 0
                 and driver.home_province_code in {'HN', 'BN'}],
        policy=base.policy,
        demo_stacking=base.demo_stacking,
        **base.matrix_payload_for_nodes(nodes),
    )
    optimizer = ALNSFleetOptimizer(request)
    routes = [
        optimizer.audit_pool_route_stub(i, [_stop_for(order, 'PICKUP'), _stop_for(order, 'DELIVERY')])
        for i, order in enumerate(request.orders)
    ]
    assert all(routes)
    DriverMatcher(request).assign_drivers_to_routes(routes)
    baseline = FleetOptimizationResponse(
        job_id=request.job_id, status='SUCCESS', routes=routes,
        total_cost_vnd=sum(route.cost.total_cost_vnd for route in routes),
    )

    refined, handoffs = refine_plan_with_transfers(request, baseline, budget_seconds=8)
    (handoff,) = handoffs
    assert handoff.order_id == request.orders[0].id
    assert handoff.warehouse_id == request.vehicles[1].depot.id
    assert request.vehicles[1].depot.warehouse_location_id == request.orders[1].pickup_location.warehouse_location_id
    assert set(handoff.package_ids) == {item.id for item in request.orders[0].items}
    assert refined.total_cost_vnd < baseline.total_cost_vnd
    verify_manifest(tuple(map(project_route, refined.routes)), request.orders, handoffs=handoffs)


def test_refine_plan_with_transfers_preserves_split_routes_and_syncs_total_cost():
    base_req, base_plan = _build_two_day_transfer_problem()
    origin = base_req.orders[0].pickup_location
    customer = base_req.orders[0].delivery_location

    split_order = OrderPair(
        id='MOI-05',
        order_number='MOI-05',
        pickup_location=origin,
        delivery_location=customer,
        service_time_sec=120,
        ordered_at_sec=0,
        items=[
            CargoItem(id='m-1', order_id='MOI-05', length_cm=100, width_cm=100, height_cm=100, weight_kg=400),
            CargoItem(id='m-2', order_id='MOI-05', length_cm=100, width_cm=100, height_cm=100, weight_kg=400),
        ],
    )
    v_split_1 = base_req.vehicles[0].model_copy(update={'id': 'VS1', 'source_vehicle_id': 'VS1'})
    v_split_2 = base_req.vehicles[0].model_copy(update={'id': 'VS2', 'source_vehicle_id': 'VS2'})
    d_split_1 = base_req.drivers[0].model_copy(update={'id': 'DS1', 'source_driver_id': 'DS1'})
    d_split_2 = base_req.drivers[0].model_copy(update={'id': 'DS2', 'source_driver_id': 'DS2'})

    vehicles = list(base_req.vehicles) + [v_split_1, v_split_2]
    drivers = list(base_req.drivers) + [d_split_1, d_split_2]
    orders = list(base_req.orders) + [split_order]
    # Nodes: V0(0), V1(5), V0::d2(0), VS1(0), VS2(0), A(0,50), B(5,50), DEF(0,200), MOI-05(0,50)
    km = [0, 5, 0, 0, 0, 0, 50, 5, 50, 0, 200, 0, 50]
    req = FleetOptimizationRequest(
        job_id='demo-transfer-with-split',
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=CostPolicy(
            fuel_price_per_liter_vnd=22_000,
            monthly_working_minutes=10_000,
            delivery_grace_days=0,
            late_delivery_penalty_mode='FIXED_PER_DAY',
            late_delivery_penalty_value=100_000,
        ),
        distance_matrix_meters=[[abs(a - b) * 1000 for b in km] for a in km],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in km] for a in km],
    )

    p1 = split_order.model_copy(update={'id': 'MOI-05::split:1', 'source_order_id': 'MOI-05', 'items': [split_order.items[0]]})
    p2 = split_order.model_copy(update={'id': 'MOI-05::split:2', 'source_order_id': 'MOI-05', 'items': [split_order.items[1]]})
    split_req = FleetOptimizationRequest(
        job_id=req.job_id,
        vehicles=[v_split_1, v_split_2],
        drivers=[d_split_1, d_split_2],
        orders=[p1, p2],
        policy=req.policy,
        distance_matrix_meters=[[abs(a - b) * 1000 for b in [0, 0, 0, 50, 0, 50]] for a in [0, 0, 0, 50, 0, 50]],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in [0, 0, 0, 50, 0, 50]] for a in [0, 0, 0, 50, 0, 50]],
    )
    split_engine = ALNSFleetOptimizer(split_req, should_split_orders=False)
    r_split_1 = split_engine.audit_pool_route_stub(0, [_stop_for(p1, 'PICKUP'), _stop_for(p1, 'DELIVERY')])
    r_split_2 = split_engine.audit_pool_route_stub(1, [_stop_for(p2, 'PICKUP'), _stop_for(p2, 'DELIVERY')])
    assert r_split_1 is not None and r_split_2 is not None
    DriverMatcher(split_req).assign_drivers_to_routes([r_split_1, r_split_2])
    r_split_1 = r_split_1.model_copy(update={'stops': [s.model_copy(update={'order_id': 'MOI-05', 'allocation_id': 'MOI-05::split:1'}) for s in r_split_1.stops]})
    r_split_2 = r_split_2.model_copy(update={'stops': [s.model_copy(update={'order_id': 'MOI-05', 'allocation_id': 'MOI-05::split:2'}) for s in r_split_2.stops]})

    all_routes = list(base_plan.routes) + [r_split_1, r_split_2]
    plan = FleetOptimizationResponse(
        job_id=req.job_id,
        status='PARTIAL',
        routes=all_routes,
        total_cost_vnd=sum(r.cost.total_cost_vnd for r in all_routes if r.cost is not None),
    )
    apply_planning_objective(req, plan)

    refined, handoffs = refine_plan_with_transfers(req, plan, budget_seconds=5.0)
    assert len(handoffs) == 1
    assert refined.planning_objective is not None
    assert refined.total_cost_vnd == refined.planning_objective.operating_cost_vnd
    assert refined.total_cost_vnd == sum(r.cost.total_cost_vnd for r in refined.routes if r.cost is not None)
    assert any(any(s.allocation_id == 'MOI-05::split:1' for s in r.stops) for r in refined.routes)
    assert any(any(s.allocation_id == 'MOI-05::split:2' for s in r.stops) for r in refined.routes)


def test_whole_order_can_transfer_while_split_packages_stay_on_their_routes():
    from app.request_preprocessor import build_split_order_parts, expand_request_for_split_orders

    base, _ = _build_two_day_transfer_problem()
    a, b = base.orders[:2]
    split = a.model_copy(update={
        'id': 'S', 'order_number': 'S', 'delivery_location': b.pickup_location,
        'items': [a.items[0].model_copy(update={'order_id': 'S', 'id': f's{i}'}) for i in (1, 2)],
    })
    req = base.model_copy(update={
        'orders': [a, b, split],
        **base.matrix_payload_for_nodes([0, 1, 2, 3, 4, 5, 6, 3, 5]),
    })
    first, second = build_split_order_parts(split, [(None, [item]) for item in split.items])
    expanded = expand_request_for_split_orders(req, [a, b, first, second], [0, 1, 2, 2])
    engine = ALNSFleetOptimizer(expanded, should_split_orders=False)
    routes = [
        engine.audit_pool_route_stub(i, [_stop_for(o, kind) for o in group for kind in ('PICKUP', 'DELIVERY')])
        for i, group in enumerate(((first, a), (b,), (second,)))
    ]
    assert all(routes)
    DriverMatcher(expanded).assign_drivers_to_routes(routes)
    plan = FleetOptimizationResponse(job_id=req.job_id, status='SUCCESS', routes=routes,
                                     total_cost_vnd=sum(r.cost.total_cost_vnd for r in routes))
    apply_planning_objective(req, plan)
    original = plan.model_dump()
    result, events = refine_plan_with_transfers(req, plan, budget_seconds=5)
    assert [h.order_id for h in events] == ['A']
    assert result.total_cost_vnd < plan.total_cost_vnd
    assert plan.model_dump() == original
    assert [(r.vehicle_id, r.service_day_index, s.allocation_id, s.items_unloaded)
            for r in result.routes for s in r.stops if s.order_id == 'S' and s.stop_type == 'DELIVERY'] == [
        ('V0', 0, first.id, ['s1']), ('V0', 1, second.id, ['s2']),
    ]
    verify_manifest(tuple(map(project_route, result.routes)), req.orders, events)

    # A duplicated physical package cannot be used to reconstruct two allocations.
    invalid = plan.model_copy(deep=True)
    invalid.routes[2].stops[0].items_loaded = ['s1']
    invalid.routes[2].stops[1].items_unloaded = ['s1']
    unchanged, invalid_events = refine_plan_with_transfers(req, invalid)
    assert unchanged is invalid and not invalid_events

    timed_out, expired_events = refine_plan_with_transfers(req, plan, budget_seconds=0)
    assert timed_out is plan and not expired_events


def test_moi_05_template_splits_across_multiple_vehicles():
    replay = load_replay()
    assert 'MOI-05' in replay.template_indexes
    sample = new_order(replay.request.orders[replay.template_indexes['MOI-05']], 2, 'MOI-05')
    max_vehicle_payload = max(v.payload_limit_kg for v in replay.request.vehicles)
    assert sample.total_weight_kg > max_vehicle_payload
    assert len(sample.items) == 4

    # Verify solver splits MOI-05 across >= 2 vehicles on Day 2 when added to a Day-1 snapshot
    import gzip
    import json
    from pydantic import TypeAdapter
    from app import schedule_demo
    from app.schedule_demo import ReplayRoute

    with gzip.open(schedule_demo.DEFAULT_REPLAY, 'rt', encoding='utf-8') as f:
        saved_routes = TypeAdapter(tuple[ReplayRoute, ...]).validate_python(json.load(f)['routes'])
    day1 = DemoSnapshot(
        replay_version=replay.version,
        owner_id='split-user',
        day=1,
        additions=(),
        routes=saved_routes,
        daily_dispatch=True,
    )
    day2 = replan(
        replay,
        day1,
        2,
        (DemoAddition(day=2, code='MOI-05'),),
        DemoSolverSettings(max_time_seconds=25, search_time_seconds=12, hybrid_seed_count=1, early_stop_patience=0),
    )
    plan = to_schedule(day2.routes, DAY, replay=replay, additions=day2.additions, handoffs=day2.handoffs)
    moi05_shifts = [
        shift for shift in plan.shifts
        if any(d.order_id == 'N2-MOI-05' for d in shift.deliveries)
    ]
    assert len(moi05_shifts) >= 2
    assert sum(d.package_count for s in moi05_shifts for d in s.deliveries if d.order_id == 'N2-MOI-05') == 4


def test_normalize_production_transfer_plan_and_batch_refinement():
    from time import perf_counter
    from app.models import (
        FleetOptimizationBatchResponse,
        FleetOptimizationCandidate,
        TransferReceivingProfilePayload,
    )
    from app.schedule_demo_transfers import refine_batch_candidates_with_transfers

    base_req, base_plan = _build_two_day_transfer_problem()
    origin = base_req.orders[0].pickup_location
    customer = base_req.orders[0].delivery_location

    # Upgrade hub with real PostgreSQL TransferReceivingProfilePayload and a distinct DB id
    hub_with_profile = base_req.orders[1].pickup_location.model_copy(
        update={
            'id': 'depot-v1-loc',
            'warehouse_location_id': 'wh-real-1',
            'transfer_receiving_profile': TransferReceivingProfilePayload(
                opens_at_sec=0,
                closes_at_sec=86_400,
                handling_seconds=600,
                fee_vnd_per_handoff=50_000,
            ),
        }
    )
    origin_2 = LocationPoint(id='origin-2', name='Kho Gốc 2', latitude=10.01, longitude=106.01)
    order_a2 = OrderPair(
        id='A2',
        order_number='DH-A2',
        pickup_location=origin_2,
        delivery_location=customer,
        service_time_sec=120,
        items=[CargoItem(id='item-A2', order_id='A2', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
    )
    order_b2 = OrderPair(
        id='B2',
        order_number='DH-B2',
        pickup_location=hub_with_profile,
        delivery_location=customer,
        service_time_sec=120,
        items=[CargoItem(id='item-B2', order_id='B2', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
    )
    v_feeder_2 = base_req.vehicles[0].model_copy(
        update={'id': 'V2', 'source_vehicle_id': 'V2', 'plate_number': '29C-003', 'depot': origin_2}
    )
    v_outbound_2 = base_req.vehicles[1].model_copy(
        update={'id': 'V3', 'source_vehicle_id': 'V3', 'plate_number': '29C-004', 'depot': hub_with_profile}
    )
    d_feeder_2 = base_req.drivers[0].model_copy(
        update={'id': 'D2', 'source_driver_id': 'D2', 'full_name': 'Tài xế Gom 2'}
    )
    d_outbound_2 = base_req.drivers[1].model_copy(
        update={'id': 'D3', 'source_driver_id': 'D3', 'full_name': 'Tài xế Xuất 2'}
    )
    orders = [
        base_req.orders[0],
        base_req.orders[1].model_copy(update={'pickup_location': hub_with_profile}),
        order_a2,
        order_b2,
    ]
    vehicles = [
        base_req.vehicles[0],
        base_req.vehicles[1].model_copy(update={'depot': hub_with_profile}),
        v_feeder_2,
        v_outbound_2,
    ]
    drivers = [base_req.drivers[0], base_req.drivers[1], d_feeder_2, d_outbound_2]
    # Nodes: V0(0), V1(5), V2(1), V3(5), A_p(0), A_d(50), B_p(5), B_d(50), A2_p(1), A2_d(50), B2_p(5), B2_d(50)
    km = [0, 5, 1, 5, 0, 50, 5, 50, 1, 50, 5, 50]
    req = FleetOptimizationRequest(
        job_id='prod-hub-transfer-batch',
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=base_req.policy,
        max_time_seconds=20,
        distance_matrix_meters=[[abs(a - b) * 1000 for b in km] for a in km],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in km] for a in km],
    )
    engine = ALNSFleetOptimizer(req, should_split_orders=False)
    r0 = engine.audit_pool_route_stub(0, [_stop_for(orders[0], 'PICKUP'), _stop_for(orders[0], 'DELIVERY')])
    r1 = engine.audit_pool_route_stub(1, [_stop_for(orders[1], 'PICKUP'), _stop_for(orders[1], 'DELIVERY')])
    r2 = engine.audit_pool_route_stub(2, [_stop_for(orders[2], 'PICKUP'), _stop_for(orders[2], 'DELIVERY')])
    r3 = engine.audit_pool_route_stub(3, [_stop_for(orders[3], 'PICKUP'), _stop_for(orders[3], 'DELIVERY')])
    assert r0 is not None and r1 is not None and r2 is not None and r3 is not None
    DriverMatcher(req).assign_drivers_to_routes([r0, r1, r2, r3])
    initial_plan = FleetOptimizationResponse(
        job_id=req.job_id,
        status='SUCCESS',
        routes=[r0, r1, r2, r3],
        total_cost_vnd=sum(r.cost.total_cost_vnd for r in (r0, r1, r2, r3)),
    )
    apply_planning_objective(req, initial_plan)
    assert initial_plan.planning_objective is not None

    batch = FleetOptimizationBatchResponse(
        job_id=req.job_id,
        solver_run_count=1,
        fully_served_candidate_count=1,
        candidates=[
            FleetOptimizationCandidate(
                rank=1,
                search_strategy='Hybrid ALNS #1',
                solver_objective=int(initial_plan.planning_objective.selection_score_vnd),
                is_best_found=True,
                result=initial_plan,
            )
        ],
    )

    refined_batch = refine_batch_candidates_with_transfers(
        req,
        batch,
        started_at=perf_counter(),
    )
    best = refined_batch.candidates[0].result
    assert len(best.transfer_handoffs) == 2
    assert {h.order_id for h in best.transfer_handoffs} == {'A', 'A2'}
    assert all(h.warehouse_id == 'wh-real-1' for h in best.transfer_handoffs)
    assert all(h.fee_vnd == 50_000 for h in best.transfer_handoffs)
    assert all(h.inbound_allocation_id.endswith('::transfer:in') for h in best.transfer_handoffs)
    assert all(h.outbound_allocation_id.endswith('::transfer:out') for h in best.transfer_handoffs)
    assert 'Trung chuyển Hub' in refined_batch.candidates[0].search_strategy

    # Verify zero ::transfer: suffixes remain in any item or 3D placement list, and stop.location_id is unique per route
    for route in best.routes:
        stop_ids = [s.location_id for s in route.stops]
        assert len(stop_ids) == len(set(stop_ids))
        for idx, stop in enumerate(route.stops):
            assert all('::transfer:' not in item_id for item_id in stop.items_loaded)
            assert all('::transfer:' not in item_id for item_id in stop.items_unloaded)
            if stop.allocation_id and '::transfer:' in stop.allocation_id:
                if (stop.allocation_id.endswith('::transfer:in') and stop.stop_type == 'DELIVERY') or (
                    stop.allocation_id.endswith('::transfer:out') and stop.stop_type == 'PICKUP'
                ):
                    assert stop.hub_location_id == 'wh-real-1'
            if idx < len(route.spatial_validation.step_states):
                step_state = route.spatial_validation.step_states[idx]
                assert step_state.stop_id == stop.location_id
                assert all('::transfer:' not in p.item_id for p in step_state.placed_items)
                assert all(
                    not p.support_item_id or '::transfer:' not in p.support_item_id
                    for p in step_state.placed_items
                )


def test_refine_plan_with_transfers_supports_day_expanded_vehicle_route_ids():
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
        ScheduledStop,
        WarehouseOperatingWindow,
    )
    from app.planning_objective import apply_planning_objective
    from app.schedule_demo_transfers import refine_plan_with_transfers

    origin = LocationPoint(id='origin-exp', name='Origin', latitude=10, longitude=106)
    hub = LocationPoint(
        id='wh-exp-1',
        name='Kho Trung Chuyen Hub',
        latitude=10,
        longitude=107,
        operating_windows=[WarehouseOperatingWindow(start_sec=0, end_sec=86400)],
    )
    customer = LocationPoint(id='dest-exp', name='Customer', latitude=10, longitude=108)
    orders = [
        OrderPair(
            id='ord-a',
            order_number='ORD-A',
            pickup_location=origin,
            delivery_location=customer,
            delivery_window_end_sec=2 * 86400,
            service_time_sec=60,
            items=[CargoItem(id='item-a', order_id='ord-a', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
        OrderPair(
            id='ord-b',
            order_number='ORD-B',
            pickup_location=hub,
            delivery_location=customer,
            delivery_window_end_sec=2 * 86400,
            service_time_sec=60,
            items=[CargoItem(id='item-b', order_id='ord-b', length_cm=100, width_cm=100, height_cm=100, weight_kg=100)],
        ),
    ]
    vehicles = [
        FleetVehicle(
            id='veh-0::day:0',
            source_vehicle_id='veh-0',
            plate_number='29C-000.01',
            depot=origin,
            service_day_index=0,
            available_start_sec=0,
            available_end_sec=86400,
            length_cm=500,
            width_cm=220,
            height_cm=250,
            payload_limit_kg=2000,
            fuel_consumption_liters_per_100_km=10,
            fixed_operating_cost_vnd=0,
        ),
        FleetVehicle(
            id='veh-1::day:0',
            source_vehicle_id='veh-1',
            plate_number='29C-000.02',
            depot=hub,
            service_day_index=0,
            available_start_sec=0,
            available_end_sec=86400,
            length_cm=500,
            width_cm=220,
            height_cm=250,
            payload_limit_kg=2000,
            fuel_consumption_liters_per_100_km=10,
            fixed_operating_cost_vnd=0,
        ),
    ]
    drivers = [
        DriverOption(
            id=f'drv-{idx}',
            full_name=f'Tai xe {idx}',
            service_day_index=0,
            fixed_salary_monthly_vnd=0,
            trip_base_pay_vnd=0,
            per_km_pay_vnd=0,
        )
        for idx in range(2)
    ]
    km = [0, 10, 0, 60, 10, 60]
    request = FleetOptimizationRequest(
        job_id='exp-day-id-transfer',
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=22000, monthly_working_minutes=10000),
        distance_matrix_meters=[[abs(a - b) * 1000 for b in km] for a in km],
        duration_matrix_seconds=[[abs(a - b) * 60 for b in km] for a in km],
    )
    engine = ALNSFleetOptimizer(request, should_split_orders=False)
    routes = [
        engine.audit_pool_route_stub(
            idx,
            [
                ScheduledStop(
                    sequence=1,
                    location_id=o.pickup_location.id,
                    location_name=o.pickup_location.name,
                    latitude=o.pickup_location.latitude,
                    longitude=o.pickup_location.longitude,
                    stop_type='PICKUP',
                    order_id=o.id,
                    allocation_id=o.id,
                    arrival_time_sec=0,
                    departure_time_sec=0,
                    items_loaded=[item.id for item in o.items],
                ),
                ScheduledStop(
                    sequence=2,
                    location_id=o.delivery_location.id,
                    location_name=o.delivery_location.name,
                    latitude=o.delivery_location.latitude,
                    longitude=o.delivery_location.longitude,
                    stop_type='DELIVERY',
                    order_id=o.id,
                    allocation_id=o.id,
                    arrival_time_sec=0,
                    departure_time_sec=0,
                    items_unloaded=[item.id for item in o.items],
                ),
            ],
        )
        for idx, o in enumerate(orders)
    ]
    DriverMatcher(request).assign_drivers_to_routes(routes)
    base = FleetOptimizationResponse(
        job_id=request.job_id,
        status='SUCCESS',
        routes=routes,
        total_cost_vnd=sum(r.cost.total_cost_vnd for r in routes),
    )
    apply_planning_objective(request, base)

    refined, handoffs = refine_plan_with_transfers(request, base, budget_seconds=5.0)

    assert len(handoffs) == 1
    assert handoffs[0].order_id == 'ord-a'
    assert handoffs[0].warehouse_id == 'wh-exp-1'
    assert refined.routes[0].route_id == 'veh-0::day:0'
    assert refined.routes[0].vehicle_id == 'veh-0'
    assert refined.routes[1].route_id == 'veh-1::day:0'
    assert refined.routes[1].vehicle_id == 'veh-1'

