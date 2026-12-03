import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { chromium, webkit } from 'playwright';

const require = createRequire(import.meta.url);
const { waitForCode } = require('./fixtures/email-code.cjs');

function testStaff(engine, browserType) {
  test(engine + ': staff sign in once and keep field work across offline and expired sessions', { timeout: 90000 }, async t => {
    const env = { ...process.env, PORT: '0', NODE_ENV: 'test', DEV_LOGIN: 'off', MFA_TEST_MODE: 'off' };
    for (const key of Object.keys(env)) if (/^(PG|RDS_|PUBLIC_BASE_URL|STAFF_BASE_URL|FACEBOOK_)/.test(key)) delete env[key];
    const child = spawn(process.execPath, ['tests/fixtures/staff-server.cjs'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    let output = '';
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(output)), 15000);
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/localhost:(\d+)/);
        if (match) { clearTimeout(timer); resolve('http://localhost:' + match[1]); }
      });
      child.stderr.on('data', chunk => { output += chunk; });
      child.on('exit', () => { clearTimeout(timer); reject(new Error(output)); });
    });
    const browser = await browserType.launch({ ...(engine === 'chromium' && process.env.BROWSER_CHANNEL ? { channel: process.env.BROWSER_CHANNEL } : {}), headless: true });
    t.after(() => browser.close());
    for (const role of ['admin', 'editor', 'field']) {
      const viewport = { width: 390, height: 844 };
      // iOS Home Screen apps use persistent storage. Ephemeral WebKit profiles
      // can reject IndexedDB Blob writes, unlike an installed app.
      let context;
      if (engine === 'webkit' && role === 'field') {
        const profile = await mkdtemp(join(tmpdir(), 'srca-webkit-'));
        context = await browserType.launchPersistentContext(profile, { viewport, headless: true });
        t.after(async () => {
          await context.close();
          await rm(profile, { recursive: true, force: true });
        });
      } else {
        context = await browser.newContext({ viewport });
      }
      const page = await context.newPage();
      const target = role === 'field' ? '/app/' : '/admin';
      await page.goto(base + (role === 'field' ? '/app/login?next=%2Fadmin%2Fusers' : '/login?next=%2F%2Fevil.invalid'));
      await page.waitForURL(url => url.pathname === '/login');
      assert.equal(await page.getByText('Facebook').count(), 0, 'Facebook sign-in is gone');
      assert.equal(await page.locator('[name="role"]').count(), 0);
      await page.locator('[name="email"]').fill(role + '@srca.test');
      await page.locator('[name="password"]').fill('srca-demo-password');
      const before = output.length;
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.waitForURL('**/login/code');
      assert.equal((await context.request.get(base + '/api/app/session')).status(), 401);
      assert.equal(await page.getByText('Facebook').count(), 0);
      await page.locator('[name="code"]').fill(await waitForCode(() => output, role + '@srca.test', before));
      await page.locator('form[action="/login/code"] button').click();
      await page.waitForURL(base + target);
      const session = await (await context.request.get(base + '/api/app/session')).json();
      assert.equal(session.user.role, role);
      assert.equal(session.user.workspace, target);
      assert.equal((await context.request.get(base + '/admin/users')).status(), role === 'admin' ? 200 : 403);

      if (role !== 'field') {
        await page.goto(base + '/app/');
        await page.waitForURL(base + '/admin');
        await page.getByRole('link', { name: /Switch view.*Field Workspace/ }).click();
        await page.getByRole('link', { name: 'Record work' }).waitFor();
        assert.equal((await context.request.get(base + '/api/app/session')).status(), 200);
        if (role === 'editor') {
          assert.equal(await page.getByRole('link', { name: 'Clock in' }).isVisible(), true);
          await page.evaluate(() => window.SrcaSync.run());
          await page.getByRole('link', { name: 'Record work' }).click();
          const pillar = page.locator('[data-report-pillar]');
          const project = page.locator('select[name=businessId]');
          for (const [id, example, excluded] of [['1','School supplies distribution','Village water station'], ['2','Village water station','Shave ice business'], ['3','Shave ice business','School supplies distribution']]) {
            await pillar.selectOption(id);
            assert.match(await project.innerText(), new RegExp(example));
            assert.doesNotMatch(await project.innerText(), new RegExp(excluded));
          }
          await page.goto(base + '/app/?workspace=field');
        }
        await page.getByRole('link', { name: /Switch view.*Management Dashboard/ }).click();
        await page.waitForURL(base + '/admin');
        await page.getByRole('button', { name: 'Sign out' }).click();
      } else {
        await page.getByRole('link', { name: 'Record work' }).waitFor();
        await page.evaluate(() => window.SrcaSync.run());
        await page.getByRole('link', { name: 'Record work' }).click();
        assert.equal(await page.locator('[data-report-pillar]').count(), 0);
        assert.match(await page.locator('select[name=businessId]').innerText(), /Shave ice business/);
        await page.goto(base + '/app/');
        await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
        const businesses = await (await context.request.get(base + '/api/app/reference')).json();
        assert.ok(businesses.businesses.length > 0);
        const manifest = await (await context.request.get(base + '/app/manifest.webmanifest')).json();
        assert.equal(manifest.start_url, '/app/');
        assert.equal(manifest.scope, '/');
        if (engine === 'chromium') {
          const devtools = await context.newCDPSession(page);
          const { installabilityErrors } = await devtools.send('Page.getInstallabilityErrors');
          assert.deepEqual(installabilityErrors, []);
          await devtools.detach();
        }
        assert.equal(await page.evaluate(async () => Boolean(await caches.match('/app/'))), true);
        await context.setOffline(true);
        await page.goto(base + '/app/?workspace=field');
        await page.getByRole('link', { name: 'Record work' }).waitFor();
        const localId = await page.evaluate(async ({ ownerId, businessId }) => {
          const clientId = window.SrcaSync.uuid();
          await window.SrcaSync.saveEntry({ clientId, ownerId, state: 'queued', changeId: window.SrcaSync.uuid(), baseVersion: 0,
            data: { entryType: 'business_metrics', businessId, entryDate: '2026-11-30', periodMonth: '2026-11', hoursFrom: 'clock' } }, []);
          return clientId;
        }, { ownerId: session.user.id, businessId: businesses.businesses[0].id });
        await context.clearCookies();
        await context.setOffline(false);
        await page.reload();
        await page.getByRole('link', { name: 'Sign in to upload' }).waitFor();
        assert.equal((await context.request.get(base + '/api/app/session')).status(), 401);
        assert.equal(await page.evaluate(async id => (await window.SrcaSync.get('entries', id)).ownerId, localId), session.user.id);
        await page.getByRole('link', { name: 'Sign in to upload' }).click();
      }
      await page.waitForURL(url => url.pathname === '/login');
      assert.equal((await context.request.get(base + '/api/app/session')).status(), 401);
      if (role === 'field') {
        assert.equal((await context.request.get(base + '/auth/facebook/start', { maxRedirects: 0 })).status(), 404);
        const beforeAgain = output.length;
        await page.locator('[name="email"]').fill('field@srca.test');
        await page.locator('[name="password"]').fill('srca-demo-password');
        await page.getByRole('button', { name: 'Continue', exact: true }).click();
        await page.waitForURL('**/login/code');
        assert.equal((await context.request.get(base + '/api/app/session')).status(), 401);
        await page.locator('[name="code"]').fill(await waitForCode(() => output, 'field@srca.test', beforeAgain));
        await page.locator('form[action="/login/code"] button').click();
        await page.waitForURL(url => url.pathname === '/app/');
        await page.getByRole('button', { name: 'Sync now' }).waitFor();
        await page.getByText('All records uploaded', { exact: true }).waitFor();
        assert.equal((await (await context.request.get(base + '/api/app/entries')).json()).entries.length, 1);
        // The network is working even though the platform's connectivity hint is stale.
        await page.evaluate(() => Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false }));
        assert.equal(await page.evaluate(() => navigator.onLine), false);
        await page.evaluate(() => window.SrcaSync.run());
        const timeout = await page.evaluate(async () => {
          const original = window.fetch;
          try {
            window.fetch = () => new Promise(() => {});
            return await window.SrcaSync.refreshSession(30).catch(error => error.transport);
          } finally { window.fetch = original; }
        });
        assert.equal(timeout, 'timeout');
        await page.evaluate(() => {
          const original = window.fetch;
          window.fetch = (...args) => {
            if (args[0] === '/api/app/session') {
              window.fetch = original;
              return Promise.reject(new TypeError('Load failed'));
            }
            return original(...args);
          };
        });
        await page.getByRole('button', { name: 'Sync now' }).click();
        await page.getByRole('status').filter({ hasText: 'Couldn’t reach SRCA' }).waitFor();

        const { businesses } = await (await context.request.get(base + '/api/app/reference')).json();
        const jpeg = readFileSync('srca-website/public/corey-lindley.jpg').toString('base64');
        const enqueue = foreground => page.evaluate(async ({ ownerId, businessId, foreground, jpeg }) => {
          const sync = window.SrcaSync;
          const clientId = sync.uuid();
          let photos = [];
          if (!foreground) {
            const bytes = Uint8Array.from(atob(jpeg), char => char.charCodeAt(0));
            const blob = new Blob([bytes], { type: 'image/jpeg' });
            photos = [{ photoId: sync.uuid(), size: blob.size, blob, peopleShown: false, consents: [] }];
          }
          await sync.saveEntry({ clientId, ownerId, state: 'queued', changeId: sync.uuid(), baseVersion: 0,
            data: { entryType: 'business_metrics', businessId, entryDate: '2026-11-30', periodMonth: '2026-11', hoursFrom: 'clock' } }, photos).catch(error => { throw new Error('Could not queue report and photo: ' + String(error)); });
          if (foreground) document.dispatchEvent(new Event('visibilitychange'));
          return { clientId, photoId: photos[0]?.photoId };
        }, { ownerId: session.user.id, businessId: businesses[0].id, foreground, jpeg });
        const manual = await enqueue(false);
        const photoSaved = page.waitForResponse(async response => response.request().method() === 'PUT' && response.url().endsWith('/api/app/photos/' + manual.photoId) && (await response.json()).complete);
        await page.getByRole('button', { name: 'Sync now' }).click();
        assert.equal((await (await photoSaved).json()).complete, true);
        await page.getByText('All records uploaded', { exact: true }).waitFor();
        const resumed = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/api/app/entries/sync'));
        const recovered = await enqueue(true);
        assert.equal((await resumed).status(), 200);
        await page.evaluate(() => window.SrcaSync.run());
        const { entries } = await (await context.request.get(base + '/api/app/entries')).json();
        assert.equal(entries.length, 3);
        assert.equal(entries.filter(entry => entry.clientId === recovered.clientId).length, 1);

        await page.getByRole('button', { name: 'Sign out' }).click();
        await page.waitForURL(url => url.pathname === '/login');
        assert.equal((await context.request.get(base + '/api/app/session')).status(), 401);
      }
      await context.close();
    }
  });
}

testStaff('chromium', chromium);
testStaff('webkit', webkit);
