"""Offline comparison on scheduled round trips. Run from any working directory."""

import argparse
import json
from collections import defaultdict
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from statistics import median
from time import perf_counter

from ortools.sat.python import cp_model


@dataclass(frozen=True)
class Run:
    id: str
    driver: str
    origin: str
    destination: str
    start: int  # First loading begins
    delivered: int  # Unloading finishes
    end: int  # Driver and vehicle return to base
    km: int
    nights: int


@dataclass(frozen=True)
class Choice:
    legs: tuple[Run, ...]
    driving: int
    overnight: int
    transfer: int
    late: int

    @property
    def total(self) -> int:
        return self.driving + self.overnight + self.transfer + self.late


def minute(value: str) -> int:
    day, clock = value.split()
    hour, minutes = map(int, clock.split(":"))
    if int(day) < 1 or not 0 <= hour < 24 or not 0 <= minutes < 60:
        raise ValueError(f"Invalid local day/time: {value}")
    return (int(day) - 1) * 1440 + hour * 60 + minutes


def read_runs(data: dict) -> list[Run]:
    roads = {(a, b): (km, duration) for a, b, km, duration in data["roads"]}
    if len(roads) != len(data["roads"]) or any(km <= 0 or t <= 0 for km, t in roads.values()):
        raise ValueError("Roads must have unique directions and positive distances and times")
    length, width, height = data["package_cm"]
    bay_l, bay_w, bay_h = data["cargo_bay_cm"]
    door_w, door_h = data["door_cm"]
    if (min(length, width, height, data["package_kg"]) <= 0 or length > bay_l
            or width > min(bay_w, door_w) or height + 5 > min(bay_h, door_h)
            or data["package_kg"] > data["payload_kg"]):
        raise ValueError("The single floor package exceeds the bay, door clearance or payload")
    handling = data["policy"]["handling_minutes"]
    result = []
    seen = set()
    for id_, driver, origin, destination, stops in data["runs"]:
        home = data["driver_bases"][driver]
        sites = [site for site, _ in stops] + [home]
        if (id_ in seen or origin != home or sites[0] != home or home in sites[1:-1]
                or sites.count(destination) != 1 or destination == home):
            raise ValueError(f"Invalid scheduled round trip: {id_}")
        seen.add(id_)
        first = minute(stops[0][1]) - handling
        arrival = first
        delivered = None
        distance = 0
        for i, (site, clock) in enumerate(stops):
            depart = minute(clock)
            if depart < arrival + handling:
                raise ValueError(f"Insufficient stop time: {id_} at {site}")
            next_site = sites[i + 1]
            km, duration = roads[site, next_site]
            distance += km
            arrival = depart + duration
            if next_site == destination:
                delivered = arrival + handling
        if delivered is None:
            raise ValueError(f"Missing delivery stop: {id_}")
        # Every rotation starts/ends at home, with no intermediate visit home.
        # Count midnights strictly between departure and arrival back at base.
        nights = (arrival - 1) // 1440 - minute(stops[0][1]) // 1440
        result.append(Run(id_, driver, origin, destination, first, delivered, arrival, distance, nights))
    return result


def candidates(data: dict, runs: list[Run], relay: bool) -> dict[str, list[Choice]]:
    policy = data["policy"]
    hubs = set(data["hubs"])
    departures = defaultdict(list)
    lanes = defaultdict(list)
    for run in runs:
        departures[run.origin].append(run)
        lanes[run.origin, run.destination].append(run)
    by_order = {}
    for order, origin, dest, ready, due, hourly in data["orders"]:
        if order in by_order or hourly < 0:
            raise ValueError(f"Invalid order: {order}")
        paths = []
        ready_at = minute(ready)
        for first in departures[origin]:
            if first.start < ready_at:
                continue
            if first.destination == dest:
                paths.append((first,))
            elif relay and first.destination in hubs:
                for second in lanes[first.destination, dest]:
                    if second.driver != first.driver and first.delivered <= second.start:
                        paths.append((first, second))
        by_order[order] = [
            Choice(legs, sum(r.km for r in legs) * policy["vnd_per_km"],
                   sum(r.nights for r in legs) * policy["overnight_vnd"],
                   (len(legs) - 1) * policy["transfer_vnd"],
                   (max(0, legs[-1].delivered - minute(due)) * hourly + 30) // 60)
            for legs in paths
        ]
    return by_order


def solve(data: dict, relay: bool, fixed: dict[str, Choice] | None = None,
          callback: cp_model.CpSolverSolutionCallback | None = None) -> tuple[str, dict[str, Choice], int]:
    runs = read_runs(data)
    choices = candidates(data, runs, relay)
    for order, prior in (fixed or {}).items():
        choices[order] = [opt for opt in choices[order] if opt == prior]
    model = cp_model.CpModel()
    uses = {r.id: [] for r in runs}
    variables = {}
    objective = []
    for order, options in choices.items():
        variables[order] = []
        for i, option in enumerate(options):
            var = model.new_bool_var(f"{order}_{i}")
            variables[order].append(var)
            objective.append(option.total * var)
            for r in option.legs:
                uses[r.id].append(var)
        model.add_exactly_one(variables[order])
    driver_intervals = {driver: [] for driver in data["driver_bases"]}
    for r in runs:
        active = model.new_bool_var(r.id)
        model.add(sum(uses[r.id]) == active)  # One package per scheduled rotation.
        interval = model.new_optional_fixed_size_interval_var(r.start, r.end - r.start, active, r.id)
        driver_intervals[r.driver].append(interval)
    for intervals in driver_intervals.values():
        model.add_no_overlap(intervals)
    model.minimize(sum(objective))
    solver = cp_model.CpSolver()
    solver.parameters.num_workers = 1
    solver.parameters.max_time_in_seconds = 10
    status = solver.solve(model, callback)
    selected = {}
    if status in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        for order, options in choices.items():
            selected[order] = next(opt for opt, var in zip(options, variables[order]) if solver.value(var))
    return solver.status_name(status), selected, sum(map(len, choices.values()))


def main() -> None:
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--dataset", type=Path, default=Path(__file__).with_name("small.json"))
    cli.add_argument("--repeat", type=int, default=1)
    args = cli.parse_args()
    if args.repeat < 1:
        cli.error("--repeat must be positive")
    data = json.loads(args.dataset.read_text(encoding="utf-8"))
    epoch = datetime.fromisoformat(data["start_date"] + "T00:00" + data["timezone_offset"])

    def local_time(minutes: int) -> str:
        return (epoch + timedelta(minutes=minutes)).isoformat(timespec="minutes")

    for relay in (False, True):
        times = []
        for _ in range(args.repeat):
            start = perf_counter()
            status, selected, count = solve(data, relay)
            times.append((perf_counter() - start) * 1000)
        print(f"{'ONE_HUB' if relay else 'DIRECT'} {status} | candidates={count} | median_ms={median(times):.3f}")
        if not selected:
            continue
        for order, opt in selected.items():
            print(f"  {order}: {' + '.join(r.id for r in opt.legs)} | delivered={local_time(opt.legs[-1].delivered)} | late_vnd={opt.late}")
            if len(opt.legs) == 2:
                first, second = opt.legs
                print(f"    hub={first.destination} | available={local_time(first.delivered)} | next_load={local_time(second.start)} | first_driver_home={local_time(first.end)}")
        for key in ("driving", "overnight", "transfer", "late", "total"):
            print(f"  {key}_vnd={sum(getattr(opt, key) for opt in selected.values())}")


if __name__ == "__main__":
    main()
