-- Migration: a function that deletes audit log entries older than 12 months,
-- the retention period stated in the privacy policy. No role may DELETE from
-- audit_log directly, so the purge is a SECURITY DEFINER function with the
-- period fixed inside it: whoever runs it can only remove entries the policy
-- already requires to be erased. Only audit_writer may run it. Safe to run more
-- than once.

CREATE OR REPLACE FUNCTION purge_expired_audit_log()
RETURNS INTEGER
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  WITH purged AS (
    DELETE FROM audit_log
    WHERE performed_at < NOW() - INTERVAL '12 months'
    RETURNING 1
  )
  SELECT COUNT(*)::INTEGER FROM purged;
$$;

REVOKE ALL ON FUNCTION purge_expired_audit_log() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION purge_expired_audit_log() TO audit_writer;
