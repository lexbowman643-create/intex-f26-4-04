import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

test('impact map displays selected business details on desktop and mobile', { timeout: 45000 }, async t => {
  const child = spawn(process.execPath, ['tests/fixtures/qa-server.mjs'], {
    env: { ...process.env, PORT: '0', HOST: '127.0.0.1', TZ: 'America/Denver' }, stdio: ['ignore', 'pipe', 'pipe'],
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

  const results = {
    locations: [
      { province: 'Western', businesses: 2, businessDetails: [
        { businessName: 'Western Family Market', province: 'Western', pillar: 'Job creation', description: 'A locally owned market supporting nearby growers.' },
        { businessName: 'Noro Workshop', province: 'Western', pillar: 'Job creation' },
      ] },
      { province: 'Guadalcanal', businesses: 1, businessDetails: [
        { businessName: 'Honiara Learning Centre', province: 'Guadalcanal', pillar: 'Education', description: 'Community learning support.' },
      ] },
    ],
    activeBusinesses: 0,
    serviceEncounters: null,
  };
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.route('**/api/public/results', route => route.fulfill({ json: results }));
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  await page.goto(base + '/');
  await page.waitForFunction(() => document.querySelectorAll('.map-marker-btn').length === 2);
  const details = page.locator('[aria-label="Selected location details"]');
  await page.getByRole('button', { name: /Western reporting area/ }).click();
  await page.getByRole('heading', { name: 'Western Family Market', exact: true }).waitFor();
  assert.equal(await details.getByText('A locally owned market supporting nearby growers.').count(), 1);
  assert.equal(await details.getByText('Noro Workshop', { exact: true }).count(), 1);
  assert.equal(await details.getByText('Job creation', { exact: true }).count(), 2);
  assert.doesNotMatch(await details.innerText(), /latitude|longitude|database id/i);
  const guadalcanal = page.getByRole('button', { name: /Guadalcanal reporting area/ });
  await guadalcanal.focus();
  await guadalcanal.press('Enter');
  await page.getByRole('heading', { name: 'Honiara Learning Centre', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: /Guadalcanal reporting area/ }).getAttribute('aria-pressed'), 'true');

  const mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await mobileContext.route('**/api/public/results', route => route.fulfill({ json: results }));
  const mobile = await mobileContext.newPage();
  mobile.setDefaultTimeout(10000);
  await mobile.goto(base + '/');
  await mobile.waitForFunction(() => document.querySelectorAll('.map-marker-btn').length === 2);
  await mobile.getByRole('button', { name: /Western reporting area/ }).focus();
  await mobile.getByRole('button', { name: /Western reporting area/ }).press('Enter');
  await mobile.getByRole('heading', { name: 'Western Family Market', exact: true }).waitFor();
  const stacked = await mobile.evaluate(() => {
    const map = document.querySelector('.map-figure').getBoundingClientRect();
    const panel = document.querySelector('.map-detail').getBoundingClientRect();
    return { stacked: panel.top >= map.bottom, width: document.querySelector('.map-detail').getBoundingClientRect().width };
  });
  assert.equal(stacked.stacked, true);
  assert.ok(stacked.width > 300);
  await browser.close();
});
