const crypto = require('crypto');
const { query, transaction } = require('./db');
const checkout = require('./donation-checkout');
const stripe = require('./stripe');

/** Verify Stripe's signature on the raw request body. Returns the event or null. */
function verifyWebhook(rawBody, header) {
  if (!stripe.WEBHOOK_SECRET || !header) return null;
  const parts = Object.fromEntries(String(header).split(',').map(kv => kv.split('=')).filter(p => p.length === 2).map(([k, v]) => [k, v]));
  const signatures = String(header).split(',').filter(p => p.startsWith('v1=')).map(p => p.slice(3));
  const t = Number(parts.t);
  if (!t || !signatures.length || Math.abs(Date.now() / 1000 - t) > 300) return null; // 5-minute tolerance blocks replays
  const expected = crypto.createHmac('sha256', stripe.WEBHOOK_SECRET).update(`${t}.${rawBody}`).digest('hex');
  const ok = signatures.some(sig => /^[a-f0-9]{64}$/i.test(sig) && crypto.timingSafeEqual(Buffer.from(sig.toLowerCase()), Buffer.from(expected)));
  if (!ok) return null;
  try {
    return JSON.parse(rawBody);
  } catch {
    return null;
  }
}

async function linkContact(client, donation, email, name) {
  if (!email) return;
  const clean = String(email).trim().toLowerCase().slice(0, 254);
  const result = await client.query(
    `INSERT INTO contacts (contact_type, full_name, email, status) VALUES ('donor', $1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email RETURNING contact_id`,
    [String(name || clean).slice(0, 120), clean, donation.is_test ? 'New' : 'Partner/Donor'],
  );
  await client.query('UPDATE donations SET contact_id = $2 WHERE donation_id = $1', [donation.donation_id, result.rows[0].contact_id]);
}

async function addPayments(client, donation, payments) {
  for (const payment of payments) {
    const result = await client.query(
      `INSERT INTO donation_payments (payment_id, donation_id, amount_cents) VALUES ($1, $2, $3)
       ON CONFLICT (payment_id) DO UPDATE SET amount_cents = EXCLUDED.amount_cents
       WHERE donation_payments.donation_id = EXCLUDED.donation_id RETURNING payment_id`,
      [payment.paymentId, donation.donation_id, payment.amount],
    );
    if (!result.rows.length) throw new Error('Payment already belongs to another donation');
  }
}

async function paid(client, donation, { amount, email, name, paymentId, paidAt }) {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid paid amount');
  const result = await client.query(
    `UPDATE donations SET amount_cents = $2,
       status = CASE WHEN refunded_cents >= $2 THEN 'refunded' ELSE 'paid' END,
       paid_at = COALESCE(paid_at, $3, NOW()), donor_email = COALESCE($4, donor_email),
       donor_name = COALESCE($5, donor_name), provider_payment_id = COALESCE($6, provider_payment_id)
     WHERE donation_id = $1 RETURNING *`,
    [donation.donation_id, amount, paidAt || null, email || null, name || null, paymentId || null],
  );
  const row = result.rows[0];
  await linkContact(client, row, row.donor_email, row.donor_name);
  return row;
}

async function findByToken(token) {
  if (!/^[0-9a-f]{36}$/.test(String(token))) return null;
  return (await query('SELECT * FROM donations WHERE public_token = $1', [token])).rows[0] || null;
}
async function completeDemo(token, email, name) {
  return transaction(async client => {
    const donation = (await client.query("SELECT * FROM donations WHERE public_token = $1 AND provider = 'demo' AND status = 'pending' FOR UPDATE", [token])).rows[0];
    if (!donation) return null;
    await paid(client, donation, { amount: donation.amount_cents, email, name, paymentId: `demo-${token}` });
    return donation.donation_id;
  });
}
async function cancelDemo(token) {
  await query("UPDATE donations SET status = 'cancelled' WHERE public_token = $1 AND provider = 'demo' AND status = 'pending'", [token]);
}

// Network enrichment happens before acquiring SQL locks. No event is acknowledged
// until all persistence (including the event ID and CRM link) commits together.
async function prepare(event) {
  const obj = event.data?.object || {};
  const info = { obj };
  if (['invoice.paid', 'invoice.payment_failed'].includes(event.type)) {
    info.subscription = stripe.id(obj.subscription || obj.parent?.subscription_details?.subscription);
    if (!info.subscription) return info;
    info.metadata = obj.parent?.subscription_details?.metadata || obj.subscription_details?.metadata || {};
    if (!info.metadata.donation_id) {
      const subscription = await stripe.request(`/subscriptions/${encodeURIComponent(info.subscription)}`);
      info.metadata = subscription.metadata || {};
    }
    if (event.type === 'invoice.paid' && obj.amount_paid > 0) info.payments = await stripe.invoicePayments(obj);
  }
  return info;
}

async function rootForInvoice(client, info, test) {
  const donationId = Number(info.metadata?.donation_id) || null;
  const result = await client.query(
    `SELECT * FROM donations WHERE provider = 'stripe' AND is_test = $3 AND renewal_of IS NULL
     AND (provider_subscription_id = $1 OR donation_id = $2) ORDER BY donation_id FOR UPDATE`,
    [info.subscription, donationId, test],
  );
  if (result.rows.length > 1) throw new Error('Ambiguous subscription donation');
  if (!result.rows.length && donationId) throw new Error('Donation not available yet; retry invoice');
  const root = result.rows[0];
  if (root && root.frequency !== 'monthly') throw new Error('Invoice linked to a non-recurring donation');
  if (root?.provider_subscription_id && root.provider_subscription_id !== info.subscription) throw new Error('Subscription mismatch');
  return root;
}

async function applyInvoice(client, event, info) {
  const invoice = info.obj;
  if (!info.subscription) return 'unrelated invoice';
  const root = await rootForInvoice(client, info, !event.livemode);
  if (!root) return 'unrelated subscription';
  await client.query('UPDATE donations SET provider_subscription_id = $2 WHERE donation_id = $1', [root.donation_id, info.subscription]);
  if (event.type === 'invoice.paid' && invoice.amount_paid === 0) return 'zero-value invoice';
  let donation = (await client.query('SELECT * FROM donations WHERE provider_invoice_id = $1 FOR UPDATE', [invoice.id])).rows[0];
  // An older instance may have written a renewal after the additive migration.
  // Recover its invoice identity instead of inserting a second financial record.
  if (!donation) {
    const legacy = await client.query(
      "SELECT * FROM donations WHERE provider = 'stripe' AND provider_invoice_id IS NULL AND provider_payment_id = $1 FOR UPDATE", [invoice.id]);
    if (legacy.rows.length > 1) throw new Error('Duplicate legacy invoice; manual reconciliation required');
    if (legacy.rows.length) donation = (await client.query(
      'UPDATE donations SET provider_invoice_id = $2 WHERE donation_id = $1 RETURNING *', [legacy.rows[0].donation_id, invoice.id])).rows[0];
  }
  if (!donation && invoice.billing_reason === 'subscription_create') {
    if (root.provider_invoice_id && root.provider_invoice_id !== invoice.id) throw new Error('Initial invoice mismatch');
    donation = (await client.query('UPDATE donations SET provider_invoice_id = $2 WHERE donation_id = $1 RETURNING *', [root.donation_id, invoice.id])).rows[0];
  }
  if (!donation) {
    donation = (await client.query(
      `INSERT INTO donations (provider, public_token, provider_invoice_id, provider_subscription_id,
         amount_cents, currency, frequency, designation, donor_email, donor_name, contact_id, is_test, renewal_of, referral_id)
       VALUES ('stripe', $1, $2, $3, $4, $5, 'monthly', $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [crypto.randomBytes(18).toString('hex'), invoice.id, info.subscription,
        invoice.amount_paid || invoice.amount_due, invoice.currency, root.designation,
        invoice.customer_email || root.donor_email, invoice.customer_name || root.donor_name,
        root.contact_id, root.is_test, root.donation_id, root.referral_id],
    )).rows[0];
  }
  if (donation.is_test !== !event.livemode || donation.provider_subscription_id !== info.subscription) throw new Error('Invoice ownership mismatch');
  if (invoice.currency !== donation.currency) throw new Error('Invoice currency mismatch');
  if (event.type === 'invoice.payment_failed') {
    await client.query("UPDATE donations SET status = 'failed' WHERE donation_id = $1 AND paid_at IS NULL", [donation.donation_id]);
    return 'invoice failed';
  }
  await addPayments(client, donation, info.payments || []);
  await paid(client, donation, { amount: invoice.amount_paid,
    email: invoice.customer_email, name: invoice.customer_name,
    paymentId: info.payments?.[0]?.paymentId,
    paidAt: new Date((invoice.status_transitions?.paid_at || event.created) * 1000) });
  return donation.renewal_of ? 'renewal' : 'initial invoice';
}

async function applyCheckout(client, event, obj) {
  const donationId = Number(obj.metadata?.donation_id || obj.client_reference_id) || null;
  const result = await client.query(
    `SELECT * FROM donations WHERE provider = 'stripe' AND is_test = $3
     AND (donation_id = $1 OR provider_session_id = $2) FOR UPDATE`, [donationId, obj.id, !event.livemode],
  );
  if (!result.rows.length) {
    if (donationId) throw new Error('Checkout donation not available; retry');
    return 'unrelated checkout';
  }
  if (result.rows.length !== 1) throw new Error('Ambiguous Checkout donation');
  const donation = result.rows[0];
  if (donation.provider_session_id && donation.provider_session_id !== obj.id) throw new Error('Checkout session mismatch');
  await client.query(
    `UPDATE donations SET provider_session_id = $2, provider_subscription_id = COALESCE($3, provider_subscription_id),
       donor_email = COALESCE($4, donor_email), donor_name = COALESCE($5, donor_name)
     WHERE donation_id = $1`,
    [donation.donation_id, obj.id, stripe.id(obj.subscription), obj.customer_details?.email || null, obj.customer_details?.name || null],
  );
  if (['checkout.session.expired', 'checkout.session.async_payment_failed'].includes(event.type)) {
    await client.query("UPDATE donations SET status = $2 WHERE donation_id = $1 AND status = 'pending'", [donation.donation_id, event.type.endsWith('expired') ? 'cancelled' : 'failed']);
    return 'closed';
  }
  // Initial and subsequent monthly payments are BOTH booked by invoice.paid.
  // This avoids double-counting when invoice and Checkout events race.
  if (donation.frequency === 'monthly') return 'subscription linked';
  if (obj.payment_status !== 'paid') return 'awaiting payment';
  if (obj.amount_total !== donation.amount_cents || obj.currency !== donation.currency) throw new Error('Checkout amount/currency mismatch');
  const paymentId = stripe.id(obj.payment_intent);
  if (!paymentId) throw new Error('Checkout PaymentIntent not available');
  await addPayments(client, donation, [{ paymentId, amount: obj.amount_total }]);
  await paid(client, donation, { amount: obj.amount_total, paymentId,
    email: obj.customer_details?.email, name: obj.customer_details?.name, paidAt: new Date(event.created * 1000) });
  return 'paid';
}

async function applyRefund(client, event, charge) {
  const paymentId = stripe.id(charge.payment_intent);
  if (!paymentId) return 'unrelated charge';
  // Legacy one-time donations can be linked without replaying old Checkout events.
  let payment = (await client.query('SELECT * FROM donation_payments WHERE payment_id = $1', [paymentId])).rows[0];
  if (!payment) {
    const legacy = (await client.query("SELECT * FROM donations WHERE provider = 'stripe' AND provider_payment_id = $1 AND is_test = $2 FOR UPDATE", [paymentId, !event.livemode])).rows[0];
    if (legacy) { await addPayments(client, legacy, [{ paymentId, amount: charge.amount }]); payment = { donation_id: legacy.donation_id }; }
  }
  // Refund may be delivered before Checkout/invoice: retry rather than lose it.
  if (!payment) throw new Error('Refund payment mapping not available; replay after payment event');
  const donation = (await client.query('SELECT * FROM donations WHERE donation_id = $1 FOR UPDATE', [payment.donation_id])).rows[0];
  if (donation.is_test !== !event.livemode || donation.currency !== charge.currency) throw new Error('Refund mode/currency mismatch');
  if (!Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded < 0 || charge.amount_refunded > charge.amount) throw new Error('Invalid refund amount');
  // Stripe reports a cumulative charge amount. GREATEST makes out-of-order and
  // duplicate events harmless; each charge contributes to the total only once.
  await client.query(
    `INSERT INTO donation_charge_refunds (charge_id, payment_id, refunded_cents) VALUES ($1, $2, $3)
     ON CONFLICT (charge_id) DO UPDATE SET refunded_cents = GREATEST(donation_charge_refunds.refunded_cents, EXCLUDED.refunded_cents)`,
    [charge.id, paymentId, charge.amount_refunded],
  );
  await client.query(
    `UPDATE donations SET refunded_cents = LEAST(amount_cents, r.total),
       status = CASE WHEN r.total >= amount_cents THEN 'refunded' WHEN paid_at IS NOT NULL THEN 'paid' ELSE status END
     FROM (SELECT COALESCE(SUM(r.refunded_cents), 0)::int AS total FROM donation_charge_refunds r
       JOIN donation_payments p ON p.payment_id = r.payment_id WHERE p.donation_id = $1) r
     WHERE donation_id = $1`, [donation.donation_id],
  );
  return 'refund recorded';
}

async function handleEvent(event) {
  if (!event || typeof event.id !== 'string' || typeof event.type !== 'string' || typeof event.livemode !== 'boolean' || !Number.isFinite(event.created)) throw new Error('Invalid Stripe event');
  if (event.livemode !== !stripe.testMode) throw new Error('Stripe webhook mode mismatch');
  // A committed duplicate needs no provider API calls, even during an outage.
  if ((await query('SELECT event_id FROM donation_events WHERE event_id = $1', [event.id])).rows.length) return 'duplicate';
  const info = await prepare(event);
  return transaction(async client => {
    const first = await client.query('INSERT INTO donation_events (event_id, event_type) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING event_id', [event.id, event.type]);
    if (!first.rows.length) return 'duplicate';
    if (['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired'].includes(event.type)) return applyCheckout(client, event, info.obj);
    if (['invoice.paid', 'invoice.payment_failed'].includes(event.type)) return applyInvoice(client, event, info);
    if (event.type === 'charge.refunded') return applyRefund(client, event, info.obj);
    if (['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'].includes(event.type)) {
      const subscription = info.obj;
      await client.query(
        `UPDATE donations SET provider_subscription_id = $1, subscription_status = $2, subscription_event_created = $3
         WHERE provider = 'stripe' AND is_test = $4 AND renewal_of IS NULL
         AND (provider_subscription_id = $1 OR donation_id = $5)
         AND (subscription_event_created < $3 OR (subscription_event_created = $3 AND $2 = 'canceled'))`,
        [subscription.id, event.type.endsWith('deleted') ? 'canceled' : subscription.status, event.created, !event.livemode, Number(subscription.metadata?.donation_id) || null],
      );
      return 'subscription updated';
    }
    return 'ignored';
  });
}

async function list({ status, test, contactId } = {}) {
  const result = await query(
    `SELECT d.*, c.full_name AS contact_name FROM donations d LEFT JOIN contacts c ON c.contact_id = d.contact_id
     WHERE ($1::text IS NULL OR d.status = $1) AND ($2::boolean IS NULL OR d.is_test = $2)
       AND ($3::int IS NULL OR d.contact_id = $3) ORDER BY d.created_at DESC LIMIT 500`,
    [status || null, test == null ? null : test, contactId || null],
  );
  return result.rows;
}
async function totals(test) {
  const result = await query(
    `SELECT COALESCE(SUM(amount_cents - refunded_cents) FILTER (WHERE paid_at IS NOT NULL), 0)::bigint AS all_time,
       COALESCE(SUM(amount_cents - refunded_cents) FILTER (WHERE paid_at >= date_trunc('month', NOW())), 0)::bigint AS this_month,
       COUNT(*) FILTER (WHERE paid_at IS NOT NULL AND amount_cents > refunded_cents)::int AS gifts,
       COUNT(DISTINCT provider_subscription_id) FILTER (WHERE renewal_of IS NULL AND subscription_status IN ('active', 'trialing'))::int AS monthly_donors
     FROM donations WHERE is_test = $1`, [Boolean(test)],
  );
  return result.rows[0];
}
module.exports = { ...checkout, verifyWebhook, handleEvent, findByToken, completeDemo, cancelDemo, list, totals };
