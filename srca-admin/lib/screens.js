// Every screen in the admin site, in menu order. The menu and the route
// guards both read this list, so a screen can never appear in the menu for a
// role that the server would then refuse.

const SCREENS = [
  { group: 'Overview', path: '/admin', title: 'Dashboard', permission: 'dashboard.totals' },

  { group: 'Everyday work', path: '/admin/inquiries', title: 'Inquiries & contacts', permission: 'crm.view' },
  { group: 'Everyday work', path: '/admin/entries', title: 'Field entries', permission: 'entries.view' },
  { group: 'Everyday work', path: '/admin/content', title: 'Site content', permission: 'content.draft' },
  { group: 'Everyday work', path: '/admin/media', title: 'Photos & consent', permission: 'media.manage' },
  { group: 'Everyday work', path: '/admin/newsletter', title: 'Donor updates', permission: 'newsletter.draft' },

  { group: 'Admin', path: '/admin/donations', title: 'Donations', permission: 'donations.view' },
  { group: 'Admin', path: '/admin/university', title: 'University projects', permission: 'university.review' },
  { group: 'Admin', path: '/admin/users', title: 'Staff accounts', permission: 'users.manage' },
  { group: 'Admin', path: '/admin/exports', title: 'Exports', permission: 'crm.export' },
  { group: 'Admin', path: '/admin/audit', title: 'Audit log', permission: 'audit.view' },
  { group: 'Admin', path: '/admin/settings', title: 'Settings', permission: 'settings.manage' },
];

module.exports = { SCREENS };
