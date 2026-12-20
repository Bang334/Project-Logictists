import pytest
from pathlib import Path

import numpy as np
from scipy.optimize import linear_sum_assignment

from app.interprovincial import is_driver_compatible_with_vehicle
from app.models import FleetOptimizationRequest, can_driver_drive_vehicle
from benchmarks.algorithm_comparison.common import convert_request_to_hybrid
from test_benchmark_contract import comparison_request


@pytest.mark.parametrize("license_class,required,expected", [
    ("B", "B", True), ("B", "C1", False), ("B", "C", False),
    ("C1", "B", True), ("C1", "C1", True), ("C1", "C", False),
    ("C", "B", True), ("C", "C1", True), ("C", "C", True),
])
def test_declared_category_is_preserved_through_conversion(license_class, required, expected):
    request = comparison_request()
    vehicle, driver = request.vehicles[0], request.drivers[0]
    vehicle.payload_limit_kg = 1_000
    vehicle.required_license_category = required
    driver.license_class = license_class
    assert can_driver_drive_vehicle(license_class, 1_000, "", required) is expected
    assert is_driver_compatible_with_vehicle(driver, vehicle) is expected
    vehicles, *_ = convert_request_to_hybrid(request)
    converted = next(item for item in vehicles if item.id == vehicle.id)
    assert converted.required_license_category == required


def test_tractor_requires_extended_license():
    assert not can_driver_drive_vehicle("C", 1_000, "Xe đầu kéo", "B")
    assert can_driver_drive_vehicle("CE", 1_000, "Xe đầu kéo", "CE")


@pytest.mark.parametrize("day", range(7))
def test_demo_three_license_classes_can_match_the_available_crews(day):
    fixture = Path(__file__).parents[1] / "benchmarks/cases/rolling_100_orders_10_warehouses_8_crews.json"
    request = FleetOptimizationRequest.model_validate_json(fixture.read_text(encoding="utf-8"))
    vehicles = [vehicle for vehicle in request.vehicles if vehicle.service_day_index == day]
    drivers = [driver for driver in request.drivers if driver.service_day_index == day]
    assert {driver.license_class for driver in drivers} == {"B", "C1", "C"}
    assert {vehicle.required_license_category for vehicle in vehicles} == {"B", "C1", "C"}
    costs = np.array([
        [int(not is_driver_compatible_with_vehicle(driver, vehicle)) for driver in drivers]
        for vehicle in vehicles
    ])
    rows, columns = linear_sum_assignment(costs)
    assert all(costs[row, column] == 0 for row, column in zip(rows, columns))
