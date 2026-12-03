import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHmac } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { PGlite } from '@electric-sql/pglite';
const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
process.env.STRIPE_SECRET_KEY = 'sk_test_regression';
process.env.STRIPE_WEBHOOK_SECRET = 'whsec_regression';
process.env.PUBLIC_BASE_URL = 'https://public.srca.test';
process.env.STAFF_BASE_URL = 'https://staff.srca.test';
const pg = new PGlite();
let fault;
const db = {
  configured: true, query: (sql, params) => pg.query(sql, params),
  optionalQuery: (sql, params) => pg.query(sql, params),
  transaction: work => pg.transaction(tx => work({ query: async (sql, params) => {
    if (fault?.(sql)) { fault = null; throw new Error('Injected database failure'); }
    return tx.query(sql, params);
  } })),
};
require.cache[require.resolve('../srca-admin/lib/db')] = { exports: db };
const donations = require('../srca-admin/lib/donations');
const stripe = require('../srca-admin/lib/stripe');
const nativeFetch = global.fetch;
let fetchHandler;
global.fetch = (...args) => fetchHandler(...args);
const now = Math.floor(Date.now() / 1000);
let serial = 0;
const event = (type, object, extra = {}) => ({ id: `evt_${++serial}`, type, created: now, livemode: false, data: { object }, ...extra });
async function gift(frequency = 'one_time') {
  return (await pg.query(`INSERT INTO donations (provider, public_token, amount_cents, frequency, designation, is_test)
    VALUES ('stripe', $1, 2500, $2, 'education', TRUE) RETURNING *`, [`token_${++serial}`, frequency])).rows[0];
}
const session = d => ({ id: `cs_test_${d.donation_id}`, metadata: { donation_id: String(d.donation_id) },
  amount_total: 2500, currency: 'usd', payment_status: 'paid', payment_intent: `pi_${d.donation_id}`,
  customer_details: { email: 'donor@example.invalid', name: 'Test Donor' } });
const invoice = (d, id, reason = 'subscription_create', extra = {}) => ({ id, amount_paid: 2500, amount_due: 2500, currency: 'usd',
  billing_reason: reason, customer_email: 'monthly@example.invalid', customer_name: 'Monthly Test',
  parent: { subscription_details: { subscription: 'sub_monthly', metadata: { donation_id: String(d.donation_id) } } },
  payments: { data: [{ id: `inpay_${id}`, status: 'paid', amount_paid: 2500, payment: { type: 'payment_intent', payment_intent: `pi_${id}` } }], has_more: false }, ...extra });
const row = async id => (await pg.query('SELECT * FROM donations WHERE donation_id = $1', [id])).rows[0];
test.before(async () => { await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8')); });
test.beforeEach(async () => {
  fault = null;
  fetchHandler = () => { throw new Error('Unexpected external request'); };
  await pg.exec('TRUNCATE donation_charge_refunds, donation_payments, donation_events, donations, contacts RESTART IDENTITY CASCADE');
});
test.after(async () => { global.fetch = nativeFetch; await pg.close(); });

test('schema upgrade reruns safely and preserves legacy refund/invoice records', async () => {
  const d = await gift();
  await pg.query("UPDATE donations SET provider_payment_id = 'in_legacy', status = 'refunded', paid_at = NOW() WHERE donation_id = $1", [d.donation_id]);
  await pg.exec(readFileSync('srca-admin/db/donation-upgrade.sql', 'utf8'));
  await pg.exec(readFileSync('srca-admin/db/donation-upgrade.sql', 'utf8'));
  const updated = await row(d.donation_id);
  assert.equal(updated.provider_invoice_id, 'in_legacy');
  assert.equal(updated.provider_payment_id, 'in_legacy');
  assert.equal(updated.refunded_cents, 2500);
  assert.equal(Number((await donations.totals()).all_time), 0);
});

test('upgrade from the old schema preserves records and duplicate invoices roll back all DDL', async () => {
  const upgrade = readFileSync('srca-admin/db/donation-upgrade.sql', 'utf8');
  const schema = readFileSync('srca-admin/db/schema.sql', 'utf8');
  assert.ok(schema.includes(upgrade.trim()));
  assert.ok(readFileSync('srca-admin/db/migrate-production.sql', 'utf8').includes(upgrade.trim()));
  const legacyDb = new PGlite();
  try {
    await legacyDb.exec(schema.slice(0, schema.indexOf('-- Run as srca_owner on the existing database')));
    await legacyDb.exec(`INSERT INTO donations (provider, public_token, amount_cents, frequency, designation, provider_payment_id)
      VALUES ('stripe', 'legacy_a', 2500, 'monthly', 'education', 'in_duplicate'),
             ('stripe', 'legacy_b', 2500, 'monthly', 'education', 'in_duplicate');
      INSERT INTO donation_events (event_id, event_type) VALUES ('evt_preserved', 'invoice.paid');`);
    const before = (await legacyDb.query('SELECT * FROM donations ORDER BY donation_id')).rows;
    await assert.rejects(legacyDb.transaction(tx => tx.exec(upgrade)), /unique|duplicate/i);
    assert.deepEqual((await legacyDb.query('SELECT * FROM donations ORDER BY donation_id')).rows, before);
    assert.equal((await legacyDb.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'donations' AND column_name = 'refunded_cents'")).rows.length, 0);
    // Simulate a reviewed correction in this isolated fixture; production never auto-corrects duplicates.
    await legacyDb.exec("UPDATE donations SET provider_payment_id = 'in_distinct' WHERE public_token = 'legacy_b'");
    const corrected = (await legacyDb.query('SELECT * FROM donations ORDER BY donation_id')).rows;
    await legacyDb.transaction(tx => tx.exec(upgrade));
    await legacyDb.transaction(tx => tx.exec(upgrade));
    const after = (await legacyDb.query('SELECT * FROM donations ORDER BY donation_id')).rows;
    for (let i = 0; i < corrected.length; i++) {
      for (const key of Object.keys(corrected[i])) assert.deepEqual(after[i][key], corrected[i][key]);
      assert.equal(after[i].provider_invoice_id, corrected[i].provider_payment_id);
    }
    assert.equal((await legacyDb.query('SELECT event_id FROM donation_events')).rows[0].event_id, 'evt_preserved');
  } finally { await legacyDb.close(); }
});

test('renewals written by the old application after migration are reused on replay', async () => {
  const root = await gift('monthly');
  await donations.handleEvent(event('invoice.paid', invoice(root, 'in_first')));
  const legacy = await gift('monthly');
  await pg.query("UPDATE donations SET provider_payment_id = 'in_old_writer', provider_subscription_id = 'sub_monthly', renewal_of = $2, status = 'paid', paid_at = NOW() WHERE donation_id = $1", [legacy.donation_id, root.donation_id]);
  await donations.handleEvent(event('invoice.paid', invoice(root, 'in_old_writer', 'subscription_cycle')));
  assert.equal((await donations.list()).length, 2);
  assert.equal((await row(legacy.donation_id)).provider_invoice_id, 'in_old_writer');
  assert.equal((await row(legacy.donation_id)).provider_payment_id, 'pi_in_old_writer');
});

test('Checkout requires both credentials and sends sandbox/canonical URLs with monthly metadata', async () => {
  for (const [key, webhook, expected] of [['', '', 'unavailable'], ['sk_live_example', 'whsec_example', 'unavailable'], ['rk_live_example', 'whsec_example', 'unavailable'], ['sk_test_example', '', 'unavailable'], ['', 'whsec_example', 'unavailable'], ['sk_test_example', 'whsec_example', 'stripe']]) {
    const result = spawnSync(process.execPath, ['-e', "console.log(require('./srca-admin/lib/stripe').provider)"], {
      encoding: 'utf8', env: { ...process.env, STRIPE_SECRET_KEY: key, STRIPE_WEBHOOK_SECRET: webhook },
    });
    assert.equal(result.status, 0, result.stderr); assert.equal(result.stdout.trim(), expected);
  }
  for (const frequency of ['one_time', 'monthly']) {
    fetchHandler = async (url, options) => {
      assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions');
      assert.equal(options.headers.Authorization, 'Bearer sk_test_regression');
      assert.equal(options.headers['Stripe-Version'], '2025-03-31.basil');
      assert.match(options.body.get('success_url'), /^https:\/\/public.srca.test\/donate\/thanks/);
      assert.equal(options.body.get('cancel_url'), 'https://public.srca.test/donate?cancelled=1');
      assert.equal(options.body.get('phone_number_collection[enabled]'), 'false');
      assert.match(options.body.get('line_items[0][price_data][product_data][name]'), /Support SRCA in the Solomon Islands/);
      assert.match(options.body.get('line_items[0][price_data][product_data][description]'), /sandbox transaction does not move real money/);
      assert.equal(options.body.has('customer_email'), false);
      assert.equal(options.body.get('mode'), frequency === 'monthly' ? 'subscription' : 'payment');
      assert.equal(options.body.get('line_items[0][price_data][unit_amount]'), '2500');
      if (frequency === 'monthly') assert.ok(options.body.get('subscription_data[metadata][donation_id]'));
      return { ok: true, json: async () => ({ id: `cs_test_${frequency}`, url: `https://checkout.stripe.com/c/pay/cs_test_${frequency}`, livemode: false }) };
    };
    const result = await donations.startCheckout({}, donations.cleanGift({ amount: 25, frequency, phone: '555-0100' }).gift);
    assert.match(result.url, /cs_test_/);
  }
  assert.equal((await donations.list()).length, 2);
  assert.ok((await donations.list()).every(d => d.is_test));
  assert.equal((await pg.query('SELECT donor_phone FROM donations WHERE donor_phone IS NOT NULL')).rows.length, 0);
  assert.equal((await pg.query('SELECT COUNT(*)::int AS n FROM donations WHERE NOT is_test')).rows[0].n, 0);
});

test('referral attribution travels through Checkout, monthly invoices and refunds without duplicating conversions', async () => {
  const sharing = require('../srca-admin/lib/donation-sharing');
  const source = await gift();
  await donations.handleEvent(event('checkout.session.completed', session(source)));
  const { token } = await sharing.status({ sessionId: session(source).id });
  fetchHandler = async () => ({ ok: true, json: async () => ({ id: 'cs_test_referred', url: 'https://checkout.stripe.com/c/pay/cs_test_referred', livemode: false }) });
  await donations.startCheckout({}, donations.cleanGift({ amount: 25, frequency: 'monthly', ref: token }).gift);
  const referred = (await pg.query("SELECT * FROM donations WHERE provider_session_id = 'cs_test_referred'")).rows[0];
  assert.ok(referred.referral_id);
  assert.equal((await sharing.analytics()).gifts, 0, 'pending checkout is not a conversion');
  await donations.handleEvent(event('invoice.paid', invoice(referred, 'in_referred')));
  await donations.handleEvent(event('invoice.paid', invoice(referred, 'in_referred_renewal', 'subscription_cycle')));
  const renewal = (await pg.query("SELECT * FROM donations WHERE provider_invoice_id = 'in_referred_renewal'")).rows[0];
  assert.equal(renewal.referral_id, referred.referral_id);
  assert.equal((await sharing.analytics()).gifts, 1);
  assert.equal(Number((await sharing.analytics()).net_cents), 5000);
  await donations.handleEvent(event('charge.refunded', { id: 'ch_referred', payment_intent: 'pi_in_referred', amount: 2500, amount_refunded: 500, currency: 'usd' }));
  assert.equal(Number((await sharing.analytics()).net_cents), 4500);
  assert.equal((await donations.totals()).donors, 2, 'Renewals share a donor identity with the initial monthly gift');
});

test('donation validation retains existing amount limits and defaults while accepting opaque referrals', () => {
  assert.ok(donations.cleanGift({ amount: '0.99' }).errors);
  assert.ok(donations.cleanGift({ amount: '25001' }).errors);
  assert.equal(donations.cleanGift({ amount: '25000' }).gift.cents, 2500000);
  assert.deepEqual(donations.cleanGift({ amount: '50', designation: 'education' }).gift,
    { cents: 5000, frequency: 'one_time', designation: 'education', ref: null });
  assert.equal(donations.cleanGift({ amount: 25, ref: '<script>' }).gift.ref, null);
});

test('event, paid donation and CRM link roll back together and retry once', async () => {
  const d = await gift(); const e = event('checkout.session.completed', session(d));
  fault = sql => sql.includes('INSERT INTO contacts');
  await assert.rejects(donations.handleEvent(e), /Injected/);
  assert.equal((await row(d.donation_id)).status, 'pending');
  assert.equal((await pg.query('SELECT * FROM donation_events')).rows.length, 0);
  assert.equal((await pg.query('SELECT * FROM donation_payments')).rows.length, 0);
  assert.equal(await donations.handleEvent(e), 'paid');
  assert.equal(await donations.handleEvent(e), 'duplicate');
  await donations.handleEvent(event('checkout.session.async_payment_succeeded', session(d)));
  assert.equal((await donations.list()).length, 1);
  assert.equal((await pg.query('SELECT * FROM contacts')).rows.length, 1);
  assert.ok((await row(d.donation_id)).contact_id);
  assert.equal(Number((await donations.totals()).all_time), 2500);
});

test('concurrent duplicate deliveries commit one receipt and one payment', async () => {
  const d = await gift(); const e = event('checkout.session.completed', session(d));
  const results = await Promise.all([donations.handleEvent(e), donations.handleEvent(e)]);
  assert.deepEqual(results.sort(), ['duplicate', 'paid']);
  assert.equal((await pg.query('SELECT * FROM donation_events')).rows.length, 1);
  assert.equal((await pg.query('SELECT * FROM donation_payments')).rows.length, 1);
});

test('initial invoice before Checkout, renewal duplicate objects and payment failures do not double-count', async () => {
  const d = await gift('monthly');
  const first = invoice(d, 'in_first');
  assert.equal(await donations.handleEvent(event('invoice.paid', first)), 'initial invoice');
  await donations.handleEvent(event('checkout.session.completed', { ...session(d), mode: 'subscription', subscription: 'sub_monthly', invoice: first.id, payment_intent: null }));
  assert.equal((await donations.list()).length, 1);
  const renewal = invoice(d, 'in_renewal', 'subscription_cycle');
  await donations.handleEvent(event('invoice.payment_failed', { ...renewal, amount_paid: 0 }));
  await donations.handleEvent(event('invoice.paid', renewal));
  await donations.handleEvent(event('invoice.paid', renewal));
  await donations.handleEvent(event('invoice.payment_failed', { ...renewal, amount_paid: 0 }));
  const rows = await donations.list();
  assert.equal(rows.length, 2);
  assert.equal(rows.find(r => r.provider_invoice_id === renewal.id).status, 'paid');
  assert.equal(rows.find(r => r.provider_invoice_id === renewal.id).provider_payment_id, 'pi_in_renewal');
  assert.equal(Number((await donations.totals()).all_time), 5000);
  assert.equal(new Set(rows.map(r => r.contact_id)).size, 1);
  assert.equal((await pg.query('SELECT * FROM donation_payments')).rows.length, 2);
});

test('refunds arriving before payment retry; partial/full and stale events keep correct net totals', async () => {
  const d = await gift('monthly'); const inv = invoice(d, 'in_first');
  const refund = amount => event('charge.refunded', { id: 'ch_first', payment_intent: 'pi_in_first', amount: 2500, amount_refunded: amount, currency: 'usd' });
  const early = refund(500);
  await assert.rejects(donations.handleEvent(early), /not available/);
  assert.equal((await pg.query('SELECT * FROM donation_events')).rows.length, 0);
  await donations.handleEvent(event('invoice.paid', inv));
  await donations.handleEvent(early);
  assert.equal((await row(d.donation_id)).status, 'paid');
  assert.equal((await row(d.donation_id)).refunded_cents, 500);
  assert.equal(Number((await donations.totals()).all_time), 2000);
  await donations.handleEvent(refund(2500));
  await donations.handleEvent(refund(500));
  await donations.handleEvent(event('invoice.paid', inv));
  assert.equal((await row(d.donation_id)).status, 'refunded');
  assert.equal((await row(d.donation_id)).refunded_cents, 2500);
  assert.equal(Number((await donations.totals()).all_time), 0);
  // A renewal refund maps to that invoice's PaymentIntent, not its invoice ID.
  await donations.handleEvent(event('invoice.paid', invoice(d, 'in_second', 'subscription_cycle')));
  await donations.handleEvent(event('charge.refunded', { id: 'ch_second', payment_intent: 'pi_in_second', amount: 2500, amount_refunded: 1000, currency: 'usd' }));
  assert.equal(Number((await donations.totals()).all_time), 1500);
});

test('invoice payment pagination and legacy PaymentIntent shapes retain refund mappings', async () => {
  const d = await gift('monthly');
  const inv = invoice(d, 'in_multi');
  inv.payments.data[0].amount_paid = 1000; inv.payments.has_more = true;
  fetchHandler = async url => {
    assert.match(url, /invoice_payments\?invoice=in_multi&limit=100&starting_after=inpay_in_multi/);
    return { ok: true, json: async () => ({ data: [{ id: 'inpay_next', status: 'paid', amount_paid: 1500, payment: { payment_intent: 'pi_second' } }], has_more: false }) };
  };
  await donations.handleEvent(event('invoice.paid', inv));
  assert.equal((await pg.query('SELECT * FROM donation_payments')).rows.length, 2);
  await donations.handleEvent(event('charge.refunded', { id: 'ch_extra', payment_intent: 'pi_second', amount: 1500, amount_refunded: 500, currency: 'usd' }));
  assert.equal(Number((await donations.totals()).all_time), 2000);
  const legacy = invoice(d, 'in_legacy', 'subscription_cycle', { payments: undefined, payment_intent: 'pi_legacy' });
  await donations.handleEvent(event('invoice.paid', legacy));
  assert.ok((await pg.query("SELECT * FROM donation_payments WHERE payment_id = 'pi_legacy'")).rows.length);
});

test('subscription cancellation is monotonic and sandbox receipts cannot become live gifts', async () => {
  const d = await gift('monthly');
  const sub = { id: 'sub_monthly', status: 'active', metadata: { donation_id: String(d.donation_id) } };
  await donations.handleEvent(event('customer.subscription.created', sub));
  assert.equal((await donations.totals()).monthly_donors, 1);
  await donations.handleEvent(event('customer.subscription.deleted', { ...sub, status: 'canceled' }, { created: now + 2 }));
  await donations.handleEvent(event('customer.subscription.updated', sub));
  assert.equal((await donations.totals()).monthly_donors, 0);
  await assert.rejects(donations.handleEvent(event('checkout.session.completed', session(d), { livemode: true })), /mode mismatch/);
  assert.equal((await pg.query('SELECT COUNT(*)::int AS n FROM donations WHERE NOT is_test')).rows[0].n, 0);
});

test('signature verification preserves exact bytes and rejects expired/malformed signatures', () => {
  const body = '{ "id": "evt_test" }';
  const signature = createHmac('sha256', 'whsec_regression').update(`${now}.${body}`).digest('hex');
  assert.equal(donations.verifyWebhook(body, `t=${now},v1=${signature}`).id, 'evt_test');
  assert.equal(donations.verifyWebhook(body + ' ', `t=${now},v1=${signature}`), null);
  assert.equal(donations.verifyWebhook(body, `t=${now - 1000},v1=${signature}`), null);
  assert.equal(donations.verifyWebhook(body, `t=${now},v1=${'é'.repeat(64)}`), null);
});

test('HTTP webhook verifies raw bytes, rolls back failures and accepts successful retries without staff cookies', async t => {
  const d = await gift(); const e = event('checkout.session.completed', session(d));
  const express = require('../srca-admin/node_modules/express');
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use('/api/public', require('../srca-admin/routes/public-api'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/public/stripe/webhook`;
  const raw = JSON.stringify(e, null, 2);
  const signature = createHmac('sha256', 'whsec_regression').update(`${now}.${raw}`).digest('hex');
  const send = body => nativeFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Stripe-Signature': `t=${now},v1=${signature}` }, body });
  assert.equal((await send(raw + ' ')).status, 400);
  fault = sql => sql.includes('INSERT INTO contacts');
  assert.equal((await send(raw)).status, 500);
  assert.equal((await pg.query('SELECT * FROM donation_events')).rows.length, 0);
  const success = await send(raw);
  assert.equal(success.status, 200); assert.equal(success.headers.get('set-cookie'), null);
  assert.equal((await success.json()).outcome, 'paid');
  assert.equal((await (await send(raw)).json()).outcome, 'duplicate');
});

test('sandbox reconciliation repairs an already-receipted legacy payment and partial refund', async () => {
  const d = await gift();
  const old = event('checkout.session.completed', session(d));
  await pg.query('INSERT INTO donation_events (event_id, event_type) VALUES ($1, $2)', [old.id, old.type]);
  await pg.query('UPDATE donations SET provider_session_id = $2 WHERE donation_id = $1', [d.donation_id, session(d).id]);
  fetchHandler = async url => {
    const object = url.includes('/checkout/sessions/') ? { ...session(d), livemode: false, status: 'complete' }
      : { livemode: false, latest_charge: { id: 'ch_repaired', payment_intent: `pi_${d.donation_id}`, amount: 2500, amount_refunded: 750, currency: 'usd' } };
    return { ok: true, json: async () => object };
  };
  const { reconcileSandboxDonation } = require('../srca-admin/lib/donation-reconcile');
  const repaired = await reconcileSandboxDonation(d.donation_id);
  assert.equal(repaired.status, 'paid'); assert.equal(repaired.refunded_cents, 750);
  assert.equal(Number((await donations.totals()).all_time), 1750);
  await reconcileSandboxDonation(d.donation_id);
  assert.equal((await pg.query('SELECT * FROM donation_payments')).rows.length, 1);
  assert.equal((await pg.query('SELECT * FROM donation_events WHERE event_id = $1', [old.id])).rows.length, 1);
  await pg.query('UPDATE donations SET is_test = FALSE WHERE donation_id = $1', [d.donation_id]);
  await assert.rejects(reconcileSandboxDonation(d.donation_id), /sandbox donation/);
});

test('confirmed donations use one history, donor total, CRM link and filtered export', async t => {
  const d = await gift(); await donations.handleEvent(event('checkout.session.completed', session(d)));
  const express = require('../srca-admin/node_modules/express');
  const permissions = require('../srca-admin/lib/permissions');
  const actor = await pg.query(`INSERT INTO staff_users (email, full_name, role_code, password_hash)
    VALUES ('donation-admin@example.invalid', 'Test Admin', 'admin', 'fixture') RETURNING user_id`);
  const user = { id: actor.rows[0].user_id, role: 'admin', isActive: true, name: 'Test Admin' };
  const app = express(); app.set('view engine', 'ejs'); app.set('views', 'srca-admin/views');
  app.engine('ejs', require('../srca-admin/node_modules/ejs').__express);
  app.use((req, res, next) => {
    req.user = user; req.session = {};
    Object.assign(res.locals, { user, can: p => permissions.can(user, p), roles: permissions.ROLES, path: req.path,
      screens: [], csrfToken: 'test-token', title: '', flash: null, demoLogin: false, mfaTesting: false });
    next();
  });
  app.use('/admin/donations', require('../srca-admin/routes/donations'));
  app.use('/admin/inquiries', require('../srca-admin/routes/crm'));
  app.use('/admin', require('../srca-admin/routes/admin'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const contactId = (await row(d.donation_id)).contact_id;
  await pg.query(`INSERT INTO donations (provider, public_token, amount_cents, paid_at, status, is_test, donor_email, frequency, designation)
    VALUES ('demo', 'historical-legacy-receipt', 1000, NOW(), 'paid', FALSE, 'legacy@example.test', 'one_time', 'where_needed')`);
  for (const [path, amount, expected] of [['/admin/donations', /35\.00/, /Test Donor/], ['/admin', /35\.00/, /Net gifts/],
    [`/admin/inquiries/${contactId}`, /25\.00/, /Donation history/]]) {
    const response = await nativeFetch(base + path); const html = await response.text();
    assert.equal(response.status, 200, html); assert.match(html, expected); assert.match(html, amount);
    assert.doesNotMatch(html, /Real gifts|Test gifts|view=test|view=live/);
  }
  const { all_time, gifts, donors } = await donations.totals();
  assert.equal(Number(all_time), 3500);
  assert.equal(gifts, 2);
  assert.equal(donors, 2);
  assert.equal((await pg.query('SELECT status FROM contacts WHERE contact_id=$1', [contactId])).rows[0].status, 'Partner/Donor');
  const report = await nativeFetch(base + '/admin/donations/export.csv?status=paid', { method: 'POST' });
  const csv = await report.text();
  assert.equal(report.status, 200, csv);
  assert.match(csv, /(?:^|,)net_cents,/m);
  assert.match(csv, /"legacy@example.test"/);
  assert.doesNotMatch(csv, /(?:^|,)is_test,/m);
  const empty = await nativeFetch(base + '/admin/donations/export.csv?status=pending', { method: 'POST' });
  assert.equal((await empty.text()).trim().split('\n').length, 1);
});
