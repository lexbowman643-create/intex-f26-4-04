// Business catalog used by the staff directory and management screen.

const { query } = require('./db');
const { pillarScope } = require('./permissions');
const memory = require('./memory');

const text = (value, max) => String(value == null ? '' : value).trim().slice(0, max);
const coord = (value, limit) => (value === '' || value == null || !(Math.abs(Number(value)) <= limit) ? null : Number(value));

async function businesses(user, activeOnly = false) {
  const pillar = pillarScope(user);
  const result = await query(
    `SELECT b.*, regexp_replace(b.business_name, '^Demo: ', '') AS display_name, p.pillar_name
     FROM businesses b JOIN pillars p ON p.pillar_id = b.pillar_id
     WHERE ($1::int IS NULL OR b.pillar_id = $1) AND (NOT $2::boolean OR b.is_active)
     ORDER BY b.is_active DESC, display_name`,
    [pillar, activeOnly],
  );
  return result ? result.rows : memory.businesses
    .filter(b => (pillar === null || b.pillarId === pillar) && (!activeOnly || b.isActive))
    .map(b => ({ business_id: b.id, display_name: b.name, pillar_id: b.pillarId,
      pillar_name: memory.pillars.find(p => p.id === b.pillarId)?.name, province: b.province,
      is_active: b.isActive }));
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
  if ((b.latitude == null) !== (b.longitude == null) || (input.latitude && b.latitude == null) || (input.longitude && b.longitude == null)) {
    return { error: 'Enter a valid latitude and longitude together, or leave both blank.' };
  }
  const values = [b.name, b.pillarId, b.province, b.latitude, b.longitude, b.startDate, b.description, b.isActive];
  if (id) {
    const updated = await query(`UPDATE businesses SET business_name=CASE WHEN regexp_replace(business_name, '^Demo: ', '') = $2 THEN business_name ELSE $2 END, pillar_id=$3, province=$4, latitude=$5, longitude=$6, start_date=$7, description=$8, is_active=$9 WHERE business_id=$1
      AND (pillar_id=$3 OR (NOT EXISTS (SELECT 1 FROM field_entries e WHERE e.business_id=$1)
         AND NOT EXISTS (SELECT 1 FROM time_shifts s WHERE s.business_id=$1))) RETURNING business_id`, [id, ...values]);
    if (!updated.rowCount) return { error: 'The business is missing or already has reports or shifts in its current pillar.' };
  } else await query('INSERT INTO businesses (business_name, pillar_id, province, latitude, longitude, start_date, description, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)', values);
  return { ok: true };
}

module.exports = { businesses, saveBusiness };
