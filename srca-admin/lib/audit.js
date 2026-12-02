// Audit log: who changed, published or exported what, and when.
//
// The client's security requirements call for an audit log of changes and
// exports. Entries are append-only: the app has no code path that edits or
// deletes them, and in production the app's database role should be granted
// INSERT and SELECT on audit_log, but not UPDATE or DELETE.

const { query } = require('./db');
const memory = require('./memory');

/**
 * Record an action.
 * @param {object} req      the Express request (for the user and IP address)
 * @param {string} action   short verb phrase, e.g. "user.create", "crm.export"
 * @param {object} [target] { type, id } of the record affected
 * @param {object} [details] anything useful for review (never passwords or sign-in codes)
 */
async function record(req, action, target = {}, details = {}) {
  const entry = {
    userId: (req.user && req.user.id) || (req.session && req.session.pendingUserId) || null,
    action,
    entityType: target.type || null,
    entityId: target.id != null ? String(target.id) : null,
    details,
    ip: req.ip,
    createdAt: new Date(),
  };
  const result = await query(
    `INSERT INTO audit_log (user_id, action, entity_type, entity_id, details, ip_address)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [entry.userId, entry.action, entry.entityType, entry.entityId, JSON.stringify(entry.details), entry.ip],
  );
  if (!result) {
    memory.state.audit.unshift({ id: memory.state.nextAuditId++, ...entry });
    memory.state.audit.length = Math.min(memory.state.audit.length, 1000);
  }
}

/** Most recent entries first, with the acting user's name. */
async function recent(limit = 200) {
  const result = await query(
    `SELECT a.audit_id AS id, a.action, a.entity_type AS "entityType", a.entity_id AS "entityId",
            a.details, a.ip_address AS ip, a.created_at AS "createdAt", u.full_name AS "userName"
     FROM audit_log a LEFT JOIN staff_users u ON u.user_id = a.user_id
     ORDER BY a.created_at DESC LIMIT $1`,
    [limit],
  );
  if (result) return result.rows;
  return memory.state.audit.slice(0, limit).map(entry => ({
    ...entry,
    userName: (memory.state.users.find(u => u.id === entry.userId) || {}).name || null,
  }));
}

module.exports = { record, recent };
