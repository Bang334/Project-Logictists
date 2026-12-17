ALTER TABLE driver_package_proofs
  ADD COLUMN purpose text NOT NULL DEFAULT 'HANDOVER',
  ADD CONSTRAINT driver_proof_purpose_check CHECK (
    purpose = 'HANDOVER' OR (purpose = 'INCIDENT' AND "supersedesId" IS NULL)
  );

CREATE FUNCTION guard_driver_proof_purpose() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (TG_OP = 'UPDATE' AND OLD.purpose IS DISTINCT FROM NEW.purpose)
    OR (NEW."supersedesId" IS NOT NULL AND EXISTS (
      SELECT 1 FROM driver_package_proofs WHERE id = NEW."supersedesId" AND purpose <> 'HANDOVER'
    )) THEN
    RAISE EXCEPTION 'HUB_PROOF_PURPOSE_CONFLICT' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER driver_proof_purpose_guard BEFORE INSERT OR UPDATE ON driver_package_proofs
  FOR EACH ROW EXECUTE FUNCTION guard_driver_proof_purpose();
