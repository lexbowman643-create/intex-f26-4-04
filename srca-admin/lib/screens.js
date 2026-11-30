// Every screen in the admin site, in menu order.
//
// The menu and the route guards both read this list, so a screen can never
// appear in the menu for a role that the server would then refuse.
// `planned` lists what each placeholder screen will do once built.

const SCREENS = [
  { group: 'Overview', path: '/admin', title: 'Dashboard', permission: 'dashboard.totals', built: true },

  { group: 'Everyday work', path: '/admin/inquiries', title: 'Inquiries & contacts', permission: 'crm.view', planned: [
    'Filter by type, status, pillar and owner',
    'Notes, extra contacts, owner and status (New → Contacted → In conversation → Partner/Donor → Closed)',
    'Flag for no staff reply after 5 business days',
    'AI triage suggestion with override (overrides logged) and AI draft reply, sent only by a person',
    'Repeat submitters matched to one contact by email',
  ] },
  { group: 'Everyday work', path: '/admin/entries', title: 'Field entries', permission: 'entries.view', built: true, planned: [
    'Review queue: approve or reject pending entries (editors and admins)',
    'Photos and consent shown next to each entry',
    'Sync conflicts: both versions side by side, staff choose',
    'Field staff see every entry in their pillar',
    'Self-approvals allowed and flagged in the audit log',
  ] },
  { group: 'Everyday work', path: '/admin/content', title: 'Site content', permission: 'content.draft', planned: [
    'Edit public pages, pillar pages, business profiles and stories',
    'Save as draft; editors and admins publish',
    'Version history with restore',
    'Field staff can draft stories only',
  ] },
  { group: 'Everyday work', path: '/admin/media', title: 'Photos & consent', permission: 'media.manage', planned: [
    'Who gave consent and when, for every photo and story',
    'Guardian consent required for photos of children',
    'Withdraw: item leaves the public site immediately',
  ] },
  { group: 'Everyday work', path: '/admin/newsletter', title: 'Donor updates', permission: 'newsletter.draft', planned: [
    'Pick a period; AI drafts an update from approved entries and stories',
    'Every figure links to its source entry',
    'Nothing is sent without a person approving it',
  ] },

  { group: 'Admin', path: '/admin/university', title: 'University projects', permission: 'university.review', planned: [
    'Open problems for student teams',
    'Score applications against the rubric',
    'Milestones, progress reports and fund release',
  ] },
  { group: 'Admin', path: '/admin/users', title: 'Staff accounts', permission: 'users.manage', built: true },
  { group: 'Admin', path: '/admin/exports', title: 'Exports', permission: 'crm.export', built: true },
  { group: 'Admin', path: '/admin/audit', title: 'Audit log', permission: 'audit.view', built: true },
  { group: 'Admin', path: '/admin/settings', title: 'Settings', permission: 'settings.manage', planned: [
    'Projects and businesses, with map locations',
    'Pillars, inquiry types and status lists',
    'Email templates and AI features on/off',
  ] },
];

module.exports = { SCREENS };
