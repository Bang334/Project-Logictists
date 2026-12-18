BEGIN;
-- CreateTable
CREATE TABLE "gps_alerts" (
    "id" TEXT NOT NULL,
    "tripId" TEXT NOT NULL,
    "assignmentId" TEXT NOT NULL,
    "vehicleId" TEXT NOT NULL,
    "legStartedAt" TIMESTAMPTZ(3) NOT NULL,
    "openedAt" TIMESTAMPTZ(3) NOT NULL,
    "level" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "lastReminderAt" TIMESTAMPTZ(3) NOT NULL,
    "driverSeenAt" TIMESTAMPTZ(3),
    "dispatcherAckAt" TIMESTAMPTZ(3),
    "closedAt" TIMESTAMPTZ(3),
    "closeReason" TEXT,

    CONSTRAINT "gps_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gps_alert_events" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "action" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "actorId" TEXT,

    CONSTRAINT "gps_alert_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gps_alerts_tripId_openedAt_idx" ON "gps_alerts"("tripId", "openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "gps_alert_events_alertId_version_key" ON "gps_alert_events"("alertId", "version");

-- AddForeignKey
ALTER TABLE "gps_alerts" ADD CONSTRAINT "gps_alerts_tripId_fkey" FOREIGN KEY ("tripId") REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gps_alerts" ADD CONSTRAINT "gps_alerts_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "driver_assignments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gps_alerts" ADD CONSTRAINT "gps_alerts_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gps_alert_events" ADD CONSTRAINT "gps_alert_events_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "gps_alerts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gps_alert_events" ADD CONSTRAINT "gps_alert_events_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- A trip can have only one current vehicle, primary driver and active leg.
CREATE UNIQUE INDEX gps_alerts_one_open ON gps_alerts ("tripId") WHERE "closedAt" IS NULL;
ALTER TABLE gps_alerts ADD CHECK (level IN ('WARNING','HIGH') AND version > 0),
    ADD CHECK (("closedAt" IS NULL) = ("closeReason" IS NULL));
ALTER TABLE gps_alert_events ADD CHECK (action IN ('AUTO_REMIND','ESCALATE','ACK','REMIND','SEEN','CLOSE'));
ALTER TABLE gps_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE gps_alert_events ENABLE ROW LEVEL SECURITY;
COMMIT;
