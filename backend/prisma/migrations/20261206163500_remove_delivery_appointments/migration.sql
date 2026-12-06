-- Retire any undelivered delivery-appointment outbox events while preserving audit records
UPDATE "outbox_events"
SET "deadLetteredAt" = CURRENT_TIMESTAMP,
    "lastError" = 'Delivery appointments module retired',
    "lockedAt" = NULL,
    "lockedBy" = NULL,
    "nextAttemptAt" = NULL
WHERE "publishedAt" IS NULL
  AND "deadLetteredAt" IS NULL
  AND (
    "aggregateType" = 'DeliveryAppointment'
    OR starts_with("eventType", 'DELIVERY_APPOINTMENT_')
    OR starts_with("eventType", 'delivery.appointment.')
  );

-- Detach cross-table trigger on resource_reservations before dropping capacity-hold function and tables
DROP TRIGGER IF EXISTS "resource_delivery_capacity_guard" ON "resource_reservations";
DROP TRIGGER IF EXISTS "delivery_capacity_guard" ON "delivery_capacity_holds";
DROP FUNCTION IF EXISTS "public"."guard_delivery_capacity"();

-- Drop delivery appointment tables (internal FKs only; shared tables remain intact)
DROP TABLE IF EXISTS
  "delivery_appointments",
  "delivery_capacity_holds",
  "delivery_planning_batches";
