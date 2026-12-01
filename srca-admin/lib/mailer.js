// Email: every message is first written to email_outbox (so staff can see what
// went out, or would have), then sent with Amazon SES if it is configured.
//
// Configure on AWS with environment properties:
//   MAIL_FROM  e.g. "SRCA <hello@srca.org>"  (an SES-verified address on SRCA's
//              domain, with SPF, DKIM and DMARC set up so mail isn't marked spam)
//   AWS_REGION the SES region
// The server's instance role needs ses:SendEmail. Without MAIL_FROM, messages
// stay in the outbox with status "not_configured" and nothing is sent.

const { query } = require('./db');

const FROM = process.env.MAIL_FROM || null;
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
async function send({ kind, to, subject, body, inquiryId = null, userId = null }) {
  const inserted = await query(
    `INSERT INTO email_outbox (kind, to_address, subject, body, inquiry_id, created_by, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING email_id`,
    [kind, to, subject, body, inquiryId, userId, FROM ? 'queued' : 'not_configured'],
  );
  if (!inserted) return { status: 'no_database' };
  const id = inserted.rows[0].email_id;
  if (!FROM) return { id, status: 'not_configured' };
  try {
    await deliver(to, subject, body);
    await query(`UPDATE email_outbox SET status = 'sent', sent_at = NOW() WHERE email_id = $1`, [id]);
    return { id, status: 'sent' };
  } catch (err) {
    await query(`UPDATE email_outbox SET status = 'failed', error = $2 WHERE email_id = $1`, [id, String(err.message).slice(0, 500)]);
    console.error(`[mail] Sending to ${to} failed: ${err.message}`);
    return { id, status: 'failed' };
  }
}

module.exports = { send, configured: Boolean(FROM) };
