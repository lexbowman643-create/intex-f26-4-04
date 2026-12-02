// Digital Asset Links for the SRCA Field Android app (a Trusted Web Activity).
// Android shows the field app full-screen, without Chrome's address bar, only
// if the staff site vouches for the app here: its package name and the
// SHA-256 fingerprint(s) of the key(s) that sign it.
//
// Beanstalk environment properties (fingerprints are public, but they belong
// to whoever builds the app, so they live in config rather than code):
//   ANDROID_APP_PACKAGE   e.g. org.srca.field
//   ANDROID_APP_SHA256    one or more fingerprints, comma-separated, like
//                         AB:CD:...:EF (64 hex digits in pairs). Add Google
//                         Play's app-signing key too if the app goes on Play.
// With either missing, /.well-known/assetlinks.json is a 404 and the app still
// works, just with an address bar.

const PACKAGE = /^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/;
const FINGERPRINT = /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/;

function statements() {
  const pkg = String(process.env.ANDROID_APP_PACKAGE || '').trim();
  const prints = String(process.env.ANDROID_APP_SHA256 || '').split(',').map(f => f.trim().toUpperCase()).filter(Boolean);
  if (!PACKAGE.test(pkg) || !prints.length) return null;
  const bad = prints.filter(f => !FINGERPRINT.test(f));
  if (bad.length) {
    console.warn(`[assetlinks] Ignoring badly formatted ANDROID_APP_SHA256 value(s): ${bad.join(', ')}`);
    return null;
  }
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: pkg, sha256_cert_fingerprints: prints },
  }];
}

function handler(req, res) {
  const body = statements();
  if (!body) return res.sendStatus(404);
  res.set('Cache-Control', 'public, max-age=3600').json(body);
}

module.exports = { handler, statements };
