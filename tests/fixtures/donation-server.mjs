import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const require = createRequire(import.meta.url);
export async function donationHarness() {
  process.env.NODE_ENV = 'test';
  process.env.STRIPE_SECRET_KEY = 'sk_test_sharing';
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_sharing';
  delete process.env.PUBLIC_BASE_URL;
  delete process.env.STAFF_BASE_URL;
  delete process.env.PRESENTATION_MODE;
  const pg = new PGlite();
  await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
  const db = { configured: true, query: (sql, args) => pg.query(sql, args),
    transaction: work => pg.transaction(tx => work({ query: (sql, args) => tx.query(sql, args) })) };
  require.cache[require.resolve('../../srca-admin/lib/db')] = { exports: db };
  const donations = require('../../srca-admin/lib/donations');
  const sharing = require('../../srca-admin/lib/donation-sharing');
  const express = require('../../srca-admin/node_modules/express');
  const { publicWebsite } = await import('../../srca-website/server.mjs');
  const app = express();
  app.use(require('../../srca-admin/node_modules/helmet')({ referrerPolicy: { policy: 'same-origin' },
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: null } } }));
  app.use(express.urlencoded({ extended: false }));
  app.use('/api/public', require('../../srca-admin/routes/public-api'));
  app.use((req, res, next) => publicWebsite(req, res, next, null, donations).catch(next));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let serial = 0;
  async function gift({ paid = false, isTest = true, frequency = 'one_time' } = {}) {
    const n = ++serial;
    return (await pg.query(`INSERT INTO donations
      (provider, public_token, provider_session_id, amount_cents, frequency, designation, is_test, status, paid_at)
      VALUES ('stripe', $1, $2, 2500, $3, 'education', $4, $5, $6) RETURNING *`,
    [`fixture_${n}`, `cs_test_fixture_${n}`, frequency, isTest, paid ? 'paid' : 'pending', paid ? new Date() : null])).rows[0];
  }
  const post = (action, body, origin = base) => fetch(`${base}/api/public/donations/${action}`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json', Accept: 'application/json', Origin: origin }, body: JSON.stringify(body),
  });
  return { pg, donations, sharing, base, gift, post, close: async () => {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); await pg.close();
  } };
}
