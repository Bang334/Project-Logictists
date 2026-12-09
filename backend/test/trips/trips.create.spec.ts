import { BadRequestException } from '@nestjs/common';
import { LocationType, Role, VehicleStatus } from '@prisma/client';
import { TripsService } from '../../src/trips/trips.service';

describe('TripsService.create', () => {
  it('rejects a vehicle without an assigned home depot when planning', async () => {
    const prisma = {
      processedCommand: { findUnique: jest.fn().mockResolvedValue(null) },
      vehicle: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'vehicle-1',
          plateNumber: '51A-00001',
          status: VehicleStatus.AVAILABLE,
          homeBranchId: 'branch-1',
          homeDepotLocationId: null,
          homeDepotLocation: null,
          homeBranch: {
            id: 'branch-1',
            latitude: 10.7,
            longitude: 106.6,
          },
        }),
      },
    };
    const service = new TripsService(prisma as never, {} as never, {} as never, { tripInputs: jest.fn() } as never);

    await expect(
      service.create(
        {
          idempotencyKey: '0e0b449b-aaaf-41a5-aec2-ab270f247a86',
          vehicleId: 'vehicle-1',
          driverId: 'driver-1',
          plannedStartTime: '2026-10-04T01:00:00.000Z',
          plannedEndTime: '2026-10-04T03:00:00.000Z',
          startLocation: { address: 'Start', latitude: 10.7, longitude: 106.6 },
          endLocation: { address: 'End', latitude: 10.8, longitude: 106.7 },
          orderIds: ['order-1'],
        },
        { id: 'user-1', username: 'dispatcher', fullName: 'Dispatcher', sessionId: 'session', branchId: 'branch-1', role: Role.DISPATCHER, grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch-1', permissions: ['trips.read', 'trips.plan', 'trips.approve'] }] },
      ),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.create(
        {
          idempotencyKey: '0e0b449b-aaaf-41a5-aec2-ab270f247a86',
          vehicleId: 'vehicle-1',
          driverId: 'driver-1',
          plannedStartTime: '2026-10-04T01:00:00.000Z',
          plannedEndTime: '2026-10-04T03:00:00.000Z',
          startLocation: { address: 'Start', latitude: 10.7, longitude: 106.6 },
          endLocation: { address: 'End', latitude: 10.8, longitude: 106.7 },
          orderIds: ['order-1'],
        },
        { id: 'user-1', username: 'dispatcher', fullName: 'Dispatcher', sessionId: 'session', branchId: 'branch-1', role: Role.DISPATCHER, grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH', branchId: 'branch-1', permissions: ['trips.read', 'trips.plan', 'trips.approve'] }] },
      ),
    ).rejects.toThrow('chưa được gán kho đỗ');
  });

  it('rejects driver whose license expires before plannedEndTime or lacks class for heavy truck', async () => {
    const vehicleMock = {
      id: 'vehicle-1',
      plateNumber: '51A-00001',
      status: VehicleStatus.AVAILABLE,
      homeBranchId: 'branch-1',
      homeDepotLocationId: 'depot-1',
      homeDepotLocation: {
        id: 'depot-1',
        code: 'KHO-TT',
        name: 'Kho trung tâm',
        type: LocationType.CENTRAL_WAREHOUSE,
        managingBranchId: 'branch-1',
        latitude: 10.7,
        longitude: 106.6,
        active: true,
      },
      homeBranch: { id: 'branch-1', latitude: 10.7, longitude: 106.6 },
      vehicleTypeRecord: { name: 'Xe tải 5 tấn', payloadCapacityKg: 5000 },
    };
    const prisma = {
      processedCommand: { findUnique: jest.fn().mockResolvedValue(null) },
      vehicle: { findFirst: jest.fn().mockResolvedValue(vehicleMock) },
      trip: { findFirst: jest.fn().mockResolvedValue(null) },
      driver: {
        findFirst: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'driver-exp',
            fullName: 'Tài xế Sắp Hết Hạn',
            licenseClass: 'C',
            licenseExpiry: new Date('2098-12-31T00:00:00.000Z'),
          })
          .mockResolvedValueOnce({
            id: 'driver-b2',
            fullName: 'Tài xế B2',
            licenseClass: 'B2',
            licenseExpiry: new Date('2099-12-31T00:00:00.000Z'),
          }),
      },
    };
    const service = new TripsService(prisma as never, {} as never, {} as never, { tripInputs: jest.fn() } as never);
    const user = { id: 'user-1', username: 'dispatcher', fullName: 'Dispatcher', sessionId: 'session', branchId: 'branch-1', role: Role.DISPATCHER, grants: [{ role: 'TRANSPORT_DISPATCHER' as const, scopeType: 'BRANCH' as const, branchId: 'branch-1', permissions: ['trips.read', 'trips.plan', 'trips.publish'] }] };
    const dto = {
      idempotencyKey: '0e0b449b-aaaf-41a5-aec2-ab270f247a87',
      vehicleId: 'vehicle-1',
      driverId: 'driver-1',
      plannedStartTime: '2099-01-01T00:00:00.000Z',
      plannedEndTime: '2099-01-01T04:00:00.000Z',
      startLocation: { address: 'Start', latitude: 10.7, longitude: 106.6 },
      endLocation: { address: 'End', latitude: 10.8, longitude: 106.7 },
      orderIds: ['order-1'],
    };

    await expect(service.create(dto, user)).rejects.toThrow('hết hạn trước khi kết thúc chuyến');
    await expect(service.create({ ...dto, idempotencyKey: '0e0b449b-aaaf-41a5-aec2-ab270f247a88' }, user)).rejects.toThrow('không đủ điều kiện điều khiển');
  });
});
