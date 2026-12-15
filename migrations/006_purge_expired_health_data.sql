-- Migration: a function that deletes health records whose retention date has
-- passed. Health rows are protected by row-level security (a session sees only
-- its own row), so a bulk purge needs a SECURITY DEFINER function. Only api_role
-- may run it. Safe to run more than once.

CREATE OR REPLACE FUNCTION purge_expired_health_data()
RETURNS TABLE (id INTEGER, user_id INTEGER)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  DELETE FROM health_data
  WHERE retain_until < CURRENT_DATE
  RETURNING health_data.id, health_data.user_id;
$$;

REVOKE ALL ON FUNCTION purge_expired_health_data() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_expired_health_data() TO api_role;
