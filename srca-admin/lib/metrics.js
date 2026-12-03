// Numbers for the dashboard.
//
// These queries assume the tables in db/schema.sql (inquiries, field_entries,
// businesses). Until the team's database exists they return null, and the
// dashboard shows "—" instead of a number.

const { query, optionalQuery, configured } = require('./db');
const { can, pillarScope } = require('./permissions');
const memory = require('./memory');
const { listWorkers } = require('./entries');

const RESPONSE_DAYS = 5; // client requirement: flag inquiries with no reply after 5 business days

/** Whole business days (Mon–Fri) between two dates. Public holidays aren't counted yet. */
function businessDaysBetween(start, end = new Date()) {
  let days = 0;
  const day = new Date(start);
  day.setHours(0, 0, 0, 0);
  const stop = new Date(end);
  stop.setHours(0, 0, 0, 0);
  while (day < stop) {
    day.setDate(day.getDate() + 1);
    const weekday = day.getDay();
    if (weekday !== 0 && weekday !== 6) days++;
  }
  return days;
}

async function count(sql, params) {
  const result = await optionalQuery(sql, params);
  return result ? Number(result.rows[0].n) : null;
}

/**
 * Headline totals. Every role may see these: they are
 * calculated only from approved field entries and contain no personal data.
 */
async function totals(user) {
  const pillar = pillarScope(user);
  const [peopleServed, activeBusinesses, employees, approvedEntries] = await Promise.all([
    count(
      `SELECT COALESCE(SUM(people_served), 0) AS n FROM field_entries e
       WHERE review_status = 'approved' AND ($1::int IS NULL OR pillar_id = $1)`,
      [pillar],
    ),
    count(`SELECT COUNT(*) AS n FROM businesses WHERE is_active AND ($1::int IS NULL OR pillar_id = $1)`, [pillar]),
    activeEmployees(user).then(roster => roster.length),
    count(`SELECT COUNT(*) AS n FROM field_entries e WHERE review_status = 'approved' AND ($1::int IS NULL OR pillar_id = $1)`, [pillar]),
  ]);
  if (configured) return { peopleServed, activeBusinesses, employees, approvedEntries };
  return memoryTotals(pillar, employees);
}

// Same numbers from the in-memory demo data, so the dashboard reflects what
// the field app synced even before PostgreSQL is connected.
function memoryTotals(pillar, employees) {
  const approved = memory.state.entries.filter(e => e.reviewStatus === 'approved' && (pillar === null || e.pillarId === pillar));
  return {
    peopleServed: approved.reduce((sum, e) => sum + (e.peopleServed || 0), 0),
    activeBusinesses: memory.businesses.filter(b => b.isActive && (pillar === null || b.pillarId === pillar)).length,
    employees,
    approvedEntries: approved.length,
  };
}

// One identity per active Staff account. Managers and Admins use separate roles.
async function activeEmployees(user) {
  return (await listWorkers(user)).filter(worker => worker.role === 'field');
}

/** Work waiting for staff. */
async function workQueue(user) {
  if (!can(user, 'dashboard.workQueue')) return null;
  const pillar = pillarScope(user);
  const queue = {
    pendingEntries:
      (await count(
        `SELECT COUNT(*) AS n FROM field_entries e WHERE review_status = 'pending' AND ($1::int IS NULL OR pillar_id = $1)`,
        [pillar],
      )) ?? (configured ? null : memory.state.entries.filter(e => e.reviewStatus === 'pending' && (pillar === null || e.pillarId === pillar)).length),
    rejectedEntries:
      (await count(`SELECT COUNT(*) AS n FROM field_entries WHERE review_status = 'rejected' AND ($1::int IS NULL OR pillar_id = $1)`, [pillar]))
      ?? (configured ? null : memory.state.entries.filter(e => e.reviewStatus === 'rejected' && (pillar === null || e.pillarId === pillar)).length),
    openInquiries: null,
    overdueInquiries: null,
    myInquiries: null,
    aiToApprove: null,
  };
  if (can(user, 'crm.view')) {
    const open = `FROM contacts c WHERE c.status IN ('New', 'Contacted', 'In conversation')
      AND c.archived_at IS NULL AND EXISTS (SELECT 1 FROM inquiries i WHERE i.contact_id = c.contact_id AND NOT i.is_spam)`;
    queue.openInquiries = await count(`SELECT COUNT(*) AS n ${open}`);
    queue.myInquiries = await count(
      `SELECT COUNT(*) AS n ${open} AND c.owner_user_id = $1`,
      [user.id],
    );
    const unanswered = await optionalQuery(
      `SELECT i.received_at FROM inquiries i JOIN contacts c ON c.contact_id = i.contact_id
       WHERE i.first_response_at IS NULL AND NOT i.is_spam AND c.status IN ('New', 'Contacted', 'In conversation') AND c.archived_at IS NULL`,
    );
    queue.aiToApprove = await count(
      `SELECT COUNT(*) AS n FROM inquiries i JOIN contacts c ON c.contact_id = i.contact_id
       WHERE c.archived_at IS NULL AND NOT i.is_spam AND (i.ai_review = 'pending' OR i.draft_status = 'pending')`,
    );
    queue.overdueInquiries = unanswered
      ? unanswered.rows.filter(row => businessDaysBetween(row.received_at) >= RESPONSE_DAYS).length
      : null;
  }
  return queue;
}

module.exports = { activeEmployees, totals, workQueue, businessDaysBetween, RESPONSE_DAYS };
