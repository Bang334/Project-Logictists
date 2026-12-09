BEGIN;

-- The QA snapshot already contains assignment response and completion history.
-- Fail closed on older or incompatible schemas instead of replaying historical migrations.
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'trips'::regclass
     AND tgname = 'trip_completion_evidence' AND tgdeferrable AND tginitdeferred AND tgenabled = 'O')
    OR NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'driver_assignments'::regclass
     AND tgname = 'driver_assignment_completion_guard' AND tgenabled = 'O') THEN
  RAISE EXCEPTION 'Review the QA completion baseline before applying Hub Driver execution';
 END IF;
END $$;

CREATE UNIQUE INDEX driver_assignment_one_current_primary ON driver_assignments ("tripId")
 WHERE role = 'PRIMARY' AND status IN ('ASSIGNED', 'ACCEPTED') AND "actualEndTime" IS NULL;

INSERT INTO permissions (id, code, description)
VALUES
 ('mobile-driver-profile', 'driver.profile.read', 'Read own driver profile'),
 ('mobile-driver-assignments', 'driver.assignments.read', 'Read own trip assignments'),
 ('mobile-driver-respond', 'driver.assignments.respond', 'Respond to own trip assignment'),
 ('mobile-driver-execute', 'driver.trips.execute', 'Execute own accepted assignment')
ON CONFLICT (code) DO NOTHING;

INSERT INTO roles (id, code, name, "updatedAt")
VALUES ('mobile-driver-role', 'DRIVER', 'Tài xế', now())
ON CONFLICT (code) DO NOTHING;

INSERT INTO role_permissions ("roleId", "permissionId")
SELECT r.id, p.id FROM roles r CROSS JOIN permissions p
WHERE r.code = 'DRIVER' AND p.code IN ('driver.profile.read', 'driver.assignments.read',
  'driver.assignments.respond', 'driver.trips.execute')
ON CONFLICT DO NOTHING;

CREATE TABLE driver_execution_sessions (
 id text PRIMARY KEY,
 "authSessionId" text NOT NULL REFERENCES auth_sessions(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "assignmentId" text NOT NULL REFERENCES driver_assignments(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "tripId" text NOT NULL REFERENCES trips(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "tripVersion" integer NOT NULL CHECK ("tripVersion" > 0),
 "startedAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "expiresAt" timestamptz(3) NOT NULL CHECK ("expiresAt" > "startedAt"),
 "revokedAt" timestamptz(3) CHECK ("revokedAt" >= "startedAt")
);
-- The writer closes any expired row under the trip lock before creating a new session.
CREATE UNIQUE INDEX driver_execution_one_unrevoked_trip ON driver_execution_sessions ("tripId") WHERE "revokedAt" IS NULL;
CREATE INDEX "driver_execution_sessions_authSessionId_revokedAt_idx" ON driver_execution_sessions ("authSessionId", "revokedAt");
CREATE INDEX "driver_execution_sessions_assignmentId_idx" ON driver_execution_sessions ("assignmentId");
CREATE INDEX "driver_execution_sessions_tripId_idx" ON driver_execution_sessions ("tripId");

CREATE FUNCTION validate_driver_execution_session() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'UPDATE' THEN
  IF ROW(NEW.id, NEW."authSessionId", NEW."assignmentId", NEW."tripId", NEW."tripVersion", NEW."startedAt")
     IS DISTINCT FROM ROW(OLD.id, OLD."authSessionId", OLD."assignmentId", OLD."tripId", OLD."tripVersion", OLD."startedAt")
     OR (OLD."revokedAt" IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
   RAISE EXCEPTION 'HUB_DRIVER_SESSION_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  IF NEW."revokedAt" IS NOT NULL THEN RETURN NEW; END IF;
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM driver_assignments a
  JOIN drivers d ON d.id = a."driverId"
  JOIN trips t ON t.id = a."tripId"
  JOIN auth_sessions s ON s.id = NEW."authSessionId" AND s."userId" = d."userId"
  JOIN users u ON u.id = s."userId" AND u.active
  WHERE a.id = NEW."assignmentId" AND t.id = NEW."tripId" AND a.role = 'PRIMARY'
   AND a.status = 'ACCEPTED' AND a."actualEndTime" IS NULL AND t.status::text IN ('DISPATCHED', 'IN_PROGRESS')
   AND s."revokedAt" IS NULL AND s."expiresAt" > clock_timestamp()
   AND NEW."expiresAt" <= s."expiresAt"
   AND (TG_OP = 'UPDATE' OR t.version = NEW."tripVersion")
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_SESSION_SCOPE' USING ERRCODE = '23514';
 END IF;
 IF NEW."revokedAt" IS NOT NULL OR NEW."expiresAt" <= clock_timestamp()
    OR (TG_OP = 'UPDATE' AND OLD."expiresAt" <= clock_timestamp()) THEN
  RAISE EXCEPTION 'HUB_DRIVER_SESSION_EXPIRED' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER driver_execution_session_guard BEFORE INSERT OR UPDATE ON driver_execution_sessions
 FOR EACH ROW EXECUTE FUNCTION validate_driver_execution_session();

ALTER TABLE gps_events ADD COLUMN "executionSessionId" text
 REFERENCES driver_execution_sessions(id) ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE UNIQUE INDEX "gps_events_executionSessionId_sequence_key" ON gps_events ("executionSessionId", sequence);
CREATE INDEX driver_gps_retention_idx ON gps_events ("receivedAt") WHERE "executionSessionId" IS NOT NULL;

CREATE FUNCTION validate_driver_gps_sample() RETURNS trigger LANGUAGE plpgsql AS $$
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
   AND NEW."measuredAt" <= NEW."receivedAt"
   AND NEW."measuredAt" >= NEW."receivedAt" - interval '24 hours'
  FOR SHARE OF e, s
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_GPS_SCOPE_OR_TIME' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER driver_gps_sample_guard BEFORE INSERT ON gps_events
 FOR EACH ROW EXECUTE FUNCTION validate_driver_gps_sample();

CREATE TABLE driver_package_proofs (
 id text PRIMARY KEY,
 "executionSessionId" text NOT NULL REFERENCES driver_execution_sessions(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "stopTaskId" text NOT NULL REFERENCES stop_tasks(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "packageId" text NOT NULL REFERENCES packages(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "allocationId" text NOT NULL REFERENCES allocations(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 "storageKey" text NOT NULL UNIQUE,
 sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
 "mediaType" text NOT NULL CHECK ("mediaType" LIKE 'image/%'),
 "sizeBytes" integer NOT NULL CHECK ("sizeBytes" > 0),
 "uploadStatus" "UploadStatus" NOT NULL DEFAULT 'PENDING',
 "capturedAt" timestamptz(3) NOT NULL,
 "uploadedAt" timestamptz(3),
 "createdAt" timestamptz(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "supersedesId" text UNIQUE REFERENCES driver_package_proofs(id) ON UPDATE CASCADE ON DELETE RESTRICT,
 CHECK (("uploadStatus" = 'UPLOADED') = ("uploadedAt" IS NOT NULL)),
 CHECK ("supersedesId" IS NULL OR ("supersedesId" <> id AND "uploadStatus" = 'UPLOADED'))
);
CREATE INDEX "driver_package_proofs_executionSessionId_uploadStatus_idx" ON driver_package_proofs ("executionSessionId", "uploadStatus");
CREATE INDEX "driver_package_proofs_stopTaskId_packageId_idx" ON driver_package_proofs ("stopTaskId", "packageId");
CREATE INDEX "driver_package_proofs_allocationId_idx" ON driver_package_proofs ("allocationId");

CREATE FUNCTION validate_driver_package_proof() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  IF OLD."uploadStatus" = 'UPLOADED' THEN
   RAISE EXCEPTION 'HUB_DRIVER_PROOF_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
 END IF;
 IF TG_OP = 'UPDATE' THEN
  IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
  IF OLD."uploadStatus" = 'UPLOADED' OR ROW(NEW.id, NEW."executionSessionId", NEW."stopTaskId", NEW."packageId",
    NEW."allocationId", NEW."storageKey", NEW.sha256, NEW."mediaType", NEW."sizeBytes", NEW."capturedAt", NEW."createdAt")
    IS DISTINCT FROM ROW(OLD.id, OLD."executionSessionId", OLD."stopTaskId", OLD."packageId",
    OLD."allocationId", OLD."storageKey", OLD.sha256, OLD."mediaType", OLD."sizeBytes", OLD."capturedAt", OLD."createdAt") THEN
   RAISE EXCEPTION 'HUB_DRIVER_PROOF_IMMUTABLE' USING ERRCODE = '23514';
  END IF;
 END IF;
 IF NOT EXISTS (
  SELECT 1 FROM driver_execution_sessions e
  JOIN stop_tasks task ON task.id = NEW."stopTaskId"
  JOIN trip_stops stop ON stop.id = task."tripStopId" AND stop."tripId" = e."tripId"
  JOIN allocations a ON a.id = task."allocationId" AND a."tripId" = e."tripId"
  WHERE e.id = NEW."executionSessionId" AND a.id = NEW."allocationId"
   AND a."packageId" = NEW."packageId" AND coalesce(task."packageId", a."packageId") = NEW."packageId"
   AND task."cancelledAt" IS NULL AND a."releasedAt" IS NULL
 ) OR (NEW."supersedesId" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM driver_package_proofs prior WHERE prior.id = NEW."supersedesId"
   AND prior."stopTaskId" = NEW."stopTaskId" AND prior."packageId" = NEW."packageId"
   AND prior."allocationId" = NEW."allocationId" AND prior."uploadStatus" = 'UPLOADED'
 )) THEN
  RAISE EXCEPTION 'HUB_DRIVER_PROOF_SCOPE' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER driver_package_proof_guard BEFORE INSERT OR UPDATE OR DELETE ON driver_package_proofs
 FOR EACH ROW EXECUTE FUNCTION validate_driver_package_proof();

ALTER TABLE hub_incident_events ADD COLUMN "observedAt" timestamptz(3),
 ADD COLUMN "driverProofId" text REFERENCES driver_package_proofs(id) ON UPDATE CASCADE ON DELETE RESTRICT;
CREATE INDEX "hub_incident_events_driverProofId_idx" ON hub_incident_events ("driverProofId");
CREATE FUNCTION validate_driver_incident_evidence() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."driverProofId" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM driver_package_proofs p
  JOIN driver_execution_sessions e ON e.id = p."executionSessionId"
  JOIN auth_sessions s ON s.id = e."authSessionId"
  JOIN stop_tasks task ON task.id = p."stopTaskId"
  JOIN hub_incidents i ON i.id = NEW."incidentId"
  WHERE p.id = NEW."driverProofId" AND p."uploadStatus" = 'UPLOADED'
   AND task."tripStopId" = i."stopId" AND p."packageId" = i."packageId"
   AND s."userId" = NEW."actorId" AND NEW."observedAt" IS NOT NULL
 ) THEN
  RAISE EXCEPTION 'HUB_DRIVER_INCIDENT_EVIDENCE_SCOPE' USING ERRCODE = '23514';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER driver_incident_evidence_guard BEFORE INSERT OR UPDATE ON hub_incident_events
 FOR EACH ROW EXECUTE FUNCTION validate_driver_incident_evidence();

CREATE OR REPLACE FUNCTION validate_assignment_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP = 'DELETE' THEN
  IF OLD."completionEventId" IS NOT NULL THEN RAISE EXCEPTION 'Completed assignment history cannot be deleted'; END IF;
  RETURN OLD;
 END IF;
 IF TG_OP = 'UPDATE' AND OLD."completionEventId" IS NOT NULL AND NEW IS DISTINCT FROM OLD THEN
  RAISE EXCEPTION 'Completed assignment history is immutable';
 END IF;
 IF NEW."completionEventId" IS NOT NULL AND NOT EXISTS (
  SELECT 1 FROM execution_events e
  JOIN trips t ON t.id = e."tripId"
  JOIN drivers d ON d.id = NEW."driverId"
  JOIN processed_commands c ON c.id = e."commandId" AND c."actorUserId" = e."actorUserId"
  WHERE e.id = NEW."completionEventId" AND e."tripId" = NEW."tripId" AND e."eventType" = 'TRIP_COMPLETED'
   AND e."occurredAt" = NEW."actualEndTime" AND e.payload->>'assignmentId' = NEW.id
   AND t.status::text = 'COMPLETED' AND t."actualEndTime" = NEW."actualEndTime"
   AND t."actualStartTime" <= NEW."actualEndTime"
   AND CASE WHEN c."commandType" = 'HUB_DISPATCHER_FINISH' THEN NEW.role = 'PRIMARY' AND EXISTS (
    SELECT 1 FROM user_role_scopes scope
    JOIN roles r ON r.id = scope."roleId" AND r.active AND r.code = 'TRANSPORT_DISPATCHER'
    JOIN role_permissions rp ON rp."roleId" = r.id
    JOIN permissions p ON p.id = rp."permissionId" AND p.code = 'trips.publish'
    JOIN branches b ON b.id = scope."branchId" AND b.active
    JOIN users u ON u.id = scope."userId" AND u.active
    WHERE scope.active AND scope."userId" = e."actorUserId" AND scope."scopeType" = 'BRANCH'
     AND scope."branchId" = t."managingBranchId"
   ) ELSE e."actorUserId" = d."userId" AND (c."commandType" <> 'HUB_DRIVER_FINISH' OR NEW.role = 'PRIMARY') END
 ) THEN RAISE EXCEPTION 'HUB_COMPLETION_EVIDENCE_INVALID' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION validate_trip_completion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.status::text = 'COMPLETED' AND NEW.status::text <> 'COMPLETED' AND EXISTS (
  SELECT 1 FROM execution_events WHERE "tripId" = NEW.id AND "eventType" = 'TRIP_COMPLETED'
 ) THEN RAISE EXCEPTION 'HUB_COMPLETION_IMMUTABLE' USING ERRCODE = '23514'; END IF;
 IF NEW.status::text = 'COMPLETED'
   AND (OLD.status::text <> 'COMPLETED' OR NEW."actualEndTime" IS DISTINCT FROM OLD."actualEndTime")
   AND NOT EXISTS (
    SELECT 1 FROM execution_events e JOIN driver_assignments a ON a."completionEventId" = e.id
    WHERE e."tripId" = NEW.id AND e."eventType" = 'TRIP_COMPLETED' AND a."tripId" = NEW.id
     AND NEW."actualEndTime" = e."occurredAt" AND a."actualEndTime" = NEW."actualEndTime"
   ) THEN RAISE EXCEPTION 'HUB_COMPLETION_EVIDENCE_REQUIRED' USING ERRCODE = '23514'; END IF;
 RETURN NEW;
END $$;

-- Hub completion has no legacy load-plan snapshot. Its canonical evidence is still immutable.
CREATE TRIGGER immutable_trip_completion_evidence BEFORE UPDATE OR DELETE ON execution_events
 FOR EACH ROW WHEN (OLD."eventType" = 'TRIP_COMPLETED')
 EXECUTE FUNCTION protect_execution_history();

COMMIT;
