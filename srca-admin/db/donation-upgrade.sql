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
