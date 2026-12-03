// Public endpoints used by the public website (no sign-in):
//   POST /api/public/inquiries                 the inquiry / contact form
//   GET  /api/public/results                   headline results from approved field entries
//   GET  /api/public/content/:slug             published page / pillar / story text
//   GET|POST /api/public/newsletter/unsubscribe   the unsubscribe link in newsletters
//
// Mounted before sessions, so public visitors never get a session cookie.
// Protection instead of CSRF tokens: form posts must come from this site
// (Origin check), a hidden honeypot field catches bots, and each address is
// rate limited.

const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../lib/db');
const crm = require('../lib/crm');
const content = require('../lib/content');
const media = require('../lib/media');
const photos = require('../lib/photos');
const { UUID } = require('../lib/entries');

const donations = require('../lib/donations');
const sharing = require('../lib/donation-sharing');
const newsletter = require('../lib/newsletter');

const router = express.Router();

// Stripe webhook: needs the exact raw body to check Stripe's signature, so it
// is registered before the JSON parser below.
router.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res, next) => {
  try {
    if (!require('../lib/stripe').ready) return res.status(503).json({ error: 'webhook not configured' });
    const event = donations.verifyWebhook(req.body.toString('utf8'), req.get('stripe-signature'));
    if (!event) return res.status(400).json({ error: 'invalid signature' });
    const outcome = await donations.handleEvent(event);
    res.json({ received: true, outcome });
  } catch (err) {
    next(err); // 500 makes Stripe retry later
  }
});

router.use(express.json({ limit: '20kb' }));
router.use((req, res, next) => {
  res.set('Cache-Control', req.method === 'GET' && req.path !== '/results' && !req.path.startsWith('/donations/') ? 'public, max-age=300' : 'no-store');
  next();
});

// Each form has its own limit: 5 submissions per 10 minutes per address.
const limiter = () => rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res) => reply(req, res, 429, { ok: false, errors: ['Too many submissions from this connection. Please try again in a few minutes.'] }),
});

/** Only accept form posts made from a page on this site. */
function sameSite(req, res, next) {
  if (require('../lib/request-origin').isSameOrigin(req, require('../lib/origins').origin('public', req))) return next();
  return reply(req, res, 403, { ok: false, errors: ['Submissions must come from the SRCA website.'] });
}

/** JSON for the site's script; a plain page for browsers without JavaScript. */
function reply(req, res, status, body) {
  if (req.is('application/json') || req.accepts(['json', 'html']) === 'json') return res.status(status).json(body);
  if (body.ok) return res.redirect(303, '/contact/thanks');
  const message = body.errors.join(' ');
  res.status(status).type('html').send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SRCA</title><body style="font:1.1rem/1.6 system-ui,sans-serif;max-width:38rem;margin:3rem auto;padding:0 1rem"><p>${message.replace(/</g, '&lt;')}</p><p><a href="/">Back to the SRCA website</a></p>`);
}

function needDatabase(req, res, next) {
  if (db.configured) return next();
  reply(req, res, 503, { ok: false, errors: ['The form isn’t connected to a database on this server, so nothing was saved.'] });
}

// ── Inquiry form ────────────────────────────────────────────────────────────

router.post('/inquiries', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
    // Bots fill in every field; people never see this one.
    if (req.body.website) return reply(req, res, 200, { ok: true });
    const { inquiry, errors } = crm.cleanSubmission({ ...req.body, sourcePage: req.body.sourcePage || req.get('referer') });
    if (errors) return reply(req, res, 400, { ok: false, errors });
    const saved = await crm.createInquiry(inquiry);
    reply(req, res, 200, { ok: true });
    // Triage, auto-reply and staff notification happen after the visitor's "thank you".
    crm.afterSubmission(saved, inquiry).catch(err => {
      console.error(`[crm] Inquiry ${saved.inquiryId}: post-submission processing failed (${err.code || err.name || 'Error'})`);
    });
  } catch (err) {
    next(err);
  }
});

// ── Donations ───────────────────────────────────────────────────────────────

router.post('/donations/checkout', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
    if (donations.provider === 'unavailable') return reply(req, res, 503, { ok: false, errors: ['Online donations are temporarily unavailable. Please try again later.'] });
    const { gift, errors } = donations.cleanGift(req.body);
    if (errors) return reply(req, res, 400, { ok: false, errors });
    const { url } = await donations.startCheckout(req, gift);
    if (req.accepts(['json', 'html']) === 'json') return res.json({ ok: true, url });
    res.redirect(303, url);
  } catch (err) {
    console.error(`[donations] ${err.message}`);
    reply(req, res, 502, { ok: false, errors: ['We couldn’t start the payment. Please try again in a moment.'] });
  }
});

const analyticsLimiter = rateLimit({ windowMs: 10 * 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
const statusLimiter = rateLimit({ windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false });
// These operations write state: POST + browser-origin validation, no cached GET
// side effects. Separate limits keep status checks from consuming form quotas.
router.post('/donations/status', sameSite, statusLimiter, needDatabase, async (req, res, next) => {
  try {
    const result = await sharing.status({ sessionId: req.body.session_id, demoToken: req.body.demo_token });
    if (!result) return res.status(404).json({ ok: false, status: 'unconfirmed' });
    const referralUrl = result.token ? `${require('../lib/origins').origin('public', req)}/donate?ref=${encodeURIComponent(result.token)}` : null;
    res.json({ ok: true, ...result, referralUrl });
  } catch (err) { next(err); }
});
router.post('/donations/visit', sameSite, analyticsLimiter, needDatabase, async (req, res, next) => {
  try { await sharing.recordReferralVisit(req.body.ref); res.sendStatus(204); } catch (err) { next(err); }
});
router.post('/donations/share', sameSite, analyticsLimiter, needDatabase, async (req, res, next) => {
  try { await sharing.recordShare(req.body.ref, req.body.platform); res.sendStatus(204); } catch (err) { next(err); }
});

// Minimal page shell for newsletter subscription actions.
const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font:1.05rem/1.6 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#153d32;background:#faf8ef">${body}</body></html>`;

router.post('/newsletter/subscribe', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
    if (req.body.website) return reply(req, res, 200, { ok: true, message: 'If your address can be subscribed, a confirmation email will arrive shortly.' });
    if (!['on', 'true', '1'].includes(String(req.body.consent || '').toLowerCase())) return newsletterReply(req, res, 400, false, 'Please check the consent box to subscribe.');
    const result = await newsletter.subscribe(req.body.email, require('../lib/origins').origin('public', req));
    const outcomes = {
      invalid: [400, 'Please enter a valid email address.'],
      unavailable: [503, 'Something went wrong. Please try again.'],
      already_subscribed: [200, 'This email is already subscribed.'],
      pending: [200, 'Please check your email for the confirmation link.'],
      created: [200, 'Thanks for your interest! Please check your email to confirm your subscription.'],
      email_unavailable: [503, 'We could not send a confirmation email right now. Please try again later.'],
    };
    const [status, message] = outcomes[result.status];
    newsletterReply(req, res, status, status < 300, message);
  } catch (err) { next(err); }
});

function newsletterReply(req, res, status, ok, message) {
  if (req.is('application/json') || req.accepts(['json', 'html']) === 'json') return res.status(status).json({ ok, message });
  const safe = message.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  res.status(status).type('html').send(page('SRCA newsletter', `<h1>SRCA email updates</h1><p>${safe}</p><p><a href="/">Back to the SRCA website</a></p>`));
}

router.get('/newsletter/confirm', (req, res) => {
  const token = typeof req.query.token === 'string' ? req.query.token : '';
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return res.set('Cache-Control', 'no-store').status(400).type('html').send(page('Link not valid', '<h1>Link expired or invalid</h1><p>Please sign up again to receive a new confirmation link.</p>'));
  res.set('Cache-Control', 'no-store').type('html').send(page('Confirm your subscription', `<h1 style="font-family:Georgia,serif;font-weight:500">Confirm email updates</h1><p>Confirm that you want occasional email updates from SRCA.</p><form method="post" action="/api/public/newsletter/confirm"><input type="hidden" name="token" value="${token}"><button style="padding:.7rem 1rem;border:0;border-radius:999px;background:#153d32;color:#fff;font-weight:700">Confirm subscription</button></form>`));
});

router.post('/newsletter/confirm', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
    const contactId = await newsletter.confirmSubscription(req.body.token);
    if (!contactId) return res.set('Cache-Control', 'no-store').status(400).type('html').send(page('Link not valid', '<h1>Link expired or invalid</h1><p>Please sign up again to receive a new confirmation link.</p>'));
    const unsubscribe = `/api/public/newsletter/unsubscribe?c=${contactId}&t=${newsletter.unsubscribeToken(contactId)}`;
    res.set('Cache-Control', 'no-store').type('html').send(page('Subscription confirmed', `<h1 style="font-family:Georgia,serif;font-weight:500">Subscription confirmed</h1><p>Your subscription has been confirmed. Welcome!</p><p><a href="${unsubscribe}">Unsubscribe from email updates</a></p><p><a href="/">Back to SRCA</a></p>`));
  } catch (err) { next(err); }
});

// ── Newsletter unsubscribe (the link at the bottom of every issue) ──────────
// The link opens a page with a button, so mail scanners that follow links
// don't unsubscribe people by accident.
router.get('/newsletter/unsubscribe', (req, res) => {
  const id = Number(req.query.c);
  const ok = Number.isInteger(id) && newsletter.tokenOk(id, req.query.t);
  res.set('Cache-Control', 'no-store').status(ok ? 200 : 404).type('html').send(ok
    ? page('Unsubscribe', `<h1 style="font-family:Georgia,serif;font-weight:500">Stop SRCA updates?</h1>
<p>You won’t get the Solomon Rise & Care Association newsletter any more.</p>
<form method="post" action="/api/public/newsletter/unsubscribe"><input type="hidden" name="c" value="${id}"><input type="hidden" name="t" value="${String(req.query.t).replace(/[^A-Za-z0-9_-]/g, '')}">
<button style="padding:.7rem 1rem;border:0;border-radius:999px;background:#153d32;color:#fff;font-weight:700">Unsubscribe</button></form>`)
    : page('Link not valid', '<p>This unsubscribe link isn’t valid. Use the link in the newest email, or <a href="/contact">contact SRCA</a>.</p>'));
});

router.post('/newsletter/unsubscribe', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
    const id = Number(req.body.c);
    if (!Number.isInteger(id) || !newsletter.tokenOk(id, req.body.t)) return res.status(404).type('html').send(page('Link not valid', '<p>This unsubscribe link isn’t valid.</p>'));
    await newsletter.unsubscribe(id);
    res.set('Cache-Control', 'no-store').type('html').send(page('Unsubscribed', '<h1 style="font-family:Georgia,serif;font-weight:500">You’re unsubscribed</h1><p>You won’t get SRCA newsletters any more. Thank you for following the work. <a href="/">Back to the SRCA website</a></p>'));
  } catch (err) {
    next(err);
  }
});

// ── Read-only data for the public pages ─────────────────────────────────────

router.get('/results', needDatabase, async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await content.publicResults());
  } catch (err) {
    next(err);
  }
});

router.get('/impact', needDatabase, async (req, res, next) => {
  try { res.json({ statistics: await content.publicImpact() }); } catch (err) { next(err); }
});

router.get('/content/:slug', needDatabase, async (req, res, next) => {
  try {
    const item = await content.published(req.params.slug);
    if (!item) return res.status(404).json({ error: 'not-found' });
    res.json(item);
  } catch (err) {
    next(err);
  }
});

router.get('/impact-photo/:versionId(\\d+)', needDatabase, async (req, res, next) => {
  try {
    const photo = await content.getImpactPhoto(Number(req.params.versionId));
    if (!photo) return res.sendStatus(404);
    res.set('Cache-Control', 'public, max-age=300').type(photo.type).send(photo.data);
  } catch (err) { next(err); }
});

// A photo for the public site: only from approved entries, with consent intact.
router.get('/photos/:photoId', needDatabase, async (req, res, next) => {
  try {
    if (!UUID.test(req.params.photoId) || !(await media.publicPhoto(req.params.photoId))) return res.sendStatus(404);
    const file = await photos.open(req.params.photoId);
    if (!file) return res.sendStatus(404);
    res.set('Cache-Control', 'public, max-age=300'); // short, so a withdrawal takes effect within minutes
    res.set('Content-Length', String(file.size));
    res.type('jpeg');
    file.stream.on('error', next).pipe(res);
  } catch (err) {
    next(err);
  }
});

router.use((err, req, res, next) => {
  console.error(err);
  res.status(500).json({ ok: false, errors: ['Something went wrong on our side. Please try again later.'] });
});

module.exports = router;
