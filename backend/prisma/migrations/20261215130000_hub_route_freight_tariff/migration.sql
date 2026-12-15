BEGIN;
ALTER TABLE "warehouse_service_routes" ADD COLUMN "freightTariff" JSONB;
ALTER TABLE "orders" ADD COLUMN "hubTariffSnapshot" JSONB,
  ADD COLUMN "hubFinalAmountVnd" INTEGER CHECK ("hubFinalAmountVnd" >= 0);
COMMIT;
