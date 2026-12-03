// Two-step sign-in by email: after the password, we email a
// 6-digit code and the person types it in. Only the session holds the code,
// and only as a salted hash: it isn't in the database or the email outbox.
//
// Rules: a code works once, for 10 minutes. Five wrong codes end the sign-in
// (back to the password). A new code can be sent every 30 seconds, at most
// 5 times per sign-in.
//
// Without email set up (no MAIL_FROM), local and test servers print the code
// in the server log so the team can still sign in. A production server never
// prints it: sign-in stops with a clear message instead.

const crypto = require('crypto');
const mailer = require('./mailer');

const CODE_MINUTES = 10;
const RESEND_SECONDS = 30;
const MAX_SENDS = 5;
const production = process.env.NODE_ENV === 'production';

const hash = (salt, code) => crypto.createHash('sha256').update(`${salt}:${code}`).digest();

/** "ca•••@gmail.com", so people can tell which inbox to check. */
function maskEmail(email) {
  const [name, domain] = String(email).split('@');
  return `${name.slice(0, Math.min(2, name.length))}•••@${domain}`;
}

/**
 * Make a new code for `user`, keep its hash in the session and email it.
 * Returns { ok: true } or { ok: false, reason: 'wait' | 'limit' | 'mail' }.
 */
async function issue(req, user) {
  const previous = req.session.emailCode;
  if (previous && previous.userId === user.id) {
    if (Date.now() - previous.sentAt < RESEND_SECONDS * 1000) return { ok: false, reason: 'wait' };
    if (previous.sends >= MAX_SENDS) return { ok: false, reason: 'limit' };
  }
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const salt = crypto.randomBytes(16).toString('hex');
  req.session.emailCode = {
    userId: user.id,
    salt,
    hash: hash(salt, code).toString('hex'),
    expires: Date.now() + CODE_MINUTES * 60 * 1000,
    sentAt: Date.now(),
    sends: previous && previous.userId === user.id ? previous.sends + 1 : 1,
  };
  const body = (shown) =>
    `Hi ${user.name || 'there'},\n\nYour SRCA Staff sign-in code is:\n\n    ${shown}\n\nIt works for ${CODE_MINUTES} minutes. ` +
    `If you didn't just try to sign in, ignore this email and tell an SRCA admin: someone may know your password.\n\nSolomon Rise & Care Association`;
  const result = await mailer.send({
    kind: 'other',
    staffSignIn: true,
    to: user.email,
    subject: `${code} is your SRCA Staff sign-in code`,
    body: body(code),
    // What the outbox keeps: the email without the code.
    storedSubject: 'SRCA Staff sign-in code',
    storedBody: body('(code hidden)'),
    userId: user.id,
  });
  if (result.status === 'sent') return { ok: true };
  if (!production && result.status !== 'failed') {
    console.log(`[sign-in] Email isn't set up, so here is the code for ${user.email}: ${code}`);
    return { ok: true, logged: true };
  }
  console.error(`[sign-in] Couldn't email a sign-in code to user ${user.id} (${result.status}).`);
  delete req.session.emailCode;
  return { ok: false, reason: 'mail' };
}

/** 'ok', 'wrong', 'expired' or 'none'. A correct code is used up. */
function check(req, user, typed) {
  const pending = req.session.emailCode;
  if (!pending || pending.userId !== user.id) return 'none';
  if (Date.now() > pending.expires) return 'expired';
  const code = String(typed || '').replace(/\D/g, '');
  if (code.length !== 6) return 'wrong';
  const ok = crypto.timingSafeEqual(hash(pending.salt, code), Buffer.from(pending.hash, 'hex'));
  if (!ok) return 'wrong';
  delete req.session.emailCode;
  return 'ok';
}

module.exports = { issue, check, maskEmail, CODE_MINUTES, RESEND_SECONDS };
