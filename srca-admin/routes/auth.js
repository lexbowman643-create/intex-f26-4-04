// Sign-in flow: password (or Facebook), then (first time) a new password,
// then a 6-digit code we email to the person, on every sign-in.
//
//   /login ──► /login/password (only if an admin issued a temporary password)
//          ──► /login/code     (code emailed; see lib/email-code.js)
//          ──► signed in
//
// Between steps the session holds `pendingUserId`, which grants no access to
// staff pages. Only after the code step does the session get `userId`.

const express = require('express');
const rateLimit = require('express-rate-limit');
const users = require('../lib/users');
const audit = require('../lib/audit');
const emailCode = require('../lib/email-code');
const { verifyPassword, dummyVerify, hashPassword, passwordProblem, MIN_LENGTH } = require('../lib/passwords');
const { requireLogin, safeNext, staffDestination } = require('../lib/middleware');

const { staffHome } = require('../lib/screens');
const router = express.Router();

// Slow down password and code guessing. 10 tries per 15 minutes per IP.
// Note: on Beanstalk, server.js sets 'trust proxy' so req.ip is the visitor's
// address, not the load balancer's.
const attemptLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skipSuccessfulRequests: true,
  handler: (req, res) =>
    res.status(429).render('auth/login', {
      title: 'Sign in',
      error: 'Too many attempts. Wait 15 minutes and try again.',
      email: '',
      next: '',
      devAccounts: null,
    }),
});

// ── Demo sign-in shortcut ───────────────────────────────────────────────────
// One-click sign-in as a demo account, skipping password and MFA, so the team
// can test and demo quickly.
// On by default locally; production can never enable passwordless sign-in.
const { demoLogin: DEV_LOGIN, mfaTesting: MFA_TEST_MODE } = require('../lib/auth-config');
const DEV_ACCOUNTS = [
  ['admin@srca.test', 'Admin'],
  ['editor@srca.test', 'Manager'],
  ['field@srca.test', 'Staff'],
];
if (DEV_LOGIN) console.warn('[auth] Demo sign-in is ON: anyone can sign in as a demo admin. Set DEV_LOGIN=off to disable.');

const PENDING_MINUTES = 10;
const MAX_CODE_FAILURES = 5;

/** The user part-way through signing in, or null if there is none (or it expired). */
async function pendingUser(req) {
  const { pendingUserId, pendingSince } = req.session;
  if (!pendingUserId || Date.now() - pendingSince > PENDING_MINUTES * 60 * 1000) return null;
  const user = await users.findById(pendingUserId);
  return user && user.isActive ? user : null;
}

/** Send the user to whichever step they still need. */
function nextStep(user) {
  return user.mustChangePassword ? '/login/password' : '/login/code';
}

/** Regenerate the session ID at each privilege change to prevent session fixation. */
function regenerate(req) {
  return new Promise((resolve, reject) => req.session.regenerate(err => (err ? reject(err) : resolve())));
}

// Field staff may be out of signal for weeks, so a sign-in from the field app
// lasts 30 days on that phone instead of 8 hours. Entries recorded after it
// expires stay safely on the phone until the person signs in again.
const APP_SESSION_DAYS = 30;

async function completeSignIn(req, res, user, mfaBypassed = false) {
  const next = staffDestination(user, req.session.next);
  await regenerate(req);
  req.session.userId = user.id;
  req.session.mfaBypassed = mfaBypassed;
  if (staffHome(user) === '/app/') req.session.cookie.maxAge = APP_SESSION_DAYS * 24 * 60 * 60 * 1000;
  await users.update(user.id, { lastLoginAt: new Date() });
  await audit.record(req, 'auth.login', { type: 'staff_user', id: user.id });
  res.redirect(next);
}

// Called only AFTER password verification (or Facebook) or required password
// replacement: emails the code and moves on to the code step.
async function continuePasswordSignIn(req, res, user) {
  if (MFA_TEST_MODE && !user.mustChangePassword) {
    await audit.record(req, 'auth.mfaTestBypass', { type: 'staff_user', id: user.id });
    return completeSignIn(req, res, user, true);
  }
  if (user.mustChangePassword) return res.redirect('/login/password');
  const sent = await emailCode.issue(req, user);
  if (sent.ok) await audit.record(req, 'auth.codeSent', { type: 'staff_user', id: user.id });
  else req.session.codeProblem = sent.reason;
  return res.redirect('/login/code');
}

function renderCode(res, user, status, { error = null, notice = null } = {}) {
  res.status(status).render('auth/code', {
    title: 'Check your email',
    to: emailCode.maskEmail(user.email),
    minutes: emailCode.CODE_MINUTES,
    error,
    notice,
  });
}

const PROBLEMS = {
  wait: `A code was just sent. Wait ${emailCode.RESEND_SECONDS} seconds before asking for another.`,
  limit: 'That’s the most codes we can send for one sign-in. Sign in again to start over.',
  mail: 'We couldn’t send your code by email just now. Try again in a few minutes, or ask an SRCA admin to check the email settings.',
};

// Redirect anyone who isn't mid-sign-in back to the start.
async function requirePending(req, res, next) {
  const user = await pendingUser(req);
  if (!user) return res.redirect('/login');
  req.pending = user;
  next();
}

// ── Step 1: email and password ──────────────────────────────────────────────

router.get(['/admin/login', '/app/login', '/field/login'], (req, res) => {
  const next = safeNext(req.query.next, '');
  res.redirect(next ? '/login?next=' + encodeURIComponent(next) : '/login');
});

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(staffDestination(req.user, req.query.next));
  res.render('auth/login', { title: 'Sign in', error: null, email: '', next: safeNext(req.query.next, ''), devAccounts: DEV_LOGIN ? DEV_ACCOUNTS : null });
});

if (DEV_LOGIN) {
  router.post('/dev-login', async (req, res, next) => {
    try {
      const email = users.normalizeEmail(req.body.email);
      const user = DEV_ACCOUNTS.some(([e]) => e === email) ? await users.findByEmail(email) : null;
      if (!user || !user.isActive) return res.status(404).render('error', { title: 'Demo account not found', message: 'Demo accounts exist only when running without a database.' });
      req.session.next = safeNext(req.body.next);
      await audit.record(req, 'auth.devLogin', { type: 'staff_user', id: user.id });
      await completeSignIn(req, res, user);
    } catch (err) {
      next(err);
    }
  });
}

router.post('/login', attemptLimiter, async (req, res, next) => {
  try {
    const email = users.normalizeEmail(req.body.email);
    const password = String(req.body.password || '');
    const user = await users.findByEmail(email);
    const ok = user ? await verifyPassword(password, user.passwordHash) : await dummyVerify(password);

    // One message for every failure, so the form doesn't reveal which emails exist.
    if (!ok || !user.isActive) {
      await audit.record(req, 'auth.failed', { type: 'staff_user', id: user ? user.id : null }, { email });
      res.status(401);
      return res.render('auth/login', {
        title: 'Sign in',
        error: 'That email and password don’t match an active staff account.',
        email,
        next: safeNext(req.body.next, ''),
        devAccounts: DEV_LOGIN ? DEV_ACCOUNTS : null,
      });
    }

    await regenerate(req);
    req.session.pendingUserId = user.id;
    req.session.pendingSince = Date.now();
    req.session.codeFailures = 0;
    req.session.next = safeNext(req.body.next);
    await continuePasswordSignIn(req, res, user);
  } catch (err) {
    next(err);
  }
});

// ── Step 2 (first sign-in only): replace the temporary password ─────────────

router.get('/login/password', requirePending, (req, res) => {
  if (!req.pending.mustChangePassword) return res.redirect(nextStep(req.pending));
  res.render('auth/new-password', { title: 'Choose a password', error: null, minLength: MIN_LENGTH, action: '/login/password', current: false });
});

router.post('/login/password', requirePending, async (req, res, next) => {
  try {
    const { password, confirm } = req.body;
    const problem = password !== confirm ? 'The two passwords don’t match.' : passwordProblem(password, req.pending.email);
    if (problem) {
      return res.status(400).render('auth/new-password', { title: 'Choose a password', error: problem, minLength: MIN_LENGTH, action: '/login/password', current: false });
    }
    await users.update(req.pending.id, { passwordHash: await hashPassword(password), mustChangePassword: false });
    await audit.record(req, 'auth.passwordChanged', { type: 'staff_user', id: req.pending.id }, { firstSignIn: true });
    await continuePasswordSignIn(req, res, { ...req.pending, mustChangePassword: false });
  } catch (err) {
    next(err);
  }
});

// ── Step 3 (every sign-in): the 6-digit code from the email ────────────────

// Old addresses (bookmarks, the previous authenticator-app steps).
router.get(['/login/mfa', '/login/mfa-setup'], (req, res) => res.redirect('/login/code'));

router.get('/login/code', requirePending, (req, res) => {
  if (req.pending.mustChangePassword) return res.redirect('/login/password');
  const problem = req.session.codeProblem;
  delete req.session.codeProblem;
  renderCode(res, req.pending, problem === 'mail' ? 503 : 200, { error: problem ? PROBLEMS[problem] : null });
});

router.post('/login/code', attemptLimiter, requirePending, async (req, res, next) => {
  try {
    const user = req.pending;
    const result = emailCode.check(req, user, req.body.code);
    if (result === 'ok') return completeSignIn(req, res, user);
    req.session.codeFailures = (req.session.codeFailures || 0) + 1;
    await audit.record(req, 'auth.codeFailed', { type: 'staff_user', id: user.id }, { reason: result });
    if (req.session.codeFailures >= MAX_CODE_FAILURES) {
      // Too many wrong codes: make them start over with the password.
      return req.session.destroy(() => res.redirect('/login'));
    }
    const error = result === 'expired'
      ? 'That code has expired. Send a new one below.'
      : result === 'none'
        ? 'There’s no code waiting for this sign-in. Send a new one below.'
        : 'That code didn’t match. Check the newest email from SRCA and try again.';
    renderCode(res, user, 401, { error });
  } catch (err) {
    next(err);
  }
});

router.post('/login/code/resend', attemptLimiter, requirePending, async (req, res, next) => {
  try {
    const sent = await emailCode.issue(req, req.pending);
    if (!sent.ok) return renderCode(res, req.pending, sent.reason === 'mail' ? 503 : 429, { error: PROBLEMS[sent.reason] });
    await audit.record(req, 'auth.codeSent', { type: 'staff_user', id: req.pending.id }, { resend: true });
    renderCode(res, req.pending, 200, { notice: 'We sent a new code. Use the newest email.' });
  } catch (err) {
    next(err);
  }
});

// ── Sign out ────────────────────────────────────────────────────────────────

router.post('/logout', async (req, res, next) => {
  if (req.user) await audit.record(req, 'auth.logout', { type: 'staff_user', id: req.user.id });
  req.session.destroy(err => {
    if (err) return next(err);
    const cookie = require('../lib/session-cookie');
    res.clearCookie(cookie.name, cookie.options);
    res.cookie(cookie.offlineLock, '1', { ...cookie.options, httpOnly: false, maxAge: 365 * 24 * 60 * 60 * 1000 });
    if (req.get('accept') === 'application/json') return res.sendStatus(204);
    res.redirect('/login');
  });
});

// ── My account: change password while signed in ─────────────────────────────

router.get('/account', requireLogin, (req, res) => {
  res.render('auth/new-password', { title: 'My account', error: null, done: req.query.done === '1', minLength: MIN_LENGTH, action: '/account', current: true });
});

router.post('/account', requireLogin, attemptLimiter, async (req, res, next) => {
  try {
    const { currentPassword, password, confirm } = req.body;
    let problem = null;
    if (!(await verifyPassword(currentPassword, req.user.passwordHash))) problem = 'Your current password isn’t right.';
    else if (password !== confirm) problem = 'The two new passwords don’t match.';
    else problem = passwordProblem(password, req.user.email);
    if (problem) {
      return res.status(400).render('auth/new-password', { title: 'My account', error: problem, minLength: MIN_LENGTH, action: '/account', current: true });
    }
    await users.update(req.user.id, { passwordHash: await hashPassword(password) });
    await audit.record(req, 'auth.passwordChanged', { type: 'staff_user', id: req.user.id });
    res.redirect('/account?done=1');
  } catch (err) {
    next(err);
  }
});

router.DEV_LOGIN = DEV_LOGIN;
// Shared with routes/facebook.js, so Facebook sign-in continues through the
// same steps (and the same MFA testing mode) as a password sign-in.
router.helpers = { regenerate, continuePasswordSignIn };
module.exports = router;
