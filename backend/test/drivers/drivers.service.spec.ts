import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DriverStatus, LocationType } from '@prisma/client';
import { Principal } from '../../src/auth/access';
import { DriversService } from '../../src/drivers/drivers.service';
import { UpdateDriverDto } from '../../src/drivers/dto/update-driver.dto';
import { EventsGateway } from '../../src/events/events.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('DriversService & UpdateDriverDto compatibility', () => {
  const prisma = {
    $transaction: jest.fn(),
    $executeRaw: jest.fn(),
    $queryRaw: jest.fn(),
    driver: {
      findMany: jest.fn(),
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      update: jest.fn(),
    },
    location: { findUnique: jest.fn() },
    branch: { findFirst: jest.fn() },
    auditLog: { create: jest.fn() },
  };
  const events = { disconnectUser: jest.fn() };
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
        permissions: ['drivers.read', 'drivers.manage'],
      },
    ],
  };
  let service: DriversService;

  beforeEach(async () => {
    jest.clearAllMocks();
    prisma.$transaction.mockImplementation((callback) => callback(prisma));
    const moduleRef = await Test.createTestingModule({
      providers: [
        DriversService,
        { provide: PrismaService, useValue: prisma },
        { provide: EventsGateway, useValue: events },
      ],
    }).compile();
    service = moduleRef.get(DriversService);
  });

  it('accepts EditDriverModal home location and overnight fields under forbidNonWhitelisted', async () => {
    const pipe = new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    });
    const dto = await pipe.transform(
      {
        expectedUpdatedAt: '2026-12-11T08:00:00.000Z',
        homeLocationId: null,
        homeProvinceCode: null,
        strictHomeLocation: false,
        allowsOvernight: true,
      },
      { type: 'body', metatype: UpdateDriverDto },
    );
    expect(dto).toMatchObject({
      expectedUpdatedAt: '2026-12-11T08:00:00.000Z',
      homeLocationId: null,
      homeProvinceCode: null,
      strictHomeLocation: false,
      allowsOvernight: true,
    });
  });

  it('persists homeLocationId, inferred homeProvinceCode, strictHomeLocation, and allowsOvernight', async () => {
    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      homeBranchId: 'branch-1',
      status: DriverStatus.AVAILABLE,
      updatedAt: new Date('2026-12-11T08:00:00.000Z'),
      userId: null,
      employeeId: null,
    });
    prisma.location.findUnique.mockResolvedValue({
      id: 'loc-hub-1',
      type: LocationType.CENTRAL_WAREHOUSE,
      active: true,
      provinceCode: 'han',
    });
    prisma.driver.update.mockResolvedValue({
      id: 'drv-1',
      homeBranchId: 'branch-1',
      homeLocationId: 'loc-hub-1',
      homeProvinceCode: 'HAN',
      strictHomeLocation: true,
      allowsOvernight: true,
      updatedAt: new Date('2026-12-11T08:00:01.000Z'),
    });

    await service.update(
      'drv-1',
      {
        expectedUpdatedAt: '2026-12-11T08:00:00.000Z',
        homeLocationId: 'loc-hub-1',
        strictHomeLocation: true,
        allowsOvernight: true,
      },
      admin,
    );

    expect(prisma.driver.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          homeLocationId: 'loc-hub-1',
          homeProvinceCode: 'HAN',
          strictHomeLocation: true,
          allowsOvernight: true,
        }),
      }),
    );
  });

  it('rejects a non-warehouse homeLocationId', async () => {
    prisma.driver.findUnique.mockResolvedValue({
      id: 'drv-1',
      homeBranchId: 'branch-1',
      status: DriverStatus.AVAILABLE,
      updatedAt: new Date('2026-12-11T08:00:00.000Z'),
      userId: null,
      employeeId: null,
    });
    prisma.location.findUnique.mockResolvedValue({
      id: 'loc-store-1',
      type: LocationType.STORE,
      active: true,
      provinceCode: 'HAN',
    });

    await expect(
      service.update(
        'drv-1',
        {
          expectedUpdatedAt: '2026-12-11T08:00:00.000Z',
          homeLocationId: 'loc-store-1',
        },
        admin,
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.driver.update).not.toHaveBeenCalled();
  });
});
