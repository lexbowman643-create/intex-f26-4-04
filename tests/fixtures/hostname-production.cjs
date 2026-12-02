// Exercise production routing/cookies without a live PostgreSQL service.
require.cache[require.resolve('../../srca-admin/lib/db')] = {
  exports: { configured: false, query: async () => null },
};
require('../../srca-admin/server');
