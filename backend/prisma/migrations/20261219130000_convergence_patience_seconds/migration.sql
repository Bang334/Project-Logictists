BEGIN;
ALTER TABLE "system_settings" ADD COLUMN IF NOT EXISTS "convergencePatienceSeconds" INTEGER;
COMMIT;
