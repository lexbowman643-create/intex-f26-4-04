import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

test('database setup applies owner grants before schema and stops on grant failure', () => {
  for (const failDefaults of [false, true]) {
    const script = `
      const assert = require('node:assert/strict');
      const calls = [];
      const fs = require('node:fs');
      const defaults = fs.readFileSync('srca-admin/db/owner-defaults.sql', 'utf8');
      const schema = fs.readFileSync('srca-admin/db/schema.sql', 'utf8');
      const db = {
        configured: true,
        transaction: async work => {
          calls.push('begin');
          try {
            await work({ query: async sql => {
              if (sql === defaults) {
                calls.push('defaults');
                if (${failDefaults}) throw new Error('Run as srca_owner');
              } else { assert.equal(sql, schema); calls.push('schema'); }
            }});
            calls.push('commit');
          } catch (err) { calls.push('rollback'); throw err; }
        },
        pool: {
          query: async () => { calls.push('list'); return { rows: [] }; },
          end: async () => {
            calls.push('end');
            assert.deepEqual(calls, ${JSON.stringify(failDefaults ? ['begin', 'defaults', 'rollback', 'end'] : ['begin', 'defaults', 'schema', 'commit', 'list', 'end'])});
            console.log('verified-setup-order');
          }
        }
      };
      require.cache[require.resolve('./srca-admin/lib/db')] = { exports: db };
      require('./srca-admin/scripts/db-setup');
    `;
    const result = spawnSync(process.execPath, ['-e', script], { env: environment(), encoding: 'utf8' });
    assert.equal(result.status, failDefaults ? 1 : 0, result.stderr);
    assert.match(result.stdout, /verified-setup-order/);
    if (failDefaults) assert.match(result.stderr, /Run as srca_owner/);
  }
});

const temp = mkdtempSync(path.join(tmpdir(), 'srca-test-'));
const ca = path.join(temp, 'ca.pem');
writeFileSync(ca, rootCertificates[0]);
test.after(() => rmSync(temp, { recursive: true, force: true }));
function environment(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PG|RDS_|SESSION_SECRET|DEV_LOGIN|NODE_ENV|NODE_TLS_REJECT_UNAUTHORIZED|PHOTO_BUCKET)/.test(key)) delete env[key];
  return { ...env, NODE_ENV: 'test', PORT: '0', ...extra };
}
const production = { NODE_ENV: 'production', PGHOST: '127.0.0.1', PGPORT: '1', PGDATABASE: 'intex', PGUSER: 'srca_app', PGSSLROOTCERT: ca, SESSION_SECRET: randomBytes(32).toString('hex') };
async function start(t, extra = {}, entry = 'srca-admin/server.js') {
  const child = spawn(process.execPath, [entry], { env: environment(extra), stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill(); });
  return await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(output || 'Startup timeout')); }, 15000);
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/http:\/\/localhost:(\d+)/);
      if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Exited ${code}: ${output}`)); });
  });
}
test('public pages, assets, reserved routes and standalone preview', async t => {
  const base = await start(t);
  for (const route of ['/', '/about', '/join', '/blog', '/contact', '/privacy-policy', '/terms-and-conditions', '/site.css', '/site.js', '/coast.png', '/app/', '/app/sw.js', '/app/sync.js', '/app/manifest.webmanifest', '/admin-assets/admin.css']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, route);
    assert.equal(res.headers.get('set-cookie'), null, route);
  }
  const home = await (await fetch(base)).text();
  const article = home.match(/href="(\/post\/[^\"]+)"/)[1];
  assert.equal((await fetch(base + article)).status, 200);
  assert.equal((await fetch(base + '/missing')).status, 404);
  assert.equal((await fetch(base + '/contact', { method: 'POST' })).status, 405);
  assert.equal((await fetch(base + '/admin', { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(base + '/api/app/session')).status, 401);
  assert.equal((await fetch(base + '/login')).status, 200);
  const standalone = await start(t, {}, 'srca-website/server.mjs');
  assert.equal(await (await fetch(standalone)).text(), home);
});
test('staff session, CSRF, admin pages and field entry sync', async t => {
  const base = await start(t, { DEV_LOGIN: 'on' });
  let cookie = '';
  async function request(route, options = {}) {
    const res = await fetch(base + route, { ...options, redirect: 'manual', headers: { Cookie: cookie, ...options.headers } });
    const updated = res.headers.get('set-cookie');
    if (updated) cookie = updated.split(';')[0];
    return res;
  }
  const login = await request('/login');
  const html = await login.text();
  const token = html.match(/name="_csrf" value="([^"]+)"/)[1];
  assert.equal((await request('/dev-login', { method: 'POST' })).status, 403);
  const signedIn = await request('/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: token, email: 'admin@srca.test' }) });
  assert.equal(signedIn.status, 302);
  for (const route of ['/admin', '/admin/users', '/admin/entries', '/admin/audit', '/admin/exports', '/admin/content', '/account']) assert.equal((await request(route)).status, 200, route);
  const session = await (await request('/api/app/session')).json();
  assert.equal(session.user.role, 'admin');
  assert.equal((await request('/api/app/reference')).status, 200);
  const sync = await request('/api/app/entries/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken }, body: JSON.stringify({ entries: [] }) });
  assert.equal(sync.status, 200);
  assert.deepEqual(await sync.json(), { results: [] });
  const entry = { clientId: randomUUID(), changeId: randomUUID(), baseVersion: 0, entryType: 'business_metrics', businessId: 1, entryDate: '2026-11-30', periodMonth: '2026-11', employees: 3, hoursWorked: 40, monthlyRevenue: 100, photos: [] };
  for (let attempt = 0; attempt < 2; attempt++) {
    const saved = await request('/api/app/entries/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken }, body: JSON.stringify({ entries: [entry] }) });
    assert.equal(saved.status, 200);
    const reply = await saved.json();
    assert.equal(reply.results[0].result, 'saved', JSON.stringify(reply));
  }
  const mine = await (await request('/api/app/entries')).json();
  assert.equal(mine.entries.length, 1);
  assert.equal(mine.entries[0].clientId, entry.clientId);
  assert.equal((await request(`/api/app/photos/${randomUUID()}`)).status, 404);
});
test('normal password login reaches MFA setup', async t => {
  const base = await start(t);
  const login = await fetch(base + '/login');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const token = (await login.text()).match(/name="_csrf" value="([^"]+)"/)[1];
  const res = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: token, email: 'admin@srca.test', password: 'srca-demo-password' }) });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login/mfa-setup');
  const setup = await fetch(base + '/login/mfa-setup', { headers: { Cookie: res.headers.get('set-cookie').split(';')[0] } });
  assert.equal(setup.status, 200);
  assert.match(await setup.text(), /data:image\/png;base64/);
});
test('production liveness and public pages survive unavailable database', async t => {
  const base = await start(t, production);
  for (const method of ['GET', 'HEAD']) {
    const health = await fetch(base + '/health', { method, redirect: 'manual' });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('set-cookie'), null);
    assert.equal(health.headers.get('location'), null);
  }
  assert.equal((await fetch(base, { redirect: 'manual' })).status, 301);
  for (const route of ['/', '/site.css', '/site.js', '/app/', '/app/sw.js', '/admin-assets/admin.css']) {
    assert.equal((await fetch(base + route, { headers: { 'X-Forwarded-Proto': 'https' } })).status, 200, route);
  }
});
test('production rejects unsafe configuration', () => {
  for (const [overrides, expected] of [
    [{ PGHOST: '' }, /demo mode is disabled/],
    [{ PGSSL: 'off' }, /TLS cannot be disabled/],
    [{ NODE_TLS_REJECT_UNAUTHORIZED: '0' }, /TLS verification cannot be disabled/],
    [{ PGSSLROOTCERT: '' }, /PGSSLROOTCERT/],
    [{ SESSION_SECRET: '' }, /SESSION_SECRET/],
    [{ SESSION_SECRET: 'weak-secret' }, /SESSION_SECRET/],
    [{ SESSION_SECRET: 'a'.repeat(64) }, /SESSION_SECRET/],
  ]) {
    const result = spawnSync(process.execPath, ['srca-admin/server.js'], { env: environment({ ...production, ...overrides }), encoding: 'utf8', timeout: 10000 });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
  }
});
test('database pool enables certificate verification with supplied CA', () => {
  const result = spawnSync(process.execPath, ['-e', "const d=require('./srca-admin/lib/db'); console.log(JSON.stringify(d.pool.options.ssl)); d.pool.end();"], { env: environment(production), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const ssl = JSON.parse(result.stdout);
  assert.equal(ssl.rejectUnauthorized, true);
  assert.equal(ssl.ca, rootCertificates[0]);
});
test('deployment CA bundle parses and loads for the intex application connection', () => {
  const bundlePath = path.resolve('certs/global-bundle.pem');
  const bundle = readFileSync(bundlePath, 'utf8');
  const certificates = bundle.match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g);
  assert.ok(certificates?.length);
  assert.doesNotMatch(bundle, /PRIVATE KEY/);
  for (const pem of certificates) {
    const certificate = new X509Certificate(pem);
    assert.equal(certificate.ca, true);
    assert.match(certificate.subject, /Amazon RDS/);
  }
  const result = spawnSync(process.execPath, ['-e', "const d=require('./srca-admin/lib/db'); console.log(JSON.stringify({database:d.pool.options.database,user:d.pool.options.user,ssl:d.pool.options.ssl})); d.pool.end();"], { env: environment({ ...production, PGSSLROOTCERT: bundlePath }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.database, 'intex');
  assert.equal(config.user, 'srca_app');
  assert.equal(config.ssl.rejectUnauthorized, true);
  assert.equal(config.ssl.ca, bundle);
});
