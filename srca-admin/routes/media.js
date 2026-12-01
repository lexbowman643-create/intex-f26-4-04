// Photos & consent (editors and admins).

const express = require('express');
const media = require('../lib/media');
const content = require('../lib/content');
const audit = require('../lib/audit');
const { UUID } = require('../lib/entries');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('media.manage'), requireDatabase, takeFlash);

router.get('/', async (req, res, next) => {
  try {
    const view = ['withdrawn', 'children'].includes(req.query.view) ? req.query.view : '';
    const [photos, stories] = await Promise.all([media.listPhotos({ view }), media.listStories({ view })]);
    res.render('media', { title: 'Photos & consent', photos, stories, view });
  } catch (err) {
    next(err);
  }
});

router.post('/photos/:photoId/:action(withdraw|restore)', async (req, res, next) => {
  try {
    if (!UUID.test(req.params.photoId)) return res.sendStatus(404);
    const withdraw = req.params.action === 'withdraw';
    if (!(await media.setPhotoWithdrawn(req.params.photoId, withdraw, req.user.id))) return res.sendStatus(404);
    await audit.record(req, withdraw ? 'consent.withdrawPhoto' : 'consent.restorePhoto', { type: 'photo', id: req.params.photoId }, { reason: String(req.body.reason || '').slice(0, 300) });
    flash(req, 'success', withdraw ? 'Photo withdrawn. It no longer appears on the public site.' : 'Photo restored. It can appear on the public site again.');
    res.redirect(`/admin/media${req.body.view ? `?view=${encodeURIComponent(req.body.view)}` : ''}`);
  } catch (err) {
    next(err);
  }
});

router.post('/stories/:id(\\d+)/:action(withdraw|restore)', async (req, res, next) => {
  try {
    const withdraw = req.params.action === 'withdraw';
    await content.setWithdrawn(Number(req.params.id), withdraw, req.user);
    await audit.record(req, withdraw ? 'consent.withdrawStory' : 'consent.restoreStory', { type: 'content', id: req.params.id }, { reason: String(req.body.reason || '').slice(0, 300) });
    flash(req, 'success', withdraw ? 'Story withdrawn. It no longer appears on the public site.' : 'Story restored.');
    res.redirect(`/admin/media${req.body.view ? `?view=${encodeURIComponent(req.body.view)}` : ''}`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
