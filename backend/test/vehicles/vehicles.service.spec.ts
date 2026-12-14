import { Test } from '@nestjs/testing';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../../src/prisma/prisma.service';
import { Principal } from '../../src/auth/access';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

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
