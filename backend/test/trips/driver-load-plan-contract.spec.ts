import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { LoadValidationStatus, Role, TripStatus } from '@prisma/client';
import { Principal } from '../../src/auth/access';
import { DriverMobileService } from '../../src/driver-mobile/driver-mobile.service';
import { TripsService } from '../../src/trips/trips.service';

describe('Published LoadPlan & routeGeometry contract for Driver', () => {
  const driverPrincipal: Principal = {
    id: 'user-driver-1',
    username: 'driver1',
    fullName: 'Driver One',
    sessionId: 'session-driver-1',
    role: Role.DRIVER,
    branchId: 'branch-1',
    grants: [
      {
        role: 'DRIVER',
        scopeType: 'BRANCH',
        branchId: 'branch-1',
        permissions: [
          'driver.profile.read',
          'driver.assignments.read',
          'driver.assignments.respond',
        ],
      },
    ],
  };

  const dispatcherPrincipal: Principal = {
    id: 'user-disp-1',
    username: 'disp1',
    fullName: 'Dispatcher One',
    sessionId: 'session-disp-1',
    role: Role.DISPATCHER,
    branchId: 'branch-1',
    grants: [
      {
        role: 'TRANSPORT_DISPATCHER',
        scopeType: 'BRANCH',
        branchId: 'branch-1',
        permissions: ['trips.read', 'trips.plan', 'trips.publish'],
      },
    ],
  };

  describe('TripsService.getLoadPlan', () => {
    const validLoadPlan = {
      id: 'lp-rev-2',
      tripId: 'trip-1',
      revision: 2,
      validationStatus: LoadValidationStatus.VALID,
      validatorVersion: 'spatial-demo-stacking-v1',
      steps: [],
    };

    const makePrisma = (overrides?: {
      tripStatus?: TripStatus | null;
      assignmentStatus?: string | null;
      driverLinked?: boolean;
    }) => {
      const tripStatus =
        overrides && 'tripStatus' in overrides
          ? overrides.tripStatus
          : TripStatus.DISPATCHED;
      const assignmentStatus =
        overrides && 'assignmentStatus' in overrides
          ? overrides.assignmentStatus
          : 'ASSIGNED';
      const driverLinked = overrides?.driverLinked ?? true;

      const db = {
        driver: {
          findUnique: jest.fn().mockResolvedValue(
            driverLinked
              ? { id: 'driver-1', homeBranchId: 'branch-1' }
              : null,
          ),
        },
        trip: {
          findUnique: jest.fn().mockResolvedValue(
            tripStatus
              ? { id: 'trip-1', tripNumber: 'TRIP-1', status: tripStatus }
              : null,
          ),
          findFirst: jest.fn().mockResolvedValue(
            tripStatus
              ? {
                  id: 'trip-1',
                  tripNumber: 'TRIP-1',
                  status: tripStatus,
                  managingBranchId: 'branch-1',
                  vehicle: {
                    homeBranchId: 'branch-1',
                    homeBranch: { id: 'branch-1' },
                    vehicleTypeRecord: {
                      name: 'Truck 2.5T',
                      payloadCapacityKg: 2500,
                      volumeCapacityM3: 15,
                      lengthCm: 420,
                      widthCm: 185,
                      heightCm: 190,
                    },
                  },
                  assignments: [],
                  stops: [],
                }
              : null,
          ),
        },
        driverAssignment: {
          findFirst: jest.fn().mockImplementation(
            ({ where }: { where: { status?: { in?: string[] } } }) => {
              if (
                assignmentStatus &&
                where.status?.in?.includes(assignmentStatus)
              ) {
                return Promise.resolve({ id: 'assign-1' });
              }
              return Promise.resolve(null);
            },
          ),
        },
        loadPlan: {
          findFirst: jest.fn().mockResolvedValue(validLoadPlan),
        },
      };

      return {
        ...db,
        $transaction: jest.fn(
          (cb: (client: typeof db) => Promise<unknown>) => cb(db),
        ),
      };
    };

    it('allows an ASSIGNED or ACCEPTED driver to read the latest VALID LoadPlan of a DISPATCHED trip', async () => {
      const prisma = makePrisma({
        tripStatus: TripStatus.DISPATCHED,
        assignmentStatus: 'ASSIGNED',
      });
      const service = new TripsService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const result = await service.getLoadPlan('trip-1', driverPrincipal);

      expect(result).toEqual(validLoadPlan);
      expect(prisma.trip.findFirst).not.toHaveBeenCalled();
      expect(prisma.loadPlan.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tripId: 'trip-1',
            validationStatus: LoadValidationStatus.VALID,
          },
          orderBy: { revision: 'desc' },
        }),
      );
    });

    it.each([TripStatus.DRAFT, TripStatus.PLANNED, TripStatus.CANCELLED])(
      'blocks an assigned driver from reading unpublished or cancelled trip LoadPlan (%s)',
      async (unpublishedStatus) => {
        const prisma = makePrisma({
          tripStatus: unpublishedStatus,
          assignmentStatus: 'ASSIGNED',
        });
        const service = new TripsService(
          prisma as never,
          {} as never,
          {} as never,
          {} as never,
        );

        await expect(
          service.getLoadPlan('trip-1', driverPrincipal),
        ).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.loadPlan.findFirst).not.toHaveBeenCalled();
      },
    );

    it('blocks a driver whose assignment was REJECTED or belongs to another driver', async () => {
      const prisma = makePrisma({
        tripStatus: TripStatus.DISPATCHED,
        assignmentStatus: 'REJECTED',
      });
      const service = new TripsService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(
        service.getLoadPlan('trip-1', driverPrincipal),
      ).rejects.toBeInstanceOf(ForbiddenException);
      expect(prisma.loadPlan.findFirst).not.toHaveBeenCalled();
    });

    it('returns 404 when the requested trip does not exist', async () => {
      const prisma = makePrisma({ tripStatus: null });
      const service = new TripsService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      await expect(
        service.getLoadPlan('missing-trip', driverPrincipal),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('keeps allowing branch dispatcher to inspect PLANNED draft LoadPlan before publish', async () => {
      const prisma = makePrisma({ tripStatus: TripStatus.PLANNED });
      const service = new TripsService(
        prisma as never,
        {} as never,
        {} as never,
        {} as never,
      );

      const result = await service.getLoadPlan('trip-1', dispatcherPrincipal);

      expect(result).toEqual(validLoadPlan);
      expect(prisma.trip.findFirst).toHaveBeenCalledTimes(1);
    });
  });

  describe('DriverMobileService.detail', () => {
    it('exposes published routeGeometry and latest VALID LoadPlan revision while sorting tasks by 3D handling order', async () => {
      const routeGeometry = JSON.stringify({
        type: 'LineString',
        coordinates: [
          [105.85, 21.03],
          [105.86, 21.04],
        ],
        waypoint_indices: [0, 1],
      });

      const tx = {
        driver: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'driver-1',
            fullName: 'Driver One',
            phone: '0900000000',
            homeBranchId: 'branch-1',
            homeBranch: { id: 'branch-1', code: 'HAN', name: 'Hà Nội' },
          }),
        },
        driverAssignment: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'assign-1',
            status: 'ACCEPTED',
            version: 2,
            offeredAt: new Date('2026-12-06T00:00:00.000Z'),
            respondedAt: new Date('2026-12-06T00:05:00.000Z'),
            rejectionReason: null,
            startTime: new Date('2026-12-06T01:00:00.000Z'),
            endTime: new Date('2026-12-06T05:00:00.000Z'),
            role: 'PRIMARY',
            trip: {
              id: 'trip-1',
              tripNumber: 'TRIP-1',
              status: TripStatus.IN_PROGRESS,
              version: 3,
              plannedStartTime: new Date('2026-12-06T01:00:00.000Z'),
              plannedEndTime: new Date('2026-12-06T05:00:00.000Z'),
              routeGeometry,
              vehicle: {
                id: 'veh-1',
                plateNumber: '29H-12345',
                model: 'Truck 2.5T',
              },
              stops: [
                {
                  id: 'stop-1',
                  sequence: 1,
                  stopType: 'DELIVERY',
                  status: 'PENDING',
                  skipReason: null,
                  hubLocationId: null,
                  hubLocation: null,
                  address: 'Kho nhận',
                  latitude: 21.04,
                  longitude: 105.86,
                  contactName: 'Kho',
                  contactPhone: '0900000001',
                  plannedArrivalTime: new Date('2026-12-06T02:00:00.000Z'),
                  plannedDepartureTime: new Date('2026-12-06T02:15:00.000Z'),
                  tasks: [
                    {
                      id: 'task-bottom',
                      action: 'UNLOAD',
                      plannedQuantity: 1,
                      actualQuantity: null,
                      deliveryResults: [],
                      orderStop: {
                        orderId: 'ord-1',
                        windowStart: null,
                        windowEnd: null,
                        windowBasis: null,
                      },
                      allocation: {
                        id: 'alloc-1',
                        tripId: 'trip-1',
                        package: {
                          id: 'pkg-bottom',
                          packageCode: 'PKG-BOTTOM',
                          status: 'LOADED',
                          custodyLocationId: null,
                          deliveryAttemptCount: 0,
                          lengthMm: 1000,
                          widthMm: 1000,
                          heightMm: 800,
                          weightG: 50000n,
                        },
                        orderItem: {
                          description: 'Kiện đáy',
                          order: { id: 'ord-1', orderNumber: 'ORD-1' },
                        },
                      },
                      order: { id: 'ord-1', orderNumber: 'ORD-1' },
                      package: null,
                    },
                    {
                      id: 'task-top',
                      action: 'UNLOAD',
                      plannedQuantity: 1,
                      actualQuantity: null,
                      deliveryResults: [],
                      orderStop: {
                        orderId: 'ord-1',
                        windowStart: null,
                        windowEnd: null,
                        windowBasis: null,
                      },
                      allocation: {
                        id: 'alloc-2',
                        tripId: 'trip-1',
                        package: {
                          id: 'pkg-top',
                          packageCode: 'PKG-TOP',
                          status: 'LOADED',
                          custodyLocationId: null,
                          deliveryAttemptCount: 0,
                          lengthMm: 1000,
                          widthMm: 1000,
                          heightMm: 600,
                          weightG: 10000n,
                        },
                        orderItem: {
                          description: 'Kiện tầng 2',
                          order: { id: 'ord-1', orderNumber: 'ORD-1' },
                        },
                      },
                      order: { id: 'ord-1', orderNumber: 'ORD-1' },
                      package: null,
                    },
                  ],
                },
              ],
            },
          }),
        },
        executionEvent: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        loadPlan: {
          findFirst: jest.fn().mockResolvedValue({
            id: 'lp-rev-2',
            revision: 2,
            validatorVersion: 'spatial-demo-stacking-v1',
            geometrySnapshot: {
              vehicleId: 'veh-1',
              lengthMm: 4200,
              widthMm: 1850,
              heightMm: 1900,
              doorPosition: 'REAR',
            },
            steps: [
              {
                stepNumber: 1,
                operationType: 'DELIVERY',
                stopTaskId: null,
                validationResult: {
                  unload_sequence: ['pkg-top', 'pkg-bottom'],
                },
                tasks: [
                  { id: 'task-bottom', packageId: 'pkg-bottom' },
                  { id: 'task-top', packageId: 'pkg-top' },
                ],
                placements: [
                  {
                    packageId: 'pkg-bottom',
                    xMm: 0,
                    yMm: 0,
                    zMm: 0,
                    orientation: 'DEFAULT',
                    effectiveLengthMm: 1000,
                    effectiveWidthMm: 1000,
                    effectiveHeightMm: 800,
                  },
                  {
                    packageId: 'pkg-top',
                    xMm: 0,
                    yMm: 0,
                    zMm: 800,
                    orientation: 'DEFAULT',
                    effectiveLengthMm: 1000,
                    effectiveWidthMm: 1000,
                    effectiveHeightMm: 600,
                  },
                ],
              },
            ],
          }),
        },
      };

      const prisma = {
        $transaction: jest.fn(
          (cb: (client: typeof tx) => Promise<unknown>) => cb(tx),
        ),
      };
      const auth = {
        authenticatePayload: jest.fn().mockResolvedValue(driverPrincipal),
      };

      const service = new DriverMobileService(prisma as never, auth as never);
      const detail = await service.detail(driverPrincipal, 'assign-1');

      expect(tx.loadPlan.findFirst).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            tripId: 'trip-1',
            validationStatus: LoadValidationStatus.VALID,
          },
          orderBy: { revision: 'desc' },
        }),
      );
      expect(detail.trip.routeGeometry).toBe(routeGeometry);
      expect(detail.trip.loadPlan).toEqual({
        id: 'lp-rev-2',
        revision: 2,
        validatorVersion: 'spatial-demo-stacking-v1',
        cargoBay: {
          lengthMm: 4200,
          widthMm: 1850,
          heightMm: 1900,
          doorPosition: 'REAR',
        },
        steps: [
          {
            stepNumber: 1,
            operationType: 'DELIVERY',
            taskIds: ['task-bottom', 'task-top'],
            placements: [
              expect.objectContaining({ packageId: 'pkg-bottom', zMm: 0 }),
              expect.objectContaining({ packageId: 'pkg-top', zMm: 800 }),
            ],
          },
        ],
      });
      // Top package must be unloaded before bottom supporting package
      expect(detail.trip.stops[0].tasks.map((t) => t.id)).toEqual([
        'task-top',
        'task-bottom',
      ]);
    });
  });
});
