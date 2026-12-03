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
  await admin.getByRole('row').filter({ hasText: 'impact-stat-education' }).getByRole('link').click();
  await admin.locator('[name=title]').fill('Education and learning');
  await admin.locator('[name=summary]').fill('978');
  await admin.locator('[name=body]').fill('Children supported to stay in school through school fees.');
  await admin.locator('[name=storyPhoto]').setInputFiles({
    name: 'impact-education.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWioAAAAASUVORK5CYII=', 'base64'),
  });
  assert.equal(await admin.locator('[data-preview-value]').textContent(), '978');
  assert.equal(await admin.locator('[data-preview-category]').textContent(), 'Education and learning');
  assert.match(await admin.locator('[data-photo-preview]').getAttribute('src'), /^blob:/);
  await admin.getByRole('button', { name: 'Save draft', exact: true }).click();
  await admin.getByText('Draft saved.', { exact: false }).waitFor();
  assert.doesNotMatch(await (await publicResponse('/')).text(), />978</);
  await admin.getByRole('button', { name: 'Publish this version', exact: true }).click();
  await admin.getByText('Published. This version is now on the public site.', { exact: true }).waitFor();
  let impactPage = await (await publicResponse('/')).text();
  assert.match(impactPage, /<strong>978<\/strong>/);
  assert.match(impactPage, /Children supported to stay in school through school fees\./);
  const impactImage = impactPage.match(/src="(\/api\/public\/impact-photo\/\d+)"/);
  assert.ok(impactImage, 'published impact image is present');
    assert.match((await publicResponse(impactImage[1])).headers()['content-type'], /^image\/png(?:;|$)/);
  await admin.goto(base + '/');
  await admin.locator('.impact-stat strong').filter({ hasText: '978' }).waitFor();
  assert.match(await admin.locator('.impact-row').filter({ hasText: 'Education and learning' }).innerText(), /Children supported to stay in school/);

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

  const headline = async label => {
    await admin.goto(base + '/admin');
    return Number((await admin.locator('.metric-card').filter({ hasText: label }).locator('dd').first().textContent()).replaceAll(',', ''));
  };
  const initialBusinesses = await headline('Active SRCA businesses');
  const initialEmployees = await headline('Total employees');
  await admin.getByRole('link', { name: 'Businesses', exact: true }).click();
  await admin.getByText('Add business', { exact: true }).click();
  const newBusiness = admin.locator('form[action="/admin/businesses/new"]');
  await newBusiness.locator('[name=name]').fill('QA New Business');
  await newBusiness.locator('[name=pillarId]').selectOption('3');
  await newBusiness.getByRole('button', { name: 'Create business' }).click();
  assert.equal(await headline('Active SRCA businesses'), initialBusinesses + 1);
  for (const status of ['off', 'on']) {
    await admin.goto(base + '/admin/businesses');
    const item = admin.locator('section.card').filter({ hasText: 'QA New Business' });
    await item.getByText('Edit business').click();
    await item.locator('[name=isActive]').selectOption(status);
    await item.getByRole('button', { name: 'Save business' }).click();
    assert.equal(await headline('Active SRCA businesses'), initialBusinesses + (status === 'on' ? 1 : 0));
  }

  await admin.goto(base + '/admin/users/new');
  await admin.locator('[name=name]').fill('QA New Employee');
  await admin.locator('[name=email]').fill('qa-staff@example.invalid');
  await admin.locator('[name=pillarId]').selectOption('3');
  await admin.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await headline('Total employees'), initialEmployees + 1);
  await admin.getByRole('link', { name: 'Total employees', exact: true }).click();
  await admin.getByText('QA New Employee', { exact: false }).waitFor();
  await admin.getByRole('link', { name: 'Add or deactivate Staff accounts' }).click();
  admin.once('dialog', dialog => dialog.accept());
  await admin.getByRole('row').filter({ hasText: 'QA New Employee' }).getByRole('button', { name: 'Deactivate', exact: true }).click();
  assert.equal(await headline('Total employees'), initialEmployees);

  await login(field, 'field');
  await field.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await field.getByRole('link', { name: /Record work/ }).tap();
  assert.match(await field.locator('[name=businessId]').textContent(), /QA New Business/);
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
  assert.equal(approvedResults.activeBusinesses, 0, 'approved demo-business reports stay out of public totals');
  assert.equal(approvedResults.peopleEmployed, 0);
  assert.equal(approvedResults.approvedFieldReports, 0);
  assert.deepEqual(approvedResults.locations, []);
  assert.doesNotMatch(JSON.stringify(approvedResults), /QA Browser Business|2025-11|employees|latitude|longitude/);
  await visitor.reload();
  assert.equal(await visitor.locator('[data-live-impact]').isVisible(), false);
  assert.equal(await visitor.locator('.map-marker-btn').count(), 0);
  assert.doesNotMatch(await visitor.locator('main').innerText(), /QA Browser Business/);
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
  await field.goto(base + '/app/');
  await field.getByRole('link', { name: /Record work/ }).tap();
  await field.locator('[name=entryType]').selectOption('people_served');
  await field.locator('[name=peopleServed]').fill('12');
  await field.locator('[name=note]').fill('QA service activity');
  await field.getByRole('button', { name: 'Save', exact: true }).tap();
  await field.getByRole('link', { name: 'Done', exact: true }).tap();
  await field.getByText('All records uploaded', { exact: true }).waitFor();
  await admin.goto(base + '/admin/entries?status=pending');
  const serviceReport = admin.getByRole('row').filter({ hasText: 'QA service activity' });
  assert.match(await serviceReport.innerText(), /12/);
  await serviceReport.getByRole('button', { name: 'Approve', exact: true }).click();
  await admin.getByRole('row').filter({ hasText: 'Second phone accepted edit' }).getByRole('button', { name: 'Approve', exact: true }).click();
  assert.equal(await headline('People served'), 12);
  assert.equal(await headline('Approved field entries'), 2);
  assert.match(await admin.locator('main').innerText(), /2 of 2 reports reviewed/);
  await admin.getByRole('link', { name: 'Approved field entries', exact: true }).click();
  assert.equal(await admin.locator('tbody tr').count(), 2);
  assert.equal((await readResults()).serviceEncounters, null);
  assert.equal((await readResults()).approvedFieldReports, 0);
  await visitor.reload();
  await visitor.getByText('Service encounters', { exact: true }).waitFor();
  assert.equal(await visitor.locator('[data-live-impact] dd').last().textContent(), '12');
  await admin.getByRole('row').filter({ hasText: 'QA service activity' }).getByRole('button', { name: 'Move back to pending' }).click();
  assert.equal(await headline('People served'), 0);
  assert.equal(await headline('Approved field entries'), 1);
  assert.match(await admin.locator('main').innerText(), /1 of 2 reports reviewed/);
  assert.equal((await readResults()).serviceEncounters, null);
  assert.doesNotMatch(output, /\[sessions\]|TypeError|ReferenceError/);
});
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
  await admin.getByRole('row').filter({ hasText: 'impact-stat-education' }).getByRole('link').click();
  await admin.locator('[name=title]').fill('Education and learning');
  await admin.locator('[name=summary]').fill('978');
  await admin.locator('[name=body]').fill('Children supported to stay in school through school fees.');
  await admin.locator('[name=storyPhoto]').setInputFiles({
    name: 'impact-education.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWioAAAAASUVORK5CYII=', 'base64'),
  });
  assert.equal(await admin.locator('[data-preview-value]').textContent(), '978');
  assert.equal(await admin.locator('[data-preview-category]').textContent(), 'Education and learning');
  assert.match(await admin.locator('[data-photo-preview]').getAttribute('src'), /^blob:/);
  await admin.getByRole('button', { name: 'Save draft', exact: true }).click();
  await admin.getByText('Draft saved.', { exact: false }).waitFor();
  assert.doesNotMatch(await (await publicResponse('/')).text(), />978</);
  await admin.getByRole('button', { name: 'Publish this version', exact: true }).click();
  await admin.getByText('Published. This version is now on the public site.', { exact: true }).waitFor();
  let impactPage = await (await publicResponse('/')).text();
  assert.match(impactPage, /<strong>978<\/strong>/);
  assert.match(impactPage, /Children supported to stay in school through school fees\./);
  const impactImage = impactPage.match(/src="(\/api\/public\/impact-photo\/\d+)"/);
  assert.ok(impactImage, 'published impact image is present');
    assert.match((await publicResponse(impactImage[1])).headers()['content-type'], /^image\/png(?:;|$)/);
  await admin.goto(base + '/');
  await admin.locator('.impact-stat strong').filter({ hasText: '978' }).waitFor();
  assert.match(await admin.locator('.impact-row').filter({ hasText: 'Education and learning' }).innerText(), /Children supported to stay in school/);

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

  const headline = async label => {
    await admin.goto(base + '/admin');
    return Number((await admin.locator('.metric-card').filter({ hasText: label }).locator('dd').first().textContent()).replaceAll(',', ''));
  };
  const initialBusinesses = await headline('Active SRCA businesses');
  const initialEmployees = await headline('Total employees');
  await admin.getByRole('link', { name: 'Businesses', exact: true }).click();
  await admin.getByText('Add business', { exact: true }).click();
  const newBusiness = admin.locator('form[action="/admin/businesses/new"]');
  await newBusiness.locator('[name=name]').fill('QA New Business');
  await newBusiness.locator('[name=pillarId]').selectOption('3');
  await newBusiness.getByRole('button', { name: 'Create business' }).click();
  assert.equal(await headline('Active SRCA businesses'), initialBusinesses + 1);
  for (const status of ['off', 'on']) {
    await admin.goto(base + '/admin/businesses');
    const item = admin.locator('section.card').filter({ hasText: 'QA New Business' });
    await item.getByText('Edit business').click();
    await item.locator('[name=isActive]').selectOption(status);
    await item.getByRole('button', { name: 'Save business' }).click();
    assert.equal(await headline('Active SRCA businesses'), initialBusinesses + (status === 'on' ? 1 : 0));
  }

  await admin.goto(base + '/admin/users/new');
  await admin.locator('[name=name]').fill('QA New Employee');
  await admin.locator('[name=email]').fill('qa-staff@example.invalid');
  await admin.locator('[name=pillarId]').selectOption('3');
  await admin.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await headline('Total employees'), initialEmployees + 1);
  await admin.getByRole('link', { name: 'Total employees', exact: true }).click();
  await admin.getByText('QA New Employee', { exact: false }).waitFor();
  await admin.getByRole('link', { name: 'Add or deactivate Staff accounts' }).click();
  admin.once('dialog', dialog => dialog.accept());
  await admin.getByRole('row').filter({ hasText: 'QA New Employee' }).getByRole('button', { name: 'Deactivate', exact: true }).click();
  assert.equal(await headline('Total employees'), initialEmployees);

  await login(field, 'field');
  await field.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
  await field.getByRole('link', { name: /Record work/ }).tap();
  assert.match(await field.locator('[name=businessId]').textContent(), /QA New Business/);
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
  assert.equal(approvedResults.activeBusinesses, 0, 'approved demo-business reports stay out of public totals');
  assert.equal(approvedResults.peopleEmployed, 0);
  assert.equal(approvedResults.approvedFieldReports, 0);
  assert.deepEqual(approvedResults.locations, []);
  assert.doesNotMatch(JSON.stringify(approvedResults), /QA Browser Business|2025-11|employees|latitude|longitude/);
  await visitor.reload();
  assert.equal(await visitor.locator('[data-live-impact]').isVisible(), false);
  assert.equal(await visitor.locator('.map-marker-btn').count(), 0);
  assert.doesNotMatch(await visitor.locator('main').innerText(), /QA Browser Business/);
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
  await field.goto(base + '/app/');
  await field.getByRole('link', { name: /Record work/ }).tap();
  await field.locator('[name=entryType]').selectOption('people_served');
  await field.locator('[name=peopleServed]').fill('12');
  await field.locator('[name=note]').fill('QA service activity');
  await field.getByRole('button', { name: 'Save', exact: true }).tap();
  await field.getByRole('link', { name: 'Done', exact: true }).tap();
  await field.getByText('All records uploaded', { exact: true }).waitFor();
  await admin.goto(base + '/admin/entries?status=pending');
  const serviceReport = admin.getByRole('row').filter({ hasText: 'QA service activity' });
  assert.match(await serviceReport.innerText(), /12/);
  await serviceReport.getByRole('button', { name: 'Approve', exact: true }).click();
  await admin.getByRole('row').filter({ hasText: 'Second phone accepted edit' }).getByRole('button', { name: 'Approve', exact: true }).click();
  assert.equal(await headline('People served'), 12);
  assert.equal(await headline('Approved field entries'), 2);
  assert.match(await admin.locator('main').innerText(), /2 of 2 reports reviewed/);
  await admin.getByRole('link', { name: 'Approved field entries', exact: true }).click();
  assert.equal(await admin.locator('tbody tr').count(), 2);
  assert.equal((await readResults()).serviceEncounters, null);
  assert.equal((await readResults()).approvedFieldReports, 0);
  await visitor.reload();
  assert.equal(await visitor.locator('[data-live-impact]').isVisible(), false);
  await admin.getByRole('row').filter({ hasText: 'QA service activity' }).getByRole('button', { name: 'Move back to pending' }).click();
  assert.equal(await headline('People served'), 0);
  assert.equal(await headline('Approved field entries'), 1);
  assert.match(await admin.locator('main').innerText(), /1 of 2 reports reviewed/);
  assert.equal((await readResults()).serviceEncounters, null);
  assert.doesNotMatch(output, /\[sessions\]|TypeError|ReferenceError/);
});
