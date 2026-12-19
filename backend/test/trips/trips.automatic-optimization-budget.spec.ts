import { LocationType, OrderStatus, PackageStatus, Role, StopType } from '@prisma/client';
import axios from 'axios';
import { Principal } from '../../src/auth/access';
import { TripsService } from '../../src/trips/trips.service';
import { InvalidOptimizerResultException, OptimizerExecutionFailedException } from '../../src/trips/optimization-job-control.service';
import * as calendar from '../../src/fleet/calendar-snapshot';
import * as rollingSizing from '../../src/trips/rolling-dispatch';

jest.mock('axios', () => ({
  __esModule: true,
  default: { post: jest.fn(), get: jest.fn() },
}));

describe('TripsService automatic optimization search budget', () => {
  const branchId = 'branch-1';
  const now = new Date('2026-10-11T01:00:00.000Z');
  const user: Principal = {
    id: 'user-1',
    username: 'dispatcher',
    fullName: 'Dispatcher',
    sessionId: 'session-1',
    role: Role.DISPATCHER,
    branchId,
    grants: [
      {
        role: 'TRANSPORT_DISPATCHER',
        scopeType: 'BRANCH',
        branchId,
        permissions: ['trips.plan'],
      },
    ],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(calendar, 'calendarSnapshot').mockResolvedValue({ contractVersion: 'fleet.calendar.v1', startsAt: now, endsAt: now,
      interval: '[)', timezone: 'Asia/Ho_Chi_Minh', drivers: [], vehicles: [], shifts: [], leave: [], vehicleBlocks: [], reservations: [], unchecked: [] });
    jest.mocked(axios.post).mockReset();
    jest.mocked(axios.get).mockReset();
  });
  afterEach(() => jest.restoreAllMocks());

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    { companyWide: false, firstAttemptSeconds: null },
    { companyWide: true, firstAttemptSeconds: null },
    { companyWide: true, firstAttemptSeconds: 40 },
    { companyWide: true, firstAttemptSeconds: 90 },
  ])('forwards the search budget and shift constraints ($companyWide, $firstAttemptSeconds)', async ({ companyWide, firstAttemptSeconds }) => {
    const largeBatch = firstAttemptSeconds !== null;
    jest.useFakeTimers({ now: new Date('2026-10-11T00:59:00.000Z') });
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 0,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-1',
      code: 'DEPOT-1',
      name: 'Kho trung tâm',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const otherBranch = { ...branch, id: 'branch-2' };
    const vehicle = {
      id: 'vehicle-1',
      plateNumber: '51A-00001',
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    };
    const driver = {
      id: 'driver-1',
      homeBranchId: branchId,
      fullName: 'Tài xế',
      licenseClass: 'C',
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const order = {
      id: 'order-1',
      orderNumber: 'ORD-1',
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: new Date('2026-10-11T00:00:00.000Z'),
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: 'pickup-1',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-11T01:00:00.000Z'),
          windowEnd: new Date('2026-10-11T03:00:00.000Z'),
          serviceDurationMinutes: 15,
        },
        {
          id: 'delivery-1',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách hàng',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-11T02:00:00.000Z'),
          windowEnd: new Date('2026-10-11T06:00:00.000Z'),
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: 'item-1',
          orderId: 'order-1',
          description: 'Hàng thử nghiệm',
          quantity: 1,
          packages: [
            {
              id: 'package-1',
              orderItemId: 'item-1',
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    };
    const otherOrder = {
      ...order, id: 'order-2', orderNumber: 'ORD-2', branchId: otherBranch.id,
      stops: order.stops.map(stop => ({ ...stop, id: `other-${stop.id}` })),
      items: order.items.map(item => ({ ...item, id: 'item-2', orderId: 'order-2',
        packages: item.packages.map(pkg => ({ ...pkg, id: 'package-2', orderItemId: 'item-2' })),
      })),
    };
    const orders = largeBatch
      ? Array.from({ length: 150 }, (_, index) => ({
          ...order, id: `order-${index + 1}`, orderNumber: `ORD-${index + 1}`,
        }))
      : companyWide ? [order, otherOrder] : [order];
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([{
        vehicleId: vehicle.id,
        driverId: null,
        startsAt: new Date('2026-10-11T08:00:00.000Z'),
        endsAt: new Date('2026-10-11T09:00:00.000Z'),
      }]) },
      driverAssignment: { findMany: jest.fn().mockResolvedValue([{
        driverId: driver.id,
        startTime: new Date('2026-10-10T01:00:00.000Z'),
        endTime: new Date('2026-10-10T09:00:00.000Z'),
        trip: { stops: [{
          actualArrivalTime: new Date('2026-10-10T02:00:00.000Z'),
          actualDepartureTime: new Date('2026-10-10T05:00:00.000Z'),
        }] },
      }]) },
      branch: {
        findFirst: jest.fn().mockResolvedValue(branch),
        findMany: jest.fn().mockResolvedValue([branch, otherBranch]),
      },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([driver]) },
      order: { findMany: jest.fn().mockResolvedValue(orders) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn(async (coordinates: [number, number][]) => ({
        distancesMeters: coordinates.map((_, i) => coordinates.map((_, j) => Math.abs(i - j) * 1_000)),
        durationsSeconds: coordinates.map((_, i) => coordinates.map((_, j) => Math.abs(i - j) * 60)),
      })),
    };
    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    if (firstAttemptSeconds !== null) {
      axiosPost.mockImplementationOnce(async () => {
        jest.setSystemTime(Date.now() + firstAttemptSeconds * 1000);
        return { data: {
          job_id: 'timed-out', solver_run_count: 3, fully_served_candidate_count: 0,
          candidates: [], no_plan_status: 'TIMEOUT',
        } };
      });
      axiosPost.mockRejectedValueOnce(new Error('stop after payload capture'));
    } else if (companyWide) {
      axiosPost.mockRejectedValueOnce({ response: { status: 422, data: {
        detail: [{ type: 'extra_forbidden', loc: ['body', 'drivers', 0, 'crew_branch_id'] }],
      } } });
    } else {
      axiosPost.mockRejectedValueOnce(new Error('stop after payload capture'));
    }
    const service = new TripsService(
      prisma as never,
      mapbox as never,
      {} as never,
      {} as never,
    );
    jest.spyOn(calendar, 'calendarSnapshot').mockResolvedValue({ contractVersion: 'fleet.calendar.v1', startsAt: now, endsAt: now,
      interval: '[)', timezone: 'Asia/Ho_Chi_Minh', drivers: [], vehicles: [], shifts: [], leave: [], vehicleBlocks: [], reservations: [], unchecked: [] });

    await expect(
      service.executeAutomaticOptimization(companyWide ? {
        ...user, grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }],
      } : user, {
        idempotencyKey: '5c65ab86-32fc-4289-88d7-26ce1057584f',
        ...(companyWide ? { companyWide: true } : { branchId }),
        searchBudgetSeconds: 30,
      }),
    ).rejects.toThrow(companyWide && !largeBatch ? 'Optimizer đang chạy phiên bản cũ' : 'stop after payload capture');

    expect(axiosPost).toHaveBeenCalledTimes(largeBatch ? 2 : 1);
    if (firstAttemptSeconds !== null) {
      const first = axiosPost.mock.calls[0][1] as { vehicles: unknown[] };
      expect(axiosPost.mock.calls[1][1]).toMatchObject({
        search_time_seconds: 120 - firstAttemptSeconds,
        vehicles: first.vehicles,
      });
    }
    expect(axiosPost.mock.calls[0][1]).toMatchObject({
      max_time_seconds: 120,
      search_time_seconds: largeBatch ? 65 : 30,
      calendar_work_minutes_by_day: { 0: 9 * 60 },
      vehicles: expect.arrayContaining([
        expect.objectContaining({ service_day_index: 0, available_end_sec: 15 * 3600 }),
      ]),
      drivers: expect.arrayContaining([
        expect.objectContaining({
          service_day_index: 0, calendar_week_index: 0, initial_weekly_driving_sec: 5 * 3600,
        }),
        expect.objectContaining({
          service_day_index: 1, calendar_week_index: 1, initial_weekly_driving_sec: 0,
        }),
      ]),
    });
    expect(prisma.order.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ branchId: companyWide ? { in: [branchId, otherBranch.id] } : branchId }),
    }));
    const payload = axiosPost.mock.calls[0][1] as { orders: Array<{ id: string; source_order_id?: string }> };
    expect(payload.orders.map(order => order.source_order_id ?? order.id).sort())
      .toEqual(orders.map(order => order.id).sort());
  });

  it('omits redundant expanded NxN matrices when persisting requestSnapshot and sends compact road data', async () => {
    const distance = 50_000;
    const duration = 60;
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 0,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-snap',
      code: 'DEPOT-SNAP',
      name: 'Kho snapshot',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const vehicle = {
      id: 'veh-snap',
      plateNumber: '51A-99999',
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    };
    const driver = {
      id: 'drv-snap',
      homeBranchId: branchId,
      fullName: 'Tài xế snapshot',
      licenseClass: 'C',
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const order = {
      id: 'order-snap',
      orderNumber: 'ORD-SNAP',
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: now,
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: 'p-snap',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
          location: { id: 'loc-hcm', provinceCode: 'HCM' },
        },
        {
          id: 'd-snap',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
          location: { id: 'loc-hn', provinceCode: 'HN' },
        },
      ],
      items: [
        {
          id: 'item-snap',
          orderId: 'order-snap',
          description: 'Hàng',
          quantity: 1,
          packages: [
            {
              id: 'pkg-snap',
              orderItemId: 'item-snap',
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    };
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      driverAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      tollCorridor: {
        findMany: jest.fn().mockResolvedValue([
          { fromProvinceCode: 'HCM', toProvinceCode: 'HN', baseTollVnd: 250_000, active: true },
        ]),
      },
      branch: { findFirst: jest.fn().mockResolvedValue(branch), findMany: jest.fn().mockResolvedValue([branch]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([driver]) },
      order: { findMany: jest.fn().mockResolvedValue([order]) },
      optimizationJob: { update: jest.fn().mockResolvedValue({}) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn().mockResolvedValue({
        distancesMeters: [[0, distance], [45_000, 0]],
        durationsSeconds: [[0, duration], [420, 0]],
      }),
    };
    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    axiosPost.mockRejectedValueOnce(new Error('stop after snapshot save'));
    const service = new TripsService(prisma as never, mapbox as never, {} as never, {} as never);

    await expect(
      service.executeAutomaticOptimization(
        user,
        { idempotencyKey: 'snap-1', branchId, searchBudgetSeconds: 30 },
        'job-snap-1',
      ),
    ).rejects.toThrow('stop after snapshot save');

    const updateCall = prisma.optimizationJob.update.mock.calls[0][0] as {
      data: { requestSnapshot: { optimizerPayload: Record<string, unknown> } };
    };
    const snapshotPayload = updateCall.data.requestSnapshot.optimizerPayload;
    expect(snapshotPayload.distance_matrix_meters).toBeUndefined();
    expect(snapshotPayload.duration_matrix_seconds).toBeUndefined();
    expect(snapshotPayload.toll_matrix_vnd).toBeUndefined();
    expect(snapshotPayload.matrixSummary).toEqual({
      uniqueCoordinateCount: 2,
      expandedNodeCount: 9,
    });
    const httpPayload = axiosPost.mock.calls[0][1] as Record<string, unknown>;
    expect(mapbox.getRoadMatrix).toHaveBeenCalledWith([[106.67, 10.75], [106.7, 10.8]], undefined);
    expect(httpPayload.matrix_node_indexes).toEqual([...Array(8).fill(0), 1]);
    expect(httpPayload.distance_matrix_meters).toEqual([[0, distance], [45_000, 0]]);
    expect(httpPayload.toll_matrix_vnd).toBeUndefined();
    expect(prisma.tollCorridor.findMany).not.toHaveBeenCalled();
  });

  it('extends horizon to 14 days and reuses cached road matrix across all vehicles and orders when 7-day search returns no complete plan', async () => {
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '06:00',
      workEndTime: '18:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 2,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-1',
      code: 'DEPOT-1',
      name: 'Kho trung tâm',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const makeVehicle = (id: string, plateNumber: string) => ({
      id,
      plateNumber,
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    });
    const makeDriver = (id: string, fullName: string) => ({
      id,
      fullName,
      licenseClass: 'C',
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    });
    const makeOrder = (id: string, orderNumber: string) => ({
      id,
      orderNumber,
      customerId: `cust-${id}`,
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: new Date('2031-01-01T00:00:00.000Z'),
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: `pickup-${id}`,
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
        {
          id: `delivery-${id}`,
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: `item-${id}`,
          orderId: id,
          description: 'Hàng',
          quantity: 1,
          packages: [
            {
              id: `pkg-${id}`,
              orderItemId: `item-${id}`,
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    });

    const orders = [
      makeOrder('order-confirmed', 'ORD-6-8H'),
      makeOrder('order-changed', 'ORD-11-14H'),
      makeOrder('order-other', 'ORD-OTHER'),
    ];
    const vehicles = [makeVehicle('veh-1', '51A-00001'), makeVehicle('veh-2', '51A-00002')];
    const drivers = [makeDriver('drv-1', 'Tài xế 1'), makeDriver('drv-2', 'Tài xế 2')];

    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      branch: { findFirst: jest.fn().mockResolvedValue(branch) },
      vehicle: { findMany: jest.fn().mockResolvedValue(vehicles) },
      driver: { findMany: jest.fn().mockResolvedValue(drivers) },
      order: { findMany: jest.fn().mockResolvedValue(orders) },
    };
    const size = 1 + orders.length * 2;
    jest.useFakeTimers({ now });
    const mapbox = {
      getRoadMatrix: jest.fn(async () => {
        jest.setSystemTime(new Date(+now + 150_000));
        return {
          distancesMeters: Array.from({ length: size }, () => Array(size).fill(1_000)),
          durationsSeconds: Array.from({ length: size }, () => Array(size).fill(60)),
        };
      }),
    };
    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    axiosPost.mockImplementationOnce(async () => {
      jest.setSystemTime(new Date(+now + 170_000));
      return { data: {
        job_id: 'first-attempt', solver_run_count: 1, fully_served_candidate_count: 0,
        candidates: [], no_plan_status: 'NO_COMPLETE_PLAN',
      } };
    });
    axiosPost.mockRejectedValueOnce(new Error('stop after payload capture'));
    const service = new TripsService(
      prisma as never,
      mapbox as never,
      {} as never,
      {} as never,
    );

    await expect(
      service.executeAutomaticOptimization(user, {
        idempotencyKey: '5c65ab86-32fc-4289-88d7-26ce1057584f',
        branchId,
      }),
    ).rejects.toThrow('stop after payload capture');

    const extendedPayload = axiosPost.mock.calls[1][1] as {
      max_time_seconds: number;
      vehicles: Array<{ service_day_index: number }>;
      orders: Array<{ id: string; delivery_window_end_sec: number }>;
    };
    expect(extendedPayload.max_time_seconds).toBe(3580);
    expect(Math.max(...extendedPayload.vehicles.map(vehicle => vehicle.service_day_index))).toBe(13);
    expect(extendedPayload.orders.find(order => order.id === 'order-other')?.delivery_window_end_sec).toBe(14 * 86400);
    expect(mapbox.getRoadMatrix).toHaveBeenCalledTimes(1);
    const sentPayload = axiosPost.mock.calls[0][1] as {
      vehicles: Array<{ source_vehicle_id: string }>;
      orders: Array<{ id: string; delivery_window_start_sec: number; delivery_window_end_sec: number }>;
    };
    expect(new Set(sentPayload.vehicles.map((v) => v.source_vehicle_id))).toEqual(
      new Set(['veh-1', 'veh-2']),
    );
    expect(sentPayload.orders.every((o) => o.delivery_window_end_sec === 604800)).toBe(true);
  });

  it('deduplicates geometry and signs only the orders fully routed in rolling dispatch', async () => {
    jest.useFakeTimers({ now });
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 0,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-1',
      code: 'DEPOT-1',
      name: 'Kho trung tâm',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const vehicle = {
      id: 'vehicle-1',
      plateNumber: '51A-00001',
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    };
    const driver = {
      id: 'driver-1',
      fullName: 'Tài xế',
      licenseClass: 'C',
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const order = {
      id: 'order-1',
      orderNumber: 'ORD-1',
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: new Date('2026-10-11T00:00:00.000Z'),
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: 'pickup-1',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-11T01:00:00.000Z'),
          windowEnd: new Date('2026-10-11T03:00:00.000Z'),
          serviceDurationMinutes: 15,
        },
        {
          id: 'delivery-1',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách hàng',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-11T02:00:00.000Z'),
          windowEnd: new Date('2026-10-11T06:00:00.000Z'),
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: 'item-1',
          orderId: 'order-1',
          description: 'Hàng thử nghiệm',
          quantity: 1,
          packages: [
            {
              id: 'package-1',
              orderItemId: 'item-1',
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    };
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      branch: { findFirst: jest.fn().mockResolvedValue(branch) },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([driver]) },
      order: { findMany: jest.fn().mockResolvedValue([order]) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn().mockResolvedValue({
        distancesMeters: [
          [0, 1_000, 2_000],
          [1_000, 0, 1_000],
          [2_000, 1_000, 0],
        ],
        durationsSeconds: [
          [0, 60, 120],
          [60, 0, 60],
          [120, 60, 0],
        ],
      }),
      getRoute: jest.fn().mockResolvedValue({
        distanceKm: 2,
        durationMinutes: 5,
        geometry: {
          type: 'LineString',
          coordinates: [
            [106.67, 10.75],
            [106.7, 10.8],
            [106.67, 10.75],
          ],
          waypoint_indices: [0, 1, 2],
        },
        waypoints: [],
      }),
    };

    const makeRouteResult = (totalCost: number) => ({
      package_contract_version: '1',
      job_id: 'job-dedup-1',
      status: 'SUCCESS',
      routes: [
        {
          route_id: 'vehicle-1::day:0',
          vehicle_id: 'vehicle-1',
          service_day_index: 0,
          start_time_sec: 0,
          end_time_sec: 300,
          plate_number: '51A-00001',
          vehicle_length_cm: 600,
          vehicle_width_cm: 240,
          driver_id: 'driver-1',
          driver_name: 'Tài xế',
          total_distance_km: 2,
          total_duration_minutes: 5,
          stops: [
            {
              sequence: 1,
              location_id: 'pickup-1',
              location_name: 'Kho',
              stop_type: 'PICKUP',
              order_id: 'order-1',
              allocation_id: 'order-1',
              order_stop_id: 'pickup-1',
              latitude: 10.75,
              longitude: 106.67,
              arrival_time_sec: 60,
              departure_time_sec: 120,
              items_loaded: ['package-1'],
              items_unloaded: [],
              current_weight_kg: 100,
            },
            {
              sequence: 2,
              location_id: 'delivery-1',
              location_name: 'Khách hàng',
              stop_type: 'DELIVERY',
              order_id: 'order-1',
              allocation_id: 'order-1',
              order_stop_id: 'delivery-1',
              latitude: 10.8,
              longitude: 106.7,
              arrival_time_sec: 180,
              departure_time_sec: 240,
              items_loaded: [],
              items_unloaded: ['package-1'],
              current_weight_kg: 0,
            },
          ],
          spatial_validation: {
            is_valid: true,
            max_weight_kg: 100,
            max_area_cm2: 8_000,
            step_states: [],
          },
          cost: {
            base_fuel_cost_vnd: 6_000,
            load_fuel_surcharge_vnd: 0,
            fuel_cost_vnd: 6_000,
            cargo_holding_cost_vnd: 0,
            late_delivery_penalty_vnd: 0,
            cargo_distance_ton_km: 0.2,
            cargo_time_ton_hours: 0.01,
            vehicle_fixed_cost_vnd: 100_000,
            driver_fixed_salary_allocation_vnd: 50_000,
            driver_trip_pay_vnd: 104_000,
            total_cost_vnd: totalCost,
          },
        },
      ],
      unassigned_orders: [],
      total_distance_km: 2,
      total_duration_minutes: 5,
      total_cost_vnd: totalCost,
      diagnostics: ['ok'],
    });

    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    axiosPost.mockResolvedValueOnce({
      data: {
        job_id: 'job-dedup-1',
        solver_run_count: 2,
        fully_served_candidate_count: 2,
        candidates: [
          {
            rank: 1,
            search_strategy: 'Hybrid ALNS (seed 0)',
            solver_objective: 260_000,
            is_best_found: true,
            result: makeRouteResult(260_000),
          },
          {
            rank: 2,
            search_strategy: 'Packing ILS (seed 0)',
            solver_objective: 265_000,
            is_best_found: false,
            result: makeRouteResult(265_000),
          },
        ],
      },
    });

    const service = new TripsService(
      prisma as never,
      mapbox as never,
      {} as never,
      {} as never,
    );
    const batch = await service.executeAutomaticOptimization(user, {
      idempotencyKey: '7f1fd5fb-1a7c-4d30-9f5c-36eb5c9fd100',
      branchId,
      searchBudgetSeconds: 30,
    });

    if (!batch) {
      throw new Error('Expected optimization candidate batch');
    }
    expect(batch.candidates).toHaveLength(2);
    expect(mapbox.getRoute).toHaveBeenCalledTimes(1);
    const geom1 = batch.candidates[0].proposal.result.routes[0].route_geometry as
      | { coordinates: [number, number][]; waypoint_indices: number[] }
      | undefined;
    const geom2 = batch.candidates[1].proposal.result.routes[0].route_geometry as
      | { coordinates: [number, number][]; waypoint_indices: number[] }
      | undefined;
    if (!geom1 || !geom2) {
      throw new Error('Expected both candidates to receive route geometry');
    }
    expect(geom1).toEqual(geom2);
    expect(geom1).not.toBe(geom2);
    expect(geom1.waypoint_indices).not.toBe(geom2.waypoint_indices);
    geom1.coordinates[0][0] = 0;
    geom1.waypoint_indices[0] = 99;
    expect(geom2.coordinates[0][0]).toBe(106.67);
    expect(geom2.waypoint_indices).toEqual([0, 1, 2]);

    const otherOrder = {
      ...order, id: 'order-2', orderNumber: 'ORD-2',
      stops: order.stops.map(stop => ({ ...stop, id: `${stop.id}-other` })),
      items: order.items.map(item => ({
        ...item, id: 'item-2', orderId: 'order-2',
        packages: item.packages.map(pkg => ({ ...pkg, id: 'package-2', orderItemId: 'item-2' })),
      })),
    };
    prisma.order.findMany.mockResolvedValue([order, otherOrder]);
    const rollingPrisma = {
      ...prisma,
      location: { findMany: jest.fn().mockResolvedValue([
        depot, { ...depot, id: 'receiving-hub', latitude: 10.8, longitude: 106.7 },
      ]) },
    };
    const deferred = {
      order_id: 'order-1', order_number: 'ORD-1',
      reason_code: 'DEFERRED_ROLLING_DISPATCH', reason_message: 'Chờ đợt sau.',
    };
    const subset = makeRouteResult(260_000);
    const subsetStops = subset.routes[0].stops.map(stop => ({
      ...stop, order_id: otherOrder.id, allocation_id: otherOrder.id,
      order_stop_id: `${stop.order_stop_id}-other`,
      items_loaded: stop.items_loaded.length ? ['package-2'] : [],
      items_unloaded: stop.items_unloaded.length ? ['package-2'] : [],
    }));
    const rollingCandidate = {
      job_id: subset.job_id, solver_run_count: 2, fully_served_candidate_count: 0,
      candidates: [{
        rank: 1, search_strategy: 'Hybrid ALNS', is_best_found: true, solver_objective: 260_000,
        result: { ...subset, routes: [{ ...subset.routes[0], stops: subsetStops }],
          status: 'PARTIAL', unassigned_orders: [deferred], deferred_late_penalty_estimate_vnd: 42_000 },
      }, {
        rank: 2, search_strategy: 'Hybrid ALNS', is_best_found: false, solver_objective: 250_000,
        result: { ...makeRouteResult(250_000), status: 'PARTIAL',
          unassigned_orders: [{ ...deferred, order_id: otherOrder.id, order_number: otherOrder.orderNumber }],
          deferred_late_penalty_estimate_vnd: 60_000 },
      }],
    };
    axiosPost.mockResolvedValueOnce({ data: rollingCandidate });
    const rollingService = new TripsService(rollingPrisma as never, mapbox as never, {} as never, {} as never);
    const dto = { idempotencyKey: 'rolling', branchId, rollingDispatch: true, searchBudgetSeconds: 30 };
    const rolling = await rollingService.executeAutomaticOptimization(user, dto);
    const payload = axiosPost.mock.calls.at(-1)?.[1] as { vehicles: { service_day_index: number }[]; orders: { id: string }[] };
    expect(payload.vehicles.map(vehicle => vehicle.service_day_index)).toEqual([0]);
    expect(payload.orders.map(candidate => candidate.id)).toEqual(['order-1', 'order-2']);
    expect(rolling.best.proposal.resources.orders).toEqual([{ id: 'order-2', version: 1 }]);
    expect(rolling.best.proposal.result.rolling_dispatch).toMatchObject({
      scheduledOrderCount: 1, candidateOrderCount: 2, deferredOrders: [deferred],
      deferredLatePenaltyEstimateVnd: 42_000,
    });
    expect(rolling.candidates.map(candidate => candidate.proposal.resources.orders)).toEqual([
      [{ id: 'order-2', version: 1 }], [{ id: 'order-1', version: 1 }],
    ]);
    expect(rolling.candidates[1].proposal.result.rolling_dispatch?.deferredOrders[0].order_id).toBe('order-2');

    rollingCandidate.candidates[1].result.deferred_late_penalty_estimate_vnd = 0;
    axiosPost.mockResolvedValueOnce({ data: rollingCandidate });
    await expect(rollingService.executeAutomaticOptimization(user, dto)).rejects.toThrow(/chưa được sắp/);
    rollingCandidate.candidates[1].result.deferred_late_penalty_estimate_vnd = 60_000;

    rollingCandidate.candidates[0].result.unassigned_orders = [{ ...deferred, order_id: 'not-a-candidate' }];
    axiosPost.mockResolvedValueOnce({ data: rollingCandidate });
    await expect(rollingService.executeAutomaticOptimization(user, dto)).rejects.toThrow(/không khớp/);

    const allocation = { id: 'old-allocation', tripId: 'old-trip', packageId: 'package-2',
      orderItem: { orderId: otherOrder.id } };
    const assigned = {
      ...otherOrder, status: OrderStatus.ASSIGNED,
      items: otherOrder.items.map(item => ({ ...item, packages: item.packages.map(pkg => ({
        ...pkg, status: PackageStatus.ALLOCATED, allocations: [allocation],
      })) })),
    };
    prisma.order.findMany.mockResolvedValue([order, assigned]);
    const oldTrip = {
      id: 'old-trip', version: 2, totalDistanceKm: 10, plannedStartTime: new Date('2026-10-12T03:00:00Z'),
      allocations: [allocation], assignments: [{ driverId: 'driver-1' }],
    };
    const replanPrisma = {
      ...rollingPrisma,
      trip: { findMany: jest.fn().mockResolvedValueOnce([oldTrip]).mockResolvedValueOnce([]) },
    };
    const single = makeRouteResult(260_000);
    const combined = {
      ...single,
      routes: single.routes.map(route => ({
        ...route,
        end_time_sec: 540,
        stops: [...route.stops, ...subsetStops.map(stop => ({
          ...stop, sequence: stop.sequence + 2,
          arrival_time_sec: stop.arrival_time_sec + 240,
          departure_time_sec: stop.departure_time_sec + 240,
        }))],
      })),
    };
    prisma.order.findMany.mockResolvedValue([order, otherOrder]);
    const firstOnly = {
      job_id: single.job_id, solver_run_count: 1, fully_served_candidate_count: 1,
      candidates: [{ rank: 1, search_strategy: 'Hybrid ALNS', is_best_found: true,
        solver_objective: 260_000, result: single }],
    };
    const sizing = jest.spyOn(rollingSizing, 'sizeRollingDispatch');
    const autoRolling = { idempotencyKey: 'rolling-auto', branchId, rollingDispatch: true };
    try {
      // One convergence selection pass like the demo selector: no second, wider solve is attempted.
      sizing.mockReturnValueOnce({ estimatedOrderCount: 1, orderIds: [order.id] });
      axiosPost.mockResolvedValueOnce({ data: firstOnly });
      const callsBefore = axiosPost.mock.calls.length;
      const singlePass = await rollingService.executeAutomaticOptimization(user, autoRolling);
      expect(axiosPost.mock.calls.length - callsBefore).toBe(1);
      const rollingPayload = axiosPost.mock.calls[callsBefore][1];
      expect(rollingPayload).toMatchObject({
        stop_mode: 'CONVERGENCE',
        use_savings_initialization: true,
        convergence_patience_seconds: 40,
      });
      expect(rollingPayload).not.toHaveProperty('construction_patience_seconds');
      expect(rollingPayload).not.toHaveProperty('max_time_seconds');
      expect(rollingPayload).not.toHaveProperty('safety_limit_seconds');
      expect(rollingPayload).not.toHaveProperty('search_time_seconds');
      expect(axiosPost.mock.calls[callsBefore][2]).toMatchObject({ timeout: 0 });
      expect(sizing).toHaveBeenCalledTimes(1);
      expect(sizing.mock.calls[0][4]).not.toHaveProperty('candidateMultiplier');
      expect(sizing.mock.calls[0][4]?.stopMode).toBe('CONVERGENCE');
      expect(singlePass.best.proposal.result.rolling_dispatch).toMatchObject({
        candidateOrderCount: 1, scheduledOrderCount: 1, outsideCandidateCount: 1,
      });
      expect(singlePass.best.proposal.resources.orders).toEqual([{ id: order.id, version: 1 }]);

      // VALHALLA rolling dispatch pre-fetches road matrix before sizeRollingDispatch and slices it
      const valhallaMapbox = {
        ...mapbox,
        routingSource: { provider: 'VALHALLA' as const, profile: 'auto' },
        getRoadMatrix: jest.fn(async (coords: [number, number][]) => ({
          distancesMeters: coords.map((_, i) => coords.map((__, j) => (i === j ? 0 : 12_000))),
          durationsSeconds: coords.map((_, i) => coords.map((__, j) => (i === j ? 0 : 900))),
        })),
      };
      const valhallaService = new TripsService(rollingPrisma as never, valhallaMapbox as never, {} as never, {} as never);
      sizing.mockReturnValueOnce({ estimatedOrderCount: 1, orderIds: [order.id], searchProfile: 'SMALL_FOUR' });
      axiosPost.mockResolvedValueOnce({ data: firstOnly });
      await valhallaService.executeAutomaticOptimization(user, { idempotencyKey: 'rolling-valhalla', branchId, rollingDispatch: true });
      expect(valhallaMapbox.getRoadMatrix).toHaveBeenCalledTimes(1);
      expect(axiosPost.mock.calls.at(-1)?.[1]).toMatchObject({
        use_savings_initialization: true, convergence_patience_seconds: 20,
      });
      expect(sizing.mock.calls.at(-1)?.[4]).toMatchObject({
        routingProvider: 'VALHALLA',
        roadMatrix: expect.objectContaining({ durationsSeconds: expect.any(Array) }),
      });

      // Fleets > 16 physical vehicles default to 80s auto patience; explicit settings override wins.
      const largeFleetPrisma = {
        ...rollingPrisma,
        vehicle: {
          findMany: jest.fn().mockResolvedValue([
            vehicle,
            ...Array.from({ length: 16 }, (_, i) => ({
              ...vehicle,
              id: `veh-${i + 2}`,
              plateNumber: `51A-100${i + 2}`,
            })),
          ]),
        },
        driver: {
          findMany: jest.fn().mockResolvedValue([
            driver,
            ...Array.from({ length: 16 }, (_, i) => ({ ...driver, id: `drv-${i + 2}` })),
          ]),
        },
      };
      sizing.mockReturnValueOnce({ estimatedOrderCount: 1, orderIds: [order.id] });
      axiosPost.mockResolvedValueOnce({ data: firstOnly });
      await new TripsService(largeFleetPrisma as never, mapbox as never, {} as never, {} as never)
        .executeAutomaticOptimization(user, { idempotencyKey: 'rolling-large', branchId, rollingDispatch: true });
      expect(axiosPost.mock.calls.at(-1)?.[1]).toMatchObject({
        stop_mode: 'CONVERGENCE',
        convergence_patience_seconds: 80,
      });

      const customPatienceSettings = {
        resolveEffectiveSettings: jest.fn().mockResolvedValue({
          policyVersion: 'company:v20',
          stacking: { enabled: true, ownerMode: 'ANY_CUSTOMER', maxTiers: 10, liftClearanceMm: 50, maxTopLoadPercent: 30 },
          optimization: {
            stopMode: 'CONVERGENCE',
            earlyStopPatience: 3,
            convergencePatienceSeconds: 55,
            defaultSearchBudgetSeconds: 0,
            maxTimeSeconds: 3600,
            hybridSeedCount: 3,
            planningMode: 'ECONOMY',
            dispatchPreparationMinutes: 20,
          },
          costPenalty: {
            fuelPricePerLiter: 23_500,
            monthlyWorkingMinutes: 10_560,
            workStartTime: '06:00',
            workEndTime: '22:00',
            deliveryGraceDays: 3,
            lateDeliveryPenaltyValue: 200_000,
          },
        }),
      };
      sizing.mockReturnValueOnce({ estimatedOrderCount: 1, orderIds: [order.id] });
      axiosPost.mockResolvedValueOnce({ data: firstOnly });
      await new TripsService(rollingPrisma as never, mapbox as never, {} as never, {} as never, customPatienceSettings as never)
        .executeAutomaticOptimization(user, { idempotencyKey: 'rolling-custom', branchId, rollingDispatch: true });
      expect(axiosPost.mock.calls.at(-1)?.[1]).toMatchObject({
        stop_mode: 'CONVERGENCE',
        convergence_patience_seconds: 55,
      });
    } finally {
      sizing.mockRestore();
      prisma.order.findMany.mockResolvedValue([order, assigned]);
    }
    axiosPost.mockResolvedValueOnce({ data: {
      job_id: combined.job_id, solver_run_count: 1, fully_served_candidate_count: 1,
      candidates: [{ rank: 1, search_strategy: 'Hybrid ALNS', is_best_found: true,
        solver_objective: 260_000, result: combined }],
    } });
    const replanService = new TripsService(replanPrisma as never, mapbox as never, {} as never, {} as never);
    const replan = await replanService.executeAutomaticOptimization(user, {
      branchId, idempotencyKey: 'replan', reoptimizeRemaining: true,
    });
    expect(replan.best.proposal.replacementTrips).toEqual([{ id: 'old-trip', version: 2 }]);
    expect(replan.best.proposal.result.remaining_replan).toEqual({
      replacedTripCount: 1, replannedOrderCount: 1, newOrderCount: 1, previousDistanceKm: 10,
    });
    expect(axiosPost.mock.calls.at(-1)?.[1]).toMatchObject({
      orders: expect.arrayContaining([expect.objectContaining({
        id: otherOrder.id, items: [expect.objectContaining({ id: 'package-2' })],
      })]),
    });

    replanPrisma.trip.findMany.mockResolvedValueOnce([oldTrip]).mockResolvedValueOnce([]);
    const rollingReplan = structuredClone(rollingCandidate);
    rollingReplan.candidates = rollingReplan.candidates.slice(0, 1);
    rollingReplan.candidates[0].result.unassigned_orders = [deferred];
    axiosPost.mockResolvedValueOnce({ data: rollingReplan });
    const replannedBatch = await replanService.executeAutomaticOptimization(user, {
      ...dto, reoptimizeRemaining: true,
    });
    expect(axiosPost.mock.calls.at(-1)?.[1]).toMatchObject({ rolling_required_order_ids: [otherOrder.id] });
    expect(replannedBatch.best.proposal.replacementTrips).toEqual([{ id: 'old-trip', version: 2 }]);
    expect(replannedBatch.best.proposal.resources.orders).toEqual([{ id: otherOrder.id, version: 1 }]);
    expect(replannedBatch.best.proposal.result.rolling_dispatch?.deferredOrders).toEqual([deferred]);

    replanPrisma.trip.findMany.mockResolvedValueOnce([oldTrip]).mockResolvedValueOnce([]);
    const omitted = structuredClone(rollingCandidate);
    omitted.candidates = [{ ...omitted.candidates[1], rank: 1, is_best_found: true }];
    axiosPost.mockResolvedValueOnce({ data: omitted });
    await expect(replanService.executeAutomaticOptimization(user, {
      ...dto, reoptimizeRemaining: true,
    })).rejects.toThrow(/chưa bố trí đủ đơn/);

    replanPrisma.trip.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    prisma.order.findMany.mockResolvedValue([order]);
    axiosPost.mockResolvedValueOnce({ data: {
      job_id: single.job_id, solver_run_count: 1, fully_served_candidate_count: 1,
      candidates: [{ rank: 1, search_strategy: 'Hybrid ALNS', is_best_found: true,
        solver_objective: 260_000, result: single }],
    } });
    const regular = await replanService.executeAutomaticOptimization(user, {
      ...dto, reoptimizeRemaining: true,
    });
    expect(regular.best.proposal).not.toHaveProperty('replacementTrips');
    expect(axiosPost.mock.calls.at(-1)?.[1]).not.toHaveProperty('rolling_required_order_ids');

    prisma.order.findMany.mockResolvedValue([order, assigned]);
    replanPrisma.trip.findMany.mockResolvedValueOnce([{
      ...oldTrip, plannedStartTime: new Date('2026-10-13T03:00:00Z'),
    }]).mockResolvedValueOnce([]);
    axiosPost.mockResolvedValueOnce({ data: {
      job_id: single.job_id, solver_run_count: 1, fully_served_candidate_count: 1,
      candidates: [{ rank: 1, search_strategy: 'Hybrid ALNS', is_best_found: true,
        solver_objective: 260_000, result: single }],
    } });
    const outsideShift = await replanService.executeAutomaticOptimization(user, {
      ...dto, reoptimizeRemaining: true,
    });
    expect(outsideShift.best.proposal).not.toHaveProperty('replacementTrips');
    expect(axiosPost.mock.calls.at(-1)?.[1]).toMatchObject({ orders: [expect.objectContaining({ id: order.id })] });
  });

  it('reserves dispatchPreparationMinutes and solver overhead for CURRENT_TIME and records earliestDepartureAt', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-21T02:00:00.000Z')); // 09:00 UTC+7
    try {
      const branch = {
        id: branchId,
        active: true,
        timezone: 'Asia/Ho_Chi_Minh',
        workStartTime: '08:00',
        workEndTime: '17:00',
        fuelPricePerLiter: 25_000,
        monthlyWorkingMinutes: 10_560,
        cargoHoldingCostVndPerTonHour: 0,
        deliveryGraceDays: 0,
        lateDeliveryPenaltyMode: 'NONE',
        lateDeliveryPenaltyValue: 0,
      };
      const depot = {
        id: 'depot-1',
        code: 'DEPOT-1',
        name: 'Kho',
        type: LocationType.CENTRAL_WAREHOUSE,
        managingBranchId: branchId,
        latitude: 10.75,
        longitude: 106.67,
        active: true,
      };
      const vehicle = {
        id: 'vehicle-1',
        plateNumber: '51A-00001',
        model: 'Truck',
        homeBranchId: branchId,
        homeDepotLocationId: depot.id,
        homeDepotLocation: depot,
        homeBranch: branch,
        updatedAt: now,
        lastLocationAt: null,
        vehicleTypeRecord: {
          name: 'Xe tải',
          lengthCm: 600,
          widthCm: 240,
          heightCm: 240,
          payloadCapacityKg: 5_000,
          fuelConsumptionLitersPer100Km: 12,
          loadFuelSurchargePercentAtFullPayload: 0,
          fixedOperatingCostPerTrip: 100_000,
          updatedAt: now,
        },
      };
      const driver = {
        id: 'driver-1',
        fullName: 'Tài xế',
        licenseClass: 'C',
        fixedSalaryMonthly: 10_000_000,
        tripBasePay: 100_000,
        perKmPay: 2_000,
        updatedAt: now,
      };
      const order = {
        id: 'order-1',
        orderNumber: 'ORD-1',
        orderType: 'B2B_TRANSPORT',
        status: OrderStatus.CONFIRMED,
        packageDataStatus: 'COMPLETE',
        orderedAt: new Date('2026-11-21T01:00:00.000Z'),
        totalAmount: 1_000_000,
        version: 1,
        stops: [
          {
            id: 'pickup-1',
            type: StopType.PICKUP,
            sequence: 1,
            address: 'Kho',
            latitude: 10.75,
            longitude: 106.67,
            windowBasis: 'SERVICE_START',
            windowStart: null,
            windowEnd: null,
            serviceDurationMinutes: 15,
          },
          {
            id: 'delivery-1',
            type: StopType.DELIVERY,
            sequence: 2,
            address: 'Khách',
            latitude: 10.8,
            longitude: 106.7,
            windowBasis: 'SERVICE_START',
            windowStart: null,
            windowEnd: null,
            serviceDurationMinutes: 15,
          },
        ],
        items: [
          {
            id: 'item-1',
            orderId: 'order-1',
            description: 'Hàng',
            quantity: 1,
            packages: [
              {
                id: 'pkg-1',
                orderItemId: 'item-1',
                status: PackageStatus.READY,
                lengthMm: 1_000,
                widthMm: 800,
                heightMm: 800,
                weightG: 100_000n,
              },
            ],
          },
        ],
      };
      const prisma = {
        resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
        branch: { findFirst: jest.fn().mockResolvedValue(branch) },
        vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
        driver: { findMany: jest.fn().mockResolvedValue([driver]) },
        order: { findMany: jest.fn().mockResolvedValue([order]) },
        optimizationJob: { update: jest.fn().mockResolvedValue({}) },
      };
      const mapbox = {
        getRoadMatrix: jest.fn().mockResolvedValue({
          distancesMeters: [
            [0, 1_000, 2_000],
            [1_000, 0, 1_000],
            [2_000, 1_000, 0],
          ],
          durationsSeconds: [
            [0, 60, 120],
            [60, 0, 60],
            [120, 60, 0],
          ],
        }),
      };
      const mockSettings = {
        resolveEffectiveSettings: jest.fn().mockResolvedValue({
          policyVersion: 'company:v1',
          stacking: {
            enabled: true,
            ownerMode: 'ANY_CUSTOMER',
            maxTiers: 3,
            liftClearanceMm: 50,
            maxTopLoadPercent: 30,
          },
          optimization: {
            defaultSearchBudgetSeconds: 60,
            maxTimeSeconds: 240,
            hybridSeedCount: 0,
            dispatchPreparationMinutes: 20,
          },
          costPenalty: {
            fuelPricePerLiter: 23_500,
            monthlyWorkingMinutes: 10_560,
            workStartTime: '08:00',
            workEndTime: '17:00',
            deliveryGraceDays: 2,
            lateDeliveryPenaltyValue: 0,
          },
        }),
      };
      const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
      axiosPost.mockRejectedValueOnce(new Error('stop after snapshot update'));
      const service = new TripsService(
        prisma as never,
        mapbox as never,
        {} as never,
        {} as never,
        mockSettings as never,
      );

      await expect(
        service.executeAutomaticOptimization(
          user,
          {
            idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
            branchId,
            scheduleMode: 'CURRENT_TIME' as never,
            searchBudgetSeconds: 60,
          },
          'job-prep-1',
        ),
      ).rejects.toThrow('stop after snapshot update');

      // 09:00 + 20m prep + 60s budget + 60s overhead = 09:22:00 UTC+7 = 02:22:00Z
      expect(prisma.optimizationJob.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'job-prep-1' },
          data: expect.objectContaining({
            requestSnapshot: expect.objectContaining({
              scheduleMode: 'CURRENT_TIME',
              earliestDepartureAt: '2026-11-21T02:22:00.000Z',
            }),
          }),
        }),
      );
      const payload = axiosPost.mock.calls[0][1] as { vehicles: Array<{ available_start_sec: number }> };
      expect(payload.vehicles[0].available_start_sec).toBe(9 * 3600 + 22 * 60);

      prisma.optimizationJob.update.mockClear();
      axiosPost.mockClear();
      axiosPost.mockRejectedValueOnce(new Error('stop after snapshot update'));
      await expect(
        service.executeAutomaticOptimization(
          user,
          {
            idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
            branchId,
            scheduleMode: 'NEXT_DAY' as never,
            customStartTime: '2026-12-05T03:30:00.000Z', // 05/12/2026 10:30 UTC+7
            searchBudgetSeconds: 60,
          },
          'job-future-1',
        ),
      ).rejects.toThrow('stop after snapshot update');

      expect(prisma.optimizationJob.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'job-future-1' },
          data: expect.objectContaining({
            requestSnapshot: expect.objectContaining({
              planningEpochIso: '2026-12-04T17:00:00.000Z',
              scheduleMode: 'NEXT_DAY',
              earliestDepartureAt: '2026-12-05T03:30:00.000Z',
            }),
          }),
        }),
      );
      const futurePayload = axiosPost.mock.calls[0][1] as { vehicles: Array<{ available_start_sec: number }> };
      expect(futurePayload.vehicles[0].available_start_sec).toBe(10 * 3600 + 30 * 60);
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives 200+ order company batches at least 55% of maxTimeSeconds on Attempt 1 when maxTimeSeconds >= 180', async () => {
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 3,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-200',
      code: 'DEPOT-200',
      name: 'Kho 200',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const vehicle = {
      id: 'veh-200',
      plateNumber: '51A-20000',
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    };
    const driver = {
      id: 'drv-200',
      homeBranchId: branchId,
      fullName: 'Tài xế 200',
      licenseClass: 'C',
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const orders = Array.from({ length: 210 }, (_, idx) => ({
      id: `order-200-${idx}`,
      orderNumber: `ORD-200-${idx}`,
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: now,
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: `p-200-${idx}`,
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
        {
          id: `d-200-${idx}`,
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: `item-200-${idx}`,
          orderId: `order-200-${idx}`,
          description: 'Hàng',
          quantity: 1,
          packages: [
            {
              id: `pkg-200-${idx}`,
              orderItemId: `item-200-${idx}`,
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    }));
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      driverAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      branch: { findFirst: jest.fn().mockResolvedValue(branch), findMany: jest.fn().mockResolvedValue([branch]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([driver]) },
      order: { findMany: jest.fn().mockResolvedValue(orders) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn(async (coords: [number, number][]) => ({
        distancesMeters: coords.map((_, i) => coords.map((_, j) => Math.abs(i - j) * 1_000)),
        durationsSeconds: coords.map((_, i) => coords.map((_, j) => Math.abs(i - j) * 60)),
      })),
    };
    const mockSettings = {
      resolveEffectiveSettings: jest.fn().mockResolvedValue({
        policyVersion: 'company:v9',
        stacking: {
          enabled: true,
          ownerMode: 'ANY_CUSTOMER',
          maxTiers: 10,
          liftClearanceMm: 50,
          maxTopLoadPercent: 30,
        },
        optimization: {
          stopMode: 'FIXED_CEILING',
          defaultSearchBudgetSeconds: 30,
          maxTimeSeconds: 240,
          hybridSeedCount: 0,
          dispatchPreparationMinutes: 20,
        },
        costPenalty: {
          fuelPricePerLiter: 23_500,
          monthlyWorkingMinutes: 10_560,
          workStartTime: '08:00',
          workEndTime: '17:00',
          deliveryGraceDays: 3,
          lateDeliveryPenaltyValue: 0,
        },
      }),
    };
    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    axiosPost.mockRejectedValueOnce(new Error('stop after payload check'));
    const service = new TripsService(
      prisma as never,
      mapbox as never,
      {} as never,
      {} as never,
      mockSettings as never,
    );

    await expect(
      service.executeAutomaticOptimization(
        {
          ...user,
          grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }],
        },
        {
          idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          companyWide: true,
        },
      ),
    ).rejects.toThrow('stop after payload check');

    expect(axiosPost.mock.calls[0][1]).toMatchObject({
      max_time_seconds: 240,
    });
    expect((axiosPost.mock.calls[0][1] as { search_time_seconds?: number }).search_time_seconds).toBeUndefined();

    axiosPost.mockRejectedValueOnce(new Error('stop after explicit floor check'));
    await expect(
      service.executeAutomaticOptimization(
        {
          ...user,
          grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan'] }],
        },
        {
          idempotencyKey: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          companyWide: true,
          searchBudgetSeconds: 30,
        },
      ),
    ).rejects.toThrow('stop after explicit floor check');

    expect(axiosPost.mock.calls[1][1]).toMatchObject({
      max_time_seconds: 240,
      search_time_seconds: 132,
    });
  });

  it('omits search_time_seconds in Auto mode (defaultSearchBudgetSeconds=0) so Optimizer scales dynamically for both small and large batches', async () => {
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 3,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-auto',
      code: 'DEPOT-AUTO',
      name: 'Kho Auto',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const vehicle = {
      id: 'veh-auto',
      plateNumber: '51A-00000',
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    };
    const driver = {
      id: 'drv-auto',
      homeBranchId: branchId,
      fullName: 'Tài xế Auto',
      licenseClass: 'C',
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const order = {
      id: 'order-auto-1',
      orderNumber: 'ORD-AUTO-1',
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: now,
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: 'p-auto-1',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
        {
          id: 'd-auto-1',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: 'item-auto-1',
          orderId: 'order-auto-1',
          description: 'Hàng',
          quantity: 1,
          packages: [
            {
              id: 'pkg-auto-1',
              orderItemId: 'item-auto-1',
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    };
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      driverAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      branch: { findFirst: jest.fn().mockResolvedValue(branch), findMany: jest.fn().mockResolvedValue([branch]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([driver]) },
      order: { findMany: jest.fn().mockResolvedValue([order]) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn(async (coords: [number, number][]) => ({
        distancesMeters: coords.map((_, i) => coords.map((_, j) => Math.abs(i - j) * 1_000)),
        durationsSeconds: coords.map((_, i) => coords.map((_, j) => Math.abs(i - j) * 60)),
      })),
    };
    const mockSettings = {
      resolveEffectiveSettings: jest.fn().mockResolvedValue({
        policyVersion: 'company:v10',
        stacking: {
          enabled: true,
          ownerMode: 'ANY_CUSTOMER',
          maxTiers: 3,
          liftClearanceMm: 50,
          maxTopLoadPercent: 30,
        },
        optimization: {
          stopMode: 'FIXED_CEILING',
          defaultSearchBudgetSeconds: 0,
          maxTimeSeconds: 240,
          hybridSeedCount: 0,
          dispatchPreparationMinutes: 20,
        },
        costPenalty: {
          fuelPricePerLiter: 23_500,
          monthlyWorkingMinutes: 10_560,
          workStartTime: '08:00',
          workEndTime: '17:00',
          deliveryGraceDays: 3,
          lateDeliveryPenaltyValue: 0,
        },
      }),
    };
    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    axiosPost.mockRejectedValueOnce(new Error('stop after auto payload check'));
    const service = new TripsService(
      prisma as never,
      mapbox as never,
      {} as never,
      {} as never,
      mockSettings as never,
    );

    await expect(
      service.executeAutomaticOptimization(user, {
        idempotencyKey: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        branchId,
      }),
    ).rejects.toThrow('stop after auto payload check');

    const sent = axiosPost.mock.calls[0][1] as Record<string, unknown>;
    expect(sent.max_time_seconds).toBe(240);
    expect(sent.search_time_seconds).toBeUndefined();
  });

  it('distinguishes day-only vs overnight drivers and supports evening departure for overnight crew', async () => {
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 3,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-ov',
      code: 'DEPOT-OV',
      name: 'Kho Hà Nội',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 21.03,
      longitude: 105.85,
      active: true,
    };
    const vehicle = {
      id: 'veh-ov',
      plateNumber: '29H-88888',
      model: 'Truck 8T',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải 8 tấn',
        lengthCm: 700,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 8_000,
        fuelConsumptionLitersPer100Km: 18,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 200_000,
        updatedAt: now,
      },
    };
    const dayDriver = {
      id: 'drv-day',
      fullName: 'Tài xế trong ngày',
      licenseClass: 'C',
      allowsOvernight: false,
      fixedSalaryMonthly: 12_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const nightDriver = {
      id: 'drv-night',
      fullName: 'Tài xế qua đêm',
      licenseClass: 'C',
      allowsOvernight: true,
      fixedSalaryMonthly: 18_000_000,
      tripBasePay: 300_000,
      perKmPay: 3_000,
      updatedAt: now,
    };
    const order = {
      id: 'order-ov',
      orderNumber: 'ORD-OV-1',
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: new Date('2026-11-29T00:00:00.000Z'),
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: 'p-ov',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Hà Nội',
          latitude: 21.03,
          longitude: 105.85,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
        {
          id: 'd-ov',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Đà Nẵng',
          latitude: 16.05,
          longitude: 108.2,
          windowBasis: 'SERVICE_START',
          windowStart: null,
          windowEnd: null,
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: 'item-ov',
          orderId: 'order-ov',
          description: 'Hàng liên tỉnh',
          quantity: 1,
          packages: [
            {
              id: 'pkg-ov',
              orderItemId: 'item-ov',
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 500_000n,
            },
          ],
        },
      ],
    };
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      driverAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      branch: { findFirst: jest.fn().mockResolvedValue(branch), findMany: jest.fn().mockResolvedValue([branch]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([dayDriver, nightDriver]) },
      order: { findMany: jest.fn().mockResolvedValue([order]) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn(async (coords: [number, number][]) => ({
        distancesMeters: coords.map((_, i) => coords.map((_, j) => Math.abs(i - j) * 400_000)),
        durationsSeconds: coords.map((_, i) => coords.map((_, j) => Math.abs(i - j) * 20_000)),
      })),
    };
    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    axiosPost.mockRejectedValueOnce(new Error('stop after overnight check'));
    const service = new TripsService(prisma as never, mapbox as never, {} as never, {} as never);

    // Pick explicit evening start 29/11/2026 21:30 UTC+7 (= 14:30Z)
    jest.useFakeTimers().setSystemTime(new Date('2026-11-29T13:00:00.000Z'));
    try {
      await expect(
        service.executeAutomaticOptimization(user, {
          idempotencyKey: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          branchId,
          scheduleMode: 'CURRENT_TIME' as never,
          customStartTime: '2026-11-29T14:30:00.000Z',
          searchBudgetSeconds: 30,
        }),
      ).rejects.toThrow('stop after overnight check');
    } finally {
      jest.useRealTimers();
    }

    const sent = axiosPost.mock.calls[0][1] as {
      vehicles: Array<{ service_day_index: number; available_start_sec: number; available_end_sec: number }>;
      drivers: Array<{ source_driver_id: string; service_day_index: number; allows_overnight: boolean; available_end_sec: number }>;
    };
    // Day 0 starts at 21:30 tonight: dayDriver (ends 17:00) is excluded from Day 0 night slot,
    // while nightDriver gets Day 0 multi-day horizon and Day 1 includes both driver types.
    const day0Drivers = sent.drivers.filter(d => d.service_day_index === 0);
    expect(day0Drivers.map(d => d.source_driver_id)).toEqual(['drv-night']);
    expect(day0Drivers[0].allows_overnight).toBe(true);
    expect(day0Drivers[0].available_end_sec).toBe((6 * 24 + 17) * 3600);

    const day1DayDriver = sent.drivers.find(d => d.service_day_index === 1 && d.source_driver_id === 'drv-day')!;
    const day1NightDriver = sent.drivers.find(d => d.service_day_index === 1 && d.source_driver_id === 'drv-night')!;
    expect(day1DayDriver.allows_overnight).toBe(false);
    expect(day1DayDriver.available_end_sec).toBe((24 + 17) * 3600);
    expect(day1NightDriver.available_end_sec).toBe((6 * 24 + 17) * 3600);

    const day0Veh = sent.vehicles.find(v => v.service_day_index === 0)!;
    expect(day0Veh.available_start_sec).toBe(21 * 3600 + 30 * 60);
    expect(day0Veh.available_end_sec).toBe((6 * 24 + 17) * 3600);
  });

  it('supports 3600s default safety limit, CONVERGENCE mode by default, and fast <=7s budget for <=8 moderate-item orders', () => {
    const {
      MAX_SEARCH_BUDGET_SECONDS,
      resolveAutomaticOptimizationBudget,
    } = require('../../src/trips/optimization-budget') as typeof import('../../src/trips/optimization-budget');
    const { COMPANY_SETTING_DEFAULTS } = require('../../src/settings/settings.types') as typeof import('../../src/settings/settings.types');

    expect(COMPANY_SETTING_DEFAULTS.optimization.stopMode).toBe('CONVERGENCE');
    expect(COMPANY_SETTING_DEFAULTS.optimization.earlyStopPatience).toBe(3);
    expect(COMPANY_SETTING_DEFAULTS.optimization.maxTimeSeconds).toBe(3600);
    expect(MAX_SEARCH_BUDGET_SECONDS).toBe(3600);

    const small = resolveAutomaticOptimizationBudget({
      orderCount: 5,
      itemCount: 12,
      physicalVehicleCount: 3,
      virtualVehicleCount: 9,
      maxTimeSeconds: 600,
      requestedSearchBudgetSeconds: 0,
    });
    expect(small.adaptiveBudgetSeconds).toBeGreaterThanOrEqual(4);
    expect(small.adaptiveBudgetSeconds).toBeLessThanOrEqual(7);
    expect(small.searchTimeSeconds).toBeUndefined();

    const large = resolveAutomaticOptimizationBudget({
      orderCount: 267,
      itemCount: 1993,
      physicalVehicleCount: 48,
      virtualVehicleCount: 336,
      maxTimeSeconds: 3600,
      requestedSearchBudgetSeconds: 0,
    });
    expect(large.adaptiveBudgetSeconds).toBe(866);
    expect(large.canRetryOnRemainingBudget).toBe(true);
  });

  function createAsyncFleetPollTestHarness(stopRequestedValues: boolean[] = [false]) {
    const branch = {
      id: branchId,
      active: true,
      timezone: 'Asia/Ho_Chi_Minh',
      workStartTime: '08:00',
      workEndTime: '17:00',
      fuelPricePerLiter: 25_000,
      monthlyWorkingMinutes: 10_560,
      cargoHoldingCostVndPerTonHour: 0,
      deliveryGraceDays: 0,
      lateDeliveryPenaltyMode: 'NONE',
      lateDeliveryPenaltyValue: 0,
    };
    const depot = {
      id: 'depot-async',
      code: 'DEPOT-ASYNC',
      name: 'Kho async',
      type: LocationType.CENTRAL_WAREHOUSE,
      managingBranchId: branchId,
      latitude: 10.75,
      longitude: 106.67,
      active: true,
    };
    const vehicle = {
      id: 'vehicle-1',
      plateNumber: '51A-00001',
      model: 'Truck',
      homeBranchId: branchId,
      homeDepotLocationId: depot.id,
      homeDepotLocation: depot,
      homeBranch: branch,
      updatedAt: now,
      lastLocationAt: null,
      vehicleTypeRecord: {
        name: 'Xe tải',
        lengthCm: 600,
        widthCm: 240,
        heightCm: 240,
        payloadCapacityKg: 5_000,
        fuelConsumptionLitersPer100Km: 12,
        loadFuelSurchargePercentAtFullPayload: 0,
        fixedOperatingCostPerTrip: 100_000,
        updatedAt: now,
      },
    };
    const driver = {
      id: 'driver-1',
      homeBranchId: branchId,
      fullName: 'Tài xế',
      licenseClass: 'C',
      allowsOvernight: false,
      fixedSalaryMonthly: 10_000_000,
      tripBasePay: 100_000,
      perKmPay: 2_000,
      updatedAt: now,
    };
    const order = {
      id: 'order-1',
      orderNumber: 'ORD-1',
      orderType: 'B2B_TRANSPORT',
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: now,
      totalAmount: 1_000_000,
      version: 1,
      stops: [
        {
          id: 'pickup-1',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho',
          latitude: 10.75,
          longitude: 106.67,
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-11T01:00:00.000Z'),
          windowEnd: new Date('2026-10-11T03:00:00.000Z'),
          serviceDurationMinutes: 15,
        },
        {
          id: 'delivery-1',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách hàng',
          latitude: 10.8,
          longitude: 106.7,
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-11T02:00:00.000Z'),
          windowEnd: new Date('2026-10-11T06:00:00.000Z'),
          serviceDurationMinutes: 15,
        },
      ],
      items: [
        {
          id: 'item-1',
          orderId: 'order-1',
          description: 'Hàng async',
          quantity: 1,
          packages: [
            {
              id: 'package-1',
              orderItemId: 'item-1',
              status: PackageStatus.READY,
              lengthMm: 1_000,
              widthMm: 800,
              heightMm: 800,
              weightG: 100_000n,
            },
          ],
        },
      ],
    };
    const prisma = {
      resourceReservation: { findMany: jest.fn().mockResolvedValue([]) },
      driverAssignment: { findMany: jest.fn().mockResolvedValue([]) },
      tollCorridor: { findMany: jest.fn().mockResolvedValue([]) },
      branch: { findFirst: jest.fn().mockResolvedValue(branch), findMany: jest.fn().mockResolvedValue([branch]) },
      vehicle: { findMany: jest.fn().mockResolvedValue([vehicle]) },
      driver: { findMany: jest.fn().mockResolvedValue([driver]) },
      order: { findMany: jest.fn().mockResolvedValue([order]) },
      optimizationJob: { update: jest.fn().mockResolvedValue({}) },
    };
    const mapbox = {
      getRoadMatrix: jest.fn().mockResolvedValue({
        distancesMeters: [
          [0, 1_000, 2_000],
          [1_000, 0, 1_000],
          [2_000, 1_000, 0],
        ],
        durationsSeconds: [
          [0, 60, 120],
          [60, 0, 60],
          [120, 60, 0],
        ],
      }),
      getRoute: jest.fn().mockResolvedValue({
        distanceKm: 2,
        durationMinutes: 5,
        geometry: {
          type: 'LineString',
          coordinates: [
            [106.67, 10.75],
            [106.7, 10.8],
            [106.67, 10.75],
          ],
          waypoint_indices: [0, 1, 2],
        },
        waypoints: [],
      }),
    };
    const mockSettings = {
      resolveEffectiveSettings: jest.fn().mockResolvedValue({
        policyVersion: 'company:v11',
        stacking: {
          enabled: true,
          ownerMode: 'ANY_CUSTOMER',
          maxTiers: 3,
          liftClearanceMm: 50,
          maxTopLoadPercent: 30,
        },
        optimization: {
          stopMode: 'CONVERGENCE',
          earlyStopPatience: 3,
          defaultSearchBudgetSeconds: 0,
          maxTimeSeconds: 3600,
          hybridSeedCount: 0,
          dispatchPreparationMinutes: 20,
          planningMode: 'ECONOMY',
        },
        costPenalty: {
          fuelPricePerLiter: 23_500,
          monthlyWorkingMinutes: 10_560,
          workStartTime: '08:00',
          workEndTime: '17:00',
          deliveryGraceDays: 3,
          lateDeliveryPenaltyValue: 0,
        },
      }),
    };
    const isStopRequested = jest.fn().mockReturnValue(stopRequestedValues[stopRequestedValues.length - 1] ?? false);
    for (const val of stopRequestedValues) {
      isStopRequested.mockReturnValueOnce(val);
    }
    const jobControl = {
      getSignal: jest.fn().mockReturnValue(undefined),
      isStopRequested,
      notifyPythonStop: jest.fn().mockResolvedValue(undefined),
      notifyPythonCancel: jest.fn().mockResolvedValue(undefined),
    };
    const reportProgress = jest.fn().mockResolvedValue(undefined);
    const routeResult = {
      package_contract_version: '1',
      job_id: 'fleet-job-1',
      status: 'SUCCESS',
      routes: [
        {
          route_id: 'vehicle-1::day:0',
          vehicle_id: 'vehicle-1',
          service_day_index: 0,
          start_time_sec: 0,
          end_time_sec: 300,
          plate_number: '51A-00001',
          vehicle_length_cm: 600,
          vehicle_width_cm: 240,
          driver_id: 'driver-1',
          driver_name: 'Tài xế',
          total_distance_km: 2,
          total_duration_minutes: 5,
          stops: [
            {
              sequence: 1,
              location_id: 'pickup-1',
              location_name: 'Kho',
              stop_type: 'PICKUP',
              order_id: 'order-1',
              allocation_id: 'order-1',
              order_stop_id: 'pickup-1',
              latitude: 10.75,
              longitude: 106.67,
              arrival_time_sec: 60,
              departure_time_sec: 120,
              items_loaded: ['package-1'],
              items_unloaded: [],
              current_weight_kg: 100,
            },
            {
              sequence: 2,
              location_id: 'delivery-1',
              location_name: 'Khách hàng',
              stop_type: 'DELIVERY',
              order_id: 'order-1',
              allocation_id: 'order-1',
              order_stop_id: 'delivery-1',
              latitude: 10.8,
              longitude: 106.7,
              arrival_time_sec: 180,
              departure_time_sec: 240,
              items_loaded: [],
              items_unloaded: ['package-1'],
              current_weight_kg: 0,
            },
          ],
          spatial_validation: { is_valid: true, max_weight_kg: 100, max_area_cm2: 8_000, step_states: [] },
          cost: {
            base_fuel_cost_vnd: 6_000,
            load_fuel_surcharge_vnd: 0,
            fuel_cost_vnd: 6_000,
            cargo_holding_cost_vnd: 0,
            late_delivery_penalty_vnd: 0,
            cargo_distance_ton_km: 0.2,
            cargo_time_ton_hours: 0.01,
            vehicle_fixed_cost_vnd: 100_000,
            driver_fixed_salary_allocation_vnd: 50_000,
            driver_trip_pay_vnd: 104_000,
            total_cost_vnd: 260_000,
          },
        },
      ],
      unassigned_orders: [],
      total_distance_km: 2,
      total_duration_minutes: 5,
      total_cost_vnd: 260_000,
      diagnostics: ['ok'],
    };

    const axiosPost = axios.post as jest.MockedFunction<typeof axios.post>;
    const axiosGet = axios.get as jest.MockedFunction<typeof axios.get>;
    axiosPost.mockReset();
    axiosGet.mockReset();

    const service = new TripsService(
      prisma as never,
      mapbox as never,
      {} as never,
      {} as never,
      mockSettings as never,
      jobControl as never,
    );

    return {
      service,
      axiosPost,
      axiosGet,
      jobControl,
      reportProgress,
      routeResult,
    };
  }

  it('polls async fleet job progress and forwards user stopRequested to Python optimizer', async () => {
    const {
      service,
      axiosPost,
      axiosGet,
      jobControl,
      reportProgress,
      routeResult,
    } = createAsyncFleetPollTestHarness([false, false, true]);

    axiosPost.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'RUNNING' } });
    axiosGet
      .mockResolvedValueOnce({
        data: {
          id: 'fleet-job-1',
          status: 'RUNNING',
          progress: {
            phase: 'CONVERGENCE_CYCLE',
            cycle: 2,
            min_cycles: 2,
            stagnant_cycles: 1,
            patience: 3,
            restart_count: 0,
            max_restarts: 1,
            best_score: 260_000,
            best_operating_cost_vnd: 260_000,
            initial_operating_cost_vnd: 312_000,
            best_cost_with_lateness: {
              total_vnd: 300_000, late_penalty_vnd: 40_000, operational_late_penalty_vnd: 40_000,
            },
            lowest_operating_cost_vnd: 250_000,
            served_count: 1,
            candidate_count: 1,
            has_verified_solution: true,
            score_history: [],
          },
        },
      })
      .mockResolvedValueOnce({
        data: {
          id: 'fleet-job-1',
          status: 'SUCCEEDED',
          progress: {
            phase: 'COMPLETED',
            cycle: 2,
            min_cycles: 2,
            stagnant_cycles: 1,
            patience: 3,
            restart_count: 0,
            max_restarts: 1,
            best_score: 260_000,
            best_operating_cost_vnd: 260_000,
            served_count: 1,
            candidate_count: 1,
            has_verified_solution: true,
            stop_reason: 'USER_STOP',
            score_history: [],
          },
          result: {
            job_id: 'fleet-job-1',
            solver_run_count: 1,
            fully_served_candidate_count: 1,
            stop_mode: 'CONVERGENCE',
            stop_reason: 'USER_STOP',
            candidates: [
              {
                rank: 1,
                search_strategy: 'Hybrid ALNS (seed 0)',
                solver_objective: 260_000,
                is_best_found: true,
                result: routeResult,
              },
            ],
          },
        },
      });

    const outcome = await service.executeAutomaticOptimization(
      user,
      { idempotencyKey: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', branchId },
      'job-async-1',
      reportProgress,
    );

    expect(axiosPost).toHaveBeenCalledWith(
      expect.stringContaining('/optimize-fleet/jobs?max_candidates=1'),
      expect.objectContaining({
        stop_mode: 'CONVERGENCE',
        convergence_patience: 3,
        safety_limit_seconds: 3600,
      }),
      expect.any(Object),
    );
    expect(jobControl.notifyPythonStop).toHaveBeenCalledWith('fleet-job-1');
    expect(reportProgress).toHaveBeenCalledWith(
      expect.objectContaining({
        stage: 'SEARCHING_SOLUTIONS',
        details: expect.objectContaining({
          hasVerifiedSolution: true,
          cycle: 2,
          patience: 3,
          bestScore: 260_000,
          bestOperatingCostVnd: 260_000,
          bestCostWithLateness: { totalVnd: 300_000, latePenaltyVnd: 40_000, operationalLatePenaltyVnd: 40_000 },
          initialOperatingCostVnd: 312_000,
          lowestOperatingCostVnd: 250_000,
        }),
      }),
    );
    expect(outcome.best.proposal.result.total_cost_vnd).toBe(260_000);
  });

  it('rejects missing unload paths from a completed job as a terminal contract violation', async () => {
    const { service, axiosPost, axiosGet, reportProgress, routeResult } = createAsyncFleetPollTestHarness();
    const route = routeResult.routes[0];
    const step = {
      step_index: 6, stop_id: 'delivery', stop_type: 'DELIVERY', action_description: 'Dỡ kiện',
      is_valid: true, placed_items: [], package_access_paths: [], unload_sequence: ['pkg-0'], unload_paths: [],
    };
    const invalid = {
      ...routeResult,
      routes: [{ ...route, spatial_validation: { ...route.spatial_validation, step_states: [step] } }],
    };
    axiosPost.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'RUNNING' } });
    axiosGet.mockResolvedValueOnce({ data: {
      id: 'fleet-job-1', status: 'SUCCEEDED',
      result: {
        job_id: 'fleet-job-1', solver_run_count: 1, fully_served_candidate_count: 1,
        candidates: [{ rank: 1, search_strategy: 'Hybrid ALNS', solver_objective: 260_000,
          is_best_found: true, result: invalid }],
      },
    } });
    const outcome = service.executeAutomaticOptimization(
      user, { idempotencyKey: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', branchId },
      'job-missing-path', reportProgress,
    );
    await expect(outcome).rejects.toBeInstanceOf(InvalidOptimizerResultException);
    await expect(outcome).rejects.toThrow('Chưa xác minh đủ đường dỡ tại bước 6');
    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(axiosGet).toHaveBeenCalledTimes(1);
  });

  it('distinguishes terminal optimizer failure from polling errors', async () => {
    const { service, axiosPost, axiosGet, reportProgress } = createAsyncFleetPollTestHarness([false]);
    axiosPost.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'RUNNING' } });
    axiosGet.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'FAILED', error: 'packing error' } });
    await expect(service.executeAutomaticOptimization(
      user, { idempotencyKey: 'ffffffff-ffff-4fff-8fff-ffffffffffff', branchId },
      'job-async-failed', reportProgress,
    )).rejects.toBeInstanceOf(OptimizerExecutionFailedException);
    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(axiosGet).toHaveBeenCalledTimes(1);
  });

  it.each([
    { failure: { code: 'ECONNREFUSED' }, reads: 9 },
    { failure: { response: { status: 404 } }, reads: 1 },
  ])('does not replay an accepted job after polling fails: $failure', async ({ failure, reads }) => {
    const { service, axiosPost, axiosGet, reportProgress } = createAsyncFleetPollTestHarness();
    axiosPost.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'RUNNING' } });
    axiosGet.mockRejectedValue(Object.assign(new Error('poll failed'), failure));
    jest.useFakeTimers();
    try {
      const check = expect(service.executeAutomaticOptimization(
        user, { idempotencyKey: 'ffffffff-ffff-4fff-8fff-ffffffffffff', branchId },
        'job-async-interrupted', reportProgress,
      )).rejects.toBeInstanceOf(OptimizerExecutionFailedException);
      await jest.advanceTimersByTimeAsync(30_000);
      await check;
      expect(axiosPost).toHaveBeenCalledTimes(1);
      expect(axiosGet).toHaveBeenCalledTimes(reads);
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries transient DNS and HTTP errors by polling the same optimizer job', async () => {
    const {
      service,
      axiosPost,
      axiosGet,
      reportProgress,
      routeResult,
    } = createAsyncFleetPollTestHarness([false]);

    axiosPost.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'RUNNING' } });
    axiosGet
      .mockRejectedValueOnce(Object.assign(new Error('getaddrinfo EAI_AGAIN'), { code: 'EAI_AGAIN' }))
      .mockRejectedValueOnce(
        Object.assign(new Error('Service Unavailable'), { response: { status: 503 } }),
      )
      .mockResolvedValueOnce({
        data: {
          id: 'fleet-job-1',
          status: 'SUCCEEDED',
          progress: {
            phase: 'COMPLETED',
            stagnant_sec: 80,
            patience_sec: 80,
            best_score: 260_000,
            best_operating_cost_vnd: 260_000,
            served_count: 1,
            candidate_count: 1,
            has_verified_solution: true,
            stop_reason: 'CONVERGENCE',
            score_history: [],
          },
          result: {
            job_id: 'fleet-job-1',
            solver_run_count: 1,
            fully_served_candidate_count: 1,
            stop_mode: 'CONVERGENCE',
            stop_reason: 'CONVERGENCE',
            candidates: [
              {
                rank: 1,
                search_strategy: 'Hybrid ALNS (seed 0)',
                solver_objective: 260_000,
                is_best_found: true,
                result: routeResult,
              },
            ],
          },
        },
      });

    const outcome = await service.executeAutomaticOptimization(
      user,
      { idempotencyKey: 'ffffffff-ffff-4fff-8fff-ffffffffffff', branchId },
      'job-async-retry-1',
      reportProgress,
    );

    expect(axiosPost).toHaveBeenCalledTimes(1);
    expect(axiosGet).toHaveBeenCalledTimes(3);
    for (const call of axiosGet.mock.calls) {
      expect(call[0]).toContain('/optimize-fleet/jobs/fleet-job-1');
      expect(call[1]).toEqual(
        expect.objectContaining({
          headers: { Connection: 'close' },
        }),
      );
      expect(call[1]?.timeout).toBeLessThan(10_000);
    }
    expect(axiosGet.mock.calls[0]?.[1]?.timeout).toBe(4_500);
    expect(axiosGet.mock.calls[1]?.[1]?.timeout).toBe(6_000);
    expect(axiosGet.mock.calls[2]?.[1]?.timeout).toBe(7_500);
    expect(outcome.best.proposal.result.total_cost_vnd).toBe(260_000);
  });

  it('recovers from ECONNABORTED poll timeout using sub-10s timeout so progress does not go stale', async () => {
    const {
      service,
      axiosPost,
      axiosGet,
      reportProgress,
      routeResult,
    } = createAsyncFleetPollTestHarness([false]);

    axiosPost.mockResolvedValueOnce({ data: { id: 'fleet-job-1', status: 'RUNNING' } });
    axiosGet
      .mockRejectedValueOnce(
        Object.assign(new Error('timeout of 4500ms exceeded'), { code: 'ECONNABORTED' }),
      )
      .mockResolvedValueOnce({
        data: {
          id: 'fleet-job-1',
          status: 'SUCCEEDED',
          progress: {
            phase: 'COMPLETED',
            stagnant_sec: 1,
            patience_sec: 80,
            best_score: 260_000,
            best_operating_cost_vnd: 260_000,
            served_count: 1,
            candidate_count: 1,
            has_verified_solution: true,
            stop_reason: 'CONVERGENCE',
            score_history: [],
          },
          result: {
            job_id: 'fleet-job-1',
            solver_run_count: 1,
            fully_served_candidate_count: 1,
            stop_mode: 'CONVERGENCE',
            stop_reason: 'CONVERGENCE',
            candidates: [
              {
                rank: 1,
                search_strategy: 'Hybrid ALNS (seed 0)',
                solver_objective: 260_000,
                is_best_found: true,
                result: routeResult,
              },
            ],
          },
        },
      });

    const outcome = await service.executeAutomaticOptimization(
      user,
      { idempotencyKey: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', branchId },
      'job-async-timeout-retry-1',
      reportProgress,
    );

    expect(axiosGet).toHaveBeenCalledTimes(2);
    expect(axiosGet.mock.calls[0][1]).toEqual(
      expect.objectContaining({
        timeout: 4_500,
        headers: { Connection: 'close' },
      }),
    );
    expect(axiosGet.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        timeout: 6_000,
        headers: { Connection: 'close' },
      }),
    );
    expect(outcome.best.proposal.result.total_cost_vnd).toBe(260_000);
  });
});
