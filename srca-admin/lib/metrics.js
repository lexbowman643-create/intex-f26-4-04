// Numbers for the dashboard.
//
// These queries assume the tables in db/schema.sql (inquiries, field_entries,
// businesses). Until the team's database exists they return null, and the
// dashboard shows "—" instead of a number.

const { query, optionalQuery, configured } = require('./db');
const { can, pillarScope } = require('./permissions');
const memory = require('./memory');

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
       WHERE review_status = 'approved' AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b.business_id = e.business_id AND b.is_demo) AND ($1::int IS NULL OR pillar_id = $1)`,
      [pillar],
    ),
    count(`SELECT COUNT(*) AS n FROM businesses WHERE is_active AND NOT is_demo AND ($1::int IS NULL OR pillar_id = $1)`, [pillar]),
    count(
      // Latest approved employee count for each business.
      `SELECT COALESCE(SUM(employees), 0) AS n FROM (
         SELECT DISTINCT ON (business_id) employees FROM field_entries e
         WHERE review_status = 'approved' AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b.business_id = e.business_id AND b.is_demo) AND employees IS NOT NULL AND ($1::int IS NULL OR pillar_id = $1)
         ORDER BY business_id, entry_date DESC) latest`,
      [pillar],
    ),
    count(`SELECT COUNT(*) AS n FROM field_entries e WHERE review_status = 'approved' AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b.business_id = e.business_id AND b.is_demo) AND ($1::int IS NULL OR pillar_id = $1)`, [pillar]),
  ]);
  if (configured) return { peopleServed, activeBusinesses, employees, approvedEntries };
  return memoryTotals(pillar);
}

// Same numbers from the in-memory demo data, so the dashboard reflects what
// the field app synced even before PostgreSQL is connected.
function memoryTotals(pillar) {
  const inScope = e => (pillar === null || e.pillarId === pillar) && !memory.businesses.find(b => b.id === e.businessId)?.isDemo;
  const approved = memory.state.entries.filter(e => e.reviewStatus === 'approved' && inScope(e));
  const latest = new Map();
  for (const e of approved) {
    const seen = latest.get(e.businessId);
    if (!seen || e.periodMonth > seen.periodMonth) latest.set(e.businessId, e);
  }
  return {
    peopleServed: approved.reduce((sum, e) => sum + (e.peopleServed || 0), 0),
    activeBusinesses: memory.businesses.filter(b => b.isActive && !b.isDemo && (pillar === null || b.pillarId === pillar)).length,
    employees: [...latest.values()].reduce((sum, e) => sum + (e.employees || 0), 0),
    approvedEntries: approved.length,
  };
}

/** Work waiting for staff. */
async function workQueue(user) {
  if (!can(user, 'dashboard.workQueue')) return null;
  const pillar = pillarScope(user);
  const queue = {
    pendingEntries:
      (await count(
        `SELECT COUNT(*) AS n FROM field_entries e WHERE review_status = 'pending' AND NOT EXISTS (SELECT 1 FROM businesses b WHERE b.business_id = e.business_id AND b.is_demo) AND ($1::int IS NULL OR pillar_id = $1)`,
        [pillar],
      )) ?? (configured ? null : memory.state.entries.filter(e => e.reviewStatus === 'pending' && !memory.businesses.find(b => b.id === e.businessId)?.isDemo && (pillar === null || e.pillarId === pillar)).length),
    openInquiries: null,
    overdueInquiries: null,
    myInquiries: null,
    aiToApprove: null,
  };
  if (can(user, 'crm.view')) {
    queue.openInquiries = await count(`SELECT COUNT(*) AS n FROM contacts WHERE status NOT IN ('Partner/Donor', 'Closed') AND archived_at IS NULL`);
    queue.myInquiries = await count(
      `SELECT COUNT(*) AS n FROM contacts WHERE owner_user_id = $1 AND status NOT IN ('Partner/Donor', 'Closed') AND archived_at IS NULL`,
      [user.id],
    );
    const unanswered = await optionalQuery(
      `SELECT i.received_at FROM inquiries i JOIN contacts c ON c.contact_id = i.contact_id
       WHERE i.first_response_at IS NULL AND NOT i.is_spam AND c.status <> 'Closed' AND c.archived_at IS NULL`,
    );
    queue.aiToApprove = await count(
      `SELECT COUNT(*) AS n FROM inquiries i JOIN contacts c ON c.contact_id = i.contact_id
       WHERE c.archived_at IS NULL AND (i.ai_review = 'pending' OR i.draft_status = 'pending')`,
    );
    queue.overdueInquiries = unanswered
      ? unanswered.rows.filter(row => businessDaysBetween(row.received_at) >= RESPONSE_DAYS).length
      : null;
  }
  return queue;
}

module.exports = { totals, workQueue, businessDaysBetween, RESPONSE_DAYS };
