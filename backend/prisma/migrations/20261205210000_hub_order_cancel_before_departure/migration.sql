BEGIN;
ALTER TABLE orders ADD COLUMN "hubCancelReason" text, ADD COLUMN "hubCancelUnload" jsonb;
ALTER TABLE orders ADD CONSTRAINT orders_hub_cancel_pending_pair
  CHECK (("hubCancelReason" IS NULL) = ("hubCancelUnload" IS NULL));
ALTER TABLE stop_tasks ADD COLUMN "cancelledAt" timestamptz(3);
COMMIT;
