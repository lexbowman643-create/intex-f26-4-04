// Disposable full-stack browser QA. Never connects to RDS or external providers.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
const require = createRequire(import.meta.url);
for (const key of Object.keys(process.env)) if (/^(PG|RDS_|MAIL_|PHOTO_|STRIPE_|GEMINI_|ANTHROPIC_|PUBLIC_BASE_URL|STAFF_BASE_URL|FACEBOOK_)/.test(key)) delete process.env[key];
Object.assign(process.env, { NODE_ENV: 'test', PORT: process.env.PORT || '0', MFA_TEST_MODE: 'off', DEV_LOGIN: 'off', MAIL_FROM: 'qa@example.invalid' });
require.cache[require.resolve('../../srca-admin/lib/env')] = { exports: {} };
const pg = new PGlite();
await pg.exec(readFileSync('srca-admin/db/schema.sql', 'utf8'));
const query = (sql, args) => pg.query(sql, args);
const db = { configured: true, pool: { query }, query, optionalQuery: query, isConnected: async () => true,
  transaction: work => pg.transaction(tx => work({ query: (sql, args) => tx.query(sql, args) })) };
require.cache[require.resolve('../../srca-admin/lib/db')] = { exports: db };
// Stub only the transport: exercise the actual outbox and delivery-state logic.
require.cache[require.resolve('../../srca-admin/node_modules/@aws-sdk/client-sesv2')] = { exports: {
  SendEmailCommand: class { constructor(input) { this.input = input; } },
  SESv2Client: class { async send({ input }) {
    const code = input.Content.Simple.Subject.Data.match(/^(\d{6}) is your/);
    if (code) console.log(`[qa-mail] code for ${input.Destination.ToAddresses[0]}: ${code[1]}`);
    return {};
  } },
} };
const { hashPassword } = require('../../srca-admin/lib/passwords');
const hash = await hashPassword('srca-demo-password');
for (const role of ['admin', 'editor', 'field']) await query(`INSERT INTO staff_users
  (email, full_name, role_code, pillar_id, password_hash, must_change_password)
  VALUES ($1,$2,$3,$4,$5,FALSE)`, [`${role}@srca.test`, `QA ${role}`, role, role === 'field' ? 3 : null, hash]);
await query(`INSERT INTO businesses (business_name, pillar_id, province, latitude, longitude, is_demo)
  VALUES ('Demo: QA Browser Business', 3, 'Western', -8.1, 157.3, TRUE)`);
await query(`INSERT INTO time_shifts (client_id, user_id, business_id, clock_in, clock_out)
  SELECT gen_random_uuid(), u.user_id, b.business_id, '2025-11-03T01:00Z', '2025-11-03T05:00Z'
  FROM staff_users u CROSS JOIN businesses b
  WHERE u.email = 'field@srca.test' AND b.business_name = 'Demo: QA Browser Business'`);
require('../../srca-admin/server');
