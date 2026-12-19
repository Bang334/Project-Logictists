import time
from collections import deque
from dataclasses import dataclass, field
from typing import Callable, Dict, Iterable, Iterator, List, Optional, Set, Tuple

from .models import (
    CargoItem,
    FloorState,
    MovementPoint,
    PackageAccessPath,
    PlacedItem,
    SpatialValidationResult,
    StopAction,
    VehicleFloor,
)
from .packing_rules import (
    build_floor_balance_context,
    build_weight_balance_metrics,
    is_floor_rotation_locked,
    resolve_can_rotate,
    score_candidate_balance_and_fragility,
    score_candidate_balance_and_fragility_ctx,
)
from .spatial_cache import split_independent_stop_cycles

_ORIGINAL_SCORE_BALANCE_FN = score_candidate_balance_and_fragility


_GEOMETRY_TOLERANCE_CM = 0.01
_DEFAULT_MAX_SEARCH_NODES = 20_000
_MAX_LAYOUTS_PER_STOP = 32


@dataclass(frozen=True)
class _StepSnapshot:
    """Lightweight floor layout after one stop.

    Building a full FloorState includes an access-path search for every
    package, so it is deferred until the search has produced its final answer.
    """

    stop_index: int
    placed_items: Tuple[PlacedItem, ...]
    unload_sequence: Tuple[str, ...] = ()


@dataclass
class _SearchFailure:
    depth: Tuple[int, int]
    violation_code: str
    violation_scenario: Optional[str]
    error_message: str
    max_weight_kg: float
    max_area_cm2: float
    step_states: List[_StepSnapshot]


@dataclass
class _SearchContext:
    max_nodes: int
    visited_nodes: int = 0
    limit_reached: bool = False
    branch_cap_reached: bool = False
    best_failure: Optional[_SearchFailure] = None
    max_time_seconds: float = 6.0
    start_time: float = field(default_factory=time.monotonic)
    # Packages with the same class are physically interchangeable for the rest
    # of the plan (same order, footprint, height, weight and unload step).
    item_class_by_id: Dict[str, Tuple[object, ...]] = field(default_factory=dict)
    cargo_kind_by_id: Dict[str, str] = field(default_factory=dict)
    future_max_unload_by_stop: Tuple[Optional[int], ...] = field(default_factory=tuple)
    future_pickup_count_by_stop: Tuple[int, ...] = field(default_factory=tuple)

    def consume_node(self) -> bool:
        if self.visited_nodes >= self.max_nodes:
            self.limit_reached = True
            return False
        if (self.visited_nodes & 7 == 0) and (time.monotonic() - self.start_time) >= self.max_time_seconds:
            self.limit_reached = True
            return False
        self.visited_nodes += 1
        return True

    def record_failure(self, failure: _SearchFailure) -> None:
        if self.best_failure is None or failure.depth > self.best_failure.depth:
            self.best_failure = failure


class SpatialValidator:
    """Validate dynamic, non-stacking floor layouts for a complete stop sequence.

    The validator searches alternative orthogonal layouts instead of accepting the
    first input-order placement. Cargo already on board is never moved. Every new
    placement must be reachable from the rear door and must preserve the unload
    path of every package scheduled for an earlier delivery.
    """

    def __init__(
        self,
        vehicle: VehicleFloor,
        max_search_nodes: int = _DEFAULT_MAX_SEARCH_NODES,
        max_time_seconds: float = 6.0,
    ):
        if max_search_nodes <= 0:
            raise ValueError("max_search_nodes must be greater than zero")
        self.vehicle = vehicle
        self.floor_length = vehicle.length_cm
        self.floor_width = vehicle.width_cm
        self.floor_height = vehicle.height_cm
        self.door_width: Optional[float] = (
            float(vehicle.door_width_cm)
            if getattr(vehicle, "door_width_cm", None) is not None
            else None
        )
        self.payload_limit = vehicle.payload_limit_kg
        self.total_floor_area = self.floor_length * self.floor_width
        self.max_search_nodes = max_search_nodes
        self.max_time_seconds = max_time_seconds

    def is_overlap(
        self,
        x1: float,
        y1: float,
        l1: float,
        w1: float,
        x2: float,
        y2: float,
        l2: float,
        w2: float,
    ) -> bool:
        """Return whether two floor rectangles overlap, allowing edge contact."""
        return not (
            x1 + l1 <= x2 + _GEOMETRY_TOLERANCE_CM
            or x2 + l2 <= x1 + _GEOMETRY_TOLERANCE_CM
            or y1 + w1 <= y2 + _GEOMETRY_TOLERANCE_CM
            or y2 + w2 <= y1 + _GEOMETRY_TOLERANCE_CM
        )

    def is_path_to_door_clear(
        self,
        target_item: PlacedItem,
        other_items: List[PlacedItem],
        *,
        has_time: Optional[Callable[[], bool]] = None,
    ) -> Tuple[bool, Optional[str]]:
        """Check whether a package can translate through free floor space to the rear door.

        The package keeps its current orientation, but its path may contain both
        longitudinal and lateral segments. Other packages remain fixed.
        An interrupted search returns an unverified path without a blocker ID.
        """
        obstacles = [
            item for item in other_items if item.item_id != target_item.item_id
        ]
        path = self._find_translation_path_to_door(target_item, obstacles, has_time=has_time)
        if has_time is not None and not has_time():
            return False, None
        if path is not None:
            return True, None

        direct_blocker = self._first_straight_path_blocker(target_item, obstacles)
        if direct_blocker is not None:
            return False, direct_blocker.item_id
        return False, obstacles[0].item_id if obstacles else None

    @staticmethod
    def _rect_overlaps_bounds(
        x: float,
        y: float,
        length: float,
        width: float,
        obs_bounds: List[Tuple[float, float, float, float]],
    ) -> bool:
        x_end = x + length
        y_end = y + width
        x_tol = x + _GEOMETRY_TOLERANCE_CM
        y_tol = y + _GEOMETRY_TOLERANCE_CM
        for ox_tol, ox_end, oy_tol, oy_end in obs_bounds:
            if x_end > ox_tol and ox_end > x_tol and y_end > oy_tol and oy_end > y_tol:
                return True
        return False

    def _find_translation_path_to_door(
        self,
        target_item: PlacedItem,
        obstacles: List[PlacedItem],
        *,
        has_time: Optional[Callable[[], bool]] = None,
    ) -> Optional[List[Tuple[float, float]]]:
        """Find an axis-aligned translation path in package configuration space."""
        if has_time is not None and not has_time():
            return None
        tl = target_item.length_cm
        tw = target_item.width_cm
        max_x = self.floor_length - tl
        max_y = self.floor_width - tw
        start = (
            self._normalize_coordinate(target_item.x),
            self._normalize_coordinate(target_item.y),
        )
        if (
            max_x < -_GEOMETRY_TOLERANCE_CM
            or max_y < -_GEOMETRY_TOLERANCE_CM
            or start[0] < -_GEOMETRY_TOLERANCE_CM
            or start[1] < -_GEOMETRY_TOLERANCE_CM
            or start[0] > max_x + _GEOMETRY_TOLERANCE_CM
            or start[1] > max_y + _GEOMETRY_TOLERANCE_CM
        ):
            return None

        max_x = self._normalize_coordinate(max_x)
        max_y = self._normalize_coordinate(max_y)
        if self._first_straight_path_blocker(target_item, obstacles) is None:
            return [start, (max_x, start[1])]

        obs_bounds = [
            (
                o.x + _GEOMETRY_TOLERANCE_CM,
                o.x + o.length_cm,
                o.y + _GEOMETRY_TOLERANCE_CM,
                o.y + o.width_cm,
            )
            for o in obstacles
        ]
        x_values = self._movement_axis_values(
            start[0],
            max_x,
            (
                coordinate
                for obstacle in obstacles
                for coordinate in (
                    obstacle.x - tl,
                    obstacle.x + obstacle.length_cm,
                )
            ),
        )
        y_values = self._movement_axis_values(
            start[1],
            max_y,
            (
                coordinate
                for obstacle in obstacles
                for coordinate in (
                    obstacle.y - tw,
                    obstacle.y + obstacle.width_cm,
                )
            ),
        )
        x_index = {value: index for index, value in enumerate(x_values)}
        y_index = {value: index for index, value in enumerate(y_values)}
        start_node = (x_index[start[0]], y_index[start[1]])

        valid_nodes: Dict[Tuple[int, int], bool] = {}

        def is_valid_node(node: Tuple[int, int]) -> bool:
            cached = valid_nodes.get(node)
            if cached is not None:
                return cached
            valid = not self._rect_overlaps_bounds(
                x_values[node[0]],
                y_values[node[1]],
                tl,
                tw,
                obs_bounds,
            )
            valid_nodes[node] = valid
            return valid

        if not is_valid_node(start_node):
            return None

        frontier = deque([start_node])
        previous: Dict[Tuple[int, int], Optional[Tuple[int, int]]] = {
            start_node: None
        }
        goal: Optional[Tuple[int, int]] = None
        while frontier:
            if has_time is not None and not has_time():
                return None
            node = frontier.popleft()
            if node[0] == len(x_values) - 1:
                goal = node
                break

            for neighbor in self._movement_neighbors(node, x_values, y_values):
                if neighbor in previous or not is_valid_node(neighbor):
                    continue
                start_point = (x_values[node[0]], y_values[node[1]])
                end_point = (x_values[neighbor[0]], y_values[neighbor[1]])
                if not self._translation_segment_is_clear(
                    target_item,
                    start_point,
                    end_point,
                    obstacles,
                    obs_bounds=obs_bounds,
                ):
                    continue
                previous[neighbor] = node
                frontier.append(neighbor)

        if goal is None:
            return None

        reversed_path: List[Tuple[float, float]] = []
        cursor: Optional[Tuple[int, int]] = goal
        while cursor is not None:
            reversed_path.append((x_values[cursor[0]], y_values[cursor[1]]))
            cursor = previous[cursor]
        return self._compress_translation_path(list(reversed(reversed_path)))

    def _compress_translation_path(
        self,
        path: List[Tuple[float, float]],
    ) -> List[Tuple[float, float]]:
        """Keep only endpoints and actual turns from the grid-search path."""
        if len(path) <= 2:
            return path
        compressed = [path[0]]
        for index in range(1, len(path) - 1):
            previous = path[index - 1]
            current = path[index]
            following = path[index + 1]
            same_horizontal_segment = (
                abs(previous[1] - current[1]) <= _GEOMETRY_TOLERANCE_CM
                and abs(current[1] - following[1]) <= _GEOMETRY_TOLERANCE_CM
            )
            same_vertical_segment = (
                abs(previous[0] - current[0]) <= _GEOMETRY_TOLERANCE_CM
                and abs(current[0] - following[0]) <= _GEOMETRY_TOLERANCE_CM
            )
            if not same_horizontal_segment and not same_vertical_segment:
                compressed.append(current)
        compressed.append(path[-1])
        return compressed

    def _first_straight_path_blocker(
        self,
        target_item: PlacedItem,
        obstacles: List[PlacedItem],
    ) -> Optional[PlacedItem]:
        for other in obstacles:
            if self._blocks_straight_path(target_item, other):
                return other
        return None

    def _movement_axis_values(
        self,
        start: float,
        maximum: float,
        critical_values: Iterable[float],
    ) -> List[float]:
        values = {0.0, start, maximum}
        for value in critical_values:
            if -_GEOMETRY_TOLERANCE_CM <= value <= maximum + _GEOMETRY_TOLERANCE_CM:
                clamped = min(max(value, 0.0), maximum)
                values.add(self._normalize_coordinate(clamped))
        return sorted(values)

    def _movement_neighbors(
        self,
        node: Tuple[int, int],
        x_values: List[float],
        y_values: List[float],
    ) -> Iterator[Tuple[int, int]]:
        x_index, y_index = node
        if x_index > 0:
            yield x_index - 1, y_index
        if x_index + 1 < len(x_values):
            yield x_index + 1, y_index
        if y_index > 0:
            yield x_index, y_index - 1
        if y_index + 1 < len(y_values):
            yield x_index, y_index + 1

    def _translation_segment_is_clear(
        self,
        target_item: PlacedItem,
        start: Tuple[float, float],
        end: Tuple[float, float],
        obstacles: List[PlacedItem],
        *,
        obs_bounds: Optional[List[Tuple[float, float, float, float]]] = None,
    ) -> bool:
        if abs(start[1] - end[1]) <= _GEOMETRY_TOLERANCE_CM:
            swept_x = min(start[0], end[0])
            swept_y = start[1]
            swept_length = abs(end[0] - start[0]) + target_item.length_cm
            swept_width = target_item.width_cm
        elif abs(start[0] - end[0]) <= _GEOMETRY_TOLERANCE_CM:
            swept_x = start[0]
            swept_y = min(start[1], end[1])
            swept_length = target_item.length_cm
            swept_width = abs(end[1] - start[1]) + target_item.width_cm
        else:
            return False

        if obs_bounds is not None:
            return not self._rect_overlaps_bounds(
                swept_x, swept_y, swept_length, swept_width, obs_bounds
            )

        return not any(
            self.is_overlap(
                swept_x,
                swept_y,
                swept_length,
                swept_width,
                obstacle.x,
                obstacle.y,
                obstacle.length_cm,
                obstacle.width_cm,
            )
            for obstacle in obstacles
        )

    def find_placement_position(
        self,
        item: CargoItem,
        current_placed: List[PlacedItem],
    ) -> Optional[Tuple[float, float, float, float]]:
        """Find the first reachable candidate while preserving the public API.

        Full delivery-aware search is performed by :meth:`validate_plan`, where
        the complete stop sequence is available.
        """
        for candidate in self._candidate_placements(item, current_placed):
            x, y, length, width = candidate
            placed = self._to_placed_item(item, candidate)
            path_clear, _ = self.is_path_to_door_clear(placed, current_placed)
            if path_clear:
                return x, y, length, width
        return None

    def validate_plan(self, stops: List[StopAction]) -> SpatialValidationResult:
        """Search and validate a fixed pickup/delivery sequence step by step.

        Once the vehicle is empty, later cargo cannot constrain any earlier
        placement.  Validate those independent load cycles separately so the
        delivery rank and search branching of a future cycle cannot create a
        false negative in a completed cycle.
        """
        validation_started_at = time.monotonic()
        cycles = self._split_independent_load_cycles(stops)
        if len(cycles) <= 1:
            return self._validate_load_cycle(
                stops,
                max_time_seconds=self.max_time_seconds,
            )

        step_states: List[FloorState] = []
        max_weight = 0.0
        max_area = 0.0
        step_offset = 0
        for cycle in cycles:
            remaining_time = max(
                0.0,
                self.max_time_seconds
                - (time.monotonic() - validation_started_at),
            )
            result = self._validate_load_cycle(
                cycle,
                max_time_seconds=remaining_time,
            )
            adjusted_states = [
                state.model_copy(
                    update={"step_index": state.step_index + step_offset}
                )
                for state in result.step_states
            ]
            max_weight = max(max_weight, result.max_weight_kg)
            max_area = max(max_area, result.max_area_cm2)
            if not result.is_valid:
                return result.model_copy(
                    update={
                        "max_weight_kg": max_weight,
                        "max_area_cm2": max_area,
                        "step_states": step_states + adjusted_states,
                    }
                )
            step_states.extend(adjusted_states)
            step_offset += len(cycle)

        return SpatialValidationResult(
            is_valid=True,
            max_weight_kg=max_weight,
            max_area_cm2=max_area,
            step_states=step_states,
        )

    def _split_independent_load_cycles(
        self, stops: List[StopAction]
    ) -> List[List[StopAction]]:
        """Split only at proven empty-vehicle boundaries.

        If the declarations contain a missing unload or duplicate load, keep
        the plan intact so the normal validator reports the original contract
        violation instead of accidentally hiding it behind segmentation.
        """
        return split_independent_stop_cycles(stops)

    def _validate_load_cycle(
        self,
        stops: List[StopAction],
        *,
        max_time_seconds: Optional[float] = None,
    ) -> SpatialValidationResult:
        """Validate one continuous interval during which cargo is on board."""
        unload_step_by_item = self._build_unload_steps(stops)
        future_max_unload: List[Optional[int]] = []
        future_pickups: List[int] = []
        for idx in range(len(stops)):
            future_steps = [
                unload_step_by_item[it.id]
                for s in stops[idx + 1 :]
                for it in s.items_to_load
                if it.id in unload_step_by_item
            ]
            future_max_unload.append(max(future_steps, default=None))
            future_pickups.append(
                sum(len(s.items_to_load) for s in stops[idx + 1 :])
            )
        cargo_kind_by_id = {
            it.id: it.cargo_kind
            for s in stops
            for it in s.items_to_load
        }
        context = _SearchContext(
            max_nodes=self.max_search_nodes,
            max_time_seconds=(
                self.max_time_seconds
                if max_time_seconds is None
                else max(0.0, max_time_seconds)
            ),
            item_class_by_id=self._build_item_classes(stops, unload_step_by_item),
            cargo_kind_by_id=cargo_kind_by_id,
            future_max_unload_by_stop=tuple(future_max_unload),
            future_pickup_count_by_stop=tuple(future_pickups),
        )
        failed_states: Set[Tuple[int, Tuple[Tuple[object, ...], ...]]] = set()

        solution = self._search_stops(
            stops=stops,
            stop_index=0,
            current_items={},
            unload_step_by_item=unload_step_by_item,
            step_states=[],
            max_weight=0.0,
            max_area=0.0,
            context=context,
            failed_states=failed_states,
        )
        if solution is not None:
            snapshots, max_weight, max_area = solution
            floor_states = self._build_floor_states(stops, snapshots)
            max_lat_imb = max(
                (
                    s.weight_balance.lateral_imbalance_percent
                    for s in floor_states
                    if s.weight_balance and s.weight_balance.total_weight_kg > 0
                ),
                default=0.0,
            )
            return SpatialValidationResult(
                is_valid=True,
                max_weight_kg=round(max_weight, 3),
                max_area_cm2=max_area,
                max_lateral_imbalance_percent=max_lat_imb,
                step_states=floor_states,
            )

        if context.limit_reached or context.branch_cap_reached:
            failure = context.best_failure
            return SpatialValidationResult(
                is_valid=False,
                violation_code="PLACEMENT_SEARCH_LIMIT_REACHED",
                error_message=(
                    "Đã đạt giới hạn tìm kiếm bố trí trước khi xác minh được phương án; "
                    "không kết luận chuyến bất khả thi."
                ),
                max_weight_kg=failure.max_weight_kg if failure else 0.0,
                max_area_cm2=failure.max_area_cm2 if failure else 0.0,
                step_states=(
                    self._build_floor_states(stops, failure.step_states)
                    if failure
                    else []
                ),
            )

        failure = context.best_failure
        if failure is None:
            return SpatialValidationResult(
                is_valid=False,
                violation_code="NO_FEASIBLE_LAYOUT",
                error_message="Không tìm được bố trí xếp/dỡ hợp lệ cho chuỗi điểm dừng.",
            )
        return SpatialValidationResult(
            is_valid=False,
            violation_code=failure.violation_code,
            violation_scenario=failure.violation_scenario,
            error_message=failure.error_message,
            max_weight_kg=failure.max_weight_kg,
            max_area_cm2=failure.max_area_cm2,
            step_states=self._build_floor_states(stops, failure.step_states),
        )

    def _build_floor_states(
        self,
        stops: List[StopAction],
        snapshots: List[_StepSnapshot],
    ) -> List[FloorState]:
        floor_states: List[FloorState] = []
        for snapshot in snapshots:
            stop = stops[snapshot.stop_index]
            placed_by_id = {item.item_id: item for item in snapshot.placed_items}
            current_weight = sum(item.weight_kg for item in snapshot.placed_items)
            occupied_area = sum(
                item.length_cm * item.width_cm for item in snapshot.placed_items
            )
            floor_states.append(
                FloorState(
                    step_index=snapshot.stop_index + 1,
                    stop_id=stop.stop_id,
                    stop_type=stop.stop_type,
                    action_description=(
                        f"Stop {stop.sequence} ({stop.stop_type}) - {stop.address}"
                    ),
                    placed_items=sorted(
                        snapshot.placed_items, key=lambda item: item.item_id
                    ),
                    current_weight_kg=round(current_weight, 3),
                    current_occupied_area_cm2=round(occupied_area, 1),
                    floor_area_cm2=self.total_floor_area,
                    weight_utilization_percent=round(
                        (current_weight / self.payload_limit) * 100, 1
                    ),
                    area_utilization_percent=round(
                        (occupied_area / self.total_floor_area) * 100, 1
                    ),
                    is_valid=True,
                    unload_sequence=list(snapshot.unload_sequence),
                    package_access_paths=self._build_package_access_paths(
                        placed_by_id
                    ),
                    weight_balance=build_weight_balance_metrics(
                        snapshot.placed_items,
                        self.floor_length,
                        self.floor_width,
                    ),
                )
            )
        return floor_states

    def _build_item_classes(
        self,
        stops: List[StopAction],
        unload_step_by_item: Dict[str, int],
    ) -> Dict[str, Tuple[object, ...]]:
        item_classes: Dict[str, Tuple[object, ...]] = {}
        for stop in stops:
            for item in stop.items_to_load:
                item_classes[item.id] = (
                    item.order_id,
                    round(item.length_cm, 6),
                    round(item.width_cm, 6),
                    round(item.height_cm, 6),
                    round(item.weight_kg, 6),
                    resolve_can_rotate(item),
                    item.cargo_kind,
                    bool(item.no_top_load_requested),
                    unload_step_by_item.get(item.id, -1),
                )
        return item_classes

    def _build_unload_steps(self, stops: List[StopAction]) -> Dict[str, int]:
        unload_steps: Dict[str, int] = {}
        for stop_index, stop in enumerate(stops):
            for item_id in stop.items_to_unload:
                # The first declared unload is the physical deadline. A duplicate
                # unload is later rejected as ITEM_NOT_ON_BOARD during simulation.
                unload_steps.setdefault(item_id, stop_index)
        return unload_steps

    def _search_stops(
        self,
        stops: List[StopAction],
        stop_index: int,
        current_items: Dict[str, PlacedItem],
        unload_step_by_item: Dict[str, int],
        step_states: List[_StepSnapshot],
        max_weight: float,
        max_area: float,
        context: _SearchContext,
        failed_states: Set[Tuple[int, Tuple[Tuple[object, ...], ...]]],
    ) -> Optional[Tuple[List[_StepSnapshot], float, float]]:
        if not context.consume_node():
            return None
        if stop_index >= len(stops):
            return step_states, max_weight, max_area

        state_key = (
            stop_index,
            self._layout_key(current_items.values(), context.item_class_by_id),
        )
        if state_key in failed_states:
            return None

        stop = stops[stop_index]
        unload_ids = list(stop.items_to_unload)
        missing_item_id = next(
            (item_id for item_id in unload_ids if item_id not in current_items), None
        )
        if missing_item_id is not None or len(unload_ids) != len(set(unload_ids)):
            invalid_item_id = missing_item_id or next(
                item_id for item_id in unload_ids if unload_ids.count(item_id) > 1
            )
            self._record_failure(
                context,
                stop_index,
                0,
                "ITEM_NOT_ON_BOARD",
                "T21",
                (
                    f"Kiện [{invalid_item_id}] cần dỡ tại Stop {stop.sequence} "
                    f"({stop.address}) nhưng hiện không có trên xe hoặc bị khai báo dỡ lặp."
                ),
                step_states,
                max_weight,
                max_area,
            )
            failed_states.add(state_key)
            return None

        unload_sequence = self._find_unload_sequence(
            current_items, unload_ids, context
        )
        if unload_sequence is None:
            blocked_item_id = unload_ids[0] if unload_ids else "unknown"
            target = current_items.get(blocked_item_id)
            blocker_id: Optional[str] = None
            if target is not None:
                _, blocker_id = self.is_path_to_door_clear(
                    target,
                    [
                        item
                        for item_id, item in current_items.items()
                        if item_id != blocked_item_id
                    ],
                )
            self._record_failure(
                context,
                stop_index,
                0,
                "UNLOAD_PATH_BLOCKED",
                "T24",
                (
                    f"Vi phạm T24/T26: Không thể dỡ các kiện tại Stop {stop.sequence} "
                    f"({stop.address}); kiện [{blocker_id or blocked_item_id}] hoặc mạng "
                    "chướng ngại chắn ngay trên hành lang ra cửa và không có đường vòng 2D."
                ),
                step_states,
                max_weight,
                max_area,
            )
            failed_states.add(state_key)
            return None

        after_unload = dict(current_items)
        for item_id in unload_sequence:
            del after_unload[item_id]

        # Kiểm tra sơ bộ: nếu tổng tải trọng hoặc tổng diện tích hàng sau khi bốc
        # vượt quá giới hạn thùng xe thì không thể có nghiệm 2D hợp lệ (loại sớm không tốn node search).
        post_load_weight = sum(
            it.weight_kg for it in after_unload.values()
        ) + sum(it.weight_kg for it in stop.items_to_load)
        if post_load_weight > self.vehicle.payload_limit_kg + _GEOMETRY_TOLERANCE_CM:
            self._record_failure(
                context,
                stop_index,
                0,
                "PAYLOAD_LIMIT_EXCEEDED",
                "T23",
                f"Vi phạm T23: Quá tải trọng xe ({post_load_weight:.1f}kg > {self.vehicle.payload_limit_kg:.1f}kg).",
                step_states,
                max_weight,
                max_area,
            )
            failed_states.add(state_key)
            return None

        post_load_area = sum(
            it.length_cm * it.width_cm for it in after_unload.values()
        ) + sum(it.length_cm * it.width_cm for it in stop.items_to_load)
        if post_load_area > self.total_floor_area + _GEOMETRY_TOLERANCE_CM:
            self._record_failure(
                context,
                stop_index,
                0,
                "FLOOR_AREA_EXCEEDED",
                "T22",
                f"Vi phạm T22: CẤM XẾP CHỒNG. Tổng diện tích hàng ({post_load_area:.1f}cm2) vượt diện tích sàn xe ({self.total_floor_area:.1f}cm2).",
                step_states,
                max_weight,
                max_area,
            )
            failed_states.add(state_key)
            return None

        load_items = sorted(
            stop.items_to_load,
            key=lambda item: (
                -unload_step_by_item.get(item.id, len(stops) + 1),
                1 if item.cargo_kind == "FRAGILE" else 0,
                -item.weight_kg,
                -(item.length_cm * item.width_cm),
                -max(item.length_cm, item.width_cm),
                item.id,
            ),
        )

        produced_layout = False
        local_branch_capped = False
        branch_cap_before = context.branch_cap_reached
        explored_layouts: Set[Tuple[Tuple[object, ...], ...]] = set()
        for loaded_items in self._search_load_placements(
            items=load_items,
            item_index=0,
            current_items=after_unload,
            unload_step_by_item=unload_step_by_item,
            stops_count=len(stops),
            stop=stop,
            stop_index=stop_index,
            prior_step_states=step_states,
            prior_max_weight=max_weight,
            prior_max_area=max_area,
            context=context,
        ):
            produced_layout = True
            layout_key = self._layout_key(
                loaded_items.values(), context.item_class_by_id
            )
            if layout_key in explored_layouts:
                continue
            explored_layouts.add(layout_key)
            if len(explored_layouts) > _MAX_LAYOUTS_PER_STOP:
                # This local branch cap bounds branching at the current stop
                # without aborting backtracking at earlier stops.
                local_branch_capped = True
                context.branch_cap_reached = True
                break
            current_weight = sum(item.weight_kg for item in loaded_items.values())
            occupied_area = sum(
                item.length_cm * item.width_cm for item in loaded_items.values()
            )
            next_max_weight = max(max_weight, current_weight)
            next_max_area = max(max_area, occupied_area)
            next_states = step_states + [
                _StepSnapshot(
                    stop_index=stop_index,
                    placed_items=tuple(loaded_items.values()),
                    unload_sequence=tuple(unload_sequence),
                )
            ]
            solution = self._search_stops(
                stops=stops,
                stop_index=stop_index + 1,
                current_items=loaded_items,
                unload_step_by_item=unload_step_by_item,
                step_states=next_states,
                max_weight=next_max_weight,
                max_area=next_max_area,
                context=context,
                failed_states=failed_states,
            )
            if solution is not None:
                return solution
            if context.limit_reached:
                return None

        if not produced_layout and not context.limit_reached:
            # A detailed placement failure is normally recorded by the load
            # search. This fallback covers a stop without load candidates.
            if not load_items:
                self._record_failure(
                    context,
                    stop_index,
                    0,
                    "NO_FEASIBLE_LAYOUT",
                    None,
                    "Không tìm được trạng thái mặt sàn hợp lệ sau điểm dừng.",
                    step_states,
                    max_weight,
                    max_area,
                )
        if (
            not context.limit_reached
            and not local_branch_capped
            and context.branch_cap_reached == branch_cap_before
        ):
            failed_states.add(state_key)
        return None

    def _find_unload_sequence(
        self,
        current_items: Dict[str, PlacedItem],
        unload_ids: List[str],
        context: _SearchContext,
    ) -> Optional[List[str]]:
        """Find an executable order for packages delivered at the same stop."""
        failed_remaining_sets: Set[Tuple[str, ...]] = set()

        def search(
            onboard: Dict[str, PlacedItem],
            remaining: Tuple[str, ...],
        ) -> Optional[List[str]]:
            if not remaining:
                return []
            if not context.consume_node():
                return None
            remaining_key = tuple(sorted(remaining))
            if remaining_key in failed_remaining_sets:
                return None

            candidates = sorted(
                remaining,
                key=lambda item_id: (
                    onboard[item_id].x + onboard[item_id].length_cm,
                    onboard[item_id].y,
                    item_id,
                ),
                reverse=True,
            )
            for item_id in candidates:
                target = onboard[item_id]
                other_items = [
                    item for other_id, item in onboard.items() if other_id != item_id
                ]
                path_clear, _ = self.is_path_to_door_clear(target, other_items)
                if not path_clear:
                    continue
                next_onboard = dict(onboard)
                del next_onboard[item_id]
                suffix = search(
                    next_onboard,
                    tuple(candidate for candidate in remaining if candidate != item_id),
                )
                if suffix is not None:
                    return [item_id] + suffix

            failed_remaining_sets.add(remaining_key)
            return None

        return search(dict(current_items), tuple(unload_ids))

    def _search_load_placements(
        self,
        items: List[CargoItem],
        item_index: int,
        current_items: Dict[str, PlacedItem],
        unload_step_by_item: Dict[str, int],
        stops_count: int,
        stop: StopAction,
        stop_index: int,
        prior_step_states: List[_StepSnapshot],
        prior_max_weight: float,
        prior_max_area: float,
        context: _SearchContext,
    ) -> Iterator[Dict[str, PlacedItem]]:
        if item_index >= len(items):
            yield current_items
            return

        item = items[item_index]
        if item.id in current_items:
            self._record_failure(
                context,
                stop_index,
                item_index,
                "DUPLICATE_ITEM_ON_BOARD",
                "T21",
                f"Kiện [{item.id}] đã có trên xe nhưng lại được yêu cầu bốc lần nữa.",
                prior_step_states,
                prior_max_weight,
                prior_max_area,
            )
            return

        unload_step = unload_step_by_item.get(item.id)
        if unload_step is not None and unload_step <= stop_index:
            self._record_failure(
                context,
                stop_index,
                item_index,
                "DELIVERY_BEFORE_PICKUP",
                "T27",
                f"Kiện [{item.id}] được bốc sau hoặc ngay tại bước đã khai báo dỡ.",
                prior_step_states,
                prior_max_weight,
                prior_max_area,
            )
            return

        current_weight = sum(placed.weight_kg for placed in current_items.values())
        if current_weight + item.weight_kg > self.payload_limit:
            self._record_failure(
                context,
                stop_index,
                item_index,
                "PAYLOAD_EXCEEDED",
                "T21",
                (
                    f"Tải trọng tại Stop {stop.sequence} đạt "
                    f"{current_weight + item.weight_kg:.1f} kg, vượt tải trọng cho phép "
                    f"của xe ({self.payload_limit:.1f} kg)."
                ),
                prior_step_states,
                prior_max_weight,
                prior_max_area,
            )
            return

        if item.height_cm > self.floor_height + _GEOMETRY_TOLERANCE_CM:
            self._record_failure(
                context,
                stop_index,
                item_index,
                "ITEM_EXCEEDS_VEHICLE_DIMENSIONS",
                "T21",
                f"Kiện [{item.id}] cao hơn chiều cao lọt lòng của thùng xe.",
                prior_step_states,
                prior_max_weight,
                prior_max_area,
            )
            return

        unload_step = unload_step_by_item.get(item.id)
        max_future_unload_step = (
            context.future_max_unload_by_stop[stop_index]
            if stop_index < len(context.future_max_unload_by_stop)
            else None
        )
        early_items = [
            it
            for it in items
            if max_future_unload_step is not None
            and unload_step_by_item.get(it.id, 0) < max_future_unload_step
        ]
        early_area = sum(it.length_cm * it.width_cm for it in early_items)
        allow_door = (
            bool(early_items)
            and len(early_items) <= 4
            and early_area <= self.total_floor_area * 0.35
        )
        has_remaining_cargo = (item_index + 1 < len(items)) or (
            stop_index < len(context.future_pickup_count_by_stop)
            and context.future_pickup_count_by_stop[stop_index] > 0
        )
        candidates = self._candidate_placements(
            item,
            list(current_items.values()),
            unload_step=unload_step,
            max_unload_step=max_future_unload_step,
            allow_door_placement=allow_door,
            cargo_kind_by_id=context.cargo_kind_by_id,
            has_remaining_cargo=has_remaining_cargo,
        )
        if not candidates:
            self._record_no_candidate_failure(
                item,
                current_items,
                stop_index,
                item_index,
                prior_step_states,
                prior_max_weight,
                prior_max_area,
                context,
            )
            return

        ingress_candidate_found = False
        unload_safe_candidate_found = False
        def _symmetric_order_key(
            cand_x: float, cand_y: float, cand_l: float, cand_w: float
        ) -> Tuple[float, float, float, float, float]:
            dist_to_nearest_side = min(
                cand_y, max(0.0, self.floor_width - cand_w - cand_y)
            )
            return (
                round(cand_x, 4),
                round(dist_to_nearest_side, 4),
                round(cand_y, 4),
                round(cand_l, 4),
                round(cand_w, 4),
            )

        identical_predecessor_positions = []
        for predecessor in items[:item_index]:
            if (
                predecessor.order_id == item.order_id
                and abs(predecessor.length_cm - item.length_cm)
                <= _GEOMETRY_TOLERANCE_CM
                and abs(predecessor.width_cm - item.width_cm)
                <= _GEOMETRY_TOLERANCE_CM
                and abs(predecessor.height_cm - item.height_cm)
                <= _GEOMETRY_TOLERANCE_CM
                and abs(predecessor.weight_kg - item.weight_kg)
                <= _GEOMETRY_TOLERANCE_CM
                and resolve_can_rotate(predecessor) == resolve_can_rotate(item)
                and predecessor.cargo_kind == item.cargo_kind
                and predecessor.no_top_load_requested == item.no_top_load_requested
                and unload_step_by_item.get(predecessor.id)
                == unload_step_by_item.get(item.id)
                and predecessor.id in current_items
            ):
                placed_predecessor = current_items[predecessor.id]
                identical_predecessor_positions.append(
                    _symmetric_order_key(
                        placed_predecessor.x,
                        placed_predecessor.y,
                        placed_predecessor.length_cm,
                        placed_predecessor.width_cm,
                    )
                )
        minimum_symmetric_position = max(
            identical_predecessor_positions, default=None
        )
        for candidate in candidates:
            if (
                minimum_symmetric_position is not None
                and _symmetric_order_key(*candidate) < minimum_symmetric_position
            ):
                continue
            if not context.consume_node():
                return
            placed_item = self._to_placed_item(item, candidate)
            path_clear, _ = self.is_path_to_door_clear(
                placed_item, list(current_items.values())
            )
            if not path_clear:
                continue
            ingress_candidate_found = True

            if not self._is_placement_unload_safe(
                placed_item, current_items, unload_step_by_item, stops_count
            ):
                continue
            unload_safe_candidate_found = True

            next_items = dict(current_items)
            next_items[item.id] = placed_item

            yield from self._search_load_placements(
                items=items,
                item_index=item_index + 1,
                current_items=next_items,
                unload_step_by_item=unload_step_by_item,
                stops_count=stops_count,
                stop=stop,
                stop_index=stop_index,
                prior_step_states=prior_step_states,
                prior_max_weight=prior_max_weight,
                prior_max_area=prior_max_area,
                context=context,
            )
            if context.limit_reached:
                return

        if unload_safe_candidate_found:
            return
        if ingress_candidate_found:
            code = "FUTURE_UNLOAD_PATH_BLOCKED"
            scenario = "T24"
            message = (
                f"Vi phạm T24: Không có vị trí cho kiện [{item.id}] mà vẫn giữ được "
                "đường dỡ của các kiện phải giao trước; nếu đặt tại vùng còn lại, "
                "kiện sẽ chắn ngay trên hành lang ra cửa."
            )
        else:
            code = "LOAD_PATH_BLOCKED"
            scenario = "T26"
            message = (
                f"Vi phạm T26: Có vùng sàn cho kiện [{item.id}] nhưng đường đưa kiện "
                "từ cửa sau đến các vị trí đó đều bị chắn."
            )
        self._record_failure(
            context,
            stop_index,
            item_index,
            code,
            scenario,
            message,
            prior_step_states,
            prior_max_weight,
            prior_max_area,
        )

    def _candidate_placements(
        self,
        item: CargoItem,
        current_placed: List[PlacedItem],
        unload_step: Optional[int] = None,
        max_unload_step: Optional[int] = None,
        allow_door_placement: bool = False,
        cargo_kind_by_id: Optional[Dict[str, str]] = None,
        has_remaining_cargo: bool = True,
        has_time: Optional[Callable[[], bool]] = None,
    ) -> List[Tuple[float, float, float, float]]:
        can_rotate = resolve_can_rotate(item)
        orientations = [(item.length_cm, item.width_cm)]
        if can_rotate and abs(item.length_cm - item.width_cm) > _GEOMETRY_TOLERANCE_CM:
            orientations.append((item.width_cm, item.length_cm))

        candidates: List[Tuple[Tuple[float, ...], Tuple[float, float, float, float]]] = []
        seen: Set[Tuple[float, float, float, float]] = set()
        current_max_x = max(
            (placed.x + placed.length_cm for placed in current_placed), default=0.0
        )

        # Delivery-aware door placement preference:
        # A package only prioritizes the rear door if:
        # 1. It unloads before later packages on the vehicle (unload_step < max_unload_step)
        # 2. The order is compact (allow_door_placement is True: few items, small floor share)
        # 3. Its width leaves a sufficient ingress corridor (<= 65% floor width) for later loading stops
        prefer_door = False
        if (
            allow_door_placement
            and unload_step is not None
            and max_unload_step is not None
            and unload_step < max_unload_step
        ):
            min_width = (
                min(item.length_cm, item.width_cm)
                if can_rotate
                else item.width_cm
            )
            if min_width <= self.floor_width * 0.65:
                prefer_door = True

        kind_map = cargo_kind_by_id or {}
        placed_rects = [
            (p.x, p.y, p.x + p.length_cm, p.y + p.width_cm)
            for p in current_placed
        ]
        use_balance_ctx = score_candidate_balance_and_fragility is _ORIGINAL_SCORE_BALANCE_FN
        balance_ctx = (
            build_floor_balance_context(
                [
                    (
                        float(p.x),
                        float(p.y),
                        float(p.length_cm),
                        float(p.width_cm),
                        float(getattr(p, "weight_kg", 0.0) or 0.0),
                        kind_map.get(p.item_id, "UNCLASSIFIED"),
                    )
                    for p in current_placed
                ],
                self.floor_width,
            )
            if use_balance_ctx
            else None
        )
        tol = _GEOMETRY_TOLERANCE_CM
        floor_l = self.floor_length
        floor_w = self.floor_width

        for orientation_index, (length, width) in enumerate(orientations):
            if (
                length > floor_l + tol
                or width > floor_w + tol
                or (self.door_width is not None and width > self.door_width + tol)
            ):
                continue

            x_values = {0.0, floor_l - length}
            y_values = {
                0.0,
                floor_w - width,
                (floor_w - width) / 2.0,
            }
            for ox, oy, ox2, oy2 in placed_rects:
                x_values.update((ox, ox2, ox - length, ox2 - length))
                y_values.update((oy, oy2, oy - width, oy2 - width))

            tol = _GEOMETRY_TOLERANCE_CM
            seen_x: Set[float] = set()
            for raw_x in x_values:
                x = self._normalize_coordinate(raw_x)
                if x < 0.0 or x + length > floor_l + tol or x in seen_x:
                    continue
                seen_x.add(x)
                x2 = x + length
                x_band = [
                    (oy, oy2)
                    for ox, oy, ox2, oy2 in placed_rects
                    if not (x2 <= ox + tol or ox2 <= x + tol)
                ]
                x_touch_band = [
                    (oy, oy2)
                    for ox, oy, ox2, oy2 in placed_rects
                    if (x2 if x2 < ox2 else ox2) > (x if x > ox else ox) + tol
                ]
                bounding_x = max(current_max_x, x2)
                for raw_y in y_values:
                    if has_time is not None and not has_time():
                        return []
                    y = self._normalize_coordinate(raw_y)
                    if y < 0.0 or y + width > floor_w + tol:
                        continue
                    y2 = y + width
                    if any(
                        not (y2 <= oy + tol or oy2 <= y + tol)
                        for oy, oy2 in x_band
                    ):
                        continue
                    candidate = (x, y, length, width)
                    key = (round(x, 6), round(y, 6), round(length, 6), round(width, 6))
                    if key in seen:
                        continue
                    seen.add(key)
                    if balance_ctx is not None:
                        lateral_imb, fragile_pen = score_candidate_balance_and_fragility_ctx(
                            balance_ctx,
                            cand_x=x,
                            cand_y=y,
                            cand_l=length,
                            cand_w=width,
                            cand_weight_kg=item.weight_kg,
                            cand_cargo_kind=item.cargo_kind,
                            floor_width_cm=floor_w,
                        )
                    else:
                        lateral_imb, fragile_pen = score_candidate_balance_and_fragility(
                            cand_x=x,
                            cand_y=y,
                            cand_l=length,
                            cand_w=width,
                            cand_weight_kg=item.weight_kg,
                            cand_cargo_kind=item.cargo_kind,
                            current_placed=current_placed,
                            cargo_kind_by_id=kind_map,
                            floor_length_cm=floor_l,
                            floor_width_cm=floor_w,
                        )
                    touches_lateral = (
                        y <= tol
                        or y2 >= floor_w - tol
                        or any(
                            abs(y - oy2) <= tol or abs(y2 - oy) <= tol
                            for oy, oy2 in x_touch_band
                        )
                    )
                    corridor_fragment = (
                        1.5
                        if (has_remaining_cargo and not touches_lateral)
                        else 0.0
                    )
                    effective_imb = (
                        max(0.0, lateral_imb - 0.25)
                        if has_remaining_cargo
                        else lateral_imb
                    )
                    balance_fragile_cost = round(
                        corridor_fragment + effective_imb + fragile_pen * 0.75, 4
                    )
                    wall_dist = round(
                        min(y, max(0.0, floor_w - width - y)), 4
                    )
                    if prefer_door:
                        dist_to_door = floor_l - x2
                        score = (
                            dist_to_door,
                            balance_fragile_cost,
                            wall_dist,
                            y,
                            float(orientation_index),
                        )
                    else:
                        score = (
                            bounding_x,
                            x,
                            balance_fragile_cost,
                            wall_dist,
                            y,
                            float(orientation_index),
                        )
                    candidates.append((score, candidate))

        candidates.sort(key=lambda entry: entry[0])
        ordered = [candidate for _, candidate in candidates]
        if ordered:
            # Try one deep wall placement before compact/door preferences,
            # keeping the best balance/fragile candidate among equal minimum-x options.
            deep_idx = min(range(len(ordered)), key=lambda idx: (ordered[idx][0], idx))
            deep = ordered.pop(deep_idx)
            ordered.insert(0, deep)
        return ordered

    def _is_placement_unload_safe(
        self,
        placed_item: PlacedItem,
        current_items: Dict[str, PlacedItem],
        unload_step_by_item: Dict[str, int],
        stops_count: int,
    ) -> bool:
        """Check whether placing placed_item preserves door reachability.

        Only two checks are necessary:
        1. placed_item itself must reach the door past items on board that unload AFTER it.
        2. Any item already on board that must unload BEFORE placed_item must not be blocked by placed_item.
        Items unloading at or after placed_item cannot be blocked because placed_item is already
        unloaded when they unload (or unloads at the same stop).
        """
        default_unload_step = stops_count + 1
        item_step = unload_step_by_item.get(placed_item.item_id, default_unload_step)

        # 1. Check placed_item against items on board unloading after it
        later_items = [
            other
            for other in current_items.values()
            if unload_step_by_item.get(other.item_id, default_unload_step) > item_step
        ]
        if later_items:
            path_clear, _ = self.is_path_to_door_clear(placed_item, later_items)
            if not path_clear:
                return False

        # 2. Check any item on board that must unload BEFORE placed_item
        for earlier_target in current_items.values():
            target_step = unload_step_by_item.get(earlier_target.item_id, default_unload_step)
            if target_step < item_step:
                target_blockers = [
                    other
                    for other in current_items.values()
                    if other.item_id != earlier_target.item_id
                    and unload_step_by_item.get(other.item_id, default_unload_step) > target_step
                ] + [placed_item]
                path_clear, _ = self.is_path_to_door_clear(earlier_target, target_blockers)
                if not path_clear:
                    return False

        return True

    def _layout_respects_unload_order(
        self,
        placed_items: Iterator[PlacedItem],
        unload_step_by_item: Dict[str, int],
        stops_count: int,
    ) -> bool:
        items = list(placed_items)
        default_unload_step = stops_count + 1
        for target in items:
            target_step = unload_step_by_item.get(target.item_id, default_unload_step)
            later_items = [
                blocker
                for blocker in items
                if blocker.item_id != target.item_id
                and unload_step_by_item.get(blocker.item_id, default_unload_step)
                > target_step
            ]
            if later_items:
                path_clear, _ = self.is_path_to_door_clear(target, later_items)
                if not path_clear:
                    return False
        return True

    def _build_package_access_paths(
        self,
        current_items: Dict[str, PlacedItem],
    ) -> List[PackageAccessPath]:
        access_paths: List[PackageAccessPath] = []
        for item_id in sorted(current_items):
            target = current_items[item_id]
            obstacles = [
                item
                for other_id, item in current_items.items()
                if other_id != item_id
            ]
            path = self._find_translation_path_to_door(target, obstacles)
            direct_blockers = [
                obstacle.item_id
                for obstacle in obstacles
                if self._blocks_straight_path(target, obstacle)
            ]
            access_paths.append(
                PackageAccessPath(
                    item_id=item_id,
                    is_clear=path is not None,
                    points=(
                        [MovementPoint(x=x, y=y) for x, y in path]
                        if path is not None
                        else []
                    ),
                    blocker_item_ids=direct_blockers if path is None else [],
                )
            )
        return access_paths

    def _blocks_straight_path(
        self,
        target_item: PlacedItem,
        obstacle: PlacedItem,
    ) -> bool:
        path_x_start = target_item.x + target_item.length_cm
        path_length = self.floor_length - path_x_start
        return path_length > _GEOMETRY_TOLERANCE_CM and self.is_overlap(
            path_x_start,
            target_item.y,
            path_length,
            target_item.width_cm,
            obstacle.x,
            obstacle.y,
            obstacle.length_cm,
            obstacle.width_cm,
        )

    def _record_no_candidate_failure(
        self,
        item: CargoItem,
        current_items: Dict[str, PlacedItem],
        stop_index: int,
        item_index: int,
        step_states: List[_StepSnapshot],
        max_weight: float,
        max_area: float,
        context: _SearchContext,
    ) -> None:
        occupied_area = sum(
            placed.length_cm * placed.width_cm for placed in current_items.values()
        )
        free_area = self.total_floor_area - occupied_area
        item_area = item.length_cm * item.width_cm
        if item_area > free_area + _GEOMETRY_TOLERANCE_CM:
            code = "STACKING_FORBIDDEN"
            scenario = "T22"
            message = (
                f"Vi phạm T22: Diện tích sàn còn lại không đủ cho kiện [{item.id}]; "
                "kiện chỉ có thể vừa nếu xếp chồng (CẤM XẾP CHỒNG)."
            )
        elif not self._has_dimensionally_valid_orientation(item):
            code = "ITEM_EXCEEDS_VEHICLE_DIMENSIONS"
            scenario = "T21"
            message = f"Kiện [{item.id}] không vừa kích thước lọt lòng của thùng xe."
        else:
            code = "DISCONNECTED_FREE_SPACE"
            scenario = "T25"
            message = (
                f"Vi phạm T25: Tổng diện tích sàn còn trống ({free_area / 10000:.2f} m²) "
                f"đủ cho kiện [{item.id}] ({item_area / 10000:.2f} m²), nhưng không có "
                "một vùng trống liên tục phù hợp do không gian bị chia cắt rời rạc; "
                "không được ghép giả các vùng trống."
            )
        self._record_failure(
            context,
            stop_index,
            item_index,
            code,
            scenario,
            message,
            step_states,
            max_weight,
            max_area,
        )

    def _record_failure(
        self,
        context: _SearchContext,
        stop_index: int,
        item_index: int,
        violation_code: str,
        violation_scenario: Optional[str],
        error_message: str,
        step_states: List[_StepSnapshot],
        max_weight: float,
        max_area: float,
    ) -> None:
        context.record_failure(
            _SearchFailure(
                depth=(stop_index, item_index),
                violation_code=violation_code,
                violation_scenario=violation_scenario,
                error_message=error_message,
                max_weight_kg=round(max_weight, 3),
                max_area_cm2=max_area,
                step_states=step_states,
            )
        )

    def _to_placed_item(
        self,
        item: CargoItem,
        candidate: Tuple[float, float, float, float],
    ) -> PlacedItem:
        x, y, length, width = candidate
        return PlacedItem(
            item_id=item.id,
            order_id=item.order_id,
            x=x,
            y=y,
            length_cm=length,
            width_cm=width,
            height_cm=item.height_cm,
            weight_kg=item.weight_kg,
            cargo_kind=item.cargo_kind,
            no_top_load_requested=bool(item.no_top_load_requested),
            floor_rotation_locked=is_floor_rotation_locked(item),
        )

    def _layout_key(
        self,
        placed_items: Iterable[PlacedItem],
        item_class_by_id: Dict[str, Tuple[object, ...]],
    ) -> Tuple[Tuple[object, ...], ...]:
        return tuple(
            sorted(
                (
                    item_class_by_id.get(item.item_id, (item.item_id,)),
                    round(item.x, 6),
                    round(item.y, 6),
                    round(item.length_cm, 6),
                    round(item.width_cm, 6),
                )
                for item in placed_items
            )
        )

    def _normalize_coordinate(self, value: float) -> float:
        if abs(value) <= _GEOMETRY_TOLERANCE_CM:
            return 0.0
        return value

    def _has_dimensionally_valid_orientation(self, item: CargoItem) -> bool:
        fits_declared_orientation = (
            item.length_cm <= self.floor_length + _GEOMETRY_TOLERANCE_CM
            and item.width_cm <= self.floor_width + _GEOMETRY_TOLERANCE_CM
            and (self.door_width is None or item.width_cm <= self.door_width + _GEOMETRY_TOLERANCE_CM)
        )
        fits_rotated_orientation = (
            resolve_can_rotate(item)
            and item.width_cm <= self.floor_length + _GEOMETRY_TOLERANCE_CM
            and item.length_cm <= self.floor_width + _GEOMETRY_TOLERANCE_CM
            and (self.door_width is None or item.length_cm <= self.door_width + _GEOMETRY_TOLERANCE_CM)
        )
        return fits_declared_orientation or fits_rotated_orientation
