"""Optimal Driver-to-Vehicle Matching Module using Hungarian Algorithm (Scipy linear_sum_assignment).

Replaces slow O(N!) itertools.permutations with exact O(V^3) bipartite matching in <1ms,
guaranteeing lowest total driver wage cost while strictly adhering to Vietnamese driver license classes (2024 Law effective 01/01/2025 + legacy valid licenses):
- B (legacy B2): Payload <= 3,500 kg
- C1: Payload <= 7,500 kg & B/B2
- C: Heavy rigid truck (> 7,500 kg) & C1, B/B2
- CE (legacy FC): Tractor-trailer / Container & C, C1, B/B2
"""

from typing import Dict, List, Optional, Tuple
import numpy as np
from scipy.optimize import linear_sum_assignment

from .interprovincial import (
    driver_driving_history,
    calendar_week_origin,
    max_calendar_driving_seconds,
    is_driver_compatible_with_vehicle,
    is_driver_eligible_for_route_end,
    is_rest_policy_enabled,
    route_driving_reservation,
)
from .models import (
    DriverOption,
    FleetOptimizationRequest,
    FleetVehicle,
    OptimizedRoute,
    can_driver_drive_vehicle,
)
from .route_costing import calculate_driver_cost

INF_PENALTY = 10**15


class DriverMatcher:
    def __init__(self, request: FleetOptimizationRequest):
        self.request = request
        self.vehicle_by_id: Dict[str, FleetVehicle] = {v.id: v for v in request.vehicles}
        self.driver_by_id: Dict[str, DriverOption] = {d.id: d for d in request.drivers}

    def assign_drivers_to_routes(self, routes: List[OptimizedRoute]) -> List[OptimizedRoute]:
        """Assigns the lowest-wage legal drivers to all optimized routes using Min-Cost Bipartite Matching."""
        if not routes or not self.request.drivers:
            return routes

        rest_policy = getattr(self.request.policy, "driving_rest_policy", None)
        rest_enabled = is_rest_policy_enabled(rest_policy)
        min_inter_trip_rest = (
            int(getattr(rest_policy, "min_inter_trip_rest_sec", 0) or 0)
            if rest_enabled
            else 0
        )
        max_weekly_driving = (
            int(getattr(rest_policy, "max_weekly_driving_sec", 0) or 0)
            if rest_enabled and getattr(rest_policy, "max_weekly_driving_sec", None) is not None
            else None
        )
        driver_intervals_by_phys: Dict[str, List[Tuple[int, int]]] = {}
        reservations_by_driver: dict[str, list[tuple[int, int, int]]] = {}
        origin = calendar_week_origin(self.request.drivers)
        driving_by_driver = driver_driving_history(self.request.drivers) if max_weekly_driving is not None else {}

        # Group routes and drivers by service_day_index
        day_indices = sorted({r.service_day_index for r in routes})

        for day in day_indices:
            day_routes = [r for r in routes if r.service_day_index == day]
            day_drivers = [d for d in self.request.drivers if d.service_day_index == day]

            if not day_routes:
                continue

            num_routes = len(day_routes)
            num_drivers = len(day_drivers)

            if num_drivers < num_routes:
                raise ValueError(
                    f"Không đủ tài xế ngày {day}: cần {num_routes}, có {num_drivers}."
                )

            # Build cost matrix: rows = routes, cols = drivers
            cost_matrix = np.full((num_routes, num_drivers), INF_PENALTY, dtype=np.int64)

            for r_idx, route in enumerate(day_routes):
                veh = self.vehicle_by_id.get(route.route_id or route.vehicle_id)
                veh_type = (veh.vehicle_type or veh.model or "") if veh else ""
                payload = veh.payload_limit_kg if veh else 0.0
                r_start = int(getattr(route, "start_time_sec", 0) or 0)
                r_end = int(getattr(route, "end_time_sec", 0) or 0)
                r_drive, reservation = route_driving_reservation(route) if max_weekly_driving is not None else ([], None)

                for d_idx, driver in enumerate(day_drivers):
                    if veh is not None:
                        if not is_driver_compatible_with_vehicle(driver, veh):
                            continue
                    elif not can_driver_drive_vehicle(driver.license_class, payload, veh_type):
                        continue
                    if not is_driver_eligible_for_route_end(driver, r_end):
                        continue

                    phys_drv = driver.source_driver_id or driver.id
                    has_cross_day_conflict = any(
                        r_start < p_end + min_inter_trip_rest
                        and p_start < r_end + min_inter_trip_rest
                        for p_start, p_end in driver_intervals_by_phys.get(phys_drv, ())
                    )
                    if has_cross_day_conflict:
                        continue
                    if max_weekly_driving is not None and (
                        max_calendar_driving_seconds(
                            driving_by_driver.get(phys_drv, []) + r_drive, origin,
                            reservations_by_driver.get(phys_drv, []) + ([reservation] if reservation else []),
                        )
                        > max_weekly_driving
                    ):
                        continue

                    # Calculate total wage for this route
                    total_wage, _, _ = calculate_driver_cost(
                        self.request,
                        driver,
                        route.total_duration_minutes,
                        route.total_distance_km,
                    )
                    cost_matrix[r_idx, d_idx] = total_wage

            # Solve optimal matching in O(V^3) (< 1ms)
            row_ind, col_ind = linear_sum_assignment(cost_matrix)
            if len(row_ind) != num_routes or any(
                cost_matrix[row_index, column_index] >= INF_PENALTY
                for row_index, column_index in zip(row_ind, col_ind)
            ):
                raise ValueError(
                    f"Không có ghép tài xế–xe hợp lệ theo hạng bằng cho ngày {day}."
                )

            for r_i, d_j in zip(row_ind, col_ind):
                assigned_driver = day_drivers[d_j]
                route = day_routes[r_i]
                phys_drv = assigned_driver.source_driver_id or assigned_driver.id
                driver_intervals_by_phys.setdefault(phys_drv, []).append(
                    (
                        int(getattr(route, "start_time_sec", 0) or 0),
                        int(getattr(route, "end_time_sec", 0) or 0),
                    )
                )
                if max_weekly_driving is not None:
                    drives, reservation = route_driving_reservation(route)
                    driving_by_driver.setdefault(phys_drv, []).extend(drives)
                    if reservation is not None:
                        reservations_by_driver.setdefault(phys_drv, []).append(reservation)

                route.driver_id = assigned_driver.source_driver_id or assigned_driver.id
                route.driver_name = assigned_driver.full_name
                route.driver_license_class = assigned_driver.license_class

                # Update route cost breakdown with assigned driver's specific wage
                if route.cost:
                    total_pay, fixed_alloc, trip_pay = calculate_driver_cost(
                        self.request,
                        assigned_driver,
                        route.total_duration_minutes,
                        route.total_distance_km,
                    )
                    old_driver_total = route.cost.driver_fixed_salary_allocation_vnd + route.cost.driver_trip_pay_vnd
                    route.cost.driver_fixed_salary_allocation_vnd = fixed_alloc
                    route.cost.driver_trip_pay_vnd = trip_pay
                    route.cost.total_cost_vnd += (total_pay - old_driver_total)

        return routes
