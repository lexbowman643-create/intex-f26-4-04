const express = require('express');
const catalog = require('../lib/catalog');
const users = require('../lib/users');
const audit = require('../lib/audit');
const { can } = require('../lib/permissions');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, takeFlash, flash } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('businesses.view'), takeFlash);

router.get('/', async (req, res, next) => {
  try {
    const activeOnly = req.query.status === 'active';
    const manage = can(req.user, 'businesses.manage');
    const [businesses, pillars] = await Promise.all([catalog.businesses(req.user, activeOnly), users.listPillars()]);
    res.render('businesses', { title: 'Businesses', businesses, pillars, activeOnly, manage });
  } catch (err) { next(err); }
});

router.post('/:id', requirePermission('businesses.manage'), requireDatabase, async (req, res, next) => {
  try {
    const id = req.params.id === 'new' ? null : Number(req.params.id);
    if (id !== null && (!Number.isInteger(id) || id < 1 || id > 2147483647)) return res.sendStatus(404);
    const result = await catalog.saveBusiness(id, req.body).catch(err => {
      if (err.code === '23505') return { error: 'That name is already used.' };
      if (['22007', '22008'].includes(err.code)) return { error: 'Enter a valid start date.' };
      throw err;
    });
    if (result.error) flash(req, 'error', result.error);
    else {
      await audit.record(req, id ? 'business.update' : 'business.create', { type: 'business', id: id || req.body.name });
      flash(req, 'success', 'Business saved.');
    }
    res.redirect('/admin/businesses');
  } catch (err) { next(err); }
});

module.exports = router;
