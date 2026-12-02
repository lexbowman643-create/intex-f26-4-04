// SRCA admin site: Express + EJS.
//
// Run locally:  npm run dev   then open http://localhost:3001
// Without database settings it runs on in-memory demo data (see lib/db.js).

require('./lib/env');
const path = require('path');
const crypto = require('crypto');
const { readFileSync } = require('node:fs');
const express = require('express');
const session = require('express-session');
const helmet = require('helmet');

const db = require('./lib/db');
const memory = require('./lib/memory');
const { hashPassword } = require('./lib/passwords');
const { loadUser, csrf } = require('./lib/middleware');
const { SCREENS } = require('./lib/screens');

const app = express();
const production = process.env.NODE_ENV === 'production';
let publicWebsite;
const origins = require('./lib/origins');
const sessionCookie = require('./lib/session-cookie');

let secret = process.env.SESSION_SECRET;
if (production && (!secret || !/^[a-f0-9]{64,}$/i.test(secret) || new Set(secret.toLowerCase()).size < 8)) {
  throw new Error('SESSION_SECRET must be a randomly generated hex secret of at least 32 bytes (64 hex characters) in production.');
}
if (!secret) secret = crypto.randomBytes(32).toString('hex');

// Liveness only: no HTTPS redirect, session, or database access.
app.get('/health', (req, res) => res.set('Cache-Control', 'no-store').type('text').send('ok'));

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

// Beanstalk puts a load balancer in front of the app. Trusting one proxy hop
// lets req.ip and req.secure reflect the visitor, which rate limiting and
// secure cookies depend on.
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(origins.boundary);

// HTTPS only. The load balancer terminates TLS and tells us the original
// protocol in X-Forwarded-Proto; anything that arrived over HTTP is redirected.
if (production) {
  app.use((req, res, next) => (req.secure ? next() : res.redirect(308, `${origins.origin(req.site || 'public', req)}${req.originalUrl}`)));
}

// Security headers. The content security policy allows only our own files,
// plus data: images for the MFA QR code. There is no inline JavaScript at all.
app.use(
  helmet({
    // Preserve same-origin form provenance; do not disclose staff paths to
    // external sites. Helmet's no-referrer default makes native POSTs opaque.
    referrerPolicy: { policy: 'same-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'data:', 'blob:'], // blob: for photo previews in the field app
        styleSrc: ["'self'"],
        scriptSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        upgradeInsecureRequests: production ? [] : null,
      },
    },
    hsts: production ? { maxAge: 31536000 } : false,
  }),
);

const storyContent = require('./lib/content');
const news = db.configured ? storyContent : undefined;

// Recovery only accesses the browser's own offline storage.
app.use(require('./routes/field-migration'));
const publicApi = require('./routes/public-api');
const publicRouter = express.Router();
publicRouter.use('/api/public', express.urlencoded({ extended: false, limit: '20kb' }), publicApi);
publicRouter.use((req, res, next) => /^\/(admin|admin-assets|app|auth|login|logout|account|dev-login)(\/|$)/i.test(req.path) ? res.sendStatus(404) : next());
publicRouter.use((req, res, next) => Promise.resolve(publicWebsite(req, res, next, news, require('./lib/donations'))).catch(next));
publicRouter.use((req, res) => res.sendStatus(404));
app.use((req, res, next) => {
  res.locals.publicBaseUrl = origins.split ? origins.origin('public', req) : '';
  if (req.site === 'public') return publicRouter(req, res, next);
  // The Android field app's Digital Asset Links (staff site only; see lib/assetlinks.js).
  if (req.path === '/.well-known/assetlinks.json' && ['GET', 'HEAD'].includes(req.method) && req.site !== 'public') return require('./lib/assetlinks').handler(req, res);
  if (req.site === 'staff') {
    res.set('X-Robots-Tag', 'noindex');
    if (req.path === '/' && ['GET', 'HEAD'].includes(req.method)) return res.redirect('/login');
    if (/^\/api\/public(?:\/|$)/i.test(req.path)) return res.sendStatus(404);
    return next();
  }
  Promise.resolve(publicWebsite(req, res, next, news, require('./lib/donations'))).catch(next);
});

// Version the stylesheet so cached CSS always matches the deployed templates.
const adminAssets = path.join(__dirname, 'public');
const assetVersion = name => production
  ? crypto.createHash('sha256').update(readFileSync(path.join(adminAssets, name))).digest('hex').slice(0, 16)
  : '';
app.locals.adminCssVersion = assetVersion('admin.css');
app.locals.adminJsVersion = assetVersion('admin.js');
app.use('/admin-assets', express.static(adminAssets, { maxAge: production ? '7d' : 0 }));

// The field app (an installable web app). Its files are cached on the phone by
// its service worker, so the browser's own HTTP cache is told to always check
// for a newer version; otherwise an update could take days to reach phones.
app.use('/app', express.static(path.join(__dirname, 'field-app'), {
  setHeaders: res => res.set('Cache-Control', 'no-cache'),
}));
app.use(express.urlencoded({ extended: false, limit: '20kb' }));

// Defaults every page template can rely on, set before anything that might
// fail (such as the session store when the database is down), so an error
// page can always be drawn.
app.use((req, res, next) => {
  Object.assign(res.locals, { user: null, can: () => false, roles: {}, path: req.path, screens: [], csrfToken: '', title: 'SRCA Staff' });
  next();
});

// Public form endpoints and read-only data for the public site. Mounted
// before sessions so visitors never get a session cookie; see the file for
// how they are protected instead.
app.use('/api/public', publicApi);
// Facebook's servers post data-deletion requests here (no session or CSRF token).
const facebookRoutes = require('./routes/facebook');
app.use(facebookRoutes.deletion);

// ── Sessions (the sign-in cookie) ───────────────────────────────────────────
// Production uses __Host-srca.sid; local HTTP uses srca.sid. The
// cookie is HttpOnly (JavaScript can't read it), Secure in production (HTTPS
// only) and SameSite=Lax (not sent on cross-site form posts).
//
// Decision: with a database configured, sessions are stored in PostgreSQL,
// because Beanstalk may run several servers behind the load balancer and they
// must all recognize the same sign-in. Without one, sessions stay in memory.
let store;
if (db.configured) {
  const PgStore = require('connect-pg-simple')(session);
  // The table comes from db/schema.sql; the app's database login can't create tables.
  store = new PgStore({
    pool: db.pool,
    tableName: 'user_sessions',
    createTableIfMissing: false,
    errorLog: err => console.error(`[sessions] ${err.code || err.message}`), // one line, not a stack trace
  });
}

app.use(
  session({
    name: sessionCookie.name,
    secret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true, // each click extends the session...
    cookie: { ...sessionCookie.options, maxAge: 8 * 60 * 60 * 1000 }, // ...up to 8 idle hours
  }),
);

app.use((req, res, next) => {
  if (origins.split && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    if (!require('./lib/request-origin').isSameOrigin(req, origins.origin('staff', req))) {
      if (req.path.startsWith('/api/')) return res.status(403).json({ error: 'origin' });
      return res.status(403).send('Invalid staff request origin');
    }
  }
  next();
});
app.use(loadUser);
const readStoryForm = require('./lib/story-upload');
app.post(['/admin/content/new', '/admin/content/:id(\\d+)'], (req, res, next) => {
  if (!req.user) return next();
  readStoryForm(req, res, next);
});
app.use(csrf);
app.use((req, res, next) => {
  res.locals.screens = SCREENS;
  res.locals.title = 'SRCA Staff';
  next();
});

// ── Routes ──────────────────────────────────────────────────────────────────

const authRoutes = require('./routes/auth');
app.use((req, res, next) => {
  res.locals.mfaTesting = require('./lib/auth-config').mfaTesting;
  next();
});
app.use((req, res, next) => {
  res.locals.facebookEnabled = require('./lib/facebook').configured; // shows "Continue with Facebook"
  next();
});
app.use(facebookRoutes); // before authRoutes, so My account knows the Facebook connection
app.use(authRoutes);
app.use('/api/app', require('./routes/api'));
app.use('/admin/users', require('./routes/users'));
app.use('/admin/time', require('./routes/timeclock'));
app.use('/admin/inquiries', require('./routes/crm'));
app.use('/admin/content', require('./routes/content'));
app.use('/admin/media', require('./routes/media'));
app.use('/admin/university', require('./routes/university'));
app.use('/admin/donations', require('./routes/donations'));
app.use('/admin/settings', require('./routes/settings'));
app.use('/admin', require('./routes/admin'));

app.use((req, res) => res.status(404).render('error', { title: 'Page not found', message: 'That page doesn’t exist.' }));

// Never show stack traces to users; log them for the team instead.
const DB_DOWN = ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', '57P01', '57P03'];
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (req.site === 'public') {
    console.error('[public]', err.code || err.message);
    return res.status(503).type('text').send('Temporarily unavailable');
  }
  const dbDown = DB_DOWN.includes(err.code) || /timeout exceeded when trying to connect/i.test(err.message);
  // A table the code needs doesn't exist: the database is behind the code.
  if (err.code === '42P01' || err.code === '42703') {
    const table = (String(err.message).match(/(?:relation|column) "([^"]+)"/) || [])[1] || 'a table';
    console.error(`[db] Missing table ${table}: run srca-admin/db/schema.sql as srca_owner on this database.`);
    if (req.path.startsWith('/api/')) return res.status(503).json({ error: 'database-update-needed' });
    return res.status(503).render('error', {
      title: 'This page needs a database update',
      message: `The database doesn’t have “${table}” yet. An admin needs to run srca-admin/db/schema.sql as srca_owner on this database (see the README). Nothing was lost.`,
    });
  }
  // Log a one-line reason for a down database; full details for anything else.
  console.error(dbDown ? `[db] Can't reach the database (${err.code || err.message}).` : err);
  const status = dbDown ? 503 : 500;
  const title = dbDown ? 'Database not reachable' : 'Something went wrong';
  const message = dbDown
    ? 'The site can’t reach its database right now. Try again in a minute; if it keeps happening, tell an admin.'
    : 'The error has been logged. Try again, and tell an admin if it keeps happening.';
  if (req.path.startsWith('/api/')) return res.status(status).json({ error: dbDown ? 'database' : 'server' });
  res.status(status).render('error', { title, message });
});

// ── Start ───────────────────────────────────────────────────────────────────

const port = Number(process.env.PORT || 3001);
(async () => {
  ({ publicWebsite, isReservedNewsSlug: app.locals.isReservedNewsSlug } = await import('../srca-website/server.mjs'));
  if (db.configured) {
    // Do not hold liveness/public pages hostage to database availability.
    void db.isConnected().then(connected => console.log(connected
      ? '[db] Connected to PostgreSQL.'
      : '[db] Database unavailable; database-backed routes will report errors.'));
  } else {
    await memory.seed(hashPassword);
    console.log(`[db] No database settings: DEMO MODE. Demo accounts: admin@ / editor@ / field@srca.test, password "${memory.DEMO_PASSWORD}"`);
  }
  const photos = require('./lib/photos');
  console.log(`[photos] Storing photos ${photos.backend === 's3' ? `in S3 bucket ${process.env.PHOTO_BUCKET}` : 'on local disk (uploads/)'}.`);
  const server = app.listen(port, () => console.log(`SRCA: http://localhost:${server.address().port}`));
})().catch(err => { console.error(err); process.exit(1); });

module.exports = app;
