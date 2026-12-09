BEGIN;

-- Preserve the original command ID on each order affected by the same trip operation.
CREATE UNIQUE INDEX "order_status_events_commandId_orderId_key"
    ON "order_status_events" ("commandId", "orderId");
ALTER TABLE "order_status_events"
    DROP CONSTRAINT IF EXISTS "order_status_events_commandId_key";
DROP INDEX IF EXISTS "order_status_events_commandId_key";

COMMIT;
