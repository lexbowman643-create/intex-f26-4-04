const SECRET = (process.env.STRIPE_SECRET_KEY || '').trim();
const WEBHOOK_SECRET = (process.env.STRIPE_WEBHOOK_SECRET || '').trim();
const testMode = !SECRET || /^(sk|rk)_test_/.test(SECRET);
const ready = /^(sk|rk)_(test|live)_/.test(SECRET) && Boolean(WEBHOOK_SECRET);
const provider = !SECRET && !WEBHOOK_SECRET ? 'demo' : ready ? 'stripe' : 'unavailable';
const API = process.env.NODE_ENV === 'test' && process.env.STRIPE_API_URL || 'https://api.stripe.com/v1';
async function request(path, { method = 'GET', body, idempotencyKey } = {}) {
  if (!ready) throw new Error('Both Stripe credentials are required');
  const response = await fetch(`${API}${path}`, {
    method, signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${SECRET}`, 'Stripe-Version': '2025-03-31.basil',
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) }, body,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(`Stripe request failed (${response.status}, ${result.error?.code || 'request_error'})`);
  if (typeof result.livemode === 'boolean' && result.livemode !== !testMode) throw new Error('Stripe mode mismatch');
  return result;
}
const id = value => typeof value === 'string' ? value : value?.id || null;
async function invoicePayments(invoice) {
  if (id(invoice.payment_intent)) return [{ paymentId: id(invoice.payment_intent), amount: invoice.amount_paid }];
  let page = invoice.payments;
  const rows = [];
  let cursor;
  do {
    if (!page) page = await request(`/invoice_payments?invoice=${encodeURIComponent(invoice.id)}&limit=100${cursor ? `&starting_after=${encodeURIComponent(cursor)}` : ''}`);
    for (const payment of page.data || []) {
      if (payment.status !== 'paid' || !payment.amount_paid) continue;
      let paymentId = id(payment.payment?.payment_intent);
      if (!paymentId && id(payment.payment?.charge)) paymentId = id((await request(`/charges/${encodeURIComponent(id(payment.payment.charge))}`)).payment_intent);
      if (!paymentId) throw new Error('Unsupported invoice payment; reconciliation required');
      rows.push({ paymentId, amount: payment.amount_paid });
    }
    if (!page.has_more) break;
    cursor = page.data.at(-1)?.id;
    if (!cursor) throw new Error('Invalid invoice payment pagination');
    page = null;
  } while (true);
  if (!rows.length && invoice.amount_paid > 0) throw new Error('Invoice payment mapping not yet available');
  return rows;
}
module.exports = { WEBHOOK_SECRET, testMode, ready, provider, request, id, invoicePayments };
