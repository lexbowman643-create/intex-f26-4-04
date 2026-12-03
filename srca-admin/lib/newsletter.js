// Newsletter: AI selects approved numeric source records. Every figure cites its source entry as [entry N] so a person can
// check it; a Manager or Admin edits and approves; an Admin sends it to the
// contacts who opted in on the inquiry form. Citations are removed and an
// unsubscribe link is added to each email.

const crypto = require('crypto');
const { query } = require('./db');
const ai = require('./ai');
const mailer = require('./mailer');
const { EMAIL } = require('./web');

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);

// A service report may be pillar-only. A business snapshot needs an active
// business. This same rule is used for drafting and citation validation.
const eligibleSource = `e.review_status = 'approved' AND (
  (e.entry_type = 'people_served' AND e.people_served IS NOT NULL)
  OR (e.entry_type = 'business_metrics' AND b.is_active))`;

/** The material an issue is written from. */
async function sources(start, end) {
  const entries = await query(
    `SELECT e.entry_id AS id, e.employees, e.hours_worked::float AS "hoursWorked", e.people_served AS "peopleServed", e.entry_type AS "entryType"
     FROM field_entries e LEFT JOIN businesses b ON b.business_id = e.business_id
     WHERE ${eligibleSource}
       AND e.entry_date BETWEEN $1::date AND $2::date ORDER BY e.entry_date, e.entry_id`, [start, end]);
  return { entries: entries.rows, stories: [] };
}

function periodLabel(start, end) {
  const f = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  return f(start) === f(end) ? f(start) : `${f(start)} to ${f(end)}`;
}

/** Write a draft. Returns null when there's nothing approved to write about. */
async function draft(start, end, user) {
  const material = await sources(start, end);
  if (!material.entries.length && !material.stories.length) return null;
  const out = await ai.newsletterDraft({ periodLabel: periodLabel(start, end), ...material });
  const result = await query(
    `INSERT INTO newsletter_issues (period_start, period_end, title, body, ai_source, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING issue_id`,
    [start, end, text(out.title, 160), text(out.body, 20000), out.source, user.id],
  );
  return { id: result.rows[0].issue_id, source: out.source, entries: material.entries.length, stories: material.stories.length };
}

const ISSUE = `SELECT n.*, to_char(n.period_start, 'YYYY-MM-DD') AS start, to_char(n.period_end, 'YYYY-MM-DD') AS "end",
       c.full_name AS created_by_name, a.full_name AS approved_by_name, s.full_name AS sent_by_name,
       (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.issue_id = n.issue_id AND d.status = 'sent')::int AS delivered,
       (SELECT COUNT(*) FROM newsletter_deliveries d WHERE d.issue_id = n.issue_id AND d.status <> 'sent')::int AS undelivered
  FROM newsletter_issues n JOIN staff_users c ON c.user_id = n.created_by
  LEFT JOIN staff_users a ON a.user_id = n.approved_by LEFT JOIN staff_users s ON s.user_id = n.sent_by`;

async function list() {
  return (await query(`${ISSUE} ORDER BY n.created_at DESC LIMIT 100`)).rows;
}

async function get(id) {
  return (await query(`${ISSUE} WHERE n.issue_id = $1`, [id])).rows[0] || null;
}

/** Cited entries that don't exist or aren't approved (so can't be used). */
async function badCitations(body) {
  const ids = [...new Set([...String(body).matchAll(/\[entry (\d+)\]/g)].map(m => Number(m[1])))];
  if (!ids.length) return { ids, bad: [] };
  const result = await query(`SELECT e.entry_id FROM field_entries e LEFT JOIN businesses b ON b.business_id=e.business_id WHERE e.entry_id = ANY($1) AND ${eligibleSource}`, [ids]);
  const ok = new Set(result.rows.map(r => r.entry_id));
  return { ids, bad: ids.filter(id => !ok.has(id)) };
}

async function save(id, title, body) {
  const result = await query(`UPDATE newsletter_issues SET title = $2, body = $3 WHERE issue_id = $1 AND status = 'draft' RETURNING issue_id`, [id, title, body]);
  return result.rows.length > 0;
}

async function approve(id, userId) {
  const result = await query(
    `UPDATE newsletter_issues SET status = 'approved', approved_by = $2, approved_at = NOW() WHERE issue_id = $1 AND status = 'draft' RETURNING issue_id`,
    [id, userId],
  );
  return result.rows.length > 0;
}

/** Back to draft, only if nothing has been sent yet. */
async function reopen(id) {
  const result = await query(
    `UPDATE newsletter_issues SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE issue_id = $1 AND status = 'approved' RETURNING issue_id`,
    [id],
  );
  return result.rows.length > 0;
}

async function remove(id) {
  const result = await query(`DELETE FROM newsletter_issues WHERE issue_id = $1 AND status = 'draft' RETURNING issue_id`, [id]);
  return result.rows.length > 0;
}

// ── Subscribers and unsubscribing ───────────────────────────────────────────

async function subscriberCount() {
  return (await query('SELECT COUNT(*)::int AS n FROM contacts WHERE newsletter_opt_in AND archived_at IS NULL')).rows[0].n;
}

const SECRET = process.env.SESSION_SECRET || 'local-newsletter-secret';
/** A token for the unsubscribe link, so nobody can unsubscribe someone else. */
function unsubscribeToken(contactId) {
  return crypto.createHmac('sha256', SECRET).update(`newsletter-unsubscribe:${contactId}`).digest('base64url').slice(0, 32);
}
function tokenOk(contactId, token) {
  const expected = Buffer.from(unsubscribeToken(contactId));
  const given = Buffer.from(String(token || ''));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}

async function unsubscribe(contactId) {
  const result = await query(
    `UPDATE contacts SET newsletter_opt_in = FALSE, newsletter_unsubscribed_at = NOW(),
       newsletter_confirmation_token_hash = NULL, newsletter_confirmation_expires_at = NULL, updated_at = NOW()
     WHERE contact_id = $1 RETURNING email`,
    [contactId],
  );
  return result.rows[0] || null;
}

const tokenHash = token => crypto.createHash('sha256').update(token).digest('hex');

/** Add a public signup to the same CRM audience used by approved newsletters. */
async function subscribe(value, publicOrigin) {
  const email = text(value, 254).toLowerCase();
  if (!EMAIL.test(email)) return { status: 'invalid' };
  const confirmationToken = crypto.randomBytes(32).toString('base64url');
  const saved = await query(`INSERT INTO contacts
      (contact_type, full_name, email, newsletter_opt_in, newsletter_consent_at,
       newsletter_confirmation_token_hash, newsletter_confirmation_expires_at)
    VALUES ('other', 'Newsletter subscriber', $1, FALSE, NOW(), $2, NOW() + INTERVAL '48 hours')
    ON CONFLICT (email) DO UPDATE SET newsletter_opt_in = FALSE, newsletter_consent_at = NOW(),
      newsletter_confirmed_at = NULL, newsletter_confirmation_token_hash = EXCLUDED.newsletter_confirmation_token_hash,
      newsletter_confirmation_expires_at = EXCLUDED.newsletter_confirmation_expires_at,
      newsletter_unsubscribed_at = NULL, archived_at = NULL, updated_at = NOW()
    WHERE contacts.newsletter_opt_in = FALSE AND
      (contacts.newsletter_confirmation_token_hash IS NULL OR contacts.newsletter_confirmation_expires_at <= NOW() OR contacts.newsletter_unsubscribed_at IS NOT NULL)
    RETURNING contact_id`, [email, tokenHash(confirmationToken)]);
  if (!saved.rowCount) {
    const current = await query(`SELECT newsletter_opt_in,
        newsletter_confirmation_token_hash IS NOT NULL AND newsletter_confirmation_expires_at > NOW() AS pending
      FROM contacts WHERE email = $1`, [email]);
    if (current.rows[0]?.newsletter_opt_in) return { status: 'already_subscribed' };
    if (current.rows[0]?.pending) return { status: 'pending' };
    return { status: 'unavailable' };
  }
  const contactId = saved.rows[0].contact_id;
  const link = `${publicOrigin}/api/public/newsletter/confirm?token=${encodeURIComponent(confirmationToken)}`;
  const message = {
    kind: 'other', to: email, subject: 'Confirm your SRCA email updates',
    body: `Please confirm that you want to receive occasional email updates from Solomon Rise & Care Association. This link expires in 48 hours:\n\n${link}\n\nIf you didn’t request updates, you can ignore this email.`,
    storedSubject: 'Newsletter subscription confirmation',
    storedBody: 'Confirmation link withheld from the email outbox.',
    publicTransactional: true,
  };
  let delivery;
  try { delivery = await mailer.send(message); }
  catch (error) {
    await query('UPDATE contacts SET newsletter_confirmation_expires_at = NOW() WHERE contact_id = $1 AND newsletter_opt_in = FALSE', [contactId]);
    throw error;
  }
  if (delivery.status !== 'sent') {
    await query('UPDATE contacts SET newsletter_confirmation_expires_at = NOW() WHERE contact_id = $1 AND newsletter_opt_in = FALSE', [contactId]);
    return { status: 'email_unavailable' };
  }
  return { status: 'created' };
}

/** Confirm once, only while the email token is current. */
async function confirmSubscription(rawToken) {
  if (typeof rawToken !== 'string' || !/^[A-Za-z0-9_-]{40,60}$/.test(rawToken)) return null;
  const result = await query(`UPDATE contacts SET newsletter_opt_in = TRUE, newsletter_confirmed_at = NOW(),
      newsletter_confirmation_token_hash = NULL, newsletter_confirmation_expires_at = NULL,
      newsletter_unsubscribed_at = NULL, updated_at = NOW()
    WHERE newsletter_confirmation_token_hash = $1 AND newsletter_confirmation_expires_at > NOW()
      AND newsletter_opt_in = FALSE RETURNING contact_id`, [tokenHash(rawToken)]);
  return result.rows[0]?.contact_id || null;
}

async function listSubscribers() {
  const result = await query(`SELECT contact_id, email, newsletter_consent_at AS consent_at,
      newsletter_confirmed_at AS confirmed_at, newsletter_unsubscribed_at AS unsubscribed_at,
      CASE WHEN newsletter_opt_in THEN 'confirmed'
           WHEN newsletter_confirmation_token_hash IS NOT NULL AND newsletter_confirmation_expires_at > NOW() THEN 'pending'
           WHEN newsletter_confirmation_token_hash IS NOT NULL THEN 'expired'
           ELSE 'unsubscribed' END AS status
    FROM contacts
    WHERE newsletter_opt_in OR newsletter_confirmation_token_hash IS NOT NULL OR newsletter_unsubscribed_at IS NOT NULL
    ORDER BY newsletter_consent_at DESC NULLS LAST, contact_id DESC`);
  return result.rows;
}

async function removeSubscriber(contactId) {
  const result = await query(`UPDATE contacts SET newsletter_opt_in = FALSE, newsletter_unsubscribed_at = NOW(),
      newsletter_confirmation_token_hash = NULL, newsletter_confirmation_expires_at = NULL, updated_at = NOW()
    WHERE contact_id = $1 AND (newsletter_opt_in OR newsletter_confirmation_token_hash IS NOT NULL)
    RETURNING contact_id`, [contactId]);
  return result.rows[0] || null;
}

// ── Sending ─────────────────────────────────────────────────────────────────

/** The email text: citations removed, unsubscribe line added. */
function emailBody(issue, unsubscribeUrl) {
  const clean = String(issue.body).replace(/\s*\[entry \d+\]/g, '').replace(/[ \t]+\n/g, '\n').trim();
  return `${clean}\n\nBYU INTEX Fall 2026 academic project. Field figures may include fictional sample records and do not establish independently verified charity outcomes.\n\n—\nYou’re receiving this because you asked for updates from Solomon Rise & Care Association.\nUnsubscribe: ${unsubscribeUrl}`;
}

/** Send a single copy to a staff member to check how it reads. */
async function sendTest(issue, user, publicOrigin) {
  return mailer.send({
    kind: 'other', to: user.email, subject: `[Test] ${issue.title}`, userId: user.id,
    body: emailBody(issue, `${publicOrigin}/api/public/newsletter/unsubscribe (example link)`),
  });
}

/**
 * Mark an approved issue as sending. Returns false if it isn't approved (or
 * someone else already started it), so it can never go out twice.
 */
async function startSending(id, userId) {
  const result = await query(
    `UPDATE newsletter_issues SET status = 'sending', sent_by = $2 WHERE issue_id = $1 AND status IN ('approved', 'sending') RETURNING issue_id`,
    [id, userId],
  );
  return result.rows.length > 0;
}

/**
 * Email every subscriber who hasn't had this issue yet, one at a time.
 * Safe to run again after an interruption: delivered contacts are skipped.
 */
async function deliver(id, userId, publicOrigin) {
  const issue = await get(id);
  if (!issue || issue.status !== 'sending') return { sent: 0, failed: 0 };
  const recipients = await query(
    `SELECT c.contact_id, c.email FROM contacts c
     WHERE c.newsletter_opt_in AND c.archived_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM newsletter_deliveries d WHERE d.issue_id = $1 AND d.contact_id = c.contact_id)
     ORDER BY c.contact_id`,
    [id],
  );
  let sent = 0;
  let failed = 0;
  for (const r of recipients.rows) {
    const url = `${publicOrigin}/api/public/newsletter/unsubscribe?c=${r.contact_id}&t=${unsubscribeToken(r.contact_id)}`;
    const result = await mailer.send({ kind: 'other', to: r.email, subject: issue.title, body: emailBody(issue, url), userId });
    const status = result.status === 'sent' ? 'sent' : ['not_configured', 'blocked'].includes(result.status) ? 'not_configured' : 'failed';
    await query(
      `INSERT INTO newsletter_deliveries (issue_id, contact_id, status) VALUES ($1, $2, $3) ON CONFLICT (issue_id, contact_id) DO NOTHING`,
      [id, r.contact_id, status],
    );
    if (status === 'sent') sent++;
    else failed++;
  }
  await query(`UPDATE newsletter_issues SET status = 'sent', sent_at = NOW() WHERE issue_id = $1 AND status = 'sending'`, [id]);
  return { sent, failed };
}

module.exports = {
  sources, periodLabel, draft, list, get, badCitations, save, approve, reopen, remove,
  subscriberCount, unsubscribeToken, tokenOk, unsubscribe, subscribe, confirmSubscription, listSubscribers, removeSubscriber, emailBody, sendTest, startSending, deliver,
};
