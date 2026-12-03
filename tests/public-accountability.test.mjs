import test from 'node:test';
import assert from 'node:assert/strict';
import { publicWebsite } from '../srca-website/server.mjs';

async function render(url) {
  let status, body;
  await publicWebsite({ url, method: 'GET' }, {
    setHeader() {}, writeHead(code) { status = code; }, end(value) { body = value; },
  });
  assert.equal(status, 200);
  return body;
}

test('accountability explains real reporting limits and identifies missing documentation', async () => {
  const html = await render('/accountability');
  for (const text of ['Pending and rejected reports are excluded', 'not an independent audit',
    'Employee positions are not a count of unique people', 'November 2026', 'latest approval date',
    'does not currently publish a verified board roster', 'No verified financial allocation percentages',
    'Sandbox and demonstration activity is not a real donation', 'private field notes']) assert.ok(html.includes(text), text);
  for (const url of ['/about', '/', '/donate', '/privacy-policy', '/terms-and-conditions', '/contact',
    '/contact?subject=Donor%20or%20funder']) assert.ok(html.includes(`href="${url}"`), url);
});

test('accountability and contact are discoverable without changing reporting or checkout', async () => {
  for (const url of ['/', '/about', '/join', '/contact', '/donate', '/privacy-policy']) {
    const html = await render(url);
    assert.ok(html.includes('href="/accountability"'), url);
    assert.ok(html.includes('href="/contact"'), url);
    assert.equal((html.match(/This BYU INTEX Fall 2026 academic project includes fictional sample records\./g) || []).length, 1, url);
    assert.ok(html.indexOf('This BYU INTEX') > html.indexOf('<footer'));
    assert.doesNotMatch(html, /Preview only\. Please use sample details/);
  }
  assert.match(await render('/about'), /Historical program results as of November 2026/);
  assert.match(await render('/donate'), /href="\/accountability#donors"/);
  assert.match(await render('/'), /data-live-impact role="status" hidden/);
  assert.match(await render('/privacy-policy'), /full approved privacy policy will go here/);
});
