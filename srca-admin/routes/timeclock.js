// Time clock screen (Managers and Admins): every shift Staff clocked from the
// field app, hours by person, and corrections. Staff can't change their own
// shifts; every change here needs a reason and goes in the audit log.

const express = require('express');
const timeclock = require('../lib/timeclock');
const audit = require('../lib/audit');
const { requirePermission } = require('../lib/middleware');
const { flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('time.manage'), takeFlash);

const thisMonth = () => timeclock.monthOf(new Date());

router.get('/', async (req, res, next) => {
  try {
    const month = /^\d{4}-\d{2}$/.test(req.query.month || '') ? req.query.month : thisMonth();
    const filters = { month, businessId: Number(req.query.business) || null, userId: Number(req.query.person) || null };
    const [shifts, staff, businesses] = await Promise.all([timeclock.list(filters), timeclock.staffList(), timeclock.businessList()]);
    // Hours by person and business for the month (finished shifts only).
    const totals = new Map();
    for (const s of shifts) {
      const key = `${s.userId}|${s.businessId}`;
      const t = totals.get(key) || { userName: s.userName, businessName: s.businessName, shifts: 0, hours: 0, open: 0 };
      t.shifts++;
      if (s.clockOut) t.hours += s.hours; else t.open++;
      totals.set(key, t);
    }
    res.render('time/list', {
      title: 'Time clock', shifts, staff, businesses, filters,
      totals: [...totals.values()].sort((a, b) => a.userName.localeCompare(b.userName)),
      local: timeclock.localInput, longShift: timeclock.LONG_SHIFT_HOURS,
    });
  } catch (err) {
    next(err);
  }
});

async function form(req, res, shift, errors = [], values = null) {
  const [staff, businesses] = await Promise.all([timeclock.staffList(), timeclock.businessList()]);
  res.status(errors.length ? 400 : 200).render('time/edit', {
    title: shift ? 'Correct a shift' : 'Add a missed shift', shift, staff, businesses, errors,
    values: values || (shift ? { userId: shift.userId, businessId: shift.businessId, clockIn: timeclock.localInput(shift.clockIn), clockOut: timeclock.localInput(shift.clockOut), reason: '' } : { reason: '' }),
    maxHours: timeclock.MAX_MANAGER_SHIFT_HOURS,
  });
}

router.get('/new', async (req, res, next) => {
  try {
    await form(req, res, null);
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    const shift = await timeclock.get(Number(req.params.id));
    if (!shift) return res.status(404).render('error', { title: 'Shift not found', message: 'That shift doesn’t exist (it may have been deleted).' });
    await form(req, res, shift);
  } catch (err) {
    next(err);
  }
});

const summary = s => s && { person: s.userName, business: s.businessName, clockIn: s.clockIn, clockOut: s.clockOut, hours: s.hours };

router.post('/:id(new|\\d+)', async (req, res, next) => {
  try {
    const id = req.params.id === 'new' ? null : Number(req.params.id);
    const existing = id ? await timeclock.get(id) : null;
    if (id && !existing) return res.status(404).render('error', { title: 'Shift not found', message: 'That shift doesn’t exist (it may have been deleted).' });
    const values = { userId: req.body.userId, businessId: req.body.businessId, clockIn: field(req.body.clockIn, 16), clockOut: field(req.body.clockOut, 16), reason: field(req.body.reason, 300) };
    const { shift, errors } = await timeclock.checkManagerInput(values, existing);
    if (errors) return form(req, res, existing, errors, values);
    const { before, after, missing } = await timeclock.saveByManager(id, shift, req.user);
    if (missing) return res.status(404).render('error', { title: 'Shift not found', message: 'That shift was deleted meanwhile.' });
    await audit.record(req, id ? 'time.edit' : 'time.add', { type: 'time_shift', id: after.id }, { reason: values.reason, before: summary(before), after: summary(after) });
    flash(req, 'success', id ? `Shift corrected for ${after.userName}. Reports for that business and month were recalculated.` : `Shift added for ${after.userName}. Reports for that business and month were recalculated.`);
    res.redirect(`/admin/time?month=${timeclock.monthOf(after.clockIn)}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/delete', requirePermission('records.hardDelete'), async (req, res, next) => {
  try {
    const reason = field(req.body.reason, 300);
    if (!reason) {
      flash(req, 'error', 'Say why the shift is being deleted (for the audit log).');
      return res.redirect(`/admin/time/${req.params.id}`);
    }
    const { before, missing } = await timeclock.removeByManager(Number(req.params.id));
    if (missing) return res.redirect('/admin/time');
    await audit.record(req, 'time.delete', { type: 'time_shift', id: before.id }, { reason, before: summary(before) });
    flash(req, 'success', `Shift deleted. Reports for ${before.businessName} were recalculated.`);
    res.redirect(`/admin/time?month=${timeclock.monthOf(before.clockIn)}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
