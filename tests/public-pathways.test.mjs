import test from 'node:test';
import assert from 'node:assert/strict';
import { statSync } from 'node:fs';
import { publicWebsite } from '../srca-website/server.mjs';
async function render(url, news) {
  let html, status;
  await publicWebsite({ url, method: 'GET' }, { setHeader() {}, writeHead(code) { status = code; }, end(body) { html = body; } }, undefined, news);
  assert.equal(status, 200); return html;
}
test('About keeps historical pillars and omits internal business profiles', async () => {
  const news = { getManagedSection: async () => undefined, publicResults: async () => ({ asOf: '2026-12-03', businesses: [{ name: '<private>', pillar: 'Education', province: 'Honiara', month: '2026-11', employees: 3 }] }) };
  const html = await render('/about', news);
  for (const text of ['Our three pillars', 'Basic human needs', 'Job creation', 'Education']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /private|2026-12-03|2026-11|Report workers: 3|Approved business profiles/);
  news.publicResults = async () => ({ businesses: [] });
  const empty = await render('/about', news);
  assert.doesNotMatch(empty, /about-pillar-profiles|No eligible approved profiles/);
  news.publicResults = async () => { throw Error('offline'); };
  const unavailable = await render('/about', news);
  assert.doesNotMatch(unavailable, /about-pillar-profiles|placeholder/);
  for (const figure of ['977', '105', '450+', '65', '110', '600+']) assert.ok(unavailable.includes(figure));
  const order = ['About SRCA', 'id="pillar-education"', 'id="pillar-basic-needs"', 'id="pillar-job-creation"', 'Our beginnings'];
  for (let i = 1; i < order.length; i++) assert.ok(html.indexOf(order[i]) > html.indexOf(order[i - 1]));
  assert.doesNotMatch(html, /about-pillar-profiles/);
  assert.match(html, /Illustrative image/);
  let bytes = 0;
  for (const name of ['schoolhouse', 'village-water', 'agriculture']) {
    assert.match(html, new RegExp(`src="/optimized/about-${name}-[0-9]+-[a-f0-9]+\\.webp"`));
    bytes += statSync(`srca-website/public/about-${name}.jpg`).size;
    const image = await render(`/about-${name}.jpg`);
    assert.equal(image[0], 255); assert.equal(image[1], 216);
  }
  assert.ok(bytes < 300 * 1024, 'pillar images stay within a combined 300 KiB budget');
  assert.equal((html.match(/loading="lazy"/g) || []).length, 4);
});
test('all four inquiry pathways prefill safely while preserving checkout and impact', async () => {
  const join = await render('/join');
  for (const subject of ['Volunteering', 'Partnership', 'Donor%20or%20funder', 'University%20partnership%20or%20student%20project']) assert.ok(join.includes('/contact?subject=' + subject));
  assert.ok(join.includes('href="/donate"'));
  for (const [subject, value] of [['Volunteering','Volunteer or mentor'], ['Partnership','Business or employment partnership'], ['Donor or funder','Donor or funder'], ['University or student project','University partnership or student project'], ['University partnership or student project','University partnership or student project']]) assert.ok((await render('/contact?subject=' + encodeURIComponent(subject))).includes('<option selected>' + value + '</option>'));
  assert.ok(!(await render('/contact?subject=%3Cscript%3E')).includes('<option selected>'));
  const home = await render('/');
  assert.ok(home.includes('data-live-impact'));
  const currentMonth = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  assert.ok(home.includes(`Our Impact — ${currentMonth}`));
  assert.doesNotMatch(home, /fictional academic sample records|LOCATIONS MAY INCLUDE FICTIONAL ACADEMIC SAMPLE RECORDS|Coastlines: Solomon Islands National Statistics Office/);
});
