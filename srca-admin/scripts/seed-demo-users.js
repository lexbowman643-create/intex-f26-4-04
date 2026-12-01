// Add the four demo accounts (admin@, editor@, field@, viewer@srca.test) to the
// database, so the one-click demo sign-in works there too.
// Refuses production or when local demo sign-in is disabled (DEV_LOGIN=off).
// Usage: npm run db:demo-users

require('../lib/env');
const db = require('../lib/db');
const memory = require('../lib/memory');
const { hashPassword } = require('../lib/passwords');

const DEMO = [
  ['admin@srca.test', 'Ana Admin', 'admin', null],
  ['editor@srca.test', 'Eli Editor', 'editor', null],
  ['field@srca.test', 'Fiona Field', 'field', 3],
  ['viewer@srca.test', 'Victor Viewer', 'viewer', null],
];

(async () => {
  if (process.env.NODE_ENV === 'production' || process.env.DEV_LOGIN === 'off') {
    console.error('Demo accounts may only be added outside production with demo sign-in enabled.');
    process.exit(1);
  }
  if (!db.configured) {
    console.error('No database settings. Set PGHOST, PGDATABASE, PGUSER and PGPASSWORD first.');
    process.exit(1);
  }
  const hash = await hashPassword(memory.DEMO_PASSWORD);
  for (const [email, name, role, pillar] of DEMO) {
    await db.pool.query(
      `INSERT INTO staff_users (email, full_name, role_code, pillar_id, password_hash, must_change_password)
       VALUES ($1, $2, $3, $4, $5, FALSE) ON CONFLICT (email) DO NOTHING`,
      [email, name, role, pillar, hash],
    );
  }
  console.log(`Demo accounts ready (password "${memory.DEMO_PASSWORD}").`);
  await db.pool.end();
})();
