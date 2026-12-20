import { ConflictException } from '@nestjs/common';
import {
  OrderStatus,
  PackageEventType,
  PackageStatus,
  StopType,
  TripStatus,
} from '@prisma/client';
import { DriverContinuationService } from '../../src/driver-mobile/driver-continuation.service';
import {
  assertFleetOptimizationResult,
  extractCandidateCostBreakdown,
} from '../../src/trips/optimizer-contract';
import { TripsService } from '../../src/trips/trips.service';
import type { Principal } from '../../src/auth/access';

const driver1User: Principal = {
  id: 'user-drv-1',
  sessionId: 'sess-drv-1',
  username: 'drv1',
  fullName: 'Tài xế Chặng 1',
  role: 'DRIVER',
  branchId: 'branch-dad',
  grants: [
    {
      role: 'DRIVER',
      scopeType: 'BRANCH',
      branchId: 'branch-dad',
      permissions: [
        'driver.profile.read',
        'driver.assignments.read',
        'driver.assignments.respond',
      ],
    },
  ],
};

const driver2User: Principal = {
  ...driver1User,
  id: 'user-drv-2',
  username: 'drv2',
  fullName: 'Tài xế Chặng 2',
};

describe('Main-Flow 2-Leg Hub Transfer (Contract, Persistence & Mobile Handoff)', () => {
  it('validates transfer_handoffs & hub_location_id in optimizer contract and extracts transferFeeVnd', () => {
    const validPayload = {
      job_id: 'job-xfer-1',
      status: 'SUCCESS',
      total_distance_km: 120,
      total_duration_minutes: 180,
      total_cost_vnd: 1_500_000,
      unassigned_orders: [],
      diagnostics: [],
      transfer_handoffs: [
        {
          order_id: 'ord-1',
          package_ids: ['pkg-1'],
          package_count: 1,
          warehouse_id: 'wh-1',
          warehouse_name: 'Kho Trung Chuyển Đà Nẵng',
          inbound_allocation_id: 'ord-1::transfer:in',
          outbound_allocation_id: 'ord-1::transfer:out',
          received_sec: 36_000,
          ready_sec: 36_900,
          outbound_pickup_sec: 40_000,
          delivered_sec: 45_000,
          fee_vnd: 150_000,
        },
      ],
      routes: [
        {
          route_id: 'r-1',
          vehicle_id: 'veh-1',
          driver_id: 'drv-1',
          service_day_index: 0,
          start_time_sec: 30_000,
          end_time_sec: 38_000,
          plate_number: '43C-001',
          vehicle_length_cm: 500,
          vehicle_width_cm: 220,
          total_distance_km: 50,
          total_duration_minutes: 90,
          stops: [
            {
              location_id: 'stop-pick-1',
              location_name: 'Kho Gốc',
              order_id: 'ord-1',
              allocation_id: 'ord-1::transfer:in',
              order_stop_id: 'stop-pick-1',
              stop_type: 'PICKUP',
              sequence: 1,
              latitude: 16.01,
              longitude: 108.11,
              arrival_time_sec: 31_000,
              departure_time_sec: 31_600,
              items_loaded: ['pkg-1'],
              items_unloaded: [],
              current_weight_kg: 100,
            },
            {
              location_id: 'wh-1::ord-1::transfer:in',
              location_name: 'Kho Trung Chuyển Đà Nẵng',
              order_id: 'ord-1',
              allocation_id: 'ord-1::transfer:in',
              order_stop_id: 'hub:wh-1:ord-1::transfer:in',
              hub_location_id: 'wh-1',
              stop_type: 'DELIVERY',
              sequence: 2,
              latitude: 16.05,
              longitude: 108.15,
              arrival_time_sec: 35_400,
              departure_time_sec: 36_000,
              items_loaded: [],
              items_unloaded: ['pkg-1'],
              current_weight_kg: 0,
            },
          ],
          spatial_validation: {
            is_valid: true,
            max_weight_kg: 1000,
            max_area_cm2: 110_000,
            step_states: [],
          },
          cost: {
            base_fuel_cost_vnd: 200_000,
            load_fuel_surcharge_vnd: 20_000,
            fuel_cost_vnd: 220_000,
            cargo_holding_cost_vnd: 0,
            late_delivery_penalty_vnd: 0,
            cargo_distance_ton_km: 5,
            cargo_time_ton_hours: 1,
            vehicle_fixed_cost_vnd: 100_000,
            driver_fixed_salary_allocation_vnd: 100_000,
            driver_trip_pay_vnd: 80_000,
            transfer_fee_vnd: 0,
            total_cost_vnd: 500_000,
          },
        },
        {
          route_id: 'r-2',
          vehicle_id: 'veh-2',
          driver_id: 'drv-2',
          service_day_index: 0,
          start_time_sec: 39_000,
          end_time_sec: 48_000,
          plate_number: '43C-002',
          vehicle_length_cm: 500,
          vehicle_width_cm: 220,
          total_distance_km: 70,
          total_duration_minutes: 90,
          stops: [
            {
              location_id: 'wh-1::ord-1::transfer:out',
              location_name: 'Kho Trung Chuyển Đà Nẵng',
              order_id: 'ord-1',
              allocation_id: 'ord-1::transfer:out',
              order_stop_id: 'hub:wh-1:ord-1::transfer:out',
              hub_location_id: 'wh-1',
              stop_type: 'PICKUP',
              sequence: 1,
              latitude: 16.05,
              longitude: 108.15,
              arrival_time_sec: 40_000,
              departure_time_sec: 40_600,
              items_loaded: ['pkg-1'],
              items_unloaded: [],
              current_weight_kg: 100,
            },
            {
              location_id: 'stop-deliv-1',
              location_name: 'Khách Đích',
              order_id: 'ord-1',
              allocation_id: 'ord-1::transfer:out',
              order_stop_id: 'stop-deliv-1',
              stop_type: 'DELIVERY',
              sequence: 2,
              latitude: 16.09,
              longitude: 108.22,
              arrival_time_sec: 44_400,
              departure_time_sec: 45_000,
              items_loaded: [],
              items_unloaded: ['pkg-1'],
              current_weight_kg: 0,
            },
          ],
          spatial_validation: {
            is_valid: true,
            max_weight_kg: 1000,
            max_area_cm2: 110_000,
            step_states: [],
          },
          cost: {
            base_fuel_cost_vnd: 300_000,
            load_fuel_surcharge_vnd: 30_000,
            fuel_cost_vnd: 330_000,
            cargo_holding_cost_vnd: 20_000,
            late_delivery_penalty_vnd: 0,
            cargo_distance_ton_km: 7,
            cargo_time_ton_hours: 1.5,
            vehicle_fixed_cost_vnd: 200_000,
            driver_fixed_salary_allocation_vnd: 150_000,
            driver_trip_pay_vnd: 150_000,
            transfer_fee_vnd: 150_000,
            total_cost_vnd: 1_000_000,
          },
        },
      ],
    };

    const candidateInput: unknown = validPayload;
    assertFleetOptimizationResult(candidateInput);
    expect(candidateInput.transfer_handoffs).toHaveLength(1);
    expect(candidateInput.routes[0].stops[1].hub_location_id).toBe('wh-1');

    const breakdown = extractCandidateCostBreakdown(candidateInput);
    expect(breakdown?.transferFeeVnd).toBe(150_000);

    // Violating ready_sec <= outbound_pickup_sec must fail contract validation
    expect(() =>
      assertFleetOptimizationResult({
        ...validPayload,
        transfer_handoffs: [
          {
            ...validPayload.transfer_handoffs[0],
            ready_sec: 42_000,
            outbound_pickup_sec: 40_000,
          },
        ],
      }),
    ).toThrow('Optimizer batch có sự kiện bàn giao không hợp lệ');
  });

  it('TripsService builds 2-leg Hub Transfer planned trips with legNumber 1 & 2 and persists null orderStopId + hubLocationId', async () => {
    const outboxMock = { enqueue: jest.fn().mockResolvedValue({}) };
    const service = new TripsService(
      {} as never,
      {} as never,
      outboxMock as never,
      {} as never,
    ) as unknown as {
      buildPlannedAutomaticTrips: (
        proposal: unknown,
        orders: unknown[],
        vehicles: unknown[],
        drivers: unknown[],
        warehouses: unknown[],
      ) => Array<{
        vehicleId: string;
        driverId: string;
        cargoUnitIds: string[];
        legByCargoUnitId?: Record<string, number>;
        stops: Array<{
          optimizerStopId?: string;
          orderStopId: string | null;
          hubLocationId?: string | null;
          stopType: StopType;
          cargoUnitIds: string[];
        }>;
      }>;
      persistAutomaticTrip: (
        tx: unknown,
        plannedTrip: unknown,
        tripNumber: string,
        branchId: string,
        sourceJobId?: string,
        sourceCandidateNumber?: number,
        packageIdByCargoUnit?: Map<string, string>,
      ) => Promise<{ id: string }>;
    };

    const order = {
      id: 'ord-1',
      orderNumber: 'ORD-001',
      version: 1,
      status: OrderStatus.CONFIRMED,
      packageDataStatus: 'COMPLETE',
      orderedAt: new Date('2026-12-06T00:00:00.000Z'),
      branchId: 'branch-dad',
      stops: [
        {
          id: 'stop-pick-1',
          orderId: 'ord-1',
          type: StopType.PICKUP,
          sequence: 1,
          address: 'Kho Gốc',
          latitude: 16.01,
          longitude: 108.11,
          contactName: 'Shop',
          contactPhone: '0901',
          serviceDurationMinutes: 10,
          location: null,
        },
        {
          id: 'stop-deliv-1',
          orderId: 'ord-1',
          type: StopType.DELIVERY,
          sequence: 2,
          address: 'Khách Đích',
          latitude: 16.09,
          longitude: 108.22,
          contactName: 'Khách',
          contactPhone: '0902',
          serviceDurationMinutes: 10,
          location: null,
        },
      ],
      items: [
        {
          id: 'item-1',
          orderId: 'ord-1',
          quantity: 1,
          packages: [
            {
              id: 'pkg-1',
              orderItemId: 'item-1',
              status: PackageStatus.READY,
              lengthMm: 1000,
              widthMm: 1000,
              heightMm: 1000,
              weightG: 100_000n,
              custodyLocationId: null,
              custodyLocation: null,
            },
          ],
        },
      ],
      packages: [
        {
          id: 'pkg-1',
          orderItemId: 'item-1',
          status: PackageStatus.READY,
          lengthMm: 1000,
          widthMm: 1000,
          heightMm: 1000,
          weightG: 100_000n,
        },
      ],
    };

    const makeVehicle = (id: string, plateNumber: string) => ({
      id,
      plateNumber,
      homeBranchId: 'branch-dad',
      status: 'AVAILABLE',
      updatedAt: new Date('2026-12-01T00:00:00Z'),
      currentLatitude: 16.01,
      currentLongitude: 108.11,
      currentAddress: 'Bến Đà Nẵng',
      vehicleTypeRecord: {
        id: 'vt-1',
        name: 'Xe tải 1T',
        lengthCm: 500,
        widthCm: 220,
        heightCm: 240,
        payloadCapacityKg: 1000,
        volumeCapacityM3: 20,
        minLicenseClass: 'C',
        updatedAt: new Date('2026-12-01T00:00:00Z'),
      },
    });
    const makeDriver = (id: string, fullName: string) => ({
      id,
      fullName,
      homeBranchId: 'branch-dad',
      status: 'AVAILABLE',
      licenseClasses: ['C'],
      updatedAt: new Date('2026-12-01T00:00:00Z'),
    });

    const warehouses = [
      {
        id: 'wh-1',
        name: 'Kho Trung Chuyển Đà Nẵng',
        address: '123 Tôn Đức Thắng',
        latitude: 16.05,
        longitude: 108.15,
        warehouseRole: 'HUB',
      },
    ];

    const proposal = {
      branchId: 'branch-dad',
      planningEpochIso: '2026-12-06T00:00:00.000Z',
      expiresAt: '2026-12-07T00:00:00.000Z',
      resources: {
        orders: [{ id: 'ord-1', version: 1 }],
        vehicles: [
          {
            id: 'veh-1',
            updatedAt: '2026-12-01T00:00:00.000Z',
            vehicleTypeUpdatedAt: '2026-12-01T00:00:00.000Z',
          },
          {
            id: 'veh-2',
            updatedAt: '2026-12-01T00:00:00.000Z',
            vehicleTypeUpdatedAt: '2026-12-01T00:00:00.000Z',
          },
        ],
        drivers: [
          { id: 'drv-1', updatedAt: '2026-12-01T00:00:00.000Z' },
          { id: 'drv-2', updatedAt: '2026-12-01T00:00:00.000Z' },
        ],
      },
      result: {
        job_id: 'job-xfer-persist',
        status: 'SUCCESS',
        total_distance_km: 120,
        total_duration_minutes: 180,
        total_cost_vnd: 1_500_000,
        unassigned_orders: [],
        diagnostics: [],
        transfer_handoffs: [
          {
            order_id: 'ord-1',
            package_ids: ['pkg-1'],
            warehouse_id: 'wh-1',
            inbound_allocation_id: 'ord-1::transfer:in',
            outbound_allocation_id: 'ord-1::transfer:out',
            received_sec: 36_000,
            ready_sec: 36_900,
            outbound_pickup_sec: 40_000,
          },
        ],
        routes: [
          {
            route_id: 'r-1',
            vehicle_id: 'veh-1',
            driver_id: 'drv-1',
            service_day_index: 0,
            start_time_sec: 30_000,
            end_time_sec: 38_000,
            plate_number: '43C-001',
            vehicle_length_cm: 500,
            vehicle_width_cm: 220,
            total_distance_km: 50,
            total_duration_minutes: 90,
            stops: [
              {
                location_id: 'stop-pick-1',
                location_name: 'Kho Gốc',
                order_id: 'ord-1',
                allocation_id: 'ord-1::transfer:in',
                order_stop_id: 'stop-pick-1',
                stop_type: 'PICKUP',
                sequence: 1,
                latitude: 16.01,
                longitude: 108.11,
                arrival_time_sec: 31_000,
                departure_time_sec: 31_600,
                items_loaded: ['pkg-1'],
                items_unloaded: [],
                current_weight_kg: 100,
              },
              {
                location_id: 'wh-1::ord-1::transfer:in',
                location_name: 'Kho Trung Chuyển Đà Nẵng',
                order_id: 'ord-1',
                allocation_id: 'ord-1::transfer:in',
                order_stop_id: 'hub:wh-1:ord-1::transfer:in',
                hub_location_id: 'wh-1',
                stop_type: 'DELIVERY',
                sequence: 2,
                latitude: 16.05,
                longitude: 108.15,
                arrival_time_sec: 35_400,
                departure_time_sec: 36_000,
                items_loaded: [],
                items_unloaded: ['pkg-1'],
                current_weight_kg: 0,
              },
            ],
            spatial_validation: {
              is_valid: true,
              max_weight_kg: 1000,
              max_area_cm2: 110_000,
              step_states: [
                {
                  step_index: 1,
                  stop_id: 'stop-pick-1',
                  stop_type: 'PICKUP',
                  action_description: 'Load pkg-1',
                  package_access_paths: [],
                  placed_items: [
                    {
                      item_id: 'pkg-1',
                      order_id: 'ord-1',
                      x: 0,
                      y: 0,
                      z: 0,
                      length_cm: 100,
                      width_cm: 100,
                      height_cm: 100,
                      weight_kg: 100,
                    },
                  ],
                  current_weight_kg: 100,
                  current_occupied_area_cm2: 10_000,
                  floor_area_cm2: 110_000,
                  weight_utilization_percent: 10,
                  area_utilization_percent: 9.1,
                  is_valid: true,
                },
                {
                  step_index: 2,
                  stop_id: 'wh-1::ord-1::transfer:in',
                  stop_type: 'DELIVERY',
                  action_description: 'Unload pkg-1 at Hub',
                  package_access_paths: [],
                  placed_items: [],
                  current_weight_kg: 0,
                  current_occupied_area_cm2: 0,
                  floor_area_cm2: 110_000,
                  weight_utilization_percent: 0,
                  area_utilization_percent: 0,
                  is_valid: true,
                },
              ],
            },
          },
          {
            route_id: 'r-2',
            vehicle_id: 'veh-2',
            driver_id: 'drv-2',
            service_day_index: 0,
            start_time_sec: 39_000,
            end_time_sec: 48_000,
            plate_number: '43C-002',
            vehicle_length_cm: 500,
            vehicle_width_cm: 220,
            total_distance_km: 70,
            total_duration_minutes: 90,
            stops: [
              {
                location_id: 'wh-1::ord-1::transfer:out',
                location_name: 'Kho Trung Chuyển Đà Nẵng',
                order_id: 'ord-1',
                allocation_id: 'ord-1::transfer:out',
                order_stop_id: 'hub:wh-1:ord-1::transfer:out',
                hub_location_id: 'wh-1',
                stop_type: 'PICKUP',
                sequence: 1,
                latitude: 16.05,
                longitude: 108.15,
                arrival_time_sec: 40_000,
                departure_time_sec: 40_600,
                items_loaded: ['pkg-1'],
                items_unloaded: [],
                current_weight_kg: 100,
              },
              {
                location_id: 'stop-deliv-1',
                location_name: 'Khách Đích',
                order_id: 'ord-1',
                allocation_id: 'ord-1::transfer:out',
                order_stop_id: 'stop-deliv-1',
                stop_type: 'DELIVERY',
                sequence: 2,
                latitude: 16.09,
                longitude: 108.22,
                arrival_time_sec: 44_400,
                departure_time_sec: 45_000,
                items_loaded: [],
                items_unloaded: ['pkg-1'],
                current_weight_kg: 0,
              },
            ],
            spatial_validation: {
              is_valid: true,
              max_weight_kg: 1000,
              max_area_cm2: 110_000,
              step_states: [
                {
                  step_index: 1,
                  stop_id: 'wh-1::ord-1::transfer:out',
                  stop_type: 'PICKUP',
                  action_description: 'Load pkg-1 at Hub',
                  package_access_paths: [],
                  placed_items: [
                    {
                      item_id: 'pkg-1',
                      order_id: 'ord-1',
                      x: 0,
                      y: 0,
                      z: 0,
                      length_cm: 100,
                      width_cm: 100,
                      height_cm: 100,
                      weight_kg: 100,
                    },
                  ],
                  current_weight_kg: 100,
                  current_occupied_area_cm2: 10_000,
                  floor_area_cm2: 110_000,
                  weight_utilization_percent: 10,
                  area_utilization_percent: 9.1,
                  is_valid: true,
                },
                {
                  step_index: 2,
                  stop_id: 'stop-deliv-1',
                  stop_type: 'DELIVERY',
                  action_description: 'Deliver pkg-1',
                  package_access_paths: [],
                  placed_items: [],
                  current_weight_kg: 0,
                  current_occupied_area_cm2: 0,
                  floor_area_cm2: 110_000,
                  weight_utilization_percent: 0,
                  area_utilization_percent: 0,
                  is_valid: true,
                },
              ],
            },
          },
        ],
      },
    };

    const planned = service.buildPlannedAutomaticTrips(
      proposal,
      [order],
      [makeVehicle('veh-1', '43C-001'), makeVehicle('veh-2', '43C-002')],
      [makeDriver('drv-1', 'Tài xế 1'), makeDriver('drv-2', 'Tài xế 2')],
      warehouses,
    );

    expect(planned).toHaveLength(2);
    expect(planned[0].legByCargoUnitId).toEqual({ 'pkg-1': 1 });
    expect(planned[1].legByCargoUnitId).toEqual({ 'pkg-1': 2 });

    // Hub drop on Leg 1 has orderStopId = null and hubLocationId = 'wh-1'
    const leg1HubStop = planned[0].stops.find((s) => s.hubLocationId === 'wh-1');
    expect(leg1HubStop).toMatchObject({
      stopType: StopType.DELIVERY,
      orderStopId: null,
      hubLocationId: 'wh-1',
      cargoUnitIds: ['pkg-1'],
    });
    // Hub pickup on Leg 2 has orderStopId = null and hubLocationId = 'wh-1'
    const leg2HubStop = planned[1].stops.find((s) => s.hubLocationId === 'wh-1');
    expect(leg2HubStop).toMatchObject({
      stopType: StopType.PICKUP,
      orderStopId: null,
      hubLocationId: 'wh-1',
      cargoUnitIds: ['pkg-1'],
    });

    // Verify persistAutomaticTrip writes legNumber, null orderStopId on StopTask, and matches LoadPlanStep by tripStopId
    const createdStops: Array<Record<string, unknown>> = [];
    const createdAllocs: Array<Record<string, unknown>> = [];
    const createdTasks: Array<Record<string, unknown>> = [];
    const createdSteps: Array<{ id: string }> = [];
    const links: string[] = [];
    let seqId = 0;

    const vehiclesById = new Map([
      ['veh-1', makeVehicle('veh-1', '43C-001')],
      ['veh-2', makeVehicle('veh-2', '43C-002')],
    ]);

    const tx = {
      trip: {
        create: jest.fn().mockImplementation(async () => ({
          id: `trip-${++seqId}`,
          tripNumber: `TRP-00${seqId}`,
          version: 1,
        })),
      },
      order: {
        findMany: jest.fn().mockResolvedValue([order]),
      },
      vehicle: {
        findUnique: jest.fn().mockImplementation(async ({ where }) =>
          vehiclesById.get(where.id) ?? null,
        ),
      },
      package: {
        findMany: jest.fn().mockResolvedValue(order.items[0].packages),
      },
      tripStop: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          createdStops.push(...data.map((row: Record<string, unknown>) => ({ orderStopId: null, ...row })));
          return { count: data.length };
        }),
      },
      allocation: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          createdAllocs.push(...data);
          return { count: data.length };
        }),
      },
      stopTask: {
        createMany: jest.fn().mockImplementation(async ({ data }) => {
          createdTasks.push(...data.map((row: Record<string, unknown>) => ({ id: `task-${++seqId}`, ...row })));
          return { count: data.length };
        }),
        findMany: jest.fn().mockImplementation(async ({ where }) => {
          const tripStopIds = new Set(
            createdStops
              .filter((s) => s.tripId === where.tripStop.tripId)
              .map((s) => s.id),
          );
          return createdTasks.filter((t) => tripStopIds.has(t.tripStopId));
        }),
      },
      driverAssignment: { create: jest.fn().mockResolvedValue({ id: 'da-1' }) },
      resourceReservation: { createMany: jest.fn().mockResolvedValue({ count: 2 }) },
      tripEvent: { create: jest.fn().mockResolvedValue({}) },
      loadPlan: { create: jest.fn().mockResolvedValue({ id: 'lp-1' }) },
      loadPlanStep: {
        createMany: jest.fn(async ({ data }: { data: { id: string }[] }) => {
          createdSteps.push(...data);
          return { count: data.length };
        }),
      },
      $executeRaw: jest.fn(async ({ values }: { values: string[] }) => {
        links.push(...values);
        return values.length / 2;
      }),
      loadPlacement: { createMany: jest.fn().mockResolvedValue({}) },
    };

    const packageIdByCargoUnit = new Map([['pkg-1', 'pkg-1']]);
    await service.persistAutomaticTrip(
      tx,
      planned[0],
      'TRP-001',
      'branch-dad',
      'job-1',
      1,
      packageIdByCargoUnit,
    );
    await service.persistAutomaticTrip(
      tx,
      planned[1],
      'TRP-002',
      'branch-dad',
      'job-1',
      1,
      packageIdByCargoUnit,
    );

    expect(createdAllocs.map((a) => a.legNumber)).toEqual([1, 2]);
    expect(tx.tripStop.createMany).toHaveBeenCalledTimes(2);
    expect(tx.allocation.createMany).toHaveBeenCalledTimes(2);
    expect(tx.stopTask.createMany).toHaveBeenCalledTimes(2);
    const hubDropStopRow = createdStops.find(
      (s) => s.stopType === StopType.DELIVERY && s.hubLocationId === 'wh-1',
    );
    const hubPickStopRow = createdStops.find(
      (s) => s.stopType === StopType.PICKUP && s.hubLocationId === 'wh-1',
    );
    expect(hubDropStopRow?.orderStopId).toBeNull();
    expect(hubPickStopRow?.orderStopId).toBeNull();

    const hubDropTask = createdTasks.find((t) => t.tripStopId === hubDropStopRow?.id);
    const hubPickTask = createdTasks.find((t) => t.tripStopId === hubPickStopRow?.id);
    expect(hubDropTask?.orderStopId).toBeNull();
    expect(hubPickTask?.orderStopId).toBeNull();
    // Both Hub LoadPlanSteps matched their StopTask cleanly via tripStopId!
    expect(tx.loadPlanStep.createMany).toHaveBeenCalledTimes(2);
    for (const stepId of links.filter((_, index) => index % 2 === 0)) {
      expect(createdSteps.some(step => step.id === stepId)).toBe(true);
    }
    const connectedTaskIds = links.filter((_, index) => index % 2 === 1);
    expect(connectedTaskIds).toContain(hubDropTask?.id);
    expect(connectedTaskIds).toContain(hubPickTask?.id);
  });

  it('DriverContinuationService enforces Hub custody handoff order (Leg 1 UNLOAD -> Hub custody -> Leg 2 LOAD)', async () => {
    let pkgState: {
      status: PackageStatus;
      custodyLocationId: string | null;
    } = {
      status: PackageStatus.LOADED,
      custodyLocationId: null,
    };
    const allocationUpdates: Array<Record<string, unknown>> = [];
    const deliveryAttemptsCreated: Array<unknown> = [];
    const orderStatusSyncCalls: Array<unknown> = [];

    const makePrismaForLeg = (mode: 'LEG2_LOAD' | 'LEG1_UNLOAD') => {
      const isLeg2 = mode === 'LEG2_LOAD';
      const tx = {
        $queryRaw: jest.fn().mockResolvedValue([]),
        $executeRaw: jest.fn().mockResolvedValue(1),
        driver: {
          findUnique: jest.fn().mockResolvedValue({
            id: isLeg2 ? 'drv-2' : 'drv-1',
            homeBranchId: 'branch-dad',
            status: 'ON_DUTY',
          }),
          update: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        driverAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: isLeg2 ? 'asg-2' : 'asg-1',
            driverId: isLeg2 ? 'drv-2' : 'drv-1',
            tripId: isLeg2 ? 'trip-2' : 'trip-1',
            status: 'ACCEPTED',
            role: 'PRIMARY',
            version: 1,
            startStopId: null,
            endStopId: null,
            startTime: new Date('2026-12-06T08:00:00Z'),
            endTime: new Date('2026-12-06T18:00:00Z'),
          }),
        },
        processedCommand: { create: jest.fn().mockResolvedValue({}) },
        executionEvent: {
          findUnique: jest.fn().mockResolvedValue(null),
          findFirst: jest.fn().mockResolvedValue(null),
          create: jest.fn().mockResolvedValue({}),
        },
        trip: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: isLeg2 ? 'trip-2' : 'trip-1',
            managingBranchId: 'branch-dad',
            status: TripStatus.IN_PROGRESS,
            version: 1,
            vehicleId: isLeg2 ? 'veh-2' : 'veh-1',
            actualStartTime: new Date('2026-12-06T08:00:00Z'),
            plannedEndTime: new Date('2026-12-06T18:00:00Z'),
            vehicle: { homeBranchId: 'branch-dad' },
          }),
          update: jest.fn().mockResolvedValue({
            status: TripStatus.IN_PROGRESS,
            version: 2,
          }),
        },
        tripStop: {
          findFirst: jest.fn().mockResolvedValue({
            id: isLeg2 ? 'ts-hub-pick' : 'ts-hub-drop',
          }),
          findMany: jest.fn().mockResolvedValue([
            {
              id: isLeg2 ? 'ts-hub-pick' : 'ts-hub-drop',
              sequence: 1,
              status: 'PENDING',
              stopType: isLeg2 ? StopType.PICKUP : StopType.DELIVERY,
            },
          ]),
          count: jest.fn().mockResolvedValue(0),
          update: jest.fn().mockResolvedValue({}),
        },
        stopTask: {
          findFirst: jest.fn().mockResolvedValue(
            isLeg2
              ? {
                  id: 'task-leg2-load',
                  tripStopId: 'ts-hub-pick',
                  plannedQuantity: 1,
                  actualQuantity: null,
                  orderId: 'ord-1',
                  packageId: 'pkg-1',
                  tripStop: {
                    id: 'ts-hub-pick',
                    sequence: 1,
                    status: 'PENDING',
                    hubLocationId: 'wh-1',
                  },
                  allocation: {
                    id: 'alloc-leg2',
                    packageId: 'pkg-1',
                    legNumber: 2,
                    orderItem: { orderId: 'ord-1' },
                  },
                }
              : {
                  id: 'task-leg1-unload',
                  tripStopId: 'ts-hub-drop',
                  plannedQuantity: 1,
                  actualQuantity: null,
                  orderId: 'ord-1',
                  packageId: 'pkg-1',
                  allocationId: 'alloc-leg1',
                  tripStop: {
                    id: 'ts-hub-drop',
                    sequence: 2,
                    status: 'PENDING',
                    skipReason: null,
                    hubLocationId: 'wh-1',
                  },
                  allocation: {
                    id: 'alloc-leg1',
                    packageId: 'pkg-1',
                    legNumber: 1,
                    orderItem: { orderId: 'ord-1' },
                  },
                  deliveryResults: [],
                },
          ),
          update: jest.fn().mockResolvedValue({}),
          count: jest.fn().mockResolvedValue(0),
          findMany: jest.fn().mockResolvedValue([
            { id: 'task-leg1-unload', actualQuantity: 1, deliveryResults: [] },
          ]),
        },
        allocation: {
          findFirst: jest.fn().mockResolvedValue({ id: 'alloc-leg2' }),
          count: jest.fn().mockResolvedValue(0),
          update: jest.fn().mockImplementation(async ({ where, data }) => {
            allocationUpdates.push({ where, data });
            return {};
          }),
        },
        resourceReservation: {
          updateMany: jest.fn().mockResolvedValue({ count: 2 }),
        },
        package: {
          updateMany: jest.fn().mockImplementation(async ({ where, data }) => {
            if (where.status !== pkgState.status) return { count: 0 };
            if (
              'custodyLocationId' in where &&
              where.custodyLocationId !== pkgState.custodyLocationId
            ) {
              return { count: 0 };
            }
            pkgState = {
              status: data.status,
              custodyLocationId:
                'custodyLocationId' in data
                  ? data.custodyLocationId
                  : pkgState.custodyLocationId,
            };
            return { count: 1 };
          }),
        },
        packageEvent: {
          create: jest.fn().mockResolvedValue({ eventType: PackageEventType.COLLECTED }),
        },
        deliveryAttempt: {
          aggregate: jest.fn().mockResolvedValue({ _max: { attemptNumber: 0 } }),
          create: jest.fn().mockImplementation(async (args) => {
            deliveryAttemptsCreated.push(args);
            return {};
          }),
        },
        order: {
          updateMany: jest.fn().mockImplementation(async (args) => {
            orderStatusSyncCalls.push(args);
            return { count: 1 };
          }),
        },
        vehicle: {
          update: jest.fn().mockResolvedValue({}),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
        tripPlanRevision: { findFirst: jest.fn().mockResolvedValue(null) },
        outboxEvent: { create: jest.fn().mockResolvedValue({}) },
      };
      return {
        $transaction: async <T>(cb: (client: typeof tx) => Promise<T>) => cb(tx),
      };
    };

    const authMock = {
      authenticatePayload: jest
        .fn()
        .mockImplementation(async ({ sub }: { sub: string }) =>
          sub === 'user-drv-2' ? driver2User : driver1User,
        ),
    };

    const leg2ServiceBeforeDrop = new DriverContinuationService(
      makePrismaForLeg('LEG2_LOAD') as never,
      authMock as never,
    );

    // 1. Leg 2 attempts to load at wh-1 BEFORE Leg 1 has dropped off -> blocked with HANDOFF_NOT_RECEIVED_AT_HUB!
    await expect(
      leg2ServiceBeforeDrop.confirmPickupTask(
        driver2User,
        'asg-2',
        'task-leg2-load',
        'idemp-leg2-early',
        { expectedVersion: 1, expectedTripVersion: 1 },
      ),
    ).rejects.toThrow(ConflictException);

    // 2. Leg 1 unloads at wh-1 -> pkg transitions LOADED -> ALLOCATED with custodyLocationId = 'wh-1', NO customer DeliveryAttempt!
    const leg1Service = new DriverContinuationService(
      makePrismaForLeg('LEG1_UNLOAD') as never,
      authMock as never,
    );
    const leg1Res = await leg1Service.confirmDeliveryTask(
      driver1User,
      'asg-1',
      'task-leg1-unload',
      'idemp-leg1-drop',
      { expectedVersion: 1, expectedTripVersion: 1 },
    );
    expect(leg1Res).toMatchObject({
      packageId: 'pkg-1',
      packageStatus: PackageStatus.ALLOCATED,
    });
    expect(pkgState).toEqual({
      status: PackageStatus.ALLOCATED,
      custodyLocationId: 'wh-1',
    });
    expect(allocationUpdates[0]).toMatchObject({
      where: { id: 'alloc-leg1' },
      data: expect.objectContaining({ status: 'HANDED_OVER_AT_HUB' }),
    });
    expect(deliveryAttemptsCreated).toHaveLength(0);

    // 3. Now Leg 2 loads at wh-1 -> succeeds, transitions ALLOCATED -> LOADED and clears custodyLocationId!
    const leg2ServiceAfterDrop = new DriverContinuationService(
      makePrismaForLeg('LEG2_LOAD') as never,
      authMock as never,
    );
    const leg2Res = await leg2ServiceAfterDrop.confirmPickupTask(
      driver2User,
      'asg-2',
      'task-leg2-load',
      'idemp-leg2-ok',
      { expectedVersion: 1, expectedTripVersion: 1 },
    );
    expect(leg2Res).toMatchObject({
      packageId: 'pkg-1',
      packageStatus: PackageStatus.LOADED,
    });
    expect(pkgState).toEqual({
      status: PackageStatus.LOADED,
      custodyLocationId: null,
    });
  });
});
