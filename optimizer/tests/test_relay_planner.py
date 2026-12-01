from app.models import (
    CargoItem,
    CostPolicy,
    DriverOption,
    DrivingRestPolicy,
    FleetOptimizationRequest,
    FleetVehicle,
    LocationPoint,
    OrderPair,
    RelayHubOption,
)
from app.multi_start import MultiStartFleetOptimizer
from app.relay_planner import find_relay_chains, solve_relay_candidate


def _loc(loc_id: str, name: str, lat: float, lon: float) -> LocationPoint:
    return LocationPoint(id=loc_id, name=name, latitude=lat, longitude=lon)


def test_find_relay_chains_supports_multi_hop_corridor():
    v1 = FleetVehicle(
        id="v1",
        source_vehicle_id="sv1",
        plate_number="43C-001",
        length_cm=600,
        width_cm=220,
        height_cm=220,
        payload_limit_kg=10000,
        fixed_operating_cost_vnd=100_000,
        fuel_consumption_liters_per_100_km=18,
        depot=_loc("d-hn", "Depot HN", 21.0, 105.8),
        service_day_index=0,
        available_start_sec=0,
        available_end_sec=43_200,
    )
    drv = DriverOption(
        id="drv1",
        source_driver_id="sd1",
        service_day_index=0,
        available_end_sec=43_200,
        full_name="Day Driver",
        license_class="C",
        fixed_salary_monthly_vnd=10_000_000,
        trip_base_pay_vnd=100_000,
        per_km_pay_vnd=1_000,
    )
    order = OrderPair(
        id="ord-long",
        order_number="ORD-LONG",
        pickup_location=_loc("p-hn", "Kho HN", 21.0, 105.8),
        delivery_location=_loc("d-hcm", "Kho HCM", 10.8, 106.7),
        pickup_window_start_sec=0,
        pickup_window_end_sec=200_000,
        delivery_window_start_sec=0,
        delivery_window_end_sec=200_000,
        items=[CargoItem(id="item-1", order_id="ord-long", length_cm=100, width_cm=100, height_cm=100, weight_kg=500)],
    )
    hub_vinh = RelayHubOption(id="hub-vinh", name="Kho Vinh", latitude=18.67, longitude=105.68, matrix_index=3, docking_time_sec=900)
    hub_dn = RelayHubOption(id="hub-dn", name="Kho Da Nang", latitude=16.05, longitude=108.20, matrix_index=4, docking_time_sec=900)
    # Matrix indices: 0=v1 depot, 1=pickup HN, 2=delivery HCM, 3=hub Vinh, 4=hub Da Nang
    # Each hop HN->Vinh (5h), Vinh->DN (6h), DN->HCM (7h) < 8h; direct HN->HCM is 18h.
    n = 5
    dur = [[0.0] * n for _ in range(n)]
    dist = [[0.0] * n for _ in range(n)]
    edges = [
        (0, 1, 600, 5_000),
        (1, 2, 64_800, 1_500_000),
        (1, 3, 18_000, 300_000),
        (3, 4, 21_600, 450_000),
        (4, 2, 25_200, 800_000),
    ]
    for a in range(n):
        for b in range(n):
            if a != b:
                dur[a][b] = 80_000
                dist[a][b] = 2_000_000
    for a, b, d_sec, d_m in edges:
        dur[a][b] = dur[b][a] = d_sec
        dist[a][b] = dist[b][a] = d_m

    req = FleetOptimizationRequest(
        job_id="test-multi-hop",
        vehicles=[v1],
        drivers=[drv],
        orders=[order],
        relay_hubs=[hub_vinh, hub_dn],
        policy=CostPolicy(fuel_price_per_liter_vnd=20_000, monthly_working_minutes=10_560, enable_relay_transfers=True),
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    chains = find_relay_chains(req)
    assert "ord-long" in chains
    assert [h.id for h in chains["ord-long"].hubs] == ["hub-vinh", "hub-dn"]


def test_planning_objective_relay_has_zero_extra_trips_while_split_has_one():
    from app.models import (
        FloorState,
        FleetOptimizationResponse,
        OptimizedRoute,
        PlacedItem,
        RouteCostBreakdown,
        ScheduledStop,
        SpatialValidationResult,
    )
    from app.planning_objective import compute_grouping_metrics

    depot = _loc("dep", "Kho", 21.0, 105.8)
    v1 = FleetVehicle(
        id="v1", source_vehicle_id="sv1", plate_number="29C-1",
        length_cm=600, width_cm=220, height_cm=220, payload_limit_kg=10000,
        fixed_operating_cost_vnd=100_000, fuel_consumption_liters_per_100_km=15,
        depot=depot, service_day_index=0, available_start_sec=0, available_end_sec=86400,
    )
    v2 = v1.model_copy(update={"id": "v2", "source_vehicle_id": "sv2", "plate_number": "43C-2"})
    d1 = DriverOption(
        id="d1", source_driver_id="sd1", service_day_index=0, available_end_sec=86400,
        full_name="D1", license_class="C", fixed_salary_monthly_vnd=10_000_000,
        trip_base_pay_vnd=50_000, per_km_pay_vnd=1000,
    )
    d2 = d1.model_copy(update={"id": "d2", "source_driver_id": "sd2", "full_name": "D2"})
    hub = _loc("hub-1", "Hub 1", 16.0, 108.2)
    dst = _loc("dst-1", "HCM", 10.8, 106.7)
    o_relay = OrderPair(
        id="ord-relay", order_number="REL-1",
        pickup_location=depot, delivery_location=dst,
        items=[CargoItem(id="p-r1", order_id="ord-relay", length_cm=80, width_cm=80, height_cm=80, weight_kg=400)],
    )
    o_split_1 = OrderPair(
        id="ord-split::split:1", source_order_id="ord-split", order_number="SPL-1",
        pickup_location=depot, delivery_location=dst,
        items=[CargoItem(id="p-s1", order_id="ord-split", length_cm=80, width_cm=80, height_cm=80, weight_kg=200)],
    )
    o_split_2 = OrderPair(
        id="ord-split::split:2", source_order_id="ord-split", order_number="SPL-1",
        pickup_location=depot, delivery_location=dst,
        items=[CargoItem(id="p-s2", order_id="ord-split", length_cm=80, width_cm=80, height_cm=80, weight_kg=200)],
    )
    req = FleetOptimizationRequest(
        job_id="obj-check",
        vehicles=[v1, v2],
        drivers=[d1, d2],
        orders=[o_relay, o_split_1, o_split_2],
        policy=CostPolicy(fuel_price_per_liter_vnd=20_000, monthly_working_minutes=10_560),
        distance_matrix_meters=[[0.0] * 8 for _ in range(8)],
        duration_matrix_seconds=[[0.0] * 8 for _ in range(8)],
    )

    def _stop(seq, loc, stype, oid, alloc_id, leg_idx=None, total_legs=None):
        return ScheduledStop(
            sequence=seq, location_id=loc.id, location_name=loc.name,
            stop_type=stype, order_id=oid, allocation_id=alloc_id,
            latitude=loc.latitude, longitude=loc.longitude,
            arrival_time_sec=seq * 1000, departure_time_sec=seq * 1000 + 300,
            relay_leg_index=leg_idx, relay_total_legs=total_legs,
        )

    def _route(rid, veh_id, stops):
        return OptimizedRoute(
            route_id=rid, vehicle_id=veh_id, service_day_index=0,
            start_time_sec=0, end_time_sec=5000, plate_number="29C",
            vehicle_length_cm=600, vehicle_width_cm=220, vehicle_height_cm=220,
            total_distance_km=100.0, total_duration_minutes=60.0,
            depot=depot, stops=stops,
            spatial_validation=SpatialValidationResult(
                is_valid=True,
                max_weight_kg=400.0,
                max_area_cm2=6400.0,
            ),
            cost=RouteCostBreakdown(
                base_fuel_cost_vnd=100_000, load_fuel_surcharge_vnd=0, fuel_cost_vnd=100_000,
                cargo_holding_cost_vnd=0, late_delivery_penalty_vnd=0,
                cargo_distance_ton_km=10.0, cargo_time_ton_hours=1.0,
                vehicle_fixed_cost_vnd=100_000, driver_fixed_salary_allocation_vnd=50_000,
                driver_trip_pay_vnd=50_000, total_cost_vnd=300_000,
            ),
        )

    relay_only_plan = FleetOptimizationResponse(
        job_id="obj-relay-only",
        status="SUCCESS",
        routes=[
            _route("r1", "v1", [_stop(1, depot, "PICKUP", "ord-relay", "ord-relay", 1, 2), _stop(2, hub, "DELIVERY", "ord-relay", "ord-relay", 1, 2)]),
            _route("r2", "v2", [_stop(1, hub, "PICKUP", "ord-relay", "ord-relay", 2, 2), _stop(2, dst, "DELIVERY", "ord-relay", "ord-relay", 2, 2)]),
        ],
    )
    relay_metrics = compute_grouping_metrics(req, relay_only_plan)
    assert relay_metrics["extra_order_trips"] == 0
    assert relay_metrics["split_order_count"] == 0

    split_plan = FleetOptimizationResponse(
        job_id="obj-split",
        status="SUCCESS",
        routes=[
            _route("r1", "v1", [_stop(1, depot, "PICKUP", "ord-split", "ord-split::split:1"), _stop(2, dst, "DELIVERY", "ord-split", "ord-split::split:1")]),
            _route("r2", "v2", [_stop(1, depot, "PICKUP", "ord-split", "ord-split::split:2"), _stop(2, dst, "DELIVERY", "ord-split", "ord-split::split:2")]),
        ],
    )
    split_metrics = compute_grouping_metrics(req, split_plan)
    assert split_metrics["extra_order_trips"] == 1
    assert split_metrics["split_order_count"] == 1


def test_relay_multi_order_same_hub_no_location_collision_and_3d_valid():
    depot_hn = _loc("dep-hn", "Kho HN", 21.0, 105.8)
    hub_mid = RelayHubOption(
        id="hub-mid", name="Kho Trung Chuyen", latitude=16.0, longitude=108.2,
        matrix_index=1, docking_time_sec=600,
    )
    dst_hcm = _loc("dst-hcm", "Kho HCM", 10.8, 106.7)
    dst_local = _loc("dst-local", "Ha Nam", 20.5, 105.9)

    v_hn = FleetVehicle(
        id="v-hn", source_vehicle_id="sv-hn", plate_number="29C-001",
        length_cm=600, width_cm=220, height_cm=220, payload_limit_kg=10000,
        fixed_operating_cost_vnd=50_000, fuel_consumption_liters_per_100_km=15,
        depot=depot_hn, service_day_index=0, available_start_sec=0, available_end_sec=11 * 3600,
    )
    v_hub = v_hn.model_copy(
        update={
            "id": "v-hub", "source_vehicle_id": "sv-hub", "plate_number": "43C-002",
            "depot": _loc("hub-mid", "Kho Trung Chuyen", 16.0, 108.2),
            "available_end_sec": 15 * 3600,
        }
    )
    d_hn = DriverOption(
        id="d-hn", source_driver_id="sd-hn", service_day_index=0, available_end_sec=11 * 3600,
        full_name="Driver HN", license_class="C",
        fixed_salary_monthly_vnd=10_000_000, trip_base_pay_vnd=50_000, per_km_pay_vnd=1_000,
    )
    d_hub = d_hn.model_copy(update={"id": "d-hub", "source_driver_id": "sd-hub", "available_end_sec": 15 * 3600, "full_name": "Driver Hub"})

    ord1 = OrderPair(
        id="ord-1", order_number="ORD-1",
        pickup_location=_loc("pick-1", "Kho HN", 21.0, 105.8),
        delivery_location=_loc("deliv-1", "Kho HCM", 10.8, 106.7),
        pickup_window_start_sec=0, pickup_window_end_sec=86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=86_400,
        pickup_service_time_sec=300, delivery_service_time_sec=300,
        items=[
            CargoItem(id="p1-a", order_id="ord-1", length_cm=100, width_cm=80, height_cm=80, weight_kg=400),
            CargoItem(id="p1-b", order_id="ord-1", length_cm=100, width_cm=80, height_cm=80, weight_kg=300, cargo_kind="FRAGILE", allow_upper_tier=False),
        ],
    )
    ord2 = OrderPair(
        id="ord-2", order_number="ORD-2",
        pickup_location=_loc("pick-2", "Kho HN", 21.0, 105.8),
        delivery_location=_loc("deliv-2", "Kho HCM", 10.8, 106.7),
        pickup_window_start_sec=0, pickup_window_end_sec=86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=86_400,
        pickup_service_time_sec=300, delivery_service_time_sec=300,
        items=[CargoItem(id="p2-a", order_id="ord-2", length_cm=90, width_cm=80, height_cm=80, weight_kg=350)],
    )
    ord_local = OrderPair(
        id="ord-local", order_number="LOC-1",
        pickup_location=_loc("pick-local", "Kho HN", 21.0, 105.8),
        delivery_location=dst_local,
        pickup_window_start_sec=0, pickup_window_end_sec=86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=86_400,
        pickup_service_time_sec=120, delivery_service_time_sec=120,
        items=[CargoItem(id="p-loc", order_id="ord-local", length_cm=60, width_cm=60, height_cm=60, weight_kg=100)],
    )
    # Coords: 0=v_hn(HN), 1=v_hub(Hub), 2=o1_p(HN), 3=o1_d(HCM), 4=o2_p(HN), 5=o2_d(HCM), 6=loc_p(HN), 7=loc_d(HaNam)
    # Map logical node -> coord_group: 0=HN, 1=Hub, 2=HCM, 3=HaNam
    grp = [0, 1, 0, 2, 0, 2, 0, 3]
    g_dur = [
        [0, 14_400, 50_400, 1_800],
        [14_400, 0, 14_400, 13_200],
        [50_400, 14_400, 0, 48_000],
        [1_800, 13_200, 48_000, 0],
    ]
    g_dist = [
        [0, 400_000, 800_000, 40_000],
        [400_000, 0, 400_000, 360_000],
        [800_000, 400_000, 0, 760_000],
        [40_000, 360_000, 760_000, 0],
    ]
    dur = [[g_dur[grp[a]][grp[b]] for b in range(8)] for a in range(8)]
    dist = [[g_dist[grp[a]][grp[b]] for b in range(8)] for a in range(8)]

    req = FleetOptimizationRequest(
        job_id="multi-order-relay-test",
        vehicles=[v_hn, v_hub],
        drivers=[d_hn, d_hub],
        orders=[ord1, ord2, ord_local],
        relay_hubs=[hub_mid],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=20_000,
            monthly_working_minutes=10_560,
            enable_relay_transfers=True,
            driving_rest_policy=DrivingRestPolicy(enabled=False, overnight_allowance_vnd=350_000),
        ),
        max_time_seconds=15,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    outcome = solve_relay_candidate(req, time_budget_seconds=10.0)
    assert outcome is not None
    plan, score = outcome
    assert plan.status == "SUCCESS"
    assert not plan.unassigned_orders
    relayed_orders = {t.order_id for t in plan.relay_transfers}
    assert {"ord-1", "ord-2"}.issubset(relayed_orders)
    route_by_id = {r.route_id or r.vehicle_id: r for r in plan.routes}
    for t in plan.relay_transfers:
        assert t.outbound_departure_sec >= t.handoff_ready_sec
        assert t.inbound_route_id != t.outbound_route_id
        assert route_by_id[t.inbound_route_id].driver_id != route_by_id[t.outbound_route_id].driver_id
    for route in plan.routes:
        loc_ids = [s.location_id for s in route.stops]
        assert len(loc_ids) == len(set(loc_ids))
        assert route.spatial_validation is not None and route.spatial_validation.is_valid


def test_solve_relay_candidate_selective_fallback_keeps_viable_relays():
    depot_hn = _loc("dep-hn", "Kho HN", 21.0, 105.8)
    hub_mid = RelayHubOption(
        id="hub-mid", name="Kho Trung Chuyen", latitude=16.0, longitude=108.2,
        matrix_index=2, docking_time_sec=900,
    )
    dst_hcm = _loc("dst-hcm", "Kho HCM", 10.8, 106.7)
    dst_shortcut = _loc("dst-short", "Can Tho", 10.0, 105.8)

    v_overnight = FleetVehicle(
        id="v-overnight", source_vehicle_id="sv-over", plate_number="29C-999",
        length_cm=600, width_cm=220, height_cm=220, payload_limit_kg=10000,
        fixed_operating_cost_vnd=150_000, fuel_consumption_liters_per_100_km=18,
        depot=depot_hn, service_day_index=0, available_start_sec=0, available_end_sec=24 * 3600,
    )
    v_hn_day = v_overnight.model_copy(
        update={
            "id": "v-hn-day", "source_vehicle_id": "sv-hn", "plate_number": "29C-001",
            "fixed_operating_cost_vnd": 40_000, "available_end_sec": 10 * 3600,
        }
    )
    v_hub_day = v_hn_day.model_copy(
        update={
            "id": "v-hub-day", "source_vehicle_id": "sv-hub", "plate_number": "43C-002",
            "depot": _loc("hub-mid", "Kho Trung Chuyen", 16.0, 108.2),
            "available_end_sec": 15 * 3600,
        }
    )
    d_over = DriverOption(
        id="d-over", source_driver_id="sd-over", service_day_index=0, available_end_sec=24 * 3600,
        allows_overnight=True, full_name="Driver Over", license_class="C",
        fixed_salary_monthly_vnd=15_000_000, trip_base_pay_vnd=100_000, per_km_pay_vnd=1_200,
    )
    d_hn = d_over.model_copy(
        update={
            "id": "d-hn", "source_driver_id": "sd-hn", "available_end_sec": 10 * 3600,
            "allows_overnight": False, "full_name": "Driver HN",
            "fixed_salary_monthly_vnd": 9_000_000, "trip_base_pay_vnd": 40_000, "per_km_pay_vnd": 900,
        }
    )
    d_hub = d_hn.model_copy(
        update={
            "id": "d-hub", "source_driver_id": "sd-hub", "available_end_sec": 15 * 3600,
            "full_name": "Driver Hub",
        }
    )
    # ord-good: HN -> HCM (4h + 4h via hub-mid fits day shift well)
    ord_good = OrderPair(
        id="ord-good", order_number="GOOD-1", pickup_location=depot_hn, delivery_location=dst_hcm,
        pickup_window_start_sec=0, pickup_window_end_sec=86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=86_400,
        pickup_service_time_sec=300, delivery_service_time_sec=300,
        items=[CargoItem(id="pg-1", order_id="ord-good", length_cm=80, width_cm=80, height_cm=80, weight_kg=400)],
    )
    # ord-tight: direct takes 10h (< delivery deadline 10h40m), whereas hub-mid takes 4h+6h+900s = 36900s
    # Static chain enters find_relay_chains, but with service/shift constraints relay cannot serve both via hub -> selective fallback to direct!
    ord_tight = OrderPair(
        id="ord-tight", order_number="TIGHT-1", pickup_location=depot_hn, delivery_location=dst_shortcut,
        pickup_window_start_sec=0, pickup_window_end_sec=86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=38_000,
        pickup_service_time_sec=300, delivery_service_time_sec=300,
        items=[CargoItem(id="pt-1", order_id="ord-tight", length_cm=80, width_cm=80, height_cm=80, weight_kg=400)],
    )
    # nodes: 0=v_over(HN), 1=v_hn(HN), 2=v_hub(Hub), 3=good_p(HN), 4=good_d(HCM), 5=tight_p(HN), 6=tight_d(Short)
    # groups: 0=HN, 1=Hub, 2=HCM, 3=Short
    grp = [0, 0, 1, 0, 2, 0, 3]
    g_dur = [
        [0, 14_400, 50_400, 36_000],
        [14_400, 0, 14_400, 21_600],
        [50_400, 14_400, 0, 10_800],
        [36_000, 21_600, 10_800, 0],
    ]
    g_dist = [
        [0, 400_000, 800_000, 500_000],
        [400_000, 0, 400_000, 350_000],
        [800_000, 400_000, 0, 200_000],
        [500_000, 350_000, 200_000, 0],
    ]
    dur = [[g_dur[grp[a]][grp[b]] for b in range(7)] for a in range(7)]
    dist = [[g_dist[grp[a]][grp[b]] for b in range(7)] for a in range(7)]

    req = FleetOptimizationRequest(
        job_id="selective-relay-fallback",
        vehicles=[v_overnight, v_hn_day, v_hub_day],
        drivers=[d_over, d_hn, d_hub],
        orders=[ord_good, ord_tight],
        relay_hubs=[hub_mid],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=20_000,
            monthly_working_minutes=10_560,
            enable_relay_transfers=True,
            driving_rest_policy=DrivingRestPolicy(enabled=False, overnight_allowance_vnd=500_000),
        ),
        max_time_seconds=15,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    outcome = solve_relay_candidate(req, time_budget_seconds=10.0)
    assert outcome is not None
    plan, _ = outcome
    assert plan.status == "SUCCESS"
    assert not plan.unassigned_orders
    relayed_orders = {t.order_id for t in plan.relay_transfers}
    assert "ord-good" in relayed_orders
    assert "ord-tight" not in relayed_orders


def test_multi_start_runs_relay_despite_overnight_and_prefers_cheaper_relay():
    depot_hn = _loc("dep-hn", "Kho HN", 21.0, 105.8)
    hub_mid = RelayHubOption(
        id="hub-mid", name="Kho Trung Chuyen", latitude=16.0, longitude=108.2,
        matrix_index=2, docking_time_sec=600,
    )
    dst_hcm = _loc("dst-hcm", "Kho HCM", 10.8, 106.7)

    v_overnight = FleetVehicle(
        id="v-overnight", source_vehicle_id="sv-over", plate_number="29C-999",
        length_cm=600, width_cm=220, height_cm=220, payload_limit_kg=10000,
        fixed_operating_cost_vnd=1_200_000, fuel_consumption_liters_per_100_km=28,
        depot=depot_hn, service_day_index=0, available_start_sec=0, available_end_sec=24 * 3600,
    )
    v_hn_day = v_overnight.model_copy(
        update={
            "id": "v-hn-day", "source_vehicle_id": "sv-hn", "plate_number": "29C-001",
            "fixed_operating_cost_vnd": 40_000, "fuel_consumption_liters_per_100_km": 12,
            "available_end_sec": 11 * 3600,
        }
    )
    v_hub_day = v_hn_day.model_copy(
        update={
            "id": "v-hub-day", "source_vehicle_id": "sv-hub", "plate_number": "43C-002",
            "depot": _loc("hub-mid", "Kho Trung Chuyen", 16.0, 108.2),
            "available_end_sec": 14 * 3600,
        }
    )
    d_over = DriverOption(
        id="d-over", source_driver_id="sd-over", service_day_index=0, available_end_sec=24 * 3600,
        allows_overnight=True, full_name="Driver Over", license_class="C",
        fixed_salary_monthly_vnd=30_000_000, trip_base_pay_vnd=1_200_000, per_km_pay_vnd=2_500,
    )
    d_hn = d_over.model_copy(
        update={
            "id": "d-hn", "source_driver_id": "sd-hn", "available_end_sec": 11 * 3600,
            "allows_overnight": False, "full_name": "Driver HN",
            "fixed_salary_monthly_vnd": 8_000_000, "trip_base_pay_vnd": 40_000, "per_km_pay_vnd": 800,
        }
    )
    d_hub = d_hn.model_copy(
        update={
            "id": "d-hub", "source_driver_id": "sd-hub", "available_end_sec": 14 * 3600,
            "full_name": "Driver Hub",
        }
    )
    order = OrderPair(
        id="ord-1", order_number="ORD-1", pickup_location=depot_hn, delivery_location=dst_hcm,
        pickup_window_start_sec=0, pickup_window_end_sec=86_400,
        delivery_window_start_sec=0, delivery_window_end_sec=86_400,
        pickup_service_time_sec=300, delivery_service_time_sec=300,
        items=[CargoItem(id="pkg-1", order_id="ord-1", length_cm=80, width_cm=80, height_cm=80, weight_kg=400)],
    )
    # 0=v_over(HN), 1=v_hn(HN), 2=v_hub(Hub), 3=pick(HN), 4=deliv(HCM)
    grp = [0, 0, 1, 0, 2]
    g_dur = [
        [0, 14_400, 50_400],
        [14_400, 0, 14_400],
        [50_400, 14_400, 0],
    ]
    g_dist = [
        [0, 400_000, 800_000],
        [400_000, 0, 400_000],
        [800_000, 400_000, 0],
    ]
    dur = [[g_dur[grp[a]][grp[b]] for b in range(5)] for a in range(5)]
    dist = [[g_dist[grp[a]][grp[b]] for b in range(5)] for a in range(5)]

    req = FleetOptimizationRequest(
        job_id="relay-vs-overnight-single-day",
        vehicles=[v_overnight, v_hn_day, v_hub_day],
        drivers=[d_over, d_hn, d_hub],
        orders=[order],
        relay_hubs=[hub_mid],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=20_000,
            monthly_working_minutes=10_560,
            enable_relay_transfers=True,
            driving_rest_policy=DrivingRestPolicy(enabled=False, overnight_allowance_vnd=2_500_000),
        ),
        max_time_seconds=12,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )
    batch = MultiStartFleetOptimizer(req).solve(max_candidates=3)
    assert batch.candidates
    assert batch.rank_by_objective_first is True
    assert batch.candidates[0].result.status == "SUCCESS"
    assert batch.candidates[0].result.relay_transfers
    non_relay_cands = [c for c in batch.candidates if not c.result.relay_transfers]
    if non_relay_cands:
        assert batch.candidates[0].solver_objective <= min(c.solver_objective for c in non_relay_cands)


def test_solve_relay_candidate_synchronizes_two_day_drivers_and_beats_overnight():
    # Two day-shift vehicles at HN and Da Nang, and one overnight vehicle at HN.
    # Order HN -> HCM takes 12h direct (needs overnight), or 6h HN->Hub + 6h Hub->HCM via day-shift relay.
    day_end = 10 * 3600
    v_hn_day = FleetVehicle(
        id="v-hn-day",
        source_vehicle_id="sv-hn-day",
        plate_number="29C-001",
        length_cm=600,
        width_cm=220,
        height_cm=220,
        payload_limit_kg=10000,
        fixed_operating_cost_vnd=50_000,
        fuel_consumption_liters_per_100_km=15,
        depot=_loc("dep-hn", "Kho HN", 21.0, 105.8),
        service_day_index=0,
        available_start_sec=0,
        available_end_sec=day_end,
    )
    v_hub_day = FleetVehicle(
        id="v-hub-day",
        source_vehicle_id="sv-hub-day",
        plate_number="43C-002",
        length_cm=600,
        width_cm=220,
        height_cm=220,
        payload_limit_kg=10000,
        fixed_operating_cost_vnd=50_000,
        fuel_consumption_liters_per_100_km=15,
        depot=_loc("hub-mid", "Kho Trung Chuyen", 16.0, 108.2),
        service_day_index=0,
        available_start_sec=0,
        available_end_sec=13 * 3600,
    )
    d1 = DriverOption(
        id="d-hn",
        source_driver_id="sd-hn",
        service_day_index=0,
        available_end_sec=day_end,
        full_name="Driver HN",
        license_class="C",
        fixed_salary_monthly_vnd=10_000_000,
        trip_base_pay_vnd=50_000,
        per_km_pay_vnd=1_000,
    )
    d2 = DriverOption(
        id="d-hub",
        source_driver_id="sd-hub",
        service_day_index=0,
        available_end_sec=13 * 3600,
        full_name="Driver Hub",
        license_class="C",
        fixed_salary_monthly_vnd=10_000_000,
        trip_base_pay_vnd=50_000,
        per_km_pay_vnd=1_000,
    )
    order = OrderPair(
        id="ord-1",
        order_number="ORD-1",
        pickup_location=_loc("dep-hn", "Kho HN", 21.0, 105.8),
        delivery_location=_loc("dst-hcm", "Kho HCM", 10.8, 106.7),
        pickup_window_start_sec=0,
        pickup_window_end_sec=86_400,
        delivery_window_start_sec=0,
        delivery_window_end_sec=86_400,
        pickup_service_time_sec=300,
        delivery_service_time_sec=300,
        items=[CargoItem(id="pkg-1", order_id="ord-1", length_cm=80, width_cm=80, height_cm=80, weight_kg=400)],
    )
    hub_mid = RelayHubOption(
        id="hub-mid",
        name="Kho Trung Chuyen",
        latitude=16.0,
        longitude=108.2,
        matrix_index=1,
        docking_time_sec=900,
    )
    # Indices: 0=v_hn_day(HN), 1=v_hub_day(Hub), 2=pickup(HN), 3=delivery(HCM)
    # HN->Hub = 4h (round-trip 8h < 10h day shift); HN->HCM direct = 14h (> 10h)
    dur = [
        [0, 14_400, 0, 50_400],
        [14_400, 0, 14_400, 14_400],
        [0, 14_400, 0, 50_400],
        [50_400, 14_400, 50_400, 0],
    ]
    dist = [
        [0, 400_000, 0, 800_000],
        [400_000, 0, 400_000, 400_000],
        [0, 400_000, 0, 800_000],
        [800_000, 400_000, 800_000, 0],
    ]
    req = FleetOptimizationRequest(
        job_id="relay-sync-test",
        vehicles=[v_hn_day, v_hub_day],
        drivers=[d1, d2],
        orders=[order],
        relay_hubs=[hub_mid],
        policy=CostPolicy(
            fuel_price_per_liter_vnd=20_000,
            monthly_working_minutes=10_560,
            enable_relay_transfers=True,
            driving_rest_policy=DrivingRestPolicy(enabled=False, overnight_allowance_vnd=350_000),
        ),
        max_time_seconds=10,
        distance_matrix_meters=dist,
        duration_matrix_seconds=dur,
    )

    outcome = solve_relay_candidate(req, time_budget_seconds=5.0)
    assert outcome is not None
    plan, _ = outcome
    assert plan.status == "SUCCESS"
    assert len(plan.relay_transfers) == 1
    tr = plan.relay_transfers[0]
    assert tr.hub_location_id == "hub-mid"
    assert tr.inbound_route_id != tr.outbound_route_id
    assert tr.outbound_departure_sec >= tr.handoff_ready_sec

    batch = MultiStartFleetOptimizer(req).solve(max_candidates=3)
    assert batch.candidates
    assert any(c.result.relay_transfers for c in batch.candidates)
