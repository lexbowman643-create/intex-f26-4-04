// Photos & consent (editors and admins).

const express = require('express');
const media = require('../lib/media');
const content = require('../lib/content');
const audit = require('../lib/audit');
const { UUID } = require('../lib/entries');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash } = require('../lib/web');

const router = express.Router();
// 20 photo cards (about 35 KB each) keep the page under 750 KB even fully scrolled.
const PER_PAGE = 20;
router.use(requirePermission('media.manage'), requireDatabase, takeFlash);

router.get('/', async (req, res, next) => {
  try {
    const view = ['withdrawn', 'children'].includes(req.query.view) ? req.query.view : '';
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const [{ photos, total }, stories] = await Promise.all([media.listPhotos({ view, page, perPage: PER_PAGE }), media.listStories({ view })]);
    const pager = { page, pages: Math.max(1, Math.ceil(total / PER_PAGE)), total, link: n => `/admin/media?${new URLSearchParams({ ...(view ? { view } : {}), ...(n > 1 ? { page: n } : {}) })}` };
    res.render('media', { title: 'Photos & consent', photos, stories, view, pager });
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
