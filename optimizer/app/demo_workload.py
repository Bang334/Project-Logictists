"""Compare driver workloads in verified proposals for the schedule demo."""

from collections import defaultdict
from dataclasses import dataclass
from typing import Any, Sequence

from .models import FleetOptimizationRequest, FleetOptimizationResponse


DEMO_BALANCE_COST_INCREASE_PERCENT = 5


@dataclass(frozen=True)
class DemoWorkload:
    peak_driving_sec: int
    p90_driving_sec: int
    delivered_p90_sec: int
    covered_items: frozenset[tuple[str, str]]
    late_orders: int
    late_sec: int

    @property
    def balance_key(self) -> tuple[int, int, int]:
        return self.peak_driving_sec, self.p90_driving_sec, self.delivered_p90_sec


def measure_demo_workload(
    request: FleetOptimizationRequest, plan: FleetOptimizationResponse,
) -> DemoWorkload | None:
    from .schedule_demo_transfers import strip_transfer_item_suffix

    drivers = {driver.id: driver.source_driver_id or driver.id for driver in request.drivers}
    driving = dict.fromkeys(drivers.values(), 0)
    for driver in request.drivers:
        driver_id = drivers[driver.id]
        driving[driver_id] = max(driving[driver_id], driver.initial_weekly_driving_sec)

    orders = {order.id: order for order in request.orders}
    covered_items: set[tuple[str, str]] = set()
    delivered_at: dict[str, int] = defaultdict(int)
    service_at: dict[str, int] = defaultdict(int)
    latest_service: dict[str, int] = {}
    for route in plan.routes:
        if route.driver_id is None:
            return None
        driver_id = drivers.get(route.driver_id, route.driver_id)
        if driver_id not in driving:
            return None
        driving[driver_id] += route.total_driving_sec
        for stop in route.stops:
            allocation_id = stop.allocation_id or ""
            if stop.stop_type != "DELIVERY" or allocation_id.endswith("::transfer:in"):
                continue
            order = orders.get(stop.order_id or "") or orders.get(
                allocation_id.split("::split:", 1)[0].split("::transfer:", 1)[0]
            )
            if order is None or not stop.items_unloaded:
                return None
            order_id = order.source_order_id or order.id
            covered_items.update((order_id, strip_transfer_item_suffix(item_id)) for item_id in stop.items_unloaded)
            delivered_at[order_id] = max(delivered_at[order_id], stop.departure_time_sec)
            service_at[order_id] = max(service_at[order_id], stop.arrival_time_sec)
            latest_service[order_id] = order.delivery_window_end_sec

    if not driving or not delivered_at:
        return None
    delays = [max(0, at - latest_service[order_id]) for order_id, at in service_at.items()]
    driving_times = sorted(driving.values())
    delivery_times = sorted(delivered_at.values())
    return DemoWorkload(
        peak_driving_sec=driving_times[-1],
        p90_driving_sec=driving_times[(9 * len(driving_times) + 9) // 10 - 1],
        delivered_p90_sec=delivery_times[(9 * len(delivery_times) + 9) // 10 - 1],
        covered_items=frozenset(covered_items),
        late_orders=sum(delay > 0 for delay in delays),
        late_sec=sum(delays),
    )


def economy_demo_plan_index(
    plans: Sequence[tuple[FleetOptimizationResponse, DemoWorkload | None]],
) -> int | None:
    """Pick the lowest-cost plan among candidates with best coverage and lateness."""
    best: int | None = None
    best_key: tuple[int, int, int, int, int] | None = None
    for index, (plan, workload) in enumerate(plans):
        if workload is None:
            continue
        key = (
            -len(workload.covered_items),
            workload.late_orders,
            workload.late_sec,
            plan.total_cost_vnd,
            index,
        )
        if best_key is None or key < best_key:
            best = index
            best_key = key
    return best


def balanced_demo_plan_index(
    plans: Sequence[tuple[FleetOptimizationResponse, DemoWorkload | None]],
    reference_index: int | None = None,
) -> int | None:
    """Compare all other plans against the economy reference plan."""
    if not plans:
        return None
    if reference_index is None:
        reference_index = economy_demo_plan_index(plans)
    if reference_index is None or not (0 <= reference_index < len(plans)):
        return None
    reference, baseline = plans[reference_index]
    if baseline is None:
        return None
    best = None
    best_key = (*baseline.balance_key, reference.total_cost_vnd)
    for index, (plan, workload) in enumerate(plans):
        if (
            index == reference_index
            or workload is None
            or workload.covered_items != baseline.covered_items
            or workload.late_orders > baseline.late_orders
            or workload.late_sec > baseline.late_sec
            or 100 * plan.total_cost_vnd > (100 + DEMO_BALANCE_COST_INCREASE_PERCENT) * reference.total_cost_vnd
            or workload.peak_driving_sec > baseline.peak_driving_sec
            or workload.p90_driving_sec > baseline.p90_driving_sec
            or workload.balance_key[:2] >= baseline.balance_key[:2]
        ):
            continue
        gain_sec = (
            (baseline.peak_driving_sec - workload.peak_driving_sec)
            + (baseline.p90_driving_sec - workload.p90_driving_sec)
        )
        if baseline.peak_driving_sec > 3600 and gain_sec < 300:
            continue
        key = (*workload.balance_key, plan.total_cost_vnd)
        if key < best_key:
            best = index
            best_key = key
    return best


def keep_balanced_demo_plan(
    request: FleetOptimizationRequest, plans: Sequence[FleetOptimizationResponse], limit: int,
) -> list[int]:
    indexes = list(range(min(len(plans), limit)))
    if limit < 2 or len(plans) <= limit:
        return indexes
    measured = [(plan, measure_demo_workload(request, plan)) for plan in plans]
    economy = economy_demo_plan_index(measured)
    best = balanced_demo_plan_index(measured, reference_index=economy)
    if economy is not None and economy not in indexes:
        indexes[-1] = economy
    if best is not None and best not in indexes:
        slot = len(indexes) - 2 if indexes[-1] == economy and len(indexes) >= 2 else len(indexes) - 1
        indexes[slot] = best
    return indexes


def annotate_batch_candidates(
    request: FleetOptimizationRequest,
    candidates: Sequence[Any],
) -> list[Any]:
    """Attach workload metrics, comparison roles, and apply requested planning_mode order."""
    items = list(candidates)
    if not items:
        return items
    workloads = [(c.result, measure_demo_workload(request, c.result)) for c in items]
    economy_idx = economy_demo_plan_index(workloads)
    balanced_idx = balanced_demo_plan_index(workloads, reference_index=economy_idx)
    annotated: list[Any] = []
    for idx, (cand, (_, wl)) in enumerate(zip(items, workloads)):
        role = "ECONOMY" if idx == economy_idx else ("BALANCED" if idx == balanced_idx else None)
        annotated.append(cand.model_copy(update={
            "comparison_role": role,
            "peak_driving_sec": wl.peak_driving_sec if wl else None,
            "p90_driving_sec": wl.p90_driving_sec if wl else None,
            "delivered_p90_sec": wl.delivered_p90_sec if wl else None,
        }))
    prefer_balanced = getattr(request, "planning_mode", "ECONOMY") == "BALANCED"
    rolling = request.rolling_next_dispatch_sec is not None
    order = list(range(len(annotated)))
    if rolling:
        def rolling_rank(index: int) -> tuple[int, int, int, int]:
            candidate = annotated[index]
            result = candidate.result
            return (
                len(result.unassigned_orders),
                candidate.solver_objective + (result.deferred_late_penalty_estimate_vnd or 0),
                result.total_cost_vnd,
                len(result.routes),
            )

        order.sort(key=rolling_rank)
        if (prefer_balanced and balanced_idx is not None
                and rolling_rank(balanced_idx)[0] == rolling_rank(order[0])[0]):
            order.remove(balanced_idx)
            order.insert(0, balanced_idx)
    elif prefer_balanced and balanced_idx is not None:
        order = [balanced_idx]
        if economy_idx is not None and economy_idx != balanced_idx:
            order.append(economy_idx)
        order.extend(i for i in range(len(annotated)) if i not in set(order))

    return [
        annotated[src_i].model_copy(update={"rank": rank, "is_best_found": rank == 1})
        for rank, src_i in enumerate(order, start=1)
    ]
