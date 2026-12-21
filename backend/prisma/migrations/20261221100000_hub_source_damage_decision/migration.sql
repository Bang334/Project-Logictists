BEGIN;

CREATE OR REPLACE FUNCTION hub_package_ownership_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW."orderId" IS DISTINCT FROM OLD."orderId" OR NEW."orderItemId" IS DISTINCT FROM OLD."orderItemId")
     AND EXISTS (SELECT 1 FROM warehouse_receipt_items WHERE "packageId" = OLD.id)
     AND NOT (
       NEW."orderId" IS NOT DISTINCT FROM OLD."orderId"
       AND OLD."orderItemId" IS NOT NULL AND NEW."orderItemId" IS NULL
       AND OLD."currentTripId" IS NULL AND NEW."currentTripId" IS NULL
       AND (
         (
           OLD.status = 'DRAFT' AND NEW.status = 'CANCELLED'
           AND OLD."currentLocationId" IS NULL AND NEW."currentLocationId" IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId"
             WHERE i."packageId" = OLD.id AND (i.result IN ('RECEIVED', 'RETURNED_TO_WAREHOUSE') OR r.status = 'DRAFT')
           )
           AND EXISTS (
             SELECT 1 FROM orders o WHERE o.id = OLD."orderId" AND o.status = 'CONFIRMED'
               AND o."packageDataStatus" = 'INTAKE_REVIEW' AND o."hubIntakeReview" ->> 'state' = 'AWAITING_CUSTOMER'
               AND (o."hubIntakeReview" -> 'missingPackageIds') ? OLD.id
           )
         )
         OR (
           OLD.status = 'DAMAGED' AND NEW.status = 'RETURN_HELD'
           AND OLD."currentLocationId" IS NOT NULL AND NEW."currentLocationId" = OLD."currentLocationId"
           AND EXISTS (
             SELECT 1 FROM orders o WHERE o.id = OLD."orderId" AND o.status = 'CONFIRMED'
               AND o."hubPaidAt" IS NULL AND o."packageDataStatus" = 'COMPLETE'
               AND o."hubIntakeReview" ->> 'state' = 'ACCEPTED'
               AND o."hubIntakeReview" #>> '{damage,locationId}' = OLD."currentLocationId"
               AND (o."hubIntakeReview" #> '{damage,packageIds}') ? OLD.id
           )
           AND EXISTS (
             SELECT 1 FROM warehouse_receipt_items i JOIN warehouse_receipts r ON r.id = i."receiptId"
             WHERE i."packageId" = OLD.id AND i.result = 'RECEIVED' AND i.condition = 'DAMAGED'
               AND r."receiptType" = 'FROM_SHIPPER' AND r.status = 'CONFIRMED' AND r."locationId" = OLD."currentLocationId"
           )
           AND NOT EXISTS (SELECT 1 FROM allocations a WHERE a."packageId" = OLD.id AND a."releasedAt" IS NULL)
         )
       )
     ) THEN
    RAISE EXCEPTION 'HUB_RECEIVED_PACKAGE_OWNERSHIP_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."orderId" IS NOT NULL AND NEW."orderItemId" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM order_items WHERE id = NEW."orderItemId" AND "orderId" = NEW."orderId"
  ) THEN
    RAISE EXCEPTION 'HUB_PACKAGE_ORDER_MISMATCH' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

COMMIT;
