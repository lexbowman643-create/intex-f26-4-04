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

-- ═══ Admin screens (CRM, content, consent, donor updates, university board, settings) ═══

-- Settings the admin can change without a developer (email texts, AI on/off).
CREATE TABLE IF NOT EXISTS app_settings (
  setting_key   VARCHAR(60) PRIMARY KEY,
  setting_value TEXT NOT NULL,
  updated_by    INT REFERENCES staff_users (user_id),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
INSERT INTO app_settings (setting_key, setting_value) VALUES
  ('ai_enabled', 'on'),
  ('autoreply_subject', 'Thank you for contacting SRCA'),
  ('autoreply_body', E'Hi {name},\n\nThank you for reaching out to Solomon Rise & Care Association. A member of our team will reply within five business days.\n\nWarm regards,\nSRCA')
  ON CONFLICT (setting_key) DO NOTHING;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS latitude NUMERIC(9, 6);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS longitude NUMERIC(9, 6);
ALTER TABLE businesses ADD COLUMN IF NOT EXISTS description TEXT;

-- Projects (schools, water systems, shelters) for visit and people-served entries.
CREATE TABLE IF NOT EXISTS projects (
  project_id   SERIAL PRIMARY KEY,
  project_name VARCHAR(120) NOT NULL UNIQUE,
  pillar_id    INT NOT NULL REFERENCES pillars (pillar_id),
  province     VARCHAR(60),
  latitude     NUMERIC(9, 6),
  longitude    NUMERIC(9, 6),
  is_active    BOOLEAN NOT NULL DEFAULT TRUE
);

-- ── Lite CRM ────────────────────────────────────────────────────────────────
-- One contact per email address; each inquiry form submission is a separate
-- inquiry row, so repeat submitters are matched to one contact.
CREATE TABLE IF NOT EXISTS contacts (
  contact_id         SERIAL PRIMARY KEY,
  contact_type       VARCHAR(20) NOT NULL CHECK (contact_type IN ('donor', 'funder', 'university', 'business', 'volunteer', 'other')),
  full_name          VARCHAR(120) NOT NULL,
  email              VARCHAR(254) NOT NULL UNIQUE,           -- stored lowercase
  phone              VARCHAR(40),
  organization       VARCHAR(160),
  country            VARCHAR(80),
  status             VARCHAR(20) NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Contacted', 'In conversation', 'Partner/Donor', 'Closed')),
  owner_user_id      INT REFERENCES staff_users (user_id),
  newsletter_opt_in  BOOLEAN NOT NULL DEFAULT FALSE,
  contact_consent_at TIMESTAMPTZ,                            -- when they agreed to be contacted
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at        TIMESTAMPTZ                             -- archive instead of delete
);
CREATE INDEX IF NOT EXISTS contacts_status_owner ON contacts (status, owner_user_id);

CREATE TABLE IF NOT EXISTS contact_pillars (
  contact_id INT NOT NULL REFERENCES contacts (contact_id) ON DELETE CASCADE,
  pillar_id  INT NOT NULL REFERENCES pillars (pillar_id),
  PRIMARY KEY (contact_id, pillar_id)
);

-- Additional people at the same organization.
CREATE TABLE IF NOT EXISTS contact_people (
  person_id  SERIAL PRIMARY KEY,
  contact_id INT NOT NULL REFERENCES contacts (contact_id) ON DELETE CASCADE,
  full_name  VARCHAR(120) NOT NULL,
  email      VARCHAR(254),
  phone      VARCHAR(40),
  role_title VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS contact_notes (
  note_id        SERIAL PRIMARY KEY,
  contact_id     INT NOT NULL REFERENCES contacts (contact_id) ON DELETE CASCADE,
  author_user_id INT NOT NULL REFERENCES staff_users (user_id),
  body           TEXT NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS inquiries (
  inquiry_id         SERIAL PRIMARY KEY,
  contact_id         INT NOT NULL REFERENCES contacts (contact_id) ON DELETE CASCADE,
  inquiry_type       VARCHAR(20) NOT NULL CHECK (inquiry_type IN ('donor', 'funder', 'university', 'business', 'volunteer', 'other')),
  support_type       VARCHAR(60),
  giving_range       VARCHAR(60),
  university_program VARCHAR(160),
  interests          VARCHAR(300),                           -- pillars as the visitor ticked them
  message            TEXT NOT NULL,
  source_page        VARCHAR(200),
  received_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  first_response_at  TIMESTAMPTZ,                            -- set when staff send a reply
  is_spam            BOOLEAN NOT NULL DEFAULT FALSE,
  -- AI triage suggestion (staff can override; overrides are logged below)
  ai_type            VARCHAR(20),
  ai_pillar_id       INT REFERENCES pillars (pillar_id),
  ai_value           VARCHAR(10) CHECK (ai_value IN ('low', 'medium', 'high')),
  ai_spam            BOOLEAN,
  ai_owner_user_id   INT REFERENCES staff_users (user_id),
  ai_source          VARCHAR(10) CHECK (ai_source IN ('claude', 'rules')),
  ai_reason          TEXT
);
CREATE INDEX IF NOT EXISTS inquiries_unanswered ON inquiries (received_at) WHERE first_response_at IS NULL;

-- Every time staff change an AI suggestion: used to measure AI accuracy.
CREATE TABLE IF NOT EXISTS triage_overrides (
  override_id SERIAL PRIMARY KEY,
  inquiry_id  INT NOT NULL REFERENCES inquiries (inquiry_id) ON DELETE CASCADE,
  field_name  VARCHAR(20) NOT NULL CHECK (field_name IN ('type', 'pillar', 'spam', 'owner')),
  ai_value    VARCHAR(60),
  staff_value VARCHAR(60),
  user_id     INT NOT NULL REFERENCES staff_users (user_id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Every email the site sends (or would send), with its delivery status.
CREATE TABLE IF NOT EXISTS email_outbox (
  email_id   SERIAL PRIMARY KEY,
  kind       VARCHAR(20) NOT NULL CHECK (kind IN ('autoreply', 'notify', 'reply', 'other')),
  to_address VARCHAR(254) NOT NULL,
  subject    VARCHAR(200) NOT NULL,
  body       TEXT NOT NULL,
  inquiry_id INT REFERENCES inquiries (inquiry_id) ON DELETE SET NULL,
  status     VARCHAR(20) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'not_configured')),
  error      TEXT,
  created_by INT REFERENCES staff_users (user_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  sent_at    TIMESTAMPTZ
);

-- ── Site content (drafts, publishing, version history) ──────────────────────
CREATE TABLE IF NOT EXISTS content_items (
  item_id          SERIAL PRIMARY KEY,
  item_type        VARCHAR(20) NOT NULL CHECK (item_type IN ('page', 'pillar', 'business', 'story')),
  slug             VARCHAR(80) NOT NULL UNIQUE,
  pillar_id        INT REFERENCES pillars (pillar_id),
  business_id      INT REFERENCES businesses (business_id),
  -- Stories: who agreed to their story being published, and when.
  consent_person   VARCHAR(120),
  consent_guardian VARCHAR(120),                             -- required when the person is a child
  consent_given_at DATE,
  withdrawn_at     TIMESTAMPTZ,                              -- consent withdrawn: hidden from the public site
  withdrawn_by     INT REFERENCES staff_users (user_id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS content_versions (
  version_id   SERIAL PRIMARY KEY,
  item_id      INT NOT NULL REFERENCES content_items (item_id) ON DELETE CASCADE,
  title        VARCHAR(160) NOT NULL,
  summary      VARCHAR(400),
  body         TEXT NOT NULL,
  created_by   INT NOT NULL REFERENCES staff_users (user_id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_by INT REFERENCES staff_users (user_id),
  published_at TIMESTAMPTZ                                   -- NULL = draft
);
ALTER TABLE content_versions ADD COLUMN IF NOT EXISTS story_photo BYTEA;
ALTER TABLE content_versions ADD COLUMN IF NOT EXISTS story_photo_type TEXT;

CREATE INDEX IF NOT EXISTS content_versions_item ON content_versions (item_id, created_at DESC);

-- ── Donor updates drafted from approved field entries ───────────────────────
CREATE TABLE IF NOT EXISTS donor_updates (
  update_id    SERIAL PRIMARY KEY,
  period_start DATE NOT NULL,
  period_end   DATE NOT NULL,
  title        VARCHAR(160) NOT NULL,
  body         TEXT NOT NULL,                                -- figures cite entries as [entry 123]
  ai_source    VARCHAR(10) CHECK (ai_source IN ('claude', 'rules')),
  status       VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  created_by   INT NOT NULL REFERENCES staff_users (user_id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by  INT REFERENCES staff_users (user_id),
  approved_at  TIMESTAMPTZ,
  CHECK (period_end >= period_start)
);

-- ── University project board ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS university_problems (
  problem_id  SERIAL PRIMARY KEY,
  title       VARCHAR(160) NOT NULL,
  description TEXT NOT NULL,
  pillar_id   INT REFERENCES pillars (pillar_id),
  budget_usd  NUMERIC(12, 2) CHECK (budget_usd >= 0),
  status      VARCHAR(10) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS university_applications (
  application_id SERIAL PRIMARY KEY,
  problem_id     INT NOT NULL REFERENCES university_problems (problem_id),
  team_name      VARCHAR(120) NOT NULL,
  university     VARCHAR(160) NOT NULL,
  contact_name   VARCHAR(120) NOT NULL,
  contact_email  VARCHAR(254) NOT NULL,
  proposal       TEXT NOT NULL,
  requested_usd  NUMERIC(12, 2) CHECK (requested_usd >= 0),
  status         VARCHAR(10) NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected')),
  decided_by     INT REFERENCES staff_users (user_id),
  decided_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rubric_criteria (
  criterion_id   SERIAL PRIMARY KEY,
  criterion_name VARCHAR(80) NOT NULL UNIQUE,
  description    VARCHAR(300),
  max_points     INT NOT NULL CHECK (max_points > 0),
  sort_order     INT NOT NULL DEFAULT 0
);
INSERT INTO rubric_criteria (criterion_name, description, max_points, sort_order) VALUES
  ('Fit with the problem', 'Does the proposal solve the problem SRCA posted?', 5, 1),
  ('Feasibility', 'Realistic scope, timeline and budget for the team.', 5, 2),
  ('Local benefit', 'Lasting value for the community after the team leaves.', 5, 3),
  ('Team capability', 'Relevant skills and faculty support.', 5, 4)
  ON CONFLICT (criterion_name) DO NOTHING;

CREATE TABLE IF NOT EXISTS application_scores (
  application_id   INT NOT NULL REFERENCES university_applications (application_id) ON DELETE CASCADE,
  criterion_id     INT NOT NULL REFERENCES rubric_criteria (criterion_id),
  reviewer_user_id INT NOT NULL REFERENCES staff_users (user_id),
  points           INT NOT NULL CHECK (points >= 0),
  comment          VARCHAR(500),
  scored_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (application_id, criterion_id, reviewer_user_id)
);

CREATE TABLE IF NOT EXISTS milestones (
  milestone_id   SERIAL PRIMARY KEY,
  application_id INT NOT NULL REFERENCES university_applications (application_id) ON DELETE CASCADE,
  title          VARCHAR(160) NOT NULL,
  due_date       DATE,
  amount_usd     NUMERIC(12, 2) NOT NULL CHECK (amount_usd >= 0),
  status         VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'report_received', 'released')),
  report_text    TEXT,
  report_at      TIMESTAMPTZ,
  released_by    INT REFERENCES staff_users (user_id),
  released_at    TIMESTAMPTZ
);

ALTER TABLE entry_photos ADD COLUMN IF NOT EXISTS withdrawn_by INT REFERENCES staff_users (user_id);

-- ── Facebook sign-in for staff ──────────────────────────────────────────────
-- A staff member connects Facebook themselves; it never creates accounts.
CREATE TABLE IF NOT EXISTS staff_identities (
  identity_id      SERIAL PRIMARY KEY,
  user_id          INT NOT NULL REFERENCES staff_users (user_id) ON DELETE CASCADE,
  provider         VARCHAR(20) NOT NULL CHECK (provider IN ('facebook')),
  provider_user_id VARCHAR(64) NOT NULL,          -- Facebook's app-scoped user id
  display_name     VARCHAR(120),
  connected_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (provider, provider_user_id),            -- one staff account per Facebook account
  UNIQUE (user_id, provider)                      -- one Facebook account per staff account
);

-- Deletion requests Facebook sent us (Meta's data-deletion callback).
CREATE TABLE IF NOT EXISTS facebook_deletion_requests (
  confirmation_code VARCHAR(32) PRIMARY KEY,
  requested_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()   -- deletion happens immediately
);

-- ── Online donations (Stripe Checkout, or the demo provider until keys are set) ──
CREATE TABLE IF NOT EXISTS donations (
  donation_id              SERIAL PRIMARY KEY,
  provider                 VARCHAR(10) NOT NULL CHECK (provider IN ('stripe', 'demo')),
  public_token             VARCHAR(40) NOT NULL UNIQUE,      -- random; used in demo checkout links
  provider_session_id      VARCHAR(255) UNIQUE,              -- Stripe Checkout Session id
  provider_payment_id      VARCHAR(255),                     -- Stripe PaymentIntent / invoice id
  provider_subscription_id VARCHAR(255),                     -- monthly gifts
  amount_cents             INT NOT NULL CHECK (amount_cents > 0),
  currency                 CHAR(3) NOT NULL DEFAULT 'usd',
  frequency                VARCHAR(10) NOT NULL CHECK (frequency IN ('one_time', 'monthly')),
  designation              VARCHAR(20) NOT NULL CHECK (designation IN ('where_needed', 'education', 'basic_needs', 'job_creation')),
  donor_name               VARCHAR(120),
  donor_email              VARCHAR(254),
  donor_phone              VARCHAR(40),
  contact_id               INT REFERENCES contacts (contact_id) ON DELETE SET NULL,
  status                   VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed', 'cancelled', 'refunded')),
  is_test                  BOOLEAN NOT NULL DEFAULT TRUE,    -- demo or Stripe test mode: not real money
  renewal_of               INT REFERENCES donations (donation_id),
  created_at               TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  paid_at                  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS donations_status ON donations (is_test, status, paid_at);

-- Stripe webhook events already applied (Stripe may send an event more than once).
CREATE TABLE IF NOT EXISTS donation_events (
  event_id    VARCHAR(255) PRIMARY KEY,
  event_type  VARCHAR(80) NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
