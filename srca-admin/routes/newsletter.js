// Donor updates: AI drafts from approved field entries; people approve.

const express = require('express');
const newsletter = require('../lib/newsletter');
const ai = require('../lib/ai');
const audit = require('../lib/audit');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('newsletter.draft'), requireDatabase, takeFlash);

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function lastMonth() {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const end = new Date(now.getFullYear(), now.getMonth(), 0);
  const iso = d => d.toLocaleDateString('en-CA');
  return { start: iso(start), end: iso(end) };
}

router.get('/', async (req, res, next) => {
  try {
    res.render('newsletter/list', { title: 'Donor updates', updates: await newsletter.list(), period: lastMonth(), aiLive: await ai.available() });
  } catch (err) {
    next(err);
  }
});

router.post('/new', async (req, res, next) => {
  try {
    const { start, end } = req.body;
    if (!DATE.test(start || '') || !DATE.test(end || '') || end < start) {
      flash(req, 'error', 'Choose a valid period.');
      return res.redirect('/admin/newsletter');
    }
    const made = await newsletter.draft(start, end, req.user);
    if (!made) {
      flash(req, 'error', 'There are no approved field entries in that period, so there’s nothing to write about yet.');
      return res.redirect('/admin/newsletter');
    }
    await audit.record(req, 'newsletter.draft', { type: 'donor_update', id: made.id }, { source: made.source, entries: made.entries });
    flash(req, 'success', `Draft written ${made.source === 'claude' ? 'by AI (Claude)' : 'from a template (AI not available)'} from ${made.entries} approved ${made.entries === 1 ? 'entry' : 'entries'}. Check every figure before approving.`);
    res.redirect(`/admin/newsletter/${made.id}`);
  } catch (err) {
    next(err);
  }
});

async function load(req, res, next) {
  try {
    req.update = await newsletter.get(Number(req.params.id));
    if (!req.update) return res.status(404).render('error', { title: 'Not found', message: 'That update doesn’t exist.' });
    next();
  } catch (err) {
    next(err);
  }
}

router.get('/:id(\\d+)', load, async (req, res, next) => {
  try {
    const citations = await newsletter.badCitations(req.update.body);
    res.render('newsletter/edit', { title: req.update.title, update: req.update, citations });
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)/download', load, (req, res) => {
  const body = `${req.update.title}\n\n${req.update.body.replace(/\s*\[entry \d+\]/g, '')}\n`;
  res.set('Content-Disposition', `attachment; filename="srca-update-${req.update.period_start.toISOString ? req.update.period_start.toISOString().slice(0, 10) : req.update.period_start}.txt"`);
  res.type('text/plain; charset=utf-8').send(body);
});

router.post('/:id(\\d+)', load, async (req, res, next) => {
  try {
    if (req.update.status !== 'draft') return res.redirect(`/admin/newsletter/${req.update.update_id}`);
    const title = field(req.body.title, 160);
    const body = field(req.body.body, 20000);
    if (!title || !body) {
      flash(req, 'error', 'A title and text are required.');
      return res.redirect(`/admin/newsletter/${req.update.update_id}`);
    }
    await newsletter.save(req.update.update_id, title, body);
    await audit.record(req, 'newsletter.edit', { type: 'donor_update', id: req.update.update_id });
    flash(req, 'success', 'Saved.');
    res.redirect(`/admin/newsletter/${req.update.update_id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/approve', load, async (req, res, next) => {
  try {
    const { ids, bad } = await newsletter.badCitations(req.update.body);
    if (bad.length || !ids.length) {
      flash(req, 'error', bad.length ? `Fix the citations first: entry ${bad.join(', ')} isn’t an approved entry.` : 'Every figure must cite its source entry, like [entry 12].');
      return res.redirect(`/admin/newsletter/${req.update.update_id}`);
    }
    await newsletter.approve(req.update.update_id, req.user.id);
    await audit.record(req, 'newsletter.approve', { type: 'donor_update', id: req.update.update_id }, { source: req.update.ai_source });
    flash(req, 'success', 'Approved. Download the text to send it to donors.');
    res.redirect(`/admin/newsletter/${req.update.update_id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/reopen', load, async (req, res, next) => {
  try {
    await newsletter.reopen(req.update.update_id);
    await audit.record(req, 'newsletter.reopen', { type: 'donor_update', id: req.update.update_id });
    res.redirect(`/admin/newsletter/${req.update.update_id}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
