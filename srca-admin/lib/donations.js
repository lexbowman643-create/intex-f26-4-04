// Online donations.
//
// Provider: Stripe Checkout (Stripe's own hosted payment page). Card details
// never touch SRCA's server, which keeps SRCA out of most card-security (PCI)
// obligations. No Stripe library is needed; the two calls below use fetch.
//
// Until Stripe keys are set, the site runs a DEMO provider: the Donate button
// opens a clearly labelled demo checkout (no card fields, nothing charged) so
// the whole flow can be shown and tested. Demo donations are marked is_test.
//
// To connect Stripe later (README → Donations), set environment properties:
//   STRIPE_SECRET_KEY      sk_test_… while testing, sk_live_… when SRCA goes live
//   STRIPE_WEBHOOK_SECRET  whsec_… from the webhook endpoint you add in Stripe
//   PUBLIC_BASE_URL        e.g. https://srca.4-04.is404.net (for return links)

const crypto = require('crypto');
const { query, transaction } = require('./db');

const SECRET = process.env.STRIPE_SECRET_KEY || '';
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || '';
const API = process.env.STRIPE_API_URL || 'https://api.stripe.com/v1'; // overridable only for tests

const provider = SECRET ? 'stripe' : 'demo';
const testMode = !SECRET || SECRET.startsWith('sk_test_') || SECRET.startsWith('rk_test_');

const DESIGNATIONS = {
  where_needed: 'Where it’s needed most',
  education: 'Education',
  basic_needs: 'Basic human needs',
  job_creation: 'Job creation',
};
const MIN_CENTS = 100; // $1
const MAX_CENTS = 2500000; // $25,000 online; larger gifts are arranged with staff

const baseUrl = req => (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

/** Clean the donate form, or { errors }. */
function cleanGift(body) {
  const dollars = Number(body.customAmount || body.amount);
  const cents = Math.round(dollars * 100);
  const gift = {
    cents,
    frequency: body.frequency === 'monthly' ? 'monthly' : 'one_time',
    designation: DESIGNATIONS[body.designation] ? body.designation : 'where_needed',
    phone: String(body.phone || '').trim().slice(0, 40) || null,
  };
  if (!Number.isFinite(dollars) || cents < MIN_CENTS) return { errors: ['Please choose an amount of at least $1.'] };
  if (cents > MAX_CENTS) return { errors: ['For gifts over $25,000, please contact us so we can arrange it with you.'] };
  return { gift };
}

const label = gift => `Donation to SRCA: ${DESIGNATIONS[gift.designation]}${gift.frequency === 'monthly' ? ' (monthly)' : ''}`;

/**
 * Start a donation. Records it as pending, then returns where to send the
 * donor: Stripe's checkout page, or the demo checkout.
 */
async function startCheckout(req, gift) {
  const token = crypto.randomBytes(18).toString('hex');
  const inserted = await query(
    `INSERT INTO donations (provider, public_token, amount_cents, currency, frequency, designation, donor_phone, is_test)
     VALUES ($1, $2, $3, 'usd', $4, $5, $6, $7) RETURNING donation_id`,
    [provider, token, gift.cents, gift.frequency, gift.designation, gift.phone, testMode],
  );
  const id = inserted.rows[0].donation_id;
  if (provider === 'demo') return { url: `/api/public/donations/demo/${token}` };

  const base = baseUrl(req);
  const params = new URLSearchParams({
    mode: gift.frequency === 'monthly' ? 'subscription' : 'payment',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(gift.cents),
    'line_items[0][price_data][product_data][name]': label(gift),
    success_url: `${base}/donate/thanks?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${base}/donate?cancelled=1`,
    client_reference_id: String(id),
    'metadata[donation_id]': String(id),
    'metadata[designation]': gift.designation,
  });
  if (gift.frequency === 'monthly') {
    params.set('line_items[0][price_data][recurring][interval]', 'month');
    params.set('subscription_data[metadata][donation_id]', String(id));
    params.set('subscription_data[metadata][designation]', gift.designation);
  } else {
    params.set('submit_type', 'donate');
  }
  const response = await fetch(`${API}/checkout/sessions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${SECRET}`, 'Content-Type': 'application/x-www-form-urlencoded', 'Idempotency-Key': `donation-${token}` },
    body: params,
  });
  const session = await response.json();
  if (!response.ok) throw new Error(`Stripe: ${(session.error && session.error.message) || response.status}`);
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

async function markPaid({ donationId, sessionId, paymentRef, subscriptionRef, email, name, amountCents }) {
  return transaction(async client => {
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
  });
}

// ── Demo checkout ───────────────────────────────────────────────────────────

async function findByToken(token) {
  if (!/^[0-9a-f]{36}$/.test(String(token))) return null;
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

// ── Stripe webhook ──────────────────────────────────────────────────────────

/** Verify Stripe's signature on the raw request body. Returns the event or null. */
function verifyWebhook(rawBody, header) {
  if (!WEBHOOK_SECRET || !header) return null;
  const parts = Object.fromEntries(String(header).split(',').map(kv => kv.split('=')).filter(p => p.length === 2).map(([k, v]) => [k, v]));
  const signatures = String(header).split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  const t = Number(parts.t);
  if (!t || !signatures.length || Math.abs(Date.now() / 1000 - t) > 300) return null; // 5-minute tolerance blocks replays
  const expected = crypto.createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${rawBody}`).digest('hex');
  const ok = signatures.some(sig => sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)));
  if (!ok) return null;
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

/** Apply a verified Stripe event. Each event is applied once, however often Stripe resends it. */
async function handleEvent(event) {
  const first = await query('INSERT INTO donation_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING event_id', [event.id, event.type]);
  if (!first.rows.length) return 'duplicate';
  const obj = (event.data && event.data.object) || {};

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    if (obj.payment_status !== 'paid' && obj.payment_status !== 'no_payment_required') return 'awaiting payment';
    await markPaid({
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
    await query(`UPDATE donations SET status = $2 WHERE provider_session_id = $1 AND status = 'pending'`, [obj.id, event.type.endsWith('expired') ? 'cancelled' : 'failed']);
    return 'closed';
  }
  if (event.type === 'invoice.paid') {
    // Monthly renewals (the first month is counted from checkout).
    if (obj.billing_reason !== 'subscription_cycle') return 'first invoice';
    const subscription = obj.subscription || (obj.parent && obj.parent.subscription_details && obj.parent.subscription_details.subscription);
    const original = await query('SELECT * FROM donations WHERE provider_subscription_id = $1 ORDER BY donation_id LIMIT 1', [subscription]);
    const o = original.rows[0];
    if (!o) return 'unknown subscription';
    await query(
      `INSERT INTO donations (provider, public_token, amount_cents, currency, frequency, designation, donor_email, donor_name, contact_id,
         provider_payment_id, provider_subscription_id, status, paid_at, is_test, renewal_of)
       VALUES ('stripe', $1, $2, $3, 'monthly', $4, $5, $6, $7, $8, $9, 'paid', NOW(), $10, $11)`,
      [crypto.randomBytes(18).toString('hex'), obj.amount_paid, obj.currency || 'usd', o.designation, o.donor_email, o.donor_name, o.contact_id, obj.id, subscription, o.is_test, o.donation_id],
    );
    return 'renewal';
  }
  if (event.type === 'charge.refunded') {
    await query(`UPDATE donations SET status = 'refunded' WHERE provider_payment_id = $1`, [obj.payment_intent]);
    return 'refunded';
  }
  return 'ignored';
}

// ── Admin ───────────────────────────────────────────────────────────────────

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

module.exports = { provider, testMode, DESIGNATIONS, cleanGift, startCheckout, findByToken, completeDemo, cancelDemo, verifyWebhook, handleEvent, list, totals, label };
