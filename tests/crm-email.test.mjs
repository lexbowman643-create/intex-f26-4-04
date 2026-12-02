import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../srca-admin/package.json', import.meta.url));
const db = require('./lib/db');
const { SESv2Client } = require('@aws-sdk/client-sesv2');

for (const status of ['sent', 'failed', 'not_configured']) {
  test(`CRM reply with email status ${status}`, async t => {
    const sender = process.env.MAIL_FROM;
    if (status === 'not_configured') delete process.env.MAIL_FROM;
    else process.env.MAIL_FROM = 'sender@example.test';
    t.after(() => {
      if (sender === undefined) delete process.env.MAIL_FROM;
      else process.env.MAIL_FROM = sender;
      delete require.cache[require.resolve('./lib/crm')];
      delete require.cache[require.resolve('./lib/mailer')];
    });

    const writes = [];
    t.mock.method(db, 'query', async (sql, params) => {
      if (sql.startsWith('SELECT c.*')) {
        return { rows: [{ contact_id: 1, email: 'recipient@example.test', status: 'New' }] };
      }
      if (sql.startsWith('SELECT i.*')) {
        return { rows: [{ inquiry_id: 2, draft_status: 'pending', received_at: new Date() }] };
      }
      if (sql.startsWith('SELECT')) return { rows: [] };
      writes.push({ sql, params });
      return { rows: [{ email_id: 3 }] };
    });
    const send = t.mock.method(SESv2Client.prototype, 'send', async () => {
      if (status === 'failed') throw new Error('SES rejected the message');
    });
    t.mock.method(console, 'error', () => {});

    const crm = require('./lib/crm');
    assert.deepEqual(await crm.sendReply(1, 2, 'Subject', 'Reply', { id: 4 }), { id: 3, status });
    assert.equal(writes[0].params.at(-1), status === 'not_configured' ? 'not_configured' : 'queued');
    assert.equal(send.mock.callCount(), status === 'not_configured' ? 0 : 1);
    if (status !== 'not_configured') assert.match(writes[1].sql, new RegExp(`status = '${status}'`));
    const crmWrites = writes.filter(({ sql }) => /^UPDATE (inquiries|contacts)/.test(sql));
    if (status === 'sent') {
      assert.equal(crmWrites.length, 3);
      assert.match(crmWrites[0].sql, /first_response_at.*COALESCE/s);
      assert.match(crmWrites[0].sql, /draft_status.*'sent'/s);
      assert.match(crmWrites[1].sql, /'Contacted'/);
      assert.match(crmWrites[2].sql, /owner_user_id/);
    } else {
      assert.deepEqual(crmWrites, []);
    }
  });
}
