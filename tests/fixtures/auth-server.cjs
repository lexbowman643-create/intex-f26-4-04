// Test-only HTTP harness: real auth, passwords, MFA and CSRF; fake users/audit
// and an isolated in-memory session store. Never included in deployment ZIPs.
const path = require('node:path');
const { createRequire } = require('node:module');
const appRequire = createRequire(path.resolve('srca-admin/package.json'));
const express = appRequire('express');
const session = appRequire('express-session');
const passwords = appRequire('./lib/passwords');
const totp = appRequire('./lib/totp');
(async () => {
  const user = { id: 1, email: 'admin@srca.test', name: 'Test Admin', role: 'admin', pillarId: null,
    isActive: true, mfaEnabled: true, mfaSecret: totp.generateSecret(), mfaLastCounter: -1,
    mustChangePassword: process.env.TEST_FORCE_PASSWORD_CHANGE === 'on',
    passwordHash: await passwords.hashPassword('test-password-12345') };
  const events = [];
  const users = { normalizeEmail: email => String(email || '').toLowerCase(),
    findByEmail: async email => email === user.email ? user : null,
    findById: async id => id === user.id ? user : null,
    update: async (id, changes) => Object.assign(user, changes) };
  require.cache[appRequire.resolve('./lib/users')] = { exports: users };
  require.cache[appRequire.resolve('./lib/audit')] = { exports: { record: async (req, event) => events.push(event) } };
  const config = appRequire('./lib/auth-config');
  const { loadUser, csrf, requireLogin } = appRequire('./lib/middleware');
  const auth = appRequire('./routes/auth');
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.resolve('srca-admin/views'));
  app.engine('ejs', appRequire('ejs').__express);
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: require('node:crypto').randomBytes(32).toString('hex'), resave: false, saveUninitialized: false }));
  app.use(loadUser, csrf);
  app.use((req, res, next) => { Object.assign(res.locals, { screens: [], demoLogin: auth.DEV_LOGIN, mfaTesting: config.mfaTesting }); next(); });
  app.use(auth);
  app.get('/admin', requireLogin, (req, res) => res.json({ userId: req.session.userId, mfaBypassed: req.session.mfaBypassed, events }));
  app.use((req, res) => res.sendStatus(404));
  const server = app.listen(0, () => console.log(`Test auth: http://localhost:${server.address().port}`));
})();
