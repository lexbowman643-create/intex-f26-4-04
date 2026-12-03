// Field entries recorded on phones: validation, saving, syncing and conflicts.
//
// How sync stays safe on bad connections (the client's acceptance test is
// "10 entries with photos in airplane mode, reconnect, nothing lost or
// duplicated"):
//
//  - The phone gives every entry a random clientId when it is created. The
//    server stores it with a UNIQUE constraint, so an entry can only ever exist
//    once, however many times the phone sends it.
//  - Every save from the phone also carries a random changeId. If the phone
//    sends the same change twice (because the reply was lost when signal
//    dropped), the server recognizes the changeId and simply answers "saved"
//    again instead of applying it twice.
//  - Every entry has a version number. The phone says which version it edited
//    (baseVersion). If the server's copy has moved on since then, someone else
//    changed it: the server keeps BOTH versions as a conflict and tells the
//    phone, so a person chooses. Nothing is overwritten silently.
//
// The memory functions below follow exactly the same rules as the SQL ones.

const { query, transaction } = require('./db');
const memory = require('./memory');
const { can, pillarScope, canUsePillar } = require('./permissions');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ENTRY_TYPES = ['business_metrics', 'people_served'];
const MAX_PHOTOS = 6;
const MAX_PHOTO_BYTES = 2 * 1024 * 1024; // phones shrink photos to ~100–200 KB first
const MAX_MONTH_HOURS = 744; // 31 days × 24 hours

// ── Reference data the phone caches for offline use ─────────────────────────

async function listBusinesses(user) {
  const pillar = pillarScope(user);
  const result = await query(
    `SELECT business_id AS id, regexp_replace(business_name, '^Demo: ', '') AS name, pillar_id AS "pillarId", province
     FROM businesses WHERE is_active AND ($1::int IS NULL OR pillar_id = $1) ORDER BY business_name`,
    [pillar],
  );
  if (result) return result.rows;
  return memory.businesses.filter(b => b.isActive && (pillar === null || b.pillarId === pillar)).map(({ isActive, ...b }) => b);
}

/**
 * Staff who can be listed as employees on a business report: active accounts
 * with the Staff role. Field staff see their own pillar; others see everyone.
 * The phone keeps this list for offline use and shows the business's pillar.
 */
async function listWorkers(user) {
  const pillar = pillarScope(user);
  if (pillar === 0) return [];
  const result = await query(
    `SELECT user_id AS id, full_name AS name, pillar_id AS "pillarId", all_pillars AS "allPillars", role_code AS role FROM staff_users
     WHERE is_active AND role_code IN ('field', 'editor') AND ($1::int IS NULL OR pillar_id = $1 OR all_pillars OR role_code = 'editor') ORDER BY full_name`,
    [pillar],
  );
  if (result) return result.rows;
  return memory.state.users
    .filter(u => can(u, 'time.clock') && (pillar === null || canUsePillar(u, pillar)))
    .map(u => ({ id: u.id, name: u.name, pillarId: u.pillarId, allPillars: u.allPillars, role: u.role }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// ── Validation ──────────────────────────────────────────────────────────────
// The phone checks the same rules before saving, so these errors should be
// rare. The server checks again because the phone can't be trusted.

const text = (value, max) => (value == null ? '' : String(value).trim().slice(0, max));

function wholeNumber(value, min, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function decimal(value, min, max) {
  const n = Number(value);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 100) / 100 : null;
}

/**
 * Check a business-metrics entry sent by a phone.
 * Returns { entry } with cleaned values, or { errors: [...] }.
 */
async function validate(input, user) {
  const errors = [];
  const entry = {
    clientId: String(input.clientId || ''),
    entryType: input.entryType,
    note: text(input.note, 1000),
    recordedAt: new Date(input.recordedAt),
  };
  if (!UUID.test(entry.clientId)) errors.push('Missing entry ID.');
  if (!ENTRY_TYPES.includes(entry.entryType)) errors.push('Unknown entry type.');
  if (Number.isNaN(entry.recordedAt.getTime())) entry.recordedAt = new Date();

  // Business: must exist and be one this user may record for.
  const business = (await listBusinesses(user)).find(b => Number(b.id) === Number(input.businessId));
  if (entry.entryType === 'people_served' && !input.businessId) {
    const pillar = Number(input.pillarId ?? pillarScope(user));
    if (![1, 2, 3].includes(pillar) || !canUsePillar(user, pillar)) errors.push('Choose a pillar you can report for.');
    else Object.assign(entry, { businessId: null, businessName: null, pillarId: pillar });
  } else if (!business) errors.push('Choose a business.');
  else Object.assign(entry, { businessId: Number(business.id), businessName: business.name, pillarId: Number(business.pillarId) });

  // Dates: the visit date and the month the numbers cover.
  entry.entryDate = /^\d{4}-\d{2}-\d{2}$/.test(input.entryDate) ? input.entryDate : null;
  // The month a report covers is the month of its date. Older app versions
  // still send it separately; newer ones leave it to the server.
  entry.periodMonth = /^\d{4}-\d{2}$/.test(input.periodMonth) ? input.periodMonth : entry.entryDate ? entry.entryDate.slice(0, 7) : null;
  const parsedDate = Date.parse(entry.entryDate + 'T00:00:00Z');
  if (!entry.entryDate || entry.entryDate.startsWith('0000') || !Number.isFinite(parsedDate) ||
      new Date(parsedDate).toISOString().slice(0, 10) !== entry.entryDate) errors.push('Enter a valid date.');
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(entry.periodMonth || '') || entry.periodMonth.startsWith('0000')) errors.push('Choose a valid reporting month.');

  // Employees and hours. Current phones send hoursFrom 'clock': the server
  // fills in each person's hours from their clock-ins (lib/timeclock.js), so
  // Staff never type hours. Reports still queued on phones with an older app
  // version send a list of named people with hours, or typed totals; both are
  // accepted so nothing recorded offline is lost.
  const hasServiceCount = typeof input.peopleServed === 'number' ||
    (typeof input.peopleServed === 'string' && /^\d+$/.test(input.peopleServed));
  entry.peopleServed = !hasServiceCount
    ? null : wholeNumber(input.peopleServed, 0, 1000000);
  if (entry.peopleServed === null && (entry.entryType === 'people_served' || (input.peopleServed != null && input.peopleServed !== ''))) {
    errors.push('Enter a whole number of people served between 0 and 1,000,000.');
  }
  if (entry.entryType === 'people_served') {
    Object.assign(entry, { hoursFrom: 'typed', workers: null, employees: null, hoursWorked: null });
  } else if (input.hoursFrom === 'clock') {
    Object.assign(entry, { hoursFrom: 'clock', workers: null, employees: 0, hoursWorked: 0 }); // filled in when saved
  } else if (Array.isArray(input.workers)) {
    entry.hoursFrom = 'people';
    const allowed = business ? (await listWorkers(user)).filter(w => canUsePillar({ ...w, isActive: true }, business.pillarId)) : [];
    const seen = new Set();
    entry.workers = [];
    for (const w of input.workers.slice(0, 200)) {
      const person = allowed.find(a => Number(a.id) === Number(w.userId));
      const hours = decimal(w.hours, 0, MAX_MONTH_HOURS);
      if (!person) { if (business) errors.push('One of the employees isn’t an active Staff account in this business’s pillar.'); continue; }
      if (seen.has(person.id)) continue;
      seen.add(person.id);
      if (hours === null) errors.push(`${person.name}: enter hours between 0 and ${MAX_MONTH_HOURS}.`);
      entry.workers.push({ userId: Number(person.id), name: person.name, hours });
    }
    if (!entry.workers.length) errors.push('Add at least one employee and their hours.');
    entry.employees = entry.workers.length;
    entry.hoursWorked = Math.round(entry.workers.reduce((sum, w) => sum + (w.hours || 0), 0) * 100) / 100;
  } else {
    entry.hoursFrom = 'typed';
    entry.workers = null; // older app: typed totals, no names
    entry.employees = wholeNumber(input.employees, 0, 10000);
    entry.hoursWorked = decimal(input.hoursWorked, 0, 1000000);
    if (entry.employees === null) errors.push('Employees must be a whole number.');
    if (entry.hoursWorked === null) errors.push('Hours worked must be a number.');
  }
  // Revenue is no longer collected (Dec 1). Older reports keep theirs; anything
  // an older app version still sends is ignored.
  entry.monthlyRevenue = null;

  // GPS: captured automatically. A phone that couldn't get a fix still saves
  // the entry (nothing is lost) and the admin site shows "no location".
  const lat = Number(input.latitude);
  const lng = Number(input.longitude);
  const hasGps = input.latitude != null && input.longitude != null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;
  entry.latitude = hasGps ? lat : null;
  entry.longitude = hasGps ? lng : null;
  entry.gpsAccuracy = hasGps && Number.isFinite(Number(input.gpsAccuracy)) ? Math.round(Number(input.gpsAccuracy)) : null;

  // Photos and consent: every person shown needs a recorded consent, and a
  // child needs a guardian's name.
  const photos = Array.isArray(input.photos) ? input.photos : [];
  if (photos.length > MAX_PHOTOS) errors.push(`Up to ${MAX_PHOTOS} photos per entry.`);
  entry.photos = photos.slice(0, MAX_PHOTOS).map((photo, i) => {
    const label = `Photo ${i + 1}`;
    const clean = {
      photoId: String(photo.photoId || ''),
      size: wholeNumber(photo.size, 1, MAX_PHOTO_BYTES),
      peopleShown: Boolean(photo.peopleShown),
      consents: [],
    };
    if (!UUID.test(clean.photoId)) errors.push(`${label}: missing photo ID.`);
    if (!clean.size) errors.push(`${label}: file is too large.`);
    if (clean.peopleShown) {
      const consents = Array.isArray(photo.consents) ? photo.consents : [];
      if (!consents.length) errors.push(`${label}: record consent for each person shown.`);
      clean.consents = consents.slice(0, 30).map(c => {
        const consent = {
          personName: text(c.personName, 120),
          isChild: Boolean(c.isChild),
          guardianName: c.isChild ? text(c.guardianName, 120) : '',
          consentGiven: c.consentGiven === true,
        };
        if (!consent.personName) errors.push(`${label}: enter the name of each person shown.`);
        if (!consent.consentGiven) errors.push(`${label}: ${consent.personName || 'each person'} must give consent.`);
        if (consent.isChild && !consent.guardianName) errors.push(`${label}: a child needs a guardian’s consent.`);
        return consent;
      });
    }
    return clean;
  });

  return errors.length ? { errors: [...new Set(errors)] } : { entry };
}

// ── Reading ─────────────────────────────────────────────────────────────────

const ENTRY_COLUMNS = `
  e.entry_id, e.client_id, e.entry_type, e.pillar_id, e.business_id, regexp_replace(b.business_name, '^Demo: ', '') AS business_name,
  to_char(e.entry_date, 'YYYY-MM-DD') AS entry_date, to_char(e.period_month, 'YYYY-MM') AS period_month,
  e.latitude, e.longitude, e.gps_accuracy_m, e.people_served, e.employees, e.hours_worked, e.hours_from, e.monthly_revenue_sbd,
  e.note, e.recorded_by, u.full_name AS recorded_by_name, e.recorded_at, e.synced_at, e.updated_at,
  e.version, e.last_change_id, e.review_status, e.review_note, e.reviewed_by, e.reviewed_at, r.full_name AS reviewed_by_name`;

function fromRow(row, photos = [], workers = []) {
  return {
    id: row.entry_id,
    clientId: row.client_id,
    entryType: row.entry_type,
    pillarId: row.pillar_id,
    businessId: row.business_id,
    businessName: row.business_name,
    entryDate: row.entry_date,
    periodMonth: row.period_month,
    latitude: row.latitude == null ? null : Number(row.latitude),
    longitude: row.longitude == null ? null : Number(row.longitude),
    gpsAccuracy: row.gps_accuracy_m,
    peopleServed: row.people_served,
    employees: row.employees,
    hoursWorked: row.hours_worked == null ? null : Number(row.hours_worked),
    hoursFrom: row.hours_from,
    monthlyRevenue: row.monthly_revenue_sbd == null ? null : Number(row.monthly_revenue_sbd),
    note: row.note,
    recordedBy: row.recorded_by,
    recordedByName: row.recorded_by_name,
    recordedAt: row.recorded_at,
    syncedAt: row.synced_at,
    updatedAt: row.updated_at,
    version: row.version,
    lastChangeId: row.last_change_id,
    reviewStatus: row.review_status,
    reviewNote: row.review_note,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    reviewedByName: row.reviewed_by_name,
    photos,
    workers,
  };
}

async function workersFor(db, entryIds) {
  const map = new Map();
  if (!entryIds.length) return map;
  const result = await db.query(
    `SELECT w.entry_id, w.user_id, u.full_name, w.hours FROM entry_workers w JOIN staff_users u ON u.user_id = w.user_id
     WHERE w.entry_id = ANY($1) ORDER BY u.full_name`,
    [entryIds],
  );
  for (const row of (result && result.rows) || []) {
    if (!map.has(row.entry_id)) map.set(row.entry_id, []);
    map.get(row.entry_id).push({ userId: row.user_id, name: row.full_name, hours: Number(row.hours) });
  }
  return map;
}

async function photosFor(db, entryIds) {
  if (!entryIds.length) return new Map();
  const result = await db.query(
    `SELECT p.entry_id, p.photo_id, p.byte_size, p.people_shown, p.upload_complete,
            COALESCE(json_agg(json_build_object('personName', c.person_name, 'isChild', c.is_child,
              'guardianName', c.guardian_name, 'consentGiven', TRUE)) FILTER (WHERE c.consent_id IS NOT NULL), '[]') AS consents
     FROM entry_photos p LEFT JOIN photo_consents c ON c.photo_id = p.photo_id
     WHERE p.entry_id = ANY($1) GROUP BY p.entry_id, p.photo_id ORDER BY p.created_at`,
    [entryIds],
  );
  const map = new Map();
  for (const row of (result && result.rows) || []) {
    if (!map.has(row.entry_id)) map.set(row.entry_id, []);
    map.get(row.entry_id).push({ photoId: row.photo_id, size: row.byte_size, peopleShown: row.people_shown, complete: row.upload_complete, consents: row.consents });
  }
  return map;
}

async function selectEntries(db, where, params, page = '') {
  const result = await db.query(
    `SELECT ${ENTRY_COLUMNS} FROM field_entries e
     LEFT JOIN businesses b ON b.business_id = e.business_id
     LEFT JOIN staff_users u ON u.user_id = e.recorded_by
     LEFT JOIN staff_users r ON r.user_id = e.reviewed_by
     ${where} ORDER BY e.synced_at DESC, e.entry_id DESC ${page}`,
    params,
  );
  if (!result) return null;
  const ids = result.rows.map(r => r.entry_id);
  const [photos, workers] = await Promise.all([photosFor(db, ids), workersFor(db, ids)]);
  return result.rows.map(row => fromRow(row, photos.get(row.entry_id) || [], workers.get(row.entry_id) || []));
}

function memoryView(entry) {
  const user = memory.state.users.find(u => u.id === entry.recordedBy);
  const reviewer = memory.state.users.find(u => u.id === entry.reviewedBy);
  const workers = (entry.workers || []).map(w => {
    const person = memory.state.users.find(u => u.id === w.userId);
    return { userId: w.userId, name: person ? person.name : w.name, hours: w.hours };
  });
  return { ...entry, recordedByName: user ? user.name : null, reviewedByName: reviewer ? reviewer.name : null, photos: entry.photos.map(p => ({ ...p })), workers };
}

async function findByClientId(clientId) {
  const rows = await selectEntries({ query }, 'WHERE e.client_id = $1', [clientId]);
  if (rows) return rows[0] || null;
  const entry = memory.state.entries.find(e => e.clientId === clientId);
  return entry ? memoryView(entry) : null;
}

/** Entries a person recorded (for "My entries" on the phone). */
async function listMine(user) {
  const rows = await selectEntries({ query }, 'WHERE e.recorded_by = $1 AND ($2::int IS NULL OR e.pillar_id = $2)', [user.id, pillarScope(user)]);
  if (rows) return rows;
  return memory.state.entries.filter(e => e.recordedBy === user.id && canUsePillar(user, e.pillarId)).map(memoryView);
}

/** Entries visible in the admin site: all, or one pillar for field staff. */
async function listForAdmin(user, { status } = {}) {
  return (await pageForAdmin(user, { status, perPage: null })).entries;
}

/**
 * One page of the admin list, newest first, plus the total, so the page
 * (and its photos) stays small however many entries pile up.
 * `clientId` narrows the list to a single entry.
 */
async function pageForAdmin(user, { status, page = 1, perPage = 25, clientId = null, serviceOnly = false } = {}) {
  const pillar = pillarScope(user);
  const where = `WHERE ($1::int IS NULL OR e.pillar_id = $1) AND ($2::text IS NULL OR e.review_status = $2) AND ($3::uuid IS NULL OR e.client_id = $3)
    AND (NOT $4::boolean OR e.people_served IS NOT NULL)`;
  const params = [pillar, status || null, clientId, serviceOnly];
  const limit = perPage ? `LIMIT ${Number(perPage)} OFFSET ${(Math.max(1, Number(page) || 1) - 1) * Number(perPage)}` : '';
  const rows = await selectEntries({ query }, where, params, limit);
  if (rows) {
    const total = perPage ? Number((await query(`SELECT COUNT(*)::int AS n FROM field_entries e ${where}`, params)).rows[0].n) : rows.length;
    return { entries: rows, total };
  }
  const all = memory.state.entries
    .filter(e => (pillar === null || e.pillarId === pillar) && (!status || e.reviewStatus === status) && (!clientId || e.clientId === clientId)
      && (!serviceOnly || e.peopleServed != null))
    .sort((a, b) => b.syncedAt - a.syncedAt)
    .map(memoryView);
  const start = perPage ? (Math.max(1, Number(page) || 1) - 1) * perPage : 0;
  return { entries: perPage ? all.slice(start, start + perPage) : all, total: all.length };
}

/** The entry with this number, if this user may see it. */
async function findForAdminById(user, id) {
  const pillar = pillarScope(user);
  const rows = await selectEntries({ query }, 'WHERE e.entry_id = $1 AND ($2::int IS NULL OR e.pillar_id = $2)', [Number(id), pillar]);
  if (rows) return rows[0] || null;
  const entry = memory.state.entries.find(e => Number(e.id) === Number(id) && (pillar === null || e.pillarId === pillar));
  return entry ? memoryView(entry) : null;
}

/** Which photo belongs to which entry (used to authorize photo uploads). */
async function findPhoto(photoId) {
  const result = await query(
    `SELECT p.photo_id, p.byte_size, e.client_id, e.recorded_by, e.pillar_id
     FROM entry_photos p JOIN field_entries e ON e.entry_id = p.entry_id WHERE p.photo_id = $1`,
    [photoId],
  );
  if (result) {
    const row = result.rows[0];
    return row ? { photoId: row.photo_id, size: row.byte_size, clientId: row.client_id, recordedBy: row.recorded_by, pillarId: row.pillar_id } : null;
  }
  for (const entry of memory.state.entries) {
    const photo = entry.photos.find(p => p.photoId === photoId);
    if (photo) return { photoId, size: photo.size, clientId: entry.clientId, recordedBy: entry.recordedBy, pillarId: entry.pillarId };
  }
  return null;
}

async function markPhotoComplete(photoId) {
  const result = await query('UPDATE entry_photos SET upload_complete = TRUE WHERE photo_id = $1', [photoId]);
  if (result) return;
  for (const entry of memory.state.entries) for (const photo of entry.photos) if (photo.photoId === photoId) photo.complete = true;
}

// ── Saving from a phone ─────────────────────────────────────────────────────

/** May this user change this existing entry from their phone? */
function mayEdit(user, existing) {
  return canUsePillar(user, existing.pillarId) && (existing.recordedBy === user.id || can(user, 'entries.review'));
}

/**
 * Apply one entry sent by a phone. Returns one of:
 *   { result: 'saved', entry }     stored (or was already stored)
 *   { result: 'conflict', entry }  the server copy changed meanwhile; entry is the server copy
 *   { result: 'locked', entry }    already approved, so it can't change from a phone
 *   { result: 'invalid', errors }
 *   { result: 'forbidden' }
 */
async function saveFromDevice(user, input) {
  if (!can(user, 'entries.create')) return { result: 'forbidden' };
  const { entry, errors } = await validate(input, user);
  if (errors) return { result: 'invalid', errors };
  const changeId = UUID.test(String(input.changeId)) ? String(input.changeId) : null;
  if (!changeId) return { result: 'invalid', errors: ['Missing change ID.'] };
  const baseVersion = Number(input.baseVersion) || 0;

  const sqlResult = await transaction(client => saveSql(client, user, entry, changeId, baseVersion, input));
  if (sqlResult) return sqlResult;
  return saveMemory(user, entry, changeId, baseVersion, input);
}

function decide(user, existing, changeId, baseVersion) {
  if (!existing) return 'insert';
  if (!mayEdit(user, existing)) return 'forbidden';
  if (existing.lastChangeId === changeId) return 'repeat'; // same change sent again
  if (existing.reviewStatus === 'approved') return 'locked';
  if (baseVersion === existing.version) return 'update';
  return 'conflict';
}

function saveMemory(user, entry, changeId, baseVersion, input) {
  const state = memory.state;
  const existing = state.entries.find(e => e.clientId === entry.clientId);
  const action = decide(user, existing, changeId, baseVersion);
  const now = new Date();
  const withUploads = (photos, old = []) =>
    photos.map(p => ({ ...p, complete: Boolean((old.find(o => o.photoId === p.photoId) || {}).complete) }));

  if (action === 'forbidden') return { result: 'forbidden' };
  if (action === 'repeat') return { result: 'saved', entry: memoryView(existing) };
  if (action === 'locked') return { result: 'locked', entry: memoryView(existing) };
  if (action === 'conflict') {
    state.conflicts.push({ id: state.nextConflictId++, clientId: entry.clientId, incoming: input, incomingBy: user.id, baseVersion, serverVersion: existing.version, createdAt: now, resolvedAt: null });
    return { result: 'conflict', entry: memoryView(existing) };
  }
  if (action === 'insert') {
    const created = { id: state.nextEntryId++, ...entry, photos: withUploads(entry.photos), recordedBy: user.id, syncedAt: now, updatedAt: now, version: 1, lastChangeId: changeId, reviewStatus: 'pending', reviewNote: null };
    state.entries.push(created);
    if (created.hoursFrom === 'clock') require('./timeclock').refreshMemory(created.businessId, created.periodMonth, created.clientId);
    return { result: 'saved', action, entry: memoryView(created) };
  }
  // update: an edit sends it back for review
  if (!Object.hasOwn(input, 'peopleServed')) entry.peopleServed = existing.peopleServed;
  Object.assign(existing, entry, { workers: entry.hoursFrom === 'people' ? entry.workers : null, photos: withUploads(entry.photos, existing.photos), updatedAt: now, version: existing.version + 1, lastChangeId: changeId, reviewStatus: 'pending', reviewNote: null });
  resolveConflictsMemory(entry.clientId, user, 'device');
  if (existing.hoursFrom === 'clock') require('./timeclock').refreshMemory(existing.businessId, existing.periodMonth, existing.clientId);
  return { result: 'saved', action, entry: memoryView(existing) };
}

async function saveSql(client, user, entry, changeId, baseVersion, input) {
  // FOR UPDATE locks the row so two phones syncing at once can't both win.
  const found = await client.query(
    `SELECT entry_id, recorded_by, version, last_change_id, review_status, pillar_id
     FROM field_entries WHERE client_id = $1 FOR UPDATE`,
    [entry.clientId],
  );
  const row = found.rows[0];
  const existing = row && { recordedBy: row.recorded_by, pillarId: row.pillar_id, version: row.version, lastChangeId: row.last_change_id, reviewStatus: row.review_status };
  const action = decide(user, existing, changeId, baseVersion);
  const current = async () => (await selectEntries(client, 'WHERE e.client_id = $1', [entry.clientId]))[0];

  if (action === 'forbidden') return { result: 'forbidden' };
  if (action === 'repeat') return { result: 'saved', entry: await current() };
  if (action === 'locked') return { result: 'locked', entry: await current() };
  if (action === 'conflict') {
    await client.query(
      `INSERT INTO entry_conflicts (entry_id, incoming, incoming_by, base_version, server_version) VALUES ($1, $2, $3, $4, $5)`,
      [row.entry_id, JSON.stringify(input), user.id, baseVersion, row.version],
    );
    return { result: 'conflict', entry: await current() };
  }

  const values = [
    entry.entryType, entry.pillarId, entry.businessId, entry.entryDate, `${entry.periodMonth}-01`,
    entry.latitude, entry.longitude, entry.gpsAccuracy, entry.employees, entry.hoursWorked,
    entry.monthlyRevenue, entry.note, changeId, entry.hoursFrom, entry.peopleServed,
  ];
  let entryId;
  if (action === 'insert') {
    const inserted = await client.query(
      `INSERT INTO field_entries (entry_type, pillar_id, business_id, entry_date, period_month, latitude, longitude,
         gps_accuracy_m, employees, hours_worked, monthly_revenue_sbd, note, last_change_id, hours_from, people_served, client_id, recorded_by, recorded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING entry_id`,
      [...values, entry.clientId, user.id, entry.recordedAt],
    );
    entryId = inserted.rows[0].entry_id;
  } else {
    entryId = row.entry_id;
    await client.query(
      `UPDATE field_entries SET entry_type=$1, pillar_id=$2, business_id=$3, entry_date=$4, period_month=$5, latitude=$6,
         longitude=$7, gps_accuracy_m=$8, employees=$9, hours_worked=$10, monthly_revenue_sbd=$11, note=$12,
         last_change_id=$13, hours_from=$14, people_served=CASE WHEN $17 THEN $15 ELSE people_served END, version = version + 1, review_status = 'pending', review_note = NULL, updated_at = NOW()
       WHERE entry_id = $16`,
      [...values, entryId, Object.hasOwn(input, 'peopleServed')],
    );
    await client.query(
      `UPDATE entry_conflicts SET resolved_at = NOW(), resolved_by = $2, resolution = 'device' WHERE entry_id = $1 AND resolved_at IS NULL`,
      [entryId, user.id],
    );
  }

  // Employees: from clock-ins, or the list an older app sent (or none).
  if (entry.hoursFrom === 'clock') {
    await require('./timeclock').refreshReports(client, entry.businessId, entry.periodMonth, entryId);
  } else {
    await client.query('DELETE FROM entry_workers WHERE entry_id = $1', [entryId]);
    for (const w of entry.workers || []) {
      await client.query('INSERT INTO entry_workers (entry_id, user_id, hours) VALUES ($1, $2, $3)', [entryId, w.userId, w.hours]);
    }
  }

  // Photos and consents: replace this entry's list with what the phone sent,
  // keeping upload progress for photos that were already known.
  const keep = entry.photos.map(p => p.photoId);
  await client.query('DELETE FROM entry_photos WHERE entry_id = $1 AND NOT (photo_id = ANY($2::uuid[]))', [entryId, keep]);
  for (const photo of entry.photos) {
    await client.query(
      `INSERT INTO entry_photos (photo_id, entry_id, byte_size, people_shown) VALUES ($1, $2, $3, $4)
       ON CONFLICT (photo_id) DO UPDATE SET people_shown = EXCLUDED.people_shown`,
      [photo.photoId, entryId, photo.size, photo.peopleShown],
    );
    await client.query('DELETE FROM photo_consents WHERE photo_id = $1', [photo.photoId]);
    for (const consent of photo.consents) {
      await client.query(
        `INSERT INTO photo_consents (photo_id, person_name, is_child, guardian_name, recorded_by) VALUES ($1, $2, $3, $4, $5)`,
        [photo.photoId, consent.personName, consent.isChild, consent.guardianName || null, user.id],
      );
    }
  }
  return { result: 'saved', action, entry: await current() };
}

function resolveConflictsMemory(clientId, user, resolution) {
  for (const conflict of memory.state.conflicts) {
    if (conflict.clientId === clientId && !conflict.resolvedAt) Object.assign(conflict, { resolvedAt: new Date(), resolvedBy: user.id, resolution });
  }
}

/** The person chose to keep the server's version: close the open conflicts. */
async function keepServerVersion(user, clientId) {
  const existing = await findByClientId(clientId);
  if (!existing || !mayEdit(user, existing)) return null;
  const result = await query(
    `UPDATE entry_conflicts SET resolved_at = NOW(), resolved_by = $2, resolution = 'server'
     WHERE entry_id = (SELECT entry_id FROM field_entries WHERE client_id = $1) AND resolved_at IS NULL`,
    [clientId, user.id],
  );
  if (!result) resolveConflictsMemory(clientId, user, 'server');
  return existing;
}

// ── Review (approve / reject) ───────────────────────────────────────────────

/**
 * Approve or reject an entry. Rejections need a note, which the field worker
 * sees on their phone. Returns the updated entry, or null if not found.
 * Only approved entries count toward public results.
 */
async function review(user, clientId, decision, note) {
  if (!['approved', 'rejected', 'pending'].includes(decision)) throw new Error('Unknown decision');
  if (!can(user, 'entries.review')) return null;
  const separateReviewer = decision === 'approved' && user.role === 'editor';
  const cleanNote = String(note || '').trim().slice(0, 1000) || null;
  const result = await query(
    `UPDATE field_entries SET review_status = $2, review_note = $3, reviewed_by = $4, reviewed_at = NOW()
     WHERE client_id = $1 AND ($5::int IS NULL OR pillar_id = $5) AND (NOT $6::boolean OR recorded_by <> $4) RETURNING client_id`,
    [clientId, decision, cleanNote, user.id, pillarScope(user), separateReviewer],
  );
  if (result) return result.rows[0] ? findByClientId(clientId) : null;
  const entry = memory.state.entries.find(e => e.clientId === clientId && (pillarScope(user) === null || e.pillarId === pillarScope(user)));
  if (!entry || (separateReviewer && entry.recordedBy === user.id)) return null;
  Object.assign(entry, { reviewStatus: decision, reviewNote: cleanNote, reviewedBy: user.id, reviewedAt: new Date() });
  return memoryView(entry);
}

// ── Sync conflicts ──────────────────────────────────────────────────────────

/** Open conflicts with both versions, for the admin conflict screen. */
async function listConflicts(user) {
  const pillar = pillarScope(user);
  const result = await query(
    `SELECT c.conflict_id, c.incoming, c.base_version, c.server_version, c.created_at, e.client_id, u.full_name AS incoming_by_name
     FROM entry_conflicts c JOIN field_entries e ON e.entry_id = c.entry_id
     LEFT JOIN staff_users u ON u.user_id = c.incoming_by
     WHERE c.resolved_at IS NULL AND ($1::int IS NULL OR e.pillar_id = $1) ORDER BY c.created_at`,
    [pillar],
  );
  const rows = result
    ? result.rows.map(r => ({ id: r.conflict_id, clientId: r.client_id, incoming: r.incoming, baseVersion: r.base_version, serverVersion: r.server_version, createdAt: r.created_at, incomingByName: r.incoming_by_name }))
    : memory.state.conflicts.filter(c => !c.resolvedAt).map(c => ({
        id: c.id, clientId: c.clientId, incoming: c.incoming, baseVersion: c.baseVersion, serverVersion: c.serverVersion, createdAt: c.createdAt,
        incomingByName: (memory.state.users.find(u => u.id === c.incomingBy) || {}).name || null,
      }));
  const out = [];
  for (const conflict of rows) {
    const current = await findByClientId(conflict.clientId);
    if (current && (pillar === null || current.pillarId === pillar)) out.push({ ...conflict, current });
  }
  return out;
}

/** Resolve from the admin site: keep the server copy, or apply the phone's version on top of it. */
async function resolveConflict(user, clientId, keep) {
  const current = await findByClientId(clientId);
  if (!current) return null;
  if (keep === 'server') return keepServerVersion(user, clientId);
  const open = (await listConflicts(user)).filter(c => c.clientId === clientId);
  const latest = open[open.length - 1];
  if (!latest) return null;
  const crypto = require('crypto');
  return saveFromDevice(user, { ...latest.incoming, clientId, baseVersion: current.version, changeId: crypto.randomUUID() });
}

module.exports = {
  review,
  listConflicts,
  resolveConflict,
  listBusinesses,
  listWorkers,
  saveFromDevice,
  keepServerVersion,
  listMine,
  listForAdmin,
  pageForAdmin,
  findForAdminById,
  findByClientId,
  findPhoto,
  markPhotoComplete,
  MAX_PHOTO_BYTES,
  UUID,
};
