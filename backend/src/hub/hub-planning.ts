import { occupyingAssignment } from '../trips/replacement-driver-schedule';
import { VEHICLE_HOME_DEPOT_SELECT } from '../trips/vehicle-planning-start';
import { isHubOrder } from '../orders/hub-order-mode';
import { ConflictException } from '@nestjs/common';
import { HubVehicleUseApproval, Prisma } from '@prisma/client';
import { recoveryPackageReady, relayIntake, relayPackageReady, requireRelayWarehouse } from './hub-relay';
import { currentHubRouteWhere } from './hub-service-routes';
import { excludedSourcePackages } from './source-intake-damage';

type VehicleGeometry = { heightCm: number; widthCm: number; rearDoorHeightMm: number | null; rearDoorWidthMm: number | null };

export function hasHubDoorMeasurements<T extends VehicleGeometry>(type: T): type is T & { rearDoorHeightMm: number; rearDoorWidthMm: number } {
  const { rearDoorHeightMm: height, rearDoorWidthMm: width } = type;
  return height !== null && height > 0 && height <= type.heightCm * 10 &&
    width !== null && width > 0 && width <= type.widthCm * 10;
}

export function hubVehicleGeometry(type: VehicleGeometry) {
  if (!hasHubDoorMeasurements(type)) throw new ConflictException({ code: 'HUB_DOOR_MEASUREMENTS_REQUIRED', message: 'Cần khai báo kích thước cửa sau hợp lệ trước khi lập chuyến liên kho.' });
  // The existing solver has one height bound. Using the doorway height is conservative:
  // it cannot approve a lifting path through a lower opening by using the full interior height.
  return { height_cm: Math.min(type.heightCm, type.rearDoorHeightMm / 10), door_width_cm: type.rearDoorWidthMm / 10 };
}

type VehiclePresence = {
  warehousePresenceLocationId: string | null;
  warehousePresentSince: Date | null;
  currentLatitude: number | null;
  currentLongitude: number | null;
};
type WarehousePosition = { locationId: string; latitude: number; longitude: number };

const releasedTrip: Prisma.TripWhereInput = { status: { in: ['DISPATCHED', 'IN_PROGRESS'] } };
export const vehicleWithoutReleasedHubTrip: Prisma.VehicleWhereInput = {
  trips: { none: releasedTrip },
};

export const hubDepartureLocation = {
  active: true, type: 'CENTRAL_WAREHOUSE', managingBranch: { active: true },
} satisfies Prisma.LocationWhereInput;

export const hubVehiclePresenceSelect = {
  id: true, code: true, name: true, address: true, latitude: true, longitude: true,
  active: true, type: true, managingBranchId: true, managingBranch: { select: { active: true, timezone: true } },
} satisfies Prisma.LocationSelect;

function hasBranchConstraint(branch: string | Prisma.StringFilter): boolean {
  return typeof branch === 'string' || Object.values(branch).some(value => value !== undefined);
}

const turnaroundMs = 8 * 60 * 60 * 1000;

// Forecasts are only for automatic planning. Publication still needs actual check-in.
function pendingReturn(start: Date): Prisma.TripWhereInput {
  return {
    status: 'IN_PROGRESS', actualStartTime: { not: null }, actualEndTime: null,
    plannedEndTime: { gt: new Date(), lte: new Date(+start - turnaroundMs) },
    assignments: { some: occupyingAssignment },
  };
}

export function planningDriverWhere(start?: Date): Prisma.DriverWhereInput {
  if (!start || +start <= Date.now()) return { status: 'AVAILABLE' };
  return {
    OR: [
      { status: 'AVAILABLE' },
      {
        status: 'ON_DUTY',
        reservations: { none: { startsAt: { lte: start }, endsAt: { gt: start }, status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] } } },
        assignments: {
          some: { ...occupyingAssignment, trip: pendingReturn(start), endTime: { lte: new Date(+start - turnaroundMs) } },
          none: { ...occupyingAssignment, trip: { status: 'DISPATCHED' } },
        },
      },
    ],
  };
}

export function driverReturnDetails(start: Date) {
  return {
    assignments: {
      where: { ...occupyingAssignment, trip: { status: 'IN_PROGRESS' } },
      select: { trip: { select: { id: true, stops: {
        orderBy: { sequence: 'desc' }, take: 1, select: { stopType: true, latitude: true, longitude: true },
      } } } },
    },
    shifts: {
      where: { status: 'ACTIVE', startsAt: { lte: start }, endsAt: { gt: start } },
      orderBy: { startsAt: 'desc' }, take: 1,
      select: { readyAt: true, readyLatitude: true, readyLongitude: true },
    },
  } satisfies Prisma.DriverInclude;
}

// A shift recorded before departure cannot place a driver elsewhere at the end of a trip.
type ReturnDriver = Prisma.DriverGetPayload<{ include: ReturnType<typeof driverReturnDetails> }>;
export function canPlanDriver(driver: Pick<ReturnDriver, 'assignments' | 'shifts' | 'status'>, start: Date) {
  if (driver.status !== 'ON_DUTY') return true;
  const last = driver.assignments[0]?.trip.stops[0];
  const shift = driver.shifts[0];
  return driver.assignments.length === 1 && last?.stopType === 'DEPOT_END' &&
    !!shift?.readyAt && shift.readyAt <= start && shift.readyLatitude === last.latitude && shift.readyLongitude === last.longitude;
}

export const hubReleaseHistory = {
  where: releasedTrip,
  select: {
    status: true, actualStartTime: true, plannedEndTime: true,
    assignments: { select: { status: true } },
    stops: { orderBy: { sequence: 'desc' }, take: 1, select: { stopType: true, locationId: true } },
  },
} satisfies Prisma.TripFindManyArgs;

type Release = Prisma.TripGetPayload<{ select: typeof hubReleaseHistory.select }>;

export const planningHistory = {
  ...hubReleaseHistory,
  select: {
    ...hubReleaseHistory.select, id: true,
    stops: { ...hubReleaseHistory.select.stops, select: {
      ...hubReleaseHistory.select.stops.select,
      location: { select: { ...VEHICLE_HOME_DEPOT_SELECT, ...hubVehiclePresenceSelect } },
    } },
  },
} satisfies Prisma.TripFindManyArgs;

type PlanningRelease = Prisma.TripGetPayload<{ select: typeof planningHistory.select }>;

export function planningDeparture<T extends DepartureLocation>(vehicle: DepartureVehicle & { status: string; warehousePresenceLocation?: T | null }, trips: PlanningRelease[], start?: Date) {
  if (vehicle.status !== 'ON_TRIP') {
    return canReuseHubVehicle(vehicle.warehousePresenceLocationId, trips, start) ? hubVehicleDeparture<T>(vehicle) : null;
  }
  const [trip] = trips;
  const last = trip?.stops[0];
  const location = last?.location;
  if (!start || trips.length !== 1 || trip.status !== 'IN_PROGRESS' || !trip.actualStartTime ||
      trip.plannedEndTime.getTime() <= Date.now() || +start - +trip.plannedEndTime < turnaroundMs ||
      last?.stopType !== 'DEPOT_END' || !location?.active || !location.managingBranch?.active ||
      location.type !== 'CENTRAL_WAREHOUSE' || location.managingBranchId !== vehicle.homeBranchId) return null;
  return { location, branchId: vehicle.homeBranchId, since: trip.plannedEndTime };
}

// The departure must match the previous route's final depot, not just a stop along the way.
export function canReuseHubVehicle(
  locationId: string | null, releases: Release[], start?: Date,
): boolean {
  return releases.every(trip => {
    if (!start || !(start.getTime() > Date.now()) || trip.status !== 'DISPATCHED' ||
        trip.actualStartTime || !trip.assignments.length || trip.plannedEndTime > start) return false;
    if (trip.assignments.every(a => occupyingAssignment.status.notIn.includes(a.status))) return true;
    const last = trip.stops[0];
    return !!locationId && last?.stopType === 'DEPOT_END' && last.locationId === locationId &&
      start.getTime() - trip.plannedEndTime.getTime() >= turnaroundMs;
  });
}

export function blockingHubTrip(start?: Date): Prisma.TripWhereInput {
  if (!start || !(start.getTime() > Date.now())) return releasedTrip;
  return {
    OR: [
      { status: 'IN_PROGRESS' },
      { status: 'DISPATCHED', OR: [
        { plannedEndTime: { gt: start } },
        { actualStartTime: { not: null } },
        { assignments: { some: occupyingAssignment }, plannedEndTime: { gt: new Date(start.getTime() - turnaroundMs) } },
        { assignments: { none: {} } },
      ] },
    ],
  };
}

export function hubPlanningVehicleWhere(branch: string | Prisma.StringFilter, start?: Date): Prisma.VehicleWhereInput {
  const constrained = hasBranchConstraint(branch);
  const available: Prisma.VehicleWhereInput = {
    status: 'AVAILABLE', trips: { none: blockingHubTrip(start) },
    warehousePresentSince: { not: null },
    warehousePresenceLocation: constrained ? { ...hubDepartureLocation, managingBranchId: branch } : { ...hubDepartureLocation },
    // Prisma drops `{ homeBranchId: {} }` inside `OR`, reducing unconstrained ALL queries to approvals only.
    ...(constrained
      ? { OR: [{ homeBranchId: branch }, { hubUseApprovals: { some: { recipientBranchId: branch, tripId: null } } }] }
      : { homeBranch: { active: true } }),
  };
  if (!start || +start <= Date.now()) return available;
  const instant = { startsAt: { lte: start }, OR: [{ endsAt: null }, { endsAt: { gt: start } }] };
  return {
    OR: [available, {
      reservations: { none: { status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] }, startsAt: { lte: start }, endsAt: { gt: start } } },
      unavailability: { none: { status: 'ACTIVE', ...instant } },
      status: 'ON_TRIP', homeBranchId: branch, homeBranch: { active: true },
      trips: { some: pendingReturn(start) },
    }],
  };
}

type DepartureLocation = Prisma.LocationGetPayload<{ select: typeof hubVehiclePresenceSelect }>;
type DepartureVehicle = VehiclePresence & { id: string; homeBranchId: string; warehousePresenceLocation?: DepartureLocation | null };
type ApprovedVehicleUse = Pick<HubVehicleUseApproval,
  'id' | 'ownerBranchId' | 'recipientBranchId' | 'locationId' | 'warehousePresentSince' | 'tripId'>;

export function hubVehicleDeparture<T extends DepartureLocation>(vehicle: VehiclePresence & { warehousePresenceLocation?: T | null }) {
  const location = vehicle.warehousePresenceLocation;
  if (!location?.managingBranchId || !location.active || !location.managingBranch?.active || location.type !== 'CENTRAL_WAREHOUSE') return null;
  const since = confirmedVehiclePresence(vehicle, { ...location, locationId: location.id });
  return since ? { location, since, branchId: location.managingBranchId } : null;
}

export function matchingHubVehicleApproval<T extends ApprovedVehicleUse>(vehicle: DepartureVehicle, approvals: T[], tripId: string | null = null) {
  const departure = hubVehicleDeparture(vehicle);
  return departure && approvals.find(approval => approval.tripId === tripId && approval.ownerBranchId === vehicle.homeBranchId &&
    approval.recipientBranchId === departure.branchId && approval.locationId === departure.location.id &&
    approval.warehousePresentSince.getTime() === departure.since.getTime());
}

export async function requireHubVehicleUse(tx: Prisma.TransactionClient, vehicle: DepartureVehicle, branchId?: string, tripId: string | null = null) {
  const departure = hubVehicleDeparture(vehicle);
  if (!departure || (branchId && departure.branchId !== branchId)) {
    throw new ConflictException({ code: 'HUB_VEHICLE_CHECK_IN_REQUIRED', message: 'Cần xe có mặt tại kho xuất phát thuộc chi nhánh lập chuyến.' });
  }
  if (vehicle.homeBranchId === departure.branchId) return { ...departure, approvalId: null };
  const approval = await tx.hubVehicleUseApproval.findFirst({ where: {
    vehicleId: vehicle.id, ownerBranchId: vehicle.homeBranchId, ownerBranch: { active: true },
    recipientBranchId: departure.branchId, locationId: departure.location.id, warehousePresentSince: departure.since, tripId,
  } });
  if (!approval) throw new ConflictException({ code: 'HUB_VEHICLE_USE_APPROVAL_REQUIRED', message: 'Xe khác chi nhánh cần phê duyệt còn hiệu lực cho chuyến này.' });
  return { ...departure, approvalId: approval.id };
}

export async function bindHubVehicleUse(tx: Prisma.TransactionClient, approvalId: string | null, tripId: string) {
  if (!approvalId) return;
  const bound = await tx.hubVehicleUseApproval.updateMany({ where: { id: approvalId, tripId: null }, data: { tripId } });
  if (bound.count !== 1) throw new ConflictException('Phê duyệt sử dụng xe đã được gắn vào chuyến khác.');
}

export function confirmedVehiclePresence(vehicle: VehiclePresence, warehouse: WarehousePosition): Date | null {
  return vehicle.warehousePresenceLocationId === warehouse.locationId &&
    vehicle.currentLatitude === warehouse.latitude && vehicle.currentLongitude === warehouse.longitude
    ? vehicle.warehousePresentSince : null;
}

export function assertHubVehicleAtDepot(vehicle: VehiclePresence, depot: WarehousePosition) {
  if (!confirmedVehiclePresence(vehicle, depot)) {
    throw new ConflictException({
      code: 'HUB_VEHICLE_CHECK_IN_REQUIRED',
      message: 'Xe chưa có vị trí hợp lệ tại kho xuất phát. Điều phối viên cần đối soát vị trí xe.',
    });
  }
}

export function warehouseArrivalData(warehouse: WarehousePosition, observedAt: Date) {
  return {
    warehousePresenceLocationId: warehouse.locationId, warehousePresentSince: observedAt,
    currentLatitude: warehouse.latitude, currentLongitude: warehouse.longitude, lastLocationAt: observedAt,
  };
}

export async function assertHubPlanningOrders(tx: Prisma.TransactionClient, ids: string[], status: 'READY' | 'ALLOCATED', tripId?: string,
  relayLeg?: 'INBOUND' | 'OUTBOUND', branchId?: string, partialRecovery = false) {
  const orders = await tx.order.findMany({ where: { id: { in: ids } }, include: { stops: true,
    packages: { where: { NOT: excludedSourcePackages } } } });
  return assertLoadedHubPlanningOrders(tx, orders, status, tripId, relayLeg, branchId, partialRecovery);
}

// The caller must load the source packages with excludedSourcePackages filtered out.
export async function assertLoadedHubPlanningOrders(
  tx: Prisma.TransactionClient,
  orders: Prisma.OrderGetPayload<{ include: { stops: true; packages: true } }>[],
  status: 'READY' | 'ALLOCATED', tripId?: string, relayLeg?: 'INBOUND' | 'OUTBOUND',
  branchId?: string, partialRecovery = false,
) {
  const ids = orders.map(order => order.id);
  const hubs = orders.filter(isHubOrder);
  if (!hubs.length) return;
  if (hubs.length !== orders.length) throw new ConflictException('Không ghép luồng liên kho với luồng giao địa chỉ cũ.');
  const now = new Date();
  const locationIds = [...new Set(hubs.flatMap(o => o.stops.flatMap(s => s.locationId ? [s.locationId] : [])))].sort();
  if (locationIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(locationIds)}) ORDER BY id FOR SHARE`);
  const checks: { source: string; destination: string; packageIds: string[] }[] = [];
  const allocated = tripId ? await tx.package.findMany({ where: {
    orderId: { in: ids }, allocations: { some: { tripId, releasedAt: null } },
  } }) : null;
  for (const order of hubs) {
    if (!order.hubPaidAt && (order.hubEstimatedAmountVnd != null || (order.hubFinalAmountVnd ?? 0) > 0)) {
      throw new ConflictException({ code: 'HUB_WAREHOUSE_PAYMENT_REQUIRED', message: 'Kho chưa xác nhận thanh toán cho đơn liên kho.' });
    }
    const origin = order.stops.find(s => s.type === 'PICKUP')?.locationId;
    const final = order.stops.find(s => s.type === 'DELIVERY')?.locationId;
    if (!!order.hubRelayLocationId !== !!relayLeg || (relayLeg && orders.length !== 1)) {
      throw new ConflictException('Đơn trung chuyển cần lập một chuyến riêng cho từng chặng bằng bàn điều phối.');
    }
    if (partialRecovery && (relayLeg || orders.length !== 1 || order.branchId !== branchId)) {
      throw new ConflictException('Chỉ được lập lại phần hàng của đơn thuộc chi nhánh quản lý.');
    }
    const relay = order.hubRelayLocationId && origin && final
      ? await requireRelayWarehouse(tx, order.hubRelayLocationId, origin, final) : null;
    if (relayLeg && (!relay || (relayLeg === 'INBOUND' ? order.branchId : relay.managingBranchId) !== branchId)) {
      throw new ConflictException('Chặng vận chuyển ngoài phạm vi chi nhánh.');
    }
    const source = relayLeg === 'OUTBOUND' ? relay?.id : origin;
    const destination = relayLeg === 'INBOUND' ? relay?.id : final;
    if (!source || !destination || source === destination || order.reviewStatus !== 'APPROVED' || !order.serviceConfirmedAt ||
      order.packageDataStatus === 'INTAKE_REVIEW' || order.hubCancelReason) throw new ConflictException('Đơn chưa đủ điều kiện vận chuyển liên kho hoặc đang chờ hủy.');
    const packages = allocated ? allocated.filter(pkg => pkg.orderId === order.id)
      : relayLeg === 'OUTBOUND' || partialRecovery ? await tx.package.findMany({ where: {
        orderId: order.id, ...(partialRecovery ? recoveryPackageReady : relayPackageReady), currentLocationId: source,
      } })
      : order.packages;
    if (!packages.length || packages.some(p => p.status !== status || p.currentLocationId !== source || p.currentTripId)) throw new ConflictException('Kiện không còn sẵn sàng tại kho nguồn.');
    checks.push({ source, destination, packageIds: packages.map(pkg => pkg.id) });
  }

  // Lock all candidate lanes in a stable order, then recheck the same rows under lock.
  const lanes = [...new Map(checks.map(({ source, destination }) => [
    JSON.stringify([source, destination]), { sourceLocationId: source, destinationLocationId: destination },
  ])).values()];
  const where = { AND: [currentHubRouteWhere(now), { OR: lanes }] };
  const routes = await tx.warehouseServiceRoute.findMany({ where, select: { id: true } });
  if (!routes.length) throw new ConflictException('Tuyến phục vụ hoặc kho không còn hoạt động.');
  const routeIds = routes.map(route => route.id);
  await tx.$queryRaw(Prisma.sql`SELECT id FROM warehouse_service_routes WHERE id IN (${Prisma.join(routeIds)}) ORDER BY id FOR SHARE`);
  const active = await tx.warehouseServiceRoute.findMany({
    where: { ...where, id: { in: routeIds } }, select: { sourceLocationId: true, destinationLocationId: true },
  });
  if (lanes.some(lane => !active.some(r => r.sourceLocationId === lane.sourceLocationId &&
    r.destinationLocationId === lane.destinationLocationId))) throw new ConflictException('Tuyến phục vụ đã thay đổi.');

  const missing = 'Thiếu xác nhận kiểm đếm thực tế tại kho lấy hàng của chặng.';
  if (relayLeg === 'OUTBOUND') {
    const { source, packageIds } = checks[0];
    const received = await tx.package.count({ where: { id: { in: packageIds }, warehouseReceiptItems: { some: {
      ...relayIntake, receipt: { ...relayIntake.receipt, locationId: source },
    } } } });
    if (received !== packageIds.length) throw new ConflictException(missing);
    return;
  }
  const expected = new Map(checks.flatMap(({ source, packageIds }) => packageIds.map(id => [id, source] as const)));
  const receipts = await tx.warehouseReceiptItem.findMany({
    where: { packageId: { in: [...expected.keys()] }, result: 'RECEIVED', condition: 'GOOD',
      receipt: { status: 'CONFIRMED', receiptType: 'FROM_SHIPPER' } },
    select: { packageId: true, receipt: { select: { locationId: true } } },
  });
  const received = new Set<string>();
  for (const row of receipts) {
    if (expected.get(row.packageId) !== row.receipt.locationId) continue;
    if (received.has(row.packageId)) throw new ConflictException(missing);
    received.add(row.packageId);
  }
  if (received.size !== expected.size) throw new ConflictException(missing);
}
