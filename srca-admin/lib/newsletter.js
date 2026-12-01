// Donor updates drafted from APPROVED field entries. Every figure cites its
// source entry as [entry N]; a person edits and approves before anything is
// shared outside SRCA.

const { query } = require('./db');
const ai = require('./ai');

async function approvedEntries(start, end) {
  const result = await query(
    `SELECT e.entry_id AS id, e.client_id AS "clientId", b.business_name AS "businessName", to_char(e.period_month, 'YYYY-MM') AS "periodMonth",
            e.employees, e.hours_worked::float AS "hoursWorked", e.monthly_revenue_sbd::float AS "monthlyRevenue"
     FROM field_entries e JOIN businesses b ON b.business_id = e.business_id
     WHERE e.review_status = 'approved' AND e.period_month BETWEEN date_trunc('month', $1::date) AND $2::date
     ORDER BY b.business_name, e.period_month`,
    [start, end],
  );
  return result.rows;
}

const label = (start, end) => {
  const f = d => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  return f(start) === f(end) ? f(start) : `${f(start)} – ${f(end)}`;
};

async function draft(start, end, user) {
  const entries = await approvedEntries(start, end);
  if (!entries.length) return null;
  const out = await ai.donorUpdate(entries, label(start, end));
  const result = await query(
    `INSERT INTO donor_updates (period_start, period_end, title, body, ai_source, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING update_id`,
    [start, end, out.title, out.body, out.source, user.id],
  );
  return { id: result.rows[0].update_id, source: out.source, entries: entries.length };
}

async function list() {
  const result = await query(
    `SELECT d.*, c.full_name AS created_by_name, a.full_name AS approved_by_name FROM donor_updates d
     JOIN staff_users c ON c.user_id = d.created_by LEFT JOIN staff_users a ON a.user_id = d.approved_by
     ORDER BY d.created_at DESC`,
  );
  return result.rows;
}

async function get(id) {
  const result = await query(
    `SELECT d.*, c.full_name AS created_by_name, a.full_name AS approved_by_name FROM donor_updates d
     JOIN staff_users c ON c.user_id = d.created_by LEFT JOIN staff_users a ON a.user_id = d.approved_by WHERE d.update_id = $1`,
    [id],
  );
  return result.rows[0] || null;
}

/** Cited entry ids that don't exist or aren't approved (so can't be used). */
async function badCitations(body) {
  const ids = [...new Set([...String(body).matchAll(/\[entry (\d+)\]/g)].map(m => Number(m[1])))];
  if (!ids.length) return { ids, bad: [] };
  const result = await query(`SELECT entry_id FROM field_entries WHERE entry_id = ANY($1) AND review_status = 'approved'`, [ids]);
  const ok = new Set(result.rows.map(r => r.entry_id));
  return { ids, bad: ids.filter(id => !ok.has(id)) };
}

async function save(id, title, body) {
  await query(`UPDATE donor_updates SET title = $2, body = $3 WHERE update_id = $1 AND status = 'draft'`, [id, title, body]);
}

async function approve(id, userId) {
  await query(`UPDATE donor_updates SET status = 'approved', approved_by = $2, approved_at = NOW() WHERE update_id = $1 AND status = 'draft'`, [id, userId]);
}

async function reopen(id) {
  await query(`UPDATE donor_updates SET status = 'draft', approved_by = NULL, approved_at = NULL WHERE update_id = $1`, [id]);
}

module.exports = { draft, list, get, save, approve, reopen, badCitations, approvedEntries };
