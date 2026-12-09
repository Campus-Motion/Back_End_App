-- Migration: store activity started_at and precomputed summary metrics
-- (elevation_gain_m, elevation_loss_m, waypoint_count, source) and add the
-- composite (user_id, started_at DESC, id DESC) index.
-- Safe and idempotent to run on an existing database.

BEGIN;

ALTER TABLE activities
    ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS elevation_gain_m INTEGER CHECK (elevation_gain_m >= 0),
    ADD COLUMN IF NOT EXISTS elevation_loss_m INTEGER CHECK (elevation_loss_m >= 0),
    ADD COLUMN IF NOT EXISTS waypoint_count INTEGER NOT NULL DEFAULT 0 CHECK (waypoint_count >= 0),
    ADD COLUMN IF NOT EXISTS source VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'live', 'fit_import'));

UPDATE activities
SET started_at = created_at AT TIME ZONE 'UTC'
WHERE started_at IS NULL;

ALTER TABLE activities
    ALTER COLUMN started_at SET DEFAULT NOW(),
    ALTER COLUMN started_at SET NOT NULL;

UPDATE activities a
SET waypoint_count = w.cnt
FROM (
    SELECT activity_id, COUNT(*)::integer AS cnt
    FROM activity_waypoints
    GROUP BY activity_id
) w
WHERE a.id = w.activity_id
  AND a.waypoint_count IS DISTINCT FROM w.cnt;

UPDATE activities a
SET waypoint_count = 0
WHERE a.waypoint_count <> 0
  AND NOT EXISTS (
      SELECT 1 FROM activity_waypoints w WHERE w.activity_id = a.id
  );

CREATE INDEX IF NOT EXISTS idx_activities_user_started
    ON activities (user_id, started_at DESC, id DESC);

COMMIT;
