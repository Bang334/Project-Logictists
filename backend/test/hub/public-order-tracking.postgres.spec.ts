import { INestApplication, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { OrderStatus, PrismaClient, WarehouseReceiptResult, WarehouseReceiptStatus } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import request = require('supertest');
import { PermissionGuard, SessionGuard } from '../../src/auth/access.guard';
import { ApiErrorFilter } from '../../src/auth/api-error.filter';
import { PublicOrderTrackingController, PublicOrderTrackingService } from '../../src/hub/public-order-tracking';
import { PrismaService } from '../../src/prisma/prisma.service';

const url = process.env.PUBLIC_TRACKING_TEST_DATABASE_URL;
const suite = url ? describe : describe.skip;

suite('Public order tracking on PostgreSQL', () => {
  let db: PrismaClient;
  let app: INestApplication;
  let branchId: string, customerId: string, sourceId: string, destinationId: string, vehicleId: string;

  beforeAll(async () => {
    const target = url ? new URL(url) : undefined;
    if (!target || !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
        !target.pathname.endsWith('_test') || url === process.env.DATABASE_URL) {
      throw new Error('Use an isolated local *_test database for public order tracking.');
    }
    db = new PrismaClient({ datasources: { db: { url } } });
    const module = await Test.createTestingModule({
      controllers: [PublicOrderTrackingController],
      providers: [PublicOrderTrackingService, { provide: PrismaService, useValue: db },
        { provide: ConfigService, useValue: new ConfigService({ JWT_SECRET: randomUUID() + randomUUID() }) },
        { provide: APP_GUARD, useClass: SessionGuard }, { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_FILTER, useClass: ApiErrorFilter }],
    }).compile();
    app = module.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }));
    await app.listen(0, '127.0.0.1');

    const region = await db.region.create({ data: { name: 'Tracking QA', code: randomUUID() } });
    const branch = await db.branch.create({ data: { regionId: region.id, name: 'Tracking QA', code: randomUUID(),
      address: 'Chi nhánh QA', latitude: 10, longitude: 106 } });
    branchId = branch.id;
    customerId = (await db.customer.create({ data: { code: randomUUID(), name: 'PRIVATE SENDER', phone: '0900000099' } })).id;
    const locations = await Promise.all(['Kho nguồn QA', 'Kho đích QA'].map(name => db.location.create({ data: {
      code: randomUUID(), name, type: 'CENTRAL_WAREHOUSE', managingBranchId: branchId, address: `${name}, địa chỉ công khai`, latitude: 10, longitude: 106,
    } })));
    [sourceId, destinationId] = locations.map(location => location.id);
    const type = await db.vehicleType.create({ data: { code: randomUUID(), name: 'Tracking QA', payloadCapacityKg: 1000,
      lengthCm: 200, widthCm: 100, heightCm: 100, volumeCapacityM3: 2 } });
    vehicleId = (await db.vehicle.create({ data: { model: 'Tracking QA', plateNumber: randomUUID(), homeBranchId: branchId, vehicleTypeId: type.id } })).id;
  });

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
  });

  function lookup(orderNumber: string) {
    return request(app.getHttpServer()).post('/public/orders/lookup').send({ orderNumber });
  }

  async function fixture({ submitted = true, status = 'CONFIRMED', count = 2, hub = true }:
    { submitted?: boolean; status?: OrderStatus; count?: number; hub?: boolean } = {}) {
    const order = await db.order.create({ data: {
      orderNumber: `${hub ? 'HUB' : 'B2B'}-${randomUUID().toUpperCase()}`, branchId, customerId, status,
      submittedAt: submitted ? new Date() : null, serviceConfirmedAt: submitted && status !== 'DRAFT' ? new Date() : null,
      notes: 'PRIVATE ORDER NOTE',
      stops: { create: [{ type: 'DELIVERY', sequence: 2, locationId: destinationId, contactName: 'PRIVATE RECEIVER',
        contactPhone: '0900000098', address: 'PRIVATE STOP ADDRESS', latitude: 10, longitude: 106 }] },
    }, include: { stops: true } });
    const item = await db.orderItem.create({ data: { orderId: order.id, description: 'Tracking QA', quantity: count, weightKg: 1, volumeM3: 0.001 } });
    const packages = await db.package.createManyAndReturn({ data: Array.from({ length: count }, () => ({
      orderId: order.id, orderItemId: item.id, packageCode: randomUUID(), status: 'ALLOCATED', currentLocationId: sourceId,
      lengthMm: 100, widthMm: 100, heightMm: 100, weightG: 1000n, measurementSource: 'CUSTOMER_DECLARED',
    })) });
    return { order, item, packages };
  }

  async function receipt(packageId: string, locationId: string, receivedAt: Date,
    status: WarehouseReceiptStatus, result: WarehouseReceiptResult) {
    await db.warehouseReceipt.create({ data: { receiptNumber: randomUUID(), receiptType: 'FROM_TRIP',
      locationId, status, receivedAt, items: { create: { packageId, result } } } });
  }

  it('looks up exact codes anonymously and excludes private fields, drafts and non-hub orders', async () => {
    const { order } = await fixture({ status: 'DRAFT' });
    const result = await lookup(`  ${order.orderNumber.toLowerCase()}  `).expect(200).expect('Cache-Control', 'no-store');
    expect(result.body).toEqual({ orderNumber: order.orderNumber, status: 'AWAITING_SOURCE',
      destination: { name: 'Kho đích QA', address: 'Kho đích QA, địa chỉ công khai' },
      milestones: { tripPlanned: false, transportStarted: false, destinationReached: false },
      receivedCount: 0, expectedCount: 2, plannedArrivalAt: null, readyAt: null, collectedAt: null });
    await lookup(order.orderNumber.slice(0, -1)).expect(404);
    await lookup('HUB-%').expect(404);
    await lookup((await fixture({ status: 'DRAFT', submitted: false })).order.orderNumber).expect(404);
    await lookup((await fixture({ hub: false })).order.orderNumber).expect(404);
    await lookup('   ').expect(400);
    await request(app.getHttpServer()).post('/public/orders/lookup').send({ orderNumber: ['wrong'] }).expect(400);
  });

  it('uses latest confirmed receipts and current custody, then preserves actual collection after stock leaves', async () => {
    const { order, packages } = await fixture();
    const [a, b] = packages;
    const first = new Date('2026-12-01T02:30:00Z');
    const second = new Date('2026-12-01T03:45:00Z');
    await db.package.update({ where: { id: a.id }, data: { status: 'DELIVERED', currentLocationId: destinationId } });
    await db.package.update({ where: { id: b.id }, data: { status: 'DAMAGED', currentLocationId: destinationId } });
    await receipt(a.id, destinationId, first, 'CONFIRMED', 'RECEIVED');
    await receipt(b.id, sourceId, first, 'CONFIRMED', 'RECEIVED');
    await receipt(b.id, destinationId, second, 'DRAFT', 'RECEIVED');
    const partial = await lookup(order.orderNumber).expect(200);
    expect(partial.body).toMatchObject({ status: 'AWAITING_DESTINATION', receivedCount: 1, readyAt: null, plannedArrivalAt: null,
      milestones: { tripPlanned: true, transportStarted: true, destinationReached: false } });

    await receipt(b.id, destinationId, second, 'CONFIRMED', 'RECEIVED');
    expect((await lookup(order.orderNumber).expect(200)).body).toMatchObject({ status: 'READY_FOR_PICKUP', receivedCount: 2,
      readyAt: second.toISOString(), milestones: { tripPlanned: true, transportStarted: true, destinationReached: true } });
    await receipt(b.id, destinationId, new Date('2026-12-01T04:00:00Z'), 'CONFIRMED', 'REJECTED');
    expect((await lookup(order.orderNumber).expect(200)).body).toMatchObject({ status: 'AWAITING_DESTINATION', receivedCount: 1 });
    const replacement = new Date('2026-12-01T04:30:00Z');
    await receipt(b.id, destinationId, replacement, 'CONFIRMED', 'RECEIVED');
    await db.package.update({ where: { id: b.id }, data: { currentLocationId: sourceId } });
    expect((await lookup(order.orderNumber).expect(200)).body).toMatchObject({ status: 'AWAITING_DESTINATION', receivedCount: 1 });

    const collectedAt = new Date('2026-12-01T05:00:00Z');
    await db.$transaction([
      db.package.updateMany({ where: { orderId: order.id }, data: { currentLocationId: null, releasedAt: collectedAt } }),
      db.orderEvent.create({ data: { orderId: order.id, eventType: 'HUB_DESTINATION_COLLECTED', occurredAt: collectedAt,
        payload: { locationId: destinationId, packageIds: packages.map(pkg => pkg.id) } } }),
    ]);
    expect((await lookup(order.orderNumber).expect(200)).body).toMatchObject({ status: 'COLLECTED', receivedCount: 2,
      collectedAt: collectedAt.toISOString(), milestones: { tripPlanned: true, transportStarted: true, destinationReached: true } });
  });

  it('separates a published trip from actual departure with the order loaded', async () => {
    const { order, item, packages: [pkg] } = await fixture({ count: 1 });
    const now = new Date();
    const trip = await db.trip.create({ data: { tripNumber: randomUUID(), vehicleId, status: 'PLANNED', approvedPlanVersion: 1,
      plannedStartTime: now, plannedEndTime: new Date(now.getTime() + 3_600_000) } });
    const stop = await db.tripStop.create({ data: { tripId: trip.id, locationId: sourceId, sequence: 1,
      stopType: 'PICKUP', address: 'QA', latitude: 10, longitude: 106 } });
    const allocation = await db.allocation.create({ data: { tripId: trip.id, orderItemId: item.id, packageId: pkg.id, allocatedQuantity: 1 } });
    const task = await db.stopTask.create({ data: { tripStopId: stop.id, packageId: pkg.id, orderId: order.id,
      allocationId: allocation.id, action: 'LOAD', plannedQuantity: 1 } });
    const milestones = async () => (await lookup(order.orderNumber).expect(200)).body.milestones;

    expect(await milestones()).toEqual({ tripPlanned: false, transportStarted: false, destinationReached: false });
    await db.trip.update({ where: { id: trip.id }, data: { status: 'DISPATCHED' } });
    expect(await milestones()).toEqual({ tripPlanned: true, transportStarted: false, destinationReached: false });
    await db.trip.update({ where: { id: trip.id }, data: { status: 'IN_PROGRESS', actualStartTime: now } });
    await db.stopTask.update({ where: { id: task.id }, data: { actualQuantity: 1 } });
    expect(await milestones()).toEqual({ tripPlanned: true, transportStarted: false, destinationReached: false });
    await db.tripStop.update({ where: { id: stop.id }, data: { actualDepartureTime: now } });
    expect(await milestones()).toEqual({ tripPlanned: true, transportStarted: true, destinationReached: false });
  });

  it('shows the latest published destination arrival only once every outstanding package has a valid plan', async () => {
    const { order, item, packages } = await fixture();
    const first = new Date(Date.now() + 3_600_000);
    const last = new Date(Date.now() + 7_200_000);
    for (const [i, arrival] of [first, last].entries()) {
      const trip = await db.trip.create({ data: {
        tripNumber: randomUUID(), vehicleId, plannedStartTime: new Date(), plannedEndTime: arrival,
        status: i === 0 ? 'DISPATCHED' : 'PLANNED', approvedPlanVersion: 1,
      } });
      const stop = await db.tripStop.create({ data: { tripId: trip.id, locationId: destinationId, sequence: 1,
        stopType: 'DELIVERY', address: 'QA', latitude: 10, longitude: 106, plannedArrivalTime: arrival } });
      const pkg = packages[i];
      const allocation = await db.allocation.create({ data: { tripId: trip.id, orderItemId: item.id, packageId: pkg.id, allocatedQuantity: 1 } });
      await db.stopTask.create({ data: { tripStopId: stop.id, orderStopId: order.stops[0].id, packageId: pkg.id, orderId: order.id,
        allocationId: allocation.id, action: 'UNLOAD', plannedQuantity: 1 } });
      if (i === 1) {
        expect((await lookup(order.orderNumber).expect(200)).body.plannedArrivalAt).toBeNull();
        await db.trip.update({ where: { id: trip.id }, data: { status: 'DISPATCHED' } });
        expect((await lookup(order.orderNumber).expect(200)).body).toMatchObject({ status: 'AWAITING_DESTINATION', plannedArrivalAt: last.toISOString() });
        await db.stopTask.updateMany({ where: { tripStopId: stop.id }, data: { cancelledAt: new Date() } });
        expect((await lookup(order.orderNumber).expect(200)).body.plannedArrivalAt).toBeNull();
      }
    }
    await db.order.update({ where: { id: order.id }, data: { status: 'CANCELLED' } });
    expect((await lookup(order.orderNumber).expect(200)).body).toMatchObject({ status: 'CANCELLED', plannedArrivalAt: null });
  });

  it('limits concurrent lookups by connection IP and ignores caller-supplied forwarding headers', async () => {
    // The app uses a random secret in this suite. Remove only test tracking counters before measuring the full budget.
    await db.authLoginLimit.deleteMany({ where: { key: { startsWith: 'public-order:' } } });
    const results = await Promise.all(Array.from({ length: 36 }, (_, i) => lookup('UNKNOWN-TRACKING-CODE')
      .set('X-Forwarded-For', `198.51.100.${i + 1}`)));
    expect(results.filter(result => result.status === 404)).toHaveLength(30);
    expect(results.filter(result => result.status === 429)).toHaveLength(6);
  });
});
