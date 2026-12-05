"""Candidate ordering shared by the main search and its challengers.

Search may use scalar guidance for exploration. An audited winner must retain
the confirmed business priorities: full fulfillment, avoiding split trips,
then minimizing company objective cost before route count.
"""
from collections import defaultdict
from typing import Dict, List, Set, Tuple

from .models import OptimizationSolution, OrderPair


def solution_key(
    solution: OptimizationSolution,
    orders: List[OrderPair],
    *,
    objective_first: bool = True,
) -> Tuple[int, int, int, int, float]:
    by_id = {order.id: order for order in orders}
    trips: Dict[str, Set[int]] = defaultdict(set)
    for route_index, route in enumerate(solution.routes):
        for stop in route.stops:
            if stop.stop_type == "PICKUP" and stop.order_id in by_id:
                order = by_id[stop.order_id]
                trips[order.source_order_id or order.id].add(route_index)
    score_vnd = (
        solution.company_objective_vnd
        if getattr(solution, "company_objective_vnd", None) is not None
        else solution.real_economic_cost_vnd
    )
    extra_trips = sum(max(0, len(indices) - 1) for indices in trips.values())
    if objective_first:
        return (
            len(set(solution.unassigned_orders)),
            extra_trips,
            int(score_vnd),
            len(solution.routes),
            solution.total_distance_km,
        )
    return (
        len(set(solution.unassigned_orders)),
        extra_trips,
        len(solution.routes),
        int(score_vnd),
        solution.total_distance_km,
    )
