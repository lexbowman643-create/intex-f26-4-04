// Roles and permissions: the single source of truth for who can do what.
//
// Three roles: Admin, Manager and Staff. Most SRCA staff work in the field in
// the Solomon Islands and record results for one pillar without being able to
// publish or see donor data. (Codes stay 'editor' and 'field' in the database;
// only the labels changed. The read-only board "viewer" role was removed.)
//
// Decision: permissions live in code rather than in a database table. Roles
// change rarely, code is reviewed through pull requests, and a typo in a table
// row could silently grant access. The database stores only each user's role.
//
// Team decisions recorded here (Nov 30):
//  - A different reviewer approves reports submitted by a manager.
//  - Staff see only explicitly assigned pillars.
//  - University partners use the normal inquiry form (type "University").

const ROLES = {
  admin: { label: 'Admin', description: 'Controls access, money, exports and deletion.' },
  editor: { label: 'Manager', description: 'Manages inquiries, publishes content, and records and reviews field work.' },
  field: { label: 'Staff', description: 'Records results and drafts stories for assigned pillars.' },
};

// Each permission lists the roles that hold it.
const PERMISSIONS = {
  // Dashboard
  'dashboard.totals': ['admin', 'editor', 'field'], // headline results everyone may see
  'dashboard.workQueue': ['admin', 'editor', 'field'], // counts of work waiting

  // Lite CRM (inquiries, donors, partners)
  'crm.view': ['admin', 'editor'],
  'crm.edit': ['admin', 'editor'],
  'crm.export': ['admin'], // client requirement: CSV export is admin-only
  'donations.view': ['admin'], // money and donor payment records: admins only

  // Field entries
  'entries.create': ['admin', 'editor', 'field'],
  'entries.view': ['admin', 'editor', 'field'], // field staff: own pillar only (see pillarScope)
  'entries.review': ['admin', 'editor'], // approve / reject / resolve sync conflicts

  // Time clock: Staff and Managers clock in and out; Managers and Admins correct shifts
  'time.clock': ['field', 'editor'],
  'time.manage': ['admin', 'editor'],

  // Site content (pages, pillar pages, business profiles, stories)
  'content.draft': ['admin', 'editor', 'field'], // field staff may draft stories
  'content.publish': ['admin', 'editor'],
  'media.manage': ['admin', 'editor'], // consent records, withdraw photos/stories

  // Newsletter: AI drafts; managers and admins edit and approve; admins send.
  'newsletter.draft': ['admin', 'editor'],
  'newsletter.send': ['admin'],

  // University project board: managers and admins review and score;
  // only admins release milestone money.
  'university.review': ['admin', 'editor'],
  'university.releaseFunds': ['admin'],

  // Administration
  'users.manage': ['admin'],
  'audit.view': ['admin'],
  'settings.manage': ['admin'],
  'records.hardDelete': ['admin'], // everyone else archives instead
};

/** Does this user hold this permission? Unknown permissions are always denied. */
function can(user, permission) {
  if (!user || !user.isActive) return false;
  const roles = PERMISSIONS[permission];
  return Array.isArray(roles) && roles.includes(user.role);
}

/**
 * Which pillar this user's data is limited to.
 * Returns null for "all pillars", or a pillar id for field staff.
 * Use it in SQL: WHERE ($1::int IS NULL OR pillar_id = $1)
 */
function pillarScope(user) {
  if (!user) return null; // public aggregates are global
  if (user.role === 'admin' || user.role === 'editor') return null;
  if (user.role === 'field' && user.allPillars === true && user.pillarId == null) return null;
  const id = Number(user.pillarId);
  return user.role === 'field' && Number.isSafeInteger(id) && id > 0 ? id : 0;
}

function canUsePillar(user, id) {
  const scope = pillarScope(user);
  return Boolean(user?.isActive) && (scope === null || scope === Number(id));
}

module.exports = { ROLES, PERMISSIONS, can, pillarScope, canUsePillar };
