// "Continue with Facebook" for staff: connect on My account, then sign in
// with Facebook instead of a password. The emailed 6-digit code is still asked.
// See lib/facebook.js for the rules and settings.

const crypto = require('crypto');
const express = require('express');
const facebook = require('../lib/facebook');
const users = require('../lib/users');
const audit = require('../lib/audit');
const { requireLogin, requirePermission, safeNext } = require('../lib/middleware');
const { helpers } = require('./auth');

const router = express.Router();
const STATE_MINUTES = 10;

// My account and Staff accounts pages show the Facebook connection.
router.use('/account', async (req, res, next) => {
  try {
    // My account must work even if Facebook isn't set up (or its table hasn't been created yet).
    let identity = null;
    if (facebook.configured && req.user) {
      identity = await facebook.forUser(req.user.id).catch(err => {
        if (err.code === '42P01') return null; // staff_identities not created yet: run db/schema.sql
        throw err;
      });
    }
    res.locals.facebook = { configured: facebook.configured, identity };
    res.locals.facebookMessage = req.session.facebookMessage || null;
    delete req.session.facebookMessage;
    next();
  } catch (err) {
    next(err);
  }
});

function loginError(req, res, message) {
  res.status(400).render('auth/login', { title: 'Sign in', error: message, email: '', next: '', devAccounts: null, facebookEnabled: facebook.configured });
}

function accountMessage(req, res, type, text) {
  req.session.facebookMessage = { type, text };
  res.redirect('/account#facebook');
}

// Connect runs in its own browser tab (so My account stays open). That tab ends
// on a short result page, which tells the My account tab to refresh itself.
function connectResult(req, res, pending, type, text) {
  if (!pending || !pending.tab) return accountMessage(req, res, type, text);
  req.session.facebookMessage = { type, text }; // also shown when My account refreshes
  res.status(type === 'error' ? 400 : 200).render('auth/facebook-result', { title: type === 'error' ? 'Facebook not connected' : 'Facebook connected', type, text });
}

/** A plain-English reason for a failed connect, including what Facebook said. */
function explain(err) {
  if (err.code === '42P01') return 'The database needs updating before Facebook can be connected (the staff_identities table is missing). Ask an admin to run db/schema.sql.';
  return `Facebook didn’t accept the request. Facebook said: “${String(err.message).slice(0, 300)}”`;
}

// Step 1: send the browser to Facebook with a one-time state value, which
// must come back unchanged (this blocks forged sign-in responses).
router.get('/auth/facebook/start', (req, res) => {
  if (!facebook.configured) return res.status(404).render('error', { title: 'Not available', message: 'Facebook sign-in isn’t set up on this server.' });
  const mode = req.query.mode === 'connect' ? 'connect' : 'login';
  if (mode === 'connect' && !req.user) return res.redirect('/login?next=/account');
  const state = crypto.randomBytes(24).toString('hex');
  const tab = mode === 'connect' && req.query.tab === '1';
  req.session.facebookAuth = { state, mode, tab, userId: req.user ? req.user.id : null, next: safeNext(req.query.next, ''), at: Date.now() };
  res.redirect(facebook.dialogUrl(req, state));
});

// Step 2: Facebook sends the browser back here with a code.
router.get('/auth/facebook/callback', async (req, res, next) => {
  const pending = req.session.facebookAuth;
  delete req.session.facebookAuth;
  try {
    const fresh = pending && Date.now() - pending.at < STATE_MINUTES * 60 * 1000;
    const given = Buffer.from(String(req.query.state || ''));
    const stateOk = fresh && given.length === Buffer.from(pending.state).length && crypto.timingSafeEqual(given, Buffer.from(pending.state));
    if (!stateOk) {
      // Signed-in staff were connecting: say so on My account, not the sign-in page.
      if (req.user) return connectResult(req, res, { tab: true }, 'error', 'That connection request expired or was replaced by a newer one (for example, Connect was clicked twice). Close this tab and click Connect Facebook again.');
      return loginError(req, res, 'That Facebook sign-in expired or didn’t start here. Please try again.');
    }
    if (req.query.error || !req.query.code) {
      const why = req.query.error_reason === 'user_denied' ? 'You chose Cancel on Facebook.' : String(req.query.error_description || req.query.error || 'Facebook sent no code.').slice(0, 300);
      return pending.mode === 'connect' ? connectResult(req, res, pending, 'error', `Facebook wasn’t connected. ${why}`) : loginError(req, res, `Facebook sign-in didn’t finish. ${why}`);
    }

    const profile = await facebook.profileFromCode(req, String(req.query.code));

    if (pending.mode === 'connect') {
      if (!req.user || req.user.id !== pending.userId) return res.redirect('/login?next=/account'); // signed out (or in as someone else) meanwhile
      const outcome = await facebook.connect(req.user.id, profile);
      if (outcome === 'taken') {
        await audit.record(req, 'auth.facebookConnectRefused', { type: 'staff_user', id: req.user.id }, { reason: 'linked to another staff account' });
        return connectResult(req, res, pending, 'error', 'That Facebook account is already connected to another staff account. An admin can disconnect it from Staff accounts.');
      }
      await audit.record(req, 'auth.facebookConnected', { type: 'staff_user', id: req.user.id }, { facebookName: profile.name });
      return connectResult(req, res, pending, 'success', `Facebook connected (${profile.name}). You can now use “Continue with Facebook” to sign in. You’ll still enter your 6-digit code.`);
    }

    // Sign-in: only Facebook accounts a staff member connected themselves.
    const userId = await facebook.findUserIdByFacebook(profile.facebookId);
    const user = userId ? await users.findById(userId) : null;
    if (!user || !user.isActive) {
      await audit.record(req, 'auth.failed', { type: 'staff_user', id: user ? user.id : null }, { via: 'facebook' });
      return loginError(req, res, 'That Facebook account isn’t connected to an active staff account. Sign in with your email and password, then connect Facebook on My account.');
    }
    await helpers.regenerate(req);
    req.session.pendingUserId = user.id;
    req.session.pendingSince = Date.now();
    req.session.codeFailures = 0;
    req.session.next = safeNext(pending.next);
    await audit.record(req, 'auth.facebookVerified', { type: 'staff_user', id: user.id });
    await helpers.continuePasswordSignIn(req, res, user); // next: the 6-digit code
  } catch (err) {
    console.error(`[facebook] ${err.code || ''} ${err.message}`);
    if (pending && pending.mode === 'connect') return connectResult(req, res, pending, 'error', explain(err));
    loginError(req, res, 'Facebook didn’t respond as expected. Please try again, or sign in with your email and password.');
  }
});

router.post('/account/facebook/disconnect', requireLogin, async (req, res, next) => {
  try {
    await facebook.disconnect(req.user.id);
    await audit.record(req, 'auth.facebookDisconnected', { type: 'staff_user', id: req.user.id });
    accountMessage(req, res, 'success', 'Facebook disconnected. Sign in with your email and password.');
  } catch (err) {
    next(err);
  }
});

// Admins can disconnect anyone's Facebook (e.g. a lost or compromised account).
router.post('/admin/users/:id(\\d+)/facebook-disconnect', requirePermission('users.manage'), async (req, res, next) => {
  try {
    const target = await users.findById(Number(req.params.id));
    if (!target) return res.sendStatus(404);
    await facebook.disconnect(target.id);
    await audit.record(req, 'auth.facebookDisconnected', { type: 'staff_user', id: target.id }, { by: 'admin' });
    req.session.flash = { type: 'success', message: `Facebook disconnected from ${target.name}’s account.` };
    res.redirect('/admin/users');
  } catch (err) {
    next(err);
  }
});

// ── Meta's data-deletion callback ───────────────────────────────────────────
// Mounted before sessions and CSRF (Facebook's servers post here). The signed
// request is verified with the app secret before anything is deleted.
const deletion = express.Router();
deletion.post('/auth/facebook/data-deletion', express.urlencoded({ extended: false, limit: '10kb' }), async (req, res, next) => {
  try {
    const data = facebook.parseSignedRequest(req.body.signed_request);
    if (!data) return res.status(400).json({ error: 'invalid signed_request' });
    const { code, userId } = await facebook.deleteForFacebookUser(String(data.user_id));
    await audit.record({ ip: req.ip, user: null, session: null }, 'auth.facebookDataDeleted', { type: 'staff_user', id: userId }, { confirmationCode: code });
    res.json({ url: `${facebook.baseUrl(req)}/auth/facebook/deletion-status?code=${code}`, confirmation_code: code });
  } catch (err) {
    next(err);
  }
});
deletion.get('/auth/facebook/deletion-status', async (req, res, next) => {
  try {
    const code = String(req.query.code || '');
    const done = /^[0-9a-f]{18}$/.test(code) ? await facebook.deletionDone(code) : null;
    res.type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Data deletion</title><body style="font:1.05rem/1.6 system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1rem"><h1>Facebook data deletion</h1><p>${done ? `Request <code>${code}</code>: done. SRCA no longer holds your Facebook account id or name.` : 'We couldn’t find that request. Contact SRCA if you need help.'}</p>`);
  } catch (err) {
    next(err);
  }
});

router.deletion = deletion;
module.exports = router;
