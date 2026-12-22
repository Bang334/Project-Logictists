import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Principal } from '../../src/auth/access';
import { canPlanDriver, canReuseHubVehicle } from '../../src/hub/hub-planning';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

describe('Hub vehicle turnaround', () => {
  const start = new Date('2099-12-23T06:00:00+07:00');
  const trip = {
    status: 'DISPATCHED' as const, actualStartTime: null,
    plannedEndTime: new Date('2099-12-22T22:00:00+07:00'),
    assignments: [{ status: 'ASSIGNED' }],
    stops: [{ stopType: 'DEPOT_END' as const, locationId: 'A' }],
  };
  it('accepts exactly eight hours at the same depot, but not 7h59', () => {
    expect(canReuseHubVehicle('A', [trip], start)).toBe(true);
    expect(canReuseHubVehicle('A', [trip], new Date(+start - 60000))).toBe(false);
    expect(canReuseHubVehicle('A', [{ ...trip, assignments: [{ status: 'ACCEPTED' }] }], start)).toBe(true);
  });
  it('blocks uncertain returns, a different depot, active trips and immediate use', () => {
    expect(canReuseHubVehicle('B', [trip], start)).toBe(false);
    expect(canReuseHubVehicle('A', [{ ...trip, stops: [] }], start)).toBe(false);
    expect(canReuseHubVehicle('A', [trip, { ...trip, status: 'IN_PROGRESS' }], start)).toBe(false);
    expect(canReuseHubVehicle('A', [{ ...trip, actualStartTime: new Date() }], start)).toBe(false);
    expect(canReuseHubVehicle('A', [trip])).toBe(false);
  });
  it('keeps the previous no-departure rule when all drivers declined', () => {
    expect(canReuseHubVehicle('B', [{ ...trip, assignments: [{ status: 'REJECTED' }] }], start)).toBe(true);
  });

  it('requires a unique return matching the on-duty driver’s shift location', () => {
    const assignment = { trip: { id: 'running', stops: [{ stopType: 'DEPOT_END' as const, latitude: 11, longitude: 106 }] } };
    const shift = { readyAt: new Date(+start - 86400000), readyLatitude: 11, readyLongitude: 106 };
    const driver = { status: 'ON_DUTY' as const, assignments: [assignment], shifts: [shift] };
    expect(canPlanDriver(driver, start)).toBe(true);
    expect(canPlanDriver({ ...driver, shifts: [{ ...shift, readyLongitude: 105 }] }, start)).toBe(false);
    expect(canPlanDriver({ ...driver, assignments: [] }, start)).toBe(false);
    expect(canPlanDriver({ ...driver, assignments: [assignment, assignment] }, start)).toBe(false);
  });
});

describe('VehiclesService vehicle types', () => {
  const prisma = {
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    vehicle: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    vehicleType: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
    },
    location: { findUnique: jest.fn() },
  };
  const admin: Principal = {
    id: 'user-1',
    username: 'admin',
    fullName: 'Admin',
    sessionId: 'session-1',
    grants: [
      {
        role: 'ADMIN',
        scopeType: 'COMPANY',
        branchId: null,
        permissions: ['vehicles.read', 'vehicles.manage'],
      },
    ],
  };
  let service: VehiclesService;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation(callback => callback(prisma));
    const moduleRef = await Test.createTestingModule({
      providers: [
        VehiclesService,
        { provide: PrismaService, useValue: prisma },
      ],
    }).compile();
    service = moduleRef.get(VehiclesService);
  });

  it('returns the type as the source of the backward-compatible flat capability fields', async () => {
    prisma.vehicle.findMany.mockResolvedValue([
      {
        id: 'vehicle-1',
        plateNumber: '51A-000.01',
        vehicleTypeId: 'type-1',
        payloadCapacityKg: 999,
        vehicleTypeRecord: {
          id: 'type-1',
          name: 'Xe 2 tấn',
          payloadCapacityKg: 2000,
          volumeCapacityM3: 12,
          lengthCm: 420,
          widthCm: 200,
          heightCm: 210,
          fuelConsumptionLitersPer100Km: 12,
          loadFuelSurchargePercentAtFullPayload: 15,
          fixedOperatingCostPerTrip: 100000,
        },
      },
    ]);

    const [vehicle] = await service.findAll(admin);

    expect(vehicle).toMatchObject({
      vehicleTypeId: 'type-1',
      vehicleType: 'Xe 2 tấn',
      payloadCapacityKg: 2000,
      volumeCapacityM3: 12,
      lengthCm: 420,
    });
  });

  it('lists only active types in stable capacity/name order', async () => {
    prisma.vehicleType.findMany.mockResolvedValue([]);

    await service.findTypes();

    expect(prisma.vehicleType.findMany).toHaveBeenCalledWith({
      where: { active: true },
      orderBy: [{ payloadCapacityKg: 'asc' }, { name: 'asc' }],
    });
  });

  it('forecasts the final depot without overwriting current presence or allowing immediate use', async () => {
    const start = new Date('2099-12-24T06:00:00+07:00');
    const location = { id: 'end', active: true, type: 'CENTRAL_WAREHOUSE', managingBranchId: 'branch',
      managingBranch: { active: true }, latitude: 11, longitude: 106 };
    const trip = { id: 'trip', status: 'IN_PROGRESS', actualStartTime: new Date(),
      plannedEndTime: new Date(+start - 8 * 3600000), assignments: [{ status: 'ACCEPTED' }],
      stops: [{ stopType: 'DEPOT_END', locationId: 'end', location }] };
    const vehicle = { id: 'moving', status: 'ON_TRIP', homeBranchId: 'branch',
      warehousePresenceLocationId: 'intermediate', trips: [trip],
      vehicleTypeRecord: { heightCm: 220, widthCm: 200, rearDoorHeightMm: 2100, rearDoorWidthMm: 1900 } };
    prisma.vehicle.findMany.mockResolvedValue([vehicle]);
    const available = (at?: Date) => service.getAvailable(admin, 'ALL', true, undefined, undefined, at?.toISOString());
    expect(await available()).toEqual([]);
    expect(await available(new Date(+start - 60000))).toEqual([]);
    expect(await available(start)).toMatchObject([{ warehousePresenceLocationId: 'intermediate', planningDepotLocation: { id: 'end' } }]);
    location.managingBranchId = 'other';
    expect(await available(start)).toEqual([]);
    trip.stops = [];
    expect(await available(start)).toEqual([]);
  });

  it('keeps eligible hub vehicles when other available vehicles lack a check-in or valid rear doors', async () => {
    const vehicle = {
      id: 'ready', homeBranchId: 'branch', warehousePresenceLocationId: 'depot', warehousePresentSince: new Date(),
      currentLatitude: 11, currentLongitude: 106,
      homeDepotLocation: { id: 'registered-depot' },
      warehousePresenceLocation: {
        id: 'depot', active: true, type: 'CENTRAL_WAREHOUSE', managingBranchId: 'branch',
        managingBranch: { active: true }, latitude: 11, longitude: 106,
      },
      hubUseApprovals: [],
      vehicleTypeRecord: { heightCm: 220, widthCm: 200, rearDoorHeightMm: 2100, rearDoorWidthMm: 1900 },
    };
    prisma.vehicle.findMany.mockResolvedValue([
      { ...vehicle, id: 'gps-only', warehousePresenceLocationId: null, warehousePresentSince: null },
      { ...vehicle, id: 'away', currentLatitude: 11.01 },
      { ...vehicle, id: 'missing-door', vehicleTypeRecord: { ...vehicle.vehicleTypeRecord, rearDoorHeightMm: null } },
      { ...vehicle, id: 'invalid-door', vehicleTypeRecord: { ...vehicle.vehicleTypeRecord, rearDoorWidthMm: 2100 } },
      vehicle,
    ]);

    expect((await service.getAvailable(admin, 'branch', true)).map(item => item.id)).toEqual(['ready']);
    expect(prisma.vehicle.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({
      warehousePresenceLocation: expect.objectContaining({ managingBranchId: { equals: 'branch' } }),
      trips: { none: { status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } },
    }) }));
    expect(await service.getAvailable(admin, 'ALL', true)).toHaveLength(1);
    const allWhere = prisma.vehicle.findMany.mock.calls.at(-1)?.[0]?.where;
    expect(allWhere).not.toHaveProperty('OR');
    expect(allWhere?.homeBranch).toEqual({ active: true });
    expect(allWhere?.warehousePresenceLocation).not.toHaveProperty('managingBranchId');
    expect(await service.getAvailable(admin, 'branch')).toHaveLength(5);
    const start = '2099-12-23T06:00:00+07:00';
    await service.getAvailable(admin, 'branch', true, undefined, undefined, start);
    expect(prisma.vehicle.findMany).toHaveBeenLastCalledWith(expect.objectContaining({ where: expect.objectContaining({
      OR: [expect.objectContaining({ trips: { none: { OR: [
        { status: 'IN_PROGRESS' },
        { status: 'DISPATCHED', OR: expect.arrayContaining([
          { plannedEndTime: { gt: new Date(start) } },
          { actualStartTime: { not: null } },
          { assignments: { some: { status: { notIn: ['REJECTED', 'CANCELLED'] } } },
            plannedEndTime: { gt: new Date('2099-12-22T22:00:00+07:00') } },
        ]) },
      ] } } }), expect.objectContaining({ status: 'ON_TRIP' })],
    }) }));
    await expect(service.getAvailable(admin, 'branch', true, undefined, undefined, '2099-12-23')).rejects.toThrow();
    await expect(service.getAvailable(admin, 'branch', true, start, undefined, start)).rejects.toThrow();
  });

  it('rejects changing a vehicle to an inactive or missing type', async () => {
    prisma.vehicle.findUnique.mockResolvedValue({
      id: 'vehicle-1',
      homeBranchId: 'branch-1',
      homeDepotLocationId: null,
      updatedAt: new Date('2026-10-17T00:00:00Z'),
    });
    prisma.vehicleType.findFirst.mockResolvedValue(null);

    await expect(
      service.update('vehicle-1', { vehicleTypeId: 'type-disabled', expectedUpdatedAt: '2026-10-17T00:00:00Z' }, admin),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.vehicle.update).not.toHaveBeenCalled();
  });
});
