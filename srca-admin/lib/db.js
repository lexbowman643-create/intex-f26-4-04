// Database access for the admin site.
//
// Decision: we use the plain `pg` driver and hand-written SQL (IS 402 asks for
// SQL where appropriate) instead of an ORM, so every query is visible and easy
// to explain in the handoff.
//
// Two modes, decided once at startup:
//  - DEMO MODE (no database settings): query() returns null and callers use
//    the in-memory demo data in lib/memory.js. For trying the site locally.
//  - DATABASE MODE (settings present): every query goes to PostgreSQL and any
//    error is thrown, so a failure is visible and nothing is silently kept in
//    memory (where it would vanish on restart).

const { Pool } = require('pg');

// Beanstalk environment properties (backed by Secrets Manager) supply these.
// RDS_* names are what Beanstalk uses when a database is attached; PG* names
// are the standard libpq names used for local development.
const env = process.env;
const config = {
  host: env.RDS_HOSTNAME || env.PGHOST,
  port: Number(env.RDS_PORT || env.PGPORT || 5432),
  database: env.RDS_DB_NAME || env.PGDATABASE,
  user: env.RDS_USERNAME || env.PGUSER,
  password: env.RDS_PASSWORD || env.PGPASSWORD,
  // RDS requires TLS. Locally you can set PGSSL=off.
  ssl: (env.PGSSL || 'on') === 'off' ? false : { rejectUnauthorized: false },
  max: 10,
  connectionTimeoutMillis: 3000,
};

const configured = Boolean(config.host && config.database && config.user);
const pool = configured ? new Pool(config) : null;

// An idle client error must not crash the process.
if (pool) pool.on('error', err => warn('pool', err));

const warned = new Set();
function warn(label, err, outcome = 'using demo data') {
  // One warning per distinct problem keeps the console readable.
  const key = `${label}:${err && err.code}`;
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(`[db] ${label} unavailable (${(err && (err.code || err.message)) || 'not configured'}); ${outcome}.`);
}

/**
 * Run a parameterized query. Returns the pg result, or null if the database
 * is not configured or the query failed.
 */
async function query(text, params = []) {
  if (!pool) {
    warn('database', { message: 'not configured' });
    return null;
  }
  return pool.query(text, params);
}

/**
 * For tables other parts of the team haven't created yet (e.g. the CRM's
 * contacts and inquiries). Returns null instead of failing if the table
 * doesn't exist, so the dashboard shows "—". Any other error is thrown.
 */
async function optionalQuery(text, params = []) {
  try {
    return await query(text, params);
  } catch (err) {
    if (err.code === '42P01') {
      warn(`table for "${text.trim().split(/\s+/).slice(0, 6).join(' ')}"`, err, 'not created yet, showing "—"');
      return null;
    }
    throw err;
  }
}

/**
 * Run several statements as one transaction: all of them happen, or none do.
 * Returns null in demo mode. In database mode, any error rolls everything
 * back and is thrown.
 */
async function transaction(work) {
  if (!pool) return null;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** True when the database answers. */
async function isConnected() {
  if (!pool) return false;
  try {
    await pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

module.exports = { query, optionalQuery, transaction, pool, configured, isConnected };
