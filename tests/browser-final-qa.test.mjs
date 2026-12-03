import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
const require = createRequire(import.meta.url);
const { waitForCode } = require('./fixtures/email-code.cjs');

test('full database browser regression: content publishing, university inquiries and offline field work', { timeout: 90000 }, async t => {
  const child = spawn(process.execPath, ['tests/fixtures/qa-server.mjs'], {
    env: { ...process.env, PORT: '0', TZ: 'America/Denver' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let output = '';
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(output)), 20000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const port = output.match(/localhost:(\d+)/);
      if (port) { clearTimeout(timer); resolve('http://localhost:' + port[1]); }
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.on('exit', () => { clearTimeout(timer); reject(new Error(output)); });
  });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const adminContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const admin = await adminContext.newPage();
  const fieldContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    geolocation: { latitude: -9.43, longitude: 159.95 }, permissions: ['geolocation'] });
  const field = await fieldContext.newPage();
  for (const page of [admin, field]) page.setDefaultTimeout(10000);
  async function login(page, role) {
    await page.goto(base + '/login');
    await page.locator('[name=email]').fill(role + '@srca.test');
    await page.locator('[name=password]').fill('srca-demo-password');
    const before = output.length;
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.locator('[name=code]').fill(await waitForCode(() => output, role + '@srca.test', before));
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await page.waitForURL(base + (role === 'field' ? '/app/' : '/admin'));
  }
  await login(admin, 'admin');
  await admin.goto(base + '/admin/audit');
  assert.match(await admin.locator('tr').filter({ hasText: 'auth.login' }).innerText(), /QA admin/);

  await admin.goto(base + '/admin/content/new');
  for (const [name, value] of Object.entries({ title: 'QA Calendar Story', slug: 'qa-calendar-story', body: 'Isolated calendar regression.',
    consentPerson: 'QA Adult', consentDate: '2026-12-03' })) await admin.locator(`[name=${name}]`).fill(value);
  await admin.getByRole('button', { name: 'Save draft', exact: true }).click();
  assert.match(await admin.locator('#consent').innerText(), /agreed on Dec 3, 2026/);
  assert.equal(await admin.locator('[name=consentDate]').inputValue(), '2026-12-03');
  await admin.getByRole('button', { name: 'Publish this version', exact: true }).click();
  await admin.goto(base + '/admin/media');
  assert.match(await admin.locator('tr').filter({ hasText: 'QA Calendar Story' }).innerText(), /Dec 3, 2026/);
  await admin.goto(base + '/admin/content');
  assert.equal(await admin.getByRole('link', { name: 'Stories', exact: true }).count(), 1);

  const publicResponse = path => admin.request.get(base + path);
  assert.match(await (await publicResponse('/post/qa-calendar-story')).text(), /Isolated calendar regression/);
  assert.equal(await admin.getByRole('link', { name: 'University projects', exact: true }).count(), 0);
  assert.equal((await publicResponse('/admin/university')).status(), 404);
  assert.equal((await publicResponse('/api/public/university-problems')).status(), 404);

  for (const [label, path, title, body] of [
    ['Home hero', '/', 'QA home headline', 'QA home introduction'],
    ['About founder profile', '/about', 'QA founder headline', 'QA founder biography'],
  ]) {
    await admin.goto(base + '/admin/content');
    await admin.getByRole('row').filter({ hasText: label }).getByRole('link').click();
    if (path === '/') {
      assert.equal(await admin.locator('[name=summary]').count(), 0);
    } else {
      await admin.locator('[name=summary]').fill('QA Founder Name');
      await admin.locator('[name=storyPhoto]').setInputFiles({
        name: 'portrait.png', mimeType: 'image/png',
        buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWioAAAAASUVORK5CYII=', 'base64'),
      });
    }
    await admin.locator('[name=title]').fill(title);
    await admin.locator('[name=body]').fill(body);
    await admin.getByRole('button', { name: 'Save draft', exact: true }).click();
    await admin.getByText('Draft saved.', { exact: false }).waitFor();
    assert.equal((await (await publicResponse(path)).text()).includes(title), false);
    await admin.getByRole('button', { name: 'Publish this version', exact: true }).click();
    await admin.getByText('Published. This version is now on the public site.', { exact: true }).waitFor();
    const published = await publicResponse(path);
    assert.equal(published.headers()['cache-control'], 'no-store');
    const html = await published.text();
    assert.equal(html.includes(title), true);
    assert.equal(html.includes(body), true);
    if (path === '/about') {
      assert.match(html, /QA Founder Name/);
      const photo = html.match(/src="(\/media\/founder\/\d+)"/);
      assert.ok(photo, 'published founder photo is present');
      assert.equal((await publicResponse(photo[1])).headers()['content-type'], 'image/png');
    }
  }

  await admin.goto(base + '/admin/content');
  await admin.getByRole('row').filter({ hasText: 'Historical impact figures' }).getByRole('link').click();
  await admin.locator('[name=figure0]').fill('978');
  await admin.getByRole('button', { name: 'Save draft', exact: true }).click();
  await admin.getByText('Draft saved.', { exact: false }).waitFor();
  for (const path of ['/', '/about']) assert.doesNotMatch(await (await publicResponse(path)).text(), />978</);
  await admin.getByRole('button', { name: 'Publish this version', exact: true }).click();
  await admin.getByText('Published. This version is now on the public site.', { exact: true }).waitFor();
  for (const path of ['/', '/about']) assert.match(await (await publicResponse(path)).text(), />978</);

  const visitor = await browser.newPage();
  await visitor.goto(base + '/join');
  await visitor.getByRole('link', { name: 'University and student inquiries' }).click();
  assert.equal(await visitor.locator('[name=subject]').inputValue(), 'University partnership or student project');
  for (const [name, value] of Object.entries({ firstName: 'QA', lastName: 'University Partner',
    email: 'capstone@example.invalid', university: 'Pacific Studies Program', message: 'Our capstone team proposes a research collaboration.' })) {
    await visitor.locator('[name=' + name + ']').fill(value);
  }
  await visitor.locator('[name=consent]').check();
  await visitor.getByRole('button', { name: 'Send inquiry' }).click();
  await visitor.getByRole('heading', { name: 'Thank you for reaching out!' }).waitFor();
  await admin.goto(base + '/admin/inquiries?type=university');
  await admin.getByRole('link', { name: 'QA University Partner' }).click();
  assert.match(await admin.locator('main').innerText(), /Pacific Studies Program/);
  assert.match(await admin.locator('main').innerText(), /University partnership \/ student project/);
  assert.equal(await admin.getByRole('link', { name: 'Add to the university project board' }).count(), 0);

  await login(field, 'field');
  await field.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await field.getByRole('link', { name: /Record work/ }).tap();
  await field.locator('[name=businessId]').selectOption({ label: 'QA Browser Business' });
  await field.locator('[name=entryDate]').fill('2025-11-03');
  await field.locator('[name=note]').fill('Original report before review');
  await field.getByRole('button', { name: 'Save', exact: true }).tap();
  await field.getByRole('link', { name: 'Done', exact: true }).tap();
  await field.getByText('All records uploaded', { exact: true }).waitFor();
  await field.getByRole('link', { name: /My records/ }).tap();
  await field.getByRole('link', { name: /QA Browser Business/ }).tap();
  await field.getByRole('link', { name: 'Edit this record' }).tap();
  await field.locator('[name=note]').waitFor();
  await fieldContext.setOffline(true);
  await field.locator('[name=note]').fill('Important offline correction');
  await field.getByRole('button', { name: 'Save', exact: true }).tap();
  await field.getByText('Waiting to upload', { exact: true }).waitFor();
  await field.reload();
  await field.getByText('Waiting to upload', { exact: true }).waitFor();
  await admin.goto(base + '/admin/entries?status=pending');
  const readResults = async () => {
    const response = await publicResponse('/api/public/results');
    assert.equal(response.headers()['cache-control'], 'no-store');
    return response.json();
  };
  const pendingResults = await readResults();
  assert.equal(pendingResults.activeBusinesses, 0);
  assert.equal(pendingResults.peopleEmployed, 0);
  await visitor.goto(base + '/');
  await visitor.locator('.map-svg').waitFor();
  assert.equal(await visitor.locator('[data-live-impact]').isVisible(), false);
  assert.equal(await visitor.locator('.map-marker-btn').count(), 0);

  await admin.getByRole('button', { name: 'Approve', exact: true }).click();
  const approvedResults = await readResults();
  assert.equal(approvedResults.activeBusinesses, 1);
  assert.equal(approvedResults.peopleEmployed, 1);
  assert.equal(approvedResults.businesses[0].name, 'QA Browser Business');
  await visitor.reload();
  await visitor.getByRole('heading', { name: 'Live reporting' }).waitFor();
  assert.deepEqual(await visitor.locator('[data-live-impact] dd').allTextContents(), ['1', '1']);
  const marker = visitor.getByRole('button', { name: /Business: QA Browser Business/ });
  await marker.focus();
  await marker.press('Enter');
  await visitor.getByRole('heading', { name: 'QA Browser Business' }).waitFor();
  await fieldContext.setOffline(false);
  await field.getByRole('link', { name: 'Done', exact: true }).tap();
  await field.getByRole('button', { name: 'Sync now' }).tap();
  await field.getByRole('link', { name: 'See records' }).tap();
  await field.getByRole('link', { name: /QA Browser Business/ }).tap();
  await field.getByRole('link', { name: 'Choose which version to keep' }).tap();
  await field.getByRole('button', { name: 'Keep mine', exact: true }).waitFor();
  assert.match(await field.locator('main').innerText(), /Important offline correction/);
  assert.match(await field.locator('main').innerText(), /Original report before review/);
  assert.match(await field.locator('main').innerText(), /ask a manager to move the report back to pending/);
  await field.reload();
  await field.getByRole('button', { name: 'Keep mine', exact: true }).waitFor();
  assert.match(await field.locator('main').innerText(), /Important offline correction/);
  // Approval still protects the server copy until a manager reopens it.
  await admin.goto(base + '/admin/entries');
  assert.doesNotMatch(await admin.locator('main').innerText(), /Important offline correction/);
  await admin.getByRole('button', { name: 'Move back to pending' }).click();
  await field.getByRole('button', { name: 'Keep mine', exact: true }).tap();
  await field.waitForURL(url => url.hash.startsWith('#/entry/'));
  await field.goto(base + '/app/');
  await field.getByRole('button', { name: 'Sync now' }).tap();
  await field.getByText('All records uploaded', { exact: true }).waitFor();
  await admin.reload();
  assert.match(await admin.locator('main').innerText(), /Important offline correction/);

  // A second phone can edit the same pending report. Neither edit disappears
  // until the first phone explicitly chooses the server's version.
  const otherContext = await browser.newContext({ storageState: await fieldContext.storageState() });
  const other = await otherContext.newPage();
  await other.goto(base + '/app/');
  await other.getByRole('button', { name: 'Sync now' }).click();
  await other.getByRole('link', { name: /My records/ }).click();
  await other.getByRole('link', { name: /QA Browser Business/ }).click();
  await other.getByRole('link', { name: 'Edit this record' }).click();
  await field.getByRole('link', { name: /My records/ }).tap();
  await field.getByRole('link', { name: /QA Browser Business/ }).tap();
  await field.getByRole('link', { name: 'Edit this record' }).tap();
  await field.locator('[name=note]').waitFor();
  await fieldContext.setOffline(true);
  await field.locator('[name=note]').fill('First phone unsent edit');
  await field.getByRole('button', { name: 'Save', exact: true }).tap();
  await field.getByText('Waiting to upload', { exact: true }).waitFor();
  await other.locator('[name=note]').fill('Second phone accepted edit');
  await other.getByRole('button', { name: 'Save', exact: true }).click();
  await other.getByRole('link', { name: 'Done', exact: true }).click();
  await other.getByText('All records uploaded', { exact: true }).waitFor();
  await fieldContext.setOffline(false);
  await field.getByRole('link', { name: 'Done', exact: true }).tap();
  await field.getByRole('button', { name: 'Sync now' }).tap();
  await field.getByRole('link', { name: 'See records' }).tap();
  await field.getByRole('link', { name: /QA Browser Business/ }).tap();
  await field.getByRole('link', { name: 'Choose which version to keep' }).tap();
  await field.getByRole('button', { name: 'Keep mine', exact: true }).waitFor();
  assert.match(await field.locator('main').innerText(), /First phone unsent edit/);
  assert.match(await field.locator('main').innerText(), /Second phone accepted edit/);
  await field.getByRole('button', { name: 'Keep the server’s', exact: true }).tap();
  await field.waitForURL(url => url.hash.startsWith('#/entry/'));
  await field.getByRole('link', { name: 'Edit this record' }).waitFor();
  assert.match(await field.locator('main').innerText(), /Second phone accepted edit/);
  assert.doesNotMatch(await field.locator('main').innerText(), /First phone unsent edit/);
  assert.doesNotMatch(output, /\[sessions\]|TypeError|ReferenceError/);
});
