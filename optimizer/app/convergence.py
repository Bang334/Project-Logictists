"""Global convergence monitoring and stop-reason coordination for fleet optimization."""

from __future__ import annotations

from dataclasses import dataclass, field
import time
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence, Tuple

StopMode = Literal["CONVERGENCE", "FIXED_CEILING"]
StopReason = Literal[
    "CONVERGED",
    "USER_STOP",
    "CANCELLED",
    "SAFETY_LIMIT",
    "PROVEN_OPTIMAL",
    "INFEASIBLE",
    "ERROR",
]

DEFAULT_CONVERGENCE_SAFETY_LIMIT_SECONDS = 3600
DEFAULT_CONVERGENCE_MIN_CYCLES = 1
DEFAULT_CONVERGENCE_PATIENCE = 3
DEFAULT_CONVERGENCE_MIN_DELTA = 0.001  # 0.1%
DEFAULT_CONVERGENCE_MAX_RESTARTS = 0
MAX_SCORE_HISTORY_POINTS = 40


@dataclass(frozen=True)
class ConvergencePolicy:
    """Resolved convergence control parameters for single-pass early-stop optimization."""

    stop_mode: StopMode
    safety_limit_seconds: float
    min_cycles: int
    patience: int
    restart_patience: int
    min_delta: float
    max_restarts: int
    bootstrap_budget_seconds: float
    cycle_budget_seconds: float
    cross_seed_budget_seconds: float
    polish_budget_seconds: float
    min_explore_seconds: float = 120.0
    patience_seconds: float = 80.0
    post_stop_refine_cap_seconds: float = 6.0


def resolve_convergence_policy(
    *,
    order_count: int,
    item_count: int,
    physical_vehicle_count: int,
    stop_mode: StopMode = "CONVERGENCE",
    requested_max_time_seconds: int = 3600,
    requested_safety_limit_seconds: Optional[int] = None,
    requested_min_cycles: Optional[int] = None,
    requested_patience: Optional[int] = None,
    requested_min_delta: Optional[float] = None,
    requested_max_restarts: Optional[int] = None,
) -> ConvergencePolicy:
    """Compute single-pass minimum exploration, wall-clock stagnation patience, and safety limits."""
    safe_orders = max(1, int(order_count))
    safe_items = max(1, int(item_count))
    safe_vehicles = max(1, int(physical_vehicle_count))
    raw_safety = (
        requested_safety_limit_seconds
        if requested_safety_limit_seconds is not None
        else requested_max_time_seconds
    )
    safety_limit = float(max(1, min(int(raw_safety), 86_400)))

    is_tiny = safe_orders <= 3 and safe_vehicles <= 2
    is_small = not is_tiny and safe_orders <= 8 and safe_items <= 40
    is_medium = not is_tiny and not is_small and safe_orders <= 30 and safe_items <= 180

    if is_tiny:
        default_min_cycles = 1
        default_patience = 2
        default_restarts = 0
        raw_min_explore = 1.2
        raw_patience_base = 1.0
        raw_bootstrap = 1.8
        raw_cycle = 1.0
        raw_cross = 0.6
        raw_polish = 0.8
    elif is_small:
        default_min_cycles = 1
        default_patience = 2
        default_restarts = 0
        raw_min_explore = 1.8
        raw_patience_base = 1.2
        raw_bootstrap = 2.5
        raw_cycle = 1.2
        raw_cross = 0.8
        raw_polish = 1.0
    elif is_medium:
        default_min_cycles = 1
        default_patience = 3
        default_restarts = 0
        raw_min_explore = 18.0
        raw_patience_base = 15.0
        raw_bootstrap = 18.0
        raw_cycle = 15.0
        raw_cross = 2.5
        raw_polish = 4.0
    elif safe_orders < 80 and safe_items < 500:
        default_min_cycles = 1
        default_patience = 3
        default_restarts = 0
        raw_min_explore = 45.0
        raw_patience_base = 36.0
        raw_bootstrap = 45.0
        raw_cycle = 36.0
        raw_cross = 4.5
        raw_polish = 6.0
    else:
        default_min_cycles = DEFAULT_CONVERGENCE_MIN_CYCLES
        default_patience = DEFAULT_CONVERGENCE_PATIENCE
        default_restarts = DEFAULT_CONVERGENCE_MAX_RESTARTS
        # Validated on rolling_500_orders_20_warehouses_30_crews Day 1 (165 orders): 120s/80s.
        raw_min_explore = 120.0
        raw_patience_base = 80.0
        raw_bootstrap = 120.0
        raw_cycle = 80.0
        raw_cross = 6.0
        raw_polish = 8.0

    min_cycles = (
        max(1, int(requested_min_cycles))
        if requested_min_cycles is not None
        else default_min_cycles
    )
    patience = (
        max(1, int(requested_patience))
        if requested_patience is not None
        else default_patience
    )
    max_restarts = (
        max(0, int(requested_max_restarts))
        if requested_max_restarts is not None
        else default_restarts
    )
    min_delta = (
        max(0.0, float(requested_min_delta))
        if requested_min_delta is not None
        else DEFAULT_CONVERGENCE_MIN_DELTA
    )

    if is_tiny or is_small:
        min_cycles = min(min_cycles, default_min_cycles)
        patience = min(patience, default_patience)
        max_restarts = min(max_restarts, 1)
        raw_patience_seconds = min(2.0, max(0.8, raw_patience_base * (patience / max(1, default_patience))))
    elif is_medium:
        min_cycles = min(min_cycles, 3)
        patience = min(patience, 6)
        raw_patience_seconds = min(45.0, max(8.0, raw_patience_base * (patience / 3.0)))
    elif safe_orders < 80 and safe_items < 500:
        raw_patience_seconds = min(100.0, max(15.0, raw_patience_base * (patience / 3.0)))
    else:
        raw_patience_seconds = max(20.0, raw_patience_base * (patience / 3.0))

    min_explore_seconds = min(raw_min_explore, max(0.5, safety_limit * 0.55))
    patience_seconds = min(raw_patience_seconds, max(0.5, safety_limit * 0.45))

    # Cap auxiliary budgets when callers pass short safety limits (e.g., unit tests).
    bootstrap_budget = min(raw_bootstrap, max(1.0, safety_limit * 0.65))
    cycle_budget = min(raw_cycle, max(0.8, safety_limit * 0.35))
    cross_budget = min(raw_cross, max(0.8, safety_limit * 0.20))
    polish_budget = min(raw_polish, max(1.0, safety_limit * 0.25))

    return ConvergencePolicy(
        stop_mode=stop_mode,
        safety_limit_seconds=safety_limit,
        min_cycles=min_cycles,
        patience=patience,
        restart_patience=max(1, min(patience, patience - 1)),
        min_delta=min_delta,
        max_restarts=max_restarts,
        bootstrap_budget_seconds=round(bootstrap_budget, 2),
        cycle_budget_seconds=round(cycle_budget, 2),
        cross_seed_budget_seconds=round(cross_budget, 2),
        polish_budget_seconds=round(polish_budget, 2),
        min_explore_seconds=round(min_explore_seconds, 2),
        patience_seconds=round(patience_seconds, 2),
        post_stop_refine_cap_seconds=min(6.0, round(polish_budget, 2)),
    )


@dataclass
class ConvergenceProgressState:
    """Mutable live progress state synchronized during single-pass convergence."""

    phase: str = "INITIALIZING"
    started_at: float = field(default_factory=time.perf_counter)
    is_single_pass: bool = True
    min_explore_sec: float = 0.0
    stagnant_sec: float = 0.0
    patience_sec: float = 0.0
    safety_limit_sec: Optional[float] = None
    active_routes: int = 0
    cycle: int = 1
    min_cycles: int = 1
    stagnant_cycles: int = 0
    patience: int = 3
    restart_count: int = 0
    max_restarts: int = 0
    best_score: Optional[int] = None
    best_operating_cost_vnd: Optional[int] = None
    served_count: int = 0
    candidate_count: int = 0
    last_improved_at: Optional[float] = None
    has_verified_solution: bool = False
    stop_reason: Optional[StopReason] = None
    score_history: List[Dict[str, Any]] = field(default_factory=list)

    def to_payload(self, *, now: Optional[float] = None) -> Dict[str, Any]:
        current = time.perf_counter() if now is None else now
        elapsed = round(max(0.0, current - self.started_at), 2)
        last_imp_elapsed = (
            round(max(0.0, self.last_improved_at - self.started_at), 2)
            if self.last_improved_at is not None
            else None
        )
        sec_ago = (
            round(max(0.0, current - self.last_improved_at), 2)
            if self.last_improved_at is not None
            else None
        )
        return {
            "phase": self.phase,
            "elapsed_sec": elapsed,
            "is_single_pass": self.is_single_pass,
            "min_explore_sec": self.min_explore_sec,
            "stagnant_sec": round(max(0.0, self.stagnant_sec), 2),
            "patience_sec": self.patience_sec,
            "safety_limit_sec": self.safety_limit_sec,
            "active_routes": self.active_routes,
            "cycle": self.cycle,
            "min_cycles": self.min_cycles,
            "stagnant_cycles": self.stagnant_cycles,
            "patience": self.patience,
            "restart_count": self.restart_count,
            "max_restarts": self.max_restarts,
            "best_score": self.best_score,
            "best_operating_cost_vnd": self.best_operating_cost_vnd,
            "served_count": self.served_count,
            "candidate_count": self.candidate_count,
            "last_improved_at": last_imp_elapsed,
            "last_improved_sec_ago": sec_ago,
            "has_verified_solution": self.has_verified_solution,
            "stop_reason": self.stop_reason,
            "score_history": list(self.score_history),
        }


@dataclass(frozen=True)
class CycleDecision:
    """Action returned by ConvergenceMonitor after observing a verified cycle."""

    action: Literal["CONTINUE", "RESTART", "STOP_CONVERGED"]
    improved_best: bool
    significant_improvement: bool


class ConvergenceMonitor:
    """Global early-stop monitor comparing verified solutions lexicographically.

    ``rank_key`` MUST follow minimizing lexicographic order where the last
    two or primary numeric cost terms can be compared consistently. We separate:
    - ``tier_key``: high-priority discrete dimensions (e.g., ``unassigned_count``,
      ``extra_order_trips``). Any improvement here resets stagnation immediately.
    - ``score``: continuous/monetary objective within the same tier (smaller is better).
      ``best_score`` tracks even tiny improvements; ``milestone_score`` resets
      ``stagnant_cycles`` only when relative improvement meets ``min_delta``.
    """

    def __init__(
        self,
        policy: ConvergencePolicy,
        *,
        clock: Callable[[], float] = time.perf_counter,
        started_at: Optional[float] = None,
    ):
        self.policy = policy
        self._clock = clock
        self.started_at = clock() if started_at is None else started_at
        self.best_tier_key: Optional[Tuple[int, ...]] = None
        self.best_score: Optional[int] = None
        self.best_tiebreak: Optional[Tuple[int, ...]] = None
        self.best_operating_cost_vnd: Optional[int] = None
        self.milestone_tier_key: Optional[Tuple[int, ...]] = None
        self.milestone_score: Optional[int] = None
        self.first_complete_at: Optional[float] = None
        self.last_significant_at: float = self.started_at
        self._live_scale: Optional[Literal["CONSTRUCTION", "SOLVER"]] = None
        self.state = ConvergenceProgressState(
            phase="INITIALIZING",
            started_at=self.started_at,
            is_single_pass=True,
            min_explore_sec=policy.min_explore_seconds,
            stagnant_sec=0.0,
            patience_sec=policy.patience_seconds,
            safety_limit_sec=policy.safety_limit_seconds,
            cycle=1,
            min_cycles=policy.min_cycles,
            patience=policy.patience,
            max_restarts=policy.max_restarts,
        )

    def _active_patience(self) -> int:
        return (
            self.policy.patience
            if self.state.restart_count == 0
            else self.policy.restart_patience
        )

    def set_phase(self, phase: str) -> None:
        self.state.phase = phase

    def mark_stop_reason(self, reason: StopReason) -> None:
        self.state.stop_reason = reason
        self.state.phase = "COMPLETED"

    def _evaluate_improvement(
        self,
        *,
        tier_key: Tuple[int, ...],
        score: int,
        safe_tie: Tuple[int, ...],
        operating_cost_vnd: Optional[int],
        served_count: int,
        active_routes: int,
        now: float,
    ) -> Tuple[bool, bool]:
        """Compare candidate lexicographically against incumbent best and milestone."""
        improved_best = False
        significant = False
        if self.best_tier_key is None or self.best_score is None:
            improved_best = True
            significant = True
        else:
            cand_full = (tier_key, score, safe_tie)
            prev_full = (self.best_tier_key, self.best_score, self.best_tiebreak or ())
            if cand_full < prev_full:
                improved_best = True
                if tier_key < self.milestone_tier_key:  # type: ignore[operator]
                    significant = True
                elif tier_key == self.milestone_tier_key and self.milestone_score is not None:
                    denom = max(1, abs(int(self.milestone_score)))
                    rel_gain = (int(self.milestone_score) - int(score)) / denom
                    if rel_gain >= self.policy.min_delta:
                        significant = True

        if improved_best:
            self.best_tier_key = tier_key
            self.best_score = int(score)
            self.best_tiebreak = safe_tie
            self.best_operating_cost_vnd = (
                int(operating_cost_vnd) if operating_cost_vnd is not None else int(score)
            )
            self.state.best_score = self.best_score
            self.state.best_operating_cost_vnd = self.best_operating_cost_vnd
            self.state.served_count = int(served_count)
            self.state.active_routes = int(active_routes)
            self.state.last_improved_at = now

        if significant:
            self.milestone_tier_key = tier_key
            self.milestone_score = int(score)
            self.last_significant_at = now
            self.state.stagnant_sec = 0.0

        return improved_best, significant

    def observe_live_best(
        self,
        *,
        tier_key: Tuple[int, ...],
        score: int,
        tiebreak: Optional[Tuple[int, ...]] = None,
        operating_cost_vnd: Optional[int] = None,
        served_count: int = 0,
        active_routes: int = 0,
        is_complete: bool = True,
        phase: str = "ALNS",
        record_history: bool = True,
    ) -> Tuple[bool, bool]:
        """Record a live global candidate emission during continuous single-pass search."""
        now = self._clock()
        scale: Literal["CONSTRUCTION", "SOLVER"] = (
            "CONSTRUCTION" if phase == "P1_CONSTRUCT" else "SOLVER"
        )
        if scale == "CONSTRUCTION" and self._live_scale == "SOLVER":
            # Never let slower Phase-1 construction evaluations poison main ALNS/ILS milestones.
            return False, False
        if scale == "SOLVER" and self._live_scale == "CONSTRUCTION":
            # Re-anchor to the authoritative ALNS/ILS objective scale once any solver worker enters search.
            self.best_tier_key = None
            self.best_score = None
            self.best_tiebreak = None
            self.milestone_tier_key = None
            self.milestone_score = None
        if scale == "SOLVER" or self._live_scale is None:
            self._live_scale = scale

        if is_complete and self.first_complete_at is None:
            self.first_complete_at = now
        if is_complete:
            self.state.has_verified_solution = True

        improved_best, significant = self._evaluate_improvement(
            tier_key=tier_key,
            score=int(score),
            safe_tie=tiebreak or (),
            operating_cost_vnd=operating_cost_vnd,
            served_count=served_count,
            active_routes=active_routes,
            now=now,
        )
        if record_history and improved_best:
            point = {
                "cycle": len(self.state.score_history) + 1,
                "elapsed_sec": round(max(0.0, now - self.started_at), 2),
                "best_score": self.state.best_score,
                "operating_cost_vnd": self.state.best_operating_cost_vnd,
                "served_count": self.state.served_count,
            }
            self.state.score_history.append(point)
            if len(self.state.score_history) > MAX_SCORE_HISTORY_POINTS:
                self.state.score_history = self.state.score_history[-MAX_SCORE_HISTORY_POINTS:]
        return improved_best, significant

    def evaluate_single_pass_tick(self) -> Literal["CONTINUE", "STOP_CONVERGED", "STOP_SAFETY_LIMIT"]:
        """Update wall-clock stagnation timer and evaluate single-pass early-stop trigger."""
        now = self._clock()
        elapsed = max(0.0, now - self.started_at)
        if self.first_complete_at is not None:
            self.state.stagnant_sec = round(max(0.0, now - self.last_significant_at), 2)
        else:
            self.state.stagnant_sec = 0.0

        safety_cutoff = max(
            1.0,
            self.policy.safety_limit_seconds - min(10.0, self.policy.safety_limit_seconds * 0.15),
        )
        if elapsed >= safety_cutoff:
            return "STOP_SAFETY_LIMIT"
        if (
            self.policy.stop_mode == "CONVERGENCE"
            and self.first_complete_at is not None
            and elapsed >= self.policy.min_explore_seconds
            and (now - self.last_significant_at) >= self.policy.patience_seconds
        ):
            return "STOP_CONVERGED"
        return "CONTINUE"

    def observe_cycle(
        self,
        *,
        has_verified_solution: bool,
        tier_key: Optional[Tuple[int, ...]] = None,
        score: Optional[int] = None,
        tiebreak: Optional[Tuple[int, ...]] = None,
        operating_cost_vnd: Optional[int] = None,
        served_count: int = 0,
        candidate_count: int = 0,
        record_cycle: bool = True,
    ) -> CycleDecision:
        now = self._clock()
        if record_cycle:
            self.state.cycle += 1
        self.state.candidate_count = max(self.state.candidate_count, int(candidate_count))

        if not has_verified_solution or tier_key is None or score is None:
            # Never advance convergence stagnation before a verified solution exists.
            return CycleDecision(
                action="CONTINUE",
                improved_best=False,
                significant_improvement=False,
            )

        self.state.has_verified_solution = True
        if self.first_complete_at is None:
            self.first_complete_at = now
        improved_best, significant = self._evaluate_improvement(
            tier_key=tier_key,
            score=int(score),
            safe_tie=tiebreak or (),
            operating_cost_vnd=operating_cost_vnd,
            served_count=served_count,
            active_routes=self.state.active_routes,
            now=now,
        )

        if significant:
            self.state.stagnant_cycles = 0
        elif record_cycle:
            self.state.stagnant_cycles += 1

        if record_cycle:
            point = {
                "cycle": self.state.cycle,
                "elapsed_sec": round(max(0.0, now - self.started_at), 2),
                "best_score": self.state.best_score,
                "operating_cost_vnd": self.state.best_operating_cost_vnd,
                "served_count": self.state.served_count,
            }
            self.state.score_history.append(point)
            if len(self.state.score_history) > MAX_SCORE_HISTORY_POINTS:
                self.state.score_history = self.state.score_history[-MAX_SCORE_HISTORY_POINTS:]

        active_patience = self._active_patience()
        self.state.patience = active_patience

        if (
            record_cycle
            and self.state.cycle >= self.policy.min_cycles
            and self.state.stagnant_cycles >= active_patience
        ):
            if self.state.restart_count < self.policy.max_restarts:
                self.state.restart_count += 1
                self.state.stagnant_cycles = 0
                self.state.patience = self._active_patience()
                return CycleDecision(
                    action="RESTART",
                    improved_best=improved_best,
                    significant_improvement=significant,
                )
            return CycleDecision(
                action="STOP_CONVERGED",
                improved_best=improved_best,
                significant_improvement=significant,
            )

        return CycleDecision(
            action="CONTINUE",
            improved_best=improved_best,
            significant_improvement=significant,
        )


def snapshot_progress_from_batch(
    *,
    monitor: ConvergenceMonitor,
    candidates: Sequence[Any],
    stop_reason: StopReason,
) -> Dict[str, Any]:
    """Build final serialized ConvergenceProgress payload after candidate selection."""
    monitor.mark_stop_reason(stop_reason)
    payload = monitor.state.to_payload()
    payload["candidate_count"] = len(candidates)
    return payload
