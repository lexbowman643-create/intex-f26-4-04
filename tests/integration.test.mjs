import { request as httpRequest } from 'node:http';
// Node fetch may replace Host; raw HTTP is required to exercise virtual hosts.
async function fetch(url, options = {}) {
  if (!options.headers?.Host) return globalThis.fetch(url, options);
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { agent: false, method: options.method || 'GET', headers: options.headers }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve(new Response(options.method === 'HEAD' ? null : Buffer.concat(chunks), { status: res.statusCode, headers: res.headers })));
    });
    req.on('error', reject);
    req.end(options.body == null ? undefined : String(options.body));
  });
}
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { rootCertificates } from 'node:tls';
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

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
  for (const key of Object.keys(env)) if (/^(PG|RDS_|SESSION_SECRET|DEV_LOGIN|MFA_TEST_MODE|NODE_ENV|NODE_TLS_REJECT_UNAUTHORIZED|PHOTO_BUCKET|PUBLIC_BASE_URL|STAFF_BASE_URL)/.test(key)) delete env[key];
  // Prevent the app's development .env loader from leaking a local database
  // or MFA mode into isolated integration tests. Explicit values in `extra`
  // still let individual cases opt into settings they need.
  return {
    ...env,
    NODE_ENV: 'test', PORT: '0', PGHOST: '', PGDATABASE: '', PGUSER: '', MFA_TEST_MODE: '', PRESENTATION_MODE: '',
    ...extra,
  };
}
const production = { PUBLIC_BASE_URL: 'https://srca.4-04.is404.net', STAFF_BASE_URL: 'https://staff.4-04.is404.net', NODE_ENV: 'production', PGHOST: '127.0.0.1', PGPORT: '1', PGDATABASE: 'intex', PGUSER: 'srca_app', PGSSLROOTCERT: ca, SESSION_SECRET: randomBytes(32).toString('hex') };
const serverOutput = new Map(); // base URL -> () => everything the server printed
async function start(t, extra = {}, entry = 'srca-admin/server.js') {
  const child = spawn(process.execPath, [entry], { env: environment(extra), stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => { child.kill(); });
  return await new Promise((resolve, reject) => {
    let output = '';
    const keep = base => serverOutput.set(base, () => output);
    const timer = setTimeout(() => { child.kill(); reject(new Error(output || 'Startup timeout')); }, 15000);
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = output.match(/http:\/\/localhost:(\d+)/);
      if (match && !serverOutput.has(`http://127.0.0.1:${match[1]}`)) { clearTimeout(timer); keep(`http://127.0.0.1:${match[1]}`); resolve(`http://127.0.0.1:${match[1]}`); }
    });
    child.once('exit', code => { clearTimeout(timer); reject(new Error(`Exited ${code}: ${output}`)); });
  });
}
test('public pages, assets, reserved routes and standalone preview', async t => {
  const base = await start(t);
  for (const route of ['/', '/about', '/join', '/donate', '/blog', '/contact', '/privacy-policy', '/terms-and-conditions', '/image-credits', '/site.css', '/site.js', '/coast.png', '/corey-lindley.jpg', '/srca-emblem.png', '/srca-full-logo.png', '/srca-mark.svg', '/app/', '/app/sw.js', '/app/sync.js', '/app/manifest.webmanifest', '/admin-assets/admin.css']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, route);
    assert.equal(res.headers.get('set-cookie'), null, route);
  }
  const home = await (await fetch(base)).text();
  const sw = await (await fetch(base + '/app/sw.js')).text();
  const cachedPaths = sw.match(/const FILES = \[([^\]]+)\]/)[1].match(/'([^']+)'/g).map(value => value.slice(1, -1));
  for (const route of cachedPaths) assert.equal((await fetch(base + route)).status, 200, `Offline cache asset ${route}`);
  const manifest = await (await fetch(base + '/app/manifest.webmanifest')).json();
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.id, '/app/');
  assert.equal(manifest.name, 'SRCA Staff');
  assert.equal(manifest.start_url, '/app/');
  const blog = await (await fetch(base + '/blog')).text();
  const articles = [...new Set([...blog.matchAll(/href="(\/post\/[^\"]+)"/g)].map(match => match[1]))];
  assert.equal(articles.length, 3, 'All three existing stories remain linked from News');
  for (const article of articles) assert.equal((await fetch(base + article)).status, 200, article);
  const donation = await (await fetch(base + '/donate')).text();
  assert.match(donation, /data-donation-form/);
  assert.match(donation, /name="customAmount"/);
  assert.match(donation, /name="frequency"/);
  assert.match(donation, /never sees your card details/);
  assert.equal((await fetch(base + '/missing')).status, 404);
  assert.equal((await fetch(base + '/contact', { method: 'POST' })).status, 405);
  assert.equal((await fetch(base + '/admin', { redirect: 'manual' })).status, 302);
  assert.equal((await fetch(base + '/api/app/session')).status, 401);
  assert.equal((await fetch(base + '/login')).status, 200);
  const standalone = await start(t, {}, 'srca-website/server.mjs');
  assert.equal(await (await fetch(standalone)).text(), home);
});
test('staff session, CSRF, admin pages and field entry sync', async t => {
  const base = await start(t);
  const { waitForCode } = require('./fixtures/email-code.cjs');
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
  assert.equal((await request('/login', { method: 'POST' })).status, 403);
  const credentials = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' } };
  const password = await request('/login', { ...credentials, body: new URLSearchParams({ _csrf: token, email: 'admin@srca.test', password: 'srca-demo-password' }) });
  assert.equal(password.headers.get('location'), '/login/code');
  const codeToken = (await (await request('/login/code')).text()).match(/name="_csrf" value="([^"]+)"/)[1];
  const code = await waitForCode(serverOutput.get(base), 'admin@srca.test');
  const signedIn = await request('/login/code', { ...credentials, body: new URLSearchParams({ _csrf: codeToken, code }) });
  assert.equal(signedIn.status, 302);
  for (const route of ['/admin', '/admin/users', '/admin/businesses', '/admin/employees', '/admin/entries', '/admin/audit', '/admin/exports', '/admin/content', '/account']) assert.equal((await request(route)).status, 200, route);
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
test('normal password login emails a 6-digit code and reaches admin', async t => {
  const base = await start(t);
  const { waitForCode } = require('./fixtures/email-code.cjs');
  let cookie = '';
  async function request(route, body) {
    const res = await fetch(base + route, { redirect: 'manual', method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: body ? new URLSearchParams(body) : undefined });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return res;
  }
  const token = (await (await request('/login')).text()).match(/name="_csrf" value="([^"]+)"/)[1];
  const res = await request('/login', { _csrf: token, email: 'admin@srca.test', password: 'srca-demo-password' });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login/code');
  assert.equal((await request('/admin')).status, 302, 'Password alone must not sign in');
  const page = await request('/login/code');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /ad•••@srca\.test/);
  const csrf = html.match(/name="_csrf" value="([^"]+)"/)[1];
  const code = await waitForCode(serverOutput.get(base), 'admin@srca.test');
  const wrong = String((Number(code) + 1) % 1000000).padStart(6, '0');
  assert.equal((await request('/login/code', { _csrf: csrf, code: wrong })).status, 401);
  // Asking again right away is refused; the first code still works.
  assert.equal((await request('/login/code/resend', { _csrf: csrf })).status, 429);
  const verified = await request('/login/code', { _csrf: csrf, code });
  assert.equal(verified.status, 302);
  assert.equal(verified.headers.get('location'), '/admin');
  assert.equal((await request('/admin')).status, 200);
});
test('sign-in codes work once, expire, and stop after five wrong tries', async () => {
  const emailCode = require('../srca-admin/lib/email-code');
  const user = { id: 7, email: 'staff@example.org', name: 'Staff' };
  const req = { session: {} };
  const log = console.log; let printed = '';
  console.log = line => { printed += line + '\n'; };
  try { assert.deepEqual(await emailCode.issue(req, user), { ok: true, logged: true }); } finally { console.log = log; }
  const code = printed.match(/: (\d{6})/)[1];
  assert.equal(req.session.emailCode.hash.includes(code), false, 'Only a hash is kept');
  assert.equal(emailCode.check(req, { id: 8 }, code), 'none', 'Another user cannot use it');
  assert.equal(emailCode.check(req, user, '000000' === code ? '111111' : '000000'), 'wrong');
  assert.equal(emailCode.check(req, user, code.slice(0, 3) + ' ' + code.slice(3)), 'ok', 'Spaces are ignored');
  assert.equal(emailCode.check(req, user, code), 'none', 'A code works once');
  console.log = () => {};
  try { await emailCode.issue({ session: {} }, user); } finally { console.log = log; }
  const expired = { session: { emailCode: { ...req.session.emailCode, userId: 7, expires: Date.now() - 1, salt: 'x', hash: '00' } } };
  assert.equal(emailCode.check(expired, user, '123456'), 'expired');
  assert.equal((await emailCode.issue({ session: { emailCode: { userId: 7, sentAt: Date.now(), sends: 1 } } }, user)).reason, 'wait');
  assert.equal((await emailCode.issue({ session: { emailCode: { userId: 7, sentAt: 0, sends: 5 } } }, user)).reason, 'limit');
  assert.equal(emailCode.maskEmail('calvin@gmail.com'), 'ca•••@gmail.com');
});
test('production never prints sign-in codes; without email the sign-in stops', () => {
  const code = `
    const assert=require('node:assert/strict');
    require.cache[require.resolve('./srca-admin/lib/db')]={exports:{configured:false,query:async()=>null,transaction:async()=>null}};
    const emailCode=require('./srca-admin/lib/email-code');
    let printed='';const log=console.log;console.log=l=>{printed+=l;};console.error=()=>{};
    emailCode.issue({session:{}},{id:1,email:'a@b.org',name:'A'}).then(r=>{
      console.log=log;assert.deepEqual(r,{ok:false,reason:'mail'});assert.equal(/\d{6}/.test(printed),false);console.log('ok');});
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment({ NODE_ENV: 'production' }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ok/);
});
test('production uses one fixed PORT and serves all public images/fonts under unchanged CSP', async t => {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = await start(t, { ...production, PORT: String(port) });
  assert.equal(new URL(base).port, String(port));
  const headers = { Host: 'srca.4-04.is404.net', 'X-Forwarded-Proto': 'https' };
  const images = new Set();
  for (const route of ['/', '/about', '/join', '/donate', '/contact']) {
    const res = await fetch(base + route, { headers });
    assert.equal(res.status, 200, route);
    assert.match(res.headers.get('content-security-policy'), /img-src 'self' data: blob:/);
    assert.match(res.headers.get('content-security-policy'), /style-src 'self'/);
    const html = await res.text();
    for (const match of html.matchAll(/<img\b[^>]*src="([^"]+)"/g)) images.add(match[1]);
  }
  assert.ok(images.size > 0);
  const news = await fetch(base + '/blog', { headers });
  assert.equal(news.status, 503);
  assert.match(await news.text(), /News is temporarily unavailable/);
  for (const src of images) {
    assert.ok(src.startsWith('/') && !src.startsWith('//'), src);
    const res = await fetch(base + src, { headers });
    assert.equal(res.status, 200, src);
    assert.match(res.headers.get('content-type'), /^image\//);
    assert.ok((await res.arrayBuffer()).byteLength > 100);
  }
  const css = await (await fetch(base + '/site.css', { headers })).text();
  assert.doesNotMatch(css, /@import|https?:\/\//);
  const fonts = [...css.matchAll(/url\((\/fonts\/[^)]+)\)/g)].map(match => match[1]);
  assert.equal(fonts.length, 5);
  for (const font of fonts) {
    const res = await fetch(base + font, { headers });
    assert.equal(res.status, 200, font);
    assert.match(res.headers.get('content-type'), /^font\/woff2/);
  }
  assert.equal(await (await fetch(base + '/health')).text(), 'ok');
});
test('production liveness and public pages survive unavailable database', async t => {
  const base = await start(t, production);
  for (const method of ['GET', 'HEAD']) {
    const health = await fetch(base + '/health', { method, headers: { Host: 'staff.4-04.is404.net' }, redirect: 'manual' });
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('set-cookie'), null);
    assert.equal(health.headers.get('location'), null);
  }
  assert.equal((await fetch(base, { headers: { Host: 'srca.4-04.is404.net' }, redirect: 'manual' })).status, 308);
  for (const route of ['/', '/site.css', '/site.js', '/app/', '/app/sw.js', '/admin-assets/admin.css']) {
    assert.equal((await fetch(base + route, { headers: { Host: /^\/(app|admin-assets)/.test(route) ? 'staff.4-04.is404.net' : 'srca.4-04.is404.net', 'X-Forwarded-Proto': 'https' } })).status, 200, route);
  }
  const staffHeaders = { Host: 'staff.4-04.is404.net', 'X-Forwarded-Proto': 'https' };
  const login = await fetch(base + '/login', { headers: staffHeaders });
  assert.equal(login.status, 200);
  const cssPath = (await login.text()).match(/href="(\/admin-assets\/admin\.css\?v=[a-f0-9]{16})"/)?.[1];
  assert.ok(cssPath, 'Staff templates reference the versioned stylesheet');
  const css = await fetch(base + cssPath, { headers: staffHeaders });
  assert.equal(css.status, 200);
  const digest = createHash('sha256').update(Buffer.from(await css.arrayBuffer())).digest('hex').slice(0, 16);
  assert.equal(cssPath, '/admin-assets/admin.css?v=' + digest);
});
test('production rejects unsafe configuration', () => {
  for (const [overrides, expected] of [
    [{ PUBLIC_BASE_URL: '' }, /PUBLIC_BASE_URL/],
    [{ STAFF_BASE_URL: '' }, /STAFF_BASE_URL/],
    [{ STAFF_BASE_URL: 'https://srca.4-04.is404.net' }, /distinct hosts/],
    [{ STAFF_BASE_URL: 'http://staff.4-04.is404.net' }, /HTTPS origin/],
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

test('hosted testing requires a password; production ignores DEV_LOGIN and defaults to the email code', async t => {
  for (const mode of ['', 'off', 'true', 'on']) {
    const base = await start(t, { NODE_ENV: 'production', DEV_LOGIN: 'on', MFA_TEST_MODE: mode }, 'tests/fixtures/auth-server.cjs');
    let cookie = '';
    async function request(route, body) {
      const res = await fetch(base + route, { redirect: 'manual', method: body ? 'POST' : 'GET', headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) }, body: body ? new URLSearchParams(body) : undefined });
      if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      return res;
    }
    const html = await (await request('/login')).text();
    assert.doesNotMatch(html, /action="\/dev-login"/);
    const token = html.match(/name="_csrf" value="([^"]+)"/)[1];
    assert.equal((await request('/dev-login', { _csrf: token, email: 'admin@srca.test' })).status, 404);
    assert.equal((await request('/login/code')).headers.get('location'), '/login');
    for (const password of ['', 'incorrect-password']) {
      assert.equal((await request('/login', { _csrf: token, email: 'admin@srca.test', password })).status, 401);
      assert.equal((await request('/admin')).status, 302);
    }
    const login = await request('/login', { _csrf: token, email: 'admin@srca.test', password: 'test-password-12345' });
    assert.equal(login.status, 302);
    assert.equal(login.headers.get('location'), mode === 'on' ? '/admin' : '/login/code');
    const admin = await request('/admin');
    if (mode === 'on') {
      assert.equal(admin.status, 200);
      const state = await admin.json();
      assert.equal(state.mfaBypassed, true);
      assert.ok(state.events.includes('auth.mfaTestBypass'));
    } else {
      assert.equal(admin.status, 302, 'Correct password alone must not authenticate');
      const codeHtml = await (await request('/login/code')).text();
      const csrf = codeHtml.match(/name="_csrf" value="([^"]+)"/)[1];
      assert.equal((await request('/login/code', { _csrf: csrf, code: 'invalid' })).status, 401);
      assert.equal((await request('/admin')).status, 302);
      const { waitForCode } = require('./fixtures/email-code.cjs');
      const ok = await request('/login/code', { _csrf: csrf, code: await waitForCode(serverOutput.get(base), 'admin@srca.test') });
      assert.equal(ok.headers.get('location'), '/admin');
      assert.equal((await request('/admin')).status, 200);
    }
  }
});

test('testing mode preserves forced password changes', async t => {
  const base = await start(t, { NODE_ENV: 'production', DEV_LOGIN: 'on', MFA_TEST_MODE: 'on', TEST_FORCE_PASSWORD_CHANGE: 'on' }, 'tests/fixtures/auth-server.cjs');
  const initial = await fetch(base + '/login');
  const token = (await initial.text()).match(/name="_csrf" value="([^"]+)"/)[1];
  const res = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Cookie: initial.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: token, email: 'admin@srca.test', password: 'test-password-12345' }) });
  assert.equal(res.headers.get('location'), '/login/password');
});

test('turning testing off invalidates sessions that skipped MFA', () => {
  const code = `
    const assert=require('node:assert/strict');
    require.cache[require.resolve('./srca-admin/lib/users')]={exports:{}};
    require.cache[require.resolve('./srca-admin/lib/audit')]={exports:{}};
    const {loadUser}=require('./srca-admin/lib/middleware');
    let destroyed=false,redirected=false;
    loadUser({session:{userId:1,mfaBypassed:true,destroy:cb=>{destroyed=true;cb();}}},
      {redirect:url=>{assert.ok(url.startsWith('/login?next='), 'rejected sessions should keep the destination');redirected=true;}},()=>{throw Error('Must not authenticate');})
      .then(()=>{assert.ok(destroyed&&redirected);});
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment({ NODE_ENV: 'production', MFA_TEST_MODE: 'off' }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('legacy DEV_LOGIN setting cannot restore passwordless sign-in', async t => {
  for (const flag of ['', 'off']) {
    const base = await start(t, { DEV_LOGIN: flag });
    const html = await (await fetch(base + '/login')).text();
    assert.equal(html.includes('action="/dev-login"'), false);
  }
});
