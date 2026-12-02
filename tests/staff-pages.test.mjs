// Staff list pages stay small: paged queries, small photo copies, single-entry links.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { PGlite } from '@electric-sql/pglite';

const require = createRequire(import.meta.url);
process.env.NODE_ENV = 'test';
const pg = new PGlite();
const db = { configured: true, query: (sql, params) => pg.query(sql, params), optionalQuery: (sql, params) => pg.query(sql, params),
  transaction: work => pg.transaction(tx => work({ query: (sql, params) => tx.query(sql, params) })) };
require.cache[require.resolve('../srca-admin/lib/db')] = { exports: db };
const entries = require('../srca-admin/lib/entries');
const media = require('../srca-admin/lib/media');
const photos = require('../srca-admin/lib/photos');
const admin = { id: 1, role: 'admin' };

test.before(async () => {
  await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
  await pg.query(`INSERT INTO staff_users (user_id, email, full_name, role_code, password_hash) VALUES (1, 'admin@srca.test', 'Admin', 'admin', 'x')`);
  const business = (await pg.query('SELECT business_id, pillar_id FROM businesses ORDER BY business_id LIMIT 1')).rows[0];
  for (let i = 0; i < 30; i++) {
    const entry = (await pg.query(
      `INSERT INTO field_entries (client_id, entry_type, pillar_id, business_id, entry_date, recorded_by, recorded_at, last_change_id, review_status, synced_at)
       VALUES ($1, 'business_metrics', $2, $3, '2026-11-01', 1, NOW(), $4, $5, NOW() - ($6 || ' minutes')::interval) RETURNING entry_id`,
      [randomUUID(), business.pillar_id, business.business_id, randomUUID(), i % 3 ? 'pending' : 'approved', String(i)])).rows[0].entry_id;
    const photoId = randomUUID();
    await pg.query('INSERT INTO entry_photos (photo_id, entry_id, byte_size, people_shown, upload_complete) VALUES ($1, $2, 1000, $3, TRUE)', [photoId, entry, i < 5]);
    if (i < 5) await pg.query(`INSERT INTO photo_consents (photo_id, person_name, is_child, guardian_name, recorded_by) VALUES ($1, 'Kid', $2, $3, 1)`, [photoId, i < 2, i < 2 ? 'Parent' : null]);
  }
});

test('field entries come a page at a time, newest first, with the full count', async () => {
  const first = await entries.pageForAdmin(admin, { page: 1, perPage: 25 });
  const second = await entries.pageForAdmin(admin, { page: 2, perPage: 25 });
  assert.equal(first.total, 30);
  assert.equal(first.entries.length, 25);
  assert.equal(second.entries.length, 5);
  assert.equal(new Set([...first.entries, ...second.entries].map(e => e.clientId)).size, 30, 'No entry on two pages');
  assert.ok(first.entries[0].syncedAt >= first.entries[24].syncedAt);
  const pending = await entries.pageForAdmin(admin, { status: 'pending', perPage: 25 });
  assert.equal(pending.total, 20);
  const one = await entries.pageForAdmin(admin, { clientId: second.entries[2].clientId });
  assert.deepEqual(one.entries.map(e => e.clientId), [second.entries[2].clientId]);
  const byNumber = await entries.findForAdminById(admin, second.entries[2].id);
  assert.equal(byNumber.clientId, second.entries[2].clientId);
  assert.equal((await entries.listForAdmin(admin)).length, 30, 'Unpaged list still works');
});

test('photos & consent is paged and filtered in the database', async () => {
  const page1 = await media.listPhotos({ page: 1, perPage: 20 });
  const page2 = await media.listPhotos({ page: 2, perPage: 20 });
  assert.equal(page1.total, 30);
  assert.equal(page1.photos.length, 20);
  assert.equal(page2.photos.length, 10);
  const children = await media.listPhotos({ view: 'children' });
  assert.equal(children.total, 2);
  assert.ok(children.photos.every(p => p.consents.some(c => c.isChild)));
  await media.setPhotoWithdrawn(page1.photos[0].photo_id, true, 1);
  assert.equal((await media.listPhotos({ view: 'withdrawn' })).total, 1);
  assert.equal((await media.listPhotos({})).total, 29);
});

test('list pages get small copies of photos, made once and kept', async () => {
  const jpeg = require('../srca-admin/node_modules/jpeg-js');
  const w = 1280, h = 960, data = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) { data[i * 4] = (i * 7) % 255; data[i * 4 + 1] = (i / w) % 255; data[i * 4 + 2] = 90; data[i * 4 + 3] = 255; }
  const big = jpeg.encode({ data, width: w, height: h }, 72).data;
  for (const [size, side] of [['thumb', 112], ['card', 480]]) {
    const small = jpeg.decode(photos.shrinkJpeg(big, photos.SIZES[size].side, photos.SIZES[size].quality));
    assert.equal(Math.max(small.width, small.height), side);
    assert.equal(small.width / small.height, 4 / 3);
  }
  const portrait = jpeg.decode(photos.shrinkJpeg(jpeg.encode({ data: Buffer.alloc(300 * 600 * 4, 200), width: 300, height: 600 }, 80).data, 112, 68));
  assert.deepEqual([portrait.width, portrait.height], [56, 112]);
});

test('the photo route serves a small copy on ?size= and the original otherwise', async t => {
  const jpeg = require('../srca-admin/node_modules/jpeg-js');
  const original = jpeg.encode({ data: Buffer.alloc(1280 * 960 * 4, 128), width: 1280, height: 960 }, 90).data;
  const photoId = (await pg.query('SELECT photo_id FROM entry_photos LIMIT 1')).rows[0].photo_id;
  const stored = path.resolve('srca-admin/uploads/photos');
  t.after(() => {
    for (const file of [`${photoId}.jpg`, `${photoId}.part`, `copies/${photoId}-thumb.jpg`, `copies/${photoId}-card.jpg`]) rmSync(path.join(stored, file), { force: true });
  });
  for (let off = 0; off < original.length; off += 60000) await photos.appendChunk(photoId, off, original.subarray(off, off + 60000), original.length);
  const express = require('../srca-admin/node_modules/express');
  const app = express();
  app.use((req, res, next) => { req.user = { id: 1, role: 'admin', isActive: true }; next(); });
  app.use('/admin', require('../srca-admin/routes/admin'));
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}/admin/photos/${photoId}`;
  const full = await fetch(base);
  assert.equal(full.status, 200);
  assert.equal(Number(full.headers.get('content-length')), original.length);
  for (const size of ['thumb', 'card']) {
    const res = await fetch(`${base}?size=${size}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/jpeg');
    const body = Buffer.from(await res.arrayBuffer());
    assert.ok(body.length < original.length / 4, `${size} is much smaller`);
    assert.equal(Math.max(...Object.values((({ width, height }) => ({ width, height }))(jpeg.decode(body)))), photos.SIZES[size].side);
  }
  assert.equal((await fetch(`${base}?size=thumb`)).status, 200, 'Second request reads the kept copy');
});
