import { randomUUID } from 'crypto';
import { PERMISSIONS, Principal } from '../../src/auth/access';
import { DriversService } from '../../src/drivers/drivers.service';
import { EventsGateway } from '../../src/events/events.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';

const target = process.env.TEST_DATABASE_URL;
const postgres = target ? describe : describe.skip;

postgres('manual driver shift approval on PostgreSQL', () => {
  let db: PrismaService;
  const principal = (id: string, branchId: string, role: string): Principal => ({
    id, username: id, fullName: role, sessionId: id, selectedBranchId: branchId,
    grants: [{ role, scopeType: 'COMPANY', branchId: null, permissions: [...PERMISSIONS] }],
  });
  beforeAll(() => {
    if (!target || !new URL(target).pathname.includes('test') || target === process.env.DATABASE_URL) {
      throw new Error('Use a disposable TEST_DATABASE_URL');
    }
    process.env.DATABASE_URL = target;
    db = new PrismaService();
  });
  afterAll(() => db?.$disconnect());

  it('creates one missing shift through concurrent approval, preserves existing hours and blocks other branches', async () => {
    const run = randomUUID().slice(0, 8);
    const region = await db.region.upsert({
      where: { code: 'SOUTH' }, update: {}, create: { code: 'SOUTH', name: 'South' },
    });
    const branch = await db.branch.upsert({
      where: { code: 'BRANCH-SGN' }, update: {},
      create: { code: 'BRANCH-SGN', name: 'QA', address: 'QA', latitude: 10, longitude: 106, regionId: region.id },
    });
    const warehouse = await db.location.create({ data: {
      code: run, name: run, type: 'CENTRAL_WAREHOUSE', address: 'QA', latitude: 10, longitude: 106,
      managingBranchId: branch.id, provinceCode: 'SG',
    } });
    const createUser = (name: string, role: 'DRIVER' | 'STAFF') => db.user.create({ data: {
      username: `${run}-${name}`, fullName: name, role, password: 'fixture-only', branchId: branch.id,
    } });
    const [planner, lead, driverUser] = await Promise.all([
      createUser('planner', 'STAFF'), createUser('lead', 'STAFF'), createUser('driver', 'DRIVER'),
    ]);
    const role = await db.accessRole.upsert({
      where: { code: 'DRIVER' }, update: {}, create: { code: 'DRIVER', name: 'Driver' },
    });
    for (const code of ['driver.assignments.read', 'driver.assignments.respond', 'driver.trips.execute']) {
      const permission = await db.permission.upsert({ where: { code }, update: {}, create: { code, description: code } });
      await db.rolePermission.upsert({
        where: { roleId_permissionId: { roleId: role.id, permissionId: permission.id } },
        update: {}, create: { roleId: role.id, permissionId: permission.id },
      });
    }
    await db.userRoleScope.create({ data: { roleId: role.id, userId: driverUser.id, branchId: branch.id, scopeType: 'BRANCH' } });
    const employee = await db.employee.create({ data: {
      employeeCode: run, fullName: 'QA', branchId: branch.id, joinedOn: new Date('2026-01-01'), userId: driverUser.id,
    } });
    const driver = await db.driver.create({ data: {
      fullName: 'QA', citizenId: run, licenseClass: 'C', licenseNumber: run, phone: '0900000000',
      licenseExpiry: new Date('2035-01-01'), homeBranchId: branch.id, homeLocationId: warehouse.id,
      employeeId: employee.id, userId: driverUser.id,
    } });
    const startsAt = '2031-01-01T13:00:00Z';
    const boundary = new Date('2031-01-01T15:00:00Z');
    const endsAt = '2031-01-01T17:00:00Z';
    await db.driverShift.create({ data: {
      driverId: driver.id, startsAt: new Date(startsAt), endsAt: boundary,
      readyAt: new Date(startsAt), readyAddress: warehouse.address, readyLatitude: 10, readyLongitude: 106,
      recordedById: lead.id, reason: 'Existing hours',
    } });
    const service = new DriversService(db, {} as EventsGateway);
    const transport = principal(planner.id, branch.id, 'ADMIN');
    const approver = principal(lead.id, branch.id, 'ADMIN');
    const decision = { branchId: branch.id, decision: 'APPROVED' as const, readyAtWarehouse: true };
    await expect(service.manualPlanning(transport, branch.id, warehouse.id, startsAt, endsAt))
      .resolves.toContainEqual(expect.objectContaining({ id: driver.id, eligibility: 'NEEDS_SHIFT' }));
    const request = await service.requestManualShift(transport, {
      branchId: branch.id, warehouseId: warehouse.id, driverId: driver.id, startsAt, endsAt, reason: 'QA supplementary shift',
    }, randomUUID());
    const retiredRole = { ...transport, grants: [{ role: 'TRANSPORT_DISPATCHER', scopeType: 'BRANCH' as const, branchId: branch.id, permissions: [...PERMISSIONS] }] };
    await expect(service.decideManualShift(retiredRole, request.id, decision, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(service.decideManualShift(principal(lead.id, randomUUID(), 'ADMIN'),
      request.id, decision, randomUUID())).rejects.toMatchObject({ status: 403 });
    const keys = [randomUUID(), randomUUID()];
    const results = await Promise.allSettled(keys.map(key => service.decideManualShift(approver, request.id, decision, key)));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = results.findIndex(result => result.status === 'fulfilled');
    await expect(service.decideManualShift(approver, request.id, decision, keys[winner]))
      .resolves.toEqual({ id: request.id, status: 'APPROVED' });
    const shifts = await db.driverShift.findMany({ where: { driverId: driver.id }, orderBy: { startsAt: 'asc' } });
    expect(shifts).toHaveLength(2);
    expect(shifts[1]).toMatchObject({ startsAt: boundary, endsAt: new Date(endsAt), readyAt: null, recordedById: lead.id });
    await expect(service.manualPlanning(transport, branch.id, warehouse.id, startsAt, endsAt))
      .resolves.toContainEqual(expect.objectContaining({ id: driver.id, eligibility: 'COVERED' }));
  }, 30000);
});
