BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE driver_assignments DROP CONSTRAINT IF EXISTS driver_assignment_response;
ALTER TABLE driver_assignments ADD CONSTRAINT driver_assignment_response CHECK (
  (status = 'ASSIGNED' AND responded_at IS NULL AND rejection_reason IS NULL)
  OR (status = 'ACCEPTED' AND rejection_reason IS NULL)
  OR (status = 'REJECTED' AND responded_at IS NOT NULL AND rejection_reason IS NOT NULL
    AND length(btrim(rejection_reason)) BETWEEN 1 AND 1000)
  OR (status = 'CANCELLED' AND rejection_reason IS NULL)
);

COMMIT;
