-- Focused pre-migration fixture, not a replacement for production schema/history.
-- Only legacy columns read or altered by the new migration are included.
CREATE TYPE "PackageEventType" AS ENUM ('PACKED', 'HANDED_OVER', 'DEPARTED', 'ARRIVED_PICKUP_POINT', 'COLLECTED', 'DELIVERY_ATTEMPTED', 'RETURNED', 'CANCELLED');
CREATE TABLE users (id text PRIMARY KEY);
CREATE TABLE branches (id text PRIMARY KEY);
CREATE TABLE locations (id text PRIMARY KEY, type text NOT NULL, active boolean NOT NULL DEFAULT true, "managingBranchId" text);
CREATE TABLE orders (id text PRIMARY KEY, status text NOT NULL DEFAULT 'DRAFT', "branchId" text);
CREATE TABLE order_items (id text PRIMARY KEY, "orderId" text NOT NULL REFERENCES orders(id));
CREATE TABLE order_stops (id text PRIMARY KEY, "orderId" text NOT NULL REFERENCES orders(id), type text NOT NULL);
CREATE TABLE trips (id text PRIMARY KEY);
CREATE TABLE trip_stops (id text PRIMARY KEY, "tripId" text REFERENCES trips(id), "plannedArrivalTime" timestamptz);
CREATE TABLE packages (
  id text PRIMARY KEY, "orderItemId" text REFERENCES order_items(id), "orderId" text REFERENCES orders(id), status text NOT NULL DEFAULT 'DRAFT', version integer NOT NULL DEFAULT 1
);
CREATE TABLE allocations (
  id text PRIMARY KEY, "packageId" text REFERENCES packages(id), "orderItemId" text REFERENCES order_items(id),
  "tripId" text REFERENCES trips(id), "allocatedQuantity" integer NOT NULL DEFAULT 1, status text NOT NULL DEFAULT 'ACTIVE', "releasedAt" timestamptz
);
CREATE TABLE stop_tasks (
  id text PRIMARY KEY, "tripStopId" text REFERENCES trip_stops(id), "allocationId" text REFERENCES allocations(id),
  "packageId" text REFERENCES packages(id), "orderId" text REFERENCES orders(id), action text, "plannedQuantity" integer NOT NULL DEFAULT 1
);
CREATE TABLE vehicle_types (id text PRIMARY KEY);
CREATE TABLE load_plans (id text PRIMARY KEY);
CREATE TABLE load_placements (
  id text PRIMARY KEY, "loadPlanStepId" text NOT NULL, "packageId" text NOT NULL REFERENCES packages(id), "zMm" integer NOT NULL DEFAULT 0,
  UNIQUE ("loadPlanStepId", "packageId")
);
CREATE TABLE package_events (
  id text PRIMARY KEY, "packageId" text REFERENCES packages(id), "locationId" text, "occurredAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE pod_files (id text PRIMARY KEY, "uploadStatus" text);
CREATE TABLE roles (id text PRIMARY KEY, code text UNIQUE, name text, "updatedAt" timestamptz);
CREATE TABLE permissions (id text PRIMARY KEY, code text UNIQUE, description text);
CREATE TABLE role_permissions ("roleId" text REFERENCES roles(id), "permissionId" text REFERENCES permissions(id), PRIMARY KEY ("roleId", "permissionId"));
CREATE TABLE user_role_scopes (id text PRIMARY KEY, "scopeType" text, "locationId" text, "branchId" text, active boolean NOT NULL DEFAULT true);
-- Tables explicitly retained even though they are candidates for a later retirement.
CREATE TABLE delivery_appointments (id text PRIMARY KEY);
CREATE TABLE delivery_planning_batches (id text PRIMARY KEY);
CREATE TABLE delivery_capacity_holds (id text PRIMARY KEY);
CREATE TABLE user_location_scopes (id text PRIMARY KEY);
CREATE TABLE transfer_shipments (id text PRIMARY KEY);
CREATE TABLE trip_transfer_shipments (id text PRIMARY KEY);

INSERT INTO users VALUES ('receiver');
INSERT INTO branches VALUES ('legacy-branch');
INSERT INTO locations VALUES ('source', 'CENTRAL_WAREHOUSE', true, 'legacy-branch'), ('destination', 'CENTRAL_WAREHOUSE', true, 'legacy-branch'), ('store', 'STORE', true, 'legacy-branch');
INSERT INTO orders VALUES ('legacy-order', 'CONFIRMED', 'legacy-branch');
INSERT INTO order_items VALUES ('legacy-item', 'legacy-order');
INSERT INTO packages (id, "orderItemId") VALUES ('legacy-package', 'legacy-item');
INSERT INTO package_events (id, "packageId", "locationId") VALUES ('legacy-event', 'legacy-package', 'unresolved-legacy-location');
INSERT INTO delivery_appointments VALUES ('retained-history');
