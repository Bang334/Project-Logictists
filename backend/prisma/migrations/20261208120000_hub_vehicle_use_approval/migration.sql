BEGIN;

CREATE TABLE "hub_vehicle_use_approvals" (
    "id" TEXT PRIMARY KEY,
    "vehicleId" TEXT NOT NULL REFERENCES "vehicles"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "ownerBranchId" TEXT NOT NULL REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "recipientBranchId" TEXT NOT NULL REFERENCES "branches"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "locationId" TEXT NOT NULL REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "warehousePresentSince" TIMESTAMPTZ(3) NOT NULL,
    "approvedById" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "approvedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "tripId" TEXT REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "hub_vehicle_use_distinct_branches_check" CHECK ("ownerBranchId" <> "recipientBranchId")
);

CREATE UNIQUE INDEX "hub_vehicle_use_approvals_tripId_key" ON "hub_vehicle_use_approvals"("tripId");
CREATE INDEX "hub_vehicle_use_vehicle_location_since_idx"
    ON "hub_vehicle_use_approvals"("vehicleId", "locationId", "warehousePresentSince");
CREATE UNIQUE INDEX "hub_vehicle_use_one_available_per_presence"
    ON "hub_vehicle_use_approvals"("vehicleId", "locationId", "warehousePresentSince") WHERE "tripId" IS NULL;

-- Older snapshots restrict assignment status and response fields separately.
-- Cancellation keeps the driver's existing response and releases the schedule.
DO $driver_cancellation$
DECLARE
    guard record;
BEGIN
    FOR guard IN
        SELECT conname, pg_get_expr(conbin, conrelid) AS predicate, convalidated
        FROM pg_constraint
        WHERE conrelid = 'driver_assignments'::regclass AND contype = 'c'
          AND conname IN ('driver_assignment_status', 'driver_assignment_response')
        ORDER BY conname
    LOOP
        EXECUTE format('ALTER TABLE driver_assignments DROP CONSTRAINT %I', guard.conname);
        EXECUTE format('ALTER TABLE driver_assignments ADD CONSTRAINT %I CHECK ((%s) OR (status = %L AND rejection_reason IS NULL))%s',
            guard.conname, guard.predicate, 'CANCELLED', CASE WHEN guard.convalidated THEN '' ELSE ' NOT VALID' END);
    END LOOP;
END;
$driver_cancellation$;

COMMIT;
