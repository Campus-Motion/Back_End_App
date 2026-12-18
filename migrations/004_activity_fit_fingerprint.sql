-- Migration: add nullable fit_fingerprint column and per-user partial unique
-- index on activities to deduplicate FIT imports per user.
-- Safe and idempotent to run on an existing database.

BEGIN;

ALTER TABLE activities
    ADD COLUMN IF NOT EXISTS fit_fingerprint VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_activities_user_fit_fingerprint
    ON activities (user_id, fit_fingerprint)
    WHERE fit_fingerprint IS NOT NULL;

COMMIT;
