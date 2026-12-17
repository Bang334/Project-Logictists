BEGIN;
SET LOCAL lock_timeout = '5s';
CREATE TABLE "trip_incidents" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "executionSessionId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "reporterId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "continuation" TEXT NOT NULL,
    "note" VARCHAR(2000) NOT NULL,
    "locationNote" VARCHAR(250),
    "observedAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "version" INTEGER NOT NULL DEFAULT 1,
    "acknowledgedAt" TIMESTAMPTZ(3),
    "resolvedAt" TIMESTAMPTZ(3),

    CONSTRAINT "trip_incidents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trip_incident_events" (
    "id" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "commandId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "driverMessage" VARCHAR(2000),
    "occurredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "trip_incident_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "trip_incidents_tripId_status_receivedAt_idx" ON "trip_incidents"("tripId", "status", "receivedAt");

-- CreateIndex
CREATE INDEX "trip_incidents_assignmentId_reporterId_idx" ON "trip_incidents"("assignmentId", "reporterId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_incident_events_commandId_key" ON "trip_incident_events"("commandId");

-- CreateIndex
CREATE UNIQUE INDEX "trip_incident_events_incidentId_version_key" ON "trip_incident_events"("incidentId", "version");

-- AddForeignKey
ALTER TABLE "trip_incidents" ADD CONSTRAINT "trip_incidents_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incidents" ADD CONSTRAINT "trip_incidents_executionSessionId_fkey" FOREIGN KEY ("executionSessionId") REFERENCES "driver_execution_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incidents" ADD CONSTRAINT "trip_incidents_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "driver_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incidents" ADD CONSTRAINT "trip_incidents_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incidents" ADD CONSTRAINT "trip_incidents_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incident_events" ADD CONSTRAINT "trip_incident_events_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "trip_incidents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incident_events" ADD CONSTRAINT "trip_incident_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trip_incident_events" ADD CONSTRAINT "trip_incident_events_commandId_fkey" FOREIGN KEY ("commandId") REFERENCES "processed_commands"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE trip_incidents ADD CHECK (
  kind IN ('VEHICLE_BREAKDOWN','ROAD_BLOCKED','ACCIDENT','DRIVER_ASSISTANCE','OTHER')
  AND continuation IN ('CAN_CONTINUE','STOP_REQUIRED','UNKNOWN') AND length(trim(note)) > 0
  AND ((status='OPEN' AND version=1 AND "acknowledgedAt" IS NULL AND "resolvedAt" IS NULL)
    OR (status='ACKNOWLEDGED' AND version=2 AND "acknowledgedAt" IS NOT NULL AND "resolvedAt" IS NULL)
    OR (status='RESOLVED' AND version=3 AND "acknowledgedAt" IS NOT NULL AND "resolvedAt" IS NOT NULL)));
ALTER TABLE trip_incident_events ADD CHECK (
  (action='REPORTED' AND version=1 AND "driverMessage" IS NULL)
  OR (((action='ACKNOWLEDGE' AND version=2) OR (action='RESOLVE' AND version=3))
    AND "driverMessage" IS NOT NULL AND length(trim("driverMessage")) > 0));
ALTER TABLE trip_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE trip_incident_events ENABLE ROW LEVEL SECURITY;
COMMIT;
