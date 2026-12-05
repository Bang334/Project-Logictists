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
