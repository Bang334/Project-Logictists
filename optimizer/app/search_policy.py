"""Adaptive search policy for fleet optimization.

The caller supplies a hard upper bound.  This module derives the actual
per-search budget and strategy count from the problem shape so tiny jobs do
not spend the same amount of CPU time as large dispatch batches.
"""

from dataclasses import dataclass
import math
from typing import Optional

from .models import FleetOptimizationRequest


MAX_SEARCH_BUDGET_SECONDS = 3600
DERIVED_SEARCH_BUDGET_RATIO = 0.63


def derive_search_seconds_from_ceiling(max_time_seconds: int) -> int:
    """Derive primary search budget (~63%) from ceiling, reserving ~37% for CP-SAT, Polish & Transfer."""
    caller_cap = max(1, min(int(max_time_seconds), MAX_SEARCH_BUDGET_SECONDS))
    return max(1, min(caller_cap, round(caller_cap * DERIVED_SEARCH_BUDGET_RATIO)))


@dataclass(frozen=True)
class AdaptiveSearchPolicy:
    time_budget_seconds: int
    strategy_count: int
    stagnation_seconds: float
    complexity_score: float
    routing_budget_share: float
    validation_budget_share: float
    consolidation_budget_share: float


def calculate_search_policy(
    *,
    order_count: int,
    item_count: int,
    physical_vehicle_count: int,
    virtual_vehicle_count: int,
    requested_max_time_seconds: int,
    requested_search_time_seconds: Optional[int] = None,
) -> AdaptiveSearchPolicy:
    """Return a monotonic, bounded policy for the supplied problem shape.

    ``virtual_vehicle_count`` includes service-day copies.  Physical vehicles
    are weighted more heavily because they add real assignment alternatives;
    day copies still add routing nodes but should not make a two-order job look
    like a large fleet problem.
    """
    caller_cap = max(
        1,
        min(int(requested_max_time_seconds), MAX_SEARCH_BUDGET_SECONDS),
    )
    safe_order_count = max(0, int(order_count))
    safe_item_count = max(0, int(item_count))
    safe_physical_vehicle_count = max(1, int(physical_vehicle_count))
    safe_virtual_vehicle_count = max(
        safe_physical_vehicle_count,
        int(virtual_vehicle_count),
    )

    complexity_score = (
        safe_order_count * 1.10
        + safe_item_count * 0.15
        + safe_physical_vehicle_count * 0.75
        + safe_virtual_vehicle_count * 0.10
    )

    is_tiny = (
        safe_order_count <= 2
        and safe_item_count <= 4
        and safe_physical_vehicle_count <= 2
    )
    is_small_fast = (
        not is_tiny
        and 3 <= safe_order_count <= 8
        and safe_item_count <= 40
    )
    if requested_search_time_seconds is not None:
        # An explicit UI choice is an execution contract, not merely a cap.
        # Keep the server/global hard limit while avoiding adaptive shortening.
        time_budget_seconds = min(
            caller_cap,
            max(1, int(requested_search_time_seconds)),
        )
    else:
        if is_tiny:
            desired_budget = 3
            effective_cap = caller_cap
        elif is_small_fast:
            # Small moderate-cargo batches run in-process without ProcessPool overhead.
            desired_budget = min(
                7,
                max(4, math.ceil(2.5 + safe_order_count * 0.45 + safe_item_count * 0.06)),
            )
            effective_cap = caller_cap if caller_cap < 12 else derive_search_seconds_from_ceiling(caller_cap)
        else:
            # Package-heavy and multi-resource jobs need disproportionately more
            # local-search time than tiny routing graphs. Scale the shared score
            # while reserving ~37% ceiling headroom for Cross-Seed CP-SAT, Polish & Direct benchmark.
            desired_budget = math.ceil(5 + complexity_score * 1.30)
            effective_cap = derive_search_seconds_from_ceiling(caller_cap)
        time_budget_seconds = min(effective_cap, max(1, desired_budget))
    if time_budget_seconds <= 3:
        strategy_count = 2
        desired_stagnation = 0.5
        phase_shares = (0.60, 0.25, 0.15)
    elif time_budget_seconds <= 20:
        strategy_count = 3
        desired_stagnation = 1.5
        phase_shares = (0.65, 0.20, 0.15)
    elif time_budget_seconds <= 60:
        strategy_count = 4
        phase_shares = (0.72, 0.18, 0.10)
        desired_stagnation = max(
            4.0,
            min(12.0, time_budget_seconds * phase_shares[0] * 0.20),
        )
    else:
        strategy_count = 6
        phase_shares = (0.78, 0.14, 0.08)
        desired_stagnation = max(
            12.0,
            min(24.0, time_budget_seconds * phase_shares[0] * 0.25),
        )

    stagnation_seconds = round(
        max(
            0.2,
            min(desired_stagnation, time_budget_seconds * 0.4),
        ),
        2,
    )
    return AdaptiveSearchPolicy(
        time_budget_seconds=time_budget_seconds,
        strategy_count=strategy_count,
        stagnation_seconds=stagnation_seconds,
        complexity_score=round(complexity_score, 2),
        routing_budget_share=phase_shares[0],
        validation_budget_share=phase_shares[1],
        consolidation_budget_share=phase_shares[2],
    )


def optional_safety_limit_seconds(request: FleetOptimizationRequest) -> Optional[int]:
    """Return explicit wall-clock safety limit in seconds, or None when CONVERGENCE has no ceiling."""
    raw = getattr(request, "safety_limit_seconds", None)
    if raw is not None:
        return max(1, int(raw))
    stop_mode = getattr(request, "stop_mode", "CONVERGENCE")
    legacy_max = getattr(request, "max_time_seconds", None)
    if stop_mode == "FIXED_CEILING":
        return max(1, int(legacy_max or MAX_SEARCH_BUDGET_SECONDS))
    if legacy_max is not None and int(legacy_max) < MAX_SEARCH_BUDGET_SECONDS:
        return max(1, int(legacy_max))
    return None


def effective_safety_limit_seconds(request: FleetOptimizationRequest) -> Optional[int]:
    """Return explicit wall-clock ceiling in seconds if configured, else None (uncapped)."""
    return optional_safety_limit_seconds(request)


def derive_search_policy(request: FleetOptimizationRequest) -> AdaptiveSearchPolicy:
    physical_vehicle_ids = {
        vehicle.source_vehicle_id or vehicle.id for vehicle in request.vehicles
    }
    physical_driver_ids = {
        driver.source_driver_id or driver.id for driver in request.drivers
    }
    usable_physical_resources = max(
        1,
        min(len(physical_vehicle_ids), len(physical_driver_ids)),
    )
    requested_max = effective_safety_limit_seconds(request)
    return calculate_search_policy(
        order_count=len(request.orders),
        item_count=sum(len(order.items) for order in request.orders),
        physical_vehicle_count=usable_physical_resources,
        virtual_vehicle_count=len(request.vehicles),
        requested_max_time_seconds=(
            requested_max
            if requested_max is not None
            else max(MAX_SEARCH_BUDGET_SECONDS, int(request.search_time_seconds or MAX_SEARCH_BUDGET_SECONDS))
        ),
        requested_search_time_seconds=request.search_time_seconds,
    )


class SearchProgressTracker:
    """Track objective stagnation after a fully served routing solution exists."""

    def __init__(self, stagnation_seconds: float):
        if stagnation_seconds <= 0:
            raise ValueError("stagnation_seconds must be greater than zero")
        self.stagnation_seconds = float(stagnation_seconds)
        self.best_objective: Optional[int] = None
        self.last_improvement_seconds = 0.0
        self.fully_served_seen = False

    def observe(
        self,
        *,
        objective: int,
        fully_served: bool,
        elapsed_seconds: float,
    ) -> None:
        if self.best_objective is None or objective < self.best_objective:
            self.best_objective = objective
            self.last_improvement_seconds = elapsed_seconds
        if fully_served:
            self.fully_served_seen = True

    def should_stop(self, elapsed_seconds: float) -> bool:
        return (
            self.fully_served_seen
            and self.best_objective is not None
            and elapsed_seconds - self.last_improvement_seconds
            >= self.stagnation_seconds
        )


@dataclass(frozen=True)
class AutoConvergenceThresholds:
    """Adaptive plateau-stopping thresholds scaled monotonically by order/item volume."""

    min_explore_seconds: float
    idle_seconds: float
    min_stagnation_cycles: int


def resolve_auto_convergence_thresholds(
    *,
    order_count: int,
    item_count: int,
    time_limit_seconds: float,
) -> Optional[AutoConvergenceThresholds]:
    """Return convergence stop criteria, or None for micro-budgets (< 2s)."""
    if time_limit_seconds < 2.0 or order_count <= 0:
        return None
    if order_count <= 8 and item_count <= 40:
        return AutoConvergenceThresholds(
            min_explore_seconds=min(1.0, time_limit_seconds * 0.10),
            idle_seconds=max(0.8, min(1.5, time_limit_seconds * 0.08)),
            min_stagnation_cycles=1,
        )
    if order_count <= 15 and item_count <= 80:
        return AutoConvergenceThresholds(
            min_explore_seconds=min(4.0, time_limit_seconds * 0.22),
            idle_seconds=max(2.8, min(5.5, time_limit_seconds * 0.20)),
            min_stagnation_cycles=2,
        )
    return AutoConvergenceThresholds(
        min_explore_seconds=time_limit_seconds * 0.55,
        idle_seconds=max(18.0, time_limit_seconds * 0.35),
        min_stagnation_cycles=3,
    )


def should_stop_perturbation_loop(
    thresholds: Optional[AutoConvergenceThresholds],
    *,
    has_unassigned: bool,
    perturbation: int,
    order_count: int,
    started_at: float,
    last_improved_at: float,
    now: float,
) -> bool:
    """Shared plateau-stop predicate for ILS-style perturbation loops."""
    if thresholds is None or has_unassigned:
        return False
    min_perturb = max(4, thresholds.min_stagnation_cycles * 3 + order_count // 4)
    return (
        perturbation >= min_perturb
        and now - started_at >= thresholds.min_explore_seconds
        and now - last_improved_at >= thresholds.idle_seconds
    )
