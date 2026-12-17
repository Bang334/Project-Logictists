from collections import defaultdict
from typing import Optional, Sequence

from .models import (
    MovementPoint, OptimizedRoute, PackageAccessPath, RestBreakRecord,
    RouteTimelineSegment, ScheduledStop, SpatialValidationResult, VehicleFloor, PlacedItem,
)
from .spatial_validator import SpatialValidator


def build_route_timeline(route: OptimizedRoute) -> Optional[list[RouteTimelineSegment]]:
    """Project the final schedule, whose legacy waiting totals include en-route rest."""
    return schedule_segments(route.start_time_sec, route.end_time_sec, route.stops,
                             route.return_travel_time_sec, route.rest_breaks)


def schedule_segments(
    start_sec: int, end_sec: int, stops: Sequence[ScheduledStop],
    return_drive: int, breaks: Sequence[RestBreakRecord],
) -> Optional[list[RouteTimelineSegment]]:
    breaks_by_leg: dict[int, list[RestBreakRecord]] = defaultdict(list)
    for rest in breaks:
        breaks_by_leg[rest.leg_after_sequence].append(rest)
    timeline: list[RouteTimelineSegment] = []
    departure = start_sec
    previous_sequence = 0
    for stop in [*stops, None]:
        arrival = stop.arrival_time_sec if stop else end_sec
        drive = stop.travel_time_sec if stop else return_drive
        rests = sorted(breaks_by_leg.pop(previous_sequence, []), key=lambda rest: rest.start_time_sec)
        cursor = departure
        remaining_drive = drive

        def append(kind, start: int, end: int) -> None:
            if end > start:
                timeline.append(RouteTimelineSegment(
                    type=kind, leg_after_sequence=previous_sequence,
                    stop_sequence=stop.sequence if stop else None,
                    start_time_sec=start, end_time_sec=end,
                ))

        if departure + drive + sum(rest.duration_sec for rest in rests) > arrival or (
            stop and stop.departure_time_sec < arrival
        ):
            return None
        for rest in rests:
            if (rest.start_time_sec < cursor or rest.end_time_sec > arrival
                    or rest.end_time_sec - rest.start_time_sec != rest.duration_sec
                    or rest.duration_sec <= 0):
                return None
            gap = rest.start_time_sec - cursor
            drive_here = min(remaining_drive, gap)
            append("DRIVE", cursor, cursor + drive_here)
            append("WAIT", cursor + drive_here, rest.start_time_sec)
            append("REST_DAILY" if rest.reason == "DAILY_LIMIT" else "REST_CONTINUOUS",
                   rest.start_time_sec, rest.end_time_sec)
            remaining_drive -= drive_here
            cursor = rest.end_time_sec
        tail_gap = arrival - cursor
        if remaining_drive > tail_gap:
            return None
        append("DRIVE", cursor, cursor + remaining_drive)
        append("WAIT", cursor + remaining_drive, arrival)
        if stop:
            append("SERVICE", arrival, stop.departure_time_sec)
            departure = stop.departure_time_sec
            previous_sequence = stop.sequence
    return None if breaks_by_leg else timeline


def build_unload_paths(
    validation: SpatialValidationResult, vehicle: VehicleFloor,
    initial_placements: tuple[PlacedItem, ...] = (),
) -> list[list[PackageAccessPath]]:
    """Follow the validated unload order against the layout before each operation."""
    validator = SpatialValidator(vehicle)
    policy = validation.demo_stacking
    onboard = {item.item_id: item for item in initial_placements}
    result: list[list[PackageAccessPath]] = []
    for step in validation.step_states:
        paths: list[PackageAccessPath] = []
        for item_id in step.unload_sequence:
            target = onboard.get(item_id)
            if target is None:
                break
            ancestors = {item_id}
            support = target.support_item_id
            while support in onboard and support not in ancestors:
                ancestors.add(support)
                support = onboard[support].support_item_id
            obstacles = [item for key, item in onboard.items() if key not in ancestors]
            if any(item.support_item_id == item_id for item in obstacles):
                break
            path = validator._find_translation_path_to_door(target, obstacles)
            if not path or (target.z > 0 and (policy is None or
                    target.z + target.height_cm + policy.lift_clearance_cm > vehicle.height_cm + 1e-6)):
                break
            points = [MovementPoint(x=x, y=y, z=target.z) for x, y in path]
            if target.z > 0 and policy is not None:
                points = [points[0], *[
                    point.model_copy(update={"z": target.z + policy.lift_clearance_cm})
                    for point in points
                ]]
            paths.append(PackageAccessPath(item_id=item_id, is_clear=True, points=points))
            del onboard[item_id]
        result.append(paths if len(paths) == len(step.unload_sequence) else [])
        onboard = {item.item_id: item for item in step.placed_items}
    return result
