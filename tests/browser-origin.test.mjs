import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
import selfsigned from 'selfsigned';
const require = createRequire(import.meta.url);
const { waitForCode } = require('./fixtures/email-code.cjs');

test('real HTTPS browser forms retain provenance, CSRF, email-code sign-in and hostname boundaries', { timeout: 120000 }, async t => {
  const pem = await selfsigned.generate([{ name: 'commonName', value: 'srca.test' }], { days: 1, keySize: 2048 });
  let backend;
  const observed = [];
  const proxy = createServer({ key: pem.private, cert: pem.cert }, (req, res) => {
    // A real hostile sibling site, not mocked browser request headers.
    if (req.url.startsWith('/__attack')) {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Referrer-Policy': req.url.includes('opaque') ? 'no-referrer' : 'strict-origin' });
      return res.end('<!doctype html><title>Test attacker</title><form method="post"><button>Send</button></form>');
    }
    if (req.method === 'POST') observed.push({
      path: req.url, host: req.headers.host, origin: req.headers.origin ?? null,
      referer: req.headers.referer ?? null, site: req.headers['sec-fetch-site'] ?? null,
    });
    const upstream = request({ hostname: '127.0.0.1', port: backend, method: req.method, path: req.url,
      headers: { ...req.headers, 'x-forwarded-proto': 'https' } }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    upstream.on('error', () => { res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  const port = proxy.address().port;
  const staff = `https://staff.srca.test:${port}`;
  const publicSite = `https://public.srca.test:${port}`;
  const attacker = `https://attacker.srca.test:${port}`;
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (/^(PG|RDS_|FACEBOOK_|STRIPE_|PHOTO_BUCKET|MAIL_|GEMINI_|ANTHROPIC_)/.test(key)) delete env[key];
  Object.assign(env, { NODE_ENV: 'production', PORT: '0', SESSION_SECRET: randomBytes(32).toString('hex'),
    MFA_TEST_MODE: 'off', PUBLIC_BASE_URL: publicSite, STAFF_BASE_URL: staff });
  const child = spawn(process.execPath, ['tests/fixtures/browser-server.cjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let output = '';
  backend = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(output)), 15000);
    child.stderr.on('data', c => { output += c; });
    child.stdout.on('data', c => {
      output += c;
      const match = output.match(/localhost:(\d+)/);
      if (match) { clearTimeout(timer); resolve(Number(match[1])); }
    });
    child.on('exit', () => { clearTimeout(timer); reject(new Error(output)); });
  });
  const browser = await chromium.launch({
    ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}),
    headless: true, args: ['--no-proxy-server', '--host-resolver-rules=MAP *.srca.test 127.0.0.1'],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ ignoreHTTPSErrors: true });
  const page = await context.newPage();
  const submit = async (page, selector, path) => {
    const response = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === path);
    await page.locator(selector).click();
    return response;
  };
  const initial = await page.goto(staff + '/login');
  assert.equal(initial.headers()['referrer-policy'], 'same-origin');
  // A login tab loaded before the fix retains the old policy. Exercise its
  // native submission rather than inventing Origin/Fetch Metadata headers.
  await page.locator('head').evaluate(head => {
    const meta = document.createElement('meta'); meta.name = 'referrer'; meta.content = 'no-referrer'; head.append(meta);
  });
  await page.locator('[name=email]').fill('admin@srca.test');
  await page.locator('[name=password]').fill('incorrect-password');
  const legacyLogin = await submit(page, 'form[action="/login"] button', '/login');
  assert.equal(legacyLogin.status(), 401, 'Reaches password validation, not origin rejection');
  assert.equal(observed.at(-1).origin, 'null');
  assert.equal(observed.at(-1).referer, null);
  assert.equal(observed.at(-1).site, 'same-origin');
  await page.goto(staff + '/login');
  await page.locator('[name=email]').fill('admin@srca.test');
  await page.locator('[name=password]').fill('srca-demo-password');
  assert.equal((await submit(page, 'form[action="/login"] button', '/login')).status(), 302);
  await page.waitForURL(staff + '/login/code');
  assert.equal(observed.at(-1).origin, staff);
  assert.equal(observed.at(-1).site, 'same-origin');
  assert.equal(observed.at(-1).referer, staff + '/login');
  await page.locator('[name=code]').fill(await waitForCode(() => output, 'admin@srca.test'));
  assert.equal((await submit(page, 'form[action="/login/code"] button', '/login/code')).status(), 302);
  await page.waitForURL(staff + '/admin');
  const cookie = (await context.cookies(staff)).find(c => c.name === '__Host-srca.sid');
  assert.ok(cookie?.secure && cookie.httpOnly);
  assert.equal(cookie.sameSite, 'Lax');
  assert.equal(cookie.domain, 'staff.srca.test');
  assert.equal((await context.cookies(publicSite)).length, 0);

  await page.goto(staff + '/admin/users/new');
  await page.locator('[name=name]').fill('Browser Regression');
  await page.locator('[name=email]').fill('browser-regression@example.invalid');
  assert.equal(await page.locator('[name=pillarId]').inputValue(), 'all');
  // A temporary password is already suggested, visible, and can be replaced.
  const suggested = await page.locator('[name=password]').inputValue();
  assert.match(suggested, /^[a-z]+-[a-z]+-\d{4}-[a-z]+$/);
  assert.equal(await page.locator('[name=password]').getAttribute('type'), 'text');
  assert.equal(await page.locator('[name=confirmPassword]').count(), 0, 'No retyping');
  await page.getByRole('button', { name: 'New suggestion' }).click();
  assert.notEqual(await page.locator('[name=password]').inputValue(), suggested);
  const temporary = 'test-only-tide-coral-7268';
  await page.locator('[name=password]').fill(temporary);
  assert.equal((await submit(page, 'form[action="/admin/users/new"] button[type=submit]', '/admin/users/new')).status(), 302);
  await page.waitForURL(staff + '/admin/users');
  assert.match(await page.locator('main').innerText(), /Browser Regression/);
  assert.doesNotMatch(await page.locator('main').innerText(), /test-only-tide-coral-7268/);
  const firstTime = await browser.newContext({ ignoreHTTPSErrors: true });
  const employee = await firstTime.newPage();
  await employee.goto(staff + '/login');
  await employee.locator('[name=email]').fill('browser-regression@example.invalid');
  await employee.locator('[name=password]').fill(temporary);
  assert.equal((await submit(employee, 'form[action="/login"] button', '/login')).status(), 302);
  await employee.waitForURL(staff + '/login/password');
  assert.equal(await employee.evaluate(async () => (await fetch('/api/app/session')).status), 401);
  const replacement = 'test-only-fresh-password-1368';
  await employee.locator('input[type=password]').first().fill(replacement);
  await employee.locator('input[type=password]').last().fill(replacement);
  assert.equal((await submit(employee, 'form[action="/login/password"] button', '/login/password')).status(), 302);
  await employee.waitForURL(staff + '/login/code');
  assert.equal(await employee.evaluate(async () => (await fetch('/api/app/session')).status), 401);
  await employee.locator('[name=code]').fill(await waitForCode(() => output, 'browser-regression@example.invalid'));
  assert.equal((await submit(employee, 'form[action="/login/code"] button', '/login/code')).status(), 302);
  await employee.waitForURL(staff + '/app/');
  await firstTime.close();
  const csrf = await page.locator('form[action="/logout"] [name=_csrf]').inputValue();

  // Valid stolen token + sibling-origin cookie must still fail the origin check.
  for (const opaque of [false, true]) {
    const attack = await context.newPage();
    await attack.goto(attacker + '/__attack' + (opaque ? '?opaque' : ''));
    await attack.locator('form').evaluate((form, { target, csrf }) => {
      form.action = target;
      const input = document.createElement('input'); input.name = '_csrf'; input.value = csrf; form.append(input);
    }, { target: staff + '/logout', csrf });
    assert.equal((await submit(attack, 'button', '/logout')).status(), 403);
    assert.equal(observed.at(-1).site, 'same-site');
    assert.equal(observed.at(-1).origin, opaque ? 'null' : attacker);
    await attack.close();
  }
  // Already-open no-referrer page: browser really emits Origin: null.
  await page.locator('head').evaluate(head => {
    const meta = document.createElement('meta'); meta.name = 'referrer'; meta.content = 'no-referrer'; head.append(meta);
  });
  await page.locator('form[action="/logout"] [name=_csrf]').evaluate(input => { input.value = 'invalid-token'; });
  const badCsrf = await submit(page, 'form[action="/logout"] button', '/logout');
  assert.equal(badCsrf.status(), 403);
  assert.match(await badCsrf.text(), /Form expired/);
  assert.equal(observed.at(-1).origin, 'null');
  assert.equal(observed.at(-1).site, 'same-origin');
  await page.goto(staff + '/admin/users');
  await page.locator('head').evaluate(head => {
    const meta = document.createElement('meta'); meta.name = 'referrer'; meta.content = 'no-referrer'; head.append(meta);
  });
  assert.equal((await submit(page, 'form[action="/logout"] button', '/logout')).status(), 302);
  await page.waitForURL(staff + '/login');
  assert.equal(observed.at(-1).origin, 'null');
  assert.equal(observed.at(-1).referer, null);
  assert.equal((await page.goto(staff + '/api/app/session')).status(), 401);
  assert.equal((await page.goto(publicSite + '/login')).status(), 404);
  assert.equal((await page.goto(staff + '/api/public/results')).status(), 404);

  // Public inquiry: exercise both real fetch submission and native no-JS POST.
  for (const mode of ['javascript', 'native', 'legacy-native']) {
    const javaScriptEnabled = mode === 'javascript';
    const visitor = await browser.newContext({ ignoreHTTPSErrors: true, javaScriptEnabled });
    const contact = await visitor.newPage();
    await contact.goto(publicSite + '/contact');
    if (mode === 'legacy-native') await contact.locator('head').evaluate(head => {
      const meta = document.createElement('meta'); meta.name = 'referrer'; meta.content = 'no-referrer'; head.append(meta);
    });
    await contact.locator('[name=firstName]').fill('Browser');
    await contact.locator('[name=lastName]').fill('Visitor');
    await contact.locator('[name=email]').fill('visitor@example.invalid');
    await contact.locator('[name=subject]').selectOption({ label: 'General question' });
    await contact.locator('[name=message]').fill('Browser inquiry regression test');
    await contact.locator('[name=consent]').check();
    const result = await submit(contact, '[data-inquiry-form] button', '/api/public/inquiries');
    assert.equal(result.status(), javaScriptEnabled ? 200 : 303);
    if (!javaScriptEnabled) await contact.waitForURL(publicSite + '/contact/thanks');
    await contact.getByRole('heading', { name: 'Thank you for reaching out!' }).waitFor();
    assert.equal(observed.at(-1).origin, mode === 'legacy-native' ? 'null' : publicSite);
    assert.equal(observed.at(-1).site, 'same-origin');
    assert.equal((await visitor.cookies()).length, 0);
    await visitor.close();
  }
  for (const target of [staff + '/login', publicSite + '/api/public/inquiries']) {
    const attack = await context.newPage();
    await attack.goto(attacker + '/__attack?opaque');
    await attack.locator('form').evaluate((form, url) => { form.action = url; }, target);
    assert.equal((await submit(attack, 'button', new URL(target).pathname)).status(), 403);
    await attack.close();
  }
  t.diagnostic('Verified browser-generated Origin, Referer and Sec-Fetch-Site at the HTTPS proxy; no injected request headers.');
});
