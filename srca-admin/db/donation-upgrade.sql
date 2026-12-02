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
