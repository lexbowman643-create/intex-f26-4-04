import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium } from 'playwright';
const require = createRequire(import.meta.url);
const { waitForCode } = require('./fixtures/email-code.cjs');

test('full database browser regression: audit actor, calendar dates and offline approval conflicts', { timeout: 90000 }, async t => {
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

  await admin.goto(base + '/admin/university');
  await admin.locator('[name=title]').fill('QA Calendar Project');
  await admin.locator('[name=description]').fill('Isolated university calendar regression.');
  await admin.getByRole('button', { name: 'Post problem' }).click();
  await admin.getByText('Add an application', { exact: true }).click();
  const application = admin.locator('form[action$="applications/new"]');
  await application.locator('[name=problemId]').selectOption({ label: 'QA Calendar Project' });
  for (const [name, value] of Object.entries({ teamName: 'QA Team', university: 'QA University', contactName: 'QA Person',
    contactEmail: 'qa@example.invalid', proposal: 'QA research proposal.' })) await application.locator(`[name=${name}]`).fill(value);
  await application.locator('button').click();
  for (const i of [1, 2, 3, 4]) await admin.locator(`[name=points_${i}]`).fill('4');
  await admin.getByRole('button', { name: 'Save my scores' }).click();
  await admin.getByRole('button', { name: 'Approve', exact: true }).click();
  await admin.locator('[name=title]').fill('QA Milestone');
  await admin.locator('[name=dueDate]').fill('2026-12-15');
  await admin.locator('[name=amountUsd]').fill('100');
  await admin.getByRole('button', { name: 'Add milestone' }).click();
  assert.match(await admin.locator('main').innerText(), /due Dec 15, 2026/);

  await login(field, 'field');
  await field.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await field.getByRole('link', { name: /Record work/ }).tap();
  await field.locator('[name=businessId]').selectOption({ label: 'QA Browser Business' });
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
  await admin.getByRole('button', { name: 'Approve', exact: true }).click();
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
