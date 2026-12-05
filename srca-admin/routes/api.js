// JSON API used by the field app (/app). Same sign-in, roles and audit log as
// the admin site. All routes need a signed-in user who may record entries.
//
// Responses are small on purpose: field staff pay for every megabyte.

const express = require('express');
const entries = require('../lib/entries');
const photos = require('../lib/photos');
const timeclock = require('../lib/timeclock');
const audit = require('../lib/audit');
const { can, canUsePillar, pillarScope } = require('../lib/permissions');
const { ROLES } = require('../lib/permissions');
const { staffHome } = require('../lib/screens');

const router = express.Router();
const MAX_BATCH = 25;
const CHUNK_LIMIT = 272 * 1024; // 256 KB pieces; old 64 KB clients still work

// API callers get JSON errors, not redirects to the sign-in page.
router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.user) return res.status(401).json({ error: 'signed-out' });
  if (!can(req.user, 'entries.create')) return res.status(403).json({ error: 'role' });
  next();
});

/** Who is signed in, plus the CSRF token the app must send with every change. */
router.get('/session', (req, res) => {
  const u = req.user;
  const cookie = require('../lib/session-cookie');
  const locked = (req.headers.cookie || '').split(';').some(value => value.trim() === cookie.offlineLock + '=1');
  if (locked) res.clearCookie(cookie.offlineLock, { ...cookie.options, httpOnly: false });
  res.json({
    user: { id: u.id, name: u.name, role: u.role, roleLabel: ROLES[u.role].label, pillarId: u.pillarId, pillarScope: pillarScope(u), allPillars: u.allPillars, pillarName: u.pillarName, canClock: can(u, 'time.clock'), workspace: staffHome(u) },
    csrfToken: req.session.csrfToken,
  });
});

/** Lists the phone keeps for offline use (the business dropdown). */
router.get('/reference', async (req, res, next) => {
  try {
    const [businesses, staff, pillars] = await Promise.all([entries.listBusinesses(req.user), entries.listWorkers(req.user), require('../lib/users').listPillars()]);
    // In production (real database) the phone must only see real SRCA
    // businesses — demo/test rows are for local development and must not be
    // selectable by field staff. In demo mode (no database) everything is
    // demo by design, so keep them so the flow stays exercisable locally.
    const visible = require('../lib/db').configured ? businesses.filter(b => !b.isDemo) : businesses;
    res.json({ businesses: visible, staff, pillars: pillars.filter(p => canUsePillar(req.user, p.id)), asOf: new Date().toISOString() });
  } catch (err) {
    next(err);
  }
});

/** Send a batch of entries saved on the phone. Each gets its own result. */
router.post('/entries/sync', express.json({ limit: '300kb' }), async (req, res, next) => {
  try {
    const batch = Array.isArray(req.body.entries) ? req.body.entries.slice(0, MAX_BATCH) : [];
    const results = [];
    for (const input of batch) {
      const outcome = await entries.saveFromDevice(req.user, input);
      if (outcome.result === 'saved' && outcome.action !== 'repeat') {
        await audit.record(req, outcome.action === 'insert' ? 'entry.create' : 'entry.update', { type: 'field_entry', id: input.clientId }, { via: 'field app', version: outcome.entry.version });
      }
      if (outcome.result === 'conflict') {
        await audit.record(req, 'entry.conflict', { type: 'field_entry', id: input.clientId }, { baseVersion: input.baseVersion, serverVersion: outcome.entry.version });
      }
      const { action, ...reply } = outcome;
      results.push({ clientId: input && input.clientId, ...reply });
    }
    res.json({ results });
  } catch (err) {
    next(err);
  }
});

/** This person's entries, so the phone can show review status. */
router.get('/entries', async (req, res, next) => {
  try {
    res.json({ entries: await entries.listMine(req.user) });
  } catch (err) {
    next(err);
  }
});

/** In a conflict, the person chose the server's version. */
router.post('/entries/:clientId/keep-server', async (req, res, next) => {
  try {
    const entry = await entries.keepServerVersion(req.user, req.params.clientId);
    if (!entry) return res.status(404).json({ error: 'not-found' });
    await audit.record(req, 'entry.conflictResolved', { type: 'field_entry', id: entry.clientId }, { kept: 'server' });
    res.json({ entry });
  } catch (err) {
    next(err);
  }
});

// ── Time clock ──────────────────────────────────────────────────────────────

/** This person's recent shifts (including any a manager corrected). */
router.get('/shifts', async (req, res, next) => {
  try {
    if (!can(req.user, 'time.clock')) return res.json({ shifts: [] });
    res.json({ shifts: await timeclock.listMine(req.user) });
  } catch (err) {
    next(err);
  }
});

/** Clock-ins and clock-outs saved on the phone. Phones can't edit past shifts. */
router.post('/shifts/sync', express.json({ limit: '100kb' }), async (req, res, next) => {
  try {
    if (!can(req.user, 'time.clock')) return res.status(403).json({ error: 'role' });
    const batch = Array.isArray(req.body.shifts) ? req.body.shifts.slice(0, 50) : [];
    const results = await timeclock.syncFromDevice(req.user, batch, await entries.listBusinesses(req.user));
    for (const r of results) {
      if (r.action === 'insert') await audit.record(req, 'time.clockIn', { type: 'time_shift', id: r.clientId }, { business: r.shift.businessName, at: r.shift.clockIn });
      if (r.action === 'clockOut' || (r.action === 'insert' && r.shift.clockOut)) await audit.record(req, 'time.clockOut', { type: 'time_shift', id: r.clientId }, { business: r.shift.businessName, hours: r.shift.hours });
    }
    res.json({ results: results.map(({ action, ...rest }) => rest) });
  } catch (err) {
    next(err);
  }
});

// ── Photos (resumable) ──────────────────────────────────────────────────────

/** Only the person who recorded the entry (or a reviewer) may upload its photos. */
async function loadPhoto(req, res, next) {
  try {
    if (!entries.UUID.test(req.params.photoId)) return res.status(400).json({ error: 'bad-id' });
    const photo = await entries.findPhoto(req.params.photoId);
    // The entry must be synced before its photos, so an unknown photo means "send the entry first".
    if (!photo || !canUsePillar(req.user, photo.pillarId)) return res.status(404).json({ error: 'entry-not-synced' });
    if (photo.recordedBy !== req.user.id && !can(req.user, 'entries.review')) return res.status(403).json({ error: 'not-yours' });
    req.photo = photo;
    next();
  } catch (err) {
    next(err);
  }
}

router.get('/photos/:photoId', loadPhoto, async (req, res, next) => {
  try {
    const stored = await photos.status(req.photo.photoId);
    // Repair a lost final response / DB update before acknowledging completion.
    if (stored.complete) await entries.markPhotoComplete(req.photo.photoId);
    res.json(stored);
  } catch (err) { next(err); }
});

router.put('/photos/:photoId', loadPhoto, express.raw({ type: 'application/octet-stream', limit: CHUNK_LIMIT }), async (req, res, next) => {
  try {
    const offset = Number(req.get('x-upload-offset'));
    if (!Number.isInteger(offset) || offset < 0 || !Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: 'bad-chunk' });
    }
    const result = await photos.appendChunk(req.photo.photoId, offset, req.body, req.photo.size);
    if (result.complete) {
      await entries.markPhotoComplete(req.photo.photoId);
      if (result.accepted) await audit.record(req, 'photo.upload', { type: 'photo', id: req.photo.photoId }, { entry: req.photo.clientId, bytes: req.photo.size });
    }
    res.json(result);
  } catch (err) {
    if (err.status === 400) return res.status(400).json({ error: err.message });
    next(err);
  }
});

// JSON errors for anything that goes wrong in the API.
router.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too-large' });
  // Missing table or column: the code was deployed but db/schema.sql wasn't rerun.
  if (err.code === '42P01' || err.code === '42703') {
    console.error('Database needs updating:', err.message);
    return res.status(503).json({ error: 'database-update' });
  }
  console.error(err);
  res.status(500).json({ error: 'server' });
});

module.exports = router;
