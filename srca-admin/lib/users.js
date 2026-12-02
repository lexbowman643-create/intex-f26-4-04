// Staff user accounts: every read and write goes through these functions.
//
// Each function tries SQL first. If the database is unavailable (query()
// returned null), it uses the in-memory demo data instead. See lib/db.js.

const { query } = require('./db');
const memory = require('./memory');

const SELECT_USER = `
  SELECT u.user_id, u.email, u.full_name, u.role_code, u.pillar_id, u.all_pillars, p.pillar_name,
         u.password_hash, u.mfa_secret, u.mfa_enabled, u.mfa_last_counter,
         u.must_change_password, u.is_active, u.last_login_at, u.created_at
  FROM staff_users u
  LEFT JOIN pillars p ON p.pillar_id = u.pillar_id`;

/** Turn a database row into the user object the rest of the app uses. */
function fromRow(row) {
  return {
    id: row.user_id,
    email: row.email,
    name: row.full_name,
    role: row.role_code,
    pillarId: row.pillar_id,
    pillarName: row.all_pillars ? 'All pillars' : row.pillar_name,
    allPillars: row.all_pillars,
    passwordHash: row.password_hash,
    mfaSecret: row.mfa_secret,
    mfaEnabled: row.mfa_enabled,
    mfaLastCounter: Number(row.mfa_last_counter ?? -1),
    mustChangePassword: row.must_change_password,
    isActive: row.is_active,
    lastLoginAt: row.last_login_at,
    createdAt: row.created_at,
  };
}

function withPillarName(user) {
  if (!user) return null;
  const pillar = memory.pillars.find(p => p.id === user.pillarId);
  return { ...user, pillarName: user.allPillars ? 'All pillars' : pillar?.name || null };
}

const normalizeEmail = email => String(email || '').trim().toLowerCase();

async function findByEmail(email) {
  const result = await query(`${SELECT_USER} WHERE u.email = $1`, [normalizeEmail(email)]);
  if (result) return result.rows[0] ? fromRow(result.rows[0]) : null;
  return withPillarName(memory.state.users.find(u => u.email === normalizeEmail(email)));
}

async function findById(id) {
  const result = await query(`${SELECT_USER} WHERE u.user_id = $1`, [id]);
  if (result) return result.rows[0] ? fromRow(result.rows[0]) : null;
  return withPillarName(memory.state.users.find(u => u.id === Number(id)));
}

async function list() {
  const result = await query(`${SELECT_USER} ORDER BY u.is_active DESC, u.full_name`);
  if (result) return result.rows.map(fromRow);
  return memory.state.users
    .map(withPillarName)
    .sort((a, b) => Number(b.isActive) - Number(a.isActive) || a.name.localeCompare(b.name));
}

async function listPillars() {
  const result = await query('SELECT pillar_id AS id, pillar_name AS name FROM pillars ORDER BY pillar_id');
  return result ? result.rows : memory.pillars;
}

async function create({ email, name, role, pillarId, allPillars = false, passwordHash }) {
  const result = await query(
    `INSERT INTO staff_users (email, full_name, role_code, pillar_id, all_pillars, password_hash, must_change_password)
     VALUES ($1, $2, $3, $4, $5, $6, TRUE) RETURNING user_id`,
    [normalizeEmail(email), name, role, pillarId, allPillars, passwordHash],
  );
  if (result) return result.rows[0].user_id;
  const user = {
    id: memory.state.nextUserId++,
    email: normalizeEmail(email),
    name,
    role,
    pillarId,
    allPillars,
    passwordHash,
    mfaSecret: null,
    mfaEnabled: false,
    mfaLastCounter: -1,
    mustChangePassword: true,
    isActive: true,
    lastLoginAt: null,
    createdAt: new Date(),
  };
  memory.state.users.push(user);
  return user.id;
}

// Only these fields may be changed through update(); the map also gives each
// field's column name, so no user input ever becomes part of the SQL text.
const COLUMNS = {
  name: 'full_name',
  email: 'email',
  role: 'role_code',
  pillarId: 'pillar_id',
  allPillars: 'all_pillars',
  passwordHash: 'password_hash',
  mfaSecret: 'mfa_secret',
  mfaEnabled: 'mfa_enabled',
  mfaLastCounter: 'mfa_last_counter',
  mustChangePassword: 'must_change_password',
  isActive: 'is_active',
  lastLoginAt: 'last_login_at',
};

async function update(id, changes) {
  const keys = Object.keys(changes).filter(key => key in COLUMNS);
  if (!keys.length) return;
  const sets = keys.map((key, i) => `${COLUMNS[key]} = $${i + 2}`).join(', ');
  const result = await query(`UPDATE staff_users SET ${sets}, updated_at = NOW() WHERE user_id = $1`, [
    id,
    ...keys.map(key => changes[key]),
  ]);
  if (result) return;
  const user = memory.state.users.find(u => u.id === Number(id));
  if (user) for (const key of keys) user[key] = changes[key];
}

async function countActiveAdmins() {
  const result = await query(`SELECT COUNT(*)::int AS n FROM staff_users WHERE role_code = 'admin' AND is_active`);
  if (result) return result.rows[0].n;
  return memory.state.users.filter(u => u.role === 'admin' && u.isActive).length;
}

module.exports = { findByEmail, findById, list, listPillars, create, update, countActiveAdmins, normalizeEmail };
