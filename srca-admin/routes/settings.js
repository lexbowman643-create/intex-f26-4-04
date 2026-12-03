// Settings (admin only): email text, AI switch and connected services.

const express = require('express');
const settings = require('../lib/settings');
const ai = require('../lib/ai');
const mailer = require('../lib/mailer');
const audit = require('../lib/audit');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('settings.manage'), requireDatabase, takeFlash);

router.get('/', async (req, res, next) => {
  try {
    const values = await settings.all();
    res.render('settings', {
      title: 'Settings', values,
      status: { payments: require('../lib/stripe').ready ? 'Connected' : 'Checkout unavailable', aiKey: Boolean(ai.provider()), aiName: ai.PROVIDER_LABELS[ai.provider()], aiModel: ai.MODEL, mail: mailer.configured },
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

module.exports = router;
