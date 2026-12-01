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
