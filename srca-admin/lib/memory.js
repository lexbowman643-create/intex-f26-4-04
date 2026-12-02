// In-memory demo data, used only while PostgreSQL is not connected.
//
// Everything here resets when the server restarts. It exists so the team can
// click through the admin site before the database is ready. Once the
// database responds, lib/users.js and lib/audit.js use SQL instead.

const pillars = [
  { id: 1, name: 'Education' },
  { id: 2, name: 'Basic human needs' },
  { id: 3, name: 'Job creation' },
];

// Demo accounts, one per role. All share the password below and set up MFA on
// first sign-in. Never use these outside local development.
const DEMO_PASSWORD = 'srca-demo-password';
const demoUsers = [
  { email: 'admin@srca.test', name: 'Ana Admin', role: 'admin', pillarId: null },
  { email: 'editor@srca.test', name: 'Eli Editor', role: 'editor', pillarId: null },
  { email: 'field@srca.test', name: 'Fiona Field', role: 'field', pillarId: 3 },
];

// Sample SRCA businesses (invented for the demo). Replace with real ones.
const businesses = [
  { id: 1, name: 'Auki Poultry Co-op', pillarId: 3, province: 'Malaita', isActive: true },
  { id: 2, name: 'Gizo Sewing Works', pillarId: 3, province: 'Western', isActive: true },
  { id: 3, name: 'Honiara Coconut Oil', pillarId: 3, province: 'Guadalcanal', isActive: true },
  { id: 4, name: 'Tulagi Boat Repair', pillarId: 3, province: 'Central', isActive: true },
];

for (const [pillar, names] of require('./demo-projects')) {
  const { id: pillarId } = pillars.find(p => p.name === pillar);
  for (const name of names) businesses.push({ id: businesses.length + 1, name: 'Demo: ' + name, pillarId, isActive: true, isDemo: true });
}
for (const business of businesses) business.isDemo = true;

const state = {
  users: [], // filled in by seed()
  entries: [], // field entries synced from phones
  conflicts: [],
  nextEntryId: 1,
  nextConflictId: 1,
  audit: [],
  nextUserId: 1,
  nextAuditId: 1,
};

async function seed(hashPassword) {
  if (state.users.length) return;
  const hash = await hashPassword(DEMO_PASSWORD);
  for (const demo of demoUsers) {
    state.users.push({
      id: state.nextUserId++,
      ...demo,
      passwordHash: hash,
      mfaSecret: null,
      mfaEnabled: false,
      mfaLastCounter: -1,
      mustChangePassword: false,
      isActive: true,
      lastLoginAt: null,
      createdAt: new Date(),
    });
  }
}

module.exports = { pillars, businesses, state, seed, DEMO_PASSWORD };
