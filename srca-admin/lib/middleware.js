// Express middleware for sign-in, permissions and CSRF protection.

const crypto = require('crypto');
const users = require('./users');
const audit = require('./audit');
const { can, ROLES } = require('./permissions');
const { mfaTesting } = require('./auth-config');
const { SCREENS, staffHome } = require('./screens');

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
    // When a session is rejected, remember where the person was headed so a
    // re-sign-in returns them there. Never send them to a bare /login and
    // strand a form they were mid-way through.
    const rejectSession = (revoked = false) => req.session.destroy(() => {
      if (req.path?.startsWith('/api/')) return res.status(revoked ? 403 : 401).json({ error: revoked ? 'role' : 'signed-out' });
      let back = '/admin';
      if (req.method === 'GET') back = req.originalUrl;
      else if (typeof req.get === 'function') {
        const referer = req.get('referer');
        if (referer) { try { back = new URL(referer).pathname; } catch { /* keep /admin */ } }
      }
      res.redirect(`/login?next=${encodeURIComponent(back)}`);
    });
    // Turning testing off also invalidates sessions created without MFA.
    if (req.session.mfaBypassed && !mfaTesting) {
      return rejectSession();
    }
    if (req.session.userId) {
      let user;
      try {
        user = await users.findById(req.session.userId);
      } catch (err) {
        // The user row could not be read (database/session-store hiccup).
        // Treat it as signed-out for this request WITHOUT destroying the
        // session: destroying it here would also throw away a form POST that
        // is mid-flight (the draft the person just typed). The error page
        // tells them to retry; the session survives.
        if (req.path?.startsWith('/api/')) return res.status(503).json({ error: 'server' });
        return next(err);
      }
      if (user && user.isActive) req.user = user;
      else return rejectSession(true);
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

/** Accept only same-origin, absolute paths without ambiguous URL characters. */
function safeNext(value, fallback = '/admin') {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return fallback;
  if ([...value].some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127 || char === String.fromCharCode(92))) return fallback;
  const url = new URL(value, 'https://staff.invalid');
  return url.origin === 'https://staff.invalid' && !url.pathname.startsWith('//') ? url.pathname + url.search + url.hash : fallback;
}

/** Respect workspace links and deep links that this account can open. */
function staffDestination(user, value) {
  const home = staffHome(user);
  const target = new URL(safeNext(value, home), 'https://staff.invalid');
  const path = target.pathname.toLowerCase();
  if (path === '/app' || path === '/app/') {
    if (!can(user, 'entries.create')) return home;
    if (home === '/app/' || target.searchParams.get('workspace') === 'field' || target.hash.startsWith('#/')) {
      return '/app/' + (home === '/admin' ? '?workspace=field' : '') + target.hash;
    }
    return home;
  }
  if (path === '/account' || (path === '/field-migration' && can(user, 'entries.create'))) {
    return target.pathname + target.search + target.hash;
  }
  const screen = SCREENS.find(screen => screen.path !== '/admin' && (path === screen.path || path.startsWith(screen.path + '/')));
  if (screen && can(user, screen.permission)) return target.pathname + target.search + target.hash;
  return home;
}

module.exports = { loadUser, requireLogin, requirePermission, csrf, safeNext, staffDestination };
