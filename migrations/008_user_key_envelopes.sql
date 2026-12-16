-- Migration: storage for the password-wrapped health data key, and health
-- records that keep no plaintext once the app encrypts them on the device
-- (mobile-app-flutter#221, option B).
--
-- The envelope is opaque to the server: only the owner's password unwraps it.
-- api_role serves GET and PUT /users/me/key-envelope; auth_role replaces it in
-- the same transaction as a password change. Both see only the member named by
-- app.current_user_id. admin_role has no grant. Safe to run more than once:
-- the whole file is one transaction, so a re-run on a live database never
-- leaves the table without its policy.

BEGIN;

CREATE TABLE IF NOT EXISTS user_key_envelopes (
    user_id      INTEGER   PRIMARY KEY,
    key_envelope TEXT      NOT NULL,
    updated_at   TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_user_key_envelopes_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- Not empty and at most 2048 characters. Replaces the unnamed "<= 2048" check
-- of the first version of this file, in case that version was applied.
ALTER TABLE user_key_envelopes
    DROP CONSTRAINT IF EXISTS user_key_envelopes_key_envelope_check;
ALTER TABLE user_key_envelopes
    DROP CONSTRAINT IF EXISTS chk_user_key_envelopes_length;
ALTER TABLE user_key_envelopes
    ADD CONSTRAINT chk_user_key_envelopes_length
    CHECK (char_length(key_envelope) BETWEEN 1 AND 2048);

GRANT SELECT, INSERT, UPDATE ON user_key_envelopes TO api_role;
GRANT SELECT, INSERT, UPDATE ON user_key_envelopes TO auth_role;

ALTER TABLE user_key_envelopes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS user_key_envelopes_isolation ON user_key_envelopes;
CREATE POLICY user_key_envelopes_isolation ON user_key_envelopes
    FOR ALL TO api_role, auth_role
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer)
    WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

-- Encrypted records carry the birth date inside sensitive_data.
ALTER TABLE health_data ALTER COLUMN born DROP NOT NULL;

COMMIT;
