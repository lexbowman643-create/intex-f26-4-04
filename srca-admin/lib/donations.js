// Unified online donations — merged from two implementations.
//
// Provider: Stripe (Sandbox, via the Stripe SDK) with a clearly-labelled DEMO
// fallback so the whole flow runs and is testable before Stripe keys connect.
// Card details never touch SRCA's server (hosted Checkout), which keeps SRCA
// out of most card-security (PCI) obligations.
//
// Secrets: resolved at boot through lib/stripe-secrets.js (env first for local
// dev, otherwise AWS Secrets Manager via the EC2 instance role). The webhook
// signing secret is separate and used only for signature verification.
//
// Attribution: every successful donation can carry a shareable, opaque referral
// token (/donate?ref=<token>) plus referral-visit and share-action analytics.
// A share button click is a *sharing action initiated*, not proof a post was
// published — the dashboard labels them accurately.
'use strict';

const crypto = require('crypto');
const { query, transaction } = require('./db');
const { getStripeSecrets } = require('./stripe-secrets');

const DESIGNATIONS = {
  where_needed: 'Where it’s needed most',
  education: 'Education',
  basic_needs: 'Basic human needs',
  job_creation: 'Job creation',
};
const MIN_CENTS = 100;      // $1   (approved bound)
const MAX_CENTS = 1000000;  // $10,000 (approved bound; Calvin's draft used $25,000)
const REFERRAL_DAYS = 30;   // attribution window (approved)

let _stripe = null;         // Stripe SDK client once a key is present
let _provider = 'demo';
let _testMode = true;
let _webhookSecret = '';

/** Wire a Stripe client from resolved secrets; called at boot. */
async function configure() {
  const secrets = await getStripeSecrets();
  if (!secrets.secretKey) {
    _provider = 'demo'; _testMode = true; _stripe = null; _webhookSecret = '';
    return _provider;
  }
  const Stripe = require('stripe');
  _stripe = new Stripe(secrets.secretKey, { apiVersion: '2024-06-20' });
  _provider = 'stripe';
  _testMode = secrets.secretKey.startsWith('sk_test_') || secrets.secretKey.startsWith('rk_test_');
  _webhookSecret = secrets.webhookSecret || '';
  return _provider;
}
const isConfigured = () => !!_stripe;

// Presentation demo mode: a server-side-gated, fully simulated donation used
// ONLY for Daniel's presentations. It is switched on by the OPERATOR via the
// PRESENTATION_MODE=on environment property — never by a URL parameter or any
// client-side value — so ordinary public visitors cannot activate it. In this
// mode we bypass Stripe entirely, write no donor info against the form, create
// NO database donation record, and change no totals or analytics.
const presentationEnabled = () => process.env.PRESENTATION_MODE === 'on';

/**
 * Validate a presentation-demo amount. Accepts $0 or any positive amount up to
 * MAX_CENTS; used only when presentation mode is server-side enabled. Returns
 * { cents, ok:true } or { ok:false, errors:[...] }. Performs no DB or Stripe
 * work, so simulated donations never touch totals or analytics.
 */
function cleanPresentGift(body) {
  const raw = String(body.customAmount != null && body.customAmount !== '' ? body.customAmount : body.amount).trim();
  if (raw === '' || raw == null) return { ok: false, errors: ['Choose a demonstration amount (can be $0).'] };
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return { ok: false, errors: ['Enter a non-negative demonstration amount.'] };
  const cents = Math.round(n * 100);
  if (cents > MAX_CENTS) return { ok: false, errors: ['Keep the demonstration amount at or under $10,000.'] };
  return { ok: true, cents };
}

/** Clean the donate form, or { errors }. */
function cleanGift(body) {
  const dollars = Number(body.customAmount || body.amount);
  const cents = Math.round(dollars * 100);
  const gift = {
    cents,
    frequency: body.frequency === 'monthly' ? 'monthly' : 'one_time',
    designation: DESIGNATIONS[body.designation] ? body.designation : 'where_needed',
    phone: String(body.phone || '').trim().slice(0, 40) || null,
    ref: String(body.ref || '').trim().slice(0, 40) || null,
  };
  if (!Number.isFinite(dollars) || cents < MIN_CENTS) return { errors: ['Please choose an amount of at least $1.'] };
  if (cents > MAX_CENTS) return { errors: ['Donations are limited to $10,000 online. For a larger gift, please contact us to arrange it.'] };
  return { gift };
}

const label = gift => `Donation to SRCA: ${DESIGNATIONS[gift.designation]}${gift.frequency === 'monthly' ? ' (monthly)' : ''}`;

const baseUrl = req => (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

/**
 * Start a donation. Records it as pending (with any referral attribution), then
 * returns where to send the donor: Stripe Checkout, or the demo checkout.
 */
async function startCheckout(req, gift) {
  const token = crypto.randomBytes(18).toString('base64url');
  // Resolve an incoming opaque referral token to a donation_referrals row.
  let referralId = null;
  if (gift.ref) {
    const ref = await query(
      `SELECT referral_id FROM donation_referrals WHERE token = $1 AND created_at > NOW() - ($2::int || ' days')::interval`,
      [gift.ref, REFERRAL_DAYS],
    );
    if (ref.rows[0]) referralId = ref.rows[0].referral_id;
  }
  const inserted = await query(
    `INSERT INTO donations (provider, public_token, amount_cents, currency, frequency, designation, donor_phone, referral_id, is_test)
     VALUES ($1, $2, $3, 'usd', $4, $5, $6, $7, $8) RETURNING donation_id`,
    [_provider, token, gift.cents, gift.frequency, gift.designation, gift.phone, referralId, _testMode],
  );
  const id = inserted.rows[0].donation_id;
  if (_provider === 'demo') return { url: `/api/public/donations/demo/${token}` };

  const session = await _stripe.checkout.sessions.create({
    mode: gift.frequency === 'monthly' ? 'subscription' : 'payment',
    submit_type: gift.frequency === 'one_time' ? 'donate' : undefined,
    line_items: [{
      quantity: 1,
      price_data: {
        currency: 'usd',
        unit_amount: gift.cents,
        product_data: { name: label(gift) },
        ...(gift.frequency === 'monthly' ? { recurring: { interval: 'month' } } : {}),
      },
    }],
    metadata: { donation_id: String(id), ...(gift.ref ? { ref: gift.ref } : {}) },
    ...(gift.frequency === 'monthly' ? { subscription_data: { metadata: { donation_id: String(id) } } } : {
      client_reference_id: String(id),
    }),
    success_url: `${baseUrl(req)}/donate/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${baseUrl(req)}/donate?cancelled=1`,
  });
  await query('UPDATE donations SET provider_session_id = $2 WHERE donation_id = $1', [id, session.id]);
  return { url: session.url };
}

/** Link a paid donation to its CRM contact (creating a donor contact if new). */
async function linkContact(client, donationId, email, name) {
  if (!email) return;
  const clean = email.trim().toLowerCase();
  let contact = await client.query('SELECT contact_id FROM contacts WHERE email = $1', [clean]);
  if (!contact.rows[0]) {
    contact = await client.query(
      `INSERT INTO contacts (contact_type, full_name, email, status) VALUES ('donor', $1, $2, 'Partner/Donor') RETURNING contact_id`,
      [String(name || clean).slice(0, 120), clean],
    );
  }
  await client.query('UPDATE donations SET contact_id = $2 WHERE donation_id = $1', [donationId, contact.rows[0].contact_id]);
}

// Mark a donation paid, running on an EXISTING transaction client. Used by
// handleEvent so the idempotency claim and the state change commit together.
async function markPaidOnClient(client, { donationId, sessionId, paymentRef, subscriptionRef, email, name, amountCents }) {
  const found = await client.query(
    `UPDATE donations SET status = 'paid', paid_at = COALESCE(paid_at, NOW()), donor_email = COALESCE($3, donor_email), donor_name = COALESCE($4, donor_name),
       provider_payment_id = COALESCE($5, provider_payment_id), provider_subscription_id = COALESCE($6, provider_subscription_id),
       amount_cents = COALESCE($7, amount_cents)
     WHERE ($1::int IS NOT NULL AND donation_id = $1) OR ($2::text IS NOT NULL AND provider_session_id = $2)
     RETURNING donation_id`,
    [donationId || null, sessionId || null, email || null, name || null, paymentRef || null, subscriptionRef || null, amountCents || null],
  );
  const id = found.rows[0] && found.rows[0].donation_id;
  if (id) await linkContact(client, id, email, name);
  return id || null;
}

// Standalone wrapper (demo checkout path): runs in its own transaction.
async function markPaid(args) {
  return transaction(client => markPaidOnClient(client, args));
}

// ── Demo checkout (works before Stripe keys connect; nothing is charged) ─────

async function findByToken(token) {
  if (!/^[A-Za-z0-9_-]{20,}$/.test(String(token))) return null;
  const result = await query('SELECT * FROM donations WHERE public_token = $1', [token]);
  return result.rows[0] || null;
}

async function completeDemo(token, email, name) {
  const donation = await findByToken(token);
  if (!donation || donation.provider !== 'demo' || donation.status !== 'pending') return null;
  const subscriptionRef = donation.frequency === 'monthly' ? `demo-${token.slice(0, 12)}` : null;
  return markPaid({ donationId: donation.donation_id, email, name, subscriptionRef, paymentRef: `demo-${token.slice(0, 12)}` });
}

async function cancelDemo(token) {
  await query(`UPDATE donations SET status = 'cancelled' WHERE public_token = $1 AND provider = 'demo' AND status = 'pending'`, [token]);
}

// ── Stripe webhook ───────────────────────────────────────────────────────────

/** True once a Stripe client AND webhook signing secret are both present. */
function webhookConfigured() { return !!_stripe && !!_webhookSecret; }

/** Verify Stripe's raw-body signature using the Stripe SDK. Throws if invalid. */
function constructEvent(rawBody, header) {
  if (!_stripe || !_webhookSecret) throw new Error('Webhook not configured.');
  return _stripe.webhooks.constructEvent(rawBody, header, _webhookSecret);
}

/** Apply a verified Stripe event, atomically.
 *
 * The idempotency claim (donation_events row) and the donation state change
 * happen in ONE transaction. If any part fails, the transaction rolls back —
 * including the claim — so a Stripe retry re-applies cleanly. A duplicate
 * delivery (concurrent or retried) conflicts on the UNIQUE event_id and returns
 * 'duplicate' without touching the donation again.
 */
async function handleEvent(event) {
  return transaction(async client => {
    const first = await client.query(
      `INSERT INTO donation_events (event_id, event_type) VALUES ($1, $2)
       ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [event.id, event.type],
    );
    if (!first.rows.length) return 'duplicate'; // already claimed; nothing to do
    const obj = (event.data && event.data.object) || {};

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      if (obj.payment_status !== 'paid' && obj.payment_status !== 'no_payment_required') return 'awaiting payment';
      await markPaidOnClient(client, {
        donationId: Number((obj.metadata || {}).donation_id) || null,
        sessionId: obj.id,
        paymentRef: obj.payment_intent || null,
        subscriptionRef: obj.subscription || null,
        email: obj.customer_details && obj.customer_details.email,
        name: obj.customer_details && obj.customer_details.name,
        amountCents: obj.amount_total,
      });
      return 'paid';
    }
    if (event.type === 'checkout.session.async_payment_failed' || event.type === 'checkout.session.expired') {
      await client.query(
        `UPDATE donations SET status = $2 WHERE provider_session_id = $1 AND status = 'pending'`,
        [obj.id, event.type.endsWith('expired') ? 'cancelled' : 'failed'],
      );
      return 'closed';
    }
    if (event.type === 'invoice.paid') {
      if (obj.billing_reason !== 'subscription_cycle') return 'first invoice';
      const subscription = obj.subscription || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.subscription);
      const original = await client.query(
        `SELECT * FROM donations WHERE provider_subscription_id = $1 ORDER BY donation_id LIMIT 1`,
        [subscription],
      );
      const o = original.rows[0];
      if (!o) return 'unknown subscription';
      await client.query(
        `INSERT INTO donations (provider, public_token, amount_cents, currency, frequency, designation, donor_email, donor_name, contact_id,
           provider_payment_id, provider_subscription_id, status, paid_at, is_test, renewal_of)
         VALUES ('stripe', $1, $2, $3, 'monthly', $4, $5, $6, $7, $8, $9, 'paid', NOW(), $10, $11)`,
        [crypto.randomBytes(18).toString('base64url'), obj.amount_paid, obj.currency || 'usd', o.designation, o.donor_email, o.donor_name, o.contact_id, obj.id, subscription, o.is_test, o.donation_id],
      );
      return 'renewal';
    }
    if (event.type === 'charge.refunded') {
      await client.query(
        `UPDATE donations SET status = 'refunded' WHERE provider_payment_id = $1`,
        [obj.payment_intent],
      );
      return 'refunded';
    }
    return 'ignored';
  });
}

// ── Referral tokens// ── Referral tokens & analytics ──────────────────────────────────────────────

/** Give a successful donation a shareable referral token; returns the token. */
async function issueReferralToken(donationId) {
  const token = crypto.randomBytes(18).toString('base64url');
  const result = await query(
    `INSERT INTO donation_referrals (token, created_by_donation_id, created_at)
     VALUES ($1, $2, NOW()) ON CONFLICT DO NOTHING RETURNING referral_id`,
    [token, donationId],
  );
  return result && result.rows[0] ? token : null;
}

/** Record a referral visit when a visitor lands on /donate?ref=<token>. */
async function recordReferralVisit(token) {
  if (!token) return null;
  const result = await query(
    `INSERT INTO referral_visits (referral_id, visited_at)
     SELECT referral_id, NOW() FROM donation_referrals
     WHERE token = $1 AND created_at > NOW() - ($2::int || ' days')::interval`,
    [token.slice(0, 40), REFERRAL_DAYS],
  );
  return result && result.rows[0] ? result.rows[0].visit_id : null;
}

/** Mark a donation's celebration viewed exactly once (returns true on the first). */
async function markCelebrationViewed(donationId) {
  const claim = await query(
    `UPDATE donations SET success_viewed_at = NOW() WHERE donation_id = $1 AND success_viewed_at IS NULL RETURNING donation_id`,
    [donationId],
  );
  return !!claim.rows[0];
}

async function recentDonationBySession(sessionId) {
  const result = await query(
    `SELECT d.donation_id, d.amount_cents, d.status, d.success_viewed_at
     FROM donations d WHERE d.provider_session_id = $1 ORDER BY d.donation_id DESC LIMIT 1`,
    [sessionId],
  );
  return result.rows[0] || null;
}

// ── Admin ────────────────────────────────────────────────────────────────────

async function list({ status, test } = {}) {
  const result = await query(
    `SELECT d.*, c.full_name AS contact_name FROM donations d LEFT JOIN contacts c ON c.contact_id = d.contact_id
     WHERE ($1::text IS NULL OR d.status = $1) AND ($2::boolean IS NULL OR d.is_test = $2)
     ORDER BY d.created_at DESC LIMIT 500`,
    [status || null, test == null ? null : test],
  );
  return result.rows;
}

async function totals(test) {
  const result = await query(
    `SELECT COALESCE(SUM(amount_cents) FILTER (WHERE status = 'paid'), 0)::bigint AS all_time,
            COALESCE(SUM(amount_cents) FILTER (WHERE status = 'paid' AND paid_at >= date_trunc('month', NOW())), 0)::bigint AS this_month,
            COUNT(*) FILTER (WHERE status = 'paid')::int AS gifts,
            COUNT(DISTINCT provider_subscription_id) FILTER (WHERE status = 'paid' AND frequency = 'monthly')::int AS monthly_donors
     FROM donations WHERE is_test = $1`,
    [Boolean(test)],
  );
  return result.rows[0];
}

module.exports = {
  provider: () => _provider,
  testMode: () => _testMode,
  configure, isConfigured,
  DESIGNATIONS, cleanGift, cleanPresentGift, presentationEnabled, label, startCheckout,
  findByToken, completeDemo, cancelDemo,
  constructEvent, handleEvent, webhookConfigured,
  issueReferralToken, recordReferralVisit, markCelebrationViewed, recentDonationBySession,
  list, totals,
};
