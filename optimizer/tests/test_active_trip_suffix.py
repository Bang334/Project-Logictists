from app.active_trip_suffix import ActiveSuffixRequest, optimize_active_suffix
from app.models import default_stacking_policy


def request(*, stacked: bool = False, blocked: bool = False) -> ActiveSuffixRequest:
    packages = []
    for index, package_id in enumerate(("B", "C", "D")):
        pose = dict(x=80, y=index * 30, z=0)
        support = None
        if blocked and package_id in {"B", "C"}:
            if stacked:
                pose = dict(x=80, y=0, z=20 if package_id == "B" else 0)
                support = "C" if package_id == "B" else None
            else:
                pose = dict(x=20 if package_id == "C" else 80, y=0, z=0)
        packages.append({
            "item": {"id": package_id, "order_id": package_id, "length_cm": 20, "width_cm": 20,
                     "height_cm": 20, "weight_kg": 1 if support else 10},
            **pose, "placed_length_cm": 20, "placed_width_cm": 20, "placed_height_cm": 20,
            "support_item_id": support,
        })
    return ActiveSuffixRequest.model_validate({
        "vehicle": {"id": "truck", "plate_number": "test", "length_cm": 100, "width_cm": 80,
                    "height_cm": 100, "payload_limit_kg": 500},
        "stacking": default_stacking_policy() if stacked else None,
        "onboard": packages,
        "deliveries": [{"id": item, "package_ids": [item], "allowed_slots": [0, 1, 2]} for item in ("B", "C", "D")],
        "leg_slots_sec": [60, 60, 60],
        "distance_m": [[0, 100, 80, 200], [100, 0, 100, 80], [80, 80, 0, 100], [200, 80, 100, 0]],
        "duration_sec": [[0, 60, 50, 120], [60, 0, 60, 50], [50, 50, 0, 60], [120, 50, 60, 0]],
    })


def test_safe_reorder_leaves_remaining_parcels_in_their_original_positions():
    result = optimize_active_suffix(request())
    assert result.saved_distance_m == 60
    assert [step.stop_id for step in result.steps] == ["C", "B", "D"]
    assert result.steps[0].unload_sequence == ["C"]
    assert [[path.item_id for path in step.unload_paths] for step in result.steps] == [["C"], ["B"], ["D"]]
    assert [(p.item_id, p.x, p.y, p.z) for p in result.steps[0].placed_items] == [("B", 80, 0, 0), ("D", 80, 60, 0)]


def test_keeps_floor_cargo_that_blocks_a_shorter_delivery_order():
    data = request(blocked=True)
    # B blocks C from the rear door across this single-width lane.
    data.vehicle.width_cm = 20
    data.onboard[-1].y = 0
    data.onboard[-1].x = 45
    assert optimize_active_suffix(data).steps == []


def test_keeps_support_until_the_upper_parcel_is_unloaded():
    assert optimize_active_suffix(request(stacked=True, blocked=True)).steps == []


def test_parcel_due_after_a_later_pickup_remains_on_the_truck():
    data = request()
    carry = data.onboard[-1].model_copy(deep=True)
    carry.item.id = 'E'
    carry.x = 20
    carry.retained = True
    data.onboard.append(carry)
    result = optimize_active_suffix(ActiveSuffixRequest.model_validate(data.model_dump()))
    assert [step.stop_id for step in result.steps] == ['C', 'B', 'D']
    assert [(item.item_id, item.x, item.y) for item in result.steps[-1].placed_items] == [('E', 20, 60)]


def test_preserves_wait_or_overnight_gap_and_promised_slots():
    data = request()
    data.leg_slots_sec[1] += 8 * 3600
    assert optimize_active_suffix(data).steps == []
    data = request()
    data.deliveries[0].allowed_slots = [0]
    assert optimize_active_suffix(data).steps == []
