import json
from collections import Counter
from dataclasses import asdict
from pathlib import Path
from time import perf_counter

from pydantic import TypeAdapter
from app.models import FleetOptimizationRequest, FleetOptimizationResponse
from app.multi_start import MultiStartFleetOptimizer, is_fully_served
from app.interprovincial import resolve_rest_policy_limits
from app.planning_objective import apply_planning_objective
from app.transfer_trial import TrialWarehouse, search_transfers

import argparse

def main():
    parser = argparse.ArgumentParser(description="Evaluate disjoint warehouse handoffs on an audited demo baseline.")
    parser.add_argument("dataset", type=Path)
    parser.add_argument("report", type=Path)
    parser.add_argument("--baseline", type=Path, help="Reuse a saved optimizer response or run the control again")
    args = parser.parse_args()

    dataset = json.loads(args.dataset.read_bytes())
    request = FleetOptimizationRequest.model_validate(dataset["request"])
    if args.baseline:
        saved = json.loads(args.baseline.read_bytes())
        candidates = saved.get("result", saved)["candidates"]
        if not candidates:
            raise ValueError("The saved optimizer response has no candidate.")
        control = FleetOptimizationResponse.model_validate(candidates[0]["result"])
    else:
        batch = MultiStartFleetOptimizer(request).solve()
        if not batch.candidates:
            raise RuntimeError("No complete control plan was found within the solver budget.")
        control = batch.candidates[0].result
    if request.job_id != control.job_id:
        raise ValueError("The saved plan belongs to a different demo case.")
    warehouses = TypeAdapter(list[TrialWarehouse]).validate_python(dataset["warehouses"])
    rest, weekly = resolve_rest_policy_limits(request.policy.driving_rest_policy)
    constraints = {
        "vehicle_by_id": {vehicle.id: vehicle for vehicle in request.vehicles},
        "driver_by_id": {driver.id: driver for driver in request.drivers},
        "min_inter_trip_rest_sec": rest,
        "max_weekly_driving_sec": weekly,
    }
    original_packages = {order.id: {p.id for p in order.items} for order in request.orders}
    if not is_fully_served(control, set(original_packages), request.policy.max_routes_per_day, original_packages, **constraints):
        raise ValueError("The saved plan does not cover every order and package in the demo.")

    routes = list(control.routes)
    results = []
    used_resources = set()
    for warehouse in warehouses:
        trial, _ = search_transfers(request, control, [warehouse], perf_counter() + 12, 64)
        if not trial:
            continue
        changed = [i for i, (before, after) in enumerate(zip(control.routes, trial.plan.routes)) if before != after]
        resources = {(kind, resource) for i in changed for kind, resource in
                     (("vehicle", routes[i].vehicle_id), ("driver", routes[i].driver_id))}
        if len(changed) != 2 or not resources.isdisjoint(used_resources):
            continue
        used_resources.update(resources)
        for i in changed:
            routes[i] = trial.plan.routes[i]
        results.append((warehouse, trial))

    handoffs = [event for _, result in results for event in result.handoffs]
    expected = {oid: set(items) for oid, items in original_packages.items()}
    inbound = set()
    outbound = {}
    for hub, trial in results:
        for event in trial.handoffs:
            package_ids = expected.pop(event.order_id)
            assert package_ids == set(event.package_ids)
            assert event.received_sec <= event.ready_sec <= event.outbound_pickup_sec <= event.received_sec + hub.max_dwell_seconds
            expected[event.inbound_allocation_id] = {item + "::transfer:in" for item in package_ids}
            expected[event.outbound_allocation_id] = {item + "::transfer:out" for item in package_ids}
            inbound.add(event.inbound_allocation_id)
            outbound[event.outbound_allocation_id] = event.order_id

    plan = control.model_copy(deep=True, update={"routes": routes, "benchmarks": None})
    plan.total_cost_vnd = sum(route.cost.total_cost_vnd for route in routes)
    plan.total_distance_km = round(sum(route.total_distance_km for route in routes), 2)
    plan.total_duration_minutes = round(sum(route.total_duration_minutes for route in routes), 1)
    assert is_fully_served(plan, set(expected), request.policy.max_routes_per_day, expected, **constraints)

    original_orders = {o.id: o for o in request.orders}
    delivered = Counter()
    projected_routes = []
    for route in routes:
        stops = []
        for stop in route.stops:
            allocation = stop.allocation_id or stop.order_id
            if allocation in inbound or (allocation in outbound and stop.stop_type == "PICKUP"):
                continue
            if stop.stop_type == "DELIVERY":
                assert original_orders[stop.order_id].delivery_location.id == stop.location_id
                delivered.update((stop.order_id, item.removesuffix("::transfer:out") if allocation in outbound else item)
                                 for item in stop.items_unloaded)
            stops.append(stop.model_copy(update={"allocation_id": outbound[allocation]}) if allocation in outbound else stop)
        projected_routes.append(route.model_copy(update={"stops": stops}))
    assert delivered == Counter((oid, pid) for oid, items in original_packages.items() for pid in items)
    plan.planning_objective = apply_planning_objective(request, plan.model_copy(update={"routes": projected_routes}))
    assert len(results) >= 3 and plan.planning_objective.selection_score_vnd < control.planning_objective.selection_score_vnd
    summary = {
        "orders": len(original_packages),
        "packages": delivered.total(),
        "warehouse_count": len(results),
        "handoff_order_count": len(handoffs),
        "handoff_package_count": sum(len(event.package_ids) for event in handoffs),
        "handoff_trips": len(used_resources) // 2,
        "direct_cost_vnd": control.total_cost_vnd,
        "selected_cost_vnd": plan.total_cost_vnd,
        "direct_km": control.total_distance_km,
        "selected_km": plan.total_distance_km,
    }
    args.report.write_text(json.dumps({
        **summary, "handoffs": [asdict(event) for event in handoffs], "plan": plan.model_dump(mode="json"),
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
