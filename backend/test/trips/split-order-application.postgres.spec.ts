import 'dotenv/config';
import { randomUUID } from 'crypto';
import { OrderStatus, PackageStatus, Role, TripStatus } from '@prisma/client';
import { OutboxService } from '../../src/common/services/outbox.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { optimizationProposalExpiry, signOptimizationProposal } from '../../src/trips/optimization-proposal';
import { ResourceAccess } from '../../src/auth/resource-access.service';
import { Principal } from '../../src/auth/access';
import { TripsService } from '../../src/trips/trips.service';

const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describePostgres = testDatabaseUrl ? describe : describe.skip;

describePostgres.each([[false, false], [true, false], [true, true]])('Split-order application (company-wide: %s, publish: %s)', (companyWide, publishOnApply) => {
  let prisma: PrismaService;
  let service: TripsService;
  const suffix = randomUUID();
  const secret = `integration-secret-${suffix}`;
  const ids = {
    branch: randomUUID(),
    otherBranch: randomUUID(),
    actor: randomUUID(),
    customer: randomUUID(),
    order: randomUUID(),
    deferredOrder: randomUUID(),
    item: randomUUID(),
    pickup: randomUUID(),
    delivery: randomUUID(),
    packageOne: randomUUID(),
    packageTwo: randomUUID(),
    vehicleOne: randomUUID(),
    vehicleTwo: randomUUID(),
    vehicleType: randomUUID(),
    driverOne: randomUUID(),
    driverTwo: randomUUID(),
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.OPTIMIZATION_PROPOSAL_SECRET = secret;
    prisma = new PrismaService();
    await prisma.$connect();
    service = new TripsService(
      prisma,
      {} as never,
      new OutboxService(prisma),
      new ResourceAccess(prisma),
    );

    await prisma.branch.create({
      data: {
        id: ids.branch,
        code: `IT-SPLIT-${suffix}`,
        name: 'Split order integration test',
        address: 'Integration test only',
        latitude: 12,
        longitude: 109,
      },
    });
    if (companyWide) {
      await prisma.branch.create({ data: {
        id: ids.otherBranch, code: `IT-OTHER-${suffix}`, name: 'Second integration branch',
        address: 'Integration test only', latitude: 13, longitude: 109,
      } });
    }
    await prisma.user.create({ data: {
      id: ids.actor, username: `it-admin-${suffix}`, password: 'test-only', fullName: 'Test admin',
      branchId: ids.branch,
    } });
    await prisma.customer.create({
      data: {
        id: ids.customer,
        code: `CUS-${suffix}`,
        name: 'Integration customer',
        phone: `it-${suffix}`,
      },
    });
    await prisma.vehicleType.create({
      data: {
        id: ids.vehicleType,
        code: `IT-TYPE-${suffix}`,
        name: 'Integration truck',
        payloadCapacityKg: 1000,
        volumeCapacityM3: 20,
        lengthCm: 300,
        widthCm: 200,
        heightCm: 200,
      },
    });
    await prisma.vehicle.createMany({
      data: [ids.vehicleOne, ids.vehicleTwo].map((id, index) => ({
        id,
        plateNumber: `IT-${suffix.slice(0, 6)}-${index + 1}`,
        model: 'Integration truck',
        vehicleTypeId: ids.vehicleType,
        homeBranchId: companyWide && index === 1 ? ids.otherBranch : ids.branch,
      })),
    });
    // Cover the initial allocation and replan with real fleet eligibility.
    await prisma.employee.createMany({
      data: [ids.driverOne, ids.driverTwo].map((id, index) => ({
        id, employeeCode: `SPLIT-${id}`, fullName: `Integration driver ${index + 1}`,
        joinedOn: new Date('2026-01-01'),
        branchId: companyWide && index === 1 ? ids.otherBranch : ids.branch,
      })),
    });
    await prisma.driver.createMany({
      data: [ids.driverOne, ids.driverTwo].map((id, index) => ({
        id,
        employeeId: id,
        fullName: `Integration driver ${index + 1}`,
        citizenId: `CIT-${suffix}-${index}`,
        phone: `DRV-${suffix}-${index}`,
        licenseNumber: `LIC-${suffix}-${index}`,
        licenseClass: 'C',
        licenseExpiry: new Date('2035-01-01T00:00:00.000Z'),
        homeBranchId: companyWide && index === 1 ? ids.otherBranch : ids.branch,
      })),
    });
    const shiftStart = new Date();
    await prisma.driverShift.createMany({
      data: [ids.driverOne, ids.driverTwo].map(driverId => ({
        driverId, startsAt: shiftStart, endsAt: new Date(+shiftStart + 2 * 3600_000),
        recordedById: ids.actor, reason: 'Split apply and replan test',
      })),
    });
    await prisma.order.create({
      data: {
        id: ids.order,
        orderNumber: `ORD-${suffix}`,
        customerId: ids.customer,
        branchId: companyWide ? ids.otherBranch : ids.branch,
        status: 'CONFIRMED', packageDataStatus: 'COMPLETE',
        totalPackages: 2,
        totalWeightKg: 1200,
        items: {
          create: {
            id: ids.item,
            description: 'Hai kiện nguyên vẹn',
            quantity: 2,
            weightKg: 1200,
            lengthCm: 150,
            widthCm: 80,
            heightCm: 80,
            volumeM3: 1.92,
          },
        },
        stops: {
          create: [
            {
              id: ids.pickup,
              type: 'PICKUP',
              sequence: 1,
              address: 'Kho integration',
              latitude: 12,
              longitude: 109,
              contactName: 'Kho',
              contactPhone: '0900000000', windowBasis: 'SERVICE_START', windowStart: new Date('2026-01-01'), windowEnd: new Date('2035-01-01'), serviceDurationMinutes: 1,
            },
            {
              id: ids.delivery,
              type: 'DELIVERY',
              sequence: 2,
              address: 'Khách integration',
              latitude: 12.1,
              longitude: 109.1,
              contactName: 'Khách',
              contactPhone: '0911111111', windowBasis: 'SERVICE_START', windowStart: new Date('2026-01-01'), windowEnd: new Date('2035-01-01'), serviceDurationMinutes: 1,
            },
          ],
        },
      },
    });
    await prisma.package.createMany({
      data: [ids.packageOne, ids.packageTwo].map((id, index) => ({
        id,
        orderId: ids.order, orderItemId: ids.item,
        packageCode: `PKG-${suffix}-${index + 1}`,
        lengthMm: 1500,
        widthMm: 800,
        heightMm: 800,
        weightG: BigInt(600_000),
        allowedOrientations: ['DEFAULT'],
        measurementSource: 'INTEGRATION_TEST',
        status: PackageStatus.READY,
      })),
    });
    await prisma.packageItem.createMany({
      data: [ids.packageOne, ids.packageTwo].map((packageId) => ({
        packageId,
        orderItemId: ids.item,
        quantity: 1,
      })),
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    const trips = await prisma.trip.findMany({
      where: { managingBranchId: { in: [ids.branch, ids.otherBranch] } },
      select: { id: true },
    });
    const tripIds = trips.map((trip) => trip.id);
    await prisma.outboxEvent.deleteMany({
      where: { aggregateId: { in: tripIds } },
    });
    await prisma.auditLog.deleteMany({ where: { actorUserId: ids.actor } });
    await prisma.loadPlan.deleteMany({ where: { tripId: { in: tripIds } } });
    await prisma.resourceReservation.deleteMany({
      where: { tripId: { in: tripIds } },
    });
    await prisma.driverAssignment.deleteMany({
      where: { tripId: { in: tripIds } },
    });
    await prisma.stopTask.deleteMany({ where: { orderId: ids.order } });
    await prisma.allocation.deleteMany({ where: { packageId: { in: [ids.packageOne, ids.packageTwo] } } });
    await prisma.trip.deleteMany({ where: { id: { in: tripIds } } });
    await prisma.package.deleteMany({ where: { orderId: ids.order } });
    await prisma.order.deleteMany({ where: { id: { in: [ids.order, ids.deferredOrder] } } });
    await prisma.driverShift.deleteMany({ where: { driverId: { in: [ids.driverOne, ids.driverTwo] } } });
    await prisma.driver.deleteMany({ where: { homeBranchId: { in: [ids.branch, ids.otherBranch] } } });
    await prisma.employee.deleteMany({ where: { id: { in: [ids.driverOne, ids.driverTwo] } } });
    await prisma.vehicle.deleteMany({ where: { homeBranchId: { in: [ids.branch, ids.otherBranch] } } });
    await prisma.vehicleType.deleteMany({ where: { id: ids.vehicleType } });
    await prisma.customer.deleteMany({ where: { id: ids.customer } });
    await prisma.optimizationJob.deleteMany({ where: { createdById: ids.actor } });
    await prisma.user.deleteMany({ where: { id: ids.actor } });
    await prisma.branch.deleteMany({ where: { id: { in: [ids.branch, ids.otherBranch] } } });
    await prisma.$disconnect();
    delete process.env.OPTIMIZATION_PROPOSAL_SECRET;
  });

  const cost = {
    base_fuel_cost_vnd: 0,
    load_fuel_surcharge_vnd: 0,
    fuel_cost_vnd: 0,
    cargo_holding_cost_vnd: 0,
    late_delivery_penalty_vnd: 0,
    cargo_distance_ton_km: 0,
    cargo_time_ton_hours: 0,
    vehicle_fixed_cost_vnd: 0,
    driver_fixed_salary_allocation_vnd: 0,
    driver_trip_pay_vnd: 0,
    total_cost_vnd: 0,
  };

  it('rolls back partial persistence and atomically assigns every package once when two apply requests race', async () => {
    const [order, vehicleRows, driverRows] = await Promise.all([
      prisma.order.findUniqueOrThrow({ where: { id: ids.order } }),
      prisma.vehicle.findMany({
        where: { id: { in: [ids.vehicleOne, ids.vehicleTwo] } },
        include: { vehicleTypeRecord: true },
        orderBy: { id: 'asc' },
      }),
      prisma.driver.findMany({
        where: { id: { in: [ids.driverOne, ids.driverTwo] } },
        orderBy: { id: 'asc' },
      }),
    ]);
    const vehicles = [ids.vehicleOne, ids.vehicleTwo].map(id => vehicleRows.find(row => row.id === id)!);
    const drivers = [ids.driverOne, ids.driverTwo].map(id => driverRows.find(row => row.id === id)!);
    const packageIds = [ids.packageOne, ids.packageTwo];
    const route = (index: number) => {
      const packageItemId = packageIds[index];
      const pickupStopId = `${ids.pickup}::split:${index + 1}`;
      const deliveryStopId = `${ids.delivery}::split:${index + 1}`;
      const placedItem = {
        item_id: packageItemId,
        order_id: ids.order,
        x: 0,
        y: 0,
        length_cm: 150,
        width_cm: 80,
        height_cm: 80,
        weight_kg: 600,
      };
      return {
        route_id: `route-${index + 1}`,
        vehicle_id: vehicles[index].id,
        // The producer signs the operating branch for each company-wide route.
        ...(companyWide ? { managing_branch_id: vehicles[index].homeBranchId } : {}),
        service_day_index: 0,
        start_time_sec: 0,
        end_time_sec: 1800,
        plate_number: vehicles[index].plateNumber,
        vehicle_length_cm: vehicles[index].vehicleTypeRecord.lengthCm,
        vehicle_width_cm: vehicles[index].vehicleTypeRecord.widthCm,
        driver_id: drivers[index].id,
        driver_name: drivers[index].fullName,
        driver_license_class: drivers[index].licenseClass,
        total_distance_km: 10,
        total_duration_minutes: 30,
        stops: [
          {
            sequence: 1,
            location_id: pickupStopId,
            location_name: 'Kho integration',
            stop_type: 'PICKUP' as const,
            order_id: ids.order,
            allocation_id: `${ids.order}::split:${index + 1}`,
            order_stop_id: ids.pickup,
            latitude: 12,
            longitude: 109,
            arrival_time_sec: 60,
            departure_time_sec: 120,
            travel_time_sec: 60,
            waiting_time_sec: 0,
            service_time_sec: 60,
            items_loaded: [packageItemId],
            items_unloaded: [],
            current_weight_kg: 600,
          },
          {
            sequence: 2,
            location_id: deliveryStopId,
            location_name: 'Khách integration',
            stop_type: 'DELIVERY' as const,
            order_id: ids.order,
            allocation_id: `${ids.order}::split:${index + 1}`,
            order_stop_id: ids.delivery,
            latitude: 12.1,
            longitude: 109.1,
            arrival_time_sec: 1200,
            departure_time_sec: 1260,
            travel_time_sec: 1080,
            waiting_time_sec: 0,
            service_time_sec: 60,
            items_loaded: [],
            items_unloaded: [packageItemId],
            current_weight_kg: 0,
          },
        ],
        spatial_validation: {
          is_valid: true,
          max_weight_kg: 600,
          max_area_cm2: 12_000,
          step_states: [
            {
              step_index: 1,
              stop_id: pickupStopId,
              stop_type: 'PICKUP',
              action_description: 'Xếp một kiện',
              placed_items: [placedItem],
              current_weight_kg: 600,
              current_occupied_area_cm2: 12_000,
              floor_area_cm2: 60_000,
              weight_utilization_percent: 60,
              area_utilization_percent: 20,
              is_valid: true,
              package_access_paths: [],
            },
            {
              step_index: 2,
              stop_id: deliveryStopId,
              stop_type: 'DELIVERY',
              action_description: 'Dỡ một kiện',
              placed_items: [],
              current_weight_kg: 0,
              current_occupied_area_cm2: 0,
              floor_area_cm2: 60_000,
              weight_utilization_percent: 0,
              area_utilization_percent: 0,
              is_valid: true,
              package_access_paths: [],
            },
          ],
        },
        cost,
      };
    };
    const routes = [route(0), route(1)];
    const deferredOrder = await prisma.order.create({ data: {
      id: ids.deferredOrder, customerId: ids.customer, branchId: ids.branch,
      orderNumber: `DEFER-${suffix}`, status: OrderStatus.CONFIRMED,
    } });
    const departure = new Date(Date.now() + 60_000);
    const proposal = {
      branchId: ids.branch,
      ...(companyWide ? { companyWide: true } : {}),
      planningEpochIso: departure.toISOString(),
      expiresAt: optimizationProposalExpiry(departure, routes),
      resources: {
        orders: [{ id: order.id, version: order.version }],
        vehicles: vehicles.map((vehicle) => ({
          id: vehicle.id,
          updatedAt: vehicle.updatedAt.toISOString(),
          vehicleTypeUpdatedAt: vehicle.vehicleTypeRecord.updatedAt.toISOString(),
        })),
        drivers: drivers.map((driver) => ({
          id: driver.id,
          updatedAt: driver.updatedAt.toISOString(),
        })),
      },
      result: {
        job_id: `job-${suffix}`,
        status: 'SUCCESS' as const,
        routes,
        unassigned_orders: [],
        rolling_dispatch: {
          readyOrderCount: 3, estimatedOrderCount: 1, candidateOrderCount: 2, scheduledOrderCount: 1,
          outsideCandidateCount: 1, deferredLatePenaltyEstimateVnd: 0,
          deferredOrders: [{ order_id: deferredOrder.id, order_number: deferredOrder.orderNumber,
            reason_code: 'DEFERRED_ROLLING_DISPATCH', reason_message: 'Chờ đợt sau.' }],
        },
        total_distance_km: 20,
        total_duration_minutes: 60,
        total_cost_vnd: 0,
        diagnostics: [],
      },
    };
    const dto = {
      proposal,
      signature: signOptimizationProposal(proposal, secret),
    };
    const user: Principal = { id: ids.actor, role: Role.ADMIN, username: 'test', fullName: 'Test', sessionId: 'test', grants: [{ role: 'ADMIN', scopeType: 'COMPANY', branchId: null, permissions: ['trips.plan', 'trips.read', ...(publishOnApply ? ['trips.publishSchedule'] : [])] }] };

    const sourceJob = companyWide ? await prisma.optimizationJob.create({ data: {
      branchId: ids.branch, createdById: ids.actor, idempotencyKey: suffix,
      status: 'SUCCEEDED', parameters: { companyWide: true }, requestHash: suffix,
      requestSnapshot: { companyWide: true },
    } }) : undefined;
    const apply = (input: typeof dto, actor = user) =>
      service.applyAutomaticOptimization(input, actor, sourceJob?.id);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(departure.getTime());
    try {
      await expect(apply(dto)).rejects.toThrow(/hết hạn/);
    } finally {
      clock.mockRestore();
    }
    if (companyWide) {
      const dispatcher: Principal = { ...user, role: Role.DISPATCHER,
        grants: [{ role: 'DISPATCHER', scopeType: 'BRANCH', branchId: ids.branch, permissions: ['trips.plan'] }] };
      await expect(apply(dto, dispatcher)).rejects.toMatchObject({ status: 403 });
      const wrongBranch = structuredClone(proposal);
      wrongBranch.result.routes[1].managing_branch_id = ids.branch;
      await expect(apply({
        proposal: wrongBranch, signature: signOptimizationProposal(wrongBranch, secret),
      })).rejects.toMatchObject({ status: 403 });
    }

    // Fail on the second trip after the first was inserted: the whole order must roll back.
    const corrupt = structuredClone(proposal);
    corrupt.result.routes[1].spatial_validation.step_states[0].placed_items[0].weight_kg = 601;
    await expect(apply({ proposal: corrupt, signature: signOptimizationProposal(corrupt, secret) })).rejects.toThrow(/Package/);
    expect(await prisma.trip.count({ where: { managingBranchId: { in: [ids.branch, ids.otherBranch] } } })).toBe(0);
    expect(await prisma.allocation.count({ where: { packageId: { in: packageIds } } })).toBe(0);
    expect(await prisma.package.count({ where: { id: { in: packageIds }, status: PackageStatus.READY } })).toBe(2);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: ids.order } })).version).toBe(order.version);

    // A valid physical ID from another trip must not enter this trip's load plan.
    const crossTrip = structuredClone(proposal);
    crossTrip.result.routes[1].spatial_validation.step_states[0].placed_items[0].item_id =
      proposal.result.routes[0].spatial_validation.step_states[0].placed_items[0].item_id;
    await expect(apply({ proposal: crossTrip, signature: signOptimizationProposal(crossTrip, secret) })).rejects.toThrow(/Package/);
    expect(await prisma.trip.count({ where: { managingBranchId: { in: [ids.branch, ids.otherBranch] } } })).toBe(0);
    expect(await prisma.allocation.count({ where: { packageId: { in: packageIds } } })).toBe(0);
    expect(await prisma.package.count({ where: { id: { in: packageIds }, status: PackageStatus.READY } })).toBe(2);

    const startedAt = new Date();
    const outcomes = await Promise.allSettled([
      apply(dto),
      apply(dto),
    ]);
    if (outcomes.every((outcome) => outcome.status === 'rejected')) {
      throw new Error(
        outcomes
          .map((outcome) =>
            outcome.status === 'rejected'
              ? String(outcome.reason?.message ?? outcome.reason)
              : 'fulfilled',
          )
          .join(' | '),
      );
    }

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    expect(await prisma.trip.count({ where: { managingBranchId: { in: [ids.branch, ids.otherBranch] } } })).toBe(2);
    expect(
      await prisma.order.findUniqueOrThrow({ where: { id: ids.order } }),
    ).toMatchObject({ status: OrderStatus.ASSIGNED, version: order.version + 1 });
    expect(
      await prisma.package.count({
        where: { orderId: ids.order, status: PackageStatus.ALLOCATED },
      }),
    ).toBe(2);

    expect(await prisma.order.findUniqueOrThrow({ where: { id: deferredOrder.id } })).toMatchObject({
      status: OrderStatus.CONFIRMED, version: deferredOrder.version,
    });
    expect(await prisma.stopTask.count({ where: { orderId: deferredOrder.id } })).toBe(0);
    const tasks = await prisma.stopTask.findMany({
      where: { orderId: ids.order },
      include: { tripStop: true },
    });
    expect(tasks).toHaveLength(4);
    if (sourceJob) {
      expect(await prisma.optimizationJob.findUnique({ where: { id: sourceJob.id } })).toMatchObject({ status: 'APPLIED' });
      expect(new Set(tasks.map(task => task.tripStop.tripId)).size).toBe(2);
      const trips = await prisma.trip.findMany({ where: { id: { in: tasks.map(task => task.tripStop.tripId) } } });
      expect(trips.map(trip => trip.managingBranchId).sort()).toEqual([ids.branch, ids.otherBranch].sort());
      if (publishOnApply) {
        expect(outcomes).toContainEqual(expect.objectContaining({ status: 'fulfilled', value: expect.objectContaining({ publishedTripCount: 2 }) }));
        expect(trips).toEqual(expect.arrayContaining(trips.map(trip => expect.objectContaining({
          id: trip.id, status: TripStatus.DISPATCHED, version: 2, approvedPlanVersion: 1, approvedPlanById: ids.actor,
        }))));
        const tripIds = trips.map(trip => trip.id);
        expect(await prisma.driverAssignment.count({ where: { tripId: { in: tripIds }, offeredAt: { gte: startedAt } } })).toBe(2);
        expect(await prisma.outboxEvent.count({ where: { aggregateId: { in: tripIds }, eventType: 'TRIP_PUBLISHED' } })).toBe(2);
        return;
      }
    }
    for (const packageId of packageIds) {
      expect(
        new Set(
          tasks
            .filter((task) => task.packageId === packageId)
            .map((task) => task.tripStop.tripId),
        ).size,
      ).toBe(1);
    }

    const originalTrips = await prisma.trip.findMany({
      where: { id: { in: tasks.map(task => task.tripStop.tripId) } },
      select: { id: true, version: true },
    });
    const replanJob = await prisma.optimizationJob.create({ data: {
      branchId: ids.branch, createdById: ids.actor, idempotencyKey: `${suffix}-replan`,
      status: 'SUCCEEDED', parameters: { companyWide, reoptimizeRemaining: true, rollingDispatch: !companyWide },
      requestHash: `${suffix}-replan`, requestSnapshot: { replacementTrips: originalTrips },
    } });
    const replanProposal = {
      ...proposal,
      planningEpochIso: new Date(Date.now() + 120_000).toISOString(),
      replacementTrips: originalTrips,
      resources: { ...proposal.resources, orders: [{ id: order.id, version: order.version + 1 }] },
      result: { ...proposal.result, rolling_dispatch: companyWide ? undefined : proposal.result.rolling_dispatch, job_id: replanJob.id },
    };
    const replan = (input = replanProposal) => service.applyAutomaticOptimization(
      { proposal: input, signature: signOptimizationProposal(input, secret) }, user, replanJob.id,
    );
    const oneOldTrip = originalTrips[0].id;
    const oldScope = { tripId: { in: originalTrips.map(trip => trip.id) } };
    const readAssignments = () => prisma.driverAssignment.findMany({
      where: oldScope, orderBy: { id: 'asc' },
    });
    const before = await readAssignments();
    expect(before).toHaveLength(2);
    await prisma.trip.update({ where: { id: oneOldTrip }, data: { status: TripStatus.DISPATCHED } });
    await expect(replan()).rejects.toThrow(/phát hành/);
    expect(await prisma.allocation.count({ where: { packageId: { in: packageIds }, releasedAt: null } })).toBe(2);
    await prisma.trip.update({ where: { id: oneOldTrip }, data: { status: TripStatus.PLANNED } });

    const invalidReplan = structuredClone(replanProposal);
    invalidReplan.result.routes[1].spatial_validation.step_states[0].placed_items[0].weight_kg = 601;
    await expect(replan(invalidReplan)).rejects.toThrow(/Package/);
    expect(await readAssignments()).toEqual(before);
    expect(await prisma.resourceReservation.count({ where: { ...oldScope, status: 'HELD' } })).toBe(4);
    expect(await prisma.trip.count({ where: {
      id: { in: originalTrips.map(trip => trip.id) }, status: TripStatus.PLANNED,
    } })).toBe(2);

    const results = await Promise.allSettled([replan(), replan()]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(await readAssignments()).toEqual(before.map(row => ({
      ...row, status: 'CANCELLED', version: row.version + 1,
    })));
    expect(await prisma.driverAssignment.count({ where: {
      driverId: { in: [ids.driverOne, ids.driverTwo] }, status: 'ASSIGNED',
    } })).toBe(2);
    expect(await prisma.trip.count({ where: {
      id: { in: originalTrips.map(trip => trip.id) }, status: TripStatus.CANCELLED,
    } })).toBe(2);
    const activeAllocations = await prisma.allocation.findMany({
      where: { packageId: { in: packageIds }, releasedAt: null },
      select: { tripId: true, packageId: true },
    });
    expect(activeAllocations.map(row => row.packageId).sort()).toEqual([...packageIds].sort());
    expect(activeAllocations.every(row => originalTrips.every(trip => trip.id !== row.tripId))).toBe(true);
    expect(await prisma.resourceReservation.count({
      where: { tripId: { in: originalTrips.map(trip => trip.id) }, status: 'RELEASED' },
    })).toBe(4);
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      status: OrderStatus.ASSIGNED, version: order.version + 2,
    });
  });
});
