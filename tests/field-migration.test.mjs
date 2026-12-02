import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { IDBFactory } from 'fake-indexeddb';
const source = readFileSync('srca-admin/public/field-migration.js', 'utf8');
function page(indexedDB, userId = 7) {
  const elements = { export: {}, import: {}, status: {} };
  let downloaded;
  class FileReader {
    async readAsDataURL(blob) { this.result = `data:${blob.type};base64,${Buffer.from(await blob.arrayBuffer()).toString('base64')}`; this.onload(); }
  }
  runInNewContext(source, { indexedDB, Blob, FileReader, Uint8Array, atob, location: { origin: 'https://srca.4-04.is404.net' },
    URL: { createObjectURL(blob) { downloaded = blob; return 'blob:backup'; }, revokeObjectURL() {} },
    setTimeout() {}, document: { getElementById: id => elements[id], createElement: () => ({ click() {} }) },
    fetch: async () => ({ ok: true, json: async () => ({ user: { id: userId } }) }),
  });
  return { elements, download: async () => { await elements.export.onclick(); return JSON.parse(await downloaded.text()); },
    restore: async backup => { elements.import.files = [new Blob([JSON.stringify(backup)])]; await elements.import.onchange(); return elements.status.textContent; } };
}
function seed(factory, data) {
  return new Promise((resolve, reject) => {
    const r = factory.open('srca-field', 2);
    r.onerror = () => reject(r.error);
    r.onsuccess = () => {
      const db = r.result; const tx = db.transaction(Object.keys(data), 'readwrite');
      for (const [store, rows] of Object.entries(data)) for (const row of rows) tx.objectStore(store).put(row);
      tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error);
    };
  });
}
test('field backup round trip preserves records, photo blobs and shifts without transferring authentication', async () => {
  const oldDb = new IDBFactory(); const old = page(oldDb);
  await old.download(); // initialize schema
  await seed(oldDb, {
    entries: [{ clientId: 'entry-1', ownerId: 7, state: 'queued', changeId: 'change-1', data: { hoursWorked: 4 } }],
    photos: [{ photoId: 'photo-1', clientId: 'entry-1', blob: new Blob(['photo bytes'], { type: 'image/jpeg' }), uploaded: 4 }],
    shifts: [{ clientId: 'shift-1', ownerId: 7, state: 'queued' }],
    meta: [{ key: 'user', value: { id: 7 } }, { key: 'csrfToken', value: 'must-not-move' }],
  });
  const backup = await old.download();
  const destination = page(new IDBFactory());
  assert.match(await destination.restore(backup), /^Restored/);
  const restored = await destination.download();
  assert.deepEqual(restored.data.entries, backup.data.entries);
  assert.deepEqual(restored.data.photos, backup.data.photos);
  assert.deepEqual(restored.data.shifts, backup.data.shifts);
  assert.equal(restored.data.meta.some(r => r.key === 'csrfToken'), false);
  assert.deepEqual((await old.download()).data, backup.data, 'Source remains intact');
  assert.match(await destination.restore(backup), /already contains data/);
  assert.deepEqual((await destination.download()).data, restored.data, 'Failed restore is atomic');
  assert.match(await page(new IDBFactory(), 8).restore(backup), /another user/);
  assert.match(await page(new IDBFactory()).restore({ ...backup, version: 99 }), /Invalid backup/);
  const invalid = structuredClone(backup); invalid.data.photos[0].clientId = 'missing';
  assert.match(await page(new IDBFactory()).restore(invalid), /orphaned photos/);
  const duplicate = structuredClone(backup);
  duplicate.data.entries.push(duplicate.data.entries[0]);
  const retry = page(new IDBFactory());
  assert.match(await retry.restore(duplicate), /Could not complete/);
  assert.equal((await retry.download()).data.entries.length, 0, 'Partial import rolled back');
  assert.match(await retry.restore(backup), /^Restored/, 'Valid backup can be retried after failure');
});
