// Explicit administrative repair for sandbox records processed by older code.
// Reconciliation IDs do not erase or impersonate Stripe webhook event IDs.
const crypto = require('crypto');
const db = require('./db');
const stripe = require('./stripe');
const donations = require('./donations');
async function apply(type, object) {
  const digest = crypto.createHash('sha256').update(JSON.stringify({ type, object })).digest('hex');
  return donations.handleEvent({ id: `reconcile_v1_${digest}`, type, data: { object },
    created: Math.floor(Date.now() / 1000), livemode: false });
}
async function reconcileSandboxDonation(id) {
  if (!stripe.ready || !stripe.testMode) throw new Error('Reconciliation requires both sandbox Stripe credentials');
  let donation = (await db.query('SELECT * FROM donations WHERE donation_id = $1', [id])).rows[0];
  if (!donation || donation.provider !== 'stripe' || !donation.is_test) throw new Error('Choose an existing Stripe sandbox donation');
  let invoiceId = donation.provider_invoice_id;
  if (donation.provider_session_id) {
    const session = await stripe.request(`/checkout/sessions/${encodeURIComponent(donation.provider_session_id)}`);
    if (session.status === 'complete') await apply('checkout.session.completed', session);
    invoiceId = invoiceId || stripe.id(session.invoice);
  }
  if (invoiceId) {
    const invoice = await stripe.request(`/invoices/${encodeURIComponent(invoiceId)}`);
    if (invoice.status === 'paid') await apply('invoice.paid', invoice);
  }
  donation = (await db.query('SELECT * FROM donations WHERE donation_id = $1', [id])).rows[0];
  if (donation.provider_subscription_id) {
    const subscription = await stripe.request(`/subscriptions/${encodeURIComponent(donation.provider_subscription_id)}`);
    await apply(subscription.status === 'canceled' ? 'customer.subscription.deleted' : 'customer.subscription.updated', subscription);
  }
  const payments = (await db.query('SELECT payment_id FROM donation_payments WHERE donation_id = $1', [id])).rows;
  for (const payment of payments) {
    const intent = await stripe.request(`/payment_intents/${encodeURIComponent(payment.payment_id)}?expand[]=latest_charge`);
    let charge = intent.latest_charge;
    if (typeof charge === 'string') charge = await stripe.request(`/charges/${encodeURIComponent(charge)}`);
    if (charge?.amount_refunded > 0) await apply('charge.refunded', charge);
  }
  return (await db.query('SELECT donation_id, status, amount_cents, refunded_cents, is_test FROM donations WHERE donation_id = $1', [id])).rows[0];
}
module.exports = { reconcileSandboxDonation };
