// Staff dashboard, field review, employee directory, exports and audit log.

const express = require('express');
const { optionalQuery } = require('../lib/db');
const audit = require('../lib/audit');
const metrics = require('../lib/metrics');
const entries = require('../lib/entries');
const photos = require('../lib/photos');
const { pillarScope } = require('../lib/permissions');
const { requirePermission } = require('../lib/middleware');
const { flash, takeFlash, field } = require('../lib/web');
const { can } = require('../lib/permissions');

const router = express.Router();

// ── Dashboard ───────────────────────────────────────────────────────────────
// Everyone signed in sees the headline totals. Staff who do the work also see
// what is waiting for them.

router.get('/', requirePermission('dashboard.totals'), async (req, res, next) => {
  try {
    const [totals, queue] = await Promise.all([metrics.totals(req.user), metrics.workQueue(req.user)]);
    let donationSummary = null;
    let completion = null;
    if (require('../lib/db').configured) {
      if (can(req.user, 'donations.view')) {
        try {
          const donations = require('../lib/donations');
          donationSummary = await donations.totals();
        } catch (err) { if (!['42P01', '42703'].includes(err.code)) throw err; }
      }
      if (can(req.user, 'crm.view')) {
        try { completion = await require('../lib/crm').completionMetrics(); } catch (err) { if (!['42P01', '42703'].includes(err.code)) throw err; }
      }
    }
    res.render('dashboard', { title: 'Dashboard', totals, queue, donationSummary, completion, responseDays: metrics.RESPONSE_DAYS });
  } catch (err) {
    next(err);
  }
});

// ── Field entries ───────────────────────────────────────────────────────────
// Field staff see reports in their authorized pillar scope.

router.get('/employees', requirePermission('dashboard.totals'), async (req, res, next) => {
  try {
    const [employees, pillars] = await Promise.all([metrics.activeEmployees(req.user), require('../lib/users').listPillars()]);
    res.render('employees', { title: 'Total employees', employees, pillars });
  } catch (err) { next(err); }
});

const STATUSES = ['pending', 'approved', 'rejected'];
// Paged so the list (and its photo thumbnails) stays well under a megabyte.
const ENTRIES_PER_PAGE = 25;

router.get('/entries', requirePermission('entries.view'), takeFlash, async (req, res, next) => {
  try {
    const status = STATUSES.includes(req.query.status) ? req.query.status : null;
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const serviceOnly = req.query.measure === 'people-served';
    const filters = serviceOnly ? { measure: 'people-served' } : {};
    const link = (state, pageNumber = 1) => {
      const params = new URLSearchParams({ ...filters, ...(state ? { status: state } : {}), ...(pageNumber > 1 ? { page: pageNumber } : {}) });
      return '/admin/entries' + (params.size ? '?' + params : '');
    };
    const one = entries.UUID.test(req.query.entry || '') ? req.query.entry : null;
    const [{ entries: list, total }, conflicts] = await Promise.all([
      entries.pageForAdmin(req.user, { status, page, perPage: ENTRIES_PER_PAGE, clientId: one, serviceOnly }),
      entries.listConflicts(req.user),
    ]);
    const pager = { page, pages: Math.max(1, Math.ceil(total / ENTRIES_PER_PAGE)), total,
      link: n => link(status, n) };
    res.render('entries', { title: 'Field entries', entries: list, status, statuses: STATUSES, conflictCount: conflicts.length, pager, single: Boolean(one), link, serviceOnly });
  } catch (err) {
    next(err);
  }
});

// Managers require a different approver. Admin self-approval is audited.
router.post('/entries/:clientId/review', requirePermission('entries.review'), async (req, res, next) => {
  try {
    const decision = req.body.decision;
    const note = field(req.body.note, 1000);
    if (decision === 'approved' && req.user.role === 'editor') {
      const report = await entries.findByClientId(req.params.clientId);
      if (report?.recordedBy === req.user.id) {
        flash(req, 'error', 'Another reviewer must approve your report.');
        return res.redirect('/admin/entries');
      }
    }
    if (decision === 'rejected' && !note) {
      flash(req, 'error', 'Add a short reason when rejecting. The field worker sees it on their phone.');
      return res.redirect(`/admin/entries#entry-${req.params.clientId}`);
    }
    const entry = await entries.review(req.user, req.params.clientId, decision, note);
    if (!entry) return res.status(404).render('error', { title: 'Not found', message: 'That entry doesn’t exist.' });
    const selfApproved = decision === 'approved' && entry.recordedBy === req.user.id;
    await audit.record(req, `entry.${decision === 'approved' ? 'approve' : decision === 'rejected' ? 'reject' : 'reopen'}`, { type: 'field_entry', id: entry.clientId }, { note, selfApproved });
    flash(req, 'success', `${entry.businessName || 'Field report'} (${entry.periodMonth || entry.entryDate}) ${decision === 'pending' ? 'moved back to pending' : decision}.${selfApproved ? ' Self-approval recorded in the audit log.' : ''}`);
    const back = new URLSearchParams();
    if (STATUSES.includes(req.body.returnStatus)) back.set('status', req.body.returnStatus);
    if (req.body.returnMeasure === 'people-served') back.set('measure', 'people-served');
    if (Number(req.body.returnPage) > 1) back.set('page', String(Math.floor(Number(req.body.returnPage))));
    res.redirect(`/admin/entries${back.size ? `?${back}` : ''}`);
  } catch (err) {
    next(err);
  }
});

// Jump to an entry by its number.
router.get('/entries/by-id/:id(\\d+)', requirePermission('entries.view'), async (req, res, next) => {
  try {
    const entry = await entries.findForAdminById(req.user, req.params.id);
    if (!entry) return res.status(404).render('error', { title: 'Not found', message: 'That entry doesn’t exist or isn’t in your pillar.' });
    res.redirect(`/admin/entries?entry=${entry.clientId}#entry-${entry.clientId}`);
  } catch (err) {
    next(err);
  }
});

// Sync conflicts: both versions side by side; a reviewer keeps one.
router.get('/entries/conflicts', requirePermission('entries.review'), takeFlash, async (req, res, next) => {
  try {
    res.render('conflicts', { title: 'Sync conflicts', conflicts: await entries.listConflicts(req.user) });
  } catch (err) {
    next(err);
  }
});

router.post('/entries/conflicts/:clientId/resolve', requirePermission('entries.review'), async (req, res, next) => {
  try {
    const keep = req.body.keep === 'phone' ? 'phone' : 'server';
    const result = await entries.resolveConflict(req.user, req.params.clientId, keep);
    if (!result) return res.status(404).render('error', { title: 'Not found', message: 'That conflict is already resolved.' });
    await audit.record(req, 'entry.conflictResolved', { type: 'field_entry', id: req.params.clientId }, { kept: keep, via: 'admin site' });
    flash(req, 'success', keep === 'server' ? 'Kept the version already on the server.' : 'Applied the phone’s version. It’s back in the review queue.');
    res.redirect('/admin/entries/conflicts');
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
    // ?size=thumb or ?size=card: a small copy for list pages; no size: the full photo.
    if (photos.SIZES[req.query.size]) {
      const small = await photos.thumbnail(photo.photoId, req.query.size);
      if (!small) return res.sendStatus(404);
      res.set('Cache-Control', 'private, max-age=604800');
      return res.type('jpeg').send(small);
    }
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

module.exports = router;
