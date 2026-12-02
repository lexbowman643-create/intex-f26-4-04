/* Recovery deliberately does not register a worker, sync, or erase old data. */
(function () {
  'use strict';
  const stores = ['entries', 'photos', 'shifts', 'meta'];
  const status = document.getElementById('status');
  const request = r => new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  async function database() {
    const r = indexedDB.open('srca-field', 2);
    r.onupgradeneeded = () => {
      for (const name of stores) if (!r.result.objectStoreNames.contains(name)) {
        const store = r.result.createObjectStore(name, { keyPath: name === 'photos' ? 'photoId' : name === 'meta' ? 'key' : 'clientId' });
        if (name === 'photos') store.createIndex('byEntry', 'clientId');
      }
    };
    r.onblocked = () => { status.textContent = 'Close other field-app tabs and try again.'; };
    return request(r);
  }
  async function encode(value) {
    if (value instanceof Blob) return { fieldBlob: true, type: value.type, data: await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(value);
    }) };
    if (Array.isArray(value)) return Promise.all(value.map(encode));
    if (value && typeof value === 'object') return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await encode(v)])));
    return value;
  }
  function decode(value) {
    if (value && value.fieldBlob === true) return new Blob([Uint8Array.from(atob(value.data), c => c.charCodeAt(0))], { type: value.type });
    if (Array.isArray(value)) return value.map(decode);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decode(v)]));
    return value;
  }
  async function run(work) {
    status.textContent = 'Working…';
    try { await work(); } catch (err) { status.textContent = `Could not complete: ${err.message}. Original data was not deleted.`; }
  }
  document.getElementById('export').onclick = () => run(async () => {
    const db = await database();
    let data;
    try {
      const tx = db.transaction(stores, 'readonly');
      data = Object.fromEntries(await Promise.all(stores.map(async name => [name, await request(tx.objectStore(name).getAll())])));
    } finally { db.close(); }
    const backup = { format: 'srca-field-backup', version: 1, source: location.origin, data: await encode(data) };
    const url = URL.createObjectURL(new Blob([JSON.stringify(backup)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'srca-field-backup.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    status.textContent = 'Backup downloaded. Original data is unchanged. Restore it on the staff website.';
  });
  const input = document.getElementById('import');
  if (input) input.onchange = () => run(async () => {
    const file = input.files[0];
    if (!file) return;
    const session = await fetch('/api/app/session', { credentials: 'same-origin', cache: 'no-store' });
    if (!session.ok) throw new Error('Sign in on the staff website first');
    const { user } = await session.json();
    const backup = JSON.parse(await file.text());
    if (backup.format !== 'srca-field-backup' || backup.version !== 1 || !stores.every(name => Array.isArray(backup.data?.[name]))) throw new Error('Invalid backup');
    const data = decode(backup.data);
    for (const row of [...data.entries, ...data.shifts]) {
      if (row.ownerId !== user.id || typeof row.clientId !== 'string') throw new Error('Backup belongs to another user or contains invalid records');
    }
    const entryIds = new Set(data.entries.map(row => row.clientId));
    if (data.photos.some(photo => !entryIds.has(photo.clientId) || typeof photo.photoId !== 'string')) throw new Error('Backup contains orphaned photos');
    const db = await database();
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(stores, 'readwrite');
        let reason = 'Restore failed';
        tx.oncomplete = resolve;
        tx.onerror = () => reject(new Error(reason));
        tx.onabort = () => reject(new Error(reason));
        // Counts and writes share one transaction: never overwrite destination work.
        let checked = 0;
        for (const name of ['entries', 'photos', 'shifts']) {
          const r = tx.objectStore(name).count();
          r.onsuccess = () => {
            if (r.result) { reason = 'Staff app already contains data; export it and ask an administrator to reconcile the backups'; tx.abort(); return; }
            if (++checked !== 3) return;
            for (const store of ['entries', 'photos', 'shifts']) for (const row of data[store]) tx.objectStore(store).add(row);
            // Never transfer cached authentication or CSRF/session state.
            tx.objectStore('meta').put({ key: 'user', value: user });
            tx.objectStore('meta').put({ key: 'signedOut', value: false });
          };
        }
      });
    } finally { db.close(); }
    status.textContent = 'Restored. Open the field app, sync, and verify all entries, shifts and photos before removing the old installation or backup.';
  });
})();
