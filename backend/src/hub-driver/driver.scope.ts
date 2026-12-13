import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { assertPermission, PermissionCode, Principal } from '../auth/access';
import { hubExecutionTripFilter } from '../hub/hub-access';

export const primary = { role: 'PRIMARY' } as const;

export async function driverIdentity(db: Prisma.TransactionClient, actor: Principal, permission: PermissionCode = 'driver.assignments.read') {
  if (actor.role !== 'DRIVER' || !actor.sessionId) throw new ForbiddenException();
  assertPermission(actor, permission);
  const driver = await db.driver.findUnique({
    where: { userId: actor.id, user: { active: true, role: 'DRIVER' } },
    select: { id: true, fullName: true, homeBranch: { select: { id: true, code: true, name: true } } },
  });
  if (!driver) throw new ForbiddenException();
  return driver;
}

export function singleOwner<T extends { driverId: string; status?: string }>(assignments: T[], driverId: string): T {
  const active = assignments.filter(row => row.status !== 'REJECTED');
  const candidates = active.length ? active : assignments;
  if (candidates.length !== 1 || candidates[0].driverId !== driverId) {
    throw new NotFoundException({ code: 'ASSIGNMENT_NOT_FOUND' });
  }
  return candidates[0];
}

export function hubTripWhere(actor: Principal, tripId?: string): Prisma.TripWhereInput {
  return { AND: [hubExecutionTripFilter, { id: tripId, managingBranchId: actor.selectedBranchId,
    status: { in: ['DISPATCHED', 'IN_PROGRESS', 'COMPLETED'] } }] };
}
