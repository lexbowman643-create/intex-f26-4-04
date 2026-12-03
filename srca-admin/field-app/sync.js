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
  const CHUNK = 256 * 1024; // new compressed photos normally fit one request
  const BATCH = 10; // entries per request

  // ── IndexedDB, wrapped in promises ────────────────────────────────────────

  let dbPromise;
  function openDb() {
    dbPromise =
      dbPromise ||
      new Promise((resolve, reject) => {
        // Version 2 added the time clock's shifts. Phones upgrading from
        // version 1 keep their entries and photos.
        const request = indexedDB.open(DB_NAME, 2);
        request.onupgradeneeded = () => {
          const db = request.result;
          const has = name => db.objectStoreNames.contains(name);
          if (!has('entries')) db.createObjectStore('entries', { keyPath: 'clientId' });
          if (!has('photos')) db.createObjectStore('photos', { keyPath: 'photoId' }).createIndex('byEntry', 'clientId');
          if (!has('meta')) db.createObjectStore('meta', { keyPath: 'key' });
          if (!has('shifts')) db.createObjectStore('shifts', { keyPath: 'clientId' });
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

  async function api(path, options = {}, timeoutMs = TIMEOUT_MS) {
    const headers = { Accept: 'application/json', ...(options.headers || {}) };
    if (options.method && options.method !== 'GET') headers['X-CSRF-Token'] = csrfToken;
    const abort = new AbortController();
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error('timeout'), { transport: 'timeout' }));
        abort.abort();
      }, timeoutMs);
    });
    const request = (async () => {
      let response, content;
      try {
        response = await fetch(path, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', ...options, headers, signal: abort.signal });
        if (response.status === 401) return { response };
        content = await response.text();
      } catch {
        throw Object.assign(new Error('unreachable'), { transport: 'unreachable' });
      }
      let body;
      try { body = JSON.parse(content); } catch { body = null; }
      return { response, body };
    })();
    const { response, body } = await Promise.race([request, deadline]).finally(() => clearTimeout(timer));
    if (response.status === 401) throw Object.assign(new Error('signed-out'), { signedOut: true });
    if (response.ok && (!body || typeof body !== 'object')) {
      throw Object.assign(new Error('unexpected-response'), { code: 'unexpected-response', status: response.status });
    }
    if (response.status === 403 && body?.error === 'csrf') csrfToken = null; // fetch a fresh one next run
    if (!response.ok) throw Object.assign(new Error(body?.error || `HTTP ${response.status}`), { status: response.status, code: body?.error });
    return body;
  }

  /** A sentence for the person, saying why nothing was sent. */
  function explain(err) {
    if (err.transport === 'timeout') return 'SRCA took too long to respond. Your records are saved on this phone. Try Sync now again.';
    if (err.transport === 'unreachable') return 'Couldn’t reach SRCA. Your records are saved on this phone. Try Sync now again.';
    if (err.code === 'unexpected-response') return 'SRCA returned an unexpected response. Your records are saved on this phone. Try again in a moment.';
    if (err.code === 'database-update') return 'The server’s database needs updating (ask an admin). Your entries are safe on this phone.';
    if (err.code === 'csrf') return 'The connection expired. Tap Sync now again.';
    if (err.code === 'role') return 'Your account isn’t allowed to send field entries. Ask an admin.';
    if (err.status === 403) return 'The server refused this (' + (err.code || 'not allowed') + '). Your entries are safe on this phone.';
    return 'The server had a problem (' + (err.code || 'error ' + err.status) + '). Your entries are safe on this phone; try again later.';
  }

  // The fields the phone sends; the server adds version, status and names.
  const FIELDS = ['entryType', 'businessId', 'pillarId', 'peopleServed', 'entryDate', 'periodMonth', 'hoursFrom', 'workers', 'employees', 'hoursWorked', 'note', 'latitude', 'longitude', 'gpsAccuracy', 'recordedAt'];
  const pick = source => Object.fromEntries(FIELDS.map(f => [f, source[f] == null ? null : source[f]]));

  // ── The sync run ──────────────────────────────────────────────────────────

  let running = null;
  let photoRun = null;

  /** Sync everything now. Safe to call often; concurrent calls share one run. */
  function run() {
    running = running || runOnce().finally(() => (running = null));
    // Release the report lane before waiting for photos. A second call can
    // sync a newly saved report while an earlier photo request is still slow.
    return running.then(async status => {
      if (status.problem || status.signedOut) return status;
      photoRun ||= runPhotos().finally(() => { photoRun = null; });
      const photos = await photoRun;
      return { ...status, photos: photos.photos, photoProblem: photos.problem };
    });
  }

  async function runOnce() {
    const status = { sent: 0, conflicts: 0, photos: 0, transport: null, signedOut: false, problem: null };
    announce('sync-start');
    try {
      const session = await refreshSession();
      await setMeta('reference', await api('/api/app/reference'));

      // Shifts first: a report's hours are worked out from them on the server.
      if (session.user.canClock) {
        await sendShifts(session.user);
        await pullShifts(session.user);
      }
      await sendEntries(session.user, status);
      await pullStatuses(session.user);
      await setMeta('lastSync', new Date().toISOString());
    } catch (err) {
      if (err.signedOut) {
        status.signedOut = true;
        await setMeta('signedOut', true);
      } else {
        if (err.code === 'role') await clearOfflineIdentity();
        // Nothing not yet confirmed is lost: it stays queued and goes next time.
        status.transport = err.transport || null;
        status.problem = explain(err);
        if (!err.transport) console.error('SRCA sync failed:', err);
      }
    }
    await setMeta('lastProblem', status.problem);
    announce('sync-end', status);
    return status;
  }

  async function runPhotos() {
    const work = async () => {
      const status = { photos: 0, problem: null };
      try {
        const user = await getMeta('user');
        if (user && !(await getMeta('signedOut'))) await sendPhotos(user, status);
      } catch (err) {
        status.problem = err.signedOut ? 'Sign in to finish sending photos.' : 'Photo upload paused. Photos remain saved on this phone; reports can still sync.';
        if (err.signedOut) await setMeta('signedOut', true);
      }
      await setMeta('lastPhotoProblem', status.problem);
      announce('photo-end', status);
      return status;
    };
    // Coordinate foreground/background uploads on browsers supporting Web Locks.
    // Older clients remain compatible with the server's offset checks.
    return scope.navigator?.locks ? scope.navigator.locks.request('srca-photo-upload', { ifAvailable: true }, lock => lock ? work() : { photos: 0, problem: null }) : work();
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
    if (result.result === 'saved') {
      Object.assign(entry, { state: 'sent', changeId: null, errors: null, serverCopy: null });
      adoptServer(entry, result.entry, false);
      status.sent++;
    } else if (result.result === 'conflict' || result.result === 'locked') {
      // Approval may happen while a phone is offline. Preserve its unsent
      // changes until the author explicitly chooses a version.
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
      if ((await getMeta('user'))?.id !== user.id || await getMeta('signedOut')) break;
      try {
      const path = `/api/app/photos/${photo.photoId}`;
      let { received, complete } = await api(path); // resume from what the server already has
      const validate = () => {
        if (!Number.isInteger(received) || received < 0 || received > photo.size || (complete && received !== photo.size)) throw new Error('Invalid photo acknowledgement');
      };
      const progress = slow => announce('progress', { photoId: photo.photoId, received, size: photo.size, complete,
        percent: complete ? 100 : Math.min(99, Math.floor(received / photo.size * 100)), slow });
      validate();
      await updatePhoto(photo.photoId, { uploaded: received, uploadError: null });
      progress(false);
      while (!complete) {
        if ((await getMeta('user'))?.id !== user.id || await getMeta('signedOut')) throw Object.assign(new Error('signed-out'), { signedOut: true });
        const piece = photo.blob.slice(received, received + CHUNK);
        const before = received;
        const slow = setTimeout(() => progress(true), 8000);
        const reply = await api(path, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream', 'X-Upload-Offset': String(received) },
          body: piece,
        }, 120000).finally(() => clearTimeout(slow));
        received = reply.received;
        complete = reply.complete;
        validate();
        if (!complete && received === before) throw new Error('Photo upload made no progress');
        await updatePhoto(photo.photoId, { uploaded: received, uploadError: null });
        progress(false);
      }
      // Uploaded: drop the full-size copy to free space on the phone; keep the thumbnail.
      await updatePhoto(photo.photoId, { complete: true, uploaded: photo.size, blob: null, uploadError: null });
      status.photos++;
      } catch (err) {
        if (err.signedOut) throw err;
        status.problem = 'Photo upload paused. Photos remain saved on this phone; reports can still sync.';
        await updatePhoto(photo.photoId, { uploadError: true });
        // One troublesome photo must not block other photos or report records.
      }
    }
  }

  async function updatePhoto(photoId, changes) {
    await tx(['photos'], 'readwrite', async t => {
      const store = t.objectStore('photos');
      const photo = await req(store.get(photoId));
      if (photo) store.put({ ...photo, ...changes });
    });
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

  // ── Time clock ────────────────────────────────────────────────────────────
  // A shift on the phone: { clientId, ownerId, businessId, clockIn, clockOut,
  // state: 'queued' | 'sent' | 'invalid', errors, server: { editedByName } }.
  // Phones only clock in and out; managers correct shifts on the admin site,
  // and their version always replaces the phone's.

  async function saveShift(shift) {
    await put('shifts', shift);
    announce('changed');
  }

  async function sendShifts(user) {
    const queued = (await getAll('shifts')).filter(s => s.state === 'queued' && s.ownerId === user.id);
    for (let i = 0; i < queued.length; i += BATCH) {
      const batch = queued.slice(i, i + BATCH);
      const { results } = await api('/api/app/shifts/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ shifts: batch.map(s => ({ clientId: s.clientId, businessId: s.businessId, clockIn: s.clockIn, clockOut: s.clockOut })) }),
      });
      for (const r of results) {
        const local = await get('shifts', r.clientId);
        if (!local) continue;
        const sentOut = (batch.find(b => b.clientId === r.clientId) || {}).clockOut || null;
        if (r.result === 'saved') {
          // If they clocked out while this was sending, keep that clock-out queued.
          const clockedOutMeanwhile = local.clockOut && local.clockOut !== sentOut && !r.shift.clockOut;
          Object.assign(local, fromServerShift(r.shift, user), clockedOutMeanwhile ? { clockOut: local.clockOut, state: 'queued' } : {});
        } else {
          Object.assign(local, { state: 'invalid', errors: r.errors || ['The server refused this shift.'] });
        }
        await put('shifts', local);
      }
    }
  }

  function fromServerShift(s, user) {
    return {
      clientId: s.clientId, ownerId: user.id, businessId: s.businessId, businessName: s.businessName,
      clockIn: new Date(s.clockIn).toISOString(), clockOut: s.clockOut ? new Date(s.clockOut).toISOString() : null,
      state: 'sent', errors: null, server: { editedByName: s.editedAt ? s.editedByName : null, source: s.source },
    };
  }

  /** Bring down corrections and shifts a manager added; drop ones a manager deleted. */
  async function pullShifts(user) {
    const { shifts } = await api('/api/app/shifts');
    const onServer = new Set(shifts.map(s => s.clientId));
    for (const s of shifts) {
      const local = await get('shifts', s.clientId);
      if (!local || local.state === 'sent') await put('shifts', fromServerShift(s, user));
    }
    const since = Date.now() - 60 * 86400000;
    for (const local of await getAll('shifts')) {
      if (local.ownerId === user.id && local.state === 'sent' && !onServer.has(local.clientId) && new Date(local.clockIn).getTime() > since) {
        await tx(['shifts'], 'readwrite', t => req(t.objectStore('shifts').delete(local.clientId)));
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
      shiftsWaiting: (await getAll('shifts')).filter(s => (userId == null || s.ownerId === userId) && s.state === 'queued').length,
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

  async function refreshSession(timeoutMs) {
    const session = await api('/api/app/session', {}, timeoutMs);
    if (session.user?.id == null || typeof session.csrfToken !== 'string') {
      throw Object.assign(new Error('unexpected-response'), { code: 'unexpected-response' });
    }
    csrfToken = session.csrfToken;
    await tx(['meta'], 'readwrite', async transaction => {
      const store = transaction.objectStore('meta');
      const prior = (await req(store.get('user')))?.value;
      if (prior?.id !== session.user.id || prior.role !== session.user.role || prior.pillarId !== session.user.pillarId || prior.allPillars !== session.user.allPillars) {
        for (const key of ['reference', 'lastSync', 'lastProblem', 'lastPhotoProblem']) store.delete(key);
      }
      store.put({ key: 'user', value: session.user });
      store.put({ key: 'signedOut', value: false });
    });
    return session;
  }

  // Lock the local workspace on explicit sign-out without deleting queued work.
  async function clearOfflineIdentity() {
    await tx(['meta'], 'readwrite', transaction => {
      const store = transaction.objectStore('meta');
      for (const key of ['user', 'reference', 'lastSync', 'lastProblem', 'lastPhotoProblem']) store.delete(key);
      store.put({ key: 'signedOut', value: true });
    });
  }

  function isOfflineLocked() {
    return typeof document !== 'undefined' && document.cookie.split(';').some(cookie => cookie.trim() === 'srca-offline-locked=1');
  }

  async function lockDevice() {
    try { await clearOfflineIdentity(); } finally { announce('signed-out'); }
  }

  async function signOut(token) {
    const response = await fetch('/logout', {
      method: 'POST', credentials: 'same-origin', headers: { Accept: 'application/json', 'X-CSRF-Token': token },
    });
    if (response.status !== 204) throw new Error('Sign out failed');
    await lockDevice().catch(() => {});
  }

  scope.SrcaSync = { run, saveEntry, saveShift, get, getAll, photosOf, getMeta, setMeta, summary, uuid, keepServerVersion, keepMyVersion, put, refreshSession, clearOfflineIdentity, isOfflineLocked, lockDevice, signOut };
})(self);
