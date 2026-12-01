// Express middleware for sign-in, permissions and CSRF protection.

const crypto = require('crypto');
const users = require('./users');
const audit = require('./audit');
const { can, ROLES } = require('./permissions');
const { mfaTesting } = require('./auth-config');

/**
 * Load the signed-in user on every request.
 *
 * Decision: we re-read the user from the database each time instead of
 * trusting what was stored in the session at sign-in. That way, when an admin
 * deactivates someone or changes their role, it takes effect on that person's
 * very next click, not when their session expires.
 */
async function loadUser(req, res, next) {
  try {
    req.user = null;
    // Turning testing off also invalidates sessions created without MFA.
    if (req.session.mfaBypassed && !mfaTesting) {
      return req.session.destroy(() => res.redirect('/login'));
    }
    if (req.session.userId) {
      const user = await users.findById(req.session.userId);
      if (user && user.isActive) req.user = user;
      else return req.session.destroy(() => res.redirect('/login'));
    }
    res.locals.user = req.user;
    res.locals.can = permission => can(req.user, permission);
    res.locals.roles = ROLES;
    res.locals.path = req.path;
    next();
  } catch (err) {
    next(err);
  }
}

/** Only fully signed-in users (password + MFA) may continue. */
function requireLogin(req, res, next) {
  if (req.user) return next();
  const target = req.method === 'GET' ? req.originalUrl : '/admin';
  res.redirect(`/login?next=${encodeURIComponent(target)}`);
}

/**
 * Only users whose role holds `permission` may continue.
 * This check runs on the server for every request; hiding a link in the menu
 * is a convenience, not the security boundary.
 */
function requirePermission(permission) {
  return [
    requireLogin,
    async (req, res, next) => {
      if (can(req.user, permission)) return next();
      await audit.record(req, 'access.denied', { type: 'route', id: req.originalUrl }, { permission });
      res.status(403).render('error', {
        title: 'Not available for your role',
        message: `Your role (${ROLES[req.user.role].label}) doesn’t include this page. Ask an admin if you need access.`,
      });
    },
  ];
}

/**
 * CSRF protection: every form carries a random token tied to the session, and
 * any POST without the matching token is rejected. This stops another website
 * from submitting forms on a signed-in staff member's behalf.
 */
function csrf(req, res, next) {
  if (!req.session.csrfToken) req.session.csrfToken = crypto.randomBytes(24).toString('hex');
  res.locals.csrfToken = req.session.csrfToken;
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  // HTML forms send the token as a hidden field; the field app sends it in a
  // header (it uploads JSON and raw photo bytes, which have no form fields).
  const expected = Buffer.from(req.session.csrfToken);
  const given = Buffer.from(String((req.body && req.body._csrf) || req.get('x-csrf-token') || ''));
  if (given.length === expected.length && crypto.timingSafeEqual(given, expected)) return next();
  if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'csrf' });
  res.status(403).render('error', {
    title: 'Form expired',
    message: 'This form was open too long or came from somewhere else. Go back, reload the page and try again.',
  });
}

/** Only allow redirects to paths on this site, never to another domain. */
function safeNext(value, fallback = '/admin') {
  return typeof value === 'string' && /^\/(?!\/)/.test(value) && !value.includes('\\') ? value : fallback;
}

module.exports = { loadUser, requireLogin, requirePermission, csrf, safeNext };
