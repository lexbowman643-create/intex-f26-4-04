// Create the first admin account in a fresh database.
// Usage:  node scripts/create-admin.js "Full Name" email@example.org
// Prints a temporary password. The admin replaces it at first sign-in, then enters the code we email them.

require('../lib/env');
const users = require('../lib/users');
const db = require('../lib/db');
const { hashPassword, temporaryPassword } = require('../lib/passwords');

(async () => {
  const [name, email] = process.argv.slice(2);
  if (!name || !email) {
    console.error('Usage: node scripts/create-admin.js "Full Name" email@example.org');
    process.exit(1);
  }
  if (!(await db.isConnected())) {
    console.error('No database connection. Set PGHOST, PGDATABASE, PGUSER and PGPASSWORD first.');
    process.exit(1);
  }
  const password = temporaryPassword();
  await users.create({ email, name, role: 'admin', pillarId: null, passwordHash: await hashPassword(password) });
  console.log(`Admin created for ${email}. Temporary password: ${password}`);
  await db.pool.end();
})();
