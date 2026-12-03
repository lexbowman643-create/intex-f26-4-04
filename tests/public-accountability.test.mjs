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
    'A person served in two activities may be counted twice', 'November 2026', 'grouped by province',
    'does not currently publish a verified board roster', 'No verified financial allocation percentages',
    'No real donations are processed', 'private field notes']) assert.ok(html.includes(text), text);
  for (const url of ['/about', '/', '/donate', '/privacy-policy', '/terms-and-conditions', '/contact',
    '/contact?subject=Donor%20or%20funder']) assert.ok(html.includes(`href="${url}"`), url);
});

test('accountability and contact are discoverable without changing reporting or checkout', async () => {
  for (const url of ['/', '/about', '/join', '/contact', '/donate', '/privacy-policy']) {
    const html = await render(url);
    assert.ok(html.includes('href="/accountability"'), url);
    assert.ok(html.includes('href="/contact"'), url);
    assert.doesNotMatch(html, /This BYU INTEX Fall 2026 academic project includes fictional sample records|Report approval is an internal review step|No real donations are processed|Illustrative records do not establish independently verified charity outcomes/);
    assert.doesNotMatch(html, /Preview only\. Please use sample details/);
  }
  assert.match(await render('/about'), /Historical program results as of November 2026/);
  assert.match(await render('/donate'), /href="\/accountability#donors"/);
  assert.match(await render('/'), /data-live-impact role="status" hidden/);
  const home = await render('/');
  const currentMonth = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  assert.ok(home.includes(`Our Impact — ${currentMonth}`));
  assert.match(home, /A look at the lives changed and communities strengthened through our work\./);
  assert.doesNotMatch(home, /Supplied November 2026 program figures|Historical results - November 2026|fictional academic sample records|LOCATIONS MAY INCLUDE FICTIONAL ACADEMIC SAMPLE RECORDS|Coastlines: Solomon Islands National Statistics Office/);
  assert.match(home, /data-approved-field-reports/);
  assert.match(await render('/privacy-policy'), /full approved privacy policy will go here/);
  assert.match(home, /<footer[\s\S]*class="brand-mark"[\s\S]*aria-label="Footer"[\s\S]*href="\/donate"[\s\S]*href="\/contact"/);
});
