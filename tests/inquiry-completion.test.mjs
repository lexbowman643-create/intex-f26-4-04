// OKR 2: inquiry completion workflow — status transitions, mandatory note,
// timestamp + user attribution, and dashboard metrics.
// Uses the canonical schema.sql (includes the additive completion columns and
// the 'Completed' status) on PGlite, mirroring the other test suites.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

const SCHEMA = readFileSync(new URL('../srca-admin/db/schema.sql', import.meta.url), 'utf8');
const DB_PATH = require.resolve('../srca-admin/lib/db');
const CRM_PATH = require.resolve('../srca-admin/lib/crm');
const ROUTE_PATH = require.resolve('../srca-admin/routes/crm');

async function setup() {
  const pg = new PGlite();
  await pg.exec(SCHEMA);
  const rawUser = (await pg.query(`INSERT INTO staff_users (full_name,email,role_code,password_hash,is_active) VALUES ('Test Staff','staff@srca.test','editor','scrypt$test$hash',true) RETURNING *`)).rows[0];
  const user = { ...rawUser, id: rawUser.user_id }; // lib code reads user.id
  const c = (await pg.query(`INSERT INTO contacts (contact_type,full_name,email,status) VALUES ('funder','Nina Funder','nina@example.com','New') RETURNING *`)).rows[0];
  await pg.query(`INSERT INTO inquiries (contact_id,inquiry_type,message) VALUES ($1,'funder','Initial inquiry')`, [c.contact_id]);
  const db = {
    configured: true,
    query: (sql, args) => pg.query(sql, args),
    optionalQuery: (sql, args) => pg.query(sql, args),
    transaction: work => pg.transaction(tx => work({ query: (sql, args) => tx.query(sql, args) })),
  };
  // Fresh module state per test so each test uses its own database.
  delete require.cache[DB_PATH];
  delete require.cache[CRM_PATH];
  delete require.cache[ROUTE_PATH];
  require.cache[DB_PATH] = { exports: db };
  const crm = require(CRM_PATH);
  return { pg, crm, user, c };
}

async function addContact(pg, { name, type = 'other', status = 'New', email, createdAt, completedAt, completionNote, archived = false }) {
  return (await pg.query(
    `INSERT INTO contacts (contact_type,full_name,email,status,created_at,completed_at,completion_note,archived_at)
     VALUES ($1,$2,$3,$4,COALESCE($5::timestamptz,NOW()),$6,$7,CASE WHEN $8 THEN NOW() ELSE NULL END) RETURNING *`,
    [type, name, email, status, createdAt || null, completedAt || null, completionNote || null, archived],
  )).rows[0];
}

async function addInquiry(pg, contactId, receivedAt, { spam = false } = {}) {
  return (await pg.query(
    `INSERT INTO inquiries (contact_id,inquiry_type,message,received_at,is_spam)
     VALUES ($1,'other','Test inquiry',$2,$3) RETURNING *`,
    [contactId, receivedAt || new Date().toISOString(), spam],
  )).rows[0];
}

async function addDonation(pg, contactId, token, { provider = 'demo', isTest = true } = {}) {
  await pg.query(
    `INSERT INTO donations (provider,public_token,amount_cents,frequency,designation,contact_id,is_test,status)
     VALUES ($1,$2,2500,'one_time','where_needed',$3,$4,'paid')`,
    [provider, token, contactId, isTest],
  );
}

test('completion requires a note; missing note is rejected', async () => {
  const { crm, user, c } = await setup();
  await assert.rejects(() => crm.completeContact(c.contact_id, '', user), err => err.code === 'NO_COMPLETION_NOTE');
  await assert.rejects(() => crm.completeContact(c.contact_id, '   ', user), err => err.code === 'NO_COMPLETION_NOTE');
  // Contact untouched.
  const contact = await crm.getContact(c.contact_id);
  assert.equal(contact.status, 'New');
});

test('completion sets status, timestamp and user; preserves history', async () => {
  const { crm, user, c, pg } = await setup();
  await crm.addNote(c.contact_id, 'Original note before completion', user);
  const done = await crm.completeContact(c.contact_id, 'Replied and placed a sponsorship', user);
  assert.ok(done.completedAt);
  const row = (await pg.query('SELECT * FROM contacts WHERE contact_id=$1', [c.contact_id])).rows[0];
  assert.equal(row.status, 'Completed');
  assert.equal(row.completed_by_user_id, user.user_id);
  assert.equal(row.completion_note, 'Replied and placed a sponsorship');
  assert.ok(row.completed_at);
  // History preserved: note and inquiry still present.
  const notes = (await pg.query('SELECT COUNT(*)::int AS n FROM contact_notes WHERE contact_id=$1', [c.contact_id])).rows[0].n;
  assert.equal(notes, 1);
  // getContact surfaces completion detail with the staff name.
  const contact = await crm.getContact(c.contact_id);
  assert.equal(contact.status, 'Completed');
  assert.equal(contact.completedByName, 'Test Staff');
  assert.equal(contact.completionNote, 'Replied and placed a sponsorship');
});

test('completion metrics use unique non-archived inquiry contacts across every metric', async () => {
  const { crm, user, pg } = await setup();
  const now = Date.now();
  const firstInquiryAt = new Date(now - 5 * 86400000).toISOString();
  const repeatInquiryAt = new Date(now - 2 * 86400000).toISOString();
  const completedAt = new Date(now - 86400000).toISOString();

  const donorTest = await addContact(pg, { name: 'Demo Donor', type: 'donor', email: 'demo-donor@example.test' });
  await addDonation(pg, donorTest.contact_id, 'test-donor-token');
  const donorLive = await addContact(pg, {
    name: 'Live Donor', type: 'donor', email: 'live-donor@example.test', status: 'Completed',
    completedAt, completionNote: 'Legacy donor completion',
  });
  await addDonation(pg, donorLive.contact_id, 'live-donor-token', { provider: 'stripe', isTest: false });

  const inquiryOnly = await addContact(pg, { name: 'Inquiry Only', email: 'inquiry-only@example.test', status: 'In conversation' });
  await addInquiry(pg, inquiryOnly.contact_id, new Date(now - 3 * 86400000).toISOString());
  const both = await addContact(pg, {
    name: 'Donor and Inquirer', type: 'donor', email: 'both@example.test', status: 'Completed',
    createdAt: new Date(now - 30 * 86400000).toISOString(), completedAt, completionNote: 'Resolved inquiry',
  });
  await addDonation(pg, both.contact_id, 'both-token');
  await addInquiry(pg, both.contact_id, firstInquiryAt);
  await addInquiry(pg, both.contact_id, repeatInquiryAt);

  const archived = await addContact(pg, {
    name: 'Archived Inquirer', email: 'archived@example.test', status: 'Completed', completedAt, completionNote: 'Archived', archived: true,
  });
  await addInquiry(pg, archived.contact_id, firstInquiryAt);
  const spamOnly = await addContact(pg, { name: 'Spam Only', email: 'spam-only@example.test' });
  await addInquiry(pg, spamOnly.contact_id, firstInquiryAt, { spam: true });

  const m = await crm.completionMetrics();
  assert.equal(m.total, 3); // Nina, inquiry-only, and donor who also inquired; repeat inquiries count once.
  assert.equal(m.fresh, 1);
  assert.equal(m.inProgress, 1);
  assert.equal(m.completed, 1);
  assert.ok(Math.abs(m.completionRate - 1 / 3) < 1e-9);
  assert.ok(Math.abs(m.avgDaysToComplete - 4) < 0.1, `expected about four days from first inquiry, got ${m.avgDaysToComplete}`);
  assert.equal(m.completedThisWeek, 1);
  assert.equal(m.completedThisMonth, 1);
  assert.equal(m.completedWithNote, 1);
  assert.ok(donorTest.contact_id && donorLive.contact_id); // both donation record types were present in the fixture.
});

test('donor-only contacts cannot be completed, while inquiry contacts still require a note', async () => {
  const { crm, user, pg } = await setup();
  const demo = await addContact(pg, { name: 'Demo Donor', type: 'donor', email: 'demo-only@example.test' });
  await addDonation(pg, demo.contact_id, 'demo-only-token');
  const live = await addContact(pg, { name: 'Live Donor', type: 'donor', email: 'live-only@example.test' });
  await addDonation(pg, live.contact_id, 'live-only-token', { provider: 'stripe', isTest: false });
  for (const donor of [demo, live]) {
    await assert.rejects(() => crm.completeContact(donor.contact_id, 'A note', user), err => err.code === 'NO_QUALIFYING_INQUIRY');
    const row = (await pg.query('SELECT status,completed_at,completed_by_user_id,completion_note FROM contacts WHERE contact_id=$1', [donor.contact_id])).rows[0];
    assert.deepEqual(row, { status: 'New', completed_at: null, completed_by_user_id: null, completion_note: null });
  }
  await assert.rejects(() => crm.completeContact(demo.contact_id, '', user), err => err.code === 'NO_COMPLETION_NOTE');
  const result = await crm.completeContact((await crm.getContact(1)).id, 'Resolved inquiry', user);
  assert.ok(result.completedAt);
  const row = (await pg.query('SELECT status,completed_by_user_id,completion_note FROM contacts WHERE contact_id=1')).rows[0];
  assert.deepEqual(row, { status: 'Completed', completed_by_user_id: user.user_id, completion_note: 'Resolved inquiry' });
});

test('dedicated completion route reports donor-only contacts as ineligible', async () => {
  const { pg, user } = await setup();
  const donor = await addContact(pg, { name: 'Donor Only', type: 'donor', email: 'route-donor@example.test' });
  const router = require('../srca-admin/routes/crm');
  const completeRoute = router.stack.find(layer => layer.route?.path?.endsWith('/complete') && layer.route.methods.post);
  assert.ok(completeRoute, 'dedicated completion route is registered');
  const handler = completeRoute.route.stack.at(-1).handle;
  const req = { params: { id: String(donor.contact_id) }, body: { note: 'A note is present' }, user, session: {} };
  const res = { redirect(location) { this.location = location; return this; } };
  let forwardedError;
  await handler(req, res, err => { forwardedError = err; });
  assert.equal(forwardedError, undefined);
  assert.equal(res.location, `/admin/inquiries/${donor.contact_id}#completion`);
  assert.match(req.session.flash.message, /no non-spam inquiry/i);
  const row = (await pg.query('SELECT status,completed_at,completed_by_user_id,completion_note FROM contacts WHERE contact_id=$1', [donor.contact_id])).rows[0];
  assert.deepEqual(row, { status: 'New', completed_at: null, completed_by_user_id: null, completion_note: null });
});

test('generic contact edit cannot complete an inquiry without the completion action', async () => {
  const { crm, user, c, pg } = await setup();
  const router = require('../srca-admin/routes/crm');
  const editRoute = router.stack.find(layer => layer.route?.methods.post &&
    layer.route.stack.at(-1).handle.toString().includes('crm.updateContact'));
  assert.ok(editRoute, 'generic contact edit route is registered');
  const handler = editRoute.route.stack.at(-1).handle;
  const req = { params: { id: String(c.contact_id) }, body: { status: 'Completed', name: 'Should not be saved' }, user, session: {} };
  const res = { redirect(location) { this.location = location; return this; } };
  let forwardedError;
  await handler(req, res, err => { forwardedError = err; });
  assert.equal(forwardedError, undefined);
  assert.equal(res.location, `/admin/inquiries/${c.contact_id}#completion`);
  assert.match(req.session.flash.message, /completion action/i);
  const afterRejectedEdit = (await pg.query('SELECT status, full_name, completed_at, completed_by_user_id, completion_note FROM contacts WHERE contact_id=$1', [c.contact_id])).rows[0];
  assert.equal(afterRejectedEdit.status, 'New');
  assert.equal(afterRejectedEdit.full_name, 'Nina Funder');
  assert.equal(afterRejectedEdit.completed_at, null);
  assert.equal(afterRejectedEdit.completed_by_user_id, null);
  assert.equal(afterRejectedEdit.completion_note, null);

  // Ordinary non-completion status changes remain available through the editor.
  await crm.updateContact(c.contact_id, { status: 'Contacted' }, user);
  const afterNormalEdit = (await pg.query('SELECT status FROM contacts WHERE contact_id=$1', [c.contact_id])).rows[0];
  assert.equal(afterNormalEdit.status, 'Contacted');
});
