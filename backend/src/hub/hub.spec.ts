import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Principal, grantAllows, planningOrderScope } from '../auth/access';
import { AuthService } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isHubOrder } from '../orders/hub-order-mode';
import { HubCommandService, hubJson, stableJson } from './hub-command.service';
import { assertHubPackingState, hubStopPlan } from './hub-packing';
import { warehouseFilter } from './hub-access';
import { validateReceiptItem } from './warehouses.service';
import { CreateHubOrderDto, ReceiptPackageDto } from './hub.dto';
import { assertHubVehicleAtDepot, hubVehicleGeometry } from './hub-planning';

const user: Principal = { id: 'u', username: 'u', fullName: 'U', sessionId: 's', grants: [] };

describe('hub warehouse authority', () => {
  const grant = { role: 'WAREHOUSE_OPERATOR', scopeType: 'LOCATION' as const, branchId: 'branch', locationId: 'warehouse', permissions: ['warehouses.read', 'warehouses.receive', 'warehouses.release', 'trips.plan', 'orders.write'] };
  it('limits warehouse operators to the assigned warehouse and approved capabilities', () => {
    expect(warehouseFilter({ ...user, grants: [grant] }, 'warehouses.receive')).toEqual({ OR: [{ id: 'warehouse', managingBranchId: 'branch' }] });
    expect(grantAllows(grant, 'trips.plan')).toBe(false);
    expect(grantAllows(grant, 'orders.write')).toBe(false);
    expect(() => warehouseFilter({ ...user, grants: [grant], selectedBranchId: 'foreign' }, 'warehouses.read')).toThrow(ForbiddenException);
    expect(() => warehouseFilter({ ...user, role: 'STAFF', locationId: 'warehouse' }, 'warehouses.read')).toThrow(ForbiddenException);
  });
  it('provides explicit network planning scope without expanding order edits', () => {
    expect(planningOrderScope('branch')).toEqual({ OR: [{ branchId: 'branch' }, { OR: [{ reviewStatus: { not: null } }, { orderNumber: { startsWith: 'HUB-' } }] }] });
  });
  it('recognizes unsubmitted hub drafts and reviewed imports without a transportMode column', () => {
    expect(isHubOrder({ orderNumber: 'HUB-DRAFT', reviewStatus: null })).toBe(true);
    expect(isHubOrder({ orderNumber: 'DEMO-001', reviewStatus: 'APPROVED' })).toBe(true);
    expect(isHubOrder({ orderNumber: 'ORD-001', reviewStatus: null })).toBe(false);
  });
});

describe('hub idempotent commands', () => {
  function setup() {
    const tx = { $queryRaw: jest.fn(), $executeRaw: jest.fn(), processedCommand: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn(), update: jest.fn() } };
    const prisma = { $transaction: jest.fn(async (run: (db: typeof tx) => Promise<unknown>) => run(tx)) };
    const auth = { authenticatePayload: jest.fn().mockResolvedValue(user) };
    const service = new HubCommandService(prisma as unknown as PrismaService, auth as unknown as AuthService);
    return { tx, auth, service };
  }
  it('reauthorizes before replay and does not rerun a completed mutation', async () => {
    const { tx, service } = setup();
    const payload = { id: 'order', version: 1 };
    const { createHash } = await import('crypto');
    tx.processedCommand.findUnique.mockResolvedValue({ requestHash: createHash('sha256').update(stableJson(payload)).digest('hex'), status: 'COMPLETED', result: { id: 'done' } });
    const write = jest.fn();
    const auth = jest.fn().mockRejectedValue(new ForbiddenException());
    await expect(service.run(user, 'UPDATE', 'abcdefghijklmnop', payload, auth, write)).rejects.toBeInstanceOf(ForbiddenException);
    expect(tx.processedCommand.findUnique).not.toHaveBeenCalled();
    auth.mockResolvedValue(undefined);
    await expect(service.run(user, 'UPDATE', 'abcdefghijklmnop', payload, auth, write)).resolves.toEqual({ id: 'done' });
    expect(write).not.toHaveBeenCalled();
  });
  it('rejects reused keys with changed payloads and requires a valid key', async () => {
    const { tx, service } = setup();
    tx.processedCommand.findUnique.mockResolvedValue({ requestHash: 'another-payload' });
    const authorize = jest.fn(), write = jest.fn();
    await expect(service.run(user, 'UPDATE', 'abcdefghijklmnop', { version: 2 }, authorize, write)).rejects.toBeInstanceOf(ConflictException);
    await expect(service.run(user, 'UPDATE', undefined, {}, authorize, write)).rejects.toBeInstanceOf(BadRequestException);
    expect(write).not.toHaveBeenCalled();
  });
  it('persists the command result with JSON-safe physical measurements', async () => {
    const { tx, service } = setup();
    const result = hubJson({ weightG: 500n, observedAt: new Date('2026-11-30T00:00:00Z') });
    await expect(service.run(user, 'RECEIVE', 'abcdefghijklmnop', { b: 1, a: 2 }, jest.fn(), jest.fn().mockResolvedValue(result))).resolves.toEqual(result);
    expect(tx.processedCommand.update).toHaveBeenCalledWith(expect.objectContaining({ data: { status: 'COMPLETED', result } }));
    expect(stableJson({ a: 1, nested: { y: 2, x: 3 } })).toBe(stableJson({ nested: { x: 3, y: 2 }, a: 1 }));
  });
});

describe('physical warehouse evidence', () => {
  const received: ReceiptPackageDto = { packageId: 'p', result: 'RECEIVED', condition: 'GOOD', measuredLengthMm: 100, measuredWidthMm: 100, measuredHeightMm: 100, measuredWeightG: '1000' };
  it('requires actual measurements before origin acceptance', () => {
    expect(() => validateReceiptItem(received, true)).not.toThrow();
    expect(() => validateReceiptItem({ ...received, measuredWeightG: undefined }, true)).toThrow(BadRequestException);
    expect(() => validateReceiptItem({ ...received, measuredHeightMm: undefined }, false)).toThrow(BadRequestException);
    expect(() => validateReceiptItem({ ...received, condition: 'DAMAGED' }, true)).toThrow(BadRequestException);
    expect(() => validateReceiptItem({ packageId: 'p', result: 'MISSING', discrepancyReason: 'Absent' }, false)).not.toThrow();
    expect(() => validateReceiptItem({ ...received, result: 'MISSING', discrepancyReason: 'Absent' }, false)).toThrow(BadRequestException);
  });
  it('validates nested inputs and explicit handling duration', async () => {
    const errors = await validate(plainToInstance(CreateHubOrderDto, { customerId: 'bad', items: [], sender: {}, recipient: {} }));
    expect(errors.map(e => e.property)).toEqual(expect.arrayContaining(['customerId', 'items', 'sender', 'recipient', 'pickupServiceDurationMinutes', 'deliveryServiceDurationMinutes']));
  });
  it('never infers current vehicle location from its home assignment', () => {
    const depot = { locationId: 'w', latitude: 11, longitude: 106 };
    const v = { homeDepotLocationId: 'w', currentLatitude: 11, currentLongitude: 106,
      warehousePresenceLocationId: null, warehousePresentSince: null };
    expect(() => assertHubVehicleAtDepot(v, depot)).toThrow(ConflictException);
    const confirmed = { ...v, warehousePresenceLocationId: depot.locationId, warehousePresentSince: new Date() };
    expect(() => assertHubVehicleAtDepot(confirmed, depot)).not.toThrow();
    expect(() => assertHubVehicleAtDepot({ ...confirmed, currentLatitude: 12 }, depot)).toThrow(ConflictException);
  });
  it('limits packing and lifting by the measured rear opening', () => {
    expect(hubVehicleGeometry({ heightCm: 250, widthCm: 200, rearDoorHeightMm: 2200, rearDoorWidthMm: 1800 })).toEqual({ height_cm: 220, door_width_cm: 180 });
    expect(() => hubVehicleGeometry({ heightCm: 250, widthCm: 200, rearDoorHeightMm: null, rearDoorWidthMm: 1800 })).toThrow(ConflictException);
  });
});

describe('approved packing state during hub operations', () => {
  const pkg = { id: 'p', lengthMm: 100, widthMm: 200, heightMm: 300, weightG: 1000n };
  const placement = { packageId: 'p', effectiveLengthMm: 200, effectiveWidthMm: 100, effectiveHeightMm: 300 };
  const validation = { placed_items: [{ item_id: 'p', weight_kg: 1 }] };
  it('accepts the planned rotation but rejects changed weight, shape and missing cargo', () => {
    expect(() => assertHubPackingState([placement], [pkg], validation)).not.toThrow();
    expect(() => assertHubPackingState([placement], [{ ...pkg, weightG: 1001n }], validation)).toThrow(ConflictException);
    expect(() => assertHubPackingState([placement], [{ ...pkg, heightMm: 301 }], validation)).toThrow(ConflictException);
    expect(() => assertHubPackingState([placement], [], validation)).toThrow(ConflictException);
  });
  it('blocks execution with stale approval, even when a geometry result exists', async () => {
    const tx = { loadPlan: { findFirst: jest.fn().mockResolvedValue({ validationStatus: 'VALID', sourceTripVersion: 1, steps: [] }) } };
    await expect(hubStopPlan(tx as unknown as Prisma.TransactionClient, { id: 'trip', approvedPlanVersion: 2 }, 'stop')).rejects.toBeInstanceOf(ConflictException);
  });
});
