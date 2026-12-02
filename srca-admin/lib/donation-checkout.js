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
const { query } = require('./db');

const stripe = require('./stripe');
const { provider, testMode } = stripe;

const DESIGNATIONS = {
  where_needed: 'Where it’s needed most',
  education: 'Education',
  basic_needs: 'Basic human needs',
  job_creation: 'Job creation',
};
const MIN_CENTS = 100; // $1
const MAX_CENTS = 2500000; // $25,000 online; larger gifts are arranged with staff

const baseUrl = req => require('./origins').origin('public', req);

/** Clean the donate form, or { errors }. */
function cleanGift(body) {
  const dollars = Number(body.customAmount || body.amount);
  const cents = Math.round(dollars * 100);
  const gift = {
    cents,
    frequency: body.frequency === 'monthly' ? 'monthly' : 'one_time',
    designation: DESIGNATIONS[body.designation] ? body.designation : 'where_needed',
    ref: require('./donation-sharing').validToken(body.ref) ? body.ref : null,
  };
  if (!Number.isFinite(dollars) || cents < MIN_CENTS) return { errors: ['Please choose an amount of at least $1.'] };
  if (cents > MAX_CENTS) return { errors: ['For gifts over $25,000, please contact us so we can arrange it with you.'] };
  return { gift };
}

const label = gift => `Support SRCA in the Solomon Islands · ${DESIGNATIONS[gift.designation]}${gift.frequency === 'monthly' ? ' (monthly)' : ''}`;

/**
 * Start a donation. Records it as pending, then returns where to send the
 * donor: Stripe's checkout page, or the demo checkout.
 */
async function startCheckout(req, gift) {
  if (require('./donation-sharing').presentationEnabled()) throw new Error('Checkout is disabled during presentation mode');
  if (provider === 'unavailable') throw new Error('Both Stripe credentials are required before checkout');
  const token = crypto.randomBytes(18).toString('hex');
  const referralId = await require('./donation-sharing').resolveReferral(gift.ref);
  const inserted = await query(
    `INSERT INTO donations (provider, public_token, amount_cents, currency, frequency, designation, is_test, referral_id)
     VALUES ($1, $2, $3, 'usd', $4, $5, $6, $7) RETURNING donation_id`,
    [provider, token, gift.cents, gift.frequency, gift.designation, testMode, referralId],
  );
  const id = inserted.rows[0].donation_id;
  if (provider === 'demo') return { url: `/api/public/donations/demo/${token}` };

  const base = baseUrl(req);
  const params = new URLSearchParams({
    'payment_method_types[0]': 'card',
    'phone_number_collection[enabled]': 'false',
    mode: gift.frequency === 'monthly' ? 'subscription' : 'payment',
    'line_items[0][quantity]': '1',
    'line_items[0][price_data][currency]': 'usd',
    'line_items[0][price_data][unit_amount]': String(gift.cents),
    'line_items[0][price_data][product_data][name]': label(gift),
    'line_items[0][price_data][product_data][description]': 'Help families in the Solomon Islands through education, basic needs, and local livelihoods.',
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
    params.set('payment_intent_data[metadata][donation_id]', String(id));
  }
  const session = await stripe.request('/checkout/sessions', { method: 'POST', body: params, idempotencyKey: `donation-${token}` });
  if (!session.id || !session.url) throw new Error('Stripe returned an incomplete Checkout session');
  await query('UPDATE donations SET provider_session_id = $2 WHERE donation_id = $1', [id, session.id]);
  return { url: session.url };
}


module.exports = { provider, testMode, DESIGNATIONS, cleanGift, startCheckout, label };
