"""Shared physical packing rules: orientation locks, fragile protection, and top-load limits."""

from __future__ import annotations

from decimal import Decimal
from typing import Any, Literal, Mapping, Optional, Sequence, Tuple

from .models import PlacedItem


_EPS = 0.01
_FRAGILE_PROXIMITY_CM = 2.0


def normalize_allowed_orientations(
    allowed_orientations: Optional[Sequence[str]],
) -> Optional[list[Literal["LWH", "WLH"]]]:
    """Validate and deduplicate floor-only orientation declarations."""
    if allowed_orientations is None:
        return None
    normalized: list[Literal["LWH", "WLH"]] = []
    for entry in allowed_orientations:
        if entry == "LWH" and "LWH" not in normalized:
            normalized.append("LWH")
        elif entry == "WLH" and "WLH" not in normalized:
            normalized.append("WLH")
        elif entry not in ("LWH", "WLH"):
            raise ValueError(f"Invalid floor orientation: {entry!r}")
    if not normalized:
        raise ValueError("allowed_orientations cannot be empty")
    return normalized


def is_floor_rotation_locked(item: Any) -> bool:
    """Return True when the package explicitly locks 90-degree floor rotation."""
    allowed = getattr(item, "allowed_orientations", None)
    if allowed is not None:
        return "WLH" not in allowed
    return not bool(getattr(item, "can_rotate", True))


def resolve_can_rotate(
    item: Any,
    *,
    d11_default: Optional[bool] = None,
) -> bool:
    """Resolve effective 0/90-degree floor rotation permission.

    When `allowed_orientations` is explicitly declared (e.g. `["LWH"]`), it always
    takes precedence over D11 defaults. When omitted (`None`), `d11_default` lets
    baseline production solvers honor D11 (`True`) while keeping direct checks true
    to `item.can_rotate`.
    """
    allowed = getattr(item, "allowed_orientations", None)
    if allowed is not None:
        return "WLH" in allowed
    if d11_default is not None:
        return bool(d11_default)
    return bool(getattr(item, "can_rotate", True))


class FloorFragilityContext:
    """Precomputed floor fragile and non-fragile subsets reused across candidate points."""

    __slots__ = ("fragile_items", "non_fragile_items")

    def __init__(
        self,
        *,
        fragile_items: Tuple[Tuple[float, float, float, float, float], ...],
        non_fragile_items: Tuple[Tuple[float, float, float, float, float], ...],
    ) -> None:
        self.fragile_items = fragile_items
        self.non_fragile_items = non_fragile_items


def build_floor_fragility_context(
    entries: Sequence[Tuple[float, float, float, float, float, str]],
    floor_width_cm: float = 0.0,
) -> FloorFragilityContext:
    """Precompute floor fragile/non-fragile item geometry tuples."""
    del floor_width_cm
    fragile_items = []
    non_fragile_items = []
    for ox, oy, ol, ow, weight_kg, kind in entries:
        pw = float(weight_kg or 0.0)
        geom = (ox, oy, ox + ol, oy + ow, pw)
        if kind == "FRAGILE":
            fragile_items.append(geom)
        else:
            non_fragile_items.append(geom)
    return FloorFragilityContext(
        fragile_items=tuple(fragile_items),
        non_fragile_items=tuple(non_fragile_items),
    )


def score_candidate_fragility_ctx(
    ctx: FloorFragilityContext,
    *,
    cand_x: float,
    cand_y: float,
    cand_l: float,
    cand_w: float,
    cand_weight_kg: float,
    cand_cargo_kind: str,
    floor_width_cm: float,
) -> float:
    """Score fragile adjacency against a precomputed context."""
    cw = max(0.0, float(cand_weight_kg or 0.0))
    cand_is_fragile = cand_cargo_kind == "FRAGILE"
    if not cand_is_fragile and not ctx.fragile_items:
        return 0.0

    fragile_penalty = 0.0
    left_pinch = cand_y <= _FRAGILE_PROXIMITY_CM
    right_pinch = cand_y + cand_w >= floor_width_cm - _FRAGILE_PROXIMITY_CM
    cand_x2 = cand_x + cand_l
    cand_y2 = cand_y + cand_w

    if cand_is_fragile:
        for ox, oy, ox2, oy2, other_weight in ctx.non_fragile_items:
            x_gap = ox - cand_x2 if ox > cand_x2 else (cand_x - ox2 if cand_x > ox2 else 0.0)
            y_gap = oy - cand_y2 if oy > cand_y2 else (cand_y - oy2 if cand_y > oy2 else 0.0)
            y_ov = (cand_y2 if cand_y2 < oy2 else oy2) - (cand_y if cand_y > oy else oy)
            x_ov = (cand_x2 if cand_x2 < ox2 else ox2) - (cand_x if cand_x > ox else ox)
            if not ((x_gap <= _FRAGILE_PROXIMITY_CM and y_ov > _EPS) or (y_gap <= _FRAGILE_PROXIMITY_CM and x_ov > _EPS)):
                continue
            if other_weight >= max(20.0, cw * 1.5):
                fragile_penalty += min(4.0, other_weight / max(cw, 1.0) * 0.5)
            if x_ov > _EPS:
                if oy2 <= cand_y + _FRAGILE_PROXIMITY_CM:
                    left_pinch = True
                if oy >= cand_y2 - _FRAGILE_PROXIMITY_CM:
                    right_pinch = True
        if left_pinch and right_pinch:
            fragile_penalty += 0.6
    else:
        for ox, oy, ox2, oy2, other_weight in ctx.fragile_items:
            x_gap = ox - cand_x2 if ox > cand_x2 else (cand_x - ox2 if cand_x > ox2 else 0.0)
            y_gap = oy - cand_y2 if oy > cand_y2 else (cand_y - oy2 if cand_y > oy2 else 0.0)
            y_ov = (cand_y2 if cand_y2 < oy2 else oy2) - (cand_y if cand_y > oy else oy)
            x_ov = (cand_x2 if cand_x2 < ox2 else ox2) - (cand_x if cand_x > ox else ox)
            if not ((x_gap <= _FRAGILE_PROXIMITY_CM and y_ov > _EPS) or (y_gap <= _FRAGILE_PROXIMITY_CM and x_ov > _EPS)):
                continue
            if cw >= max(20.0, other_weight * 1.5):
                fragile_penalty += min(4.0, cw / max(other_weight, 1.0) * 0.5)

    return round(fragile_penalty, 4)


def score_candidate_fragility(
    *,
    cand_x: float,
    cand_y: float,
    cand_l: float,
    cand_w: float,
    cand_weight_kg: float,
    cand_cargo_kind: str,
    current_placed: Sequence[PlacedItem],
    cargo_kind_by_id: Mapping[str, str],
    floor_length_cm: float,
    floor_width_cm: float,
) -> float:
    """Return fragile_adjacency_penalty >= 0 discouraging pinching FRAGILE cargo next to heavier items."""
    del floor_length_cm
    ctx = build_floor_fragility_context(
        [
            (
                float(p.x),
                float(p.y),
                float(p.length_cm),
                float(p.width_cm),
                float(getattr(p, "weight_kg", 0.0) or 0.0),
                cargo_kind_by_id.get(p.item_id, "UNCLASSIFIED"),
            )
            for p in current_placed
        ],
        floor_width_cm,
    )
    return score_candidate_fragility_ctx(
        ctx,
        cand_x=cand_x,
        cand_y=cand_y,
        cand_l=cand_l,
        cand_w=cand_w,
        cand_weight_kg=cand_weight_kg,
        cand_cargo_kind=cand_cargo_kind,
        floor_width_cm=floor_width_cm,
    )


def exceeds_top_load_limit(
    above_weight_kg: Decimal,
    base_weight_kg: Any,
    max_top_load_g: Optional[int],
    max_top_load_percent: int,
) -> bool:
    """Reject stacking when cumulative upper weight exceeds policy percent or packaging max_top_load_g."""
    if max_top_load_g is None:
        return True
    base_w = Decimal(str(base_weight_kg))
    pct = Decimal(str(max_top_load_percent))
    if above_weight_kg * Decimal("100") > base_w * pct:
        return True
    if above_weight_kg * Decimal("1000") > Decimal(str(max_top_load_g)):
        return True
    return False
