// "Continue with Facebook" for staff.
//
// Rules (see README → Facebook sign-in):
//  - Facebook never creates accounts. A staff member signs in normally, then
//    connects Facebook on My account. Only connected accounts can use it.
//  - Facebook replaces the password, not MFA: after Facebook confirms who they
//    are, the 6-digit authenticator code is still required.
//  - We ask only for public_profile (Facebook's app-scoped user id and name),
//    which needs no Meta app review. No Facebook JavaScript SDK is loaded, so
//    visitors to the public site aren't tracked by Facebook.
//
// Settings (Beanstalk environment properties; the secret via Secrets Manager):
//   FACEBOOK_APP_ID, FACEBOOK_APP_SECRET   from developers.facebook.com → your app
//   PUBLIC_BASE_URL       optional, e.g. https://srca.4-04.is404.net (otherwise taken from the request)
//   FACEBOOK_GRAPH_VERSION optional, e.g. v24.0 (otherwise the app's default version)

const crypto = require('crypto');
const { query } = require('./db');
const memory = require('./memory');

const APP_ID = process.env.FACEBOOK_APP_ID || '';
const APP_SECRET = process.env.FACEBOOK_APP_SECRET || '';
const VERSION = process.env.FACEBOOK_GRAPH_VERSION ? `/${process.env.FACEBOOK_GRAPH_VERSION}` : '';
// Overridable only so automated tests can point at a fake Facebook.
const DIALOG = process.env.FACEBOOK_DIALOG_URL || `https://www.facebook.com${VERSION}/dialog/oauth`;
const GRAPH = process.env.FACEBOOK_GRAPH_URL || `https://graph.facebook.com${VERSION}`;

const configured = Boolean(APP_ID && APP_SECRET);
const PROVIDER = 'facebook';

function baseUrl(req) {
  return (process.env.PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}

const redirectUri = req => `${baseUrl(req)}/auth/facebook/callback`;

/** Where to send the browser to ask Facebook who this is. */
function dialogUrl(req, state) {
  const params = new URLSearchParams({ client_id: APP_ID, redirect_uri: redirectUri(req), state, scope: 'public_profile', response_type: 'code' });
  return `${DIALOG}?${params}`;
}

async function getJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, { signal: controller.signal });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.error) throw new Error((body.error && body.error.message) || `Facebook ${response.status}`);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Turn the one-time code Facebook sent back into the person's app-scoped
 * Facebook id and name. Done server-to-server with the app secret, so the
 * browser never sees a Facebook access token.
 */
async function profileFromCode(req, code) {
  const token = await getJson(`${GRAPH}/oauth/access_token?${new URLSearchParams({ client_id: APP_ID, client_secret: APP_SECRET, redirect_uri: redirectUri(req), code })}`);
  // appsecret_proof proves the call comes from our server, not from a stolen token.
  const proof = crypto.createHmac('sha256', APP_SECRET).update(token.access_token).digest('hex');
  const me = await getJson(`${GRAPH}/me?${new URLSearchParams({ fields: 'id,name', access_token: token.access_token, appsecret_proof: proof })}`);
  if (!/^\d+$/.test(String(me.id || ''))) throw new Error('Facebook did not return an id');
  return { facebookId: String(me.id), name: String(me.name || '').slice(0, 120) };
}

/** Check a signed_request (used by Facebook's data-deletion callback). */
function parseSignedRequest(signed) {
  const [sig, payload] = String(signed || '').split('.');
  if (!sig || !payload || !APP_SECRET) return null;
  const expected = crypto.createHmac('sha256', APP_SECRET).update(payload).digest();
  const given = Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    return data.algorithm === 'HMAC-SHA256' && data.user_id ? data : null;
  } catch {
    return null;
  }
}

// ── Connected identities (SQL, with the in-memory demo fallback) ────────────

function memoryList() {
  memory.state.identities = memory.state.identities || [];
  return memory.state.identities;
}

async function findUserIdByFacebook(facebookId) {
  const result = await query('SELECT user_id FROM staff_identities WHERE provider = $1 AND provider_user_id = $2', [PROVIDER, facebookId]);
  if (result) return result.rows[0] ? result.rows[0].user_id : null;
  const row = memoryList().find(i => i.facebookId === facebookId);
  return row ? row.userId : null;
}

async function forUser(userId) {
  const result = await query(
    'SELECT provider_user_id, display_name, connected_at FROM staff_identities WHERE provider = $1 AND user_id = $2',
    [PROVIDER, userId],
  );
  if (result) {
    const row = result.rows[0];
    return row ? { facebookId: row.provider_user_id, name: row.display_name, connectedAt: row.connected_at } : null;
  }
  return memoryList().find(i => i.userId === userId) || null;
}

/** user id → connected Facebook name, for the Staff accounts list. */
async function connectedMap() {
  const result = await query('SELECT user_id, display_name FROM staff_identities WHERE provider = $1', [PROVIDER]);
  const rows = result ? result.rows.map(r => [r.user_id, r.display_name]) : memoryList().map(i => [i.userId, i.name]);
  return new Map(rows);
}

/** Connect. Returns 'ok', or 'taken' if that Facebook account is linked to someone else. */
async function connect(userId, profile) {
  const owner = await findUserIdByFacebook(profile.facebookId);
  if (owner && owner !== userId) return 'taken';
  const result = await query(
    `INSERT INTO staff_identities (user_id, provider, provider_user_id, display_name) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, provider) DO UPDATE SET provider_user_id = EXCLUDED.provider_user_id, display_name = EXCLUDED.display_name, connected_at = NOW()`,
    [userId, PROVIDER, profile.facebookId, profile.name],
  );
  if (!result) {
    const list = memoryList();
    const i = list.findIndex(x => x.userId === userId);
    const row = { userId, facebookId: profile.facebookId, name: profile.name, connectedAt: new Date() };
    if (i >= 0) list[i] = row;
    else list.push(row);
  }
  return 'ok';
}

async function disconnect(userId) {
  const result = await query('DELETE FROM staff_identities WHERE provider = $1 AND user_id = $2', [PROVIDER, userId]);
  if (!result) memory.state.identities = memoryList().filter(i => i.userId !== userId);
}

/** Facebook asked us to delete what we hold for this person. Returns the confirmation code. */
async function deleteForFacebookUser(facebookId) {
  const code = crypto.randomBytes(9).toString('hex');
  const removed = await query('DELETE FROM staff_identities WHERE provider = $1 AND provider_user_id = $2 RETURNING user_id', [PROVIDER, facebookId]);
  const userId = removed ? (removed.rows[0] || {}).user_id || null : null;
  const saved = await query('INSERT INTO facebook_deletion_requests (confirmation_code) VALUES ($1)', [code]);
  if (!removed) memory.state.identities = memoryList().filter(i => i.facebookId !== facebookId);
  if (!saved) (memory.state.fbDeletions = memory.state.fbDeletions || []).push(code);
  return { code, userId };
}

async function deletionDone(code) {
  const result = await query('SELECT completed_at FROM facebook_deletion_requests WHERE confirmation_code = $1', [code]);
  if (result) return result.rows[0] ? result.rows[0].completed_at : null;
  return (memory.state.fbDeletions || []).includes(code) ? new Date() : null;
}

module.exports = {
  configured, dialogUrl, profileFromCode, parseSignedRequest, baseUrl,
  findUserIdByFacebook, forUser, connectedMap, connect, disconnect, deleteForFacebookUser, deletionDone,
};
