"""Regression tests for tight-fit vehicle selection, fallback, and cache reuse in order splitting."""

from app import request_preprocessor
from app.models import (
    CargoItem,
    CostPolicy,
    DriverOption,
    FleetOptimizationRequest,
    FleetVehicle,
    LocationPoint,
    OrderPair,
)
from app.request_preprocessor import split_orders_within_deadline


def _build_split_request(
    *,
    vehicle_specs: list[tuple[str, float, float, float, float]],
    item_specs: list[tuple[str, float, float, float, float]],
    allowed_orientations: list[str] | None = None,
    duplicate_orders: int = 1,
) -> FleetOptimizationRequest:
    depot = LocationPoint(id="depot", name="Kho Trung Tam", latitude=10.8, longitude=106.6)
    pickup = LocationPoint(id="wh-p", name="Kho Lay", latitude=10.81, longitude=106.61)
    delivery = LocationPoint(id="wh-d", name="Kho Giao", latitude=10.85, longitude=106.65)

    vehicles = [
        FleetVehicle(
            id=vid,
            source_vehicle_id=vid,
            plate_number=f"51C-{idx:04d}",
            length_cm=l_cm,
            width_cm=w_cm,
            height_cm=h_cm,
            payload_limit_kg=payload_kg,
            available_start_sec=0,
            available_end_sec=43_200,
            depot=depot,
            fuel_consumption_liters_per_100_km=15.0,
            fixed_operating_cost_vnd=300_000,
        )
        for idx, (vid, payload_kg, l_cm, w_cm, h_cm) in enumerate(vehicle_specs, start=1)
    ]
    drivers = [
        DriverOption(
            id=f"drv-{idx}",
            source_driver_id=f"drv-{idx}",
            full_name=f"Tai Xe {idx}",
            license_class="C",
            fixed_salary_monthly_vnd=12_000_000,
            trip_base_pay_vnd=150_000,
            per_km_pay_vnd=1_000,
            available_end_sec=43_200,
        )
        for idx in range(1, len(vehicles) + 1)
    ]

    orders = []
    for o_idx in range(duplicate_orders):
        oid = f"ord-{o_idx + 1}"
        items = [
            CargoItem(
                id=f"{oid}-{iid}",
                order_id=oid,
                customer_id=f"cust-{o_idx + 1}",
                length_cm=l_cm,
                width_cm=w_cm,
                height_cm=h_cm,
                weight_kg=kg,
                allowed_orientations=allowed_orientations,
            )
            for iid, kg, l_cm, w_cm, h_cm in item_specs
        ]
        orders.append(
            OrderPair(
                id=oid,
                order_number=f"ORD-{o_idx + 1:03d}",
                pickup_location=pickup,
                delivery_location=delivery,
                items=items,
                pickup_window_start_sec=0,
                pickup_window_end_sec=28_800,
                delivery_window_start_sec=0,
                delivery_window_end_sec=43_200,
                pickup_service_time_sec=300,
                delivery_service_time_sec=300,
                order_value_vnd=10_000_000,
                package_contract_version="1",
            )
        )

    n_nodes = len(vehicles) + 2 * len(orders)
    return FleetOptimizationRequest(
        job_id="test-split-strategy",
        vehicles=vehicles,
        drivers=drivers,
        orders=orders,
        policy=CostPolicy(
            fuel_price_per_liter_vnd=22_000,
            monthly_working_minutes=12_480,
        ),
        distance_matrix_meters=[[0.0 if i == j else 25_000.0 for j in range(n_nodes)] for i in range(n_nodes)],
        duration_matrix_seconds=[[0.0 if i == j else 1_800.0 for j in range(n_nodes)] for i in range(n_nodes)],
    )


def test_k2_tight_fit_picks_10t_and_8t_preserving_9t_and_opening_allowed_vehicles():
    # 18T order (6x2T + 6x1T), fleet = [10T, 9T, 8T, 3T] -> should split 10T + 8T (skipping 3T, preserving 9T)
    req = _build_split_request(
        vehicle_specs=[
            ("v-10t", 10_000, 600, 220, 220),
            ("v-9t", 9_000, 580, 220, 220),
            ("v-8t", 8_000, 560, 220, 220),
            ("v-3t", 3_000, 400, 180, 180),
        ],
        item_specs=[
            *[(f"heavy-{i}", 2_000, 100, 100, 90) for i in range(6)],
            *[(f"light-{i}", 1_000, 100, 100, 90) for i in range(6)],
        ],
    )

    outcome = split_orders_within_deadline(req)
    assert outcome.split_order_count == 1
    assert outcome.unchecked_order_count == 0
    parts = outcome.request.orders
    assert len(parts) == 2

    part_weights = sorted(sum(it.weight_kg for it in p.items) for p in parts)
    assert part_weights == [8_000.0, 10_000.0]

    part_8t = min(parts, key=lambda p: sum(it.weight_kg for it in p.items))
    assert part_8t.allowed_source_vehicle_ids is not None
    assert "v-8t" in part_8t.allowed_source_vehicle_ids
    assert "v-9t" in part_8t.allowed_source_vehicle_ids
    assert "v-10t" in part_8t.allowed_source_vehicle_ids
    assert "v-3t" not in part_8t.allowed_source_vehicle_ids


def test_k3_minimum_excess_picks_three_8t_vehicles_preserving_10t_truck():
    # 24T order (12x2T), fleet = [10T, 8T, 8T, 8T] -> minimum excess picks 8T + 8T + 8T (0T excess), keeping 10T free!
    req = _build_split_request(
        vehicle_specs=[
            ("v-10t", 10_000, 620, 230, 220),
            ("v-8t-a", 8_000, 560, 220, 220),
            ("v-8t-b", 8_000, 560, 220, 220),
            ("v-8t-c", 8_000, 560, 220, 220),
        ],
        item_specs=[(f"box-{i}", 2_000, 100, 100, 90) for i in range(12)],
    )

    outcome = split_orders_within_deadline(req)
    assert outcome.split_order_count == 1
    parts = outcome.request.orders
    assert len(parts) == 3
    assert sorted(sum(it.weight_kg for it in p.items) for p in parts) == [8_000.0, 8_000.0, 8_000.0]
    for part in parts:
        assert part.allowed_source_vehicle_ids is not None
        assert {"v-8t-a", "v-8t-b", "v-8t-c", "v-10t"}.issubset(set(part.allowed_source_vehicle_ids))


def test_k3_mixed_fleet_picks_10t_8t_6t_with_zero_excess_preserving_9t():
    # 24T order (12x2T), fleet = [10T, 9T, 8T, 6T, 3T] -> picks 10T + 8T + 6T = 24T (0 excess), leaving 9T free!
    req = _build_split_request(
        vehicle_specs=[
            ("v-10t", 10_000, 620, 230, 220),
            ("v-9t", 9_000, 590, 220, 220),
            ("v-8t", 8_000, 560, 220, 220),
            ("v-6t", 6_000, 500, 210, 210),
            ("v-3t", 3_000, 400, 180, 180),
        ],
        item_specs=[(f"box-{i}", 2_000, 100, 100, 90) for i in range(12)],
    )

    outcome = split_orders_within_deadline(req)
    assert outcome.split_order_count == 1
    parts = outcome.request.orders
    assert len(parts) == 3
    assert sorted(sum(it.weight_kg for it in p.items) for p in parts) == [6_000.0, 8_000.0, 10_000.0]
    part_6t = min(parts, key=lambda p: sum(it.weight_kg for it in p.items))
    assert part_6t.allowed_source_vehicle_ids is not None
    assert "v-6t" in part_6t.allowed_source_vehicle_ids


def test_tight_combo_falls_back_gracefully_when_discrete_item_weights_require_larger_truck():
    # 18T order made of 6 indivisible 3T items: 10T holds at most 3x3T=9T, leaving 9T > 8T!
    # Minimum-excess (10T + 8T) cannot hold 9T + 9T, so splitter must fall back cleanly to 10T + 9T.
    req = _build_split_request(
        vehicle_specs=[
            ("v-10t", 10_000, 620, 230, 220),
            ("v-9t", 9_000, 590, 220, 220),
            ("v-8t", 8_000, 560, 220, 220),
        ],
        item_specs=[(f"block-{i}", 3_000, 110, 100, 90) for i in range(6)],
    )

    outcome = split_orders_within_deadline(req)
    assert outcome.split_order_count == 1
    parts = outcome.request.orders
    assert len(parts) == 2
    assert sorted(sum(it.weight_kg for it in p.items) for p in parts) == [9_000.0, 9_000.0]
    for part in parts:
        assert part.allowed_source_vehicle_ids is not None
        assert set(part.allowed_source_vehicle_ids) == {"v-10t", "v-9t"}


def test_fit_cache_shares_results_across_identical_orders_with_distinct_ids(monkeypatch):
    # Explicit allowed_orientations bypasses shelf fast-path so validate_stop_actions runs;
    # 30 identical orders with different order_id/customer_id must reuse fit_cache and call validator only ONCE!
    req = _build_split_request(
        vehicle_specs=[
            ("v-10t-a", 10_000, 300, 200, 200),
            ("v-10t-b", 10_000, 300, 200, 200),
        ],
        item_specs=[
            ("p1", 500, 100, 100, 70),
            ("p2", 500, 100, 100, 70),
            ("p3", 500, 100, 100, 70),
        ],
        allowed_orientations=["LWH", "WLH"],
        duplicate_orders=30,
    )

    calls = 0
    real_validate = request_preprocessor.validate_stop_actions

    def counting_validate(*args, **kwargs):
        nonlocal calls
        calls += 1
        return real_validate(*args, **kwargs)

    monkeypatch.setattr(request_preprocessor, "validate_stop_actions", counting_validate)
    outcome = split_orders_within_deadline(req)
    assert outcome.split_order_count == 0
    assert outcome.unchecked_order_count == 0
    assert calls == 1, f"Expected 1 cached 3D validation across 30 identical orders, got {calls}"
