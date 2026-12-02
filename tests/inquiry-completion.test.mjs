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

async function setup() {
  const pg = new PGlite();
  await pg.exec(SCHEMA);
  const rawUser = (await pg.query(`INSERT INTO staff_users (full_name,email,role_code,password_hash,is_active) VALUES ('Test Staff','staff@srca.test','editor','scrypt$test$hash',true) RETURNING *`)).rows[0];
  const user = { ...rawUser, id: rawUser.user_id }; // lib code reads user.id
  const c = (await pg.query(`INSERT INTO contacts (contact_type,full_name,email,status) VALUES ('funder','Nina Funder','nina@example.com','New') RETURNING *`)).rows[0];
  const db = {
    configured: true,
    query: (sql, args) => pg.query(sql, args),
    optionalQuery: (sql, args) => pg.query(sql, args),
    transaction: work => pg.transaction(tx => work({ query: (sql, args) => tx.query(sql, args) })),
  };
  // Fresh module state per test so each test uses its own database.
  delete require.cache[DB_PATH];
  delete require.cache[CRM_PATH];
  require.cache[DB_PATH] = { exports: db };
  const crm = require(CRM_PATH);
  return { pg, crm, user, c };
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

test('completion metrics: totals, rate, avg time, weekly/monthly', async () => {
  const { crm, user, pg } = await setup();
  // One New, one Completed today, one In progress (on top of setup's 'New').
  await pg.query(`INSERT INTO contacts (contact_type,full_name,email,status) VALUES ('other','A','a@x.com','New')`);
  await pg.query(`INSERT INTO contacts (contact_type,full_name,email,status,completed_at,completed_by_user_id,completion_note,created_at) VALUES ('other','B','b@x.com','Completed',NOW(),$1,'n1', NOW()-INTERVAL '2 days')`, [user.user_id]);
  await pg.query(`INSERT INTO contacts (contact_type,full_name,email,status) VALUES ('other','C','c@x.com','In conversation')`);
  const m = await crm.completionMetrics();
  assert.equal(m.total, 4);
  assert.equal(m.fresh, 2);   // 'New' (setup's Nina + A)
  assert.equal(m.inProgress, 1);
  assert.equal(m.completed, 1);
  assert.ok(Math.abs(m.completionRate - 0.25) < 1e-9);
  assert.ok(typeof m.avgDaysToComplete === 'number');
  assert.ok(m.completedThisWeek >= 1);
  assert.ok(m.completedThisMonth >= 1);
});
