import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { publicWebsite } from '../srca-website/server.mjs';

async function request(url, headers = {}, method = 'GET') {
  const result = { headers: {} };
  await publicWebsite({ url, method, headers }, {
    setHeader: (key, value) => result.headers[key.toLowerCase()] = value,
    writeHead: (status, headers) => { result.status = status; Object.assign(result.headers, headers); },
    end: body => result.body = body,
  });
  return result;
}

test('responsive image variants are served with immutable caching and revalidation', async () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../srca-website/image-manifest.json', import.meta.url)));
  for (const variants of Object.values(manifest)) for (const variant of variants) {
    const response = await request(variant.src);
    assert.equal(response.status, 200, variant.src);
    assert.equal(response.body.length, variant.bytes);
    if (variant.src.endsWith('.webp')) assert.equal(response.body.toString('ascii', 8, 12), 'WEBP');
    else assert.match(response.body.toString('ascii', 0, 32), /ftypavif/);
    assert.match(response.headers['cache-control'], /immutable/);
    assert.equal((await request(variant.src, { 'if-none-match': response.headers.etag })).status, 304);
    assert.equal((await request(variant.src, {}, 'HEAD')).body, undefined);
  }
  assert.doesNotMatch((await request('/site.css')).headers['cache-control'], /immutable/);
  const compressed = await request('/site.css', { 'accept-encoding': 'gzip' });
  assert.equal(compressed.headers['content-encoding'], 'gzip');
  assert.equal(gunzipSync(compressed.body).toString(), (await request('/site.css')).body.toString());
  const html = (await request('/')).body;
  assert.match(html, /class="hero-image"[^>]+fetchpriority="high"/);
  assert.match(html, /class="hero-image"[^>]+loading="eager"/);
  assert.doesNotMatch(html, /src="\/(coast\.png|srca-emblem\.png|schoolhouse\.jpg|village-water\.jpg)"/);
});
