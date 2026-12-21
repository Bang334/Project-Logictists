import { ForbiddenException } from '@nestjs/common';
import { OrderStatus, PackageStatus, ReservationStatus, StopType, TripStatus } from '@prisma/client';
import { IdempotencyService } from '../../src/common/services/idempotency.service';
import { extractCandidateCostBreakdown } from '../../src/trips/optimizer-contract';
import { TripsService } from '../../src/trips/trips.service';
import { expandZoneCurfewsRelativeToEpoch } from '../../src/zones/geo.utils';
import type { Principal } from '../../src/auth/access';

describe('Backend bugfix regressions', () => {
  it('canonicalizes object keys in IdempotencyService.hashPayload', () => {
    const svc = new IdempotencyService({} as never);
    const h1 = svc.hashPayload({ b: 2, a: 1, nested: { z: 'x', y: 'w' } });
    const h2 = svc.hashPayload({ nested: { y: 'w', z: 'x' }, a: 1, b: 2 });
    expect(h1).toBe(h2);
  });

  it('does not leak sub-second epoch milliseconds in expandZoneCurfewsRelativeToEpoch', () => {
    const zone = {
      id: 'z-1',
      name: 'Zone 1',
      active: true,
      maxPayloadKg: 1000,
      polygon: [
        [
          [106.0, 10.0],
          [107.0, 10.0],
          [107.0, 11.0],
          [106.0, 11.0],
          [106.0, 10.0],
        ],
      ],
      curfewWindows: [{ startTime: '06:00', endTime: '09:00' }],
    };
    const epochClean = new Date('2026-11-25T00:00:00.000+07:00');
    const epochMs = new Date('2026-11-25T05:59:59.789+07:00');
    const resClean = expandZoneCurfewsRelativeToEpoch([zone], 10.5, 106.5, epochClean, 1, 'Asia/Ho_Chi_Minh');
    const resSubSec = expandZoneCurfewsRelativeToEpoch([zone], 10.5, 106.5, epochMs, 1, 'Asia/Ho_Chi_Minh');
    expect(resClean[0]).toEqual({ start_sec: 6 * 3600, end_sec: 9 * 3600, max_payload_kg: 1000 });
    expect(resSubSec[0]).toEqual({ start_sec: 0, end_sec: 3 * 3600, max_payload_kg: 1000 });
  });

  it('extracts tollCostVnd, overnightAllowanceVnd, and weightBalancePenaltyVnd in fallback and benchmark modes', () => {
    const fromRoutesOnly = extractCandidateCostBreakdown({
      routes: [
        {
          cost: {
            fuel_cost_vnd: 100_000,
            vehicle_fixed_cost_vnd: 50_000,
            driver_fixed_salary_allocation_vnd: 30_000,
            driver_trip_pay_vnd: 20_000,
            cargo_holding_cost_vnd: 5_000,
            late_delivery_penalty_vnd: 10_000,
            toll_cost_vnd: 35_000,
            overnight_allowance_vnd: 150_000,
            weight_balance_penalty_vnd: 8_000,
          },
        } as never,
      ],
    });
    expect(fromRoutesOnly).toEqual({
      fuelCostVnd: 100_000,
      vehicleFixedCostVnd: 50_000,
      driverCostVnd: 50_000,
      cargoHoldingCostVnd: 5_000,
      lateDeliveryPenaltyVnd: 10_000,
      tollCostVnd: 35_000,
      overnightAllowanceVnd: 150_000,
      weightBalancePenaltyVnd: 8_000,
    });
  });

  it('detachUnpickedOrders enforces homeBranchId scope, preserves shared stops, and cancels empty DISPATCHED trips', async () => {
    const otherBranchDispatcher: Principal = {
      id: 'disp-hn',
      username: 'disp_hn',
      fullName: 'Dispatcher HN',
      sessionId: 's1',
      role: 'ADMIN',
      branchId: 'branch-hn',
      selectedBranchId: 'branch-hn',
      grants: [
        {
          role: 'ADMIN',
          scopeType: 'COMPANY',
          branchId: null,
          permissions: ['trips.plan', 'trips.read'],
        },
      ],
    };
    const dadDispatcher: Principal = {
      ...otherBranchDispatcher,
      id: 'disp-dad',
      branchId: 'branch-dad',
      selectedBranchId: 'branch-dad',
      grants: [
        {
          role: 'ADMIN',
          scopeType: 'COMPANY',
          branchId: null,
          permissions: ['trips.plan', 'trips.read'],
        },
      ],
    };

    const stopUpdates: string[] = [];
    let reservationReleased = false;
    let finalTripUpdate: Record<string, unknown> | undefined;

    const makeTx = (sharedStop: boolean) => ({
      $queryRaw: jest.fn().mockResolvedValue([]),
      trip: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'trip-1',
          managingBranchId: null,
          version: 4,
          status: TripStatus.DISPATCHED,
          vehicle: { homeBranchId: 'branch-dad' },
          stops: [
            {
              id: 'stop-pick-1',
              stopType: StopType.PICKUP,
              status: 'PENDING',
              tasks: [
                {
                  orderId: 'ord-detach',
                  allocationId: 'alloc-1',
                  allocation: {
                    package: { id: 'pkg-1', status: PackageStatus.ALLOCATED },
                    orderItem: { orderId: 'ord-detach' },
                  },
                },
                ...(sharedStop
                  ? [
                      {
                        orderId: 'ord-keep',
                        allocationId: 'alloc-2',
                        allocation: {
                          package: { id: 'pkg-2', status: PackageStatus.ALLOCATED },
                          orderItem: { orderId: 'ord-keep' },
                        },
                      },
                    ]
                  : []),
              ],
            },
          ],
        }),
        update: jest.fn().mockImplementation(async (args) => {
          finalTripUpdate = args.data;
          return { id: 'trip-1', version: 5, status: args.data.status ?? TripStatus.DISPATCHED };
        }),
      },
      executionEvent: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      tripStop: {
        findFirst: jest.fn().mockResolvedValue(null),
        update: jest.fn().mockImplementation(async (args) => {
          stopUpdates.push(args.where.id);
          return {};
        }),
      },
      allocation: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'alloc-1',
            packageId: 'pkg-1',
            package: { id: 'pkg-1', status: PackageStatus.ALLOCATED },
            orderItem: { orderId: 'ord-detach' },
          },
        ]),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      package: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      order: {
        findUnique: jest.fn().mockResolvedValue({
          status: OrderStatus.ASSIGNED,
          items: [{ packages: [{ status: PackageStatus.READY, allocations: [] }] }],
        }),
        update: jest.fn().mockResolvedValue({}),
      },
      orderEvent: { create: jest.fn().mockResolvedValue({}) },
      resourceReservation: {
        updateMany: jest.fn().mockImplementation(async (args) => {
          if (args.data.status === ReservationStatus.RELEASED) reservationReleased = true;
          return { count: 2 };
        }),
      },
      driverAssignment: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });

    const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };

    // 1. Cross-branch dispatcher blocked even when managingBranchId is null
    const tx1 = makeTx(false);
    const svc1 = new TripsService(
      { $transaction: (cb: (client: typeof tx1) => unknown) => cb(tx1) } as never,
      {} as never,
      outbox as never,
      {} as never,
    );
    await expect(
      svc1.detachUnpickedOrders('trip-1', { orderIds: ['ord-detach'], expectedVersion: 4 }, otherBranchDispatcher),
    ).rejects.toBeInstanceOf(ForbiddenException);

    // 2. Shared stop is NOT skipped when another order remains on it
    const txShared = makeTx(true);
    const svcShared = new TripsService(
      { $transaction: (cb: (client: typeof txShared) => unknown) => cb(txShared) } as never,
      {} as never,
      outbox as never,
      {} as never,
    );
    await svcShared.detachUnpickedOrders('trip-1', { orderIds: ['ord-detach'], expectedVersion: 4 }, dadDispatcher);
    expect(stopUpdates).toEqual([]);
    expect(finalTripUpdate?.status).toBeUndefined();

    // 3. Single-order DISPATCHED trip skips stop, cancels empty trip, and releases reservations
    const txEmpty = makeTx(false);
    const svcEmpty = new TripsService(
      { $transaction: (cb: (client: typeof txEmpty) => unknown) => cb(txEmpty) } as never,
      {} as never,
      outbox as never,
      {} as never,
    );
    await svcEmpty.detachUnpickedOrders('trip-1', { orderIds: ['ord-detach'], expectedVersion: 4 }, dadDispatcher);
    expect(stopUpdates).toEqual(['stop-pick-1']);
    expect(reservationReleased).toBe(true);
    expect(finalTripUpdate).toMatchObject({ status: TripStatus.CANCELLED });
  });
});
