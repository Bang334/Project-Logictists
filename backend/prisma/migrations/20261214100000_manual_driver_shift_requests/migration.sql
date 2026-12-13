CREATE TABLE public.manual_driver_shift_requests (
  id text PRIMARY KEY,
  "branchId" text NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "warehouseId" text NOT NULL REFERENCES public.locations(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "driverId" text NOT NULL REFERENCES public.drivers(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "startsAt" timestamptz(3) NOT NULL,
  "endsAt" timestamptz(3) NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING',
  "requestedById" text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "decidedById" text REFERENCES public.users(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "decidedAt" timestamptz(3),
  "shiftId" text REFERENCES public.driver_shifts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "manual_driver_shift_requests_shiftId_key" UNIQUE ("shiftId"),
  CONSTRAINT manual_driver_shift_window CHECK ("startsAt" < "endsAt"),
  CONSTRAINT manual_driver_shift_decision CHECK (
    (status = 'PENDING' AND "decidedById" IS NULL AND "decidedAt" IS NULL AND "shiftId" IS NULL)
    OR (status = 'APPROVED' AND "decidedById" IS NOT NULL AND "decidedAt" IS NOT NULL AND "shiftId" IS NOT NULL)
    OR (status = 'REJECTED' AND "decidedById" IS NOT NULL AND "decidedAt" IS NOT NULL AND "shiftId" IS NULL)
  )
);
CREATE INDEX manual_driver_shift_requests_branchId_status_createdAt_idx
  ON public.manual_driver_shift_requests ("branchId", status, "createdAt");
CREATE UNIQUE INDEX manual_driver_shift_request_pending_key
  ON public.manual_driver_shift_requests ("driverId", "warehouseId", "startsAt", "endsAt") WHERE status = 'PENDING';
ALTER TABLE public.manual_driver_shift_requests ENABLE ROW LEVEL SECURITY;
