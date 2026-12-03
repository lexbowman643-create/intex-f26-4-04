// Staff accounts (admin only): add staff, change roles and pillars,
// deactivate, and reset passwords.
//
// Decision: accounts are deactivated, never deleted, so the audit log keeps
// pointing at a real person after someone leaves SRCA.
//
const express = require('express');
const users = require('../lib/users');
const audit = require('../lib/audit');
const { ROLES } = require('../lib/permissions');
const { hashPassword, passwordProblem, temporaryPassword, MIN_LENGTH } = require('../lib/passwords');
const { requirePermission } = require('../lib/middleware');

const router = express.Router();
router.use(requirePermission('users.manage'));

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function flash(req, type, message, extra = {}) {
  req.session.flash = { type, message, ...extra };
}

/** Require an explicit assignment for field staff. */
async function cleanAccess(body) {
  const role = String(body.role || '');
  if (!Object.hasOwn(ROLES, role)) return { error: 'Choose a role.' };
  if (role !== 'field') return { role, pillarId: null, allPillars: false };
  if (body.pillarId === 'all') return { role, pillarId: null, allPillars: true };
  const pillarId = Number(body.pillarId);
  const pillars = await users.listPillars();
  if (!pillars.some(p => Number(p.id) === pillarId)) return { error: 'Staff accounts need a pillar.' };
  return { role, pillarId, allPillars: false };
}

/**
 * Stop changes that would lock SRCA out: you can't remove your own admin
 * access, and there must always be at least one active admin.
 */
async function lockoutProblem(req, target, { role, isActive }) {
  const losingAdmin = target.role === 'admin' && target.isActive && (role !== 'admin' || isActive === false);
  if (!losingAdmin) return null;
  if (target.id === req.user.id) return 'You can’t remove your own admin access. Ask another admin.';
  if ((await users.countActiveAdmins()) <= 1) return 'SRCA must keep at least one active admin.';
  return null;
}

async function loadTarget(req, res, next) {
  const target = await users.findById(Number(req.params.id));
  if (!target) return res.status(404).render('error', { title: 'Not found', message: 'That staff account doesn’t exist.' });
  req.target = target;
  next();
}

// ── List ────────────────────────────────────────────────────────────────────

router.get('/', async (req, res, next) => {
  try {
    const message = req.session.flash || null;
    delete req.session.flash; // shown once, including any temporary password
    res.render('users/list', { title: 'Staff accounts', staff: await users.list(), pillars: await users.listPillars(), message });
  } catch (err) {
    next(err);
  }
});

// ── Add ─────────────────────────────────────────────────────────────────────

router.get('/new', async (req, res) => {
  res.render('users/new', { title: 'Add staff', pillars: await users.listPillars(), values: { role: 'field', pillarId: 'all', password: temporaryPassword() }, minLength: MIN_LENGTH, error: null });
});

router.post('/new', async (req, res, next) => {
  try {
    const password = String(req.body.password || '').trim();
    const values = { name: String(req.body.name || '').trim(), email: users.normalizeEmail(req.body.email), role: req.body.role, pillarId: req.body.pillarId, password };
    const access = await cleanAccess(req.body);
    let error = access.error;
    if (!values.name) error = 'Enter a name.';
    else if (!EMAIL.test(values.email)) error = 'Enter a valid email address.';
    else if (await users.findByEmail(values.email)) error = 'A staff account with that email already exists.';
    // One field, already filled with a suggested temporary password the admin can keep or edit.
    if (!error) error = passwordProblem(password, values.email);
    if (error) return res.status(400).render('users/new', { title: 'Add staff', pillars: await users.listPillars(), values, minLength: MIN_LENGTH, error });

    const id = await users.create({ email: values.email, name: values.name, ...access, passwordHash: await hashPassword(password) });
    await audit.record(req, 'user.create', { type: 'staff_user', id }, { email: values.email, ...access });
    flash(req, 'success', `Account created for ${values.name}. Give them the temporary password you copied; they replace it at first sign-in.`);
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

// ── Change role / pillar ────────────────────────────────────────────────────

router.post('/:id/access', loadTarget, async (req, res, next) => {
  try {
    const access = await cleanAccess(req.body);
    const problem = access.error || (await lockoutProblem(req, req.target, { role: access.role }));
    if (problem) {
      flash(req, 'error', problem);
      return res.redirect('/admin/users');
    }
    await users.update(req.target.id, access);
    await audit.record(req, 'user.accessChanged', { type: 'staff_user', id: req.target.id }, {
      from: { role: req.target.role, pillarId: req.target.pillarId, allPillars: req.target.allPillars },
      to: access,
    });
    flash(req, 'success', `${req.target.name} is now ${ROLES[access.role].label}.`);
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

// ── Email (sign-in codes go here, so it must be right) ──────────────────────

router.post('/:id/email', loadTarget, async (req, res, next) => {
  try {
    const email = users.normalizeEmail(req.body.email);
    let problem = null;
    if (!EMAIL.test(email)) problem = 'Enter a valid email address.';
    else if (email === req.target.email) problem = 'That’s already their email address.';
    else if (await users.findByEmail(email)) problem = 'Another staff account already uses that email.';
    if (problem) {
      flash(req, 'error', problem);
      return res.redirect('/admin/users');
    }
    await users.update(req.target.id, { email });
    await audit.record(req, 'user.emailChanged', { type: 'staff_user', id: req.target.id }, { from: req.target.email, to: email });
    flash(req, 'success', `${req.target.name} now signs in with ${email}. Their sign-in codes go there.`);
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

// ── Deactivate / reactivate ─────────────────────────────────────────────────

router.post('/:id/deactivate', loadTarget, async (req, res, next) => {
  try {
    const problem = await lockoutProblem(req, req.target, { role: req.target.role, isActive: false });
    if (problem) {
      flash(req, 'error', problem);
      return res.redirect('/admin/users');
    }
    await users.update(req.target.id, { isActive: false });
    await audit.record(req, 'user.deactivate', { type: 'staff_user', id: req.target.id });
    flash(req, 'success', `${req.target.name} can no longer sign in. Their history is kept.`);
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

router.post('/:id/reactivate', loadTarget, async (req, res, next) => {
  try {
    await users.update(req.target.id, { isActive: true });
    await audit.record(req, 'user.reactivate', { type: 'staff_user', id: req.target.id });
    flash(req, 'success', `${req.target.name} can sign in again.`);
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

// ── Lost phone / forgotten password ─────────────────────────────────────────

router.post('/:id/reset-password', loadTarget, async (req, res, next) => {
  try {
    const password = temporaryPassword();
    await users.update(req.target.id, { passwordHash: await hashPassword(password), mustChangePassword: true });
    await audit.record(req, 'user.passwordReset', { type: 'staff_user', id: req.target.id });
    flash(req, 'success', `New temporary password for ${req.target.name}. It won’t be shown again.`, { tempPassword: password, tempFor: req.target.email });
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
