import { sizeRollingDispatch } from '../../src/trips/rolling-dispatch';
import { retainCompleteTripReplacements } from '../../src/trips/remaining-trip-plans';

describe('rolling dispatch search pool', () => {
  const location = { id: 'depot', latitude: 21, longitude: 105 };
  const orders = Array.from({ length: 1_000 }, (_, index) => ({
    id: `order-${index + 1}`, pickup_location: location, delivery_location: location,
    pickup_service_time_sec: 600, delivery_service_time_sec: 600,
  }));
  const vehicles = Array.from({ length: 100 }, () => ({
    depot: location, payload_limit_kg: 5_000, available_start_sec: 0, available_end_sec: 1_200,
  }));
  const drivers = Array.from({ length: 100 }, () => ({ license_class: 'C', available_end_sec: 1_200 }));

  it('opens the oldest 200 orders when the matched crew would serve about 100', () => {
    const result = sizeRollingDispatch(orders, vehicles, drivers);
    expect(result.estimatedOrderCount).toBe(100);
    expect(result.orderIds).toEqual(orders.slice(0, 200).map(order => order.id));
  });

  it('shrinks the pool when drivers or time, rather than vehicles, limit capacity', () => {
    const result = sizeRollingDispatch(orders, vehicles, drivers.slice(0, 30).map(driver => ({
      ...driver, available_end_sec: 600,
    })));
    expect(result.estimatedOrderCount).toBe(15);
    expect(result.orderIds).toHaveLength(30);
  });

  it('includes orders from the old plan first, then fills the remaining places by age', () => {
    const result = sizeRollingDispatch(orders, vehicles.slice(0, 2), drivers.slice(0, 2), new Set(['order-978']));
    expect(result.orderIds).toEqual(['order-978', 'order-1', 'order-2', 'order-3']);
  });

  it('respects licence compatibility and charges extra distance to the estimate', () => {
    expect(sizeRollingDispatch(orders, vehicles, drivers.map(driver => ({
      ...driver, license_class: 'B2',
    }))).orderIds).toEqual([]);
    const fartherOrders = orders.map(order => ({
      ...order, delivery_location: { ...location, longitude: 105.2 },
    }));
    expect(sizeRollingDispatch(fartherOrders, vehicles, drivers).orderIds.length).toBeLessThan(200);
  });

  it('keeps regional hubs intact and pulls closed-loop backhauls when package cap binds', () => {
    const hn = { id: 'hn', latitude: 21.03, longitude: 105.85 };
    const dad = { id: 'dad', latitude: 16.05, longitude: 108.2 };
    const hcm = { id: 'hcm', latitude: 10.89, longitude: 106.75 };
    const ct = { id: 'ct', latitude: 10.03, longitude: 105.78 };
    const makeItems = (count: number, weight = 100) => Array.from({ length: count }, () => ({ weight_kg: weight }));
    const multiHubOrders = [
      { id: 'hn-1', pickup_location: hn, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'dad-1', pickup_location: dad, delivery_location: hcm, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'hcm-ct-1', pickup_location: hcm, delivery_location: ct, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(8) },
      { id: 'hn-2', pickup_location: hn, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(3) },
      { id: 'dad-2', pickup_location: dad, delivery_location: hn, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(3) },
      { id: 'hcm-ct-2', pickup_location: hcm, delivery_location: ct, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(6) },
      { id: 'hcm-backhaul-dad', pickup_location: hcm, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(4) },
    ];
    const multiHubVehicles = [hn, dad, hcm].flatMap(depot =>
      Array.from({ length: 4 }, () => ({
        depot, payload_limit_kg: 10_000, available_start_sec: 0, available_end_sec: 86_400,
      })),
    );
    const multiHubDrivers = Array.from({ length: 12 }, () => ({ license_class: 'C', available_end_sec: 86_400 }));

    const result = sizeRollingDispatch(multiHubOrders, multiHubVehicles, multiHubDrivers, new Set(), { maxPackages: 20 });
    expect(result.orderIds).toEqual(['hn-1', 'dad-1', 'hn-2', 'dad-2', 'hcm-backhaul-dad']);
  });

  it('expands crew capacity for overnight drivers without inflating non-overnight shifts and rescues SLA-urgent orders', () => {
    const hn = { id: 'hn', latitude: 21.03, longitude: 105.85 };
    const hcm = { id: 'hcm', latitude: 10.89, longitude: 106.75 };
    const longHaulOrders = Array.from({ length: 12 }, (_, idx) => ({
      id: `lh-${idx + 1}`,
      ordered_at_sec: idx === 11 ? -5 * 86_400 : 0,
      pickup_location: hn,
      delivery_location: hcm,
      pickup_service_time_sec: 1_200,
      delivery_service_time_sec: 1_200,
      items: [{ weight_kg: 500 }],
    }));
    const fleetVehicles = Array.from({ length: 4 }, () => ({
      depot: hn, payload_limit_kg: 8_000, available_start_sec: 28_800, available_end_sec: 7 * 86_400,
    }));
    const dayOnlyDrivers = Array.from({ length: 4 }, () => ({
      license_class: 'C', available_end_sec: 64_800, allows_overnight: false,
    }));
    const overnightDrivers = Array.from({ length: 4 }, () => ({
      license_class: 'C', available_end_sec: 7 * 86_400, allows_overnight: true,
    }));

    const dayScoped = sizeRollingDispatch(longHaulOrders, fleetVehicles, dayOnlyDrivers, new Set(), {
      shiftEndSec: 64_800,
      maxDailyDrivingSec: 36_000,
      maxWeeklyDrivingSec: 172_800,
    });
    const overnightScoped = sizeRollingDispatch(longHaulOrders, fleetVehicles, overnightDrivers, new Set(), {
      shiftEndSec: 64_800,
      nextDispatchSec: 115_200,
      maxDailyDrivingSec: 36_000,
      maxWeeklyDrivingSec: 172_800,
      deliveryGraceDays: 3,
      lateDeliveryPenaltyMode: 'FIXED_PER_DAY',
      lateDeliveryPenaltyValue: 200_000,
    });

    expect(overnightScoped.estimatedOrderCount).toBeGreaterThan(dayScoped.estimatedOrderCount);
    expect(overnightScoped.orderIds).toContain('lh-12');
  });
});

it('keeps both trips of a split order when one falls outside the selected shift', () => {
  const makeTrip = (id: string, hour: number, orderIds: string[]) => ({
    id, version: 1, managingBranchId: 'branch', vehicleId: id, totalDistanceKm: 10,
    plannedStartTime: new Date(Date.UTC(2026, 11, 4, hour)),
    assignments: [{ driverId: id }],
    allocations: orderIds.map(orderId => ({
      id: `${id}:${orderId}`, packageId: `${id}:${orderId}`, orderItem: { orderId },
    })),
  });
  const trips = [
    makeTrip('first', 3, ['split-order']),
    makeTrip('outside', 11, ['split-order']),
    makeTrip('other', 3, ['unrelated']),
  ];
  const candidates = retainCompleteTripReplacements(trips, trip => trip.plannedStartTime.getUTCHours() < 10);
  expect(candidates.map(trip => trip.id)).toEqual(['other']);
});
