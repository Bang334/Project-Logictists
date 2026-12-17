-- Older installations may already lack this legacy table.
DO $drop_legacy$
BEGIN
  PERFORM set_config('lock_timeout', '3s', true);
  PERFORM set_config('row_security', 'off', true);
  IF to_regclass('public.user_location_scopes') IS NOT NULL THEN
    LOCK TABLE public.user_location_scopes IN ACCESS EXCLUSIVE MODE;
    IF EXISTS (SELECT 1 FROM public.user_location_scopes) THEN
      RAISE EXCEPTION 'Refusing to drop nonempty user_location_scopes';
    END IF;
    DROP TABLE public.user_location_scopes RESTRICT;
  END IF;
END
$drop_legacy$;
