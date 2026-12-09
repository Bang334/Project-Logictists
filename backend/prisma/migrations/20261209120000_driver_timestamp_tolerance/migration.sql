CREATE OR REPLACE FUNCTION validate_driver_gps_sample() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."executionSessionId" IS NULL THEN RETURN NEW; END IF;
 -- Share the trip lock with Complete and lock the lease against revocation.
 PERFORM 1 FROM trips WHERE id = NEW."tripId" FOR SHARE;
 IF NOT EXISTS (
  SELECT 1 FROM driver_execution_sessions e
  JOIN driver_assignments a ON a.id = e."assignmentId"
  JOIN auth_sessions s ON s.id = e."authSessionId"
  JOIN users u ON u.id = s."userId" AND u.active
  JOIN trips t ON t.id = e."tripId"
  WHERE e.id = NEW."executionSessionId" AND e."tripId" = NEW."tripId"
   AND a.role = 'PRIMARY' AND a.status = 'ACCEPTED' AND a."actualEndTime" IS NULL
   AND a."driverId" = NEW."driverId" AND t."vehicleId" = NEW."vehicleId"
   AND t.status::text IN ('DISPATCHED', 'IN_PROGRESS')
   AND e."revokedAt" IS NULL AND e."expiresAt" > clock_timestamp()
   AND s."revokedAt" IS NULL AND s."expiresAt" > clock_timestamp()
   AND NEW.sequence >= 0 AND NEW."measuredAt" >= e."startedAt"
   AND NEW."measuredAt" <= NEW."receivedAt" + interval '5 seconds'
   AND NEW."measuredAt" >= NEW."receivedAt" - interval '24 hours'
  FOR SHARE OF e, s
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_GPS_SCOPE_OR_TIME' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
