// Time clock: Staff clock in and out at a business from the field app, and
// business reports take each person's hours from these shifts.
//
// Rules (team decision, Dec 1):
//  - Staff and Managers clock in only at projects in their assigned pillars.
//  - Staff can clock in and clock out, nothing else. Once a shift is sent, the
//    phone can't change it. Managers and Admins fix mistakes (forgotten
//    clock-outs, wrong business) on the Time clock screen; every change is in
//    the audit log with a reason.
//  - A business report's employees and hours are the people with finished
//    shifts at that business in the report's month, and their totals. When a
//    shift arrives or is corrected, every report for that business and month
//    is recalculated.
//  - Months and dates use Solomon Islands time (UTC+11, no daylight saving).
//
// Phones make each shift's id (clientId), so a shift sent twice is stored once.

const { query, transaction } = require('./db');
const memory = require('./memory');
const { can, canUsePillar, pillarScope } = require('./permissions');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TZ = 'Pacific/Guadalcanal';
const OFFSET_MS = 11 * 60 * 60 * 1000;
const MAX_MONTH_HOURS = 744;
const MAX_MANAGER_SHIFT_HOURS = 24;
const LONG_SHIFT_HOURS = 12; // flagged on the Time clock screen
const HISTORY_DAYS = 62; // how far back phones keep their shifts
const CLOCK_SKEW_MS = 10 * 60 * 1000; // allow phone clocks a little ahead

/** 'YYYY-MM' of a time, in Solomon Islands time. */
const monthOf = date => new Date(new Date(date).getTime() + OFFSET_MS).toISOString().slice(0, 7);

/** 'YYYY-MM-DDTHH:MM' (Solomon time) for a datetime-local field. */
const localInput = date => (date ? new Date(new Date(date).getTime() + OFFSET_MS).toISOString().slice(0, 16) : '');

/** A datetime-local value typed as Solomon time → Date (or null). */
function fromLocalInput(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(String(value || ''))) return null;
  const d = new Date(`${value}:00+11:00`);
  return Number.isNaN(d.getTime()) ? null : d;
}

const hoursBetween = (a, b) => (a && b ? Math.max(0, (new Date(b) - new Date(a)) / 3600000) : null);
const round2 = n => Math.round(n * 100) / 100;

// ── Reading ─────────────────────────────────────────────────────────────────

const SHIFT_COLUMNS = `
  s.shift_id, s.client_id, s.user_id, u.full_name AS user_name, s.business_id, b.business_name, b.pillar_id, b.is_demo,
  s.clock_in, s.clock_out, s.source, s.edited_by, ed.full_name AS edited_by_name, s.edited_at, s.created_at`;

function fromRow(r) {
  return {
    id: r.shift_id, clientId: r.client_id, userId: r.user_id, userName: r.user_name,
    businessId: r.business_id, businessName: r.business_name, pillarId: r.pillar_id, isDemo: Boolean(r.is_demo),
    clockIn: r.clock_in, clockOut: r.clock_out, hours: r.clock_out ? round2(hoursBetween(r.clock_in, r.clock_out)) : null,
    source: r.source, editedBy: r.edited_by, editedByName: r.edited_by_name, editedAt: r.edited_at, createdAt: r.created_at,
  };
}

async function select(db, where, params) {
  const result = await db.query(
    `SELECT ${SHIFT_COLUMNS} FROM time_shifts s
     JOIN staff_users u ON u.user_id = s.user_id
     JOIN businesses b ON b.business_id = s.business_id
     LEFT JOIN staff_users ed ON ed.user_id = s.edited_by
     ${where} ORDER BY s.clock_in DESC`,
    params,
  );
  return result ? result.rows.map(fromRow) : null;
}

function memoryShifts() {
  memory.state.shifts = memory.state.shifts || [];
  memory.state.nextShiftId = memory.state.nextShiftId || 1;
  return memory.state.shifts;
}

function memoryView(s) {
  const person = memory.state.users.find(u => u.id === s.userId);
  const editor = memory.state.users.find(u => u.id === s.editedBy);
  const business = (memory.businesses || []).find(b => Number(b.id) === Number(s.businessId));
  return { ...s, userName: person ? person.name : null, editedByName: editor ? editor.name : null,
    businessName: business ? business.name : null, pillarId: business ? business.pillarId : null, isDemo: Boolean(business?.isDemo),
    hours: s.clockOut ? round2(hoursBetween(s.clockIn, s.clockOut)) : null };
}

/** This person's shifts for the phone (recent ones, newest first). */
async function listMine(user) {
  const since = new Date(Date.now() - HISTORY_DAYS * 86400000);
  const rows = await select({ query }, 'WHERE s.user_id = $1 AND s.clock_in >= $2 AND ($3::int IS NULL OR b.pillar_id = $3)', [user.id, since, pillarScope(user)]);
  if (rows) return rows;
  return memoryShifts().filter(s => s.userId === user.id && new Date(s.clockIn) >= since).map(memoryView).filter(s => canUsePillar(user, s.pillarId)).sort((a, b) => new Date(b.clockIn) - new Date(a.clockIn));
}

/** Time clock screen: shifts for a month (Solomon time), optionally one business or person. */
async function list({ month, businessId, userId }) {
  const rows = await select(
    { query },
    `WHERE to_char(s.clock_in AT TIME ZONE '${TZ}', 'YYYY-MM') = $1 AND ($2::int IS NULL OR s.business_id = $2) AND ($3::int IS NULL OR s.user_id = $3)`,
    [month, businessId || null, userId || null],
  );
  if (rows) return rows;
  return memoryShifts()
    .filter(s => monthOf(s.clockIn) === month && (!businessId || s.businessId === businessId) && (!userId || s.userId === userId))
    .sort((a, b) => new Date(b.clockIn) - new Date(a.clockIn))
    .map(memoryView);
}

async function get(id) {
  const rows = await select({ query }, 'WHERE s.shift_id = $1', [id]);
  if (rows) return rows[0] || null;
  const s = memoryShifts().find(x => x.id === id);
  return s ? memoryView(s) : null;
}

/** People who can clock in (for the Time clock screen's "add a shift"). */
async function staffList() {
  const result = await query(`SELECT user_id AS id, full_name AS name, pillar_id AS "pillarId", all_pillars AS "allPillars", role_code AS role FROM staff_users WHERE is_active AND role_code IN ('field', 'editor') ORDER BY full_name`);
  if (result) return result.rows;
  return memory.state.users.filter(u => can(u, 'time.clock')).map(u => ({ id: u.id, name: u.name, pillarId: u.pillarId, allPillars: u.allPillars, role: u.role }));
}

async function businessList() {
  const result = await query('SELECT business_id AS id, business_name AS name, pillar_id AS "pillarId", is_demo AS "isDemo" FROM businesses WHERE is_active ORDER BY business_name');
  if (result) return result.rows;
  return (memory.businesses || []).filter(b => b.isActive).map(b => ({ id: b.id, name: b.name, pillarId: b.pillarId, isDemo: Boolean(b.isDemo) }));
}

// ── Recalculating report hours ──────────────────────────────────────────────

/** Each person's finished hours at a business in a month: [{ userId, name, hours }]. */
async function totalsFor(db, businessId, month) {
  const result = await db.query(
    `SELECT s.user_id, u.full_name, SUM(EXTRACT(EPOCH FROM (s.clock_out - s.clock_in))) / 3600 AS hours
     FROM time_shifts s JOIN staff_users u ON u.user_id = s.user_id
     WHERE s.business_id = $1 AND s.clock_out IS NOT NULL AND to_char(s.clock_in AT TIME ZONE '${TZ}', 'YYYY-MM') = $2
     GROUP BY s.user_id, u.full_name ORDER BY u.full_name`,
    [businessId, month],
  );
  return result.rows.map(r => ({ userId: r.user_id, name: r.full_name, hours: Math.min(MAX_MONTH_HOURS, round2(Number(r.hours))) }));
}

function totalsMemory(businessId, month) {
  const byUser = new Map();
  for (const s of memoryShifts()) {
    if (Number(s.businessId) !== Number(businessId) || !s.clockOut || monthOf(s.clockIn) !== month) continue;
    byUser.set(s.userId, (byUser.get(s.userId) || 0) + hoursBetween(s.clockIn, s.clockOut));
  }
  return [...byUser].map(([userId, hours]) => {
    const person = memory.state.users.find(u => u.id === userId);
    return { userId, name: person ? person.name : 'Unknown', hours: Math.min(MAX_MONTH_HOURS, round2(hours)) };
  });
}

/**
 * Recalculate every clock-based report for one business and month. Called
 * inside the same transaction as the change that caused it. `onlyEntryId`
 * limits it to one report (used right after a report is saved).
 */
async function refreshReports(db, businessId, month, onlyEntryId = null) {
  if (!businessId || !month) return;
  const reports = await db.query(
    `SELECT entry_id FROM field_entries WHERE hours_from = 'clock' AND business_id = $1 AND to_char(period_month, 'YYYY-MM') = $2 AND ($3::int IS NULL OR entry_id = $3)`,
    [businessId, month, onlyEntryId],
  );
  if (!reports.rows.length) return;
  const people = await totalsFor(db, businessId, month);
  const total = round2(people.reduce((sum, p) => sum + p.hours, 0));
  for (const { entry_id: entryId } of reports.rows) {
    await db.query('DELETE FROM entry_workers WHERE entry_id = $1', [entryId]);
    for (const p of people) await db.query('INSERT INTO entry_workers (entry_id, user_id, hours) VALUES ($1, $2, $3)', [entryId, p.userId, p.hours]);
    // A new version number, so phones pick up the new figures on their next sync.
    await db.query(
      `UPDATE field_entries SET employees = $2, hours_worked = $3, version = version + CASE WHEN employees IS DISTINCT FROM $2 OR hours_worked IS DISTINCT FROM $3 THEN 1 ELSE 0 END
       WHERE entry_id = $1`,
      [entryId, people.length, total],
    );
  }
}

function refreshMemory(businessId, month, onlyClientId = null) {
  const people = totalsMemory(businessId, month);
  const total = round2(people.reduce((sum, p) => sum + p.hours, 0));
  for (const e of memory.state.entries) {
    if (e.hoursFrom !== 'clock' || Number(e.businessId) !== Number(businessId) || e.periodMonth !== month) continue;
    if (onlyClientId && e.clientId !== onlyClientId) continue;
    const changed = e.employees !== people.length || e.hoursWorked !== total;
    Object.assign(e, { workers: people.map(p => ({ ...p })), employees: people.length, hoursWorked: total });
    if (changed && !onlyClientId) e.version += 1;
  }
}

// ── Phones: clock in and out ────────────────────────────────────────────────

/**
 * Apply shifts sent by a phone. Each gets its own result:
 *   { clientId, result: 'saved', shift }      stored (the server's copy, which a manager may have corrected)
 *   { clientId, result: 'invalid', errors }
 */
async function syncFromDevice(user, inputs, allowedBusinesses) {
  const results = [];
  for (const input of inputs) {
    const clientId = String((input && input.clientId) || '');
    const errors = [];
    const business = allowedBusinesses.find(b => Number(b.id) === Number(input.businessId));
    const clockIn = new Date(input.clockIn);
    const clockOut = input.clockOut ? new Date(input.clockOut) : null;
    const latest = Date.now() + CLOCK_SKEW_MS;
    if (!UUID.test(clientId)) errors.push('Missing shift ID.');
    if (!can(user, 'time.clock')) errors.push('This account cannot clock in.');
    if (!business || !canUsePillar(user, business.pillarId)) errors.push('That project isn’t in your assigned pillars.');
    if (Number.isNaN(clockIn.getTime()) || clockIn.getTime() > latest) errors.push('The clock-in time isn’t valid. Check the phone’s date and time.');
    if (clockOut && (Number.isNaN(clockOut.getTime()) || clockOut <= clockIn || clockOut.getTime() > latest)) errors.push('The clock-out time isn’t valid. Check the phone’s date and time.');
    if (errors.length) {
      results.push({ clientId, result: 'invalid', errors });
      continue;
    }
    const sql = await transaction(db => saveSql(db, user, clientId, business, clockIn, clockOut));
    results.push({ clientId, ...(sql || saveMemory(user, clientId, business, clockIn, clockOut)) });
  }
  return results;
}

async function saveSql(db, user, clientId, business, clockIn, clockOut) {
  const found = await db.query('SELECT shift_id, user_id, business_id, clock_in, clock_out, edited_at FROM time_shifts WHERE client_id = $1 FOR UPDATE', [clientId]);
  const row = found.rows[0];
  let action = 'none';
  if (!row) {
    await db.query('INSERT INTO time_shifts (client_id, user_id, business_id, clock_in, clock_out) VALUES ($1, $2, $3, $4, $5)', [clientId, user.id, business.id, clockIn, clockOut]);
    action = 'insert';
  } else if (row.user_id !== user.id) {
    return { result: 'invalid', errors: ['That shift belongs to someone else.'] };
  } else if (!row.edited_at && Number(row.business_id) !== Number(business.id)) {
    return { result: 'invalid', errors: ['That shift belongs to a different project.'] };
  } else if (!row.edited_at && !row.clock_out && clockOut && clockOut > row.clock_in) {
    // The only change a phone may make: clocking out of an open shift.
    await db.query('UPDATE time_shifts SET clock_out = $2 WHERE shift_id = $1', [row.shift_id, clockOut]);
    action = 'clockOut';
  }
  const shift = (await select(db, 'WHERE s.client_id = $1', [clientId]))[0];
  if (action !== 'none' && shift.clockOut) await refreshReports(db, shift.businessId, monthOf(shift.clockIn));
  return { result: 'saved', action, shift };
}

function saveMemory(user, clientId, business, clockIn, clockOut) {
  const shifts = memoryShifts();
  let s = shifts.find(x => x.clientId === clientId);
  let action = 'none';
  if (!s) {
    s = { id: memory.state.nextShiftId++, clientId, userId: user.id, businessId: Number(business.id), clockIn, clockOut, source: 'app', editedBy: null, editedAt: null, createdAt: new Date() };
    shifts.push(s);
    action = 'insert';
  } else if (s.userId !== user.id) {
    return { result: 'invalid', errors: ['That shift belongs to someone else.'] };
  } else if (!s.editedAt && s.businessId !== Number(business.id)) {
    return { result: 'invalid', errors: ['That shift belongs to a different project.'] };
  } else if (!s.editedAt && !s.clockOut && clockOut && clockOut > new Date(s.clockIn)) {
    s.clockOut = clockOut;
    action = 'clockOut';
  }
  if (action !== 'none' && s.clockOut) refreshMemory(s.businessId, monthOf(s.clockIn));
  return { result: 'saved', action, shift: memoryView(s) };
}

// ── Managers and Admins: correct, add and delete shifts ─────────────────────

/**
 * Check a shift typed on the Time clock screen (times are Solomon time).
 * Returns { shift } or { errors }.
 */
async function checkManagerInput(input, existing) {
  const errors = [];
  const businesses = await businessList();
  const business = businesses.find(b => Number(b.id) === Number(input.businessId));
  const staff = await staffList();
  const person = existing ? await require('./users').findById(existing.userId) : staff.find(s => Number(s.id) === Number(input.userId));
  const clockIn = fromLocalInput(input.clockIn);
  const clockOut = input.clockOut ? fromLocalInput(input.clockOut) : null;
  if (!person) errors.push('Choose who worked.');
  if (!business) errors.push('Choose a project.');
  else if (existing && Boolean(existing.isDemo) !== Boolean(business.isDemo)) errors.push('A shift cannot move between demo and real projects.');
  else if ((!existing || existing.businessId !== Number(business.id)) && person && !canUsePillar({ ...person, isActive: true }, business.pillarId)) errors.push('That project isn’t in the worker’s assigned pillars.');
  if (!clockIn) errors.push('Enter the clock-in date and time.');
  if (input.clockOut && !clockOut) errors.push('Enter a valid clock-out date and time, or leave it empty if they are still working.');
  if (clockIn && clockOut && clockOut <= clockIn) errors.push('Clock-out must be after clock-in.');
  if (clockIn && clockOut && hoursBetween(clockIn, clockOut) > MAX_MANAGER_SHIFT_HOURS) errors.push(`A shift can be at most ${MAX_MANAGER_SHIFT_HOURS} hours. Split longer work into separate shifts.`);
  if (clockIn && clockIn.getTime() > Date.now() + CLOCK_SKEW_MS) errors.push('Clock-in can’t be in the future.');
  if (clockOut && clockOut.getTime() > Date.now() + CLOCK_SKEW_MS) errors.push('Clock-out can’t be in the future.');
  if (!String(input.reason || '').trim()) errors.push('Say why (for the audit log), e.g. “forgot to clock out”.');
  return errors.length ? { errors } : { shift: { userId: Number(person.id), businessId: Number(business.id), clockIn, clockOut } };
}

/** Save a manager's change (id = null adds a missed shift). Returns the saved shift. */
async function saveByManager(id, shift, editor) {
  const sql = await transaction(async db => {
    let before = null;
    let shiftId = id;
    if (id) {
      before = (await select(db, 'WHERE s.shift_id = $1', [id]))[0];
      if (!before) return { missing: true };
      await db.query('UPDATE time_shifts SET business_id = $2, clock_in = $3, clock_out = $4, edited_by = $5, edited_at = NOW() WHERE shift_id = $1', [id, shift.businessId, shift.clockIn, shift.clockOut, editor.id]);
    } else {
      const added = await db.query(
        `INSERT INTO time_shifts (client_id, user_id, business_id, clock_in, clock_out, source, edited_by, edited_at)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, 'manager', $5, NOW()) RETURNING shift_id`,
        [shift.userId, shift.businessId, shift.clockIn, shift.clockOut, editor.id],
      );
      shiftId = added.rows[0].shift_id;
    }
    const after = (await select(db, 'WHERE s.shift_id = $1', [shiftId]))[0];
    await refreshReports(db, after.businessId, monthOf(after.clockIn));
    if (before && (before.businessId !== after.businessId || monthOf(before.clockIn) !== monthOf(after.clockIn))) await refreshReports(db, before.businessId, monthOf(before.clockIn));
    return { before, after };
  });
  if (sql) return sql;
  const shifts = memoryShifts();
  let before = null;
  let s;
  if (id) {
    s = shifts.find(x => x.id === id);
    if (!s) return { missing: true };
    before = memoryView(s);
    Object.assign(s, { businessId: shift.businessId, clockIn: shift.clockIn, clockOut: shift.clockOut, editedBy: editor.id, editedAt: new Date() });
  } else {
    s = { id: memory.state.nextShiftId++, clientId: require('crypto').randomUUID(), userId: shift.userId, businessId: shift.businessId, clockIn: shift.clockIn, clockOut: shift.clockOut, source: 'manager', editedBy: editor.id, editedAt: new Date(), createdAt: new Date() };
    shifts.push(s);
  }
  refreshMemory(s.businessId, monthOf(s.clockIn));
  if (before) refreshMemory(before.businessId, monthOf(before.clockIn));
  return { before, after: memoryView(s) };
}

async function removeByManager(id) {
  const sql = await transaction(async db => {
    const before = (await select(db, 'WHERE s.shift_id = $1', [id]))[0];
    if (!before) return { missing: true };
    await db.query('DELETE FROM time_shifts WHERE shift_id = $1', [id]);
    await refreshReports(db, before.businessId, monthOf(before.clockIn));
    return { before };
  });
  if (sql) return sql;
  const shifts = memoryShifts();
  const i = shifts.findIndex(x => x.id === id);
  if (i < 0) return { missing: true };
  const before = memoryView(shifts[i]);
  shifts.splice(i, 1);
  refreshMemory(before.businessId, monthOf(before.clockIn));
  return { before };
}

module.exports = {
  TZ, HISTORY_DAYS, LONG_SHIFT_HOURS, MAX_MANAGER_SHIFT_HOURS,
  monthOf, localInput, fromLocalInput,
  listMine, list, get, staffList, businessList,
  syncFromDevice, checkManagerInput, saveByManager, removeByManager,
  refreshReports, refreshMemory,
};
