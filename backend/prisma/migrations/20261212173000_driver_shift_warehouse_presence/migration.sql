CREATE TABLE public.driver_presence_confirmations (
  id text PRIMARY KEY,
  "shiftId" text NOT NULL REFERENCES public.driver_shifts(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "warehouseId" text NOT NULL REFERENCES public.locations(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  "confirmedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX "driver_presence_confirmations_shiftId_confirmedAt_id_idx"
  ON public.driver_presence_confirmations ("shiftId", "confirmedAt" DESC, id);
CREATE INDEX "driver_presence_confirmations_warehouseId_idx"
  ON public.driver_presence_confirmations ("warehouseId");
