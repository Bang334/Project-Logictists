"""Atomic temporary checkpointing for SpatialValidator-verified optimization plans.

Allows workers in single-pass convergence mode to persist independently
verified ``FleetOptimizationResponse`` checkpoints tied to ``(job_id, input_digest)``
so a slow straggler termination or worker loss cannot discard already-audited plans.
"""

from __future__ import annotations

import hashlib
import json
import logging
import os
from pathlib import Path
import re
import shutil
import tempfile
from typing import List, Optional, Tuple

from .models import (
    FleetOptimizationRequest,
    FleetOptimizationResponse,
    PlanningObjectiveBreakdown,
)

_LOGGER = logging.getLogger(__name__)
_BACKUP_ROOT = Path(tempfile.gettempdir()) / "tms_verified_plan_backups"


def _safe_token(raw: str, *, fallback: str = "item") -> str:
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", (raw or "").strip())
    return cleaned[:64] if cleaned else fallback


def compute_request_backup_digest(request: FleetOptimizationRequest) -> str:
    """Compute a deterministic short digest binding a backup to its exact request snapshot."""
    stacking = getattr(request, "demo_stacking", None)
    stacking_sig = (
        None
        if stacking is None
        else (
            getattr(stacking, "max_tiers", None),
            getattr(stacking, "lift_clearance_cm", None),
            getattr(stacking, "owner_mode", None),
            getattr(stacking, "max_top_load_percent", None),
        )
    )
    signature_payload = {
        "job_id": (request.job_id or "").strip(),
        "planning_mode": getattr(request, "planning_mode", None),
        "stop_mode": getattr(request, "stop_mode", None),
        "rolling_next_dispatch_sec": getattr(request, "rolling_next_dispatch_sec", None),
        "rolling_required_order_ids": sorted(getattr(request, "rolling_required_order_ids", ()) or ()),
        "stacking": stacking_sig,
        "orders": [
            (
                o.id,
                len(o.items),
                o.pickup_location.id,
                o.delivery_location.id,
            )
            for o in request.orders
        ],
        "vehicles": [
            (v.id, v.length_cm, v.width_cm, v.height_cm, v.payload_limit_kg)
            for v in request.vehicles
        ],
        "drivers": [d.id for d in request.drivers],
        "matrix_dims": (
            len(getattr(request, "distance_matrix_meters", ()) or ()),
            len(getattr(request, "duration_matrix_seconds", ()) or ()),
        ),
    }
    encoded = json.dumps(signature_payload, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(encoded).hexdigest()[:16]


def _backup_dir(request: FleetOptimizationRequest) -> Optional[Path]:
    job_id = (getattr(request, "job_id", None) or "").strip()
    if not job_id:
        return None
    digest = compute_request_backup_digest(request)
    return _BACKUP_ROOT / f"{_safe_token(job_id, fallback='job')}_{digest}"


def save_verified_plan_backup(
    request: FleetOptimizationRequest,
    *,
    strategy_key: str,
    strategy_label: str,
    plan: FleetOptimizationResponse,
    planning_objective: Optional[PlanningObjectiveBreakdown] = None,
) -> Optional[Path]:
    """Atomically persist an already-audited plan checkpoint for crash/termination recovery."""
    backup_dir = _backup_dir(request)
    if backup_dir is None:
        return None
    is_rolling = getattr(request, "rolling_next_dispatch_sec", None) is not None
    if not plan.routes or (plan.status != "SUCCESS" and not (is_rolling and plan.status == "PARTIAL")):
        return None
    if not is_rolling and plan.unassigned_orders:
        return None

    payload = {
        "job_id": (request.job_id or "").strip(),
        "input_digest": compute_request_backup_digest(request),
        "strategy_key": strategy_key,
        "strategy_label": strategy_label,
        "saved_at_epoch": os.getpid(),
        "plan": plan.model_dump(mode="json"),
        "planning_objective": (
            planning_objective.model_dump(mode="json")
            if planning_objective is not None
            else (
                plan.planning_objective.model_dump(mode="json")
                if plan.planning_objective is not None
                else None
            )
        ),
    }
    try:
        backup_dir.mkdir(parents=True, exist_ok=True)
        target = backup_dir / f"{_safe_token(strategy_key, fallback='backup')}.json"
        if target.is_file():
            try:
                previous = FleetOptimizationResponse.model_validate(
                    json.loads(target.read_text(encoding="utf-8"))["plan"]
                )
            except (OSError, ValueError, KeyError):
                previous = None
            if previous is not None:
                def rank(candidate: FleetOptimizationResponse) -> tuple[int, int, int]:
                    objective = candidate.planning_objective
                    return (
                        len(candidate.unassigned_orders),
                        objective.selection_score_vnd if objective is not None else candidate.total_cost_vnd,
                        candidate.total_cost_vnd,
                    )
                if rank(previous) <= rank(plan):
                    return target
        fd, tmp_name = tempfile.mkstemp(
            prefix=f".{target.stem}-",
            suffix=".tmp",
            dir=str(backup_dir),
        )
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(payload, handle, ensure_ascii=False, separators=(",", ":"))
            try:
                os.replace(tmp_name, target)
            except PermissionError as exc:
                if getattr(exc, "winerror", None) not in (5, 32):
                    raise
                # A Windows reader can keep the previous checkpoint open.
                # Publish the complete file alongside it under the same worker prefix.
                target = backup_dir / (Path(tmp_name).stem.lstrip(".") + ".json")
                os.replace(tmp_name, target)
        except Exception:
            if os.path.exists(tmp_name):
                os.unlink(tmp_name)
            raise
        return target
    except Exception as exc:
        _LOGGER.warning("Cannot persist verified backup checkpoint: %s", exc)
        return None


def load_verified_plan_backups(
    request: FleetOptimizationRequest,
    *,
    worker: Optional[str] = None,
) -> List[Tuple[str, str, FleetOptimizationResponse, Optional[PlanningObjectiveBreakdown]]]:
    """Load all backup plans whose job_id and input_digest match ``request``."""
    backup_dir = _backup_dir(request)
    if backup_dir is None or not backup_dir.is_dir():
        return []
    expected_job_id = (request.job_id or "").strip()
    expected_digest = compute_request_backup_digest(request)
    loaded: List[Tuple[str, str, FleetOptimizationResponse, Optional[PlanningObjectiveBreakdown]]] = []
    for entry in sorted(backup_dir.glob("*.json")):
        # Include all checkpoint types of this seed, never e.g. seed 10 for seed 1.
        if worker is not None and not entry.stem.startswith(worker + "-"):
            continue
        try:
            raw = json.loads(entry.read_text(encoding="utf-8"))
            if not isinstance(raw, dict):
                continue
            if raw.get("job_id") != expected_job_id or raw.get("input_digest") != expected_digest:
                continue
            plan = FleetOptimizationResponse.model_validate(raw["plan"])
            raw_obj = raw.get("planning_objective")
            obj = (
                PlanningObjectiveBreakdown.model_validate(raw_obj)
                if isinstance(raw_obj, dict)
                else None
            )
            loaded.append((
                str(raw.get("strategy_key") or entry.stem),
                str(raw.get("strategy_label") or "Phương án dự phòng đã kiểm chứng"),
                plan,
                obj,
            ))
        except Exception as exc:
            _LOGGER.warning("Ignoring invalid verified backup %s: %s", entry.name, exc)
    return loaded


def cleanup_verified_plan_backups(request: FleetOptimizationRequest) -> None:
    """Remove temporary backup checkpoints created for ``request``."""
    backup_dir = _backup_dir(request)
    if backup_dir is None or not backup_dir.exists():
        return
    try:
        shutil.rmtree(backup_dir, ignore_errors=True)
    except Exception as exc:
        _LOGGER.warning("Cannot clean up verified backups in %s: %s", backup_dir, exc)
