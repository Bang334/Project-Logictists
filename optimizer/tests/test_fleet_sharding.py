from collections import Counter

from app.fleet_sharding import (
    partition_fleet_into_corridor_shards,
    should_shard_fleet_request,
)
from app.models import FleetOptimizationRequest, LocationPoint
from app.multi_start import MultiStartFleetOptimizer
from app.rolling_candidate_selector import compute_fleet_scaled_rolling_caps
from test_benchmark_contract import comparison_request


def _build_large_multi_corridor_request(
    *,
    physical_crews: int,
    order_count: int,
    items_per_order: int = 2,
    days: int = 1,
    rolling_next_dispatch_sec: int | None = 86_400,
    with_end_depot: bool = False,
) -> FleetOptimizationRequest:
    base = comparison_request()
    veh_tpl = base.vehicles[0]
    drv_tpl = base.drivers[0]
    ord_tpl = base.orders[0]
    item_tpl = ord_tpl.items[0]

    hubs = [
        LocationPoint(id="wh-hn", source_location_id="wh-hn", warehouse_location_id="wh-hn", name="Kho Ha Noi", latitude=21.03, longitude=105.85),
        LocationPoint(id="wh-dad", source_location_id="wh-dad", warehouse_location_id="wh-dad", name="Kho Da Nang", latitude=16.05, longitude=108.20),
        LocationPoint(id="wh-nt", source_location_id="wh-nt", warehouse_location_id="wh-nt", name="Kho Nha Trang", latitude=12.24, longitude=109.19),
        LocationPoint(id="wh-hcm", source_location_id="wh-hcm", warehouse_location_id="wh-hcm", name="Kho TP.HCM", latitude=10.89, longitude=106.75),
        LocationPoint(id="wh-ct", source_location_id="wh-ct", warehouse_location_id="wh-ct", name="Kho Can Tho", latitude=10.03, longitude=105.78),
    ]
    extra_end = LocationPoint(
        id="end:wh-hp",
        source_location_id="wh-hp-end",
        warehouse_location_id="wh-hp-end",
        name="Bai Do Hai Phong",
        latitude=20.85,
        longitude=106.68,
    )

    coords = [*hubs, extra_end]
    coord_index_by_id = {pt.id: idx for idx, pt in enumerate(coords)}

    dist_unique = [
        [0.0 if i == j else 120_000.0 * abs(i - j) for j in range(len(coords))]
        for i in range(len(coords))
    ]
    dur_unique = [
        [0.0 if i == j else 5_400.0 * abs(i - j) for j in range(len(coords))]
        for i in range(len(coords))
    ]

    vehicles = []
    drivers = []
    node_indexes = []
    for day in range(days):
        day_start = day * 86_400
        day_end = day_start + 43_200
        for c in range(physical_crews):
            depot = hubs[c % len(hubs)]
            phys_vid = f"veh-{c + 1}"
            phys_did = f"drv-{c + 1}"
            end_loc = extra_end if (with_end_depot and c == 0) else None
            vehicles.append(
                veh_tpl.model_copy(update={
                    "id": f"{phys_vid}::day:{day}",
                    "source_vehicle_id": phys_vid,
                    "plate_number": f"29H-{10000 + c}",
                    "depot": depot,
                    "end_depot": end_loc,
                    "return_to_depot": end_loc is None,
                    "service_day_index": day,
                    "available_start_sec": day_start,
                    "available_end_sec": day_end,
                    "payload_limit_kg": 8_000.0,
                    "length_cm": 620.0,
                    "width_cm": 235.0,
                    "height_cm": 230.0,
                })
            )
            drivers.append(
                drv_tpl.model_copy(update={
                    "id": f"{phys_did}::day:{day}",
                    "source_driver_id": phys_did,
                    "full_name": f"Tai Xe {c + 1}",
                    "license_class": "C",
                    "service_day_index": day,
                    "available_end_sec": day_end,
                })
            )
            node_indexes.append(coord_index_by_id[depot.id])

    corridor_pairs = [
        (hubs[0], hubs[1]),
        (hubs[1], hubs[0]),
        (hubs[2], hubs[3]),
        (hubs[3], hubs[2]),
        (hubs[3], hubs[4]),
        (hubs[4], hubs[3]),
    ]
    orders = []
    for idx in range(order_count):
        p_loc, d_loc = corridor_pairs[idx % len(corridor_pairs)]
        oid = f"ord-{idx + 1}"
        # Make first two orders split parts of one source order to test split-group atomicity
        src_id = "ord-split-root" if idx in (0, 1) else None
        if idx in (0, 1):
            p_loc, d_loc = hubs[0], hubs[1]
        items = [
            item_tpl.model_copy(update={
                "id": f"{oid}-pkg-{k + 1}",
                "order_id": oid,
                "length_cm": 60.0,
                "width_cm": 50.0,
                "height_cm": 45.0,
                "weight_kg": 80.0,
            })
            for k in range(items_per_order)
        ]
        orders.append(
            ord_tpl.model_copy(update={
                "id": oid,
                "source_order_id": src_id,
                "split_group_id": src_id,
                "source_order_number": "ORD-SPLIT-ROOT" if src_id else None,
                "order_number": f"ORD-{idx + 1:04d}",
                "ordered_at_sec": idx * 5,
                "pickup_location": p_loc,
                "delivery_location": d_loc,
                "pickup_window_start_sec": 0,
                "pickup_window_end_sec": 43_200 * days,
                "delivery_window_start_sec": 0,
                "delivery_window_end_sec": 86_400 * (days + 1),
                "pickup_service_time_sec": 300,
                "delivery_service_time_sec": 300,
                "package_contract_version": "1",
                "items": items,
            })
        )
        node_indexes.append(coord_index_by_id[p_loc.id])
        node_indexes.append(coord_index_by_id[d_loc.id])

    if with_end_depot:
        node_indexes.append(coord_index_by_id[extra_end.id])
    else:
        dist_unique = [row[:-1] for row in dist_unique[:-1]]
        dur_unique = [row[:-1] for row in dur_unique[:-1]]

    return FleetOptimizationRequest.model_validate({
        "job_id": "test-large-sharding",
        "vehicles": vehicles,
        "drivers": drivers,
        "orders": orders,
        "policy": base.policy.model_copy(update={"max_routes_per_day": 1_500}),
        "max_time_seconds": 25,
        "search_time_seconds": 15,
        "rolling_next_dispatch_sec": rolling_next_dispatch_sec,
        "rolling_required_order_ids": [f"ord-{i + 1}" for i in range(min(620, order_count)) if i not in (0, 1)],
        "distance_matrix_meters": dist_unique,
        "duration_matrix_seconds": dur_unique,
        "matrix_node_indexes": tuple(node_indexes),
    })


def test_fleet_scaled_caps_preserve_small_fleets_and_scale_500_vehicle_fleets():
    # <= 50 crews (e.g. 48-crew schedule demo): preserves exact 500 / 132*17 caps
    small_order_cap, small_pkg_cap = compute_fleet_scaled_rolling_caps(
        matched_crew_count=48,
        estimated_order_count=200,
        required_order_count=0,
        effective_search_seconds=132,
        candidate_multiplier=3.0,
    )
    assert small_order_cap == 500
    assert small_pkg_cap == 132 * 17

    # 500 crews: scales 10x up to 5,000 orders and 22,440 packages
    large_order_cap, large_pkg_cap = compute_fleet_scaled_rolling_caps(
        matched_crew_count=500,
        estimated_order_count=1_200,
        required_order_count=0,
        effective_search_seconds=132,
        candidate_multiplier=3.0,
    )
    assert large_order_cap == 3_600
    assert large_pkg_cap == 132 * 17 * 10


def test_partition_500_vehicles_800_orders_preserves_disjoint_resources_backhauls_and_end_depots():
    req = _build_large_multi_corridor_request(
        physical_crews=500,
        order_count=800,
        days=2,
        with_end_depot=True,
    )
    assert len(req.rolling_required_order_ids) > 500
    assert req.policy.max_routes_per_day == 1_500
    assert should_shard_fleet_request(req) is True

    shards = partition_fleet_into_corridor_shards(
        req,
        per_shard_max_time=12,
        per_shard_search_time=8,
    )
    assert len(shards) >= 4

    seen_phys_vehs: set[str] = set()
    seen_phys_drvs: set[str] = set()
    seen_orders: list[str] = []
    split_part_shards: set[int] = set()

    for idx, shard in enumerate(shards):
        s_vehs = {v.source_vehicle_id or v.id for v in shard.vehicles}
        s_drvs = {d.source_driver_id or d.id for d in shard.drivers}
        assert seen_phys_vehs.isdisjoint(s_vehs), "Physical vehicle duplicated across shards!"
        assert seen_phys_drvs.isdisjoint(s_drvs), "Physical driver duplicated across shards!"
        # Both day 0 and day 1 slots of every physical vehicle stay in the same shard
        veh_slot_counts = Counter(v.source_vehicle_id or v.id for v in shard.vehicles)
        assert all(cnt == 2 for cnt in veh_slot_counts.values())
        seen_phys_vehs.update(s_vehs)
        seen_phys_drvs.update(s_drvs)

        for order in shard.orders:
            seen_orders.append(order.id)
            if order.source_order_id == "ord-split-root":
                split_part_shards.add(idx)

    assert len(seen_phys_vehs) == 500
    assert len(seen_phys_drvs) == 500
    assert sorted(seen_orders) == sorted(o.id for o in req.orders)
    assert len(split_part_shards) == 1, "Split parts of the same source order must stay in one shard"


def test_sharded_multistart_solve_serves_large_fleet_with_valid_3d_routes():
    req = _build_large_multi_corridor_request(
        physical_crews=80,
        order_count=340,
        items_per_order=2,
        days=1,
        rolling_next_dispatch_sec=86_400,
    ).model_copy(update={
        "rolling_required_order_ids": ["ord-3", "ord-4"],
        "max_time_seconds": 16,
        "search_time_seconds": 10,
    })
    assert should_shard_fleet_request(req) is True

    opt = MultiStartFleetOptimizer(req, _allow_process_pool=False)
    batch = opt.solve(max_candidates=2)

    assert batch.candidates, f"Expected sharded candidates, got diagnostics={batch.diagnostics}"
    best = batch.candidates[0].result
    assert any("Phân mảnh hành lang" in d for d in batch.diagnostics)
    assert len(best.routes) > 0
    assert all(r.spatial_validation is not None and r.spatial_validation.is_valid for r in best.routes)

    used_vehs = [r.vehicle_id for r in best.routes]
    used_drvs = [r.driver_id for r in best.routes if r.driver_id]
    assert len(used_vehs) == len(set(used_vehs))
    assert len(used_drvs) == len(set(used_drvs))

    delivered_ids = {
        stop.allocation_id or stop.order_id
        for r in best.routes
        for stop in r.stops
        if stop.stop_type == "DELIVERY"
    }
    assert {"ord-3", "ord-4"}.issubset(delivered_ids)


def test_oversized_bidirectional_corridor_interleaves_outbound_and_return_across_shards():
    base = comparison_request()
    veh_tpl = base.vehicles[0]
    drv_tpl = base.drivers[0]
    ord_tpl = base.orders[0]
    item_tpl = ord_tpl.items[0]

    hub_hn = LocationPoint(id="wh-hn", source_location_id="wh-hn", warehouse_location_id="wh-hn", name="Kho Ha Noi", latitude=21.03, longitude=105.85)
    hub_dad = LocationPoint(id="wh-dad", source_location_id="wh-dad", warehouse_location_id="wh-dad", name="Kho Da Nang", latitude=16.05, longitude=108.20)
    dist_unique = [[0.0, 760_000.0], [760_000.0, 0.0]]
    dur_unique = [[0.0, 45_000.0], [45_000.0, 0.0]]

    vehicles = []
    drivers = []
    node_indexes = []
    for c in range(60):
        depot = hub_hn if c % 2 == 0 else hub_dad
        vehicles.append(veh_tpl.model_copy(update={
            "id": f"veh-{c + 1}::day:0",
            "source_vehicle_id": f"veh-{c + 1}",
            "depot": depot,
            "service_day_index": 0,
            "available_start_sec": 0,
            "available_end_sec": 43_200,
        }))
        drivers.append(drv_tpl.model_copy(update={
            "id": f"drv-{c + 1}::day:0",
            "source_driver_id": f"drv-{c + 1}",
            "license_class": "C",
            "service_day_index": 0,
            "available_end_sec": 43_200,
        }))
        node_indexes.append(0 if depot.id == hub_hn.id else 1)

    orders = []
    # 200 HN->DAD and 200 DAD->HN on one oversized corridor that must split across >= 2 shards
    for idx in range(400):
        is_outbound = idx < 200
        p_loc, d_loc = (hub_hn, hub_dad) if is_outbound else (hub_dad, hub_hn)
        oid = f"corr-{idx + 1}"
        orders.append(ord_tpl.model_copy(update={
            "id": oid,
            "source_order_id": None,
            "split_group_id": None,
            "order_number": f"CORR-{idx + 1:04d}",
            "ordered_at_sec": idx * 10,
            "pickup_location": p_loc,
            "delivery_location": d_loc,
            "items": [item_tpl.model_copy(update={"id": f"{oid}-pkg-1", "order_id": oid})],
        }))
        node_indexes.extend([0 if is_outbound else 1, 1 if is_outbound else 0])

    req = FleetOptimizationRequest.model_validate({
        "job_id": "test-bidir-interleave",
        "vehicles": vehicles,
        "drivers": drivers,
        "orders": orders,
        "policy": base.policy,
        "max_time_seconds": 20,
        "search_time_seconds": 12,
        "distance_matrix_meters": dist_unique,
        "duration_matrix_seconds": dur_unique,
        "matrix_node_indexes": tuple(node_indexes),
    })

    shards = partition_fleet_into_corridor_shards(req, per_shard_max_time=10, per_shard_search_time=6)
    assert len(shards) >= 2
    for shard in shards:
        dirs = {(o.pickup_location.id, o.delivery_location.id) for o in shard.orders}
        assert ("wh-hn", "wh-dad") in dirs and ("wh-dad", "wh-hn") in dirs, (
            f"Every shard of a split bidirectional corridor must keep both outbound & return loads, got {dirs}"
        )


def test_single_metro_hub_sharding_uses_angular_sweep_for_spatial_locality():
    base = comparison_request()
    veh_tpl = base.vehicles[0]
    drv_tpl = base.drivers[0]
    ord_tpl = base.orders[0]
    item_tpl = ord_tpl.items[0]

    # 4 metro quadrant points all within 15 min (900s <= 4,500s) of each other -> 1 single hub
    quadrants = [
        LocationPoint(id="q-ne", source_location_id="q-ne", warehouse_location_id="q-ne", name="NE", latitude=10.90, longitude=106.85),
        LocationPoint(id="q-nw", source_location_id="q-nw", warehouse_location_id="q-nw", name="NW", latitude=10.90, longitude=106.55),
        LocationPoint(id="q-sw", source_location_id="q-sw", warehouse_location_id="q-sw", name="SW", latitude=10.65, longitude=106.55),
        LocationPoint(id="q-se", source_location_id="q-se", warehouse_location_id="q-se", name="SE", latitude=10.65, longitude=106.85),
    ]
    dist_unique = [[0.0 if i == j else 12_000.0 for j in range(4)] for i in range(4)]
    dur_unique = [[0.0 if i == j else 900.0 for j in range(4)] for i in range(4)]

    vehicles = []
    drivers = []
    node_indexes = []
    for c in range(60):
        q_idx = c % 4
        vehicles.append(veh_tpl.model_copy(update={
            "id": f"mveh-{c + 1}::day:0",
            "source_vehicle_id": f"mveh-{c + 1}",
            "depot": quadrants[q_idx],
            "service_day_index": 0,
            "available_start_sec": 0,
            "available_end_sec": 43_200,
        }))
        drivers.append(drv_tpl.model_copy(update={
            "id": f"mdrv-{c + 1}::day:0",
            "source_driver_id": f"mdrv-{c + 1}",
            "license_class": "C",
            "service_day_index": 0,
            "available_end_sec": 43_200,
        }))
        node_indexes.append(q_idx)

    orders = []
    # Interleave timestamps across all 4 quadrants so time-based splitting would put all 4 quadrants into every shard
    for idx in range(400):
        q_idx = idx % 4
        oid = f"metro-{idx + 1}"
        orders.append(ord_tpl.model_copy(update={
            "id": oid,
            "source_order_id": None,
            "split_group_id": None,
            "order_number": f"MET-{idx + 1:04d}",
            "ordered_at_sec": idx * 5,
            "pickup_location": quadrants[q_idx],
            "delivery_location": quadrants[(q_idx + 1) % 4],
            "items": [item_tpl.model_copy(update={"id": f"{oid}-pkg-1", "order_id": oid})],
        }))
        node_indexes.extend([q_idx, (q_idx + 1) % 4])

    req = FleetOptimizationRequest.model_validate({
        "job_id": "test-metro-sweep",
        "vehicles": vehicles,
        "drivers": drivers,
        "orders": orders,
        "policy": base.policy,
        "max_time_seconds": 20,
        "search_time_seconds": 12,
        "distance_matrix_meters": dist_unique,
        "duration_matrix_seconds": dur_unique,
        "matrix_node_indexes": tuple(node_indexes),
    })

    shards = partition_fleet_into_corridor_shards(req, per_shard_max_time=10, per_shard_search_time=6)
    assert len(shards) >= 3
    # Angular sweep clusters quadrants spatially: at least one shard should contain at most 2 quadrants (not all 4)
    distinct_quadrant_counts = [len({o.pickup_location.id for o in shard.orders}) for shard in shards]
    assert min(distinct_quadrant_counts) <= 2, f"Expected spatially focused metro shards, got quadrant counts {distinct_quadrant_counts}"
