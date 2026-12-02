import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { donationHarness } from './fixtures/donation-server.mjs';

test('browser sharing waits for payment, records copy/visits and keeps presentation simulated', { timeout: 60000 }, async t => {
  const h = await donationHarness(); t.after(() => h.close());
  const browser = await chromium.launch({ ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}), headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ reducedMotion: 'reduce', permissions: ['clipboard-read', 'clipboard-write'] });
  const page = await context.newPage();
  const errors = []; page.on('pageerror', err => errors.push(err.message));
  const d = await h.gift();
  await page.goto(h.base + '/donate/thanks?session_id=' + d.provider_session_id);
  await page.waitForFunction(() => document.querySelector('#donation-heading').textContent === 'Payment not confirmed');
  assert.equal(await page.locator('#share-card').isVisible(), false);
  assert.equal(await page.locator('.confetti-piece').count(), 0);
  assert.equal((await h.pg.query('SELECT * FROM donation_referrals')).rows.length, 0);
  // Only a committed, verified event can unlock success and sharing.
  await h.donations.handleEvent({ id: 'evt_browser_paid', type: 'checkout.session.completed', created: Math.floor(Date.now() / 1000), livemode: false,
    data: { object: { id: d.provider_session_id, metadata: { donation_id: String(d.donation_id) }, payment_status: 'paid',
      payment_intent: 'pi_browser', amount_total: 2500, currency: 'usd' } } });
  await page.locator('#check-donation').click();
  await page.locator('#share-card').waitFor({ state: 'visible' });
  assert.match(await page.locator('#donation-heading').textContent(), /Sandbox payment confirmed/);
  assert.equal(await page.locator('.confetti-piece').count(), 0, 'reduced motion');
  const shared = page.waitForResponse(r => r.url().endsWith('/donations/share'));
  await page.locator('[data-share="copylink"]').click();
  assert.equal((await shared).status(), 204);
  await page.waitForFunction(() => document.querySelector('#share-meta').textContent.toLowerCase().includes('copied'));
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.match(link, /\/donate\?ref=[A-Za-z0-9_-]{24}$/);
  const visited = page.waitForResponse(r => r.url().endsWith('/donations/visit'));
  await page.goto(link); assert.equal((await visited).status(), 204);
  assert.equal(await page.locator('input[name="ref"]').inputValue(), new URL(link).searchParams.get('ref'));
  assert.equal((await h.pg.query('SELECT platform FROM share_actions')).rows[0].platform, 'copylink');
  assert.equal((await h.sharing.analytics(false)).visits, 0);
  assert.equal((await h.sharing.analytics(false)).shares, 0);
  // A URL flag cannot enable presentation or bypass payment confirmation.
  await page.goto(h.base + '/donate/thanks?demo=1');
  assert.equal(await page.locator('#share-card').isVisible(), false);
  assert.match(await page.locator('#donation-heading').textContent(), /Awaiting/);
  const noJS = await browser.newContext({ javaScriptEnabled: false });
  const staticPage = await noJS.newPage();
  await staticPage.goto(h.base + '/donate/thanks?session_id=cs_test_forged');
  assert.match(await staticPage.locator('#donation-heading').textContent(), /Awaiting/);
  assert.equal(await staticPage.locator('#share-card').isVisible(), false);
  await noJS.close();
  const before = await h.sharing.analytics(true);
  process.env.PRESENTATION_MODE = 'on';
  await page.goto(h.base + '/donate');
  assert.equal(await page.locator('[data-presentation-form]').count(), 1);
  await page.locator('[data-presentation-form] button').click();
  await page.waitForURL('**/donate/thanks?demo=1');
  assert.equal(await page.locator('#share-card').isVisible(), true);
  assert.equal(await page.locator('#donation-heading').textContent(), 'Presentation simulation');
  assert.match(await page.locator('#donation-status').textContent(), /No payment was processed/);
  await page.locator('[data-share="copylink"]').click();
  await page.waitForFunction(() => document.querySelector('#share-meta').textContent.toLowerCase().includes('copied'));
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), h.base + '/donate');
  assert.deepEqual(await h.sharing.analytics(true), before);
  assert.equal((await h.pg.query('SELECT * FROM donations')).rows.length, 1);
  assert.deepEqual(errors, []);
});
