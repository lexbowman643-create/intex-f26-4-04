// SRCA Field: on-phone storage and sync. Shared by the page (app.js) and the
// service worker (sw.js), so syncing also runs in the background when Android
// regains signal, even if the app is closed.
//
// Everything is saved on the phone (IndexedDB) first. Nothing is ever deleted
// from the phone until the server has confirmed it has a copy.
//
// Entry states on the phone:
//   queued    saved here, waiting to send
//   sent      the server has it (then pending / approved / rejected review)
//   conflict  someone else changed it meanwhile; the person must choose
//   invalid   the server refused it (shows the reasons; person fixes and saves)

(function (scope) {
  'use strict';

  const DB_NAME = 'srca-field';
  const CHUNK = 64 * 1024; // photo upload piece size
  const BATCH = 10; // entries per request

  // ── IndexedDB, wrapped in promises ────────────────────────────────────────

  let dbPromise;
  function openDb() {
    dbPromise =
      dbPromise ||
      new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore('entries', { keyPath: 'clientId' });
          db.createObjectStore('photos', { keyPath: 'photoId' }).createIndex('byEntry', 'clientId');
          db.createObjectStore('meta', { keyPath: 'key' });
        };
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
    return dbPromise;
  }

  async function tx(stores, mode, work) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(stores, mode);
      let result;
      Promise.resolve(work(t)).then(r => (result = r), reject);
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }

  const req = r => new Promise((resolve, reject) => ((r.onsuccess = () => resolve(r.result)), (r.onerror = () => reject(r.error))));
  const get = (store, key) => tx([store], 'readonly', t => req(t.objectStore(store).get(key)));
  const getAll = store => tx([store], 'readonly', t => req(t.objectStore(store).getAll()));
  const put = (store, value) => tx([store], 'readwrite', t => req(t.objectStore(store).put(value)));
  const photosOf = clientId => tx(['photos'], 'readonly', t => req(t.objectStore('photos').index('byEntry').getAll(clientId)));

  async function getMeta(key) {
    const row = await get('meta', key);
    return row ? row.value : null;
  }
  const setMeta = (key, value) => put('meta', { key, value });

  /**
   * Save an entry and its photos in one step, so a phone that dies mid-save
   * never keeps half an entry. `photos` items are { photoId, blob, thumb, size,
   * peopleShown, consents }. Photos left out of the list are removed.
   */
  async function saveEntry(entry, photos) {
    const keep = new Set(photos.map(p => p.photoId));
    await tx(['entries', 'photos'], 'readwrite', async t => {
      const photoStore = t.objectStore('photos');
      const existing = await req(photoStore.index('byEntry').getAll(entry.clientId));
      for (const old of existing) if (!keep.has(old.photoId)) photoStore.delete(old.photoId);
      for (const p of photos) {
        const old = existing.find(o => o.photoId === p.photoId);
        photoStore.put({ ...(old || { uploaded: 0, complete: false }), ...p, clientId: entry.clientId });
      }
      t.objectStore('entries').put(entry);
    });
    announce('changed');
  }

  // ── Talking to the page(s) ────────────────────────────────────────────────

  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('srca-field') : null;
  function announce(type, detail = {}) {
    if (channel) channel.postMessage({ type, ...detail });
    if (scope.dispatchEvent && typeof CustomEvent !== 'undefined') scope.dispatchEvent(new CustomEvent('srca-' + type, { detail }));
  }

  // ── Network helpers ───────────────────────────────────────────────────────

  let csrfToken = null;

  // How long to wait for the server before giving up on this run. Without a
  // limit, one request stuck on weak signal would block every later sync.
  const TIMEOUT_MS = 30000;

  async function api(path, options = {}) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrfToken;
    const abort = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = abort && setTimeout(() => abort.abort(), TIMEOUT_MS);
    let response;
    try {
      response = await fetch(path, { credentials: 'same-origin', ...options, headers, signal: abort && abort.signal });
    } catch {
      // No signal, or the server took too long.
      throw Object.assign(new Error('offline'), { offline: true });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (response.status === 401) throw Object.assign(new Error('signed-out'), { signedOut: true });
    const body = await response.json().catch(() => ({}));
    if (response.status === 403 && body.error === 'csrf') csrfToken = null; // fetch a fresh one next run
    if (!response.ok) throw Object.assign(new Error(body.error || `HTTP ${response.status}`), { status: response.status, code: body.error });
    return body;
  }

  /** A sentence for the person, saying why nothing was sent. */
  function explain(err) {
    if (err.offline) return 'No connection. Your entries are safe on this phone and will send automatically.';
    if (err.code === 'database-update') return 'The server’s database needs updating (ask an admin). Your entries are safe on this phone.';
    if (err.code === 'csrf') return 'The connection expired. Tap Sync now again.';
    if (err.code === 'role') return 'Your account isn’t allowed to send field entries. Ask an admin.';
    if (err.status === 403) return 'The server refused this (' + (err.code || 'not allowed') + '). Your entries are safe on this phone.';
    return 'The server had a problem (' + (err.code || 'error ' + err.status) + '). Your entries are safe on this phone; try again later.';
  }

  // The fields the phone sends; the server adds version, status and names.
  const FIELDS = ['entryType', 'businessId', 'entryDate', 'periodMonth', 'workers', 'employees', 'hoursWorked', 'monthlyRevenue', 'note', 'latitude', 'longitude', 'gpsAccuracy', 'recordedAt'];
  const pick = source => Object.fromEntries(FIELDS.map(f => [f, source[f] == null ? null : source[f]]));

  // ── The sync run ──────────────────────────────────────────────────────────

  let running = null;

  /** Sync everything now. Safe to call often; concurrent calls share one run. */
  function run() {
    running = running || runOnce().finally(() => (running = null));
    return running;
  }

  async function runOnce() {
    const status = { sent: 0, conflicts: 0, photos: 0, offline: false, signedOut: false, problem: null };
    announce('sync-start');
    try {
      const session = await api('/api/app/session');
      csrfToken = session.csrfToken;
      await setMeta('user', session.user);
      await setMeta('signedOut', false);
      await setMeta('reference', await api('/api/app/reference'));

      await sendEntries(session.user, status);
      await sendPhotos(session.user, status);
      await pullStatuses(session.user);
      await setMeta('lastSync', new Date().toISOString());
    } catch (err) {
      if (err.signedOut) {
        status.signedOut = true;
        await setMeta('signedOut', true);
      } else {
        // Nothing not yet confirmed is lost: it stays queued and goes next time.
        status.offline = !!err.offline;
        status.problem = explain(err);
        if (!err.offline) console.error('SRCA sync failed:', err);
      }
    }
    await setMeta('lastProblem', status.problem);
    announce('sync-end', status);
    return status;
  }

  async function sendEntries(user, status) {
    // Only this person's entries: if a phone is shared, nobody's entries are
    // sent under someone else's name.
    const queued = (await getAll('entries')).filter(e => e.state === 'queued' && e.ownerId === user.id);
    for (let i = 0; i < queued.length; i += BATCH) {
      const batch = queued.slice(i, i + BATCH);
      const payload = [];
      for (const entry of batch) {
        const photos = await photosOf(entry.clientId);
        payload.push({
          ...pick(entry.data),
          clientId: entry.clientId,
          changeId: entry.changeId,
          baseVersion: entry.baseVersion,
          photos: photos.map(p => ({ photoId: p.photoId, size: p.size, peopleShown: p.peopleShown, consents: p.consents })),
        });
      }
      const { results } = await api('/api/app/entries/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: payload }),
      });
      for (const result of results) await applyResult(result, payload.find(p => p.clientId === result.clientId), status);
    }
  }

  async function applyResult(result, sent, status) {
    const entry = await get('entries', result.clientId);
    if (!entry) return;
    // If the person edited the entry while it was being sent, keep the newer
    // edit queued; it will go in the next run.
    if (entry.changeId !== sent.changeId) return;
    if (result.result === 'saved' || result.result === 'locked') {
      Object.assign(entry, { state: 'sent', changeId: null, errors: null, serverCopy: null });
      adoptServer(entry, result.entry, result.result === 'locked');
      status.sent++;
    } else if (result.result === 'conflict') {
      Object.assign(entry, { state: 'conflict', serverCopy: result.entry });
      status.conflicts++;
    } else {
      Object.assign(entry, { state: 'invalid', errors: result.errors || ['You’re not allowed to send this entry.'] });
    }
    await put('entries', entry);
  }

  /** Take the server's version number, review status and (if newer) values. */
  function adoptServer(entry, server, overwrite) {
    if (overwrite || server.version > (entry.baseVersion || 0)) entry.data = { ...entry.data, ...pick(server) };
    entry.baseVersion = server.version;
    entry.server = { version: server.version, reviewStatus: server.reviewStatus, reviewNote: server.reviewNote, businessName: server.businessName };
  }

  async function sendPhotos(user, status) {
    const entries = new Map((await getAll('entries')).map(e => [e.clientId, e]));
    const pending = (await getAll('photos')).filter(p => {
      const entry = entries.get(p.clientId);
      return !p.complete && p.blob && entry && entry.ownerId === user.id && entry.server; // entry must be on the server first
    });
    for (const photo of pending) {
      const path = `/api/app/photos/${photo.photoId}`;
      let { received, complete } = await api(path); // resume from what the server already has
      while (!complete) {
        const piece = photo.blob.slice(received, received + CHUNK);
        const reply = await api(path, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Offset': String(received) },
          body: piece,
        });
        received = reply.received;
        complete = reply.complete;
        await updatePhoto(photo.photoId, { uploaded: received });
        announce('progress');
      }
      // Uploaded: drop the full-size copy to free space on the phone; keep the thumbnail.
      await updatePhoto(photo.photoId, { complete: true, uploaded: photo.size, blob: null });
      status.photos++;
    }
  }

  async function updatePhoto(photoId, changes) {
    const photo = await get('photos', photoId);
    if (photo) await put('photos', { ...photo, ...changes });
  }

  /** Bring down review results (and entries recorded on another phone). */
  async function pullStatuses(user) {
    const { entries: serverEntries } = await api('/api/app/entries');
    for (const server of serverEntries) {
      const local = await get('entries', server.clientId);
      if (!local) {
        await put('entries', {
          clientId: server.clientId,
          ownerId: user.id,
          data: pick(server),
          state: 'sent',
          baseVersion: server.version,
          server: { version: server.version, reviewStatus: server.reviewStatus, reviewNote: server.reviewNote, businessName: server.businessName },
          photoSummary: server.photos.map(p => ({ photoId: p.photoId, complete: p.complete })),
          createdAt: server.recordedAt,
          updatedAt: server.updatedAt,
        });
      } else if (local.state === 'sent') {
        adoptServer(local, server, false);
        await put('entries', local);
      }
    }
  }

  /** Counts for the home screen. */
  async function summary(userId) {
    const entries = (await getAll('entries')).filter(e => userId == null || e.ownerId === userId);
    const photos = await getAll('photos');
    const mine = new Set(entries.map(e => e.clientId));
    return {
      queued: entries.filter(e => e.state === 'queued').length,
      conflicts: entries.filter(e => e.state === 'conflict').length,
      invalid: entries.filter(e => e.state === 'invalid').length,
      photosWaiting: photos.filter(p => mine.has(p.clientId) && !p.complete).length,
      total: entries.length,
    };
  }

  function uuid() {
    if (scope.crypto && crypto.randomUUID) return crypto.randomUUID();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  async function keepServerVersion(clientId) {
    const entry = await get('entries', clientId);
    if (!entry || !entry.serverCopy) return;
    const session = await api('/api/app/session');
    csrfToken = session.csrfToken;
    const { entry: server } = await api(`/api/app/entries/${clientId}/keep-server`, { method: 'POST' });
    Object.assign(entry, { state: 'sent', changeId: null, serverCopy: null });
    adoptServer(entry, server, true);
    await put('entries', entry);
    announce('changed');
  }

  /** Keep this phone's version: resend it on top of the server's latest. */
  async function keepMyVersion(clientId) {
    const entry = await get('entries', clientId);
    if (!entry || !entry.serverCopy) return;
    Object.assign(entry, { state: 'queued', baseVersion: entry.serverCopy.version, changeId: uuid(), serverCopy: null });
    await put('entries', entry);
    announce('changed');
  }

  /** On sign-out: remove this person's (already sent) entries from a shared phone. */
  async function forgetUser(userId) {
    await tx(['entries', 'photos', 'meta'], 'readwrite', async t => {
      const entries = await req(t.objectStore('entries').getAll());
      for (const e of entries.filter(x => x.ownerId === userId && x.state !== 'queued')) {
        t.objectStore('entries').delete(e.clientId);
        const photos = await req(t.objectStore('photos').index('byEntry').getAll(e.clientId));
        for (const p of photos) t.objectStore('photos').delete(p.photoId);
      }
      t.objectStore('meta').delete('user');
    });
  }

  /** A fresh CSRF token for one-off requests from the page. */
  async function freshToken() {
    const session = await api('/api/app/session');
    csrfToken = session.csrfToken;
    return csrfToken;
  }

  scope.SrcaSync = { run, saveEntry, get, getAll, photosOf, getMeta, setMeta, summary, uuid, keepServerVersion, keepMyVersion, put, forgetUser, freshToken };
})(self);
