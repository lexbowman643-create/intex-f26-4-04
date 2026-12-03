// Photo storage with resumable uploads.
//
// Phones send resumable pieces (up to 256 KB; old 64 KB clients still work).
// The server accepts a piece
// only if it starts exactly where the stored part ends, then reports how many
// bytes it has. If signal drops mid-photo, the phone asks how much arrived and
// carries on from there instead of starting over: important when data is slow
// and paid for by the megabyte.
//
// Two storage backends, chosen by environment:
//  - S3 (when PHOTO_BUCKET is set): used on AWS. Each piece is saved as its own
//    small object under photos/tmp/<id>/, so it doesn't matter which
//    Beanstalk server receives which piece. When the last piece arrives they
//    are joined into photos/<id>.jpg and the pieces are deleted. Credentials
//    come from the server's IAM role; no keys in code or settings.
//  - Local disk (no PHOTO_BUCKET): for running on a laptop. Files go in uploads/.
//
// Staff list pages never load full photos. They ask for a small copy
// (thumbnail()), which is made once on first request and then kept next to the
// original, so a page of photos stays well under a megabyte.

const fs = require('fs/promises');
const fsSync = require('fs');
const path = require('path');

const BUCKET = process.env.PHOTO_BUCKET || null;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024;

const isJpeg = buf => buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
const badRequest = message => Object.assign(new Error(message), { status: 400 });

// ── Local disk ──────────────────────────────────────────────────────────────

const DIR = path.join(__dirname, '..', 'uploads', 'photos');
const partPath = id => path.join(DIR, `${id}.part`);
const donePath = id => path.join(DIR, `${id}.jpg`);

async function sizeOf(file) {
  try {
    return (await fs.stat(file)).size;
  } catch {
    return null;
  }
}

const disk = {
  async status(id) {
    const done = await sizeOf(donePath(id));
    if (done !== null) return { received: done, complete: true };
    return { received: (await sizeOf(partPath(id))) || 0, complete: false };
  },
  async savePiece(id, offset, chunk) {
    await fs.mkdir(DIR, { recursive: true });
    await fs.appendFile(partPath(id), chunk);
  },
  async finish(id) {
    const head = Buffer.alloc(3);
    const handle = await fs.open(partPath(id), 'r');
    await handle.read(head, 0, 3, 0);
    await handle.close();
    if (!isJpeg(head)) {
      await fs.rm(partPath(id), { force: true });
      throw badRequest('Not a JPEG image');
    }
    await fs.rename(partPath(id), donePath(id));
  },
  async open(id) {
    const size = await sizeOf(donePath(id));
    return size === null ? null : { stream: fsSync.createReadStream(donePath(id)), size };
  },
  async readCopy(name) {
    try {
      return await fs.readFile(path.join(DIR, 'copies', name));
    } catch {
      return null;
    }
  },
  async saveCopy(name, buf) {
    await fs.mkdir(path.join(DIR, 'copies'), { recursive: true });
    await fs.writeFile(path.join(DIR, 'copies', name), buf);
  },
};

// ── Amazon S3 ───────────────────────────────────────────────────────────────

let s3client;
function s3() {
  if (!s3client) {
    const { S3Client } = require('@aws-sdk/client-s3');
    s3client = new S3Client({
      region: process.env.AWS_REGION || process.env.PHOTO_BUCKET_REGION,
      // Only for testing against a local S3 imitation; never set on AWS.
      ...(process.env.PHOTO_S3_ENDPOINT ? { endpoint: process.env.PHOTO_S3_ENDPOINT, forcePathStyle: true } : {}),
    });
  }
  return s3client;
}
const cmd = name => require('@aws-sdk/client-s3')[name];
const finalKey = id => `photos/${id}.jpg`;
const pieceDir = id => `photos/tmp/${id}/`;
const pieceKey = (id, offset) => `${pieceDir(id)}${String(offset).padStart(10, '0')}`; // sorts by offset

/** The stored pieces, in order, as far as they join up from byte 0. */
async function pieces(id) {
  const out = await s3().send(new (cmd('ListObjectsV2Command'))({ Bucket: BUCKET, Prefix: pieceDir(id) }));
  const list = (out.Contents || []).map(o => ({ key: o.Key, offset: Number(o.Key.slice(-10)), size: o.Size })).sort((a, b) => a.offset - b.offset);
  const joined = [];
  let next = 0;
  for (const piece of list) {
    if (piece.offset !== next) break;
    joined.push(piece);
    next += piece.size;
  }
  return { joined, received: next };
}

async function readAll(stream) {
  const parts = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
}

const bucket = {
  async status(id) {
    try {
      const head = await s3().send(new (cmd('HeadObjectCommand'))({ Bucket: BUCKET, Key: finalKey(id) }));
      return { received: head.ContentLength, complete: true };
    } catch (err) {
      if (err.$metadata?.httpStatusCode !== 404 && err.name !== 'NotFound') throw err;
    }
    return { received: (await pieces(id)).received, complete: false };
  },
  async savePiece(id, offset, chunk) {
    try {
      await s3().send(new (cmd('PutObjectCommand'))({ Bucket: BUCKET, Key: pieceKey(id, offset), Body: chunk, IfNoneMatch: '*' }));
    } catch (err) {
      // An older client may use a different chunk length at this same offset.
      // Never overwrite its confirmed bytes; re-read the authoritative offset.
      if (err.$metadata?.httpStatusCode === 412) return false;
      throw err;
    }
  },
  async saveWhole(id, photo) {
    try {
      await s3().send(new (cmd('PutObjectCommand'))({ Bucket: BUCKET, Key: finalKey(id), Body: photo,
        ContentType: 'image/jpeg', IfNoneMatch: '*' }));
    } catch (err) {
      if (err.$metadata?.httpStatusCode !== 412) throw err;
    }
  },
  async finish(id) {
    const { joined } = await pieces(id);
    const buffers = [];
    for (const piece of joined) {
      const obj = await s3().send(new (cmd('GetObjectCommand'))({ Bucket: BUCKET, Key: piece.key }));
      buffers.push(await readAll(obj.Body));
    }
    const photo = Buffer.concat(buffers);
    const remove = () =>
      s3().send(new (cmd('DeleteObjectsCommand'))({ Bucket: BUCKET, Delete: { Objects: joined.map(p => ({ Key: p.key })) } }));
    if (!isJpeg(photo)) {
      await remove();
      throw badRequest('Not a JPEG image');
    }
    await s3().send(new (cmd('PutObjectCommand'))({ Bucket: BUCKET, Key: finalKey(id), Body: photo, ContentType: 'image/jpeg' }));
    await remove();
  },
  async open(id) {
    try {
      const obj = await s3().send(new (cmd('GetObjectCommand'))({ Bucket: BUCKET, Key: finalKey(id) }));
      return { stream: obj.Body, size: obj.ContentLength };
    } catch (err) {
      if (err.$metadata?.httpStatusCode === 404 || err.name === 'NoSuchKey') return null;
      throw err;
    }
  },
  async readCopy(name) {
    try {
      const obj = await s3().send(new (cmd('GetObjectCommand'))({ Bucket: BUCKET, Key: `photos/copies/${name}` }));
      return await readAll(obj.Body);
    } catch (err) {
      if (err.$metadata?.httpStatusCode === 404 || err.name === 'NoSuchKey') return null;
      throw err;
    }
  },
  async saveCopy(name, buf) {
    await s3().send(new (cmd('PutObjectCommand'))({ Bucket: BUCKET, Key: `photos/copies/${name}`, Body: buf, ContentType: 'image/jpeg' }));
  },
};

const store = BUCKET ? bucket : disk;

// ── Shared logic ────────────────────────────────────────────────────────────

/** How many bytes of this photo the server has, and whether it is complete. */
function status(photoId) {
  return store.status(photoId);
}

// The page and its background worker can both be uploading the same photo.
// Handling one piece per photo at a time (on this server) stops two pieces
// landing at once. Across servers, S3 pieces are keyed by offset, so a piece
// sent twice is conditionally rejected and resumes from confirmed bytes.
const locks = new Map();
function appendChunk(photoId, offset, chunk, totalSize) {
  const previous = locks.get(photoId) || Promise.resolve();
  const run = previous.catch(() => {}).then(() => appendNow(photoId, offset, chunk, totalSize));
  locks.set(photoId, run);
  run.finally(() => locks.get(photoId) === run && locks.delete(photoId)).catch(() => {});
  return run;
}

/**
 * Store one piece. `offset` is where the phone thinks this piece starts.
 * Returns the new status; if the offset is wrong, nothing is stored and the
 * phone resumes from status.received.
 */
async function appendNow(photoId, offset, chunk, totalSize) {
  if (totalSize > MAX_PHOTO_BYTES) throw badRequest('Photo too large');
  const current = await store.status(photoId);
  if (current.complete || offset !== current.received) return { ...current, accepted: false };
  if (offset + chunk.length > totalSize) throw badRequest('Piece goes past the end of the photo');
  // A compressed new photo usually fits a single request. Store it directly,
  // avoiding temporary-object writes/listing/downloads/cleanup on the S3 path.
  if (offset === 0 && chunk.length === totalSize && store.saveWhole) {
    if (!isJpeg(chunk)) throw badRequest('Not a JPEG image');
    await store.saveWhole(photoId, chunk);
    return { received: totalSize, complete: true, accepted: true };
  }
  if (await store.savePiece(photoId, offset, chunk) === false) return { ...await store.status(photoId), accepted: false };
  const received = offset + chunk.length;
  if (received < totalSize) return { received, complete: false, accepted: true };
  // Last piece: check it really is a JPEG before keeping it. Phones re-encode
  // every photo as JPEG, which also removes the camera's hidden metadata.
  await store.finish(photoId);
  return { received, complete: true, accepted: true };
}

/** A readable stream of a finished photo, or null. */
function open(photoId) {
  return store.open(photoId);
}

// ── Small copies for list pages ─────────────────────────────────────────────

// thumb: the 56 px squares in Field entries (112 px, so sharp on phones and Retina screens).
// card:  the photo cards in Photos & consent.
const SIZES = { thumb: { side: 112, quality: 68 }, card: { side: 480, quality: 72 } };

/** Shrink a JPEG so its longer side is at most `side` px (box filter: averages every source pixel). */
function shrinkJpeg(buf, side, quality) {
  const jpeg = require('jpeg-js');
  const src = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 256, maxResolutionInMP: 40 });
  const scale = Math.min(1, side / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const out = Buffer.alloc(w * h * 4);
  const sum = new Float64Array(w * h * 3);
  const count = new Uint32Array(w * h);
  const xs = new Uint32Array(src.width);
  for (let x = 0; x < src.width; x++) xs[x] = Math.min(w - 1, Math.floor(x * w / src.width));
  for (let y = 0; y < src.height; y++) {
    const row = Math.min(h - 1, Math.floor(y * h / src.height)) * w;
    for (let x = 0; x < src.width; x++) {
      const i = (y * src.width + x) * 4;
      const o = row + xs[x];
      sum[o * 3] += src.data[i];
      sum[o * 3 + 1] += src.data[i + 1];
      sum[o * 3 + 2] += src.data[i + 2];
      count[o]++;
    }
  }
  for (let o = 0; o < w * h; o++) {
    const n = count[o] || 1;
    out[o * 4] = sum[o * 3] / n;
    out[o * 4 + 1] = sum[o * 3 + 1] / n;
    out[o * 4 + 2] = sum[o * 3 + 2] / n;
    out[o * 4 + 3] = 255;
  }
  return jpeg.encode({ data: out, width: w, height: h }, quality).data;
}

const making = new Map();
/**
 * A small copy of a finished photo as a Buffer (made and stored on first
 * request), or null if the photo isn't there. `size` is 'thumb' or 'card'.
 */
async function thumbnail(photoId, size) {
  const spec = SIZES[size];
  if (!spec) throw new Error('Unknown size');
  const name = `${photoId}-${size}.jpg`;
  const saved = await store.readCopy(name);
  if (saved) return saved;
  if (making.has(name)) return making.get(name);
  const job = (async () => {
    const file = await store.open(photoId);
    if (!file) return null;
    const original = await readAll(file.stream);
    let small;
    try {
      small = shrinkJpeg(original, spec.side, spec.quality);
    } catch (err) {
      console.error(`[photos] Couldn't make a ${size} copy of ${photoId}: ${err.message}`);
      return original.length <= 120 * 1024 ? original : null; // tiny originals can stand in
    }
    await store.saveCopy(name, small);
    return small;
  })();
  making.set(name, job);
  try {
    return await job;
  } finally {
    making.delete(name);
  }
}

module.exports = { status, appendChunk, open, thumbnail, shrinkJpeg, SIZES, backend: BUCKET ? 's3' : 'disk' };
