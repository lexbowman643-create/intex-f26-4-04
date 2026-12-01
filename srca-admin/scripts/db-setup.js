// Set owner defaults before creating tables; connect as srca_owner.
// Safe to run more than once: every statement uses IF NOT EXISTS / ON CONFLICT.
// Usage: npm run db:setup   (with PG* or RDS_* settings for the OWNER login)

require('../lib/env');
const fs = require('fs');
const path = require('path');
const db = require('../lib/db');

(async () => {
  if (!db.configured) {
    console.error('No database settings. Set PGHOST, PGDATABASE, PGUSER and PGPASSWORD first.');
    process.exit(1);
  }
  const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  const defaults = fs.readFileSync(path.join(__dirname, '..', 'db', 'owner-defaults.sql'), 'utf8');
  try {
    await db.transaction(async client => {
      await client.query(defaults);
      await client.query(sql);
    });
    const { rows } = await db.pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY 1`);
    console.log(`Schema ready: ${rows.map(r => r.table_name).join(', ')}`);
  } catch (err) {
    console.error(`Schema failed: ${err.message}`);
    process.exitCode = 1;
  } finally {
    await db.pool.end();
  }
})();
