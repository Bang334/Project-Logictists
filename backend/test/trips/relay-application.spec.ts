import { BadRequestException } from '@nestjs/common';
import { PackageStatus, StopType } from '@prisma/client';
import { spawnSync } from 'child_process';
import { resolve } from 'path';
import { TripsService } from '../../src/trips/trips.service';
import {
  assertFleetOptimizationBatchResult,
  assertFleetOptimizationResult,
} from '../../src/trips/optimizer-contract';

describe('Warehouse Relay optimization & backend persistence', () => {
  const service = new TripsService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  it('áp dụng nghiệm trung chuyển nhiều đơn cùng kho mà không trùng location_id hay lỗi kiện/leg', () => {
    const now = new Date('2026-10-06T00:00:00Z');
    const orders = [1, 2].map((idx) => ({
      id: `ord-${idx}`,
      orderedAt: new Date('2026-10-05T00:00:00Z'),
      orderNumber: `DH-00${idx}`,
      version: idx,
      status: 'CONFIRMED',
      packageDataStatus: 'COMPLETE',
      items: [
        {
          id: `line-${idx}`,
          orderId: `ord-${idx}`,
          description: `Kiện ${idx}`,
          quantity: 2,
          packages: [
            {
              id: `pkg-${idx}-a`,
              orderItemId: `line-${idx}`,
              lengthMm: 1000,
              widthMm: 800,
              heightMm: 800,
              weightG: 400000n,
              status: PackageStatus.READY,
            },
            {
              id: `pkg-${idx}-b`,
              orderItemId: `line-${idx}`,
              lengthMm: 900,
              widthMm: 800,
              heightMm: 800,
              weightG: 300000n,
              status: PackageStatus.READY,
            },
          ],
          weightKg: 700,
          lengthCm: 100,
          widthCm: 80,
          heightCm: 80,
        },
      ],
      stops: [
        {
          id: `pick-${idx}`,
          type: StopType.PICKUP,
          address: 'Kho HN',
          latitude: 21.0,
          longitude: 105.8,
          contactName: 'Kho HN',
          contactPhone: '0900000001',
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-06T00:00:00Z'),
          windowEnd: new Date('2026-10-06T23:59:59Z'),
          serviceDurationMinutes: 5,
        },
        {
          id: `deliv-${idx}`,
          type: StopType.DELIVERY,
          address: 'Kho HCM',
          latitude: 10.8,
          longitude: 106.7,
          contactName: 'Khách HCM',
          contactPhone: '0900000002',
          windowBasis: 'SERVICE_START',
          windowStart: new Date('2026-10-06T00:00:00Z'),
          windowEnd: new Date('2026-10-06T23:59:59Z'),
          serviceDurationMinutes: 5,
        },
      ],
    }));

    const vehicles = [
      {
        id: 'v-hn',
        plateNumber: '29C-001',
        status: 'AVAILABLE',
        licenseClass: 'C',
        updatedAt: now,
        vehicleTypeRecord: { updatedAt: now },
      },
      {
        id: 'v-hub',
        plateNumber: '43C-002',
        status: 'AVAILABLE',
        licenseClass: 'C',
        updatedAt: now,
        vehicleTypeRecord: { updatedAt: now },
      },
    ];
    const drivers = [
      {
        id: 'd-hn',
        fullName: 'Tài xế HN',
        status: 'AVAILABLE',
        licenseClass: 'C',
        licenseExpiry: new Date('2035-01-01T00:00:00Z'),
        updatedAt: now,
      },
      {
        id: 'd-hub',
        fullName: 'Tài xế Hub',
        status: 'AVAILABLE',
        licenseClass: 'C',
        licenseExpiry: new Date('2035-01-01T00:00:00Z'),
        updatedAt: now,
      },
    ];

    const pythonScript = `
from app.models import (
    CargoItem, CostPolicy, DriverOption, DrivingRestPolicy, FleetOptimizationRequest,
    FleetVehicle, LocationPoint, OrderPair, RelayHubOption,
)
from app.multi_start import MultiStartFleetOptimizer

dep_hn = LocationPoint(id="dep-hn", name="Kho HN", latitude=21.0, longitude=105.8)
hub_loc = LocationPoint(id="hub-mid", name="Kho Trung Chuyen", latitude=16.0, longitude=108.2)
dst_hcm = LocationPoint(id="dst-hcm", name="Kho HCM", latitude=10.8, longitude=106.7)

v_hn = FleetVehicle(
    id="v-hn::day:0", source_vehicle_id="v-hn", service_day_index=0, plate_number="29C-001",
    length_cm=600, width_cm=220, height_cm=220, payload_limit_kg=10000,
    available_start_sec=0, available_end_sec=11 * 3600, depot=dep_hn,
    fuel_consumption_liters_per_100_km=15.0, fixed_operating_cost_vnd=50_000,
)
v_hub = v_hn.model_copy(update={
    "id": "v-hub::day:0", "source_vehicle_id": "v-hub", "plate_number": "43C-002",
    "depot": hub_loc, "available_end_sec": 15 * 3600,
})
d_hn = DriverOption(
    id="d-hn::day:0", source_driver_id="d-hn", service_day_index=0, available_end_sec=11 * 3600,
    full_name="Tài xế HN", license_class="C",
    fixed_salary_monthly_vnd=10_000_000, trip_base_pay_vnd=50_000, per_km_pay_vnd=1_000,
)
d_hub = d_hn.model_copy(update={
    "id": "d-hub::day:0", "source_driver_id": "d-hub", "available_end_sec": 15 * 3600,
    "full_name": "Tài xế Hub",
})
o1 = OrderPair(
    id="ord-1", order_number="DH-001",
    pickup_location=LocationPoint(id="pick-1", source_location_id="pick-1", name="Kho HN", latitude=21.0, longitude=105.8),
    delivery_location=LocationPoint(id="deliv-1", source_location_id="deliv-1", name="Kho HCM", latitude=10.8, longitude=106.7),
    pickup_service_time_sec=300, delivery_service_time_sec=300,
    items=[
        CargoItem(id="pkg-1-a", order_id="ord-1", length_cm=100, width_cm=80, height_cm=80, weight_kg=400),
        CargoItem(id="pkg-1-b", order_id="ord-1", length_cm=90, width_cm=80, height_cm=80, weight_kg=300),
    ],
)
o2 = OrderPair(
    id="ord-2", order_number="DH-002",
    pickup_location=LocationPoint(id="pick-2", source_location_id="pick-2", name="Kho HN", latitude=21.0, longitude=105.8),
    delivery_location=LocationPoint(id="deliv-2", source_location_id="deliv-2", name="Kho HCM", latitude=10.8, longitude=106.7),
    pickup_service_time_sec=300, delivery_service_time_sec=300,
    items=[
        CargoItem(id="pkg-2-a", order_id="ord-2", length_cm=100, width_cm=80, height_cm=80, weight_kg=400),
        CargoItem(id="pkg-2-b", order_id="ord-2", length_cm=90, width_cm=80, height_cm=80, weight_kg=300),
    ],
)
hub_mid = RelayHubOption(id="hub-mid", name="Kho Trung Chuyen", latitude=16.0, longitude=108.2, matrix_index=1, docking_time_sec=600)
grp = [0, 1, 0, 2, 0, 2]
g_dur = [[0, 14_400, 50_400], [14_400, 0, 14_400], [50_400, 14_400, 0]]
g_dist = [[0, 400_000, 800_000], [400_000, 0, 400_000], [800_000, 400_000, 0]]
dur = [[g_dur[grp[a]][grp[b]] for b in range(6)] for a in range(6)]
dist = [[g_dist[grp[a]][grp[b]] for b in range(6)] for a in range(6)]

req = FleetOptimizationRequest(
    job_id="backend-relay-check",
    vehicles=[v_hn, v_hub], drivers=[d_hn, d_hub], orders=[o1, o2], relay_hubs=[hub_mid],
    policy=CostPolicy(
        fuel_price_per_liter_vnd=20_000, monthly_working_minutes=10_560,
        enable_relay_transfers=True,
        driving_rest_policy=DrivingRestPolicy(enabled=False, overnight_allowance_vnd=350_000),
    ),
    max_time_seconds=12, distance_matrix_meters=dist, duration_matrix_seconds=dur,
)
batch = MultiStartFleetOptimizer(req).solve(max_candidates=2)
print(batch.model_dump_json())
`;

    const run = spawnSync(
      resolve(__dirname, '../../../optimizer/.venv/Scripts/python.exe'),
      ['-X', 'utf8', '-c', pythonScript],
      {
        cwd: resolve(__dirname, '../../../optimizer'),
        encoding: 'utf8',
        windowsHide: true,
      },
    );
    expect(run.status).toBe(0);
    const batch = JSON.parse(run.stdout);
    assertFleetOptimizationBatchResult(batch);
    const result = batch.candidates[0].result;
    assertFleetOptimizationResult(result);
    expect((result.relay_transfers ?? []).length).toBeGreaterThanOrEqual(2);
    for (const r of result.routes) {
      for (const stop of r.stops) {
        expect(typeof stop.allocation_id).toBe('string');
      }
      for (const step of r.spatial_validation.step_states) {
        for (const placed of step.placed_items) {
          expect(placed.item_id).not.toContain('__leg');
          expect(placed.order_id).not.toContain('__relay__');
        }
      }
    }

    const proposal = {
      branchId: 'branch-1',
      planningEpochIso: '2026-10-06T00:00:00.000Z',
      expiresAt: '2026-10-06T03:00:00.000Z',
      resources: {
        orders: orders.map((order) => ({ id: order.id, version: order.version })),
        vehicles: vehicles.map((vehicle) => ({
          id: vehicle.id,
          updatedAt: vehicle.updatedAt.toISOString(),
          vehicleTypeUpdatedAt: vehicle.vehicleTypeRecord.updatedAt.toISOString(),
        })),
        drivers: drivers.map((driver) => ({
          id: driver.id,
          updatedAt: driver.updatedAt.toISOString(),
        })),
      },
      result,
    };

    const internals = service as unknown as {
      buildPlannedAutomaticTrips: (
        p: unknown,
        o: unknown[],
        v: unknown[],
        d: unknown[],
      ) => Array<{
        vehicleId: string;
        driverId: string;
        orderIds: string[];
        cargoUnitIds: string[];
        relayLegIndex?: number;
      }>;
    };

    const planned = internals.buildPlannedAutomaticTrips(
      proposal,
      orders,
      vehicles,
      drivers,
    );
    expect(planned).toHaveLength(2);
    expect(new Set(planned.map((t) => t.vehicleId))).toEqual(
      new Set(['v-hn', 'v-hub']),
    );
    expect(new Set(planned.flatMap((t) => t.cargoUnitIds))).toEqual(
      new Set(['pkg-1-a', 'pkg-1-b', 'pkg-2-a', 'pkg-2-b']),
    );

    // Negative check: if outbound relay leg drops pkg-1-b, buildPlannedAutomaticTrips must reject
    const brokenResult = JSON.parse(JSON.stringify(result));
    const outboundRoute = brokenResult.routes.find((r: { vehicle_id: string }) =>
      r.vehicle_id.startsWith('v-hub'),
    );
    for (const stop of outboundRoute.stops) {
      if (stop.order_id === 'ord-1') {
        stop.items_loaded = stop.items_loaded.filter((id: string) => id !== 'pkg-1-b');
        stop.items_unloaded = stop.items_unloaded.filter((id: string) => id !== 'pkg-1-b');
      }
    }
    expect(() =>
      internals.buildPlannedAutomaticTrips(
        { ...proposal, result: brokenResult },
        orders,
        vehicles,
        drivers,
      ),
    ).toThrow(BadRequestException);
  });
});
