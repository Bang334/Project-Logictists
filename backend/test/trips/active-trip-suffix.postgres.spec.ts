import { randomUUID } from 'crypto';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import { AuthService } from '../../src/auth/auth.service';
import { Principal } from '../../src/auth/access';
import { ResourceAccess } from '../../src/auth/resource-access.service';
import { OutboxService } from '../../src/common/services/outbox.service';
import { DriverContinuationService } from '../../src/driver-mobile/driver-continuation.service';
import { MapboxService } from '../../src/mapbox/mapbox.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TripsService } from '../../src/trips/trips.service';
import { readPublishedSchedule } from '../../src/trips/trip-timeline';

const dbUrl = process.env.TEST_DATABASE_URL;
const optimizerUrl = process.env.TEST_ACTIVE_SUFFIX_OPTIMIZER_URL;
const describeIntegration = dbUrl && optimizerUrl ? describe : describe.skip;

describeIntegration('Reoptimization after the active delivery with PostgreSQL and the Python optimizer', () => {
  let prisma: PrismaService;
  let branchId: string;
  let vehicleId: string;
  let vehicleTypeId: string;
  let driverId: string;
  let userId: string;
  let trips: TripsService;
  let driverService: DriverContinuationService;
  let dispatcher: Principal;
  let driver: Principal;
  const tag = randomUUID();

  beforeAll(async () => {
    process.env.DATABASE_URL = dbUrl;
    process.env.OPTIMIZER_URL = optimizerUrl;
    process.env.OPTIMIZATION_PROPOSAL_SECRET = `integration-${tag}`;
    prisma = new PrismaService();
    const branch = await prisma.branch.create({ data: { code: tag, name: tag, address: 'Test', latitude: 21, longitude: 105 } });
    branchId = branch.id;
    const user = await prisma.user.create({ data: { username: tag, fullName: tag, password: 'test-only', branchId } });
    userId = user.id;
    const type = await prisma.vehicleType.create({ data: { code: tag, name: tag, lengthCm: 100, widthCm: 80, heightCm: 100, payloadCapacityKg: 500, volumeCapacityM3: 0.8 } });
    vehicleTypeId = type.id;
    const vehicle = await prisma.vehicle.create({ data: { plateNumber: tag, model: tag, vehicleTypeId, homeBranchId: branchId } });
    vehicleId = vehicle.id;
    const driverRow = await prisma.driver.create({ data: { fullName: tag, citizenId: tag, licenseNumber: tag, phone: tag, licenseExpiry: new Date('2035-01-01'), licenseClass: 'C', userId, homeBranchId: branchId } });
    driverId = driverRow.id;
    const identity = { id: userId, username: tag, fullName: tag, sessionId: tag, branchId };
    dispatcher = { ...identity, grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan', 'trips.publish'] }] };
    driver = { ...identity, grants: [{ role: 'DRIVER', scopeType: 'BRANCH', branchId, permissions: ['driver.assignments.respond'] }] };
    const auth = new AuthService(prisma, new JwtService(), new ConfigService({ JWT_SECRET: `test-${tag}` }));
    jest.spyOn(auth, 'authenticatePayload').mockResolvedValue(driver);
    driverService = new DriverContinuationService(prisma, auth);
    const mapbox = new MapboxService();
    jest.spyOn(mapbox, 'getRoadMatrix').mockResolvedValue({
      distancesMeters: [[0, 100, 80, 200], [100, 0, 100, 80], [80, 80, 0, 100], [200, 80, 100, 0]],
      durationsSeconds: [[0, 60, 50, 120], [60, 0, 60, 50], [50, 50, 0, 60], [120, 50, 60, 0]],
    });
    jest.spyOn(mapbox, 'getRoute').mockImplementation(async coordinates => ({ distanceKm: 0.24, durationMinutes: 2.5,
      geometry: { type: 'LineString', coordinates, waypoint_indices: coordinates.map((_, index) => index) }, waypoints: [] }));
    trips = new TripsService(prisma, mapbox, new OutboxService(prisma), new ResourceAccess(prisma));
  });

  afterAll(async () => {
    if (!prisma || !branchId) return;
    await prisma.$transaction(async tx => {
      const tripIds = (await tx.trip.findMany({ where: { managingBranchId: branchId }, select: { id: true } })).map(trip => trip.id);
      await tx.outboxEvent.deleteMany({ where: { OR: [{ aggregateId: { in: tripIds } }, { aggregateId: { in: (await tx.order.findMany({ where: { branchId }, select: { id: true } })).map(order => order.id) } }] } });
      await tx.executionEvent.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.deliveryResult.deleteMany({ where: { stopTask: { tripStop: { tripId: { in: tripIds } } } } });
      await tx.deliveryAttempt.deleteMany({ where: { tripStop: { tripId: { in: tripIds } } } });
      await tx.packageEvent.deleteMany({ where: { package: { order: { branchId } } } });
      await tx.loadPlan.deleteMany({ where: { tripId: { in: tripIds } } });
      await tx.trip.deleteMany({ where: { managingBranchId: branchId } });
      await tx.package.deleteMany({ where: { order: { branchId } } });
      await tx.orderEvent.deleteMany({ where: { order: { branchId } } });
      await tx.order.deleteMany({ where: { branchId } });
      await tx.location.deleteMany({ where: { managingBranchId: branchId } });
      await tx.customer.deleteMany({ where: { code: { startsWith: tag } } });
      await tx.optimizationJob.deleteMany({ where: { branchId } });
      await tx.vehicle.deleteMany({ where: { id: vehicleId } });
      await tx.vehicleType.deleteMany({ where: { id: vehicleTypeId } });
      await tx.driver.deleteMany({ where: { id: driverId } });
      await tx.processedCommand.deleteMany({ where: { actorUserId: userId } });
      await tx.user.deleteMany({ where: { id: userId } });
      await tx.branch.delete({ where: { id: branchId } });
    });
    await prisma.$disconnect();
  });

  test.each([[false, false, false], [true, false, false], [false, true, false], [true, false, true]])(
    'locks A1 and evaluates completion (by batch: %s, late: %s, later pickup: %s)', async (rollingDispatch, late, laterPickup) => {
    const run = randomUUID();
    const anchorTime = new Date(Date.now() + 10 * 60_000);
    const departure = (index: number) => new Date(anchorTime.getTime() + index * 120_000);
    const coordinates = [[105, 20.98], [105, 21], [105, 21.01], [105, 21.02], [105, 21.03], [105, 21.04],
      ...(laterPickup ? [[105, 21.05], [105, 21.06]] : [])];
    const trip = await prisma.trip.create({ data: { tripNumber: run, vehicleId, managingBranchId: branchId,
      plannedStartTime: new Date(anchorTime.getTime() - 10 * 3600_000), actualStartTime: new Date(anchorTime.getTime() - 10 * 3600_000),
      plannedEndTime: departure(7), totalDistanceKm: 100, status: 'IN_PROGRESS',
      planningSnapshot: {
        timelineRevision: 2, restBreaks: [],
        timeline: [1, 2, 3].flatMap(index => {
          const arrival = new Date(+departure(index) - 60_000);
          return [
            { sequence: index * 2 - 1, type: 'DRIVE', legAfterSequence: index, stopSequence: index + 1,
              startAt: departure(index - 1).toISOString(), endAt: arrival.toISOString(), durationSec: 60 },
            { sequence: index * 2, type: 'SERVICE', legAfterSequence: index, stopSequence: index + 1,
              startAt: arrival.toISOString(), endAt: departure(index).toISOString(), durationSec: 60 },
          ];
        }),
      },
      routeGeometry: JSON.stringify({ type: 'LineString', coordinates, waypoint_indices: coordinates.map((_, index) => index) }),
      assignments: { create: { driverId, startTime: new Date(anchorTime.getTime() - 10 * 3600_000), endTime: departure(7), status: 'ACCEPTED' } },
    }, include: { assignments: true } });
    const customer = await prisma.customer.create({ data: { code: `${tag}-${run}`, name: 'Test', phone: `${tag}-${run}` } });
    const manifest: Array<{ stop: { id: string; tasks: Array<{ id: string }> }; parcel: { id: string };
      pose: Omit<Prisma.LoadPlacementUncheckedCreateWithoutLoadPlanStepInput, 'packageId'> }> = [];
    for (const [index, label] of ['A1', 'B', 'C', 'D', ...(laterPickup ? ['F'] : [])].entries()) {
      const unpicked = label === 'F';
      const location = rollingDispatch && !unpicked ? await prisma.location.create({ data: {
        type: 'CENTRAL_WAREHOUSE', managingBranchId: branchId, code: `${run}-${label}`, name: label, address: label,
        // The legacy one-minute window must not constrain a continuously operating warehouse.
        latitude: 21 + index / 100, longitude: 105, operatingWindows: [{ startTime: '00:00', endTime: '00:01' }],
      } }) : null;
      const order = await prisma.order.create({ data: { orderNumber: `${run}-${label}`, branchId, customerId: customer.id,
        status: unpicked ? 'ASSIGNED' : 'IN_TRANSIT', packageDataStatus: 'COMPLETE', totalPackages: 1, totalWeightKg: 10,
        items: { create: { description: label, quantity: 1, weightKg: 10, lengthCm: 20, widthCm: 20, heightCm: 20, volumeM3: 0.008 } },
        stops: { create: { sequence: 2, type: 'DELIVERY', locationId: location?.id, address: label, latitude: 21 + index / 100, longitude: 105,
          contactName: label, contactPhone: label, serviceDurationMinutes: 1 } },
      }, include: { items: true, stops: true } });
      const parcel = await prisma.package.create({ data: { packageCode: `${run}-${label}`, status: unpicked ? 'ALLOCATED' : 'LOADED', orderId: order.id,
        orderItemId: order.items[0].id, lengthMm: 200, widthMm: 200, heightMm: 200, weightG: 10_000, measurementSource: 'TEST' } });
      const allocation = await prisma.allocation.create({ data: { tripId: trip.id, orderItemId: order.items[0].id, packageId: parcel.id, allocatedQuantity: 1, status: unpicked ? 'ALLOCATED' : 'LOADED' } });
      const slot = unpicked ? 5 : index;
      const pose = { xMm: 800, yMm: unpicked ? 0 : Math.max(index - 1, 0) * 300, zMm: 0, orientation: 'ALIGNED_0',
        effectiveLengthMm: 200, effectiveWidthMm: 200, effectiveHeightMm: 200 };
      if (unpicked) {
        const orderStop = await prisma.orderStop.create({ data: { orderId: order.id, type: 'PICKUP', sequence: 1,
          address: 'Lấy F', latitude: 21.04, longitude: 105, contactName: label, contactPhone: label, serviceDurationMinutes: 1 } });
        const pickup = await prisma.tripStop.create({ data: { tripId: trip.id, sequence: 5, stopType: 'PICKUP', address: 'Lấy F',
          latitude: 21.04, longitude: 105, plannedArrivalTime: new Date(departure(4).getTime() - 60_000), plannedDepartureTime: departure(4),
          tasks: { create: { allocationId: allocation.id, packageId: parcel.id, orderId: order.id, orderStopId: orderStop.id, action: 'LOAD', plannedQuantity: 1 } },
        }, include: { tasks: true } });
        manifest.push({ stop: pickup, parcel, pose });
      }
      const stop = await prisma.tripStop.create({ data: { tripId: trip.id, sequence: slot + 1, stopType: 'DELIVERY', address: label,
        latitude: 21 + slot / 100, longitude: 105, plannedArrivalTime: new Date(departure(slot).getTime() - 60_000), plannedDepartureTime: departure(slot),
        tasks: { create: { allocationId: allocation.id, packageId: parcel.id, orderId: order.id, orderStopId: order.stops[0].id, action: 'UNLOAD', plannedQuantity: 1 } },
      }, include: { tasks: true } });
      manifest.push({ stop, parcel, pose });
    }
    const loadPlan = await prisma.loadPlan.create({ data: { tripId: trip.id, revision: 1, initialStateSnapshot: {}, geometrySnapshot: { spatialValidation: {} },
      validationStatus: 'VALID', validatorVersion: 'spatial-validator-v1', inputHash: run } });
    for (const [index, entry] of manifest.entries()) {
      const isPickup = index === 4;
      const onboard = isPickup ? [entry] : manifest.slice(index + 1, 4);
      await prisma.loadPlanStep.create({ data: { loadPlanId: loadPlan.id, operationType: isPickup ? 'PICKUP' : 'DELIVERY', stepNumber: index + 1,
        tasks: { connect: [{ id: entry.stop.tasks[0].id }] },
        validationResult: { placed_items: onboard.map(item => ({ item_id: item.parcel.id, support_item_id: null })) },
        placements: { create: onboard.map(item => ({ packageId: item.parcel.id, ...item.pose })) },
      } });
    }
    const [anchor, b, c, d] = manifest;
    const assignment = trip.assignments[0];
    const versions = { expectedVersion: assignment.version, expectedTripVersion: trip.version };
    const key = randomUUID();
    const started = await driverService.startStop(driver, assignment.id, anchor.stop.id, key, versions);
    expect(await driverService.startStop(driver, assignment.id, anchor.stop.id, key, versions)).toEqual(started);
    const executing = { ...versions, expectedTripVersion: trip.version + 1 };
    await expect(driverService.startStop(driver, assignment.id, c.stop.id, randomUUID(), executing)).rejects.toThrow('đi đến điểm khác');
    await expect(driverService.confirmDeliveryTask(driver, assignment.id, c.stop.tasks[0].id, randomUUID(), executing)).rejects.toThrow('điểm đang phục vụ');

    const job = await prisma.optimizationJob.create({ data: { branchId, createdById: userId, idempotencyKey: run,
      requestHash: run, requestSnapshot: {}, status: 'SUCCEEDED' } });
    const result = await trips.executeAutomaticOptimization(dispatcher, { branchId, rollingDispatch, reoptimizeRemaining: true, idempotencyKey: run }, job.id);
    expect(result.best.proposal.result.active_trip_suffixes?.plans[0]).toMatchObject({ anchorAddress: 'A1', savedDistanceKm: 0.06 });
    await expect(trips.applyAutomaticOptimization(result.best, dispatcher, job.id, 1)).resolves.toMatchObject({ pendingActiveTripCount: 1, trips: [] });
    const getStops = () => prisma.tripStop.findMany({ where: { tripId: trip.id }, orderBy: { sequence: 'asc' } });
    expect((await getStops()).map(stop => stop.id)).toEqual(manifest.map(item => item.stop.id));
    const command = randomUUID();
    const completion = late ? { ...executing, occurredAt: new Date(anchorTime.getTime() + 1000).toISOString() } : executing;
    const confirm = () => driverService.confirmDeliveryTask(driver, assignment.id, anchor.stop.tasks[0].id, command, completion);
    const [first, retry] = await Promise.all([confirm(), confirm()]);
    expect(retry).toEqual(first);
    const stops = await getStops();
    if (late) {
      expect(stops.map(stop => stop.id)).toEqual(manifest.map(item => item.stop.id));
      expect(await prisma.loadPlan.count({ where: { tripId: trip.id } })).toBe(1);
      expect(await prisma.executionEvent.count({ where: { tripId: trip.id, eventType: 'ACTIVE_SUFFIX_SKIPPED' } })).toBe(1);
      return;
    }
    expect(stops.map(stop => stop.id)).toEqual([anchor.stop.id, c.stop.id, b.stop.id, d.stop.id, ...manifest.slice(4).map(item => item.stop.id)]);
    expect(stops[0]).toMatchObject({ status: 'COMPLETED', sequence: 1, plannedDepartureTime: anchorTime });
    expect(stops.slice(1).map(stop => stop.plannedDepartureTime)).toEqual(manifest.slice(1).map((_, index) => departure(index + 1)));
    const newPlan = await prisma.loadPlan.findFirstOrThrow({ where: { tripId: trip.id, revision: 2 }, include: { steps: { include: { placements: true } } } });
    const revisedTrip = await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } });
    const schedule = readPublishedSchedule(revisedTrip.planningSnapshot);
    expect(schedule?.timeline.some(segment => segment.type === 'WAIT' && segment.durationSec === 10)).toBe(true);
    expect(newPlan.steps.find(step => step.stepNumber === 2)?.placements.map(p => [p.packageId, p.xMm, p.yMm])).toEqual(
      expect.arrayContaining([[b.parcel.id, b.pose.xMm, b.pose.yMm], [d.parcel.id, d.pose.xMm, d.pose.yMm]]),
    );
    expect(await prisma.executionEvent.count({ where: { tripId: trip.id, eventType: 'ACTIVE_SUFFIX_ACTIVATED' } })).toBe(1);
    const revised = await prisma.trip.findUniqueOrThrow({ where: { id: trip.id } });
    expect(JSON.parse(revised.routeGeometry ?? '{}').coordinates).toEqual([coordinates[0], coordinates[1], coordinates[3], coordinates[2], ...coordinates.slice(4)]);
    if (laterPickup) {
      expect(stops[4]).toMatchObject({ stopType: 'PICKUP', plannedDepartureTime: departure(4) });
      expect(newPlan.steps.find(step => step.stepNumber === 5)).toMatchObject({ operationType: 'PICKUP',
        placements: [expect.objectContaining({ packageId: manifest[4].parcel.id })] });
    }
  });
});
