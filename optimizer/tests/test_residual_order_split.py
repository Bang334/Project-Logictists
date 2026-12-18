"""Tests for Mechanism B two-phase dynamic residual order splitting and last-part lateness."""

from collections import Counter
from pathlib import Path
import time

from app.models import (
    CargoItem,
    CostPolicy,
    DemoStackingPolicy,
    DriverOption,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    ScheduledStop,
    SpatialValidationResult,
    TransferHandoffRecord,
)
from app.multi_start import (
    MultiStartFleetOptimizer,
    _joint_split_seed,
    _is_plan_complete_for_request,
    _rolling_plan,
)
from app.planning_objective import apply_planning_objective
from app.residual_order_split import (
    assign_residual_orders_dynamically,
    build_expanded_request_for_plan,
)
from app.route_costing import allocate_order_late_penalties, calculate_late_delivery_penalty


def _loc(loc_id: str, lat: float, lon: float) -> LocationPoint:
    return LocationPoint(id=loc_id, name=loc_id, latitude=lat, longitude=lon)


def _distance_duration_matrices(
    coords: list[tuple[float, float]],
    *,
    speed_mps: float = 15.0,
) -> tuple[list[list[float]], list[list[float]]]:
    n = len(coords)
    dist: list[list[float]] = []
    dur: list[list[float]] = []
    for i in range(n):
        row_d: list[float] = []
        row_t: list[float] = []
        for j in range(n):
            if i == j:
                d_m = 0.0
            else:
                # 1 deg ~ 111 km; exact Manhattan metric matches corridor geometry deterministically.
                d_m = (abs(coords[i][0] - coords[j][0]) + abs(coords[i][1] - coords[j][1])) * 111_000.0
                d_m = max(500.0, d_m)
            row_d.append(round(d_m, 1))
            row_t.append(round(d_m / speed_mps, 1))
        dist.append(row_d)
        dur.append(row_t)
    return dist, dur


def _make_vehicle(
    vid: str,
    *,
    payload_kg: float,
    length_cm: float = 900.0,
    width_cm: float = 240.0,
    height_cm: float = 240.0,
    depot: LocationPoint,
    fixed_cost: int = 200_000,
    start_sec: int = 0,
    end_sec: int = 50_000,
) -> FleetVehicle:
    return FleetVehicle(
        id=vid,
        source_vehicle_id=vid,
        service_day_index=0,
        plate_number=f"PLT-{vid}",
        length_cm=length_cm,
        width_cm=width_cm,
        height_cm=height_cm,
        payload_limit_kg=payload_kg,
        depot=depot,
        available_start_sec=start_sec,
        available_end_sec=end_sec,
        fuel_consumption_liters_per_100_km=18.0,
        fixed_operating_cost_vnd=fixed_cost,
    )


def _make_driver(did: str, *, end_sec: int = 50_000) -> DriverOption:
    return DriverOption(
        id=did,
        source_driver_id=did,
        service_day_index=0,
        full_name=f"Tai xe {did}",
        fixed_salary_monthly_vnd=0,
        trip_base_pay_vnd=100_000,
        per_km_pay_vnd=1_000,
        available_end_sec=end_sec,
    )


def _make_items(
    order_id: str,
    count: int,
    *,
    weight_kg: float = 1_000.0,
    length_cm: float = 100.0,
    width_cm: float = 100.0,
    height_cm: float = 80.0,
    cargo_kind: str = "STANDARD",
    allow_upper_tier: bool = True,
    no_top_load_requested: bool = False,
) -> list[CargoItem]:
    return [
        CargoItem(
            id=f"{order_id}-pkg-{idx + 1}",
            order_id=order_id,
            length_cm=length_cm,
            width_cm=width_cm,
            height_cm=height_cm,
            weight_kg=weight_kg,
            cargo_kind=cargo_kind,
            allow_upper_tier=allow_upper_tier,
            no_top_load_requested=no_top_load_requested,
        )
        for idx in range(count)
    ]


def test_dynamic_split_keeps_large_trucks_in_contention_and_reuses_them_for_five_orders():
    """Eight cheap vans cannot carry any of these orders with just two drivers."""
    depot = _loc("depot", 10.75, 106.65)
    pickup = _loc("pickup", 10.76, 106.66)
    delivery = _loc("delivery", 10.78, 106.68)
    vehicles = [
        _make_vehicle(f"van-{i}", payload_kg=1_500 + i * 100, depot=depot, fixed_cost=50_000)
        for i in range(8)
    ] + [
        _make_vehicle("heavy", payload_kg=12_000, depot=depot),
        _make_vehicle("medium", payload_kg=8_000, depot=depot),
    ]
    orders = [
        OrderPair(
            id=f"order-{n}", order_number=f"O-{n}",
            pickup_location=pickup, delivery_location=delivery,
            items=_make_items(f"order-{n}", n),
            pickup_window_start_sec=0, pickup_window_end_sec=40_000,
            delivery_window_start_sec=0, delivery_window_end_sec=45_000, service_time_sec=60,
        )
        for n in range(13, 18)
    ]
    dist, dur = _distance_duration_matrices(
        [(depot.latitude, depot.longitude)] * len(vehicles)
        + [(pickup.latitude, pickup.longitude), (delivery.latitude, delivery.longitude)] * len(orders)
    )
    req = FleetOptimizationRequest(
        job_id="five-overloads", vehicles=vehicles, drivers=[_make_driver("d1"), _make_driver("d2")],
        orders=orders, distance_matrix_meters=dist, duration_matrix_seconds=dur,
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
    )
    base = FleetOptimizationResponse(job_id=req.job_id, status="PARTIAL", routes=[])
    held = {o.id for o in orders}
    expired, _, skipped = assign_residual_orders_dynamically(
        req, base, holdout_order_ids=held, deadline=time.perf_counter() - 1,
    )
    assert expired.status == "TIMEOUT"
    assert not expired.routes
    assert set(skipped.rolled_back_order_ids) == held
    assert {o.order_id for o in expired.unassigned_orders} == held
    plan, _, summary = assign_residual_orders_dynamically(
        req, base, holdout_order_ids=held, deadline=time.perf_counter() + 12,
    )
    assert set(summary.split_order_ids) == {o.id for o in orders}
    assert not summary.rolled_back_order_ids
    assert _is_plan_complete_for_request(req, plan)
    assert {r.vehicle_id for r in plan.routes} == {"heavy", "medium"}
    assert len(plan.routes) == 2
    assert all(r.spatial_validation.is_valid for r in plan.routes)
    assert sum(r.cost.split_fee_vnd for r in plan.routes) == 5 * req.policy.split_fee_per_extra_part_vnd
    expected = Counter(i.id for o in orders for i in o.items)
    assert Counter(i for r in plan.routes for s in r.stops for i in s.items_loaded) == expected
    assert Counter(i for r in plan.routes for s in r.stops for i in s.items_unloaded) == expected


def test_mechanism_b_dynamic_residual_split_11t_plus_9t_beats_presplit():
    """15t truck carrying 4t dynamically takes 11t of a 20t order, leaving 9t for the 10t truck."""
    depot_a = _loc("depot-a", 10.75, 106.65)
    depot_b = _loc("depot-b", 10.80, 106.70)
    # Normal 4t order right next to Depot A -> Customer A
    n1_p = _loc("n1-p", 10.752, 106.652)
    n1_d = _loc("n1-d", 10.78, 106.68)
    # Oversized 20t order (20 x 1t) along the corridor; v15 carries 4t (11t free) + v10 (9t)
    big_p = _loc("big-p", 10.76, 106.66)
    big_d = _loc("big-d", 10.82, 106.72)

    vehicles = [
        _make_vehicle("v15", payload_kg=15_000, depot=depot_a, fixed_cost=200_000),
        _make_vehicle("v10", payload_kg=10_000, depot=depot_b, fixed_cost=450_000),
    ]
    drivers = [_make_driver("d1"), _make_driver("d2")]
    orders = [
        OrderPair(
            id="norm-4t",
            order_number="ORD-N1",
            pickup_location=n1_p,
            delivery_location=n1_d,
            items=_make_items("norm-4t", 4, weight_kg=1_000.0),
            pickup_window_start_sec=0,
            pickup_window_end_sec=40_000,
            delivery_window_start_sec=0,
            delivery_window_end_sec=45_000,
            service_time_sec=60,
        ),
        OrderPair(
            id="big-20t",
            order_number="ORD-BIG20",
            pickup_location=big_p,
            delivery_location=big_d,
            items=_make_items("big-20t", 20, weight_kg=1_000.0),
            pickup_window_start_sec=0,
            pickup_window_end_sec=40_000,
            delivery_window_start_sec=0,
            delivery_window_end_sec=45_000,
            service_time_sec=60,
        ),
    ]
    coords = [
        (depot_a.latitude, depot_a.longitude),
        (depot_b.latitude, depot_b.longitude),
        (n1_p.latitude, n1_p.longitude),
        (n1_d.latitude, n1_d.longitude),
        (big_p.latitude, big_p.longitude),
        (big_d.latitude, big_d.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)
    req = FleetOptimizationRequest(
        job_id="mech-b-11-9",
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        max_time_seconds=20,
        stop_mode="FIXED_CEILING",
        search_time_seconds=8,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )

    batch = MultiStartFleetOptimizer(req).solve(max_candidates=2)
    assert batch.candidates, f"Expected valid solution, got {batch.no_plan_status} / {batch.diagnostics}"
    best = batch.candidates[0].result
    assert best.status == "SUCCESS"
    assert _is_plan_complete_for_request(req, best)
    assert len(best.routes) == 2

    route_v15 = next(r for r in best.routes if r.vehicle_id == "v15")
    route_v10 = next(r for r in best.routes if r.vehicle_id == "v10")

    v15_big_pkgs = [
        pid
        for s in route_v15.stops
        if s.stop_type == "DELIVERY" and (s.order_id == "big-20t")
        for pid in s.items_unloaded
    ]
    v10_big_pkgs = [
        pid
        for s in route_v10.stops
        if s.stop_type == "DELIVERY" and (s.order_id == "big-20t")
        for pid in s.items_unloaded
    ]
    # Because v15 carries norm-4t simultaneously, v15 packs 11t (=11 pkgs) dynamically and v10 takes 9t (=9 pkgs)
    assert len(v15_big_pkgs) == 11
    assert len(v10_big_pkgs) == 9
    assert all(r.spatial_validation and r.spatial_validation.is_valid for r in best.routes)


def test_mechanism_b_respects_3d_stacking_and_shrinks_by_binary_search():
    """Weight allows all 6 non-stackable pallets on Truck 1 residual deck, but 3D floor only fits 4."""
    depot = _loc("d0", 10.75, 106.65)
    p1 = _loc("p1", 10.76, 106.66)
    d1 = _loc("d1", 10.80, 106.70)
    p2 = _loc("p2", 10.765, 106.665)
    d2 = _loc("d2", 10.81, 106.71)

    # Truck body: 500 x 220 cm -> floor fits ~5-6 110x100cm non-stackable pallets total.
    # Order N1 occupies 2 floor pallets (110x100 each, 500kg each = 1000kg total).
    # Remaining weight headroom on v1 = 15,000 - 1,000 = 14,000 kg (easily enough weight for all 6 pallets of 1000kg!).
    # Remaining 3D floor with N1 onboard: at most 2 pallets cleanly on remaining deck without stacking!
    vehicles = [
        _make_vehicle("v1", payload_kg=15_000, length_cm=460, width_cm=220, height_cm=200, depot=depot),
        _make_vehicle("v2", payload_kg=15_000, length_cm=500, width_cm=240, height_cm=200, depot=depot),
    ]
    # Make second truck incompatible for whole O_BIG? Wait: we want v2 compatible only as helper OR v1 carries N1 whole
    # Build an oversized weight-wise order (total 16t so it cannot fit a single 15t truck whole, OR test directly!)
    # Let O_BIG have 6 heavy fragile pallets on floor where 4 fit on v1, 2 go to v2 — make 8 x 2000kg = 16t (> 15t)!
    #Wait: 110x100 x 6 pallets on 460x220cm -> max 4 floor columns (4x110=440 <= 460, 2x100=200 <= 220 -> 8 slots total on floor!).
    # With 4 N1 fragile pallets already using 4 slots on 460x220 floor, only 4 floor slots remain on v1!
    # 8 x 2000kg fragile pallets (16t total) exceeds 15t single-truck weight AND fills > 4 floor slots!
    n1_items = _make_items(
        "n1", 4, weight_kg=500.0, length_cm=110.0, width_cm=100.0, height_cm=120.0,
        cargo_kind="FRAGILE", allow_upper_tier=False, no_top_load_requested=True,
    )
    big_items = _make_items(
        "big", 8, weight_kg=2_000.0, length_cm=110.0, width_cm=100.0, height_cm=120.0,
        cargo_kind="FRAGILE", allow_upper_tier=False, no_top_load_requested=True,
    )
    orders = [
        OrderPair(
            id="n1", order_number="N1", pickup_location=p1, delivery_location=d1, items=n1_items,
            pickup_window_start_sec=0, pickup_window_end_sec=40_000,
            delivery_window_start_sec=0, delivery_window_end_sec=45_000, service_time_sec=60,
        ),
        OrderPair(
            id="big", order_number="BIG", pickup_location=p2, delivery_location=d2, items=big_items,
            pickup_window_start_sec=0, pickup_window_end_sec=40_000,
            delivery_window_start_sec=0, delivery_window_end_sec=45_000, service_time_sec=60,
        ),
    ]
    coords = [
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p1.latitude, p1.longitude),
        (d1.latitude, d1.longitude),
        (p2.latitude, p2.longitude),
        (d2.latitude, d2.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)
    req = FleetOptimizationRequest(
        job_id="mech-b-3d-shrink",
        vehicles=vehicles,
        drivers=[_make_driver("d1"), _make_driver("d2")],
        orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        demo_stacking=DemoStackingPolicy(max_tiers=3, lift_clearance_cm=5.0, owner_mode="ANY_CUSTOMER"),
        max_time_seconds=20,
        stop_mode="FIXED_CEILING",
        search_time_seconds=8,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )

    # First solve N1 alone cleanly to get a verified 1-route Phase 1 plan carrying N1 on v1.
    phase1 = MultiStartFleetOptimizer(
        req.model_copy(
            update={
                "orders": [orders[0]],
                "distance_matrix_meters": [row[:4] for row in dist[:4]],
                "duration_matrix_seconds": [row[:4] for row in dur[:4]],
            }
        )
    ).solve(max_candidates=1).candidates[0].result

    dyn_plan, _, summary = assign_residual_orders_dynamically(
        req, phase1, holdout_order_ids={"big"}, rolling=False
    )
    assert summary.split_order_ids == ("big",)
    assert dyn_plan.status == "SUCCESS"
    assert _is_plan_complete_for_request(req, dyn_plan)
    r_v1 = next(r for r in dyn_plan.routes if r.vehicle_id == "v1")
    r_v2 = next(r for r in dyn_plan.routes if r.vehicle_id == "v2")
    big_on_v1 = [pid for s in r_v1.stops if s.stop_type == "DELIVERY" and s.order_id == "big" for pid in s.items_unloaded]
    big_on_v2 = [pid for s in r_v2.stops if s.stop_type == "DELIVERY" and s.order_id == "big" for pid in s.items_unloaded]
    # By weight v1 had 13t free (=6 fragile pallets), but 3D floor/LIFO shrinks cleanly to <= 4 and moves rest to v2!
    assert 1 <= len(big_on_v1) <= 4
    assert len(big_on_v1) + len(big_on_v2) == 8
    assert all(r.spatial_validation and r.spatial_validation.is_valid for r in dyn_plan.routes)
    # Fragile pallets must never stack z > 0 on top of another fragile pallet
    for r in dyn_plan.routes:
        for step in r.spatial_validation.step_states:
            assert all(placed.z == 0.0 for placed in step.placed_items)


def test_mechanism_b_stacks_upper_tier_in_3d_on_residual_deck():
    """With default 3D stacking enabled, upper tier (z > 0) accepts additional packages beyond 2D floor."""
    depot = _loc("d0", 10.75, 106.65)
    p1 = _loc("p1", 10.76, 106.66)
    d1 = _loc("d1", 10.80, 106.70)
    p2 = _loc("p2", 10.765, 106.665)
    d2 = _loc("d2", 10.81, 106.71)

    # 200 x 100 x 140 cm body on v1 -> n1 is 1 skid (190x90cm, 2,000kg) filling the entire deck floor.
    # Remaining weight headroom on v1 = 500kg (allows 2 cartons of 200kg), remaining floor slots at z=0 = 0!
    # big has 14 cartons x 200kg (= 2,800kg > both trucks' 2,500kg limit), in a tight [0, 3600s] window.
    # v2 takes up to 12 cartons (2,400kg <= 2,500kg) while v1 takes >= 2 cartons stacked at z = 30cm onto n1-1!
    vehicles = [
        _make_vehicle("v1", payload_kg=2_500, length_cm=200, width_cm=100, height_cm=140, depot=depot, end_sec=3_600),
        _make_vehicle("v2", payload_kg=2_500, length_cm=400, width_cm=200, height_cm=140, depot=depot, end_sec=3_600),
    ]
    n_items = [
        CargoItem(
            id="n1-1", order_id="n1", length_cm=190.0, width_cm=90.0, height_cm=30.0,
            weight_kg=2_000.0, cargo_kind="STANDARD", allow_upper_tier=False,
            max_top_load_g=600_000, can_rotate=False, allowed_orientations=["LWH"],
        )
    ]
    b_items = [
        CargoItem(
            id=f"big-pkg-{i+1}", order_id="big", length_cm=45.0, width_cm=80.0, height_cm=20.0,
            weight_kg=200.0, cargo_kind="STANDARD", allow_upper_tier=True,
        )
        for i in range(14)
    ]
    orders = [
        OrderPair(
            id="n1", order_number="N1", pickup_location=p1, delivery_location=d1, items=n_items,
            pickup_window_start_sec=0, pickup_window_end_sec=2_000,
            delivery_window_start_sec=0, delivery_window_end_sec=3_200, service_time_sec=60,
        ),
        OrderPair(
            id="big", order_number="BIG", pickup_location=p2, delivery_location=d2, items=b_items,
            pickup_window_start_sec=0, pickup_window_end_sec=2_000,
            delivery_window_start_sec=0, delivery_window_end_sec=3_200, service_time_sec=60,
        ),
    ]
    coords = [
        (depot.latitude, depot.longitude), (depot.latitude, depot.longitude),
        (p1.latitude, p1.longitude), (d1.latitude, d1.longitude),
        (p2.latitude, p2.longitude), (d2.latitude, d2.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)
    req = FleetOptimizationRequest(
        job_id="mech-b-stacking",
        vehicles=vehicles,
        drivers=[_make_driver("d1", end_sec=3_600), _make_driver("d2", end_sec=3_600)],
        orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        demo_stacking=DemoStackingPolicy(max_tiers=3, lift_clearance_cm=5.0, owner_mode="ANY_CUSTOMER"),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    p1_plan = MultiStartFleetOptimizer(
        req.model_copy(
            update={
                "vehicles": [vehicles[0]],
                "orders": [orders[0]],
                "distance_matrix_meters": [[dist[0][0], dist[0][2], dist[0][3]], [dist[2][0], dist[2][2], dist[2][3]], [dist[3][0], dist[3][2], dist[3][3]]],
                "duration_matrix_seconds": [[dur[0][0], dur[0][2], dur[0][3]], [dur[2][0], dur[2][2], dur[2][3]], [dur[3][0], dur[3][2], dur[3][3]]],
            }
        ),
        _include_benchmarks=False,
    ).solve(max_candidates=1).candidates[0].result

    joint = _joint_split_seed(req, p1_plan, {"big"}, 2, time.perf_counter() + 8, None)
    assert joint is not None
    expanded, warm = joint
    assert _is_plan_complete_for_request(req, warm)
    assert len([o for o in expanded.orders if o.split_group_id == "big"]) >= 2
    assert all(s.order_id != "big" for r in p1_plan.routes for s in r.stops)
    old_parts = warm.model_dump()
    restart = _joint_split_seed(req, warm, {"big"}, 3, time.perf_counter() + 8, None)
    assert restart is not None and _is_plan_complete_for_request(req, restart[1])
    assert warm.model_dump() == old_parts
    expired = _joint_split_seed(req, warm, {"big"}, 3, time.perf_counter() - 1, None)
    assert expired is not None and expired[1] is warm
    dyn_plan, _, summary = assign_residual_orders_dynamically(req, p1_plan, holdout_order_ids={"big"})
    assert summary.split_order_ids == ("big",)
    assert dyn_plan.status == "SUCCESS"
    r_v1 = next(r for r in dyn_plan.routes if r.vehicle_id == "v1")
    assert any(
        placed.z > 0 and placed.support_item_id is not None
        for step in r_v1.spatial_validation.step_states
        for placed in step.placed_items
    )


def test_late_penalty_based_on_last_delivered_part():
    """Late penalty is charged ONCE per source_order_id using the last delivered part's arrival time."""
    depot = _loc("d0", 10.75, 106.65)
    p = _loc("p", 10.76, 106.66)
    d = _loc("d", 10.82, 106.72)
    coords = [(depot.latitude, depot.longitude), (depot.latitude, depot.longitude), (p.latitude, p.longitude), (d.latitude, d.longitude)]
    dist, dur = _distance_duration_matrices(coords)

    # Order deadline = 3600s; penalty = 1,000,000 VND/day; operational weight enabled; grace_days = 0.
    order = OrderPair(
        id="ord-late",
        order_number="ORD-LATE",
        pickup_location=p,
        delivery_location=d,
        items=_make_items("ord-late", 4, weight_kg=1_000.0),
        pickup_window_start_sec=0,
        pickup_window_end_sec=40_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=3_600,
        service_time_sec=60,
    )
    req = FleetOptimizationRequest(
        job_id="late-last-part",
        vehicles=[
            _make_vehicle("v-fast", payload_kg=10_000, depot=depot, start_sec=0, end_sec=60_000),
            # v-late starts at 20,000s so Part 2 arrives way past deadline = 3,600s!
            _make_vehicle("v-late", payload_kg=10_000, depot=depot, start_sec=20_000, end_sec=60_000),
        ],
        drivers=[_make_driver("d1", end_sec=60_000), _make_driver("d2", end_sec=60_000)],
        orders=[order],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_000,
            monthly_working_minutes=10_560,
            delivery_grace_days=0,
            late_delivery_penalty_mode="FIXED_PER_DAY",
            late_delivery_penalty_value=1_000_000,
        ),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )

    from app.models import RouteCostBreakdown, ScheduledStop, SpatialValidationResult, OptimizedRoute

    r1 = OptimizedRoute(
        route_id="v-fast",
        vehicle_id="v-fast",
        plate_number="FAST",
        driver_id="d1",
        vehicle_length_cm=900,
        vehicle_width_cm=240,
        vehicle_height_cm=240,
        service_day_index=0,
        start_time_sec=0,
        end_time_sec=3_000,
        total_distance_km=10.0,
        total_duration_minutes=50.0,
        stops=[
            ScheduledStop(sequence=1, stop_type="PICKUP", location_id="p::split:1", location_name="p", order_id="ord-late", allocation_id="ord-late::split:1", latitude=p.latitude, longitude=p.longitude, arrival_time_sec=500, departure_time_sec=560, service_time_sec=60, items_loaded=[it.id for it in order.items[:2]], items_unloaded=[]),
            ScheduledStop(sequence=2, stop_type="DELIVERY", location_id="d::split:1", location_name="d", order_id="ord-late", allocation_id="ord-late::split:1", latitude=d.latitude, longitude=d.longitude, arrival_time_sec=2_400, departure_time_sec=2_460, service_time_sec=60, items_loaded=[], items_unloaded=[it.id for it in order.items[:2]]),
        ],
        spatial_validation=SpatialValidationResult(is_valid=True, step_states=[]),
        cost=RouteCostBreakdown(
            base_fuel_cost_vnd=100_000,
            load_fuel_surcharge_vnd=0,
            fuel_cost_vnd=100_000,
            cargo_holding_cost_vnd=0,
            cargo_distance_ton_km=20.0,
            cargo_time_ton_hours=0.5,
            vehicle_fixed_cost_vnd=300_000,
            driver_fixed_salary_allocation_vnd=0,
            driver_trip_pay_vnd=100_000,
            total_cost_vnd=500_000,
        ),
    )
    r2 = OptimizedRoute(
        route_id="v-late",
        vehicle_id="v-late",
        plate_number="LATE",
        driver_id="d2",
        vehicle_length_cm=900,
        vehicle_width_cm=240,
        vehicle_height_cm=240,
        service_day_index=0,
        start_time_sec=20_000,
        end_time_sec=26_000,
        total_distance_km=10.0,
        total_duration_minutes=100.0,
        stops=[
            ScheduledStop(sequence=1, stop_type="PICKUP", location_id="p::split:2", location_name="p", order_id="ord-late", allocation_id="ord-late::split:2", latitude=p.latitude, longitude=p.longitude, arrival_time_sec=21_000, departure_time_sec=21_060, service_time_sec=60, items_loaded=[it.id for it in order.items[2:]], items_unloaded=[]),
            # Last delivered part arrives at 25,200s (21,600s = 0.25 day past deadline 3,600s)
            ScheduledStop(sequence=2, stop_type="DELIVERY", location_id="d::split:2", location_name="d", order_id="ord-late", allocation_id="ord-late::split:2", latitude=d.latitude, longitude=d.longitude, arrival_time_sec=25_200, departure_time_sec=25_260, service_time_sec=60, items_loaded=[], items_unloaded=[it.id for it in order.items[2:]]),
        ],
        spatial_validation=SpatialValidationResult(is_valid=True, step_states=[]),
        cost=RouteCostBreakdown(
            base_fuel_cost_vnd=100_000,
            load_fuel_surcharge_vnd=0,
            fuel_cost_vnd=100_000,
            cargo_holding_cost_vnd=0,
            cargo_distance_ton_km=20.0,
            cargo_time_ton_hours=0.5,
            vehicle_fixed_cost_vnd=300_000,
            driver_fixed_salary_allocation_vnd=0,
            driver_trip_pay_vnd=100_000,
            total_cost_vnd=500_000,
        ),
    )
    plan = FleetOptimizationResponse(
        job_id="late-last-part",
        status="SUCCESS",
        routes=[r1, r2],
        total_cost_vnd=1_000_000,
    )
    bind_request_grace_context_val = calculate_late_delivery_penalty(order, 25_200, req.policy)
    assert bind_request_grace_context_val > 0
    expected_fee = bind_request_grace_context_val

    # Must match both against unsplit req (fallback via stop.order_id) AND expanded split req!
    expanded_req = build_expanded_request_for_plan(req, plan)
    allocate_order_late_penalties(req, plan)
    assert plan.routes[0].cost.late_delivery_penalty_vnd == 0
    assert plan.routes[1].cost.late_delivery_penalty_vnd == expected_fee
    assert plan.total_cost_vnd == 1_000_000 + expected_fee

    plan_copy = plan.model_copy(deep=True)
    obj = apply_planning_objective(expanded_req, plan_copy)
    assert plan_copy.routes[0].cost.late_delivery_penalty_vnd == 0
    assert plan_copy.routes[1].cost.late_delivery_penalty_vnd == expected_fee
    assert plan_copy.routes[0].cost.split_fee_vnd == 0
    assert plan_copy.routes[1].cost.split_fee_vnd == 50_000
    assert obj.operating_cost_vnd == 1_000_000 + expected_fee + 50_000


def test_phase2_prefers_on_time_last_part_over_shorter_late_route():
    """Phase 2 beam selection rejects cheaper-fixed late truck when last-part lateness makes it costlier."""
    depot = _loc("d0", 10.75, 106.65)
    p = _loc("p", 10.755, 106.655)
    d = _loc("d", 10.79, 106.69)
    coords = [(depot.latitude, depot.longitude)] * 3 + [
        (p.latitude, p.longitude),
        (d.latitude, d.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)

    # Order 20t, due = 3,600s, high late penalty (10M/day).
    # v_main (12t, starts at 0) carries part 1 on time.
    # Choices for remaining 8t:
    # - v_late (10t, fixed=100k, starts at 20,000s -> last delivered part ~20,600s late -> ~2.3M late fee!)
    # - v_ontime (10t, fixed=300k, starts at 0 -> last delivered part ~600s on time -> 0 late fee!)
    order = OrderPair(
        id="big-late-choice",
        order_number="BLC",
        pickup_location=p,
        delivery_location=d,
        items=_make_items("big-late-choice", 20, weight_kg=1_000.0),
        pickup_window_start_sec=0,
        pickup_window_end_sec=40_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=3_600,
        service_time_sec=60,
    )
    req = FleetOptimizationRequest(
        job_id="late-choice",
        vehicles=[
            _make_vehicle("v-main", payload_kg=12_000, depot=depot, fixed_cost=100_000, start_sec=0, end_sec=50_000),
            _make_vehicle("v-late", payload_kg=10_000, depot=depot, fixed_cost=100_000, start_sec=20_000, end_sec=50_000),
            _make_vehicle("v-ontime", payload_kg=10_000, depot=depot, fixed_cost=300_000, start_sec=0, end_sec=50_000),
        ],
        drivers=[_make_driver("d1"), _make_driver("d2"), _make_driver("d3")],
        orders=[order],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_000,
            monthly_working_minutes=10_560,
            delivery_grace_days=0,
            late_delivery_penalty_mode="FIXED_PER_DAY",
            late_delivery_penalty_value=10_000_000,
        ),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    empty_plan = FleetOptimizationResponse(job_id="late-choice", status="PARTIAL", routes=[])
    dyn_plan, _, summary = assign_residual_orders_dynamically(
        req, empty_plan, holdout_order_ids={"big-late-choice"}
    )
    assert summary.split_order_ids == ("big-late-choice",)
    assert dyn_plan.status == "SUCCESS"
    used_vehicles = {r.vehicle_id for r in dyn_plan.routes}
    assert used_vehicles == {"v-main", "v-ontime"}
    assert sum(r.cost.late_delivery_penalty_vnd for r in dyn_plan.routes if r.cost) == 0


def test_non_overloaded_order_split_rescues_unassigned_residual_and_charges_last_part_lateness():
    """Even a 4t non-overloaded order (fits 6t truck whole) is split 2t+2t across two trucks with 2.5t free."""
    depot = _loc("d0", 10.75, 106.65)
    p1 = _loc("p1", 10.755, 106.655)
    d1 = _loc("d1", 10.79, 106.69)
    p2 = _loc("p2", 10.756, 106.656)
    d2 = _loc("d2", 10.795, 106.695)
    p3 = _loc("p3", 10.76, 106.66)
    d3 = _loc("d3", 10.80, 106.70)

    # 2 x 6t trucks with simultaneous overlapping routes (shift ends at 2,500s -> no sequential multi-trip).
    # Orders: A = 3.5t, B = 3.5t, C = 4.0t (2 x 2t, <= 6t non-overloaded!).
    # Each order route leg takes ~1,000s, so no single truck can deliver A and C sequentially within 2,500s,
    # nor carry 3.5 + 4.0 = 7.5t > 6t simultaneously; yet v1 (A: 2.5t free) + v2 (B: 2.5t free) split C 2t + 2t!
    vehicles = [
        _make_vehicle("v1", payload_kg=6_000, depot=depot, start_sec=0, end_sec=2_500),
        _make_vehicle("v2", payload_kg=6_000, depot=depot, start_sec=0, end_sec=2_500),
    ]
    orders = [
        OrderPair(
            id="ord-a", order_number="A", pickup_location=p1, delivery_location=d1,
            items=_make_items("ord-a", 1, weight_kg=3_500.0),
            pickup_window_start_sec=0, pickup_window_end_sec=1_200,
            delivery_window_start_sec=0, delivery_window_end_sec=2_200, service_time_sec=60,
        ),
        OrderPair(
            id="ord-b", order_number="B", pickup_location=p2, delivery_location=d2,
            items=_make_items("ord-b", 1, weight_kg=3_500.0),
            pickup_window_start_sec=0, pickup_window_end_sec=1_200,
            delivery_window_start_sec=0, delivery_window_end_sec=2_200, service_time_sec=60,
        ),
        OrderPair(
            id="ord-c", order_number="C", pickup_location=p3, delivery_location=d3,
            items=_make_items("ord-c", 2, weight_kg=2_000.0),
            pickup_window_start_sec=0, pickup_window_end_sec=1_200,
            delivery_window_start_sec=0, delivery_window_end_sec=900, service_time_sec=60,
        ),
    ]
    coords = [
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p1.latitude, p1.longitude), (d1.latitude, d1.longitude),
        (p2.latitude, p2.longitude), (d2.latitude, d2.longitude),
        (p3.latitude, p3.longitude), (d3.latitude, d3.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)
    req = FleetOptimizationRequest(
        job_id="rescue-non-oversized",
        vehicles=vehicles,
        drivers=[_make_driver("d1", end_sec=2_500), _make_driver("d2", end_sec=2_500)],
        orders=orders,
        policy=CostPolicy(
            fuel_price_per_liter_vnd=23_000,
            monthly_working_minutes=10_560,
            delivery_grace_days=0,
            late_delivery_penalty_mode="FIXED_PER_DAY",
            late_delivery_penalty_value=1_000_000,
        ),
        max_time_seconds=20,
        stop_mode="FIXED_CEILING",
        search_time_seconds=6,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )

    # Disable direct benchmark so we exercise residual split rescuing Phase 1 partial routes.
    opt = MultiStartFleetOptimizer(req, _include_benchmarks=False)
    assert opt.holdout_order_ids == set()  # C is NOT overloaded (< 6t)!
    batch = opt.solve(max_candidates=2)
    assert batch.candidates, f"Expected rescued solution, got {batch.no_plan_status} / {batch.diagnostics}"
    best = batch.candidates[0].result
    assert best.status == "SUCCESS"
    assert _is_plan_complete_for_request(req, best)
    assert best.planning_objective.split_order_count == 1
    c_deliveries = [
        s for r in best.routes for s in r.stops if s.stop_type == "DELIVERY" and s.order_id == "ord-c"
    ]
    assert len(c_deliveries) == 2
    max_c_arrival = max(s.arrival_time_sec for s in c_deliveries)
    expected_late = calculate_late_delivery_penalty(orders[2], max_c_arrival, req.policy)
    assert sum(r.cost.late_delivery_penalty_vnd for r in best.routes if r.cost) == expected_late


def test_rolling_dispatch_all_or_nothing_rollback_and_split_completion():
    """Rolling dispatch rolls back 100% of an oversized order if residual + fleet cannot place remaining parts."""
    depot = _loc("d0", 10.75, 106.65)
    p1 = _loc("p1", 10.755, 106.655)
    d1 = _loc("d1", 10.79, 106.69)
    p_big = _loc("p-big", 10.76, 106.66)
    d_big = _loc("d-big", 10.81, 106.71)

    orders = [
        OrderPair(
            id="norm-4t", order_number="N1", pickup_location=p1, delivery_location=d1,
            items=_make_items("norm-4t", 4, weight_kg=1_000.0),
            pickup_window_start_sec=0, pickup_window_end_sec=40_000,
            delivery_window_start_sec=0, delivery_window_end_sec=45_000, service_time_sec=60,
        ),
        OrderPair(
            id="big-20t", order_number="BIG20", pickup_location=p_big, delivery_location=d_big,
            items=_make_items("big-20t", 20, weight_kg=1_000.0),
            pickup_window_start_sec=0, pickup_window_end_sec=40_000,
            delivery_window_start_sec=0, delivery_window_end_sec=45_000, service_time_sec=60,
        ),
    ]
    coords = [
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p1.latitude, p1.longitude), (d1.latitude, d1.longitude),
        (p_big.latitude, p_big.longitude), (d_big.latitude, d_big.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)

    # Case 5a: v15 (15t, 4t used -> 11t free) + v5 (5t empty -> total 16t < 20t needed!),
    # narrow shift [0, 2_500s] prevents sequential multi-trip -> MUST rollback big-20t whole!
    orders_tight = [
        orders[0].model_copy(update={"pickup_window_end_sec": 1_200, "delivery_window_end_sec": 2_200}),
        orders[1].model_copy(update={"pickup_window_end_sec": 1_200, "delivery_window_end_sec": 2_200}),
    ]
    req_short = FleetOptimizationRequest(
        job_id="roll-short",
        vehicles=[
            _make_vehicle("v15", payload_kg=15_000, depot=depot, end_sec=2_500),
            _make_vehicle("v5", payload_kg=5_000, depot=depot, end_sec=2_500),
        ],
        drivers=[_make_driver("d1", end_sec=2_500), _make_driver("d2", end_sec=2_500)],
        orders=orders_tight,
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        rolling_next_dispatch_sec=86_400,
        rolling_required_order_ids=["norm-4t"],
        max_time_seconds=12,
        stop_mode="FIXED_CEILING",
        search_time_seconds=5,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    batch_short = MultiStartFleetOptimizer(req_short, _include_benchmarks=False).solve(max_candidates=1)
    assert batch_short.candidates
    short_res = batch_short.candidates[0].result
    assert [u.order_id for u in short_res.unassigned_orders] == ["big-20t"]
    # Zero partial packages of big-20t delivered anywhere!
    assert not any(
        s.order_id == "big-20t" or "big-20t" in (s.allocation_id or "")
        for r in short_res.routes
        for s in r.stops
    )
    assert _rolling_plan(req_short, short_res) is not None

    # Case 5b: Upgrade v5 -> v10 (10t) -> 11t + 9t succeeds cleanly in rolling dispatch too!
    req_ok = req_short.model_copy(
        update={
            "job_id": "roll-ok",
            "orders": orders,
            "drivers": [_make_driver("d1"), _make_driver("d2")],
            "vehicles": [
                _make_vehicle("v15", payload_kg=15_000, depot=depot),
                _make_vehicle("v10", payload_kg=10_000, depot=depot),
            ],
        }
    )
    batch_ok = MultiStartFleetOptimizer(req_ok, _include_benchmarks=False).solve(max_candidates=1)
    assert batch_ok.candidates
    ok_res = batch_ok.candidates[0].result
    assert ok_res.status == "SUCCESS"
    assert ok_res.unassigned_orders == []
    assert _is_plan_complete_for_request(req_ok, ok_res)


def test_demo_fixture_fleet_reuse_and_split_solves_completely():
    """Verify regression compatibility on the existing demo_fleet_reuse_and_split fixture."""
    fixture_path = Path(__file__).resolve().parent.parent / "benchmarks" / "demo" / "demo_fleet_reuse_and_split.json"
    req = FleetOptimizationRequest.model_validate_json(fixture_path.read_text(encoding="utf-8"))
    started = time.perf_counter()
    batch = MultiStartFleetOptimizer(req, _include_benchmarks=False).solve(max_candidates=2)
    assert (time.perf_counter() - started) < 30.0
    assert batch.candidates
    best = batch.candidates[0].result
    assert best.status == "SUCCESS"
    assert _is_plan_complete_for_request(req, best)


def test_build_expanded_request_skips_hub_transfer_legs_without_duplicating_items():
    """Hub transfer handoff legs share package IDs after normalization and must not fail request uniqueness."""
    depot = _loc("d0", 10.75, 106.65)
    hub = _loc("hub1", 10.78, 106.68)
    p1 = _loc("p1", 10.76, 106.66)
    d1 = _loc("d1", 10.85, 106.75)
    coords = [
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p1.latitude, p1.longitude),
        (d1.latitude, d1.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)

    order = OrderPair(
        id="ord-xfer",
        order_number="ORD-XFER",
        pickup_location=p1,
        delivery_location=d1,
        items=_make_items("ord-xfer", 3, weight_kg=500.0),
        pickup_window_start_sec=0,
        pickup_window_end_sec=20_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=40_000,
        service_time_sec=60,
    )
    req = FleetOptimizationRequest(
        job_id="xfer-expand",
        vehicles=[
            _make_vehicle("v1", payload_kg=5_000, depot=depot),
            _make_vehicle("v2", payload_kg=5_000, depot=depot),
        ],
        drivers=[_make_driver("d1"), _make_driver("d2")],
        orders=[order],
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        rolling_next_dispatch_sec=86_400,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    item_ids = [it.id for it in order.items]
    plan = FleetOptimizationResponse(
        job_id="xfer-expand",
        status="SUCCESS",
        routes=[
            OptimizedRoute(
                route_id="v1",
                vehicle_id="v1",
                plate_number="v1",
                driver_id="d1",
                driver_name="d1",
                start_time_sec=0,
                end_time_sec=2_000,
                service_day_index=0,
                vehicle_length_cm=400,
                vehicle_width_cm=200,
                total_distance_km=10.0,
                total_duration_minutes=30.0,
                stops=[
                    ScheduledStop(
                        sequence=1, location_id="p1", location_name="P1", stop_type="PICKUP",
                        order_id="ord-xfer", allocation_id="ord-xfer::transfer:in",
                        latitude=p1.latitude, longitude=p1.longitude,
                        arrival_time_sec=100, departure_time_sec=160,
                        items_loaded=item_ids, items_unloaded=[],
                    ),
                    ScheduledStop(
                        sequence=2, location_id="hub1", location_name="Hub", stop_type="DELIVERY",
                        order_id="ord-xfer", allocation_id="ord-xfer::transfer:in",
                        hub_location_id="hub1",
                        latitude=hub.latitude, longitude=hub.longitude,
                        arrival_time_sec=900, departure_time_sec=960,
                        items_loaded=[], items_unloaded=item_ids,
                    ),
                ],
                spatial_validation=SpatialValidationResult(is_valid=True),
            ),
            OptimizedRoute(
                route_id="v2",
                vehicle_id="v2",
                plate_number="v2",
                driver_id="d2",
                driver_name="d2",
                start_time_sec=1_000,
                end_time_sec=3_000,
                service_day_index=0,
                vehicle_length_cm=400,
                vehicle_width_cm=200,
                total_distance_km=10.0,
                total_duration_minutes=30.0,
                stops=[
                    ScheduledStop(
                        sequence=1, location_id="hub1", location_name="Hub", stop_type="PICKUP",
                        order_id="ord-xfer", allocation_id="ord-xfer::transfer:out",
                        hub_location_id="hub1",
                        latitude=hub.latitude, longitude=hub.longitude,
                        arrival_time_sec=1_200, departure_time_sec=1_260,
                        items_loaded=item_ids, items_unloaded=[],
                    ),
                    ScheduledStop(
                        sequence=2, location_id="d1", location_name="D1", stop_type="DELIVERY",
                        order_id="ord-xfer", allocation_id="ord-xfer::transfer:out",
                        latitude=d1.latitude, longitude=d1.longitude,
                        arrival_time_sec=2_000, departure_time_sec=2_060,
                        items_loaded=[], items_unloaded=item_ids,
                    ),
                ],
                spatial_validation=SpatialValidationResult(is_valid=True),
            ),
        ],
        total_distance_km=20.0,
        total_duration_minutes=60.0,
        total_cost_vnd=100_000,
        transfer_handoffs=[
            TransferHandoffRecord(
                order_id="ord-xfer",
                package_count=len(item_ids),
                package_ids=tuple(item_ids),
                warehouse_id="hub1",
                warehouse_name="Hub",
                warehouse_latitude=hub.latitude,
                warehouse_longitude=hub.longitude,
                inbound_route_id="v1",
                outbound_route_id="v2",
                inbound_driver_id="d1",
                outbound_driver_id="d2",
                inbound_allocation_id="ord-xfer::transfer:in",
                outbound_allocation_id="ord-xfer::transfer:out",
                received_sec=960,
                ready_sec=1_080,
                outbound_pickup_sec=1_200,
                delivered_sec=2_060,
            )
        ],
    )

    for route in plan.routes:
        previous = route.start_time_sec
        for stop in route.stops:
            stop.travel_time_sec = stop.arrival_time_sec - previous
            stop.service_time_sec = stop.departure_time_sec - stop.arrival_time_sec
            previous = stop.departure_time_sec
        route.return_travel_time_sec = route.end_time_sec - previous
        route.return_waiting_time_sec = 0
    expanded = build_expanded_request_for_plan(req, plan)
    assert [o.id for o in expanded.orders] == ["ord-xfer"]
    apply_planning_objective(expanded, plan)
    assert plan.planning_objective is not None
    assert plan.planning_objective.split_order_count == 0
    assert plan.planning_objective.extra_order_trips == 0
    preserved, _, _ = assign_residual_orders_dynamically(req, plan)
    assert preserved.transfer_handoffs == plan.transfer_handoffs
    assert _rolling_plan(req, preserved) is not None
    broken = preserved.model_copy(deep=True)
    broken.transfer_handoffs[0].ready_sec = 1_300
    assert _rolling_plan(req, broken) is None
    assert _rolling_plan(req, preserved.model_copy(update={"transfer_handoffs": []})) is None


def test_split_fee_50k_per_extra_part_and_excludes_hub_transfer():
    """Charge 50,000 VND per extra delivery part (>1), excluding warehouse hub transfers."""
    depot = _loc("d0", 10.75, 106.65)
    hub = _loc("hub1", 10.78, 106.68)
    p = _loc("p", 10.76, 106.66)
    d = _loc("d", 10.82, 106.72)
    coords = [
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p.latitude, p.longitude),
        (d.latitude, d.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)

    from app.models import RouteCostBreakdown, ScheduledStop, SpatialValidationResult, OptimizedRoute
    from app.route_costing import allocate_order_split_fees

    order_split = OrderPair(
        id="ord-3p",
        order_number="ORD-3P",
        pickup_location=p,
        delivery_location=d,
        items=_make_items("ord-3p", 3, weight_kg=500.0),
        pickup_window_start_sec=0,
        pickup_window_end_sec=20_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=40_000,
        service_time_sec=60,
    )
    req = FleetOptimizationRequest(
        job_id="split-fee-50k",
        vehicles=[
            _make_vehicle("v1", payload_kg=5_000, depot=depot),
            _make_vehicle("v2", payload_kg=5_000, depot=depot),
            _make_vehicle("v3", payload_kg=5_000, depot=depot),
        ],
        drivers=[_make_driver("d1"), _make_driver("d2"), _make_driver("d3")],
        orders=[order_split],
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    assert req.policy.split_fee_per_extra_part_vnd == 50_000

    def _mk_route(idx: int, arrival: int) -> OptimizedRoute:
        part_id = f"ord-3p::split:{idx}"
        item_id = order_split.items[idx - 1].id
        return OptimizedRoute(
            route_id=f"v{idx}",
            vehicle_id=f"v{idx}",
            plate_number=f"V-{idx}",
            driver_id=f"d{idx}",
            vehicle_length_cm=600,
            vehicle_width_cm=220,
            vehicle_height_cm=220,
            service_day_index=0,
            start_time_sec=0,
            end_time_sec=arrival + 500,
            total_distance_km=10.0,
            total_duration_minutes=30.0,
            stops=[
                ScheduledStop(sequence=1, stop_type="PICKUP", location_id="p", location_name="P", order_id="ord-3p", allocation_id=part_id, latitude=p.latitude, longitude=p.longitude, arrival_time_sec=100, departure_time_sec=160, items_loaded=[item_id], items_unloaded=[]),
                ScheduledStop(sequence=2, stop_type="DELIVERY", location_id="d", location_name="D", order_id="ord-3p", allocation_id=part_id, latitude=d.latitude, longitude=d.longitude, arrival_time_sec=arrival, departure_time_sec=arrival + 60, items_loaded=[], items_unloaded=[item_id]),
            ],
            spatial_validation=SpatialValidationResult(is_valid=True, step_states=[]),
            cost=RouteCostBreakdown(
                base_fuel_cost_vnd=100_000, load_fuel_surcharge_vnd=0, fuel_cost_vnd=100_000,
                cargo_holding_cost_vnd=0, cargo_distance_ton_km=5.0, cargo_time_ton_hours=0.2,
                vehicle_fixed_cost_vnd=200_000, driver_fixed_salary_allocation_vnd=0, driver_trip_pay_vnd=100_000,
                total_cost_vnd=400_000,
            ),
        )

    plan_3p = FleetOptimizationResponse(
        job_id="split-fee-50k",
        status="SUCCESS",
        routes=[_mk_route(1, 1_000), _mk_route(2, 2_000), _mk_route(3, 3_000)],
        total_cost_vnd=1_200_000,
    )
    allocate_order_split_fees(req, plan_3p)
    assert [r.cost.split_fee_vnd for r in plan_3p.routes] == [0, 50_000, 50_000]
    assert plan_3p.total_cost_vnd == 1_300_000

    # Hub transfer chain (1 customer delivery across 2 legs) must NOT incur split_fee_vnd.
    item_ids = [it.id for it in order_split.items]
    plan_hub = FleetOptimizationResponse(
        job_id="hub-no-split-fee",
        status="SUCCESS",
        routes=[
            OptimizedRoute(
                route_id="v1", vehicle_id="v1", plate_number="V-1", driver_id="d1",
                vehicle_length_cm=600, vehicle_width_cm=220, vehicle_height_cm=220,
                service_day_index=0, start_time_sec=0, end_time_sec=2_000,
                total_distance_km=10.0, total_duration_minutes=30.0,
                stops=[
                    ScheduledStop(sequence=1, location_id="p", location_name="P", stop_type="PICKUP", order_id="ord-3p", allocation_id="ord-3p::transfer:in", latitude=p.latitude, longitude=p.longitude, arrival_time_sec=100, departure_time_sec=160, items_loaded=item_ids, items_unloaded=[]),
                    ScheduledStop(sequence=2, location_id="hub1", location_name="Hub", stop_type="DELIVERY", order_id="ord-3p", allocation_id="ord-3p::transfer:in", hub_location_id="hub1", latitude=hub.latitude, longitude=hub.longitude, arrival_time_sec=900, departure_time_sec=960, items_loaded=[], items_unloaded=item_ids),
                ],
                spatial_validation=SpatialValidationResult(is_valid=True),
                cost=RouteCostBreakdown(base_fuel_cost_vnd=100_000, load_fuel_surcharge_vnd=0, fuel_cost_vnd=100_000, cargo_holding_cost_vnd=0, cargo_distance_ton_km=5.0, cargo_time_ton_hours=0.2, vehicle_fixed_cost_vnd=200_000, driver_fixed_salary_allocation_vnd=0, driver_trip_pay_vnd=100_000, total_cost_vnd=400_000),
            ),
            OptimizedRoute(
                route_id="v2", vehicle_id="v2", plate_number="V-2", driver_id="d2",
                vehicle_length_cm=600, vehicle_width_cm=220, vehicle_height_cm=220,
                service_day_index=0, start_time_sec=1_000, end_time_sec=3_000,
                total_distance_km=10.0, total_duration_minutes=30.0,
                stops=[
                    ScheduledStop(sequence=1, location_id="hub1", location_name="Hub", stop_type="PICKUP", order_id="ord-3p", allocation_id="ord-3p::transfer:out", hub_location_id="hub1", latitude=hub.latitude, longitude=hub.longitude, arrival_time_sec=1_200, departure_time_sec=1_260, items_loaded=item_ids, items_unloaded=[]),
                    ScheduledStop(sequence=2, location_id="d", location_name="D", stop_type="DELIVERY", order_id="ord-3p", allocation_id="ord-3p::transfer:out", latitude=d.latitude, longitude=d.longitude, arrival_time_sec=2_000, departure_time_sec=2_060, items_loaded=[], items_unloaded=item_ids),
                ],
                spatial_validation=SpatialValidationResult(is_valid=True),
                cost=RouteCostBreakdown(base_fuel_cost_vnd=100_000, load_fuel_surcharge_vnd=0, fuel_cost_vnd=100_000, cargo_holding_cost_vnd=0, cargo_distance_ton_km=5.0, cargo_time_ton_hours=0.2, vehicle_fixed_cost_vnd=200_000, driver_fixed_salary_allocation_vnd=0, driver_trip_pay_vnd=100_000, transfer_fee_vnd=50_000, total_cost_vnd=450_000),
            ),
        ],
        total_cost_vnd=850_000,
        transfer_handoffs=[
            TransferHandoffRecord(
                order_id="ord-3p", package_count=3, package_ids=tuple(item_ids),
                warehouse_id="hub1", warehouse_name="Hub", warehouse_latitude=hub.latitude, warehouse_longitude=hub.longitude,
                inbound_route_id="v1", outbound_route_id="v2", inbound_driver_id="d1", outbound_driver_id="d2",
                inbound_allocation_id="ord-3p::transfer:in", outbound_allocation_id="ord-3p::transfer:out",
                received_sec=960, ready_sec=1_080, outbound_pickup_sec=1_200, delivered_sec=2_000, fee_vnd=50_000,
            )
        ],
    )
    allocate_order_split_fees(req, plan_hub)
    assert [r.cost.split_fee_vnd for r in plan_hub.routes] == [0, 0]
    assert plan_hub.total_cost_vnd == 850_000


def test_joint_worker_keeps_convergence_budget_and_remaps_live_telemetry(monkeypatch):
    """Joint split workers keep convergence budget headroom and remap verified live counts to source orders."""
    import queue
    from app import multi_start

    depot = _loc("d0", 10.75, 106.65)
    p = _loc("p", 10.76, 106.66)
    d = _loc("d", 10.80, 106.70)
    dist_base, dur_base = _distance_duration_matrices([
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p.latitude, p.longitude),
        (d.latitude, d.longitude),
    ])
    dist_full, dur_full = _distance_duration_matrices([
        (depot.latitude, depot.longitude),
        (depot.latitude, depot.longitude),
        (p.latitude, p.longitude),
        (d.latitude, d.longitude),
        (p.latitude, p.longitude),
        (d.latitude, d.longitude),
    ])
    small = OrderPair(
        id="small",
        order_number="S-1",
        pickup_location=p,
        delivery_location=d,
        items=_make_items("small", 2, weight_kg=500.0),
        pickup_window_start_sec=0,
        pickup_window_end_sec=40_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=40_000,
        service_time_sec=60,
    )
    big = OrderPair(
        id="big",
        order_number="BIG-1",
        pickup_location=p,
        delivery_location=d,
        items=_make_items("big", 4, weight_kg=1_500.0),
        pickup_window_start_sec=0,
        pickup_window_end_sec=40_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=40_000,
        service_time_sec=60,
    )
    vehicles = [
        _make_vehicle("v1", payload_kg=4_500, depot=depot, start_sec=0, end_sec=40_000),
        _make_vehicle("v2", payload_kg=4_500, depot=depot, start_sec=0, end_sec=40_000),
    ]
    drivers = [_make_driver("d1", end_sec=40_000), _make_driver("d2", end_sec=40_000)]
    base_req = FleetOptimizationRequest(
        job_id="joint-telemetry-check",
        vehicles=vehicles,
        drivers=drivers,
        orders=[small],
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        distance_matrix_meters=dist_base,
        duration_matrix_seconds=dur_base,
        stop_mode="CONVERGENCE",
    )
    full_req = base_req.model_copy(
        update={
            "orders": [small, big],
            "distance_matrix_meters": dist_full,
            "duration_matrix_seconds": dur_full,
        }
    )
    warm = FleetOptimizationResponse(
        job_id="joint-telemetry-check",
        status="SUCCESS",
        routes=[
            OptimizedRoute(
                route_id="v1",
                vehicle_id="v1",
                plate_number="V-1",
                driver_id="d1",
                vehicle_length_cm=600,
                vehicle_width_cm=220,
                vehicle_height_cm=220,
                service_day_index=0,
                start_time_sec=0,
                end_time_sec=3_000,
                total_distance_km=10.0,
                total_duration_minutes=30.0,
                stops=[
                    ScheduledStop(
                        sequence=1,
                        stop_type="PICKUP",
                        location_id="p",
                        location_name="P",
                        order_id="small",
                        latitude=p.latitude,
                        longitude=p.longitude,
                        arrival_time_sec=100,
                        departure_time_sec=160,
                        items_loaded=[it.id for it in small.items],
                        items_unloaded=[],
                    ),
                    ScheduledStop(
                        sequence=2,
                        stop_type="DELIVERY",
                        location_id="d",
                        location_name="D",
                        order_id="small",
                        latitude=d.latitude,
                        longitude=d.longitude,
                        arrival_time_sec=1_000,
                        departure_time_sec=1_060,
                        items_loaded=[],
                        items_unloaded=[it.id for it in small.items],
                    ),
                ],
                spatial_validation=SpatialValidationResult(is_valid=True),
            )
        ],
        total_cost_vnd=100_000,
    )

    observed = {}
    q: queue.Queue = queue.Queue()

    class _FakeHybrid:
        def __init__(self, req, *, time_budget_seconds=None, progress_callback=None, initial_plan=None, **_kwargs):
            observed["expanded_orders"] = len(req.orders)
            observed["time_budget_seconds"] = time_budget_seconds
            observed["has_cb"] = progress_callback is not None
            self._plan = initial_plan
            self._cb = progress_callback

        def solve(self, *, hard_deadline=None):
            observed["hard_deadline"] = hard_deadline
            assert self._cb is not None
            # Unverified / incomplete split updates must be dropped.
            self._cb({"verified": False, "unassigned_count": 0, "served_count": observed["expanded_orders"]})
            self._cb({"verified": True, "unassigned_count": 1, "served_count": observed["expanded_orders"] - 1})
            # Complete split update must remap onto the 2 source orders cleanly.
            self._cb(
                {
                    "verified": True,
                    "unassigned_count": 0,
                    "served_count": observed["expanded_orders"],
                    "extra_trips": 1,
                    "est_sel_score": 250_000,
                    "est_cost_vnd": 250_000,
                    "active_routes": 2,
                    "phase": "ALNS",
                }
            )
            return self._plan

    monkeypatch.setattr(multi_start, "PackingAwareHybridALNSOptimizer", _FakeHybrid)

    seed_out, plan_dict, obj_dict, _, err = multi_start._solve_hybrid_worker_bundle(
        base_req.model_dump(),
        full_req.model_dump(),
        seed=2,
        time_budget=None,
        warm_plan=warm.model_dump(),
        parent_deadline_epoch=time.time() + 180.0,
        progress_queue=q,
        joint_holdouts={"big"},
    )
    assert err is None and seed_out == 2 and plan_dict is not None and obj_dict is not None
    assert observed["expanded_orders"] >= 3
    assert observed["has_cb"] is True
    assert observed["time_budget_seconds"] is not None and observed["time_budget_seconds"] > 120.0

    events = []
    while not q.empty():
        events.append(q.get_nowait())
    assert len(events) == 1
    ev = events[0]
    assert ev["joint"] is True
    assert ev["total_orders"] == 2
    assert ev["served_count"] == 2
    assert ev["unassigned_count"] == 0
    assert ev["est_sel_score"] == 250_000


def test_joint_split_seed_presplit_keeps_rolled_back_holdout_when_routes_lack_room(monkeypatch):
    import app.multi_start as ms_mod
    from app.residual_order_split import ResidualSplitSummary

    depot = _loc("d0", 10.75, 106.65)
    p1 = _loc("p1", 10.76, 106.66)
    d1 = _loc("d1", 10.80, 106.70)
    p2 = _loc("p2", 10.765, 106.665)
    d2 = _loc("d2", 10.81, 106.71)
    vehicles = [
        _make_vehicle("v1", payload_kg=500.0, length_cm=150.0, width_cm=120.0, height_cm=120.0, depot=depot, end_sec=3_600),
        _make_vehicle("v2", payload_kg=500.0, length_cm=150.0, width_cm=120.0, height_cm=120.0, depot=depot, end_sec=3_600),
    ]
    orders = [
        OrderPair(
            id="small",
            order_number="ORD-S",
            pickup_location=p1,
            delivery_location=d1,
            items=[CargoItem(id="s1", order_id="small", length_cm=50.0, width_cm=50.0, height_cm=50.0, weight_kg=100.0)],
            pickup_window_start_sec=0,
            pickup_window_end_sec=2_000,
            delivery_window_start_sec=0,
            delivery_window_end_sec=3_200,
            service_time_sec=60,
        ),
        OrderPair(
            id="big",
            order_number="ORD-B",
            pickup_location=p2,
            delivery_location=d2,
            items=[
                CargoItem(id="b1", order_id="big", length_cm=100.0, width_cm=100.0, height_cm=90.0, weight_kg=350.0),
                CargoItem(id="b2", order_id="big", length_cm=100.0, width_cm=100.0, height_cm=90.0, weight_kg=350.0),
            ],
            pickup_window_start_sec=0,
            pickup_window_end_sec=2_000,
            delivery_window_start_sec=0,
            delivery_window_end_sec=3_200,
            service_time_sec=60,
        ),
    ]
    coords = [
        (depot.latitude, depot.longitude), (depot.latitude, depot.longitude),
        (p1.latitude, p1.longitude), (d1.latitude, d1.longitude),
        (p2.latitude, p2.longitude), (d2.latitude, d2.longitude),
    ]
    dist, dur = _distance_duration_matrices(coords)
    req = FleetOptimizationRequest(
        job_id="joint-presplit-test",
        vehicles=vehicles,
        drivers=[_make_driver("d1", end_sec=3_600), _make_driver("d2", end_sec=3_600)],
        orders=orders,
        policy=CostPolicy(fuel_price_per_liter_vnd=23_000, monthly_working_minutes=10_560),
        demo_stacking=DemoStackingPolicy(max_tiers=3, lift_clearance_cm=5.0, owner_mode="ANY_CUSTOMER"),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    p1_plan = MultiStartFleetOptimizer(
        req.model_copy(
            update={
                "vehicles": [vehicles[0]],
                "orders": [orders[0]],
                "distance_matrix_meters": [[dist[0][0], dist[0][2], dist[0][3]], [dist[2][0], dist[2][2], dist[2][3]], [dist[3][0], dist[3][2], dist[3][3]]],
                "duration_matrix_seconds": [[dur[0][0], dur[0][2], dur[0][3]], [dur[2][0], dur[2][2], dur[2][3]], [dur[3][0], dur[3][2], dur[3][3]]],
            }
        ),
        _include_benchmarks=False,
    ).solve(max_candidates=1).candidates[0].result

    variants = []

    def fake_dyn(full, plan, **kwargs):
        variants.append(kwargs.get("partition_variant"))
        return (
            plan.model_copy(deep=True),
            full.model_copy(deep=True),
            ResidualSplitSummary(
                split_order_ids=(),
                whole_rescued_order_ids=(),
                rolled_back_order_ids=("big",),
                extra_split_parts=0,
            ),
        )

    monkeypatch.setattr(ms_mod, "assign_residual_orders_dynamically", fake_dyn)
    joint = _joint_split_seed(req, p1_plan, {"big"}, 2, time.perf_counter() + 8.0, None)
    assert joint is not None
    expanded, repaired = joint
    assert variants == [3, 0]
    assert {o.source_order_id or o.id for o in expanded.orders} == {"small", "big"}
    big_parts = [o for o in expanded.orders if (o.source_order_id or o.id) == "big"]
    assert len(big_parts) >= 2
    assert {u.order_id for u in repaired.unassigned_orders} == {o.id for o in big_parts}

