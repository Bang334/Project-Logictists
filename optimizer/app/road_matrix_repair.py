"""Shared road matrix Pareto consistency repair helper."""

from __future__ import annotations

from typing import Sequence

_DOMINANCE_EPSILON = 1e-6


def repair_pareto_dominated_matrix_pairs(
    distances_meters: list[list[int]] | list[list[float]],
    durations_seconds: list[list[int]] | list[list[float]],
) -> int:
    """Repair directed pairs (i -> j) Pareto-dominated by an intermediate path i -> k -> j.

    A pair is replaced only when routing via k is no worse in both distance and duration
    and strictly better in at least one metric, preventing extra stops from reducing total
    distance or travel time while keeping both matrices coupled to the same underlying path.
    Returns the number of relaxed matrix entries.
    """
    n = min(len(distances_meters), len(durations_seconds))
    if n < 3:
        return 0

    repairs = 0
    changed = True
    while changed:
        changed = False
        for k in range(n):
            dist_k = distances_meters[k]
            dur_k = durations_seconds[k]
            if len(dist_k) < n or len(dur_k) < n:
                continue
            for i in range(n):
                if i == k:
                    continue
                dist_i = distances_meters[i]
                dur_i = durations_seconds[i]
                if len(dist_i) < n or len(dur_i) < n:
                    continue
                d_ik = dist_i[k]
                t_ik = dur_i[k]
                if d_ik < 0 or t_ik < 0:
                    continue
                for j in range(n):
                    if j == i or j == k:
                        continue
                    d_kj = dist_k[j]
                    t_kj = dur_k[j]
                    if d_kj < 0 or t_kj < 0:
                        continue
                    via_dist = d_ik + d_kj
                    via_dur = t_ik + t_kj
                    cur_dist = dist_i[j]
                    cur_dur = dur_i[j]
                    if (
                        via_dist <= cur_dist
                        and via_dur <= cur_dur
                        and (cur_dist - via_dist > _DOMINANCE_EPSILON or cur_dur - via_dur > _DOMINANCE_EPSILON)
                    ):
                        dist_i[j] = via_dist
                        dur_i[j] = via_dur
                        changed = True
                        repairs += 1
    return repairs


def count_pareto_dominated_matrix_pairs(
    distances_meters: Sequence[Sequence[int | float]],
    durations_seconds: Sequence[Sequence[int | float]],
) -> int:
    """Count directed pairs (i != j) Pareto-dominated by at least one intermediate node k."""
    n = min(len(distances_meters), len(durations_seconds))
    count = 0
    for i in range(n):
        for j in range(n):
            if i == j:
                continue
            cur_d = distances_meters[i][j]
            cur_t = durations_seconds[i][j]
            for k in range(n):
                if k == i or k == j:
                    continue
                vd = distances_meters[i][k] + distances_meters[k][j]
                vt = durations_seconds[i][k] + durations_seconds[k][j]
                if vd <= cur_d and vt <= cur_t and (cur_d - vd > _DOMINANCE_EPSILON or cur_t - vt > _DOMINANCE_EPSILON):
                    count += 1
                    break
    return count
