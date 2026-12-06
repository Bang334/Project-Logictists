BEGIN;
ALTER TABLE orders ADD COLUMN "hubRelayLocationId" text;
ALTER TABLE orders ADD CONSTRAINT "orders_hubRelayLocationId_fkey" FOREIGN KEY ("hubRelayLocationId")
  REFERENCES locations(id) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "orders_hubRelayLocationId_idx" ON orders ("hubRelayLocationId");
ALTER TABLE trips ADD COLUMN "hubRelayLeg" text CHECK ("hubRelayLeg" IN ('INBOUND', 'OUTBOUND'));
COMMIT;
