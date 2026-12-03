"""Run the warehouse handoff experiment on a saved optimizer result."""

import argparse
from dataclasses import asdict
from hashlib import sha256
import json
from pathlib import Path
from time import perf_counter

from pydantic import TypeAdapter

from app.models import FleetOptimizationBatchResponse, FleetOptimizationRequest
from app.multi_start import MultiStartFleetOptimizer
from app.transfer_trial import TrialWarehouse, search_transfers


def _encode_dataset_part(value: object) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf8")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, help="Complete optimizer request, or a bundled dataset with --dataset")
    parser.add_argument("control", type=Path, help="Saved result and elapsed seconds for the control run")
    parser.add_argument("warehouses_or_report", type=Path, metavar="warehouses_or_report",
                        help="Warehouse policies, or output report when using --dataset")
    parser.add_argument("report", type=Path, nargs="?", help="Output report when warehouses are supplied separately")
    parser.add_argument("--dataset", action="store_true", help="Read the request and warehouse profiles from one file")
    parser.add_argument("--max-trials", type=int, default=24)
    parser.add_argument("--run-control", action="store_true", help="Run the standard solver and save its result")
    args = parser.parse_args()

    raw = args.snapshot.read_bytes()
    if args.dataset:
        if args.report is not None:
            parser.error("with --dataset, supply only dataset, control and report paths")
        dataset = json.loads(raw)
        raw = _encode_dataset_part(dataset["request"])
        warehouse_data = _encode_dataset_part(dataset["warehouses"])
        report_path = args.warehouses_or_report
    else:
        if args.report is None:
            parser.error("with a separate request, supply snapshot, control, warehouses and report paths")
        warehouse_data = args.warehouses_or_report.read_bytes()
        report_path = args.report
    digest = sha256(raw).hexdigest()
    request = FleetOptimizationRequest.model_validate_json(raw)
    warehouses = TypeAdapter(list[TrialWarehouse]).validate_json(warehouse_data)
    if args.run_control:
        control_start = perf_counter()
        control_batch = MultiStartFleetOptimizer(request).solve()
        saved = {
            "snapshot_sha256": digest,
            "elapsed": perf_counter() - control_start,
            "result": control_batch.model_dump(mode="json"),
        }
        args.control.write_text(json.dumps(saved, ensure_ascii=False), encoding="utf8")
    else:
        saved = json.loads(args.control.read_bytes())
    if saved["snapshot_sha256"] != digest:
        raise ValueError("The saved control used a different optimizer input")
    batch = FleetOptimizationBatchResponse.model_validate(saved["result"])
    if not batch.candidates or batch.candidates[0].result.status != "SUCCESS":
        raise ValueError("This experiment requires a complete audited control schedule")
    started = perf_counter()
    deadline = started + max(0.0, request.max_time_seconds - saved["elapsed"])
    control = batch.candidates[0].result
    trial, counters = search_transfers(request, control, warehouses, deadline, args.max_trials)
    winner = trial.plan if trial else control
    elapsed = round(perf_counter() - started, 3)
    summary = {
        "snapshot_sha256": digest,
        "warehouse_policy_sha256": sha256(warehouse_data).hexdigest(),
        "orders": len(request.orders),
        "packages": sum(len(order.items) for order in request.orders),
        "control_elapsed_seconds": saved["elapsed"],
        "trial_elapsed_seconds": elapsed,
        "eligible_warehouse_profiles": len(warehouses),
        "declared_ceiling_seconds": request.max_time_seconds,
        "declared_solver_search_seconds": request.search_time_seconds,
        "outcomes": counters,
        "control": control.planning_objective.model_dump(),
        "selected": winner.planning_objective.model_dump(),
        "control_km": control.total_distance_km,
        "selected_km": winner.total_distance_km,
        "control_overnight_vnd": sum(route.cost.overnight_allowance_vnd for route in control.routes),
        "selected_overnight_vnd": sum(route.cost.overnight_allowance_vnd for route in winner.routes),
        "handoff_count": len(trial.handoffs) if trial else 0,
        "transfer_fee_vnd": trial.transfer_fee_vnd if trial else 0,
    }
    print(json.dumps(summary, ensure_ascii=True, indent=2))
    report_path.write_text(json.dumps({
        **summary,
        "handoffs": [asdict(event) for event in trial.handoffs] if trial else [],
        "trial_schedule": winner.model_dump(mode="json") if trial else None,
    }, ensure_ascii=False, indent=2), encoding="utf8")


if __name__ == "__main__":
    main()
