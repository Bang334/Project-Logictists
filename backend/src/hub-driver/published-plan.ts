import { createHash } from 'node:crypto';
import { Prisma, TripStatus } from '@prisma/client';

export function approvedDriverRevision(trip: { status: TripStatus; approvedPlanVersion: number | null },
  plan: { id: string; sourceTripVersion: number | null; validationStatus: string } | null, publishedPlanId: string | null) {
  return Boolean(publishedPlanId && trip.approvedPlanVersion !== null &&
    (trip.status === 'DISPATCHED' || trip.status === 'IN_PROGRESS' || trip.status === 'COMPLETED') &&
    plan?.id === publishedPlanId && plan.validationStatus === 'VALID' && plan.sourceTripVersion === trip.approvedPlanVersion);
}

export function publishedRoute(value: string | null, digest: Prisma.JsonValue | undefined) {
  if (!value || typeof digest !== 'string' || createHash('sha256').update(value).digest('hex') !== digest) return null;
  try {
    const geometry: unknown = JSON.parse(value);
    if (!geometry || typeof geometry !== 'object' || !('type' in geometry) || geometry.type !== 'LineString' ||
        !('coordinates' in geometry) || !Array.isArray(geometry.coordinates) || geometry.coordinates.length < 2 ||
        !geometry.coordinates.every(point => Array.isArray(point) && point.length === 2 &&
          typeof point[0] === 'number' && Number.isFinite(point[0]) && Math.abs(point[0]) <= 180 &&
          typeof point[1] === 'number' && Number.isFinite(point[1]) && Math.abs(point[1]) <= 90)) return null;
    return { type: 'LineString' as const, coordinates: geometry.coordinates as [number, number][] };
  } catch { return null; }
}

export async function readDriverPublishedPlan(tx: Prisma.TransactionClient, tripId: string) {
  const trip = await tx.trip.findUniqueOrThrow({ where: { id: tripId }, select: {
    status: true, approvedPlanVersion: true, routeGeometry: true,
  } });
  if (trip.approvedPlanVersion === null) return null;
  const publication = await tx.outboxEvent.findFirst({ where: { aggregateType: 'Trip', aggregateId: tripId,
    aggregateVersion: trip.approvedPlanVersion + 1, eventType: 'TRIP_PUBLISHED' }, select: { payload: true, createdAt: true } });
  const evidence = publication?.payload;
  const publishedId = evidence && typeof evidence === 'object' && !Array.isArray(evidence) && evidence.tripId === tripId &&
    typeof evidence.loadPlanId === 'string' ? evidence.loadPlanId : null;
  if (!publishedId) return null;
  // Warehouse execution validates the most recent revision against the approved
  // trip version. Withhold unapproved revisions rather than show a conflicting plan.
  const plan = await tx.loadPlan.findFirst({ where: { tripId }, orderBy: { revision: 'desc' }, select: {
    id: true, revision: true, sourceTripVersion: true, validationStatus: true, validatorVersion: true, geometrySnapshot: true,
    steps: { orderBy: { stepNumber: 'asc' }, select: { stepNumber: true, operationType: true, stopTaskId: true,
      tasks: { where: { cancelledAt: null, tripStop: { tripId } }, orderBy: [{ operationSequence: 'asc' }, { id: 'asc' }], select: { id: true } },
      placements: { orderBy: { packageId: 'asc' }, select: { packageId: true, xMm: true, yMm: true, zMm: true,
        effectiveLengthMm: true, effectiveWidthMm: true, effectiveHeightMm: true, orientation: true, supportPackageId: true } },
    } },
  } });
  if (!plan || !approvedDriverRevision(trip, plan, publishedId)) return null;
  const geometry = plan.geometrySnapshot;
  if (!geometry || typeof geometry !== 'object' || Array.isArray(geometry)) return null;
  const { lengthMm, widthMm, heightMm, doorPosition } = geometry;
  if (typeof lengthMm !== 'number' || !Number.isFinite(lengthMm) || lengthMm <= 0 ||
      typeof widthMm !== 'number' || !Number.isFinite(widthMm) || widthMm <= 0 ||
      typeof heightMm !== 'number' || !Number.isFinite(heightMm) || heightMm <= 0 || !plan.steps.length) return null;
  if (plan.steps.some(step => step.stopTaskId && !step.tasks.some(task => task.id === step.stopTaskId))) return null;
  return { id: plan.id, revision: plan.revision, sourceTripVersion: plan.sourceTripVersion, validatorVersion: plan.validatorVersion,
    route: evidence && typeof evidence === 'object' && !Array.isArray(evidence)
      ? publishedRoute(trip.routeGeometry, evidence.routeGeometrySha256) : null,
    publishedAt: publication?.createdAt,
    cargoBay: { lengthMm, widthMm, heightMm, doorPosition: typeof doorPosition === 'string' ? doorPosition : null },
    steps: plan.steps.map(step => ({ stepNumber: step.stepNumber, operationType: step.operationType,
      taskIds: step.tasks.map(task => task.id), placements: step.placements })),
  };
}
