import { isHubOrder } from '../orders/hub-order-mode';
import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { recoveryPackageReady, relayIntake, relayPackageReady, requireRelayWarehouse } from './hub-relay';

type VehicleGeometry = { heightCm: number; widthCm: number; rearDoorHeightMm: number | null; rearDoorWidthMm: number | null };

function hasHubDoorMeasurements<T extends VehicleGeometry>(type: T): type is T & { rearDoorHeightMm: number; rearDoorWidthMm: number } {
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

export const hubPlanningVehicleWhere = {
  trips: { none: { status: { in: ['DISPATCHED', 'IN_PROGRESS'] } } },
} satisfies Prisma.VehicleWhereInput;

type VehicleWarehousePresence = {
  warehousePresenceLocationId: string | null;
  warehousePresentSince: Date | null;
  currentLatitude: number | null;
  currentLongitude: number | null;
};

export function hasHubVehicleCheckIn(vehicle: VehicleWarehousePresence, depot: { locationId: string; latitude: number; longitude: number }) {
  return vehicle.warehousePresentSince !== null && vehicle.warehousePresenceLocationId === depot.locationId &&
    vehicle.currentLatitude === depot.latitude && vehicle.currentLongitude === depot.longitude;
}

export function hubVehiclePlanningIssue(vehicle: VehicleWarehousePresence & {
  homeBranchId: string;
  homeDepotLocation: { id: string; active: boolean; type: string; managingBranchId: string | null; latitude: number; longitude: number } | null;
  vehicleTypeRecord: VehicleGeometry;
}) {
  const depot = vehicle.homeDepotLocation;
  if (!depot || !depot.active || depot.type !== 'CENTRAL_WAREHOUSE' || depot.managingBranchId !== vehicle.homeBranchId) return 'DEPOT_INVALID';
  if (!hasHubVehicleCheckIn(vehicle, { locationId: depot.id, latitude: depot.latitude, longitude: depot.longitude })) return 'CHECK_IN_REQUIRED';
  if (!hasHubDoorMeasurements(vehicle.vehicleTypeRecord)) return 'DOOR_MEASUREMENTS_REQUIRED';
  return null;
}

export function assertHubVehicleAtDepot(vehicle: { homeDepotLocationId: string | null; currentLatitude: number | null; currentLongitude: number | null; lastLocationAt: Date | null }, depot: { locationId: string; latitude: number; longitude: number }) {
  if (vehicle.homeDepotLocationId !== depot.locationId || !vehicle.lastLocationAt || vehicle.currentLatitude !== depot.latitude || vehicle.currentLongitude !== depot.longitude) {
    throw new ConflictException({ code: 'HUB_VEHICLE_CHECK_IN_REQUIRED', message: 'Cần kho xác nhận xe đang có mặt tại kho xuất phát trước khi lập kế hoạch.' });
  }
}

export async function assertHubPlanningOrders(tx: Prisma.TransactionClient, ids: string[], status: 'READY' | 'ALLOCATED', tripId?: string,
  relayLeg?: 'INBOUND' | 'OUTBOUND', branchId?: string, partialRecovery = false) {
  const orders = await tx.order.findMany({ where: { id: { in: ids } }, include: { stops: true, packages: true } });
  const hubs = orders.filter(isHubOrder);
  if (!hubs.length) return;
  if (hubs.length !== orders.length) throw new ConflictException('Không ghép luồng liên kho với luồng giao địa chỉ cũ.');
  const now = new Date();
  const locationIds = [...new Set(hubs.flatMap(o => o.stops.flatMap(s => s.locationId ? [s.locationId] : [])))].sort();
  if (locationIds.length) await tx.$queryRaw(Prisma.sql`SELECT id FROM locations WHERE id IN (${Prisma.join(locationIds)}) ORDER BY id FOR SHARE`);
  for (const order of hubs) {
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
    if (!source || !destination || source === destination || order.reviewStatus !== 'APPROVED' || !order.serviceConfirmedAt || order.hubCancelReason) throw new ConflictException('Đơn chưa đủ điều kiện vận chuyển liên kho hoặc đang chờ hủy.');
    const routeWhere: Prisma.WarehouseServiceRouteWhereInput = { sourceLocationId: source, destinationLocationId: destination, active: true,
      effectiveFrom: { lte: now }, OR: [{ effectiveTo: null }, { effectiveTo: { gt: now } }],
      sourceLocation: { active: true, managingBranch: { active: true } }, destinationLocation: { active: true, managingBranch: { active: true } } };
    const route = await tx.warehouseServiceRoute.findFirst({ where: routeWhere });
    if (!route) throw new ConflictException('Tuyến phục vụ hoặc kho không còn hoạt động.');
    await tx.$queryRaw`SELECT id FROM warehouse_service_routes WHERE id=${route.id} FOR SHARE`;
    if (!await tx.warehouseServiceRoute.count({ where: { id: route.id, ...routeWhere } })) throw new ConflictException('Tuyến phục vụ đã thay đổi.');
    const packages = tripId ? await tx.package.findMany({ where: { orderId: order.id, allocations: { some: { tripId, releasedAt: null } } } })
      : relayLeg === 'OUTBOUND' || partialRecovery ? await tx.package.findMany({ where: {
        orderId: order.id, ...(partialRecovery ? recoveryPackageReady : relayPackageReady), currentLocationId: source,
      } })
      : order.packages;
    if (!packages.length || packages.some(p => p.status !== status || p.currentLocationId !== source || p.currentTripId)) throw new ConflictException('Kiện không còn sẵn sàng tại kho nguồn.');
    const packageIds = packages.map(p => p.id);
    const received = relayLeg === 'OUTBOUND'
      ? await tx.package.count({ where: { id: { in: packageIds }, warehouseReceiptItems: { some: { ...relayIntake,
        receipt: { ...relayIntake.receipt, locationId: source } } } } })
      : await tx.warehouseReceiptItem.count({ where: { packageId: { in: packageIds }, result: 'RECEIVED', condition: 'GOOD',
        receipt: { status: 'CONFIRMED', receiptType: 'FROM_SHIPPER', locationId: source } } });
    if (received !== packages.length) throw new ConflictException('Thiếu xác nhận kiểm đếm thực tế tại kho lấy hàng của chặng.');
  }
}
