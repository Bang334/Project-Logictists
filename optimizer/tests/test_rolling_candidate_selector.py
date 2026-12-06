from collections import Counter
from time import monotonic

from app import schedule_demo
from app.models import CargoItem, CostPolicy, LocationPoint, OrderPair
from app.rolling_candidate_selector import select_rolling_dispatch_candidates
from app.search_policy import derive_search_policy
from test_benchmark_contract import comparison_request


def _make_order(
    base_order: OrderPair,
    order_id: str,
    pickup: LocationPoint,
    delivery: LocationPoint,
    *,
    ordered_at_sec: int,
    item_count: int,
    weight_per_item_kg: float = 100.0,
) -> OrderPair:
    template_item: CargoItem = base_order.items[0]
    items = [
        template_item.model_copy(update={
            'id': f'{order_id}-pkg-{idx + 1}',
            'order_id': order_id,
            'order_item_id': f'{order_id}-line-{idx + 1}',
            'weight_kg': weight_per_item_kg,
        })
        for idx in range(item_count)
    ]
    return base_order.model_copy(update={
        'id': order_id,
        'order_number': order_id.upper(),
        'source_order_id': None,
        'split_group_id': None,
        'ordered_at_sec': ordered_at_sec,
        'pickup_location': pickup,
        'delivery_location': delivery,
        'items': items,
    })


def test_corridor_selector_keeps_hubs_intact_and_pulls_closed_loop_backhaul():
    base = comparison_request()
    template = base.orders[0]
    hub_hn = LocationPoint(id='wh-hn', name='Kho Ha Noi', latitude=21.03, longitude=105.85)
    hub_dad = LocationPoint(id='wh-dad', name='Kho Da Nang', latitude=16.05, longitude=108.20)
    hub_hcm = LocationPoint(id='wh-hcm', name='Kho Song Than', latitude=10.89, longitude=106.75)
    hub_ct = LocationPoint(id='wh-ct', name='Kho Can Tho', latitude=10.03, longitude=105.78)

    veh_hn = base.vehicles[0].model_copy(update={'id': 'v-hn', 'depot': hub_hn, 'payload_limit_kg': 10_000})
    veh_dad = base.vehicles[0].model_copy(update={'id': 'v-dad', 'depot': hub_dad, 'payload_limit_kg': 10_000})
    veh_hcm = base.vehicles[0].model_copy(update={'id': 'v-hcm', 'depot': hub_hcm, 'payload_limit_kg': 10_000})
    matched_vehicles = [(0, veh_hn), (1, veh_dad), (2, veh_hcm)]

    # Interleaved timestamps across hubs: blind FIFO at 20 pkgs would cut every hub mid-way,
    # whereas Whole-Hub Bundling keeps HN + DAD intact (16 pkgs) and pulls the HCM->DAD backhaul (4 pkgs) = 20 pkgs!
    orders = [
        _make_order(template, 'hn-1', hub_hn, hub_dad, ordered_at_sec=100, item_count=5),
        _make_order(template, 'dad-1', hub_dad, hub_hcm, ordered_at_sec=110, item_count=5),
        _make_order(template, 'hcm-local-1', hub_hcm, hub_ct, ordered_at_sec=120, item_count=8),
        _make_order(template, 'hn-2', hub_hn, hub_dad, ordered_at_sec=130, item_count=3),
        _make_order(template, 'dad-2', hub_dad, hub_hn, ordered_at_sec=140, item_count=3),
        _make_order(template, 'hcm-local-2', hub_hcm, hub_ct, ordered_at_sec=150, item_count=6),
        _make_order(template, 'hcm-backhaul-dad', hub_hcm, hub_dad, ordered_at_sec=160, item_count=4),
    ]
    node_coords = [
        veh_hn.depot, veh_dad.depot, veh_hcm.depot,
        *(pt for order in orders for pt in (order.pickup_location, order.delivery_location)),
    ]
    durations = [
        [0.0 if a.id == b.id else 20_000.0 for b in node_coords]
        for a in node_coords
    ]
    indexes = {order.id: 3 + 2 * idx for idx, order in enumerate(orders)}

    selected = select_rolling_dispatch_candidates(
        orders,
        set(),
        matched_vehicles,
        durations,
        indexes,
        base.policy,
        next_dispatch_sec=86_400,
        package_cap=20,
        order_cap=10,
    )
    selected_ids = [order.id for order in selected]
    assert sum(len(order.items) for order in selected) == 20
    # Whole HN & DAD hubs are admitted completely, HCM local orders defer intact, and HCM->DAD backhaul is pulled!
    assert selected_ids == ['hn-1', 'dad-1', 'hn-2', 'dad-2', 'hcm-backhaul-dad']


def test_corridor_selector_prioritizes_urgent_sla_and_heavy_anchors_when_splitting_lane():
    base = comparison_request()
    template = base.orders[0]
    hub_a = LocationPoint(id='wh-a', name='Kho A', latitude=21.0, longitude=105.8)
    hub_b = LocationPoint(id='wh-b', name='Kho B', latitude=10.8, longitude=106.7)
    veh_a = base.vehicles[0].model_copy(update={'id': 'v-a', 'depot': hub_a, 'payload_limit_kg': 10_000})

    orders = [
        _make_order(template, 'small-early', hub_a, hub_b, ordered_at_sec=0, item_count=2),
        _make_order(template, 'heavy-anchor', hub_b, hub_a, ordered_at_sec=100, item_count=8, weight_per_item_kg=250),
        _make_order(template, 'tiny-filler', hub_b, hub_a, ordered_at_sec=90, item_count=1, weight_per_item_kg=50),
        _make_order(template, 'sla-urgent', hub_b, hub_a, ordered_at_sec=-10 * 86_400, item_count=3),
    ]
    node_coords = [veh_a.depot, *(pt for order in orders for pt in (order.pickup_location, order.delivery_location))]
    durations = [[0.0 if a.id == b.id else 18_000.0 for b in node_coords] for a in node_coords]
    indexes = {order.id: 1 + 2 * idx for idx, order in enumerate(orders)}
    strict_policy: CostPolicy = base.policy.model_copy(update={
        'delivery_grace_days': 3,
        'late_delivery_penalty_mode': 'FIXED_PER_DAY',
        'late_delivery_penalty_value': 100_000,
    })

    selected = select_rolling_dispatch_candidates(
        orders,
        set(),
        [(0, veh_a)],
        durations,
        indexes,
        strict_policy,
        next_dispatch_sec=86_400,
        package_cap=13,
        order_cap=10,
    )
    chosen = {order.id for order in selected}
    # Urgent SLA (3) + Hub A (2) + Heavy Anchor backhaul (8) = 13 pkgs; tiny-filler (1 pkg) waits for active insertion!
    assert chosen == {'sla-urgent', 'small-early', 'heavy-anchor'}


def test_demo_day1_opens_full_320_when_budget_allows_and_bundles_hubs_at_1750_cap():
    replay = schedule_demo.load_replay()
    base = replay.request
    indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}

    full_day1 = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(max_time_seconds=200, search_time_seconds=132),
        monotonic() + 200,
    )
    bundled_1750 = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(max_time_seconds=150, search_time_seconds=103),
        monotonic() + 150,
    )
    auto_180 = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(max_time_seconds=180, search_time_seconds=None),
        monotonic() + 180,
    )
    auto_600 = schedule_demo._daily_request(
        replay, 1, (), base.orders, indexes, set(),
        schedule_demo.DemoSolverSettings(max_time_seconds=600, search_time_seconds=None),
        monotonic() + 600,
    )

    assert full_day1 is not None and bundled_1750 is not None and auto_180 is not None and auto_600 is not None
    # Standard 132s budget admits all 320 Day-1 orders (2,167 pkgs <= 2,244 cap) without artificial 282 truncation
    assert len(full_day1.orders) == 320
    assert sum(len(o.items) for o in full_day1.orders) == 2_167

    # 103s budget (~1,751 pkg cap) keeps major opened hubs 100% intact instead of slicing every warehouse
    assert sum(len(o.items) for o in bundled_1750.orders) <= 103 * 17
    assert sum(len(o.items) for o in auto_180.orders) <= 113 * 17
    day1_waiting = [o for o in base.orders if o.ordered_at_sec < schedule_demo.shift_end(1)]
    waiting_by_wh = Counter(o.pickup_location.name for o in day1_waiting)
    selected_by_wh = Counter(o.pickup_location.name for o in bundled_1750.orders)
    for major_wh in (
        'Kho Chi Nhánh Nha Trang - Khánh Hòa — KCN Suối Dầu, Cam Lâm, Khánh Hòa',
        'Kho Chi Nhánh Đà Nẵng - Hòa Cầm — KCN Hòa Cầm, Cẩm Lệ, Đà Nẵng',
        'Kho Chi Nhánh Hà Nội - Long Biên — KCN Sài Đồng B, Long Biên, Hà Nội',
    ):
        assert selected_by_wh[major_wh] == waiting_by_wh[major_wh]

    # Ceiling-only mode (search_time_seconds=None) derives ~63% of ceiling, leaving ~37% for CP-SAT & Polish
    policy_180 = derive_search_policy(auto_180)
    policy_600 = derive_search_policy(auto_600)
    assert 112 <= policy_180.time_budget_seconds <= 113
    assert 377 <= policy_600.time_budget_seconds <= 378


def test_corridor_selector_keeps_age_order_on_short_lanes_and_guards_expiring_pickup_windows():
    base = comparison_request()
    template = base.orders[0]
    hub_a = LocationPoint(id='wh-a', name='Kho A', latitude=21.0, longitude=105.8)
    hub_b = LocationPoint(id='wh-b', name='Kho B', latitude=20.4, longitude=106.1)
    hub_c = LocationPoint(id='wh-c', name='Kho C', latitude=20.8, longitude=106.7)
    veh_a = base.vehicles[0].model_copy(
        update={'id': 'v-a', 'depot': hub_a, 'available_start_sec': 21_600, 'available_end_sec': 79_200, 'payload_limit_kg': 10_000}
    )

    orders = [
        _make_order(template, 'hub-a-seed', hub_a, hub_c, ordered_at_sec=10, item_count=2),
        _make_order(template, 'day2-only', hub_b, hub_c, ordered_at_sec=15, item_count=1).model_copy(
            update={'pickup_window_start_sec': 111_600, 'pickup_window_end_sec': 140_000}
        ),
        _make_order(template, 'short-oldest-small', hub_b, hub_c, ordered_at_sec=20, item_count=1),
        _make_order(template, 'short-newer-heavy', hub_b, hub_c, ordered_at_sec=200, item_count=2),
        _make_order(template, 'expiring-day1-pickup', hub_b, hub_c, ordered_at_sec=500, item_count=2).model_copy(
            update={'pickup_window_start_sec': 25_200, 'pickup_window_end_sec': 64_800}
        ),
    ]
    node_coords = [veh_a.depot, *(pt for order in orders for pt in (order.pickup_location, order.delivery_location))]
    # Short intra-shift lane (<= 4h = 14,400s): 7,200s direct drive; both 1-pkg and 2-pkg orders fit package_cap=6
    durations = [[0.0 if a.id == b.id else 7_200.0 for b in node_coords] for a in node_coords]
    indexes = {order.id: 1 + 2 * idx for idx, order in enumerate(orders)}

    selected = select_rolling_dispatch_candidates(
        orders,
        set(),
        [(0, veh_a)],
        durations,
        indexes,
        base.policy,
        next_dispatch_sec=115_200,
        package_cap=6,
        order_cap=3,
    )
    selected_ids = [order.id for order in selected]
    # day2-only is skipped for Day 1; expiring-day1-pickup is rescued; short lane keeps oldest-small (1 pkg) over newer-heavy (2 pkgs)!
    assert selected_ids == ['hub-a-seed', 'short-oldest-small', 'expiring-day1-pickup']
