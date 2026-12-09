ALTER TABLE "cost_entries" ADD COLUMN "reviewReason" TEXT;

CREATE TABLE "trip_cost_estimates" (
    "tripId" TEXT NOT NULL REFERENCES "trips"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "planVersion" INTEGER NOT NULL CHECK ("planVersion" > 0),
    "revision" TEXT NOT NULL,
    "amountVnd" DECIMAL(20,4) NOT NULL CHECK ("amountVnd" >= 0),
    "source" TEXT NOT NULL CHECK ("source" IN ('OPTIMIZER', 'MANUAL')),
    "sourceReference" TEXT,
    "breakdown" JSONB,
    "approvedAt" TIMESTAMPTZ(3),
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "trip_cost_estimates_pkey" PRIMARY KEY ("tripId", "planVersion")
);
