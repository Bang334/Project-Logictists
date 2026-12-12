CREATE OR REPLACE FUNCTION public.hub_order_endpoints_guard()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  order_id text;
  request public.orders%ROWTYPE;
  source_id text;
  destination_id text;
BEGIN
  IF TG_TABLE_NAME = 'orders' THEN
    order_id := COALESCE(NEW.id, OLD.id);
  ELSE
    order_id := COALESCE(NEW."orderId", OLD."orderId");
  END IF;

  SELECT * INTO request FROM public.orders WHERE id = order_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  -- Match hubOrderWhere after the transportMode column was removed.
  IF request."reviewStatus" IS NULL AND request."orderNumber" NOT LIKE 'HUB-%' THEN
    RETURN NULL;
  END IF;
  IF request.status = 'DRAFT' AND request."reviewStatus" IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT "locationId" INTO source_id
  FROM public.order_stops WHERE "orderId" = order_id AND type = 'PICKUP';
  SELECT "locationId" INTO destination_id
  FROM public.order_stops WHERE "orderId" = order_id AND type = 'DELIVERY';

  IF (SELECT count(*) FROM public.order_stops WHERE "orderId" = order_id) <> 2
    OR source_id IS NULL OR destination_id IS NULL OR source_id = destination_id THEN
    RAISE EXCEPTION 'HUB_ORDER_TWO_DISTINCT_WAREHOUSES_REQUIRED' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END $$;
