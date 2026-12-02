import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { donationHarness } from './fixtures/donation-server.mjs';

async function fillInquiry(page, email) {
  await page.locator('[name="firstName"]').fill('Test');
  await page.locator('[name="lastName"]').fill('Visitor');
  await page.locator('[name="email"]').fill(email);
  await page.locator('[name="subject"]').selectOption('General question');
  await page.locator('[name="message"]').fill('How can I volunteer with the local team?');
  await page.locator('[name="consent"]').check();
}

test('contact retries keep inputs and one successful submission replaces the contact section', { timeout: 60000 }, async t => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.MAIL_FROM;
  const h = await donationHarness();
  t.after(() => h.close());
  const browser = await chromium.launch({ ...(process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}), headless: true });
  t.after(() => browser.close());

  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(h.base + '/contact');
  await fillInquiry(page, 'contact-browser@example.invalid');
  const endpoint = '**/api/public/inquiries';
  const form = page.locator('[data-inquiry-form]');
  const submit = form.getByRole('button', { name: 'Send inquiry' });
  const confirmation = page.locator('[data-inquiry-success]');
  await page.route(endpoint, route => route.fulfill({
    status: 503, json: { ok: false, errors: ['Please try again.'] },
  }), { times: 1 });
  await submit.click();
  await page.getByText('Please try again.', { exact: true }).waitFor();
  assert.equal(await form.locator('[name="email"]').inputValue(), 'contact-browser@example.invalid');
  assert.equal(await form.locator('[name="message"]').inputValue(), 'How can I volunteer with the local team?');
  assert.equal(await form.locator('[name="consent"]').isChecked(), true);
  assert.equal(await confirmation.isVisible(), false);

  let requests = 0;
  await page.route(endpoint, route => {
    requests += 1;
    return route.continue();
  });
  const saved = page.waitForResponse(response => response.url().endsWith('/api/public/inquiries'));
  await form.evaluate(element => {
    element.requestSubmit();
    element.requestSubmit();
  });
  assert.equal((await saved).status(), 200);
  await confirmation.waitFor();
  assert.equal(requests, 1);
  assert.equal(await form.isVisible(), false);
  assert.equal(await page.locator('.contact-aside').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Thank you for reaching out!');
  assert.equal((await h.pg.query('SELECT message FROM inquiries')).rows.length, 1);
  await confirmation.getByRole('link', { name: 'Return to Home' }).click();
  assert.equal(new URL(page.url()).pathname, '/');

  const noScript = await browser.newPage({ javaScriptEnabled: false });
  await noScript.goto(h.base + '/contact');
  await fillInquiry(noScript, 'contact-no-script@example.invalid');
  await noScript.getByRole('button', { name: 'Send inquiry' }).click();
  await noScript.waitForURL('**/contact/thanks');
  assert.equal(await noScript.getByRole('heading', { name: 'Thank you for reaching out!' }).isVisible(), true);
  assert.equal((await h.pg.query('SELECT message FROM inquiries')).rows.length, 2);

  await page.goto(h.base + '/donate');
  const donation = page.locator('[data-donation-form]');
  assert.equal(await donation.locator('input[type="tel"], input[name="phone"], input[type="email"]').count(), 0);
  assert.equal(await donation.getByText('Monthly', { exact: true }).isVisible(), true);
});
