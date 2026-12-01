// Public endpoints used by the public website (no sign-in):
//   POST /api/public/inquiries                 the inquiry / contact form
//   POST /api/public/university-applications   student team applications
//   GET  /api/public/results                   headline results from approved field entries
//   GET  /api/public/content/:slug             published page / pillar / business / story text
//   GET  /api/public/university-problems       open problems for student teams
//
// Mounted before sessions, so public visitors never get a session cookie.
// Protection instead of CSRF tokens: form posts must come from this site
// (Origin check), a hidden honeypot field catches bots, and each address is
// rate limited.

const express = require('express');
const rateLimit = require('express-rate-limit');
const db = require('../lib/db');
const crm = require('../lib/crm');
const university = require('../lib/university');
const content = require('../lib/content');
const media = require('../lib/media');
const photos = require('../lib/photos');
const { UUID } = require('../lib/entries');
const { EMAIL } = require('../lib/web');

const router = express.Router();
router.use(express.json({ limit: '20kb' }));
router.use((req, res, next) => {
  res.set('Cache-Control', req.method === 'GET' ? 'public, max-age=300' : 'no-store');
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
  const origin = req.get('origin') || req.get('referer');
  if (!origin) return next(); // some privacy tools strip both; the honeypot and rate limit still apply
  try {
    if (new URL(origin).host === req.get('host')) return next();
  } catch {
    /* fall through */
  }
  return reply(req, res, 403, { ok: false, errors: ['Submissions must come from the SRCA website.'] });
}

/** JSON for the site's script; a plain page for browsers without JavaScript. */
function reply(req, res, status, body) {
  if (req.is('application/json') || req.accepts(['json', 'html']) === 'json') return res.status(status).json(body);
  const message = body.ok ? 'Thank you! Your message was sent. We’ll reply within five business days.' : body.errors.join(' ');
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
    crm.afterSubmission(saved, inquiry);
  } catch (err) {
    next(err);
  }
});

// ── University applications ─────────────────────────────────────────────────

router.post('/university-applications', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
    if (req.body.website) return reply(req, res, 200, { ok: true });
    const text = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
    const app = {
      problemId: Number(req.body.problemId),
      teamName: text(req.body.teamName, 120),
      university: text(req.body.university, 160),
      contactName: text(req.body.contactName, 120),
      contactEmail: text(req.body.contactEmail, 254).toLowerCase(),
      proposal: text(req.body.proposal, 8000),
      requestedUsd: req.body.requestedUsd === '' || req.body.requestedUsd == null ? null : Number(req.body.requestedUsd),
    };
    const errors = [];
    if (!app.teamName) errors.push('Enter your team name.');
    if (!app.university) errors.push('Enter your university.');
    if (!app.contactName) errors.push('Enter a contact name.');
    if (!EMAIL.test(app.contactEmail)) errors.push('Enter a valid email address.');
    if (app.proposal.length < 50) errors.push('Describe your proposal (at least a few sentences).');
    if (app.requestedUsd != null && !(app.requestedUsd >= 0)) errors.push('Requested funding must be a number.');
    if (!(await university.openProblem(app.problemId))) errors.push('That problem isn’t open for applications.');
    if (errors.length) return reply(req, res, 400, { ok: false, errors });
    await university.createApplication(app);
    reply(req, res, 200, { ok: true });
  } catch (err) {
    next(err);
  }
});

// ── Read-only data for the public pages ─────────────────────────────────────

router.get('/results', needDatabase, async (req, res, next) => {
  try {
    res.json(await content.publicResults());
  } catch (err) {
    next(err);
  }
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

router.get('/university-problems', needDatabase, async (req, res, next) => {
  try {
    res.json({ problems: await university.openProblems() });
  } catch (err) {
    next(err);
  }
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
