"""Shared inter-provincial warehouse-to-warehouse scheduling, end-depot & driving-rest rules."""

from __future__ import annotations

from dataclasses import dataclass, field, replace
import math
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Set, Tuple

from .models import (
    LocationPoint,
    RestBreakRecord,
    ScheduledStop,
    advance_past_curfews,
    can_driver_drive_vehicle,
)


def location_identity(location: Any) -> str:
    """Return canonical warehouse/location key across split orders and stops."""
    if location is None:
        return ""
    if isinstance(location, dict):
        return str(
            location.get("warehouse_location_id")
            or location.get("source_location_id")
            or location.get("id")
            or ""
        )
    wh = getattr(location, "warehouse_location_id", None)
    if wh:
        return str(wh)
    src = getattr(location, "source_location_id", None)
    if src:
        return str(src)
    lid = getattr(location, "id", None)
    if lid:
        return str(lid)
    if isinstance(location, Mapping):
        return str(
            location.get("warehouse_location_id")
            or location.get("source_location_id")
            or location.get("id")
            or ""
        )
    return ""


def _coord_key(location: Any) -> Tuple[float, float]:
    if isinstance(location, dict):
        lat = location.get("latitude", 0.0)
        lon = location.get("longitude", 0.0)
    else:
        lat = getattr(location, "latitude", 0.0)
        lon = getattr(location, "longitude", 0.0)
    return (round(float(lat), 6), round(float(lon), 6))


def _locations_match(a: Any, b: Any) -> bool:
    if a is b:
        return True
    if a is None or b is None:
        return False
    a_id = a.get("id") if isinstance(a, dict) else getattr(a, "id", None)
    b_id = b.get("id") if isinstance(b, dict) else getattr(b, "id", None)
    if a_id and b_id and a_id == b_id:
        return True
    a_src = location_identity(a)
    b_src = location_identity(b)
    if a_src and b_src and a_src == b_src:
        return True
    return _coord_key(a) == _coord_key(b)


def is_driver_compatible_with_vehicle(
    driver: Any,
    vehicle: Any,
    *,
    license_checker: Any = None,
) -> bool:
    """Check overlapping availability, license, and crew scope before scheduling."""
    if getattr(driver, "service_day_index", 0) != getattr(vehicle, "service_day_index", 0):
        return False
    crew_branch_id = getattr(vehicle, "crew_branch_id", None)
    if crew_branch_id and crew_branch_id != getattr(driver, "crew_branch_id", None):
        return False
    driver_end = getattr(driver, "available_end_sec", None)
    if driver_end is not None and driver_end <= vehicle.available_start_sec:
        return False
    vehicle_type = getattr(vehicle, "vehicle_type", None) or getattr(vehicle, "model", None) or ""
    checker = can_driver_drive_vehicle if license_checker is None else license_checker
    license_args = (
        getattr(driver, "license_class", "C"),
        float(getattr(vehicle, "payload_limit_kg", 0.0)),
        vehicle_type,
    )
    required_category = getattr(vehicle, "required_license_category", None)
    compatible = (checker(*license_args, required_license_category=required_category)
                  if required_category else checker(*license_args))
    if not compatible:
        return False

    depot = getattr(vehicle, "depot", None)
    if depot is None:
        return True

    v_loc_id = location_identity(depot)
    v_prov = getattr(depot, "province_code", None)
    d_loc_id = getattr(driver, "home_location_id", None)
    d_prov = getattr(driver, "home_province_code", None)
    strict_home = bool(getattr(driver, "strict_home_location", False))

    if strict_home and d_loc_id:
        return d_loc_id == v_loc_id
    if d_prov and v_prov:
        return d_prov == v_prov
    if d_loc_id and not d_prov:
        return d_loc_id == v_loc_id
    return True


def is_driver_eligible_for_route_end(driver: Any, route_end_sec: Optional[int]) -> bool:
    """Ensure a driver cannot be assigned to a route exceeding their shift/horizon limit."""
    avail_end = getattr(driver, "available_end_sec", None)
    if avail_end is None or route_end_sec is None:
        return True
    return int(route_end_sec) <= int(avail_end)


def _item_has_compat_rule(item: Any) -> bool:
    temp = getattr(item, "required_temperature", "ANY")
    return bool(
        getattr(item, "is_hazmat", False)
        or getattr(item, "cargo_group", None)
        or getattr(item, "incompatible_cargo_groups", None)
        or (temp and str(temp).strip().upper() != "ANY")
    )


def _normalize_cargo_group(group: Optional[str]) -> Optional[str]:
    if group is None:
        return None
    cleaned = group.strip().upper()
    return cleaned or None


def is_item_hazmat(item: Any) -> bool:
    """Return True when an item is marked as HAZMAT via flag, thermal mode, or group."""
    if bool(getattr(item, "is_hazmat", False)):
        return True
    temp = (getattr(item, "required_temperature", None) or "").strip().upper()
    if temp == "HAZMAT":
        return True
    return _normalize_cargo_group(getattr(item, "cargo_group", None)) == "HAZMAT"


def vehicle_allows_hazmat(vehicle: Any) -> bool:
    """Return True when a vehicle is certified for HAZMAT transport."""
    if bool(getattr(vehicle, "allows_hazmat", False)):
        return True
    v_mode = (getattr(vehicle, "temperature_mode", None) or "").strip().upper()
    return v_mode == "HAZMAT"


def is_temperature_compatible(
    required_temperature: Optional[str],
    vehicle_temperature_mode: Optional[str],
    *,
    allows_hazmat: bool = False,
) -> bool:
    """Validate cold-chain/dry/HAZMAT compatibility between cargo and truck."""
    if not required_temperature:
        return True
    req = required_temperature.strip().upper()
    v_mode = (vehicle_temperature_mode or "DRY").strip().upper()
    if req == "FROZEN":
        return v_mode == "FROZEN"
    if req == "CHILLED":
        return v_mode == "CHILLED"
    if req == "DRY":
        return v_mode in ("DRY", "ISOTHERMAL")
    if req == "HAZMAT":
        return v_mode == "HAZMAT" or bool(allows_hazmat)
    return True


def is_location_accessible_for_vehicle(
    location: Any,
    vehicle: Any,
    *,
    requires_lift: bool = False,
    requires_hazmat: bool = False,
) -> bool:
    """Check warehouse physical access, HAZMAT permission, and handling equipment."""
    if location is None:
        return True
    if requires_hazmat and getattr(location, "allows_hazmat", None) is False:
        return False
    max_payload = getattr(location, "max_vehicle_payload_kg", None)
    if (
        max_payload is not None
        and float(getattr(vehicle, "payload_limit_kg", 0.0)) > float(max_payload) + 1e-6
    ):
        return False
    max_length = getattr(location, "max_vehicle_length_cm", None)
    if (
        max_length is not None
        and float(getattr(vehicle, "length_cm", 0.0)) > float(max_length) + 1e-6
    ):
        return False
    if requires_lift:
        has_tail_lift = bool(getattr(vehicle, "has_tail_lift", False))
        has_forklift = getattr(location, "has_forklift", None) is True
        if not (has_tail_lift or has_forklift):
            return False
    return True


def items_have_compatibility_conflict(
    items_a: Sequence[Any], items_b: Sequence[Any]
) -> bool:
    """Return True if two item sets cannot share a vehicle compartment simultaneously."""
    if not items_a or not items_b:
        return False
    if not any(_item_has_compat_rule(it) for it in items_a) and not any(
        _item_has_compat_rule(it) for it in items_b
    ):
        return False
    for a in items_a:
        haz_a = is_item_hazmat(a)
        grp_a = _normalize_cargo_group(getattr(a, "cargo_group", None))
        raw_incompat_a = getattr(a, "incompatible_cargo_groups", None)
        incompat_a = (
            {g for raw in raw_incompat_a if (g := _normalize_cargo_group(raw)) is not None}
            if raw_incompat_a
            else ()
        )
        temp_a = (getattr(a, "required_temperature", None) or "").strip().upper()
        temp_a_spec = temp_a not in ("", "ANY")
        for b in items_b:
            haz_b = is_item_hazmat(b)
            if haz_a != haz_b:
                return True
            grp_b = _normalize_cargo_group(getattr(b, "cargo_group", None))
            raw_incompat_b = getattr(b, "incompatible_cargo_groups", None)
            incompat_b = (
                {g for raw in raw_incompat_b if (g := _normalize_cargo_group(raw)) is not None}
                if raw_incompat_b
                else ()
            )
            if (grp_a and grp_a in incompat_b) or (grp_b and grp_b in incompat_a):
                return True
            if temp_a_spec:
                temp_b = (getattr(b, "required_temperature", None) or "").strip().upper()
                if temp_b not in ("", "ANY") and temp_a != temp_b:
                    return True
    return False


def is_order_compatible_with_vehicle_and_warehouses(
    order: Any, vehicle: Any
) -> bool:
    """Enforce order-vehicle allowlist, thermal/HAZMAT mode, warehouse limits & lift gear."""
    allowed = getattr(order, "allowed_source_vehicle_ids", None) or ()
    if allowed:
        v_phys = getattr(vehicle, "source_vehicle_id", None) or vehicle.id
        if v_phys not in allowed and vehicle.id not in allowed:
            return False

    items = getattr(order, "items", None) or ()
    v_temp = getattr(vehicle, "temperature_mode", "DRY")
    v_hazmat = vehicle_allows_hazmat(vehicle)
    requires_lift = False
    requires_hazmat = False
    for item in items:
        item_haz = is_item_hazmat(item)
        if item_haz:
            requires_hazmat = True
            if not v_hazmat:
                return False
        if not is_temperature_compatible(
            getattr(item, "required_temperature", None),
            v_temp,
            allows_hazmat=v_hazmat,
        ):
            return False
        if bool(getattr(item, "requires_lift_equipment", False)):
            requires_lift = True

    if items_have_compatibility_conflict(items, items):
        return False

    for loc in (
        getattr(order, "pickup_location", None),
        getattr(order, "delivery_location", None),
    ):
        if not is_location_accessible_for_vehicle(
            loc,
            vehicle,
            requires_lift=requires_lift,
            requires_hazmat=requires_hazmat,
        ):
            return False
    return True


def route_stops_have_cargo_conflict(
    stops: Sequence[Any], order_by_id: Mapping[str, Any]
) -> bool:
    """Simulate onboard cargo across a stop sequence to detect co-loading conflicts."""
    if len(stops) <= 2:
        return False
    has_any_rule = False
    for stop in stops:
        oid = getattr(stop, "allocation_id", None) or getattr(stop, "order_id", "") or ""
        order = order_by_id.get(oid)
        if order is not None and any(_item_has_compat_rule(it) for it in (getattr(order, "items", None) or ())):
            has_any_rule = True
            break
    if not has_any_rule:
        return False
    onboard_items: Dict[str, Any] = {}
    for stop in stops:
        oid = getattr(stop, "allocation_id", None) or getattr(stop, "order_id", "") or ""
        order = order_by_id.get(oid)
        if order is None:
            continue
        order_items = list(getattr(order, "items", None) or ())
        if getattr(stop, "stop_type", "") == "PICKUP":
            if onboard_items and items_have_compatibility_conflict(
                list(onboard_items.values()), order_items
            ):
                return True
            for it in order_items:
                if _item_has_compat_rule(it):
                    onboard_items[it.id] = it
        else:
            for it in order_items:
                onboard_items.pop(it.id, None)
    return False


def align_arrival_with_warehouse_hours(
    arrival_sec: float,
    service_sec: int,
    operating_windows: Sequence[Any],
) -> float:
    """Shift arrival forward to the next warehouse shift that fits service_sec."""
    if not operating_windows:
        return arrival_sec
    windows = sorted(
        (int(getattr(w, "start_sec", 0)), int(getattr(w, "end_sec", 86400)))
        for w in operating_windows
    )
    if not windows:
        return arrival_sec
    t = max(0.0, float(arrival_sec))
    svc = max(0, int(service_sec))
    start_day = int(t // 86400)
    for day_offset in range(31):
        day_base = (start_day + day_offset) * 86400
        for w_start, w_end in windows:
            cand = max(t, float(day_base + w_start))
            if svc > 0 and (w_end - w_start) >= svc:
                if cand + svc <= day_base + w_end + 1e-6:
                    return cand
            elif svc == 0 and cand < day_base + w_end - 1e-6:
                return cand
    return math.inf


def _coerce_location_point(
    loc: Any,
    *,
    fallback_id: str = "",
    fallback_name: str = "Location",
    fallback_lat: float = 0.0,
    fallback_lon: float = 0.0,
) -> Optional[LocationPoint]:
    """Convert any LocationPoint-like object into contract LocationPoint preserving metadata."""
    if loc is None:
        return None
    if isinstance(loc, LocationPoint):
        return loc
    return LocationPoint(
        id=str(getattr(loc, "id", fallback_id) or fallback_id),
        source_location_id=getattr(loc, "source_location_id", None),
        warehouse_location_id=getattr(loc, "warehouse_location_id", None),
        name=str(getattr(loc, "name", fallback_name) or fallback_name),
        latitude=float(getattr(loc, "latitude", fallback_lat)),
        longitude=float(getattr(loc, "longitude", fallback_lon)),
        province_code=getattr(loc, "province_code", None),
        province_name=getattr(loc, "province_name", None),
        warehouse_role=getattr(loc, "warehouse_role", None),
        docking_time_sec=int(getattr(loc, "docking_time_sec", 0) or 0),
        max_vehicle_payload_kg=getattr(loc, "max_vehicle_payload_kg", None),
        max_vehicle_length_cm=getattr(loc, "max_vehicle_length_cm", None),
        has_forklift=getattr(loc, "has_forklift", None),
        allows_hazmat=getattr(loc, "allows_hazmat", None),
        operating_windows=list(getattr(loc, "operating_windows", None) or ()),
        handling_sec_per_ton=int(getattr(loc, "handling_sec_per_ton", 0) or 0),
        handling_sec_per_package=int(getattr(loc, "handling_sec_per_package", 0) or 0),
    )


def resolve_vehicle_end_location(
    vehicle: Any,
    stops: Optional[Sequence[ScheduledStop]] = None,
    order_by_id: Optional[Mapping[str, Any]] = None,
) -> Optional[LocationPoint]:
    """Resolve the physical end location of a route (home depot, custom end_depot, or open-route)."""
    end_depot = getattr(vehicle, "end_depot", None)
    if end_depot is not None:
        return _coerce_location_point(end_depot, fallback_name="End Depot")

    if not getattr(vehicle, "return_to_depot", True):
        if stops:
            last_stop = stops[-1]
            fallback_lat = float(getattr(last_stop, "latitude", 0.0) or 0.0)
            fallback_lon = float(getattr(last_stop, "longitude", 0.0) or 0.0)
            if order_by_id:
                order = order_by_id.get(
                    getattr(last_stop, "allocation_id", None)
                    or getattr(last_stop, "order_id", "")
                    or ""
                )
                if order is not None:
                    loc = (
                        order.pickup_location
                        if last_stop.stop_type == "PICKUP"
                        else order.delivery_location
                    )
                    return _coerce_location_point(
                        loc,
                        fallback_id=str(last_stop.location_id),
                        fallback_name=str(last_stop.location_name),
                        fallback_lat=fallback_lat,
                        fallback_lon=fallback_lon,
                    )
            return LocationPoint(
                id=str(last_stop.location_id),
                name=str(last_stop.location_name),
                latitude=fallback_lat,
                longitude=fallback_lon,
            )
        return None

    return _coerce_location_point(getattr(vehicle, "depot", None), fallback_name="Depot")


def resolve_vehicle_end_node_index(
    vehicles: Sequence[Any],
    orders: Sequence[Any],
    vehicle_idx: int,
    vehicle: Any,
    node_id_to_index: Optional[Mapping[str, int]] = None,
) -> Optional[int]:
    """Return matrix index of the vehicle's end location, or None for open routes."""
    end_depot = getattr(vehicle, "end_depot", None)
    if end_depot is None:
        if not getattr(vehicle, "return_to_depot", True):
            return None
        if node_id_to_index is not None:
            return node_id_to_index.get(vehicle.depot.id, vehicle_idx)
        return vehicle_idx

    if node_id_to_index is not None and end_depot.id in node_id_to_index:
        return node_id_to_index[end_depot.id]

    if _locations_match(end_depot, vehicle.depot):
        if node_id_to_index is not None:
            return node_id_to_index.get(vehicle.depot.id, vehicle_idx)
        return vehicle_idx

    # Match against existing vehicle depots
    for v_i, cand_v in enumerate(vehicles):
        if _locations_match(end_depot, cand_v.depot):
            if node_id_to_index is not None:
                return node_id_to_index.get(cand_v.depot.id, v_i)
            return v_i

    # Match against order pickup/delivery locations
    base_offset = len(vehicles)
    for o_i, order in enumerate(orders):
        for offset, loc in enumerate((order.pickup_location, order.delivery_location)):
            if _locations_match(end_depot, loc):
                if node_id_to_index is not None:
                    return node_id_to_index.get(loc.id, base_offset + 2 * o_i + offset)
                return base_offset + 2 * o_i + offset

    # Unmapped extra end depot appended after vehicles + 2 * orders
    extra_start = len(vehicles) + 2 * len(orders)
    base_locations = [candidate.depot for candidate in vehicles]
    base_locations.extend(
        loc for order in orders for loc in (order.pickup_location, order.delivery_location)
    )
    known_ids = {loc.id for loc in base_locations}
    known_keys = {location_identity(loc) for loc in base_locations}
    known_coords = {_coord_key(loc) for loc in base_locations}
    extra_locations: List[Any] = []
    for cand_v in vehicles:
        cand_end = getattr(cand_v, "end_depot", None)
        if cand_end is None:
            continue
        key = location_identity(cand_end)
        coord = _coord_key(cand_end)
        if cand_end.id in known_ids or key in known_keys or coord in known_coords:
            continue
        known_ids.add(cand_end.id)
        known_keys.add(key)
        known_coords.add(coord)
        extra_locations.append(cand_end)
    for index, loc in enumerate(extra_locations):
        if _locations_match(end_depot, loc):
            return extra_start + index
    return vehicle_idx


def build_vehicle_end_node_indices(
    vehicles: Sequence[Any],
    orders: Sequence[Any],
    node_id_to_index: Optional[Mapping[str, int]] = None,
) -> List[Optional[int]]:
    """Precompute end node index per vehicle in O(V + O + E) preserving exact precedence."""
    if not vehicles:
        return []

    veh_by_id: Dict[str, int] = {}
    veh_by_key: Dict[str, int] = {}
    veh_by_coord: Dict[Tuple[float, float], int] = {}
    known_ids: set[str] = set()
    known_keys: set[str] = set()
    known_coords: set[Tuple[float, float]] = set()

    for v_i, cand_v in enumerate(vehicles):
        loc = cand_v.depot
        idx_val = node_id_to_index.get(loc.id, v_i) if node_id_to_index is not None else v_i
        if loc.id:
            known_ids.add(loc.id)
            veh_by_id.setdefault(loc.id, idx_val)
        key = location_identity(loc)
        if key:
            known_keys.add(key)
            veh_by_key.setdefault(key, idx_val)
        coord = _coord_key(loc)
        known_coords.add(coord)
        veh_by_coord.setdefault(coord, idx_val)

    ord_by_id: Dict[str, int] = {}
    ord_by_key: Dict[str, int] = {}
    ord_by_coord: Dict[Tuple[float, float], int] = {}
    base_offset = len(vehicles)
    for o_i, order in enumerate(orders):
        for offset, loc in enumerate((order.pickup_location, order.delivery_location)):
            default_idx = base_offset + 2 * o_i + offset
            idx_val = node_id_to_index.get(loc.id, default_idx) if node_id_to_index is not None else default_idx
            if loc.id:
                known_ids.add(loc.id)
                ord_by_id.setdefault(loc.id, idx_val)
            key = location_identity(loc)
            if key:
                known_keys.add(key)
                ord_by_key.setdefault(key, idx_val)
            coord = _coord_key(loc)
            known_coords.add(coord)
            ord_by_coord.setdefault(coord, idx_val)

    extra_start = len(vehicles) + 2 * len(orders)
    extra_by_id: Dict[str, int] = {}
    extra_by_key: Dict[str, int] = {}
    extra_by_coord: Dict[Tuple[float, float], int] = {}
    extra_count = 0
    for cand_v in vehicles:
        cand_end = getattr(cand_v, "end_depot", None)
        if cand_end is None:
            continue
        key = location_identity(cand_end)
        coord = _coord_key(cand_end)
        if cand_end.id in known_ids or key in known_keys or coord in known_coords:
            continue
        idx_val = extra_start + extra_count
        extra_count += 1
        known_ids.add(cand_end.id)
        known_keys.add(key)
        known_coords.add(coord)
        if cand_end.id:
            extra_by_id.setdefault(cand_end.id, idx_val)
        if key:
            extra_by_key.setdefault(key, idx_val)
        extra_by_coord.setdefault(coord, idx_val)

    result: List[Optional[int]] = []
    for v_i, vehicle in enumerate(vehicles):
        end_depot = getattr(vehicle, "end_depot", None)
        if end_depot is None:
            if not getattr(vehicle, "return_to_depot", True):
                result.append(None)
            elif node_id_to_index is not None:
                result.append(node_id_to_index.get(vehicle.depot.id, v_i))
            else:
                result.append(v_i)
            continue

        if node_id_to_index is not None and end_depot.id in node_id_to_index:
            result.append(node_id_to_index[end_depot.id])
            continue

        if _locations_match(end_depot, vehicle.depot):
            if node_id_to_index is not None:
                result.append(node_id_to_index.get(vehicle.depot.id, v_i))
            else:
                result.append(v_i)
            continue

        e_id = getattr(end_depot, "id", None) or ""
        e_key = location_identity(end_depot)
        e_coord = _coord_key(end_depot)

        # Resolve vehicle depots before orders, preserving sequential first-match precedence.
        v_hits = [
            d[k]
            for d, k in ((veh_by_id, e_id), (veh_by_key, e_key), (veh_by_coord, e_coord))
            if k and k in d
        ]
        if v_hits:
            result.append(min(v_hits) if node_id_to_index is None else (
                next((
                    node_id_to_index.get(cand_v.depot.id, vi)
                    for vi, cand_v in enumerate(vehicles)
                    if _locations_match(end_depot, cand_v.depot)
                ), v_hits[0])
            ))
            continue

        o_hits = [
            d[k]
            for d, k in ((ord_by_id, e_id), (ord_by_key, e_key), (ord_by_coord, e_coord))
            if k and k in d
        ]
        if o_hits:
            result.append(min(o_hits) if node_id_to_index is None else (
                next((
                    node_id_to_index.get(loc.id, base_offset + 2 * oi + off)
                    for oi, ord_obj in enumerate(orders)
                    for off, loc in enumerate((ord_obj.pickup_location, ord_obj.delivery_location))
                    if _locations_match(end_depot, loc)
                ), o_hits[0])
            ))
            continue

        ex_hit = extra_by_id.get(e_id)
        if ex_hit is None:
            ex_hit = extra_by_key.get(e_key)
        if ex_hit is None:
            ex_hit = extra_by_coord.get(e_coord)
        result.append(ex_hit if ex_hit is not None else v_i)

    return result


@dataclass
class DriverRestState:
    continuous_driving_sec: int = 0
    daily_driving_sec: int = 0
    total_driving_sec: int = 0
    # Counters for continuous/daily rest are independent of the calendar week.
    week_index: Optional[int] = None
    week_driving_sec: int = 0
    work_day: Optional[int] = None
    work_sec: int = 0
    overtime_by_day: Optional[dict[int, int]] = None

    def work_limit(self, policy: Any, day: int) -> int:
        extra = (self.overtime_by_day or {}).get(day, 0)
        return policy.max_daily_work_sec + min(extra, policy.max_overtime_minutes * 60)

    def begin_work_day(self, now: int) -> None:
        day = now // 86400
        if day != self.work_day:
            self.work_sec = self.daily_driving_sec if self.work_day is None else 0
            self.work_day = day


def earliest_work_service(arrival: float, duration: int, state: DriverRestState, policy: Any) -> float:
    limit = getattr(policy, "max_daily_work_sec", None)
    if not limit or not is_rest_policy_enabled(policy):
        return arrival
    day = int(arrival) // 86400
    limit = state.work_limit(policy, day)
    if duration > limit:
        return math.inf
    if day == state.work_day and state.work_sec + duration > limit:
        return float((day + 1) * 86400)
    return arrival


def is_rest_policy_enabled(rest_policy: Any) -> bool:
    return rest_policy is not None and bool(getattr(rest_policy, "enabled", True))


def resolve_rest_policy_limits(rest_policy: Any) -> Tuple[int, Optional[int]]:
    """Return (min_inter_trip_rest_sec, max_weekly_driving_sec) when rest policy is enabled."""
    if not is_rest_policy_enabled(rest_policy):
        return 0, None
    min_rest = max(0, int(getattr(rest_policy, "min_inter_trip_rest_sec", 0) or 0))
    raw_weekly = getattr(rest_policy, "max_weekly_driving_sec", None)
    max_weekly = int(raw_weekly) if raw_weekly is not None and int(raw_weekly) > 0 else None
    return min_rest, max_weekly


def estimate_driving_rest_lower_bound_sec(transit_sec: float, rest_policy: Any) -> int:
    """Conservative lower bound on mandatory rest breaks needed for a single leg."""
    if not is_rest_policy_enabled(rest_policy):
        return 0
    drive = max(0, round(transit_sec))
    if drive <= 0:
        return 0
    max_cont = int(rest_policy.max_continuous_driving_sec)
    short_rest = int(rest_policy.short_rest_duration_sec)
    max_daily = int(rest_policy.max_daily_driving_sec)
    daily_rest = int(rest_policy.daily_rest_duration_sec)

    daily_breaks = max(0, (drive - 1) // max_daily) if max_daily > 0 else 0
    if max_cont <= 0:
        short_breaks = 0
    else:
        total_breaks = max(0, (drive - 1) // max_cont)
        short_breaks = max(0, total_breaks - daily_breaks)
    return daily_breaks * daily_rest + short_breaks * short_rest


def _night_rest_window_bounds(rest_policy: Any) -> Optional[Tuple[int, int]]:
    start_tod = getattr(rest_policy, "night_rest_window_start_sec", None)
    end_tod = getattr(rest_policy, "night_rest_window_end_sec", None)
    if start_tod is None or end_tod is None:
        return None
    start_i = int(start_tod) % 86400
    end_i = int(end_tod) % 86400
    if start_i == end_i:
        return None
    return start_i, end_i


def _night_window_wake_or_until(
    t_sec: int,
    start_tod: int,
    end_tod: int,
) -> Tuple[Optional[int], int]:
    """Return (wake_time_sec if inside night window else None, sec_until_next_window)."""
    day_start = (t_sec // 86400) * 86400
    tod = t_sec % 86400
    if start_tod > end_tod:
        if tod >= start_tod:
            return day_start + 86400 + end_tod, 0
        if tod < end_tod:
            return day_start + end_tod, 0
        return None, (day_start + start_tod) - t_sec
    if start_tod <= tod < end_tod:
        return day_start + end_tod, 0
    if tod < start_tod:
        return None, (day_start + start_tod) - t_sec
    return None, (day_start + 86400 + start_tod) - t_sec


def align_service_after_night_rest(
    arrival_sec: float, service_sec: int, rest_policy: Any,
) -> float:
    """Keep the entire handling operation outside the mandatory sleep window."""
    bounds = _night_rest_window_bounds(rest_policy) if is_rest_policy_enabled(rest_policy) else None
    if bounds is None:
        return arrival_sec
    night_span = (bounds[1] - bounds[0]) % 86400
    if service_sec > 86400 - night_span:
        return math.inf
    start = math.ceil(arrival_sec)
    wake, until_night = _night_window_wake_or_until(start, *bounds)
    if wake is not None:
        return float(wake)
    if service_sec > until_night:
        return float(start + until_night + night_span)
    return arrival_sec


def simulate_driving_leg(
    depart_sec: float,
    transit_sec: float,
    state: DriverRestState,
    rest_policy: Any,
    leg_after_sequence: int,
) -> Tuple[float, int, List[RestBreakRecord], DriverRestState, Optional[str]]:
    """Simulate driving a single leg with mandatory continuous and daily rest breaks."""
    if not is_rest_policy_enabled(rest_policy):
        return (
            depart_sec + transit_sec,
            0,
            [],
            DriverRestState(
                continuous_driving_sec=state.continuous_driving_sec,
                daily_driving_sec=state.daily_driving_sec,
                total_driving_sec=state.total_driving_sec,
            ),
            None,
        )

    drive_sec = max(0, round(transit_sec))
    new_state = replace(state)
    max_weekly = getattr(rest_policy, "max_weekly_driving_sec", None)
    origin = getattr(rest_policy, "week_start_sec", None) or 0
    if new_state.week_index is None:
        new_state.week_index = (round(depart_sec) - origin) // WEEK_SEC
        new_state.week_driving_sec = state.total_driving_sec

    max_cont = int(rest_policy.max_continuous_driving_sec)
    short_rest = int(rest_policy.short_rest_duration_sec)
    max_daily = int(rest_policy.max_daily_driving_sec)
    daily_rest = int(rest_policy.daily_rest_duration_sec)
    night_bounds = _night_rest_window_bounds(rest_policy)
    work_limit = getattr(rest_policy, "max_daily_work_sec", None)

    current_t = int(round(depart_sec))
    remaining = drive_sec
    total_rest_sec = 0
    breaks: List[RestBreakRecord] = []

    def _take_daily_rest(at_sec: int) -> int:
        nonlocal total_rest_sec
        wake_now = (
            _night_window_wake_or_until(at_sec, night_bounds[0], night_bounds[1])[0]
            if night_bounds is not None
            else None
        )
        if wake_now is not None:
            rest_end = wake_now
        else:
            rest_end = at_sec + daily_rest
            if night_bounds is not None and rest_end > at_sec:
                wake_after = _night_window_wake_or_until(
                    rest_end, night_bounds[0], night_bounds[1]
                )[0]
                if wake_after is not None:
                    rest_end = wake_after
        if rest_end > at_sec:
            breaks.append(
                RestBreakRecord(
                    leg_after_sequence=leg_after_sequence,
                    reason="DAILY_LIMIT",
                    start_time_sec=at_sec,
                    end_time_sec=rest_end,
                    duration_sec=rest_end - at_sec,
                )
            )
            total_rest_sec += rest_end - at_sec
        new_state.daily_driving_sec = 0
        new_state.continuous_driving_sec = 0
        return rest_end

    while remaining > 0:
        if work_limit:
            new_state.begin_work_day(current_t)
            work_limit = new_state.work_limit(rest_policy, current_t // 86400)
            if new_state.work_sec >= work_limit:
                midnight = (current_t // 86400 + 1) * 86400
                wake = _night_window_wake_or_until(midnight, *night_bounds)[0] if night_bounds else None
                end = max(current_t + daily_rest, wake or midnight)
                breaks.append(RestBreakRecord(
                    leg_after_sequence=leg_after_sequence, reason="DAILY_LIMIT",
                    start_time_sec=current_t, end_time_sec=end, duration_sec=end - current_t,
                ))
                total_rest_sec += end - current_t
                current_t = end
                new_state.daily_driving_sec = new_state.continuous_driving_sec = 0
                continue
        if night_bounds is not None:
            wake_now, until_night = _night_window_wake_or_until(
                current_t, night_bounds[0], night_bounds[1]
            )
            if wake_now is not None:
                current_t = _take_daily_rest(current_t)
                continue
        else:
            until_night = remaining

        if new_state.daily_driving_sec >= max_daily:
            current_t = _take_daily_rest(current_t)
            continue

        if new_state.continuous_driving_sec >= max_cont:
            if short_rest > 0:
                breaks.append(
                    RestBreakRecord(
                        leg_after_sequence=leg_after_sequence,
                        reason="CONTINUOUS_DRIVING",
                        start_time_sec=current_t,
                        end_time_sec=current_t + short_rest,
                        duration_sec=short_rest,
                    )
                )
                current_t += short_rest
                total_rest_sec += short_rest
            new_state.continuous_driving_sec = 0
            continue

        avail_cont = max_cont - new_state.continuous_driving_sec
        avail_daily = max_daily - new_state.daily_driving_sec
        step = min(remaining, avail_cont, avail_daily, until_night)
        if work_limit:
            step = min(step, work_limit - new_state.work_sec, 86400 - current_t % 86400)
            new_state.work_sec += step
        if step <= 0:
            break
        if max_weekly is not None:
            for week, seconds in calendar_week_parts(current_t, current_t + step, origin):
                if new_state.week_index != week:
                    new_state.week_index = week
                    new_state.week_driving_sec = 0
                new_state.week_driving_sec += seconds
                if new_state.week_driving_sec > max_weekly:
                    return depart_sec, 0, [], replace(state), "Vượt giới hạn tổng thời gian lái trong tuần theo chính sách nghỉ lái."
        current_t += step
        remaining -= step
        new_state.continuous_driving_sec += step
        new_state.daily_driving_sec += step
        new_state.total_driving_sec += step

        if remaining > 0:
            if (
                night_bounds is not None
                and _night_window_wake_or_until(
                    current_t, night_bounds[0], night_bounds[1]
                )[0]
                is not None
            ):
                current_t = _take_daily_rest(current_t)
            elif new_state.daily_driving_sec >= max_daily:
                current_t = _take_daily_rest(current_t)
            elif new_state.continuous_driving_sec >= max_cont:
                if short_rest > 0:
                    breaks.append(
                        RestBreakRecord(
                            leg_after_sequence=leg_after_sequence,
                            reason="CONTINUOUS_DRIVING",
                            start_time_sec=current_t,
                            end_time_sec=current_t + short_rest,
                            duration_sec=short_rest,
                        )
                    )
                    current_t += short_rest
                    total_rest_sec += short_rest
                new_state.continuous_driving_sec = 0

    return float(current_t), total_rest_sec, breaks, new_state, None


def apply_driver_rest_credit(
    state: DriverRestState,
    stop_wait_sec: int,
    service_sec: int,
    rest_policy: Any,
    *, service_start: Optional[int] = None,
) -> None:
    if not is_rest_policy_enabled(rest_policy):
        return
    if service_start is not None and getattr(rest_policy, "max_daily_work_sec", None):
        state.begin_work_day(service_start)
        state.work_sec += service_sec
    allowance = service_sec if getattr(rest_policy, "rest_allowance_during_service", True) else 0
    rest_credit = max(0, stop_wait_sec) + max(0, allowance)
    daily_rest = int(rest_policy.daily_rest_duration_sec)
    short_rest = int(rest_policy.short_rest_duration_sec)
    if daily_rest > 0 and rest_credit >= daily_rest:
        state.daily_driving_sec = 0
        state.continuous_driving_sec = 0
    elif short_rest > 0 and rest_credit >= short_rest:
        state.continuous_driving_sec = 0


def extract_wait_daily_rest_breaks(
    wait_start_sec: int,
    wait_end_sec: int,
    rest_policy: Any,
    leg_after_sequence: int,
) -> List[RestBreakRecord]:
    """Split daily/overnight sleep periods out of an idle wait before a stop."""
    if not is_rest_policy_enabled(rest_policy) or wait_end_sec <= wait_start_sec:
        return []
    night_bounds = _night_rest_window_bounds(rest_policy)
    if night_bounds is not None:
        # Even a short idle segment inside fixed sleep hours is sleep, not warehouse wait.
        # Its duration alone does not grant a full daily-rest credit.
        night_span = (night_bounds[1] - night_bounds[0]) % 86400
        breaks: List[RestBreakRecord] = []
        for day in range(wait_start_sec // 86400 - 1, wait_end_sec // 86400 + 1):
            start = max(wait_start_sec, day * 86400 + night_bounds[0])
            end = min(wait_end_sec, day * 86400 + night_bounds[0] + night_span)
            if end > start:
                breaks.append(RestBreakRecord(
                    leg_after_sequence=leg_after_sequence, reason="DAILY_LIMIT",
                    start_time_sec=start, end_time_sec=end, duration_sec=end - start,
                ))
        return breaks
    daily_rest = int(getattr(rest_policy, "daily_rest_duration_sec", 0) or 0)
    if daily_rest <= 0 or wait_end_sec - wait_start_sec < daily_rest:
        return []

    ref_start_tod, ref_end_tod = 22 * 3600, 6 * 3600
    night_span = (ref_end_tod - ref_start_tod) % 86400 or 86400

    first_day = (wait_start_sec // 86400) - 1
    last_day = (wait_end_sec // 86400) + 1
    night_windows: List[Tuple[int, int]] = []
    for day in range(first_day, last_day + 1):
        n_s = day * 86400 + ref_start_tod
        n_e = n_s + night_span
        if n_e > wait_start_sec and n_s < wait_end_sec:
            night_windows.append((n_s, n_e))

    def _night_overlap(start_s: int, end_s: int) -> int:
        return sum(max(0, min(end_s, ne) - max(start_s, ns)) for ns, ne in night_windows)

    breaks: List[RestBreakRecord] = []
    cursor = wait_start_sec
    while wait_end_sec - cursor >= daily_rest:
        max_start = wait_end_sec - daily_rest
        candidates = [cursor, max_start]
        for ns, ne in night_windows:
            candidates.append(min(max_start, max(cursor, ns)))
            candidates.append(min(max_start, max(cursor, ne - daily_rest)))
        best_start = max(
            dict.fromkeys(candidates),
            key=lambda cand: (
                _night_overlap(cand, cand + daily_rest),
                1 if any(cand == ns for ns, _ in night_windows) else 0,
                -cand,
            ),
        )
        best_end = best_start + daily_rest
        breaks.append(
            RestBreakRecord(
                leg_after_sequence=leg_after_sequence,
                reason="DAILY_LIMIT",
                start_time_sec=best_start,
                end_time_sec=best_end,
                duration_sec=daily_rest,
            )
        )
        cursor = best_end

    return breaks


def extract_province_hops(
    vehicle: Any,
    stops: Sequence[ScheduledStop],
    order_by_id: Mapping[str, Any],
    end_location: Optional[Any] = None,
) -> List[str]:
    """Extract ordered province codes traversed by the route without adjacent duplicates."""
    hops: List[str] = []

    def _append_province(loc: Any) -> None:
        if loc is None:
            return
        prov = getattr(loc, "province_code", None) or getattr(loc, "province_name", None)
        if prov and (not hops or hops[-1] != prov):
            hops.append(str(prov))

    _append_province(getattr(vehicle, "depot", None))
    for stop in stops:
        oid = getattr(stop, "allocation_id", None) or getattr(stop, "order_id", "") or ""
        order = order_by_id.get(oid)
        if order is not None:
            loc = order.pickup_location if stop.stop_type == "PICKUP" else order.delivery_location
            _append_province(loc)
    _append_province(end_location)
    return hops


@dataclass
class ScheduledTimelineResult:
    feasible: bool
    reason: str = ""
    scheduled_stops: List[ScheduledStop] = field(default_factory=list)
    route_start_sec: int = 0
    route_end_sec: int = 0
    return_travel_time_sec: int = 0
    return_waiting_time_sec: int = 0
    mandatory_rest_sec: int = 0
    total_driving_sec: int = 0
    rest_breaks: List[RestBreakRecord] = field(default_factory=list)
    total_distance_meters: float = 0.0
    province_hops: List[str] = field(default_factory=list)
    last_stop_rest_state: Optional[DriverRestState] = None
    end_rest_state: Optional[DriverRestState] = None
    first_leg_enroute_rest_sec: int = 0


def _stop_location_object(order: Any, stop_type: str) -> Any:
    return order.pickup_location if stop_type == "PICKUP" else order.delivery_location


def stop_effective_service_seconds(
    order: Any,
    stop_type: str,
    previous_location_key: Optional[str],
    *,
    handled_items: Optional[Sequence[Any]] = None,
) -> Tuple[int, str]:
    """Compute base + weight/package dynamic handling + coalesced warehouse docking."""
    loc = _stop_location_object(order, stop_type)
    per_ton = getattr(loc, "handling_sec_per_ton", 0) or 0
    per_pkg = getattr(loc, "handling_sec_per_package", 0) or 0
    if per_ton > 0 or per_pkg > 0:
        items = order.items if handled_items is None else handled_items
        total_tons = sum(it.weight_kg for it in items) / 1000.0
        dynamic_handling = max(0, round(per_ton * total_tons) + int(per_pkg) * len(items))
    else:
        dynamic_handling = 0
    base_service = int(order.service_seconds(stop_type)) + dynamic_handling

    loc_key = location_identity(loc)
    docking = int(getattr(loc, "docking_time_sec", 0) or 0)
    if docking > 0 and loc_key and loc_key != previous_location_key:
        return base_service + docking, loc_key
    return base_service, loc_key


def needs_interprovincial_timeline(request: Any, vehicle: Any) -> bool:
    """Return True when exact inter-provincial scheduling rules apply to this route."""
    policy = getattr(request, "policy", None)
    if is_rest_policy_enabled(getattr(policy, "driving_rest_policy", None)):
        return True
    if not getattr(vehicle, "return_to_depot", True) or getattr(vehicle, "end_depot", None) is not None:
        return True
    for order in (getattr(request, "orders", None) or ()):
        for loc in (
            getattr(order, "pickup_location", None),
            getattr(order, "delivery_location", None),
        ):
            if loc is None:
                continue
            if (
                int(getattr(loc, "docking_time_sec", 0) or 0) > 0
                or int(getattr(loc, "handling_sec_per_ton", 0) or 0) > 0
                or int(getattr(loc, "handling_sec_per_package", 0) or 0) > 0
                or bool(getattr(loc, "operating_windows", None))
            ):
                return True
    return False


def route_driving_seconds(route: Any) -> int:
    """Return total active driving seconds for a route, deriving from stops if unset."""
    explicit = int(getattr(route, "total_driving_sec", 0) or 0)
    if explicit > 0:
        return explicit
    stop_drive = sum(
        int(getattr(stop, "travel_time_sec", 0) or 0)
        for stop in (getattr(route, "stops", None) or ())
    )
    ret_drive = int(getattr(route, "return_travel_time_sec", 0) or 0)
    if ret_drive == 0:
        cost = getattr(route, "cost", None) or getattr(route, "cost_breakdown", None)
        _ = cost
    return max(0, stop_drive + ret_drive)


WEEK_SEC = 7 * 86_400


def calendar_week_origin(drivers: Iterable[Any]) -> int:
    """Local Monday for day zero. Recover it from adjacent slots in legacy snapshots."""
    slots: dict[int, int] = {}
    for driver in drivers:
        origin = getattr(driver, "week_start_sec", None)
        if origin is not None:
            return int(origin)
        week = getattr(driver, "calendar_week_index", None)
        if week is not None:
            slots[int(driver.service_day_index)] = int(week)
    for day, week in slots.items():
        if slots.get(day - 1) == week - 1:
            return (day * 86400) % WEEK_SEC - WEEK_SEC if day % 7 else 0
    return 0


def calendar_week_parts(start: int, end: int, origin: int) -> Iterable[tuple[int, int]]:
    """Split a half-open DRIVE interval at each local Monday midnight."""
    while start < end:
        week = (start - origin) // WEEK_SEC
        until = min(end, origin + (week + 1) * WEEK_SEC)
        yield week, until - start
        start = until


def calendar_week_totals(
    intervals: Iterable[tuple[int, int]], origin: int,
    reservations: Sequence[tuple[int, int, int]] = (),
) -> dict[int, int]:
    totals: dict[int, int] = {}
    for start, end in intervals:
        for week, seconds in calendar_week_parts(start, end, origin):
            totals[week] = totals.get(week, 0) + seconds
    for start, end, known in reservations:
        for week, seconds in calendar_week_parts(start, end, origin):
            totals[week] = totals.get(week, 0) + min(seconds, known)
    return totals


def published_driving_intervals(route: Any) -> list[tuple[int, int]] | None:
    from .route_timeline import build_route_timeline

    timeline = getattr(route, "timeline", None)
    if not timeline and all(hasattr(route, attr) for attr in ("rest_breaks", "stops", "return_travel_time_sec")):
        if not route.stops or hasattr(route.stops[0], "travel_time_sec"):
            timeline = build_route_timeline(route)
    if timeline is None or not timeline:
        return None
    drives = [(segment.start_time_sec, segment.end_time_sec) for segment in timeline if segment.type == "DRIVE"]
    known = route_driving_seconds(route)
    return drives if not known or sum(end - start for start, end in drives) == known else None


def route_driving_reservation(route: Any) -> tuple[list[tuple[int, int]], tuple[int, int, int] | None]:
    drives = published_driving_intervals(route)
    if drives is not None:
        return drives, None
    known = route_driving_seconds(route)
    start = int(getattr(route, "start_time_sec", 0) or 0)
    end = int(getattr(route, "end_time_sec", 0) or 0)
    # Old snapshots have a verified driving total but no timestamps for each leg.
    # In each window, reserve up to that total, bounded by the overlap with the trip.
    return [], (start, max(end, start + known), known) if known else None


def route_week_totals(route: Any, origin: int) -> dict[int, int]:
    drives, reservation = route_driving_reservation(route)
    return calendar_week_totals(drives, origin, [reservation] if reservation is not None else [])


def driver_driving_history(drivers: Iterable[Any]) -> dict[str, list[tuple[int, int]]]:
    slots = list(drivers)
    origin = calendar_week_origin(slots)
    history: dict[str, list[tuple[int, int]]] = {}
    initial: dict[tuple[str, int], int] = {}
    for driver in slots:
        physical = str(getattr(driver, "source_driver_id", None) or driver.id)
        intervals = getattr(driver, "driving_history_intervals_sec", None)
        if intervals:
            history.setdefault(physical, []).extend(intervals)
        day = int(getattr(driver, "service_day_index", 0) or 0)
        week = (day * 86400 - origin) // WEEK_SEC
        key = (physical, week)
        initial[key] = max(initial.get(key, 0), int(getattr(driver, "initial_weekly_driving_sec", 0) or 0))
    # Slots repeat the same history. Reserve only the additional aggregate carried by a replan.
    totals = {}
    for physical, drives in history.items():
        history[physical] = sorted(set(drives))
        totals[physical] = calendar_week_totals(history[physical], origin)
    for (physical, week), seconds in initial.items():
        extra = seconds - totals.get(physical, {}).get(week, 0)
        if extra > 0:
            monday = origin + week * WEEK_SEC
            history.setdefault(physical, []).append((monday, monday + extra))
    return history


def driver_week_totals(drivers: Iterable[Any], origin: int) -> dict[tuple[str, int], int]:
    return {(physical, week): seconds for physical, intervals in driver_driving_history(drivers).items()
            for week, seconds in calendar_week_totals(intervals, origin).items()}


def max_calendar_driving_seconds(
    intervals: Iterable[tuple[int, int]], origin: int,
    reservations: Sequence[tuple[int, int, int]] = (),
) -> int:
    return max(calendar_week_totals(intervals, origin, reservations).values(), default=0)


def driver_week_index(driver: Any, service_day_index: int) -> int:
    origin = getattr(driver, "week_start_sec", None)
    if origin is not None:
        return (service_day_index * 86400 - origin) // WEEK_SEC
    week_index = getattr(driver, "calendar_week_index", None)
    return service_day_index // 7 if week_index is None else week_index


def check_cross_day_resource_conflicts(
    routes: Sequence[Any],
    vehicle_by_id: Mapping[str, Any],
    *,
    min_inter_trip_rest_sec: int = 0,
    max_weekly_driving_sec: Optional[int] = None,
    driver_by_id: Optional[Mapping[str, Any]] = None,
) -> bool:
    """Return True if any vehicle/driver overlaps, lacks rest, or exceeds weekly driving."""
    day_drivers: set[Tuple[int, str]] = set()
    vehicle_intervals: Dict[str, List[Tuple[int, int, int]]] = {}
    driver_intervals: Dict[str, List[Tuple[int, int, int]]] = {}
    driving_reservations: dict[str, list[tuple[int, int, int]]] = {}
    driving_intervals = driver_driving_history((driver_by_id or {}).values()) if max_weekly_driving_sec else {}
    origin = calendar_week_origin((driver_by_id or {}).values())
    drivers_by_slot = {
        (str(getattr(driver, "source_driver_id", None) or driver.id),
         getattr(driver, "service_day_index", 0)): driver
        for driver in (driver_by_id or {}).values()
    }
    for route in routes:
        day_idx = int(getattr(route, "service_day_index", 0) or 0)
        start_s = int(getattr(route, "start_time_sec", 0) or 0)
        end_s = int(getattr(route, "end_time_sec", 0) or 0)
        plate = getattr(route, "plate_number", None)

        rid = getattr(route, "route_id", None) or getattr(route, "vehicle_id", "")
        veh = vehicle_by_id.get(rid) or vehicle_by_id.get(getattr(route, "vehicle_id", ""))
        phys_veh = (
            getattr(veh, "source_vehicle_id", None) or getattr(veh, "id", None)
            if veh is not None
            else (getattr(route, "vehicle_id", None) or plate)
        )
        if phys_veh:
            existing_v = vehicle_intervals.setdefault(str(phys_veh), [])
            for p_day, p_start, p_end in existing_v:
                if p_day == day_idx or (start_s < p_end and p_start < end_s):
                    return True
            existing_v.append((day_idx, start_s, end_s))

        raw_driver = getattr(route, "driver", None)
        driver_id = getattr(route, "driver_id", None) or (
            getattr(raw_driver, "source_driver_id", None) or getattr(raw_driver, "id", None)
            if raw_driver is not None
            else None
        )
        if driver_id:
            drv_obj = driver_by_id.get(str(driver_id)) if driver_by_id else raw_driver
            phys_driver = str(
                getattr(drv_obj, "source_driver_id", None)
                or getattr(drv_obj, "id", None)
                or driver_id
            )
            slot_driver = drivers_by_slot.get((phys_driver, day_idx), drv_obj)
            if getattr(veh, "crew_branch_id", None) and not is_driver_compatible_with_vehicle(slot_driver, veh):
                return True
            availability_end = getattr(slot_driver, "available_end_sec", None)
            if availability_end is not None and end_s > availability_end:
                return True
            if (day_idx, phys_driver) in day_drivers:
                return True
            day_drivers.add((day_idx, phys_driver))
            driver_intervals.setdefault(phys_driver, []).append(
                (day_idx, start_s, end_s)
            )
            if max_weekly_driving_sec is not None and max_weekly_driving_sec > 0:
                drives, reservation = route_driving_reservation(route)
                driving_intervals.setdefault(phys_driver, []).extend(drives)
                if reservation is not None:
                    driving_reservations.setdefault(phys_driver, []).append(reservation)

    if max_weekly_driving_sec is not None and any(
        max_calendar_driving_seconds(drives, origin, driving_reservations.get(driver_id, ())) > max_weekly_driving_sec
        for driver_id, drives in driving_intervals.items() if driver_id in driver_intervals
    ):
        return True

    rest_gap = max(0, int(min_inter_trip_rest_sec or 0))
    for intervals in driver_intervals.values():
        if len(intervals) <= 1:
            continue
        sorted_ivs = sorted(intervals, key=lambda item: (item[1], item[2], item[0]))
        for (d1, _s1, e1), (d2, s2, _e2) in zip(sorted_ivs, sorted_ivs[1:]):
            if d1 == d2 or s2 < e1 + rest_gap:
                return True

    return False


def calculate_route_toll_vnd(
    toll_matrix_vnd: Optional[Sequence[Sequence[float]]],
    vehicle_index: int,
    vehicle: Any,
    stops: Sequence[Any],
    stop_node_resolver: Any,
    *,
    start_node_index: Optional[int] = None,
    end_node_index: Optional[int] = None,
) -> int:
    """Compute exact leg-by-leg road/BOT toll fee scaled by vehicle toll_factor."""
    if toll_matrix_vnd is None or not stops:
        return 0
    toll_factor = float(getattr(vehicle, "toll_factor", 1.0) or 1.0)
    prev_idx = vehicle_index if start_node_index is None else start_node_index
    total_toll = 0.0
    n_rows = len(toll_matrix_vnd)
    for stop in stops:
        node_idx = stop_node_resolver(stop)
        if (
            node_idx is not None
            and 0 <= prev_idx < n_rows
            and 0 <= node_idx < len(toll_matrix_vnd[prev_idx])
        ):
            total_toll += float(toll_matrix_vnd[prev_idx][node_idx])
            prev_idx = node_idx
    if (
        end_node_index is not None
        and 0 <= prev_idx < n_rows
        and 0 <= end_node_index < len(toll_matrix_vnd[prev_idx])
    ):
        total_toll += float(toll_matrix_vnd[prev_idx][end_node_index])
    return max(0, round(total_toll * toll_factor))


def calculate_route_overnight_allowance_vnd(
    rest_breaks: Sequence[Any],
    rest_policy: Any,
) -> int:
    """Compute driver overnight stay allowance for daily rest stops along the route."""
    if not is_rest_policy_enabled(rest_policy) or not rest_breaks:
        return 0
    per_night = int(getattr(rest_policy, "overnight_allowance_vnd", 0) or 0)
    if per_night <= 0:
        return 0
    daily_breaks = sum(
        1 for br in rest_breaks if getattr(br, "reason", None) == "DAILY_LIMIT"
    )
    return daily_breaks * per_night


@dataclass(slots=True)
class _ScheduledLeg:
    source: Any
    scheduled: Any
    location_key: str
    state: DriverRestState
    breaks: List[RestBreakRecord]
    rest_sec: int
    enroute_rest_sec: int = 0


@dataclass
class InsertionTimeline:
    """Scratch space for one scan of insertion positions on one fixed vehicle.

    The scan reuses immutable stop objects. Separate the base and just-in-time
    passes by departure time, and discard the suffix at the first changed stop.
    """
    by_start: Dict[float, List[_ScheduledLeg]] = field(default_factory=dict)


def schedule_route_timeline(
    *,
    vehicle: Any,
    vehicle_index: int,
    stops: Sequence[ScheduledStop],
    order_by_id: Mapping[str, Any],
    distance_matrix: Sequence[Sequence[float]],
    duration_matrix: Sequence[Sequence[float]],
    stop_node_resolver: Any,
    end_node_index: Optional[int],
    rest_policy: Any = None,
    apply_jit_start: bool = True,
    initial_start_sec: Optional[int] = None,
    initial_rest_state: Optional[DriverRestState] = None,
    initial_location_key: Optional[str] = None,
    initial_delivered_split_groups: Sequence[str] = (),
    insertion_timeline: Optional[InsertionTimeline] = None,
) -> ScheduledTimelineResult:
    """Schedule a stop sequence enforcing time windows, curfews, warehouse hours,
    dynamic handling + docking coalescing, open/custom end-depots, and driving rest breaks.
    """
    if not stops:
        return ScheduledTimelineResult(feasible=True)

    rest_enabled = is_rest_policy_enabled(rest_policy)

    def _run_pass(start_sec: float) -> ScheduledTimelineResult:
        current_time = float(start_sec)
        previous_index = vehicle_index
        previous_loc_key = initial_location_key
        delivered_split_groups = set(initial_delivered_split_groups)
        state = replace(initial_rest_state) if initial_rest_state is not None else DriverRestState()
        prior_driving_sec = state.total_driving_sec
        scheduled: List[ScheduledStop] = []
        all_breaks: List[RestBreakRecord] = []
        total_mandatory_rest = 0
        total_distance = 0.0
        first_leg_enroute_rest_sec = 0
        prefix = insertion_timeline.by_start.setdefault(start_sec, []) if insertion_timeline is not None else None

        for sequence, stop in enumerate(stops, start=1):
            allocation_id = getattr(stop, "allocation_id", None) or getattr(stop, "order_id", "") or ""
            order = order_by_id.get(allocation_id)
            if order is None:
                return ScheduledTimelineResult(False, f"Đơn {allocation_id} không tồn tại")
            node_index = stop_node_resolver(stop)
            if node_index is None:
                return ScheduledTimelineResult(False, f"Không tìm thấy node cho điểm dừng {stop.location_id}")

            if stop.stop_type == "PICKUP" and order.split_group_id and order.split_group_id in delivered_split_groups:
                return ScheduledTimelineResult(False, "Không lấy thêm phần của cùng yêu cầu sau khi đã bắt đầu giao")
            if stop.stop_type == "DELIVERY" and order.split_group_id:
                delivered_split_groups.add(order.split_group_id)

            leg_dist = float(distance_matrix[previous_index][node_index])
            travel_time = float(duration_matrix[previous_index][node_index])
            if travel_time < 0 or leg_dist < 0:
                return ScheduledTimelineResult(False, "Ma trận đường đi chứa giá trị âm")
            total_distance += leg_dist

            if prefix is not None and sequence <= len(prefix):
                saved = prefix[sequence - 1]
                if saved.source is stop:
                    scheduled.append(saved.scheduled)
                    current_time = float(saved.scheduled.departure_time_sec)
                    previous_index = node_index
                    previous_loc_key = saved.location_key
                    state = saved.state
                    total_mandatory_rest += saved.rest_sec
                    all_breaks.extend(saved.breaks)
                    if sequence == 1:
                        first_leg_enroute_rest_sec = saved.enroute_rest_sec
                    continue
                del prefix[sequence - 1:]

            leg_start = current_time
            arr_after_drive, enroute_rest_sec, leg_breaks, state, fail_msg = simulate_driving_leg(
                leg_start, travel_time, state, rest_policy, sequence - 1
            )
            if fail_msg is not None:
                return ScheduledTimelineResult(False, fail_msg)

            total_mandatory_rest += enroute_rest_sec
            all_breaks.extend(leg_breaks)

            window_start = (
                order.pickup_window_start_sec
                if stop.stop_type == "PICKUP"
                else order.delivery_window_start_sec
            )
            window_end = (
                order.pickup_window_end_sec
                if stop.stop_type == "PICKUP"
                else order.delivery_window_end_sec
            )
            # After split allocations are merged under the source order ID, the
            # route may visit the same warehouse once for each distinct load.
            handled = stop.items_loaded if stop.stop_type == "PICKUP" else stop.items_unloaded
            handled_items = None
            if handled and len(handled) < len(order.items):
                ids = set(handled)
                handled_items = [item for item in order.items if item.id in ids]
                if len(handled_items) != len(handled):
                    return ScheduledTimelineResult(False, "Kiện tại điểm dừng không khớp đơn hàng")
            service_duration, previous_loc_key = stop_effective_service_seconds(
                order, stop.stop_type, previous_loc_key, handled_items=handled_items
            )
            loc = _stop_location_object(order, stop.stop_type)
            op_windows = getattr(loc, "operating_windows", None)
            curfews = (
                order.pickup_curfew_windows
                if stop.stop_type == "PICKUP"
                else order.delivery_curfew_windows
            )
            final_arrival = earliest_work_service(max(arr_after_drive, float(window_start)),
                                                  service_duration, state, rest_policy)
            latest_arrival = min(window_end, vehicle.available_end_sec)
            # Each rule can push service into another rule's closed window.
            # Iterate monotonically until all agree, or the real planning horizon ends.
            while final_arrival <= latest_arrival:
                aligned = align_service_after_night_rest(final_arrival, service_duration, rest_policy)
                if not math.isfinite(aligned):
                    final_arrival = aligned
                    break
                if curfews:
                    aligned = advance_past_curfews(
                        aligned, service_duration, float(vehicle.payload_limit_kg), curfews,
                    )
                if op_windows:
                    aligned = align_arrival_with_warehouse_hours(aligned, service_duration, op_windows)
                if aligned == final_arrival:
                    break
                final_arrival = aligned
            if not math.isfinite(final_arrival) or final_arrival > window_end + 0.01 or final_arrival > vehicle.available_end_sec:
                return ScheduledTimelineResult(
                    False,
                    f"{stop.stop_type} đơn {order.order_number} vượt khung giờ hoặc ca xe",
                )

            arrival = int(round(final_arrival))
            departure = arrival + service_duration
            if departure > vehicle.available_end_sec:
                return ScheduledTimelineResult(
                    False,
                    f"Xe {vehicle.plate_number} vượt thời gian khả dụng khi rời điểm {stop.location_name}",
                )

            leg_elapsed = max(0, arrival - int(round(leg_start)))
            if rest_enabled:
                travel_seconds = min(leg_elapsed, max(0, int(round(travel_time))))
            else:
                travel_seconds = min(leg_elapsed, max(0, int(round(travel_time))))
            waiting_seconds = max(0, leg_elapsed - travel_seconds)

            stop_wait_only = max(0, arrival - int(round(arr_after_drive)))
            wait_start = min(arrival, int(round(arr_after_drive)))
            wait_breaks = extract_wait_daily_rest_breaks(
                wait_start, arrival, rest_policy, sequence - 1
            )
            wait_rest_sec = sum(br.duration_sec for br in wait_breaks)
            total_mandatory_rest += wait_rest_sec
            all_breaks.extend(wait_breaks)
            if sequence == 1:
                first_leg_enroute_rest_sec = enroute_rest_sec
            apply_driver_rest_credit(state, stop_wait_only, service_duration, rest_policy, service_start=arrival)

            scheduled.append(
                _copy_scheduled_stop_with_times(
                    stop,
                    sequence=sequence,
                    arrival_time_sec=arrival,
                    departure_time_sec=departure,
                    travel_time_sec=travel_seconds,
                    waiting_time_sec=waiting_seconds,
                    service_time_sec=service_duration,
                )
            )
            current_time = float(departure)
            previous_index = node_index
            if prefix is not None:
                # simulate_driving_leg creates a new state for the next leg.
                prefix.append(_ScheduledLeg(
                    stop,
                    scheduled[-1],
                    previous_loc_key,
                    state,
                    list(leg_breaks) + wait_breaks,
                    enroute_rest_sec + wait_rest_sec,
                    enroute_rest_sec,
                ))

        last_stop_rest_state = state
        if end_node_index is None:
            return_travel = 0
            return_waiting = 0
            route_end = int(round(current_time))
        else:
            ret_dist = float(distance_matrix[previous_index][end_node_index])
            ret_dur = float(duration_matrix[previous_index][end_node_index])
            if ret_dur < 0 or ret_dist < 0:
                return ScheduledTimelineResult(False, "Ma trận chặng về chứa giá trị âm")
            total_distance += ret_dist
            ret_arr, ret_rest_sec, ret_breaks, state, fail_msg = simulate_driving_leg(
                current_time, ret_dur, state, rest_policy, len(stops)
            )
            if fail_msg is not None:
                return ScheduledTimelineResult(False, fail_msg)
            total_mandatory_rest += ret_rest_sec
            all_breaks.extend(ret_breaks)
            route_end = int(round(ret_arr))
            if route_end > vehicle.available_end_sec:
                return ScheduledTimelineResult(
                    False,
                    f"Xe {vehicle.plate_number} không kịp về điểm kết thúc trong ca",
                )
            ret_elapsed = max(0, route_end - int(round(current_time)))
            return_travel = min(ret_elapsed, max(0, int(round(ret_dur))))
            return_waiting = max(0, ret_elapsed - return_travel)

        end_location = resolve_vehicle_end_location(vehicle, scheduled, order_by_id)
        hops = extract_province_hops(vehicle, scheduled, order_by_id, end_location)
        return ScheduledTimelineResult(
            feasible=True,
            scheduled_stops=scheduled,
            route_start_sec=int(round(start_sec)),
            route_end_sec=route_end,
            return_travel_time_sec=return_travel,
            return_waiting_time_sec=return_waiting,
            mandatory_rest_sec=total_mandatory_rest,
            total_driving_sec=(
                state.total_driving_sec - prior_driving_sec
                if rest_enabled
                else return_travel + sum(stop.travel_time_sec for stop in scheduled)
            ),
            rest_breaks=all_breaks,
            total_distance_meters=total_distance,
            province_hops=hops,
            last_stop_rest_state=last_stop_rest_state,
            end_rest_state=state,
            first_leg_enroute_rest_sec=first_leg_enroute_rest_sec,
        )

    base_start = float(vehicle.available_start_sec if initial_start_sec is None else initial_start_sec)
    first_pass = _run_pass(base_start)
    if not first_pass.feasible or not apply_jit_start:
        return first_pass

    first_stop = first_pass.scheduled_stops[0]
    jit_start = max(
        int(round(base_start)),
        first_stop.arrival_time_sec - first_stop.travel_time_sec - first_pass.first_leg_enroute_rest_sec,
    )
    if jit_start <= int(round(base_start)):
        return first_pass

    second_pass = _run_pass(float(jit_start))
    if second_pass.feasible:
        return second_pass
    return first_pass


def _copy_scheduled_stop_with_times(
    stop: Any,
    *,
    sequence: int,
    arrival_time_sec: int,
    departure_time_sec: int,
    travel_time_sec: int,
    waiting_time_sec: int,
    service_time_sec: int,
) -> Any:
    """Update both Pydantic ScheduledStop and lightweight dataclass ScheduledStop."""
    if hasattr(stop, "model_copy"):
        return stop.model_copy(
            update={
                "sequence": sequence,
                "arrival_time_sec": arrival_time_sec,
                "departure_time_sec": departure_time_sec,
                "travel_time_sec": travel_time_sec,
                "waiting_time_sec": waiting_time_sec,
                "service_time_sec": service_time_sec,
            }
        )
    return replace(
        stop,
        sequence=sequence,
        arrival_time_sec=arrival_time_sec,
        departure_time_sec=departure_time_sec,
        travel_time_sec=travel_time_sec,
        waiting_time_sec=waiting_time_sec,
        service_time_sec=service_time_sec,
    )


def _haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    rlat1, rlon1, rlat2, rlon2 = (
        math.radians(lat1),
        math.radians(lon1),
        math.radians(lat2),
        math.radians(lon2),
    )
    dlat = rlat2 - rlat1
    dlon = rlon2 - rlon1
    a = math.sin(dlat / 2.0) ** 2 + math.cos(rlat1) * math.cos(rlat2) * math.sin(dlon / 2.0) ** 2
    return 6371.0 * 2.0 * math.asin(min(1.0, math.sqrt(max(0.0, a))))


@dataclass
class FleetRegionContext:
    """Regional clustering of vehicles/branches for local-driver preference and cluster search."""

    has_multi_region: bool
    vehicle_region: Tuple[Optional[str], ...]
    unique_province_region: Dict[str, str]
    region_depot_coords: Dict[str, Tuple[Tuple[float, float], ...]]
    region_depot_nodes: Dict[str, Tuple[int, ...]]
    distance_matrix: Optional[Sequence[Sequence[float]]] = None
    location_region_cache: Dict[str, Optional[str]] = field(default_factory=dict)


def build_fleet_region_context(
    vehicles: Sequence[Any],
    distance_matrix: Optional[Sequence[Sequence[float]]] = None,
    node_id_to_index: Optional[Mapping[str, int]] = None,
    drivers: Optional[Sequence[Any]] = None,
) -> FleetRegionContext:
    """Identify geographically distinct operating regions across branches/depots (>= 150 km)."""
    if not vehicles:
        return FleetRegionContext(False, (), {}, {}, {}, distance_matrix)

    branch_ids = {
        str(b)
        for v in vehicles
        if (b := getattr(v, "crew_branch_id", None)) is not None
        and not str(b).startswith("cont:")
    }
    cont_mask = [
        str(getattr(v, "crew_branch_id", None) or "").startswith("cont:")
        for v in vehicles
    ]
    raw_regions: List[Optional[str]] = []
    if len(branch_ids) >= 2:
        for idx, v in enumerate(vehicles):
            if cont_mask[idx]:
                raw_regions.append(None)
                continue
            b = getattr(v, "crew_branch_id", None)
            raw_regions.append(str(b) if b else None)
    else:
        # Cluster depots >= 250 km apart when branch IDs are not populated across regions.
        clusters: List[Tuple[str, float, float, Optional[str]]] = []
        for idx, v in enumerate(vehicles):
            dep = (
                (getattr(v, "end_depot", None) or getattr(v, "depot", None))
                if cont_mask[idx]
                else getattr(v, "depot", None)
            )
            if dep is None:
                raw_regions.append(None)
                continue
            lat = float(getattr(dep, "latitude", 0.0) or 0.0)
            lon = float(getattr(dep, "longitude", 0.0) or 0.0)
            if abs(lat) < 0.05 and abs(lon) < 0.05:
                raw_regions.append(None)
                continue
            matched: Optional[str] = None
            for cid, c_lat, c_lon, _ in clusters:
                if _haversine_km(lat, lon, c_lat, c_lon) < 250.0:
                    matched = cid
                    break
            if matched is None:
                matched = f"region_{len(clusters)}"
                clusters.append((matched, lat, lon, getattr(dep, "province_code", None)))
            raw_regions.append(matched)

    coords_by_reg: Dict[str, Set[Tuple[float, float]]] = {}
    nodes_by_reg: Dict[str, Set[int]] = {}
    provs_by_reg: Dict[str, Set[str]] = {}
    for idx, v in enumerate(vehicles):
        reg = raw_regions[idx]
        if reg is None:
            continue
        dep = (
            (getattr(v, "end_depot", None) or getattr(v, "depot", None))
            if cont_mask[idx]
            else getattr(v, "depot", None)
        )
        if dep is None:
            continue
        lat = float(getattr(dep, "latitude", 0.0) or 0.0)
        lon = float(getattr(dep, "longitude", 0.0) or 0.0)
        if abs(lat) >= 0.05 or abs(lon) >= 0.05:
            coords_by_reg.setdefault(reg, set()).add((round(lat, 6), round(lon, 6)))
        if node_id_to_index is not None:
            dep_id = getattr(dep, "id", None)
            if dep_id and dep_id in node_id_to_index:
                nodes_by_reg.setdefault(reg, set()).add(int(node_id_to_index[dep_id]))
        prov = getattr(dep, "province_code", None)
        if prov:
            provs_by_reg.setdefault(reg, set()).add(str(prov).strip().upper())
        if drivers is not None and idx < len(drivers):
            d_prov = getattr(drivers[idx], "home_province_code", None)
            if d_prov:
                provs_by_reg.setdefault(reg, set()).add(str(d_prov).strip().upper())

    if len(branch_ids) >= 2 and any(cont_mask):
        # Resolve Day-2+ continuation vehicles ("cont:<driver>") back to their true branch region
        # via end_depot (original depot) or driver home province instead of forming a pseudo-region.
        for idx, v in enumerate(vehicles):
            if not cont_mask[idx]:
                continue
            home_dep = getattr(v, "end_depot", None) or getattr(v, "depot", None)
            d_prov = (
                getattr(drivers[idx], "home_province_code", None)
                if drivers is not None and idx < len(drivers)
                else None
            )
            matched_reg: Optional[str] = None
            cand_prov = getattr(home_dep, "province_code", None) or d_prov
            if cand_prov:
                cleaned_p = str(cand_prov).strip().upper()
                matching_regs = [r for r, ps in provs_by_reg.items() if cleaned_p in ps]
                if len(matching_regs) == 1:
                    matched_reg = matching_regs[0]
            if matched_reg is None and home_dep is not None:
                h_lat = float(getattr(home_dep, "latitude", 0.0) or 0.0)
                h_lon = float(getattr(home_dep, "longitude", 0.0) or 0.0)
                if abs(h_lat) >= 0.05 or abs(h_lon) >= 0.05:
                    best_pair = min(
                        (
                            (
                                min(_haversine_km(h_lat, h_lon, d_lat, d_lon) for d_lat, d_lon in pts),
                                reg,
                            )
                            for reg, pts in coords_by_reg.items()
                            if pts
                        ),
                        key=lambda item: item[0],
                        default=None,
                    )
                    if best_pair is not None and best_pair[0] <= 150.0:
                        matched_reg = best_pair[1]
            raw_regions[idx] = matched_reg

    valid_regs = [reg for reg, pts in coords_by_reg.items() if pts]
    has_geo_separation = False
    for i in range(len(valid_regs)):
        r_a = valid_regs[i]
        for j in range(i + 1, len(valid_regs)):
            r_b = valid_regs[j]
            min_km = min(
                _haversine_km(la, lo, lb, lob)
                for la, lo in coords_by_reg[r_a]
                for lb, lob in coords_by_reg[r_b]
            )
            if min_km >= 150.0:
                has_geo_separation = True
                break
        if has_geo_separation:
            break

    if not has_geo_separation:
        return FleetRegionContext(False, tuple(raw_regions), {}, {}, {}, distance_matrix)

    prov_to_regs: Dict[str, Set[str]] = {}
    for reg, provs in provs_by_reg.items():
        for p in provs:
            prov_to_regs.setdefault(p, set()).add(reg)
    unique_prov_reg = {
        p: next(iter(regs))
        for p, regs in prov_to_regs.items()
        if len(regs) == 1
    }

    return FleetRegionContext(
        has_multi_region=True,
        vehicle_region=tuple(raw_regions),
        unique_province_region=unique_prov_reg,
        region_depot_coords={reg: tuple(sorted(pts)) for reg, pts in coords_by_reg.items()},
        region_depot_nodes={reg: tuple(sorted(ns)) for reg, ns in nodes_by_reg.items()},
        distance_matrix=distance_matrix,
    )


def resolve_location_region(
    ctx: FleetRegionContext,
    location: Any,
    node_index: Optional[int] = None,
) -> Optional[str]:
    """Resolve a pickup/delivery location to its regional cluster, or None if indeterminate."""
    if not ctx.has_multi_region or location is None:
        return None
    cache_key = location_identity(location)
    if cache_key and cache_key in ctx.location_region_cache:
        return ctx.location_region_cache[cache_key]

    prov = getattr(location, "province_code", None)
    if prov:
        cleaned = str(prov).strip().upper()
        matched_prov = ctx.unique_province_region.get(cleaned)
        if matched_prov is not None:
            if cache_key:
                ctx.location_region_cache[cache_key] = matched_prov
            return matched_prov

    ranked: List[Tuple[float, str]] = []
    if ctx.distance_matrix is not None and node_index is not None and node_index < len(ctx.distance_matrix):
        row = ctx.distance_matrix[node_index]
        for reg, nodes in ctx.region_depot_nodes.items():
            best_m = min((float(row[n]) for n in nodes if n < len(row) and row[n] >= 0), default=float("inf"))
            if math.isfinite(best_m):
                ranked.append((best_m, reg))
    if not ranked:
        lat = float(getattr(location, "latitude", 0.0) or 0.0)
        lon = float(getattr(location, "longitude", 0.0) or 0.0)
        if abs(lat) >= 0.05 or abs(lon) >= 0.05:
            for reg, pts in ctx.region_depot_coords.items():
                best_m = min(_haversine_km(lat, lon, d_lat, d_lon) * 1000.0 for d_lat, d_lon in pts)
                ranked.append((best_m, reg))

    result: Optional[str] = None
    if ranked:
        ranked.sort(key=lambda item: item[0])
        best_m, best_reg = ranked[0]
        second_m = ranked[1][0] if len(ranked) > 1 else None
        if best_m <= 150_000.0 or (second_m is not None and best_m * 1.4 <= second_m):
            result = best_reg

    if cache_key:
        ctx.location_region_cache[cache_key] = result
    return result


def is_order_out_of_vehicle_region(
    ctx: FleetRegionContext,
    order: Any,
    vehicle_index: int,
    p_node: Optional[int] = None,
    d_node: Optional[int] = None,
) -> bool:
    """Return True when BOTH pickup and delivery lie inside other regions than vehicle's home."""
    if not ctx.has_multi_region or vehicle_index < 0 or vehicle_index >= len(ctx.vehicle_region):
        return False
    v_reg = ctx.vehicle_region[vehicle_index]
    if v_reg is None:
        return False
    p_reg = resolve_location_region(ctx, getattr(order, "pickup_location", None), p_node)
    d_reg = resolve_location_region(ctx, getattr(order, "delivery_location", None), d_node)
    return bool(p_reg is not None and d_reg is not None and p_reg != v_reg and d_reg != v_reg)


def resolve_order_intra_region(
    ctx: FleetRegionContext,
    order: Any,
    p_node: Optional[int] = None,
    d_node: Optional[int] = None,
) -> Optional[str]:
    """Return the region key when both pickup and delivery lie in the same region."""
    if not ctx.has_multi_region:
        return None
    p_reg = resolve_location_region(ctx, getattr(order, "pickup_location", None), p_node)
    d_reg = resolve_location_region(ctx, getattr(order, "delivery_location", None), d_node)
    if p_reg is not None and p_reg == d_reg:
        return p_reg
    return None


def out_of_region_order_metrics(
    ctx: FleetRegionContext,
    routes: Sequence[Tuple[int, Sequence[Any]]],
    order_by_id: Mapping[str, Any],
    penalty_per_order_vnd: int,
    node_id_to_index: Optional[Mapping[str, int]] = None,
) -> Tuple[int, int]:
    """Count distinct out-of-region orders across routes and compute search/selection guidance."""
    if not ctx.has_multi_region or penalty_per_order_vnd <= 0:
        return 0, 0
    seen_out_sources: Set[Tuple[int, str]] = set()
    for v_idx, stops in routes:
        if not stops or v_idx < 0 or v_idx >= len(ctx.vehicle_region):
            continue
        for st in stops:
            if getattr(st, "stop_type", "") != "PICKUP":
                continue
            alloc_id = getattr(st, "allocation_id", None)
            raw_oid = getattr(st, "order_id", None)
            order = order_by_id.get(alloc_id) if alloc_id else None
            if order is None and raw_oid:
                order = order_by_id.get(raw_oid)
            if order is None:
                continue
            oid = alloc_id or raw_oid or ""
            p_node = (
                node_id_to_index.get(getattr(order.pickup_location, "id", ""))
                if node_id_to_index is not None
                else None
            )
            d_node = (
                node_id_to_index.get(getattr(order.delivery_location, "id", ""))
                if node_id_to_index is not None
                else None
            )
            if is_order_out_of_vehicle_region(ctx, order, v_idx, p_node, d_node):
                src_id = getattr(order, "source_order_id", None) or getattr(order, "id", oid)
                seen_out_sources.add((v_idx, str(src_id)))
    cnt = len(seen_out_sources)
    return cnt, cnt * int(penalty_per_order_vnd)
