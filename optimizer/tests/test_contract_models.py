import pytest
from pydantic import ValidationError

from app.models import FleetOptimizationRequest
from app.request_preprocessor import request_with_vehicle_slots


def minimal_fleet_request() -> dict:
    return {
        "job_id": "job-1",
        "vehicles": [
            {
                "id": "vehicle-1",
                "plate_number": "29H-123.45",
                "length_cm": 600,
                "width_cm": 200,
                "height_cm": 200,
                "payload_limit_kg": 5000,
                "depot": {
                    "id": "depot-1",
                    "name": "Main depot",
                    "latitude": 21.0285,
                    "longitude": 105.8542,
                },
                "fuel_consumption_liters_per_100_km": 12,
                "fixed_operating_cost_vnd": 100_000,
            }
        ],
        "drivers": [
            {
                "id": "driver-1",
                "full_name": "Driver One",
                "fixed_salary_monthly_vnd": 10_000_000,
                "trip_base_pay_vnd": 100_000,
                "per_km_pay_vnd": 2_000,
            }
        ],
        "orders": [
            {
                "id": "order-1",
                "order_number": "SO-001",
                "pickup_location": {
                    "id": "pickup-1",
                    "name": "Pickup",
                    "latitude": 21.03,
                    "longitude": 105.85,
                },
                "delivery_location": {
                    "id": "delivery-1",
                    "name": "Delivery",
                    "latitude": 21.04,
                    "longitude": 105.86,
                },
                "items": [
                    {
                        "id": "cargo-1",
                        "order_id": "order-1",
                        "length_cm": 100,
                        "width_cm": 80,
                        "height_cm": 70,
                        "weight_kg": 200,
                    }
                ],
            }
        ],
        "policy": {
            "fuel_price_per_liter_vnd": 25_000,
            "monthly_working_minutes": 10_560,
        },
        "distance_matrix_meters": [[0, 1, 1], [1, 0, 1], [1, 1, 0]],
        "duration_matrix_seconds": [[0, 1, 1], [1, 0, 1], [1, 1, 0]],
    }


def test_request_rejects_unknown_contract_fields():
    payload = minimal_fleet_request()
    payload["orders"][0]["pickup_window_end_seconds"] = 100

    with pytest.raises(ValidationError) as error:
        FleetOptimizationRequest.model_validate(payload)

    assert "pickup_window_end_seconds" in str(error.value)
    assert "Extra inputs are not permitted" in str(error.value)


def test_request_rejects_reversed_order_time_window():
    payload = minimal_fleet_request()
    payload["orders"][0].update(
        pickup_window_start_sec=200,
        pickup_window_end_sec=100,
    )

    with pytest.raises(ValidationError) as error:
        FleetOptimizationRequest.model_validate(payload)

    assert "pickup time window is invalid" in str(error.value)


def test_request_accepts_only_bounded_explicit_search_time():
    payload = minimal_fleet_request()
    for valid_value in (45, 121, 1000):
        payload["search_time_seconds"] = valid_value
        request = FleetOptimizationRequest.model_validate(payload)
        assert request.search_time_seconds == valid_value

    for invalid_value in (0, 1001):
        payload["search_time_seconds"] = invalid_value
        with pytest.raises(ValidationError):
            FleetOptimizationRequest.model_validate(payload)

@pytest.mark.parametrize("value", [float("inf"), float("nan"), -1])
def test_matrix_requires_finite_nonnegative_values(value):
    payload = minimal_fleet_request()
    payload["duration_matrix_seconds"][0][1] = value
    with pytest.raises(ValidationError):
        FleetOptimizationRequest.model_validate(payload)


def test_duplicate_cargo_ids_are_rejected():
    payload = minimal_fleet_request()
    payload["orders"][0]["items"].append(payload["orders"][0]["items"][0].copy())
    with pytest.raises(ValidationError):
        FleetOptimizationRequest.model_validate(payload)


def compact_fleet_payload() -> dict:
    payload = minimal_fleet_request()
    payload["orders"][0]["pickup_location"].update(
        latitude=21.0285, longitude=105.8542,
    )
    payload["matrix_node_indexes"] = [0, 0, 1]
    payload["distance_matrix_meters"] = [[0, 9000], [11000, 0]]
    payload["duration_matrix_seconds"] = [[0, 300], [420, 0]]
    payload["toll_matrix_vnd"] = [[0, 1000], [2000, 0]]
    return payload


def test_compact_and_dense_inputs_produce_the_same_tiny_routes():
    from app.multi_start import MultiStartFleetOptimizer

    compact = FleetOptimizationRequest.model_validate(compact_fleet_payload())
    compact_dump = compact.model_dump()
    assert compact_dump["distance_matrix_meters"] == [[0, 9000], [11000, 0]]
    assert compact_dump["matrix_node_indexes"] == (0, 0, 1)
    compact = FleetOptimizationRequest.model_validate_json(compact.model_dump_json())
    dense = FleetOptimizationRequest.model_validate({
        **compact_dump,
        "matrix_node_indexes": None,
        "distance_matrix_meters": [[0, 0, 9000], [0, 0, 9000], [11000, 11000, 0]],
        "duration_matrix_seconds": [[0, 0, 300], [0, 0, 300], [420, 420, 0]],
        "toll_matrix_vnd": [[0, 0, 1000], [0, 0, 1000], [2000, 2000, 0]],
    })
    compact_plan = MultiStartFleetOptimizer(compact).solve().candidates[0].result
    dense_plan = MultiStartFleetOptimizer(dense).solve().candidates[0].result
    assert compact_plan.routes == dense_plan.routes
    assert compact_plan.total_cost_vnd == dense_plan.total_cost_vnd
    assert compact_plan.routes[0].total_distance_km == 20


@pytest.mark.parametrize("mapping", [[0, 1], [0, 0, 2], [0, 0, 0], [0, True, 1]])
def test_compact_request_rejects_invalid_node_mapping(mapping):
    payload = compact_fleet_payload()
    payload["matrix_node_indexes"] = mapping
    with pytest.raises(ValidationError, match="matrix_node_indexes"):
        FleetOptimizationRequest.model_validate(payload)


def test_compact_slot_filter_preserves_hub_at_a_removed_depot():
    payload = compact_fleet_payload()
    removed_depot = {"id": "hub", "name": "Hub", "latitude": 21.1, "longitude": 105.9}
    vehicle = payload["vehicles"][0]
    payload["vehicles"].append({**vehicle, "id": "vehicle-2", "depot": removed_depot})
    payload["relay_hubs"] = [{**removed_depot, "matrix_index": 1}]
    payload["matrix_node_indexes"] = [0, 2, 0, 1]
    payload["distance_matrix_meters"] = [[0, 9000, 2000], [11000, 0, 3000], [4000, 5000, 0]]
    payload["duration_matrix_seconds"] = [[0, 300, 60], [420, 0, 70], [80, 90, 0]]
    payload["toll_matrix_vnd"] = None

    reduced = request_with_vehicle_slots(FleetOptimizationRequest.model_validate(payload), [0])

    assert reduced is not None
    assert reduced.relay_hubs[0].matrix_index == 3
    assert reduced.matrix_node_indexes == (0, 0, 1, 2)
    assert reduced.distance_matrix_meters[2][3] == 3000
    assert reduced.distance_matrix_meters[3][2] == 5000


def test_compact_relay_uses_hub_that_also_serves_as_end_depot():
    from app.interprovincial import resolve_vehicle_end_node_index
    from app.relay_planner import RelayChain, build_relay_request

    payload = compact_fleet_payload()
    hub_location = {"id": "hub", "name": "Hub", "latitude": 21.1, "longitude": 105.9}
    payload["vehicles"][0]["end_depot"] = hub_location
    payload["relay_hubs"] = [{**hub_location, "matrix_index": 3}]
    payload["matrix_node_indexes"] = [0, 0, 1, 2]
    payload["distance_matrix_meters"] = [[0, 9000, 2000], [11000, 0, 3000], [4000, 5000, 0]]
    payload["duration_matrix_seconds"] = [[0, 300, 60], [420, 0, 70], [80, 90, 0]]
    payload["toll_matrix_vnd"] = None
    request = FleetOptimizationRequest.model_validate(payload)
    order = request.orders[0]
    chain = RelayChain(order, (request.relay_hubs[0],), (3,), (900,), (60, 90))

    relay, _ = build_relay_request(request, {order.id: chain})
    end_index = resolve_vehicle_end_node_index(relay.vehicles, relay.orders, 0, relay.vehicles[0])

    assert end_index == 2
    assert relay.matrix_node_indexes == (0, 0, 1, 1, 2)
    assert relay.distance_matrix_meters[4][end_index] == 3000
    assert relay.distance_matrix_meters[end_index][4] == 5000
