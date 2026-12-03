// Businesses and projects that field staff record against (Settings screen).

const { query } = require('./db');

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
const coord = (value, limit) => (value === '' || value == null || !(Math.abs(Number(value)) <= limit) ? null : Number(value));

async function businesses() {
  return (await query(
    `SELECT b.*, regexp_replace(b.business_name, '^Demo: ', '') AS display_name, p.pillar_name, (SELECT COUNT(*) FROM field_entries e WHERE e.business_id = b.business_id)::int AS entries
     FROM businesses b JOIN pillars p ON p.pillar_id = b.pillar_id ORDER BY b.is_active DESC, b.business_name`,
  )).rows;
}

async function projects() {
  return (await query(
    `SELECT pr.*, p.pillar_name FROM projects pr JOIN pillars p ON p.pillar_id = pr.pillar_id ORDER BY pr.is_active DESC, pr.project_name`,
  )).rows;
}

function clean(input) {
  return {
    name: text(input.name, 120),
    pillarId: [1, 2, 3].includes(Number(input.pillarId)) ? Number(input.pillarId) : null,
    province: text(input.province, 60) || null,
    latitude: coord(input.latitude, 90),
    longitude: coord(input.longitude, 180),
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(input.startDate || '') ? input.startDate : null,
    description: text(input.description, 2000) || null,
    isActive: input.isActive !== 'off',
  };
}

async function saveBusiness(id, input) {
  const b = clean(input);
  if (!b.name || !b.pillarId) return { error: 'A business needs a name and a pillar.' };
  const values = [b.name, b.pillarId, b.province, b.latitude, b.longitude, b.startDate, b.description, b.isActive];
  if (id) await query(`UPDATE businesses SET business_name=CASE WHEN regexp_replace(business_name, '^Demo: ', '') = $2 THEN business_name ELSE $2 END, pillar_id=$3, province=$4, latitude=$5, longitude=$6, start_date=$7, description=$8, is_active=$9 WHERE business_id=$1`, [id, ...values]);
  else await query('INSERT INTO businesses (business_name, pillar_id, province, latitude, longitude, start_date, description, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', values);
  return { ok: true };
}

async function saveProject(id, input) {
  const p = clean(input);
  if (!p.name || !p.pillarId) return { error: 'A project needs a name and a pillar.' };
  const values = [p.name, p.pillarId, p.province, p.latitude, p.longitude, p.isActive];
  if (id) await query('UPDATE projects SET project_name=$2, pillar_id=$3, province=$4, latitude=$5, longitude=$6, is_active=$7 WHERE project_id=$1', [id, ...values]);
  else await query('INSERT INTO projects (project_name, pillar_id, province, latitude, longitude, is_active) VALUES ($1,$2,$3,$4,$5,$6)', values);
  return { ok: true };
}

module.exports = { businesses, projects, saveBusiness, saveProject };
