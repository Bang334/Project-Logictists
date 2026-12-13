"""Demo and benchmark scenario endpoints for TMS Optimization Engine.

Provides listing of pre-configured benchmark datasets and one-click execution
with Production Hybrid ALNS + Multi-start candidate ranking.
"""

from __future__ import annotations

import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from threading import Event, Lock, Thread
from time import monotonic, perf_counter
from typing import Any, Callable, Dict, List, Literal, Optional
from uuid import UUID, uuid4

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, TypeAdapter

from .baseline_calculator import BaselineCostCalculator
from .models import (
    CostPolicy,
    DemoStackingPolicy,
    FleetOptimizationBatchResponse,
    FleetOptimizationRequest,
    FleetOptimizationResponse,
)
from .multi_start import MultiStartFleetOptimizer
from .routing_solver import FleetRoutingSolver
from .schedule_demo_transfers import refine_batch_candidates_with_transfers
from .search_policy import derive_search_seconds_from_ceiling
from .transfer_trial import Handoff, TrialWarehouse, search_transfers

router = APIRouter(prefix="/demo", tags=["Demo Benchmarks"])
_LOG = logging.getLogger(__name__)

CASES_DIR = Path(__file__).resolve().parent.parent / "benchmarks" / "demo"
INTERPROVINCIAL_CASES_DIR = CASES_DIR / "interprovincial"


class DemoTransferSchedule(BaseModel):
    plan: FleetOptimizationResponse
    handoffs: tuple[Handoff, ...]


class DemoTransferComparison(BaseModel):
    direct_cost_vnd: int
    selected_cost_vnd: int
    handoff_count: int
    transferred_package_count: int
    schedule: DemoTransferSchedule | None = None


class DemoBatchResponse(FleetOptimizationBatchResponse):
    transfer_comparison: DemoTransferComparison | None = None


class DemoCaseSummary(BaseModel):
    id: str
    filename: str
    name: str
    category: Literal["NOVEL", "SCENARIO", "REAL_DATA"]
    category_name: str
    description: str
    orders_count: int
    vehicles_count: int
    drivers_count: int
    total_weight_kg: float
    total_volume_cbm: float
    suggested_time_limit_sec: float
    supports_stacking: bool = False


class DemoRunRequest(BaseModel):
    case_id: Optional[str] = Field(default=None, description="Mã kịch bản mẫu có sẵn")
    time_budget_seconds: Optional[float] = Field(
        default=None, ge=1.0, le=3600.0, description="Ngân sách thời gian tìm kiếm (giây)"
    )
    custom_request: Optional[FleetOptimizationRequest] = Field(
        default=None, description="Tùy chọn tải lên tệp JSON FleetOptimizationRequest riêng"
    )
    hybrid_seed_count: Optional[int] = Field(default=None, ge=0, le=20)
    early_stop_patience: Optional[int] = Field(default=None, ge=0, le=1000)
    max_time_seconds: Optional[int] = Field(default=None, ge=1, le=3600)
    demo_stacking_enabled: Optional[bool] = None
    demo_stacking_owner_mode: Optional[Literal["SAME_CUSTOMER", "ANY_CUSTOMER"]] = None
    demo_stacking_max_tiers: Optional[int] = Field(default=None, ge=2, le=20)
    demo_stacking_lift_clearance_cm: Optional[float] = Field(default=None, gt=0)
    demo_stacking_max_top_load_percent: Optional[int] = Field(default=None, ge=1, le=100)
    policy_overrides: Optional[Dict[str, Any]] = None


def _load_catalog(cases_dir: Path = CASES_DIR) -> dict:
    catalog_path = cases_dir / "catalog.json"
    if not catalog_path.is_file():
        return {}
    return json.loads(catalog_path.read_text(encoding="utf-8"))


def _resolve_case_path(case_id: str) -> Optional[Path]:
    if not case_id or not case_id.replace("_", "").isalnum():
        return None
    for cases_dir in (CASES_DIR, INTERPROVINCIAL_CASES_DIR):
        catalog = _load_catalog(cases_dir)
        if case_id in catalog:
            path = cases_dir / catalog[case_id].get("file", f"{case_id}.json")
            if path.is_file():
                return path
    return None


def _load_case_dict(case_id: str) -> dict:
    path = _resolve_case_path(case_id)
    if path is None:
        raise HTTPException(status_code=404, detail="Không tìm thấy kịch bản demo")
    return json.loads(path.read_text(encoding="utf-8"))


def _summarize_catalog_cases(cases_dir: Path) -> List[DemoCaseSummary]:
    summaries: List[DemoCaseSummary] = []
    catalog = _load_catalog(cases_dir)
    for case_id, profile in catalog.items():
        path = cases_dir / profile.get("file", f"{case_id}.json")
        if not path.is_file():
            continue
        raw = json.loads(path.read_text(encoding="utf-8"))
        data = raw.get("request", raw)
        items = [item for order in data["orders"] for item in order["items"]]
        summaries.append(DemoCaseSummary(
            id=case_id,
            filename=f"{case_id}.json",
            name=profile["name"],
            description=profile["description"],
            category=profile.get("category", "SCENARIO"),
            category_name=profile.get("category_name", "Xếp chồng 3D & Đường bộ thực tế"),
            orders_count=len(data["orders"]),
            vehicles_count=len(data["vehicles"]),
            drivers_count=len(data["drivers"]),
            total_weight_kg=sum(item["weight_kg"] for item in items),
            total_volume_cbm=round(
                sum(
                    item["length_cm"] * item["width_cm"] * item["height_cm"]
                    for item in items
                ) / 1_000_000,
                3,
            ),
            suggested_time_limit_sec=data["max_time_seconds"],
            supports_stacking=data.get("demo_stacking", True) is not None,
        ))
    return summaries


@router.get("/cases", response_model=List[DemoCaseSummary])
def list_demo_cases() -> List[DemoCaseSummary]:
    return _summarize_catalog_cases(CASES_DIR)


@router.get("/interprovincial/cases", response_model=List[DemoCaseSummary])
def list_interprovincial_demo_cases() -> List[DemoCaseSummary]:
    """Liệt kê các kịch bản mẫu vận chuyển liên tỉnh giữa các kho hàng."""
    return _summarize_catalog_cases(INTERPROVINCIAL_CASES_DIR)


@router.get("/cases/{case_id}")
def get_demo_case_payload(case_id: str) -> dict:
    """Trả về toàn bộ dữ liệu cấu hình input của kịch bản demo."""
    data = _load_case_dict(case_id)
    return data.get("request", data)


DemoRunJobStatus = Literal[
    "RUNNING", "SUCCEEDED", "CANCEL_REQUESTED", "CANCELLED", "FAILED"
]


class DemoRunProgress(BaseModel):
    elapsed_sec: int = Field(default=0, ge=0)
    search_budget_sec: int = Field(default=60, ge=1)
    max_time_sec: int = Field(default=200, ge=1)
    step_index: int = Field(default=0, ge=0, le=3)
    progress_percent: int = Field(default=0, ge=0, le=100)
    stage_title: str = "Bước 1/4 · Nạp kịch bản & cấu hình tối ưu"
    stage_detail: str = ""
    order_count: Optional[int] = None
    vehicle_count: Optional[int] = None
    package_count: Optional[int] = None
    duration_sec: Optional[float] = None


class DemoRunJobView(BaseModel):
    id: UUID
    status: DemoRunJobStatus
    progress: DemoRunProgress
    result: Optional[DemoBatchResponse] = None
    error: Optional[str] = None


@dataclass
class _DemoRunJob:
    cancel: Event
    status: DemoRunJobStatus = "RUNNING"
    started_at: float = field(default_factory=monotonic)
    finished_at: Optional[float] = None
    search_budget_sec: int = 60
    max_time_sec: int = 200
    step_index: int = 0
    stage_title: str = "Bước 1/4 · Nạp kịch bản & cấu hình tối ưu"
    stage_detail: str = "Đang nạp dữ liệu kịch bản và áp dụng cấu hình xếp chồng 3D…"
    order_count: Optional[int] = None
    vehicle_count: Optional[int] = None
    package_count: Optional[int] = None
    result: Optional[DemoBatchResponse] = None
    error: Optional[str] = None

    def build_progress(self) -> DemoRunProgress:
        now = self.finished_at if self.finished_at is not None else monotonic()
        raw_elapsed = max(0.0, now - self.started_at)
        elapsed_sec = int(raw_elapsed)
        safe_max = max(1, int(self.max_time_sec))
        safe_search = max(
            1,
            min(
                safe_max,
                int(self.search_budget_sec or derive_search_seconds_from_ceiling(safe_max)),
            ),
        )
        title = self.stage_title
        detail = self.stage_detail
        step = self.step_index

        if self.status == "SUCCEEDED":
            pct = 92
            step = 3
        elif self.status in ("CANCELLED", "FAILED"):
            pct = min(99, max(5, 14 + int(68 * min(1.0, raw_elapsed / safe_max))))
        elif step == 0:
            pct = min(12, 4 + elapsed_sec * 3)
        elif step == 1:
            if raw_elapsed <= safe_search:
                pct = 14 + int(60 * min(1.0, raw_elapsed / safe_search))
            else:
                tail_budget = max(1.0, safe_max - safe_search)
                pct = 74 + int(8 * min(1.0, (raw_elapsed - safe_search) / tail_budget))
                detail = (
                    "Đang hoàn tất hậu tối ưu, tinh chỉnh tuyến & xác minh hình học 3D từng điểm dừng…"
                )
        elif step == 2:
            pct = 86
        else:
            pct = 92

        if self.status == "CANCEL_REQUESTED":
            title = "Đang dừng lượt tối ưu demo theo yêu cầu…"
            detail = "Đang thu hồi luồng giải trên máy chủ tối ưu."

        return DemoRunProgress(
            elapsed_sec=elapsed_sec,
            search_budget_sec=safe_search,
            max_time_sec=safe_max,
            step_index=step,
            progress_percent=max(0, min(100, pct)),
            stage_title=title,
            stage_detail=detail,
            order_count=self.order_count,
            vehicle_count=self.vehicle_count,
            package_count=self.package_count,
            duration_sec=round(raw_elapsed, 1) if self.finished_at is not None else None,
        )

    def view(self, job_id: UUID) -> DemoRunJobView:
        return DemoRunJobView(
            id=job_id,
            status=self.status,
            progress=self.build_progress(),
            result=self.result if self.status == "SUCCEEDED" else None,
            error=self.error,
        )


_DEMO_RUN_JOB_LOCK = Lock()
_DEMO_RUN_JOBS: Dict[UUID, _DemoRunJob] = {}
_DEMO_RUN_JOB_TTL_SEC = 1800.0
_DEMO_RUN_JOB_MAX_STORED = 32
_SECONDS_PER_DAY = 86_400


def _prune_demo_run_jobs_locked(now: float) -> None:
    expired = [
        jid
        for jid, job in _DEMO_RUN_JOBS.items()
        if job.finished_at is not None and (now - job.finished_at) > _DEMO_RUN_JOB_TTL_SEC
    ]
    for jid in expired:
        _DEMO_RUN_JOBS.pop(jid, None)
    if len(_DEMO_RUN_JOBS) <= _DEMO_RUN_JOB_MAX_STORED:
        return
    finished = sorted(
        (
            (job.finished_at, jid)
            for jid, job in _DEMO_RUN_JOBS.items()
            if job.finished_at is not None
        ),
        key=lambda item: item[0],
    )
    for _, jid in finished[: max(0, len(_DEMO_RUN_JOBS) - _DEMO_RUN_JOB_MAX_STORED)]:
        _DEMO_RUN_JOBS.pop(jid, None)


def _prepare_demo_solver_request(
    payload: DemoRunRequest,
) -> tuple[FleetOptimizationRequest, FleetOptimizationRequest, Any, int, int, int]:
    warehouse_profiles = None
    if payload.case_id == "transfer_workshop_60":
        data = _load_case_dict(payload.case_id)
        request = FleetOptimizationRequest.model_validate(data["request"])
        warehouse_profiles = data["warehouses"]
    elif payload.custom_request is not None:
        request = payload.custom_request
    elif payload.case_id:
        raw_dict = _load_case_dict(payload.case_id)
        raw_dict.pop("scenario_profile", None)
        request = FleetOptimizationRequest(**raw_dict)
    else:
        raise HTTPException(
            status_code=400, detail="Vui lòng cung cấp case_id hoặc custom_request"
        )

    if payload.max_time_seconds is not None:
        request.max_time_seconds = payload.max_time_seconds
        if payload.time_budget_seconds is not None:
            request.search_time_seconds = min(
                payload.max_time_seconds, int(round(payload.time_budget_seconds))
            )
        else:
            request.search_time_seconds = None
    elif payload.time_budget_seconds is not None:
        budget_sec = int(round(payload.time_budget_seconds))
        request.max_time_seconds = budget_sec
        request.search_time_seconds = budget_sec

    # Áp dụng cấu hình xếp chồng và policy giống bản gốc
    if payload.demo_stacking_enabled is False:
        stacking_policy = None
    elif request.demo_stacking is not None or payload.demo_stacking_enabled is True:
        base_stacking = request.demo_stacking or DemoStackingPolicy(
            max_tiers=3,
            lift_clearance_cm=5.0,
            owner_mode="ANY_CUSTOMER",
            max_top_load_percent=30,
        )
        stacking_updates: Dict[str, Any] = {}
        if payload.demo_stacking_owner_mode:
            stacking_updates["owner_mode"] = payload.demo_stacking_owner_mode
        if payload.demo_stacking_max_tiers is not None:
            stacking_updates["max_tiers"] = payload.demo_stacking_max_tiers
        if payload.demo_stacking_lift_clearance_cm is not None:
            stacking_updates["lift_clearance_cm"] = payload.demo_stacking_lift_clearance_cm
        if payload.demo_stacking_max_top_load_percent is not None:
            stacking_updates["max_top_load_percent"] = payload.demo_stacking_max_top_load_percent
        stacking_policy = (
            base_stacking.model_copy(update=stacking_updates)
            if stacking_updates
            else base_stacking
        )
    else:
        stacking_policy = None

    resolved_policy = request.policy
    if payload.policy_overrides:
        resolved_policy = CostPolicy(**{
            **request.policy.model_dump(),
            **payload.policy_overrides,
        })

    solver_request = request.model_copy(update={
        "demo_stacking": stacking_policy,
        "policy": resolved_policy,
        "hybrid_seed_count": request.hybrid_seed_count if payload.hybrid_seed_count is None else payload.hybrid_seed_count,
        "early_stop_patience": request.early_stop_patience if payload.early_stop_patience is None else payload.early_stop_patience,
    })
    max_time_sec = max(1, int(solver_request.max_time_seconds))
    search_budget_sec = max(
        1,
        min(
            max_time_sec,
            int(
                solver_request.search_time_seconds
                or derive_search_seconds_from_ceiling(max_time_sec)
            ),
        ),
    )
    direct_horizon_days = (
        _load_catalog().get(payload.case_id, {}).get("direct_horizon_days", 0)
        if payload.case_id and payload.custom_request is None
        and all(slot.service_day_index == 0 for slot in (*request.vehicles, *request.drivers))
        else 0
    )
    return request, solver_request, warehouse_profiles, search_budget_sec, max_time_sec, direct_horizon_days


def _repeat_demo_shifts(request: FleetOptimizationRequest, horizon_days: int) -> FleetOptimizationRequest:
    """Repeat the fixture's day-zero shifts for the dedicated-trip comparison."""
    vehicle_count = len(request.vehicles)
    vehicles = list(request.vehicles)
    drivers = list(request.drivers)
    for day in range(1, horizon_days):
        offset = day * _SECONDS_PER_DAY
        for vehicle in request.vehicles:
            vehicles.append(vehicle.model_copy(update={
                "id": f"{vehicle.id}::day:{day}",
                "source_vehicle_id": vehicle.source_vehicle_id or vehicle.id,
                "service_day_index": day,
                "available_start_sec": vehicle.available_start_sec + offset,
                "available_end_sec": vehicle.available_end_sec + offset,
            }))
        for driver in request.drivers:
            drivers.append(driver.model_copy(update={
                "id": f"{driver.id}::day:{day}",
                "source_driver_id": driver.source_driver_id or driver.id,
                "service_day_index": day,
                "available_end_sec": driver.available_end_sec + offset if driver.available_end_sec is not None else None,
                "calendar_week_index": (driver.calendar_week_index or 0) + day // 7,
                "initial_weekly_driving_sec": driver.initial_weekly_driving_sec if day < 7 else 0,
            }))

    # When omitted, the model's window end represents the planning horizon.
    # Explicit deadlines and the original ordered_at_sec retain their meaning.
    orders = [
        order.model_copy(update={
            field: horizon_days * _SECONDS_PER_DAY
            for field in ("pickup_window_end_sec", "delivery_window_end_sec")
            if field not in order.model_fields_set
        })
        for order in request.orders
    ]
    nodes = list(range(vehicle_count)) * horizon_days + list(range(vehicle_count, len(request.distance_matrix_meters)))
    calendar = {
        day: request.calendar_work_minutes_by_day[0]
        for day in range(horizon_days)
        if 0 in request.calendar_work_minutes_by_day
    }
    return FleetOptimizationRequest.model_validate({
        **request.model_dump(exclude={"vehicles", "drivers", "orders", "distance_matrix_meters",
                                      "duration_matrix_seconds", "toll_matrix_vnd", "matrix_node_indexes"}),
        **request.matrix_payload_for_nodes(nodes),
        "vehicles": vehicles,
        "drivers": drivers,
        "orders": orders,
        "calendar_work_minutes_by_day": calendar,
    })


def _execute_demo_solver(
    request: FleetOptimizationRequest,
    solver_request: FleetOptimizationRequest,
    warehouse_profiles: Any,
    *,
    started: float,
    direct_horizon_days: int = 0,
    cancel_event: Optional[Event] = None,
    on_stage: Optional[Callable[[int, str, str], None]] = None,
) -> DemoBatchResponse:
    order_count = len(solver_request.orders)
    package_count = sum(len(o.items) for o in solver_request.orders)
    vehicle_count = len(solver_request.vehicles)

    if on_stage:
        on_stage(
            1,
            "Bước 2/4 · Tối ưu lộ trình Hybrid ALNS & xếp chồng 3D",
            f"Đang giải {order_count} đơn ({package_count} kiện) trên {vehicle_count} xe với đa luồng seed & kiểm tra xếp dỡ 3D…",
        )
    optimizer = MultiStartFleetOptimizer(solver_request, cancel_event=cancel_event)
    batch = optimizer.solve(max_candidates=3)

    if cancel_event is not None and cancel_event.is_set():
        return DemoBatchResponse(**dict(batch), transfer_comparison=None)

    deadline = started + solver_request.max_time_seconds
    needs_longer_direct = any(
        c.result.benchmarks is not None and not c.result.benchmarks.direct_dedicated.is_feasible
        for c in batch.candidates
    )
    if direct_horizon_days > 1 and needs_longer_direct and perf_counter() < deadline:
        if on_stage:
            on_stage(
                2, "Bước 3/4 · Tính phương án chạy từng đơn",
                f"Đang kiểm tra lịch đơn lẻ trên các ca mẫu trong tối đa {direct_horizon_days} ngày.",
            )
        direct_request = _repeat_demo_shifts(solver_request, direct_horizon_days)
        calculator = BaselineCostCalculator(
            direct_request, FleetRoutingSolver(direct_request, should_split_orders=False).nodes,
            deadline=deadline, cancel_event=cancel_event,
        )
        direct = calculator.compute_direct_dedicated()
        direct.description += f" Đối chuẩn demo lặp ca mẫu trong tối đa {direct_horizon_days} ngày."
        for candidate in batch.candidates:
            plan = candidate.result
            if plan.benchmarks is not None and not plan.benchmarks.direct_dedicated.is_feasible:
                plan.benchmarks = calculator.build_comparison(
                    plan.routes, plan.total_cost_vnd, plan.total_distance_km, plan.total_duration_minutes,
                    ortools_is_feasible=plan.status == "SUCCESS", direct_metric=direct,
                )
        if cancel_event is not None and cancel_event.is_set():
            return DemoBatchResponse(**dict(batch), transfer_comparison=None)

    if on_stage:
        on_stage(
            2,
            "Bước 3/4 · Tối ưu trung chuyển kho Hub & đối chiếu phương án",
            f"Đã thu được {len(batch.candidates)} phương án từ bộ giải; đang kiểm tra phương án trung chuyển kho Hub…",
        )
    if warehouse_profiles is None:
        batch = refine_batch_candidates_with_transfers(
            solver_request,
            batch,
            started_at=started,
        )
    comparison = None
    if warehouse_profiles is not None and batch.candidates:
        control = batch.candidates[0].result
        if control.status == "SUCCESS":
            warehouses = TypeAdapter(list[TrialWarehouse]).validate_python(warehouse_profiles)
            deadline = min(started + solver_request.max_time_seconds, perf_counter() + 12)
            trial, _ = search_transfers(solver_request, control, warehouses, deadline, max_trials=64)
            comparison = DemoTransferComparison(
                direct_cost_vnd=control.total_cost_vnd,
                selected_cost_vnd=trial.plan.total_cost_vnd if trial else control.total_cost_vnd,
                handoff_count=len(trial.handoffs) if trial else 0,
                transferred_package_count=sum(len(handoff.package_ids) for handoff in trial.handoffs) if trial else 0,
                schedule=DemoTransferSchedule(plan=trial.plan, handoffs=trial.handoffs) if trial else None,
            )

    if on_stage:
        on_stage(
            3,
            "Bước 4/4 · Hoàn tất kết quả & chuẩn bị dựng tuyến đường bộ",
            "Đang đính kèm tọa độ điểm xuất phát, điểm kết thúc và dữ liệu hình học từng tuyến…",
        )

    # Đính kèm thông tin depot, end_location và baseline route_geometry cho từng route
    vehicle_map = {v.id: v for v in request.vehicles}
    for candidate in batch.candidates:
        if not candidate.result or not candidate.result.routes:
            continue
        for route in candidate.result.routes:
            v = vehicle_map.get(route.vehicle_id) or vehicle_map.get(route.route_id)
            if v and v.depot and route.depot is None:
                route.depot = v.depot

            # Nếu chưa có route_geometry, tạo GeoJSON LineString nối depot -> stops -> end_location
            if not route.route_geometry and warehouse_profiles is None:
                coords = []
                if route.depot:
                    coords.append([route.depot.longitude, route.depot.latitude])
                for stop in (route.stops or []):
                    coords.append([stop.longitude, stop.latitude])
                end_loc = route.end_location or (
                    v.end_depot if v and v.end_depot is not None else (route.depot if (not v or v.return_to_depot) else None)
                )
                if end_loc and len(coords) > 0:
                    last_coord = coords[-1]
                    if last_coord != [end_loc.longitude, end_loc.latitude]:
                        coords.append([end_loc.longitude, end_loc.latitude])

                if len(coords) >= 2:
                    route.route_geometry = {
                        "type": "LineString",
                        "coordinates": coords,
                    }

    return DemoBatchResponse(
        **dict(batch),
        transfer_comparison=comparison,
    )


@router.post("/run", response_model=DemoBatchResponse)
def run_demo_case(payload: DemoRunRequest) -> DemoBatchResponse:
    """Chạy trực tiếp bài toán tối ưu với Production Hybrid ALNS trên kịch bản đã chọn."""
    started = perf_counter()
    request, solver_request, warehouse_profiles, _, _, direct_horizon_days = _prepare_demo_solver_request(payload)
    return _execute_demo_solver(
        request,
        solver_request,
        warehouse_profiles,
        started=started,
        direct_horizon_days=direct_horizon_days,
    )


def _run_demo_job_worker(
    job_id: UUID,
    job: _DemoRunJob,
    request: FleetOptimizationRequest,
    solver_request: FleetOptimizationRequest,
    warehouse_profiles: Any,
    direct_horizon_days: int,
) -> None:
    started = perf_counter()

    def _on_stage(step_index: int, title: str, detail: str) -> None:
        with _DEMO_RUN_JOB_LOCK:
            job.step_index = step_index
            job.stage_title = title
            job.stage_detail = detail

    try:
        batch = _execute_demo_solver(
            request,
            solver_request,
            warehouse_profiles,
            started=started,
            direct_horizon_days=direct_horizon_days,
            cancel_event=job.cancel,
            on_stage=_on_stage,
        )
        with _DEMO_RUN_JOB_LOCK:
            job.finished_at = monotonic()
            if job.cancel.is_set():
                job.status = "CANCELLED"
                job.stage_title = "Đã dừng lượt tối ưu demo"
                job.stage_detail = "Lượt chạy đã được hủy theo yêu cầu."
            else:
                job.status = "SUCCEEDED"
                job.step_index = 3
                job.stage_title = "Bước 4/4 · Đang dựng hình tuyến đường bộ & tổng hợp phương án"
                job.stage_detail = f"Bộ giải đã tìm được {len(batch.candidates)} phương án; đang lấy hình tuyến bản đồ…"
                job.result = batch
    except Exception as exc:
        _LOG.exception("Demo optimization job %s failed", job_id)
        with _DEMO_RUN_JOB_LOCK:
            job.finished_at = monotonic()
            job.status = "CANCELLED" if job.cancel.is_set() else "FAILED"
            job.error = str(exc) or "Không thể thực thi tối ưu demo"


@router.post("/run/jobs", response_model=DemoRunJobView, status_code=202)
def start_demo_case_job(payload: DemoRunRequest) -> DemoRunJobView:
    """Khởi tạo lượt chạy tối ưu demo bất đồng bộ kèm tiến độ trực tiếp."""
    request, solver_request, warehouse_profiles, search_budget_sec, max_time_sec, direct_horizon_days = (
        _prepare_demo_solver_request(payload)
    )
    order_count = len(solver_request.orders)
    vehicle_count = len(solver_request.vehicles)
    package_count = sum(len(o.items) for o in solver_request.orders)

    job_id = uuid4()
    job = _DemoRunJob(
        cancel=Event(),
        search_budget_sec=search_budget_sec,
        max_time_sec=max_time_sec,
        step_index=0,
        stage_title="Bước 1/4 · Nạp kịch bản & cấu hình tối ưu",
        stage_detail=f"Đã nạp {order_count} đơn ({package_count} kiện) · {vehicle_count} xe; đang khởi chạy bộ giải…",
        order_count=order_count,
        vehicle_count=vehicle_count,
        package_count=package_count,
    )
    with _DEMO_RUN_JOB_LOCK:
        _prune_demo_run_jobs_locked(monotonic())
        _DEMO_RUN_JOBS[job_id] = job
        initial_view = job.view(job_id)

    worker = Thread(
        target=_run_demo_job_worker,
        args=(job_id, job, request, solver_request, warehouse_profiles, direct_horizon_days),
        daemon=True,
        name=f"demo-run-{job_id.hex[:8]}",
    )
    worker.start()
    return initial_view


@router.get("/run/jobs/{job_id}", response_model=DemoRunJobView)
def get_demo_case_job(job_id: UUID) -> DemoRunJobView:
    """Lấy trạng thái và tiến độ thực tế của lượt tối ưu demo."""
    with _DEMO_RUN_JOB_LOCK:
        _prune_demo_run_jobs_locked(monotonic())
        job = _DEMO_RUN_JOBS.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy lượt tối ưu demo")
        return job.view(job_id)


@router.post("/run/jobs/{job_id}/cancel", response_model=DemoRunJobView)
def cancel_demo_case_job(job_id: UUID) -> DemoRunJobView:
    """Yêu cầu dừng lượt tối ưu demo đang chạy."""
    with _DEMO_RUN_JOB_LOCK:
        job = _DEMO_RUN_JOBS.get(job_id)
        if job is None:
            raise HTTPException(status_code=404, detail="Không tìm thấy lượt tối ưu demo")
        job.cancel.set()
        if job.status == "RUNNING":
            job.status = "CANCEL_REQUESTED"
        return job.view(job_id)
