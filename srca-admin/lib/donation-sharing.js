// Referral attribution is separate from payment processing; Stripe remains the
// single provider. Public tokens contain no donor identity or payment identifiers.
const crypto = require('crypto');
const db = require('./db');
const stripe = require('./stripe');
const REFERRAL_DAYS = 30;
const validToken = value => typeof value === 'string' && /^[A-Za-z0-9_-]{24,40}$/.test(value);
// Both the referral's recorded mode and its source donation must match the
// server's mode. Never accept a browser-supplied is_test flag.
const eligible = `FROM donation_referrals r JOIN donations d ON d.donation_id = r.created_by_donation_id
  WHERE r.token = $1 AND r.is_test = $2 AND d.is_test = $2
    AND d.status = 'paid' AND d.paid_at IS NOT NULL
    AND r.created_at > NOW() - INTERVAL '30 days'`;
async function resolveReferral(token) {
  if (!validToken(token)) return null;
  return (await db.query(`SELECT r.referral_id ${eligible}`, [token, stripe.testMode])).rows[0]?.referral_id || null;
}
async function recordReferralVisit(token) {
  if (!validToken(token)) return;
  await db.query(`INSERT INTO referral_visits (referral_id, is_test)
    SELECT r.referral_id, $2 ${eligible}`, [token, stripe.testMode]);
}
async function recordShare(token, platform) {
  if (!validToken(token) || !['facebook', 'instagram', 'x', 'copylink'].includes(platform)) return;
  await db.query(`INSERT INTO share_actions (referral_id, is_test, platform)
    SELECT r.referral_id, $2, $3 ${eligible}`, [token, stripe.testMode, platform]);
}
async function status({ sessionId, demoToken }) {
  const isSession = typeof sessionId === 'string' && /^cs_(test_|live_)?[A-Za-z0-9_]{1,240}$/.test(sessionId);
  const isDemo = typeof demoToken === 'string' && /^[0-9a-f]{36}$/.test(demoToken);
  if (!isSession && !isDemo) return null;
  return db.transaction(async client => {
    const rows = (await client.query(`SELECT * FROM donations WHERE is_test = $2 AND
      ${isSession ? "provider = 'stripe' AND provider_session_id = $1" : "provider = 'demo' AND public_token = $1"}
      FOR UPDATE`, [isSession ? sessionId : demoToken, stripe.testMode])).rows;
    if (rows.length !== 1) return null;
    const d = rows[0];
    if (d.status !== 'paid' || !d.paid_at) return { status: d.status === 'paid' ? 'pending' : d.status, celebration: false, isTest: d.is_test, isDemo: d.provider === 'demo' };
    // Row lock + unique index provide cross-process safety. A repeated request
    // returns the existing token, even when several tabs arrive simultaneously.
    const ref = (await client.query(`INSERT INTO donation_referrals (token, created_by_donation_id, is_test)
      VALUES ($1, $2, $3) ON CONFLICT (created_by_donation_id) WHERE created_by_donation_id IS NOT NULL
      DO UPDATE SET token = donation_referrals.token RETURNING token`,
    [crypto.randomBytes(18).toString('base64url'), d.donation_id, d.is_test])).rows[0];
    const claim = await client.query(`UPDATE donations SET success_viewed_at = NOW()
      WHERE donation_id = $1 AND success_viewed_at IS NULL RETURNING donation_id`, [d.donation_id]);
    return { status: 'paid', celebration: claim.rows.length === 1, isTest: d.is_test,
      isDemo: d.provider === 'demo', token: ref.token,
      amountCents: d.amount_cents, frequency: d.frequency, designation: d.designation,
      donorName: d.donor_name || null };
  });
}
async function analytics({ from, to } = {}) {
  // Historic provider environments share the same reporting view. New public
  // attribution still uses the sandbox-only lookup above.
  const since = from instanceof Date ? from : new Date(0);
  const before = to instanceof Date ? to : new Date('2999-01-01T00:00:00Z');
  const inRange = (col) => `${col} >= $1 AND ${col} < $2`;
  const p = [since, before];
  const visits = `(SELECT count(*)::int FROM referral_visits v JOIN donation_referrals r USING (referral_id)
      JOIN donations source ON source.donation_id = r.created_by_donation_id
      WHERE ${inRange('v.visited_at')}) AS visits,`;
  const shareCount = (platform) => `(SELECT count(*)::int FROM share_actions s JOIN donation_referrals r USING (referral_id)
      JOIN donations source ON source.donation_id = r.created_by_donation_id
      WHERE ${platform ? `s.platform = '${platform}' AND ` : ''}${inRange('s.created_at')})`;
  const result = await db.query(`SELECT
    ${visits}
    ${shareCount(null)} AS shares,
    ${shareCount('facebook')} AS shares_facebook,
    ${shareCount('instagram')} AS shares_instagram,
    ${shareCount('x')} AS shares_x,
    ${shareCount('copylink')} AS shares_copylink,
    count(*) FILTER (WHERE d.renewal_of IS NULL)::int AS gifts,
    COALESCE(sum(d.amount_cents - d.refunded_cents) FILTER (WHERE d.currency = 'usd'), 0)::bigint AS net_cents,
    COALESCE(sum(d.amount_cents) FILTER (WHERE d.currency = 'usd'), 0)::bigint AS gross_cents
    FROM donations d JOIN donation_referrals r ON r.referral_id = d.referral_id
    JOIN donations source ON source.donation_id = r.created_by_donation_id
    WHERE d.paid_at IS NOT NULL AND ${inRange('d.paid_at')}`,
    p);
  return result.rows[0];
}
module.exports = { REFERRAL_DAYS, validToken, resolveReferral, recordReferralVisit, recordShare, status, analytics };
