-- Migration: enforce Row-Level Security on activity_waypoints and replace the
-- single-column activity_id index with a composite (activity_id, sequence_order) index.
-- Safe and idempotent to run on an existing database.

BEGIN;

CREATE INDEX IF NOT EXISTS idx_activity_waypoints_act_seq
    ON activity_waypoints (activity_id, sequence_order);

DROP INDEX IF EXISTS idx_activity_waypoints_act_id;

ALTER TABLE activity_waypoints ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS activity_waypoints_select ON activity_waypoints;
CREATE POLICY activity_waypoints_select ON activity_waypoints
    FOR SELECT TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE is_public = TRUE
               OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

DROP POLICY IF EXISTS activity_waypoints_insert ON activity_waypoints;
CREATE POLICY activity_waypoints_insert ON activity_waypoints
    FOR INSERT TO api_role
    WITH CHECK (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

DROP POLICY IF EXISTS activity_waypoints_update ON activity_waypoints;
CREATE POLICY activity_waypoints_update ON activity_waypoints
    FOR UPDATE TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    )
    WITH CHECK (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

DROP POLICY IF EXISTS activity_waypoints_delete ON activity_waypoints;
CREATE POLICY activity_waypoints_delete ON activity_waypoints
    FOR DELETE TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

COMMIT;
