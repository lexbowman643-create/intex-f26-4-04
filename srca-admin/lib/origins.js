// Canonical origins are configuration, never forwarded request headers.
const production = process.env.NODE_ENV === 'production';
function parse(name) {
  const value = process.env[name];
  if (!value) { if (production) throw new Error(`${name} is required in production`); return null; }
  const url = new URL(value);
  if (url.origin !== value || url.username || url.password || !['http:', 'https:'].includes(url.protocol) || (production && url.protocol !== 'https:')) throw new Error(`${name} must be an HTTPS origin in production (no path or trailing slash)`);
  return url;
}
const publicUrl = parse('PUBLIC_BASE_URL');
const staffUrl = parse('STAFF_BASE_URL');
if (Boolean(publicUrl) !== Boolean(staffUrl) || (publicUrl && publicUrl.host === staffUrl.host)) throw new Error('PUBLIC_BASE_URL and STAFF_BASE_URL must specify distinct hosts together');
const split = Boolean(publicUrl);
function origin(kind, req) {
  const configured = kind === 'public' ? publicUrl : staffUrl;
  return configured ? configured.origin : `${req.protocol}://${req.get('host')}`;
}
function boundary(req, res, next) {
  if (!split) return next(); // Combined local preview when neither origin is set.
  const host = (req.get('host') || '').toLowerCase();
  // URL.origin omits default ports, but an HTTP Host header may include them.
  // Accept only the configured authority or its explicit default-port spelling.
  const matches = url => host === url.host || host === `${url.hostname}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
  req.site = matches(publicUrl) ? 'public' : matches(staffUrl) ? 'staff' : null;
  if (!req.site) return res.status(421).type('text').send('Unknown hostname');
  next();
}
module.exports = { split, origin, boundary };
