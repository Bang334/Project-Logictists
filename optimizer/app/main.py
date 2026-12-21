from __future__ import annotations

import asyncio
import json
import math
import sys
import threading
import time

if sys.version_info < (3, 11):
    raise RuntimeError("Optimizer requires Python 3.11+. On Windows run start_optimizer.ps1 from the project root.")

import anyio
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import Field
from typing import Dict, List, Optional

from .interprovincial import (
    max_calendar_driving_seconds,
    DriverRestState,
    apply_driver_rest_credit,
    earliest_work_service,
    align_service_after_night_rest,
    is_item_hazmat,
    is_location_accessible_for_vehicle,
    is_temperature_compatible,
    items_have_compatibility_conflict,
    simulate_driving_leg,
    vehicle_allows_hazmat,
)

from .convergence import StopReason, resolve_convergence_policy
from .models import (
    ConvergenceProgress,
    DemoStackingPolicy,
    DrivingRestPolicy,
    FleetOptimizationRequest,
    FleetOptimizationBatchResponse,
    FleetOptimizationResponse,
    InProgressEvaluationRequest,
    InProgressEvaluationResponse,
    LocationPoint,
    OptimizationRequest,
    OptimizationResponse,
    VehicleFloor,
    StopAction,
    SpatialValidationResult,
    StrictContractModel,
    default_stacking_policy,
)
from .spatial_validator import SpatialValidator
from .routing_solver import OrToolsRoutingSolver
from .demo_workload import annotate_batch_candidates
from .multi_start import MultiStartFleetOptimizer
from .planning_objective import plan_cost_with_lateness
from .schedule_demo_transfers import refine_batch_candidates_with_transfers, reserve_transfer_time
from .demo import router as demo_router
from .schedule_demo import active_schedule_job_count, refine_driver_overtime, router as schedule_demo_router
from .stacking import validate_stop_actions
from .route_timeline import build_unload_paths
from .inprogress_evaluator import evaluate_inprogress_trip
from .active_trip_suffix import ActiveSuffixRequest, ActiveSuffixResult, optimize_active_suffix

app = FastAPI(
    title="TMS Optimization & Spatial Packing Engine",
    description="Google OR-Tools / Hybrid ALNS VRP Solver phối hợp cùng Dynamic 3D Stacking Spatial Packing Engine (mặc định 3D, hỗ trợ opt-out 2D)",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(demo_router)
app.include_router(schedule_demo_router)


class ValidatePlanRequest(StrictContractModel):
    vehicle: VehicleFloor
    stops: List[StopAction]
    locations_by_stop_id: Dict[str, LocationPoint] = Field(default_factory=dict)
    demo_stacking: DemoStackingPolicy | None = Field(
        default_factory=default_stacking_policy
    )


class ManualScheduleStop(StrictContractModel):
    earliest_sec: int = Field(ge=0)
    service_sec: int = Field(ge=0)


class ManualScheduleRequest(StrictContractModel):
    travel_sec: List[float] = Field(min_length=2)
    stops: List[ManualScheduleStop]
    latest_end_sec: float = Field(gt=0)
    start_time_of_day_sec: Optional[int] = Field(default=None, ge=0, lt=86400)
    initial_daily_driving_sec: int = Field(default=0, ge=0)
    initial_weekly_driving_sec: int = Field(default=0, ge=0)
    driving_history_intervals_sec: Optional[list[tuple[int, int]]] = None
    driving_rest_policy: DrivingRestPolicy


@app.post("/schedule-manual")
def schedule_manual(request: ManualScheduleRequest):
    if len(request.travel_sec) != len(request.stops) + 2 or any(
        not math.isfinite(seconds) or seconds < 0 for seconds in request.travel_sec
    ):
        raise HTTPException(422, "Thiếu thời gian di chuyển hợp lệ")
    state = DriverRestState(
        daily_driving_sec=request.initial_daily_driving_sec,
        total_driving_sec=request.initial_weekly_driving_sec,
    )
    offset = float(request.start_time_of_day_sec or 0)
    departure = offset
    stops = []
    policy = request.driving_rest_policy
    weekly_limit = policy.max_weekly_driving_sec
    drives = list(request.driving_history_intervals_sec or ())
    if request.driving_history_intervals_sec is not None:
        policy = policy.model_copy(update={"max_weekly_driving_sec": None})
    if request.start_time_of_day_sec is None and policy.night_rest_window_start_sec is not None:
        policy = policy.model_copy(
            update={"night_rest_window_start_sec": None, "night_rest_window_end_sec": None}
        )
    for index, travel in enumerate(request.travel_sec):
        arrival, _, rests, state, error = simulate_driving_leg(
            departure, travel, state, policy, index,
        )
        if error:
            raise HTTPException(422, "Lịch chuyến vượt giới hạn giờ lái của tài xế")
        cursor = departure
        for rest in rests:
            if rest.start_time_sec > cursor:
                drives.append((round(cursor - offset), round(rest.start_time_sec - offset)))
            cursor = rest.end_time_sec
        if arrival > cursor:
            drives.append((round(cursor - offset), round(arrival - offset)))
        departure = arrival
        if 0 < index <= len(request.stops):
            stop = request.stops[index - 1]
            ready = earliest_work_service(max(arrival, offset + stop.earliest_sec), stop.service_sec, state, policy)
            service_start = align_service_after_night_rest(ready, stop.service_sec, policy) if math.isfinite(ready) else ready
            if not math.isfinite(service_start):
                raise HTTPException(422, "Thời gian bốc dỡ không nằm vừa ngoài khung nghỉ đêm bắt buộc")
            departure = service_start + stop.service_sec
            apply_driver_rest_credit(state, round(service_start - arrival), stop.service_sec, policy,
                                     service_start=round(service_start))
            stops.append({"arrival_sec": service_start - offset, "departure_sec": departure - offset})
    if departure > offset + request.latest_end_sec:
        raise HTTPException(422, "Khung giờ chuyến không đủ sau khi tính thời gian nghỉ bắt buộc")
    if (request.driving_history_intervals_sec is not None and request.driving_rest_policy.enabled
            and weekly_limit is not None and max_calendar_driving_seconds(drives, policy.week_start_sec or 0) > weekly_limit):
        raise HTTPException(422, "Lịch chuyến vượt giới hạn giờ lái trong tuần từ thứ Hai đến hết Chủ nhật")
    return {"stops": stops}


def health():
    with _ACTIVE_JOB_LOCK:
        active = len(_ACTIVE_JOB_EVENTS)
    return {
        "status": "ok",
        "active_jobs": active + active_schedule_job_count(),
        "service": "optimizer",
        "engine": "Packing-aware Hybrid ALNS + OR-Tools CP-SAT + Dynamic 3D/2D Spatial Validator",
    }


@app.get("/health")
async def health_endpoint():
    return health()

@app.post("/validate-spatial", response_model=SpatialValidationResult)
def validate_spatial(request: ValidatePlanRequest):
    """
    Thẩm định tính khả thi hình học và xếp dỡ động cho một chuỗi điểm dừng (Stops).
    Kiểm tra triệt để các kịch bản T21-T27: cấm chồng, kiểm tra lối dỡ ra cửa, tái sử dụng không gian.
    """
    aboard = {}
    vehicle = request.vehicle
    allows_hazmat = vehicle_allows_hazmat(vehicle)
    for stop in sorted(request.stops, key=lambda action: action.sequence):
        handled = [
            *stop.items_to_load,
            *(aboard[item_id] for item_id in stop.items_to_unload if item_id in aboard),
        ]
        if not is_location_accessible_for_vehicle(
            request.locations_by_stop_id.get(stop.stop_id),
            vehicle,
            requires_lift=any(item.requires_lift_equipment for item in handled),
            requires_hazmat=any(is_item_hazmat(item) for item in handled),
        ):
            return SpatialValidationResult(
                is_valid=False,
                violation_code="STOP_ACCESS_INCOMPATIBLE",
                error_message=f"Xe hoặc thiết bị xếp dỡ không phù hợp tại điểm {stop.sequence}",
            )
        for item_id in stop.items_to_unload:
            aboard.pop(item_id, None)
        incoming = stop.items_to_load
        if any(
            (is_item_hazmat(item) and not allows_hazmat)
            or not is_temperature_compatible(
                item.required_temperature, vehicle.temperature_mode, allows_hazmat=allows_hazmat
            )
            for item in incoming
        ) or items_have_compatibility_conflict(
            incoming, [*aboard.values(), *incoming]
        ):
            return SpatialValidationResult(
                is_valid=False,
                violation_code="CARGO_INCOMPATIBLE",
                error_message=f"Hàng không tương thích với xe hoặc hàng đang chở tại điểm {stop.sequence}",
            )
        aboard.update((item.id, item) for item in incoming)
    result = validate_stop_actions(request.demo_stacking, vehicle, request.stops)
    if result.is_valid:
        for step, paths in zip(result.step_states, build_unload_paths(result, vehicle)):
            if len(paths) != len(step.unload_sequence):
                return result.model_copy(update={
                    "is_valid": False, "violation_code": "UNLOAD_PATH_UNVERIFIED",
                    "error_message": f"Chưa xác minh được toàn bộ đường dỡ tại bước {step.step_index}.",
                })
            step.unload_paths = paths
    return result


@app.post("/evaluate-inprogress-trip", response_model=InProgressEvaluationResponse)
def evaluate_inprogress(request: InProgressEvaluationRequest):
    """
    Đánh giá tiếp tục chuyến đang chạy sau sự cố giao hàng (A1 + A2):
    - Kiểm tra cản 3D / đè tầng / khung giờ cho các điểm đang chở trên xe.
    - Kiểm tra các đơn chưa lấy xem còn đủ tải/thể tích 3D/giờ hay phải tách cho xe rảnh.
    """
    return evaluate_inprogress_trip(request)

@app.post("/optimize-active-suffix", response_model=ActiveSuffixResult)
def optimize_active_trip_suffix(request: ActiveSuffixRequest):
    return optimize_active_suffix(request)


@app.post("/optimize", response_model=OptimizationResponse)
def optimize(request: OptimizationRequest):
    """
    Chạy bài toán tối ưu tuyến (OR-Tools VRPPDTW) kết hợp thẩm định hình học động.
    """
    return OrToolsRoutingSolver(request).solve()


_ACTIVE_JOB_EVENTS: Dict[str, threading.Event] = {}
_ACTIVE_JOB_STOP_EVENTS: Dict[str, threading.Event] = {}
_ACTIVE_JOB_LOCK = threading.Lock()
_FLEET_JOBS: Dict[str, Dict[str, object]] = {}
_FLEET_JOB_TTL_SEC = 1800.0
_FLEET_JOB_MAX_STORED = 32


def _prune_fleet_jobs_locked(now: float) -> None:
    expired = [
        jid for jid, entry in _FLEET_JOBS.items()
        if entry.get("finished_at") is not None and (now - float(entry["finished_at"])) > _FLEET_JOB_TTL_SEC
    ]
    for jid in expired:
        _FLEET_JOBS.pop(jid, None)
    if len(_FLEET_JOBS) <= _FLEET_JOB_MAX_STORED:
        return
    finished = sorted(
        ((float(entry["finished_at"]), jid) for jid, entry in _FLEET_JOBS.items() if entry.get("finished_at") is not None),
        key=lambda item: item[0],
    )
    for _, jid in finished[: max(0, len(_FLEET_JOBS) - _FLEET_JOB_MAX_STORED)]:
        _FLEET_JOBS.pop(jid, None)


def _published_fleet_batch(
    request: FleetOptimizationRequest, batch: FleetOptimizationBatchResponse,
) -> FleetOptimizationBatchResponse:
    """Reflect transfer refinement and final ranking in the displayed route cost."""
    for candidate in batch.candidates:
        original_cost = candidate.result.total_cost_vnd
        refine_driver_overtime(request, candidate.result)
        if candidate.result.total_cost_vnd != original_cost and candidate.result.planning_objective:
            candidate.solver_objective = candidate.result.planning_objective.selection_score_vnd
    candidates = annotate_batch_candidates(request, batch.candidates)
    if request.rolling_next_dispatch_sec is not None:
        from .rolling_capacity import departure_work

        for candidate in candidates:
            objective = candidate.result.planning_objective
            work = departure_work(candidate.result)
            if objective is not None and work is not None:
                objective.departure_day_work_sec, objective.departure_day_driver_count = work
    progress = batch.convergence_progress
    if candidates and progress is not None:
        selected = candidates[0]
        plan = selected.result
        served = len(request.orders) - len(plan.unassigned_orders)
        cost = plan.total_cost_vnd
        same_count = served == progress.served_count
        previous = progress.lowest_operating_cost_vnd if same_count else None
        initial = progress.initial_operating_cost_vnd if same_count else None
        progress = progress.model_copy(update={
            "best_score": selected.solver_objective,
            "operating_cost_basis": "ROUTES",
            "best_operating_cost_vnd": cost,
            "best_cost_with_lateness": plan_cost_with_lateness(plan),
            "lowest_operating_cost_vnd": min(cost, previous) if previous is not None else cost,
            "initial_operating_cost_vnd": initial if initial is not None else cost,
            "served_count": served,
            "active_routes": len(plan.routes),
        })
    return batch.model_copy(update={"candidates": candidates, "convergence_progress": progress})


def _fleet_job_worker(
    job_id: str, request: FleetOptimizationRequest, max_candidates: int,
    cancel_event: threading.Event, stop_event: threading.Event,
) -> None:

    def _on_progress(progress_payload: dict) -> None:
        # A final transfer pass may still change the selected plan and its cost.
        if progress_payload.get("phase") == "COMPLETED":
            return
        with _ACTIVE_JOB_LOCK:
            cur = _FLEET_JOBS.get(job_id)
            if cur is not None and cur["cancel"] is cancel_event:
                cur["progress"] = {**progress_payload, "operating_cost_basis": "ROUTES"}

    try:
        if cancel_event.is_set():
            return
        started_at = time.perf_counter()
        optimizer = MultiStartFleetOptimizer(
            reserve_transfer_time(request),
            cancel_event=cancel_event,
            stop_event=stop_event,
            progress_callback=_on_progress,
        )
        batch = optimizer.solve(max_candidates=max_candidates)
        progress = batch.convergence_progress or ConvergenceProgress(
            phase="COMPLETED",
            elapsed_sec=round(time.perf_counter() - started_at, 2),
            candidate_count=len(batch.candidates),
            has_verified_solution=bool(batch.candidates),
            stop_reason=batch.stop_reason,
        )
        batch = batch.model_copy(update={"convergence_progress": progress})
        _on_progress({**progress.model_dump(), "phase": "FINALIZING"})
        if not cancel_event.is_set() and not stop_event.is_set():
            batch = refine_batch_candidates_with_transfers(
                request,
                batch,
                started_at=started_at,
                cancel_event=cancel_event,
            )
        if request.rolling_next_dispatch_sec is not None and not cancel_event.is_set() and not stop_event.is_set():
            benchmark_deadline = time.perf_counter() + 60
            if request.stop_mode == "FIXED_CEILING" and request.max_time_seconds is not None:
                benchmark_deadline = min(benchmark_deadline, started_at + request.max_time_seconds)
            optimizer.attach_rolling_benchmarks(batch.candidates, benchmark_deadline)
        batch = _published_fleet_batch(request, batch)
        # OptimizedRoute builds the timeline and unload paths only in JSON mode.
        # Keep this work outside the registry lock so polling and cancellation stay responsive.
        published = None if cancel_event.is_set() else batch.model_dump(mode="json")
        published_bytes: Optional[bytes] = None
        if published is not None:
            final_progress_dict = (
                batch.convergence_progress.model_dump()
                if batch.convergence_progress is not None
                else None
            )
            published_bytes = json.dumps(
                {
                    "id": job_id,
                    "status": "SUCCEEDED",
                    "progress": final_progress_dict,
                    "result": published,
                    "error": None,
                },
                allow_nan=False,
                separators=(",", ":"),
            ).encode("utf-8")
        with _ACTIVE_JOB_LOCK:
            cur = _FLEET_JOBS.get(job_id)
            if cur is not None and cur["cancel"] is cancel_event:
                cur["finished_at"] = time.monotonic()
                if cancel_event.is_set():
                    cur["status"] = "CANCELLED"
                else:
                    cur["status"] = "SUCCEEDED"
                    cur["result"] = published
                    if published_bytes is not None:
                        cur["_http_succeeded_bytes"] = published_bytes
                    if batch.convergence_progress is not None:
                        cur["progress"] = batch.convergence_progress.model_dump()
    except Exception as exc:
        with _ACTIVE_JOB_LOCK:
            cur = _FLEET_JOBS.get(job_id)
            if cur is not None and cur["cancel"] is cancel_event:
                cur["finished_at"] = time.monotonic()
                cur["status"] = "CANCELLED" if cancel_event.is_set() else "FAILED"
                cur["error"] = str(exc) or "Không thể thực thi tối ưu đội xe"
    finally:
        with _ACTIVE_JOB_LOCK:
            if _ACTIVE_JOB_EVENTS.get(job_id) is cancel_event:
                _ACTIVE_JOB_EVENTS.pop(job_id)
            if _ACTIVE_JOB_STOP_EVENTS.get(job_id) is stop_event:
                _ACTIVE_JOB_STOP_EVENTS.pop(job_id)


def _fleet_job_view(job_id: str, entry: Dict[str, object]) -> Dict[str, object]:
    progress = entry.get("progress")
    if isinstance(progress, dict):
        started_perf = float(entry.get("started_perf", time.perf_counter()))
        finished_at = entry.get("finished_at")
        if finished_at is None:
            now = time.perf_counter()
            progress = {
                **progress,
                "elapsed_sec": round(max(0.0, now - started_perf), 2),
            }
    return {
        "id": job_id,
        "status": entry["status"],
        "progress": progress,
        "result": entry.get("result"),
        "error": entry.get("error"),
    }


@app.post("/optimize-fleet/jobs", status_code=202)
def start_fleet_job(request: FleetOptimizationRequest, max_candidates: int = 3):
    """Khởi tạo job tối ưu đội xe bất đồng bộ hỗ trợ hội tụ không trần và dừng chủ động."""
    job_key = (request.job_id or "").strip()
    if not job_key:
        raise HTTPException(400, "job_id là bắt buộc")
    cancel_event = threading.Event()
    stop_event = threading.Event()
    physical_vehicle_ids = {v.source_vehicle_id or v.id for v in request.vehicles}
    init_policy = resolve_convergence_policy(
        order_count=len(request.orders),
        item_count=sum(len(o.items) for o in request.orders),
        physical_vehicle_count=max(1, len(physical_vehicle_ids)),
        stop_mode=getattr(request, "stop_mode", "CONVERGENCE"),
        requested_max_time_seconds=request.max_time_seconds,
        requested_safety_limit_seconds=request.safety_limit_seconds,
        requested_min_cycles=request.convergence_min_cycles,
        requested_patience=(
            request.convergence_patience
            if request.convergence_patience is not None
            else (request.early_stop_patience if request.early_stop_patience > 0 else None)
        ),
        requested_min_delta=request.convergence_min_delta,
        requested_max_restarts=request.convergence_max_restarts,
        requested_min_explore_seconds=getattr(request, "convergence_min_explore_seconds", None),
        requested_patience_seconds=getattr(request, "convergence_patience_seconds", None),
    )
    initial_progress = ConvergenceProgress(
        phase="INITIALIZING",
        is_single_pass=(init_policy.stop_mode == "CONVERGENCE"),
        min_explore_sec=init_policy.min_explore_seconds,
        patience_sec=(
            0.0 if init_policy.stop_mode == "CONVERGENCE"
            and (request.use_savings_initialization or request.construction_patience_seconds is not None)
            else init_policy.patience_seconds
        ),
        safety_limit_sec=init_policy.safety_limit_seconds,
        min_cycles=init_policy.min_cycles,
        patience=init_policy.patience,
        max_restarts=init_policy.max_restarts,
    ).model_dump()
    with _ACTIVE_JOB_LOCK:
        _prune_fleet_jobs_locked(time.monotonic())
        prev_cancel = _ACTIVE_JOB_EVENTS.get(job_key)
        if prev_cancel is not None:
            prev_cancel.set()
        _ACTIVE_JOB_EVENTS[job_key] = cancel_event
        _ACTIVE_JOB_STOP_EVENTS[job_key] = stop_event
        entry: Dict[str, object] = {
            "status": "RUNNING",
            "cancel": cancel_event,
            "stop": stop_event,
            "started_perf": time.perf_counter(),
            "finished_at": None,
            "progress": initial_progress,
            "result": None,
            "error": None,
        }
        _FLEET_JOBS[job_key] = entry
        view = _fleet_job_view(job_key, entry)

    worker = threading.Thread(
        target=_fleet_job_worker,
        args=(job_key, request, max(1, min(10, int(max_candidates))), cancel_event, stop_event),
        daemon=True,
        name=f"fleet-job-{job_key[:8]}",
    )
    worker.start()
    return view


def get_fleet_job(job_id: str):
    """Đọc trạng thái, tiến độ hội tụ và kết quả của job tối ưu đội xe."""
    with _ACTIVE_JOB_LOCK:
        _prune_fleet_jobs_locked(time.monotonic())
        entry = _FLEET_JOBS.get(job_id)
        if entry is None:
            raise HTTPException(404, "Không tìm thấy job tối ưu đội xe")
        return _fleet_job_view(job_id, entry)


@app.get("/optimize-fleet/jobs/{job_id}")
async def get_fleet_job_endpoint(job_id: str):
    """Phục vụ polling trực tiếp trên event loop để tránh nghẽn threadpool."""
    with _ACTIVE_JOB_LOCK:
        _prune_fleet_jobs_locked(time.monotonic())
        entry = _FLEET_JOBS.get(job_id)
        if entry is None:
            raise HTTPException(404, "Không tìm thấy job tối ưu đội xe")
        if entry.get("status") == "SUCCEEDED":
            cached_bytes = entry.get("_http_succeeded_bytes")
            if isinstance(cached_bytes, (bytes, bytearray)):
                return Response(content=cached_bytes, media_type="application/json")
        return _fleet_job_view(job_id, entry)


def stop_fleet_job_and_take_best(job_id: str):
    """Dừng tìm kiếm khi đã có nghiệm hợp lệ và trả về phương án tốt nhất đang giữ."""
    with _ACTIVE_JOB_LOCK:
        entry = _FLEET_JOBS.get(job_id)
        stop_event = _ACTIVE_JOB_STOP_EVENTS.get(job_id)
        if entry is None:
            if stop_event is not None:
                stop_event.set()
                return {"job_id": job_id, "stop_requested": True}
            raise HTTPException(404, "Không tìm thấy job tối ưu đội xe")
        progress = entry.get("progress")
        has_verified = bool(isinstance(progress, dict) and progress.get("has_verified_solution"))
        if entry["status"] in ("SUCCEEDED", "STOP_REQUESTED"):
            return _fleet_job_view(job_id, entry)
        if entry["status"] != "RUNNING":
            raise HTTPException(409, f"Không thể dừng lấy nghiệm ở trạng thái {entry['status']}")
        if not has_verified:
            raise HTTPException(409, "Chưa có phương án hợp lệ đã kiểm định để dừng và lấy kết quả.")
        if stop_event is not None:
            stop_event.set()
        entry["status"] = "STOP_REQUESTED"
        return _fleet_job_view(job_id, entry)


@app.post("/optimize-fleet/jobs/{job_id}/stop")
async def stop_fleet_job_and_take_best_endpoint(job_id: str):
    return stop_fleet_job_and_take_best(job_id)


async def _run_cancellable_fleet_solve(
    raw_request: Request,
    request: FleetOptimizationRequest,
    max_candidates: int,
) -> FleetOptimizationBatchResponse:
    cancel_event = threading.Event()
    stop_event = threading.Event()
    job_key = request.job_id.strip() if request.job_id else ""
    if job_key:
        with _ACTIVE_JOB_LOCK:
            previous = _ACTIVE_JOB_EVENTS.get(job_key)
            if previous is not None:
                previous.set()
            _ACTIVE_JOB_EVENTS[job_key] = cancel_event
            _ACTIVE_JOB_STOP_EVENTS[job_key] = stop_event

    def _run_sync() -> FleetOptimizationBatchResponse:
        started_at = time.perf_counter()
        optimizer = MultiStartFleetOptimizer(
            reserve_transfer_time(request),
            cancel_event=cancel_event,
            stop_event=stop_event,
        )
        batch = optimizer.solve(max_candidates=max_candidates)
        if not cancel_event.is_set() and not stop_event.is_set():
            batch = refine_batch_candidates_with_transfers(
                request,
                batch,
                started_at=started_at,
                cancel_event=cancel_event,
            )
        if request.rolling_next_dispatch_sec is not None and not cancel_event.is_set():
            benchmark_deadline = time.perf_counter() + 60
            if request.stop_mode == "FIXED_CEILING" and request.max_time_seconds is not None:
                benchmark_deadline = min(benchmark_deadline, started_at + request.max_time_seconds)
            optimizer.attach_rolling_benchmarks(batch.candidates, benchmark_deadline)
        return _published_fleet_batch(request, batch)

    solve_task = asyncio.create_task(anyio.to_thread.run_sync(_run_sync))
    try:
        while not solve_task.done():
            await asyncio.wait({solve_task}, timeout=0.4)
            if solve_task.done():
                break
            try:
                if await raw_request.is_disconnected():
                    cancel_event.set()
                    break
            except Exception:
                pass
        return await solve_task
    finally:
        if job_key:
            with _ACTIVE_JOB_LOCK:
                if _ACTIVE_JOB_EVENTS.get(job_key) is cancel_event:
                    _ACTIVE_JOB_EVENTS.pop(job_key, None)
                if _ACTIVE_JOB_STOP_EVENTS.get(job_key) is stop_event:
                    _ACTIVE_JOB_STOP_EVENTS.pop(job_key, None)


def cancel_fleet_job(job_id: str):
    """Dừng chủ động job tối ưu đang chạy bằng signal cho worker pool."""
    with _ACTIVE_JOB_LOCK:
        event = _ACTIVE_JOB_EVENTS.get(job_id)
        if event is not None:
            event.set()
        entry = _FLEET_JOBS.get(job_id)
        if entry is not None and entry["status"] in ("RUNNING", "STOP_REQUESTED"):
            entry["status"] = "CANCEL_REQUESTED"
    return {"job_id": job_id, "cancelled": event is not None}


@app.post("/optimize-fleet/jobs/{job_id}/cancel")
async def cancel_fleet_job_endpoint(job_id: str):
    return cancel_fleet_job(job_id)


@app.post("/optimize-fleet", response_model=FleetOptimizationResponse)
async def optimize_fleet(request: FleetOptimizationRequest, raw_request: Request):
    """Tự chọn xe, tài xế và tuyến cho toàn bộ đơn trong snapshot của một chi nhánh."""
    batch = await _run_cancellable_fleet_solve(raw_request, request, max_candidates=1)
    if not batch.candidates:
        raise HTTPException(status_code=504 if batch.no_plan_status == "TIMEOUT" else 409,
                            detail="Chưa tìm được lịch giao đủ toàn bộ đơn và kiện.")
    return batch.candidates[0].result


@app.post("/optimize-fleet/candidates", response_model=FleetOptimizationBatchResponse)
async def optimize_fleet_candidates(
    request: FleetOptimizationRequest, raw_request: Request, max_candidates: int = 3,
):
    """Chạy Hybrid-first, ghép chéo CP-SAT, dự phòng Direct khả thi và trả tối đa 3 phương án đã kiểm chứng."""
    return await _run_cancellable_fleet_solve(raw_request, request, max_candidates=max(1, min(10, max_candidates)))

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)
