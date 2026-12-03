// Newsletter: AI (or template) drafts from approved entries and published
// stories, citation checks, approval, admin-only sending with no duplicates,
// and the unsubscribe link.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
delete process.env.PUBLIC_BASE_URL; delete process.env.STAFF_BASE_URL; delete process.env.ANTHROPIC_API_KEY;
process.env.MAIL_FROM = 'SRCA <news@srca.test>';

// A stand-in for Gemini's generateContent endpoint.
let geminiReply = null; const geminiPrompts = [];
const gemini = createServer((req, res) => {
  let body = ''; req.on('data', c => { body += c; });
  req.on('end', () => {
    geminiPrompts.push(JSON.parse(body));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(geminiReply) }] } }] }));
  });
});
await new Promise(r => gemini.listen(0, '127.0.0.1', r));
process.env.GEMINI_API_URL = `http://127.0.0.1:${gemini.address().port}/models`;

const pg = new PGlite();
const db = { configured: true, query: (sql, params) => pg.query(sql, params), optionalQuery: (sql, params) => pg.query(sql, params),
  transaction: work => pg.transaction(tx => work({ query: (sql, params) => tx.query(sql, params) })) };
require.cache[require.resolve('../srca-admin/lib/db')] = { exports: db };
const sent = [];
require.cache[require.resolve('../srca-admin/lib/mailer')] = { exports: { configured: true, prototypeDeliveryEnabled: true, send: async m => { sent.push(m); return { status: m.to.startsWith('bounce') ? 'failed' : 'sent' }; } } };
const audit = [];
require.cache[require.resolve('../srca-admin/lib/audit')] = { exports: { record: async (req, event, target, details) => audit.push({ event, details }) } };
const express = require('../srca-admin/node_modules/express');
const session = require('../srca-admin/node_modules/express-session');
const ejs = require('../srca-admin/node_modules/ejs');
const permissions = require('../srca-admin/lib/permissions');
const newsletter = require('../srca-admin/lib/newsletter');

const users = { admin: { id: 1, role: 'admin', name: 'Ada Admin', email: 'ada@srca.test', isActive: true }, editor: { id: 2, role: 'editor', name: 'Mo Manager', email: 'mo@srca.test', isActive: true }, field: { id: 3, role: 'field', name: 'Fi', email: 'fi@srca.test', isActive: true, pillarId: 3 } };
let as = 'editor', base, server, cookie = '', entryIds;
async function request(path, body, headers = {}) {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...headers }, body: body ? new URLSearchParams(body) : undefined });
  if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
  return res;
}
const issueFrom = res => Number(res.headers.get('location').split('/').pop());

test.before(async () => {
  await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
  await pg.query(`INSERT INTO staff_users (user_id, email, full_name, role_code, password_hash) VALUES (1, 'ada@srca.test', 'Ada Admin', 'admin', 'x'), (2, 'mo@srca.test', 'Mo Manager', 'editor', 'x')`);
  const b = (await pg.query('SELECT business_id, pillar_id, business_name FROM businesses ORDER BY business_id LIMIT 3')).rows;
  await pg.query('UPDATE businesses SET is_demo=FALSE WHERE business_id=$1', [b[0].business_id]);
  await pg.query('UPDATE businesses SET is_active=FALSE WHERE business_id=$1', [b[2].business_id]);
  entryIds = [];
  for (const [i, status] of [['0', 'approved'], ['1', 'approved'], ['0', 'pending'], ['2', 'approved']]) {
    const row = b[Number(i)];
    entryIds.push((await pg.query(
      `INSERT INTO field_entries (client_id, entry_type, pillar_id, business_id, entry_date, recorded_by, recorded_at, last_change_id, review_status, employees, hours_worked)
       VALUES (gen_random_uuid(), 'business_metrics', $1, $2, '2026-11-15', 1, NOW(), gen_random_uuid(), $3, 4, 160) RETURNING entry_id`, [row.pillar_id, row.business_id, status])).rows[0].entry_id);
  }
  entryIds.push((await pg.query(
    `INSERT INTO field_entries (client_id, entry_type, pillar_id, entry_date, recorded_by, recorded_at, last_change_id, review_status, people_served)
     VALUES (gen_random_uuid(), 'people_served', 1, '2026-11-18', 1, NOW(), gen_random_uuid(), 'approved', 12) RETURNING entry_id`,
  )).rows[0].entry_id);
  const story = (await pg.query(`INSERT INTO content_items (item_type, slug) VALUES ('story', 'mary-bakery') RETURNING item_id`)).rows[0].item_id;
  await pg.query(`INSERT INTO content_versions (item_id, title, summary, body, created_by, published_by, published_at) VALUES ($1, 'Mary opens a bakery', 'A new bakery in Auki.', 'Mary now employs two neighbours.', 1, 1, '2026-11-20')`, [story]);
  await pg.query(`INSERT INTO contacts (contact_type, full_name, email, newsletter_opt_in) VALUES ('donor', 'Dee Donor', 'dee@example.org', TRUE), ('donor', 'Bo Bounce', 'bounce@example.org', TRUE), ('donor', 'No Thanks', 'no@example.org', FALSE)`);
  await pg.query(`INSERT INTO contacts (contact_type, full_name, email, newsletter_opt_in, archived_at) VALUES ('donor', 'Old Archive', 'old@example.org', TRUE, NOW())`);
  const app = express();
  app.set('view engine', 'ejs'); app.set('views', 'srca-admin/views'); app.engine('ejs', ejs.__express);
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: 'test', resave: false, saveUninitialized: true }));
  app.use('/api/public', (req, res, next) => { req.user = null; next(); }, require('../srca-admin/routes/public-api'));
  app.use((req, res, next) => {
    const user = users[as]; req.user = user;
    Object.assign(res.locals, { user, can: p => permissions.can(user, p), roles: permissions.ROLES, path: req.path, screens: [], csrfToken: 't', title: '', flash: null, demoLogin: false, mfaTesting: false, staffWorkspace: false });
    next();
  });
  app.use('/admin/newsletter', require('../srca-admin/routes/newsletter'));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => { server && server.close(); gemini.close(); });

test('only managers and admins see the newsletter screen', async () => {
  as = 'field';
  assert.equal((await request('/admin/newsletter')).status, 403);
  as = 'editor';
  const html = await (await request('/admin/newsletter')).text();
  assert.match(html, /<strong>2<\/strong> contacts/, 'Opted-in, unarchived contacts only');
});

test('public newsletter signup confirms into the shared audience and admin manages it', async () => {
  const post = async (path, body) => fetch(base + path, { method: 'POST', headers: {
    'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', Origin: base,
  }, body: new URLSearchParams(body) });
  assert.equal((await post('/api/public/newsletter/subscribe', { email: 'new@example.org' })).status, 400, 'Consent is required');
  const first = await post('/api/public/newsletter/subscribe', { email: ' New@Example.org ', consent: 'on' });
  assert.equal(first.status, 200);
  assert.match((await first.json()).message, /check your email to confirm/);
  const contact = (await pg.query("SELECT * FROM contacts WHERE email = 'new@example.org'")).rows[0];
  assert.equal(contact.newsletter_opt_in, false, 'Unconfirmed contacts are excluded from sends');
  assert.ok(contact.newsletter_consent_at);
  assert.equal((await post('/api/public/newsletter/subscribe', { email: 'new@example.org', consent: 'on' })).status, 200);
  assert.equal((await pg.query("SELECT count(*)::int AS n FROM contacts WHERE email = 'new@example.org'")).rows[0].n, 1);
  const confirmation = sent.findLast(message => message.to === 'new@example.org');
  assert.equal(confirmation.publicTransactional, true);
  assert.equal(confirmation.storedBody, 'Confirmation link withheld from the email outbox.');
  const token = confirmation.body.match(/confirm\?token=([A-Za-z0-9_-]+)/)[1];
  assert.equal((await fetch(base + `/api/public/newsletter/confirm?token=${token}`)).status, 200, 'GET does not confirm');
  const confirmed = await post('/api/public/newsletter/confirm', { token });
  assert.equal(confirmed.status, 200);
  assert.match(await confirmed.text(), /Your subscription has been confirmed/);
  assert.equal((await pg.query("SELECT newsletter_opt_in FROM contacts WHERE email = 'new@example.org'")).rows[0].newsletter_opt_in, true);
  assert.match((await (await post('/api/public/newsletter/subscribe', { email: 'new@example.org', consent: 'on' })).json()).message, /already subscribed/);

  as = 'editor';
  assert.equal((await request('/admin/newsletter/subscribers')).status, 403, 'Editors cannot access subscriber PII');
  as = 'admin';
  assert.match(await (await request('/admin/newsletter/subscribers')).text(), /new@example.org/);
  const csv = await request('/admin/newsletter/subscribers/export.csv');
  assert.equal(csv.status, 200);
  assert.match(await csv.text(), /new@example.org/);
  const removed = await request(`/admin/newsletter/subscribers/${contact.contact_id}/remove`, {});
  assert.equal(removed.status, 302);
  assert.equal((await pg.query("SELECT newsletter_opt_in FROM contacts WHERE email = 'new@example.org'")).rows[0].newsletter_opt_in, false);
  sent.length = 0;
  as = 'editor';
});

test('without AI the template cites only approved entries and nothing is drafted for an empty period', async () => {
  delete process.env.GEMINI_API_KEY;
  const empty = await request('/admin/newsletter/new', { start: '2025-01-01', end: '2025-01-31' });
  assert.equal(empty.headers.get('location'), '/admin/newsletter');
  const made = await request('/admin/newsletter/new', { start: '2026-11-01', end: '2026-11-30' });
  const id = issueFrom(made);
  const issue = await newsletter.get(id);
  assert.equal(issue.ai_source, 'rules');
  assert.match(issue.body, new RegExp(`\\[entry ${entryIds[0]}\\]`));
  assert.doesNotMatch(issue.body, new RegExp(`\\[entry ${entryIds[2]}\\]`), 'Pending entries are never used');
  assert.doesNotMatch(issue.body, /Mary opens a bakery/);
  assert.ok(issue.body.includes('12 service encounters [entry ' + entryIds[4] + ']'));
  assert.match(issue.body, new RegExp('\\[entry ' + entryIds[1] + '\\]'), 'Legacy flag does not block an approved report');
  assert.doesNotMatch(issue.body, new RegExp('\\[entry ' + entryIds[3] + '\\]'), 'Inactive businesses are excluded');
});

test('an AI draft is checked, edited, approved, tested and sent once by an admin', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  delete require.cache[require.resolve('../srca-admin/lib/ai')];
  delete require.cache[require.resolve('../srca-admin/lib/newsletter')];
  delete require.cache[require.resolve('../srca-admin/routes/newsletter')];
  geminiReply = { entryIds: [entryIds[0]], body: 'Invented 9999 beneficiaries [entry 9999]' };
  // The route module was loaded with the old AI module; use the library directly for this draft.
  const fresh = require('../srca-admin/lib/newsletter');
  const made = await fresh.draft('2026-11-01', '2026-11-30', users.editor);
  assert.equal(made.source, 'gemini');
  const prompt = JSON.stringify(geminiPrompts.at(-1));
  assert.ok(prompt.includes('hoursWorked'));
  assert.doesNotMatch(prompt, /Mary|bakery|neighbours/);
  assert.doesNotMatch(prompt, /dee@example\.org|Ada Admin/, 'No contacts or staff names go to the AI');
  const id = made.id;

  assert.doesNotMatch((await fresh.get(id)).body, /9999|beneficiaries \[entry/);
  await request(`/admin/newsletter/${id}`, { title: 'Needs review', body: 'Invented result [entry 9999]' });
  const refused = await request(`/admin/newsletter/${id}/approve`, {});
  assert.equal((await newsletter.get(id)).status, 'draft', 'A made-up citation blocks approval');
  assert.match(await (await request(`/admin/newsletter/${id}`)).text(), /Entry 9999 isn’t an approved entry/);
  await request(`/admin/newsletter/${id}`, { title: 'November update', body: `Dear friends,\n\nFour people worked 160 hours [entry ${entryIds[0]}].\n\nThank you.` });
  await request(`/admin/newsletter/${id}/approve`, {});
  assert.equal((await newsletter.get(id)).status, 'approved');
  assert.equal((await request(`/admin/newsletter/${id}`, { title: 'Changed', body: 'x' })).status, 302);
  assert.equal((await newsletter.get(id)).title, 'November update', 'Approved issues are locked');

  await request(`/admin/newsletter/${id}/test`, {});
  assert.equal(sent.at(-1).to, 'mo@srca.test');
  assert.match(sent.at(-1).subject, /^\[Test\]/);

  assert.equal((await request(`/admin/newsletter/${id}/send`, {})).status, 403, 'Managers cannot send');
  as = 'admin';
  const before = sent.length;
  await request(`/admin/newsletter/${id}/send`, {});
  for (let i = 0; i < 50 && (await newsletter.get(id)).status !== 'sent'; i++) await new Promise(r => setTimeout(r, 50));
  const mails = sent.slice(before);
  assert.deepEqual(mails.map(m => m.to).sort(), ['bounce@example.org', 'dee@example.org']);
  const dee = mails.find(m => m.to === 'dee@example.org');
  assert.equal(dee.subject, 'November update');
  assert.match(dee.body, /fictional sample records/);
  assert.doesNotMatch(dee.body, /\[entry/, 'Citations are removed from the email');
  assert.match(dee.body, /\/api\/public\/newsletter\/unsubscribe\?c=\d+&t=/);
  const issue = await newsletter.get(id);
  assert.equal(issue.status, 'sent');
  assert.equal(issue.delivered, 1);
  assert.equal(issue.undelivered, 1);
  await request(`/admin/newsletter/${id}/send`, {});
  assert.equal(sent.length, before + 2, 'Sending again sends nothing');

  // Unsubscribe link from the email
  const link = dee.body.match(/(\/api\/public\/newsletter\/unsubscribe\?c=(\d+)&t=([\w-]+))/);
  assert.equal((await fetch(base + link[1].replace(/t=[\w-]+/, 't=forged'))).status, 404);
  const page = await fetch(base + link[1]);
  assert.equal(page.status, 200);
  assert.equal((await pg.query('SELECT newsletter_opt_in FROM contacts WHERE contact_id = $1', [link[2]])).rows[0].newsletter_opt_in, true, 'Opening the link changes nothing');
  const done = await fetch(base + '/api/public/newsletter/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: base }, body: new URLSearchParams({ c: link[2], t: link[3] }) });
  assert.equal(done.status, 200);
  assert.equal((await pg.query('SELECT newsletter_opt_in FROM contacts WHERE contact_id = $1', [link[2]])).rows[0].newsletter_opt_in, false);
  assert.ok(audit.some(a => a.event === 'newsletter.send'));
});


test('provider requests exclude arbitrary personal text and reject invalid source selection', async () => {
  process.env.GEMINI_API_KEY = 'test-key';
  const ai = require('../srca-admin/lib/ai');
  const privateText = 'Private Person private@example.org +15551234567 123 Secret Street';
  const inquiry = { type: privateText, message: privateText, organization: privateText, interests: privateText, givingRange: privateText, supportType: privateText };
  geminiReply = { type: 'other', pillar: null, value: 'low', spam: false };
  await ai.triage(inquiry);
  await ai.draftReply({ name: privateText, organization: privateText }, inquiry, privateText);
  const input = { periodLabel: 'November 2026', entries: [{ id: 42, employees: 3, hoursWorked: 20, note: privateText, businessName: privateText }], stories: [{ title: privateText, body: privateText }] };
  geminiReply = { entryIds: [9999], body: 'A million people helped' };
  const fallback = await ai.newsletterDraft(input);
  assert.equal(fallback.source, 'rules');
  assert.match(fallback.body, /3 report workers; 20 hours worked \[entry 42\]/);
  for (const request of geminiPrompts.slice(-3)) assert.doesNotMatch(JSON.stringify(request), /Private Person|private@example|15551234567|Secret Street|November/);
  assert.doesNotMatch(fallback.body, /9999|million/);
  assert.deepEqual((await newsletter.badCitations('[entry ' + entryIds[1] + ']')).bad, []);
  assert.deepEqual((await newsletter.badCitations('[entry ' + entryIds[3] + ']')).bad, [entryIds[3]]);
});
