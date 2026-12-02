import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { donationHarness } from './fixtures/donation-server.mjs';
let h;
test.before(async () => { h = await donationHarness(); });
test.after(async () => h.close());
test.beforeEach(async () => {
  delete process.env.PRESENTATION_MODE;
  await h.pg.exec('TRUNCATE donations, contacts, donation_events RESTART IDENTITY CASCADE');
});

test('concurrent confirmed status requests mint one token and claim celebration once', async () => {
  const d = await h.gift({ paid: true });
  const results = await Promise.all(Array.from({ length: 12 }, () => h.sharing.status({ sessionId: d.provider_session_id })));
  assert.equal(new Set(results.map(r => r.token)).size, 1);
  assert.match(results[0].token, /^[A-Za-z0-9_-]{24}$/);
  assert.equal(results.filter(r => r.celebration).length, 1);
  assert.equal((await h.pg.query('SELECT * FROM donation_referrals')).rows.length, 1);
  await assert.rejects(h.pg.query('INSERT INTO donation_referrals (token, created_by_donation_id) VALUES ($1, $2)', ['a_different_token', d.donation_id]), /duplicate/);
});

test('delayed payments, unknown sessions and full refunds cannot claim success or tokens', async () => {
  const d = await h.gift();
  const event = (id, type, status) => ({ id, type, created: Math.floor(Date.now() / 1000), livemode: false,
    data: { object: { id: d.provider_session_id, metadata: { donation_id: String(d.donation_id) },
      payment_status: status, payment_intent: 'pi_delayed', amount_total: 2500, currency: 'usd' } } });
  assert.equal(await h.donations.handleEvent(event('evt_wait', 'checkout.session.completed', 'unpaid')), 'awaiting payment');
  assert.equal((await h.sharing.status({ sessionId: d.provider_session_id })).status, 'pending');
  assert.equal(await h.sharing.status({ sessionId: 'cs_test_unknown' }), null);
  assert.equal((await h.pg.query('SELECT * FROM donation_referrals')).rows.length, 0);
  const paid = event('evt_paid', 'checkout.session.async_payment_succeeded', 'paid');
  await h.donations.handleEvent(paid);
  assert.equal(await h.donations.handleEvent(paid), 'duplicate');
  assert.equal((await h.sharing.status({ sessionId: d.provider_session_id })).status, 'paid');
  await h.donations.handleEvent({ id: 'evt_refund', type: 'charge.refunded', created: paid.created, livemode: false,
    data: { object: { id: 'ch_delayed', payment_intent: 'pi_delayed', amount: 2500, amount_refunded: 2500, currency: 'usd' } } });
  assert.deepEqual(await h.sharing.status({ sessionId: d.provider_session_id }), { status: 'refunded', celebration: false, isTest: true, isDemo: false });
  const failed = await h.gift();
  await h.donations.handleEvent({ ...event('evt_fail', 'checkout.session.async_payment_failed'), data: { object: { id: failed.provider_session_id } } });
  assert.equal((await h.sharing.status({ sessionId: failed.provider_session_id })).status, 'failed');
});

test('referrals expire after 30 days and sandbox activity cannot enter real reporting', async () => {
  const source = await h.gift({ paid: true });
  const { token } = await h.sharing.status({ sessionId: source.provider_session_id });
  const id = await h.sharing.resolveReferral(token);
  assert.ok(id);
  await h.sharing.recordReferralVisit(token);
  await h.sharing.recordShare(token, 'copylink');
  await h.sharing.recordShare(token, 'invalid');
  const referred = await h.gift({ paid: true });
  await h.pg.query('UPDATE donations SET referral_id = $2, refunded_cents = 500 WHERE donation_id = $1', [referred.donation_id, id]);
  const live = await h.gift({ paid: true, isTest: false });
  // Deliberately corrupt legacy cross-mode attribution must still be excluded.
  await h.pg.query('UPDATE donations SET referral_id = $2 WHERE donation_id = $1', [live.donation_id, id]);
  assert.deepEqual(await h.sharing.analytics(false), { visits: 0, shares: 0, shares_facebook: 0, shares_instagram: 0, shares_x: 0, shares_copylink: 0, gifts: 0, net_cents: 0, gross_cents: 0 });
  const testTotals = await h.sharing.analytics(true);
  assert.equal(testTotals.visits, 1); assert.equal(testTotals.shares, 1);
  assert.equal(testTotals.gifts, 1); assert.equal(Number(testTotals.net_cents), 2000);
  await h.pg.query('UPDATE donation_referrals SET is_test = FALSE WHERE referral_id = $1', [id]);
  assert.equal(await h.sharing.resolveReferral(token), null);
  await h.sharing.recordReferralVisit(token); await h.sharing.recordShare(token, 'x');
  assert.equal((await h.pg.query('SELECT * FROM referral_visits')).rows.length, 1);
  assert.equal((await h.pg.query('SELECT * FROM share_actions')).rows.length, 1);
  await h.pg.query("UPDATE donation_referrals SET is_test = TRUE, created_at = NOW() - INTERVAL '31 days' WHERE referral_id = $1", [id]);
  assert.equal(await h.sharing.resolveReferral(token), null);
});

test('presentation is off by default, server-gated, bounded and writes no financial or analytics records', async () => {
  assert.equal(h.sharing.presentationEnabled(), false);
  assert.equal((await h.post('presentation', { amount: 0 })).status, 404);
  for (const amount of ['', '-1', '10001', 'NaN']) assert.equal(h.sharing.cleanPresentGift({ amount }).ok, false);
  for (const amount of [0, 125.5, 10000]) assert.deepEqual(h.sharing.cleanPresentGift({ amount }), { ok: true, cents: amount * 100 });
  assert.equal(h.sharing.cleanPresentGift({}).ok, false);
  process.env.PRESENTATION_MODE = 'on';
  const res = await h.post('presentation', { amount: 0 });
  assert.equal(res.status, 303); assert.equal(res.headers.get('location'), '/donate/thanks?demo=1');
  assert.equal((await h.post('checkout', { amount: 25 })).status, 409);
  for (const action of ['status', 'visit', 'share']) assert.equal((await h.post(action, {})).status, 404);
  for (const table of ['donations', 'donation_events', 'donation_referrals', 'referral_visits', 'share_actions']) {
    assert.equal((await h.pg.query('SELECT * FROM ' + table)).rows.length, 0);
  }
});

test('combined migration reruns, preserves referral records and rejects duplicate source tokens without deleting history', async () => {
  const d = await h.gift({ paid: true });
  const { token } = await h.sharing.status({ sessionId: d.provider_session_id });
  await h.sharing.recordReferralVisit(token); await h.sharing.recordShare(token, 'facebook');
  const sql = readFileSync('srca-admin/db/donation-upgrade.sql', 'utf8');
  const before = (await h.pg.query('SELECT * FROM donation_referrals')).rows;
  await h.pg.transaction(tx => tx.exec(sql));
  assert.deepEqual((await h.pg.query('SELECT * FROM donation_referrals')).rows, before);
  await h.pg.exec('DROP INDEX donation_referrals_source_unique');
  await h.pg.query('INSERT INTO donation_referrals (token, created_by_donation_id) VALUES ($1, $2)', ['duplicate_source_token', d.donation_id]);
  await assert.rejects(h.pg.transaction(tx => tx.exec(sql)), /unique|duplicate/);
  assert.equal((await h.pg.query('SELECT * FROM donation_referrals')).rows.length, 2);
  assert.equal((await h.pg.query('SELECT * FROM referral_visits')).rows.length, 1);
  assert.equal((await h.pg.query('SELECT * FROM share_actions')).rows.length, 1);
  // Restore fixture's schema only; production duplicates require reviewed reconciliation.
  await h.pg.exec('TRUNCATE donations CASCADE; CREATE UNIQUE INDEX donation_referrals_source_unique ON donation_referrals(created_by_donation_id) WHERE created_by_donation_id IS NOT NULL');
});

test('migration from Daniel referral tables preserves history and classifies unknown legacy activity conservatively', async () => {
  const d = await h.gift({ paid: true, isTest: false });
  const ref = (await h.pg.query('INSERT INTO donation_referrals (token, created_by_donation_id) VALUES ($1, $2) RETURNING referral_id', ['legacy_real_source_token_1', d.donation_id])).rows[0];
  await h.pg.query('INSERT INTO referral_visits (referral_id) VALUES ($1)', [ref.referral_id]);
  await h.pg.query("INSERT INTO share_actions (referral_id, platform) VALUES ($1, 'copylink')", [ref.referral_id]);
  await h.pg.exec('ALTER TABLE donation_referrals DROP COLUMN is_test; ALTER TABLE referral_visits DROP COLUMN is_test; ALTER TABLE share_actions DROP COLUMN is_test');
  await h.pg.transaction(tx => tx.exec(readFileSync('srca-admin/db/donation-upgrade.sql', 'utf8')));
  assert.equal((await h.pg.query('SELECT is_test FROM donation_referrals')).rows[0].is_test, false);
  assert.equal((await h.pg.query('SELECT is_test FROM referral_visits')).rows[0].is_test, true);
  assert.equal((await h.pg.query('SELECT is_test FROM share_actions')).rows[0].is_test, true);
  assert.equal((await h.sharing.analytics(false)).visits, 0);
  assert.equal((await h.sharing.analytics(false)).shares, 0);
});

test('canonical and production migrations retain app/read-only grants, sequences and append-only audit permissions', async () => {
  const pg = new PGlite();
  try {
    await pg.exec('CREATE ROLE srca_owner; CREATE ROLE srca_app; CREATE ROLE srca_readonly; GRANT CREATE ON SCHEMA public TO srca_owner; SET ROLE srca_owner');
    await pg.exec(readFileSync('srca-admin/db/owner-defaults.sql', 'utf8'));
    await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
    await pg.exec(readFileSync('srca-admin/db/migrate-production.sql', 'utf8'));
    // Execute the exact grant/check block operators paste into pgAdmin.
    const doc = readFileSync('docs/donations-pgadmin.md', 'utf8');
    const block = doc.match(/```sql\s+(GRANT SELECT[\s\S]*?)```/)[1];
    await pg.exec(block);
    for (const table of ['donation_payments', 'donation_charge_refunds', 'donation_referrals', 'referral_visits', 'share_actions']) {
      for (const privilege of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        assert.equal((await pg.query('SELECT has_table_privilege($1, $2, $3) AS ok', ['srca_app', table, privilege])).rows[0].ok, true);
      }
      assert.equal((await pg.query("SELECT has_table_privilege('srca_readonly', $1, 'SELECT') AS ok", [table])).rows[0].ok, true);
      assert.equal((await pg.query("SELECT has_table_privilege('srca_readonly', $1, 'INSERT') AS ok", [table])).rows[0].ok, false);
    }
    for (const seq of ['donation_referrals_referral_id_seq', 'referral_visits_visit_id_seq', 'share_actions_share_id_seq']) {
      assert.equal((await pg.query("SELECT has_sequence_privilege('srca_app', $1, 'USAGE') AS ok", [seq])).rows[0].ok, true);
    }
    assert.equal((await pg.query("SELECT has_table_privilege('srca_app', 'audit_log', 'UPDATE') AS ok")).rows[0].ok, false);
    assert.equal((await pg.query("SELECT has_table_privilege('srca_app', 'audit_log', 'DELETE') AS ok")).rows[0].ok, false);
  } finally { await pg.close(); }
});

test('analytics and status require same origin, use no-store, and enforce separate rate limits', async () => {
  const d = await h.gift({ paid: true });
  const denied = await h.post('status', { session_id: d.provider_session_id }, 'https://attacker.invalid');
  assert.equal(denied.status, 403);
  const ok = await h.post('status', { session_id: d.provider_session_id });
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(ok.headers.get('set-cookie'), null);
  const result = await ok.json();
  assert.equal(result.referralUrl, h.base + '/donate?ref=' + result.token);
  for (const action of ['visit', 'share']) {
    assert.equal((await fetch(h.base + '/api/public/donations/' + action)).status, 404);
    assert.equal((await h.post(action, { ref: result.token, platform: 'x' }, 'https://attacker.invalid')).status, 403);
  }
  for (let i = 0; i < 30; i++) assert.equal((await h.post(i % 2 ? 'visit' : 'share', { ref: result.token, platform: 'copylink' })).status, 204);
  assert.equal((await h.post('visit', { ref: result.token })).status, 429);
  assert.equal((await h.post('share', { ref: result.token, platform: 'x' })).status, 429);
  for (let i = 0; i < 29; i++) assert.equal((await h.post('status', { session_id: d.provider_session_id })).status, 200);
  assert.equal((await h.post('status', { session_id: d.provider_session_id })).status, 429);
});
