import test from 'node:test';
import assert from 'node:assert/strict';
import { publicWebsite } from '../srca-website/server.mjs';
async function render(url, news) {
  let html, status;
  await publicWebsite({ url, method: 'GET' }, { setHeader() {}, writeHead(code) { status = code; }, end(body) { html = body; } }, undefined, news);
  assert.equal(status, 200); return html;
}
test('existing pillars and approved profiles render safely, with empty and unavailable states', async () => {
  const news = { getManagedSection: async () => undefined, publicResults: async () => ({ asOf: '2026-12-03', businesses: [{ name: '<private>', pillar: 'Education', province: 'Honiara', month: '2026-11', employees: 3 }] }) };
  const html = await render('/about', news);
  for (const text of ['Our three pillars', 'Basic human needs', 'Job creation', 'Education', '2026-12-03', '2026-11', 'Employee positions: 3', '&lt;private&gt;']) assert.ok(html.includes(text), text);
  assert.ok(!html.includes('<private>'));
  news.publicResults = async () => ({ businesses: [] });
  assert.match(await render('/about', news), /No eligible approved profiles/);
  news.publicResults = async () => { throw Error('offline'); };
  assert.match(await render('/about', news), /profiles are temporarily unavailable/);
});
test('all four inquiry pathways prefill safely while preserving checkout and impact', async () => {
  const join = await render('/join');
  for (const subject of ['Volunteering', 'Partnership', 'Donor%20or%20funder', 'University%20or%20student%20project']) assert.ok(join.includes('/contact?subject=' + subject));
  assert.ok(join.includes('href="/donate"'));
  for (const [subject, value] of [['Volunteering','Volunteer or mentor'], ['Partnership','Business or employment partnership'], ['Donor or funder','Donor or funder'], ['University or student project','University or student project']]) assert.ok((await render('/contact?subject=' + encodeURIComponent(subject))).includes('<option selected>' + value + '</option>'));
  assert.ok(!(await render('/contact?subject=%3Cscript%3E')).includes('<option selected>'));
  const home = await render('/');
  assert.ok(home.includes('data-live-impact')); assert.ok(home.includes('November 2026'));
});
