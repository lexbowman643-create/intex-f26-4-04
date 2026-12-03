# Hostname separation and rollout

One Beanstalk environment (`intex-production`, us-east-1), one Node process,
the existing PostgreSQL database/session table, S3 bucket and business logic remain.
No schema change, new environment, load balancer, database, or paid service is required.
Do not push or deploy until approved. Main pushes trigger the existing deployment workflow.

## Configuration and routing

Set BOTH Beanstalk environment properties before deploying this version:

```text
PUBLIC_BASE_URL=https://srca.4-04.is404.net
STAFF_BASE_URL=https://staff.4-04.is404.net
```

Origins must be distinct HTTPS origins, with no paths or trailing slashes.
Production fails startup without them. Leave both unset for the existing combined
local preview; set both for local split-host testing. Retain SESSION_SECRET,
database, bucket, email, AI and provider settings. Keep MFA_TEST_MODE off for handoff.

Public: public pages/assets, published media, `/api/public/*`, Stripe webhook.
Staff: `/admin/*`, `/admin-assets/*`, `/login`, `/logout`, `/account`, `/auth/*`,
`/app/*`, `/api/app/*`. Staff `/` redirects to `/admin`; public staff paths return
404, including POSTs. Public API paths return 404 on staff. Unknown Host returns
421; X-Forwarded-Host never selects a site. `/health` remains host-independent
liveness, without redirects, sessions, or database access.

Public rendering errors return a public error, not a staff login/template.

Staff sessions use PostgreSQL and the production cookie `__Host-srca.sid`:
Secure, HttpOnly, SameSite=Lax, Path=/, no Domain. Existing users sign in again;
cookies are never copied across hosts. CSRF remains required for staff mutations.
Supplied concrete Origin on staff writes must match STAFF_BASE_URL. Public inquiry
and checkout origins must match PUBLIC_BASE_URL. An absent Origin can use a matching
Referer or affirmative `Sec-Fetch-Site: same-origin`. `Origin: null` requires that
same-origin Fetch Metadata signal, including for already-open no-referrer pages.
Requests with no provenance, opaque cross-origin requests and sibling-origin
requests are rejected. Staff CSRF validation still runs separately. Rate limits,
honeypot protection and provider signature checks remain. No credentialed CORS added.

Helmet explicitly sends `Referrer-Policy: same-origin`, preserving native form
Origin/Referer on this host without exposing staff paths to other websites.
The default `no-referrer` caused an observed production Edge login POST to send
`Origin: null`, no Referer, and `Sec-Fetch-Site: same-origin`, producing the reported
403 before password validation. This is browser behavior, not a bad origin variable.

## Manual prerequisites

The staff DNS record, dual-domain HTTPS certificate and both Beanstalk origin
properties have been reported configured by the project owner. The feature remains
undeployed; this local review has not independently verified live AWS settings.
Provider callback configuration still needs cutover verification.

1. Add the staff DNS record at the existing DNS provider, targeting the same
   Beanstalk environment as the public record. Do not create another hosted zone.
2. Check the existing HTTPS certificate. It must cover both exact names or
   `*.4-04.is404.net` (not merely `*.is404.net`). If needed, use a standard
   non-exportable ACM public certificate on the existing listener; complete its
   DNS validation. Retain public-host coverage.
3. Ensure the existing listener/proxy forwards both names to the same application.
   Extend any public-host-only listener rule. Do not provision a second target
   environment. Keep `/health` as the health check.
4. Verify the current Beanstalk proxy chain and security groups: the application
   retains `trust proxy = 1` for its immediate proxy and X-Forwarded-Proto handling.
   The managed proxy must sanitize forwarding headers, and instances must not
   accept untrusted direct traffic. Host dispatch itself ignores forwarded Host.
   Live AWS topology has not been inspected by this implementation.
5. Set the two origin properties above. Privacy policy remains
   `https://srca.4-04.is404.net/privacy-policy`.
6. Stripe's endpoint remains
   `https://srca.4-04.is404.net/api/public/stripe/webhook`; preserve the signing
   secret and subscribed events. Success/cancel URLs use PUBLIC_BASE_URL.
   Verify delivery in the provider dashboards after cutover; callbacks are not redirected.

## Validation and rollback

Run `npm ci`, `npx playwright install chromium`, and `npm test`. CI uses
`npx playwright install --with-deps chromium`. `npm test` runs both unit/integration
and real HTTPS browser tests; `npm run test:browser` runs the browser portion alone.
On Windows an installed Edge can be used with `$env:BROWSER_CHANNEL='msedge'`.
Tests use isolated persistence/providers and IndexedDB, with no live writes or
payments. The browser suite runs the production Express stack behind a local TLS
proxy, inspects actual browser headers, and exercises login/MFA, admin forms,
logout, CSRF rejection, hostile sibling forms, and public inquiries with/without JS
and under the legacy no-referrer policy. Package with the existing PowerShell
script using an unused output filename. Tests and dev dependencies are not runtime
application code. New runtime files are covered by the existing packaging allowlist.

After approved deployment, check both HTTPS hostnames, cookies, MFA, permissions,
public inquiry delivery, publish/unpublish and consent behavior, Stripe test-mode
checkout/webhook, and a real device's offline/sync cycle.
The workflow also checks both hosts' public/staff routing boundaries.

If rolling back, coordinate provider settings and device activity. The old version
serves mixed routes on both hosts. Restoring
the old version removes hostname isolation; it is not a security-preserving rollback.
Do not drop tables, reset sessions globally, remove DNS/certificate coverage, or
clear device storage as part of rollback. Prefer a forward fix if feasible.
