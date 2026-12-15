BEGIN;
ALTER TABLE "locations" ADD COLUMN "receivingFull" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "orders" ADD COLUMN "hubRequestedAddresses" JSONB,
  ADD COLUMN "hubEstimatedAmountVnd" INTEGER CHECK ("hubEstimatedAmountVnd" >= 0),
  ADD COLUMN "hubPaidAt" TIMESTAMPTZ(3),
  ADD COLUMN "hubPaidByUserId" TEXT REFERENCES "users"(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD COLUMN "hubPaidAmountVnd" INTEGER CHECK ("hubPaidAmountVnd" >= 0),
  ADD CONSTRAINT "orders_hub_payment_consistency" CHECK (
    num_nonnulls("hubPaidAt", "hubPaidByUserId", "hubPaidAmountVnd") IN (0, 3)
  );
COMMIT;
