from fastapi.testclient import TestClient

from app.alns_engine import FastLIFOPackingChecker
from app.inprogress_evaluator import _try_place_unpicked_items
from app.main import app
from app.models import (
    CargoItem,
    DemoStackingPolicy,
    FleetVehicle,
    LocationPoint,
    ScheduledStop,
    StopAction,
)
from app.request_preprocessor import _cargo_fits_vehicle
from app.spatial_validator import SpatialValidator


def _sample_vehicle(*, door_width_cm: float | None = 110.0, height_cm: float = 200.0) -> FleetVehicle:
    depot = LocationPoint(id='DEPOT', name='Kho A', latitude=10.7, longitude=106.6)
    return FleetVehicle(
        id='V1',
        plate_number='51C-12345',
        depot=depot,
        service_day_index=0,
        available_start_sec=0,
        available_end_sec=86_400,
        length_cm=500.0,
        width_cm=220.0,
        height_cm=height_cm,
        door_width_cm=door_width_cm,
        payload_limit_kg=2000.0,
        fuel_consumption_liters_per_100_km=10.0,
        fixed_operating_cost_vnd=0,
    )


def test_door_width_enforced_across_preprocessor_alns_and_spatial_validator():
    vehicle = _sample_vehicle(door_width_cm=110.0, height_cm=220.0)
    wide_cube = CargoItem(
        id='CUBE-120',
        order_id='ORD-1',
        length_cm=120.0,
        width_cm=120.0,
        height_cm=120.0,
        weight_kg=50.0,
        cargo_kind='FRAGILE',
    )
    assert _cargo_fits_vehicle(wide_cube, vehicle) is False

    checker = FastLIFOPackingChecker(vehicle, demo_stacking=None)
    ok_2d, _ = checker.validate_route_stops(
        [
            ScheduledStop(
                sequence=1,
                location_id='DEPOT',
                location_name='Kho A',
                latitude=10.7,
                longitude=106.6,
                stop_type='PICKUP',
                order_id='ORD-1',
                arrival_time_sec=0,
                departure_time_sec=60,
                items_loaded=['CUBE-120'],
                items_unloaded=[],
                current_weight_kg=50.0,
            ),
            ScheduledStop(
                sequence=2,
                location_id='CUST',
                location_name='Khach',
                latitude=10.8,
                longitude=106.7,
                stop_type='DELIVERY',
                order_id='ORD-1',
                arrival_time_sec=600,
                departure_time_sec=660,
                items_loaded=[],
                items_unloaded=['CUBE-120'],
                current_weight_kg=0.0,
            ),
        ],
        {'CUBE-120': wide_cube},
    )
    assert ok_2d is False

    validator = SpatialValidator(vehicle)
    res = validator.validate_plan([
        StopAction(stop_id='DEPOT', sequence=1, stop_type='PICKUP', items_to_load=[wide_cube]),
        StopAction(stop_id='CUST', sequence=2, stop_type='DELIVERY', items_to_unload=['CUBE-120']),
    ])
    assert res.is_valid is False


def test_inprogress_evaluator_rejects_unpicked_item_taller_than_vehicle():
    vehicle = _sample_vehicle(door_width_cm=200.0, height_cm=150.0)
    tall_item = CargoItem(
        id='TALL-1',
        order_id='ORD-T',
        length_cm=80.0,
        width_cm=80.0,
        height_cm=160.0,
        weight_kg=40.0,
        cargo_kind='FRAGILE',
    )
    policy = DemoStackingPolicy(max_tiers=3, lift_clearance_cm=5.0, owner_mode='ANY_CUSTOMER')
    placed = _try_place_unpicked_items(
        SpatialValidator(vehicle),
        vehicle,
        policy,
        {},
        [tall_item],
        {'TALL-1': 1},
        2,
        1,
    )
    assert placed is None


def test_validate_spatial_endpoint_uses_validate_stop_actions_weight_balance():
    client = TestClient(app)
    payload = {
        'vehicle': {
            'id': 'V1',
            'plate_number': '51C-001',
            'length_cm': 400.0,
            'width_cm': 200.0,
            'height_cm': 200.0,
            'payload_limit_kg': 2000.0,
        },
        'demo_stacking': {
            'max_tiers': 3,
            'lift_clearance_cm': 5.0,
            'owner_mode': 'ANY_CUSTOMER',
            'enforce_weight_balance': True,
            'max_lateral_imbalance_percent': 100.0,
            'max_longitudinal_imbalance_percent': 1.0,
        },
        'stops': [
            {
                'stop_id': 'D',
                'sequence': 1,
                'stop_type': 'PICKUP',
                'items_to_load': [
                    {
                        'id': 'I1',
                        'order_id': 'O1',
                        'length_cm': 50.0,
                        'width_cm': 50.0,
                        'height_cm': 50.0,
                        'weight_kg': 500.0,
                        'cargo_kind': 'FRAGILE',
                    }
                ],
                'items_to_unload': [],
            },
            {
                'stop_id': 'C',
                'sequence': 2,
                'stop_type': 'DELIVERY',
                'items_to_load': [],
                'items_to_unload': ['I1'],
            },
        ],
    }
    resp = client.post('/validate-spatial', json=payload)
    assert resp.status_code == 200
    body = resp.json()
    assert body['is_valid'] is False


def test_schedule_manual_applies_start_time_of_day_sec():
    client = TestClient(app)
    payload = {
        'travel_sec': [0.0, 600.0, 600.0, 0.0],
        'stops': [
            {'earliest_sec': 0, 'service_sec': 60},
            {'earliest_sec': 0, 'service_sec': 60},
        ],
        'latest_end_sec': 10_000,
        'start_time_of_day_sec': 36_000,
        'driving_rest_policy': {
            'enabled': True,
            'night_rest_window_start_sec': 0,
            'night_rest_window_end_sec': 21_600,
            'daily_rest_duration_sec': 18_000,
        },
    }
    resp = client.post('/schedule-manual', json=payload)
    assert resp.status_code == 200
    data = resp.json()
    assert len(data['stops']) == 2
    assert data['stops'][0]['arrival_sec'] == 600.0
    assert data['stops'][1]['arrival_sec'] == 1260.0

    # At midnight inside the night-rest curfew window, the 18,000s rest makes latest_end_sec=10_000 fail.
    midnight_resp = client.post('/schedule-manual', json={**payload, 'start_time_of_day_sec': 0})
    assert midnight_resp.status_code == 422
