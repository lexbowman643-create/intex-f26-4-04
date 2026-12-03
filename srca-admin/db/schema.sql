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
  role_code  VARCHAR(20) PRIMARY KEY,          -- 'admin', 'editor' (Manager), 'field' (Staff)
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

ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS all_pillars BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE staff_users DROP CONSTRAINT IF EXISTS field_staff_have_pillar;
DO $$ BEGIN
  ALTER TABLE staff_users ADD CONSTRAINT staff_pillar_assignment CHECK (
    (role_code = 'field' AND ((pillar_id IS NOT NULL) <> all_pillars))
    OR (role_code <> 'field' AND pillar_id IS NULL AND NOT all_pillars)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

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
  ('admin', 'Admin'), ('editor', 'Manager'), ('field', 'Staff')
  ON CONFLICT (role_code) DO UPDATE SET role_label = EXCLUDED.role_label;

-- The read-only "viewer" (board) role was removed (Dec 1). Anyone who still has
-- it is switched off and moved to Manager, so nobody gains access by accident;
-- an admin can turn them back on from Staff accounts.
UPDATE staff_users SET role_code = 'editor', is_active = FALSE, updated_at = NOW() WHERE role_code = 'viewer';
DELETE FROM roles WHERE role_code = 'viewer';


-- ── Field app ───────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS businesses (
  business_id   SERIAL PRIMARY KEY,
  business_name VARCHAR(120) NOT NULL UNIQUE,
  pillar_id     INT NOT NULL REFERENCES pillars (pillar_id),
  province      VARCHAR(60),
  start_date    DATE,
  is_active     BOOLEAN NOT NULL DEFAULT TRUE
);

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
-- Mark the four exact fictional examples inserted by the previous schema.
UPDATE businesses b SET is_demo = TRUE FROM pillars p
WHERE p.pillar_id = b.pillar_id AND p.pillar_name = 'Job creation'
  AND (b.business_name, b.province) IN (
    ('Auki Poultry Co-op', 'Malaita'), ('Gizo Sewing Works', 'Western'),
    ('Honiara Coconut Oil', 'Guadalcanal'), ('Tulagi Boat Repair', 'Central')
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
INSERT INTO businesses (business_name, pillar_id, province, is_demo) VALUES
  ('Auki Poultry Co-op', 3, 'Malaita', TRUE), ('Gizo Sewing Works', 3, 'Western', TRUE),
  ('Honiara Coconut Oil', 3, 'Guadalcanal', TRUE), ('Tulagi Boat Repair', 3, 'Central', TRUE)
  ON CONFLICT (business_name) DO NOTHING;

-- The audit log is append-only for the app: it may add entries, never change or
-- remove them. (Skipped quietly if db/roles.sql hasn't been run, e.g. locally.)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    REVOKE UPDATE, DELETE ON audit_log FROM srca_app;
  END IF;
END $$;

-- ═══ Admin screens (CRM, content, consent, settings) ═══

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
  status             VARCHAR(20) NOT NULL DEFAULT 'New' CHECK (status IN ('New', 'Contacted', 'In conversation', 'Partner/Donor', 'Closed', 'Completed')),
  owner_user_id      INT REFERENCES staff_users (user_id),
  newsletter_opt_in  BOOLEAN NOT NULL DEFAULT FALSE,
  contact_consent_at TIMESTAMPTZ,                            -- when they agreed to be contacted
  newsletter_consent_at TIMESTAMPTZ,                         -- newsletter consent independent of an inquiry
  newsletter_confirmed_at TIMESTAMPTZ,
  newsletter_confirmation_token_hash CHAR(64),
  newsletter_confirmation_expires_at TIMESTAMPTZ,
  completed_at       TIMESTAMPTZ,                            -- when the inquiry was marked Completed
  completed_by_user_id INT REFERENCES staff_users (user_id), -- who marked it Completed
  completion_note    TEXT,                                   -- required note explaining the resolution
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  archived_at        TIMESTAMPTZ                             -- archive instead of delete
);
CREATE INDEX IF NOT EXISTS contacts_status_owner ON contacts (status, owner_user_id);
CREATE INDEX IF NOT EXISTS contacts_completed_at ON contacts (completed_at) WHERE completed_at IS NOT NULL;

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

-- ── Removed features (Dec 1) ────────────────────────────────────────────────
-- Donor updates were dropped. This deletes the old table on databases that
-- still have it.
DROP TABLE IF EXISTS donor_updates;

-- ── University project board (restored Dec 2) ───────────────────────────────
-- SRCA posts problems; student teams apply (public API, or staff add one from a
-- "University or student project" inquiry); applications are scored against a
-- rubric; approved teams are funded in milestones, released after a report.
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

-- Which inquiry an application came from, when staff added it from one.
ALTER TABLE university_applications ADD COLUMN IF NOT EXISTS inquiry_id INT REFERENCES inquiries (inquiry_id) ON DELETE SET NULL;

-- ── Who worked at the business, and their hours (Dec 1) ──────────────────────
-- A business report lists each employee (they are SRCA staff accounts with the
-- Staff role) and the hours they worked that month. The report's employees and
-- hours_worked columns are then the count and the sum of these rows, so the
-- dashboard and public results are drawn from named people. Reports made before
-- this keep the totals that were typed in.
CREATE TABLE IF NOT EXISTS entry_workers (
  entry_id INT NOT NULL REFERENCES field_entries (entry_id) ON DELETE CASCADE,
  user_id  INT NOT NULL REFERENCES staff_users (user_id),
  hours    NUMERIC(6, 2) NOT NULL CHECK (hours >= 0 AND hours <= 744),   -- 744 = hours in a 31-day month
  PRIMARY KEY (entry_id, user_id)
);
CREATE INDEX IF NOT EXISTS entry_workers_user ON entry_workers (user_id);

-- ── AI suggestions wait for a person (Dec 1) ─────────────────────────────────
-- AI (Gemini, or Claude) suggests each inquiry's type, pillar, owner and spam
-- flag, and drafts a first reply. Nothing changes and nothing is sent until a
-- staff member approves: ai_review and draft_status record that decision.
ALTER TABLE inquiries DROP CONSTRAINT IF EXISTS inquiries_ai_source_check;
ALTER TABLE inquiries ADD CONSTRAINT inquiries_ai_source_check CHECK (ai_source IN ('gemini', 'claude', 'rules'));
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS ai_review VARCHAR(10);
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS ai_reviewed_by INT REFERENCES staff_users (user_id);
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS ai_reviewed_at TIMESTAMPTZ;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS draft_subject VARCHAR(200);
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS draft_body TEXT;
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS draft_source VARCHAR(10);
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS draft_status VARCHAR(10);
ALTER TABLE inquiries ADD COLUMN IF NOT EXISTS draft_created_at TIMESTAMPTZ;
DO $$ BEGIN
  ALTER TABLE inquiries ADD CONSTRAINT inquiries_ai_review_check CHECK (ai_review IN ('pending', 'approved', 'dismissed'));
  ALTER TABLE inquiries ADD CONSTRAINT inquiries_draft_status_check CHECK (draft_status IN ('pending', 'sent', 'discarded'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
-- Suggestions made before this change were applied automatically: treat them as reviewed.
UPDATE inquiries SET ai_review = 'approved' WHERE ai_source IS NOT NULL AND ai_review IS NULL;

-- ── Time clock (Dec 1) ──────────────────────────────────────────────────────
-- Staff clock in and out at a business from the field app. Business reports
-- (hours_from = 'clock') take each person's hours for the month from here.
-- Phones can only add a shift and clock out of it; Managers and Admins correct
-- shifts on the Time clock screen (edited_by / edited_at, plus the audit log).
CREATE TABLE IF NOT EXISTS time_shifts (
  shift_id    SERIAL PRIMARY KEY,
  client_id   UUID NOT NULL UNIQUE,                 -- made by the phone; a resent shift is stored once
  user_id     INT NOT NULL REFERENCES staff_users (user_id),
  business_id INT NOT NULL REFERENCES businesses (business_id),
  clock_in    TIMESTAMPTZ NOT NULL,
  clock_out   TIMESTAMPTZ,                          -- NULL while they are still working
  source      VARCHAR(10) NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'manager')),
  edited_by   INT REFERENCES staff_users (user_id),
  edited_at   TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (clock_out IS NULL OR clock_out > clock_in)
);
CREATE INDEX IF NOT EXISTS time_shifts_business ON time_shifts (business_id, clock_in);
CREATE INDEX IF NOT EXISTS time_shifts_user ON time_shifts (user_id, clock_in);

-- Where a report's employees and hours came from: 'clock' (time clock),
-- 'people' (named people with typed hours) or 'typed' (totals typed in).
ALTER TABLE field_entries ADD COLUMN IF NOT EXISTS hours_from VARCHAR(10) NOT NULL DEFAULT 'typed';
DO $$ BEGIN
  ALTER TABLE field_entries ADD CONSTRAINT field_entries_hours_from CHECK (hours_from IN ('clock', 'people', 'typed'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
UPDATE field_entries e SET hours_from = 'people' WHERE hours_from = 'typed' AND EXISTS (SELECT 1 FROM entry_workers w WHERE w.entry_id = e.entry_id);

ALTER TABLE entry_photos ADD COLUMN IF NOT EXISTS withdrawn_by INT REFERENCES staff_users (user_id);

-- ── Facebook sign-in (removed Dec 2) ────────────────────────────────────────
-- Facebook sign-in was taken out. This deletes the connected Facebook ids and
-- names, and the deletion log, on databases that still have them.
DROP TABLE IF EXISTS staff_identities, facebook_deletion_requests;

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

-- Run as srca_owner on the existing database, inside one transaction.
-- Additive only. No webhook history or financial records are deleted.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS provider_invoice_id VARCHAR(255);
ALTER TABLE donations ADD COLUMN IF NOT EXISTS refunded_cents INT NOT NULL DEFAULT 0 CHECK (refunded_cents >= 0);
ALTER TABLE donations ADD COLUMN IF NOT EXISTS subscription_status VARCHAR(32);
ALTER TABLE donations ADD COLUMN IF NOT EXISTS subscription_event_created BIGINT NOT NULL DEFAULT 0;

-- Preserve the previous recorded full-refund balance until Stripe reconciliation.
UPDATE donations SET refunded_cents = amount_cents WHERE status = 'refunded' AND refunded_cents = 0;

-- Old renewals stored invoice IDs in the payment column. Preserve that identity
-- separately; reconcile from Stripe to obtain the actual PaymentIntent mapping.
UPDATE donations SET provider_invoice_id = provider_payment_id
WHERE provider = 'stripe' AND provider_payment_id LIKE 'in\_%' ESCAPE '\' AND provider_invoice_id IS NULL;
-- If legacy duplicate invoices exist this index deliberately fails: reconcile
-- them before retrying, rather than silently deleting monetary history.
CREATE UNIQUE INDEX IF NOT EXISTS donations_invoice_unique ON donations (provider_invoice_id)
WHERE provider_invoice_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS donation_payments (
  payment_id VARCHAR(255) PRIMARY KEY,
  donation_id INT NOT NULL REFERENCES donations(donation_id),
  amount_cents INT NOT NULL CHECK (amount_cents > 0)
);
CREATE INDEX IF NOT EXISTS donation_payments_donation ON donation_payments(donation_id);
CREATE TABLE IF NOT EXISTS donation_charge_refunds (
  charge_id VARCHAR(255) PRIMARY KEY,
  payment_id VARCHAR(255) NOT NULL REFERENCES donation_payments(payment_id),
  refunded_cents INT NOT NULL CHECK (refunded_cents >= 0)
);
CREATE INDEX IF NOT EXISTS donation_refunds_payment ON donation_charge_refunds(payment_id);



CREATE TABLE IF NOT EXISTS donation_referrals (
  referral_id SERIAL PRIMARY KEY,
  token       VARCHAR(40) NOT NULL UNIQUE,          -- random base64url, ~24 chars
  created_by_donation_id INT REFERENCES donations (donation_id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS donation_referrals_created_by ON donation_referrals (created_by_donation_id);

-- A visitor landing on /donate?ref=<token>. One row per landing (best-effort; a
-- share click or landing does not prove a social post was published).
CREATE TABLE IF NOT EXISTS referral_visits (
  visit_id    SERIAL PRIMARY KEY,
  referral_id INT NOT NULL REFERENCES donation_referrals (referral_id) ON DELETE CASCADE,
  visited_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS referral_visits_referral ON referral_visits (referral_id, visited_at DESC);

-- A donor sharing action (Facebook / Instagram / X / copy-link buttons).
-- Label these as actions initiated, not proof of published posts.
CREATE TABLE IF NOT EXISTS share_actions (
  share_id    SERIAL PRIMARY KEY,
  referral_id INT NOT NULL REFERENCES donation_referrals (referral_id) ON DELETE CASCADE,
  platform    VARCHAR(12) NOT NULL CHECK (platform IN ('facebook', 'instagram', 'x', 'copylink')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS share_actions_referral ON share_actions (referral_id, created_at DESC);

-- Referral attribution on a donation. Must come AFTER donation_referrals exists.
ALTER TABLE donations ADD COLUMN IF NOT EXISTS referral_id INT REFERENCES donation_referrals (referral_id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS donations_referral_id ON donations (referral_id);

-- Marks the celebration as shown (exactly once per donation).
ALTER TABLE donations ADD COLUMN IF NOT EXISTS success_viewed_at TIMESTAMPTZ;

-- One token per original donation, enforced across instances. Existing duplicate
-- source rows fail safely; preserve them for reviewed reconciliation, never delete.
CREATE UNIQUE INDEX IF NOT EXISTS donation_referrals_source_unique
  ON donation_referrals(created_by_donation_id) WHERE created_by_donation_id IS NOT NULL;

-- Existing referral ownership can be classified from its source donation.
ALTER TABLE donation_referrals ADD COLUMN IF NOT EXISTS is_test BOOLEAN;
UPDATE donation_referrals r SET is_test = COALESCE(
  (SELECT d.is_test FROM donations d WHERE d.donation_id = r.created_by_donation_id), TRUE)
WHERE r.is_test IS NULL;
ALTER TABLE donation_referrals ALTER COLUMN is_test SET DEFAULT TRUE;
ALTER TABLE donation_referrals ALTER COLUMN is_test SET NOT NULL;
-- Legacy anonymous activity has no reliable execution-mode provenance. Keep it
-- out of real reporting; new activity gets its mode exclusively from the server.
ALTER TABLE referral_visits ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE share_actions ADD COLUMN IF NOT EXISTS is_test BOOLEAN NOT NULL DEFAULT TRUE;

-- ── Newsletter (Dec 2) ──────────────────────────────────────────────────────
-- AI drafts an issue from approved field entries and published stories; a
-- Manager or Admin edits and approves it; an Admin sends it to contacts who
-- opted in. Figures cite their source as [entry N] until it is sent.
CREATE TABLE IF NOT EXISTS newsletter_issues (
  issue_id     SERIAL PRIMARY KEY,
  period_start DATE NOT NULL,
  period_end   DATE NOT NULL,
  title        VARCHAR(160) NOT NULL,
  body         TEXT NOT NULL,
  ai_source    VARCHAR(10) NOT NULL CHECK (ai_source IN ('gemini', 'claude', 'rules')),
  status       VARCHAR(10) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'sending', 'sent')),
  created_by   INT NOT NULL REFERENCES staff_users (user_id),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_by  INT REFERENCES staff_users (user_id),
  approved_at  TIMESTAMPTZ,
  sent_by      INT REFERENCES staff_users (user_id),
  sent_at      TIMESTAMPTZ,
  CHECK (period_end >= period_start)
);

-- One row per subscriber per issue: nobody gets an issue twice, and a send
-- that was interrupted can carry on where it stopped.
CREATE TABLE IF NOT EXISTS newsletter_deliveries (
  issue_id   INT NOT NULL REFERENCES newsletter_issues (issue_id) ON DELETE CASCADE,
  contact_id INT NOT NULL REFERENCES contacts (contact_id) ON DELETE CASCADE,
  status     VARCHAR(20) NOT NULL CHECK (status IN ('sent', 'failed', 'not_configured')),
  sent_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (issue_id, contact_id)
);

ALTER TABLE contacts ADD COLUMN IF NOT EXISTS newsletter_unsubscribed_at TIMESTAMPTZ;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS newsletter_consent_at TIMESTAMPTZ;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS newsletter_confirmed_at TIMESTAMPTZ;
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS newsletter_confirmation_token_hash CHAR(64);
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS newsletter_confirmation_expires_at TIMESTAMPTZ;
-- Existing explicit opt-ins remain subscribed; preserve the best available consent date.
UPDATE contacts SET newsletter_consent_at = COALESCE(newsletter_consent_at, contact_consent_at, created_at),
  newsletter_confirmed_at = COALESCE(newsletter_confirmed_at, contact_consent_at, created_at)
WHERE newsletter_opt_in;
