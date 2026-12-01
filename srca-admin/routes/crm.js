// Inquiries & contacts (the lite CRM). Editors and admins work records;
// CSV export and permanent deletion are admin-only (see routes/admin.js).

const express = require('express');
const crm = require('../lib/crm');
const ai = require('../lib/ai');
const audit = require('../lib/audit');
const users = require('../lib/users');
const { requirePermission } = require('../lib/middleware');
const { requireDatabase, flash, takeFlash, field } = require('../lib/web');

const router = express.Router();
router.use(requirePermission('crm.view'), requireDatabase, takeFlash);
const edit = requirePermission('crm.edit');

const contactId = req => Number(req.params.id);
const back = (res, id, hash = '') => res.redirect(`/admin/inquiries/${id}${hash}`);

router.get('/', async (req, res, next) => {
  try {
    const filters = {
      type: crm.TYPES.includes(req.query.type) ? req.query.type : '',
      status: crm.STATUSES.includes(req.query.status) ? req.query.status : '',
      pillar: ['1', '2', '3'].includes(req.query.pillar) ? req.query.pillar : '',
      owner: /^\d+$/.test(req.query.owner || '') ? req.query.owner : '',
      q: field(req.query.q, 80),
      view: ['spam', 'archived'].includes(req.query.view) ? req.query.view : '',
    };
    const [contacts, owners, pillars, accuracy] = await Promise.all([
      crm.listContacts({ ...filters, spam: filters.view === 'spam', archived: filters.view === 'archived' }),
      crm.owners(),
      users.listPillars(),
      crm.aiAccuracy(),
    ]);
    res.render('crm/list', { title: 'Inquiries & contacts', contacts, owners, pillars, filters, crm, accuracy, aiLive: await ai.available() });
  } catch (err) {
    next(err);
  }
});

async function showContact(req, res, extra = {}) {
  const contact = await crm.getContact(contactId(req));
  if (!contact) return res.status(404).render('error', { title: 'Not found', message: 'That contact doesn’t exist.' });
  const [owners, pillars] = await Promise.all([crm.owners(), users.listPillars()]);
  res.render('crm/contact', { title: contact.name, contact, owners, pillars, crm, draft: null, ...extra });
}

router.get('/:id(\\d+)', async (req, res, next) => {
  try {
    await showContact(req, res);
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)', edit, async (req, res, next) => {
  try {
    const pillarIds = [].concat(req.body.pillarIds || []);
    const result = await crm.updateContact(contactId(req), { ...req.body, pillarIds }, req.user);
    if (!result) return res.sendStatus(404);
    await audit.record(req, 'crm.contactUpdate', { type: 'contact', id: contactId(req) }, {
      status: req.body.status, ownerId: req.body.ownerId, type: req.body.type, aiOverridden: result.overrides,
    });
    flash(req, 'success', `Saved.${result.overrides.length ? ` Your change to the AI’s suggested ${result.overrides.join(' and ')} was logged for the accuracy report.` : ''}`);
    back(res, contactId(req));
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/notes', edit, async (req, res, next) => {
  try {
    const body = field(req.body.body, 5000);
    if (body) {
      await crm.addNote(contactId(req), body, req.user);
      await audit.record(req, 'crm.note', { type: 'contact', id: contactId(req) });
    }
    back(res, contactId(req), '#notes');
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/people', edit, async (req, res, next) => {
  try {
    if (field(req.body.name)) {
      await crm.addPerson(contactId(req), req.body);
      await audit.record(req, 'crm.personAdd', { type: 'contact', id: contactId(req) }, { name: field(req.body.name, 120) });
    }
    back(res, contactId(req), '#people');
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/people/:personId(\\d+)/delete', edit, async (req, res, next) => {
  try {
    await crm.removePerson(contactId(req), Number(req.params.personId));
    await audit.record(req, 'crm.personRemove', { type: 'contact', id: contactId(req) }, { personId: Number(req.params.personId) });
    back(res, contactId(req), '#people');
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/spam', edit, async (req, res, next) => {
  try {
    const spam = req.body.spam === 'true';
    await crm.setSpam(Number(req.params.inquiryId), spam, req.user);
    await audit.record(req, spam ? 'crm.markSpam' : 'crm.markNotSpam', { type: 'inquiry', id: req.params.inquiryId });
    flash(req, 'success', spam ? 'Marked as spam. It’s hidden from the main list.' : 'Marked as not spam.');
    back(res, contactId(req));
  } catch (err) {
    next(err);
  }
});

// AI draft: shown in the reply box for a person to edit. Nothing is sent.
router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/draft', edit, async (req, res, next) => {
  try {
    const contact = await crm.getContact(contactId(req));
    const inquiry = contact && contact.inquiries.find(i => i.inquiry_id === Number(req.params.inquiryId));
    if (!inquiry) return res.sendStatus(404);
    const draft = await ai.draftReply(contact, { type: contact.type, message: inquiry.message }, req.user.name);
    await audit.record(req, 'crm.aiDraft', { type: 'inquiry', id: inquiry.inquiry_id }, { source: draft.source });
    await showContact(req, res, { draft: { ...draft, inquiryId: inquiry.inquiry_id } });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/reply', edit, async (req, res, next) => {
  try {
    const subject = field(req.body.subject, 200);
    const body = field(req.body.body, 10000);
    if (!subject || !body) {
      flash(req, 'error', 'Write a subject and a message before sending.');
      return back(res, contactId(req));
    }
    const outcome = await crm.sendReply(contactId(req), req.params.inquiryId, subject, body, req.user);
    if (!outcome) return res.sendStatus(404);
    await audit.record(req, 'crm.reply', { type: 'inquiry', id: req.params.inquiryId }, { delivery: outcome.status, fromAiDraft: req.body.fromAi === '1' });
    flash(req, outcome.status === 'failed' ? 'error' : 'success', {
      sent: 'Reply sent.',
      not_configured: 'Reply saved in the outbox. Email sending isn’t set up on this server yet (MAIL_FROM), so it wasn’t delivered.',
      failed: 'The reply was saved but sending failed. See the outbox below.',
    }[outcome.status] || 'Reply saved.');
    back(res, contactId(req));
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/responded', edit, async (req, res, next) => {
  try {
    await crm.markResponded(contactId(req), Number(req.params.inquiryId));
    await audit.record(req, 'crm.markResponded', { type: 'inquiry', id: req.params.inquiryId });
    flash(req, 'success', 'Marked as answered.');
    back(res, contactId(req));
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/archive', edit, async (req, res, next) => {
  try {
    const archive = req.body.archive === 'true';
    await crm.setArchived(contactId(req), archive);
    await audit.record(req, archive ? 'crm.archive' : 'crm.unarchive', { type: 'contact', id: contactId(req) });
    flash(req, 'success', archive ? 'Archived. Find it under “Archived”.' : 'Restored from the archive.');
    back(res, contactId(req));
  } catch (err) {
    next(err);
  }
});

// Permanent deletion (e.g. a privacy request). Admin only, with confirmation.
router.post('/:id(\\d+)/delete', requirePermission('records.hardDelete'), async (req, res, next) => {
  try {
    const contact = await crm.getContact(contactId(req));
    if (!contact) return res.sendStatus(404);
    if (req.body.confirm !== contact.email) {
      flash(req, 'error', 'To delete permanently, type the contact’s email address exactly.');
      return back(res, contact.id, '#danger');
    }
    await crm.hardDelete(contact.id);
    await audit.record(req, 'crm.delete', { type: 'contact', id: contact.id }, { email: contact.email });
    flash(req, 'success', `${contact.name} and their inquiries were permanently deleted.`);
    res.redirect('/admin/inquiries');
  } catch (err) {
    next(err);
  }
});

module.exports = router;
