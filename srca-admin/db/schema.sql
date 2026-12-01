-- SRCA admin site: tables owned by the admin/auth feature.
-- PostgreSQL 15+. Run with:  npm run db:setup  (as srca_owner; see db/roles.sql)
-- With psql, run owner-defaults.sql as srca_owner before this file.
-- Safe to run again: everything uses IF NOT EXISTS / ON CONFLICT.
--
-- 3NF notes: role labels and pillar names live in their own lookup tables, so
-- each fact is stored once. Permissions are defined in lib/permissions.js
-- (see the comment there for why they are code, not rows).

CREATE TABLE IF NOT EXISTS pillars (
  pillar_id   SERIAL PRIMARY KEY,
  pillar_name VARCHAR(60) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS roles (
  role_code  VARCHAR(20) PRIMARY KEY,          -- 'admin', 'editor', 'field', 'viewer'
  role_label VARCHAR(40) NOT NULL
);

CREATE TABLE IF NOT EXISTS staff_users (
  user_id              SERIAL PRIMARY KEY,
  email                VARCHAR(254) NOT NULL UNIQUE,   -- stored lowercase
  full_name            VARCHAR(120) NOT NULL,
  role_code            VARCHAR(20) NOT NULL REFERENCES roles (role_code),
  pillar_id            INT REFERENCES pillars (pillar_id),
  password_hash        TEXT NOT NULL,                  -- scrypt$salt$hash, never the password
  must_change_password BOOLEAN NOT NULL DEFAULT TRUE,
  mfa_secret           TEXT,                           -- TOTP secret; NULL until set up
  mfa_enabled          BOOLEAN NOT NULL DEFAULT FALSE,
  mfa_last_counter     BIGINT NOT NULL DEFAULT -1,     -- blocks reuse of a code
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,  -- deactivate instead of delete
  last_login_at        TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Field staff must have a pillar; everyone else covers all pillars.
  CONSTRAINT field_staff_have_pillar CHECK ((role_code = 'field') = (pillar_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS audit_log (
  audit_id    BIGSERIAL PRIMARY KEY,
  user_id     INT REFERENCES staff_users (user_id),   -- NULL for failed sign-ins by unknown emails
  action      VARCHAR(60) NOT NULL,                   -- e.g. 'user.create', 'crm.export'
  entity_type VARCHAR(40),
  entity_id   VARCHAR(40),
  details     JSONB NOT NULL DEFAULT '{}',
  ip_address  INET,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_log_created_at ON audit_log (created_at DESC);

-- Sessions table used by connect-pg-simple (the app also creates it if missing).
CREATE TABLE IF NOT EXISTS user_sessions (
  sid    VARCHAR NOT NULL PRIMARY KEY,
  sess   JSON NOT NULL,
  expire TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS user_sessions_expire ON user_sessions (expire);

INSERT INTO pillars (pillar_name) VALUES ('Education'), ('Basic human needs'), ('Job creation')
  ON CONFLICT (pillar_name) DO NOTHING;

INSERT INTO roles (role_code, role_label) VALUES
  ('admin', 'Admin'), ('editor', 'Editor'), ('field', 'Field staff'), ('viewer', 'Viewer')
  ON CONFLICT (role_code) DO NOTHING;


-- ── Field app ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS businesses (
  business_id   SERIAL PRIMARY KEY,
  business_name VARCHAR(120) NOT NULL UNIQUE,
  pillar_id     INT NOT NULL REFERENCES pillars (pillar_id),
  province      VARCHAR(60),
  start_date    DATE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS field_entries (
  entry_id            SERIAL PRIMARY KEY,
  client_id           UUID NOT NULL UNIQUE,          -- made by the phone; UNIQUE is what prevents duplicates
  entry_type          VARCHAR(30) NOT NULL CHECK (entry_type IN ('visit', 'people_served', 'business_metrics', 'story')),
  pillar_id           INT NOT NULL REFERENCES pillars (pillar_id),
  business_id         INT REFERENCES businesses (business_id),
  entry_date          DATE NOT NULL,
  period_month        DATE,                          -- first day of the month the metrics cover
  latitude            NUMERIC(9, 6),                 -- NULL when the phone couldn't get a GPS fix
  longitude           NUMERIC(9, 6),
  gps_accuracy_m      INT,
  people_served       INT CHECK (people_served >= 0),
  employees           INT CHECK (employees >= 0),
  hours_worked        NUMERIC(10, 2) CHECK (hours_worked >= 0),
  monthly_revenue_sbd NUMERIC(14, 2) CHECK (monthly_revenue_sbd >= 0), -- Solomon Islands dollars
  note                TEXT,
  recorded_by         INT NOT NULL REFERENCES staff_users (user_id),
  recorded_at         TIMESTAMPTZ NOT NULL,          -- when it was saved on the phone
  synced_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  version             INT NOT NULL DEFAULT 1,        -- +1 on every change; used to detect conflicts
  last_change_id      UUID NOT NULL,                 -- makes a re-sent change harmless
  review_status       VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved', 'rejected')),
  review_note         TEXT,
  reviewed_by         INT REFERENCES staff_users (user_id),
  reviewed_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS field_entries_review ON field_entries (review_status, pillar_id);
CREATE INDEX IF NOT EXISTS field_entries_recorded_by ON field_entries (recorded_by);

CREATE TABLE IF NOT EXISTS entry_photos (
  photo_id        UUID PRIMARY KEY,                  -- made by the phone
  entry_id        INT NOT NULL REFERENCES field_entries (entry_id) ON DELETE CASCADE,
  byte_size       INT NOT NULL CHECK (byte_size > 0),
  people_shown    BOOLEAN NOT NULL,
  upload_complete BOOLEAN NOT NULL DEFAULT FALSE,
  withdrawn_at    TIMESTAMPTZ,                       -- consent withdrawn: hidden from the public site
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS photo_consents (
  consent_id    SERIAL PRIMARY KEY,
  photo_id      UUID NOT NULL REFERENCES entry_photos (photo_id) ON DELETE CASCADE,
  person_name   VARCHAR(120) NOT NULL,
  is_child      BOOLEAN NOT NULL DEFAULT FALSE,
  guardian_name VARCHAR(120),
  recorded_by   INT NOT NULL REFERENCES staff_users (user_id),
  recorded_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT child_needs_guardian CHECK (NOT is_child OR guardian_name IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS entry_conflicts (
  conflict_id    SERIAL PRIMARY KEY,
  entry_id       INT NOT NULL REFERENCES field_entries (entry_id) ON DELETE CASCADE,
  incoming       JSONB NOT NULL,                     -- the version that lost the race, kept in full
  incoming_by    INT NOT NULL REFERENCES staff_users (user_id),
  base_version   INT NOT NULL,
  server_version INT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at    TIMESTAMPTZ,
  resolved_by    INT REFERENCES staff_users (user_id),
  resolution     VARCHAR(10) CHECK (resolution IN ('device', 'server'))
);

-- Sample businesses for testing (invented). Replace with SRCA's real list.
INSERT INTO businesses (business_name, pillar_id, province) VALUES
  ('Auki Poultry Co-op', 3, 'Malaita'), ('Gizo Sewing Works', 3, 'Western'),
  ('Honiara Coconut Oil', 3, 'Guadalcanal'), ('Tulagi Boat Repair', 3, 'Central')
  ON CONFLICT (business_name) DO NOTHING;

-- The audit log is append-only for the app: it may add entries, never change or
-- remove them. (Skipped quietly if db/roles.sql hasn't been run, e.g. locally.)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    REVOKE UPDATE, DELETE ON audit_log FROM srca_app;
  END IF;
END $$;
