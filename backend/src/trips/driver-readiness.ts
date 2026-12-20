import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { DriverShift, Prisma } from '@prisma/client';
import { MapboxService } from '../mapbox/mapbox.service';
import { driverWithHubAccount } from '../auth/access';
import { MANUAL_PLANNING_RADIUS_KM, manualPlanningDistanceKm } from './manual-planning-radius';

export async function requireHubDriverAccount(db: Prisma.TransactionClient, driverId: string, branchId: string) {
  if (!await db.driver.count({ where: { id: driverId, ...driverWithHubAccount(branchId) } })) {
    throw new ConflictException({
      code: 'HUB_DRIVER_ACCOUNT_REQUIRED',
      message: 'Tài xế chính cần tài khoản đang hoạt động và có quyền nhận chuyến tại chi nhánh này.',
    });
  }
}

export async function driverArrivalEvidence(
  db: Prisma.TransactionClient,
  mapbox: MapboxService,
  driverId: string,
  departureAt: Date,
  depot: { latitude: number; longitude: number },
  manualHubPlan = false,
) {
  const shift = await db.driverShift.findFirst({ where: {
    driverId, status: 'ACTIVE', startsAt: { lte: departureAt }, endsAt: { gt: departureAt },
  }, orderBy: { startsAt: 'desc' } });
  if (!shift || !shift.readyAt || shift.readyLatitude === null || shift.readyLongitude === null || !shift.readyAddress) {
    throw new ConflictException({ code: 'DRIVER_READY_LOCATION_MISSING', message: 'Ca tài xế chưa có điểm và thời gian sẵn sàng nhận việc.' });
  }
  if (manualHubPlan && manualPlanningDistanceKm(
    { latitude: shift.readyLatitude, longitude: shift.readyLongitude }, depot,
  ) > MANUAL_PLANNING_RADIUS_KM) {
    throw new ConflictException({ code: 'DRIVER_OUTSIDE_MANUAL_PLANNING_RADIUS', message: 'Điểm sẵn sàng của tài xế cách kho xuất phát quá 50 km.' });
  }
  let travelSeconds = 0;
  if (shift.readyLatitude !== depot.latitude || shift.readyLongitude !== depot.longitude) {
    const route = await mapbox.getRoute([
      [shift.readyLongitude, shift.readyLatitude], [depot.longitude, depot.latitude],
    ]);
    if (!Number.isFinite(route.durationMinutes) || route.durationMinutes < 0) {
      throw new ServiceUnavailableException('Không xác minh được thời gian tài xế đến nhận xe');
    }
    travelSeconds = Math.ceil(route.durationMinutes * 60);
  }
  if (shift.readyAt.getTime() + travelSeconds * 1000 > departureAt.getTime()) {
    throw new ConflictException({ code: 'DRIVER_CANNOT_REACH_START', message: 'Tài xế không đủ thời gian đi từ điểm sẵn sàng đến nhận xe.' });
  }
  return { shiftId: shift.id, shiftVersion: shift.version, readyAt: shift.readyAt.toISOString(),
    readyLatitude: shift.readyLatitude, readyLongitude: shift.readyLongitude,
    depotLatitude: depot.latitude, depotLongitude: depot.longitude,
    travelSeconds, provider: mapbox.routingSource?.provider ?? 'MAPBOX', checkedAt: new Date().toISOString() };
}

export async function assertDriverArrivalCurrent(db: Prisma.TransactionClient,
  evidence: Awaited<ReturnType<typeof driverArrivalEvidence>>, driverId?: string) {
  const shift = await db.driverShift.findUnique({ where: { id: evidence.shiftId } });
  assertArrivalShift(shift, evidence, driverId);
}

export function assertArrivalShift(shift: DriverShift | null | undefined,
  evidence: Awaited<ReturnType<typeof driverArrivalEvidence>>, driverId?: string) {
  if (!shift || shift.id !== evidence.shiftId || (driverId !== undefined && shift.driverId !== driverId) || shift.status !== 'ACTIVE' || shift.version !== evidence.shiftVersion ||
      shift.readyAt?.toISOString() !== evidence.readyAt || shift.readyLatitude !== evidence.readyLatitude || shift.readyLongitude !== evidence.readyLongitude) {
    throw new ConflictException('Điểm hoặc thời gian sẵn sàng đã thay đổi; hãy lập lại phương án');
  }
}

export function parseDriverArrivalEvidence(value: unknown): Awaited<ReturnType<typeof driverArrivalEvidence>> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ConflictException('Thiếu bằng chứng vị trí sẵn sàng của tài xế.');
  const row = value as Record<string, unknown>;
  if (typeof row.shiftId !== 'string' || typeof row.shiftVersion !== 'number' || !Number.isInteger(row.shiftVersion) || row.shiftVersion < 1
    || typeof row.readyAt !== 'string' || !Number.isFinite(Date.parse(row.readyAt))
    || typeof row.readyLatitude !== 'number' || !Number.isFinite(row.readyLatitude) || typeof row.readyLongitude !== 'number' || !Number.isFinite(row.readyLongitude)
    || typeof row.depotLatitude !== 'number' || !Number.isFinite(row.depotLatitude) || typeof row.depotLongitude !== 'number' || !Number.isFinite(row.depotLongitude)
    || typeof row.travelSeconds !== 'number' || !Number.isInteger(row.travelSeconds) || row.travelSeconds < 0
    || (row.provider !== 'MAPBOX' && row.provider !== 'VALHALLA') || typeof row.checkedAt !== 'string' || !Number.isFinite(Date.parse(row.checkedAt))) throw new ConflictException('Bằng chứng vị trí sẵn sàng của tài xế không hợp lệ.');
  return { shiftId: row.shiftId, shiftVersion: row.shiftVersion, readyAt: row.readyAt, readyLatitude: row.readyLatitude, readyLongitude: row.readyLongitude,
    depotLatitude: row.depotLatitude, depotLongitude: row.depotLongitude, travelSeconds: row.travelSeconds, provider: row.provider, checkedAt: row.checkedAt };
}
