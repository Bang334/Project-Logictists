BEGIN;

CREATE TABLE hub_incidents (
  id text PRIMARY KEY,
  "stopId" text NOT NULL REFERENCES trip_stops(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "packageId" text NOT NULL REFERENCES packages(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  kind text NOT NULL CHECK (kind IN ('MISSING','DAMAGED','REJECTED')),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','IN_PROGRESS','PENDING_REVIEW','RESOLVED')),
  "assigneeId" text REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "dueAt" timestamptz(3),
  "proposalTripVersion" integer,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" timestamptz(3) NOT NULL,
  UNIQUE ("stopId", "packageId"),
  CHECK ((status = 'PENDING_REVIEW') = ("proposalTripVersion" IS NOT NULL))
);
CREATE INDEX hub_incidents_stop_status_idx ON hub_incidents ("stopId", status);

CREATE TABLE hub_incident_events (
  id text PRIMARY KEY,
  "incidentId" text NOT NULL REFERENCES hub_incidents(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "receiptItemId" text UNIQUE REFERENCES warehouse_receipt_items(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "actorId" text REFERENCES users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  action text NOT NULL,
  note text,
  "evidenceRef" text,
  "tripVersion" integer,
  "incidentVersion" integer,
  "occurredAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX hub_incident_events_incident_time_idx ON hub_incident_events ("incidentId", "occurredAt", id);

-- Historical discrepancies are imported for review, including later receipt evidence.
WITH discrepancies AS (
  SELECT r."tripStopId" AS stop_id, i."packageId" AS package_id, i.id,
    COALESCE(r."receivedAt", r."updatedAt") AS at,
    CASE WHEN i.result::text IN ('MISSING','REJECTED') THEN i.result::text ELSE 'DAMAGED' END AS kind
  FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId"
  WHERE r.status = 'CONFIRMED' AND r."receiptType" = 'FROM_TRIP' AND r."tripStopId" IS NOT NULL
    AND (i.result::text IN ('MISSING','REJECTED') OR (i.result = 'RECEIVED' AND i.condition = 'DAMAGED'))
), most_recent AS (
  SELECT DISTINCT ON (stop_id, package_id) stop_id, package_id, kind,
    min(at) OVER (PARTITION BY stop_id, package_id) AS first_at, at
  FROM discrepancies ORDER BY stop_id, package_id, at DESC, id DESC
)
INSERT INTO hub_incidents (id, "stopId", "packageId", kind, "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, stop_id, package_id, kind, first_at, at FROM most_recent;

INSERT INTO hub_incident_events (id, "incidentId", "receiptItemId", "actorId", action, note, "occurredAt")
SELECT gen_random_uuid()::text, h.id, i.id, r."receivedByUserId", 'RECEIPT', i."discrepancyReason", COALESCE(r."receivedAt", r."updatedAt")
FROM hub_incidents h JOIN warehouse_receipts r ON r."tripStopId" = h."stopId"
JOIN warehouse_receipt_items i ON i."receiptId" = r.id AND i."packageId" = h."packageId"
WHERE r.status = 'CONFIRMED' AND r."receiptType" = 'FROM_TRIP'
  AND COALESCE(r."receivedAt", r."updatedAt") >= h."createdAt";

COMMIT;
