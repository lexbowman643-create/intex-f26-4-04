// Settings an admin can change from the Settings screen (stored in app_settings).

const { query } = require('./db');

const DEFAULTS = {
  ai_enabled: 'on',
  autoreply_subject: 'Thank you for contacting SRCA',
  autoreply_body: 'Hi {name},\n\nThank you for reaching out to Solomon Rise & Care Association. A member of our team will reply within five business days.\n\nWarm regards,\nSRCA',
};

async function all() {
  const result = await query('SELECT setting_key, setting_value FROM app_settings');
  const values = { ...DEFAULTS };
  if (result) for (const row of result.rows) values[row.setting_key] = row.setting_value;
  return values;
}

async function get(key) {
  return (await all())[key];
}

async function set(key, value, userId) {
  if (!(key in DEFAULTS)) throw new Error(`Unknown setting ${key}`);
  await query(
    `INSERT INTO app_settings (setting_key, setting_value, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
     ON CONFLICT (setting_key) DO UPDATE SET setting_value = EXCLUDED.setting_value, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
    [key, String(value), userId],
  );
}

module.exports = { all, get, set, DEFAULTS };
