// Actual production Express stack, isolated persistence/providers. Never bundled.
const db = { configured: false, query: async () => null };
require.cache[require.resolve('../../srca-admin/lib/db')] = { exports: db };
const memory = require('../../srca-admin/lib/memory');
const seed = memory.seed;
memory.seed = async (...args) => {
  await seed(...args);
  Object.assign(memory.state.users[0], {
    mfaEnabled: true, mfaSecret: 'JBSWY3DPEHPK3PXP', mfaLastCounter: -1,
  });
  // The server has already selected its isolated session store. Public form
  // database guard now permits the in-memory inquiry repository below.
  db.configured = true;
};
const crm = require('../../srca-admin/lib/crm');
const inquiries = [];
crm.createInquiry = async inquiry => {
  inquiries.push(inquiry);
  return { contactId: inquiries.length, inquiryId: inquiries.length };
};
crm.afterSubmission = async () => {}; // Never send mail/AI calls in browser tests.
require('../../srca-admin/server');
