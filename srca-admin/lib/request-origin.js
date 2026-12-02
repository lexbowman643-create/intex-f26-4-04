// Fetch Metadata headers are controlled by the browser, not page JavaScript.
// Never equate same-site (a sibling hostname) with same-origin.
function isSameOrigin(req, expected) {
  const origin = req.get('origin');
  if (origin && origin !== 'null') return origin === expected;
  const site = req.get('sec-fetch-site');
  if (site && site !== 'same-origin') return false;
  // no-referrer pages can submit Origin: null. Accept only an affirmative
  // browser same-origin signal; staff CSRF validation still runs afterwards.
  if (origin === 'null') return site === 'same-origin';
  const referer = req.get('referer');
  if (referer) {
    try { return new URL(referer).origin === expected; } catch { return false; }
  }
  return site === 'same-origin';
}
module.exports = { isSameOrigin };
