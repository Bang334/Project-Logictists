"""Plan the isolated 500-order demo and keep daily versions in JSON files."""

import gzip
import inspect
import json
import logging
import math
import os
import shutil
from random import Random
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from functools import lru_cache
from hashlib import sha256
from itertools import count
from pathlib import Path
from threading import BoundedSemaphore, Event, Lock, local
from time import monotonic
from types import SimpleNamespace
from typing import Any, Callable, Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, HTTPException
from pydantic import Field, ValidationError, model_validator

from .inprogress_evaluator import _build_placed_nodes, _try_place_unpicked_items, _try_unload_stop_items
from .interprovincial import (
    DriverRestState,
    ScheduledTimelineResult,
    apply_driver_rest_credit,
    earliest_work_service,
    align_service_after_night_rest,
    check_cross_day_resource_conflicts,
    extract_wait_daily_rest_breaks,
    is_driver_compatible_with_vehicle,
    is_order_compatible_with_vehicle_and_warehouses,
    location_identity,
    published_driving_intervals,
    resolve_rest_policy_limits,
    resolve_vehicle_end_location,
    resolve_vehicle_end_node_index,
    route_stops_have_cargo_conflict,
    schedule_route_timeline,
    WEEK_SEC,
    calendar_week_origin,
    route_driving_reservation,
    simulate_driving_leg,
)
from .models import (
    CargoItem,
    CostPolicy,
    DemoStackingPolicy,
    DriverOption,
    DrivingRestPolicy,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    FleetVehicle,
    FloorState,
    LocationPoint,
    OptimizedRoute,
    OrderPair,
    PlacedItem,
    PlacedOnboardItem,
    PlanningObjectiveBreakdown,
    RestBreakRecord,
    RouteCostBreakdown,
    RouteTimelineSegment,
    ScheduledStop,
    StopAction,
    StrictContractModel,
    VehicleFloor,
)
from .multi_start import MultiStartFleetOptimizer
from .demo_workload import (
    DemoWorkload,
    balanced_demo_plan_index,
    economy_demo_plan_index,
    measure_demo_workload,
)
from .planning_objective import apply_planning_objective, operational_late_penalty_for_stops, plan_objective_first_key
from .request_preprocessor import balanced_package_groups, split_orders_within_deadline, volume_cm3
from .rolling_crew_selection import CrewBudget, select_by_crew_work
from .interprovincial import build_vehicle_end_node_indices
from .rolling_candidate_selector import (
    HARD_MAX_ROLLING_PACKAGES,
    compute_fleet_scaled_rolling_caps,
    select_rolling_dispatch_candidates,
)
from .route_costing import bind_request_grace_context, build_route_cost_breakdown, calculate_late_delivery_penalty
from .route_timeline import build_route_timeline, schedule_segments
from .convergence import DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS, StopMode, StopReason
from .search_policy import derive_search_seconds_from_ceiling
from .schedule_demo_transfers import (
    DemoTransferHandoff,
    price_demo_routes,
    normalize_transfer_placed_items,
    refine_plan_with_transfers,
    strip_transfer_item_suffix,
)
from .spatial_validator import SpatialValidator
from .stacking_unequal import _PlacedNode, validate_unequal_stacked_stops

router = APIRouter(prefix='/demo/driver-schedule', tags=['Driver schedule demo'])
DAY = 86_400
LAST_DISPATCH_DAY = 7
TEMPLATES = {
    'MOI-01': 'ORD-DAD-005',
    'MOI-02': 'STRESS-DAD-20261118-O-023',
    'MOI-03': 'STRESS-DAD-20261118-O-009',
    'MOI-04': 'STRESS-DAD-20261118-O-015',
    'MOI-05': 'ORD-DAD-005',
}
DEMO_NEW_ORDER_CODES = tuple(f'DEMO-{i:02d}' for i in range(1, 11))
_SOLVER_SLOTS = BoundedSemaphore(2)
_INITIAL_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix='schedule-demo')
_REPLAN_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix='schedule-demo-replan')
_JOB_LOCK = Lock()
_LOG = logging.getLogger(__name__)
DEFAULT_DATASET_ID = '500'
CASES_DIR = Path(__file__).resolve().parents[1] / 'benchmarks/cases'
DEFAULT_REPLAY = CASES_DIR / 'schedule_demo_500_replay.json.gz'
SOURCE_ORDERS = CASES_DIR / 'deploy_500_orders.json'


@dataclass(frozen=True)
class DemoDatasetSpec:
    dataset_id: str
    label: str
    orders_path: Path
    replay_path: Path | None
    expected_orders: int
    expected_packages: int
    plan_release_batches: bool = False


DATASETS: dict[str, DemoDatasetSpec] = {
    '500': DemoDatasetSpec(
        dataset_id='500',
        label='Bộ 500 đơn toàn quốc (87 kho · 47 tài xế)',
        orders_path=SOURCE_ORDERS,
        replay_path=DEFAULT_REPLAY,
        expected_orders=500,
        expected_packages=2542,
    ),
    '200': DemoDatasetSpec(
        dataset_id='200',
        label='Bộ 200 đơn · 30 kho (17 xe/tài xế · hoàn thành ~5 ngày)',
        orders_path=CASES_DIR / 'deploy_200_orders.json',
        replay_path=CASES_DIR / 'schedule_demo_200_replay.json.gz',
        expected_orders=200,
        expected_packages=800,
    ),
    'rolling_500_20_30': DemoDatasetSpec(
        dataset_id='rolling_500_20_30',
        label='Bộ 500 đơn · 20 kho (30 xe/tài xế · 7 ngày cuốn chiếu)',
        orders_path=CASES_DIR / 'rolling_500_orders_20_warehouses_30_crews.json',
        replay_path=None,
        expected_orders=500,
        expected_packages=2542,
    ),
    'lk200': DemoDatasetSpec(
        dataset_id='lk200',
        label='Bộ liên kho 200 đơn · 38 kho · 24 xe và 24 tài xế',
        orders_path=CASES_DIR / 'lk200.json',
        replay_path=None,
        expected_orders=200,
        expected_packages=600,
    ),
}

DB_SNAPSHOT_DATASETS: dict[str, DemoDatasetSpec] = {
    'rolling_100_10_8': DemoDatasetSpec(
        dataset_id='rolling_100_10_8',
        label='Bộ 120 đơn · 10 kho · 8 xe/tài xế',
        orders_path=CASES_DIR / 'rolling_100_orders_10_warehouses_8_crews.json',
        replay_path=None,
        expected_orders=120,
        expected_packages=410,
        plan_release_batches=False,
    ),
}


def shift_start(day: int) -> int:
    return (day - 1) * DAY + 8 * 3600


def shift_end(day: int) -> int:
    return (day - 1) * DAY + 17 * 3600


class ReplayStop(StrictContractModel):
    location_name: str
    stop_type: Literal['PICKUP', 'DELIVERY']
    order_id: str
    arrival_time_sec: int
    departure_time_sec: int
    items_loaded: list[str]
    items_unloaded: list[str]
    placed_items: list[PlacedItem] = Field(default_factory=list)
    allocation_id: str | None = None
    transfer_role: Literal['HANDOFF_OUT', 'HANDOFF_IN'] | None = None
    latitude: float | None = None
    longitude: float | None = None


class DemoCandidateCost(StrictContractModel):
    base_fuel_cost_vnd: int
    load_fuel_surcharge_vnd: int
    vehicle_fixed_cost_vnd: int
    driver_fixed_salary_allocation_vnd: int
    driver_trip_pay_vnd: int
    overtime_pay_vnd: int = 0
    toll_cost_vnd: int
    overnight_allowance_vnd: int
    cargo_holding_cost_vnd: int
    late_delivery_penalty_vnd: int
    transfer_fee_vnd: int = 0
    split_fee_vnd: int = 0


_BASE_COST_FIELDS = (
    'base_fuel_cost_vnd',
    'load_fuel_surcharge_vnd',
    'vehicle_fixed_cost_vnd',
    'driver_fixed_salary_allocation_vnd',
    'driver_trip_pay_vnd',
    'toll_cost_vnd',
    'overnight_allowance_vnd',
    'cargo_holding_cost_vnd',
    'late_delivery_penalty_vnd',
)


def _route_cost_to_demo_cost(cost) -> DemoCandidateCost | None:
    if cost is None:
        return None
    values = {field: int(getattr(cost, field)) for field in _BASE_COST_FIELDS}
    split_fee = int(getattr(cost, 'split_fee_vnd', 0) or 0)
    explicit_transfer = getattr(cost, 'transfer_fee_vnd', None)
    if explicit_transfer is not None:
        transfer_fee = int(explicit_transfer)
    else:
        transfer_fee = max(0, int(cost.total_cost_vnd) - sum(values.values()) - split_fee)
    # The demo sums individual rows, so expose overtime separately here.
    overtime = getattr(cost, 'overtime_pay_vnd', 0)
    values['driver_trip_pay_vnd'] -= overtime
    return DemoCandidateCost(**values, overtime_pay_vnd=overtime,
                             transfer_fee_vnd=transfer_fee, split_fee_vnd=split_fee)


class ReplayRoute(StrictContractModel):
    route_id: str
    vehicle_id: str
    driver_id: str
    service_day_index: int = -1
    start_time_sec: int
    end_time_sec: int
    end_location: LocationPoint | None = None
    total_driving_sec: int
    mandatory_rest_sec: int = 0
    rest_breaks: list[RestBreakRecord] = Field(default_factory=list)
    timeline: list[RouteTimelineSegment] = Field(default_factory=list)
    stops: list[ReplayStop]
    total_distance_meters: int | None = None
    cost_vnd: int | None = None
    cost_breakdown: DemoCandidateCost | None = None

    @model_validator(mode='after')
    def fill_service_day_index(self):
        if self.service_day_index < 0:
            self.service_day_index = self.start_time_sec // DAY
        return self


def _has_transfer_stop(route: ReplayRoute) -> bool:
    return any(stop.transfer_role is not None for stop in route.stops)


class DemoScheduleOrder(StrictContractModel):
    id: str
    code: str
    destination: str
    window_start_sec: int
    window_end_sec: int
    package_count: int
    total_weight_kg: float | None = None
    is_new: bool


class DemoNewPackage(StrictContractModel):
    id: str
    description: str
    length_cm: float
    width_cm: float
    height_cm: float
    weight_kg: float


class DemoNewOrder(DemoScheduleOrder):
    pickup: str
    packages: list[DemoNewPackage]


class DemoScheduleDriver(StrictContractModel):
    id: str
    name: str


class DemoDelivery(StrictContractModel):
    order_id: str
    at_sec: int
    finished_sec: int
    package_count: int


class DemoStop(StrictContractModel):
    stop_type: Literal['PICKUP', 'DELIVERY']
    order_id: str
    location_name: str
    at_sec: int
    finished_sec: int
    package_count: int
    latitude: float | None = None
    longitude: float | None = None
    transfer_role: Literal['HANDOFF_OUT', 'HANDOFF_IN'] | None = None


class DemoPackingView(StrictContractModel):
    length_cm: float
    width_cm: float
    height_cm: float
    max_top_load_percent: int | None = None
    steps: list[FloorState]


class DemoShift(StrictContractModel):
    id: str
    driver_id: str
    start_sec: int
    end_sec: int
    end_location: LocationPoint | None = None
    packing: DemoPackingView | None = None
    total_driving_sec: int = 0
    mandatory_rest_sec: int = 0
    rest_breaks: list[RestBreakRecord] = Field(default_factory=list)
    timeline: list[RouteTimelineSegment] = Field(default_factory=list)
    total_distance_meters: int | None = None
    cost_vnd: int | None = None
    cost_breakdown: DemoCandidateCost | None = None
    vehicle_plate: str | None = None
    depot_name: str | None = None
    depot_latitude: float | None = None
    depot_longitude: float | None = None
    stops: list[DemoStop] = Field(default_factory=list)
    deliveries: list[DemoDelivery]
    locked: bool
    onboard_count: int


class DemoSchedulePlan(StrictContractModel):
    shifts: list[DemoShift]
    handoffs: list[DemoTransferHandoff] = Field(default_factory=list)
    min_inter_trip_rest_sec: int = 0


class DemoScheduleResult(StrictContractModel):
    day: int
    snapshot_id: UUID | None
    dataset_id: str = DEFAULT_DATASET_ID
    dataset_name: str
    package_count: int
    replan_candidate_count: int
    drivers: list[DemoScheduleDriver]
    orders: list[DemoScheduleOrder]
    catalog: list[DemoScheduleOrder]
    demo_new_orders: list[DemoNewOrder] = Field(default_factory=list)
    plan: DemoSchedulePlan
    completed_order_ids: list[str]
    daily_dispatch: bool = False
    pending_order_ids: list[str] = Field(default_factory=list)
    dispatch_status: Literal['TIMEOUT', 'NO_COMPLETE_PLAN', 'NO_AVAILABLE_CREW'] | None = None


class DemoSolverSettings(StrictContractModel):
    stop_mode: StopMode = 'CONVERGENCE'
    max_time_seconds: int = Field(default=DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS, ge=5, le=86400, strict=True)
    search_time_seconds: int | None = Field(default=None, ge=1, le=3600, strict=True)
    safety_limit_seconds: int | None = Field(default=None, ge=5, le=86400, strict=True)
    hybrid_seed_count: int = Field(default=0, ge=0, le=20, strict=True)
    early_stop_patience: int = Field(default=0, ge=0, le=1000, strict=True)
    convergence_min_cycles: int | None = Field(default=None, ge=1, le=100, strict=True)
    convergence_patience: int | None = Field(default=None, ge=1, le=100, strict=True)
    convergence_patience_seconds: float | None = Field(default=None, ge=1.0, le=3600.0)
    convergence_min_delta: float | None = Field(default=None, ge=0.0, le=0.5)
    convergence_max_restarts: int | None = Field(default=None, ge=0, le=20, strict=True)
    planning_mode: Literal['ECONOMY', 'BALANCED'] = 'ECONOMY'

    def effective_safety_limit_seconds(self) -> int:
        return int(self.safety_limit_seconds if self.safety_limit_seconds is not None else self.max_time_seconds)

    def request_fields(self, max_time_seconds: int) -> dict[str, int | float | str | None]:
        bounded_safety = min(self.effective_safety_limit_seconds(), max_time_seconds)
        fields: dict[str, int | float | str | None] = {
            'stop_mode': self.stop_mode,
            'max_time_seconds': max_time_seconds,
            'search_time_seconds': (min(self.search_time_seconds, max_time_seconds)
                                    if self.search_time_seconds is not None else None),
            'safety_limit_seconds': bounded_safety,
            'hybrid_seed_count': self.hybrid_seed_count,
            'early_stop_patience': self.early_stop_patience,
            'convergence_min_cycles': self.convergence_min_cycles,
            'convergence_patience': self.convergence_patience,
            'convergence_min_delta': self.convergence_min_delta,
            'convergence_max_restarts': self.convergence_max_restarts,
            'planning_mode': self.planning_mode,
        }
        if self.convergence_patience_seconds is not None:
            fields['convergence_patience_seconds'] = float(self.convergence_patience_seconds)
        return fields


class DemoReplanRequest(StrictContractModel):
    day: int = Field(ge=2, le=LAST_DISPATCH_DAY, strict=True)
    previous_snapshot_id: UUID
    owner_id: str = Field(min_length=1, max_length=128)
    added_order_ids: list[str] = Field(max_length=len(TEMPLATES) + len(DEMO_NEW_ORDER_CODES))
    solver_settings: DemoSolverSettings | None = None
    dataset_id: str | None = None
    source_job_id: UUID | None = None

    @model_validator(mode='after')
    def supported_orders(self):
        supported = set(TEMPLATES)
        if self.day == 2:
            supported.update(DEMO_NEW_ORDER_CODES)
        if len(set(self.added_order_ids)) != len(self.added_order_ids) or set(self.added_order_ids) - supported:
            raise ValueError('Chọn mã đơn phát sinh hợp lệ và không trùng nhau')
        return self


class DemoAddition(StrictContractModel):
    day: int = Field(ge=2, le=LAST_DISPATCH_DAY)
    code: str
    source_index: int | None = Field(default=None, ge=0)
    cargo_profile: Literal['SOURCE', 'VARIED_3D'] = 'SOURCE'

    @classmethod
    def for_request(cls, day: int, code: str, source_index: int | None = None) -> 'DemoAddition':
        return cls(day=day, code=code, source_index=source_index,
                   cargo_profile='VARIED_3D' if code in DEMO_NEW_ORDER_CODES else 'SOURCE')


class DemoSnapshot(StrictContractModel):
    replay_version: str
    owner_id: str
    day: int
    additions: tuple[DemoAddition, ...]
    routes: tuple[ReplayRoute, ...]
    handoffs: tuple[DemoTransferHandoff, ...] = ()
    replan_candidate_count: int = 0
    applied: bool = True
    daily_dispatch: bool = False
    rolling_seed_id: UUID | None = None
    rolling_job_id: UUID | None = None
    dispatch_status: Literal['TIMEOUT', 'NO_COMPLETE_PLAN', 'NO_AVAILABLE_CREW'] | None = None


@dataclass(frozen=True)
class Replay:
    request: FleetOptimizationRequest
    template_indexes: dict[str, int]
    branch: str
    version: str
    dataset_id: str = DEFAULT_DATASET_ID
    dataset_name: str = SOURCE_ORDERS.name
    service_windows: tuple[tuple[int, int], ...] = ()
    live_order_ids: frozenset[str] | None = None

    def window(self, day: int) -> tuple[int, int]:
        if not self.service_windows:
            return shift_start(day), shift_end(day)
        index = min(day, len(self.service_windows)) - 1
        offset = (day - 1 - index) * DAY
        start, end = self.service_windows[index]
        return start + offset, end + offset

    def addition_index(self, addition: DemoAddition) -> int:
        # Older snapshots used the ordinal both for the order and its matrix nodes.
        return addition.source_index if addition.source_index is not None else self.template_index(addition.code)

    def template_index(self, code: str) -> int:
        if code in DEMO_NEW_ORDER_CODES:
            ordinal = DEMO_NEW_ORDER_CODES.index(code)
            count = len(self.request.orders)
            return ordinal * count // len(DEMO_NEW_ORDER_CODES) if count >= len(DEMO_NEW_ORDER_CODES) else ordinal % count
        return self.template_indexes[code]


def verify_manifest(
    routes: tuple[ReplayRoute, ...],
    orders: list[OrderPair],
    handoffs: tuple[DemoTransferHandoff, ...] = (),
) -> None:
    expected = Counter((order.id, package.id) for order in orders for package in order.items)
    pickups = Counter(
        (stop.order_id, package)
        for route in routes
        for stop in route.stops
        if stop.transfer_role != 'HANDOFF_IN'
        for package in stop.items_loaded
    )
    deliveries = Counter(
        (stop.order_id, package)
        for route in routes
        for stop in route.stops
        if stop.transfer_role != 'HANDOFF_OUT'
        for package in stop.items_unloaded
    )
    if expected != pickups or expected != deliveries:
        raise ValueError('Replay manifest does not match the solver request')
    if handoffs:
        expected_handoffs = Counter((h.order_id, pid) for h in handoffs for pid in h.package_ids)
        drops = Counter(
            (stop.order_id, package)
            for route in routes
            for stop in route.stops
            if stop.transfer_role == 'HANDOFF_OUT'
            for package in stop.items_unloaded
        )
        loads = Counter(
            (stop.order_id, package)
            for route in routes
            for stop in route.stops
            if stop.transfer_role == 'HANDOFF_IN'
            for package in stop.items_loaded
        )
        if drops != expected_handoffs or loads != expected_handoffs:
            raise ValueError('Transfer handoff manifest does not match route stops')


def planned_order_ids(routes: tuple[ReplayRoute, ...] | list[ReplayRoute]) -> set[str]:
    return {
        stop.order_id
        for route in routes
        for stop in route.stops
        if stop.items_unloaded and stop.transfer_role != 'HANDOFF_OUT'
    }


@lru_cache(maxsize=8)
def load_replay(dataset_id: str = DEFAULT_DATASET_ID) -> Replay:
    spec = DATASETS.get(dataset_id) or DB_SNAPSHOT_DATASETS.get(dataset_id)
    if spec is None:
        raise HTTPException(400, f'Không hỗ trợ bộ dữ liệu demo "{dataset_id}".')
    orders_path = spec.orders_path
    try:
        source = json.loads(orders_path.read_text(encoding='utf-8-sig'))
        if spec.replay_path is not None:
            filename = (
                Path(os.environ.get('TMS_SCHEDULE_DEMO_REPLAY', str(spec.replay_path)))
                if dataset_id == DEFAULT_DATASET_ID
                else spec.replay_path
            )
            with gzip.open(filename, 'rt', encoding='utf-8') as stream:
                data = json.load(stream)
            source_by_id = {order['id']: order for order in source['orders']}
            for order in data['request']['orders']:
                row = source_by_id.get(order['id'])
                if row is None or {**row, 'ordered_at_sec': order['ordered_at_sec']} != order:
                    raise ValueError('The saved plan and the order file use different orders')
            # Keep the matrix's row order while taking the order facts and release
            # times directly from the source file, independent of any old plan.
            raw_request = dict(data['request'])
            ordered_rows = [source_by_id[order['id']] for order in data['request']['orders']]
            version = sha256(filename.read_bytes() + orders_path.read_bytes()).hexdigest()
        else:
            raw_request = dict(source)
            ordered_rows = source['orders']
            version = sha256(orders_path.read_bytes()).hexdigest()
        request = FleetOptimizationRequest.model_validate({
            **raw_request,
            'job_id': f'schedule-demo-{dataset_id}',
            'orders': ordered_rows,
            'max_time_seconds': source['max_time_seconds'],
            'search_time_seconds': source.get('search_time_seconds'),
        })
        if len(request.orders) != spec.expected_orders or sum(len(order.items) for order in request.orders) != spec.expected_packages:
            raise ValueError('Unexpected replay size')
        order_index_by_number = {order.order_number: index for index, order in enumerate(request.orders)}
        if all(source_number in order_index_by_number for source_number in TEMPLATES.values()):
            template_indexes = {code: order_index_by_number[source_number] for code, source_number in TEMPLATES.items()}
            pickup = request.orders[template_indexes[next(iter(TEMPLATES))]].pickup_location
            branches = {vehicle.crew_branch_id for vehicle in request.vehicles if vehicle.crew_branch_id and
                        (vehicle.depot.latitude, vehicle.depot.longitude) == (pickup.latitude, pickup.longitude)}
            if len(branches) != 1:
                raise ValueError('Missing crew branch for demo orders')
            branch = next(iter(branches))
        else:
            if spec.replay_path is not None:
                raise ValueError('Missing template orders for replay dataset')
            template_indexes = {}
            branch = ''
        return Replay(request, template_indexes, branch,
                      version,
                      dataset_id=spec.dataset_id, dataset_name=orders_path.name)
    except (OSError, KeyError, IndexError, StopIteration, TypeError, ValueError, ValidationError) as error:
        raise HTTPException(503, f'Không đọc được lịch gốc của bộ demo {spec.expected_orders} đơn.') from error


def _resolve_replay_for_snapshot(
    snapshot_id: UUID,
    owner_id: str,
    dataset_id: str | None = None,
    source_job_id: UUID | None = None,
) -> tuple[Replay, DemoSnapshot | None]:
    snapshot = _read_saved_snapshot(snapshot_id)
    if snapshot is not None and snapshot.rolling_seed_id:
        if snapshot.owner_id != owner_id or not snapshot.rolling_job_id or snapshot.rolling_job_id != source_job_id:
            raise HTTPException(404, 'Không tìm thấy lịch mô phỏng trong phạm vi nguồn đã chọn.')
        replay = _load_rolling_seed(snapshot.rolling_seed_id, owner_id)
        return replay, snapshot if snapshot.replay_version == replay.version else None
    if source_job_id is not None:
        raise HTTPException(404, 'Không tìm thấy lịch mô phỏng trong phạm vi nguồn đã chọn.')
    if dataset_id is not None:
        replay = load_replay(dataset_id)
        return replay, read_snapshot(snapshot_id, owner_id, replay)
    default_replay = load_replay(DEFAULT_DATASET_ID)
    saved = read_snapshot(snapshot_id, owner_id, default_replay)
    if saved is not None:
        return default_replay, saved
    for candidate_id in (*DATASETS, *DB_SNAPSHOT_DATASETS):
        if candidate_id == DEFAULT_DATASET_ID:
            continue
        candidate_replay = load_replay(candidate_id)
        candidate_saved = read_snapshot(snapshot_id, owner_id, candidate_replay)
        if candidate_saved is not None:
            return candidate_replay, candidate_saved
    return default_replay, None


def new_order(source: OrderPair, day: int, code: str, *, start_sec: int | None = None) -> OrderPair:
    order_id = f'N{day}-{code}'
    start = shift_start(day) if start_sec is None else start_sec
    if code == 'MOI-05':
        base_item = source.items[0]
        items = [
            base_item.model_copy(update={
                'id': f'{order_id}-kien-{index + 1}',
                'order_id': order_id,
                'order_item_id': f'{order_id}-dong-{index + 1}',
                'length_cm': 200.0,
                'width_cm': 110.0,
                'height_cm': 120.0,
                'weight_kg': 4200.0,
                'allow_upper_tier': False,
            })
            for index in range(4)
        ]
    else:
        items = [
            item.model_copy(update={
                'id': f'{order_id}-kien-{index + 1}',
                'order_id': order_id,
                'order_item_id': f'{order_id}-dong-{index + 1}',
            })
            for index, item in enumerate(source.items)
        ]
    return source.model_copy(update={
        'id': order_id, 'order_number': order_id, 'source_order_id': order_id, 'source_order_number': order_id,
        'ordered_at_sec': start, 'pickup_window_start_sec': max(source.pickup_window_start_sec, start),
        'delivery_window_start_sec': max(source.delivery_window_start_sec, start),
        'items': items,
    })


def _varied_demo_packages(source: OrderPair, code: str) -> list[CargoItem]:
    ordinal = DEMO_NEW_ORDER_CODES.index(code)
    # Sizes are in cm, weights in kg, and supported top load in grams.
    base = ('Thùng gỗ đế rộng', 165, 115, 48, 150, 60_000) if ordinal % 2 == 0 else (
        'Kiện dài đế phẳng', 235, 78, 40, 145, 60_000,
    )
    shapes = (
        base,
        ('Thùng vừa nắp phẳng', 96, 66, 34, 30, 18_000),
        ('Hộp carton nhỏ', 42, 32, 25, 9, 6_000),
        ('Thùng đứng', 72, 64, 76, 24, 12_000),
        ('Kiện thanh dài hẹp', 165, 36, 32, 22, 10_000),
        ('Hộp linh kiện nhẹ', 31, 26, 19, 4, 3_000),
        ('Thùng bẹt bản rộng', 110, 85, 25, 24, 16_000),
    )
    return [
        CargoItem(
            id=f'{code}-sample-{index}', order_id=source.id, customer_id=source.items[0].customer_id,
            description=label, length_cm=length, width_cm=width, height_cm=height,
            weight_kg=weight, max_top_load_g=top_load,
        )
        for index, (label, length, width, height, weight, top_load) in enumerate(
            shapes[:3 + ordinal % 5], start=1,
        )
    ]


def added_orders(replay: Replay, additions: tuple[DemoAddition, ...]) -> list[OrderPair]:
    orders = []
    for addition in additions:
        source = replay.request.orders[replay.addition_index(addition)]
        if addition.code in DEMO_NEW_ORDER_CODES:
            # Keep the old manifest when opening an already saved demo schedule.
            varied = addition.cargo_profile == 'VARIED_3D'
            packages = _varied_demo_packages(source, addition.code) if varied else source.items[:3]
            start, _ = replay.window(addition.day)
            _, end = replay.window(len(replay.service_windows) or LAST_DISPATCH_DAY)
            source = source.model_copy(update={
                'items': packages,
                'split_group_id': None,
                'order_value_vnd': source.order_value_vnd if varied else round(
                    source.order_value_vnd * len(packages) / len(source.items)
                ),
                'pickup_window_start_sec': start, 'pickup_window_end_sec': end,
                'delivery_window_start_sec': start, 'delivery_window_end_sec': end,
            })
            orders.append(new_order(source, addition.day, addition.code, start_sec=start))
        else:
            orders.append(new_order(source, addition.day, addition.code))
    return orders


def project_route(route: OptimizedRoute) -> ReplayRoute:
    step_states = route.spatial_validation.step_states if route.spatial_validation else []
    stops = []
    for index, stop in enumerate(route.stops):
        raw_placed = list(step_states[index].placed_items) if index < len(step_states) else []
        alloc = stop.allocation_id or ''
        transfer_role: Literal['HANDOFF_OUT', 'HANDOFF_IN'] | None = None
        if alloc.endswith('::transfer:in') and stop.stop_type == 'DELIVERY':
            transfer_role = 'HANDOFF_OUT'
        elif alloc.endswith('::transfer:out') and stop.stop_type == 'PICKUP':
            transfer_role = 'HANDOFF_IN'
        stops.append(ReplayStop(
            location_name=stop.location_name,
            stop_type=stop.stop_type,
            order_id=stop.order_id,
            arrival_time_sec=stop.arrival_time_sec,
            departure_time_sec=stop.departure_time_sec,
            items_loaded=[strip_transfer_item_suffix(pid) for pid in stop.items_loaded],
            items_unloaded=[strip_transfer_item_suffix(pid) for pid in stop.items_unloaded],
            placed_items=normalize_transfer_placed_items(raw_placed, stop.order_id),
            allocation_id=stop.allocation_id,
            transfer_role=transfer_role,
            latitude=stop.latitude,
            longitude=stop.longitude,
        ))
    timeline = route.timeline if route.timeline is not None else (build_route_timeline(route) or [])
    return ReplayRoute(
        route_id=route.route_id,
        vehicle_id=route.vehicle_id,
        driver_id=route.driver_id,
        service_day_index=route.service_day_index,
        start_time_sec=route.start_time_sec,
        end_time_sec=route.end_time_sec,
        end_location=route.end_location,
        total_driving_sec=route.total_driving_sec,
        mandatory_rest_sec=route.mandatory_rest_sec or sum(item.duration_sec for item in route.rest_breaks),
        rest_breaks=list(route.rest_breaks),
        timeline=list(timeline),
        stops=stops,
        total_distance_meters=int(round(route.total_distance_km * 1000)),
        cost_vnd=route.cost.total_cost_vnd if route.cost is not None else None,
        cost_breakdown=_route_cost_to_demo_cost(route.cost),
    )


def _vehicle_floor(vehicle) -> VehicleFloor:
    return VehicleFloor(
        id=vehicle.id,
        plate_number=vehicle.plate_number,
        length_cm=vehicle.length_cm,
        width_cm=vehicle.width_cm,
        height_cm=vehicle.height_cm,
        door_width_cm=vehicle.door_width_cm,
        payload_limit_kg=vehicle.payload_limit_kg,
    )


def _extract_onboard_nodes_after_prefix(
    route: ReplayRoute,
    prefix_len: int,
    vehicle,
    items_by_id: dict[str, CargoItem],
    stacking: DemoStackingPolicy | None,
) -> dict[str, _PlacedNode] | None:
    """Return exact frozen 3D placements of onboard cargo right after prefix_stops (never shifting cargo)."""
    prefix = route.stops[:prefix_len]
    onboard_ids = {p for s in prefix for p in s.items_loaded} - {p for s in prefix for p in s.items_unloaded}
    if not onboard_ids:
        return {}
    anchor_stop = prefix[-1]
    raw_placed = anchor_stop.placed_items
    if not raw_placed or {p.item_id for p in raw_placed} != onboard_ids:
        vf = _vehicle_floor(vehicle)
        validator = SpatialValidator(vf)
        actions = [
            StopAction(
                stop_id=f's-{i}',
                sequence=i + 1,
                stop_type=stop.stop_type,
                address=stop.location_name,
                items_to_load=[items_by_id[pid] for pid in stop.items_loaded],
                items_to_unload=list(stop.items_unloaded),
            )
            for i, stop in enumerate(route.stops)
        ]
        res = validate_unequal_stacked_stops(stacking, vf, actions, validator) if stacking else validator.validate_plan(actions)
        if not res.is_valid or len(res.step_states) < prefix_len:
            return None
        raw_placed = res.step_states[prefix_len - 1].placed_items
        if {p.item_id for p in raw_placed} != onboard_ids:
            return None
    entries = [
        PlacedOnboardItem(
            item=items_by_id[p.item_id],
            x=p.x,
            y=p.y,
            z=p.z,
            placed_length_cm=p.length_cm,
            placed_width_cm=p.width_cm,
            placed_height_cm=p.height_cm,
            support_item_id=p.support_item_id,
        )
        for p in raw_placed
        if p.item_id in items_by_id
    ]
    if len(entries) != len(onboard_ids):
        return None
    return _build_placed_nodes(entries)


def _validate_suffix_with_frozen_onboard(
    vehicle: VehicleFloor,
    stacking: DemoStackingPolicy | None,
    frozen_nodes: dict[str, _PlacedNode],
    suffix_stops: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]],
    items_by_id: dict[str, CargoItem],
    deadline: float | None = None,
    cost_policy: CostPolicy | None = None,
    preferred_placements: dict[str, PlacedItem] | None = None,
) -> tuple[bool, list[list[PlacedItem]]]:
    """Validate a post-A1 stop suffix without EVER shifting already-onboard 3D cargo."""
    vf = _vehicle_floor(vehicle)
    validator = SpatialValidator(vf)
    unload_step: dict[str, int] = {}
    for step_idx, (_, _, _, unloaded) in enumerate(suffix_stops, start=1):
        for pid in unloaded:
            unload_step[pid] = step_idx
    max_step = len(suffix_stops) + 1
    last_unload = max(unload_step.values(), default=max_step)

    def follow(step: int, current: dict[str, _PlacedNode]) -> list[list[PlacedItem]] | None:
        if deadline is not None and monotonic() >= deadline:
            return None
        if step == len(suffix_stops):
            return [] if not current else None
        stop_type, _, loaded, unloaded = suffix_stops[step]

        def advance(nodes: dict[str, _PlacedNode]) -> list[list[PlacedItem]] | None:
            placements = [node.placed for node in nodes.values()]
            future = follow(step + 1, nodes)
            return None if future is None else [placements, *future]

        if stop_type == 'PICKUP' and loaded:
            continuation = None

            def accepts(nodes: dict[str, _PlacedNode]) -> bool:
                nonlocal continuation
                continuation = advance(nodes)
                return continuation is not None

            _try_place_unpicked_items(
                validator, vf, stacking, current, [items_by_id[pid] for pid in loaded], unload_step,
                max_step, last_unload, deadline=deadline, accept_placement=accepts,
                preferred_placements=preferred_placements,
            )
            return continuation
        if stop_type == 'DELIVERY' and unloaded:
            ok, sequence, _ = _try_unload_stop_items(validator, current, unloaded, deadline=deadline)
            if not ok:
                return None
            current = dict(current)
            for pid in sequence:
                del current[pid]
        return advance(current)

    placements = follow(0, frozen_nodes)
    return (True, placements) if placements is not None else (False, [])


@dataclass(frozen=True)
class DemoRouteAnchor:
    stops: list[ReplayStop]
    node: int
    distance_meters: float
    state: DriverRestState
    rests: list[RestBreakRecord]
    stop_travel_secs: list[int] = field(default_factory=list)
    rest_sec: int = 0


def _scoped_order_map_for_stops(stops, base_order_by_id: dict[str, OrderPair]) -> dict[str, OrderPair]:
    """Scope split-order weights and values to the subset of items actually handled by one route."""
    route_items_by_order: dict[str, set[str]] = defaultdict(set)
    for stop in stops:
        if isinstance(stop, tuple):
            _, oid, loaded, unloaded = stop
        else:
            oid = stop.order_id
            loaded = stop.items_loaded
            unloaded = stop.items_unloaded
        route_items_by_order[oid].update(strip_transfer_item_suffix(pid) for pid in loaded)
        route_items_by_order[oid].update(strip_transfer_item_suffix(pid) for pid in unloaded)

    scoped: dict[str, OrderPair] = {}
    for oid, base_order in base_order_by_id.items():
        used_ids = route_items_by_order.get(oid)
        if not used_ids or len(used_ids) >= len(base_order.items):
            scoped[oid] = base_order
            continue
        subset = [item for item in base_order.items if item.id in used_ids]
        if not subset or len(subset) == len(base_order.items):
            scoped[oid] = base_order
            continue
        share = len(subset) / len(base_order.items)
        scoped[oid] = base_order.model_copy(update={
            'items': subset,
            'order_value_vnd': round(base_order.order_value_vnd * share),
        })
    return scoped


def _daily_work(timeline: list[RouteTimelineSegment]) -> Counter[int]:
    work: Counter[int] = Counter()
    for segment in timeline:
        if segment.type in ('DRIVE', 'SERVICE'):
            work[segment.start_time_sec // DAY] += segment.end_time_sec - segment.start_time_sec
    return work


def _overtime_seconds(timeline: list[RouteTimelineSegment], policy: DrivingRestPolicy | None) -> dict[int, int]:
    if not policy or not policy.max_daily_work_sec or not policy.max_overtime_minutes:
        return {}
    return {day: seconds - policy.max_daily_work_sec for day, seconds in _daily_work(timeline).items()
            if seconds > policy.max_daily_work_sec}


def _overtime_pay(seconds: int, monthly_pay: int, monthly_minutes: int) -> int:
    # 1.5 times the minute rate, rounded once to whole dong using actual elapsed time.
    divisor = 2 * 60 * monthly_minutes
    return (seconds * 3 * monthly_pay + divisor // 2) // divisor


def _read_route_anchor(request: FleetOptimizationRequest, route: ReplayRoute, prefix: list[ReplayStop],
                       vehicle_node: int, indexes: dict[str, int],
                       initial_weekly_driving_sec: int = 0) -> DemoRouteAnchor | None:
    policy = request.policy.driving_rest_policy
    state = DriverRestState(total_driving_sec=initial_weekly_driving_sec,
                            overtime_by_day=_overtime_seconds(route.timeline, policy))
    node, depart = vehicle_node, route.start_time_sec
    distance = 0.0
    rests = []
    rest_sec = 0
    stop_travel_secs = []
    for sequence, stop in enumerate(prefix):
        service_sec = stop.departure_time_sec - stop.arrival_time_sec
        if align_service_after_night_rest(stop.arrival_time_sec, service_sec, policy) != stop.arrival_time_sec:
            return None
        next_node = indexes[stop.order_id] + (stop.stop_type == 'DELIVERY')
        duration = request.duration_matrix_seconds[node][next_node]
        meters = request.distance_matrix_meters[node][next_node]
        if any(not math.isfinite(value) or value < 0 for value in (duration, meters)):
            return None
        arrival, leg_rest, breaks, state, error = simulate_driving_leg(depart, duration, state, policy, sequence)
        if error is not None or arrival > stop.arrival_time_sec + 1 or stop.departure_time_sec < stop.arrival_time_sec:
            return None
        wait_start = min(int(round(arrival)), stop.arrival_time_sec)
        wait_breaks = extract_wait_daily_rest_breaks(
            wait_start, stop.arrival_time_sec, policy, sequence,
        )
        wait_rest = sum(item.duration_sec for item in wait_breaks)
        if earliest_work_service(stop.arrival_time_sec, service_sec, state, policy) > stop.arrival_time_sec:
            return None
        apply_driver_rest_credit(state, max(0, stop.arrival_time_sec - math.ceil(arrival)),
                                 service_sec, policy, service_start=stop.arrival_time_sec)
        elapsed_without_rest = max(0, stop.arrival_time_sec - depart - leg_rest - wait_rest)
        stop_travel_secs.append(min(elapsed_without_rest, max(0, round(duration))))
        rest_sec += leg_rest + wait_rest
        rests.extend(breaks)
        rests.extend(wait_breaks)
        distance += meters
        node, depart = next_node, stop.departure_time_sec
    return DemoRouteAnchor(prefix, node, distance, state, rests, stop_travel_secs, rest_sec)


def _simulate_full_route(
    original: FleetOptimizationRequest,
    vehicle: FleetVehicle,
    vehicle_index: int,
    stop_specs: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]],
    order_by_id: dict[str, OrderPair],
    order_node_index_by_id: dict[str, int],
    initial_start_sec: int,
    initial_weekly_driving_sec: int = 0,
    *,
    anchor: DemoRouteAnchor | None = None,
    overtime_by_day: dict[int, int] | None = None,
) -> ScheduledTimelineResult:
    scoped_order_by_id = _scoped_order_map_for_stops(stop_specs, order_by_id)
    scheduled_inputs: list[ScheduledStop] = []
    onboard_weight = 0.0
    for seq, (stop_type, order_id, loaded, unloaded) in enumerate(stop_specs, start=1):
        order = scoped_order_by_id[order_id]
        loaded_ids, unloaded_ids = set(loaded), set(unloaded)
        onboard_weight += sum(item.weight_kg for item in order.items if item.id in loaded_ids)
        onboard_weight -= sum(item.weight_kg for item in order.items if item.id in unloaded_ids)
        loc = order.pickup_location if stop_type == 'PICKUP' else order.delivery_location
        scheduled_inputs.append(ScheduledStop(
            sequence=seq,
            location_id=loc.id,
            location_name=loc.name,
            latitude=loc.latitude,
            longitude=loc.longitude,
            stop_type=stop_type,
            order_id=order_id,
            arrival_time_sec=initial_start_sec,
            departure_time_sec=initial_start_sec,
            items_loaded=loaded,
            items_unloaded=unloaded,
            current_weight_kg=max(0.0, onboard_weight),
        ))

    def resolve_node(stop: ScheduledStop) -> int | None:
        base = order_node_index_by_id.get(stop.order_id)
        if base is None:
            return None
        return base + (0 if stop.stop_type == 'PICKUP' else 1)

    end_node = resolve_vehicle_end_node_index(original.vehicles, original.orders, vehicle_index, vehicle)
    if anchor is None or not anchor.stops:
        return schedule_route_timeline(
            vehicle=vehicle, vehicle_index=vehicle_index, stops=scheduled_inputs, order_by_id=scoped_order_by_id,
            distance_matrix=original.distance_matrix_meters, duration_matrix=original.duration_matrix_seconds,
            stop_node_resolver=resolve_node, end_node_index=end_node, rest_policy=original.policy.driving_rest_policy,
            apply_jit_start=False, initial_start_sec=initial_start_sec,
            initial_rest_state=DriverRestState(total_driving_sec=initial_weekly_driving_sec,
                                              overtime_by_day=overtime_by_day),
        )

    prefix_len = len(anchor.stops)
    prefix = [stop.model_copy(update={'arrival_time_sec': saved.arrival_time_sec,
                                      'departure_time_sec': saved.departure_time_sec,
                                      'travel_time_sec': anchor.stop_travel_secs[i] if i < len(anchor.stop_travel_secs) else 0})
              for i, (stop, saved) in enumerate(zip(scheduled_inputs[:prefix_len], anchor.stops, strict=True))]
    suffix = scheduled_inputs[prefix_len:]
    start = anchor.stops[-1].departure_time_sec
    if not suffix:
        travel = original.duration_matrix_seconds[anchor.node][end_node] if end_node is not None else 0
        meters = original.distance_matrix_meters[anchor.node][end_node] if end_node is not None else 0
        if any(not math.isfinite(value) or value < 0 for value in (travel, meters)):
            return ScheduledTimelineResult(False, 'Không có đường hợp lệ từ điểm đã khóa đến điểm kết thúc')
        arrival, rest, breaks, state, error = simulate_driving_leg(
            start, travel, anchor.state, original.policy.driving_rest_policy, prefix_len,
        )
        if error is not None or arrival > vehicle.available_end_sec:
            return ScheduledTimelineResult(False, error or 'Chặng về vượt thời gian khả dụng của xe')
        route_end = int(round(arrival))
        return_travel = min(max(0, route_end - start - rest), max(0, round(travel)) if end_node is not None else 0)
        sim = ScheduledTimelineResult(True, route_end_sec=route_end, return_travel_time_sec=return_travel,
                                      total_distance_meters=meters,
                                      total_driving_sec=state.total_driving_sec - anchor.state.total_driving_sec,
                                      mandatory_rest_sec=rest, rest_breaks=breaks)
    else:
        last_order = scoped_order_by_id[prefix[-1].order_id]
        anchor_location = last_order.pickup_location if prefix[-1].stop_type == 'PICKUP' else last_order.delivery_location
        sim = schedule_route_timeline(
            vehicle=vehicle, vehicle_index=anchor.node, stops=suffix, order_by_id=scoped_order_by_id,
            distance_matrix=original.distance_matrix_meters, duration_matrix=original.duration_matrix_seconds,
            stop_node_resolver=resolve_node, end_node_index=end_node, rest_policy=original.policy.driving_rest_policy,
            apply_jit_start=False, initial_start_sec=start, initial_rest_state=anchor.state,
            initial_location_key=location_identity(anchor_location),
            initial_delivered_split_groups=tuple(group for stop in prefix if stop.stop_type == 'DELIVERY'
                                                 and (group := scoped_order_by_id[stop.order_id].split_group_id)),
        )
    if sim.feasible:
        sim.scheduled_stops = prefix + [stop.model_copy(update={'sequence': i + prefix_len})
                                        for i, stop in enumerate(sim.scheduled_stops, 1)]
        sim.route_start_sec = initial_start_sec
        sim.total_distance_meters += anchor.distance_meters
        sim.total_driving_sec += anchor.state.total_driving_sec - initial_weekly_driving_sec
        sim.mandatory_rest_sec += anchor.rest_sec
        if suffix:
            sim.rest_breaks = [rest.model_copy(update={'leg_after_sequence': rest.leg_after_sequence + prefix_len})
                               for rest in sim.rest_breaks]
        sim.rest_breaks = anchor.rests + sim.rest_breaks
    return sim


def _build_sim_timeline(start_sec: int, sim: ScheduledTimelineResult) -> list[RouteTimelineSegment]:
    if not sim.feasible or not sim.scheduled_stops:
        return []
    return list(build_route_timeline(SimpleNamespace(
        start_time_sec=start_sec,
        end_time_sec=sim.route_end_sec,
        return_travel_time_sec=sim.return_travel_time_sec,
        rest_breaks=sim.rest_breaks,
        stops=sim.scheduled_stops,
    )) or [])


def _project_timeline(route: ReplayRoute, sim: ScheduledTimelineResult, prefix: list[ReplayStop],
                      placements: list[list[PlacedItem]]) -> ReplayRoute:
    stops = list(prefix)
    for stop, placed in zip(sim.scheduled_stops[len(prefix):], placements, strict=True):
        stops.append(ReplayStop(
            location_name=stop.location_name, stop_type=stop.stop_type, order_id=stop.order_id,
            arrival_time_sec=stop.arrival_time_sec, departure_time_sec=stop.departure_time_sec,
            items_loaded=stop.items_loaded, items_unloaded=stop.items_unloaded, placed_items=placed,
            latitude=stop.latitude, longitude=stop.longitude,
        ))
    return route.model_copy(update={
        'end_time_sec': sim.route_end_sec,
        'end_location': None,  # Resolve again from the vehicle or the new last stop.
        'total_driving_sec': sim.total_driving_sec,
        'mandatory_rest_sec': sim.mandatory_rest_sec or sum(item.duration_sec for item in sim.rest_breaks),
        'rest_breaks': list(sim.rest_breaks),
        'timeline': _build_sim_timeline(route.start_time_sec, sim),
        'stops': stops,
        'total_distance_meters': None,
        'cost_vnd': None,
        'cost_breakdown': None,
    })


def _locked_prefix_length(route: ReplayRoute, checkpoint: int) -> int:
    if route.start_time_sec >= checkpoint:
        return 0
    return min(len(route.stops), 1 + sum(stop.departure_time_sec <= checkpoint for stop in route.stops))


def _day_two_templates(replay: Replay, previous: DemoSnapshot) -> dict[str, int]:
    start, end = replay.window(2)
    orders = {order.id: order for order in replay.request.orders}

    def warehouse(point: LocationPoint) -> str | tuple[float, float]:
        # The generic location ID can be order-specific at the same warehouse.
        return point.warehouse_location_id or (point.latitude, point.longitude)

    templates = {}
    for index, order in enumerate(replay.request.orders):
        pair = warehouse(order.pickup_location), warehouse(order.delivery_location)
        templates.setdefault(pair, index)

    candidates: list[tuple[int, bool, bool, int, int, int]] = []
    for route in previous.routes:
        if _has_transfer_stop(route):
            continue
        locked = _locked_prefix_length(route, DAY)
        on_board: set[str] = set()
        visits = []
        for position, stop in enumerate(route.stops):
            on_board.difference_update(stop.items_unloaded)
            on_board.update(stop.items_loaded)
            order = orders.get(stop.order_id)
            if position < locked or stop.arrival_time_sec < start or order is None:
                continue
            point = order.pickup_location if stop.stop_type == 'PICKUP' else order.delivery_location
            key = warehouse(point)
            # Count the cargo leaving the warehouse after all local operations.
            if visits and visits[-1][0] == key:
                visits.pop()
            visits.append((key, stop.departure_time_sec, len(on_board), stop.stop_type == 'PICKUP'))

        first = {}
        for i, (key, *_) in enumerate(visits):
            first.setdefault(key, i)
        legs = []
        for i, (pickup, departure, count, loading) in enumerate(visits):
            if departure >= end:
                break
            for gap, (delivery, finish, *_) in enumerate(visits[i + 1:], 1):
                if finish > end:
                    break
                if pickup == delivery:
                    continue
                returning = first[delivery] < i
                # Only use a repeated visit for a real outbound load on the next leg.
                if (first[pickup] != i or first[delivery] != i + gap) and not (loading and gap == 1):
                    continue
                index = templates.get((pickup, delivery))
                if index is not None:
                    legs.append((gap, not returning, count, departure, index))

        # Give each trip a first choice before filling remaining slots. Package
        # count is a tie-breaker only. The solver still checks all constraints.
        seen: set[int] = set()
        for gap, outbound, count, departure, index in sorted(legs):
            if index not in seen:
                candidates.append((gap, bool(seen), outbound, count, departure, index))
                seen.add(index)

    choices = list(dict.fromkeys(index for *_, index in sorted(candidates)))
    if not choices:
        return {}
    return {code: choices[i % len(choices)] for i, code in enumerate(DEMO_NEW_ORDER_CODES)}


def _requested_additions(
    replay: Replay, previous: DemoSnapshot, day: int, codes: list[str] | tuple[str, ...],
) -> tuple[DemoAddition, ...]:
    # Resolve the full catalog before filtering so deselecting an order never
    # changes the endpoints shown for another one in the preview.
    sources = _day_two_templates(replay, previous) if previous.daily_dispatch and day == 2 else {}
    return tuple(DemoAddition.for_request(day, code, sources.get(code)) for code in codes)


def _demo_timeline_breakdown(request: FleetOptimizationRequest, vehicle: FleetVehicle, driver: DriverOption,
                        vehicle_index: int, sim: ScheduledTimelineResult, placements: list[list[PlacedItem]],
                        order_by_id: dict[str, OrderPair], indexes: dict[str, int]) -> RouteCostBreakdown:
    scoped_orders = _scoped_order_map_for_stops(sim.scheduled_stops, order_by_id)
    end_node = resolve_vehicle_end_node_index(request.vehicles, request.orders, vehicle_index, vehicle)
    cost = build_route_cost_breakdown(
        request, [], scoped_orders, vehicle, driver, sim.scheduled_stops,
        sim.total_distance_meters / 1000, (sim.route_end_sec - sim.route_start_sec) / 60,
        return_to_depot=end_node is not None, end_node_index=end_node, rest_breaks=sim.rest_breaks,
        node_lookup=({}, indexes, vehicle_index),
    )
    policy = request.policy.driving_rest_policy
    if policy and policy.max_overtime_minutes:
        extra = _overtime_seconds(_build_sim_timeline(sim.route_start_sec, sim), policy)
        pay = _overtime_pay(sum(extra.values()), driver.fixed_salary_monthly_vnd,
                            request.policy.monthly_working_minutes)
        cost.driver_trip_pay_vnd += pay
        cost.overtime_pay_vnd = pay
        cost.total_cost_vnd += pay
    return cost


def _demo_timeline_cost(request: FleetOptimizationRequest, vehicle: FleetVehicle, driver: DriverOption,
                        vehicle_index: int, sim: ScheduledTimelineResult, placements: list[list[PlacedItem]],
                        order_by_id: dict[str, OrderPair], indexes: dict[str, int]) -> int:
    return _demo_timeline_breakdown(request, vehicle, driver, vehicle_index, sim, placements,
                                    order_by_id, indexes).total_cost_vnd


def _profitable_overtime(
    base: FleetOptimizationRequest, routes: tuple[ReplayRoute, ...], checkpoint: int,
    orders: dict[str, OrderPair], indexes: dict[str, int],
) -> dict[str, tuple[ReplayRoute, ScheduledTimelineResult, RouteCostBreakdown]]:
    """Compare identical manifests after crew assignment, varying only work time."""
    policy = base.policy.driving_rest_policy
    if not policy or not policy.enabled or not policy.max_daily_work_sec or not policy.max_overtime_minutes:
        return {}
    bind_request_grace_context(base)
    vehicles = {v.id: (i, v) for i, v in enumerate(base.vehicles)}
    drivers = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
    result = {}
    current = list(routes)
    for pos, route in enumerate(routes):
        slot = vehicles.get(route.route_id)
        driver = drivers.get((route.driver_id, route.service_day_index))
        if (not slot or not driver or not driver.fixed_salary_monthly_vnd or not route.timeline
                or route.end_time_sec <= checkpoint or _has_transfer_stop(route)
                or any(s.order_id not in orders for s in route.stops)):
            continue
        i, vehicle = slot
        prefix = route.stops[:_locked_prefix_length(route, checkpoint)]
        if len(prefix) == len(route.stops):
            continue
        weekly = driver.initial_weekly_driving_sec
        anchor = _read_route_anchor(base, route, prefix, i, indexes, weekly)
        if anchor is None:
            continue
        specs = [(s.stop_type, s.order_id, s.items_loaded, s.items_unloaded) for s in route.stops]
        placements = [s.placed_items for s in route.stops]
        extra = _overtime_seconds(route.timeline, policy)
        # Compare final delivery of the original order, including other split loads.
        other: dict[str, int] = {}
        for j, peer in enumerate(current):
            if j == pos:
                continue
            for stop in peer.stops:
                if stop.stop_type == 'DELIVERY' and stop.transfer_role != 'HANDOFF_OUT':
                    key = orders[stop.order_id].source_order_id or stop.order_id
                    other[key] = max(other.get(key, 0), stop.arrival_time_sec)

        def deliveries(r: ReplayRoute) -> dict[str, int]:
            times = dict(other)
            for stop in r.stops:
                if stop.stop_type == 'DELIVERY':
                    key = orders[stop.order_id].source_order_id or stop.order_id
                    times[key] = max(times.get(key, 0), stop.arrival_time_sec)
            return times

        source = {orders[s.order_id].source_order_id or s.order_id: orders[s.order_id] for s in route.stops}

        def variable_cost(r: ReplayRoute) -> int:
            times = deliveries(r)
            penalty = sum(calculate_late_delivery_penalty(order, times[key], base.policy)
                          for key, order in source.items() if key in times)
            nights = sum(br.reason == 'DAILY_LIMIT' for br in r.rest_breaks)
            pay = _overtime_pay(sum(_overtime_seconds(r.timeline, policy).values()),
                                driver.fixed_salary_monthly_vnd, base.policy.monthly_working_minutes)
            return penalty + nights * policy.overnight_allowance_vnd + pay

        for day in range(max(checkpoint, route.start_time_sec) // DAY, route.end_time_sec // DAY):
            incumbent = current[pos]
            best = variable_cost(incumbent)
            before = deliveries(incumbent)
            # Compare caps in 15-minute steps. Payroll uses actual time worked.
            for minutes in range(policy.max_overtime_minutes, 0, -15):
                limits = {**extra, day: minutes * 60}
                anchor.state.overtime_by_day = limits
                sim = _simulate_full_route(base, vehicle, i, specs, orders, indexes, route.start_time_sec,
                                           weekly, anchor=anchor, overtime_by_day=limits)
                if not sim.feasible or sim.route_end_sec > incumbent.end_time_sec:
                    continue
                trial = _project_timeline(route, sim, prefix, placements[len(prefix):])
                if not trial.timeline or not _overtime_seconds(trial.timeline, policy).get(day):
                    continue
                after = deliveries(trial)
                if not any(after[k] < t for k, t in before.items()) or any(after[k] > t for k, t in before.items()):
                    continue
                value = variable_cost(trial)
                if value >= best or _daily_resource_conflicts(base, tuple(current[:pos] + [trial] + current[pos + 1:])):
                    continue
                cost = _demo_timeline_breakdown(base, vehicle, driver, i, sim, placements, orders, indexes)
                if incumbent.cost_vnd is not None and cost.total_cost_vnd >= incumbent.cost_vnd:
                    continue
                trial = trial.model_copy(update={
                    'stops': [old.model_copy(update={'arrival_time_sec': new.arrival_time_sec,
                                                    'departure_time_sec': new.departure_time_sec})
                              for old, new in zip(route.stops, trial.stops, strict=True)],
                    'end_location': route.end_location, 'total_distance_meters': route.total_distance_meters,
                    'cost_vnd': cost.total_cost_vnd, 'cost_breakdown': _route_cost_to_demo_cost(cost),
                })
                current[pos] = trial
                result[route.route_id] = trial, sim, cost
                best = value
            extra = _overtime_seconds(current[pos].timeline, policy)
    return result


_RegionalTrip = tuple[ReplayRoute, ScheduledTimelineResult, RouteCostBreakdown]


def _regional_returns(replay: Replay, routes: tuple[ReplayRoute, ...], checkpoint: int,
                      orders: dict[str, OrderPair], indexes: dict[str, int],
                      deadline: float) -> dict[str, tuple[_RegionalTrip, _RegionalTrip]]:
    """Try closing empty runs at home and dispatching again after a full night's rest."""
    base = replay.request
    policy = base.policy.driving_rest_policy
    if not policy or not policy.enabled:
        return {}
    slots = {(v.source_vehicle_id or v.id, v.service_day_index): (i, v)
             for i, v in enumerate(base.vehicles)}
    drivers = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
    occurrences = Counter(oid for r in routes for oid in {s.order_id for s in r.stops})
    current = list(routes)
    changes = {}
    origin = calendar_week_origin(base.drivers)
    gap = max(policy.daily_rest_duration_sec, policy.min_inter_trip_rest_sec)

    def run(route: ReplayRoute, slot: tuple[int, FleetVehicle], stops: list[ReplayStop],
            start: int, earlier: list[ReplayRoute]) -> _RegionalTrip | None:
        i, vehicle = slot
        day = vehicle.service_day_index
        driver = drivers.get((route.driver_id, day))
        if (not driver or not is_driver_compatible_with_vehicle(driver, vehicle)
                or any(not is_order_compatible_with_vehicle_and_warehouses(orders[s.order_id], vehicle)
                       for s in stops)
                or start < vehicle.available_start_sec or start // DAY != day):
            return None
        specs = [(s.stop_type, s.order_id, s.items_loaded, s.items_unloaded) for s in stops]
        weekly = driver.initial_weekly_driving_sec + _driving_carried_to_slot(earlier, start, origin)
        sim = _simulate_full_route(base, vehicle, i, specs, orders, indexes, start, weekly)
        if (not sim.feasible or sim.route_end_sec > vehicle.available_end_sec
                or (driver.available_end_sec is not None and sim.route_end_sec > driver.available_end_sec)
                or (not driver.allows_overnight and sim.route_end_sec > (day + 1) * DAY)):
            return None
        # An empty cut preserves every placement and unloading path, including upper tiers.
        # Keep allocation IDs as well as the original order of operations.
        timed = []
        for old, new in zip(stops, sim.scheduled_stops, strict=True):
            order = orders[old.order_id]
            limit = order.pickup_window_end_sec if old.stop_type == 'PICKUP' else order.delivery_window_end_sec
            if new.departure_time_sec > max(limit, old.departure_time_sec):
                return None
            timed.append(old.model_copy(update={'arrival_time_sec': new.arrival_time_sec,
                                                'departure_time_sec': new.departure_time_sec}))
        cost = _demo_timeline_breakdown(base, vehicle, driver, i, sim, [s.placed_items for s in stops],
                                        orders, indexes)
        revised = route.model_copy(update={
            'route_id': vehicle.id, 'service_day_index': day, 'start_time_sec': start,
            'end_time_sec': sim.route_end_sec, 'end_location': vehicle.depot, 'stops': timed,
            'timeline': _build_sim_timeline(start, sim), 'rest_breaks': list(sim.rest_breaks),
            'total_driving_sec': sim.total_driving_sec, 'mandatory_rest_sec': sim.mandatory_rest_sec,
            'total_distance_meters': int(round(sim.total_distance_meters)),
            'cost_vnd': cost.total_cost_vnd, 'cost_breakdown': _route_cost_to_demo_cost(cost),
        })
        return revised, sim, cost

    for pos, route in enumerate(routes):
        if monotonic() >= deadline:
            break
        day = route.service_day_index
        first = slots.get((route.vehicle_id, day))
        second = slots.get((route.vehicle_id, day + 1))
        price = route.cost_breakdown
        if (not first or not second or not price or not route.cost_vnd or first[1].id != route.route_id
                or route.start_time_sec < checkpoint or route.end_time_sec <= (day + 1) * DAY
                or _has_transfer_stop(route) or price.split_fee_vnd or price.transfer_fee_vnd
                or any(s.order_id not in orders or occurrences[s.order_id] != 1 for s in route.stops)
                or any(not v.return_to_depot or v.end_depot is not None for _, v in (first, second))
                or first[1].depot != second[1].depot
                or _vehicle_floor(first[1]).model_dump(exclude={'id'})
                != _vehicle_floor(second[1]).model_dump(exclude={'id'})):
            continue
        peers = [r for r in current if r.driver_id == route.driver_id and r != route]
        if any(r.start_time_sec >= route.start_time_sec for r in peers):
            continue
        best = None
        onboard = set()
        preferred = day * DAY + 19 * 3600
        for cut, stop in enumerate(route.stops[:-1], 1):
            if monotonic() >= deadline or stop.departure_time_sec >= (day + 1) * DAY:
                break
            onboard.update(stop.items_loaded)
            onboard.difference_update(stop.items_unloaded)
            if onboard or stop.placed_items or stop.stop_type != 'DELIVERY':
                continue
            if {s.order_id for s in route.stops[:cut]}.intersection(s.order_id for s in route.stops[cut:]):
                continue
            left = run(route, first, route.stops[:cut], route.start_time_sec, peers)
            if not left or left[0].end_time_sec > (day + 1) * DAY:
                continue
            start = max(left[0].end_time_sec + gap, second[1].available_start_sec, replay.window(day + 2)[0])
            right = run(route, second, route.stops[cut:], start, peers + [left[0]])
            if not right:
                continue
            pair = (left, right)
            # A lower allocation of monthly salary alone is not a saving.
            raw = sum(cost.total_cost_vnd for _, _, cost in pair)
            variable = raw - sum(cost.driver_fixed_salary_allocation_vnd for _, _, cost in pair)
            if (raw >= route.cost_vnd or variable >= route.cost_vnd - price.driver_fixed_salary_allocation_vnd
                    or sum(cost.overnight_allowance_vnd for _, _, cost in pair) >= price.overnight_allowance_vnd):
                continue
            key = (variable, max(0, left[0].end_time_sec - preferred), right[0].end_time_sec)
            if best and key >= best[0]:
                continue
            trial = current.copy()
            trial[pos] = left[0]
            trial.append(right[0])
            if not _daily_resource_conflicts(base, tuple(trial)):
                best = (key, pair, trial)
        if best:
            _, changes[route.route_id], current = best
    return changes


def _refine_regional_plan(replay: Replay, request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
                          indexes: dict[str, int], handoffs: tuple[DemoTransferHandoff, ...]) -> FleetOptimizationResponse:
    changes = _regional_returns(replay, tuple(map(project_route, plan.routes)), 0,
                                {o.id: o for o in request.orders}, indexes, monotonic() + 1)
    if not changes:
        return plan
    updated = plan.model_copy(deep=True)
    updated.routes = []
    for original in plan.routes:
        if original.route_id not in changes:
            updated.routes.append(original.model_copy(deep=True))
            continue
        offset = 0
        for route, sim, cost in changes[original.route_id]:
            end = offset + len(route.stops)
            spatial = original.spatial_validation
            states = spatial.step_states[offset:end]
            if len(states) != end - offset or not spatial.is_valid:
                return plan
            states = [state.model_copy(update={'step_index': i + spatial.step_states[0].step_index})
                      for i, state in enumerate(states)]
            spatial = spatial.model_copy(update={
                'step_states': states, 'max_weight_kg': max(s.current_weight_kg for s in states),
                'max_area_cm2': max(s.current_occupied_area_cm2 for s in states),
            })
            stops = [new.model_copy(update={'allocation_id': old.allocation_id, 'order_stop_id': old.order_stop_id,
                                               'hub_location_id': old.hub_location_id})
                     for old, new in zip(original.stops[offset:end], sim.scheduled_stops, strict=True)]
            updated.routes.append(original.model_copy(update={
                'route_id': route.route_id, 'service_day_index': route.service_day_index,
                'start_time_sec': route.start_time_sec, 'end_time_sec': route.end_time_sec,
                'total_duration_minutes': (route.end_time_sec - route.start_time_sec) / 60,
                'return_travel_time_sec': sim.return_travel_time_sec,
                'return_waiting_time_sec': sim.return_waiting_time_sec,
                'total_distance_km': sim.total_distance_meters / 1000, 'cost': cost,
                'stops': stops, 'timeline': route.timeline, 'rest_breaks': route.rest_breaks,
                'mandatory_rest_sec': route.mandatory_rest_sec, 'total_driving_sec': route.total_driving_sec,
                'spatial_validation': spatial, 'end_location': route.end_location,
                'route_geometry': None, 'province_hops': [],
            }))
            offset = end
    updated = price_demo_routes(request, plan, updated.routes, handoffs)
    if updated.total_cost_vnd < plan.total_cost_vnd and plan_objective_first_key(updated) < plan_objective_first_key(plan):
        return updated
    return plan


def refine_driver_overtime(base: FleetOptimizationRequest, plan: FleetOptimizationResponse) -> None:
    policy = base.policy.driving_rest_policy
    if not policy or not policy.max_overtime_minutes:
        return
    orders = {order.id: order for order in base.orders}
    indexes = {oid: len(base.vehicles) + 2 * i for i, oid in enumerate(orders)}
    if any(not r.cost or not r.route_id or not r.driver_id or any(s.order_id not in orders for s in r.stops)
           for r in plan.routes):
        return
    changes = _profitable_overtime(base, tuple(map(project_route, plan.routes)), 0, orders, indexes)
    if not changes:
        return
    updated = plan.model_copy(deep=True)
    for route in updated.routes:
        if route.route_id not in changes:
            continue
        revised, sim, cost = changes[route.route_id]
        updated.total_duration_minutes += (revised.end_time_sec - route.end_time_sec) / 60
        route.total_duration_minutes = (revised.end_time_sec - route.start_time_sec) / 60
        route.end_time_sec = revised.end_time_sec
        route.rest_breaks = revised.rest_breaks
        route.timeline = revised.timeline
        route.mandatory_rest_sec = revised.mandatory_rest_sec
        route.return_travel_time_sec = sim.return_travel_time_sec
        route.return_waiting_time_sec = sim.return_waiting_time_sec
        for stop, timed in zip(route.stops, sim.scheduled_stops, strict=True):
            stop.arrival_time_sec = timed.arrival_time_sec
            stop.departure_time_sec = timed.departure_time_sec
            stop.waiting_time_sec = timed.waiting_time_sec
            stop.travel_time_sec = timed.travel_time_sec
            stop.service_time_sec = timed.service_time_sec
        updated.total_cost_vnd += cost.total_cost_vnd - route.cost.total_cost_vnd
        route.cost = cost
    apply_planning_objective(base, updated)
    if updated.total_cost_vnd < plan.total_cost_vnd:
        plan.routes = updated.routes
        plan.total_duration_minutes = updated.total_duration_minutes
        plan.total_cost_vnd = updated.total_cost_vnd
        plan.planning_objective = updated.planning_objective


def _demo_recorded_plan_cost(replay: Replay, routes: tuple[ReplayRoute, ...], order_by_id: dict[str, OrderPair],
                             indexes: dict[str, int], deadline: float) -> int | None:
    base = replay.request
    vehicles = {vehicle.id: (i, vehicle) for i, vehicle in enumerate(base.vehicles)}
    drivers = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
    bind_request_grace_context(base)
    total = 0
    for route in routes:
        if _has_transfer_stop(route):
            if route.cost_vnd is None:
                return None
            total += route.cost_vnd
            continue
        slot = vehicles.get(route.route_id)
        driver = drivers.get((route.driver_id, route.service_day_index))
        if slot is None or driver is None or monotonic() >= deadline:
            return None
        i, vehicle = slot
        initial_weekly = driver.initial_weekly_driving_sec
        anchor = _read_route_anchor(base, route, route.stops, i, indexes, initial_weekly)
        if anchor is None:
            return None
        specs = [(stop.stop_type, stop.order_id, stop.items_loaded, stop.items_unloaded) for stop in route.stops]
        sim = _simulate_full_route(
            base, vehicle, i, specs, order_by_id, indexes, route.start_time_sec,
            initial_weekly_driving_sec=initial_weekly, anchor=anchor,
        )
        if not sim.feasible or sim.route_end_sec != route.end_time_sec:
            return None
        total += _demo_timeline_cost(base, vehicle, driver, i, sim, [stop.placed_items for stop in route.stops],
                                     order_by_id, indexes)
    return total + operational_late_penalty_for_stops(
        base, [[s for s in r.stops if s.transfer_role != 'HANDOFF_OUT'] for r in routes],
        order_by_id=order_by_id,
    )


def _optimize_active_onboard_routes(
    replay: Replay,
    routes: list[ReplayRoute],
    day: int,
    new_orders_list: list[OrderPair],
    order_by_id: dict[str, OrderPair],
    order_node_index_by_id: dict[str, int],
    items_by_id: dict[str, CargoItem],
    deadline: float,
    *,
    include_empty_suffix: bool = False,
    departure_options: dict[str, tuple[ReplayRoute, int | None]] | None = None,
    new_departures: tuple[ReplayRoute, ...] = (),
    seed_departures: bool = False,
    destroy_ids: set[str] | None = None,
    should_stop: Callable[[], bool] | None = None,
) -> tuple[list[ReplayRoute], set[str]]:
    """Stage 1: Re-optimize active multi-day trips AFTER locked A1 while keeping onboard A,B,C fixed in 3D.

    - Preserves all past stops (<= checkpoint) and the committed next stop A1 identically.
    - Never shifts or repacks onboard cargo A, B, C.
    - Inserts pickups and deliveries only when 3D loading/unloading and the route schedule remain valid.
    - Daily dispatch compares marginal route cost against a feasible new departure when available.
    - Can reorder consecutive post-A1 deliveries while preserving schedule and cargo constraints.
    """
    original = replay.request
    checkpoint = (day - 1) * DAY
    vehicles_by_id = {v.id: v for v in original.vehicles}
    vehicle_idx_by_id = {v.id: i for i, v in enumerate(original.vehicles)}
    updated_routes = list(routes)
    absorbed_new_ids: set[str] = set()
    daily = departure_options is not None
    departure_options = departure_options or {}
    route_indexes = {id(route): i for i, route in enumerate(routes)}
    receiving_departure_ids = {id(route) for route in new_departures}
    preferred_placements = {placed.item_id: placed for route in routes
                            for stop in route.stops for placed in stop.placed_items}
    changed_departures: dict[int, ReplayRoute | None] = {}
    drivers_by_id = {d.id: d for d in original.drivers}
    drivers_by_slot = {(d.source_driver_id or d.id, d.service_day_index): d for d in original.drivers}
    rest, weekly = resolve_rest_policy_limits(original.policy.driving_rest_policy)
    if daily:
        bind_request_grace_context(original)

    # Precompute standalone depot roundtrip distance for each new order (to judge detour savings)
    branch_vehicle_idx = next(
        (i for i, v in enumerate(original.vehicles) if not replay.branch or v.crew_branch_id == replay.branch),
        0,
    )
    standalone_dist_m: dict[str, float] = {}
    for order in new_orders_list:
        p_node = order_node_index_by_id[order.id]
        d_node = p_node + 1
        standalone_dist_m[order.id] = float(
            original.distance_matrix_meters[branch_vehicle_idx][p_node]
            + original.distance_matrix_meters[p_node][d_node]
            + original.distance_matrix_meters[d_node][branch_vehicle_idx]
        )

    stage1_deadline = deadline if daily else min(deadline, monotonic() + 3.0)
    dist_mat = original.distance_matrix_meters

    def release_order(donor: ReplayRoute, oid: str, cost: int | None,
                      route_deadline: float) -> tuple[ReplayRoute | None, int] | None:
        prefix_len = _locked_prefix_length(donor, checkpoint)
        prefix = donor.stops[:prefix_len]
        if any(s.order_id == oid for s in prefix):
            return None
        index = vehicle_idx_by_id.get(donor.route_id)
        if index is None:
            return None
        vehicle = original.vehicles[index]
        driver = drivers_by_slot.get((donor.driver_id, donor.service_day_index))
        if driver is None:
            return None
        specs = [(s.stop_type, s.order_id, s.items_loaded, s.items_unloaded) for s in donor.stops]
        donor_initial_weekly = driver.initial_weekly_driving_sec
        donor_anchor = (
            _read_route_anchor(original, donor, prefix, index, order_node_index_by_id, donor_initial_weekly)
            if prefix
            else None
        )
        if prefix and donor_anchor is None:
            return None
        if cost is None:
            baseline = _simulate_full_route(original, vehicle, index, specs, order_by_id, order_node_index_by_id,
                                            donor.start_time_sec, initial_weekly_driving_sec=donor_initial_weekly,
                                            anchor=donor_anchor)
            if not baseline.feasible:
                return None
            cost = _demo_timeline_cost(original, vehicle, driver, index, baseline,
                                        [s.placed_items for s in donor.stops], order_by_id, order_node_index_by_id)
        remaining = [spec for spec in specs if spec[1] != oid]
        if not remaining:
            return None, cost
        sim = _simulate_full_route(original, vehicle, index, remaining, order_by_id, order_node_index_by_id,
                                   donor.start_time_sec, initial_weekly_driving_sec=donor_initial_weekly,
                                   anchor=donor_anchor)
        if not sim.feasible or route_stops_have_cargo_conflict(sim.scheduled_stops, order_by_id):
            return None
        if any((s.arrival_time_sec, s.departure_time_sec) != (p.arrival_time_sec, p.departure_time_sec)
               for s, p in zip(sim.scheduled_stops[:prefix_len], prefix, strict=True)):
            return None
        if prefix:
            onboard = {pid for stop in prefix for pid in stop.items_loaded} - {pid for stop in prefix for pid in stop.items_unloaded}
            if onboard != {item.item_id for item in prefix[-1].placed_items}:
                return None
        frozen = _extract_onboard_nodes_after_prefix(donor, prefix_len, vehicle, items_by_id, original.demo_stacking)
        if frozen is None:
            return None
        ok, placements = _validate_suffix_with_frozen_onboard(
            vehicle, original.demo_stacking, frozen, remaining[prefix_len:], items_by_id,
            min(route_deadline, monotonic() + 0.5), original.policy,
            preferred_placements=preferred_placements,
        )
        if not ok:
            return None
        new_cost = _demo_timeline_cost(original, vehicle, driver, index, sim,
                                       [s.placed_items for s in prefix] + placements, order_by_id,
                                       order_node_index_by_id)
        return _project_timeline(donor, sim, prefix, placements), cost - new_cost

    def spec_node(spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]) -> int:
        return order_node_index_by_id[spec[1]] + (0 if spec[0] == 'PICKUP' else 1)

    if destroy_ids is not None:
        # Destroy the whole neighbourhood before repairing it, so two
        # saturated routes can exchange pickups without a spare vehicle.
        for oid in sorted(destroy_ids):
            if monotonic() >= deadline or (should_stop and should_stop()):
                return routes, set()
            idx = route_indexes[id(departure_options[oid][0])]
            donor = updated_routes[idx]
            result = release_order(donor, oid, None, deadline)
            if result is None:
                return routes, set()
            replacement, _ = result
            if replacement is None:
                changed_departures[idx] = None
            else:
                updated_routes[idx] = replacement
                if id(donor) in receiving_departure_ids:
                    receiving_departure_ids.add(id(replacement))
        departure_options = {}

    # Compare the same pickup/delivery across vehicles before committing it.
    # Every candidate sees the same unchanged fleet, including locked cargo.
    rank_receivers = len(new_orders_list) == 1 and (seed_departures or destroy_ids is not None)
    winner: tuple[tuple[float, ...], int, ReplayRoute] | None = None
    receivers = [i for i, route in enumerate(updated_routes)
                 if not _has_transfer_stop(route)
                 and (id(route) in receiving_departure_ids or route.start_time_sec < checkpoint < route.end_time_sec)]
    for position, r_idx in enumerate(receivers):
        if (seed_departures or destroy_ids is not None) and len(absorbed_new_ids) == len(new_orders_list):
            break
        if monotonic() > stage1_deadline or (should_stop and should_stop()):
            break
        route = updated_routes[r_idx]
        is_new_departure = id(route) in receiving_departure_ids
        if r_idx in changed_departures:
            continue
        now = monotonic()
        # Spread the shared search across vehicles, carrying unused time to the next route.
        route_deadline = min(stage1_deadline, now + (stage1_deadline - now) / (len(receivers) - position)) if daily else stage1_deadline
        vehicle = vehicles_by_id.get(route.route_id)
        if vehicle is None:
            continue
        v_idx = vehicle_idx_by_id[route.route_id]
        if not is_new_departure and (not route.stops or route.stops[-1].departure_time_sec <= checkpoint):
            continue
        prefix_len = _locked_prefix_length(route, checkpoint)
        prefix_stops = route.stops[:prefix_len]
        suffix_stops = route.stops[prefix_len:]
        if not suffix_stops and not daily:
            continue
        anchor_node = spec_node((prefix_stops[-1].stop_type, prefix_stops[-1].order_id, [], [])) if prefix_stops else v_idx
        onboard_at_a1 = {p for s in prefix_stops for p in s.items_loaded} - {p for s in prefix_stops for p in s.items_unloaded}
        if not onboard_at_a1 and not include_empty_suffix:
            continue  # Handled by Stage 2 full fleet continuation solver!
        if include_empty_suffix and prefix_stops and onboard_at_a1 != {p.item_id for p in prefix_stops[-1].placed_items}:
            continue  # Daily dispatch requires the saved placement of the locked cargo.

        prefix_specs: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]] = [
            (s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in prefix_stops
        ]
        current_suffix_specs: list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]] = [
            (s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in suffix_stops
        ]
        driver = drivers_by_slot.get((route.driver_id, route.service_day_index))
        if daily and driver is None:
            continue
        initial_weekly = driver.initial_weekly_driving_sec if driver is not None else 0
        end_node = resolve_vehicle_end_node_index(original.vehicles, original.orders, v_idx, vehicle)
        saved_anchor = (
            _read_route_anchor(original, route, prefix_stops, v_idx, order_node_index_by_id, initial_weekly)
            if daily and prefix_stops
            else None
        )
        if daily and prefix_stops and saved_anchor is None:
            continue

        def scheduled_route(sim: ScheduledTimelineResult, placements: list[list[PlacedItem]]) -> ReplayRoute:
            return _project_timeline(route, sim, prefix_stops, placements)

        def conflicts(candidate: ReplayRoute, donor_index: int | None = None,
                      replacement: ReplayRoute | None = None) -> bool:
            plan = [current for index, item in enumerate(updated_routes) if index != r_idx and index != donor_index
                    and (current := changed_departures.get(index, item)) is not None]
            if replacement is not None:
                plan.append(replacement)
            return check_cross_day_resource_conflicts(
                plan + [candidate], vehicles_by_id, min_inter_trip_rest_sec=rest,
                max_weekly_driving_sec=weekly, driver_by_id=drivers_by_id,
            )

        def cost(sim: ScheduledTimelineResult, placements: list[list[PlacedItem]]) -> int:
            assert driver is not None
            return _demo_timeline_cost(original, vehicle, driver, v_idx, sim, placements, order_by_id,
                                       order_node_index_by_id)
        # Lazy frozen-3D extraction: only reconstruct Day-1 3D placements if a detour/swap candidate passes O(1) filter
        frozen_nodes_cache: list[dict[str, _PlacedNode] | None] = []

        def get_frozen_nodes() -> dict[str, _PlacedNode] | None:
            if not frozen_nodes_cache:
                frozen_nodes_cache.append(
                    _extract_onboard_nodes_after_prefix(route, prefix_len, vehicle, items_by_id, original.demo_stacking)
                )
            return frozen_nodes_cache[0]

        baseline_sim = None
        current_dist_m = 0.0
        current_cost = 0
        route_changed = False
        best_sim = None
        best_suffix_placements: list[list[PlacedItem]] | None = None

        def ensure_baseline() -> bool:
            nonlocal baseline_sim, current_dist_m, current_cost, best_sim
            if not route.stops:
                return True
            if baseline_sim is not None:
                return baseline_sim.feasible
            baseline_sim = _simulate_full_route(
                original, vehicle, v_idx, prefix_specs + current_suffix_specs,
                order_by_id, order_node_index_by_id, route.start_time_sec,
                initial_weekly_driving_sec=initial_weekly, anchor=saved_anchor,
            )
            if baseline_sim.feasible and any(
                (sim.arrival_time_sec, sim.departure_time_sec) != (saved.arrival_time_sec, saved.departure_time_sec)
                for sim, saved in zip(baseline_sim.scheduled_stops[:prefix_len], prefix_stops, strict=True)
            ):
                baseline_sim = ScheduledTimelineResult(feasible=False)
            if baseline_sim.feasible:
                current_dist_m = baseline_sim.total_distance_meters
                if daily:
                    current_cost = cost(baseline_sim, [s.placed_items for s in route.stops])
                best_sim = baseline_sim
            return baseline_sim.feasible

        # 1) Try inserting compatible new orders D after A1 without shifting A, B, C (O(1) detour pre-filter!)
        def distance(a: int, b: int | None) -> float:
            return 0.0 if b is None else float(dist_mat[a][b])

        def order_best_detour(order_d: OrderPair) -> tuple[bool, float, list[tuple[float, int, int]]]:
            p_node = order_node_index_by_id[order_d.id]
            d_node = p_node + 1
            max_detour = math.inf if daily else standalone_dist_m[order_d.id] * 0.85
            chain_nodes = [anchor_node] + [spec_node(s) for s in current_suffix_specs] + [end_node]
            n_suf = len(current_suffix_specs)
            pairs: list[tuple[float, int, int]] = []
            for p_pos in range(n_suf + 1):
                prev_p, next_p = chain_nodes[p_pos], chain_nodes[p_pos + 1]
                p_detour_adj = distance(prev_p, p_node) + distance(p_node, d_node) + distance(d_node, next_p) - distance(prev_p, next_p)
                if p_detour_adj < max_detour:
                    pairs.append((p_detour_adj, p_pos, p_pos))
                p_detour_split = distance(prev_p, p_node) + distance(p_node, next_p) - distance(prev_p, next_p)
                for d_pos in range(p_pos + 1, n_suf + 1):
                    prev_d, next_d = chain_nodes[d_pos], chain_nodes[d_pos + 1]
                    d_detour = distance(prev_d, d_node) + distance(d_node, next_d) - distance(prev_d, next_d)
                    est = p_detour_split + d_detour
                    if est < max_detour:
                        pairs.append((est, p_pos, d_pos))
            pairs.sort()
            return (order_d.id in departure_options, pairs[0][0] if pairs else math.inf, pairs)

        # Rank orders by (unassigned first, smallest road detour to this active route) so on-corridor
        # orders are always evaluated first before the per-route deadline expires.
        if daily:
            existing_orders = {s.order_id for s in route.stops}
            candidate_order_queue = sorted(
                (o for o in new_orders_list if o.id not in absorbed_new_ids
                 and o.id not in existing_orders
                 and o.total_weight_kg <= vehicle.payload_limit_kg
                 and is_order_compatible_with_vehicle_and_warehouses(o, vehicle)),
                key=lambda o: (o.id in departure_options, order_best_detour(o)[1], o.ordered_at_sec, o.id),
            )
        else:
            candidate_order_queue = new_orders_list

        for order_d in candidate_order_queue:
            if monotonic() > route_deadline or (should_stop and should_stop()):
                break
            if order_d.id in absorbed_new_ids:
                continue
            source = departure_options.get(order_d.id)
            if not seed_departures and destroy_ids is None and is_new_departure and (source is None or source[1] is not None):
                continue  # Only use a new departure as the receiver of a transfer from a running trip.
            donor = None
            donor_cost = None
            donor_index = None
            if source is not None:
                orig_donor, orig_donor_cost = source
                donor_index = route_indexes[id(orig_donor)]
                if donor_index == r_idx or updated_routes[donor_index] is not orig_donor:
                    continue
                if donor_index in changed_departures:
                    donor = changed_departures[donor_index]
                    if donor is None or order_d.id not in planned_order_ids([donor]):
                        continue
                    donor_cost = None
                else:
                    donor = orig_donor
                    donor_cost = orig_donor_cost
            if not is_order_compatible_with_vehicle_and_warehouses(order_d, vehicle):
                continue
            pickup_spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]] = (
                'PICKUP', order_d.id, [it.id for it in order_d.items], []
            )
            delivery_spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]] = (
                'DELIVERY', order_d.id, [], [it.id for it in order_d.items]
            )
            max_detour = math.inf if daily else standalone_dist_m[order_d.id] * 0.85
            _, _, ranked_pairs = order_best_detour(order_d)

            if not ranked_pairs:
                continue
            if seed_departures:
                # Include the empty tail even when every cheap insertion overlaps cargo.
                tail = len(current_suffix_specs)
                ranked_pairs = ranked_pairs[:3] + [p for p in ranked_pairs[3:] if p[1:] == (tail, tail)]
            if not ensure_baseline():
                break
            frozen_nodes = get_frozen_nodes()
            if frozen_nodes is None:
                break

            best_insertion = None
            scheduled_options = []
            for _, p_pos, d_pos in ranked_pairs[:8] if daily else ranked_pairs[:4]:
                if monotonic() > route_deadline:
                    break
                cand_suf = list(current_suffix_specs)
                cand_suf.insert(p_pos, pickup_spec)
                cand_suf.insert(d_pos + 1, delivery_spec)
                sim = _simulate_full_route(
                    original, vehicle, v_idx, prefix_specs + cand_suf,
                    order_by_id, order_node_index_by_id, route.start_time_sec,
                    initial_weekly_driving_sec=initial_weekly, anchor=saved_anchor,
                )
                if not sim.feasible or any(stop.current_weight_kg > vehicle.payload_limit_kg for stop in sim.scheduled_stops):
                    continue
                if any(
                    sim.scheduled_stops[i].arrival_time_sec != prefix_stops[i].arrival_time_sec
                    or sim.scheduled_stops[i].departure_time_sec != prefix_stops[i].departure_time_sec
                    for i in range(prefix_len)
                ):
                    continue
                detour_m = sim.total_distance_meters - current_dist_m
                if detour_m >= max_detour:
                    continue
                if route_stops_have_cargo_conflict(sim.scheduled_stops, order_by_id):
                    continue
                score = (cost(sim, []) - current_cost, detour_m, sim.route_end_sec) if daily else (detour_m,)
                scheduled_options.append((score, cand_suf, sim))
            scheduled_options.sort(key=lambda option: option[0])
            replacement, savings = None, None
            if scheduled_options and donor is not None:
                if donor_cost is not None and scheduled_options[0][0][0] >= donor_cost:
                    continue
                released = release_order(donor, order_d.id, donor_cost, route_deadline)
                if released is None:
                    continue
                replacement, savings = released
            for lower_bound, cand_suf, sim in scheduled_options:
                if (monotonic() >= route_deadline or savings is not None and lower_bound[0] >= savings
                        or best_insertion is not None and lower_bound >= best_insertion[0]):
                    break
                # An independent pickup/delivery after the last unload cannot
                # change earlier placements. Reuse the verified packing prefix.
                append_empty = seed_departures and cand_suf[:-2] == current_suffix_specs and not (
                    best_suffix_placements[-1] if best_suffix_placements else route.stops and route.stops[-1].placed_items
                )
                ok_3d, placements_3d = _validate_suffix_with_frozen_onboard(
                    vehicle, original.demo_stacking, {} if append_empty else frozen_nodes,
                    cand_suf[-2:] if append_empty else cand_suf, items_by_id,
                    deadline=min(route_deadline, monotonic() + (0.025 if seed_departures and not append_empty else 0.5)),
                    cost_policy=original.policy,
                    preferred_placements=preferred_placements,
                )
                if not ok_3d:
                    continue
                if append_empty:
                    placements_3d = (best_suffix_placements or [s.placed_items for s in suffix_stops]) + placements_3d
                if not daily:
                    if conflicts(scheduled_route(sim, placements_3d), donor_index, replacement):
                        continue
                    best_insertion = (lower_bound, cand_suf, sim, placements_3d)
                    break
                candidate_cost = cost(sim, [s.placed_items for s in prefix_stops] + placements_3d)
                score = (candidate_cost - current_cost, *lower_bound[1:])
                if (savings is not None and score[0] >= savings
                        or best_insertion is not None and score >= best_insertion[0]):
                    continue
                if conflicts(scheduled_route(sim, placements_3d), donor_index, replacement):
                    continue
                best_insertion = (score, cand_suf, sim, placements_3d)
            if best_insertion is not None:
                if rank_receivers:
                    score, _, simulation, layout = best_insertion
                    # Compare extra time, not absolute finish times of different shifts.
                    # On a tie retain the receiver order (alternate trucks before donor).
                    rank = (score[0], score[1], simulation.route_end_sec - route.end_time_sec)
                    if winner is None or rank < winner[0]:
                        winner = rank, r_idx, scheduled_route(simulation, layout)
                    continue
                score, current_suffix_specs, best_sim, best_suffix_placements = best_insertion
                current_dist_m = best_sim.total_distance_meters
                if daily:
                    current_cost += score[0]
                absorbed_new_ids.add(order_d.id)
                if donor_index is not None:
                    changed_departures[donor_index] = replacement
                route_changed = True

        # 2) Also check 2-opt swap on pure consecutive onboard deliveries right after A1 (O(1) distance pre-check!)
        pure_deliv_end = 0
        while pure_deliv_end < len(current_suffix_specs) and current_suffix_specs[pure_deliv_end][0] == 'DELIVERY':
            pure_deliv_end += 1
        if destroy_ids is None and not seed_departures and pure_deliv_end >= 2 and monotonic() <= route_deadline:
            chain_nodes = [anchor_node] + [spec_node(s) for s in current_suffix_specs] + [end_node]
            for left in range(pure_deliv_end - 1):
                for right in range(left + 1, pure_deliv_end):
                    if monotonic() > route_deadline:
                        break
                    cand_chain = list(chain_nodes)
                    cand_chain[left + 1], cand_chain[right + 1] = cand_chain[right + 1], cand_chain[left + 1]
                    old_d = sum(float(dist_mat[a][b]) for a, b in zip(chain_nodes, chain_nodes[1:]) if b is not None)
                    new_d = sum(float(dist_mat[a][b]) for a, b in zip(cand_chain, cand_chain[1:]) if b is not None)
                    if new_d >= old_d - 100.0:
                        continue
                    if not ensure_baseline():
                        break
                    frozen_nodes = get_frozen_nodes()
                    if frozen_nodes is None:
                        break
                    cand_suf = list(current_suffix_specs)
                    cand_suf[left], cand_suf[right] = cand_suf[right], cand_suf[left]
                    sim = _simulate_full_route(
                        original, vehicle, v_idx, prefix_specs + cand_suf,
                        order_by_id, order_node_index_by_id, route.start_time_sec,
                        initial_weekly_driving_sec=initial_weekly, anchor=saved_anchor,
                    )
                    if not sim.feasible or sim.total_distance_meters >= current_dist_m - 100.0:
                        continue
                    if any(
                        sim.scheduled_stops[i].arrival_time_sec != prefix_stops[i].arrival_time_sec
                        or sim.scheduled_stops[i].departure_time_sec != prefix_stops[i].departure_time_sec
                        for i in range(prefix_len)
                    ):
                        continue
                    ok_3d, placements_3d = _validate_suffix_with_frozen_onboard(
                        vehicle, original.demo_stacking, frozen_nodes, cand_suf, items_by_id,
                        deadline=min(route_deadline, monotonic() + 0.5),
                        cost_policy=original.policy,
                        preferred_placements=preferred_placements,
                    )
                    if ok_3d:
                        if conflicts(scheduled_route(sim, placements_3d)):
                            continue
                        if daily:
                            new_cost = cost(sim, [s.placed_items for s in prefix_stops] + placements_3d)
                            if new_cost >= current_cost:
                                continue
                            current_cost = new_cost
                        current_suffix_specs = cand_suf
                        current_dist_m = sim.total_distance_meters
                        best_sim = sim
                        best_suffix_placements = placements_3d
                        route_changed = True
                        chain_nodes = cand_chain

        if route_changed and best_sim is not None and best_suffix_placements is not None:
            updated_routes[r_idx] = scheduled_route(best_sim, best_suffix_placements)

    if winner is not None:
        _, receiver, selected = winner
        updated_routes[receiver] = selected
        absorbed_new_ids.add(new_orders_list[0].id)
    return [current for index, route in enumerate(updated_routes)
            if (current := changed_departures.get(index, route)) is not None], absorbed_new_ids


def _absorb_small_departures_into_active_routes(
    replay: Replay,
    routes: list[ReplayRoute],
    day: int,
    new_departure_costs: dict[int, int],
    order_by_id: dict[str, OrderPair],
    order_node_index_by_id: dict[str, int],
    items_by_id: dict[str, CargoItem],
    deadline: float,
    *,
    max_orders_per_departure: int = 4,
) -> tuple[list[ReplayRoute], set[str], set[int]]:
    """Try to absorb every order of a small new departure into active trips when strictly cheaper.

    Unlike single-order extraction from a multi-order trip, absorbing an entire small trip
    eliminates its full vehicle fixed cost, driver trip pay, and fuel cost, enabling genuine
    cost-saving insertions into continuing trips while preserving locked prefixes and 3D layouts.
    """
    if not new_departure_costs or monotonic() >= deadline:
        return routes, set(), set()

    original = replay.request
    checkpoint = (day - 1) * DAY
    vehicles_by_id = {v.id: v for v in original.vehicles}
    vehicle_idx_by_id = {v.id: i for i, v in enumerate(original.vehicles)}
    drivers_by_id = {d.id: d for d in original.drivers}
    drivers_by_slot = {(d.source_driver_id or d.id, d.service_day_index): d for d in original.drivers}
    rest, weekly = resolve_rest_policy_limits(original.policy.driving_rest_policy)
    dist_mat = original.distance_matrix_meters
    bind_request_grace_context(original)

    def spec_node(spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]) -> int:
        return order_node_index_by_id[spec[1]] + (0 if spec[0] == 'PICKUP' else 1)

    def distance(a: int, b: int | None) -> float:
        return 0.0 if b is None else float(dist_mat[a][b])

    updated_routes = list(routes)
    absorbed_orders: set[str] = set()
    removed_departure_ids: set[int] = set()
    route_order_count = Counter(oid for r in updated_routes for oid in planned_order_ids([r]))

    # Rank small new departures by fewest orders first, then highest total cost (largest savings potential).
    candidate_donors: list[tuple[int, int, int, ReplayRoute, list[OrderPair]]] = []
    for r in updated_routes:
        donor_cost = new_departure_costs.get(id(r))
        if donor_cost is None or donor_cost <= 0:
            continue
        if _locked_prefix_length(r, checkpoint) > 0:
            continue
        order_ids = sorted(planned_order_ids([r]))
        if not (1 <= len(order_ids) <= max_orders_per_departure):
            continue
        if any(route_order_count[oid] != 1 or oid not in order_by_id for oid in order_ids):
            continue
        donor_orders = sorted(
            (order_by_id[oid] for oid in order_ids),
            key=lambda o: (-o.total_weight_kg, -len(o.items), o.id),
        )
        candidate_donors.append((len(order_ids), -donor_cost, id(r), r, donor_orders))
    candidate_donors.sort(key=lambda item: (item[0], item[1]))

    if not candidate_donors:
        return routes, set(), set()

    baseline_cache: dict[int, tuple[ReplayRoute, tuple[int, float, dict[str, _PlacedNode], list[ReplayStop], object, int, int | None, int]]] = {}

    def prepare_active(route: ReplayRoute):
        if _has_transfer_stop(route):
            return None
        cached = baseline_cache.get(id(route))
        if cached is not None and cached[0] is route:
            return cached[1]
        vehicle = vehicles_by_id.get(route.route_id)
        if vehicle is None or not route.stops or route.stops[-1].departure_time_sec <= checkpoint:
            return None
        v_idx = vehicle_idx_by_id[route.route_id]
        driver = drivers_by_slot.get((route.driver_id, route.service_day_index))
        if driver is None:
            return None
        initial_weekly = driver.initial_weekly_driving_sec
        prefix_len = _locked_prefix_length(route, checkpoint)
        prefix_stops = route.stops[:prefix_len]
        if not prefix_stops:
            return None
        onboard_at_a1 = (
            {p for s in prefix_stops for p in s.items_loaded}
            - {p for s in prefix_stops for p in s.items_unloaded}
        )
        if onboard_at_a1 != {p.item_id for p in prefix_stops[-1].placed_items}:
            return None
        saved_anchor = _read_route_anchor(
            original, route, prefix_stops, v_idx, order_node_index_by_id, initial_weekly,
        )
        if saved_anchor is None:
            return None
        specs = [(s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in route.stops]
        base_sim = _simulate_full_route(
            original, vehicle, v_idx, specs, order_by_id, order_node_index_by_id,
            route.start_time_sec, initial_weekly_driving_sec=initial_weekly, anchor=saved_anchor,
        )
        if not base_sim.feasible or any(
            (s.arrival_time_sec, s.departure_time_sec) != (p.arrival_time_sec, p.departure_time_sec)
            for s, p in zip(base_sim.scheduled_stops[:prefix_len], prefix_stops, strict=True)
        ):
            return None
        frozen = _extract_onboard_nodes_after_prefix(route, prefix_len, vehicle, items_by_id, original.demo_stacking)
        if frozen is None:
            return None
        base_cost = _demo_timeline_cost(
            original, vehicle, driver, v_idx, base_sim,
            [s.placed_items for s in route.stops], order_by_id, order_node_index_by_id,
        )
        anchor_node = spec_node((prefix_stops[-1].stop_type, prefix_stops[-1].order_id, [], []))
        end_node = resolve_vehicle_end_node_index(original.vehicles, original.orders, v_idx, vehicle)
        entry = (
            base_cost, base_sim.total_distance_meters, frozen, prefix_stops,
            saved_anchor, anchor_node, end_node, initial_weekly,
        )
        baseline_cache[id(route)] = (route, entry)
        return entry

    for donor_pos, (_, neg_cost, donor_orig_id, donor_route, donor_orders) in enumerate(candidate_donors):
        now = monotonic()
        if now >= deadline:
            break
        donor_cost = -neg_cost
        donor_deadline = min(deadline, now + (deadline - now) / (len(candidate_donors) - donor_pos))
        try:
            donor_idx = next(i for i, r in enumerate(updated_routes) if id(r) == donor_orig_id)
        except StopIteration:
            continue

        trial_routes = [r for i, r in enumerate(updated_routes) if i != donor_idx]
        total_added_cost = 0
        all_absorbed = True

        for order_d in donor_orders:
            if monotonic() >= donor_deadline:
                all_absorbed = False
                break
            remaining_savings = donor_cost - total_added_cost
            if remaining_savings <= 0:
                all_absorbed = False
                break

            pickup_spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]] = (
                'PICKUP', order_d.id, [it.id for it in order_d.items], []
            )
            delivery_spec: tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]] = (
                'DELIVERY', order_d.id, [], [it.id for it in order_d.items]
            )
            p_node = order_node_index_by_id[order_d.id]
            d_node = p_node + 1

            # Rank candidate active routes by minimum road detour first.
            route_candidates: list[tuple[float, int, list[tuple[float, int, int]]]] = []
            for t_idx, active_route in enumerate(trial_routes):
                if not active_route.start_time_sec < checkpoint < active_route.end_time_sec:
                    continue
                vehicle = vehicles_by_id.get(active_route.route_id)
                if vehicle is None or not is_order_compatible_with_vehicle_and_warehouses(order_d, vehicle):
                    continue
                prepared = prepare_active(active_route)
                if prepared is None:
                    continue
                _, _, _, prefix_stops, _, anchor_node, end_node, _ = prepared
                suffix_specs = [
                    (s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded))
                    for s in active_route.stops[len(prefix_stops):]
                ]
                chain_nodes = [anchor_node] + [spec_node(s) for s in suffix_specs] + [end_node]
                n_suf = len(suffix_specs)
                ranked_pairs: list[tuple[float, int, int]] = []
                for p_pos in range(n_suf + 1):
                    prev_p, next_p = chain_nodes[p_pos], chain_nodes[p_pos + 1]
                    p_detour_adj = distance(prev_p, p_node) + distance(p_node, d_node) + distance(d_node, next_p) - distance(prev_p, next_p)
                    ranked_pairs.append((p_detour_adj, p_pos, p_pos))
                    p_detour_split = distance(prev_p, p_node) + distance(p_node, next_p) - distance(prev_p, next_p)
                    for d_pos in range(p_pos + 1, n_suf + 1):
                        prev_d, next_d = chain_nodes[d_pos], chain_nodes[d_pos + 1]
                        d_detour = distance(prev_d, d_node) + distance(d_node, next_d) - distance(prev_d, next_d)
                        ranked_pairs.append((p_detour_split + d_detour, p_pos, d_pos))
                ranked_pairs.sort()
                if ranked_pairs:
                    route_candidates.append((ranked_pairs[0][0], t_idx, ranked_pairs[:6]))

            route_candidates.sort(key=lambda item: item[0])
            best_choice: tuple[int, int, ReplayRoute] | None = None

            for _, t_idx, top_pairs in route_candidates[:8]:
                if monotonic() >= donor_deadline:
                    break
                active_route = trial_routes[t_idx]
                prepared = prepare_active(active_route)
                if prepared is None:
                    continue
                base_cost, _, frozen, prefix_stops, saved_anchor, _, _, active_initial_weekly = prepared
                prefix_len = len(prefix_stops)
                prefix_specs = [(s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in prefix_stops]
                suffix_specs = [(s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in active_route.stops[prefix_len:]]
                vehicle = vehicles_by_id[active_route.route_id]
                v_idx = vehicle_idx_by_id[active_route.route_id]
                driver = drivers_by_slot[(active_route.driver_id, active_route.service_day_index)]

                # Pre-screen all candidate slots with cheap timeline + lower-bound cost before 3D packing.
                feasible_slots: list[tuple[int, list[tuple[Literal['PICKUP', 'DELIVERY'], str, list[str], list[str]]], ScheduledTimelineResult]] = []
                for _, p_pos, d_pos in top_pairs:
                    cand_suf = list(suffix_specs)
                    cand_suf.insert(p_pos, pickup_spec)
                    cand_suf.insert(d_pos + 1, delivery_spec)
                    sim = _simulate_full_route(
                        original, vehicle, v_idx, prefix_specs + cand_suf,
                        order_by_id, order_node_index_by_id, active_route.start_time_sec,
                        initial_weekly_driving_sec=active_initial_weekly, anchor=saved_anchor,
                    )
                    if not sim.feasible or route_stops_have_cargo_conflict(sim.scheduled_stops, order_by_id):
                        continue
                    if any(
                        (s.arrival_time_sec, s.departure_time_sec) != (p.arrival_time_sec, p.departure_time_sec)
                        for s, p in zip(sim.scheduled_stops[:prefix_len], prefix_stops, strict=True)
                    ):
                        continue
                    lb_delta = _demo_timeline_cost(
                        original, vehicle, driver, v_idx, sim, [], order_by_id, order_node_index_by_id,
                    ) - base_cost
                    cap_delta = best_choice[0] if best_choice is not None else remaining_savings
                    if lb_delta < cap_delta:
                        feasible_slots.append((lb_delta, cand_suf, sim))

                feasible_slots.sort(key=lambda item: item[0])
                for lb_delta, cand_suf, sim in feasible_slots[:3]:
                    if monotonic() >= donor_deadline:
                        break
                    cap_delta = best_choice[0] if best_choice is not None else remaining_savings
                    if lb_delta >= cap_delta:
                        break
                    ok_3d, placements_3d = _validate_suffix_with_frozen_onboard(
                        vehicle, original.demo_stacking, frozen, cand_suf, items_by_id,
                        deadline=min(donor_deadline, monotonic() + 0.25),
                        cost_policy=original.policy,
                    )
                    if not ok_3d:
                        continue
                    full_cost = _demo_timeline_cost(
                        original, vehicle, driver, v_idx, sim,
                        [s.placed_items for s in prefix_stops] + placements_3d,
                        order_by_id, order_node_index_by_id,
                    )
                    delta = full_cost - base_cost
                    if delta >= cap_delta:
                        continue
                    cand_route = _project_timeline(active_route, sim, prefix_stops, placements_3d)
                    trial_plan = [cand_route if i == t_idx else r for i, r in enumerate(trial_routes)]
                    if check_cross_day_resource_conflicts(
                        trial_plan, vehicles_by_id, min_inter_trip_rest_sec=rest,
                        max_weekly_driving_sec=weekly, driver_by_id=drivers_by_id,
                    ):
                        continue
                    best_choice = (delta, t_idx, cand_route)
                    break

            if best_choice is None:
                all_absorbed = False
                break
            best_delta, best_idx, updated_active = best_choice
            trial_routes[best_idx] = updated_active
            total_added_cost += best_delta

        if all_absorbed and total_added_cost < donor_cost:
            updated_routes = trial_routes
            removed_departure_ids.add(donor_orig_id)
            absorbed_orders.update(o.id for o in donor_orders)

    return updated_routes, absorbed_orders, removed_departure_ids


def _find_a1_empty_split(route: ReplayRoute, checkpoint: int) -> tuple[list[ReplayStop], list[ReplayStop]] | None:
    """Split an active multi-day route immediately after committed stop A1 when onboard cargo empties at A1."""
    past = [s for s in route.stops if s.departure_time_sec <= checkpoint]
    rem = [s for s in route.stops if s.departure_time_sec > checkpoint]
    if len(rem) <= 1:
        return None
    prefix = past + [rem[0]]
    suffix = rem[1:]
    onboard = {p for s in prefix for p in s.items_loaded} - {p for s in prefix for p in s.items_unloaded}
    if onboard:
        return None
    if {s.order_id for s in prefix} & {s.order_id for s in suffix}:
        return None
    return prefix, suffix


def _driving_carried_to_slot(routes: list[ReplayRoute], starts: int, origin: int) -> int:
    cutoff = starts - (starts - origin) % WEEK_SEC
    carried = 0
    for route in routes:
        drives, reservation = route_driving_reservation(route)
        carried += sum(max(0, min(end, starts) - max(begin, cutoff)) for begin, end in drives)
        if reservation is not None:
            begin, end, total = reservation
            carried += min(total, max(0, min(end, starts) - max(begin, cutoff)))
    return carried


def eligible_routes(replay: Replay, routes: tuple[ReplayRoute, ...], day: int) -> tuple[tuple[ReplayRoute, ...], tuple[ReplayRoute, ...]]:
    vehicles = {vehicle.id: vehicle for vehicle in replay.request.vehicles}
    candidate_ids = {index for index, route in enumerate(routes) if route.start_time_sec >= shift_start(day)
                     and route.end_time_sec <= shift_end(day) and (not replay.branch or vehicles[route.route_id].crew_branch_id == replay.branch)}
    while candidate_ids:
        fixed_orders = {stop.order_id for index, route in enumerate(routes) if index not in candidate_ids for stop in route.stops}
        eligible = {index for index in candidate_ids if all(stop.order_id not in fixed_orders for stop in routes[index].stops)}
        if eligible == candidate_ids:
            break
        candidate_ids = eligible
    return (tuple(route for index, route in enumerate(routes) if index in candidate_ids),
            tuple(route for index, route in enumerate(routes) if index not in candidate_ids))


def _solve_rolling_horizon_pool(
    replay: Replay,
    routes: list[ReplayRoute],
    day: int,
    order_catalog: list[OrderPair],
    order_indexes: list[int],
    remaining_new_ids: set[str],
    solver_settings: DemoSolverSettings,
    deadline: float,
    broad_multi_day: bool,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[tuple[ReplayRoute, ...], int] | None:
    """Run MultiStartFleetOptimizer over released post-A1 suffixes + future routes + remaining new orders."""
    original = replay.request
    checkpoint = (day - 1) * DAY
    start_of_shift, end_of_shift = shift_start(day), shift_end(day)
    vehicles_by_id = {v.id: v for v in original.vehicles}
    vehicle_idx_by_id = {v.id: i for i, v in enumerate(original.vehicles)}
    order_idx_by_id = {o.id: idx for idx, o in zip(order_indexes, order_catalog)}
    order_by_id = {o.id: o for o in order_catalog}
    drivers_by_source: dict[str, list] = defaultdict(list)
    for d in original.drivers:
        drivers_by_source[d.source_driver_id or d.id].append(d)

    active_splits: dict[int, tuple[list[ReplayStop], list[ReplayStop]]] = {}
    future_ids: set[int] = set()
    for idx, route in enumerate(routes):
        v = vehicles_by_id.get(route.route_id)
        if v is None or (replay.branch and v.crew_branch_id != replay.branch):
            continue
        if broad_multi_day:
            if route.start_time_sec >= checkpoint:
                future_ids.add(idx)
            elif route.start_time_sec < checkpoint < route.end_time_sec:
                split = _find_a1_empty_split(route, checkpoint)
                if split is not None:
                    active_splits[idx] = split
        else:
            if route.start_time_sec >= start_of_shift and route.end_time_sec <= end_of_shift:
                future_ids.add(idx)

    while True:
        fixed_orders: set[str] = set()
        for idx, route in enumerate(routes):
            if idx in future_ids:
                continue
            kept_stops = active_splits[idx][0] if idx in active_splits else route.stops
            for stop in kept_stops:
                fixed_orders.add(stop.order_id)
        new_future = {idx for idx in future_ids if all(s.order_id not in fixed_orders for s in routes[idx].stops)}
        new_splits = {idx: sp for idx, sp in active_splits.items() if all(s.order_id not in fixed_orders for s in sp[1])}
        if new_future == future_ids and set(new_splits) == set(active_splits):
            break
        future_ids, active_splits = new_future, new_splits

    released_order_ids: set[str] = set()
    for idx in future_ids:
        released_order_ids.update(s.order_id for s in routes[idx].stops)
    for _, suf in active_splits.values():
        released_order_ids.update(s.order_id for s in suf)

    target_ids = released_order_ids | remaining_new_ids
    if not target_ids:
        return tuple(routes), 0

    order_inputs = [(idx, o) for idx, o in zip(order_indexes, order_catalog) if o.id in target_ids]
    orders = [o for _, o in order_inputs]

    fixed_routes = [route for idx, route in enumerate(routes) if idx not in future_ids and idx not in active_splits]
    vehicle_busy: dict[str, list[ReplayRoute]] = defaultdict(list)
    driver_busy: dict[str, list[ReplayRoute]] = defaultdict(list)
    for route in fixed_routes:
        vehicle_busy[route.vehicle_id].append(route)
        driver_busy[route.driver_id].append(route)

    rest = original.policy.driving_rest_policy
    gap = rest.min_inter_trip_rest_sec if rest and rest.enabled else 0

    def stop_node_index(stop: ReplayStop) -> int:
        oi = order_idx_by_id[stop.order_id]
        return len(original.vehicles) + 2 * oi + (0 if stop.stop_type == 'PICKUP' else 1)

    def stop_location(stop: ReplayStop):
        o = order_by_id[stop.order_id]
        return o.pickup_location if stop.stop_type == 'PICKUP' else o.delivery_location

    vehicles = []
    vehicle_nodes: list[int] = []
    drivers = []
    cont_vehicle_ids: set[str] = set()
    cont_driver_ids: set[str] = set()
    cont_meta: dict[str, tuple[ReplayRoute, list[ReplayStop], int, int, DemoRouteAnchor | None, int]] = {}
    anchor_indexes = {oid: len(original.vehicles) + 2 * oi for oid, oi in order_idx_by_id.items()}
    extra_end_nodes: dict[str, int] = {}

    for idx, (prefix, _) in active_splits.items():
        route = routes[idx]
        orig_v = vehicles_by_id[route.route_id]
        orig_v_idx = vehicle_idx_by_id[route.route_id]
        phys_v = orig_v.source_vehicle_id or orig_v.id
        phys_d = route.driver_id
        cont_vehicle_ids.add(phys_v)
        cont_driver_ids.add(phys_d)
        anchor = prefix[-1]
        anchor_day_idx = max(day - 1, anchor.departure_time_sec // DAY)
        cont_branch = f'cont:{phys_d}'
        prev_n = orig_v_idx
        prefix_drive = 0
        for s in prefix:
            sn = stop_node_index(s)
            prefix_drive += int(original.duration_matrix_seconds[prev_n][sn])
            prev_n = sn
        prefix_drive = min(prefix_drive, route.total_driving_sec)
        cont_vid = f'{orig_v.id}::cont:{day}'
        cont_v = orig_v.model_copy(update={
            'id': cont_vid,
            'source_vehicle_id': phys_v,
            'crew_branch_id': cont_branch,
            'service_day_index': anchor_day_idx,
            'available_start_sec': anchor.departure_time_sec,
            'available_end_sec': max(orig_v.available_end_sec, route.end_time_sec + DAY),
            'depot': stop_location(anchor),
            'end_depot': orig_v.depot,
            'return_to_depot': True,
            'fixed_operating_cost_vnd': 0,
        })
        vehicles.append(cont_v)
        vehicle_nodes.append(stop_node_index(anchor))
        extra_end_nodes[cont_vid] = orig_v_idx

        base_d = next((d for d in drivers_by_source[phys_d] if d.service_day_index == anchor_day_idx), drivers_by_source[phys_d][0])
        old_slot_d = next((d for d in drivers_by_source[phys_d] if d.service_day_index == route.service_day_index), base_d)
        orig_base_drive = old_slot_d.initial_weekly_driving_sec
        saved_anchor = _read_route_anchor(
            original, route, prefix, orig_v_idx, anchor_indexes, orig_base_drive,
        )
        cont_meta[cont_vid] = (route, prefix, prefix_drive, orig_v_idx, saved_anchor, orig_base_drive)
        reserved_drive = prefix_drive + _driving_carried_to_slot(driver_busy[phys_d], anchor_day_idx * DAY, calendar_week_origin(original.drivers))
        drivers.append(base_d.model_copy(update={
            'id': f'{phys_d}::cont:{day}',
            'source_driver_id': phys_d,
            'crew_branch_id': cont_branch,
            'service_day_index': anchor_day_idx,
            'allows_overnight': True,
            'available_end_sec': None,
            'trip_base_pay_vnd': 0,
            'initial_weekly_driving_sec': base_d.initial_weekly_driving_sec + reserved_drive,
        }))

    if broad_multi_day:
        max_horizon_day = max([
            day - 1,
            *(routes[idx].start_time_sec // DAY for idx in future_ids),
            *(pre[-1].departure_time_sec // DAY for pre, _ in active_splits.values()),
        ])
        for vi, v in enumerate(original.vehicles):
            if (replay.branch and v.crew_branch_id != replay.branch) or not (day - 1 <= v.service_day_index <= max_horizon_day):
                continue
            phys_v = v.source_vehicle_id or v.id
            if phys_v in cont_vehicle_ids:
                continue
            s0 = max(v.service_day_index * DAY + 8 * 3600, v.available_start_sec)
            if any(fr.end_time_sec > s0 and fr.start_time_sec < v.available_end_sec for fr in vehicle_busy[phys_v]):
                continue
            vehicles.append(v.model_copy(update={'available_start_sec': s0}))
            vehicle_nodes.append(vi)

        for d in original.drivers:
            if (replay.branch and d.crew_branch_id != replay.branch) or not (day - 1 <= d.service_day_index <= max_horizon_day):
                continue
            phys_d = d.source_driver_id or d.id
            if phys_d in cont_driver_ids:
                continue
            s0 = d.service_day_index * DAY + 8 * 3600
            busy = driver_busy[phys_d]
            if any(fr.end_time_sec + gap > s0 and fr.start_time_sec - gap < (d.available_end_sec or s0 + 4 * DAY) for fr in busy):
                continue
            reserved_drive = _driving_carried_to_slot(busy, s0, calendar_week_origin(original.drivers))
            drivers.append(d.model_copy(update={'initial_weekly_driving_sec': d.initial_weekly_driving_sec + reserved_drive}))
    else:
        def available_end(available: int, busy: list[ReplayRoute], min_gap: int) -> int:
            end = min(end_of_shift, available)
            for fr in busy:
                if fr.end_time_sec + min_gap <= start_of_shift:
                    continue
                end = min(end, fr.start_time_sec - min_gap)
            return end

        for vi, v in enumerate(original.vehicles):
            if (replay.branch and v.crew_branch_id != replay.branch) or v.service_day_index != day - 1:
                continue
            end = available_end(v.available_end_sec, vehicle_busy[v.source_vehicle_id or v.id], 0)
            start = max(start_of_shift, v.available_start_sec)
            if end > start:
                vehicle_nodes.append(vi)
                vehicles.append(v.model_copy(update={'available_start_sec': start, 'available_end_sec': end}))

        for d in original.drivers:
            if (replay.branch and d.crew_branch_id != replay.branch) or d.service_day_index != day - 1:
                continue
            phys_d = d.source_driver_id or d.id
            busy = driver_busy[phys_d]
            end = available_end(d.available_end_sec or end_of_shift, busy, gap)
            if end <= start_of_shift:
                continue
            reserved_drive = _driving_carried_to_slot(busy, start_of_shift, calendar_week_origin(original.drivers))
            drivers.append(d.model_copy(update={
                'available_end_sec': end,
                'allows_overnight': False,
                'initial_weekly_driving_sec': d.initial_weekly_driving_sec + reserved_drive,
            }))

    if not vehicles or not drivers:
        return None

    known_keys: set[str] = set()
    known_coords: set[tuple[float, float]] = set()
    for v in vehicles:
        for k in (v.depot.id, v.depot.source_location_id, v.depot.warehouse_location_id):
            if k:
                known_keys.add(k)
        known_coords.add((round(v.depot.latitude, 6), round(v.depot.longitude, 6)))
    for o in orders:
        for loc in (o.pickup_location, o.delivery_location):
            for k in (loc.id, loc.source_location_id, loc.warehouse_location_id):
                if k:
                    known_keys.add(k)
            known_coords.add((round(loc.latitude, 6), round(loc.longitude, 6)))

    extra_nodes: list[int] = []
    seen_extra: set[str] = set()
    for v in vehicles:
        if v.end_depot is None:
            continue
        key = v.end_depot.warehouse_location_id or v.end_depot.source_location_id or v.end_depot.id
        end_keys = {k for k in (v.end_depot.id, v.end_depot.source_location_id, v.end_depot.warehouse_location_id) if k}
        coord = (round(v.end_depot.latitude, 6), round(v.end_depot.longitude, 6))
        if not (end_keys & known_keys) and coord not in known_coords and key not in seen_extra:
            seen_extra.add(key)
            extra_nodes.append(extra_end_nodes[v.id])

    nodes = (
        vehicle_nodes
        + [node for oi, _ in order_inputs for node in (len(original.vehicles) + 2 * oi, len(original.vehicles) + 2 * oi + 1)]
        + extra_nodes
    )
    matrix = original.matrix_payload_for_nodes(nodes)
    remaining_seconds = int(deadline - monotonic())
    if remaining_seconds < 1:
        raise HTTPException(504, 'Hết thời gian tính lịch demo. Hãy thử lại.')
    request = FleetOptimizationRequest.model_validate({
        'job_id': f'schedule-demo-{uuid4()}',
        'orders': orders,
        'vehicles': vehicles,
        'drivers': drivers,
        'policy': original.policy,
        'demo_stacking': original.demo_stacking,
        'calendar_work_minutes_by_day': original.calendar_work_minutes_by_day,
        **solver_settings.request_fields(remaining_seconds),
        **matrix,
    })
    if not _SOLVER_SLOTS.acquire(blocking=False):
        raise HTTPException(429, 'Demo đang bận chạy tối ưu. Vui lòng thử lại.')
    try:
        batch = _create_multi_start_optimizer(
            request,
            cancel_event=cancel_event,
            stop_event=stop_event,
            progress_callback=progress_callback,
        ).solve(max_candidates=1)
    finally:
        _SOLVER_SLOTS.release()

    if not batch.candidates:
        if not broad_multi_day and batch.no_plan_status == 'TIMEOUT':
            raise HTTPException(504, 'Hết thời gian tính lịch demo. Hãy thử lại.')
        return None
    plan = batch.candidates[0].result
    if plan.status != 'SUCCESS' or plan.unassigned_orders or any(not route.spatial_validation.is_valid for route in plan.routes):
        return None

    projected = [project_route(route) for route in plan.routes]
    verify_manifest(tuple(projected), orders)

    # Stitch continuation routes back onto their locked past + A1 prefixes
    def _prefix_timeline_and_rests(
        old_route: ReplayRoute,
        prefix: list[ReplayStop],
        saved_anchor: DemoRouteAnchor | None,
    ) -> tuple[list[RouteTimelineSegment], list[RestBreakRecord]]:
        prefix_len = len(prefix)
        if old_route.timeline and published_driving_intervals(old_route) is not None:
            prefix_tl = [seg.model_copy() for seg in old_route.timeline if seg.leg_after_sequence < prefix_len]
            prefix_rests = [rb.model_copy() for rb in old_route.rest_breaks if rb.leg_after_sequence < prefix_len]
            if prefix_tl and prefix_tl[-1].end_time_sec == prefix[-1].departure_time_sec:
                return prefix_tl, prefix_rests
        if saved_anchor is not None and len(saved_anchor.stop_travel_secs) == prefix_len:
            prefix_stops = [
                SimpleNamespace(
                    sequence=i,
                    arrival_time_sec=stop.arrival_time_sec,
                    departure_time_sec=stop.departure_time_sec,
                    travel_time_sec=drive_sec,
                )
                for i, (stop, drive_sec) in enumerate(zip(prefix, saved_anchor.stop_travel_secs, strict=True), start=1)
            ]
            rebuilt = schedule_segments(
                old_route.start_time_sec, prefix[-1].departure_time_sec, prefix_stops, 0, saved_anchor.rests,
            )
            if rebuilt is not None:
                return list(rebuilt), [rb.model_copy() for rb in saved_anchor.rests]
        return [], []

    final_routes: list[ReplayRoute] = list(fixed_routes)
    used_cont_ids: set[str] = set()
    for p_route in projected:
        if p_route.route_id in cont_meta:
            old_route, prefix, prefix_drive, _, saved_anchor, _ = cont_meta[p_route.route_id]
            used_cont_ids.add(p_route.route_id)
            prefix_len = len(prefix)
            prefix_tl, prefix_rests = _prefix_timeline_and_rests(old_route, prefix, saved_anchor)
            stitched_tl: list[RouteTimelineSegment] = []
            if prefix_tl and p_route.timeline:
                suffix_tl = [
                    seg.model_copy(update={
                        'leg_after_sequence': prefix_len + seg.leg_after_sequence,
                        'stop_sequence': (prefix_len + seg.stop_sequence if seg.stop_sequence is not None else None),
                    })
                    for seg in p_route.timeline
                ]
                stitched_tl = prefix_tl + suffix_tl
            stitched_rests = (
                prefix_rests + [rb.model_copy(update={'leg_after_sequence': prefix_len + rb.leg_after_sequence}) for rb in p_route.rest_breaks]
                if prefix_tl else []
            )
            total_drive = (
                sum(seg.end_time_sec - seg.start_time_sec for seg in stitched_tl if seg.type == 'DRIVE')
                if stitched_tl else (prefix_drive + p_route.total_driving_sec)
            )
            mandatory_rest = (
                sum(rb.duration_sec for rb in stitched_rests)
                if prefix_tl else ((saved_anchor.rest_sec if saved_anchor is not None else 0) + p_route.mandatory_rest_sec)
            )
            final_routes.append(ReplayRoute(
                route_id=old_route.route_id,
                vehicle_id=old_route.vehicle_id,
                driver_id=old_route.driver_id,
                service_day_index=old_route.service_day_index,
                start_time_sec=old_route.start_time_sec,
                end_time_sec=max(prefix[-1].departure_time_sec, p_route.end_time_sec),
                end_location=p_route.end_location,
                total_driving_sec=total_drive,
                mandatory_rest_sec=mandatory_rest,
                rest_breaks=stitched_rests,
                timeline=stitched_tl,
                stops=list(prefix) + list(p_route.stops),
            ))
        else:
            final_routes.append(p_route)

    # Unused continuation vehicles finish cleanly after locked A1 and return to home depot
    for cont_vid, (old_route, prefix, prefix_drive, orig_v_idx, saved_anchor, orig_base_drive) in cont_meta.items():
        if cont_vid in used_cont_ids:
            continue
        anchor = prefix[-1]
        leg_dur = original.duration_matrix_seconds[stop_node_index(anchor)][orig_v_idx]
        if not math.isfinite(leg_dur) or leg_dur < 0:
            return None
        init_state = (
            saved_anchor.state
            if saved_anchor is not None
            else DriverRestState(total_driving_sec=orig_base_drive + prefix_drive)
        )
        return_arrival, return_rest, return_breaks, end_state, err = simulate_driving_leg(
            anchor.departure_time_sec,
            leg_dur,
            init_state,
            original.policy.driving_rest_policy,
            len(prefix),
        )
        if err is not None:
            return None
        prefix_len = len(prefix)
        prefix_tl, prefix_rests = _prefix_timeline_and_rests(old_route, prefix, saved_anchor)
        end_sec = max(anchor.departure_time_sec, int(round(return_arrival)))
        return_drive_sec = min(max(0, end_sec - anchor.departure_time_sec - return_rest), max(0, round(leg_dur)))
        return_tl = schedule_segments(
            anchor.departure_time_sec,
            end_sec,
            [],
            return_drive_sec,
            [rb.model_copy(update={'leg_after_sequence': 0}) for rb in return_breaks],
        ) if prefix_tl else None
        stitched_tl = (
            prefix_tl + [seg.model_copy(update={'leg_after_sequence': prefix_len}) for seg in return_tl]
            if (prefix_tl and return_tl is not None) else []
        )
        combined_rests = (prefix_rests if prefix_tl else (list(saved_anchor.rests) if saved_anchor is not None else [])) + list(return_breaks)
        combined_rest_sec = (sum(rb.duration_sec for rb in prefix_rests) if prefix_tl else (saved_anchor.rest_sec if saved_anchor is not None else 0)) + return_rest
        total_drive = (
            sum(seg.end_time_sec - seg.start_time_sec for seg in stitched_tl if seg.type == 'DRIVE')
            if stitched_tl else max(prefix_drive, end_state.total_driving_sec - orig_base_drive)
        )
        final_routes.append(ReplayRoute(
            route_id=old_route.route_id,
            vehicle_id=old_route.vehicle_id,
            driver_id=old_route.driver_id,
            service_day_index=old_route.service_day_index,
            start_time_sec=old_route.start_time_sec,
            end_time_sec=end_sec,
            end_location=original.vehicles[orig_v_idx].depot,
            total_driving_sec=total_drive,
            mandatory_rest_sec=combined_rest_sec or sum(item.duration_sec for item in combined_rests),
            rest_breaks=combined_rests,
            timeline=stitched_tl,
            stops=list(prefix),
        ))

    rest_gap, weekly_limit = resolve_rest_policy_limits(original.policy.driving_rest_policy)
    if check_cross_day_resource_conflicts(
        final_routes,
        vehicles_by_id,
        min_inter_trip_rest_sec=rest_gap,
        max_weekly_driving_sec=weekly_limit,
        driver_by_id={d.id: d for d in original.drivers},
    ):
        return None

    verify_manifest(tuple(final_routes), order_catalog)
    return tuple(final_routes), len(released_order_ids)


def _daily_resource_conflicts(base: FleetOptimizationRequest, routes: tuple[ReplayRoute, ...]) -> bool:
    policy = base.policy.driving_rest_policy
    if policy and policy.enabled and policy.max_daily_work_sec:
        workload: Counter[tuple[str, int]] = Counter()
        for route in routes:
            for day, seconds in _daily_work(route.timeline).items():
                key = (route.driver_id, day)
                # Separate trips may not independently consume the same daily allowance.
                if workload[key] and workload[key] + seconds > policy.max_daily_work_sec:
                    return True
                workload[key] += seconds
                if workload[key] > policy.max_daily_work_sec + policy.max_overtime_minutes * 60:
                    return True
    gap, weekly = resolve_rest_policy_limits(base.policy.driving_rest_policy)
    return check_cross_day_resource_conflicts(
        routes, {vehicle.id: vehicle for vehicle in base.vehicles}, min_inter_trip_rest_sec=gap,
        max_weekly_driving_sec=weekly, driver_by_id={driver.id: driver for driver in base.drivers},
    )


def _release_daily_unpicked(replay: Replay, routes: tuple[ReplayRoute, ...], day: int,
                            order_by_id: dict[str, OrderPair], indexes: dict[str, int],
                            items: dict[str, CargoItem], deadline: float, *,
                            retained: set[str] | None = None) -> tuple[tuple[ReplayRoute, ...], set[str]]:
    base = replay.request
    checkpoint = (day - 1) * DAY
    vehicle_slots = {vehicle.id: (i, vehicle) for i, vehicle in enumerate(base.vehicles)}
    drivers_by_slot = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
    active = [
        route for route in routes
        if route.start_time_sec < checkpoint < route.end_time_sec and not _has_transfer_stop(route)
    ]
    route_count = Counter(oid for route in routes for oid in {stop.order_id for stop in route.stops})
    replacements = {}
    required: set[str] = set()
    for n, route in enumerate(active):
        now = monotonic()
        if now >= deadline:
            break
        slot = vehicle_slots.get(route.route_id)
        if slot is None:
            continue
        index, vehicle = slot
        prefix_len = _locked_prefix_length(route, checkpoint)
        prefix = route.stops[:prefix_len]
        if not prefix:
            continue
        suffix = route.stops[prefix_len:]
        locked = {stop.order_id for stop in prefix} | (retained or set())
        released = {stop.order_id for stop in suffix if stop.items_loaded
                    and route_count[stop.order_id] == 1 and not order_by_id[stop.order_id].split_group_id
                    and min(order_by_id[stop.order_id].pickup_window_end_sec,
                            order_by_id[stop.order_id].delivery_window_end_sec) >= replay.window(day)[0]} - locked
        if not released:
            continue
        onboard = {pid for stop in prefix for pid in stop.items_loaded} - {pid for stop in prefix for pid in stop.items_unloaded}
        if onboard != {item.item_id for item in prefix[-1].placed_items}:
            continue
        driver = drivers_by_slot.get((route.driver_id, route.service_day_index))
        initial_weekly = driver.initial_weekly_driving_sec if driver is not None else 0
        anchor = _read_route_anchor(base, route, prefix, index, indexes, initial_weekly)
        if anchor is None:
            continue
        frozen = _extract_onboard_nodes_after_prefix(route, prefix_len, vehicle, items, base.demo_stacking)
        if frozen is None:
            continue
        specs = [(stop.stop_type, stop.order_id, stop.items_loaded, stop.items_unloaded)
                 for stop in (*prefix, *suffix) if stop.order_id not in released]
        sim = _simulate_full_route(base, vehicle, index, specs, order_by_id, indexes, route.start_time_sec,
                                   initial_weekly_driving_sec=initial_weekly, anchor=anchor)
        if not sim.feasible or route_stops_have_cargo_conflict(sim.scheduled_stops, order_by_id):
            continue
        ok, placements = _validate_suffix_with_frozen_onboard(
            vehicle, base.demo_stacking, frozen, specs[prefix_len:], items,
            min(deadline, now + (deadline - now) / (len(active) - n)), base.policy,
        )
        if ok:
            replacements[route.route_id] = _project_timeline(route, sim, prefix, placements)
            required.update(released)
    if not required:
        return routes, set()
    updated = tuple(replacements.get(route.route_id, route) for route in routes)
    if _daily_resource_conflicts(base, updated):
        return routes, set()
    return updated, required


def _rolling_patience_seconds(
    order_count: int, package_count: int, matched_crews: int,
) -> int:
    """ALNS idle seconds based on the backlog before selection."""
    if order_count <= 30 and package_count <= 151:
        if matched_crews == 3:
            return 40
        if matched_crews == 4:
            return 20
    return 80


def _daily_request(replay: Replay, day: int, fixed_routes: tuple[ReplayRoute, ...],
                   catalog: list[OrderPair], indexes: dict[str, int], required: set[str],
                   settings: DemoSolverSettings, deadline: float, *,
                   reopened_ids: set[str] | None = None,
                   shared_waiting_ids: list[str] | None = None) -> FleetOptimizationRequest | None:
    original = replay.request
    starts, ends = replay.window(day)
    gap, weekly_limit = resolve_rest_policy_limits(original.policy.driving_rest_policy)
    vehicles = []
    vehicle_by_id = {vehicle.id: (index, vehicle) for index, vehicle in enumerate(original.vehicles)}
    orders_by_id = {order.id: order for order in catalog}
    for index, vehicle in enumerate(original.vehicles):
        if vehicle.service_day_index != day - 1:
            continue
        physical = vehicle.source_vehicle_id or vehicle.id
        duties = [route for route in fixed_routes if route.vehicle_id == physical]
        if any(route.service_day_index == day - 1 or route.end_time_sec > vehicle.available_start_sec for route in duties):
            continue
        last = max(duties, key=lambda route: route.end_time_sec, default=None)
        if last is not None:
            previous_slot = vehicle_by_id.get(last.route_id)
            if previous_slot is None:
                continue
            _, last_vehicle = previous_slot
            if last_vehicle.end_depot is not None:
                final_coords = (last_vehicle.end_depot.latitude, last_vehicle.end_depot.longitude)
            elif last_vehicle.return_to_depot:
                final_coords = (last_vehicle.depot.latitude, last_vehicle.depot.longitude)
            elif last.stops:
                stop = last.stops[-1]
                if stop.latitude is not None and stop.longitude is not None:
                    final_coords = (stop.latitude, stop.longitude)
                else:
                    order = orders_by_id.get(stop.order_id)
                    loc = (order.pickup_location if stop.stop_type == 'PICKUP' else order.delivery_location) if order else None
                    final_coords = (loc.latitude, loc.longitude) if loc is not None else None
            else:
                final_coords = None
            if final_coords is None or not all(math.isclose(actual, planned, rel_tol=0, abs_tol=1e-6) for actual, planned in (
                (final_coords[0], vehicle.depot.latitude), (final_coords[1], vehicle.depot.longitude),
            )):
                continue  # No repositioning leg was planned for this crew.
        if max(starts, vehicle.available_start_sec) < min(ends, vehicle.available_end_sec):
            vehicles.append((index, vehicle))
    drivers = []
    for driver in original.drivers:
        if driver.service_day_index != day - 1:
            continue
        physical = driver.source_driver_id or driver.id
        assigned = [route for route in fixed_routes if route.driver_id == physical]
        slot_start = min(
            (v.available_start_sec for _, v in vehicles if is_driver_compatible_with_vehicle(driver, v)),
            default=None,
        )
        if slot_start is None:
            continue
        if any(route.service_day_index == day - 1 or route.end_time_sec + gap > slot_start for route in assigned):
            continue
        used = driver.initial_weekly_driving_sec + _driving_carried_to_slot(assigned, slot_start, calendar_week_origin(original.drivers))
        if weekly_limit is None or used < weekly_limit:
            drivers.append(driver.model_copy(update={'initial_weekly_driving_sec': used}))

    rest_policy = getattr(original.policy, 'driving_rest_policy', None)
    daily_drive = (
        int(rest_policy.max_daily_driving_sec)
        if rest_policy is not None and getattr(rest_policy, 'enabled', True)
        else 36_000
    )
    matching = [(index, vehicle, [d for d in drivers if is_driver_compatible_with_vehicle(d, vehicle)])
                for index, vehicle in vehicles]
    matched_vehicles = []
    used_drivers: set[str] = set()
    crew_seconds = 0
    budgets: list[CrewBudget] = []
    end_nodes = build_vehicle_end_node_indices(original.vehicles, original.orders)
    for index, vehicle, compatible in sorted(matching, key=lambda row: len(row[2])):
        driver = max((d for d in compatible if d.id not in used_drivers
                      and (d.available_end_sec or ends) > max(starts, vehicle.available_start_sec)),
                     key=lambda d: d.available_end_sec or ends, default=None)
        if driver is None:
            continue
        used_drivers.add(driver.id)
        matched_vehicles.append((index, vehicle))
        avail_start = max(starts, vehicle.available_start_sec)
        avail_end = min(vehicle.available_end_sec, driver.available_end_sec or ends)
        window_sec = max(0, avail_end - avail_start)
        shift_span = max(0, min(ends, avail_end) - avail_start)
        overnight = driver.allows_overnight and window_sec > shift_span
        if overnight:
            # The aggregate estimate is only used by fixed-time search. Automatic selection
            # below reserves actual shift time per crew, even for overnight drivers.
            overnight_cap = int(daily_drive * 1.7)
            if weekly_limit is not None:
                overnight_cap = min(overnight_cap, max(0, weekly_limit - driver.initial_weekly_driving_sec))
            crew_seconds += min(window_sec, max(shift_span, overnight_cap))
        else:
            crew_seconds += shift_span
        if shift_span > 0:
            budgets.append(CrewBudget(index, vehicle, shift_span, overnight, end_nodes[index]))
    if crew_seconds == 0:
        return None

    fixed_orders = planned_order_ids(fixed_routes)
    waiting = sorted((o for o in catalog if o.id not in fixed_orders and o.ordered_at_sec < ends
                      and min(o.pickup_window_end_sec, o.delivery_window_end_sec) >= starts),
                     key=lambda o: (o.id not in required, o.ordered_at_sec, o.id))
    waiting_by_id = {order.id: order for order in waiting}
    if not waiting or not required.issubset(waiting_by_id):
        return None
    durations = original.duration_matrix_seconds
    if settings.search_time_seconds is not None:
        effective_search_sec = settings.search_time_seconds
    elif settings.stop_mode == 'FIXED_CEILING':
        effective_search_sec = derive_search_seconds_from_ceiling(settings.max_time_seconds)
    else:
        effective_search_sec = None
    spec = DB_SNAPSHOT_DATASETS.get(replay.dataset_id)
    phase_limits: dict[str, bool | float] = {}
    automatic = settings.stop_mode == 'CONVERGENCE' and effective_search_sec is None
    if automatic:
        alns = _rolling_patience_seconds(
            len({o.source_order_id or o.id for o in waiting}),
            sum(len(o.items) for o in waiting), len(matched_vehicles),
        )
        resolved_patience_sec = (
            float(settings.convergence_patience_seconds)
            if settings.convergence_patience_seconds is not None
            else (original.convergence_patience_seconds or alns)
        )
        phase_limits = {
            'use_savings_initialization': True,
            'convergence_patience_seconds': resolved_patience_sec,
        }
    if shared_waiting_ids is not None:
        # Compare the original routes against exactly the same backlog as the joint solve.
        if not set(shared_waiting_ids).issubset(waiting_by_id):
            return None
        selected = [order for order in waiting if order.id in required]
        selected.extend(waiting_by_id[oid] for oid in shared_waiting_ids)
    elif automatic:
        cap, package_cap = compute_fleet_scaled_rolling_caps(
            matched_crew_count=len(budgets), estimated_order_count=len(waiting),
            required_order_count=len(required), candidate_multiplier=1, add_required_on_top=False,
        )
        if reopened_ids:
            package_cap = min(HARD_MAX_ROLLING_PACKAGES, package_cap + sum(
                len(waiting_by_id[oid].items) for oid in reopened_ids))
        selected = select_by_crew_work(
            waiting, required, budgets, durations, indexes, original.policy, replay.window(day + 1)[0],
            cap, package_cap,
        )
        if not selected or not required.issubset({o.id for o in selected}):
            return None
    else:
        workloads = []
        for order in waiting:
            pickup = indexes[order.id]
            delivery = pickup + 1
            direct = durations[pickup][delivery]
            handling = order.service_seconds('PICKUP') + order.service_seconds('DELIVERY')
            crew_work = []
            for i, vehicle in matched_vehicles:
                if not is_order_compatible_with_vehicle_and_warehouses(order, vehicle):
                    continue
                legs = (durations[i][pickup], direct, durations[delivery][i] if vehicle.return_to_depot else 0)
                if all(math.isfinite(leg) and leg >= 0 for leg in legs):
                    loads = max(1, math.ceil(order.total_weight_kg / vehicle.payload_limit_kg))
                    crew_work.append(max(60, sum(legs) * loads + handling))
            if crew_work:
                workloads.append(min(crew_work))
        if not workloads:
            return None
        # Previously assigned orders count toward the daily target, including draft trips.
        estimated = len(required) or max(1, int(crew_seconds * len(workloads) / sum(workloads)))
        cap, package_cap = compute_fleet_scaled_rolling_caps(
            matched_crew_count=len(matched_vehicles),
            estimated_order_count=estimated,
            required_order_count=len(required),
            effective_search_seconds=effective_search_sec,
            candidate_multiplier=3.0,
            add_required_on_top=False,
        )
        if reopened_ids:
            # Reopened freight already had capacity reserved on the previous plan.
            reopened_packages = sum(len(waiting_by_id[oid].items) for oid in reopened_ids)
            package_cap = min(HARD_MAX_ROLLING_PACKAGES, package_cap + reopened_packages)
        bind_request_grace_context(original)
        selected = select_rolling_dispatch_candidates(
            waiting, required, matched_vehicles, durations, indexes, original.policy,
            replay.window(day + 1)[0], package_cap=package_cap, order_cap=cap,
        )
    nodes = [i for i, _ in vehicles] + [node for o in selected for node in (indexes[o.id], indexes[o.id] + 1)]
    out_vehicles = [v for _, v in vehicles]
    out_drivers = drivers
    next_dispatch_sec: int | None = replay.window(day + 1)[0]
    rolling_required = set(required)
    if replay.dataset_id == 'rolling_100_10_8':
        horizon_vehicles: list[tuple[int, FleetVehicle]] = []
        for index, vehicle in enumerate(original.vehicles):
            if vehicle.service_day_index < day - 1:
                continue
            physical = vehicle.source_vehicle_id or vehicle.id
            duties = [route for route in fixed_routes if route.vehicle_id == physical]
            if any(
                route.service_day_index == vehicle.service_day_index
                or route.end_time_sec > vehicle.available_start_sec
                for route in duties
            ):
                continue
            last = max(duties, key=lambda route: route.end_time_sec, default=None)
            if last is not None:
                prev_slot = vehicle_by_id.get(last.route_id)
                if prev_slot is None:
                    continue
                _, last_vehicle = prev_slot
                if last_vehicle.end_depot is not None:
                    final_coords = (last_vehicle.end_depot.latitude, last_vehicle.end_depot.longitude)
                elif last_vehicle.return_to_depot:
                    final_coords = (last_vehicle.depot.latitude, last_vehicle.depot.longitude)
                elif last.stops:
                    stop = last.stops[-1]
                    if stop.latitude is not None and stop.longitude is not None:
                        final_coords = (stop.latitude, stop.longitude)
                    else:
                        order = orders_by_id.get(stop.order_id)
                        loc = (order.pickup_location if stop.stop_type == 'PICKUP' else order.delivery_location) if order else None
                        final_coords = (loc.latitude, loc.longitude) if loc is not None else None
                else:
                    final_coords = None
                if final_coords is None or not all(
                    math.isclose(actual, planned, rel_tol=0, abs_tol=1e-6)
                    for actual, planned in ((final_coords[0], vehicle.depot.latitude), (final_coords[1], vehicle.depot.longitude))
                ):
                    continue
            horizon_vehicles.append((index, vehicle))
        horizon_drivers: list[DriverProfile] = []
        week_origin = calendar_week_origin(original.drivers)
        for driver in original.drivers:
            if driver.service_day_index < day - 1:
                continue
            physical = driver.source_driver_id or driver.id
            assigned = [route for route in fixed_routes if route.driver_id == physical]
            slot_start = min(
                (v.available_start_sec for _, v in horizon_vehicles
                 if v.service_day_index == driver.service_day_index and is_driver_compatible_with_vehicle(driver, v)),
                default=None,
            )
            if slot_start is None:
                continue
            if any(
                route.service_day_index == driver.service_day_index or route.end_time_sec + gap > slot_start
                for route in assigned
            ):
                continue
            used = driver.initial_weekly_driving_sec + _driving_carried_to_slot(assigned, slot_start, week_origin)
            if weekly_limit is None or used < weekly_limit:
                horizon_drivers.append(driver.model_copy(update={'initial_weekly_driving_sec': used}))
        if horizon_vehicles and horizon_drivers:
            out_vehicles = [v for _, v in horizon_vehicles]
            out_drivers = horizon_drivers
            nodes = [i for i, _ in horizon_vehicles] + [node for o in selected for node in (indexes[o.id], indexes[o.id] + 1)]
            next_dispatch_sec = None
    remaining = int(deadline - monotonic())
    if remaining < 1:
        return None
    if spec is not None and spec.plan_release_batches and next_dispatch_sec is not None:
        rolling_required.update(
            o.id for o in selected if o.pickup_window_end_sec < next_dispatch_sec
        )
    return FleetOptimizationRequest.model_validate({
        'job_id': f'schedule-demo-daily-{uuid4()}', 'orders': selected,
        'vehicles': out_vehicles, 'drivers': out_drivers, 'policy': original.policy,
        'demo_stacking': original.demo_stacking, 'calendar_work_minutes_by_day': original.calendar_work_minutes_by_day,
        'rolling_next_dispatch_sec': next_dispatch_sec, 'rolling_required_order_ids': sorted(rolling_required),
        'rolling_benchmark_drivers': original.drivers,
        'rolling_benchmark_vehicles': original.vehicles,
        **settings.request_fields(remaining), **phase_limits, **original.matrix_payload_for_nodes(nodes),
    })


DemoProgressHook = Callable[[int, str, str, int | None], None]


class ReplanCancelled(Exception):
    pass


def check_replan_cancelled(cancel_event: Event | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise ReplanCancelled


class _ReplanConvergenceRelay:
    """Keep replan UI progress monotonic and preserve pass-1 verified baseline across two-pass solves."""

    def __init__(self, target: Callable[[dict[str, Any]], None] | None) -> None:
        self._target = target
        self._baseline: dict[str, Any] | None = None
        self._last_raw: dict[str, Any] | None = None
        self._elapsed_offset = 0.0

    def begin_followup_pass(self) -> None:
        ref = self._baseline or self._last_raw
        if ref is not None:
            self._elapsed_offset = float(ref.get('elapsed_sec') or self._elapsed_offset or 0.0)

    def callback(self, *, is_followup: bool = False, retained_count: int = 0) -> Callable[[dict[str, Any]], None] | None:
        if self._target is None:
            return None

        def _emit(raw: dict[str, Any]) -> None:
            payload = dict(raw)
            self._last_raw = dict(raw)
            # Intermediate sub-solves must not mark the whole replan job terminal (e.g. CONVERGED).
            payload.pop('stop_reason', None)
            if payload.get('phase') == 'COMPLETED':
                payload['phase'] = 'FINALIZING'
            if not is_followup:
                if payload.get('has_verified_solution'):
                    self._baseline = dict(payload)
                self._target(payload)
                return

            raw_followup_elapsed = float(payload.get('elapsed_sec') or 0.0)
            payload['elapsed_sec'] = round(
                self._elapsed_offset + raw_followup_elapsed, 2,
            )
            if payload.get('last_improved_at') is not None:
                payload['last_improved_at'] = round(
                    self._elapsed_offset + float(payload['last_improved_at']), 2,
                )
            # The fallback keeps the reopened orders on their original trucks.
            if retained_count and self._baseline is not None and payload.get('has_verified_solution'):
                payload['served_count'] = retained_count + int(payload.get('served_count') or 0)
            base = self._baseline
            if base is not None:
                followup_verified = bool(payload.get('has_verified_solution'))
                base_served = int(base.get('served_count') or 0)
                cur_served = int(payload.get('served_count') or 0)
                base_score = base.get('best_score')
                cur_score = payload.get('best_score')
                followup_better = (
                    followup_verified
                    and (
                        cur_served > base_served
                        or (
                            cur_served == base_served
                            and not retained_count  # Different fixed routes require full-plan pricing below.
                            and (
                                base_score is None
                                or (cur_score is not None and int(cur_score) < int(base_score))
                            )
                        )
                    )
                )
                if not followup_better:
                    if payload.get('phase') in ('INITIALIZING', 'P1_CONSTRUCT', 'CONSTRUCTION_HANDOFF'):
                        payload['phase'] = 'DIVERSIFYING'
                    for key in (
                        'has_verified_solution',
                        'served_count',
                        'active_routes',
                        'best_score',
                        'best_operating_cost_vnd',
                        'lowest_operating_cost_vnd',
                        'last_improved_at',
                        'last_improved_sec_ago',
                        'last_reset_reason',
                        'best_cost_with_lateness',
                    ):
                        if key in base:
                            payload[key] = base[key]
                    base_last_imp = base.get('last_improved_at')
                    if base_last_imp is not None:
                        payload['last_improved_sec_ago'] = round(
                            max(0.0, float(payload['elapsed_sec']) - float(base_last_imp)),
                            2,
                        )
                    elif base.get('last_improved_sec_ago') is not None:
                        payload['last_improved_sec_ago'] = round(
                            max(0.0, float(base['last_improved_sec_ago']) + raw_followup_elapsed),
                            2,
                        )
            self._target(payload)

        return _emit


def _minimum_freight_loads(order: OrderPair, request: FleetOptimizationRequest) -> int:
    """Lower bound only. Each allocation still needs a feasible schedule and 3D placement."""
    volume = sum(map(volume_cm3, order.items))
    weight = order.total_weight_kg
    return min((
        max(1, math.ceil(weight / v.payload_limit_kg - 1e-10),
            math.ceil(volume / volume_cm3(v) - 1e-10))
        for v in request.vehicles if is_order_compatible_with_vehicle_and_warehouses(order, v)
    ), default=1)


def _seed_active_freight(
    replay: Replay, fixed: tuple[ReplayRoute, ...], day: int, backlog: list[OrderPair],
    order_by_id: dict[str, OrderPair], indexes: dict[str, int], items: dict[str, CargoItem],
    deadline: float, interrupted: Callable[[], bool],
) -> tuple[list[ReplayRoute], set[str]]:
    """Commit an oversized order only after its last package has a validated ride."""
    routes = list(fixed)
    seeded: set[str] = set()
    loads = {o.id: _minimum_freight_loads(o, replay.request) for o in backlog}

    def insert(current: list[ReplayRoute], orders: list[OrderPair], limit: float):
        return _optimize_active_onboard_routes(
            replay, current, day, orders, order_by_id, indexes, items, limit,
            include_empty_suffix=True, departure_options={}, seed_departures=True,
            new_departures=tuple(r for r in current if r.start_time_sec >= (day - 1) * DAY
                                 and not _has_transfer_stop(r)),
            should_stop=interrupted,
        )

    start = monotonic()
    budget = max(0, deadline - start)

    def try_split(order: OrderPair, split_deadline: float) -> None:
        nonlocal routes
        if len(order.items) < 2 or order.split_group_id:
            return
        # Replay stops carry the original ID and the exact package subset.
        count = max(2, loads[order.id])
        if count > len(order.items):
            return
        parts = balanced_package_groups(order, count)
        trial = routes
        for part in parts:
            if not part or interrupted() or monotonic() >= split_deadline:
                break
            allocation = order.model_copy(update={'items': part})
            updated, taken = insert(trial, [allocation], split_deadline)
            if not taken:
                break
            trial = updated
        else:
            routes = trial
            seeded.add(order.id)
    # Divide the first pass among all oversized sources, preserving time for regular orders.
    oversized = [o for o in backlog if loads[o.id] > 1]
    split_end = start + budget * (0.9 if len(oversized) == len(backlog) else 0.5)
    for i, order in enumerate(oversized):
        now = monotonic()
        if now >= split_end or interrupted():
            break
        try_split(order, now + (split_end - now) / (len(oversized) - i))
    # Pre-split orders are already physical parts. Commit the group together.
    groups: dict[str, list[OrderPair]] = {}
    for order in backlog:
        if order.split_group_id:
            groups.setdefault(order.split_group_id, []).append(order)
    for group in groups.values():
        if interrupted() or monotonic() >= deadline:
            break
        updated, added = insert(routes, group, deadline)
        if all(order.id in added for order in group):
            routes = updated
            seeded.update(added)
    remaining = [o for o in backlog if loads[o.id] == 1 and not o.split_group_id]
    if remaining and not interrupted():
        # Try constrained orders first, leaving time for the residual split pass.
        active_slots = {route.route_id for route in routes if route.end_time_sec >= (day - 1) * DAY}
        remaining.sort(key=lambda o: (
            sum(is_order_compatible_with_vehicle_and_warehouses(o, v)
                for v in replay.request.vehicles if v.id in active_slots),
            -o.total_weight_kg, o.id,
        ))
        regular_end = start + budget * 0.68
        for i, order in enumerate(remaining):
            now = monotonic()
            if interrupted() or now >= regular_end:
                break
            routes, added = insert(routes, [order], now + (regular_end - now) / (len(remaining) - i))
            seeded.update(added)
    # Prefer intact loads. Footprint ranks work, never decides 3D feasibility.
    residual = [o for o in remaining if o.id not in seeded and len(o.items) > 1]
    residual.sort(key=lambda o: -sum(it.length_cm * it.width_cm for it in o.items))
    for order in residual:
        if monotonic() >= deadline or interrupted():
            break
        limit = min(deadline, monotonic() + 1.5)
        routes, taken = insert(routes, [order], min(limit, monotonic() + 0.45))
        if taken:
            seeded.update(taken)
        else:
            try_split(order, limit)
    return routes, seeded


def _editable_daily_orders(routes: tuple[ReplayRoute, ...], checkpoint: int,
                           orders: dict[str, OrderPair], starts: int) -> dict[str, ReplayRoute]:
    counts = Counter(oid for route in routes for oid in {s.order_id for s in route.stops})
    result = {}
    for route in routes:
        if _has_transfer_stop(route) or route.end_time_sec <= checkpoint:
            continue
        n = _locked_prefix_length(route, checkpoint)
        locked = {s.order_id for s in route.stops[:n]}
        for stop in route.stops[n:]:
            oid = stop.order_id
            order = orders[oid]
            if (stop.items_loaded and oid not in locked and counts[oid] == 1
                    and not order.split_group_id
                    and min(order.pickup_window_end_sec, order.delivery_window_end_sec) >= starts):
                result[oid] = route
    return result


def _advance_daily_departures(
    replay: Replay, routes: tuple[ReplayRoute, ...], day: int, orders: dict[str, OrderPair],
    indexes: dict[str, int], deadline: float, interrupted: Callable[[], bool],
) -> tuple[ReplayRoute, ...]:
    """Reprice earlier departures without changing the stop sequence or packing."""
    base = replay.request
    starts, ends = replay.window(day)
    slots = {v.id: (i, v) for i, v in enumerate(base.vehicles)}
    drivers = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
    gap, _ = resolve_rest_policy_limits(base.policy.driving_rest_policy)
    best_cost = None
    for pos, route in enumerate(routes):
        if (route.service_day_index != day - 1 or route.start_time_sec <= starts
                or not route.stops or _has_transfer_stop(route) or route.route_id not in slots):
            continue
        i, vehicle = slots[route.route_id]
        driver = drivers.get((route.driver_id, day - 1))
        if driver is None:
            continue
        earliest = max(starts, vehicle.available_start_sec)
        for prior in routes:
            if prior.start_time_sec >= route.start_time_sec:
                continue
            if prior.driver_id == route.driver_id:
                earliest = max(earliest, prior.end_time_sec + gap)
            if prior.vehicle_id == route.vehicle_id:
                earliest = max(earliest, prior.end_time_sec)
        if earliest >= min(route.start_time_sec, ends):
            continue
        if interrupted() or monotonic() >= deadline:
            break
        if best_cost is None:
            best_cost = _demo_recorded_plan_cost(replay, routes, orders, indexes, deadline)
            if best_cost is None:
                break
        specs = [(s.stop_type, s.order_id, s.items_loaded, s.items_unloaded) for s in route.stops]
        sim = _simulate_full_route(
            base, vehicle, i, specs, orders, indexes, earliest,
            initial_weekly_driving_sec=driver.initial_weekly_driving_sec,
            overtime_by_day=_overtime_seconds(route.timeline, base.policy.driving_rest_policy),
        )
        if not sim.feasible:
            continue
        updated = _project_timeline(route.model_copy(update={'start_time_sec': earliest}),
                                    sim, [], [s.placed_items for s in route.stops])
        trial = routes[:pos] + (updated,) + routes[pos + 1:]
        if _daily_resource_conflicts(base, trial):
            continue
        price = _demo_recorded_plan_cost(replay, trial, orders, indexes, deadline)
        if price is not None and price < best_cost:
            routes, best_cost = trial, price
    return routes


def _daily_fleet_alns(
    replay: Replay, routes: tuple[ReplayRoute, ...], day: int, pool: set[str],
    orders: dict[str, OrderPair], indexes: dict[str, int], items: dict[str, CargoItem],
    deadline: float, interrupted: Callable[[], bool], available: FleetOptimizationRequest | None = None,
    handoffs: tuple[DemoTransferHandoff, ...] = (),
    convergence_hook: Callable[[dict[str, Any]], None] | None = None,
    patience_sec: float = 0.0,
) -> tuple[ReplayRoute, ...]:
    """Search across continuing and new routes together, retaining the best complete repair."""
    alns_started = monotonic()
    last_improved_at = alns_started
    last_emit_at = alns_started
    checkpoint = (day - 1) * DAY
    starts, ends = replay.window(day)
    rng = Random(day)
    weights = [1.0, 1.0, 1.0, 2.0]
    routes = _advance_daily_departures(replay, routes, day, orders, indexes, deadline, interrupted)
    best = current = routes
    served = planned_order_ids(routes)
    # Transfer routes never participate, so their manifest is invariant.
    fixed = tuple(r for r in routes if _has_transfer_stop(r))
    fixed_ids = planned_order_ids(fixed)
    oversized_ids = {oid for oid in pool - served if _minimum_freight_loads(orders[oid], replay.request) > 1}
    best_cost = _demo_recorded_plan_cost(replay, routes, orders, indexes, deadline)
    current_cost = best_cost

    def _emit_progress(completed_cycles: int = 0, stop_reason: StopReason | None = None) -> None:
        nonlocal last_emit_at
        if convergence_hook is None:
            return
        now = monotonic()
        last_emit_at = now
        day1_cost = _demo_recorded_plan_cost(
            replay, tuple(r for r in best if r.service_day_index < day - 1), orders, indexes, deadline,
        ) if best_cost is not None else None
        future_cost = (max(0, int(best_cost) - day1_cost)
                       if best_cost is not None and day1_cost is not None else None)
        convergence_hook({
            'phase': 'FINALIZING' if stop_reason else 'ALNS',
            'cycle': completed_cycles,
            'stop_reason': stop_reason,
            'elapsed_sec': round(max(0.0, now - alns_started), 2),
            'stagnant_sec': round(max(0.0, now - last_improved_at), 2),
            'patience_sec': float(patience_sec or 0.0),
            'is_single_pass': True,
            'active_routes': sum(1 for r in best if r.stops),
            'best_score': best_cost,
            'best_operating_cost_vnd': best_cost,
            'day1_cost_vnd': day1_cost,
            'future_cost_vnd': future_cost,
            'served_count': len(served & pool),
            'candidate_count': len(pool),
            'last_improved_sec_ago': round(max(0.0, now - last_improved_at), 2),
            'has_verified_solution': best_cost is not None,
        })

    _emit_progress()
    for iteration in count():
        now_iter = monotonic()
        if interrupted():
            _emit_progress(iteration, 'USER_STOP')
            break
        if now_iter >= deadline:
            _emit_progress(iteration, 'SAFETY_LIMIT')
            break
        if patience_sec > 0 and (now_iter - last_improved_at) >= patience_sec:
            _emit_progress(iteration, 'CONVERGED')
            break
        if now_iter - last_emit_at >= 2.0:
            _emit_progress(iteration)
        editable = _editable_daily_orders(current, checkpoint, orders, starts)
        movable = sorted(oid for oid in pool & editable.keys() if oid not in fixed_ids)
        missing = sorted(pool - served)
        if not movable and not missing:
            _emit_progress(iteration, 'NO_MOVES')
            break
        # Alternate targeted cross-vehicle relocations with larger neighbourhoods.
        operator = 3 if iteration % 3 == 0 else rng.choices(range(4), weights)[0]
        removed: set[str] = set()
        if movable and (iteration or not missing):
            anchor = rng.choice(movable)
            if operator == 0:
                related = movable
            elif operator == 1:
                related = [oid for oid in movable if editable[oid] is editable[anchor]]
            elif operator == 2:
                hub = orders[anchor].pickup_location.id
                related = [oid for oid in movable if orders[oid].pickup_location.id == hub]
            else:
                # Reconsider costly detours, including pickups on continuing routes.
                matrix = replay.request.distance_matrix_meters
                savings: Counter[str] = Counter()
                for route in current:
                    for left, stop, right in zip(route.stops, route.stops[1:], route.stops[2:]):
                        if stop.order_id not in editable:
                            continue
                        a, b, c = (indexes[s.order_id] + (s.stop_type == 'DELIVERY')
                                   for s in (left, stop, right))
                        savings[stop.order_id] += matrix[a][b] + matrix[b][c] - matrix[a][c]
                ranked = sorted(movable, key=lambda oid: -savings[oid])
                related = [ranked[(iteration // 3) % len(ranked)]]
            removed = set(rng.sample(related, min(len(related), rng.randint(1, 4))))
        trial = list(current)
        if available is not None:
            busy = [r for r in current if r.end_time_sec > starts or r.service_day_index == day - 1]
            vehicles = [v for v in available.vehicles
                        if all(r.vehicle_id != (v.source_vehicle_id or v.id) for r in busy)]
            drivers = [d for d in available.drivers
                       if all(r.driver_id != (d.source_driver_id or d.id) for r in busy)]
            rng.shuffle(vehicles)
            rng.shuffle(drivers)
            for driver in drivers:
                vehicle = next((v for v in vehicles if is_driver_compatible_with_vehicle(driver, v)), None)
                if vehicle is None:
                    continue
                vehicles.remove(vehicle)
                start = max(starts, vehicle.available_start_sec)
                trial.append(ReplayRoute(
                    route_id=vehicle.id, vehicle_id=vehicle.source_vehicle_id or vehicle.id,
                    driver_id=driver.source_driver_id or driver.id, service_day_index=day - 1,
                    start_time_sec=start, end_time_sec=start, total_driving_sec=0, stops=[],
                ))
        rng.shuffle(trial)
        if operator == 3 and removed:
            target = orders[next(iter(removed))]
            trial.sort(key=lambda r: -sum(
                orders[s.order_id].pickup_location.id == target.pickup_location.id
                and orders[s.order_id].delivery_location.id == target.delivery_location.id
                for s in r.stops if s.items_loaded
            ))
        trial.sort(key=lambda r: any(editable[oid] is r for oid in removed))
        # Inspect a deterministic part of the backlog before random sampling;
        # oversized freight needs allocations in the same ALNS repair move.
        heavy = [oid for oid in missing if oid in oversized_ids]
        if heavy and iteration % 3 == 0:
            removed = set()
        if iteration == 0 and missing:
            pending = missing
        elif heavy and not removed:
            pending = [heavy[(iteration // 3) % len(heavy)]]
        else:
            pending = sorted(removed) + rng.sample(missing, min(len(missing), 4))
        oversized = not removed and bool(oversized_ids.intersection(pending))
        if iteration == 0 and missing:
            # Cover the whole backlog before exchanging orders for cost savings.
            # Retry the residual on the updated routes while coverage improves.
            candidate = trial
            inserted: set[str] = set()
            # Leave part of the remaining time for checking the complete plan.
            repair_deadline = deadline - min(1.0, max(0.0, deadline - monotonic()) * 0.1)
            while pending and not interrupted() and monotonic() < repair_deadline:
                updated, added = _seed_active_freight(
                    replay, tuple(candidate), day, [orders[oid] for oid in pending], orders, indexes, items,
                    repair_deadline, interrupted,
                )
                if not added.intersection(pending):
                    break
                candidate = updated
                inserted.update(added)
                pending = [oid for oid in pending if oid not in inserted]
        elif oversized:
            # Keep split allocations tentative until the last package has a
            # validated ride. An intact-order insertion cannot repair this case.
            candidate, inserted = _seed_active_freight(
                replay, tuple(trial), day, [orders[oid] for oid in pending], orders, indexes, items,
                min(deadline, monotonic() + 3.0), interrupted,
            )
        else:
            candidate, inserted = _optimize_active_onboard_routes(
                replay, trial, day, [orders[oid] for oid in pending], orders, indexes, items,
                min(deadline, monotonic() + 1.5), include_empty_suffix=True,
                departure_options={oid: (editable[oid], None) for oid in removed},
                new_departures=tuple(r for r in trial if r.start_time_sec >= checkpoint),
                destroy_ids=removed, should_stop=interrupted,
            )
        weights[operator] = 0.85 * weights[operator] + 0.15
        if not inserted or not removed <= inserted:
            continue
        by_route = {r.route_id: r for r in candidate if r.stops}
        proposal = tuple(by_route.pop(r.route_id) for r in current if r.route_id in by_route) + tuple(by_route.values())
        limit = replay.request.policy.max_routes_per_day
        if limit and sum(r.service_day_index == day - 1 for r in proposal) > limit:
            continue
        proposed = planned_order_ids(proposal)
        if not served <= proposed or _daily_resource_conflicts(replay.request, proposal):
            continue
        verify_manifest(proposal, [orders[oid] for oid in proposed], handoffs=handoffs)
        proposal = _advance_daily_departures(replay, proposal, day, orders, indexes, deadline, interrupted)
        cost = _demo_recorded_plan_cost(replay, proposal, orders, indexes, deadline)
        gain = len(proposed) > len(served)
        if cost is not None and (gain or best_cost is None or cost < best_cost):
            best = current = proposal
            best_cost = current_cost = cost
            served = proposed
            weights[operator] += 3 if gain else 1
            last_improved_at = monotonic()
            _emit_progress(iteration + 1)
        elif cost is not None and current_cost is not None:
            temperature = max(1, current_cost * 0.002 * 0.96 ** iteration)
            if cost <= current_cost or rng.random() < math.exp((current_cost - cost) / temperature):
                current, current_cost = proposal, cost
    return best


def _retime_night_services(
    base: FleetOptimizationRequest, routes: tuple[ReplayRoute, ...], checkpoint: int,
    orders: dict[str, OrderPair], indexes: dict[str, int],
) -> tuple[ReplayRoute, ...]:
    policy = base.policy.driving_rest_policy
    vehicles = {v.id: (i, v) for i, v in enumerate(base.vehicles)}
    drivers = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
    retimed = []
    for route in routes:
        for n, stop in enumerate(route.stops):
            duration = stop.departure_time_sec - stop.arrival_time_sec
            if align_service_after_night_rest(stop.arrival_time_sec, duration, policy) != stop.arrival_time_sec:
                break
        else:
            retimed.append(route)
            continue
        if stop.arrival_time_sec < checkpoint or _has_transfer_stop(route):
            raise HTTPException(409, 'Lịch gốc có thao tác trong khung ngủ thuộc phần đã chạy hoặc chuyến trung chuyển đã chốt.')
        slot = vehicles.get(route.route_id)
        driver = drivers.get((route.driver_id, route.service_day_index))
        if slot is None or driver is None:
            raise HTTPException(409, 'Thiếu ca xe hoặc tài xế để tính lại lịch theo khung ngủ.')
        i, vehicle = slot
        prefix = route.stops[:n]
        weekly = driver.initial_weekly_driving_sec
        anchor = _read_route_anchor(base, route, prefix, i, indexes, weekly)
        if anchor is None:
            raise HTTPException(409, 'Không thể giữ nguyên lịch trước điểm cần dời theo khung ngủ.')
        # Keep the committed leg and its cargo. Only service at its destination
        # and the remaining stops may move; never schedule it back into yesterday.
        field = 'pickup_window_start_sec' if stop.stop_type == 'PICKUP' else 'delivery_window_start_sec'
        order = orders[stop.order_id]
        scoped = {**orders, stop.order_id: order.model_copy(update={
            field: max(getattr(order, field), stop.arrival_time_sec),
        })}
        specs = [(s.stop_type, s.order_id, s.items_loaded, s.items_unloaded) for s in route.stops]
        sim = _simulate_full_route(base, vehicle, i, specs, scoped, indexes, route.start_time_sec, weekly, anchor=anchor)
        if not sim.feasible:
            raise HTTPException(409, f'Không thể dời giờ lấy/giao theo khung ngủ: {sim.reason}')
        updated = _project_timeline(route, sim, prefix, [s.placed_items for s in route.stops[n:]])
        # Only timing changed. Preserve the saved order allocations and locations.
        retimed.append(updated.model_copy(update={
            'stops': [s.model_copy(update={'arrival_time_sec': t.arrival_time_sec,
                                           'departure_time_sec': t.departure_time_sec})
                      for s, t in zip(route.stops, sim.scheduled_stops, strict=True)],
            'end_location': route.end_location, 'total_distance_meters': route.total_distance_meters,
        }))
    if all(old is new for old, new in zip(routes, retimed, strict=True)):
        return routes
    result = tuple(retimed)
    if _daily_resource_conflicts(base, result):
        raise HTTPException(409, 'Lịch sau khi dời giờ theo khung ngủ bị xung đột ca xe hoặc tài xế.')
    return result


def _replan_daily(
    replay: Replay,
    previous: DemoSnapshot,
    day: int,
    additions: tuple[DemoAddition, ...],
    settings: DemoSolverSettings,
    progress_hook: DemoProgressHook | None = None,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
    convergence_hook: Callable[[dict[str, Any]], None] | None = None,
) -> DemoSnapshot:
    check_replan_cancelled(cancel_event)
    effective_safety = settings.effective_safety_limit_seconds()
    deadline = monotonic() + effective_safety
    all_additions = previous.additions + additions
    base = replay.request
    catalog = base.orders + added_orders(replay, all_additions)
    order_by_id = {order.id: order for order in catalog}
    items = {item.id: item for order in catalog for item in order.items}
    index_list = list(range(len(base.orders))) + [replay.addition_index(item) for item in all_additions]
    indexes = {o.id: len(base.vehicles) + 2 * i for o, i in zip(catalog, index_list)}
    updates = {'day': day, 'additions': all_additions, 'dispatch_status': None}
    previously_planned = planned_order_ids(previous.routes)
    if progress_hook is not None:
        progress_hook(
            0,
            f'Bước 1/4 · Khóa các chuyến đang chạy đầu Ngày {day}',
            'Giữ nguyên các điểm dừng đã qua và vị trí 3D của kiện hàng còn trên thùng xe…',
            None,
        )
    # A trip that has started stays reserved. An unpublished trip in today's
    # window can be replaced only together with all its orders.
    starts, ends = replay.window(day)
    checkpoint = (day - 1) * DAY
    retimed = _retime_night_services(base, previous.routes, checkpoint, order_by_id, indexes)
    if retimed is not previous.routes:
        previous = previous.model_copy(update={'routes': retimed})
    draft = tuple(
        r for r in previous.routes
        if r.start_time_sec >= checkpoint
        and not _has_transfer_stop(r)
    )
    fixed = tuple(r for r in previous.routes if r not in draft)
    while draft:
        fixed_orders = planned_order_ids(fixed)
        locked = tuple(r for r in draft if planned_order_ids([r]) & fixed_orders)
        if not locked:
            break
        fixed += locked
        draft = tuple(r for r in draft if r not in locked)
    required = planned_order_ids(draft)
    waiting_ids = {o.id for o in catalog} - previously_planned
    active = tuple(r for r in fixed if r.start_time_sec < checkpoint < r.end_time_sec and not _has_transfer_stop(r))
    if not waiting_ids and not required and not active:
        return previous.model_copy(update={**updates, 'replan_candidate_count': 0})
    insertion_budget = min(5, effective_safety * 0.05) if active else 0
    solve_deadline = deadline - insertion_budget
    fleet_search_deadline = solve_deadline
    if settings.search_time_seconds is not None:
        fleet_search_deadline = min(fleet_search_deadline, monotonic() + settings.search_time_seconds)
    # When all waiting orders are already scheduled and no draft departures remain,
    # skip full fleet re-solving and only evaluate cost-saving transfers between active trips.
    needs_fleet_solve = bool(waiting_ids or required)
    seeded: set[str] = set()
    shared_waiting_ids = None
    def interrupted() -> bool:
        check_replan_cancelled(cancel_event)
        return stop_event is not None and stop_event.is_set()

    reopened = {oid: route for oid, route in _editable_daily_orders(fixed, checkpoint, order_by_id, starts).items()
                if route.start_time_sec < checkpoint}
    fleet_pool = required | set(reopened)
    if day >= 2 and waiting_ids:
        # Select once, before seeding, including the crews still on the road
        # for capacity estimation only. Never dispatch those crews twice.
        candidates = [o for o in catalog if o.id in waiting_ids or o.id in fleet_pool]
        demo_ids = {f'N{day}-{addition.code}' for addition in additions if addition.code in DEMO_NEW_ORDER_CODES}
        # Reserve a place in this round's pool. The orders remain optional in the solve.
        pool_required = fleet_pool | demo_ids
        pool = _daily_request(
            replay, day, tuple(r for r in fixed if r not in active), candidates, indexes,
            pool_required, settings, solve_deadline, reopened_ids=set(reopened),
        )
        if pool is not None:
            backlog = [o for o in pool.orders if o.id in waiting_ids]
        else:
            eligible = sorted((o for o in candidates if o.id in waiting_ids and o.ordered_at_sec < ends
                               and min(o.pickup_window_end_sec, o.delivery_window_end_sec) >= starts),
                              key=lambda o: (o.id not in demo_ids, o.ordered_at_sec, o.id))
            # With no free departure slot, only insertion into a continuing trip is possible.
            # For automatic mode let the active-trip insertion audit check the eligible backlog.
            auto_insert = settings.stop_mode == 'CONVERGENCE' and settings.search_time_seconds is None
            cap, packages = compute_fleet_scaled_rolling_caps(
                matched_crew_count=len(active),
                estimated_order_count=len(candidates) if auto_insert else len(fleet_pool) or len(active),
                required_order_count=len(pool_required), effective_search_seconds=settings.search_time_seconds,
                candidate_multiplier=1.0 if auto_insert else 3.0, add_required_on_top=False,
            )
            backlog = []
            for order in eligible if active else ():
                if len(backlog) + len(fleet_pool) >= cap:
                    break
                if order.id in demo_ids or len(order.items) <= packages:
                    backlog.append(order)
                    packages -= len(order.items)
        waiting_ids = {o.id for o in backlog}
        fleet_pool.update(waiting_ids)
        shared_waiting_ids = [o.id for o in backlog]
        needs_fleet_solve = bool(shared_waiting_ids or required)
    if active:
        # Standalone solves only seed the joint search. Reserve the main window
        # for ALNS over the actual continuing routes, including frozen cargo.
        seed_seconds = min(25.0, effective_safety * 0.2,
                           settings.search_time_seconds * 0.2 if settings.search_time_seconds is not None else 25.0)
        solve_deadline = min(fleet_search_deadline, monotonic() + seed_seconds)
    joint_fixed, released = _release_daily_unpicked(
        replay, fixed, day, order_by_id, indexes, items,
        min(solve_deadline, monotonic() + insertion_budget / 2),
        retained=seeded,
    ) if active and needs_fleet_solve else (fixed, set())
    # Use the same waiting orders when comparing the joint and original schedules.
    joint_request = None
    if released:
        joint_request = _daily_request(
            replay, day, joint_fixed, catalog, indexes, required | released, settings, solve_deadline,
            reopened_ids=released, shared_waiting_ids=shared_waiting_ids,
        )
        if joint_request is not None:
            shared_waiting_ids = [order.id for order in joint_request.orders if order.id in waiting_ids]
    baseline_request = (
        _daily_request(replay, day, fixed, catalog, indexes, required, settings, solve_deadline,
                       shared_waiting_ids=shared_waiting_ids)
        if needs_fleet_solve else None
    )
    joint_probe = False
    if joint_request is not None and baseline_request is not None:
        joint_seconds = max(1, int((solve_deadline - monotonic()) * 0.53))
        p1_cap = 22.0 if len(joint_request.orders) >= 200 else (18.0 if len(joint_request.orders) >= 80 else 10.0)
        first_verified_cap = max(
            0.5,
            min(float(joint_seconds), 3600.0, p1_cap + 4.0),
        )
        joint_probe = (
            replay.dataset_id != 'rolling_100_10_8'
            and settings.stop_mode == 'CONVERGENCE'
            and settings.search_time_seconds is None
        )
        if joint_probe:
            # Test reopening cleanly against the same backlog without stalling the main ALNS window.
            joint_seconds = min(joint_seconds, max(1, int(round(first_verified_cap)) + 4))
        elif replay.dataset_id == 'rolling_100_10_8':
            joint_seconds = max(1, int(solve_deadline - monotonic()))
        probe_overrides = (
            {
                'convergence_patience': (
                    min(settings.convergence_patience, 8)
                    if settings.convergence_patience is not None
                    else 8
                ),
                'convergence_min_cycles': 1,
            }
            if joint_probe
            else {}
        )
        joint_request = joint_request.model_copy(
            update={
                **settings.request_fields(joint_seconds),
                **probe_overrides,
                **({'first_verified_timeout_seconds': first_verified_cap} if joint_probe else {}),
            },
        )
    request = joint_request or baseline_request
    if joint_request is None:
        joint_fixed, released = fixed, set()
    if request is None and not active:
        return previous.model_copy(update={**updates, 'replan_candidate_count': 0,
                                           'dispatch_status': 'TIMEOUT' if monotonic() >= deadline else 'NO_AVAILABLE_CREW'})
    routes = fixed + draft if seeded else previous.routes
    new_handoffs: tuple[DemoTransferHandoff, ...] = ()
    fleet_progress: dict[str, Any] | None = None

    def report_fleet(payload: dict[str, Any]) -> None:
        nonlocal fleet_progress
        fleet_progress = dict(payload)
        if convergence_hook is not None:
            convergence_hook(payload)

    status = None
    candidate_count = len(seeded) + (len(request.orders) if request is not None else 0)
    if progress_hook is not None and request is not None:
        progress_hook(
            0 if active else 1,
            (f'Bước 1/4 · Dựng phương án ban đầu toàn lịch Ngày {day}' if active
             else f'Bước 2/4 · Thử xếp lại đơn chưa lấy Ngày {day}' if joint_probe
             else f'Bước 2/4 · Tối ưu đợt cuốn chiếu ca Ngày {day}'),
            f'Đang tối ưu {candidate_count} đơn, gồm {len(released)} đơn chưa lấy được mở lại từ chuyến đang chạy.',
            candidate_count,
        )
    if not _SOLVER_SLOTS.acquire(blocking=False):
        raise HTTPException(429, 'Demo đang bận chạy tối ưu. Vui lòng thử lại.')
    retained_count = len(seeded)

    def report_combined(payload: dict[str, Any]) -> None:
        if retained_count and payload.get('has_verified_solution'):
            payload = {**payload, 'served_count': retained_count + int(payload.get('served_count') or 0)}
        if convergence_hook is not None:
            convergence_hook(payload)

    # A seed's verified flag covers only its own request, not the joint fleet.
    # Do not expose it as the stoppable incumbent of the whole replan.
    relay = _ReplanConvergenceRelay(report_combined if convergence_hook and not active else None)
    joint_progress = relay.callback(is_followup=False)
    if joint_probe and convergence_hook is not None and not active:
        def report_probe(payload: dict[str, Any]) -> None:
            # This bounded comparison has its own order count and no job-level ALNS timer.
            report_combined({
                **payload, 'phase': 'EXPLORING', 'stop_reason': None,
                'patience_sec': 0.0, 'stagnant_sec': 0.0,
            })

        joint_progress = report_probe
    try:
        batch = (
            _create_multi_start_optimizer(
                request,
                cancel_event=cancel_event,
                stop_event=stop_event,
                progress_callback=joint_progress,
            ).solve(max_candidates=1)
            if request is not None else None
        )
        check_replan_cancelled(cancel_event)
        if joint_request is not None:
            joint_batch = batch
            batch = None
            has_joint_plan = bool(joint_batch and joint_batch.candidates)
            if not has_joint_plan and baseline_request is not None:
                candidate_count = len(seeded) + len(baseline_request.orders)
            remaining = int(solve_deadline - monotonic())
            run_baseline = (
                baseline_request is not None
                and remaining >= 1
                and not (stop_event and stop_event.is_set())
                and (replay.dataset_id != 'rolling_100_10_8' or not has_joint_plan)
            )
            if run_baseline:
                baseline_request = baseline_request.model_copy(update=settings.request_fields(remaining))
                if joint_probe and has_joint_plan:
                    retained_count += len(released)
                if not joint_probe:
                    relay.begin_followup_pass()
                if progress_hook is not None:
                    detail_msg = (
                        f'Đang so sánh với phương án giữ các chuyến đang chạy và xếp {len(baseline_request.orders)} đơn.'
                        if has_joint_plan
                        else f'Đã ghép {len(seeded)} đơn vào chuyến đang chạy. Đang xếp {len(baseline_request.orders)} đơn còn lại.'
                    )
                    progress_hook(
                        0 if active else 1,
                        (
                            f'Bước 1/4 · Dựng phương án dự phòng toàn lịch Ngày {day}' if active
                            else f'Bước 2/4 · Đối chiếu phương án giữ lịch cũ ngày {day}'
                            if has_joint_plan
                            else f'Bước 2/4 · Tối ưu giữ các chuyến đang chạy ngày {day}'
                        ),
                        detail_msg,
                        retained_count + len(baseline_request.orders) if joint_probe else candidate_count,
                    )
                batch = _create_multi_start_optimizer(
                    baseline_request, cancel_event=cancel_event, stop_event=stop_event,
                    progress_callback=relay.callback(is_followup=not joint_probe, retained_count=len(released)),
                ).solve(max_candidates=1)
            check_replan_cancelled(cancel_event)
            better = False
            if joint_batch and joint_batch.candidates:
                joint_routes = tuple(project_route(route) for route in joint_batch.candidates[0].result.routes)
                joint_plan = joint_fixed + joint_routes
                proposed = planned_order_ids(joint_plan)
                if not previously_planned.issubset(proposed):
                    _LOG.warning('Rejected daily reallocation that omitted previously scheduled orders')
                elif _daily_resource_conflicts(base, joint_plan):
                    _LOG.warning('Rejected daily reallocation with overlapping vehicle or driver schedules')
                else:
                    try:
                        verify_manifest(joint_plan, [order_by_id[oid] for oid in proposed], handoffs=previous.handoffs)
                    except (KeyError, ValueError) as error:
                        _LOG.warning('Rejected daily reallocation with an invalid manifest: %s', error)
                    else:
                        if not run_baseline:
                            better = True
                        else:
                            baseline_routes = (tuple(project_route(route) for route in batch.candidates[0].result.routes)
                                               if batch and batch.candidates else draft)
                            joint_count = len(proposed & waiting_ids)
                            baseline_count = len(planned_order_ids(fixed + baseline_routes) & waiting_ids)
                            better = joint_count > baseline_count
                            if joint_count == baseline_count:
                                price_deadline = min(deadline, monotonic() + 1)
                                joint_cost = _demo_recorded_plan_cost(replay, joint_plan, order_by_id, indexes, price_deadline)
                                baseline_cost = _demo_recorded_plan_cost(replay, fixed + baseline_routes, order_by_id, indexes, price_deadline)
                                better = joint_cost is not None and baseline_cost is not None and joint_cost < baseline_cost
            if better:
                request, batch = joint_request, joint_batch
            else:
                joint_fixed, released = fixed, set()
                request = baseline_request
        check_replan_cancelled(cancel_event)
        user_stopped = stop_event is not None and stop_event.is_set()
        if request is not None:
            if batch is not None and batch.candidates:
                day_plan = batch.candidates[0].result
                transfer_budget = 0.0 if user_stopped else min(5.0, max(0.0, solve_deadline - monotonic()))
                if transfer_budget >= 0.5:
                    if progress_hook is not None:
                        progress_hook(
                            0 if active else 2,
                            (f'Bước 1/4 · Dựng phương án trung chuyển Ngày {day}' if active
                             else f'Bước 3/4 · Trung chuyển Hub Ngày {day}'),
                            'Đang thử nghiệm bàn giao trung chuyển kho và đối chiếu chi phí toàn tuyến…',
                            None if joint_probe else candidate_count,
                        )
                    day_plan, new_handoffs = refine_plan_with_transfers(
                        request, day_plan, budget_seconds=transfer_budget, max_disjoint_pairs=2, max_trials_per_round=32,
                        cancel_event=cancel_event, stop_event=stop_event,
                    )
                    check_replan_cancelled(cancel_event)
                optimized = day_plan.routes
                projected = [project_route(route) for route in optimized]
                routes = joint_fixed + tuple(projected)

            else:
                status = batch.no_plan_status if batch is not None else 'NO_COMPLETE_PLAN'
                status = status or 'NO_COMPLETE_PLAN'
        else:
            if needs_fleet_solve:
                status = 'TIMEOUT' if monotonic() >= deadline else 'NO_AVAILABLE_CREW'

        if active:
            candidate_count = len(fleet_pool)
            served_before_search = planned_order_ids(routes)
            if not previously_planned <= served_before_search or _daily_resource_conflicts(base, routes):
                routes = previous.routes
            elif served_before_search == previously_planned:
                seed_cost = _demo_recorded_plan_cost(replay, routes, order_by_id, indexes, deadline)
                previous_cost = _demo_recorded_plan_cost(replay, previous.routes, order_by_id, indexes, deadline)
                if seed_cost is None or previous_cost is None or seed_cost > previous_cost:
                    routes = previous.routes
            if routes is previous.routes:
                new_handoffs = ()
            verify_manifest(routes, [order_by_id[oid] for oid in planned_order_ids(routes)],
                            handoffs=previous.handoffs + new_handoffs)
            if progress_hook is not None:
                progress_hook(1, f'Bước 2/4 · ALNS toàn đội xe Ngày {day}',
                              f'Tối ưu chung {len(reopened) + len(required)} đơn cũ và {len(waiting_ids)} đơn chờ; '
                              'giữ điểm khóa và bố trí kiện đang chở.', candidate_count)
            routes = _daily_fleet_alns(
                replay, routes, day, fleet_pool, order_by_id, indexes, items,
                fleet_search_deadline, interrupted, baseline_request, previous.handoffs + new_handoffs,
                convergence_hook=report_fleet,
                patience_sec=(float(settings.convergence_patience_seconds or
                                    base.convergence_patience_seconds or 80)
                              if settings.stop_mode == 'CONVERGENCE' else 0.0),
            )
            if waiting_ids & planned_order_ids(routes):
                status = None
            user_stopped = stop_event is not None and stop_event.is_set()

        check_replan_cancelled(cancel_event)

    finally:
        _SOLVER_SLOTS.release()
    check_replan_cancelled(cancel_event)
    if progress_hook is not None:
        progress_hook(
            3,
            f'Bước 4/4 · Kiểm chứng bảo toàn kiện hàng & giờ lái Ngày {day}',
            'Đang kiểm tra chéo lịch nghỉ tài xế nhiều ngày và dựng sơ đồ đối chiếu…',
            None if joint_probe else (candidate_count or None),
        )
    changes = _profitable_overtime(base, routes, checkpoint, order_by_id, indexes)
    if changes:
        proposal = tuple(changes[r.route_id][0] if r.route_id in changes else r for r in routes)
        price_deadline = monotonic() + 2
        old_cost = _demo_recorded_plan_cost(replay, routes, order_by_id, indexes, price_deadline)
        new_cost = _demo_recorded_plan_cost(replay, proposal, order_by_id, indexes, price_deadline)
        if old_cost is not None and new_cost is not None and new_cost < old_cost:
            routes = proposal
    if not user_stopped:
        returns = _regional_returns(replay, routes, checkpoint, order_by_id, indexes, monotonic() + 1)
        if returns:
            proposal = tuple(piece for r in routes for piece in (
                tuple(part[0] for part in returns[r.route_id]) if r.route_id in returns else (r,)
            ))
            price_deadline = monotonic() + 2
            old_cost = _demo_recorded_plan_cost(replay, routes, order_by_id, indexes, price_deadline)
            new_cost = _demo_recorded_plan_cost(replay, proposal, order_by_id, indexes, price_deadline)
            if old_cost is not None and new_cost is not None and new_cost < old_cost:
                routes = proposal
    all_handoffs = previous.handoffs + new_handoffs
    served = planned_order_ids(routes)
    if not previously_planned.issubset(served):
        raise ValueError('Daily dispatch dropped a previously scheduled order')
    verify_manifest(routes, [order for order in catalog if order.id in served], handoffs=all_handoffs)
    if _daily_resource_conflicts(base, routes):
        return previous.model_copy(update={**updates, 'replan_candidate_count': candidate_count,
                                           'dispatch_status': 'NO_COMPLETE_PLAN'})
    if active and fleet_progress is not None and (changes or not user_stopped):
        final_cost = _demo_recorded_plan_cost(replay, routes, order_by_id, indexes, deadline)
        if final_cost is not None and convergence_hook is not None:
            # Final validation keeps the search clock and the same incumbent.
            convergence_hook({**fleet_progress, 'phase': 'FINALIZING',
                              'served_count': len(served & fleet_pool),
                              'best_score': final_cost, 'best_operating_cost_vnd': final_cost,
                              'day1_cost_vnd': None, 'future_cost_vnd': None})
    return previous.model_copy(update={
        **updates,
        'routes': routes,
        'handoffs': all_handoffs,
        'replan_candidate_count': candidate_count,
        'dispatch_status': status,
    })


def _create_multi_start_optimizer(
    request: FleetOptimizationRequest,
    *,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
    preserve_demo_balance: bool = False,
    _skip_preprocessing: bool = False,
):
    """Instantiate MultiStartFleetOptimizer while staying compatible with minimal test doubles."""
    params = inspect.signature(MultiStartFleetOptimizer.__init__).parameters
    accepts_kwargs = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values())
    kwargs: dict[str, Any] = {'cancel_event': cancel_event}
    if stop_event is not None and (accepts_kwargs or 'stop_event' in params):
        kwargs['stop_event'] = stop_event
    if progress_callback is not None and (accepts_kwargs or 'progress_callback' in params):
        kwargs['progress_callback'] = progress_callback
    if preserve_demo_balance and (accepts_kwargs or 'preserve_demo_balance' in params):
        kwargs['preserve_demo_balance'] = True
    if _skip_preprocessing and (accepts_kwargs or '_skip_preprocessing' in params):
        kwargs['_skip_preprocessing'] = True
    return MultiStartFleetOptimizer(request, **kwargs)


def replan(
    replay: Replay,
    previous: DemoSnapshot,
    day: int,
    additions: tuple[DemoAddition, ...],
    solver_settings: DemoSolverSettings,
    progress_hook: DemoProgressHook | None = None,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
    convergence_hook: Callable[[dict[str, Any]], None] | None = None,
) -> DemoSnapshot:
    check_replan_cancelled(cancel_event)
    if previous.daily_dispatch:
        spec = DB_SNAPSHOT_DATASETS.get(replay.dataset_id)
        if day == 2 and spec is not None and spec.plan_release_batches and not additions:
            return _replan_demo_release_batch(
                replay, previous, day, solver_settings, progress_hook, cancel_event, stop_event, convergence_hook,
            )
        return _replan_daily(
            replay, previous, day, additions, solver_settings,
            progress_hook=progress_hook, cancel_event=cancel_event,
            stop_event=stop_event, convergence_hook=convergence_hook,
        )
    original = replay.request
    all_additions = previous.additions + additions
    updated_snapshot = {'day': day, 'additions': all_additions, 'replan_candidate_count': 0}
    if not additions:
        return previous.model_copy(update=updated_snapshot)
    deadline = monotonic() + solver_settings.effective_safety_limit_seconds()

    order_catalog = original.orders + added_orders(replay, all_additions)
    order_indexes = list(range(len(original.orders))) + [replay.addition_index(item) for item in all_additions]
    order_by_id = {o.id: o for o in order_catalog}
    order_node_index_by_id = {o.id: len(original.vehicles) + 2 * idx for idx, o in zip(order_indexes, order_catalog)}
    items_by_id = {it.id: it for o in order_catalog for it in o.items}
    new_ids = {f'N{item.day}-{item.code}' for item in additions}
    new_orders_list = [order_by_id[oid] for oid in sorted(new_ids)]

    if progress_hook is not None:
        progress_hook(
            0,
            f'Bước 1/4 · Chèn đơn mới vào các chuyến đang chạy Ngày {day}',
            'Kiểm tra khả năng thêm điểm dừng mới mà không dịch chuyển hàng đã xếp trên sàn…',
            len(new_orders_list),
        )
    # Stage 1: Re-optimize active multi-day trips that still carry onboard A,B,C after A1 (zero shifting of A,B,C)
    stage1_routes, absorbed_new_ids = _optimize_active_onboard_routes(
        replay, list(previous.routes), day, new_orders_list, order_by_id, order_node_index_by_id, items_by_id, deadline
    )
    check_replan_cancelled(cancel_event)
    remaining_new_ids = new_ids - absorbed_new_ids

    if progress_hook is not None:
        progress_hook(
            1,
            f'Bước 2/4 · Tối ưu lại phần hành trình tương lai Ngày {day}',
            f'Đang giải toàn bộ chặng sau điểm khóa cùng {len(remaining_new_ids)} đơn mới còn lại…',
            len(remaining_new_ids),
        )
    relay = _ReplanConvergenceRelay(convergence_hook)
    solved = _solve_rolling_horizon_pool(
        replay, stage1_routes, day, order_catalog, order_indexes, remaining_new_ids, solver_settings, deadline,
        broad_multi_day=True, cancel_event=cancel_event, stop_event=stop_event,
        progress_callback=relay.callback(is_followup=False),
    )
    check_replan_cancelled(cancel_event)
    if solved is None and not (stop_event is not None and stop_event.is_set()):
        # Both searches share the configured limit for this replan.
        relay.begin_followup_pass()
        solved = _solve_rolling_horizon_pool(
            replay, stage1_routes, day, order_catalog, order_indexes, remaining_new_ids, solver_settings, deadline,
            broad_multi_day=False, cancel_event=cancel_event, stop_event=stop_event,
            progress_callback=relay.callback(is_followup=True),
        )
    check_replan_cancelled(cancel_event)
    if solved is None:
        raise HTTPException(409, 'Chưa tìm được lịch giao đủ cho các đơn phát sinh đã chọn.')

    final_routes, replan_count = solved
    return previous.model_copy(update={**updated_snapshot, 'routes': final_routes, 'replan_candidate_count': replan_count})


def _packing_view(route: ReplayRoute, vehicle: FleetVehicle, stacking: DemoStackingPolicy | None) -> DemoPackingView | None:
    floor_area = vehicle.length_cm * vehicle.width_cm
    onboard: set[str] = set()
    steps = []
    for stop in route.stops:
        if not (stop.items_loaded or stop.items_unloaded):
            continue
        onboard.update(stop.items_loaded)
        onboard.difference_update(stop.items_unloaded)
        if onboard != {item.item_id for item in stop.placed_items}:
            return None
        weight = sum(item.weight_kg for item in stop.placed_items)
        area = sum(item.length_cm * item.width_cm for item in stop.placed_items if item.z == 0)
        steps.append(FloorState(
            step_index=len(steps) + 1, stop_id=stop.order_id, stop_type=stop.stop_type,
            action_description=stop.location_name, placed_items=stop.placed_items,
            current_weight_kg=weight, current_occupied_area_cm2=area, floor_area_cm2=floor_area,
            weight_utilization_percent=100 * weight / vehicle.payload_limit_kg,
            area_utilization_percent=100 * area / floor_area, is_valid=True,
        ))
    return DemoPackingView(
        length_cm=vehicle.length_cm, width_cm=vehicle.width_cm, height_cm=vehicle.height_cm,
        max_top_load_percent=stacking.max_top_load_percent if stacking else None, steps=steps,
    ) if steps else None


def to_schedule(
    routes: tuple[ReplayRoute, ...],
    checkpoint: int,
    replay: Replay | None = None,
    additions: tuple[DemoAddition, ...] = (),
    handoffs: tuple[DemoTransferHandoff, ...] = (),
) -> DemoSchedulePlan:
    order_by_id: dict[str, OrderPair] = {}
    indexes: dict[str, int] = {}
    vehicles_by_id: dict[str, tuple[int, FleetVehicle]] = {}
    drivers_by_slot: dict[tuple[str, int], DriverOption] = {}
    if replay is not None:
        base = replay.request
        catalog = base.orders + added_orders(replay, additions)
        order_by_id = {order.id: order for order in catalog}
        index_list = list(range(len(base.orders))) + [replay.addition_index(item) for item in additions]
        indexes = {o.id: len(base.vehicles) + 2 * i for o, i in zip(catalog, index_list)}
        vehicles_by_id = {vehicle.id: (i, vehicle) for i, vehicle in enumerate(base.vehicles)}
        drivers_by_slot = {(d.source_driver_id or d.id, d.service_day_index): d for d in base.drivers}
        bind_request_grace_context(base)

    handoff_coords = {h.order_id: (h.warehouse_latitude, h.warehouse_longitude) for h in handoffs}
    shifts = []
    for route in routes:
        completed_stops = [stop for stop in route.stops if stop.departure_time_sec <= checkpoint]
        loaded = {package for stop in completed_stops for package in stop.items_loaded}
        loaded.difference_update(package for stop in completed_stops for package in stop.items_unloaded)
        stops = []
        for stop in route.stops:
            if not (stop.items_loaded or stop.items_unloaded):
                continue
            lat: float | None = stop.latitude
            lng: float | None = stop.longitude
            if lat is None or lng is None:
                if stop.transfer_role is not None and stop.order_id in handoff_coords:
                    lat, lng = handoff_coords[stop.order_id]
                else:
                    order = order_by_id.get(stop.order_id)
                    if order is not None:
                        loc = order.pickup_location if stop.stop_type == 'PICKUP' else order.delivery_location
                        lat, lng = loc.latitude, loc.longitude
            stops.append(DemoStop(
                stop_type=stop.stop_type,
                order_id=stop.order_id,
                location_name=stop.location_name,
                at_sec=stop.arrival_time_sec,
                finished_sec=stop.departure_time_sec,
                package_count=len(stop.items_loaded) if stop.stop_type == 'PICKUP' else len(stop.items_unloaded),
                latitude=lat,
                longitude=lng,
                transfer_role=stop.transfer_role,
            ))
        deliveries = [
            DemoDelivery(
                order_id=stop.order_id,
                at_sec=stop.arrival_time_sec,
                finished_sec=stop.departure_time_sec,
                package_count=len(stop.items_unloaded),
            )
            for stop in route.stops
            if stop.items_unloaded and stop.transfer_role != 'HANDOFF_OUT'
        ]
        locked = route.start_time_sec < checkpoint < route.end_time_sec

        vehicle_plate: str | None = None
        depot_name: str | None = None
        depot_lat: float | None = None
        depot_lng: float | None = None
        end_location = route.end_location
        packing = None
        total_distance_meters: int | None = route.total_distance_meters
        cost_vnd: int | None = route.cost_vnd
        cost_breakdown: DemoCandidateCost | None = route.cost_breakdown
        mandatory_rest_sec: int = route.mandatory_rest_sec or sum(item.duration_sec for item in route.rest_breaks)
        rest_breaks: list[RestBreakRecord] = list(route.rest_breaks)
        timeline: list[RouteTimelineSegment] = list(route.timeline)
        if replay is not None and timeline:
            rest_policy = replay.request.policy.driving_rest_policy
            has_long_wait = any(
                seg.type == 'WAIT'
                and extract_wait_daily_rest_breaks(
                    seg.start_time_sec, seg.end_time_sec, rest_policy, seg.leg_after_sequence,
                )
                for seg in timeline
            )
            if has_long_wait:
                existing_spans = {(br.start_time_sec, br.end_time_sec) for br in rest_breaks}
                normalized_tl: list[RouteTimelineSegment] = []
                for seg in timeline:
                    if seg.type != 'WAIT':
                        normalized_tl.append(seg)
                        continue
                    wait_breaks = extract_wait_daily_rest_breaks(
                        seg.start_time_sec, seg.end_time_sec, rest_policy, seg.leg_after_sequence,
                    )
                    if not wait_breaks:
                        normalized_tl.append(seg)
                        continue
                    w_cursor = seg.start_time_sec
                    for br in wait_breaks:
                        if br.start_time_sec > w_cursor:
                            normalized_tl.append(RouteTimelineSegment(
                                type='WAIT',
                                leg_after_sequence=seg.leg_after_sequence,
                                stop_sequence=seg.stop_sequence,
                                start_time_sec=w_cursor,
                                end_time_sec=br.start_time_sec,
                            ))
                        normalized_tl.append(RouteTimelineSegment(
                            type='REST_DAILY',
                            leg_after_sequence=seg.leg_after_sequence,
                            stop_sequence=seg.stop_sequence,
                            start_time_sec=br.start_time_sec,
                            end_time_sec=br.end_time_sec,
                        ))
                        if (br.start_time_sec, br.end_time_sec) not in existing_spans:
                            rest_breaks.append(br)
                            existing_spans.add((br.start_time_sec, br.end_time_sec))
                        w_cursor = br.end_time_sec
                    if seg.end_time_sec > w_cursor:
                        normalized_tl.append(RouteTimelineSegment(
                            type='WAIT',
                            leg_after_sequence=seg.leg_after_sequence,
                            stop_sequence=seg.stop_sequence,
                            start_time_sec=w_cursor,
                            end_time_sec=seg.end_time_sec,
                        ))
                timeline = normalized_tl
                rest_breaks.sort(key=lambda br: (br.start_time_sec, br.end_time_sec))
                mandatory_rest_sec = sum(item.duration_sec for item in rest_breaks)
        if replay is not None:
            slot = vehicles_by_id.get(route.route_id)
            driver = drivers_by_slot.get((route.driver_id, route.service_day_index))
            if slot is not None:
                v_idx, vehicle = slot
                vehicle_plate = vehicle.plate_number
                depot_name = vehicle.depot.name
                depot_lat = vehicle.depot.latitude
                depot_lng = vehicle.depot.longitude
                packing = _packing_view(route, vehicle, replay.request.demo_stacking)
                if end_location is None:
                    end_location = resolve_vehicle_end_location(vehicle)
                    if end_location is None and stops:
                        last = stops[-1]
                        if last.latitude is not None and last.longitude is not None:
                            end_location = LocationPoint(
                                id=last.order_id, name=last.location_name,
                                latitude=last.latitude, longitude=last.longitude,
                            )
                if (cost_vnd is None or not timeline) and not _has_transfer_stop(route) and driver is not None and route.stops:
                    base = replay.request
                    initial_weekly = driver.initial_weekly_driving_sec
                    anchor = _read_route_anchor(base, route, route.stops, v_idx, indexes, initial_weekly)
                    if anchor is not None:
                        specs = [(s.stop_type, s.order_id, list(s.items_loaded), list(s.items_unloaded)) for s in route.stops]
                        sim = _simulate_full_route(
                            base, vehicle, v_idx, specs, order_by_id, indexes, route.start_time_sec,
                            initial_weekly_driving_sec=initial_weekly, anchor=anchor,
                        )
                        if sim.feasible:
                            mandatory_rest_sec = sim.mandatory_rest_sec or sum(item.duration_sec for item in sim.rest_breaks)
                            rest_breaks = list(sim.rest_breaks)
                            timeline = _build_sim_timeline(route.start_time_sec, sim)
                            if cost_vnd is None:
                                total_distance_meters = int(round(sim.total_distance_meters))
                                breakdown = _demo_timeline_breakdown(
                                    base, vehicle, driver, v_idx, sim, [s.placed_items for s in route.stops],
                                    order_by_id, indexes,
                                )
                                cost_vnd = breakdown.total_cost_vnd
                                cost_breakdown = _route_cost_to_demo_cost(breakdown)

        shifts.append(DemoShift(
            id=f'{route.route_id}-{route.start_time_sec}-{route.driver_id}',
            driver_id=route.driver_id,
            start_sec=route.start_time_sec,
            end_sec=route.end_time_sec,
            end_location=end_location,
            packing=packing,
            total_driving_sec=route.total_driving_sec,
            mandatory_rest_sec=mandatory_rest_sec,
            rest_breaks=rest_breaks,
            timeline=timeline,
            total_distance_meters=total_distance_meters,
            cost_vnd=cost_vnd,
            cost_breakdown=cost_breakdown,
            vehicle_plate=vehicle_plate,
            depot_name=depot_name,
            depot_latitude=depot_lat,
            depot_longitude=depot_lng,
            stops=stops,
            deliveries=deliveries,
            locked=locked,
            onboard_count=len(loaded) if locked else 0,
        ))
    min_inter_trip_rest_sec = (
        resolve_rest_policy_limits(replay.request.policy.driving_rest_policy)[0]
        if replay is not None
        else 0
    )
    return DemoSchedulePlan(
        shifts=sorted(shifts, key=lambda shift: (shift.start_sec, shift.driver_id)),
        handoffs=list(handoffs),
        min_inter_trip_rest_sec=min_inter_trip_rest_sec,
    )


def snapshot_path(snapshot_id: UUID) -> Path:
    directory = Path(os.environ.get('TMS_SCHEDULE_DEMO_SESSION_DIR', str(Path(tempfile.gettempdir()) / 'tms-schedule-demo-v4')))
    return directory / f'{snapshot_id}.json.gz'


def _read_saved_snapshot(snapshot_id: UUID) -> DemoSnapshot | None:
    try:
        with gzip.open(snapshot_path(snapshot_id), 'rb') as stream:
            snapshot = DemoSnapshot.model_validate_json(stream.read())
    except FileNotFoundError:
        return None
    except (OSError, ValidationError) as error:
        raise HTTPException(503, 'Không đọc được lịch demo đã lưu.') from error
    return snapshot


def read_snapshot(snapshot_id: UUID, owner_id: str, replay: Replay) -> DemoSnapshot | None:
    snapshot = _read_saved_snapshot(snapshot_id)
    if snapshot is None or snapshot.owner_id != owner_id or snapshot.replay_version != replay.version:
        return None
    return snapshot


def save_snapshot(snapshot_id: UUID, snapshot: DemoSnapshot) -> None:
    _save_demo_file(snapshot_path(snapshot_id), snapshot)


def _save_demo_file(path: Path, data: StrictContractModel) -> None:
    staged: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            staged = Path(temp.name)
            temp.write(gzip.compress(data.model_dump_json().encode('utf-8'), mtime=0))
        # Publish a whole file once so concurrent retries can read the same winning result.
        try:
            os.link(staged, path)
        except PermissionError:
            if not path.exists():
                os.replace(staged, path)
    except FileExistsError:
        pass
    except OSError as error:
        raise HTTPException(503, 'Không lưu được tiến độ demo trên máy chạy bộ tối ưu.') from error
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def build_demo(replay: Replay, snapshot: DemoSnapshot, snapshot_id: UUID | None = None) -> DemoScheduleResult:
    request = replay.request
    plan = to_schedule(
        snapshot.routes,
        (snapshot.day - 1) * DAY,
        replay=replay,
        additions=snapshot.additions,
        handoffs=snapshot.handoffs,
    )
    completion_by_order = defaultdict(int)
    for shift in plan.shifts:
        for visit in shift.deliveries:
            completion_by_order[visit.order_id] = max(completion_by_order[visit.order_id], visit.finished_sec)
    completed = sorted(order_id for order_id, finish in completion_by_order.items() if finish <= snapshot.day * DAY)
    drivers = {driver.source_driver_id or driver.id: driver.full_name for driver in request.drivers}
    additions = added_orders(replay, snapshot.additions)
    scheduled = completion_by_order.keys()

    def describe_order(order: OrderPair, is_new: bool, template: str | None = None) -> DemoScheduleOrder:
        return DemoScheduleOrder(
            id=template or order.id,
            code=template or order.order_number,
            destination=order.delivery_location.name,
            window_start_sec=order.delivery_window_start_sec,
            window_end_sec=order.delivery_window_end_sec,
            package_count=len(order.items),
            total_weight_kg=round(order.total_weight_kg, 2),
            is_new=is_new,
        )

    return DemoScheduleResult(
        day=snapshot.day, snapshot_id=snapshot_id, dataset_id=replay.dataset_id, dataset_name=replay.dataset_name, package_count=sum(len(order.items) for order in request.orders),
        replan_candidate_count=snapshot.replan_candidate_count,
        drivers=[DemoScheduleDriver(id=driver_id, name=name) for driver_id, name in sorted(drivers.items(), key=lambda row: row[1])],
        orders=[describe_order(order, replay.live_order_ids is not None and order.id in replay.live_order_ids)
                for order in request.orders] + [describe_order(order, True) for order in additions],
        catalog=[describe_order(new_order(request.orders[index], 2, code), True, code) for code, index in replay.template_indexes.items()],
        demo_new_orders=[
            DemoNewOrder(
                **describe_order(order, True).model_dump(exclude={'id'}),
                id=code, pickup=order.pickup_location.name,
                packages=[DemoNewPackage(
                    id=item.id, description=item.description or 'Kiện hàng',
                    length_cm=item.length_cm, width_cm=item.width_cm,
                    height_cm=item.height_cm, weight_kg=item.weight_kg,
                ) for item in order.items],
            )
            for code, order in zip(DEMO_NEW_ORDER_CODES, added_orders(
                replay, _requested_additions(replay, snapshot, 2, DEMO_NEW_ORDER_CODES),
            ), strict=True)
        ] if replay.live_order_ids is None and snapshot.daily_dispatch and snapshot.day == 1
             and (not replay.service_windows or len(replay.service_windows) >= 2) else [],
        plan=plan, completed_order_ids=completed,
        daily_dispatch=snapshot.daily_dispatch, dispatch_status=snapshot.dispatch_status,
        pending_order_ids=[order.id for order in request.orders + additions if order.id not in scheduled],
    )


def _demo_solver_settings(replay: Replay, requested: DemoSolverSettings | None) -> DemoSolverSettings:
    return requested or DemoSolverSettings(
        hybrid_seed_count=replay.request.hybrid_seed_count,
        early_stop_patience=replay.request.early_stop_patience,
        planning_mode=replay.request.planning_mode,
    )


def replan_snapshot_key(
    request: DemoReplanRequest, replay: Replay, *, daily_dispatch: bool,
) -> tuple[UUID, DemoSolverSettings]:
    settings = _demo_solver_settings(replay, request.solver_settings)
    codes = sorted(request.added_order_ids)
    snapshot_key: list[object] = [replay.version, request.owner_id, request.day, str(request.previous_snapshot_id), codes]
    snapshot_key.append('fixed-night-sleep-service-v1')
    snapshot_key.append(settings.model_dump())
    if set(codes).intersection(DEMO_NEW_ORDER_CODES):
        snapshot_key.append('forward-demo-cargo-v2' if daily_dispatch and request.day == 2 else 'varied-demo-cargo-v1')
    if daily_dispatch:
        # A rerun from an applied previous day must not reuse an obsolete proposal.
        spec = DB_SNAPSHOT_DATASETS.get(replay.dataset_id)
        snapshot_key.append(
            'complete-release-batch-v2' if request.day == 2 and spec is not None and spec.plan_release_batches and not codes
            else 'daily-fleet-alns-v20'
        )
    return uuid5(NAMESPACE_URL, json.dumps(snapshot_key)), settings


class DemoJobProgress(StrictContractModel):
    elapsed_sec: int = Field(default=0, ge=0)
    search_budget_sec: int = Field(default=120, ge=1)
    max_time_sec: int = Field(default=DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS, ge=1)
    step_index: int = Field(default=0, ge=0, le=3)
    progress_percent: int = Field(default=0, ge=0, le=100)
    stage_title: str = 'Đang khởi tạo lượt tối ưu'
    stage_detail: str = ''
    pool_order_count: int | None = None
    duration_sec: float | None = None
    stop_mode: StopMode = 'CONVERGENCE'
    phase: str | None = None
    is_single_pass: bool = False
    min_explore_sec: float = Field(default=0.0, ge=0.0)
    stagnant_sec: float = Field(default=0.0, ge=0.0)
    patience_sec: float = Field(default=0.0, ge=0.0)
    safety_limit_sec: float | None = None
    active_routes: int = Field(default=0, ge=0)
    cycle: int = Field(default=0, ge=0)
    min_cycles: int = Field(default=1, ge=1)
    stagnant_cycles: int = Field(default=0, ge=0)
    patience: int = Field(default=3, ge=1)
    restart_count: int = Field(default=0, ge=0)
    max_restarts: int = Field(default=0, ge=0)
    best_score: int | None = None
    best_operating_cost_vnd: int | None = None
    day1_cost_vnd: int | None = None
    future_cost_vnd: int | None = None
    initial_operating_cost_vnd: int | None = Field(default=None, ge=0)
    lowest_operating_cost_vnd: int | None = Field(default=None, ge=0)
    served_count: int = Field(default=0, ge=0)
    last_improved_at: float | None = None
    last_improved_sec_ago: float | None = None
    has_verified_solution: bool = False
    last_reset_reason: str | None = None
    stop_reason: StopReason | None = None
    score_history: list[dict[str, Any]] = Field(default_factory=list)


def _compute_live_progress(
    *,
    started_at: float,
    finished_at: float | None,
    search_budget_sec: int,
    max_time_sec: int,
    step_index: int,
    stage_title: str,
    stage_detail: str,
    pool_order_count: int | None,
    is_succeeded: bool,
    is_running: bool,
    refined_ratio: float = 0.0,
    stop_mode: StopMode = 'CONVERGENCE',
    convergence: dict[str, Any] | None = None,
    stop_reason: StopReason | None = None,
    is_stop_requested: bool = False,
) -> DemoJobProgress:
    raw_elapsed = max(0.0, (finished_at or monotonic()) - started_at)
    elapsed_sec = int(raw_elapsed)
    safe_max = max(5, int(max_time_sec or DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS))
    safe_search = max(3, min(safe_max, int(search_budget_sec or derive_search_seconds_from_ceiling(safe_max))))
    resolved_title = stage_title
    resolved_detail = stage_detail
    conv = convergence or {}
    if is_succeeded:
        pct = 100
        step = 3
        resolved_title = 'Hoàn tất kiểm chứng & tổng hợp phương án'
    elif not is_running:
        pct = min(99, max(5, 15 + int(70 * min(1.0, raw_elapsed / safe_max))))
        step = step_index
    elif step_index == 0:
        pct = min(12, 4 + elapsed_sec * 2)
        step = 0
    elif step_index == 1:
        step = 1
        if stop_mode == 'CONVERGENCE':
            pct = 62 if conv.get('has_verified_solution') else min(40, 14 + elapsed_sec * 2)
        elif raw_elapsed <= safe_search:
            pct = 14 + int(62 * min(1.0, raw_elapsed / safe_search))
        else:
            extra_span = max(1.0, float(safe_max - safe_search))
            pct = 76 + int(11 * min(1.0, (raw_elapsed - safe_search) / extra_span))
            resolved_title = 'Bước 2/4 · Hoàn thiện & kiểm chứng xếp dỡ 3D'
            resolved_detail = 'Đang tinh chỉnh thứ tự giao–nhận và xác minh an toàn hình học từng điểm dừng…'
    elif step_index == 2:
        step = 2
        pct = min(97, 88 + int(9 * min(1.0, max(0.0, refined_ratio))))
    else:
        step = 3
        pct = 98
    if is_stop_requested and is_running and not is_succeeded:
        resolved_title = 'Đang dừng tìm kiếm và lấy phương án tốt nhất…'
        resolved_detail = 'Đang hoàn tất kiểm chứng & lưu phương án tốt nhất đang giữ.'
    last_imp = conv.get('last_improved_at')
    raw_sec_ago = conv.get('last_improved_sec_ago')
    sec_ago = (
        float(raw_sec_ago)
        if raw_sec_ago is not None
        else (round(max(0.0, raw_elapsed - float(last_imp)), 2) if last_imp is not None else None)
    )
    return DemoJobProgress(
        elapsed_sec=elapsed_sec,
        search_budget_sec=safe_search,
        max_time_sec=safe_max,
        step_index=step,
        progress_percent=max(0, min(100, pct)),
        stage_title=resolved_title,
        stage_detail=resolved_detail,
        pool_order_count=pool_order_count,
        duration_sec=round(raw_elapsed, 1) if finished_at is not None else None,
        stop_mode=stop_mode,
        phase=conv.get('phase'),
        is_single_pass=bool(conv.get('is_single_pass', False)),
        min_explore_sec=float(conv.get('min_explore_sec', 0.0) or 0.0),
        stagnant_sec=float(conv.get('stagnant_sec', 0.0) or 0.0),
        patience_sec=float(conv.get('patience_sec', 0.0) or 0.0),
        safety_limit_sec=(
            float(conv['safety_limit_sec']) if conv.get('safety_limit_sec') is not None else None
        ),
        active_routes=int(conv.get('active_routes', 0) or 0),
        cycle=int(conv.get('cycle', 0) or 0),
        min_cycles=int(conv.get('min_cycles', 1) or 1),
        stagnant_cycles=int(conv.get('stagnant_cycles', 0) or 0),
        patience=int(conv.get('patience', 3) or 3),
        restart_count=int(conv.get('restart_count', 0) or 0),
        max_restarts=int(conv.get('max_restarts', 0) or 0),
        best_score=conv.get('best_score'),
        best_operating_cost_vnd=conv.get('best_operating_cost_vnd'),
        day1_cost_vnd=conv.get('day1_cost_vnd'),
        future_cost_vnd=conv.get('future_cost_vnd'),
        initial_operating_cost_vnd=conv.get('initial_operating_cost_vnd'),
        lowest_operating_cost_vnd=conv.get('lowest_operating_cost_vnd'),
        served_count=int(conv.get('served_count', 0) or 0),
        last_improved_at=last_imp,
        last_improved_sec_ago=sec_ago,
        has_verified_solution=bool(conv.get('has_verified_solution', False)) or step >= 2,
        last_reset_reason=conv.get('last_reset_reason'),
        stop_reason=stop_reason or conv.get('stop_reason'),
        score_history=list(conv.get('score_history', ())),
    )


def _execute_replan_core(
    request: DemoReplanRequest,
    progress_hook: DemoProgressHook | None = None,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
    convergence_hook: Callable[[dict[str, Any]], None] | None = None,
    begin_commit: Callable[[], None] | None = None,
) -> DemoScheduleResult:
    check_replan_cancelled(cancel_event)
    replay, previous = _resolve_replay_for_snapshot(
        request.previous_snapshot_id,
        request.owner_id,
        request.dataset_id,
        request.source_job_id,
    )
    if previous is None or not previous.applied or previous.day + 1 != request.day:
        raise HTTPException(409, 'Lịch ngày trước không còn hoặc không đúng thứ tự. Hãy mở lại lượt demo.')
    if previous.rolling_seed_id and (
        (replay.live_order_ids is not None and request.added_order_ids)
        or set(request.added_order_ids) - set(DEMO_NEW_ORDER_CODES) or request.day > len(replay.service_windows)
    ):
        raise HTTPException(409, 'Ngày hoặc đơn mới nằm ngoài dữ liệu điều phối đã chụp.')
    if set(request.added_order_ids) - (set(replay.template_indexes) | set(DEMO_NEW_ORDER_CODES)):
        raise HTTPException(409, 'Đơn mẫu không có trong bộ dữ liệu demo đang dùng.')
    snapshot_id, settings = replan_snapshot_key(request, replay, daily_dispatch=previous.daily_dispatch)
    saved = read_snapshot(snapshot_id, request.owner_id, replay)
    if saved is None:
        codes = sorted(request.added_order_ids)
        updated = replan(
            replay,
            previous,
            request.day,
            _requested_additions(replay, previous, request.day, codes),
            settings,
            progress_hook=progress_hook,
            cancel_event=cancel_event,
            stop_event=stop_event,
            convergence_hook=convergence_hook,
        )
        if begin_commit is not None:
            begin_commit()
        save_snapshot(snapshot_id, updated.model_copy(update={'applied': not codes and not previous.daily_dispatch}))
        saved = read_snapshot(snapshot_id, request.owner_id, replay)
        if saved is None:
            raise HTTPException(503, 'Không đọc được lịch demo vừa lưu.')
    return build_demo(replay, saved, snapshot_id)


_REPLAN_THREAD_CONTEXT = local()


@router.post('/replan', response_model=DemoScheduleResult)
def replan_driver_schedule_demo(request: DemoReplanRequest) -> DemoScheduleResult:
    hook: DemoProgressHook | None = getattr(_REPLAN_THREAD_CONTEXT, 'progress_hook', None)
    return _execute_replan_core(
        request,
        progress_hook=hook,
        cancel_event=getattr(_REPLAN_THREAD_CONTEXT, 'cancel_event', None),
        stop_event=getattr(_REPLAN_THREAD_CONTEXT, 'stop_event', None),
        convergence_hook=getattr(_REPLAN_THREAD_CONTEXT, 'convergence_hook', None),
        begin_commit=getattr(_REPLAN_THREAD_CONTEXT, 'begin_commit', None),
    )


class DemoReplanJobView(StrictContractModel):
    id: UUID
    status: Literal['RUNNING', 'SUCCEEDED', 'STOP_REQUESTED', 'CANCEL_REQUESTED', 'CANCELLED']
    result: DemoScheduleResult | None = None
    progress: DemoJobProgress | None = None


@dataclass
class DemoReplanJob:
    owner_id: str
    snapshot_key: UUID
    source_job_id: UUID | None = None
    day: int = 2
    search_budget_sec: int = 120
    max_time_sec: int = DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS
    stop_mode: StopMode = 'CONVERGENCE'
    started_at: float = field(default_factory=monotonic)
    finished_at: float | None = None
    step_index: int = 0
    stage_title: str = 'Bước 1/4 · Chuẩn bị dữ liệu điều phối cuốn chiếu'
    stage_detail: str = 'Đang nạp trạng thái lịch ngày trước và các đơn chờ phân…'
    pool_order_count: int | None = None
    convergence: dict[str, Any] | None = None
    stop_reason: StopReason | None = None
    result: DemoScheduleResult | None = None
    error: HTTPException | None = None
    cancel: Event = field(default_factory=Event)
    stop: Event = field(default_factory=Event)
    committing: bool = False

    def running(self) -> bool:
        return self.finished_at is None

    def view(self, job_id: UUID) -> DemoReplanJobView:
        is_running = self.running()
        step = self.step_index
        title, detail = self.stage_title, self.stage_detail
        convergence = self.convergence or {}
        if (
            self.stop_mode == 'CONVERGENCE' and step == 1
            and convergence.get('has_verified_solution')
            and convergence.get('phase') in ('POLISHING_3D', 'CROSS_SEED_RECOMBINATION', 'FINALIZING')
        ):
            title = 'Kiểm chứng phương án tốt nhất'
            if step == 1:
                detail = 'Đang kiểm tra lịch xe, giờ nghỉ và xếp dỡ 3D trước khi trả phương án.'
            step = 3
        progress = _compute_live_progress(
            started_at=self.started_at,
            finished_at=self.finished_at,
            search_budget_sec=self.search_budget_sec,
            max_time_sec=self.max_time_sec,
            step_index=step,
            stage_title=title,
            stage_detail=detail,
            pool_order_count=self.pool_order_count,
            is_succeeded=self.result is not None,
            is_running=is_running,
            refined_ratio=0.5 if self.step_index == 2 else 0.0,
            stop_mode=self.stop_mode,
            convergence=self.convergence,
            stop_reason=self.stop_reason,
            is_stop_requested=step < 2 and self.stop.is_set() and not self.cancel.is_set(),
        )
        if self.cancel.is_set():
            status = 'CANCEL_REQUESTED' if is_running else 'CANCELLED'
        elif self.stop.is_set() and is_running:
            status = 'STOP_REQUESTED'
        else:
            status = 'RUNNING' if is_running else 'SUCCEEDED'
        return DemoReplanJobView(
            id=job_id,
            status=status,
            result=self.result,
            progress=progress,
        )


_REPLAN_JOBS: dict[UUID, DemoReplanJob] = {}


def _run_replan_job(request: DemoReplanRequest, job: DemoReplanJob) -> None:
    def update_stage(step_idx: int, title: str, detail: str, pool_count: int | None) -> None:
        with _JOB_LOCK:
            job.step_index = step_idx
            job.stage_title = title
            job.stage_detail = detail
            if pool_count is not None:
                job.pool_order_count = pool_count

    def update_convergence(payload: dict[str, Any]) -> None:
        with _JOB_LOCK:
            job.convergence = dict(payload)
            if job.cancel.is_set():
                job.stop_reason = 'CANCELLED'
            elif job.stop.is_set():
                job.stop_reason = 'USER_STOP'
            else:
                job.stop_reason = payload.get('stop_reason')

    def begin_commit() -> None:
        with _JOB_LOCK:
            check_replan_cancelled(job.cancel)
            job.committing = True

    _REPLAN_THREAD_CONTEXT.progress_hook = update_stage
    _REPLAN_THREAD_CONTEXT.cancel_event = job.cancel
    _REPLAN_THREAD_CONTEXT.stop_event = job.stop
    _REPLAN_THREAD_CONTEXT.convergence_hook = update_convergence
    _REPLAN_THREAD_CONTEXT.begin_commit = begin_commit
    try:
        result = replan_driver_schedule_demo(request)
    except ReplanCancelled:
        with _JOB_LOCK:
            job.finished_at = monotonic()
            job.stop_reason = 'CANCELLED'
    except HTTPException as error:
        with _JOB_LOCK:
            job.finished_at = monotonic()
            if not job.cancel.is_set():
                job.error = HTTPException(error.status_code, error.detail)
    except Exception:
        _LOG.exception('Driver schedule demo replan failed for day %s', request.day)
        with _JOB_LOCK:
            job.finished_at = monotonic()
            if not job.cancel.is_set():
                job.error = HTTPException(503, 'Không thể tính lịch demo. Bạn có thể thử lại.')
    else:
        with _JOB_LOCK:
            job.finished_at = monotonic()
            if not job.cancel.is_set():
                job.step_index = 3
                job.result = result
                if job.stop.is_set():
                    job.stop_reason = 'USER_STOP'
    finally:
        _REPLAN_THREAD_CONTEXT.progress_hook = None
        _REPLAN_THREAD_CONTEXT.cancel_event = None
        _REPLAN_THREAD_CONTEXT.stop_event = None
        _REPLAN_THREAD_CONTEXT.convergence_hook = None
        _REPLAN_THREAD_CONTEXT.begin_commit = None


@router.post('/replan/jobs', response_model=DemoReplanJobView, status_code=202)
def start_driver_schedule_replan(request: DemoReplanRequest) -> DemoReplanJobView:
    replay, previous = _resolve_replay_for_snapshot(
        request.previous_snapshot_id,
        request.owner_id,
        request.dataset_id,
        request.source_job_id,
    )
    snapshot_key, settings = replan_snapshot_key(
        request, replay, daily_dispatch=previous is not None and previous.daily_dispatch,
    )
    safety_sec = settings.effective_safety_limit_seconds()
    search_sec = settings.search_time_seconds or derive_search_seconds_from_ceiling(safety_sec)
    with _JOB_LOCK:
        for existing_id, previous in reversed(_REPLAN_JOBS.items()):
            if (
                previous.snapshot_key == snapshot_key
                and previous.source_job_id == request.source_job_id
                and previous.error is None
                and (previous.running() or not previous.cancel.is_set())
            ):
                return previous.view(existing_id)
        if sum(job.running() for job in _REPLAN_JOBS.values()) >= 2:
            raise HTTPException(429, 'Demo đang bận chạy tối ưu. Vui lòng thử lại.')
        if len(_REPLAN_JOBS) >= 12:
            finished = next(key for key, job in _REPLAN_JOBS.items() if not job.running())
            del _REPLAN_JOBS[finished]
        job_id = uuid4()
        job = DemoReplanJob(
            owner_id=request.owner_id,
            snapshot_key=snapshot_key,
            source_job_id=request.source_job_id,
            day=request.day,
            search_budget_sec=search_sec,
            max_time_sec=safety_sec,
            stop_mode=settings.stop_mode,
            stage_title=f'Bước 1/4 · Khóa các chuyến đang chạy đầu Ngày {request.day}',
        )
        _REPLAN_JOBS[job_id] = job
        _REPLAN_EXECUTOR.submit(_run_replan_job, request, job)
        return job.view(job_id)


@router.get('/replan/jobs/{job_id}', response_model=DemoReplanJobView)
def get_driver_schedule_replan(job_id: UUID, owner_id: str, source_job_id: UUID | None = None) -> DemoReplanJobView:
    with _JOB_LOCK:
        job = _REPLAN_JOBS.get(job_id)
        if job is None or job.owner_id != owner_id or job.source_job_id != source_job_id:
            raise HTTPException(404, 'Lượt tối ưu lịch demo không còn. Bạn có thể thử lại.')
        if job.error is not None:
            raise HTTPException(job.error.status_code, job.error.detail)
        return job.view(job_id)


class DemoDatasetOption(StrictContractModel):
    id: str
    label: str
    dataset_name: str
    order_count: int
    package_count: int


class DemoInput(StrictContractModel):
    dataset_id: str = DEFAULT_DATASET_ID
    dataset_name: str = SOURCE_ORDERS.name
    order_count: int
    package_count: int
    search_budget_sec: int
    max_time_sec: int | None = None
    stop_mode: StopMode = 'CONVERGENCE'
    available_datasets: list[DemoDatasetOption] = Field(default_factory=list)


class DemoJobCommand(StrictContractModel):
    owner_id: str = Field(min_length=1, max_length=128)
    dataset_id: str | None = None
    source_job_id: UUID | None = None


class RollingDemoSeed(StrictContractModel):
    live_order_ids: frozenset[str] | None = None
    owner_id: str = Field(min_length=1, max_length=128)
    service_windows: tuple[tuple[int, int], ...] = Field(min_length=2, max_length=LAST_DISPATCH_DAY)
    request: FleetOptimizationRequest

    @model_validator(mode='after')
    def validate_windows(self):
        if any(start < day * DAY or start >= end or end > (day + 1) * DAY
               for day, (start, end) in enumerate(self.service_windows)):
            raise ValueError('Ca mô phỏng phải nằm trong ngày lập kế hoạch tương ứng')
        return self


class ImportRollingDemo(RollingDemoSeed):
    job_id: UUID
    candidate_number: int = Field(ge=1, le=10)
    routes: list[OptimizedRoute] = Field(min_length=1)
    handoffs: tuple[DemoTransferHandoff, ...] = ()


def _rolling_seed_path(seed_id: UUID) -> Path:
    return snapshot_path(seed_id).with_name(f'{seed_id}.rolling-seed.json.gz')


def _load_rolling_seed(seed_id: UUID, owner_id: str) -> Replay:
    try:
        with gzip.open(_rolling_seed_path(seed_id), 'rb') as stream:
            seed = RollingDemoSeed.model_validate_json(stream.read())
    except FileNotFoundError as error:
        raise HTTPException(404, 'Nguồn lịch mô phỏng không còn.') from error
    except (OSError, ValidationError) as error:
        raise HTTPException(503, 'Không đọc được dữ liệu điều phối ngày đầu.') from error
    if seed.owner_id != owner_id:
        raise HTTPException(404, 'Nguồn lịch mô phỏng không còn.')
    return Replay(seed.request, {}, '', str(seed_id), dataset_name='Phương án tối ưu theo đợt',
                  service_windows=seed.service_windows, live_order_ids=seed.live_order_ids)


@router.post('/rolling-seeds', response_model=DemoScheduleResult)
def import_rolling_demo(payload: ImportRollingDemo) -> DemoScheduleResult:
    # Different refreshes must never overwrite the source of an in-flight replan.
    version = f'rolling-demo:{payload.owner_id}:{payload.candidate_number}'
    if payload.live_order_ids is not None:
        version += ':' + sha256(payload.request.model_dump_json().encode()).hexdigest()
    seed_id = uuid5(payload.job_id, version)
    routes = tuple(project_route(route) for route in payload.routes)
    vehicle_ids = {vehicle.id for vehicle in payload.request.vehicles if vehicle.service_day_index == 0}
    planned_orders = planned_order_ids(routes)
    order_by_id = {order.id: order for order in payload.request.orders}
    if not planned_orders or not planned_orders.issubset(order_by_id) or any(
        route.route_id not in vehicle_ids or route.service_day_index != 0 or not route.spatial_validation.is_valid
        for route in payload.routes
    ):
        raise HTTPException(409, 'Phương án ngày 1 không khớp dữ liệu điều phối đã lưu.')
    verify_manifest(routes, [order_by_id[oid] for oid in planned_orders], payload.handoffs)
    if payload.live_order_ids is not None and not payload.live_order_ids.issubset(order_by_id.keys() - planned_orders):
        raise HTTPException(409, 'Đơn mới không khớp với danh sách đơn chờ.')
    seed = RollingDemoSeed(owner_id=payload.owner_id, request=payload.request, service_windows=payload.service_windows,
                           live_order_ids=payload.live_order_ids)
    _save_demo_file(_rolling_seed_path(seed_id), seed)
    snapshot = DemoSnapshot(
        owner_id=payload.owner_id, replay_version=str(seed_id), day=1, additions=(),
        routes=routes, handoffs=payload.handoffs, applied=True, daily_dispatch=True, rolling_seed_id=seed_id,
        rolling_job_id=payload.job_id,
    )
    save_snapshot(seed_id, snapshot)
    replay = _load_rolling_seed(seed_id, payload.owner_id)
    persisted = read_snapshot(seed_id, payload.owner_id, replay)
    if persisted is None:
        raise HTTPException(503, 'Không đọc được phương án ngày 1 đã lưu.')
    # Each web session needs a distinct previous_snapshot_id for both the job
    # registry and disk cache. Share the immutable day-one data across tabs.
    session_id = uuid4()
    try:
        os.link(snapshot_path(seed_id), snapshot_path(session_id))
    except PermissionError:
        try:
            shutil.copyfile(snapshot_path(seed_id), snapshot_path(session_id))
        except OSError as error:
            raise HTTPException(503, 'Không mở được phiên mô phỏng ngày 2.') from error
    except OSError as error:
        raise HTTPException(503, 'Không mở được phiên mô phỏng ngày 2.') from error
    return build_demo(replay, persisted, session_id)


@router.get('/rolling-snapshots/{snapshot_id}', response_model=DemoScheduleResult)
def get_rolling_snapshot(snapshot_id: UUID, owner_id: str, source_job_id: UUID) -> DemoScheduleResult:
    replay, snapshot = _resolve_replay_for_snapshot(snapshot_id, owner_id, source_job_id=source_job_id)
    if snapshot is None or not snapshot.applied:
        raise HTTPException(404, 'Không tìm thấy ngày mô phỏng đã áp dụng.')
    return build_demo(replay, snapshot, snapshot_id)


@router.post('/replan/jobs/{job_id}/stop', response_model=DemoReplanJobView)
def stop_driver_schedule_replan(job_id: UUID, request: DemoJobCommand) -> DemoReplanJobView:
    with _JOB_LOCK:
        job = _REPLAN_JOBS.get(job_id)
        if job is None or job.owner_id != request.owner_id or job.source_job_id != request.source_job_id:
            raise HTTPException(404, 'Lượt tối ưu lịch demo không còn. Bạn có thể thử lại.')
        if job.error is not None:
            raise HTTPException(job.error.status_code, job.error.detail)
        if job.result is not None:
            return job.view(job_id)
        if job.cancel.is_set() or not job.running():
            raise HTTPException(409, 'Lượt tối ưu đã kết thúc hoặc đang hủy.')
        has_verified = bool((job.convergence or {}).get('has_verified_solution')) or job.step_index >= 2 or job.committing
        if not has_verified:
            raise HTTPException(409, 'Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.')
        job.stop.set()
        return job.view(job_id)


@router.post('/replan/jobs/{job_id}/cancel', response_model=DemoReplanJobView)
def cancel_driver_schedule_replan(job_id: UUID, request: DemoJobCommand) -> DemoReplanJobView:
    with _JOB_LOCK:
        job = _REPLAN_JOBS.get(job_id)
        if job is None or job.owner_id != request.owner_id or job.source_job_id != request.source_job_id:
            raise HTTPException(404, 'Lượt tối ưu lịch demo không còn. Bạn có thể thử lại.')
        if job.error is not None:
            raise HTTPException(job.error.status_code, job.error.detail)
        if job.running() and not job.committing:
            job.cancel.set()
        return job.view(job_id)


class StartDemoJob(DemoJobCommand):
    request_id: UUID
    optimize_all: bool = Field(default=False, strict=True)
    solver_settings: DemoSolverSettings | None = None
    database_orders: list[OrderPair] | None = Field(default=None, min_length=1, max_length=1000)


class ApplyDemoJob(DemoJobCommand):
    candidate_number: int = Field(ge=1, le=3, strict=True)


@router.post('/snapshots/{snapshot_id}/apply', response_model=DemoScheduleResult)
def apply_driver_schedule_demo_day(snapshot_id: UUID, request: DemoJobCommand):
    replay, proposal = _resolve_replay_for_snapshot(snapshot_id, request.owner_id, request.dataset_id, request.source_job_id)
    if proposal is None or proposal.applied:
        raise HTTPException(409, 'Phương án trong ngày không còn hoặc đã áp dụng.')
    applied_id = uuid5(snapshot_id, 'applied')
    save_snapshot(applied_id, proposal.model_copy(update={'applied': True}))
    return build_demo(replay, proposal, applied_id)


class DemoCandidate(StrictContractModel):
    number: int
    trip_count: int
    driver_count: int
    orders_day_one: int
    cost_vnd: int
    scheduled_order_count: int | None = None
    transfer_order_count: int = 0
    cost_breakdown: DemoCandidateCost | None = None
    planning_objective: PlanningObjectiveBreakdown | None = None
    comparison_role: Literal['ECONOMY', 'BALANCED'] | None = None
    peak_driving_sec: int | None = None
    p90_driving_sec: int | None = None
    delivered_p90_sec: int | None = None


DemoJobStatus = Literal[
    'RUNNING', 'SUCCEEDED', 'STOP_REQUESTED', 'CANCEL_REQUESTED', 'CANCELLED', 'TIMEOUT', 'NO_COMPLETE_PLAN', 'FAILED'
]


class DemoJobView(StrictContractModel):
    id: UUID
    status: DemoJobStatus
    candidates: list[DemoCandidate]
    progress: DemoJobProgress | None = None


@dataclass
class DemoJob:
    owner_id: str
    cancel: Event
    optimize_all: bool = False
    stop: Event = field(default_factory=Event)
    dataset_id: str = DEFAULT_DATASET_ID
    solver_settings: DemoSolverSettings | None = None
    status: DemoJobStatus = 'RUNNING'
    candidates: tuple[tuple[DemoCandidate, DemoSnapshot], ...] = ()
    started_at: float = field(default_factory=monotonic)
    finished_at: float | None = None
    search_budget_sec: int = 126
    max_time_sec: int = DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS
    stop_mode: StopMode = 'CONVERGENCE'
    step_index: int = 0
    stage_title: str = 'Bước 1/4 · Chọn tập đơn cuốn chiếu ca Ngày 1'
    stage_detail: str = 'Đang sàng lọc đơn đủ điều kiện xuất phát và gom kiện theo năng lực đội xe…'
    pool_order_count: int | None = None
    refined_count: int = 0
    raw_candidate_count: int = 1
    convergence: dict[str, Any] | None = None
    stop_reason: StopReason | None = None

    def view(self, job_id: UUID) -> DemoJobView:
        progress = _compute_live_progress(
            started_at=self.started_at,
            finished_at=self.finished_at,
            search_budget_sec=self.search_budget_sec,
            max_time_sec=self.max_time_sec,
            step_index=self.step_index,
            stage_title=self.stage_title,
            stage_detail=self.stage_detail,
            pool_order_count=self.pool_order_count,
            is_succeeded=self.status == 'SUCCEEDED',
            is_running=self.status in ('RUNNING', 'STOP_REQUESTED', 'CANCEL_REQUESTED'),
            refined_ratio=self.refined_count / max(1, self.raw_candidate_count),
            stop_mode=self.stop_mode,
            convergence=self.convergence,
            stop_reason=self.stop_reason,
            is_stop_requested=self.status == 'STOP_REQUESTED',
        )
        if self.status == 'CANCEL_REQUESTED':
            progress = progress.model_copy(update={'stage_title': 'Đang hủy lượt tối ưu theo yêu cầu…'})
        return DemoJobView(
            id=job_id,
            status=self.status,
            candidates=[row for row, _ in self.candidates],
            progress=progress,
        )


_JOBS: dict[UUID, DemoJob] = {}


def active_schedule_job_count() -> int:
    with _JOB_LOCK:
        return sum(job.running() for job in _REPLAN_JOBS.values()) + sum(
            job.status in ('RUNNING', 'STOP_REQUESTED', 'CANCEL_REQUESTED') for job in _JOBS.values()
        )


def _solve_demo_future_orders(
    request: FleetOptimizationRequest,
    routes: tuple[ReplayRoute, ...],
    remaining_ids: set[str],
    first_service_day: int,
    settings: DemoSolverSettings,
    deadline: float,
    *,
    cancel_event: Event | None = None,
    stop_event: Event | None = None,
    progress_callback: Callable[[dict[str, Any]], None] | None = None,
) -> FleetOptimizationResponse | None:
    seconds = int(deadline - monotonic())
    if seconds < 5 or (stop_event and stop_event.is_set()) or (cancel_event and cancel_event.is_set()):
        return None
    rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
    origin = calendar_week_origin(request.drivers)
    vehicle_routes, driver_routes = defaultdict(list), defaultdict(list)
    for route in routes:
        vehicle_routes[route.vehicle_id].append(route)
        driver_routes[route.driver_id].append(route)
    # Fill the remaining orders using future shifts and the physical crew reservations.
    slots = [
        (i, vehicle) for i, vehicle in enumerate(request.vehicles)
        if vehicle.service_day_index >= first_service_day and all(
            route.end_time_sec <= vehicle.available_start_sec
            for route in vehicle_routes[vehicle.source_vehicle_id or vehicle.id]
        )
    ]
    drivers = []
    for driver in request.drivers:
        if driver.service_day_index < first_service_day:
            continue
        earliest = min((
            vehicle.available_start_sec for _, vehicle in slots
            if vehicle.service_day_index == driver.service_day_index
            and is_driver_compatible_with_vehicle(driver, vehicle)
        ), default=None)
        existing = driver_routes[driver.source_driver_id or driver.id]
        if earliest is None or any(route.end_time_sec + rest > earliest for route in existing):
            continue
        carried = driver.initial_weekly_driving_sec + _driving_carried_to_slot(existing, earliest, origin)
        if weekly is None or carried < weekly:
            drivers.append(driver.model_copy(update={'initial_weekly_driving_sec': carried}))
    if not slots or not drivers:
        return None
    remaining = [order for order in request.orders if order.id in remaining_ids]
    if any(all(vehicle.available_start_sec > order.pickup_window_end_sec for _, vehicle in slots)
           for order in remaining):
        return None
    nodes = [i for i, _ in slots] + [
        len(request.vehicles) + 2 * i + offset
        for i, order in enumerate(request.orders) if order.id in remaining_ids
        for offset in (0, 1)
    ]
    remainder = FleetOptimizationRequest.model_validate({
        **request.model_dump(),
        'orders': remaining,
        'vehicles': [vehicle for _, vehicle in slots],
        'drivers': drivers,
        'rolling_next_dispatch_sec': None,
        'rolling_required_order_ids': [],
        'use_savings_initialization': settings.stop_mode == 'CONVERGENCE',
        **settings.request_fields(seconds),
        **request.matrix_payload_for_nodes(nodes),
    })
    split_outcome = split_orders_within_deadline(remainder, deadline=deadline)
    expanded = split_outcome.request
    direct_optimizer = MultiStartFleetOptimizer(
        expanded, cancel_event=cancel_event, stop_event=stop_event, _skip_preprocessing=True,
    )
    _, baseline = direct_optimizer._direct_benchmark()
    extra = (
        direct_optimizer._materialize_direct_plan(expanded, baseline, deadline, refine=True)
        if baseline.is_feasible and baseline.routes else None
    )
    if extra is None:
        batch = _create_multi_start_optimizer(
            expanded,
            cancel_event=cancel_event,
            stop_event=stop_event,
            progress_callback=progress_callback,
            _skip_preprocessing=(split_outcome.split_order_count > 0),
        ).solve(max_candidates=1)
        extra = batch.candidates[0].result if batch.candidates else None
    if (
        extra is None or extra.status != 'SUCCESS' or extra.unassigned_orders
        or planned_order_ids(tuple(project_route(route) for route in extra.routes)) != remaining_ids
    ):
        return None
    return extra


def _complete_release_batch(
    request: FleetOptimizationRequest,
    plan: FleetOptimizationResponse,
    settings: DemoSolverSettings,
    deadline: float,
    job: DemoJob,
) -> FleetOptimizationResponse | None:
    routes = tuple(project_route(route) for route in plan.routes)
    planned = planned_order_ids(routes)
    remaining_ids = {order.id for order in request.orders} - planned
    if not remaining_ids:
        return plan
    with _JOB_LOCK:
        job.stage_detail = f'Đã lên lịch {len(planned)} đơn. Đang xếp {len(remaining_ids)} đơn còn lại vào các ca tiếp theo.'

    def progress(payload: dict[str, Any]) -> None:
        with _JOB_LOCK:
            job.convergence = {**payload, 'served_count': len(planned) + int(payload.get('served_count') or 0)}

    extra = _solve_demo_future_orders(
        request, routes, remaining_ids, 1, settings, deadline,
        cancel_event=job.cancel, stop_event=job.stop, progress_callback=progress,
    )
    if extra is None:
        return None
    combined = FleetOptimizationResponse(
        job_id=request.job_id, status='SUCCESS', routes=plan.routes + extra.routes,
        total_cost_vnd=plan.total_cost_vnd + extra.total_cost_vnd,
        total_distance_km=plan.total_distance_km + extra.total_distance_km,
        total_duration_minutes=plan.total_duration_minutes + extra.total_duration_minutes,
    )
    apply_planning_objective(request, combined)
    return combined


def _replan_demo_release_batch(
    replay: Replay,
    previous: DemoSnapshot,
    day: int,
    settings: DemoSolverSettings,
    progress_hook: DemoProgressHook | None,
    cancel_event: Event | None,
    stop_event: Event | None,
    convergence_hook: Callable[[dict[str, Any]], None] | None,
) -> DemoSnapshot:
    request = replay.request
    deadline = monotonic() + settings.effective_safety_limit_seconds()
    checkpoint = (day - 1) * DAY
    delivered = Counter(
        stop.order_id for route in previous.routes for stop in route.stops
        if stop.transfer_role != 'HANDOFF_OUT' and stop.departure_time_sec <= checkpoint
        for _ in stop.items_unloaded
    )
    outstanding = {order.id for order in request.orders if delivered[order.id] < len(order.items)}
    fixed = tuple(route for route in previous.routes if route.start_time_sec < checkpoint or _has_transfer_stop(route))
    draft = tuple(route for route in previous.routes if route not in fixed)
    while draft:
        locked_orders = planned_order_ids(fixed)
        shared = tuple(route for route in draft if planned_order_ids([route]) & locked_orders)
        if not shared:
            break
        fixed += shared
        draft = tuple(route for route in draft if route not in shared)

    expected = {order.id for order in request.orders}
    if not _SOLVER_SLOTS.acquire(blocking=False):
        raise HTTPException(429, 'Demo đang bận chạy tối ưu. Vui lòng thử lại.')
    try:
        attempts = (fixed,) if fixed == previous.routes else (fixed, previous.routes)
        for reservations in attempts:
            to_plan = outstanding - planned_order_ids(reservations)
            if progress_hook is not None:
                progress_hook(
                    1, f'Bước 2/4 · Lập lịch đủ đơn đợt ngày {day}',
                    f'{len(outstanding)} đơn chưa giao. Giữ lịch {len(outstanding) - len(to_plan)} đơn và xếp {len(to_plan)} đơn.',
                    len(outstanding),
                )
            extra = _solve_demo_future_orders(
                request, reservations, to_plan, day - 1, settings, deadline,
                cancel_event=cancel_event, stop_event=stop_event, progress_callback=convergence_hook,
            ) if to_plan else None
            check_replan_cancelled(cancel_event)
            if to_plan and extra is None:
                continue
            routes = reservations + (tuple(project_route(route) for route in extra.routes) if extra else ())
            if planned_order_ids(routes) != expected or _daily_resource_conflicts(request, routes):
                continue
            verify_manifest(routes, request.orders, handoffs=previous.handoffs)
            return previous.model_copy(update={
                'day': day, 'routes': routes, 'dispatch_status': None, 'replan_candidate_count': len(outstanding),
            })
    finally:
        _SOLVER_SLOTS.release()
    return previous.model_copy(update={
        'day': day, 'replan_candidate_count': len(outstanding),
        'dispatch_status': 'TIMEOUT' if monotonic() >= deadline else 'NO_COMPLETE_PLAN',
    })


def _solve_initial_demo(replay: Replay, job_id: UUID, job: DemoJob) -> None:
    status: DemoJobStatus = 'FAILED'
    candidates: list[tuple[DemoCandidate, DemoSnapshot]] = []
    final_stop_reason: StopReason | None = None
    try:
        base = replay.request
        spec = DB_SNAPSHOT_DATASETS.get(replay.dataset_id)
        plan_release_batch = spec is not None and spec.plan_release_batches
        require_full_coverage = job.optimize_all or plan_release_batch
        settings = _demo_solver_settings(replay, job.solver_settings)
        effective_safety = settings.effective_safety_limit_seconds()
        with _JOB_LOCK:
            job.stop_mode = settings.stop_mode
            job.max_time_sec = effective_safety
            job.search_budget_sec = settings.search_time_seconds or derive_search_seconds_from_ceiling(effective_safety)
            job.step_index = 0
            job.stage_title = 'Bước 1/4 · Chọn tập đơn cuốn chiếu ca Ngày 1'
            job.stage_detail = f'Đang sàng lọc ứng viên ca 1 từ {len(base.orders)} đơn ({sum(len(o.items) for o in base.orders):,} kiện)…'
        indexes = {o.id: len(base.vehicles) + 2 * i for i, o in enumerate(base.orders)}
        solve_deadline = monotonic() + effective_safety
        # Start the solver's first-day budget after preparing the local candidate pool.
        selected = None if job.optimize_all else _daily_request(
            replay, 1, (), base.orders, indexes, set(), settings, solve_deadline,
        )
        if selected is None and not job.optimize_all:
            status = 'NO_COMPLETE_PLAN'
            return
        full_request = None
        if require_full_coverage:
            orders = selected.orders if selected is not None else base.orders
            nodes = list(range(len(base.vehicles))) + [
                node for order in orders for node in (indexes[order.id], indexes[order.id] + 1)
            ]
            full_request = FleetOptimizationRequest.model_validate({
                **base.model_dump(),
                'orders': orders,
                'vehicles': [v.model_copy(update={'return_to_depot': True, 'end_depot': None})
                             for v in base.vehicles],
                'rolling_next_dispatch_sec': None,
                'rolling_required_order_ids': [],
                'use_savings_initialization': settings.stop_mode == 'CONVERGENCE',
                **base.matrix_payload_for_nodes(nodes),
            })
        request = full_request if job.optimize_all else selected
        if request is None:
            status = 'NO_COMPLETE_PLAN'
            return
        request = request.model_copy(update={'job_id': f'demo-{job_id}', **settings.request_fields(effective_safety)})
        with _JOB_LOCK:
            job.pool_order_count = len(request.orders)
            job.step_index = 1
            job.stage_title = 'Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D'
            job.stage_detail = (f'Xếp đủ {len(request.orders)} đơn theo ca, tính cả chặng về kho xuất phát.'
                                if require_full_coverage else f'Đang xếp {len(request.orders)}/{len(base.orders)} đơn ứng viên ca 1.')
        slot_wait = min(5.0, max(0.2, solve_deadline - monotonic()))
        if not _SOLVER_SLOTS.acquire(timeout=slot_wait):
            status = 'FAILED'
            return

        def on_convergence(conv_payload: dict[str, Any]) -> None:
            with _JOB_LOCK:
                job.convergence = dict(conv_payload)
                if conv_payload.get('stop_reason'):
                    job.stop_reason = conv_payload['stop_reason']

        try:
            batch = _create_multi_start_optimizer(
                request,
                cancel_event=job.cancel,
                stop_event=job.stop,
                progress_callback=on_convergence,
                preserve_demo_balance=True,
            ).solve(max_candidates=3)
            raw_candidates = [candidate.result for candidate in batch.candidates]
            if plan_release_batch and not job.optimize_all and full_request is not None and raw_candidates:
                completion_settings = settings.model_copy(update={
                    'convergence_patience_seconds': request.convergence_patience_seconds,
                })
                request = full_request.model_copy(update={'job_id': f'demo-{job_id}'})
                completed = _complete_release_batch(
                    request, raw_candidates[0], completion_settings, solve_deadline, job,
                )
                raw_candidates = [completed] if completed is not None else []
            final_stop_reason = batch.stop_reason
            with _JOB_LOCK:
                if batch.convergence_progress is not None:
                    job.convergence = batch.convergence_progress.model_dump()
                if final_stop_reason is not None:
                    job.stop_reason = final_stop_reason
                job.step_index = 3
                job.raw_candidate_count = max(1, len(raw_candidates))
                job.refined_count = 0
                job.stage_title = 'Bước 4/4 · Kiểm chứng phương án'
                job.stage_detail = f'Đang kiểm tra lịch và kiện hàng của {len(raw_candidates)} phương án…'
            ranked_entries: list[tuple[
                tuple[int, int, int, int, int], tuple, DemoCandidate, DemoSnapshot,
                FleetOptimizationResponse, DemoWorkload | None,
            ]] = []
            for cand_idx, raw_plan in enumerate(raw_candidates):
                if raw_plan.status not in ('SUCCESS', 'PARTIAL') or not raw_plan.routes or any(not route.spatial_validation.is_valid for route in raw_plan.routes):
                    continue
                remaining_sec = max(0.0, solve_deadline - monotonic())
                transfer_budget = min(8.0 if not ranked_entries else 3.0, remaining_sec)
                with _JOB_LOCK:
                    run_hub = (
                        len(raw_plan.routes) >= 2 and transfer_budget >= 0.5
                        and not job.cancel.is_set() and not job.stop.is_set()
                    )
                    if run_hub:
                        job.step_index = 2
                        job.stage_title = 'Bước 3/4 · Trung chuyển Hub'
                        job.stage_detail = f'Đang thử trung chuyển kho cho phương án #{cand_idx + 1}/{len(raw_candidates)}…'
                plan, handoffs = refine_plan_with_transfers(
                    request, raw_plan, budget_seconds=transfer_budget, cancel_event=job.cancel, stop_event=job.stop,
                ) if run_hub else (raw_plan, ())
                with _JOB_LOCK:
                    job.refined_count = cand_idx
                    job.step_index = 3
                    job.stage_title = 'Bước 4/4 · Kiểm chứng phương án'
                    job.stage_detail = f'Đang kiểm tra lịch và kiện hàng của phương án #{cand_idx + 1}/{len(raw_candidates)}…'
                refine_driver_overtime(request, plan)
                if not require_full_coverage and not job.stop.is_set():
                    plan = _refine_regional_plan(replay, request, plan, indexes, handoffs)
                routes = tuple(project_route(route) for route in plan.routes)
                served = planned_order_ids(routes)
                if require_full_coverage:
                    rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
                    if (plan.status != 'SUCCESS' or plan.unassigned_orders
                            or served != {o.id for o in request.orders}
                            or check_cross_day_resource_conflicts(
                                plan.routes, {v.id: v for v in request.vehicles},
                                min_inter_trip_rest_sec=rest, max_weekly_driving_sec=weekly,
                                driver_by_id={d.id: d for d in request.drivers},
                            )):
                        continue
                verify_manifest(routes, [order for order in request.orders if order.id in served], handoffs=handoffs)
                total = Counter(
                    stop.order_id
                    for route in routes
                    for stop in route.stops
                    if stop.transfer_role != 'HANDOFF_OUT'
                    for _ in stop.items_unloaded
                )
                within_day = Counter(
                    stop.order_id
                    for route in routes
                    for stop in route.stops
                    if stop.transfer_role != 'HANDOFF_OUT' and stop.departure_time_sec <= DAY
                    for _ in stop.items_unloaded
                )
                demo_costs = [
                    route_cost for route in plan.routes
                    if (route_cost := _route_cost_to_demo_cost(route.cost)) is not None
                ]
                cost_totals = {
                    field: sum(getattr(cost, field) for cost in demo_costs)
                    for field in DemoCandidateCost.model_fields
                }
                cost_breakdown = (
                    DemoCandidateCost(**cost_totals)
                    if len(demo_costs) == len(routes) and sum(cost_totals.values()) == plan.total_cost_vnd
                    else None
                )
                workload = measure_demo_workload(request, plan)
                summary = DemoCandidate(
                    number=len(ranked_entries) + 1,
                    trip_count=len(routes),
                    driver_count=len({route.driver_id for route in routes}),
                    orders_day_one=sum(within_day[code] == quantity for code, quantity in total.items()),
                    cost_vnd=plan.total_cost_vnd,
                    scheduled_order_count=len(served),
                    transfer_order_count=len(handoffs),
                    cost_breakdown=cost_breakdown,
                    planning_objective=plan.planning_objective,
                    peak_driving_sec=workload.peak_driving_sec if workload else None,
                    p90_driving_sec=workload.p90_driving_sec if workload else None,
                    delivered_p90_sec=workload.delivered_p90_sec if workload else None,
                )
                snapshot = DemoSnapshot(
                    replay_version=replay.version,
                    owner_id=job.owner_id,
                    day=1,
                    additions=(),
                    routes=routes,
                    handoffs=handoffs,
                    daily_dispatch=not job.optimize_all,
                )
                route_sig = tuple(
                    (
                        r.route_id,
                        r.driver_id,
                        tuple(
                            (
                                s.stop_type,
                                s.order_id,
                                s.allocation_id,
                                s.transfer_role,
                                tuple(s.items_loaded),
                                tuple(s.items_unloaded),
                            )
                            for s in r.stops
                        ),
                    )
                    for r in routes
                )
                ranked_entries.append((plan_objective_first_key(plan), route_sig, summary, snapshot, plan, workload))

            ranked_entries.sort(key=lambda entry: entry[0])
            distinct_entries = {}
            for entry in ranked_entries:
                distinct_entries.setdefault(entry[1], entry)
            ranked_entries = list(distinct_entries.values())
            workloads = [(plan, workload) for *_, plan, workload in ranked_entries]
            economy_index = economy_demo_plan_index(workloads)
            balanced_index = balanced_demo_plan_index(workloads, reference_index=economy_index)
            role_by_entry: dict[int, Literal['ECONOMY', 'BALANCED']] = {}
            if economy_index is not None:
                role_by_entry[economy_index] = 'ECONOMY'
            if balanced_index is not None and balanced_index != economy_index:
                role_by_entry[balanced_index] = 'BALANCED'
            prefer_balanced = settings.planning_mode == 'BALANCED' and balanced_index is not None
            first_index = balanced_index if prefer_balanced else economy_index
            second_index = economy_index if prefer_balanced else balanced_index
            ordered_indices: list[int] = []
            for idx in (first_index, second_index):
                if idx is not None and idx not in ordered_indices:
                    ordered_indices.append(idx)
            ordered_indices.extend(i for i in range(len(ranked_entries)) if i not in ordered_indices)
            for idx in ordered_indices:
                _, _, summary, snapshot, _, _ = ranked_entries[idx]
                candidates.append((summary.model_copy(update={
                    'number': len(candidates) + 1,
                    'comparison_role': role_by_entry.get(idx),
                }), snapshot))
        finally:
            _SOLVER_SLOTS.release()
        status = 'TIMEOUT' if batch.no_plan_status == 'TIMEOUT' or monotonic() >= solve_deadline else 'NO_COMPLETE_PLAN'
        if candidates:
            status = 'SUCCEEDED'
    except Exception:
        _LOG.exception('Initial demo optimization failed for %s', job_id)
        status = 'FAILED'
    finally:
        with _JOB_LOCK:
            job.finished_at = monotonic()
            job.status = 'CANCELLED' if job.cancel.is_set() else status
            if job.status == 'CANCELLED':
                job.stop_reason = 'CANCELLED'
            elif job.status == 'SUCCEEDED':
                job.step_index = 3
                job.stop_reason = final_stop_reason or ('USER_STOP' if job.stop.is_set() else 'CONVERGED')
            elif final_stop_reason is not None:
                job.stop_reason = final_stop_reason
            if job.convergence is not None and job.stop_reason is not None:
                job.convergence = {**job.convergence, 'stop_reason': job.stop_reason, 'phase': 'COMPLETED'}
            job.candidates = tuple(candidates) if job.status == 'SUCCEEDED' else ()


@router.get('', response_model=DemoInput)
def get_driver_schedule_demo(dataset_id: str = DEFAULT_DATASET_ID):
    replay = load_replay(dataset_id)
    request = replay.request
    return DemoInput(
        dataset_id=replay.dataset_id,
        dataset_name=replay.dataset_name,
        order_count=len(request.orders),
        package_count=sum(len(order.items) for order in request.orders),
        search_budget_sec=request.search_time_seconds or derive_search_seconds_from_ceiling(DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS),
        max_time_sec=DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS,
        stop_mode='CONVERGENCE',
        available_datasets=[
            DemoDatasetOption(
                id=spec.dataset_id,
                label=spec.label,
                dataset_name=spec.orders_path.name,
                order_count=spec.expected_orders,
                package_count=spec.expected_packages,
            )
            for spec in DATASETS.values()
        ],
    )


@router.post('/jobs', response_model=DemoJobView, status_code=202)
def start_driver_schedule_demo(request: StartDemoJob):
    if request.database_orders is not None:
        by_id = {order.id: order for order in request.database_orders}
        matched_replay: Replay | None = None
        for candidate_id in (*DB_SNAPSHOT_DATASETS, *DATASETS):
            candidate_replay = load_replay(candidate_id)
            base_orders = candidate_replay.request.orders
            if len(by_id) == len(base_orders) and all(by_id.get(order.id) == order for order in base_orders):
                matched_replay = candidate_replay
                break
        if matched_replay is None:
            raise HTTPException(409, 'Bộ đơn trong database không khớp với ma trận đường bộ của demo.')
        # Preserve matrix order. The stored orders must match so later days can use the same replay.
        replay = Replay(
            matched_replay.request.model_copy(
                update={'orders': [by_id[order.id] for order in matched_replay.request.orders]}
            ),
            matched_replay.template_indexes, matched_replay.branch, matched_replay.version,
            dataset_id=matched_replay.dataset_id, dataset_name=matched_replay.dataset_name,
        )
    else:
        replay = load_replay(request.dataset_id or DEFAULT_DATASET_ID)
    settings = _demo_solver_settings(replay, request.solver_settings)
    base_mode = settings.stop_mode
    base_max = settings.effective_safety_limit_seconds()
    base_search = settings.search_time_seconds or derive_search_seconds_from_ceiling(base_max)
    job_key = (
        f'schedule-demo:{request.owner_id}:{request.request_id}'
        if replay.dataset_id == DEFAULT_DATASET_ID
        else f'schedule-demo:{replay.dataset_id}:{request.owner_id}:{request.request_id}'
    )
    job_id = uuid5(NAMESPACE_URL, job_key)
    with _JOB_LOCK:
        previous = _JOBS.get(job_id)
        if previous is not None:
            if (previous.solver_settings != request.solver_settings or previous.dataset_id != replay.dataset_id
                    or previous.optimize_all != request.optimize_all):
                raise HTTPException(409, 'request_id đã được sử dụng với cấu hình solver khác.')
            return previous.view(job_id)
        if any(job.status in ('RUNNING', 'STOP_REQUESTED', 'CANCEL_REQUESTED') for job in _JOBS.values()):
            raise HTTPException(429, f'Đang có lượt tối ưu {len(replay.request.orders)} đơn. Hãy đợi lượt đó kết thúc.')
        while len(_JOBS) >= 12:
            del _JOBS[next(iter(_JOBS))]
        job = DemoJob(
            owner_id=request.owner_id,
            cancel=Event(),
            optimize_all=request.optimize_all,
            dataset_id=replay.dataset_id,
            solver_settings=request.solver_settings,
            search_budget_sec=base_search,
            max_time_sec=base_max,
            stop_mode=base_mode,
        )
        _JOBS[job_id] = job
        _INITIAL_EXECUTOR.submit(_solve_initial_demo, replay, job_id, job)
        return job.view(job_id)


def find_demo_job(job_id: UUID, owner_id: str) -> DemoJob:
    job = _JOBS.get(job_id)
    if job is None or job.owner_id != owner_id:
        raise HTTPException(404, 'Lượt tối ưu demo không còn. Bạn có thể bắt đầu lại.')
    return job


@router.get('/jobs/{job_id}', response_model=DemoJobView)
def get_driver_schedule_demo_job(job_id: UUID, owner_id: str):
    with _JOB_LOCK:
        return find_demo_job(job_id, owner_id).view(job_id)


@router.post('/jobs/{job_id}/stop', response_model=DemoJobView)
def stop_driver_schedule_demo_job(job_id: UUID, request: DemoJobCommand):
    with _JOB_LOCK:
        job = find_demo_job(job_id, request.owner_id)
        if job.status == 'SUCCEEDED':
            return job.view(job_id)
        if job.status != 'RUNNING':
            raise HTTPException(409, f'Không thể dừng lấy nghiệm ở trạng thái {job.status}.')
        has_verified = bool((job.convergence or {}).get('has_verified_solution')) or job.step_index >= 2
        if not has_verified:
            raise HTTPException(409, 'Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.')
        job.stop.set()
        job.status = 'STOP_REQUESTED'
        return job.view(job_id)


@router.post('/jobs/{job_id}/cancel', response_model=DemoJobView)
def cancel_driver_schedule_demo_job(job_id: UUID, request: DemoJobCommand):
    with _JOB_LOCK:
        job = find_demo_job(job_id, request.owner_id)
        if job.status in ('RUNNING', 'STOP_REQUESTED'):
            job.cancel.set()
            job.status = 'CANCEL_REQUESTED'
        return job.view(job_id)


@router.post('/jobs/{job_id}/apply', response_model=DemoScheduleResult)
def apply_driver_schedule_demo_job(job_id: UUID, request: ApplyDemoJob):
    dataset_id = request.dataset_id
    if dataset_id is None:
        with _JOB_LOCK:
            dataset_id = find_demo_job(job_id, request.owner_id).dataset_id
    replay = load_replay(dataset_id)
    snapshot_id = uuid5(job_id, f'demo-candidate-{request.candidate_number}')
    saved = read_snapshot(snapshot_id, request.owner_id, replay)
    if saved is None:
        with _JOB_LOCK:
            job = find_demo_job(job_id, request.owner_id)
            if job.status != 'SUCCEEDED' or request.candidate_number > len(job.candidates):
                raise HTTPException(409, 'Phương án demo chưa sẵn sàng.')
            _, saved = job.candidates[request.candidate_number - 1]
        save_snapshot(snapshot_id, saved)
    return build_demo(replay, saved, snapshot_id)
