// Public endpoints used by the public website (no sign-in):
//   POST /api/public/inquiries                 the inquiry / contact form
//   GET  /api/public/results                   headline results from approved field entries
//   GET  /api/public/content/:slug             published page / pillar / business / story text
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
const { EMAIL } = require('../lib/web');

const donations = require('../lib/donations');

const router = express.Router();

// Stripe webhook: needs the exact raw body to check Stripe's signature, so it
// is registered before the JSON parser below.
router.post('/stripe/webhook', express.raw({ type: 'application/json', limit: '256kb' }), async (req, res, next) => {
  try {
    // Retry semantics (Stripe docs): Stripe retries on ANY non-2xx response,
    // including 4xx, with exponential backoff for up to 3 days in live mode
    // (3 retries over a few hours in sandbox), then marks the event failed.
    // It generates a FRESH signature+timestamp for each retry. So:
    //  - 200 = we processed it (idempotency makes re-delivery harmless).
    //  - 503 = webhook not configured yet: transient; we WANT Stripe to keep
    //         retrying so backfilled events flow once a signing secret is set.
    //  - 400 = signature verification genuinely failed: an attack or a config
    //         mismatch with the wrong secret; never process, Stripe retries.
    // We never return 200 for work we did not verify/process.
    if (!donations.webhookConfigured()) {
      return res.status(503).json({ error: 'webhook not configured' });
    }
    let event;
    try {
      event = donations.constructEvent(req.body, req.get('stripe-signature'));
    } catch (err) {
      return res.status(400).json({ error: 'invalid signature' });
    }
    const outcome = await donations.handleEvent(event);
    res.json({ received: true, outcome });
  } catch (err) {
    // Unexpected error (e.g. DB down): 500 -> Stripe retries later.
    next(err);
  }
});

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

// ── Presentation demo mode (server-side gated) ─────────────────────────────
// For Daniel's presentations ONLY. Turned on by the OPERATOR setting the
// PRESENTATION_MODE=on environment property; it is never enable-able by a URL
// parameter or any client-side value. When the property is off this endpoint
// 404s, so ordinary public visitors cannot activate or reach it. It bypasses
// Stripe entirely and creates NO database donation record, and no totals or
// analytics change.
const presentationLimiter = rateLimit({ windowMs: 10*60*1000, limit: 5, standardHeaders: 'draft-7', legacyHeaders: false });
router.post('/donations/presentation', sameSite, presentationLimiter, (req, res, next) => {
  try {
    if (!donations.presentationEnabled()) return res.sendStatus(404);
    if (req.body.website) return reply(req, res, 200, { ok: true }); // honeypot
    const { ok, cents, errors } = donations.cleanPresentGift(req.body);
    if (!ok) return reply(req, res, 400, { ok: false, errors });
    // Simulated: immediate redirect to the shared thank-you page. No Stripe
    // transaction, no DB row, no totals change.
    return res.redirect(303, '/donate/thanks?demo=1');
  } catch (err) { next(err); }
});

// ── Donations ───────────────────────────────────────────────────────────────

router.post('/donations/checkout', sameSite, limiter(), needDatabase, async (req, res, next) => {
  try {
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

// Demo checkout: used only while no Stripe keys are set. No card fields and
// nothing is charged; it lets the full flow be demonstrated and tested.
const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<body style="font:1.05rem/1.6 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem;color:#153d32;background:#faf8ef">${body}</body></html>`;

router.get('/donations/demo/:token', async (req, res, next) => {
  try {
    const d = await donations.findByToken(req.params.token);
    if (!d || d.provider !== 'demo' || d.status !== 'pending') return res.status(404).type('html').send(page('Not found', '<p>This demo checkout has expired. <a href="/donate">Back to Donate</a></p>'));
    const amount = `$${(d.amount_cents / 100).toFixed(2)}${d.frequency === 'monthly' ? ' per month' : ''}`;
    res.set('Cache-Control', 'no-store').type('html').send(page('Demo checkout', `
<p style="background:#efd59a;padding:.6rem .9rem;border-radius:8px;font-weight:700">Demo checkout: online payments aren’t connected yet. Nothing will be charged.</p>
<h1 style="font-family:Georgia,serif;font-weight:500">Confirm your gift</h1>
<p><strong>${amount}</strong> to ${donations.DESIGNATIONS[d.designation]}.</p>
<p>When SRCA connects its Stripe account, this step becomes Stripe’s secure payment page.</p>
<form method="post" action="/api/public/donations/demo/${d.public_token}/complete" style="display:grid;gap:.8rem">
  <label>Name <input name="name" required maxlength="120" style="display:block;width:100%;padding:.5rem"></label>
  <label>Email for the receipt <input type="email" name="email" required maxlength="254" style="display:block;width:100%;padding:.5rem"></label>
  <button style="padding:.7rem 1rem;border:0;border-radius:999px;background:#153d32;color:#fff;font-weight:700">Complete demo gift</button>
</form>
<form method="post" action="/api/public/donations/demo/${d.public_token}/cancel"><button style="margin-top:.8rem;background:none;border:0;text-decoration:underline;color:inherit">Cancel</button></form>`));
  } catch (err) {
    next(err);
  }
});

router.post('/donations/demo/:token/complete', async (req, res, next) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!EMAIL.test(email)) return res.redirect(303, `/api/public/donations/demo/${encodeURIComponent(req.params.token)}`);
    await donations.completeDemo(req.params.token, email, String(req.body.name || '').trim().slice(0, 120));
    res.redirect(303, '/donate/thanks');
  } catch (err) {
    next(err);
  }
});

router.post('/donations/demo/:token/cancel', async (req, res, next) => {
  try {
    await donations.cancelDemo(req.params.token);
    res.redirect(303, '/donate?cancelled=1');
  } catch (err) {
    next(err);
  }
});

// ── Donation referral & sharing analytics (public, no sign-in) ─────────────

// Confirm a donation the webhook recorded, mint the donor's shareable referral
// token, and report whether THIS load should play the celebration (once only).
// Idempotent: a page refresh returns the same result without re-minting.
router.get('/donations/status', needDatabase, async (req, res, next) => {
  try {
    const sessionId = String(req.query.session_id || '').slice(0, 255);
    if (!sessionId) return reply(req, res, 400, { ok: false, errors: ['Missing payment session.'] });
    const donation = await donations.recentDonationBySession(sessionId);
    if (!donation) return reply(req, res, 404, { ok: false, errors: ['We could not confirm this donation yet.'] });
    if (donation.status !== 'paid') return reply(req, res, 200, { ok: true, status: donation.status, celebration: false });

    // Mint the shareable referral token exactly once per donation.
    let token = null;
    const tk = await db.query(
      `SELECT token FROM donation_referrals WHERE created_by_donation_id = $1 ORDER BY referral_id LIMIT 1`,
      [donation.donation_id],
    );
    token = tk.rows[0] ? tk.rows[0].token : await donations.issueReferralToken(donation.donation_id);

    const celebrated = await donations.markCelebrationViewed(donation.donation_id);
    const host = `${req.protocol}://${req.get('host')}`;
    return reply(req, res, 200, {
      ok: true, status: donation.status, celebration: celebrated,
      amountCents: donation.amount_cents,
      referralUrl: token ? `${host}/donate?ref=${encodeURIComponent(token)}` : null,
      token,
    });
  } catch (err) { next(err); }
});

// Record a referral visit when a visitor lands on /donate?ref=<token>.
router.get('/donations/visit', async (req, res, next) => {
  try {
    const token = String(req.query.ref || '').slice(0, 40);
    if (token) await donations.recordReferralVisit(token);
    res.sendStatus(204);
  } catch (err) { next(err); }
});

// Record a donor sharing action (facebook/instagram/x/copylink). A click is a
// *sharing action initiated*, not proof a post was published.
const SHARE_PLATFORMS = new Set(['facebook', 'instagram', 'x', 'copylink']);
router.get('/donations/share', async (req, res, next) => {
  try {
    const platform = String(req.query.platform || '').toLowerCase();
    const token = String(req.query.ref || '').slice(0, 40);
    if (SHARE_PLATFORMS.has(platform) && token) {
      await db.query(
        `INSERT INTO share_actions (referral_id, platform, created_at)
         SELECT referral_id, $2, NOW() FROM donation_referrals WHERE token = $1`,
        [token, platform],
      );
    }
    res.sendStatus(204);
  } catch (err) { next(err); }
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
