import { computeFleetScaledRollingCaps, rollingCoordinateKey, rollingPatience, sizeRollingDispatch } from '../../src/trips/rolling-dispatch';
import { OrdersService } from '../../src/orders/orders.service';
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

  describe('automatic departures with a road matrix', () => {
    const north = location;
    const middle = { ...location, id: 'central', latitude: 16 };
    const south = { ...location, id: 'south', latitude: 11 };
    const settings = {
      stopMode: 'CONVERGENCE' as const, shiftEndSec: 3600, nextDispatchSec: 86400,
      roadMatrix: {
        coordIndexByKey: new Map([north, middle, south].map((point, i) => [rollingCoordinateKey(point), i])),
        durationsSeconds: [[0, 1200, 30000], [1200, 0, 28800], [30000, 28800, 0]],
      },
    };
    const truck = { ...vehicles[0], available_end_sec: 3600, length_cm: 500, width_cm: 100, height_cm: 100 };
    const driver = { ...drivers[0], available_end_sec: 3600 };
    const freight = (id: string, start = north, end = middle) => ({
      id, pickup_location: start, delivery_location: end,
      pickup_service_time_sec: 200, delivery_service_time_sec: 200,
      items: [{ length_cm: 250, width_cm: 100, height_cm: 100, weight_kg: 1000 }],
    });

    it('charges travel once per load, reserves handling per order and reuses the return leg', () => {
      const pending = [freight('a'), freight('b'), freight('no-space'), freight('back', middle, north),
        freight('no-time', middle, north)];
      const result = sizeRollingDispatch(pending, [truck], [driver], new Set(), settings);
      expect(result.orderIds).toEqual(['a', 'b', 'back']);
      expect(result.estimatedOrderCount).toBe(3);
    });

    it('does not reserve a second local round trip against tomorrow’s shift', () => {
      const pending = [freight('a'), freight('b'), freight('next-load')];
      const result = sizeRollingDispatch(pending, [{ ...truck, available_end_sec: 172800 }],
        [{ ...driver, allows_overnight: true, available_end_sec: 172800 }], new Set(), settings);
      expect(result.orderIds).toEqual(['a', 'b']);
    });

    it('keeps work for the southern crew when the northern crew takes a long overnight trip', () => {
      const pending = [freight('haul', north, south), freight('south', south, south), freight('local')];
      const overnight = { ...driver, allows_overnight: true, available_end_sec: 172800 };
      const result = sizeRollingDispatch(pending, [
        { ...truck, available_end_sec: 172800 }, { ...truck, depot: south },
      ], [overnight, driver], new Set(), { ...settings, maxDailyDrivingSec: 3600 });
      expect(result.orderIds).toEqual(['haul', 'south']);
    });

    it('preserves required and urgent groups within the physical package cap', () => {
      const result = sizeRollingDispatch([freight('a'), freight('b'), freight('urgent'), freight('locked')],
        [truck], [driver], new Set(['locked']), { ...settings, urgentOrderIds: new Set(['urgent']), maxPackages: 2 });
      expect(result.orderIds).toEqual(['locked', 'urgent']);
    });
  });

  it('estimates loads by the tighter of volume and weight without adding them twice', () => {
    const destination = { ...location, latitude: 21.1 };
    const vehicle = { ...vehicles[0], length_cm: 500, width_cm: 200, height_cm: 200, available_end_sec: 3600 };
    const roadMatrix = {
      coordIndexByKey: new Map([[rollingCoordinateKey(location), 0], [rollingCoordinateKey(destination), 1]]),
      durationsSeconds: [[0, 600], [600, 0]],
    };
    const estimate = (length_cm: number, weight_kg: number) => sizeRollingDispatch(
      [{ ...orders[0], delivery_location: destination, items: Array.from({ length: 2 },
        () => ({ length_cm, width_cm: 200, height_cm: 200, weight_kg })) }],
      [{ ...vehicle, return_to_depot: false }], [{ ...drivers[0], available_end_sec: 3600 }], new Set(), { roadMatrix },
    ).estimatedOrderCount;
    expect(estimate(250, 2500)).toBe(2);
    expect(estimate(251, 100)).toBe(1);
    expect(estimate(250, 2501)).toBe(1);
    expect(estimate(251, 2501)).toBe(1);
  });

  it('uses real Valhalla roadMatrix durations for workload estimation and road-time hub clustering', () => {
    const a = { id: 'a', latitude: 21.0, longitude: 105.0 };
    const b = { id: 'b', latitude: 21.1, longitude: 105.0 }; // ~11km straight line, but separated by mountain pass (6000s)
    const c = { id: 'c', latitude: 21.05, longitude: 105.0 };
    const matrixOrders = [
      { id: 'ab-1', pickup_location: a, delivery_location: c, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: [{ weight_kg: 100 }] },
      { id: 'b-1', pickup_location: b, delivery_location: c, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: [{ weight_kg: 100 }] },
    ];
    const fleet = [{ depot: a, payload_limit_kg: 5_000, available_start_sec: 0, available_end_sec: 36_000 }];
    const drv = [{ license_class: 'C', available_end_sec: 36_000 }];
    const coordIndexByKey = new Map([
      [rollingCoordinateKey(a), 0],
      [rollingCoordinateKey(b), 1],
      [rollingCoordinateKey(c), 2],
    ]);
    const durationsSeconds = [
      [0, 6_000, 1_800],
      [6_000, 0, 1_800],
      [1_800, 1_800, 0],
    ];
    const res = sizeRollingDispatch(matrixOrders, fleet, drv, new Set(), {
      roadMatrix: { durationsSeconds, coordIndexByKey },
      hubClusterRadiusSec: 4_500,
    });
    expect(res.estimatedOrderCount).toBe(5);
    expect(res.orderIds).toEqual(['ab-1', 'b-1']);
  });

  it('uses the waiting workload and compatible pairs before applying the rolling cap', () => {
    const size = (crew: number, count: number, packages: number, fixed = false) => {
      const pool = orders.slice(0, count).map((o, i) => ({
        ...o, items: Array.from({ length: i ? 1 : packages - count + 1 }, () => ({ weight_kg: 1 })),
      }));
      const result = sizeRollingDispatch(pool, vehicles.slice(0, 6), drivers.slice(0, crew), new Set(), {
        stopMode: fixed ? 'FIXED_CEILING' : 'CONVERGENCE',
      });
      return [result.orderIds.length, result.searchProfile, ...Object.values(rollingPatience(result.searchProfile))];
    };
    expect(size(3, 30, 151)).toEqual([9, 'SMALL_THREE', true, 40]);
    expect(size(4, 30, 123)).toEqual([16, 'SMALL_FOUR', true, 20]);
    expect(size(3, 31, 151)).toEqual([12, undefined, true, 80]);
    expect(size(4, 30, 152)).toEqual([16, undefined, true, 80]);
    expect(size(5, 30, 151)).toEqual([20, undefined, true, 80]);
    expect(size(4, 30, 151, true).slice(0, 2)).toEqual([12, undefined]);
  });

  it('widens convergence from 186 to 248 and preserves the fixed-budget and package limits', () => {
    const pool = orders.slice(0, 504).map(order => ({ ...order, items: [{ weight_kg: 10 }] }));
    const size = (options: Parameters<typeof sizeRollingDispatch>[4]) =>
      sizeRollingDispatch(pool, vehicles.slice(0, 62), drivers.slice(0, 62), new Set(), options);
    const wide = size({ stopMode: 'CONVERGENCE' });
    expect(wide.estimatedOrderCount).toBe(62);
    expect(wide.orderIds).toEqual(pool.slice(0, 248).map(order => order.id));
    expect(size({ stopMode: 'FIXED_CEILING' }).orderIds).toHaveLength(186);
    expect(size({ stopMode: 'CONVERGENCE', maxPackages: 201 }).orderIds).toHaveLength(201);
    expect(size({ stopMode: 'CONVERGENCE', candidateMultiplier: 2 }).orderIds).toHaveLength(124);
  });

  it('opens the oldest 300 orders (3x, like the demo selector) when the matched crew would serve about 100', () => {
    const result = sizeRollingDispatch(orders, vehicles, drivers);
    expect(result.estimatedOrderCount).toBe(100);
    expect(result.orderIds).toEqual(orders.slice(0, 300).map(order => order.id));
  });

  it('adds required orders on top of the 3x pool for a 10,000-order backlog', () => {
    const backlog = Array.from({ length: 10_000 }, (_, index) => ({
      ...orders[0], id: `order-${index + 1}`,
    }));
    const required = new Set(['order-9000', 'order-9001']);
    const result = sizeRollingDispatch(backlog, vehicles, drivers, required);
    expect(result.orderIds).toHaveLength(302);
    expect(result.orderIds.slice(0, 2)).toEqual(['order-9000', 'order-9001']);
    expect(result.orderIds.slice(2)).toEqual(backlog.slice(0, 300).map(order => order.id));
  });

  it('shrinks the pool when drivers or time, rather than vehicles, limit capacity', () => {
    const result = sizeRollingDispatch(orders, vehicles, drivers.slice(0, 30).map(driver => ({
      ...driver, available_end_sec: 600,
    })));
    expect(result.estimatedOrderCount).toBe(15);
    expect(result.orderIds).toHaveLength(45);
  });

  it('includes orders from the old plan first, then fills the remaining places by age', () => {
    const result = sizeRollingDispatch(orders, vehicles.slice(0, 2), drivers.slice(0, 2), new Set(['order-978']));
    expect(result.orderIds).toEqual(['order-978', 'order-1', 'order-2', 'order-3', 'order-4', 'order-5', 'order-6']);
  });

  it('charges the return leg only to crews that come back to their depot', () => {
    const farOrders = orders.map(order => ({
      ...order, delivery_location: { ...location, longitude: 105.2 },
    }));
    const wideWindow = (vehicle: typeof vehicles[number]) => ({ ...vehicle, available_end_sec: 36_000 });
    const wideDrivers = drivers.map(driver => ({ ...driver, available_end_sec: 36_000 }));
    const returning = sizeRollingDispatch(farOrders, vehicles.map(wideWindow), wideDrivers);
    const oneWay = sizeRollingDispatch(
      farOrders,
      vehicles.map(vehicle => ({ ...wideWindow(vehicle), return_to_depot: false })),
      wideDrivers,
    );
    expect(oneWay.estimatedOrderCount).toBeGreaterThan(returning.estimatedOrderCount);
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
      return_to_depot: false,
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

  it('scales candidate orders and packages beyond 500/4000 for a 500-vehicle fleet and rescues deep SLA-urgent orders', () => {
    const hubs = [
      { id: 'hn', latitude: 21.03, longitude: 105.85 },
      { id: 'hp', latitude: 20.84, longitude: 106.68 },
      { id: 'dad', latitude: 16.05, longitude: 108.2 },
      { id: 'nt', latitude: 12.24, longitude: 109.19 },
      { id: 'hcm', latitude: 10.89, longitude: 106.75 },
      { id: 'ct', latitude: 10.03, longitude: 105.78 },
    ];
    const largeFleetVehicles = Array.from({ length: 500 }, (_, i) => ({
      depot: hubs[i % hubs.length],
      payload_limit_kg: 8_000,
      available_start_sec: 0,
      available_end_sec: 36_000,
      return_to_depot: false,
    }));
    const largeFleetDrivers = Array.from({ length: 500 }, () => ({
      license_class: 'C',
      available_end_sec: 36_000,
    }));
    const sixItems = Array.from({ length: 6 }, () => ({ weight_kg: 120 }));
    const largeBacklog = Array.from({ length: 3_000 }, (_, idx) => {
      const fromHub = hubs[idx % hubs.length];
      const toHub = hubs[(idx + 1) % hubs.length];
      return {
        id: `big-${idx + 1}`,
        ordered_at_sec: idx === 1_849 ? -10 * 86_400 : idx * 10,
        pickup_location: fromHub,
        delivery_location: toHub,
        pickup_service_time_sec: 600,
        delivery_service_time_sec: 600,
        items: sixItems,
      };
    });

    const caps = computeFleetScaledRollingCaps({
      matchedCrewCount: 500,
      estimatedOrderCount: 1_100,
      effectiveSearchSeconds: 120,
      routingProvider: 'VALHALLA',
    });
    expect(caps.shardScale).toBe(10);
    expect(caps.maxOrderCeiling).toBe(5_000);
    expect(caps.orderCap).toBe(3_300);
    expect(caps.packageCap).toBe(20_400);

    const sized = sizeRollingDispatch(largeBacklog, largeFleetVehicles, largeFleetDrivers, new Set(), {
      effectiveSearchSeconds: 120,
      routingProvider: 'VALHALLA',
      nextDispatchSec: 86_400,
      deliveryGraceDays: 3,
      lateDeliveryPenaltyMode: 'FIXED_PER_DAY',
      lateDeliveryPenaltyValue: 100_000,
    });
    expect(sized.orderIds.length).toBeGreaterThan(500);
    expect(sized.orderIds.length * 6).toBeGreaterThan(4_000);
    // Deep SLA-urgent order at index #1850 is no longer truncated by a blind 500-order pre-filter
    expect(sized.orderIds).toContain('big-1850');
  });

  it('prevents transitive hub chaining across points spaced <45km along a 140km highway', () => {
    // 5 hubs spaced ~35km apart longitudinally (0km, 35km, 70km, 105km, 140km):
    // Union-Find chained all 5 into 1 giant hub; bounded-radius clustering keeps endpoints separate.
    const makePt = (id: string, kmEast: number) => ({
      id,
      latitude: 10.8,
      longitude: 106.0 + kmEast / 109.2,
    });
    const p0 = makePt('p0', 0);
    const p1 = makePt('p1', 35);
    const p2 = makePt('p2', 70);
    const p3 = makePt('p3', 105);
    const p4 = makePt('p4', 140);
    const makeItems = (n: number) => Array.from({ length: n }, () => ({ weight_kg: 100 }));
    const chainedOrders = [
      { id: 'p0-1', pickup_location: p0, delivery_location: p4, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'p2-1', pickup_location: p2, delivery_location: p1, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(8) },
      { id: 'p0-2', pickup_location: p0, delivery_location: p4, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'p4-other', pickup_location: p4, delivery_location: p3, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(9) },
      { id: 'p4-backhaul-p0', pickup_location: p4, delivery_location: p0, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(6) },
    ];
    const fleet = [p0, p2, p4].flatMap(depot =>
      Array.from({ length: 3 }, () => ({
        depot, payload_limit_kg: 10_000, available_start_sec: 0, available_end_sec: 86_400,
      })),
    );
    const drv = Array.from({ length: 9 }, () => ({ license_class: 'C', available_end_sec: 86_400 }));

    const res = sizeRollingDispatch(chainedOrders, fleet, drv, new Set(), { maxPackages: 16 });
    // Bounded hubs keep p0 whole (10 pkgs) and pull p4->p0 backhaul (6 pkgs) = 16 pkgs, skipping p2-1
    expect(res.orderIds).toEqual(['p0-1', 'p0-2', 'p4-backhaul-p0']);
  });

  it('pulls interleaved closed-loop backhauls before unrelated newer hubs fill the remaining cap', () => {
    const hcm = { id: 'hcm', latitude: 10.89, longitude: 106.75 };
    const dad = { id: 'dad', latitude: 16.05, longitude: 108.2 };
    const hn = { id: 'hn', latitude: 21.03, longitude: 105.85 };
    const ct = { id: 'ct', latitude: 10.03, longitude: 105.78 };
    const ag = { id: 'ag', latitude: 10.38, longitude: 105.43 };
    const makeItems = (n: number) => Array.from({ length: n }, () => ({ weight_kg: 100 }));

    // Cap = 20 pkgs. HCM (10 pkgs -> DAD) opens first. DAD (14 pkgs total) cannot fit whole.
    // CT (10 pkgs -> AG) is unrelated and fits remaining 10 pkgs, but DAD->HCM backhaul (6 pkgs)
    // must be pulled interleaved right after HCM opens instead of being starved by CT.
    const scenarioOrders = [
      { id: 'hcm-to-dad-1', pickup_location: hcm, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'hcm-to-dad-2', pickup_location: hcm, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'dad-to-hn', pickup_location: dad, delivery_location: hn, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(8) },
      { id: 'dad-backhaul-hcm', pickup_location: dad, delivery_location: hcm, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(6) },
      { id: 'ct-to-ag-1', pickup_location: ct, delivery_location: ag, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
      { id: 'ct-to-ag-2', pickup_location: ct, delivery_location: ag, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(5) },
    ];
    const fleet = [hcm, dad, ct].flatMap(depot =>
      Array.from({ length: 3 }, () => ({
        depot, payload_limit_kg: 10_000, available_start_sec: 0, available_end_sec: 86_400,
      })),
    );
    const drv = Array.from({ length: 9 }, () => ({ license_class: 'C', available_end_sec: 86_400 }));

    const res = sizeRollingDispatch(scenarioOrders, fleet, drv, new Set(), { maxPackages: 20 });
    expect(res.orderIds).toContain('hcm-to-dad-1');
    expect(res.orderIds).toContain('hcm-to-dad-2');
    expect(res.orderIds).toContain('dad-backhaul-hcm');
    expect(res.orderIds).not.toContain('ct-to-ag-1');
  });

  it('soft-splits an inherently oversized oldest hub by O-D lane instead of starving it behind newer small hubs', () => {
    const hcm = { id: 'hcm', latitude: 10.89, longitude: 106.75 };
    const dad = { id: 'dad', latitude: 16.05, longitude: 108.2 };
    const hn = { id: 'hn', latitude: 21.03, longitude: 105.85 };
    const ct = { id: 'ct', latitude: 10.03, longitude: 105.78 };
    const nt = { id: 'nt', latitude: 12.24, longitude: 109.19 };
    const makeItems = (n: number) => Array.from({ length: n }, () => ({ weight_kg: 100 }));

    // Cap = 20 pkgs. Giant HCM (26 pkgs total > 20 cap) has local fleet and oldest orders.
    // Newer small hubs CT (8 pkgs) + NT (8 pkgs) = 16 pkgs (80% >= 60%) used to jump ahead and starve HCM to 0 orders.
    const scenarioOrders = [
      { id: 'hcm-dad-1', pickup_location: hcm, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(6) },
      { id: 'hcm-dad-2', pickup_location: hcm, delivery_location: dad, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(6) },
      { id: 'hcm-hn-1', pickup_location: hcm, delivery_location: hn, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(7) },
      { id: 'hcm-hn-2', pickup_location: hcm, delivery_location: hn, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(7) },
      { id: 'dad-backhaul-hcm', pickup_location: dad, delivery_location: hcm, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(6) },
      { id: 'dad-to-hn', pickup_location: dad, delivery_location: hn, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(10) },
      // Push CT and NT into a later age bucket (>24 entries away or after HCM)
      ...Array.from({ length: 24 }, (_, i) => ({
        id: `hcm-extra-${i}`,
        pickup_location: hcm,
        delivery_location: hn,
        pickup_service_time_sec: 300,
        delivery_service_time_sec: 300,
        items: makeItems(1),
      })),
      { id: 'ct-small', pickup_location: ct, delivery_location: nt, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(8) },
      { id: 'nt-small', pickup_location: nt, delivery_location: ct, pickup_service_time_sec: 300, delivery_service_time_sec: 300, items: makeItems(8) },
    ];
    const fleet = [hcm, dad, ct, nt].flatMap(depot =>
      Array.from({ length: 4 }, () => ({
        depot, payload_limit_kg: 10_000, available_start_sec: 0, available_end_sec: 86_400,
      })),
    );
    const drv = Array.from({ length: 16 }, () => ({ license_class: 'C', available_end_sec: 86_400 }));

    const res = sizeRollingDispatch(scenarioOrders, fleet, drv, new Set(), { maxPackages: 20 });
    expect(res.orderIds).toContain('hcm-dad-1');
    expect(res.orderIds).toContain('hcm-dad-2');
    expect(res.orderIds).toContain('dad-backhaul-hcm');
  });
});

describe('dispatch available orders listing (> 500 orders)', () => {
  it('returns > 500 confirmed dispatchable orders without throwing DISPATCH_SELECTION_TOO_LARGE and aggregates totals when paged', async () => {
    const makeRow = (index: number) => ({
      id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      orderNumber: `ORD-${index + 1}`,
      orderType: 'B2B_TRANSPORT',
      customerId: 'cust-1',
      branchId: 'branch-1',
      status: 'CONFIRMED',
      packageDataStatus: 'COMPLETE',
      notes: null,
      version: 1,
      orderedAt: new Date('2026-12-01T00:00:00Z'),
      createdAt: new Date('2026-12-01T00:00:00Z'),
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      branch: { id: 'branch-1', code: 'HN', name: 'Hà Nội' },
      customer: { id: 'cust-1', code: 'C1', name: 'Khách 1', phone: '0900000000' },
      events: [],
      charges: [],
      stops: [
        {
          id: `stop-p-${index}`,
          orderId: `ord-${index}`,
          sequence: 1,
          type: 'PICKUP',
          locationId: 'wh-1',
          address: 'Kho A',
          latitude: 21.0,
          longitude: 105.8,
          contactName: 'A',
          contactPhone: '090',
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-12-01T08:00:00Z'),
          windowEnd: new Date('2026-12-01T17:00:00Z'),
          serviceDurationMinutes: 15,
        },
        {
          id: `stop-d-${index}`,
          orderId: `ord-${index}`,
          sequence: 2,
          type: 'DELIVERY',
          locationId: 'wh-2',
          address: 'Kho B',
          latitude: 20.8,
          longitude: 106.6,
          contactName: 'B',
          contactPhone: '091',
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-12-01T08:00:00Z'),
          windowEnd: new Date('2026-12-02T17:00:00Z'),
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: `item-${index}`,
          orderId: `ord-${index}`,
          sku: null,
          description: 'Thùng hàng',
          packageType: 'CARTON',
          quantity: 2,
          weightKg: 20,
          lengthCm: 50,
          widthCm: 40,
          heightCm: 30,
          volumeM3: 0.12,
          createdAt: new Date('2026-12-01T00:00:00Z'),
          packages: [
            {
              id: `pkg-${index}-1`,
              packageCode: `PKG-${index}-1`,
              lengthMm: 500,
              widthMm: 400,
              heightMm: 300,
              weightG: 10_000n,
              cargoKind: 'STANDARD',
              allowUpperTier: true,
              noTopLoadRequested: false,
              maxTopLoadG: null,
              allowedOrientations: null,
              requiredTemperature: null,
              cargoGroup: null,
              incompatibleCargoGroups: [],
              requiresLiftEquipment: false,
              status: 'READY',
              custodyLocation: null,
            },
            {
              id: `pkg-${index}-2`,
              packageCode: `PKG-${index}-2`,
              lengthMm: 500,
              widthMm: 400,
              heightMm: 300,
              weightG: 10_000n,
              cargoKind: 'STANDARD',
              allowUpperTier: true,
              noTopLoadRequested: false,
              maxTopLoadG: null,
              allowedOrientations: null,
              requiredTemperature: null,
              cargoGroup: null,
              incompatibleCargoGroups: [],
              requiresLiftEquipment: false,
              status: 'READY',
              custodyLocation: null,
            },
          ],
        },
      ],
    });

    const allRows = Array.from({ length: 650 }, (_, idx) => makeRow(idx));
    const mockPrisma = {
      order: {
        findMany: jest.fn(async ({ skip = 0, take = 2000 }: { skip?: number; take?: number }) =>
          allRows.slice(skip, skip + take),
        ),
        count: jest.fn(async () => allRows.length),
      },
      orderItem: {
        aggregate: jest.fn(async () => ({
          _sum: { quantity: 1_300, weightKg: 13_000, volumeM3: 78 },
        })),
      },
    };
    const service = new OrdersService(mockPrisma as never, {} as never);
    const user = {
      id: 'u-1',
      username: 'admin',
      email: 'admin@tms.local',
      grants: [
        {
          role: 'ADMIN',
          scopeType: 'COMPANY',
          branchId: null,
          permissions: ['orders.read'],
        },
      ],
    };

    const fullBatch = await service.getAvailableForDispatchWithSummary(user as never, 'branch-1');
    expect(fullBatch.items).toHaveLength(650);
    expect(fullBatch.totalCount).toBe(650);
    expect(fullBatch.totalPackages).toBe(1_300);
    expect(mockPrisma.order.count).not.toHaveBeenCalled();

    const pagedBatch = await service.getAvailableForDispatchWithSummary(user as never, 'branch-1', 200, 0);
    expect(pagedBatch.items).toHaveLength(200);
    expect(pagedBatch.totalCount).toBe(650);
    expect(pagedBatch.totalPackages).toBe(1_300);
    expect(pagedBatch.totalWeightKg).toBe(13_000);
    expect(mockPrisma.order.count).toHaveBeenCalledTimes(1);
  });
});

it('keeps both trips of a split order when one falls outside the selected shift', () => {
  const makeTrip = (id: string, hour: number, orderIds: string[]) => ({
    id, version: 1, managingBranchId: 'branch', vehicleId: id, totalDistanceKm: 10,
    plannedStartTime: new Date(Date.UTC(2026, 11, 4, hour)),
    assignments: [{ id: `assignment-${id}`, version: 1, driverId: id }],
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

it('scales CONVERGENCE auto patience between <=16 crews and >16 crews while preserving small-fleet profiles', () => {
  expect(rollingPatience(undefined, 14)).toEqual({
    use_savings_initialization: true,
    convergence_patience_seconds: 40,
  });
  expect(rollingPatience(undefined, 16)).toEqual({
    use_savings_initialization: true,
    convergence_patience_seconds: 40,
  });
  expect(rollingPatience(undefined, 17)).toEqual({
    use_savings_initialization: true,
    convergence_patience_seconds: 80,
  });
  expect(rollingPatience('SMALL_THREE', 3)).toEqual({
    use_savings_initialization: true,
    convergence_patience_seconds: 40,
  });
  expect(rollingPatience('SMALL_FOUR', 4)).toEqual({
    use_savings_initialization: true,
    convergence_patience_seconds: 20,
  });
});
