import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthService } from '../../src/auth/auth.service';
import { ResourceAccess } from '../../src/auth/resource-access.service';
import { Principal } from '../../src/auth/access';
import { PrismaService } from '../../src/prisma/prisma.service';
import { OutboxService } from '../../src/common/services/outbox.service';
import { OrdersService } from '../../src/orders/orders.service';
import { HubCommandService } from '../../src/hub/hub-command.service';
import { WarehousesService } from '../../src/hub/warehouses.service';
import { HubOrdersService } from '../../src/hub/hub-orders.service';
import { MapboxService } from '../../src/mapbox/mapbox.service';
import { HubNetworkService } from '../../src/hub/hub-network.service';
import { HubOrderQueryDto, HubPageDto } from '../../src/hub/hub.dto';

// Provision this disposable database with the reviewed migrations before running.
// No fallback to the application URL, db push, reset, or changes to existing users.
const url = process.env.HUB_BACKEND_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;
suite('Hub commands: PostgreSQL transactions and concurrent receipts', () => {
  let db: PrismaClient, warehouse: WarehousesService, orders: HubOrdersService, network: HubNetworkService, auth: AuthService, actor: Principal;
  let sourceId: string, destinationId: string, branchId: string, customerId: string;
  beforeAll(async () => {
    if (!url) throw new Error('HUB_BACKEND_TEST_DATABASE_URL required');
    const parsed = new URL(url);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || !parsed.pathname.endsWith('_test') || url === process.env.DATABASE_URL) throw new Error('Only a separate disposable localhost *_test database is allowed');
    db = new PrismaClient({ datasources: { db: { url } } });
    await db.$connect();
    const role = await db.accessRole.findUniqueOrThrow({ where: { code: 'ADMIN' }, include: { permissions: { include: { permission: true } } } });
    if (['warehouses.read', 'warehouses.receive', 'warehouses.release'].some(code => !role.permissions.some(p => p.permission.code === code))) throw new Error('Apply hub_operational_permissions to the disposable test database first');
    const account = await db.user.create({ data: { username: 'hub-test-' + randomUUID(), fullName: 'Hub integration fixture', role: 'ADMIN', password: 'not-a-login-credential', roleScopes: { create: { roleId: role.id, scopeType: 'COMPANY' } } } });
    const session = await db.authSession.create({ data: { userId: account.id, expiresAt: new Date(Date.now() + 3600000) } });
    const prisma = db as unknown as PrismaService;
    auth = new AuthService(prisma, new JwtService(), new ConfigService({ JWT_SECRET: randomUUID() + randomUUID() }));
    actor = await auth.authenticatePayload({ sub: account.id, sid: session.id });
    const commands = new HubCommandService(prisma, auth);
    const outbox = new OutboxService(prisma);
    warehouse = new WarehousesService(prisma, commands, outbox);
    network = new HubNetworkService(prisma, commands);
    // These tests exercise receipts/cancellation; shared order-content creation is not invoked.
    orders = new HubOrdersService(prisma, commands, {} as OrdersService, outbox, {} as MapboxService, warehouse);
    const region = await db.region.upsert({ where: { code: 'SOUTH' }, update: {}, create: { code: 'SOUTH', name: 'Miền Nam' } });
    branchId = (await db.branch.upsert({ where: { code: 'BRANCH-SGN' }, update: {}, create: { code: 'BRANCH-SGN', regionId: region.id, name: 'Hub test branch', address: 'Fixture', latitude: 10, longitude: 106 } })).id;
    customerId = (await db.customer.create({ data: { code: 'HUB-' + randomUUID(), name: 'Hub test customer', phone: 'fixture-' + randomUUID(), branches: { create: { branchId } } } })).id;
    const locations = await Promise.all([0, 1].map(index => db.location.create({ data: { code: 'HUB-' + randomUUID(), provinceCode: 'SG', name: 'Warehouse fixture ' + index, type: 'CENTRAL_WAREHOUSE', managingBranchId: branchId, address: 'Fixture', latitude: 10 + index, longitude: 106 } })));
    [sourceId, destinationId] = locations.map(l => l.id);
  }, 30000);
  afterAll(async () => { await db?.$disconnect(); });

  it('updates receiving only at the assigned warehouse and records each status change once', async () => {
    const role = await db.accessRole.findUniqueOrThrow({ where: { code: 'WAREHOUSE_OPERATOR' } });
    const account = await db.user.create({ data: { username: 'receiving-test-' + randomUUID(), fullName: 'Warehouse fixture',
      password: 'not-a-login-credential', role: 'STAFF', branchId, locationId: sourceId, roleScopes: { create: {
        roleId: role.id, scopeType: 'LOCATION', branchId, locationId: sourceId,
      } } } });
    const session = await db.authSession.create({ data: { userId: account.id, expiresAt: new Date(Date.now() + 3600000) } });
    const employee = await auth.authenticatePayload({ sub: account.id, sid: session.id });
    const before = await warehouse.receivingStatus(employee, sourceId);
    expect(before.full).toBe(false);
    const body = { full: true, expectedUpdatedAt: before.updatedAt.toISOString() };
    await expect(warehouse.setReceivingStatus(actor, sourceId, body, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(warehouse.setReceivingStatus(employee, destinationId, body, randomUUID())).rejects.toMatchObject({ status: 403 });

    const keys = [randomUUID(), randomUUID()];
    const competing = await Promise.allSettled(keys.map(id => warehouse.setReceivingStatus(employee, sourceId, body, id)));
    expect(competing.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(competing.find(result => result.status === 'rejected')).toMatchObject({ reason: { status: 409 } });
    const current = await warehouse.receivingStatus(employee, sourceId);
    expect(current.full).toBe(true);
    const winningKey = keys[competing.findIndex(result => result.status === 'fulfilled')];
    await expect(warehouse.setReceivingStatus(employee, sourceId, body, winningKey))
      .resolves.toEqual({ full: true, updatedAt: current.updatedAt.toISOString() });
    await expect(warehouse.setReceivingStatus(employee, sourceId, { full: false, expectedUpdatedAt: current.updatedAt.toISOString() }, randomUUID()))
      .resolves.toMatchObject({ full: false });
    expect((await warehouse.receivingStatus(employee, sourceId)).full).toBe(false);
    expect(await db.auditLog.count({ where: { entityType: 'Location', entityId: sourceId, action: 'WAREHOUSE_UPDATED', actorUserId: employee.id } })).toBe(2);
    expect(await db.outboxEvent.count({ where: { aggregateType: 'Location', aggregateId: sourceId, eventType: 'WAREHOUSE_UPDATED' } })).toBe(2);
  });

  it('blocks a cross-region province edit through both the API and a direct SQL write', async () => {
    const before = await db.location.findUniqueOrThrow({ where: { id: sourceId } });
    await expect(network.setProvince(actor, sourceId, { provinceCode: 'LD', expectedUpdatedAt: before.updatedAt.toISOString() }, randomUUID())).rejects.toMatchObject({ status: 409 });
    await expect(db.$executeRaw`UPDATE locations SET "provinceCode"='LD' WHERE id=${sourceId}`).rejects.toBeDefined();
    expect((await db.location.findUniqueOrThrow({ where: { id: sourceId } })).provinceCode).toBe('SG');
  });

  it('commits only one concurrent route edit of the same version, preserving audit evidence', async () => {
    await warehouse.createRoute(actor, { sourceLocationId: sourceId, destinationLocationId: destinationId, effectiveFrom: new Date(Date.now() - 1000).toISOString() }, randomUUID());
    const route = await db.warehouseServiceRoute.findFirstOrThrow({ where: { sourceLocationId: sourceId, destinationLocationId: destinationId } });
    const results = await Promise.allSettled(['First reason', 'Second reason'].map(reason => warehouse.updateRoute(actor, route.id, { expectedUpdatedAt: route.updatedAt.toISOString(), active: false, reason }, randomUUID())));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    expect((await db.warehouseServiceRoute.findUniqueOrThrow({ where: { id: route.id } })).active).toBe(false);
    expect(await db.auditLog.count({ where: { entityType: 'WarehouseServiceRoute', entityId: route.id, action: 'ROUTE_EFFECTIVITY_UPDATED' } })).toBe(1);
  });

  it('allows only one concurrent active-branch assignment to the same region', async () => {
    const region = await db.region.create({ data: { code: 'HUB-' + randomUUID(), name: 'Isolated region fixture' } });
    const branches = await Promise.all([0, 1].map(index => db.branch.create({ data: { code: 'HUB-' + randomUUID(), name: 'Region assignment fixture ' + index, address: 'Fixture', latitude: 10, longitude: 106 } })));
    const outcomes = await Promise.allSettled(branches.map(branch => network.setRegion(actor, branch.id, { regionId: region.id, expectedUpdatedAt: branch.updatedAt.toISOString() }, randomUUID())));
    expect(outcomes.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(await db.branch.count({ where: { regionId: region.id, active: true } })).toBe(1);
    expect(await db.auditLog.count({ where: { entityType: 'Branch', entityId: { in: branches.map(b => b.id) }, action: 'HUB_BRANCH_REGION_UPDATED' } })).toBe(1);
  });

  async function fixture(packageCount = 1) {
    return db.$transaction(async tx => {
      const order = await tx.order.create({ data: { orderNumber: 'HUB-' + randomUUID(), branchId, customerId, status: 'CONFIRMED', packageDataStatus: 'COMPLETE', reviewStatus: 'APPROVED', submittedAt: new Date(), reviewedAt: new Date(), reviewedByUserId: actor.id, serviceConfirmedAt: new Date(),
        notes: 'READY private fixture note',
        stops: { create: (['PICKUP', 'DELIVERY'] as const).map((type, index) => ({ type, sequence: index + 1, locationId: index ? destinationId : sourceId, address: 'Legacy private fixture address', latitude: 10 + index, longitude: 106, contactName: 'READY private fixture name', contactPhone: '0900000001', contactEmail: 'ready-fixture@example.test', serviceDurationMinutes: 1 })) } } });
      const item = await tx.orderItem.create({ data: { orderId: order.id, description: 'Fixture package', quantity: packageCount, weightKg: 1, volumeM3: 0.001 } });
      const packages = await tx.package.createManyAndReturn({ data: Array.from({ length: packageCount }, () => ({
        orderId: order.id, orderItemId: item.id, packageCode: 'HUB-' + randomUUID(), status: 'DRAFT', cargoKind: 'STANDARD', allowUpperTier: true,
        lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 1000n, declaredLengthMm: 100, declaredWidthMm: 100, declaredHeightMm: 100,
        declaredWeightG: 1000n, measurementSource: 'CUSTOMER_DECLARED',
      })) });
      return { order, pkg: packages[0], packages };
    });
  }
  const measuredPackage = (packageId: string) => ({ packageId, result: 'RECEIVED', condition: 'GOOD', measuredLengthMm: 100,
    measuredWidthMm: 100, measuredHeightMm: 100, measuredWeightG: '1000' } as const);
  async function receipt(packageId: string) {
    const result = await warehouse.createReceipt(actor, sourceId, { receiptType: 'FROM_SHIPPER', items: [measuredPackage(packageId)] }, randomUUID());
    if (!result || typeof result !== 'object' || Array.isArray(result) || !('id' in result) || typeof result.id !== 'string') throw new Error('Receipt result contract invalid');
    return db.warehouseReceipt.findUniqueOrThrow({ where: { id: result.id } });
  }
  it('returns a contact-free planning summary across branch boundaries on both dispatch paths', async () => {
    const { order, pkg } = await fixture();
    const r = await receipt(pkg.id);
    await warehouse.confirmReceipt(actor, sourceId, r.id, 1, randomUUID());
    const own = await db.branch.create({ data: { code: 'READY-' + randomUUID(), name: 'Admin test branch', address: 'Fixture', latitude: 11, longitude: 107 } });
    const scopedAdmin = { ...actor, selectedBranchId: own.id };
    const query = Object.assign(new HubOrderQueryDto(), { branchId: own.id, search: order.orderNumber });
    const page = await orders.readyQueue(scopedAdmin, query);
    expect(page.total).toBe(1);
    const row = page.items[0];
    expect(row).toMatchObject({ id: order.id, branchId, totalPackages: 1, totalWeightKg: 1, totalVolumeM3: 0.001,
      stops: [{ type: 'PICKUP', locationId: sourceId, address: 'Fixture' }, { type: 'DELIVERY', locationId: destinationId, windowEnd: null }],
      packages: [{ id: pkg.id, lengthMm: 100, widthMm: 100, heightMm: 100, weightG: '1000' }] });
    expect(row).not.toHaveProperty('customer');
    expect(row).not.toHaveProperty('customerId');
    expect(row).not.toHaveProperty('notes');
    for (const stop of row.stops) {
      for (const key of ['contactName', 'contactPhone', 'contactEmail']) expect(stop).not.toHaveProperty(key);
    }
    const prisma = db as unknown as PrismaService;
    const dispatchOrders = new OrdersService(prisma, new ResourceAccess(prisma));
    const legacy = await db.order.create({ data: {
      orderNumber: 'READY-LEGACY-' + randomUUID(), branchId: own.id, customerId, status: 'CONFIRMED', packageDataStatus: 'COMPLETE',
      items: { create: { description: 'Legacy fixture', packageType: 'CARTON', quantity: 1, weightKg: 1, volumeM3: 0.001, packages: {
        create: { packageCode: 'READY-LEGACY-' + randomUUID(), status: 'READY', lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 1000n, measurementSource: 'USER_DECLARED' },
      } } },
      stops: { create: (['PICKUP', 'DELIVERY'] as const).map((type, index) => ({
        type, sequence: index + 1, address: 'Legacy fixture', latitude: 10 + index, longitude: 106, contactName: 'Legacy own contact', contactPhone: '000',
      })) },
    } });
    const hubOnly = await dispatchOrders.getAvailableForDispatch(scopedAdmin, own.id, 'HUB_TO_HUB');
    expect(hubOnly.find(item => item.id === order.id)).toEqual(row);
    expect(hubOnly.some(item => item.id === legacy.id)).toBe(false);
    const mixed = await dispatchOrders.getAvailableForDispatch(scopedAdmin, own.id);
    expect(mixed.find(item => item.id === order.id)).toEqual(row);
    expect(mixed.find(item => item.id === legacy.id)).toMatchObject({ stops: [{ contactName: 'Legacy own contact' }, { contactName: 'Legacy own contact' }] });
    const legacyPreview = await dispatchOrders.getAvailableForDispatchWithSummary(scopedAdmin, own.id, 20, 0);
    expect(legacyPreview.items.some(item => item.id === order.id)).toBe(false);
    expect(legacyPreview.items.some(item => item.id === legacy.id)).toBe(true);
    await expect(orders.readyQueue(scopedAdmin, { ...query, customerId })).rejects.toMatchObject({ status: 400 });
    await expect(orders.get(scopedAdmin, order.id)).rejects.toMatchObject({ status: 404 });
    await expect(orders.cancel(scopedAdmin, order.id, { version: order.version, reason: 'Out of scope' }, randomUUID())).rejects.toMatchObject({ status: 404 });
    const original = await orders.get(actor, order.id);
    expect(original.stops[0]).toMatchObject({ contactName: 'READY private fixture name', contactEmail: 'ready-fixture@example.test' });
  });
  it('commits repeated concurrent requests once and preserves the declared measurements', async () => {
    const { pkg } = await fixture();
    const r = await receipt(pkg.id), key = randomUUID();
    const results = await Promise.all([warehouse.confirmReceipt(actor, sourceId, r.id, 1, key), warehouse.confirmReceipt(actor, sourceId, r.id, 1, key)]);
    expect(results[0]).toEqual(results[1]);
    expect(await db.package.findUniqueOrThrow({ where: { id: pkg.id } })).toMatchObject({ status: 'READY', currentLocationId: sourceId, currentTripId: null, weightG: 1000n, declaredWeightG: 1000n, measurementSource: 'WAREHOUSE_MEASURED' });
    expect(await db.packageEvent.count({ where: { packageId: pkg.id, eventType: 'WAREHOUSE_RECEIVED' } })).toBe(1);
    expect((await warehouse.inventory(actor, sourceId, new HubPageDto())).items).toBeDefined();
  });
  it('hides only the packages in a draft, restores them after cancellation, and keeps confirmed packages out of the queue', async () => {
    const { order, packages: [first, second] } = await fixture(2);
    const page = new HubPageDto();
    const inbound = async () => (await warehouse.inbound(actor, sourceId, page)).items;
    const draft = await receipt(first.id);
    const rows = await inbound();
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ id: order.id, packages: [expect.objectContaining({ id: second.id })] })]));
    expect(await db.package.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({ status: 'DRAFT', currentLocationId: null });
    expect(await warehouse.inventory(actor, sourceId, page)).toMatchObject({ items: expect.not.arrayContaining([expect.objectContaining({ id: first.id })]) });

    const secondDraft = await receipt(second.id);
    expect(await inbound()).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: order.id })]));
    await warehouse.cancelReceipt(actor, sourceId, draft.id, { version: 1, reason: 'Cancelled test draft' }, randomUUID());
    expect(await inbound()).toEqual(expect.arrayContaining([expect.objectContaining({ id: order.id, packages: [expect.objectContaining({ id: first.id })] })]));
    const edited = await warehouse.updateReceipt(actor, sourceId, secondDraft.id, {
      version: 1, receiptType: 'FROM_SHIPPER', items: [measuredPackage(second.id), measuredPackage(first.id)],
    }, randomUUID());
    expect(edited).toMatchObject({ version: 2 });
    await warehouse.confirmReceipt(actor, sourceId, secondDraft.id, 2, randomUUID());
    expect(await inbound()).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: order.id })]));
  });
  it('allows only one draft with the same package when two creation commands arrive together', async () => {
    const { pkg } = await fixture();
    const results = await Promise.allSettled([receipt(pkg.id), receipt(pkg.id)]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results).toContainEqual(expect.objectContaining({ status: 'rejected', reason: expect.objectContaining({ status: 409 }) }));
    expect(await db.warehouseReceipt.count({ where: { status: 'DRAFT', items: { some: { packageId: pkg.id } } } })).toBe(1);
  });
  it('serializes confirmation of duplicate drafts saved before the duplicate check', async () => {
    const { pkg } = await fixture();
    const first = await receipt(pkg.id);
    const second = await db.warehouseReceipt.create({ data: { receiptNumber: 'LEGACY-' + randomUUID(), locationId: sourceId,
      receiptType: 'FROM_SHIPPER', items: { create: { ...measuredPackage(pkg.id), measuredWeightG: 1000n } },
    } });
    expect(first.id).not.toBe(second.id);
    const results = await Promise.allSettled([warehouse.confirmReceipt(actor, sourceId, first.id, 1, randomUUID()), warehouse.confirmReceipt(actor, sourceId, second.id, 1, randomUUID())]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
    expect(await db.warehouseReceipt.count({ where: { status: 'CONFIRMED', items: { some: { packageId: pkg.id } } } })).toBe(1);
  });
  it('does not allow cancellation and physical acceptance to both succeed', async () => {
    const { order, pkg } = await fixture();
    const r = await receipt(pkg.id);
    const results = await Promise.allSettled([orders.cancel(actor, order.id, { version: order.version, reason: 'Fixture cancellation' }, randomUUID()), warehouse.confirmReceipt(actor, sourceId, r.id, 1, randomUUID())]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const actualOrder = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    const actualPackage = await db.package.findUniqueOrThrow({ where: { id: pkg.id } });
    if (actualOrder.status === 'CANCELLED') expect(actualPackage).toMatchObject({ status: 'CANCELLED', currentLocationId: null });
    else expect(actualPackage).toMatchObject({ status: 'READY', currentLocationId: sourceId });
  });
});
