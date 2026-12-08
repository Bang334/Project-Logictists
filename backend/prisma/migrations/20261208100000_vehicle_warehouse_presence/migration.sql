BEGIN;

ALTER TABLE "vehicles"
    ADD COLUMN "warehousePresenceLocationId" TEXT,
    ADD COLUMN "warehousePresentSince" TIMESTAMPTZ(3),
    ADD CONSTRAINT "vehicles_warehousePresenceLocationId_fkey"
        FOREIGN KEY ("warehousePresenceLocationId") REFERENCES "locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "vehicles_warehouse_presence_pair_check"
        CHECK (("warehousePresenceLocationId" IS NULL) = ("warehousePresentSince" IS NULL));

CREATE INDEX "vehicles_warehousePresenceLocationId_warehousePresentSince_idx"
    ON "vehicles"("warehousePresenceLocationId", "warehousePresentSince");

COMMIT;
