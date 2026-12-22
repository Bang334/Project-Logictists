import { Body, Controller, Header, HttpCode, HttpException, Injectable, Ip, NotFoundException, Post } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { Transform } from 'class-transformer';
import { IsString, Matches, MaxLength } from 'class-validator';
import { createHmac } from 'node:crypto';
import { Public } from '../auth/access';
import { authConfig } from '../auth/auth.config';
import { hubOrderWhere } from '../orders/hub-order-mode';
import { PrismaService } from '../prisma/prisma.service';
import { activeDestinationPackage, collectableDestinationPackages, destinationCollectionEvent, destinationCollectionRules,
  finalDeliveryStop, isDestinationCollectionOrder } from './destination-collection';
import { activeHubTask } from './hub-order-cancellation';

class PublicOrderTrackingDto {
  @Transform(({ value }) => typeof value === 'string' ? value.trim() : value)
  @IsString()
  @Matches(/^[^\p{Cc}]+$/u)
  @MaxLength(100)
  orderNumber!: string;
}

const generatedOrderNumber = /^HUB-[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/i;
const maxAttempts = 30;
const windowSeconds = 60;
type TrackingStatus = 'AWAITING_SOURCE' | 'AWAITING_DESTINATION' | 'READY_FOR_PICKUP' | 'COLLECTED' | 'CANCELLED' | 'ON_HOLD';

@Injectable()
export class PublicOrderTrackingService {
  private readonly limitKeySecret: string;

  constructor(private readonly prisma: PrismaService, config: ConfigService) {
    this.limitKeySecret = authConfig(config).secret;
  }

  async lookup(orderNumber: string, ip: string) {
    await this.limitLookup(ip);
    return this.prisma.$transaction(async tx => {
      const readOrder = (code: string) => tx.order.findUnique({
        where: { orderNumber: code, orderType: 'B2B_TRANSPORT', AND: [hubOrderWhere, {
          OR: [{ submittedAt: { not: null } }, { serviceConfirmedAt: { not: null } }],
        }] },
        select: {
          ...destinationCollectionRules, id: true, orderNumber: true,
          stops: { ...finalDeliveryStop, select: { id: true, locationId: true, location: { select: {
            name: true, address: true, type: true, active: true, managingBranch: { select: { active: true } },
          } } } },
          events: { where: { eventType: destinationCollectionEvent }, orderBy: { occurredAt: 'desc' }, take: 1,
            select: { occurredAt: true, payload: true } },
        },
      });
      // App-generated codes are uppercase. Try the exact spelling first for imports.
      const canonical = generatedOrderNumber.test(orderNumber) ? orderNumber.toUpperCase() : orderNumber;
      const order = await readOrder(orderNumber) ?? (canonical === orderNumber ? null : await readOrder(canonical));
      const stop = order?.stops[0];
      const warehouse = stop?.location;
      if (!order || !stop?.locationId || warehouse?.type !== 'CENTRAL_WAREHOUSE') {
        throw new NotFoundException({ code: 'PUBLIC_ORDER_NOT_FOUND', message: 'Không tìm thấy đơn theo mã đã nhập.' });
      }

      const collection = order.events[0];
      const collectedAt = collection?.occurredAt ?? null;
      const collectedIds = collection?.payload && typeof collection.payload === 'object' && !Array.isArray(collection.payload)
        ? collection.payload.packageIds : undefined;
      const expectedCount = collectedAt && Array.isArray(collectedIds) ? collectedIds.length : order._count.packages;
      const received = collectedAt ? [] : await collectableDestinationPackages(tx, stop.locationId, [order.id]);
      const receivedCount = collectedAt ? expectedCount : received.length;
      let status: TrackingStatus;
      let readyAt: Date | null = null;
      let plannedArrivalAt: Date | null = null;

      if (collectedAt) {
        status = 'COLLECTED';
      } else if (order.status === 'CANCELLED') {
        status = 'CANCELLED';
      } else if (order.hubCancelReason || !warehouse.active || !warehouse.managingBranch?.active) {
        status = 'ON_HOLD';
      } else if (!isDestinationCollectionOrder(order, stop.locationId)) {
        status = 'AWAITING_SOURCE';
      } else if (receivedCount === expectedCount) {
        status = 'READY_FOR_PICKUP';
        if (received.every(pkg => pkg.receivedAt !== null)) {
          readyAt = received.reduce<Date | null>((latest, pkg) =>
            pkg.receivedAt && (!latest || pkg.receivedAt > latest) ? pkg.receivedAt : latest, null);
        }
      } else {
        status = 'AWAITING_DESTINATION';
        plannedArrivalAt = await plannedDestinationArrival(tx, order.id, stop.id, stop.locationId, received.map(pkg => pkg.id));
      }

      const milestones = await trackingMilestones(tx, order.id, status, receivedCount, expectedCount);
      return { orderNumber: order.orderNumber, status, milestones, destination: { name: warehouse.name, address: warehouse.address },
        expectedCount, receivedCount, plannedArrivalAt, readyAt, collectedAt };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  private async limitLookup(ip: string) {
    const key = 'public-order:' + createHmac('sha256', this.limitKeySecret).update(ip).digest('hex');
    const [{ attempts }] = await this.prisma.$queryRaw<{ attempts: number }[]>`
      INSERT INTO auth_login_limits (key, attempts, "expiresAt")
      VALUES (${key}, 1, now() + ${windowSeconds} * interval '1 second')
      ON CONFLICT (key) DO UPDATE SET
        attempts = CASE WHEN auth_login_limits."expiresAt" <= now() THEN 1 ELSE LEAST(auth_login_limits.attempts + 1, ${maxAttempts + 1}) END,
        "expiresAt" = CASE WHEN auth_login_limits."expiresAt" <= now() THEN EXCLUDED."expiresAt" ELSE auth_login_limits."expiresAt" END
      RETURNING attempts`;
    if (attempts === 1) {
      await this.prisma.$executeRaw`
        WITH stale AS (
          SELECT key FROM auth_login_limits WHERE "expiresAt" < now() - interval '1 minute' AND key LIKE 'public-order:%'
          ORDER BY "expiresAt", key LIMIT 100 FOR UPDATE SKIP LOCKED
        )
        DELETE FROM auth_login_limits AS counters USING stale WHERE counters.key = stale.key`;
    }
    if (attempts > maxAttempts) {
      throw new HttpException({ code: 'PUBLIC_ORDER_RATE_LIMITED', message: 'Bạn tra cứu quá nhanh. Vui lòng thử lại sau một phút.' }, 429);
    }
  }
}

async function trackingMilestones(
  tx: Prisma.TransactionClient, orderId: string, status: TrackingStatus, receivedCount: number, expectedCount: number,
) {
  const destinationReached = status === 'COLLECTED' || (expectedCount > 0 && receivedCount === expectedCount);
  if (destinationReached) return { tripPlanned: true, transportStarted: true, destinationReached };

  const task = { ...activeHubTask, orderId, package: { ...activeDestinationPackage, orderId } } satisfies Prisma.StopTaskWhereInput;
  const transportStarted = receivedCount > 0 || !!await tx.stopTask.findFirst({ where: {
    ...task, action: 'LOAD', actualQuantity: { gt: 0 },
    tripStop: { actualDepartureTime: { not: null }, trip: { status: { in: ['IN_PROGRESS', 'COMPLETED'] } } },
  }, select: { id: true } });
  const tripPlanned = transportStarted || (status !== 'CANCELLED' && !!await tx.stopTask.findFirst({ where: {
    ...task, allocation: { releasedAt: null },
    tripStop: { status: { not: 'SKIPPED' },
      trip: { status: { in: ['DISPATCHED', 'IN_PROGRESS'] }, approvedPlanVersion: { not: null } } },
  }, select: { id: true } }));
  return { tripPlanned, transportStarted, destinationReached };
}

async function plannedDestinationArrival(
  tx: Prisma.TransactionClient, orderId: string, orderStopId: string, locationId: string, receivedIds: string[],
) {
  const asOf = new Date();
  const outstanding = await tx.package.findMany({
    where: { ...activeDestinationPackage, orderId, id: { notIn: receivedIds } },
    select: { currentTripId: true, currentLocationId: true, StopTask: {
      where: {
        ...activeHubTask, action: 'UNLOAD', orderId, orderStopId,
        allocation: { releasedAt: null },
        tripStop: { locationId, status: 'PENDING', actualArrivalTime: null, plannedArrivalTime: { gt: asOf },
          trip: { status: { in: ['DISPATCHED', 'IN_PROGRESS'] }, approvedPlanVersion: { not: null } } },
      }, select: { tripStop: { select: { tripId: true, plannedArrivalTime: true } } },
    } },
  });
  if (!outstanding.length || outstanding.some(pkg => pkg.currentLocationId === locationId)) return null;

  let latest: Date | null = null;
  for (const pkg of outstanding) {
    const candidates = pkg.StopTask.filter(task => !pkg.currentTripId || task.tripStop.tripId === pkg.currentTripId);
    const arrival = candidates[0]?.tripStop.plannedArrivalTime;
    if (candidates.length !== 1 || !arrival) return null;
    if (!latest || arrival > latest) latest = arrival;
  }
  return latest;
}

@Controller('public/orders')
export class PublicOrderTrackingController {
  constructor(private readonly tracking: PublicOrderTrackingService) {}

  @Public()
  @Post('lookup')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  lookup(@Body() body: PublicOrderTrackingDto, @Ip() ip: string) {
    return this.tracking.lookup(body.orderNumber, ip);
  }
}
