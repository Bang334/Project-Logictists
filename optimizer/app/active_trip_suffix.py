from time import monotonic

from pydantic import Field, model_validator

from .inprogress_evaluator import _build_placed_nodes, _try_unload_stop_items
from .models import DemoStackingPolicy, FloorState, PlacedOnboardItem, SpatialValidationResult, StopAction, StrictContractModel, VehicleFloor
from .route_timeline import build_unload_paths
from .packing_rules import build_weight_balance_metrics, is_floor_rotation_locked, weight_balance_exceeds_limit
from .spatial_validator import SpatialValidator, _StepSnapshot
from .stacking_unequal import _build_unequal_floor_states


class SuffixDelivery(StrictContractModel):
    id: str
    address: str = ""
    package_ids: list[str] = Field(min_length=1)
    allowed_slots: list[int]


class ActiveSuffixRequest(StrictContractModel):
    vehicle: VehicleFloor
    stacking: DemoStackingPolicy | None
    onboard: list[PlacedOnboardItem] = Field(min_length=1, max_length=200)
    deliveries: list[SuffixDelivery] = Field(min_length=3, max_length=24)
    # Node 0 is the locked stop. Each slot has the departure of its predecessor
    # and the arrival of its original delivery reserved in the issued schedule.
    leg_slots_sec: list[float]
    distance_m: list[list[float | None]]
    duration_sec: list[list[float | None]]

    @model_validator(mode="after")
    def check_manifest(self):
        count = len(self.deliveries)
        if len(self.leg_slots_sec) != count or not all(0 <= seconds < float("inf") for seconds in self.leg_slots_sec):
            raise ValueError("Invalid leg slots")
        for matrix in (self.distance_m, self.duration_sec):
            if len(matrix) != count + 1 or any(len(row) != count + 1 for row in matrix):
                raise ValueError("Invalid matrix size")
            if any(value is not None and not 0 <= value < float("inf") for row in matrix for value in row):
                raise ValueError("Invalid matrix value")
        stops = [delivery.id for delivery in self.deliveries]
        loaded = [entry.item.id for entry in self.onboard]
        deliverable = [entry.item.id for entry in self.onboard if not entry.retained]
        unloaded = [package_id for delivery in self.deliveries for package_id in delivery.package_ids]
        if len(set(stops)) != count or len(set(loaded)) != len(loaded) or sorted(deliverable) != sorted(unloaded):
            raise ValueError("The selected stops must deliver each scheduled package exactly once")
        for entry in self.onboard:
            if None in (entry.x, entry.y, entry.z, entry.placed_length_cm, entry.placed_width_cm, entry.placed_height_cm):
                raise ValueError("Exact onboard placements are required")
            if entry.z > 0 and (self.stacking is None or entry.support_item_id not in loaded):
                raise ValueError("Missing support for stacked package")
            if entry.z == 0 and entry.support_item_id is not None:
                raise ValueError("Floor package cannot have a support package")
        for index, delivery in enumerate(self.deliveries):
            if index not in delivery.allowed_slots or any(not 0 <= slot < count for slot in delivery.allowed_slots):
                raise ValueError("Invalid delivery slots")
        return self


class ActiveSuffixResult(StrictContractModel):
    saved_distance_m: float = 0
    steps: list[FloorState] = Field(default_factory=list)


def optimize_active_suffix(request: ActiveSuffixRequest) -> ActiveSuffixResult:
    started = monotonic()
    vehicle = request.vehicle
    validator = SpatialValidator(vehicle)
    initial = _build_placed_nodes(request.onboard)
    baseline = tuple(range(1, len(request.deliveries) + 1))
    if sum(node.placed.weight_kg for node in initial.values()) > vehicle.payload_limit_kg:
        return ActiveSuffixResult()
    for node in initial.values():
        placed = node.placed
        support = initial.get(placed.support_item_id) if placed.support_item_id else None
        if support and abs(placed.z - support.placed.z - support.placed.height_cm) > 0.01:
            return ActiveSuffixResult()
        extra_height = request.stacking.lift_clearance_cm if request.stacking and placed.z > 0 else 0
        if (placed.x + placed.length_cm > vehicle.length_cm or placed.y + placed.width_cm > vehicle.width_cm
                or placed.z + placed.height_cm + extra_height > vehicle.height_cm):
            return ActiveSuffixResult()

    def distance(route: tuple[int, ...]) -> float | None:
        total = 0.0
        for slot, (source, target) in enumerate(zip((0, *route), route)):
            if slot not in request.deliveries[target - 1].allowed_slots:
                return None
            old_leg = (slot, slot + 1)
            meters = request.distance_m[source][target]
            travel = request.duration_sec[source][target]
            old_travel = request.duration_sec[slot][slot + 1]
            if meters is None or travel is None or old_travel is None:
                return None
            if (source, target) != old_leg:
                # Keep any leg that may contain waiting, a rest, or an overnight stay.
                # For changed legs use at most the original driving time in that slot.
                leg_slot = request.leg_slots_sec[slot]
                if abs(leg_slot - old_travel) > 1 or travel > min(leg_slot, old_travel):
                    return None
            total += meters
        return total

    old_distance = distance(baseline)
    if old_distance is None:
        return ActiveSuffixResult()

    def validate(route: tuple[int, ...]):
        cargo = dict(initial)
        actions = []
        snapshots = []
        for index, node_index in enumerate(route):
            if monotonic() - started > 2:
                return []
            delivery = request.deliveries[node_index - 1]
            ok, unload_sequence, _ = _try_unload_stop_items(validator, cargo, delivery.package_ids, started + 2)
            if not ok:
                return []
            for package_id in unload_sequence:
                del cargo[package_id]
            nodes = tuple(cargo.values())
            if request.stacking and request.stacking.enforce_weight_balance:
                metrics = build_weight_balance_metrics([node.placed for node in nodes], vehicle.length_cm, vehicle.width_cm)
                if weight_balance_exceeds_limit(
                    metrics,
                    request.stacking.max_lateral_imbalance_percent,
                    request.stacking.max_longitudinal_imbalance_percent,
                ) is not None:
                    return []
            actions.append(StopAction(stop_id=delivery.id, sequence=index + 1, stop_type="DELIVERY", address=delivery.address))
            snapshots.append((index, nodes, tuple(unload_sequence)))
        if request.stacking:
            steps = _build_unequal_floor_states(request.stacking, vehicle, validator, actions, snapshots, 0)
        else:
            steps = validator._build_floor_states(actions, [
                _StepSnapshot(index, tuple(node.placed for node in nodes), unload_sequence)
                for index, nodes, unload_sequence in snapshots
            ])
        validation = SpatialValidationResult(is_valid=True, step_states=steps, demo_stacking=request.stacking)
        paths = build_unload_paths(validation, vehicle, tuple(node.placed for node in initial.values()))
        for step, unload_paths in zip(steps, paths):
            if len(unload_paths) != len(step.unload_sequence):
                return []
            step.unload_paths = unload_paths
        return steps

    alternatives = []
    # Preserve the final delivery location and hence any leg beyond this suffix.
    for left in range(len(baseline) - 1):
        for right in range(left + 1, len(baseline) - 1):
            swapped = list(baseline)
            swapped[left], swapped[right] = swapped[right], swapped[left]
            route = tuple(swapped)
            meters = distance(route)
            if meters is not None and meters < old_distance:
                alternatives.append((meters, route))
    for meters, route in sorted(alternatives):
        steps = validate(route)
        if steps:
            return ActiveSuffixResult(saved_distance_m=old_distance - meters, steps=steps)
        if monotonic() - started > 2:
            break
    return ActiveSuffixResult()
