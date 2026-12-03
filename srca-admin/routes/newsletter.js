// Newsletter (Managers and Admins draft and approve; Admins send).
// AI writes the draft from approved entries and published stories; nothing is
// sent until a person approves it and an Admin clicks Send.

const express = require('express');
const newsletter = require('../lib/newsletter');
const ai = require('../lib/ai');
const audit = require('../lib/audit');
const mailer = require('../lib/mailer');
const { origin } = require('../lib/origins');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('newsletter.draft'), requireDatabase, takeFlash);

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SOURCE = { gemini: 'AI (Gemini)', claude: 'AI (Claude)', rules: 'a template (AI not available)' };

function lastMonth() {
  const now = new Date();
  const iso = d => d.toLocaleDateString('en-CA');
  return { start: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)), end: iso(new Date(now.getFullYear(), now.getMonth(), 0)) };
}

router.get('/', async (req, res, next) => {
  try {
    const [issues, subscribers, aiLive] = await Promise.all([newsletter.list(), newsletter.subscriberCount(), ai.available()]);
    res.render('newsletter/list', { title: 'Newsletter', issues, subscribers, aiLive, period: lastMonth() });
  } catch (err) {
    next(err);
  }
});

router.get('/subscribers', requirePermission('newsletter.send'), async (req, res, next) => {
  try { res.render('newsletter/subscribers', { title: 'Newsletter subscribers', subscribers: await newsletter.listSubscribers() }); }
  catch (err) { next(err); }
});

router.get('/subscribers/export.csv', requirePermission('newsletter.send'), async (req, res, next) => {
  try {
    const rows = await newsletter.listSubscribers();
    const columns = ['email', 'status', 'consent_at', 'confirmed_at', 'unsubscribed_at'];
    const cell = value => {
      let text = value == null ? '' : value instanceof Date ? value.toISOString() : String(value);
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    const csv = [columns.join(','), ...rows.map(row => columns.map(column => cell(row[column])).join(','))].join('\r\n');
    await audit.record(req, 'newsletter.export', { type: 'newsletter_subscribers' }, { rows: rows.length });
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="srca-newsletter-subscribers-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.set('Cache-Control', 'no-store').send(`\uFEFF${csv}\r\n`);
  } catch (err) { next(err); }
});

router.post('/subscribers/:id(\\d+)/remove', requirePermission('newsletter.send'), async (req, res, next) => {
  try {
    const removed = await newsletter.removeSubscriber(Number(req.params.id));
    if (removed) await audit.record(req, 'newsletter.subscriberRemove', { type: 'contact', id: removed.contact_id });
    flash(req, removed ? 'success' : 'error', removed ? 'Removed from the newsletter audience.' : 'That contact is not a newsletter subscriber.');
    res.redirect('/admin/newsletter/subscribers');
  } catch (err) { next(err); }
});

router.post('/new', async (req, res, next) => {
  try {
    const { start, end } = req.body;
    if (!DATE.test(start || '') || !DATE.test(end || '') || end < start) {
      flash(req, 'error', 'Choose a start and end date (the end can’t be before the start).');
      return res.redirect('/admin/newsletter');
    }
    const made = await newsletter.draft(start, end, req.user);
    if (!made) {
      flash(req, 'error', 'There are no approved field entries or published stories in that period, so there’s nothing to write about yet.');
      return res.redirect('/admin/newsletter');
    }
    await audit.record(req, 'newsletter.draft', { type: 'newsletter_issue', id: made.id }, { source: made.source, entries: made.entries, stories: made.stories });
    flash(req, 'success', `Draft written by ${SOURCE[made.source]} from ${made.entries} approved ${made.entries === 1 ? 'entry' : 'entries'} and ${made.stories} ${made.stories === 1 ? 'story' : 'stories'}. Check every figure against its [entry] before approving.`);
    res.redirect(`/admin/newsletter/${made.id}`);
  } catch (err) {
    next(err);
  }
});

async function load(req, res, next) {
  try {
    req.issue = await newsletter.get(Number(req.params.id));
    if (!req.issue) return res.status(404).render('error', { title: 'Not found', message: 'That newsletter doesn’t exist.' });
    next();
  } catch (err) {
    next(err);
  }
}
const back = (req, res) => res.redirect(`/admin/newsletter/${req.issue.issue_id}`);

router.get('/:id(\\d+)', load, async (req, res, next) => {
  try {
    const [citations, subscribers] = await Promise.all([newsletter.badCitations(req.issue.body), newsletter.subscriberCount()]);
    res.render('newsletter/edit', { title: req.issue.title, issue: req.issue, citations, subscribers, source: SOURCE, mailReady: mailer.configured });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', load, async (req, res, next) => {
  try {
    const title = field(req.body.title, 160);
    const body = field(req.body.body, 20000);
    if (!title || !body) {
      flash(req, 'error', 'A subject line and text are required.');
      return back(req, res);
    }
    if (!(await newsletter.save(req.issue.issue_id, title, body))) {
      flash(req, 'error', 'Only drafts can be edited. Move it back to draft first.');
      return back(req, res);
    }
    await audit.record(req, 'newsletter.edit', { type: 'newsletter_issue', id: req.issue.issue_id });
    flash(req, 'success', 'Saved.');
    back(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/approve', load, async (req, res, next) => {
  try {
    const { ids, bad } = await newsletter.badCitations(req.issue.body);
    if (bad.length || !ids.length) {
      flash(req, 'error', bad.length
        ? `Fix the citations first: entry ${bad.join(', ')} isn’t an approved entry.`
        : 'Cite at least one approved entry, like [entry 12], so every figure can be checked. Citations are removed from the email.');
      return back(req, res);
    }
    if (await newsletter.approve(req.issue.issue_id, req.user.id)) {
      await audit.record(req, 'newsletter.approve', { type: 'newsletter_issue', id: req.issue.issue_id }, { source: req.issue.ai_source });
      flash(req, 'success', 'Approved. Send yourself a test, then an Admin can send it to subscribers.');
    }
    back(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/reopen', load, async (req, res, next) => {
  try {
    if (await newsletter.reopen(req.issue.issue_id)) await audit.record(req, 'newsletter.reopen', { type: 'newsletter_issue', id: req.issue.issue_id });
    back(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/delete', load, async (req, res, next) => {
  try {
    if (await newsletter.remove(req.issue.issue_id)) {
      await audit.record(req, 'newsletter.delete', { type: 'newsletter_issue', id: req.issue.issue_id });
      flash(req, 'success', 'Draft deleted.');
      return res.redirect('/admin/newsletter');
    }
    flash(req, 'error', 'Only drafts can be deleted.');
    back(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/test', load, async (req, res, next) => {
  try {
    const result = await newsletter.sendTest(req.issue, req.user, origin('public', req));
    flash(req, result.status === 'sent' ? 'success' : 'error', result.status === 'sent'
      ? `Test sent to ${req.user.email}.`
      : 'The test couldn’t be emailed (email isn’t set up or failed). It’s in the email outbox.');
    back(req, res);
  } catch (err) {
    next(err);
  }
});

// Admins only. Marks the issue as sending first, so it can't go out twice,
// then emails subscribers in the background and the page shows progress.
router.post('/:id(\\d+)/send', requirePermission('newsletter.send'), load, async (req, res, next) => {
  try {
    if (!['approved', 'sending'].includes(req.issue.status)) {
      flash(req, 'error', 'Only an approved newsletter can be sent.');
      return back(req, res);
    }
    if (!mailer.configured || !mailer.prototypeDeliveryEnabled) {
      flash(req, 'error', 'Newsletter delivery requires a configured sender and an approved prototype recipient.');
      return back(req, res);
    }
    const { ids, bad } = await newsletter.badCitations(req.issue.body);
    if (!ids.length || bad.length) {
      flash(req, 'error', 'One or more source reports are no longer eligible. Reopen the draft and review its citations.');
      return back(req, res);
    }
    if (!(await newsletter.startSending(req.issue.issue_id, req.user.id))) return back(req, res);
    await audit.record(req, 'newsletter.send', { type: 'newsletter_issue', id: req.issue.issue_id }, { subscribers: await newsletter.subscriberCount() });
    const publicOrigin = origin('public', req);
    newsletter.deliver(req.issue.issue_id, req.user.id, publicOrigin).catch(err => console.error(`[newsletter] Sending issue ${req.issue.issue_id} stopped: ${err.message}`));
    flash(req, 'success', 'Sending now. Refresh this page to see progress.');
    back(req, res);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
