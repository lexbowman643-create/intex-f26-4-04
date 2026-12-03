// Lite CRM: contacts (one per email address) and the inquiries they send.
//
// Flow: the public inquiry form → createInquiry() → contact matched by email
// (repeat submitters land on one record) → AI triage suggestion → auto-reply
// to the submitter and a notification to the owner (or admins if unowned).
// Staff then work the contact through New → Contacted → In conversation →
// Partner/Donor → Closed, with notes, extra people, an owner, and replies.

const { query, transaction } = require('./db');
const ai = require('./ai');
const mailer = require('./mailer');
const settings = require('./settings');
const { businessDaysSince, EMAIL } = require('./web');

const TYPES = ['donor', 'funder', 'university', 'business', 'volunteer', 'other'];
const TYPE_LABELS = { donor: 'Donor', funder: 'Funder', university: 'University partnership / student project', business: 'Business', volunteer: 'Volunteer / mentor', other: 'Other' };
const STATUSES = ['New', 'Contacted', 'In conversation', 'Partner/Donor', 'Closed', 'Completed'];
const RESPONSE_DAYS = 5;

// The public form's wording → our inquiry types and pillars.
const SUBJECT_TYPES = [
  [/donor|funder|donation|giving|give/i, 'donor'],
  [/university|student|school project/i, 'university'],
  [/business|employment|partnership|sponsor/i, 'business'],
  [/volunteer|mentor/i, 'volunteer'],
];
const PILLAR_NAMES = { Education: 1, 'Clean water and shelter': 2, 'Food support': 2, 'Basic human needs': 2, 'Job creation': 3 };

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
const list = value => (Array.isArray(value) ? value : value == null || value === '' ? [] : [value]);

/** Turn the public form's fields into a clean inquiry, or { errors }. */
function cleanSubmission(body) {
  const name = text(body.name, 120) || `${text(body.firstName, 60)} ${text(body.lastName, 60)}`.trim();
  const subject = text(body.subject || body.inquiryType, 80);
  const type = TYPES.includes(subject) ? subject : (SUBJECT_TYPES.find(([re]) => re.test(subject)) || [null, 'other'])[1];
  const interests = list(body.pillars).map(p => text(p, 60)).filter(Boolean);
  const out = {
    name,
    email: text(body.email, 254).toLowerCase(),
    phone: text(body.phone, 40) || null,
    organization: text(body.organization, 160) || null,
    country: text(body.location || body.country, 80) || null,
    type,
    supportType: list(body.support).map(s => text(s, 60)).join(', ').slice(0, 60) || null,
    givingRange: text(body.givingRange, 60) || null,
    university: text(body.university, 160) || null,
    interests,
    pillarIds: [...new Set(interests.map(i => PILLAR_NAMES[i]).filter(Boolean))],
    message: text(body.message, 5000),
    newsletter: ['on', 'true', true, '1'].includes(body.newsletter),
    consent: ['on', 'true', true, '1'].includes(body.consent),
    sourcePage: text(body.sourcePage, 200) || null,
  };
  const errors = [];
  if (!out.name) errors.push('Enter your name.');
  if (!EMAIL.test(out.email)) errors.push('Enter a valid email address.');
  if (out.message.length < 2) errors.push('Enter a message.');
  if (!out.consent) errors.push('Please agree that SRCA may contact you about this inquiry.');
  return errors.length ? { errors } : { inquiry: out };
}

/** Staff who can own contacts, with how many open contacts each has. */
async function owners() {
  const result = await query(
    `SELECT u.user_id AS id, u.full_name AS name, u.role_code AS role,
            COUNT(c.contact_id) FILTER (WHERE c.status NOT IN ('Partner/Donor', 'Closed') AND c.archived_at IS NULL)::int AS open
     FROM staff_users u LEFT JOIN contacts c ON c.owner_user_id = u.user_id
     WHERE u.is_active AND u.role_code IN ('admin', 'editor')
     GROUP BY u.user_id ORDER BY u.full_name`,
  );
  return result ? result.rows : [];
}

/** Store a public submission. Returns { contactId, inquiryId, repeat }. */
async function createInquiry(inquiry) {
  const saved = await transaction(async client => {
    const existing = await client.query('SELECT contact_id, owner_user_id FROM contacts WHERE email = $1 FOR UPDATE', [inquiry.email]);
    let contactId;
    let ownerId = null;
    if (existing.rows[0]) {
      contactId = existing.rows[0].contact_id;
      ownerId = existing.rows[0].owner_user_id;
      // Fill in details we didn't have; never overwrite what staff edited.
      await client.query(
        `UPDATE contacts SET phone = COALESCE(phone, $2), organization = COALESCE(organization, $3), country = COALESCE(country, $4),
           newsletter_opt_in = newsletter_opt_in OR $5,
           newsletter_consent_at = CASE WHEN $5 THEN COALESCE(newsletter_consent_at, NOW()) ELSE newsletter_consent_at END,
           newsletter_confirmed_at = CASE WHEN $5 THEN COALESCE(newsletter_confirmed_at, NOW()) ELSE newsletter_confirmed_at END,
           contact_consent_at = NOW(), updated_at = NOW(),
           status = CASE WHEN status = 'Closed' THEN 'New' ELSE status END, archived_at = NULL
         WHERE contact_id = $1`,
        [contactId, inquiry.phone, inquiry.organization, inquiry.country, inquiry.newsletter],
      );
    } else {
      const created = await client.query(
        `INSERT INTO contacts (contact_type, full_name, email, phone, organization, country, newsletter_opt_in, contact_consent_at, newsletter_consent_at, newsletter_confirmed_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), CASE WHEN $7 THEN NOW() ELSE NULL END, CASE WHEN $7 THEN NOW() ELSE NULL END) RETURNING contact_id`,
        [inquiry.type, inquiry.name, inquiry.email, inquiry.phone, inquiry.organization, inquiry.country, inquiry.newsletter],
      );
      contactId = created.rows[0].contact_id;
    }
    for (const pillarId of inquiry.pillarIds) {
      await client.query('INSERT INTO contact_pillars (contact_id, pillar_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [contactId, pillarId]);
    }
    const row = await client.query(
      `INSERT INTO inquiries (contact_id, inquiry_type, support_type, giving_range, university_program, interests, message, source_page)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING inquiry_id`,
      [contactId, inquiry.type, inquiry.supportType, inquiry.givingRange, inquiry.university, inquiry.interests.join(', ') || null, inquiry.message, inquiry.sourcePage],
    );
    return { contactId, inquiryId: row.rows[0].inquiry_id, ownerId, repeat: Boolean(existing.rows[0]) };
  });
  return saved;
}

/** Run post-submission steps after the public response has been sent. */
async function afterSubmission(saved, inquiry) {
  async function step(name, run) {
    try {
      return await run();
    } catch (err) {
      console.error(`[crm] Inquiry ${saved.inquiryId}: ${name} failed (${err.code || err.name || 'Error'})`);
    }
  }

  async function sendEmail(message) {
    const outcome = await mailer.send({ ...message, inquiryId: saved.inquiryId });
    if (!['sent', 'duplicate'].includes(outcome.status)) {
      console.warn(`[crm] Inquiry ${saved.inquiryId}: ${message.kind} email ${outcome.id ?? '(no outbox row)'}: ${outcome.status}`);
    }
  }

  const triageInput = { ...inquiry, interests: inquiry.interests.join(', ') };
  const suggestion = (await step('classification', () => ai.triage(triageInput))) || ai.triageRules(triageInput);
  const recordSuggestion = async () => {
    const staff = (await step('suggested owner lookup', owners)) || [];
    const owner = saved.ownerId
      ? staff.find(person => person.id === saved.ownerId)
      : staff.sort((a, b) => a.open - b.open)[0];
    await step('save category suggestion', () => query(
      `UPDATE inquiries SET ai_type = $2, ai_pillar_id = $3, ai_value = $4, ai_spam = $5, ai_owner_user_id = $6,
         ai_source = $7, ai_reason = $8, ai_review = 'pending' WHERE inquiry_id = $1`,
      [saved.inquiryId, suggestion.type, suggestion.pillarId, suggestion.value, suggestion.spam, saved.ownerId || owner?.id || null, suggestion.source, suggestion.reason],
    ));
    return owner?.name || 'The SRCA team';
  };

  if (suggestion.spam) {
    console.info(`[crm] Inquiry ${saved.inquiryId}: automatic emails and draft skipped (likely spam, source: ${suggestion.source})`);
    await recordSuggestion();
    return;
  }

  await Promise.all([
    step('send confirmation', async () => {
      const values = (await step('load confirmation settings', settings.all)) || settings.DEFAULTS;
      await sendEmail({
        kind: 'autoreply', to: inquiry.email, subject: values.autoreply_subject,
        body: values.autoreply_body.replace(/\{name\}/g, () => inquiry.name.split(' ')[0]),
      });
    }),
    step('notify staff', async () => {
      const emails = saved.ownerId
        ? (await query('SELECT email FROM staff_users WHERE user_id = $1 AND is_active', [saved.ownerId])).rows
        : (await query(`SELECT email FROM staff_users WHERE is_active AND role_code = 'admin'`)).rows;
      for (const { email } of emails) {
        await step('send staff notification', () => sendEmail({
          kind: 'notify', to: email,
          subject: `New ${TYPE_LABELS[inquiry.type].toLowerCase()} inquiry from ${inquiry.name}`,
          body: `${inquiry.name}${inquiry.organization ? ` (${inquiry.organization})` : ''} sent an inquiry${saved.repeat ? ' (they have written before)' : ''}.\n\n${inquiry.message.slice(0, 500)}\n\nReview this inquiry in the SRCA staff site: /admin/inquiries/${saved.contactId}`,
        }));
      }
    }),
    step('prepare draft', async () => {
      const signer = await recordSuggestion();
      const draft = await step('generate draft', () => ai.draftReply(
        { name: inquiry.name, organization: inquiry.organization },
        { type: suggestion.type, message: inquiry.message },
        signer,
      ));
      if (draft) await step('save draft', () => saveDraft(saved.inquiryId, draft));
    }),
  ]);
}

// ── Lists and records for staff ─────────────────────────────────────────────

/** Contacts with their newest inquiry and whether a reply is overdue. */
async function listContacts({ type, status, pillar, owner, q, spam, archived } = {}) {
  const result = await query(
    `SELECT c.contact_id, c.contact_type, c.full_name, c.email, c.organization, c.status, c.owner_user_id, u.full_name AS owner_name,
            c.created_at, c.archived_at,
            (SELECT MAX(i.received_at) FROM inquiries i WHERE i.contact_id = c.contact_id) AS last_inquiry_at,
            (SELECT MIN(i.received_at) FROM inquiries i WHERE i.contact_id = c.contact_id AND i.first_response_at IS NULL AND NOT i.is_spam) AS oldest_unanswered,
            (SELECT COUNT(*) FROM inquiries i WHERE i.contact_id = c.contact_id)::int AS inquiry_count,
            (SELECT BOOL_AND(i.is_spam) FROM inquiries i WHERE i.contact_id = c.contact_id) AS all_spam,
            (SELECT COUNT(*) FROM inquiries i WHERE i.contact_id = c.contact_id AND (i.ai_review = 'pending' OR i.draft_status = 'pending'))::int AS to_review,
            ARRAY(SELECT p.pillar_name FROM contact_pillars cp JOIN pillars p ON p.pillar_id = cp.pillar_id WHERE cp.contact_id = c.contact_id ORDER BY p.pillar_id) AS pillars
     FROM contacts c LEFT JOIN staff_users u ON u.user_id = c.owner_user_id
     WHERE ($1::text IS NULL OR c.contact_type = $1 OR ($1 = 'university' AND EXISTS (
       SELECT 1 FROM inquiries i WHERE i.contact_id = c.contact_id AND i.inquiry_type = $1 AND NOT i.is_spam
     )))
       AND ($2::text IS NULL OR c.status = $2)
       AND ($3::int IS NULL OR EXISTS (SELECT 1 FROM contact_pillars cp WHERE cp.contact_id = c.contact_id AND cp.pillar_id = $3))
       AND ($4::int IS NULL OR ($4 = 0 AND c.owner_user_id IS NULL) OR c.owner_user_id = $4)
       AND ($5::text IS NULL OR c.full_name ILIKE $5 OR c.email ILIKE $5 OR c.organization ILIKE $5)
       AND (c.archived_at IS NOT NULL) = $6
     ORDER BY COALESCE((SELECT MAX(i.received_at) FROM inquiries i WHERE i.contact_id = c.contact_id), c.created_at) DESC
     LIMIT 500`,
    [type || null, status || null, pillar ? Number(pillar) : null, owner === '' || owner == null ? null : Number(owner), q ? `%${q}%` : null, Boolean(archived)],
  );
  return result.rows
    .map(r => ({
      id: r.contact_id, type: r.contact_type, name: r.full_name, email: r.email, organization: r.organization, status: r.status,
      ownerId: r.owner_user_id, ownerName: r.owner_name, lastInquiryAt: r.last_inquiry_at, inquiryCount: r.inquiry_count,
      pillars: r.pillars, spam: r.all_spam === true, toReview: r.to_review,
      overdue: Boolean(r.oldest_unanswered) && businessDaysSince(r.oldest_unanswered) >= RESPONSE_DAYS,
      waitingDays: r.oldest_unanswered ? businessDaysSince(r.oldest_unanswered) : null,
    }))
    .filter(c => (spam ? c.spam : !c.spam));
}

async function getContact(id) {
  const contact = await query(
    `SELECT c.*, u.full_name AS owner_name, cu.full_name AS completed_by_name,
            c.completed_by_user_id, c.completed_at, c.completion_note
     FROM contacts c LEFT JOIN staff_users u ON u.user_id = c.owner_user_id
     LEFT JOIN staff_users cu ON cu.user_id = c.completed_by_user_id
     WHERE c.contact_id = $1`,
    [id],
  );
  const row = contact.rows[0];
  if (!row) return null;
  const [pillars, people, notes, inquiries, emails] = await Promise.all([
    query('SELECT pillar_id FROM contact_pillars WHERE contact_id = $1', [id]),
    query('SELECT * FROM contact_people WHERE contact_id = $1 ORDER BY created_at', [id]),
    query(`SELECT n.*, u.full_name AS author FROM contact_notes n JOIN staff_users u ON u.user_id = n.author_user_id WHERE n.contact_id = $1 ORDER BY n.created_at DESC`, [id]),
    query(
      `SELECT i.*, p.pillar_name AS ai_pillar_name, o.full_name AS ai_owner_name FROM inquiries i
       LEFT JOIN pillars p ON p.pillar_id = i.ai_pillar_id LEFT JOIN staff_users o ON o.user_id = i.ai_owner_user_id
       WHERE i.contact_id = $1 ORDER BY i.received_at DESC`,
      [id],
    ),
    query(`SELECT e.*, u.full_name AS sent_by FROM email_outbox e LEFT JOIN staff_users u ON u.user_id = e.created_by
           WHERE e.inquiry_id IN (SELECT inquiry_id FROM inquiries WHERE contact_id = $1) ORDER BY e.created_at DESC`, [id]),
  ]);
  return {
    id: row.contact_id, type: row.contact_type, name: row.full_name, email: row.email, phone: row.phone, organization: row.organization,
    country: row.country, status: row.status, ownerId: row.owner_user_id, ownerName: row.owner_name, newsletter: row.newsletter_opt_in,
    consentAt: row.contact_consent_at, createdAt: row.created_at, archivedAt: row.archived_at,
    completedAt: row.completed_at, completedByName: row.completed_by_name, completionNote: row.completion_note,
    pillarIds: pillars.rows.map(p => p.pillar_id),
    people: people.rows,
    notes: notes.rows,
    inquiries: inquiries.rows.map(i => ({
      ...i,
      waitingDays: i.first_response_at || i.is_spam ? null : businessDaysSince(i.received_at),
    })),
    emails: emails.rows,
  };
}

// ── Approving AI suggestions and drafts ─────────────────────────────────────

async function saveDraft(inquiryId, draft) {
  await query(
    `UPDATE inquiries SET draft_subject = $2, draft_body = $3, draft_source = $4, draft_status = 'pending', draft_created_at = NOW() WHERE inquiry_id = $1`,
    [inquiryId, text(draft.subject, 200), text(draft.body, 10000), draft.source],
  );
}

async function discardDraft(contactId, inquiryId) {
  const result = await query(
    `UPDATE inquiries SET draft_status = 'discarded' WHERE inquiry_id = $1 AND contact_id = $2 AND draft_status = 'pending' RETURNING inquiry_id`,
    [inquiryId, contactId],
  );
  return result.rowCount > 0;
}

/**
 * A staff member approves (possibly after changing) or dismisses the AI's
 * triage suggestion. Approving applies it: the contact's type, the pillar, the
 * owner (if they have none) and the spam flag. Changes from the suggestion are
 * logged for the accuracy report. Returns { overrides } or null if not found.
 */
async function reviewTriage(contactId, inquiryId, decision, values, user) {
  const found = await query('SELECT * FROM inquiries WHERE inquiry_id = $1 AND contact_id = $2', [inquiryId, contactId]);
  const inq = found.rows[0];
  if (!inq) return null;
  if (decision === 'dismiss') {
    await query(`UPDATE inquiries SET ai_review = 'dismissed', ai_reviewed_by = $2, ai_reviewed_at = NOW() WHERE inquiry_id = $1`, [inquiryId, user.id]);
    return { overrides: [] };
  }
  const type = TYPE_LABELS[values.type] ? values.type : inq.ai_type;
  const pillarId = [1, 2, 3].includes(Number(values.pillarId)) ? Number(values.pillarId) : null;
  const ownerId = values.ownerId ? Number(values.ownerId) : null;
  const spam = values.spam === true;
  const overrides = [];
  if (await logOverride(inquiryId, 'type', inq.ai_type, type, user.id)) overrides.push('type');
  if (await logOverride(inquiryId, 'pillar', inq.ai_pillar_id, pillarId == null ? 'none' : pillarId, user.id)) overrides.push('pillar');
  if (ownerId && (await logOverride(inquiryId, 'owner', inq.ai_owner_user_id, ownerId, user.id))) overrides.push('owner');
  if (await logOverride(inquiryId, 'spam', inq.ai_spam, spam, user.id)) overrides.push('spam');
  await transaction(async client => {
    await client.query('UPDATE contacts SET contact_type = $2, owner_user_id = COALESCE($3, owner_user_id), updated_at = NOW() WHERE contact_id = $1', [contactId, type, ownerId]);
    if (pillarId) await client.query('INSERT INTO contact_pillars (contact_id, pillar_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [contactId, pillarId]);
    await client.query(
      `UPDATE inquiries SET is_spam = $2, ai_review = 'approved', ai_reviewed_by = $3, ai_reviewed_at = NOW(),
         draft_status = CASE WHEN $2 AND draft_status = 'pending' THEN 'discarded' ELSE draft_status END
       WHERE inquiry_id = $1`,
      [inquiryId, spam, user.id],
    );
  });
  return { overrides };
}

/** How many inquiries have an AI suggestion or draft waiting for a person. */
async function waitingForReview() {
  const result = await query(
    `SELECT COUNT(*)::int AS n FROM inquiries i JOIN contacts c ON c.contact_id = i.contact_id
     WHERE c.archived_at IS NULL AND (i.ai_review = 'pending' OR i.draft_status = 'pending')`,
  );
  return result ? result.rows[0].n : 0;
}

async function logOverride(inquiryId, fieldName, aiValue, staffValue, userId) {
  if (aiValue == null || String(aiValue) === String(staffValue)) return false;
  await query(
    'INSERT INTO triage_overrides (inquiry_id, field_name, ai_value, staff_value, user_id) VALUES ($1, $2, $3, $4, $5)',
    [inquiryId, fieldName, String(aiValue), String(staffValue), userId],
  );
  return true;
}

/**
 * Change a contact's type, status, owner or pillars. Changes that differ
 * from the AI's suggestion on the newest inquiry are logged as overrides.
 */
async function updateContact(id, changes, user) {
  const current = await getContact(id);
  if (!current) return null;
  if (changes.status === 'Completed' && current.status !== 'Completed') {
    const err = new Error('Use the completion action and add a resolution note before marking this inquiry Completed.');
    err.code = 'COMPLETION_ACTION_REQUIRED';
    throw err;
  }
  const latest = current.inquiries[0];
  const type = TYPES.includes(changes.type) ? changes.type : current.type;
  const status = STATUSES.includes(changes.status) ? changes.status : current.status;
  const ownerId = changes.ownerId === '' ? null : changes.ownerId != null ? Number(changes.ownerId) : current.ownerId;
  await query(
    `UPDATE contacts SET contact_type = $2, status = $3, owner_user_id = $4, full_name = $5, phone = $6, organization = $7, country = $8, updated_at = NOW()
     WHERE contact_id = $1`,
    [id, type, status, ownerId, text(changes.name, 120) || current.name, text(changes.phone, 40) || null, text(changes.organization, 160) || null, text(changes.country, 80) || null],
  );
  if (Array.isArray(changes.pillarIds)) {
    await query('DELETE FROM contact_pillars WHERE contact_id = $1', [id]);
    for (const pillarId of changes.pillarIds.map(Number).filter(n => [1, 2, 3].includes(n))) {
      await query('INSERT INTO contact_pillars (contact_id, pillar_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, pillarId]);
    }
  }
  const overrides = [];
  if (latest) {
    if (type !== current.type && (await logOverride(latest.inquiry_id, 'type', latest.ai_type, type, user.id))) overrides.push('type');
    if (ownerId !== current.ownerId && ownerId != null && (await logOverride(latest.inquiry_id, 'owner', latest.ai_owner_user_id, ownerId, user.id))) overrides.push('owner');
    if (Array.isArray(changes.pillarIds) && latest.ai_pillar_id && !changes.pillarIds.map(Number).includes(latest.ai_pillar_id)) {
      if (await logOverride(latest.inquiry_id, 'pillar', latest.ai_pillar_id, changes.pillarIds.join('+') || 'none', user.id)) overrides.push('pillar');
    }
  }
  return { before: current, overrides };
}

async function setSpam(inquiryId, spam, user) {
  const result = await query('UPDATE inquiries SET is_spam = $2 WHERE inquiry_id = $1 RETURNING contact_id, ai_spam', [inquiryId, spam]);
  const row = result.rows[0];
  if (!row) return null;
  await logOverride(inquiryId, 'spam', row.ai_spam, spam, user.id);
  return row.contact_id;
}

async function addNote(contactId, body, user) {
  await query('INSERT INTO contact_notes (contact_id, author_user_id, body) VALUES ($1, $2, $3)', [contactId, user.id, text(body, 5000)]);
  await query('UPDATE contacts SET updated_at = NOW() WHERE contact_id = $1', [contactId]);
}

async function addPerson(contactId, person) {
  await query(
    'INSERT INTO contact_people (contact_id, full_name, email, phone, role_title) VALUES ($1, $2, $3, $4, $5)',
    [contactId, text(person.name, 120), text(person.email, 254).toLowerCase() || null, text(person.phone, 40) || null, text(person.role, 120) || null],
  );
}

async function removePerson(contactId, personId) {
  await query('DELETE FROM contact_people WHERE contact_id = $1 AND person_id = $2', [contactId, personId]);
}

/** Send a reply a staff member wrote (or edited from the AI draft). */
async function sendReply(contactId, inquiryId, subject, body, user) {
  const contact = await getContact(contactId);
  const inquiry = contact && contact.inquiries.find(i => i.inquiry_id === Number(inquiryId));
  if (!inquiry) return null;
  const outcome = await mailer.send({ kind: 'reply', to: contact.email, subject: text(subject, 200), body: text(body, 10000), inquiryId: inquiry.inquiry_id, userId: user.id });
  if (outcome.status !== 'sent') return outcome;
  await query(
    `UPDATE inquiries SET first_response_at = COALESCE(first_response_at, NOW()),
       draft_status = CASE WHEN draft_status = 'pending' THEN 'sent' ELSE draft_status END WHERE inquiry_id = $1`,
    [inquiry.inquiry_id],
  );
  if (contact.status === 'New') await query(`UPDATE contacts SET status = 'Contacted', updated_at = NOW() WHERE contact_id = $1`, [contactId]);
  if (!contact.ownerId) await query('UPDATE contacts SET owner_user_id = $2 WHERE contact_id = $1', [contactId, user.id]);
  return outcome;
}

/** Record that staff replied some other way (phone call, in person). */
async function markResponded(contactId, inquiryId) {
  await query('UPDATE inquiries SET first_response_at = COALESCE(first_response_at, NOW()) WHERE inquiry_id = $1 AND contact_id = $2', [inquiryId, contactId]);
  await query(`UPDATE contacts SET status = CASE WHEN status = 'New' THEN 'Contacted' ELSE status END, updated_at = NOW() WHERE contact_id = $1`, [contactId]);
}

async function setArchived(contactId, archived) {
  await query('UPDATE contacts SET archived_at = CASE WHEN $2 THEN NOW() ELSE NULL END WHERE contact_id = $1', [contactId, archived]);
}

async function hardDelete(contactId) {
  await query('DELETE FROM contacts WHERE contact_id = $1', [contactId]);
}

/** How often staff changed the AI's suggestions (for the accuracy report). */
async function aiAccuracy() {
  const result = await query(
    `SELECT (SELECT COUNT(*) FROM inquiries WHERE ai_source IS NOT NULL)::int AS triaged,
            (SELECT COUNT(DISTINCT inquiry_id) FROM triage_overrides)::int AS changed,
            (SELECT COUNT(*) FROM inquiries WHERE ai_source IN ('gemini', 'claude'))::int AS by_claude`,
  );
  return result.rows[0];
}

/**
 * Mark a contact/inquiry Completed. Requires a note explaining how the inquiry
 * was resolved; records the completion time and the acting staff member. The
 * contact's original information and inquiry history are preserved (status and
 * past statuses remain, notes/list untouched). Returns { completed, note } or
 * null if the contact is missing. Throws if no completion note is supplied.
 */
async function completeContact(id, note, user) {
  if (!note || !String(note).trim()) {
    const err = new Error('A completion note is required before an inquiry can be marked Completed.');
    err.code = 'NO_COMPLETION_NOTE';
    throw err;
  }
  const contact = await getContact(id);
  if (!contact) return null;
  if (!contact.inquiries.some(inquiry => !inquiry.is_spam)) {
    const err = new Error('This contact has no non-spam inquiry to complete.');
    err.code = 'NO_QUALIFYING_INQUIRY';
    throw err;
  }
  const cleaned = text(note, 5000);
  await query(
    `UPDATE contacts SET status = 'Completed', completed_at = NOW(), completed_by_user_id = $2, completion_note = $3, updated_at = NOW()
     WHERE contact_id = $1`,
    [id, user.id, cleaned],
  );
  return { id, completedAt: new Date().toISOString(), note: cleaned };
}

/** Completion metrics count eligible contacts once, regardless of repeat inquiries.
 *  The duration is elapsed calendar days from the first non-spam inquiry to completion. */
async function completionMetrics() {
  const result = await query(`
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE c.status = 'New')::int AS fresh,
      COUNT(*) FILTER (WHERE c.status IN ('Contacted', 'In conversation', 'Partner/Donor'))::int AS in_progress,
      COUNT(*) FILTER (WHERE c.status = 'Completed')::int AS completed,
      COUNT(*) FILTER (WHERE c.status = 'Completed' AND c.completion_note IS NOT NULL)::int AS completed_with_note,
      AVG(EXTRACT(EPOCH FROM (c.completed_at - (
        SELECT MIN(i.received_at) FROM inquiries i
        WHERE i.contact_id = c.contact_id AND i.is_spam = FALSE
      ))) / 86400.0) FILTER (WHERE c.status = 'Completed' AND c.completed_at IS NOT NULL)::float AS avg_days,
      COUNT(*) FILTER (WHERE c.status = 'Completed' AND c.completed_at >= date_trunc('week', NOW()))::int AS completed_this_week,
      COUNT(*) FILTER (WHERE c.status = 'Completed' AND c.completed_at >= date_trunc('month', NOW()))::int AS completed_this_month
    FROM contacts c
    WHERE c.archived_at IS NULL
      AND EXISTS (
        SELECT 1 FROM inquiries i
        WHERE i.contact_id = c.contact_id AND i.is_spam = FALSE
      )
  `);
  const row = result.rows[0];
  const total = row.total || 0;
  const completed = row.completed || 0;
  return {
    total,
    fresh: row.fresh || 0,
    inProgress: row.in_progress || 0,
    completed,
    completedWithNote: row.completed_with_note || 0,
    completionRate: total ? completed / total : null,
    avgDaysToComplete: row.avg_days == null ? null : Number(row.avg_days),
    completedThisWeek: row.completed_this_week || 0,
    completedThisMonth: row.completed_this_month || 0,
  };
}

module.exports = {
  TYPES, TYPE_LABELS, STATUSES, RESPONSE_DAYS,
  cleanSubmission, createInquiry, afterSubmission, owners, listContacts, getContact, updateContact, setSpam,
  addNote, addPerson, removePerson, sendReply, markResponded, setArchived, hardDelete, aiAccuracy,
  saveDraft, discardDraft, reviewTriage, waitingForReview,
  completeContact, completionMetrics,
};
