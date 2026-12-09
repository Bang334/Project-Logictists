import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export async function releaseRejectedDriverReservation(tx: Prisma.TransactionClient, scope: {
  tripId: string; driverId: string; startTime: Date; endTime: Date;
}) {
  const { tripId, driverId, startTime, endTime } = scope;
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM resource_reservations
    WHERE "tripId" = ${tripId} AND "driverId" = ${driverId}
      AND status IN ('HELD', 'ACTIVE', 'COMMITTED')
    ORDER BY id FOR UPDATE`;
  if (locked.length !== 1) throw new ConflictException({ code: 'DRIVER_RESERVATION_UNRESOLVED' });
  const result = await tx.resourceReservation.updateMany({
    where: {
      id: locked[0].id, tripId, driverId, vehicleId: null, startsAt: startTime, endsAt: endTime,
      status: { in: ['HELD', 'ACTIVE', 'COMMITTED'] },
    },
    data: { status: 'RELEASED' },
  });
  if (result.count !== 1) throw new ConflictException({ code: 'DRIVER_RESERVATION_UNRESOLVED' });
}
