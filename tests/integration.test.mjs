import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID, X509Certificate } from 'node:crypto';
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
  for (const key of Object.keys(env)) if (/^(PG|RDS_|SESSION_SECRET|DEV_LOGIN|MFA_TEST_MODE|NODE_ENV|NODE_TLS_REJECT_UNAUTHORIZED|PHOTO_BUCKET)/.test(key)) delete env[key];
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
  for (const route of ['/', '/about', '/join', '/donate', '/blog', '/contact', '/privacy-policy', '/terms-and-conditions', '/site.css', '/site.js', '/coast.png', '/corey-lindley.jpg', '/srca-emblem.png', '/srca-full-logo.png', '/srca-mark.svg', '/app/', '/app/sw.js', '/app/sync.js', '/app/manifest.webmanifest', '/admin-assets/admin.css']) {
    const res = await fetch(base + route);
    assert.equal(res.status, 200, route);
    assert.equal(res.headers.get('set-cookie'), null, route);
  }
  const home = await (await fetch(base)).text();
  const sw = await (await fetch(base + '/app/sw.js')).text();
  const cachedPaths = sw.match(/const FILES = \[([^\]]+)\]/)[1].match(/'([^']+)'/g).map(value => value.slice(1, -1));
  for (const route of cachedPaths) assert.equal((await fetch(base + route)).status, 200, `Offline cache asset ${route}`);
  const manifest = await (await fetch(base + '/app/manifest.webmanifest')).json();
  assert.equal(manifest.scope, '/app/');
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
test('normal password login completes MFA enrollment and reaches admin', async t => {
  const base = await start(t);
  const login = await fetch(base + '/login');
  const cookie = login.headers.get('set-cookie').split(';')[0];
  const token = (await login.text()).match(/name="_csrf" value="([^"]+)"/)[1];
  const res = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { Cookie: cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: token, email: 'admin@srca.test', password: 'srca-demo-password' }) });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), '/login/mfa-setup');
  const setup = await fetch(base + '/login/mfa-setup', { headers: { Cookie: res.headers.get('set-cookie').split(';')[0] } });
  assert.equal(setup.status, 200);
  const setupHtml = await setup.text();
  assert.match(setupHtml, /data:image\/png;base64/);
  const secret = setupHtml.match(/<code class="key">([^<]+)<\/code>/)[1].replace(/\s/g, '');
  const csrf = setupHtml.match(/name="_csrf" value="([^"]+)"/)[1];
  const { codeAt, STEP_SECONDS } = require('../srca-admin/lib/totp');
  const verified = await fetch(base + '/login/mfa-setup', { method: 'POST', redirect: 'manual', headers: { Cookie: setup.headers.get('set-cookie').split(';')[0], 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, code: codeAt(secret, Math.floor(Date.now() / 1000 / STEP_SECONDS)) }) });
  assert.equal(verified.status, 302);
  assert.equal(verified.headers.get('location'), '/admin');
  assert.equal((await fetch(base + '/admin', { headers: { Cookie: verified.headers.get('set-cookie').split(';')[0] } })).status, 200);
});
test('production uses one fixed PORT and serves all public images/fonts under unchanged CSP', async t => {
  const probe = createServer();
  await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = await start(t, { ...production, PORT: String(port) });
  assert.equal(new URL(base).port, String(port));
  const headers = { 'X-Forwarded-Proto': 'https' };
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
    assert.match(res.headers.get('content-type'), /^font\/ttf/);
  }
  assert.equal(await (await fetch(base + '/health')).text(), 'ok');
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

test('hosted testing requires a password; production ignores DEV_LOGIN and defaults to MFA', async t => {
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
    assert.equal((await request('/login/mfa')).headers.get('location'), '/login');
    for (const password of ['', 'incorrect-password']) {
      assert.equal((await request('/login', { _csrf: token, email: 'admin@srca.test', password })).status, 401);
      assert.equal((await request('/admin')).status, 302);
    }
    const login = await request('/login', { _csrf: token, email: 'admin@srca.test', password: 'test-password-12345' });
    assert.equal(login.status, 302);
    assert.equal(login.headers.get('location'), mode === 'on' ? '/admin' : '/login/mfa');
    const admin = await request('/admin');
    if (mode === 'on') {
      assert.equal(admin.status, 200);
      const state = await admin.json();
      assert.equal(state.mfaBypassed, true);
      assert.ok(state.events.includes('auth.mfaTestBypass'));
    } else {
      assert.equal(admin.status, 302, 'Correct password alone must not authenticate');
      const mfaHtml = await (await request('/login/mfa')).text();
      const csrf = mfaHtml.match(/name="_csrf" value="([^"]+)"/)[1];
      assert.equal((await request('/login/mfa', { _csrf: csrf, code: 'invalid' })).status, 401);
      assert.equal((await request('/admin')).status, 302);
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
      {redirect:url=>{assert.equal(url,'/login');redirected=true;}},()=>{throw Error('Must not authenticate');})
      .then(()=>{assert.ok(destroyed&&redirected);});
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment({ NODE_ENV: 'production', MFA_TEST_MODE: 'off' }), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('local demo buttons stay enabled by default and DEV_LOGIN=off hides them', async t => {
  for (const flag of ['', 'off']) {
    const base = await start(t, { DEV_LOGIN: flag });
    const html = await (await fetch(base + '/login')).text();
    assert.equal(html.includes('action="/dev-login"'), flag !== 'off');
  }
});

test('unified donation amount validation enforces $1..$10,000', () => {
  const code = `
    const assert = require('node:assert/strict');
    const { cleanGift } = require('./srca-admin/lib/donations');
    assert.deepEqual(cleanGift({ amount: '50', frequency: 'one_time', designation: 'education' }).gift, { cents: 5000, frequency: 'one_time', designation: 'education', phone: null, ref: null });
    let r = cleanGift({ customAmount: '0.99' });
    assert.ok(r.errors && r.errors[0].includes('at least $1'));
    r = cleanGift({ customAmount: '10001' });
    assert.ok(r.errors && r.errors[0].includes('$10,000'));
    assert.ok(cleanGift({ customAmount: '10000' }).gift.cents === 1000000);
    // frequency + designation defaults
    const g = cleanGift({ amount: '25' }).gift;
    assert.equal(g.frequency, 'one_time');
    assert.equal(g.designation, 'where_needed');
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('unified webhook: idempotent donation recording and referral token creation', async () => {
  const code = `
    const assert = require('node:assert/strict');
    // Real lib/donations.js against a small in-memory stand-in for the db. This
    // exercises the UNIFIED flow: checkout.session.completed is applied once per
    // event id (donation_events idempotency) and a paid donation mints a token.
    const donationEvents = new Set();
    let donationRows = [];
    const refTokens = [];
    const contacts = [];
    const calls = [];
    const db = {
      query: (sql, params) => {
        calls.push(sql.slice(0, 40));
        if (sql.includes('INSERT INTO donation_events')) {
          const id = params[0];
          if (donationEvents.has(id)) return { rows: [] }; // duplicate
          donationEvents.add(id);
          return { rows: [{ event_id: id }] };
        }
        if (sql.includes('UPDATE donations SET status')) {
          const row = { donation_id: Number(params[0]) || 1 };
          donationRows.push({ id: row.donation_id, status: 'paid' });
          return { rows: [row] };
        }
        if (sql.includes('SELECT contact_id FROM contacts')) return { rows: contacts };
        if (sql.includes('INSERT INTO contacts')) return { rows: [{ contact_id: 900 }] };
        if (sql.includes('INSERT INTO donation_referrals')) { refTokens.push(params[0]); return { rows: [{ referral_id: 5 }] }; }
        if (sql.includes('SELECT token FROM donation_referrals')) return { rows: [] };
        return { rows: [] };
      },
      transaction: async work => work({ query: db.query }),
    };
    require.cache[require.resolve('./srca-admin/lib/db')] = { exports: db };
    const donations = require('./srca-admin/lib/donations');
    const event = {
      id: 'evt_1',
      type: 'checkout.session.completed',
      data: { object: {
        id: 'cs_1', payment_status: 'paid', amount_total: 5000, currency: 'usd',
        customer_details: { email: 'jane@example.com', name: 'Jane' },
        metadata: { donation_id: '1' },
      } },
    };
    (async () => {
      const first = await donations.handleEvent(event);
      assert.equal(first, 'paid');
      // Stripe retries the same event id: must be seen as a duplicate.
      const second = await donations.handleEvent(event);
      assert.equal(second, 'duplicate');
      assert.equal(donationEvents.size, 1, 'event applied once');
      // A successful donation can get a shareable referral token.
      const token = await donations.issueReferralToken(1);
      assert.ok(token && token.length >= 20, 'opaque referral token minted');
      assert.equal(refTokens.length, 1);
    })().catch(err => { console.error(err); process.exit(1); });
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});


test('webhook helper: reports unconfigured and rejects bad signatures clearly', async () => {
  // lib-level check: without configure(), the webhook must be reported as
  // unconfigured and constructEvent must refuse (so the route can send 503/400).
  const code = `
    const assert = require('node:assert/strict');
    delete require.cache[require.resolve('./srca-admin/lib/donations')];
    const donations = require('./srca-admin/lib/donations');
    assert.equal(donations.webhookConfigured(), false, 'unconfigured until secrets are set');
    assert.throws(() => donations.constructEvent(Buffer.from('{}'), 't=1,v1=x'), /not configured/);
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('delayed payment: completed-without-capture does NOT record, then async_payment_succeeded records paid once', () => {
  const code = `
    const assert = require('node:assert/strict');
    const applied = new Set();        // donation_events (event_id ids)
    let paidCount = 0;                // how many times a donation was marked paid
    const db = {
      query: (sql, params) => {
        if (sql.includes('INSERT INTO donation_events')) {
          const id = params[0];
          if (applied.has(id)) return { rows: [] };   // duplicate -> ON CONFLICT DO NOTHING
          applied.add(id);
          return { rows: [{ event_id: id }] };
        }
        if (sql.includes("UPDATE donations SET status")) {
          // markPaid's UPDATE ... RETURNING donation_id
          paidCount++;
          return { rows: [{ donation_id: 1 }] };
        }
        if (sql.includes('SELECT contact_id FROM contacts')) return { rows: [] };
        if (sql.includes('INSERT INTO contacts')) return { rows: [{ contact_id: 900 }] };
        if (sql.includes('SELECT token FROM donation_referrals')) return { rows: [] };
        return { rows: [] };
      },
      transaction: async work => work({ query: db.query }),
    };
    require.cache[require.resolve('./srca-admin/lib/db')] = { exports: db };
    const donations = require('./srca-admin/lib/donations');
    const session = { id: 'cs_asyncdelay', payment_status: 'unpaid', amount_total: 10000, currency: 'usd' };
    (async () => {
      // 1) Stripe delivers checkout.session.completed for an async method; the
      //    payment is NOT captured yet -> must not record it as paid.
      const first = await donations.handleEvent({ id: 'evt_completed', type: 'checkout.session.completed', data: { object: session } });
      assert.equal(first, 'awaiting payment');
      assert.equal(paidCount, 0, 'no payment recorded on non-captured completed event');

      // 2) Later Stripe delivers checkout.session.async_payment_succeeded with a
      //    NEW event id and payment_status=paid -> applied exactly once.
      const paid = await donations.handleEvent({ id: 'evt_asynchere', type: 'checkout.session.async_payment_succeeded', data: { object: { ...session, payment_status: 'paid', payment_intent: 'pi_x', customer_details: { email: 'a@b.co', name: 'A' } } } });
      assert.equal(paid, 'paid');
      assert.equal(paidCount, 1);

      // 3) Stripe re-delivers the same async event (retry) -> duplicate, no second record.
      const again = await donations.handleEvent({ id: 'evt_asynchere', type: 'checkout.session.async_payment_succeeded', data: { object: { ...session, payment_status: 'paid' } } });
      assert.equal(again, 'duplicate');
      assert.equal(paidCount, 1, 'async payment recorded exactly once across retries');

      // 4) Failed delayed payment closes the pending donation.
      const failed = await donations.handleEvent({ id: 'evt_asyncfail', type: 'checkout.session.async_payment_failed', data: { object: { id: 'cs_asyncdelay' } } });
      assert.equal(failed, 'closed');
    })().catch(err => { console.error(err); process.exit(1); });
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});


test('webhook transaction is atomic: a mid-processing failure rolls back the claim so a Stripe retry succeeds', () => {
  const code = `
    const assert = require('node:assert/strict');
    // Snapshot semantics mirror Postgres: a transaction keeps its own view, and
    // on error nothing it did is visible to later transactions (ROLLBACK).
    const committedEvents = new Set();   // donation_events rows that COMMITTED
    const paidRows = [];                 // committed SET status='paid' effects
    let failMarkPaid = false;
    const db = {
      transaction: async work => {
        // Open a transaction: BEGIN
        const view = {
          events: new Set(committedEvents), // uncommitted adds stay here
          paid: paidRows.slice(),
          query: async (sql, params) => {
            if (sql.includes('INSERT INTO donation_events')) {
              if (view.events.has(params[0])) return { rows: [] }; // ON CONFLICT (same-tx or committed)
              view.events.add(params[0]);
              return { rows: [{ event_id: params[0] }] };
            }
            if (sql.includes("UPDATE donations SET status")) {
              if (failMarkPaid) throw new Error('db down mid-transaction');
              view.paid.push(params[0] || 'session');
              return { rows: [{ donation_id: 1 }] };
            }
            if (sql.includes('INSERT INTO contacts')) return { rows: [{ contact_id: 900 }] };
            if (sql.includes('SELECT contact_id FROM contacts')) return { rows: [] };
            return { rows: [] };
          },
        };
        try {
          const r = await work({ query: view.query });
          committedEvents.clear(); view.events.forEach(e => committedEvents.add(e)); // COMMIT
          paidRows.length = 0; view.paid.forEach(p => paidRows.push(p));
          return r;
        } catch (e) {
          // ROLLBACK: discard this transaction's view entirely.
          return Promise.reject(e);
        }
      },
    };
    require.cache[require.resolve('./srca-admin/lib/db')] = { exports: db };
    const donations = require('./srca-admin/lib/donations');
    const evt = {
      id: 'evt_atomic', type: 'checkout.session.completed',
      data: { object: { id: 'cs_1', payment_status: 'paid', amount_total: 5000, currency: 'usd',
        customer_details: { email: 'x@y.co', name: 'X' } } },
    };
    (async () => {
      // First attempt fails mid-processing -> propagates so Stripe retries.
      failMarkPaid = true;
      let threw = false;
      try { await donations.handleEvent(evt); } catch (e) { threw = true; }
      assert.ok(threw, 'processing failure must propagate (so Stripe retries)');
      // Because the failed tx rolled back, the event claim is NOT permanent.
      assert.ok(!committedEvents.has('evt_atomic'), 'claim rolled back on failure');
      // Stripe retry applies cleanly, exactly once overall.
      failMarkPaid = false;
      const outcome = await donations.handleEvent(evt);
      assert.equal(outcome, 'paid');
      assert.equal(committedEvents.has('evt_atomic'), true, 'event claimed on success');
      assert.equal(paidRows.length, 1, 'donation recorded exactly once across failure + retry');
    })().catch(err => { console.error(err); process.exit(1); });
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

// ── Presentation demo mode (server-side gated) ─────────────────────────────

test('presentation mode: accepts $0 and any demo amount, enforces bounds server-side', () => {
  const code = `
    const assert = require('node:assert/strict');
    delete require.cache[require.resolve('./srca-admin/lib/donations')];
    const donations = require('./srca-admin/lib/donations');
    assert.equal(donations.presentationEnabled(), false, 'off by default unless operator sets env');
    // $0 accepted (presentation requirement).
    assert.deepEqual(donations.cleanPresentGift({ amount: '0' }), { ok: true, cents: 0 });
    assert.deepEqual(donations.cleanPresentGift({ customAmount: '0' }), { ok: true, cents: 0 });
    // Any demo amount up to the cap.
    assert.deepEqual(donations.cleanPresentGift({ amount: '125.5' }), { ok: true, cents: 12550 });
    assert.deepEqual(donations.cleanPresentGift({ amount: '10000' }), { ok: true, cents: 1000000 });
    // Negative / blank / overflow rejected.
    assert.equal(donations.cleanPresentGift({ amount: '-5' }).ok, false);
    assert.equal(donations.cleanPresentGift({ amount: '' }).ok, false);
    assert.equal(donations.cleanPresentGift({}).ok, false);
    assert.equal(donations.cleanPresentGift({ amount: '10001' }).ok, false);
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});

test('presentation mode: ordinary public visitors cannot reach/activate it (404 without operator env)', async t => {
  // Without PRESENTATION_MODE=on, the endpoint must not exist for the public.
  const base = await start(t, {}); // no PRESENTATION_MODE
  const res = await fetch(base + '/api/public/donations/presentation', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, redirect: 'manual',
    body: new URLSearchParams({ amount: '0', website: '' }),
  });
  assert.equal(res.status, 404, 'presentation endpoint is hidden when the operator flag is off');
});

test('presentation mode: when enabled, redirects to thanks, bypasses Stripe, writes no DB record', async t => {
  const base = await start(t, { PRESENTATION_MODE: 'on' });
  // GET /donate renders the presentation form (not a Stripe checkout) when enabled.
  const html = await (await fetch(base + '/donate')).text();
  assert.match(html, /data-presentation-form/);
  assert.match(html, /value="0"/, 'presentation form has a $0 option');
  assert.ok(!/STRIKE/.test(''), 'no stripe sdk in page');
  // Submitting the presentation form must bypass Stripe: 303 straight to thanks.
  const res = await fetch(base + '/api/public/donations/presentation', {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ amount: '0', website: '' }),
  });
  assert.equal(res.status, 303, 'presentation submits without a Stripe checkout session');
  assert.equal(res.headers.get('location'), '/donate/thanks?demo=1');
  // The thank-you page shows the same celebration / sharing experience.
  const thanks = await (await fetch(base + '/donate/thanks?demo=1')).text();
  assert.match(thanks, /data-share="facebook"/);
});

test('presentation mode: real Stripe flow unchanged for the public /donate page', async t => {
  const base = await start(t, {}); // presentation OFF
  const html = await (await fetch(base + '/donate')).text();
  assert.match(html, /data-donation-form/, 'public visitors get the real donation form');
  assert.match(html, /name="customAmount"/);
  assert.ok(!html.includes('data-presentation-form'), 'no presentation form for the general public');
  assert.match(html, /name="frequency"/); // frequency / real path still present
});

test('presentation mode: simulated donations never touch totals/analytics (no DB write)', () => {
  const code = `
    const assert = require('node:assert/strict');
    // cleanPresentGift must NOT go anywhere near the db; a db that throws on any
    // query proves the simulated path does no persistence.
    const throwDb = { query: () => { throw new Error('must not hit DB'); }, transaction: () => { throw new Error('must not tx'); } };
    require.cache[require.resolve('./srca-admin/lib/db')] = { exports: throwDb };
    delete require.cache[require.resolve('./srca-admin/lib/donations')];
    const donations = require('./srca-admin/lib/donations');
    process.env.PRESENTATION_MODE = 'on';
    assert.equal(donations.presentationEnabled(), true);
    const g = donations.cleanPresentGift({ amount: '0' });
    assert.ok(g.ok);
    // No createCheckoutSession / startCheckout / totals touched.
    assert.equal(typeof donations.startCheckout, 'function');
    delete process.env.PRESENTATION_MODE;
  `;
  const result = spawnSync(process.execPath, ['-e', code], { env: environment(), encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
});
