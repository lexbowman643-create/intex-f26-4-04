import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, webkit } from 'playwright';

let child, base;
test.before(async () => {
  const env = { ...process.env, NODE_ENV: 'test', PORT: '0' };
  for (const key of Object.keys(env)) if (/^(PG|RDS_|STRIPE_|PUBLIC_BASE_URL|STAFF_BASE_URL|PHOTO_|MAIL_|PRESENTATION_MODE)/.test(key)) delete env[key];
  child = spawn(process.execPath, ['srca-admin/server.js'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  base = await new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(output)), 15000);
    child.stderr.on('data', data => { output += data; });
    child.stdout.on('data', data => {
      output += data;
      const port = output.match(/localhost:(\d+)/);
      if (port) { clearTimeout(timer); resolve('http://localhost:' + port[1]); }
    });
    child.on('exit', () => { clearTimeout(timer); reject(new Error(output)); });
  });
});
test.after(() => child?.kill());

for (const [engine, browserType] of [['chromium', chromium], ['webkit', webkit]]) {
  test(`${engine}: documentary placement, responsive facade, keyboard activation and narrow CSP`, async t => {
    const browser = await browserType.launch({ headless: true }); t.after(() => browser.close());
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      const page = await context.newPage();
      const external = [];
      page.on('request', r => { if (/youtube|googlevideo|ytimg/.test(r.url())) external.push(r.url()); });
      // Deterministic regressions do not depend on third-party availability.
      await page.route('https://www.youtube-nocookie.com/**', route => route.fulfill({ contentType: 'text/html', body: '<title>Embed fixture</title>' }));
      for (const path of ['/', '/join']) {
        external.length = 0;
        const response = await page.goto(base + path);
        assert.match(response.headers()['content-security-policy'], /frame-src https:\/\/www.youtube-nocookie.com/);
        assert.match(response.headers()['content-security-policy'], /script-src 'self'/);
        assert.equal(await page.locator('iframe').count(), 0);
        assert.deepEqual(external, []);
        const thumbnail = page.locator('.video-thumbnail');
        assert.equal(await thumbnail.getAttribute('src'), '/mission-documentary.webp');
        await thumbnail.evaluate(image => image.decode());
        assert.equal(await thumbnail.evaluate(image => image.naturalWidth), 960);
        assert.equal(await thumbnail.getAttribute('loading'), 'lazy', 'below-fold thumbnail defers network work');
        const imageResponse = await context.request.get(base + '/mission-documentary.webp');
        assert.equal(imageResponse.headers()['content-type'], 'image/webp');
        assert.ok((await imageResponse.body()).length < 20 * 1024);
        const placement = await page.locator('.mission-video').evaluate(el => ({ previous: el.previousElementSibling.className, next: el.nextElementSibling.className }));
        assert.match(placement.previous, path === '/' ? /hero/ : /involvement-story/);
        assert.match(placement.next, path === '/' ? /impact/ : /grid three/);
        await page.evaluate(() => document.fonts.ready);
        // Measure in one layout snapshot: font loading/scroll restoration can
        // move both elements between separate browser round trips on WebKit.
        const { box, playBox } = await page.locator('.video-facade').evaluate(el => ({
          box: el.getBoundingClientRect().toJSON(),
          playBox: el.querySelector('.video-play').getBoundingClientRect().toJSON(),
        }));
        assert.ok(box.width <= 960 && box.width <= width);
        assert.ok(Math.abs(box.width / box.height - 16 / 9) < .02);
        assert.ok(Math.abs(playBox.x + playBox.width / 2 - box.x - box.width / 2) < 1);
        assert.ok(Math.abs(playBox.y + playBox.height / 2 - box.y - box.height / 2) < 1);
        assert.equal(await page.locator('body').evaluate(el => el.scrollWidth <= innerWidth), true);
        const play = page.locator('[data-play-mission]');
        await play.focus(); await page.keyboard.press('Enter');
        await page.locator('iframe').waitFor();
        assert.match(await page.locator('iframe').getAttribute('src'), /^https:\/\/www.youtube-nocookie.com\/embed\/SdPi1J95JD0\?/);
        assert.notEqual(await page.locator('iframe').getAttribute('allowfullscreen'), null);
        assert.equal(await page.locator('iframe').getAttribute('referrerpolicy'), 'strict-origin-when-cross-origin');
        assert.equal(await page.locator('a[href="https://www.youtube.com/watch?v=SdPi1J95JD0"]').count(), 0, 'direct YouTube fallback link removed');
      }
      const staff = await page.goto(base + '/login');
      assert.match(staff.headers()['content-security-policy'], /frame-src 'none'/);
      assert.equal(staff.headers()['referrer-policy'], 'same-origin');
      await context.close();
    }
  });

  test(`${engine}: adaptive photos, persistent iOS-safe previews, slow uploads and byte-exact resume`, { timeout: 90000 }, async t => {
    const profile = await mkdtemp(join(tmpdir(), 'srca-media-'));
    const context = await browserType.launchPersistentContext(profile, { headless: true, viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    const page = await context.newPage();
    await context.addInitScript(() => { window.photoEvents = []; addEventListener('srca-progress', e => photoEvents.push(e.detail)); });
    const entries = new Map();
    let received = 128 * 1024, loseResponse = true, resumeEnabled = false, release, blocked;
    const uploadGate = new Promise(resolve => { release = resolve; });
    const offsets = [], sizes = [];
    const mock = createServer(async (request, response) => {
      const path = new URL(request.url, 'http://localhost').pathname;
      const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
      if (!path.startsWith('/api/app/')) {
        const asset = await fetch(base + request.url);
        response.writeHead(asset.status, { 'Content-Type': asset.headers.get('content-type'), 'Referrer-Policy': 'same-origin' });
        return response.end(Buffer.from(await asset.arrayBuffer()));
      }
      const chunks = []; for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      if (path.endsWith('/session')) return json({ user: { id: 7, name: 'Field tester', role: 'field', pillarId: 3, canClock: false }, csrfToken: 'test' });
      if (path.endsWith('/reference')) return json({ businesses: [{ id: 1, name: 'Test project', pillarId: 3 }], projects: [] });
      if (path.endsWith('/entries/sync')) {
        const payload = JSON.parse(body).entries;
        for (const e of payload) entries.set(e.clientId, { ...e, version: 1, reviewStatus: 'pending', businessName: 'Test project' });
        return json({ results: payload.map(e => ({ clientId: e.clientId, result: 'saved', entry: entries.get(e.clientId) })) });
      }
      if (path.endsWith('/entries')) return json({ entries: [...entries.values()] });
      if (path.includes('/photos/')) {
        if (request.method === 'GET') return json({ received, complete: received === 600 * 1024 });
        const offset = Number(request.headers['x-upload-offset']);
        // Keep incidental focus/startup retries in the failed phase until the
        // test explicitly resumes. All delayed requests share one release gate.
        if (!resumeEnabled) {
          if (loseResponse) { offsets.push(offset); sizes.push(body.length); received += body.length; loseResponse = false; }
          return json({ error: 'lost-acknowledgement' }, 503);
        }
        if (offset !== received) return json({ received, complete: received === 600 * 1024, accepted: false });
        offsets.push(offset); sizes.push(body.length);
        blocked = true;
        await uploadGate;
        received += body.length;
        return json({ received, complete: true, accepted: true });
      }
      return json({});
    });
    await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
    t.after(async () => {
      release(); mock.closeAllConnections(); mock.close();
      await context.close(); await rm(profile, { recursive: true, force: true });
    });
    const fieldBase = 'http://127.0.0.1:' + mock.address().port;
    await page.goto(fieldBase + '/app/');
    await page.waitForFunction(() => window.SrcaPhoto && window.SrcaSync);
    await page.getByRole('link', { name: 'Record work' }).waitFor();
    await page.evaluate(() => window.SrcaSync.run());
    // Exercise both picker contracts through the real form and IndexedDB pipeline.
    await context.setOffline(true);
    await page.getByRole('link', { name: 'Record work' }).click();
    const camera = page.getByLabel('Take photo', { exact: true });
    const gallery = page.getByLabel('Choose from gallery', { exact: true });
    assert.equal(await camera.getAttribute('capture'), 'environment');
    assert.equal(await camera.getAttribute('multiple'), null);
    assert.equal(await gallery.getAttribute('capture'), null);
    assert.notEqual(await gallery.getAttribute('multiple'), null);
    await gallery.setInputFiles([]);
    assert.equal(await page.locator('#photo-count').innerText(), '0 photos attached');
    const image = Buffer.from(await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = c.height = 80;
      c.getContext('2d').fillRect(0, 0, 80, 80);
      return c.toDataURL('image/png').split(',')[1];
    }), 'base64');
    await camera.setInputFiles({ name: 'camera.png', mimeType: 'image/png', buffer: image });
    await page.waitForFunction(() => document.querySelector('#photo-count').textContent === '1 photo attached');
    await gallery.setInputFiles({ name: 'gallery.png', mimeType: 'image/png', buffer: image });
    await page.waitForFunction(() => document.querySelector('#photo-count').textContent === '2 photos attached');
    await page.waitForFunction(() => [...document.querySelectorAll('[data-local-photo]')].every(i => i.complete && i.naturalWidth));
    assert.match(await page.locator('[data-photo-progress]').first().innerText(), /Attached locally.*Save report/);
    await page.locator('[data-remove-photo]').last().click();
    assert.equal(await page.locator('#photo-count').innerText(), '1 photo attached');
    await gallery.setInputFiles({ name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('invalid') });
    await page.waitForFunction(() => document.querySelector('#photo-feedback').textContent.includes('couldn’t'));
    await page.locator('[name="businessId"]').selectOption('1');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    assert.match(await page.locator('#form-errors').innerText(), /say whether there are people/);
    await page.locator('[data-people][value="no"]').check();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL('**/#/saved/*');
    const local = await page.evaluate(async () => ({ entries: await SrcaSync.getAll('entries'), photos: await SrcaSync.getAll('photos') }));
    assert.equal(local.photos.length, 1);
    assert.equal(local.entries[0].state, 'queued');
    // Reload assets online but intercept APIs so this record cannot upload.
    await context.route('**/api/app/**', route => route.abort());
    await context.setOffline(false);
    await page.goto(fieldBase + '/app/#/entry/' + local.entries[0].clientId);
    await page.waitForFunction(() => !document.querySelector('#entry-form') && document.querySelector('[data-photo-progress]'));
    assert.match(await page.locator('[data-photo-progress]').innerText(), /Saved on this phone.*Queued/);
    await page.goto(fieldBase + '/app/#/edit/' + local.entries[0].clientId);
    await page.locator('[data-remove-photo]').click();
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.waitForURL('**/#/saved/*');
    assert.equal(await page.evaluate(async () => (await SrcaSync.getAll('photos')).length), 0);
    await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => { const r = indexedDB.open('srca-field', 2); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
      await new Promise(resolve => { const t = db.transaction('entries', 'readwrite'); t.objectStore('entries').clear(); t.oncomplete = resolve; }); db.close();
    });
    await context.unroute('**/api/app/**');
    const prepared = await page.evaluate(async () => {
      const canvas = document.createElement('canvas'); canvas.width = 2400; canvas.height = 1800;
      const ctx = canvas.getContext('2d'); const pixels = ctx.createImageData(canvas.width, canvas.height);
      let seed = 123;
      for (let i = 0; i < pixels.data.length; i += 4) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        pixels.data[i] = seed & 255; pixels.data[i + 1] = seed >>> 8 & 255; pixels.data[i + 2] = seed >>> 16 & 255; pixels.data[i + 3] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      const original = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 1));
      const small = await SrcaPhoto.prepare(original);
      const S = SrcaSync, id = S.uuid(), photoId = S.uuid();
      // Legacy partly-uploaded bytes must not be recompressed. Exact size allows
      // two 256 KB chunks after the authoritative 128 KB resume offset.
      const blob = new Blob([await original.slice(0, 600 * 1024).arrayBuffer()], { type: 'image/jpeg' });
      await S.saveEntry({ clientId: id, ownerId: 7, state: 'queued', changeId: S.uuid(), baseVersion: 0,
        data: { entryType: 'business_metrics', businessId: 1, entryDate: '2026-12-02', periodMonth: '2026-12', hoursFrom: 'manual', workers: [] } },
      [{ photoId, blob, size: blob.size, thumb: small.thumb, thumbData: small.thumbData, uploaded: 65536, peopleShown: false, consents: [] }]);
      return { id, photoId, size: small.size, original: original.size, legacy: blob.size };
    });
    assert.ok(prepared.size <= 200 * 1024 && prepared.size >= 100 * 1024, JSON.stringify(prepared));
    assert.ok(prepared.original > prepared.size * 2);
    const failed = await page.evaluate(() => SrcaSync.run());
    assert.ok(failed.photoProblem);
    assert.equal(await page.evaluate(async id => (await SrcaSync.get('photos', id)).uploadError, prepared.photoId), true);
    assert.equal(await page.evaluate(async id => Boolean((await SrcaSync.get('photos', id)).blob), prepared.photoId), true);
    assert.equal(offsets[0], 128 * 1024);
    resumeEnabled = true;
    await page.goto(fieldBase + '/app/#/entry/' + prepared.id);
    await page.waitForFunction(() => [...document.querySelectorAll('[data-local-photo]')].some(img => img.complete && img.naturalWidth > 0));
    assert.match(await page.locator('[data-local-photo]').getAttribute('src'), /^data:image\/jpeg/);
    // Page startup may already be resuming. A second run shares the photo lane.
    await page.evaluate(() => { window.upload = SrcaSync.run(); });
    await page.waitForFunction(() => document.querySelector('[data-net]')?.textContent.includes('Uploading photo'));
    for (let attempt = 0; attempt < 200 && !blocked; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(blocked, 'browser must send the resumed upload before testing its delay');
    await page.evaluate(async () => {
      const S = SrcaSync;
      await S.saveEntry({ clientId: S.uuid(), ownerId: 7, state: 'queued', changeId: S.uuid(), baseVersion: 0,
        data: { entryType: 'business_metrics', businessId: 1, entryDate: '2026-12-02', periodMonth: '2026-12' } }, []);
      window.laterReport = S.run();
    });
    for (let attempt = 0; attempt < 100 && entries.size < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(entries.size, 2, JSON.stringify({ server: [...entries.keys()], local: await page.evaluate(() => SrcaSync.getAll('entries')) }));
    await page.waitForFunction(() => document.querySelector('[data-net]')?.textContent.includes('Slow photo upload'));
    assert.doesNotMatch(await page.locator('[data-net]').innerText(), /unavailable|Cannot reach/);
    assert.equal(await page.evaluate(async id => (await SrcaSync.get('photos', id)).size, prepared.photoId), prepared.legacy);
    release();
    await page.evaluate(() => window.upload);
    const done = await page.evaluate(async id => { const p = await SrcaSync.get('photos', id); return { complete: p.complete, blob: p.blob, uploaded: p.uploaded, events: photoEvents }; }, prepared.photoId);
    assert.equal(await page.evaluate(async id => (await SrcaSync.get('photos', id)).uploadError, prepared.photoId), null);
    assert.equal(done.complete, true); assert.equal(done.blob, null); assert.equal(done.uploaded, prepared.legacy);
    assert.deepEqual(offsets, [128 * 1024, 384 * 1024]);
    assert.ok(sizes.every(n => n <= 256 * 1024));
    assert.ok(done.events.every(e => e.percent < 100 || e.complete));
    assert.ok(done.events.some(e => e.percent === 64));
    await page.reload();
    await page.waitForFunction(() => [...document.querySelectorAll('[data-local-photo]')].some(img => img.complete && img.naturalWidth > 0));
  });
}
