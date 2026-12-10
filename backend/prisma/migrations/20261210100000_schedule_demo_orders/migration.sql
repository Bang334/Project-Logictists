CREATE TABLE "schedule_demo_orders" (
    "orderId" TEXT PRIMARY KEY REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "position" INTEGER NOT NULL UNIQUE CHECK ("position" BETWEEN 1 AND 500),
    "payload" JSONB NOT NULL CHECK (jsonb_typeof("payload") = 'object' AND ("payload"->>'id') IS NOT DISTINCT FROM "orderId")
);

ALTER TABLE "schedule_demo_orders" ENABLE ROW LEVEL SECURITY;
