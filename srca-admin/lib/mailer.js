// Email: every message is first written to email_outbox (so staff can see what
// went out, or would have), then sent with Amazon SES if it is configured.
//
// Configure on AWS with environment properties:
//   MAIL_FROM  e.g. "SRCA <hello@srca.org>"  (an SES-verified address on SRCA's
//              domain, with SPF, DKIM and DMARC set up so mail isn't marked spam)
//   AWS_REGION the SES region
// The server's instance role needs ses:SendEmail. Without MAIL_FROM, messages
// stay in the outbox with status "not_configured" and nothing is sent.

const { query, transaction } = require('./db');

const FROM = process.env.MAIL_FROM || null;
const allowedRecipients = new Set((process.env.PROTOTYPE_MAIL_RECIPIENTS || '')
  .split(',').map(address => address.trim().toLowerCase()).filter(Boolean));
let ses;

async function deliver(to, subject, body) {
  const { SESv2Client, SendEmailCommand } = require('@aws-sdk/client-sesv2');
  ses = ses || new SESv2Client({ region: process.env.AWS_REGION });
  await ses.send(new SendEmailCommand({
    FromEmailAddress: FROM,
    Destination: { ToAddresses: [to] },
    Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: body, Charset: 'UTF-8' } } } },
  }));
}

/**
 * Record and (if configured) send an email. Never throws for delivery
 * problems: they are recorded on the outbox row instead, so a mail outage
 * can't lose an inquiry or block a staff action.
 */
async function send({ kind, to, subject, body, inquiryId = null, userId = null, storedSubject = subject, storedBody = body, staffSignIn = false, publicTransactional = false }) {
  // storedSubject/storedBody: what the outbox keeps, when the real email holds
  // something staff shouldn't be able to read later (a sign-in code).
  const allowed = staffSignIn || (kind === 'other' && publicTransactional) || allowedRecipients.has(String(to).trim().toLowerCase());
  const params = [kind, to, storedSubject, storedBody, inquiryId, userId, FROM && allowed ? 'queued' : 'not_configured'];
  const insert = `INSERT INTO email_outbox (kind, to_address, subject, body, inquiry_id, created_by, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING email_id`;
  const automatic = inquiryId != null && (kind === 'autoreply' || kind === 'notify');
  // Serialize outbox claims for the same inquiry before calling SES.
  const inserted = automatic ? await transaction(async client => {
    const inquiry = await client.query('SELECT inquiry_id FROM inquiries WHERE inquiry_id = $1 FOR NO KEY UPDATE', [inquiryId]);
    if (!inquiry.rows.length) return null;
    const existing = await client.query(
      'SELECT email_id FROM email_outbox WHERE inquiry_id = $1 AND kind = $2 AND lower(to_address) = lower($3) LIMIT 1',
      [inquiryId, kind, to],
    );
    return existing.rows.length ? { duplicateId: existing.rows[0].email_id } : client.query(insert, params);
  }) : await query(insert, params);
  if (!inserted) return { status: 'no_database' };
  if (inserted.duplicateId) return { id: inserted.duplicateId, status: 'duplicate' };
  const id = inserted.rows[0].email_id;
  if (!FROM) return { id, status: 'not_configured' };
  if (!allowed) return { id, status: 'blocked' };
  try {
    await deliver(to, subject, body);
  } catch (err) {
    await query(`UPDATE email_outbox SET status = 'failed', error = $2 WHERE email_id = $1`, [id, String(err.message).slice(0, 500)]);
    console.error(`[mail] Outbox email ${id}: SES send failed (${err.code || err.name || 'Error'})`);
    return { id, status: 'failed' };
  }
  await query(`UPDATE email_outbox SET status = 'sent', sent_at = NOW() WHERE email_id = $1`, [id]);
  return { id, status: 'sent' };
}

module.exports = { send, configured: Boolean(FROM), prototypeDeliveryEnabled: allowedRecipients.size > 0 };
