// Settings (admin only): businesses and projects, email texts, AI switch.

const express = require('express');
const catalog = require('../lib/catalog');
const settings = require('../lib/settings');
const ai = require('../lib/ai');
const mailer = require('../lib/mailer');
const audit = require('../lib/audit');
const users = require('../lib/users');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('settings.manage'), requireDatabase, takeFlash);

router.get('/', async (req, res, next) => {
  try {
    const [businesses, projects, values, pillars] = await Promise.all([catalog.businesses(), catalog.projects(), settings.all(), users.listPillars()]);
    res.render('settings', {
      title: 'Settings', businesses, projects, values, pillars,
      status: { payments: (d => d.provider() === 'demo' ? 'Demo mode: Stripe not connected (set STRIPE_SECRET_ARN / STRIPE_SECRET_KEY and the webhook secret)' : d.testMode() ? 'Stripe connected in TEST mode' : 'Stripe connected: LIVE payments')(require('../lib/donations')), aiKey: Boolean(ai.provider()), aiName: ai.PROVIDER_LABELS[ai.provider()], aiModel: ai.MODEL, mail: mailer.configured, mailFrom: process.env.MAIL_FROM || null },
    });
  } catch (err) {
    next(err);
  }
});

router.post('/general', async (req, res, next) => {
  try {
    const subject = field(req.body.autoreply_subject, 200);
    const body = field(req.body.autoreply_body, 5000);
    if (!subject || !body) {
      flash(req, 'error', 'The auto-reply needs a subject and a message.');
      return res.redirect('/admin/settings');
    }
    await settings.set('autoreply_subject', subject, req.user.id);
    await settings.set('autoreply_body', body, req.user.id);
    await settings.set('ai_enabled', req.body.ai_enabled === 'on' ? 'on' : 'off', req.user.id);
    await audit.record(req, 'settings.update', { type: 'settings' }, { aiEnabled: req.body.ai_enabled === 'on' });
    flash(req, 'success', 'Settings saved.');
    res.redirect('/admin/settings');
  } catch (err) {
    next(err);
  }
});

for (const [kind, save] of [['businesses', catalog.saveBusiness], ['projects', catalog.saveProject]]) {
  router.post(`/${kind}/:id(\\d+|new)`, async (req, res, next) => {
    try {
      const id = req.params.id === 'new' ? null : Number(req.params.id);
      const result = await save(id, req.body).catch(err => (err.code === '23505' ? { error: 'That name is already used.' } : Promise.reject(err)));
      if (result.error) flash(req, 'error', result.error);
      else {
        await audit.record(req, `settings.${kind}${id ? 'Update' : 'Create'}`, { type: kind, id: id || field(req.body.name, 120) });
        flash(req, 'success', 'Saved.');
      }
      res.redirect(`/admin/settings#${kind}`);
    } catch (err) {
      next(err);
    }
  });
}

module.exports = router;
