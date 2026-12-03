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
      view: ['spam', 'archived', 'review'].includes(req.query.view) ? req.query.view : '',
    };
    const [all, owners, pillars, accuracy, toReview] = await Promise.all([
      crm.listContacts({ ...filters, spam: filters.view === 'spam', archived: filters.view === 'archived' }),
      crm.owners(),
      users.listPillars(),
      crm.aiAccuracy(),
      crm.waitingForReview(),
    ]);
    const contacts = filters.view === 'review' ? all.filter(c => c.toReview > 0) : all;
    res.render('crm/list', { title: 'Inquiries & contacts', contacts, owners, pillars, filters, crm, accuracy, toReview, aiLive: await ai.available(), aiName: ai.PROVIDER_LABELS[ai.provider()] || null });
  } catch (err) {
    next(err);
  }
});

async function showContact(req, res, extra = {}) {
  const contact = await crm.getContact(contactId(req));
  if (!contact) return res.status(404).render('error', { title: 'Not found', message: 'That contact doesn’t exist.' });
  const [owners, pillars] = await Promise.all([crm.owners(), users.listPillars()]);
  // A draft waiting for approval fills the reply box (newest inquiry first).
  const waiting = contact.inquiries.find(i => i.draft_status === 'pending' && !i.is_spam);
  const draft = waiting ? { inquiryId: waiting.inquiry_id, subject: waiting.draft_subject, body: waiting.draft_body, source: waiting.draft_source, createdAt: waiting.draft_created_at, pending: true } : null;
  const gifts = require('../lib/permissions').can(req.user, 'donations.view') ? await require('../lib/donations').list({ contactId: contact.id }) : null;
  res.render('crm/contact', { gifts, title: contact.name, contact, owners, pillars, crm, draft, sourceLabels: ai.PROVIDER_LABELS, ...extra });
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
    if (err.code === 'COMPLETION_ACTION_REQUIRED') {
      flash(req, 'error', err.message);
      return back(res, contactId(req), '#completion');
    }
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

router.post('/:id(\\d+)/people/:personId(\\d+)/delete', requirePermission('records.hardDelete'), async (req, res, next) => {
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

// AI draft (new or redone): saved as waiting for approval and shown in the
// reply box for a person to edit. Nothing is sent.
router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/draft', edit, async (req, res, next) => {
  try {
    const contact = await crm.getContact(contactId(req));
    const inquiry = contact && contact.inquiries.find(i => i.inquiry_id === Number(req.params.inquiryId));
    if (!inquiry) return res.sendStatus(404);
    const draft = await ai.draftReply(contact, { type: contact.type, message: inquiry.message }, req.user.name);
    await crm.saveDraft(inquiry.inquiry_id, draft);
    await audit.record(req, 'crm.aiDraft', { type: 'inquiry', id: inquiry.inquiry_id }, { source: draft.source });
    await showContact(req, res, { draft: { ...draft, inquiryId: inquiry.inquiry_id, pending: true } });
  } catch (err) {
    next(err);
  }
});

router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/draft/discard', edit, async (req, res, next) => {
  try {
    if (await crm.discardDraft(contactId(req), Number(req.params.inquiryId))) {
      await audit.record(req, 'crm.discardDraft', { type: 'inquiry', id: req.params.inquiryId });
      flash(req, 'success', 'Draft discarded. Nothing was sent.');
    }
    back(res, contactId(req));
  } catch (err) {
    next(err);
  }
});

// Approve (possibly after changing) or dismiss the AI's triage suggestion.
router.post('/:id(\\d+)/inquiries/:inquiryId(\\d+)/triage', edit, async (req, res, next) => {
  try {
    const decision = req.body.decision === 'dismiss' ? 'dismiss' : 'approve';
    const result = await crm.reviewTriage(contactId(req), Number(req.params.inquiryId), decision, {
      type: req.body.type, pillarId: req.body.pillarId, ownerId: req.body.ownerId, spam: req.body.spam === 'true',
    }, req.user);
    if (!result) return res.sendStatus(404);
    await audit.record(req, decision === 'dismiss' ? 'crm.dismissTriage' : 'crm.approveTriage', { type: 'inquiry', id: req.params.inquiryId }, { changed: result.overrides });
    flash(req, 'success', decision === 'dismiss'
      ? 'Suggestion dismissed. Nothing on the record changed.'
      : `Approved and applied.${result.overrides.length ? ` Your changes to the suggested ${result.overrides.join(', ')} were logged for the accuracy report.` : ''}`);
    back(res, contactId(req));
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
    await audit.record(req, 'crm.reply', { type: 'inquiry', id: req.params.inquiryId }, { delivery: outcome.status, fromAiDraft: req.body.fromAi === '1', approvedDraft: req.body.fromDraft === '1' });
    flash(req, outcome.status === 'sent' ? 'success' : 'error', {
      sent: 'Reply sent.',
      not_configured: 'Reply saved in the outbox. Email delivery is unavailable.',
      blocked: 'Reply saved in the outbox. This address is outside the prototype delivery allowlist.',
      failed: 'The reply was saved but sending failed. See the outbox below.',
    }[outcome.status] || 'The reply could not be saved or sent.');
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

// Mark a contact's inquiries Completed. Requires a completion note and is
// restricted to crm.edit staff (authorization checked above). Records who and
// when; emits an audit entry.
router.post('/:id(\\d+)/complete', edit, async (req, res, next) => {
  try {
    const note = field(req.body.note, 5000);
    if (!note) {
      flash(req, 'error', 'Write a note explaining how this inquiry was resolved before marking it Completed.');
      return back(res, contactId(req), '#completion');
    }
    const done = await crm.completeContact(contactId(req), note, req.user);
    if (!done) return res.sendStatus(404);
    await audit.record(req, 'crm.markCompleted', { type: 'contact', id: contactId(req) }, { note });
    flash(req, 'success', 'Marked as Completed. The resolution note and completion time were recorded.');
    back(res, contactId(req), '#completion');
  } catch (err) {
    if (err.code === 'NO_COMPLETION_NOTE' || err.code === 'NO_QUALIFYING_INQUIRY') {
      flash(req, 'error', err.message);
      return back(res, contactId(req), '#completion');
    }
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
