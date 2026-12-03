import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
const require = createRequire(import.meta.url);
const objects = new Map(), calls = [];
let race = false;
const missing = () => Object.assign(new Error('Not found'), { $metadata: { httpStatusCode: 404 } });
const sdk = {};
for (const name of ['HeadObjectCommand', 'ListObjectsV2Command', 'PutObjectCommand', 'GetObjectCommand', 'DeleteObjectsCommand']) {
  sdk[name] = class { constructor(input) { this.input = input; this.kind = name; } };
}
sdk.S3Client = class {
  async send(command) {
    const { kind, input: i } = command; calls.push({ kind, ...i });
    if (kind === 'HeadObjectCommand') {
      if (!objects.has(i.Key)) throw missing();
      return { ContentLength: objects.get(i.Key).length };
    }
    if (kind === 'ListObjectsV2Command') return { Contents: [...objects].filter(([key]) => key.startsWith(i.Prefix)).map(([Key, bytes]) => ({ Key, Size: bytes.length })) };
    if (kind === 'PutObjectCommand') {
      if (race && i.Key.includes('/tmp/')) { race = false; objects.set(i.Key, Buffer.from(i.Body.subarray(0, 64 * 1024))); }
      if (i.IfNoneMatch === '*' && objects.has(i.Key)) throw Object.assign(new Error('Precondition'), { $metadata: { httpStatusCode: 412 } });
      objects.set(i.Key, Buffer.from(i.Body)); return {};
    }
    if (kind === 'GetObjectCommand') {
      if (!objects.has(i.Key)) throw missing();
      return { Body: Readable.from([objects.get(i.Key)]), ContentLength: objects.get(i.Key).length };
    }
    if (kind === 'DeleteObjectsCommand') { for (const { Key } of i.Delete.Objects) objects.delete(Key); return {}; }
  }
};
require.cache[require.resolve('../srca-admin/node_modules/@aws-sdk/client-s3')] = { exports: sdk };
process.env.PHOTO_BUCKET = 'isolated-test-bucket';
const photos = require('../srca-admin/lib/photos');
const jpeg = size => { const data = Buffer.alloc(size, 42); data.set([255, 216, 255]); return data; };
test.beforeEach(() => { objects.clear(); calls.length = 0; race = false; });

test('small JPEG uses one final S3 write and duplicate retry does not rewrite storage', async () => {
  const bytes = jpeg(160 * 1024);
  assert.deepEqual(await photos.appendChunk('single', 0, bytes, bytes.length), { received: bytes.length, complete: true, accepted: true });
  assert.deepEqual(objects.get('photos/single.jpg'), bytes);
  assert.equal(calls.filter(c => c.kind === 'PutObjectCommand').length, 1);
  assert.equal(calls.filter(c => c.kind === 'GetObjectCommand' || c.kind === 'DeleteObjectsCommand').length, 0);
  assert.equal((await photos.appendChunk('single', 0, bytes, bytes.length)).accepted, false);
  assert.equal(calls.filter(c => c.kind === 'PutObjectCommand').length, 1);
});

test('old 64 KB pieces and new chunks resume to identical bytes without overwriting a concurrent offset', async () => {
  const bytes = jpeg(600 * 1024);
  race = true;
  const first = await photos.appendChunk('resume', 0, bytes.subarray(0, 256 * 1024), bytes.length);
  assert.equal(first.accepted, false); assert.equal(first.received, 64 * 1024);
  let received = first.received;
  while (received < bytes.length) {
    const result = await photos.appendChunk('resume', received, bytes.subarray(received, received + 256 * 1024), bytes.length);
    received = result.received;
  }
  assert.deepEqual(objects.get('photos/resume.jpg'), bytes);
  assert.equal([...objects.keys()].filter(k => k.includes('/tmp/')).length, 0);
  assert.equal((await photos.status('resume')).complete, true);
});

test('invalid image and oversized chunks cannot be confirmed or stored as final photos', async () => {
  await assert.rejects(photos.appendChunk('invalid', 0, Buffer.alloc(10), 10), /JPEG/);
  await assert.rejects(photos.appendChunk('overrun', 0, jpeg(20), 10), /past the end/);
  assert.equal(objects.size, 0);
});

test('HTTP retries repair database confirmation after final storage without rewriting the photo', async t => {
  const express = require('../srca-admin/node_modules/express');
  const id = '11111111-1111-4111-8111-111111111111', bytes = jpeg(180 * 1024);
  let fail = true, confirmed = false;
  require.cache[require.resolve('../srca-admin/lib/entries')] = { exports: {
    UUID: /^[a-f0-9-]{36}$/,
    findPhoto: async () => ({ photoId: id, size: bytes.length, recordedBy: 1, pillarId: 1 }),
    markPhotoComplete: async () => { if (fail) throw Object.assign(new Error('temporary database failure'), { code: '42P01' }); confirmed = true; },
  } };
  const app = express();
  app.use((req, res, next) => { req.user = { id: 1, role: 'admin', isActive: true, allPillars: true }; next(); });
  app.use('/api/app', require('../srca-admin/routes/api'));
  app.use((err, req, res, next) => res.status(503).json({ error: 'retry' }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const url = `http://127.0.0.1:${server.address().port}/api/app/photos/${id}`;
  const put = () => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Offset': '0' }, body: bytes });
  assert.equal((await put()).status, 503);
  assert.equal(confirmed, false);
  assert.deepEqual(objects.get(`photos/${id}.jpg`), bytes);
  assert.equal((await fetch(url)).status, 503, 'do not acknowledge completion before the database is updated');
  fail = false;
  const reply = await fetch(url);
  assert.equal(reply.status, 200); assert.equal((await reply.json()).complete, true); assert.equal(confirmed, true);
  confirmed = false;
  const duplicate = await put();
  assert.equal(duplicate.status, 200); assert.equal((await duplicate.json()).accepted, false); assert.equal(confirmed, true);
  assert.equal(calls.filter(c => c.kind === 'PutObjectCommand').length, 1);
});
