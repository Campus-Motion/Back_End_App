-- Migration: one account per email whatever its case (issue #18). The API
-- now lowercases emails before storing or looking them up; older rows keep
-- their capitals and are matched through lower(email), which this index also
-- serves.
--
-- Run this check first. If it returns rows, the owners decide which account
-- to keep before the index can be created; CREATE UNIQUE INDEX fails while
-- duplicates remain, and changes nothing.
--
--   SELECT lower(email), count(*) FROM users GROUP BY 1 HAVING count(*) > 1;
--
-- Safe to run more than once.

CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_key ON users (lower(email));
