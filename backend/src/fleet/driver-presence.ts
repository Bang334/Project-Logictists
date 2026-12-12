import { Prisma } from '@prisma/client';

export const presenceWarehouse = { id: true, code: true, name: true } satisfies Prisma.LocationSelect;
export const presenceConfirmation = {
  id: true, confirmedAt: true, warehouse: { select: presenceWarehouse },
} satisfies Prisma.DriverPresenceConfirmationSelect;

export function driverPresenceWarehouseScope(branchId: string): Prisma.LocationWhereInput {
  return { active: true, type: 'CENTRAL_WAREHOUSE', managingBranchId: branchId, managingBranch: { active: true } };
}

export async function readDriverPresence(db: Prisma.TransactionClient, driverId: string, now = new Date()) {
  const driver = await db.driver.findUniqueOrThrow({ where: { id: driverId }, select: {
    status: true, employee: { select: { leaveRecords: {
      where: { approvalStatus: 'APPROVED', startsAt: { lte: now }, endsAt: { gt: now } }, take: 1, select: { id: true },
    } } },
    shifts: {
      where: { status: 'ACTIVE', startsAt: { lte: now }, endsAt: { gt: now } }, take: 2,
      select: { id: true, startsAt: true, endsAt: true },
    },
    assignments: { where: { status: { not: 'REJECTED' }, actualEndTime: null, trip: { status: 'IN_PROGRESS' } }, take: 1, select: { id: true } },
  } });
  const shift = driver.shifts.length === 1 ? driver.shifts[0] : null;
  const status = driver.assignments.length ? 'ON_TRIP' as const
    : !shift ? 'OUT_OF_SHIFT' as const
      : driver.employee?.leaveRecords.length || driver.status !== 'AVAILABLE' ? 'UNAVAILABLE' as const : 'AVAILABLE' as const;
  const confirmation = shift ? await db.driverPresenceConfirmation.findFirst({
    where: { shiftId: shift.id, confirmedAt: { gte: shift.startsAt, lt: shift.endsAt } },
    orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }], select: presenceConfirmation,
  }) : null;
  const finishedSinceConfirmation = confirmation && await db.driverAssignment.findFirst({
    where: { driverId, actualEndTime: { gt: confirmation.confirmedAt, lte: now } },
    select: { id: true },
  });
  return { status, shift, confirmation: finishedSinceConfirmation ? null : confirmation };
}
