"""Plan the isolated 267-order demo and keep daily versions in JSON files."""

import gzip
import json
import logging
import os
import tempfile
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from hashlib import sha256
from pathlib import Path
from threading import BoundedSemaphore, Event, Lock
from typing import Literal
from uuid import NAMESPACE_URL, UUID, uuid4, uuid5

from fastapi import APIRouter, HTTPException
from pydantic import Field, ValidationError, model_validator

from .models import FleetOptimizationRequest, OptimizedRoute, OrderPair, StrictContractModel
from .multi_start import MultiStartFleetOptimizer

router = APIRouter(prefix='/demo/driver-schedule', tags=['Driver schedule demo'])
DAY = 86_400
TEMPLATES = {
    'MOI-01': 'ORD-DAD-005',
    'MOI-02': 'STRESS-DAD-20261118-O-023',
    'MOI-03': 'STRESS-DAD-20261118-O-009',
    'MOI-04': 'STRESS-DAD-20261118-O-015',
}
_SOLVER_SLOTS = BoundedSemaphore(2)
_INITIAL_EXECUTOR = ThreadPoolExecutor(max_workers=1, thread_name_prefix='schedule-demo')
_JOB_LOCK = Lock()
_LOG = logging.getLogger(__name__)
DEFAULT_REPLAY = Path(__file__).resolve().parents[1] / 'benchmarks/cases/schedule_demo_267_replay.json.gz'
SOURCE_ORDERS = DEFAULT_REPLAY.with_name('deploy_267_orders.json')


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


class ReplayRoute(StrictContractModel):
    route_id: str
    vehicle_id: str
    driver_id: str
    start_time_sec: int
    end_time_sec: int
    total_driving_sec: int
    stops: list[ReplayStop]


class DemoScheduleOrder(StrictContractModel):
    id: str
    code: str
    destination: str
    window_start_sec: int
    window_end_sec: int
    package_count: int
    is_new: bool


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


class DemoShift(StrictContractModel):
    id: str
    driver_id: str
    start_sec: int
    end_sec: int
    total_driving_sec: int = 0
    stops: list[DemoStop] = Field(default_factory=list)
    deliveries: list[DemoDelivery]
    locked: bool
    onboard_count: int


class DemoSchedulePlan(StrictContractModel):
    shifts: list[DemoShift]


class DemoScheduleResult(StrictContractModel):
    day: int
    snapshot_id: UUID | None
    dataset_name: str
    package_count: int
    replan_candidate_count: int
    drivers: list[DemoScheduleDriver]
    orders: list[DemoScheduleOrder]
    catalog: list[DemoScheduleOrder]
    plan: DemoSchedulePlan
    completed_order_ids: list[str]


class DemoReplanRequest(StrictContractModel):
    day: int = Field(ge=2, le=5, strict=True)
    previous_snapshot_id: UUID
    owner_id: str = Field(min_length=1, max_length=128)
    added_order_ids: list[str] = Field(max_length=4)

    @model_validator(mode='after')
    def supported_orders(self):
        if len(set(self.added_order_ids)) != len(self.added_order_ids) or set(self.added_order_ids) - TEMPLATES.keys():
            raise ValueError('Chọn mã đơn phát sinh hợp lệ và không trùng nhau')
        return self


class DemoAddition(StrictContractModel):
    day: int = Field(ge=2, le=5)
    code: str


class DemoSnapshot(StrictContractModel):
    replay_version: str
    owner_id: str
    day: int
    additions: tuple[DemoAddition, ...]
    routes: tuple[ReplayRoute, ...]
    replan_candidate_count: int = 0
    applied: bool = True


@dataclass(frozen=True)
class Replay:
    request: FleetOptimizationRequest
    template_indexes: dict[str, int]
    branch: str
    version: str


def verify_manifest(routes: tuple[ReplayRoute, ...], orders: list[OrderPair]) -> None:
    expected = Counter((order.id, package.id) for order in orders for package in order.items)
    pickups = Counter((stop.order_id, package) for route in routes for stop in route.stops for package in stop.items_loaded)
    deliveries = Counter((stop.order_id, package) for route in routes for stop in route.stops for package in stop.items_unloaded)
    if expected != pickups or expected != deliveries:
        raise ValueError('Replay manifest does not match the solver request')


@lru_cache(maxsize=1)
def load_replay() -> Replay:
    filename = Path(os.environ.get('TMS_SCHEDULE_DEMO_REPLAY', str(DEFAULT_REPLAY)))
    try:
        with gzip.open(filename, 'rt', encoding='utf-8') as stream:
            data = json.load(stream)
        source = json.loads(SOURCE_ORDERS.read_text(encoding='utf-8-sig'))
        source_by_id = {order['id']: order for order in source['orders']}
        for order in data['request']['orders']:
            row = source_by_id.get(order['id'])
            if row is None or {**row, 'ordered_at_sec': order['ordered_at_sec']} != order:
                raise ValueError('The saved plan and the order file use different orders')
        # Keep the matrix's row order while taking the order facts and release
        # times directly from the source file, independent of any old plan.
        request = FleetOptimizationRequest.model_validate({
            'job_id': 'schedule-demo-267', **data['request'],
            'orders': [source_by_id[order['id']] for order in data['request']['orders']],
            'max_time_seconds': source['max_time_seconds'], 'search_time_seconds': source['search_time_seconds'],
        })
        if len(request.orders) != 267 or sum(len(order.items) for order in request.orders) != 1993:
            raise ValueError('Unexpected replay size')
        template_indexes = {code: next(index for index, order in enumerate(request.orders) if order.order_number == source)
                            for code, source in TEMPLATES.items()}
        pickup = request.orders[template_indexes[next(iter(TEMPLATES))]].pickup_location
        branches = {vehicle.crew_branch_id for vehicle in request.vehicles if vehicle.crew_branch_id and
                    (vehicle.depot.latitude, vehicle.depot.longitude) == (pickup.latitude, pickup.longitude)}
        if len(branches) != 1:
            raise ValueError('Missing crew branch for demo orders')
        return Replay(request, template_indexes, next(iter(branches)),
                      sha256(filename.read_bytes() + SOURCE_ORDERS.read_bytes()).hexdigest())
    except (OSError, KeyError, IndexError, StopIteration, TypeError, ValueError, ValidationError) as error:
        raise HTTPException(503, 'Không đọc được lịch gốc của bộ demo 267 đơn.') from error


def new_order(source: OrderPair, day: int, code: str) -> OrderPair:
    order_id = f'N{day}-{code}'
    start = shift_start(day)
    return source.model_copy(update={
        'id': order_id, 'order_number': order_id, 'source_order_id': order_id, 'source_order_number': order_id,
        'ordered_at_sec': start, 'pickup_window_start_sec': max(source.pickup_window_start_sec, start),
        'delivery_window_start_sec': max(source.delivery_window_start_sec, start),
        'items': [item.model_copy(update={'id': f'{order_id}-kien-{index + 1}', 'order_id': order_id,
                                         'order_item_id': f'{order_id}-dong-{index + 1}'}) for index, item in enumerate(source.items)],
    })


def added_orders(replay: Replay, additions: tuple[DemoAddition, ...]) -> list[OrderPair]:
    return [new_order(replay.request.orders[replay.template_indexes[item.code]], item.day, item.code) for item in additions]


def project_route(route: OptimizedRoute) -> ReplayRoute:
    return ReplayRoute.model_validate(route.model_dump(include={
        'route_id': True, 'vehicle_id': True, 'driver_id': True, 'start_time_sec': True, 'end_time_sec': True, 'total_driving_sec': True,
        'stops': {'__all__': {'location_name', 'stop_type', 'order_id', 'arrival_time_sec', 'departure_time_sec', 'items_loaded', 'items_unloaded'}},
    }))


def eligible_routes(replay: Replay, routes: tuple[ReplayRoute, ...], day: int) -> tuple[tuple[ReplayRoute, ...], tuple[ReplayRoute, ...]]:
    vehicles = {vehicle.id: vehicle for vehicle in replay.request.vehicles}
    candidate_ids = {index for index, route in enumerate(routes) if route.start_time_sec >= shift_start(day)
                     and route.end_time_sec <= shift_end(day) and vehicles[route.route_id].crew_branch_id == replay.branch}
    while candidate_ids:
        fixed_orders = {stop.order_id for index, route in enumerate(routes) if index not in candidate_ids for stop in route.stops}
        eligible = {index for index in candidate_ids if all(stop.order_id not in fixed_orders for stop in routes[index].stops)}
        if eligible == candidate_ids:
            break
        candidate_ids = eligible
    return (tuple(route for index, route in enumerate(routes) if index in candidate_ids),
            tuple(route for index, route in enumerate(routes) if index not in candidate_ids))


def replan(replay: Replay, previous: DemoSnapshot, day: int, additions: tuple[DemoAddition, ...]) -> DemoSnapshot:
    original = replay.request
    all_additions = previous.additions + additions
    updated_snapshot = {'day': day, 'additions': all_additions, 'replan_candidate_count': 0}
    if not additions:
        return previous.model_copy(update=updated_snapshot)
    start_of_shift, end_of_shift = shift_start(day), shift_end(day)
    replaced, fixed = eligible_routes(replay, previous.routes, day)
    affected = {stop.order_id for route in replaced for stop in route.stops}
    order_catalog = original.orders + added_orders(replay, all_additions)
    order_indexes = list(range(len(original.orders))) + [replay.template_indexes[item.code] for item in all_additions]
    new_ids = {f'N{item.day}-{item.code}' for item in additions}
    order_inputs = [(index, order) for index, order in zip(order_indexes, order_catalog) if order.id in affected | new_ids]
    orders = [order for _, order in order_inputs]

    vehicle_busy = defaultdict(list)
    driver_busy = defaultdict(list)
    for route in fixed:
        vehicle_busy[route.vehicle_id].append(route)
        driver_busy[route.driver_id].append(route)

    def available_end(available: int, busy: list[ReplayRoute], gap: int) -> int:
        end = min(end_of_shift, available)
        for route in busy:
            if route.end_time_sec + gap <= start_of_shift:
                continue
            end = min(end, route.start_time_sec - gap)
        return end

    vehicles = []
    vehicle_indexes = []
    for index, vehicle in enumerate(original.vehicles):
        if vehicle.crew_branch_id != replay.branch or vehicle.service_day_index != day - 1:
            continue
        end = available_end(vehicle.available_end_sec, vehicle_busy[vehicle.source_vehicle_id or vehicle.id], 0)
        start = max(start_of_shift, vehicle.available_start_sec)
        if end > start:
            vehicle_indexes.append(index)
            vehicles.append(vehicle.model_copy(update={'available_start_sec': start, 'available_end_sec': end}))

    rest = original.policy.driving_rest_policy
    gap = rest.min_inter_trip_rest_sec if rest and rest.enabled else 0
    driver_weeks = {(driver.source_driver_id or driver.id, driver.service_day_index): driver.calendar_week_index
                    for driver in original.drivers}
    drivers = []
    for driver in original.drivers:
        if driver.crew_branch_id != replay.branch or driver.service_day_index != day - 1:
            continue
        driver_id = driver.source_driver_id or driver.id
        busy = driver_busy[driver_id]
        end = available_end(driver.available_end_sec or end_of_shift, busy, gap)
        if end <= start_of_shift:
            continue
        reserved_drive = sum(route.total_driving_sec for route in busy if
                             driver_weeks.get((driver_id, route.start_time_sec // DAY)) == driver.calendar_week_index)
        drivers.append(driver.model_copy(update={'available_end_sec': end, 'allows_overnight': False,
                                                'initial_weekly_driving_sec': driver.initial_weekly_driving_sec + reserved_drive}))

    if not vehicles or not drivers:
        raise HTTPException(409, 'Ca demo đã chọn thiếu xe hoặc tài xế còn khả dụng.')
    nodes = vehicle_indexes + [node for index, _ in order_inputs for node in (len(original.vehicles) + 2 * index, len(original.vehicles) + 2 * index + 1)]
    request = FleetOptimizationRequest.model_validate({
        'job_id': f'schedule-demo-{uuid4()}', 'orders': orders, 'vehicles': vehicles, 'drivers': drivers,
        'policy': original.policy, 'demo_stacking': original.demo_stacking, 'calendar_work_minutes_by_day': original.calendar_work_minutes_by_day,
        'max_time_seconds': 12, 'search_time_seconds': 8, 'hybrid_seed_count': 1, **original.matrix_payload_for_nodes(nodes),
    })
    if not _SOLVER_SLOTS.acquire(blocking=False):
        raise HTTPException(429, 'Demo đang bận chạy tối ưu. Vui lòng thử lại.')
    try:
        batch = MultiStartFleetOptimizer(request).solve(max_candidates=1)
    finally:
        _SOLVER_SLOTS.release()
    if not batch.candidates:
        status = 504 if batch.no_plan_status == 'TIMEOUT' else 409
        raise HTTPException(status, 'Chưa tìm được lịch giao đủ cho các đơn phát sinh đã chọn.')
    plan = batch.candidates[0].result
    if plan.status != 'SUCCESS' or any(not route.spatial_validation.is_valid for route in plan.routes):
        raise HTTPException(409, 'Chưa có phương án giao đủ và kiểm tra xếp dỡ hợp lệ.')
    updated = tuple(project_route(route) for route in plan.routes)
    verify_manifest(updated, orders)
    verify_manifest(fixed + updated, order_catalog)
    return previous.model_copy(update={**updated_snapshot, 'routes': fixed + updated, 'replan_candidate_count': len(affected)})


def to_schedule(routes: tuple[ReplayRoute, ...], checkpoint: int) -> DemoSchedulePlan:
    shifts = []
    for route in routes:
        completed_stops = [stop for stop in route.stops if stop.departure_time_sec <= checkpoint]
        loaded = {package for stop in completed_stops for package in stop.items_loaded}
        loaded.difference_update(package for stop in completed_stops for package in stop.items_unloaded)
        stops = [
            DemoStop(
                stop_type=stop.stop_type,
                order_id=stop.order_id,
                location_name=stop.location_name,
                at_sec=stop.arrival_time_sec,
                finished_sec=stop.departure_time_sec,
                package_count=len(stop.items_loaded) if stop.stop_type == 'PICKUP' else len(stop.items_unloaded),
            )
            for stop in route.stops
            if stop.items_loaded or stop.items_unloaded
        ]
        deliveries = [DemoDelivery(order_id=stop.order_id, at_sec=stop.arrival_time_sec, finished_sec=stop.departure_time_sec,
                                   package_count=len(stop.items_unloaded)) for stop in route.stops if stop.items_unloaded]
        locked = route.start_time_sec < checkpoint < route.end_time_sec
        shifts.append(DemoShift(id=f'{route.route_id}-{route.start_time_sec}-{route.driver_id}', driver_id=route.driver_id,
                                start_sec=route.start_time_sec, end_sec=route.end_time_sec,
                                total_driving_sec=route.total_driving_sec, stops=stops, deliveries=deliveries,
                                locked=locked, onboard_count=len(loaded) if locked else 0))
    return DemoSchedulePlan(shifts=sorted(shifts, key=lambda shift: (shift.start_sec, shift.driver_id)))


def snapshot_path(snapshot_id: UUID) -> Path:
    directory = Path(os.environ.get('TMS_SCHEDULE_DEMO_SESSION_DIR', str(Path(tempfile.gettempdir()) / 'tms-schedule-demo-v4')))
    return directory / f'{snapshot_id}.json.gz'


def read_snapshot(snapshot_id: UUID, owner_id: str, replay: Replay) -> DemoSnapshot | None:
    try:
        with gzip.open(snapshot_path(snapshot_id), 'rb') as stream:
            snapshot = DemoSnapshot.model_validate_json(stream.read())
    except FileNotFoundError:
        return None
    except (OSError, ValidationError) as error:
        raise HTTPException(503, 'Không đọc được lịch demo đã lưu.') from error
    if snapshot.owner_id != owner_id or snapshot.replay_version != replay.version:
        return None
    return snapshot


def save_snapshot(snapshot_id: UUID, snapshot: DemoSnapshot) -> None:
    path = snapshot_path(snapshot_id)
    staged: Path | None = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as temp:
            staged = Path(temp.name)
            temp.write(gzip.compress(snapshot.model_dump_json().encode('utf-8'), mtime=0))
        # Publish a whole file once so concurrent retries can read the same winning result.
        os.link(staged, path)
    except FileExistsError:
        pass
    except OSError as error:
        raise HTTPException(503, 'Không lưu được tiến độ demo trên máy chạy bộ tối ưu.') from error
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def build_demo(replay: Replay, snapshot: DemoSnapshot, snapshot_id: UUID | None = None) -> DemoScheduleResult:
    request = replay.request
    plan = to_schedule(snapshot.routes, (snapshot.day - 1) * DAY)
    completion_by_order = defaultdict(int)
    for shift in plan.shifts:
        for visit in shift.deliveries:
            completion_by_order[visit.order_id] = max(completion_by_order[visit.order_id], visit.finished_sec)
    completed = sorted(order_id for order_id, finish in completion_by_order.items() if finish <= snapshot.day * DAY)
    drivers = {driver.source_driver_id or driver.id: driver.full_name for driver in request.drivers}
    additions = added_orders(replay, snapshot.additions)

    def describe_order(order: OrderPair, is_new: bool, template: str | None = None) -> DemoScheduleOrder:
        return DemoScheduleOrder(id=template or order.id, code=template or order.order_number, destination=order.delivery_location.name,
                                 window_start_sec=order.delivery_window_start_sec, window_end_sec=order.delivery_window_end_sec,
                                 package_count=len(order.items), is_new=is_new)

    return DemoScheduleResult(
        day=snapshot.day, snapshot_id=snapshot_id, dataset_name='deploy_267_orders.json', package_count=sum(len(order.items) for order in request.orders),
        replan_candidate_count=snapshot.replan_candidate_count,
        drivers=[DemoScheduleDriver(id=driver_id, name=name) for driver_id, name in sorted(drivers.items(), key=lambda row: row[1])],
        orders=[describe_order(order, False) for order in request.orders] + [describe_order(order, True) for order in additions],
        catalog=[describe_order(request.orders[index], True, code) for code, index in replay.template_indexes.items()],
        plan=plan, completed_order_ids=completed,
    )


@router.post('/replan', response_model=DemoScheduleResult)
def replan_driver_schedule_demo(request: DemoReplanRequest):
    replay = load_replay()
    previous = read_snapshot(request.previous_snapshot_id, request.owner_id, replay)
    if previous is None or not previous.applied or previous.day + 1 != request.day:
        raise HTTPException(409, 'Lịch ngày trước không còn hoặc không đúng thứ tự. Hãy mở lại lượt demo.')
    codes = sorted(request.added_order_ids)
    snapshot_id = uuid5(NAMESPACE_URL, json.dumps([replay.version, request.owner_id, request.day, str(request.previous_snapshot_id), codes]))
    saved = read_snapshot(snapshot_id, request.owner_id, replay)
    if saved is None:
        updated = replan(replay, previous, request.day, tuple(DemoAddition(day=request.day, code=code) for code in codes))
        save_snapshot(snapshot_id, updated.model_copy(update={'applied': not codes}))
        saved = read_snapshot(snapshot_id, request.owner_id, replay)
        if saved is None:
            raise HTTPException(503, 'Không đọc được lịch demo vừa lưu.')
    return build_demo(replay, saved, snapshot_id)


class DemoInput(StrictContractModel):
    dataset_name: str = SOURCE_ORDERS.name
    order_count: int
    package_count: int
    search_budget_sec: int


class DemoJobCommand(StrictContractModel):
    owner_id: str = Field(min_length=1, max_length=128)


class StartDemoJob(DemoJobCommand):
    request_id: UUID


class ApplyDemoJob(DemoJobCommand):
    candidate_number: int = Field(ge=1, le=3, strict=True)


@router.post('/snapshots/{snapshot_id}/apply', response_model=DemoScheduleResult)
def apply_driver_schedule_demo_day(snapshot_id: UUID, request: DemoJobCommand):
    replay = load_replay()
    proposal = read_snapshot(snapshot_id, request.owner_id, replay)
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


DemoJobStatus = Literal['RUNNING', 'SUCCEEDED', 'CANCEL_REQUESTED', 'CANCELLED', 'TIMEOUT', 'NO_COMPLETE_PLAN', 'FAILED']


class DemoJobView(StrictContractModel):
    id: UUID
    status: DemoJobStatus
    candidates: list[DemoCandidate]


@dataclass
class DemoJob:
    owner_id: str
    cancel: Event
    status: DemoJobStatus = 'RUNNING'
    candidates: tuple[tuple[DemoCandidate, DemoSnapshot], ...] = ()

    def view(self, job_id: UUID) -> DemoJobView:
        return DemoJobView(id=job_id, status=self.status, candidates=[row for row, _ in self.candidates])


_JOBS: dict[UUID, DemoJob] = {}


def _solve_initial_demo(replay: Replay, job_id: UUID, job: DemoJob) -> None:
    status: DemoJobStatus = 'FAILED'
    candidates: list[tuple[DemoCandidate, DemoSnapshot]] = []
    try:
        request = replay.request.model_copy(deep=True, update={'job_id': f'demo-{job_id}'})
        batch = MultiStartFleetOptimizer(request, cancel_event=job.cancel).solve(max_candidates=3)
        status = 'TIMEOUT' if batch.no_plan_status == 'TIMEOUT' else 'NO_COMPLETE_PLAN'
        for candidate in batch.candidates:
            plan = candidate.result
            if plan.status != 'SUCCESS' or plan.unassigned_orders or any(not route.spatial_validation.is_valid for route in plan.routes):
                continue
            routes = tuple(project_route(route) for route in plan.routes)
            verify_manifest(routes, request.orders)
            total = Counter(stop.order_id for route in routes for stop in route.stops for _ in stop.items_unloaded)
            within_day = Counter(stop.order_id for route in routes for stop in route.stops
                                 if stop.departure_time_sec <= DAY for _ in stop.items_unloaded)
            summary = DemoCandidate(number=len(candidates) + 1, trip_count=len(routes), driver_count=len({route.driver_id for route in routes}),
                                    orders_day_one=sum(within_day[code] == quantity for code, quantity in total.items()),
                                    cost_vnd=round(plan.total_cost_vnd))
            snapshot = DemoSnapshot(replay_version=replay.version, owner_id=job.owner_id, day=1, additions=(), routes=routes)
            candidates.append((summary, snapshot))
        if candidates:
            status = 'SUCCEEDED'
    except Exception:
        _LOG.exception('Initial demo optimization failed for %s', job_id)
        status = 'FAILED'
    finally:
        with _JOB_LOCK:
            job.status = 'CANCELLED' if job.cancel.is_set() else status
            job.candidates = tuple(candidates) if job.status == 'SUCCEEDED' else ()


@router.get('', response_model=DemoInput)
def get_driver_schedule_demo():
    request = load_replay().request
    return DemoInput(order_count=len(request.orders), package_count=sum(len(order.items) for order in request.orders),
                     search_budget_sec=request.search_time_seconds or request.max_time_seconds)


@router.post('/jobs', response_model=DemoJobView, status_code=202)
def start_driver_schedule_demo(request: StartDemoJob):
    replay = load_replay()
    job_id = uuid5(NAMESPACE_URL, f'schedule-demo:{request.owner_id}:{request.request_id}')
    with _JOB_LOCK:
        previous = _JOBS.get(job_id)
        if previous is not None:
            return previous.view(job_id)
        if any(job.status in ('RUNNING', 'CANCEL_REQUESTED') for job in _JOBS.values()):
            raise HTTPException(429, 'Đang có lượt tối ưu 267 đơn. Hãy đợi lượt đó kết thúc.')
        while len(_JOBS) >= 12:
            del _JOBS[next(iter(_JOBS))]
        job = DemoJob(owner_id=request.owner_id, cancel=Event())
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


@router.post('/jobs/{job_id}/cancel', response_model=DemoJobView)
def cancel_driver_schedule_demo_job(job_id: UUID, request: DemoJobCommand):
    with _JOB_LOCK:
        job = find_demo_job(job_id, request.owner_id)
        if job.status == 'RUNNING':
            job.cancel.set()
            job.status = 'CANCEL_REQUESTED'
        return job.view(job_id)


@router.post('/jobs/{job_id}/apply', response_model=DemoScheduleResult)
def apply_driver_schedule_demo_job(job_id: UUID, request: ApplyDemoJob):
    replay = load_replay()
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
