-- Upgrade an existing INTEX database with the original auth and field tables.
-- Run verify-production.sql first, then rehearse on a restored backup.
-- Run the entire script in pgAdmin as srca_owner. If it errors, run ROLLBACK.
-- See production-upgrade.md.
BEGIN;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '5s';

DO $$ BEGIN
  IF current_user <> 'srca_owner' THEN
    RAISE EXCEPTION 'Run owner-defaults.sql as srca_owner before schema.sql';
  END IF;
END $$;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO srca_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO srca_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO srca_readonly;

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
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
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

-- Repair grants on existing application objects only.
GRANT SELECT ON TABLE
  pillars, roles, staff_users, audit_log,
  user_sessions, businesses, field_entries, entry_photos,
  photo_consents, entry_conflicts, app_settings, projects,
  contacts, contact_pillars, contact_people, contact_notes,
  inquiries, triage_overrides, email_outbox, content_items,
  content_versions, entry_workers, time_shifts, staff_identities,
  facebook_deletion_requests, donations, donation_events, donation_payments, donation_charge_refunds, donation_referrals, referral_visits, share_actions
  TO srca_readonly;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  pillars, roles, staff_users, user_sessions,
  businesses, field_entries, entry_photos, photo_consents,
  entry_conflicts, app_settings, projects, contacts,
  contact_pillars, contact_people, contact_notes, inquiries,
  triage_overrides, email_outbox, content_items, content_versions,
  entry_workers, time_shifts, staff_identities, facebook_deletion_requests,
  donations, donation_events, donation_payments, donation_charge_refunds, donation_referrals, referral_visits, share_actions
  TO srca_app;
GRANT SELECT, INSERT ON TABLE audit_log TO srca_app;
REVOKE UPDATE, DELETE ON TABLE audit_log FROM srca_app;
GRANT USAGE, SELECT ON SEQUENCE
  pillars_pillar_id_seq, staff_users_user_id_seq, audit_log_audit_id_seq, businesses_business_id_seq,
  field_entries_entry_id_seq, photo_consents_consent_id_seq, entry_conflicts_conflict_id_seq, projects_project_id_seq,
  contacts_contact_id_seq, contact_people_person_id_seq, contact_notes_note_id_seq, inquiries_inquiry_id_seq,
  triage_overrides_override_id_seq, email_outbox_email_id_seq, content_items_item_id_seq, content_versions_version_id_seq,
  time_shifts_shift_id_seq, staff_identities_identity_id_seq, donations_donation_id_seq,
  donation_referrals_referral_id_seq, referral_visits_visit_id_seq, share_actions_share_id_seq
  TO srca_app;

COMMIT;
