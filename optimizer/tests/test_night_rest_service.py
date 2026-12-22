"""Mandatory night sleep excludes handling as well as driving."""

import pytest

from app.interprovincial import (
    DriverRestState, align_arrival_with_warehouse_hours, align_service_after_night_rest, apply_driver_rest_credit,
    extract_wait_daily_rest_breaks, schedule_route_timeline,
)
from app.main import ManualScheduleRequest, ManualScheduleStop, schedule_manual
from app.models import (
    CargoItem, DrivingRestPolicy, FleetVehicle, LocationPoint,
    OrderPair, ScheduledStop, WarehouseOperatingWindow,
)
from app.route_timeline import schedule_segments

DAY = 86400
HOUR = 3600
NIGHT = DrivingRestPolicy(
    night_rest_window_start_sec=22 * HOUR,
    night_rest_window_end_sec=6 * HOUR,
)


def _schedule(start: int, earliest: int, service: int = 19 * 60, **order_updates):
    pickup = LocationPoint(id='p', name='Pickup', latitude=21, longitude=105)
    delivery = LocationPoint(id='d', name='Delivery', latitude=22, longitude=106)
    vehicle = FleetVehicle(
        id='v', plate_number='TEST', depot=pickup, length_cm=400, width_cm=200,
        height_cm=200, payload_limit_kg=5000, return_to_depot=False,
        available_start_sec=start, available_end_sec=3 * DAY,
        fuel_consumption_liters_per_100_km=20, fixed_operating_cost_vnd=0,
    )
    order = OrderPair(
        id='o', order_number='TEST', pickup_location=pickup, delivery_location=delivery,
        items=[CargoItem(id='i', order_id='o', length_cm=50, width_cm=50,
                         height_cm=50, weight_kg=10)],
        pickup_window_start_sec=earliest, pickup_service_time_sec=service,
        delivery_service_time_sec=60,
    ).model_copy(update=order_updates)
    stops = [
        ScheduledStop(sequence=i, stop_type=kind, location_id=loc.id,
                      location_name=loc.name, latitude=loc.latitude, longitude=loc.longitude,
                      order_id='o', arrival_time_sec=0, departure_time_sec=0)
        for i, kind, loc in [(1, 'PICKUP', pickup), (2, 'DELIVERY', delivery)]
    ]
    return schedule_route_timeline(
        vehicle=vehicle, vehicle_index=0, stops=stops, order_by_id={'o': order},
        distance_matrix=[[0] * 3 for _ in range(3)],
        duration_matrix=[[0] * 3 for _ in range(3)],
        stop_node_resolver=lambda stop: 1 if stop.stop_type == 'PICKUP' else 2,
        end_node_index=None, rest_policy=NIGHT, apply_jit_start=False,
    )


def test_continuous_warehouse_does_not_interrupt_handling_at_midnight():
    windows = [WarehouseOperatingWindow(start_sec=0, end_sec=DAY)]
    assert align_arrival_with_warehouse_hours(DAY - 60, 1200, windows) == DAY - 60


@pytest.mark.parametrize('start, expected', [(20 * HOUR, 20 * HOUR), (22 * HOUR, DAY + 6 * HOUR)])
def test_continuous_warehouse_preserves_driver_night_rest(start, expected):
    pickup = LocationPoint(id='p', name='Pickup', latitude=21, longitude=105,
                           operating_windows=[WarehouseOperatingWindow(start_sec=0, end_sec=DAY)])
    sim = _schedule(start, start, pickup_location=pickup)
    assert sim.feasible, sim
    assert sim.scheduled_stops[0].arrival_time_sec == expected


@pytest.mark.parametrize('start, earliest, service, expected', [
    (8 * HOUR, DAY + 5 * HOUR, 19 * 60, DAY + 6 * HOUR),
    (DAY + 5 * HOUR, DAY + 5 * HOUR, 19 * 60, DAY + 6 * HOUR),
    (21 * HOUR, 21 * HOUR + 50 * 60, 19 * 60, DAY + 6 * HOUR),
    (21 * HOUR, 21 * HOUR + 41 * 60, 19 * 60, 21 * HOUR + 41 * 60),
    (22 * HOUR, 22 * HOUR, 0, DAY + 6 * HOUR),
    (DAY + 6 * HOUR, DAY + 6 * HOUR, 19 * 60, DAY + 6 * HOUR),
])
def test_pickup_never_overlaps_mandatory_night(start, earliest, service, expected):
    sim = _schedule(start, earliest, service)
    assert sim.feasible, sim
    assert sim.scheduled_stops[0].arrival_time_sec == expected
    timeline = schedule_segments(sim.route_start_sec, sim.route_end_sec, sim.scheduled_stops,
                                 sim.return_travel_time_sec, sim.rest_breaks)
    assert timeline is not None
    for segment in timeline:
        if segment.type not in ('DRIVE', 'SERVICE', 'WAIT'):
            continue
        for day in range(-1, 4):
            assert min(segment.end_time_sec, (day + 1) * DAY + 6 * HOUR) <= max(
                segment.start_time_sec, day * DAY + 22 * HOUR,
            ), (segment.type, segment.start_time_sec, segment.end_time_sec)


def test_delivery_window_inside_night_waits_until_six():
    sim = _schedule(19 * HOUR, 19 * HOUR, delivery_window_start_sec=DAY + 5 * HOUR)
    assert sim.feasible
    assert sim.scheduled_stops[1].arrival_time_sec == DAY + 6 * HOUR
    assert [(r.start_time_sec, r.end_time_sec) for r in sim.rest_breaks] == [
        (22 * HOUR, DAY + 6 * HOUR),
    ]


@pytest.mark.parametrize('wait_start', [20 * HOUR, 23 * HOUR, DAY + 5 * HOUR])
def test_night_overlap_is_sleep_even_when_wait_is_less_than_eight_hours(wait_start):
    rests = extract_wait_daily_rest_breaks(wait_start, DAY + 7 * HOUR, NIGHT, 0)
    assert [(r.start_time_sec, r.end_time_sec) for r in rests] == [
        (max(wait_start, 22 * HOUR), DAY + 6 * HOUR),
    ]


def test_night_rest_is_rechecked_after_warehouse_hours_alignment():
    pickup = LocationPoint(id='p', name='Pickup', latitude=21, longitude=105,
                          operating_windows=[WarehouseOperatingWindow(start_sec=5 * HOUR, end_sec=9 * HOUR)])
    sim = _schedule(20 * HOUR, 20 * HOUR, pickup_location=pickup)
    assert sim.feasible
    assert sim.scheduled_stops[0].arrival_time_sec == DAY + 6 * HOUR


def test_warehouse_open_only_during_sleep_cannot_be_served():
    pickup = LocationPoint(id='p', name='Night only', latitude=21, longitude=105,
                          operating_windows=[WarehouseOperatingWindow(start_sec=HOUR, end_sec=5 * HOUR)])
    assert not _schedule(20 * HOUR, 20 * HOUR, pickup_location=pickup).feasible


def test_sleep_delay_cannot_bypass_pickup_deadline():
    assert not _schedule(20 * HOUR, DAY + 5 * HOUR,
                         pickup_window_end_sec=DAY + 5 * HOUR + 30 * 60).feasible


def test_manual_service_with_zero_travel_also_waits_for_night_sleep():
    result = schedule_manual(ManualScheduleRequest(
        travel_sec=[0, 0, 0], start_time_of_day_sec=5 * HOUR,
        stops=[ManualScheduleStop(earliest_sec=0, service_sec=19 * 60)],
        latest_end_sec=3 * HOUR, driving_rest_policy=NIGHT,
    ))
    assert result['stops'] == [{'arrival_sec': HOUR, 'departure_sec': HOUR + 19 * 60}]


def test_night_sleep_delay_also_checks_warehouse_hours():
    pickup = LocationPoint(id='p', name='Pickup', latitude=21, longitude=105,
                          operating_windows=[WarehouseOperatingWindow(start_sec=7 * HOUR, end_sec=11 * HOUR)])
    sim = _schedule(21 * HOUR, 21 * HOUR, pickup_location=pickup)
    assert sim.feasible
    assert sim.scheduled_stops[0].arrival_time_sec == DAY + 7 * HOUR


def test_partial_night_segment_does_not_reset_daily_driving():
    state = DriverRestState(daily_driving_sec=9 * HOUR, continuous_driving_sec=HOUR)
    apply_driver_rest_credit(state, HOUR, 0, NIGHT)
    assert state.daily_driving_sec == 9 * HOUR
    assert state.continuous_driving_sec == 0


def test_service_must_fit_between_night_windows():
    assert not _schedule(6 * HOUR, 6 * HOUR, 16 * HOUR + 1).feasible


def test_disabled_or_unconfigured_night_window_does_not_shift_service():
    assert align_service_after_night_rest(5 * HOUR, 600, NIGHT.model_copy(update={'enabled': False})) == 5 * HOUR
    assert align_service_after_night_rest(5 * HOUR, 600, DrivingRestPolicy()) == 5 * HOUR


def test_configured_daytime_sleep_window_is_respected():
    policy = NIGHT.model_copy(update={'night_rest_window_start_sec': 12 * HOUR,
                                    'night_rest_window_end_sec': 14 * HOUR})
    assert align_service_after_night_rest(11 * HOUR, 2 * HOUR, policy) == 14 * HOUR
    assert align_service_after_night_rest(13 * HOUR, 600, policy) == 14 * HOUR
