const facebook = require('../../srca-admin/lib/facebook');
const users = require('../../srca-admin/lib/users');

// Only the external provider boundary is simulated. The callback, state,
// session rotation, account lookup, and MFA use the real app.
Object.assign(facebook, {
  configured: true,
  dialogUrl: (_req, state) => '/auth/facebook/callback?' + new URLSearchParams({ state, code: 'browser-fixture' }),
  profileFromCode: async (_req, code) => {
    if (code !== 'browser-fixture') throw new Error('Invalid browser fixture code');
    return { facebookId: 'test-field-account', name: 'Test Field Staff' };
  },
  findUserIdByFacebook: async id => id === 'test-field-account' ? (await users.findByEmail('field@srca.test')).id : null,
});
require('../../srca-admin/server');
