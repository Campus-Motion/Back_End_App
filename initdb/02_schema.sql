-- =============================================================
-- Fitness Tracking Database — Campus Motion (EPFL DIAS lab)
-- Version 4: Full Social Features + E2EE + Roles + RLS
-- PostgreSQL compatible
-- =============================================================

-- ─────────────────────────────────────────
-- Extensions
-- ─────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ─────────────────────────────────────────
-- Enums
-- ─────────────────────────────────────────
CREATE TYPE activity_type AS ENUM (
    'run',
    'walk',
    'cycle',
    'hike',
    'swim',
    'triathlon',
    'street_workout',
    'fitness_trail',
    'climbing',
    'volleyball',
    'basketball',
    'soccer',
    'badminton',
    'tennis',
    'golf',
    'other');
CREATE TYPE user_role         AS ENUM ('admin', 'moderator', 'user');
CREATE TYPE notification_type AS ENUM ('like', 'comment', 'follow', 'event_join');
CREATE TYPE audit_action AS ENUM (
  'auth.login_success',
  'auth.login_failure',
  'auth.logout',
  'auth.register',
  'auth.password_change',
  'auth.forbidden',
  'user.update_role',
  'user.delete',
  'user.deletion_requested',
  'user.update_profile',
  'admin.list_users',
  'activity.delete',
  'comment.delete',
  'health.create',
  'health.update',
  'health.delete_requested',
  'health.deleted'
  'user.update_xp'
);
CREATE TYPE event_format AS ENUM ( 
    'social',
    'workout',
    'competition', 
    'casual',
    'adventure'
);
CREATE TYPE training_intensity AS ENUM ('light', 'moderate', 'intense', 'extreme');
CREATE TYPE fitness_goal       AS ENUM ('lose_weight', 'build_muscle', 'improve_endurance', 'stay_active', 'compete', 'have_fun');
CREATE TYPE experience_level   AS ENUM ('beginner', 'intermediate', 'advanced', 'expert');

-- ─────────────────────────────────────────
-- Roles
-- ─────────────────────────────────────────
-- already created in initdb/01_init.sh, 
-- This is used to keep the secrets (password) in the .env file and not hardcoded in the SQL

-- ─────────────────────────────────────────
-- Tables
-- ─────────────────────────────────────────

-- 1. locations
CREATE TABLE locations (
    id        SERIAL         PRIMARY KEY,
    latitude  NUMERIC(9,6)   NOT NULL,
    longitude NUMERIC(9,6)   NOT NULL,
    label     VARCHAR       NOT NULL, 
    description TEXT,
    created_at TIMESTAMP     NOT NULL DEFAULT NOW()
);

-- 2. users
CREATE TABLE users (
    id            SERIAL     PRIMARY KEY,
    username      VARCHAR    NOT NULL UNIQUE,
    email         VARCHAR    NOT NULL UNIQUE,
    photo_url     VARCHAR,
    section       VARCHAR,
    role          user_role  NOT NULL DEFAULT 'user',
    xp            INTEGER    NOT NULL DEFAULT 0,   
    created_at    TIMESTAMP  NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMP,
    last_login_at TIMESTAMP,
    deletion_requested_at TIMESTAMP
);

-- One account per email whatever its case. The API stores emails lowercased;
-- older rows may keep their capitals, so lookups compare lower(email).
CREATE UNIQUE INDEX users_email_lower_key ON users (lower(email));

-- 3. user_secret
CREATE TABLE user_secret (
    id            INTEGER  PRIMARY KEY,
    password_hash VARCHAR  NOT NULL,

    CONSTRAINT fk_user_secret
        FOREIGN KEY (id) REFERENCES users (id) ON DELETE CASCADE
);

-- 4. health_data (E2EE)
CREATE TABLE health_data (
    id                    SERIAL        PRIMARY KEY,
    user_id               INTEGER       NOT NULL UNIQUE,
    born                  DATE          NOT NULL,
    weight_kg             NUMERIC(5,2),
    height_cm             NUMERIC(5,2),
    heart_rate_bpm        INTEGER,
    sensitive_data        TEXT,          -- Base64 E2EE ciphertext
    client_key_version    INTEGER,       -- Which local key version was used
    consent_given_at      TIMESTAMP,
    retain_until          DATE,
    deletion_requested_at TIMESTAMP,
    measured_at           TIMESTAMP     NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_health_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 5. Communities -- NOT YET USED ! add GRANT and RLS when used
CREATE TABLE communities (
    id          SERIAL    PRIMARY KEY,
    name        VARCHAR   NOT NULL UNIQUE,
    description TEXT,
    photo_url   VARCHAR,
    created_by  INTEGER   NOT NULL REFERENCES users(id) ON DELETE SET NULL,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP
);

-- 6. Community membership + roles -- NOT YET USED ! add GRANT and RLS when used
CREATE TABLE community_members (
    user_id      INTEGER   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    community_id INTEGER   NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
    role         VARCHAR   NOT NULL DEFAULT 'member', -- 'member' | 'moderator' | 'admin'
    joined_at    TIMESTAMP NOT NULL DEFAULT NOW(),

    PRIMARY KEY (user_id, community_id)
);

-- 7. events
CREATE TABLE events (
    id                INTEGER        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    title             VARCHAR        NOT NULL,
    body              TEXT,
    user_id           INTEGER,
    start_location_id INTEGER,
    end_location_id   INTEGER,
    strava_url        VARCHAR,
    type              activity_type,
    event_format      event_format,
    start_time        TIMESTAMP      NOT NULL,
    end_time          TIMESTAMP,
    distance_m        NUMERIC(10,2),
    created_at        TIMESTAMP      NOT NULL DEFAULT NOW(),
    community_id INTEGER REFERENCES communities(id) ON DELETE SET NULL,

    CONSTRAINT fk_event_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL,
    CONSTRAINT fk_event_start_location
        FOREIGN KEY (start_location_id) REFERENCES locations (id),
    CONSTRAINT fk_event_end_location
        FOREIGN KEY (end_location_id) REFERENCES locations (id)
);

-- 8. event_participants
CREATE TABLE event_participants (
    user_id   INTEGER   NOT NULL,
    event_id  INTEGER   NOT NULL,
    joined_at TIMESTAMP NOT NULL DEFAULT NOW(),

    PRIMARY KEY (user_id, event_id),

    CONSTRAINT fk_ep_user
        FOREIGN KEY (user_id)  REFERENCES users (id)  ON DELETE CASCADE,
    CONSTRAINT fk_ep_event
        FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE CASCADE
);

-- 9. activities
CREATE TABLE activities (
    id               SERIAL         PRIMARY KEY,
    title            VARCHAR        NOT NULL,
    body             TEXT,
    type             activity_type  NOT NULL,
    user_id          INTEGER        NOT NULL,
    event_id         INTEGER,
    is_public        BOOLEAN        NOT NULL DEFAULT FALSE,
    started_at       TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    created_at       TIMESTAMP      NOT NULL DEFAULT NOW(),
    updated_at       TIMESTAMP,
    duration         INTERVAL,
    distance_km      NUMERIC(10,3)  CHECK (distance_km >= 0),
    elevation_gain_m INTEGER        CHECK (elevation_gain_m >= 0),
    elevation_loss_m INTEGER        CHECK (elevation_loss_m >= 0),
    waypoint_count   INTEGER        NOT NULL DEFAULT 0 CHECK (waypoint_count >= 0),
    source           VARCHAR(16)    NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'live', 'fit_import')),
    fit_fingerprint  VARCHAR(64),

    CONSTRAINT fk_activity_user
        FOREIGN KEY (user_id)  REFERENCES users (id)  ON DELETE CASCADE,
    CONSTRAINT fk_activity_event
        FOREIGN KEY (event_id) REFERENCES events (id) ON DELETE SET NULL
);

-- 10. activity_waypoints
CREATE TABLE activity_waypoints (
    id             SERIAL    PRIMARY KEY,
    activity_id    INTEGER   NOT NULL,
    latitude       NUMERIC(9,6) NOT NULL,
    longitude      NUMERIC(9,6) NOT NULL,
    altitude_m     NUMERIC(7,2),
    recorded_at    TIMESTAMP NOT NULL,
    sequence_order INTEGER   NOT NULL,

    CONSTRAINT fk_waypoint_activity
        FOREIGN KEY (activity_id) REFERENCES activities (id) ON DELETE CASCADE

);

-- 11. news
CREATE TABLE news (
    id           SERIAL     PRIMARY KEY,
    title        VARCHAR    NOT NULL,
    body         TEXT       NOT NULL,
    photo_url    VARCHAR,
    author_id    INTEGER,
    is_published BOOLEAN    NOT NULL DEFAULT FALSE,
    published_at TIMESTAMP,
    created_at   TIMESTAMP  NOT NULL DEFAULT NOW(),
    updated_at   TIMESTAMP,
    community_id INTEGER REFERENCES communities(id) ON DELETE SET NULL,

    CONSTRAINT fk_news_author
        FOREIGN KEY (author_id) REFERENCES users (id) ON DELETE SET NULL
);

-- 12. comments (polymorphic: on news OR activity)
CREATE TABLE comments (
    id          SERIAL    PRIMARY KEY,
    author_id   INTEGER   NOT NULL,
    body        TEXT      NOT NULL,
    news_id     INTEGER,
    activity_id INTEGER,
    created_at  TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at  TIMESTAMP,

    CONSTRAINT fk_comment_author
        FOREIGN KEY (author_id)   REFERENCES users (id)       ON DELETE CASCADE,
    CONSTRAINT fk_comment_news
        FOREIGN KEY (news_id)     REFERENCES news (id)        ON DELETE CASCADE,
    CONSTRAINT fk_comment_activity
        FOREIGN KEY (activity_id) REFERENCES activities (id)  ON DELETE CASCADE,
    CONSTRAINT chk_comment_single_target
        CHECK (
            (news_id IS NOT NULL AND activity_id IS NULL) OR
            (news_id IS NULL AND activity_id IS NOT NULL)
        )
);

-- 13. likes (polymorphic: on news OR activity)
CREATE TABLE likes (
    id          SERIAL  PRIMARY KEY,
    user_id     INTEGER NOT NULL,
    news_id     INTEGER,
    activity_id INTEGER,

    CONSTRAINT fk_like_user
        FOREIGN KEY (user_id)     REFERENCES users (id)       ON DELETE CASCADE,
    CONSTRAINT fk_like_news
        FOREIGN KEY (news_id)     REFERENCES news (id)        ON DELETE CASCADE,
    CONSTRAINT fk_like_activity
        FOREIGN KEY (activity_id) REFERENCES activities (id)  ON DELETE CASCADE,
    CONSTRAINT chk_like_single_target
        CHECK (
            (news_id IS NOT NULL AND activity_id IS NULL) OR
            (news_id IS NULL AND activity_id IS NOT NULL)
        ),
    CONSTRAINT uq_like_news     UNIQUE (user_id, news_id),
    CONSTRAINT uq_like_activity UNIQUE (user_id, activity_id)
);

-- 14. user_follows
CREATE TABLE user_follows (
    follower_id  INTEGER   NOT NULL,
    following_id INTEGER   NOT NULL,
    created_at   TIMESTAMP NOT NULL DEFAULT NOW(),

    PRIMARY KEY (follower_id, following_id),

    CONSTRAINT fk_follower
        FOREIGN KEY (follower_id)  REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT fk_following
        FOREIGN KEY (following_id) REFERENCES users (id) ON DELETE CASCADE,
    CONSTRAINT chk_no_self_follow
        CHECK (follower_id <> following_id)
);

-- 15. notifications
CREATE TABLE notifications (
    id         SERIAL            PRIMARY KEY,
    user_id    INTEGER           NOT NULL,
    type       notification_type NOT NULL,
    message    VARCHAR           NOT NULL,
    is_read    BOOLEAN           NOT NULL DEFAULT FALSE,
    ref_id     INTEGER,
    ref_table  VARCHAR,
    created_at TIMESTAMP         NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_notif_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
);

-- 16. audit_log
CREATE TABLE audit_log (
    id           SERIAL       PRIMARY KEY,
    user_id      INTEGER,
    username     VARCHAR,
    action       audit_action NOT NULL,
    target_table VARCHAR,
    target_id    INTEGER,
    outcome      VARCHAR      NOT NULL DEFAULT 'success',
    old_value    JSONB,
    new_value    JSONB,
    ip_address   VARCHAR,
    user_agent   VARCHAR,
    http_method  VARCHAR,
    endpoint     VARCHAR,
    performed_at TIMESTAMP    NOT NULL DEFAULT NOW(),

    CONSTRAINT fk_audit_user
        FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE SET NULL
);

-- 17. Activity photos (multiple per activity)
CREATE TABLE activity_photos (
  id          SERIAL PRIMARY KEY,
  activity_id INTEGER NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
  photo_url   VARCHAR(500) NOT NULL,
  position    INTEGER DEFAULT 0,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- 18. Event photos (multiple per event)
CREATE TABLE event_photos (
  id          SERIAL PRIMARY KEY,
  event_id    INTEGER NOT NULL REFERENCES events(id) ON DELETE SET NULL,
  photo_url   VARCHAR(500) NOT NULL,
  position    INTEGER DEFAULT 0,
  created_at  TIMESTAMPTZ DEFAULT NOW()
);

-- 19. user_preferences (one row per user, fully optional)
CREATE TABLE user_preferences (
    user_id             INTEGER     PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,

    -- Training profile
    preferred_sports    activity_type[]    DEFAULT '{}',   -- e.g. {run, hike}
    intensity           training_intensity,
    goal                fitness_goal,
    level               experience_level,

    -- Discovery
    open_to_groups      BOOLEAN     NOT NULL DEFAULT TRUE,   -- show group events
    open_to_new_sports  BOOLEAN     NOT NULL DEFAULT TRUE,   -- suggest outside comfort zone
    max_distance_km     NUMERIC(6,2),                        -- how far to travel for an event

    updated_at          TIMESTAMP
);

CREATE TABLE event_guest_participants (
    id           SERIAL PRIMARY KEY,
    event_id     INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    display_name VARCHAR NOT NULL,
    telegram     VARCHAR,
    created_at   TIMESTAMP NOT NULL DEFAULT NOW(),
    token        UUID NOT NULL DEFAULT gen_random_uuid()
);

-- ─────────────────────────────────────────
-- Triggers
-- ─────────────────────────────────────────

-- Auto-set published_at when news is published
CREATE OR REPLACE FUNCTION set_news_published_at()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.is_published = TRUE AND OLD.is_published = FALSE THEN
        NEW.published_at = NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trigger_news_published_at
    BEFORE UPDATE ON news
    FOR EACH ROW
    EXECUTE FUNCTION set_news_published_at();

-- ─────────────────────────────────────────
-- Indexes
-- ─────────────────────────────────────────
CREATE INDEX idx_activities_user_id        ON activities (user_id);
CREATE INDEX idx_activities_user_started   ON activities (user_id, started_at DESC, id DESC);
CREATE UNIQUE INDEX idx_activities_user_fit_fingerprint
    ON activities (user_id, fit_fingerprint)
    WHERE fit_fingerprint IS NOT NULL;
CREATE INDEX idx_activities_event_id       ON activities (event_id);
CREATE INDEX idx_activities_is_public      ON activities (is_public);
CREATE INDEX idx_health_data_user_id       ON health_data (user_id);
CREATE INDEX idx_activity_waypoints_act_seq ON activity_waypoints (activity_id, sequence_order);
CREATE INDEX idx_events_user_id            ON events (user_id);
CREATE INDEX idx_news_author_id            ON news (author_id);
CREATE INDEX idx_news_is_published         ON news (is_published);
CREATE INDEX idx_comments_news_id          ON comments (news_id);
CREATE INDEX idx_comments_activity_id      ON comments (activity_id);
CREATE INDEX idx_likes_news_id             ON likes (news_id);
CREATE INDEX idx_likes_activity_id         ON likes (activity_id);
CREATE INDEX idx_notifications_user_id     ON notifications (user_id);
CREATE INDEX idx_notifications_is_read     ON notifications (is_read);
CREATE INDEX idx_user_follows_follower     ON user_follows (follower_id);
CREATE INDEX idx_user_follows_following    ON user_follows (following_id);
CREATE INDEX idx_activity_photos_activity_id ON activity_photos (activity_id);
CREATE INDEX idx_event_photos_event_id        ON event_photos (event_id);
CREATE INDEX idx_audit_log_user_id      ON audit_log (user_id);
CREATE INDEX idx_audit_log_performed_at ON audit_log (performed_at DESC);
CREATE INDEX idx_audit_log_action       ON audit_log (action);
CREATE INDEX idx_audit_log_outcome      ON audit_log (outcome);

-- ─────────────────────────────────────────
-- Permissions (Grants)
-- ─────────────────────────────────────────

-- api_role: full access to all public tables, CANNOT see user_secret or audit_log
GRANT SELECT, INSERT, UPDATE, DELETE ON
    locations, users, health_data, events, event_participants,
    activities, activity_waypoints, news, comments, likes,
    user_follows, notifications, event_photos, activity_photos, user_preferences, event_guest_participants
TO api_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO api_role;

-- admin_role: full access to everything, excluding user_secret and health_data, but INCLUDING audit_log for oversight
GRANT SELECT, INSERT, UPDATE, DELETE ON
    locations, users, events, event_participants,
    activities, activity_waypoints, news, comments, likes,
    user_follows, notifications, event_photos, activity_photos, event_guest_participants
TO admin_role;
GRANT SELECT, INSERT ON audit_log TO admin_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO admin_role;

-- auth_role: ONLY for login / password management
GRANT SELECT, INSERT, UPDATE, DELETE ON user_secret TO auth_role;
GRANT SELECT, INSERT, UPDATE ON users TO auth_role;
GRANT USAGE, SELECT ON SEQUENCE users_id_seq TO auth_role;

-- audit_writer: can only write to audit_log, no read access
GRANT INSERT ON audit_log TO audit_writer;
GRANT USAGE, SELECT ON SEQUENCE audit_log_id_seq TO audit_writer;

-- ─────────────────────────────────────────
-- Row-Level Security (RLS)
-- ─────────────────────────────────────────

-- health_data: strictly private (own row only) --------------------------------
ALTER TABLE health_data ENABLE ROW LEVEL SECURITY;

CREATE POLICY health_data_isolation ON health_data
    FOR ALL TO api_role
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer)
    WITH CHECK(user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);



-- user_preferences: strictly private (own row only) --------------------------------
ALTER TABLE user_preferences ENABLE ROW LEVEL SECURITY;

CREATE POLICY user_preferences_isolation ON user_preferences
    FOR ALL TO api_role
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer)
    WITH CHECK(user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);



-- activities: own rows + any public row -----------------------------------------
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;

-- SELECT: your own rows + any public row
CREATE POLICY activities_select ON activities
    FOR SELECT TO api_role
    USING (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        OR is_public = TRUE
    );

-- INSERT: only your own rows (user_id must match you)
CREATE POLICY activities_insert ON activities
    FOR INSERT TO api_role
    WITH CHECK (
        user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
    );

-- UPDATE: only your own rows, can't reassign to another user
CREATE POLICY activities_update ON activities
    FOR UPDATE TO api_role
    USING  (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer)
    WITH CHECK (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

-- DELETE: only your own rows
CREATE POLICY activities_delete ON activities
    FOR DELETE TO api_role
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);



-- activity_waypoints: own or public parent activity for SELECT; own parent activity only for writes
ALTER TABLE activity_waypoints ENABLE ROW LEVEL SECURITY;

CREATE POLICY activity_waypoints_select ON activity_waypoints
    FOR SELECT TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE is_public = TRUE
               OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY activity_waypoints_insert ON activity_waypoints
    FOR INSERT TO api_role
    WITH CHECK (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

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

CREATE POLICY activity_waypoints_delete ON activity_waypoints
    FOR DELETE TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );



-- notifications: strictly private (own notifications only)-----------------------------
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY notifications_isolation ON notifications
    FOR ALL TO api_role
    USING (user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

-- news: authors see all their news; regular users only see published news
ALTER TABLE news ENABLE ROW LEVEL SECURITY;

-- Regular users only see published news; authors and admins see all
CREATE POLICY news_select ON news FOR SELECT TO api_role
    USING (
        is_published = TRUE
        OR author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
    );

CREATE POLICY news_insert ON news FOR INSERT TO api_role
    WITH CHECK (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

CREATE POLICY news_update ON news FOR UPDATE TO api_role
    USING  (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer)
    WITH CHECK (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

CREATE POLICY news_delete ON news FOR DELETE TO api_role
    USING (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);



-- comments: can see a comment only if you can see its parent (public activity or yours, or any news)---------------------
ALTER TABLE comments ENABLE ROW LEVEL SECURITY;

-- Can see a comment only if you can see its parent (public activity or yours, or any news)
CREATE POLICY comments_select ON comments FOR SELECT TO api_role
    USING (
        news_id IS NOT NULL  -- news comments always visible (news RLS handles the news itself)
        OR activity_id IN (
            SELECT id FROM activities
            WHERE is_public = TRUE
               OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY comments_insert ON comments FOR INSERT TO api_role
    WITH CHECK (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

CREATE POLICY comments_update ON comments FOR UPDATE TO api_role
    USING  (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer)
    WITH CHECK (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);

CREATE POLICY comments_delete ON comments FOR DELETE TO api_role
    USING (author_id = NULLIF(current_setting('app.current_user_id', true), '')::integer);



-- activity_photos: can see photos only if you can see the parent activity (public or yours)-----------------
ALTER TABLE activity_photos ENABLE ROW LEVEL SECURITY;

CREATE POLICY activity_photos_select ON activity_photos FOR SELECT TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE is_public = TRUE
               OR user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY activity_photos_insert ON activity_photos FOR INSERT TO api_role
    WITH CHECK (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY activity_photos_delete ON activity_photos FOR DELETE TO api_role
    USING (
        activity_id IN (
            SELECT id FROM activities
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );



-- event_photos: can see photos only if you can see the parent event (yours)------------------
ALTER TABLE event_photos ENABLE ROW LEVEL SECURITY;

CREATE POLICY event_photos_select ON event_photos FOR SELECT TO api_role USING (TRUE);

CREATE POLICY event_photos_insert ON event_photos FOR INSERT TO api_role
    WITH CHECK (
        event_id IN (
            SELECT id FROM events
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

CREATE POLICY event_photos_delete ON event_photos FOR DELETE TO api_role
    USING (
        event_id IN (
            SELECT id FROM events
            WHERE user_id = NULLIF(current_setting('app.current_user_id', true), '')::integer
        )
    );

-- ─────────────────────────────────────────
-- Sample Records
-- ─────────────────────────────────────────

INSERT INTO locations (id, latitude, longitude, label) VALUES
    (1, 46.5191, 6.5668, 'EPFL Campus'),
    (2, 46.5210, 6.5650, 'Lausanne Train Station'),
    (3, 46.5170, 6.5700, 'Lakefront Park');

INSERT INTO users (id, username, email, role) VALUES
    (1, 'Alice',   'alice@epfl.ch',   'admin'),
    (2, 'Bob',     'bob@epfl.ch',     'moderator'),
    (3, 'Candice', 'candice@epfl.ch', 'moderator'),
    (4, 'Lui',     'lui@epfl.ch',     'user');

INSERT INTO user_secret (id, password_hash) VALUES
    (1, '$2b$12$placeholderHashForAlice000000000000'),
    (2, '$2b$12$placeholderHashForBob0000000000000'),
    (3, '$2b$12$placeholderHashForCandice00000000'),
    (4, '$2b$12$placeholderHashForLui000000000000');

INSERT INTO health_data (id, user_id, born, sensitive_data, client_key_version, consent_given_at) VALUES
    (1, 1, '1990-01-01', 'U2FsdGVkX1+dummyBase64Data111==', 1, NOW()),
    (2, 2, '1985-06-15', 'U2FsdGVkX1+dummyBase64Data222==', 1, NOW()),
    (3, 3, '1992-03-22', 'U2FsdGVkX1+dummyBase64Data333==', 1, NOW()),
    (4, 4, '1998-11-05', 'U2FsdGVkX1+dummyBase64Data444==', 1, NOW());

INSERT INTO activities (id, title, type, user_id, is_public) VALUES
    (1, 'Morning Run',      'run',  1, TRUE),
    (2, 'Trail Guidelines', 'hike', 2, TRUE),
    (3, 'Hello all!',       'walk', 4, FALSE);

INSERT INTO events (id, title, user_id, start_time, strava_url) OVERRIDING SYSTEM VALUE VALUES
    (1, 'Spring 5K',    1, NOW(), 'test.strava.com/activities/12345'),
    (2, 'Campus Hike',  2, NOW(), 'test.strava.com/activities/67890'),
    (3, 'Evening Walk', 3, NOW(), NULL),
    (4, 'Trail Blazer', 4, NOW(), NULL);

INSERT INTO news (id, title, body, author_id, is_published, published_at) VALUES
    (1, 'Welcome to Campus Motion!', 'We are excited to launch the new Campus Motion platform.', 1, TRUE,  NOW()),
    (2, 'New Trail Available',       'A new hiking trail has been added to Campus Motion.',       2, TRUE,  NOW()),
    (3, 'Upcoming Spring 5K Event',  'Save the date for the Spring 5K event on April 15th.',      1, FALSE, NULL);


-- Reset sequences to avoid collision with manually inserted sample data
SELECT setval('users_id_seq', (SELECT MAX(id) FROM users));
SELECT setval('activities_id_seq', (SELECT MAX(id) FROM activities));
SELECT setval('events_id_seq', (SELECT MAX(id) FROM events));
SELECT setval('health_data_id_seq', (SELECT MAX(id) FROM health_data));
SELECT setval('news_id_seq', (SELECT MAX(id) FROM news));
SELECT setval('locations_id_seq', (SELECT MAX(id) FROM locations));


-- ─────────────────────────────────────────
-- Audit log retention (also in migrations/007_purge_expired_audit_log.sql)
-- ─────────────────────────────────────────
-- Entries are kept 12 months, as the privacy policy states. No role may DELETE
-- from audit_log, so the purge is a SECURITY DEFINER function with the period
-- fixed inside it, and only audit_writer may run it.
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
