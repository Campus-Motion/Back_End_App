-- Migration: storage for the password-wrapped health data key, and health
-- records that keep no plaintext once the app encrypts them on the device
-- (mobile-app-flutter#221, option B).
--
-- The envelope is opaque to the server: only the owner's password unwraps it.
-- api_role serves GET and PUT /users/me/key-envelope; auth_role replaces it in
-- the same transaction as a password change. Both see only the member named by
-- app.current_user_id. admin_role has no grant. Safe to run more than once.

CREATE TABLE IF NOT EXISTS user_key_envelopes (
    user_id      INTEGER   PRIMARY KEY,
    key_envelope TEXT      NOT NULL CHECK (char_length(key_envelope) <= 2048),
    updated_at   TIMESTAMP NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_user_key_envelopes_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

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
