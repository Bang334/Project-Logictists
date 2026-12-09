import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { LoadValidationStatus, Role, TripStatus } from '@prisma/client';
import { Principal } from '../../src/auth/access';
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

});
