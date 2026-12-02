// University project board: problems, applications (public API or from an
// inquiry), rubric scores, decisions, milestones and admin-only fund release.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
delete process.env.PUBLIC_BASE_URL; delete process.env.STAFF_BASE_URL;
const pg = new PGlite();
const db = { configured: true, query: (sql, params) => pg.query(sql, params), optionalQuery: (sql, params) => pg.query(sql, params),
  transaction: work => pg.transaction(tx => work({ query: (sql, params) => tx.query(sql, params) })) };
require.cache[require.resolve('../srca-admin/lib/db')] = { exports: db };
const audit = [];
require.cache[require.resolve('../srca-admin/lib/audit')] = { exports: { record: async (req, event, target, details) => audit.push({ event, target, details }) } };
const express = require('../srca-admin/node_modules/express');
const session = require('../srca-admin/node_modules/express-session');
const ejs = require('../srca-admin/node_modules/ejs');
const permissions = require('../srca-admin/lib/permissions');

let base, server, as = 'admin';
const users = { admin: { id: 1, role: 'admin', name: 'Ada Admin', isActive: true }, editor: { id: 2, role: 'editor', name: 'Mo Manager', isActive: true }, field: { id: 3, role: 'field', name: 'Fi Field', isActive: true, pillarId: 1 } };
let cookie = '';
async function request(path, body, headers = {}) {
  const res = await fetch(base + path, { method: body ? 'POST' : 'GET', redirect: 'manual',
    headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...headers }, body: body ? new URLSearchParams(body) : undefined });
  if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
  return res;
}

test.before(async () => {
  await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
  await pg.query(`INSERT INTO staff_users (user_id, email, full_name, role_code, password_hash) VALUES (1, 'a@srca.test', 'Ada Admin', 'admin', 'x'), (2, 'm@srca.test', 'Mo Manager', 'editor', 'x')`);
  const contact = (await pg.query(`INSERT INTO contacts (contact_type, full_name, email, organization) VALUES ('university', 'Pat Student', 'pat@byu.edu', 'BYU') RETURNING contact_id`)).rows[0].contact_id;
  await pg.query(`INSERT INTO inquiries (inquiry_id, contact_id, inquiry_type, university_program, message) VALUES (41, $1, 'university', 'BYU Information Systems', 'Our capstone team wants to build a water-point map.')`, [contact]);
  const app = express();
  app.set('view engine', 'ejs'); app.set('views', 'srca-admin/views'); app.engine('ejs', ejs.__express);
  app.use(express.urlencoded({ extended: false })); app.use(express.json());
  app.use(session({ secret: 'test', resave: false, saveUninitialized: true }));
  app.use((req, res, next) => {
    const user = users[as]; req.user = user;
    Object.assign(res.locals, { user, can: p => permissions.can(user, p), roles: permissions.ROLES, path: req.path, screens: [], csrfToken: 't', title: '', flash: null, demoLogin: false, mfaTesting: false, staffWorkspace: false });
    next();
  });
  app.use('/api/public', require('../srca-admin/routes/public-api'));
  app.use('/admin/university', require('../srca-admin/routes/university'));
  server = app.listen(0, '127.0.0.1');
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

test('managers run the board; staff cannot open it', async () => {
  as = 'field';
  assert.equal((await request('/admin/university')).status, 403);
  as = 'editor';
  assert.equal((await request('/admin/university')).status, 200);
  const posted = await request('/admin/university/problems/new', { title: 'Map every water point', description: 'Village water points are not mapped.', pillarId: '2', budgetUsd: '1500', status: 'open' });
  assert.equal(posted.status, 302);
  const html = await (await request('/admin/university')).text();
  assert.match(html, /Map every water point/);
  assert.match(html, /Add an application/);
});

test('public teams can see open problems and apply', async () => {
  const { problems } = await (await request('/api/public/university-problems')).json();
  assert.equal(problems.length, 1);
  const bad = await fetch(base + '/api/public/university-applications', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base }, body: JSON.stringify({ problemId: problems[0].id, teamName: '' }) });
  assert.equal(bad.status, 400);
  const ok = await fetch(base + '/api/public/university-applications', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base },
    body: JSON.stringify({ problemId: problems[0].id, teamName: 'Team Wai', university: 'USP', contactName: 'Lia', contactEmail: 'lia@usp.ac.fj', proposal: 'A plan to survey and map every water point with local youth, using phones offline.', requestedUsd: 900 }) });
  assert.equal(ok.status, 200);
  const elsewhere = await fetch(base + '/api/public/university-applications', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' }, body: '{}' });
  assert.equal(elsewhere.status, 403);
});

test('an application can start from a university inquiry, then be scored, approved and funded', async () => {
  as = 'editor';
  const form = await (await request('/admin/university?inquiry=41')).text();
  assert.match(form, /pat@byu\.edu/);
  assert.match(form, /BYU Information Systems/);
  assert.match(form, /name="inquiryId" value="41"/);
  const problemId = (await pg.query('SELECT problem_id FROM university_problems')).rows[0].problem_id;
  const missing = await request('/admin/university/applications/new', { inquiryId: '41', problemId: String(problemId), teamName: '', university: 'BYU', contactName: 'Pat', contactEmail: 'pat@byu.edu', proposal: 'x' });
  assert.equal(missing.headers.get('location'), '/admin/university#add-application');
  assert.match(await (await request('/admin/university')).text(), /value="pat@byu\.edu"/, 'Draft kept after an error');
  const added = await request('/admin/university/applications/new', { inquiryId: '41', problemId: String(problemId), teamName: 'Cougar Capstone', university: 'BYU Information Systems', contactName: 'Pat Student', contactEmail: 'pat@byu.edu', proposal: 'Water-point map.', requestedUsd: '600' });
  const id = Number(added.headers.get('location').split('/').pop());
  assert.equal((await pg.query('SELECT inquiry_id FROM university_applications WHERE application_id = $1', [id])).rows[0].inquiry_id, 41);
  assert.match(await (await request('/admin/university?inquiry=41')).text(), /already on the board/);

  const criteria = (await pg.query('SELECT criterion_id FROM rubric_criteria ORDER BY sort_order')).rows;
  await request(`/admin/university/applications/${id}/scores`, Object.fromEntries(criteria.map(c => [`points_${c.criterion_id}`, '4'])));
  assert.match(await (await request('/admin/university')).text(), /16 \/ 20/);
  await request(`/admin/university/applications/${id}/decision`, { status: 'approved' });
  await request(`/admin/university/applications/${id}/milestones`, { title: 'Survey done', dueDate: '2027-02-01', amountUsd: '300' });
  const mid = (await pg.query('SELECT milestone_id FROM milestones WHERE application_id = $1', [id])).rows[0].milestone_id;
  assert.equal((await request(`/admin/university/applications/${id}/milestones/${mid}/release`, {})).status, 403, 'Managers cannot release money');
  await request(`/admin/university/applications/${id}/milestones/${mid}/report`, { report: 'Surveyed 42 water points.' });
  const page = await (await request(`/admin/university/applications/${id}`)).text();
  assert.match(page, /Ready for an Admin to release/);
  assert.equal((await request(`/admin/university/applications/${id}/milestones/${mid}/release`, {})).status, 403);
  as = 'admin';
  assert.match(await (await request(`/admin/university/applications/${id}`)).text(), /Release US\$300/);
  assert.equal((await request(`/admin/university/applications/${id}/milestones/${mid}/release`, {})).status, 302);
  assert.equal((await pg.query('SELECT status FROM milestones WHERE milestone_id = $1', [mid])).rows[0].status, 'released');
  assert.ok(audit.some(a => a.event === 'university.releaseFunds' && a.details.amountUsd === 300));
  assert.ok(audit.some(a => a.event === 'university.applicationAdd' && a.details.inquiryId === 41));
});
