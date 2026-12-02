import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const publicHost = 'srca.4-04.is404.net';
const staffHost = 'staff.4-04.is404.net';
test('origin validation rejects opaque cross-origin and unproven requests', () => {
  const { isSameOrigin } = require('../srca-admin/lib/request-origin');
  const expected = `https://${staffHost}`;
  const check = headers => isSameOrigin({ get: name => headers[name] }, expected);
  assert.equal(check({ origin: expected }), true);
  assert.equal(check({ origin: 'null', 'sec-fetch-site': 'same-origin' }), true);
  assert.equal(check({ referer: expected + '/login' }), true);
  assert.equal(check({ 'sec-fetch-site': 'same-origin' }), true);
  for (const headers of [
    {}, { origin: 'null' }, { origin: 'null', referer: expected + '/login' },
    { origin: 'null', 'sec-fetch-site': 'same-site' },
    { origin: 'null', 'sec-fetch-site': 'cross-site' },
    { origin: 'https://evil.test', 'sec-fetch-site': 'same-origin' },
    { origin: 'malformed', referer: expected + '/login' },
    { referer: 'https://evil.test', 'sec-fetch-site': 'same-origin' },
  ]) assert.equal(check(headers), false, JSON.stringify(headers));
});
test('Facebook and Stripe generate separate canonical URLs despite hostile request headers', () => {
  const result = spawnSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const crypto = require('node:crypto');
    require.cache[require.resolve('./srca-admin/lib/db')] = { exports: {
      query: async () => ({ rows: [{ donation_id: 1 }] })
    } };
    const req = { protocol: 'http', get: () => 'attacker.test' };
    const fb = require('./srca-admin/lib/facebook');
    const uri = 'https://${staffHost}/auth/facebook/callback';
    const dialog = new URL(fb.dialogUrl(req, 'state-value'));
    assert.equal(dialog.searchParams.get('redirect_uri'), uri);
    assert.equal(dialog.searchParams.get('state'), 'state-value');
    assert.equal(fb.baseUrl(req), 'https://${staffHost}');
    let calls = 0;
    global.fetch = async url => {
      calls++;
      if (calls === 1) {
        assert.equal(new URL(url).searchParams.get('redirect_uri'), uri);
        return { ok: true, json: async () => ({ access_token: 'test-token' }) };
      }
      return { ok: true, json: async () => ({ id: '123', name: 'Staff' }) };
    };
    (async () => {
      assert.equal((await fb.profileFromCode(req, 'test-code')).facebookId, '123');
      const donations = require('./srca-admin/lib/donations');
      global.fetch = async (url, options) => {
        assert.equal(options.body.get('success_url'), 'https://${publicHost}/donate/thanks?session_id={CHECKOUT_SESSION_ID}');
        assert.equal(options.body.get('cancel_url'), 'https://${publicHost}/donate?cancelled=1');
        return { ok: true, json: async () => ({ id: 'cs_test', url: 'https://checkout.stripe.com/test' }) };
      };
      await donations.startCheckout(req, donations.cleanGift({ amount: 25 }).gift);
      const raw = '{ "id": "evt_test", "type": "test" }';
      const time = Math.floor(Date.now()/1000);
      const signature = crypto.createHmac('sha256', 'test-webhook').update(time + '.' + raw).digest('hex');
      assert.equal(donations.verifyWebhook(raw, 't=' + time + ',v1=' + signature).id, 'evt_test');
      assert.equal(donations.verifyWebhook(raw + ' ', 't=' + time + ',v1=' + signature), null);
    })().catch(err => { console.error(err); process.exitCode = 1; });
  `], { encoding: 'utf8', env: { ...process.env, NODE_ENV: 'test', PUBLIC_BASE_URL: `https://${publicHost}`, STAFF_BASE_URL: `https://${staffHost}`, FACEBOOK_APP_ID: 'test', FACEBOOK_APP_SECRET: 'test-secret', STRIPE_SECRET_KEY: 'sk_test_fake', STRIPE_WEBHOOK_SECRET: 'test-webhook' } });
  assert.equal(result.status, 0, result.stderr);
});
async function start(t, production = false) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PG|RDS_|PHOTO_BUCKET|FACEBOOK_|STRIPE_)/.test(key)) delete env[key];
  // Empty values prevent lib/env.js from loading database settings from a
  // developer's ignored .env file, keeping the unavailable-database checks deterministic.
  Object.assign(env, { NODE_ENV: 'test', DEV_LOGIN: 'on', PORT: '0', PGHOST: '', PGDATABASE: '', PGUSER: '', PUBLIC_BASE_URL: `https://${publicHost}`, STAFF_BASE_URL: `https://${staffHost}` });
  if (production) Object.assign(env, { NODE_ENV: 'production', SESSION_SECRET: randomBytes(32).toString('hex') });
  const child = spawn(process.execPath, [production ? 'tests/fixtures/hostname-production.cjs' : 'srca-admin/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(output)); }, 15000);
    child.stderr.on('data', c => { output += c; });
    child.stdout.on('data', c => {
      output += c;
      const match = output.match(/localhost:(\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.on('exit', () => { clearTimeout(timer); reject(new Error(output)); });
  });
}
function call(port, host, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, path, method, headers: { Host: host, ...headers } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end(body);
  });
}
test('production uses canonical HTTPS redirects and a host-only secure cookie', async t => {
  const port = await start(t, true);
  const redirect = await call(port, staffHost, '/login?next=%2Fapp%2F');
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, `https://${staffHost}/login?next=%2Fapp%2F`);
  const headers = { 'X-Forwarded-Proto': 'https' };
  const login = await call(port, staffHost, '/login', { headers });
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0];
  assert.match(cookie, /^__Host-srca\.sid=/);
  for (const flag of ['Path=/', 'HttpOnly', 'Secure', 'SameSite=Lax']) assert.ok(cookie.includes(flag));
  assert.doesNotMatch(cookie, /Domain=/i);
  const csrf = login.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const logout = await call(port, staffHost, '/logout', { method: 'POST', headers: { ...headers, Origin: `https://${staffHost}`, Cookie: cookie.split(';')[0], 'x-csrf-token': csrf } });
  assert.equal(logout.status, 302);
  assert.match(logout.headers['set-cookie'][0], /^__Host-srca\.sid=;/);
  assert.match(logout.headers['set-cookie'][0], /Secure/);
  assert.equal((await call(port, publicHost, '/', { headers })).headers['set-cookie'], undefined);
  assert.equal((await call(port, 'evil.example', '/', { headers: { 'X-Forwarded-Host': staffHost } })).status, 421);
  assert.equal((await call(port, `${publicHost}:443`, '/', { headers })).status, 200);
  assert.equal((await call(port, `${staffHost.toUpperCase()}:443`, '/login', { headers })).status, 200);
  assert.equal((await call(port, `${publicHost}:444`, '/', { headers })).status, 421);
  assert.equal((await call(port, `${publicHost}:443`, '/login', { headers })).status, 404);
});
test('host boundaries reject wrong-host routes, spoofed hosts and API writes', async t => {
  const port = await start(t);
  for (const path of ['/admin', '/ADMIN/users', '/login', '/logout', '/account', '/auth/facebook/callback', '/auth/facebook/data-deletion', '/app/', '/app/sw.js', '/admin-assets/admin.css', '/api/app/session', '/api/app/entries/sync']) {
    for (const method of ['GET', 'POST']) {
      const res = await call(port, publicHost, path, { method });
      assert.equal(res.status, 404, `${method} ${path}`);
      assert.equal(res.headers['set-cookie'], undefined);
    }
  }
  for (const path of ['/api/public/inquiries', '/api/public/stripe/webhook']) assert.equal((await call(port, staffHost, path, { method: 'POST' })).status, 404);
  assert.equal((await call(port, 'attacker.test', '/login', { headers: { 'X-Forwarded-Host': staffHost } })).status, 421);
  assert.equal((await call(port, publicHost, '/login', { headers: { 'X-Forwarded-Host': staffHost } })).status, 404);
  assert.equal((await call(port, 'internal-health-host', '/health')).text, 'ok');
  assert.equal((await call(port, staffHost, '/')).headers.location, '/admin');
  for (const path of ['/about', '/donate', '/blog', '/post/example', '/site.css']) {
    assert.equal((await call(port, staffHost, path)).status, 404, `Public page not served on staff: ${path}`);
  }
  for (const path of ['/', '/contact', '/donate', '/blog', '/site.js', '/field-migration', '/field-migration.js']) {
    const res = await call(port, publicHost, path);
    assert.equal(res.status, 200, path); assert.equal(res.headers['set-cookie'], undefined);
  }
  const form = { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `https://${publicHost}` }, body: '{}' };
  assert.equal((await call(port, publicHost, '/api/public/inquiries', form)).status, 503, 'Reaches database guard');
  assert.equal((await call(port, publicHost, '/api/public/donations/checkout', form)).status, 503);
  assert.equal((await call(port, publicHost, '/api/public/inquiries', { ...form, headers: { ...form.headers, Origin: `https://${staffHost}` } })).status, 403);
  assert.equal((await call(port, publicHost, '/api/public/stripe/webhook', form)).status, 503, 'Unconfigured webhook is retryable; no session or CSRF required');
  assert.equal((await call(port, staffHost, '/auth/facebook/data-deletion', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'signed_request=invalid' })).status, 400);
});
test('staff authentication, CSRF and field synchronization survive the split', async t => {
  const port = await start(t);
  let cookie = '';
  async function staff(path, options = {}) {
    const res = await call(port, staffHost, path, { ...options, headers: { Cookie: cookie, Origin: `https://${staffHost}`, ...options.headers } });
    if (res.headers['set-cookie']) cookie = res.headers['set-cookie'][0].split(';')[0];
    return res;
  }
  const login = await staff('/login');
  const csrf = login.text.match(/name="_csrf" value="([^"]+)"/)[1];
  const post = { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: `https://${staffHost}` }, body: new URLSearchParams({ _csrf: csrf, email: 'field@srca.test' }).toString() };
  assert.equal((await staff('/dev-login', { ...post, headers: { ...post.headers, Origin: `https://${publicHost}` } })).status, 403);
  assert.equal((await staff('/dev-login', post)).status, 302);
  assert.equal((await staff('/account')).status, 200);
  const session = JSON.parse((await staff('/api/app/session')).text);
  const rejected = await staff('/api/app/entries/sync', { method: 'POST', headers: { Origin: `https://${publicHost}`, 'x-csrf-token': session.csrfToken } });
  assert.equal(rejected.status, 403);
  assert.deepEqual(JSON.parse(rejected.text), { error: 'origin' });
  for (const [path, payload] of [['entries', { entries: [] }], ['shifts', { shifts: [] }]]) {
    const res = await staff(`/api/app/${path}/sync`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken }, body: JSON.stringify(payload) });
    assert.equal(res.status, 200, res.text);
  }
  assert.equal((await staff('/app/sw.js')).status, 200);
  assert.equal((await staff('/field-migration')).status, 200);
  const logout = await staff('/logout', { method: 'POST', headers: { 'x-csrf-token': session.csrfToken } });
  assert.equal(logout.status, 302);
  assert.equal((await staff('/api/app/session')).status, 401);
});
