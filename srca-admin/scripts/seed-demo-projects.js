// Dedicated demo databases only. Retiring projects preserves report and photo history.
require('../lib/env');
const db = require('../lib/db');
const projects = require('../lib/demo-projects');

async function seedDemoProjects(client, retire = false) {
  const check = await client.query("SELECT right(current_database(), 5) = '_demo' AS allowed");
  if (!check.rows[0].allowed) throw new Error('The database name must end in _demo.');
  if (retire) {
    await client.query('UPDATE businesses SET is_active = FALSE WHERE is_demo AND is_active');
  } else {
    for (const [pillar, names] of projects) {
      for (const name of names) {
        const result = await client.query(
          `INSERT INTO businesses (business_name, pillar_id, is_demo)
           SELECT $1, pillar_id, TRUE FROM pillars WHERE pillar_name = $2
           ON CONFLICT (business_name) DO UPDATE SET is_active = TRUE WHERE businesses.is_demo`,
          ['Demo: ' + name, pillar],
        );
        if (!result.rowCount) throw new Error('Missing pillar or a non-demo project already has that name: ' + name);
      }
    }
  }
}

async function main() {
  if (!db.configured || process.env.NODE_ENV === 'production') throw new Error('Use a dedicated demo database outside production.');
  const retire = process.argv[2] === '--retire';
  if (process.argv.length > (retire ? 3 : 2)) throw new Error('Use no arguments to seed, or --retire.');
  await db.transaction(client => seedDemoProjects(client, retire));
  console.log(retire ? 'Demo projects retired. Reports and photos were retained.' : 'Demo projects are ready.');
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  }).finally(() => db.pool?.end());
}

module.exports = { seedDemoProjects };
