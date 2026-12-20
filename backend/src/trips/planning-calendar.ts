import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { coversInterval, licenseValidUntilExclusive } from '../fleet/availability';

/** Temporal checks only; caller owns the shared 4101/4102 resource locks.
 * Spatial validation and travel-to-start remain separate mandatory checks.
 */
export async function assertPlanningCalendar(
  tx: Prisma.TransactionClient,
  vehicleId: string,
  driverId: string,
  startsAt: Date,
  endsAt: Date,
  excludeTripId?: string,
): Promise<void> {
  const overlap = { startsAt: { lt: endsAt }, endsAt: { gt: startsAt } };
  const [driver, shifts, block, reservation] = await Promise.all([
    tx.driver.findUnique({ where: { id: driverId }, include: { employee: true } }),
    tx.driverShift.findMany({ where: { driverId, status: 'ACTIVE', ...overlap } }),
    tx.vehicleUnavailability.findFirst({ where: {
      vehicleId, status: 'ACTIVE', startsAt: { lt: endsAt },
      OR: [{ endsAt: null }, { endsAt: { gt: startsAt } }],
    }, select: { id: true } }),
    tx.resourceReservation.findFirst({ where: {
      OR: [{ vehicleId }, { driverId }], status: { in: ['HELD', 'ACTIVE'] },
      ...overlap, ...(excludeTripId ? { tripId: { not: excludeTripId } } : {}),
    }, select: { id: true } }),
  ]);
  const leave = driver?.employeeId && await tx.employeeLeave.findFirst({ where: {
    employeeId: driver.employeeId, approvalStatus: 'APPROVED', ...overlap,
  }, select: { id: true } });
  checkCalendar(driver, shifts, startsAt, endsAt, !!leave, !!block, !!reservation);
}

type CalendarDriver = Prisma.DriverGetPayload<{ include: { employee: true } }>;

function checkCalendar(driver: CalendarDriver | null, shifts: { startsAt: Date; endsAt: Date }[],
  startsAt: Date, endsAt: Date, leave: boolean, block: boolean, reservation: boolean) {
  const reasons: string[] = [];
  if (!driver || driver.status !== 'AVAILABLE' ||
      driver.employee?.employmentStatus !== 'ACTIVE' ||
      driver.employee.branchId !== driver.homeBranchId) reasons.push('DRIVER_PROFILE_INCOMPLETE');
  if (driver && licenseValidUntilExclusive(driver.licenseExpiry) < endsAt) reasons.push('LICENSE_EXPIRES_BEFORE_WORK_END');
  if (!coversInterval(shifts, startsAt, endsAt)) reasons.push('SHIFT_NOT_COVERING_INTERVAL');
  if (leave) reasons.push('EMPLOYEE_LEAVE');
  if (block) reasons.push('VEHICLE_UNAVAILABILITY');
  if (reservation) reasons.push('RESERVED_OR_ASSIGNED');
  if (reasons.length) throw new ConflictException({
    code: 'PLANNING_CALENDAR_CONFLICT',
    message: 'Lịch hoặc hồ sơ tài nguyên không đáp ứng khoảng thời gian chuyến; tải lại để lập phương án.',
    reasons,
  });
}

/** Check the exact interval of each new trip, excluding only its own reservations. */
export async function checkPublishedCalendars(tx: Prisma.TransactionClient, trips: {
  id: string; vehicleId: string; driverId: string; plannedStartTime: Date; plannedEndTime: Date;
}[]) {
  const driverIds = trips.map(t => t.driverId);
  const vehicleIds = trips.map(t => t.vehicleId);
  const startsAt = { lt: new Date(Math.max(...trips.map(t => t.plannedEndTime.getTime()))) };
  const endsAt = { gt: new Date(Math.min(...trips.map(t => t.plannedStartTime.getTime()))) };
  const drivers = await tx.driver.findMany({ where: { id: { in: driverIds } }, include: { employee: true } });
  const shifts = await tx.driverShift.findMany({ where: { driverId: { in: driverIds }, status: 'ACTIVE', startsAt, endsAt } });
  const blocks = await tx.vehicleUnavailability.findMany({ where: {
    vehicleId: { in: vehicleIds }, status: 'ACTIVE', startsAt, OR: [{ endsAt: null }, { endsAt }],
  }, select: { vehicleId: true, startsAt: true, endsAt: true } });
  const leave = await tx.employeeLeave.findMany({ where: {
    employeeId: { in: drivers.flatMap(d => d.employeeId ? [d.employeeId] : []) },
    approvalStatus: 'APPROVED', startsAt, endsAt,
  }, select: { employeeId: true, startsAt: true, endsAt: true } });
  const reservations = await tx.resourceReservation.findMany({ where: {
    OR: [{ driverId: { in: driverIds } }, { vehicleId: { in: vehicleIds } }],
    status: { in: ['HELD', 'ACTIVE'] }, startsAt, endsAt,
  }, select: { tripId: true, driverId: true, vehicleId: true, startsAt: true, endsAt: true } });
  for (const trip of trips) {
    const { id, vehicleId, driverId, plannedStartTime: start, plannedEndTime: end } = trip;
    const driver = drivers.find(row => row.id === driverId) ?? null;
    const overlaps = (row: { startsAt: Date; endsAt: Date | null }) =>
      row.startsAt < end && (row.endsAt === null || row.endsAt > start);
    const own = reservations.filter(r => r.tripId === id && +r.startsAt === +start && +r.endsAt === +end);
    if (!own.some(r => r.vehicleId === vehicleId) || !own.some(r => r.driverId === driverId)) {
      throw new ConflictException('Chuyến đi thiếu reservation hợp lệ cho xe hoặc tài xế');
    }
    checkCalendar(driver, shifts.filter(row => row.driverId === driverId && overlaps(row)), start, end,
      leave.some(row => row.employeeId === driver?.employeeId && overlaps(row)),
      blocks.some(row => row.vehicleId === vehicleId && overlaps(row)),
      reservations.some(r => r.tripId !== id && (r.driverId === driverId || r.vehicleId === vehicleId) && overlaps(r)));
  }
  return shifts;
}
