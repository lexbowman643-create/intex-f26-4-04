// Roles and permissions: the single source of truth for who can do what.
//
// Decision: the client asked for three roles (admin, editor, viewer). We added
// a fourth, "field", because most SRCA staff are field staff in the Solomon
// Islands. They need to record results without being able to publish or see
// donor data, which none of the original three roles allowed.
//
// Decision: permissions live in code rather than in a database table. Roles
// change rarely, code is reviewed through pull requests, and a typo in a table
// row could silently grant access. The database stores only each user's role.
//
// Team decisions recorded here (Nov 30):
//  - Editors may approve their own work (the team is too small to require two
//    people); self-approvals are flagged in the audit log instead.
//  - Viewers (board) see totals only, never individual donors or inquiries.
//  - Only admins review university applications and release milestone funds.
//  - Field staff see everything within their own pillar, nothing outside it.

const ROLES = {
  admin: { label: 'Admin', description: 'Controls access, money, exports and deletion.' },
  editor: { label: 'Editor', description: 'Runs the CRM, reviews field entries, publishes.' },
  field: { label: 'Field staff', description: 'Records results and stories for one pillar; cannot publish.' },
  viewer: { label: 'Viewer', description: 'Board members: read-only totals.' },
};

// Each permission lists the roles that hold it.
const PERMISSIONS = {
  // Dashboard
  'dashboard.totals': ['admin', 'editor', 'field', 'viewer'], // headline results everyone may see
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

  // Site content (pages, pillar pages, business profiles, stories)
  'content.draft': ['admin', 'editor', 'field'], // field staff may draft stories
  'content.publish': ['admin', 'editor'],
  'media.manage': ['admin', 'editor'], // consent records, withdraw photos/stories

  // AI-assisted donor updates
  'newsletter.draft': ['admin', 'editor'],

  // University project board
  'university.review': ['admin'],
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
  return user && user.role === 'field' ? user.pillarId : null;
}

module.exports = { ROLES, PERMISSIONS, can, pillarScope };
