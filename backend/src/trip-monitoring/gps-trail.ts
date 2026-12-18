import { Prisma } from '@prisma/client';
import { driverGpsFreshnessMs } from '../hub-driver/gps.boundary';

type Scope = { tripId: string; vehicleId: string; driverId: string; assignmentId: string };
type Vertex = { longitude: number; latitude: number; section: number };

// Split before sampling so a missing interval never becomes a straight line.
// Preserve both ends of a continuous track, with at most 1501 vertices per response.
export async function gpsTrail(db: Prisma.TransactionClient, scope: Scope, start: Date, end: Date) {
  const vertices = await db.$queryRaw<Vertex[]>`
    WITH fixes AS (
      SELECT DISTINCT ON (g."measuredAt") g."measuredAt" AS stamp, g.longitude, g.latitude,
        g."accuracyM" AS accuracy
      FROM gps_events g JOIN driver_execution_sessions s ON s.id=g."executionSessionId"
      WHERE g."tripId"=${scope.tripId} AND s."tripId"=${scope.tripId}
        AND g."driverId"=${scope.driverId} AND g."vehicleId"=${scope.vehicleId}
        AND s."assignmentId"=${scope.assignmentId} AND g."measuredAt" BETWEEN ${start} AND ${end}
      ORDER BY g."measuredAt" DESC, g."receivedAt" DESC, g.id DESC
    ), gaps AS (
      SELECT *, CASE WHEN accuracy > 35 OR stamp - lag(stamp) OVER (ORDER BY stamp)
        > ${driverGpsFreshnessMs} * interval '1 millisecond' THEN 1 ELSE 0 END AS split
      FROM fixes
    ), ranked AS (
      SELECT *, sum(split) OVER (ORDER BY stamp)::int AS section,
        row_number() OVER (ORDER BY stamp) AS rn, count(*) OVER () AS n FROM gaps
    )
    SELECT longitude::float8, latitude::float8, section FROM ranked
    WHERE (accuracy IS NULL OR accuracy <= 35) AND
      (rn = n OR (rn - 1) % ceil(n / 1500.0)::bigint = 0)
    ORDER BY stamp`;
  const lines: [number, number][][] = [];
  let last = -1;
  for (const point of vertices) {
    if (last !== point.section) lines.push([]);
    lines[lines.length - 1].push([point.longitude, point.latitude]);
    last = point.section;
  }
  return lines.filter(line => line.length >= 2);
}
