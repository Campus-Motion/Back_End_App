-- Migration: add the audit actions 'health.deleted' and 'user.update_xp'.
-- initdb/02_schema.sql listed them without a comma between them, so PostgreSQL
-- joined the two literals into one value, 'health.deleteduser.update_xp', and
-- neither action could be written to audit_log. Safe to run more than once, on
-- a database created before this change. The joined value is left in place:
-- PostgreSQL cannot drop an enum value, and nothing uses it.

ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'health.deleted';
ALTER TYPE audit_action ADD VALUE IF NOT EXISTS 'user.update_xp';
