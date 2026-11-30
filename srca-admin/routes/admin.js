// Staff pages under /admin: dashboard, exports, audit log and the screens
// that are still placeholders. Staff accounts live in routes/users.js.

const express = require('express');
const { optionalQuery } = require('../lib/db');
const audit = require('../lib/audit');
const metrics = require('../lib/metrics');
const entries = require('../lib/entries');
const photos = require('../lib/photos');
const { pillarScope } = require('../lib/permissions');
const { requirePermission } = require('../lib/middleware');
const { SCREENS } = require('../lib/screens');

const router = express.Router();

// ── Dashboard ───────────────────────────────────────────────────────────────
// Everyone signed in sees the headline totals. Staff who do the work also see
// what is waiting for them; viewers (board) see totals only.

router.get('/', requirePermission('dashboard.totals'), async (req, res, next) => {
  try {
    const [totals, queue] = await Promise.all([metrics.totals(req.user), metrics.workQueue(req.user)]);
    res.render('dashboard', { title: 'Dashboard', totals, queue, responseDays: metrics.RESPONSE_DAYS });
  } catch (err) {
    next(err);
  }
});

// ── Field entries ───────────────────────────────────────────────────────────
// Read-only list for now; approve/reject comes next. Field staff see their
// pillar only (pillarScope inside listForAdmin).

const STATUSES = ['pending', 'approved', 'rejected'];

router.get('/entries', requirePermission('entries.view'), async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    res.render('entries', { title: 'Field entries', entries: await entries.listForAdmin(req.user, { status }), status, statuses: STATUSES });
  } catch (err) {
    next(err);
  }
});

router.get('/photos/:photoId', requirePermission('entries.view'), async (req, res, next) => {
  try {
    if (!entries.UUID.test(req.params.photoId)) return res.sendStatus(404);
    const photo = await entries.findPhoto(req.params.photoId);
    const scope = pillarScope(req.user);
    if (!photo || (scope !== null && photo.pillarId !== scope)) return res.sendStatus(404);
    const file = await photos.open(photo.photoId);
    if (!file) return res.sendStatus(404);
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('Content-Length', String(file.size));
    res.type('jpeg');
    file.stream.on('error', next).pipe(res);
  } catch (err) {
    next(err);
  }
});

// ── Exports (admin only) ────────────────────────────────────────────────────

router.get('/exports', requirePermission('crm.export'), (req, res) => {
  res.render('exports', { title: 'Exports' });
});

/** Quote a value for CSV, and neutralize formulas so Excel won't run them. */
function csvCell(value) {
  let text = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

const CRM_COLUMNS = ['contact_id', 'contact_type', 'full_name', 'email', 'phone', 'organization', 'country', 'status', 'owner', 'created_at'];

router.post('/exports/crm.csv', requirePermission('crm.export'), async (req, res, next) => {
  try {
    const result = await optionalQuery(
      `SELECT c.contact_id, c.contact_type, c.full_name, c.email, c.phone, c.organization, c.country,
              c.status, u.full_name AS owner, c.created_at
       FROM contacts c LEFT JOIN staff_users u ON u.user_id = c.owner_user_id
       ORDER BY c.created_at DESC`,
    );
    const rows = result ? result.rows : [];
    // Exports are logged because they move personal data out of the system.
    await audit.record(req, 'crm.export', { type: 'contacts' }, { rows: rows.length });
    const csv = [CRM_COLUMNS.join(','), ...rows.map(row => CRM_COLUMNS.map(col => csvCell(row[col])).join(','))].join('\r\n');
    const stamp = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="srca-contacts-${stamp}.csv"`);
    res.send(`﻿${csv}\r\n`); // BOM so Excel reads accented names correctly
  } catch (err) {
    next(err);
  }
});

// ── Audit log (admin only) ──────────────────────────────────────────────────

router.get('/audit', requirePermission('audit.view'), async (req, res, next) => {
  try {
    res.render('audit', { title: 'Audit log', entries: await audit.recent(200) });
  } catch (err) {
    next(err);
  }
});

// ── Placeholder screens ─────────────────────────────────────────────────────
// Each one is already protected by its permission, so the access rules can be
// tested now and the real screen dropped in later.

for (const screen of SCREENS.filter(s => !s.built)) {
  router.get(screen.path.replace('/admin', ''), requirePermission(screen.permission), (req, res) => {
    res.render('placeholder', { title: screen.title, screen });
  });
}

module.exports = router;
