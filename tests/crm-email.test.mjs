import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';

const require = createRequire(new URL('../srca-admin/package.json', import.meta.url));
const db = require('./lib/db');
const { SESv2Client } = require('@aws-sdk/client-sesv2');

for (const status of ['sent', 'failed', 'not_configured', 'blocked']) {
  test(`CRM reply with email status ${status}`, async t => {
    const sender = process.env.MAIL_FROM;
    const recipients = process.env.PROTOTYPE_MAIL_RECIPIENTS;
    process.env.PROTOTYPE_MAIL_RECIPIENTS = status === 'blocked' ? 'reviewer@example.test' : 'recipient@example.test';
    if (status === 'not_configured') delete process.env.MAIL_FROM;
    else process.env.MAIL_FROM = 'sender@example.test';
    t.after(() => {
      if (sender === undefined) delete process.env.MAIL_FROM;
      else process.env.MAIL_FROM = sender;
      if (recipients == null) delete process.env.PROTOTYPE_MAIL_RECIPIENTS;
      else process.env.PROTOTYPE_MAIL_RECIPIENTS = recipients;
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
    assert.equal(writes[0].params.at(-1), ['not_configured', 'blocked'].includes(status) ? 'not_configured' : 'queued');
    assert.equal(send.mock.callCount(), ['not_configured', 'blocked'].includes(status) ? 0 : 1);
    if (status === 'sent' || status === 'failed') assert.match(writes[1].sql, new RegExp(`status = '${status}'`));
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

const ai = require('./lib/ai');
const settings = require('./lib/settings');
const saved = { inquiryId: 42, contactId: 7, ownerId: null, repeat: false };
const inquiry = {
  name: 'Example Visitor', email: 'visitor@example.test', type: 'other',
  message: 'I would like to learn about your education programs.', interests: [],
};

for (const failure of ['none', 'classification', 'save category', 'generate draft', 'save draft', 'confirmation', 'first notification', 'spam', 'spam fallback']) {
  test(`Post-submission workflow: ${failure}`, async t => {
    const errors = t.mock.method(console, 'error', () => {});
    const info = t.mock.method(console, 'info', () => {});
    const writes = [];
    t.mock.method(db, 'query', async (sql, params) => {
      if (sql.includes('SELECT u.user_id')) return { rows: [{ id: 9, name: 'Staff', open: 0 }] };
      if (sql.includes('SELECT email')) return { rows: [{ email: 'one@example.test' }, { email: 'two@example.test' }] };
      if (sql.includes('SET ai_type')) {
        if (failure === 'save category') throw new Error('database error');
        writes.push({ kind: 'category', params });
      } else if (sql.includes('SET draft_subject')) {
        if (failure === 'save draft') throw new Error('database error');
        writes.push({ kind: 'draft', params });
      } else assert.fail('Unexpected query');
      return { rows: [] };
    });
    t.after(() => { delete require.cache[require.resolve('./lib/crm')]; });
    t.mock.method(settings, 'all', async () => ({ autoreply_subject: 'Thank you', autoreply_body: 'Hi {name}' }));
    t.mock.method(ai, 'triage', async () => {
      if (failure === 'classification' || failure === 'spam fallback') throw new Error('classification unavailable');
      return { type: 'other', spam: failure === 'spam', source: 'gemini' };
    });
    const draft = t.mock.method(ai, 'draftReply', async () => {
      if (failure === 'generate draft') throw new Error('draft unavailable');
      return { subject: 'Draft', body: 'Pending review', source: 'gemini' };
    });
    const mailer = require('./lib/mailer');
    const emails = [];
    t.mock.method(mailer, 'send', async mail => {
      emails.push(mail);
      if (failure === 'confirmation' && mail.kind === 'autoreply') throw new Error('outbox unavailable');
      if (failure === 'first notification' && mail.to === 'one@example.test') throw new Error('outbox unavailable');
      return { status: 'sent' };
    });
    const crm = require('./lib/crm');
    await crm.afterSubmission(saved, failure === 'spam fallback' ? { ...inquiry, message: 'casino promotion offer' } : inquiry);

    if (failure.startsWith('spam')) {
      assert.equal(writes[0].params[4], true);
      assert.equal(emails.length, 0);
      assert.equal(draft.mock.callCount(), 0);
      assert.match(info.mock.calls[0].arguments[0], /42.*skipped.*spam/);
    } else {
      assert.deepEqual(emails.map(({ kind, to }) => [kind, to]).sort(), [
        ['autoreply', 'visitor@example.test'], ['notify', 'one@example.test'], ['notify', 'two@example.test'],
      ]);
      assert.equal(emails.find(mail => mail.kind === 'autoreply').body, 'Hi Example');
      assert.ok(emails.every(mail => mail.inquiryId === 42));
      assert.equal(writes.some(write => write.kind === 'draft'), !['generate draft', 'save draft'].includes(failure));
      if (failure === 'classification') assert.equal(writes[0].params[6], 'rules');
      if (failure !== 'none') assert.match(errors.mock.calls[0].arguments[0], /Inquiry 42: .*failed/);
    }
  });
}

test('Automatic emails claim the outbox once per inquiry, kind and recipient', async t => {
  const sender = process.env.MAIL_FROM;
  const recipients = process.env.PROTOTYPE_MAIL_RECIPIENTS;
  process.env.MAIL_FROM = 'sender@example.test';
  process.env.PROTOTYPE_MAIL_RECIPIENTS = 'visitor@example.test,staff@example.test,second@example.test';
  t.after(() => {
    if (recipients == null) delete process.env.PROTOTYPE_MAIL_RECIPIENTS;
    else process.env.PROTOTYPE_MAIL_RECIPIENTS = recipients;
    if (sender === undefined) delete process.env.MAIL_FROM;
    else process.env.MAIL_FROM = sender;
    delete require.cache[require.resolve('./lib/mailer')];
  });

  const outbox = new Map();
  let pending = Promise.resolve();
  t.mock.method(db, 'transaction', work => {
    const result = pending.then(() => work({
      async query(sql, params) {
        if (sql.includes('FOR NO KEY UPDATE')) return { rows: [{ inquiry_id: 42 }] };
        if (sql.startsWith('SELECT email_id')) {
          const existing = outbox.get(params.map(value => String(value).toLowerCase()).join('|'));
          return { rows: existing ? [{ email_id: existing }] : [] };
        }
        assert.match(sql, /^INSERT INTO email_outbox/);
        const [kind, to, , , id] = params;
        const emailId = outbox.size + 1;
        outbox.set([id, kind, to.toLowerCase()].join('|'), emailId);
        return { rows: [{ email_id: emailId }] };
      },
    }));
    pending = result;
    return result;
  });
  t.mock.method(db, 'query', async sql => assert.match(sql, /status = 'sent'/));
  const sent = t.mock.method(SESv2Client.prototype, 'send', async () => {});
  delete require.cache[require.resolve('./lib/mailer')];
  const mailer = require('./lib/mailer');
  const message = { kind: 'autoreply', to: 'visitor@example.test', subject: 'Thank you', body: 'Hello', inquiryId: 42 };

  const outcomes = await Promise.all([mailer.send(message), mailer.send({ ...message, to: message.to.toUpperCase() })]);
  assert.deepEqual(outcomes, [{ id: 1, status: 'sent' }, { id: 1, status: 'duplicate' }]);
  assert.equal((await mailer.send({ ...message, kind: 'notify' })).status, 'sent');
  assert.equal((await mailer.send({ ...message, inquiryId: 43 })).status, 'sent');
  assert.equal(sent.mock.callCount(), 3);
});
