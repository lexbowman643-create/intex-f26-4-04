// Site content: edit public page sections and News stories
// without a developer. Saving makes a draft; editors and admins publish.
// Field staff may draft stories only.

const express = require('express');
const content = require('../lib/content');
const audit = require('../lib/audit');
const users = require('../lib/users');
const entries = require('../lib/entries');
const { can } = require('../lib/permissions');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('content.draft'), requireDatabase, takeFlash);

const storiesOnly = user => !can(user, 'content.publish');
const allowedType = (user, type) => !storiesOnly(user) || type === 'story';

function readForm(body) {
  return {
    type: body.type,
    slug: field(body.slug, 80).toLowerCase(),
    title: field(body.title, 160),
    summary: field(body.summary, 400),
    body: field(body.body, 50000),
    pillarId: ['1', '2', '3'].includes(body.pillarId) ? Number(body.pillarId) : null,
    businessId: /^\d+$/.test(body.businessId || '') ? Number(body.businessId) : null,
    consentPerson: field(body.consentPerson, 120),
    consentGuardian: field(body.consentGuardian, 120),
    consentDate: /^\d{4}-\d{2}-\d{2}$/.test(body.consentDate || '') ? body.consentDate : '',
    isChild: body.isChild === 'on',
  };
}

async function loadItem(req, res, next) {
  try {
    const item = await content.getItem(Number(req.params.id));
    if (!item) return res.status(404).render('error', { title: 'Not found', message: 'That item doesn’t exist.' });
    if (!allowedType(req.user, item.item_type)) {
      return res.status(403).render('error', { title: 'Not available for your role', message: 'Staff accounts can work on stories only.' });
    }
    item.isImpactStat = item.item_type === 'page' && item.slug.startsWith('impact-stat-');
    if (item.item_type === 'page') item.section = await content.managedSection(item.slug);
    if (item.item_type !== 'story' && !item.section && !item.isImpactStat) {
      return res.status(404).render('error', { title: 'Not found', message: 'This item has no editable location on the public site.' });
    }
    req.item = item;
    if (item.item_type === 'story') {
      item.originalStory = await content.isOriginalStory(item.slug);
      item.canShowStory = await content.canShowStory(item);
    }
    next();
  } catch (err) {
    next(err);
  }
}

router.get('/', async (req, res, next) => {
  try {
    const type = content.TYPES[req.query.type] ? req.query.type : '';
    const items = await content.listItems({ type, onlyStories: storiesOnly(req.user) });
    res.render('content/list', { title: 'Site content', items, type, types: content.TYPES, storiesOnly: storiesOnly(req.user) });
  } catch (err) {
    next(err);
  }
});

async function renderNew(req, res, values, errors = []) {
  const businesses = await entries.listBusinesses(req.user);
  res.status(errors.length ? 400 : 200).render('content/new', {
    title: 'New story', values, errors,
    pillars: await users.listPillars(), businesses,
  });
}

router.get('/new', async (req, res, next) => {
  try {
    await renderNew(req, res, {});
  } catch (err) {
    next(err);
  }
});

router.post('/new', async (req, res, next) => {
  try {
    const input = readForm({ ...req.body, type: 'story' });
    const errors = content.itemProblems(input, true);
    if (req.body.type && req.body.type !== 'story') errors.push('Only News stories can be created here.');
    if (req.app.locals.isReservedNewsSlug(input.slug) || await content.managedSection(input.slug)) errors.push('That web address is reserved for existing site content. Choose another.');
    if (req.storyPhotoError) errors.push(req.storyPhotoError);
    if (!errors.length) {
      input.photo = req.storyPhoto;
      try {
        const id = await content.createItem(input, req.user);
        await audit.record(req, 'content.create', { type: 'content', id }, { itemType: input.type, slug: input.slug });
        flash(req, 'success', 'Draft saved. It isn’t on the public site until an editor publishes it.');
        return res.redirect(`/admin/content/${id}`);
      } catch (err) {
        if (err.code !== '23505') throw err; // unique slug
        errors.push('That web address is already used. Choose another.');
      }
    }
    await renderNew(req, res, input, errors);
  } catch (err) {
    next(err);
  }
});

router.get('/:id(\\d+)', loadItem, async (req, res, next) => {
  try {
    res.render('content/edit', { title: 'Edit content', item: req.item, types: content.TYPES, canPublish: can(req.user, 'content.publish'), canConsent: can(req.user, 'media.manage') });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', loadItem, async (req, res, next) => {
  try {
    const input = readForm({ ...req.body, type: req.item.item_type, slug: req.item.slug });
    if (req.item.section && !req.item.section.photo) input.summary = '';
    if (req.item.section?.figures) {
      const { historicalValues } = await import('../../srca-website/content.mjs');
      input.title = req.item.section.title;
      input.body = req.item.section.figures.map((_, index) => field(req.body['figure' + index], 50)).join('\n');
      if (!historicalValues(input.body)) {
        flash(req, 'error', 'Enter a whole number for every historical figure. A trailing + is optional.');
        return res.redirect(`/admin/content/${req.item.item_id}`);
      }
    }
    if (req.item.isImpactStat && (!input.title || !/^\d[\d,]*(?:\+)?$/.test(input.summary) || !input.body)) {
      flash(req, 'error', 'Enter a category, numerical value, and descriptive text.');
      return res.redirect(`/admin/content/${req.item.item_id}`);
    }
    if (!input.title || !input.body) {
      flash(req, 'error', 'A title and text are required.');
      return res.redirect(`/admin/content/${req.item.item_id}`);
    }
    if ((req.item.item_type === 'story' || req.item.section?.photo || req.item.isImpactStat) && req.storyPhotoError) {
      flash(req, 'error', req.storyPhotoError);
      return res.redirect(`/admin/content/${req.item.item_id}`);
    }
    if (req.item.item_type === 'story' || req.item.section?.photo || req.item.isImpactStat) input.photo = req.storyPhoto;
    const versionId = await content.saveDraft(req.item.item_id, input, req.user);
    await audit.record(req, 'content.draft', { type: 'content', id: req.item.item_id }, { versionId });
    // Editors can save and publish in one step.
    if (req.body.publishNow === '1' && can(req.user, 'content.publish') &&
        (req.item.item_type !== 'story' || req.item.canShowStory)) {
      await content.publish(req.item.item_id, versionId, req.user);
      await audit.record(req, 'content.publish', { type: 'content', id: req.item.item_id }, { versionId });
      flash(req, 'success', 'Saved and published.');
    } else {
      flash(req, 'success', 'Draft saved. The public site still shows the last published version.');
    }
    res.redirect(`/admin/content/${req.item.item_id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/versions/:versionId(\\d+)/publish', requirePermission('content.publish'), loadItem, async (req, res, next) => {
  try {
    if (req.item.item_type === 'story' && !req.item.canShowStory) {
      flash(req, 'error', 'Record active consent before publishing a story.');
      return res.redirect(`/admin/content/${req.item.item_id}`);
    }
    const ok = await content.publish(req.item.item_id, Number(req.params.versionId), req.user);
    if (ok) await audit.record(req, 'content.publish', { type: 'content', id: req.item.item_id }, { versionId: Number(req.params.versionId) });
    flash(req, ok ? 'success' : 'error', ok ? 'Published. This version is now on the public site.' : 'That version doesn’t exist.');
    res.redirect(`/admin/content/${req.item.item_id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/versions/:versionId(\\d+)/restore', loadItem, async (req, res, next) => {
  try {
    const versionId = await content.restore(req.item.item_id, Number(req.params.versionId), req.user);
    if (versionId) await audit.record(req, 'content.restore', { type: 'content', id: req.item.item_id }, { from: Number(req.params.versionId), newVersion: versionId });
    flash(req, 'success', 'That version was copied into a new draft. Publish it to make it live.');
    res.redirect(`/admin/content/${req.item.item_id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/unpublish', requirePermission('content.publish'), loadItem, async (req, res, next) => {
  try {
    if (req.item.section) {
      flash(req, 'error', 'To change a permanent page section, publish another version.');
      return res.redirect(`/admin/content/${req.item.item_id}`);
    }
    await content.unpublish(req.item.item_id);
    await audit.record(req, 'content.unpublish', { type: 'content', id: req.item.item_id });
    flash(req, 'success', 'Taken off the public site. Its history is kept.');
    res.redirect(`/admin/content/${req.item.item_id}`);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/consent', requirePermission('media.manage'), loadItem, async (req, res, next) => {
  try {
    const input = readForm(req.body);
    const problems = content.itemProblems({ ...input, slug: req.item.slug, title: 'x', body: 'x' }, true);
    if (problems.length) {
      flash(req, 'error', problems.join(' '));
      return res.redirect(`/admin/content/${req.item.item_id}#consent`);
    }
    await content.updateConsent(req.item.item_id, input);
    await audit.record(req, 'consent.update', { type: 'content', id: req.item.item_id }, { person: input.consentPerson });
    flash(req, 'success', 'Consent details saved.');
    res.redirect(`/admin/content/${req.item.item_id}#consent`);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
