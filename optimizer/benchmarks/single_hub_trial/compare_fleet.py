"""Compare direct dispatch and different lock scopes on the 100-order fixture."""

import argparse
import hashlib
import json
import platform
from collections import defaultdict
from pathlib import Path
from statistics import median
from time import perf_counter

import ortools
from ortools.sat.python import cp_model

from run import Choice, candidates, minute, read_runs, solve


def trace_flexible(data: dict, direct_cost: int) -> dict:
    """Separate diagnostic run so the callback does not affect the timing samples."""
    changes = []

    class Trace(cp_model.CpSolverSolutionCallback):
        def on_solution_callback(self):
            cost = round(self.objective_value)
            if not changes or cost < changes[-1]["cost_vnd"]:
                changes.append(dict(elapsed_ms=round((perf_counter() - start) * 1000, 3), cost_vnd=cost))

    callback = Trace()
    start = perf_counter()
    status, plan, _ = solve(data, True, callback=callback)
    elapsed = (perf_counter() - start) * 1000
    if not changes or audit(data, plan)["total_vnd"] != changes[-1]["cost_vnd"]:
        raise RuntimeError("Trace does not end at the audited final solution")
    return dict(status=status, elapsed_ms=round(elapsed, 3), improvements=changes,
                first_beating_direct=next((row for row in changes if row["cost_vnd"] < direct_cost), None))


def audit(data: dict, plan: dict[str, Choice]) -> dict:
    """Replay selected rotations from raw road and timetable rows, including empty returns."""
    roads = {(a, b): (km, duration) for a, b, km, duration in data["roads"]}
    runs = {row[0]: row for row in data["runs"]}
    orders = {row[0]: row for row in data["orders"]}
    assert set(plan) == set(orders)
    policy = data["policy"]
    handling = policy["handling_minutes"]
    schedule = defaultdict(list)
    driver_nights = set()
    used = set()
    hubs = set()
    totals = dict(driving=0, overnight=0, transfer=0, late=0)
    late_orders = relayed = 0
    for oid, choice in plan.items():
        _, origin, dest, ready, due, hourly = orders[oid]
        available = minute(ready)
        location = origin
        km = 0
        nights = 0
        assert 1 <= len(choice.legs) <= 2
        for index, leg in enumerate(choice.legs):
            rid, driver, load_at, drop_at, departures = runs[leg.id]
            assert rid not in used and location == load_at
            used.add(rid)
            home = data["driver_bases"][driver]
            first = minute(departures[0][1])
            assert load_at == home and first - handling >= available
            if index:
                assert load_at in data["hubs"] and driver != choice.legs[0].driver
                hubs.add(load_at)
                relayed += 1
            sites = [site for site, _ in departures] + [home]
            assert sites[0] == home and home not in sites[1:-1] and sites.count(drop_at) == 1
            arrival = None
            for i, (site, clock) in enumerate(departures):
                depart = minute(clock)
                assert arrival is None or depart >= arrival + handling
                distance, duration = roads[site, sites[i + 1]]
                km += distance
                arrival = depart + duration
                if sites[i + 1] == drop_at:
                    available = arrival + handling
            schedule[driver].append((first - handling, arrival))
            for midnight in range((first // 1440 + 1) * 1440, arrival, 1440):
                assert (driver, midnight) not in driver_nights
                driver_nights.add((driver, midnight))
                nights += 1
            location = drop_at
        assert location == dest
        late_minutes = max(0, available - minute(due))
        expected = dict(driving=km * policy["vnd_per_km"], overnight=nights * policy["overnight_vnd"],
                        transfer=(len(choice.legs) - 1) * policy["transfer_vnd"],
                        late=(late_minutes * hourly + 30) // 60)
        late_orders += int(late_minutes > 0)
        for key, amount in expected.items():
            assert getattr(choice, key) == amount
            totals[key] += amount
    for intervals in schedule.values():
        intervals.sort()
        assert all(left[1] <= right[0] for left, right in zip(intervals, intervals[1:]))
    return dict(served=len(plan), relayed=relayed, hubs_used=len(hubs), late_orders=late_orders,
                driver_nights=len(driver_nights), cost_vnd=totals, total_vnd=sum(totals.values()))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeat", type=int, default=9)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.repeat < 1 or not __debug__:
        parser.error("Use at least one repeat and enable Python assertions")
    path = Path(__file__).with_name("fleet_100_50.json")
    raw = path.read_bytes()
    data = json.loads(raw)
    assert len(data["orders"]) == 100 and len(set(data["hubs"])) == len(data["hubs"]) == 50
    options = candidates(data, read_runs(data), True)
    transferable = {oid for oid, opts in options.items() if any(len(opt.legs) == 2 for opt in opts)}
    relay_hubs = {opt.legs[0].destination for opts in options.values() for opt in opts if len(opt.legs) == 2}
    baseline_status, baseline, _ = solve(data, False)
    assert baseline_status == "OPTIMAL"
    origins = {r[0]: r[1] for r in data["orders"]}
    local = {oid: option for oid, option in baseline.items() if oid not in transferable}
    modes = {
        "direct": (False, {}),
        "fixed_locals": (True, local),
        "fixed_hub_locals": (True, {oid: opt for oid, opt in local.items() if origins[oid] in data["hubs"]}),
        "flexible": (True, {}),
    }
    report = dict(dataset=path.name, sha256=hashlib.sha256(raw).hexdigest(),
                  python=platform.python_version(), ortools=ortools.__version__, cp_sat_workers=1,
                  cp_sat_time_limit_s=10, repeats=args.repeat, orders=len(data["orders"]),
                  hubs=len(data["hubs"]), drivers=len(data["driver_bases"]), runs=len(data["runs"]),
                  directed_road_pairs=len(data["roads"]), transferable_orders=len(transferable),
                  relay_hubs_with_continuation=len(relay_hubs), modes={})
    names = list(modes)
    for i in range(args.repeat):
        for name in names[i % len(names):] + names[:i % len(names)]:
            relay, locked = modes[name]
            started = perf_counter()
            status, plan, count = solve(data, relay, locked)
            elapsed = (perf_counter() - started) * 1000
            if status not in ("OPTIMAL", "FEASIBLE"):
                raise RuntimeError(f"{name}: {status}")
            metrics = audit(data, plan)
            assert all(plan[oid] == opt for oid, opt in locked.items())
            chosen = {oid: [leg.id for leg in opt.legs] for oid, opt in plan.items()}
            reassignments = [oid for oid in local if oid in plan
                             and plan[oid].legs[0].driver != baseline[oid].legs[0].driver]
            row = report["modes"].setdefault(name, dict(candidates=count, locked_orders=len(locked),
                                                        elapsed_ms=[], observations=[]))
            if "metrics" not in row or metrics["total_vnd"] < row["metrics"]["total_vnd"] or (
                metrics["total_vnd"] == row["metrics"]["total_vnd"] and status == "OPTIMAL"
            ):
                row.update(metrics=metrics, status=status, changed_local_driver=reassignments, plan=chosen)
            row["observations"].append(dict(status=status, total_vnd=metrics["total_vnd"]))
            row["elapsed_ms"].append(round(elapsed, 3))
    for name, row in report["modes"].items():
        row["median_ms"] = round(median(row["elapsed_ms"]), 3)
        print(name, row["status"], row["median_ms"], row["metrics"], row["changed_local_driver"])
    report["flexible_trace"] = trace_flexible(data, report["modes"]["direct"]["metrics"]["total_vnd"])
    print("first flexible plan beating direct:", report["flexible_trace"]["first_beating_direct"])
    if args.output:
        args.output.write_text(json.dumps(report, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
