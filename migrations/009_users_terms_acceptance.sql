-- Migration: record which Terms of Service version a member accepted at
-- sign-up, and when (the server's time). Both stay NULL for accounts created
-- before this. Apply before deploying the API that uses them: without the
-- columns, every sign-up and every GET /users/me answers 500. Safe to run more
-- than once.

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version VARCHAR(20);
ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_accepted_at TIMESTAMPTZ;

COMMIT;
