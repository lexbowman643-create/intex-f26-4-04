# PR #6 into PR #8: donation reconciliation

Foundation: [PR #8](https://github.com/lexbowman643-create/intex-f26-4-04/pull/8),
`feature/separate-websites`. Source of incorporated features:
[Daniel's PR #6](https://github.com/lexbowman643-create/intex-f26-4-04/pull/6),
`reconcile/stripe-donations`. Both complete changesets were reviewed against their
merge bases. This is a selective reconciliation, not a merge of the two branches.
PR #6 remains open and unchanged.

Reviewed heads: PR #6 `1d5b619bfad6e1a1e0e1d75a35e8c2b7b64b4dc0` and
PR #8 foundation `b9eb4b456093016bc9a845c5d2f7be90d2a62321`.

## Incorporation map

| PR #6 change | Result in PR #8 |
| --- | --- |
| Referral token, visit and share tables; donation attribution and celebration timestamp | Incorporated into the combined additive migration, canonical schema and full production migration. Added source-donation uniqueness and server-owned mode classification. |
| Opaque referral links, 30-day attribution and sharing actions | Incorporated in `lib/donation-sharing.js` and Checkout. Monthly renewals inherit original attribution. Admin Donations reports visits, actions initiated, confirmed original gifts and net referred revenue including renewals. |
| Pass the Impact Forward, Facebook/Instagram/X/copy-link, confetti | Incorporated in the public renderer, JS and CSS. Fixed the broken/duplicated CSS block and `copy` versus `copylink` mismatch. Clipboard feedback reflects actual success; Instagram copies a caption/link for manual posting. Reduced-motion preferences are respected. |
| Once-only celebration and status endpoint | Retained intent; implementation uses a locked donation row and a unique source index in one transaction. Repeated/concurrent checks return the same token. Unknown, pending, failed, cancelled and refunded payments never show payment success or unlock sharing. |
| Optional presentation experience | Incorporated, server-controlled by `PRESENTATION_MODE=on`, default unset/off. Supports $0–$10,000 simulation, clearly labeled, no Stripe calls or donation/analytics writes. A browser query cannot enable it. Normal Checkout and recorded-demo endpoints are unavailable while presentation mode is on; signed webhook processing remains available for previously initiated payments. |
| Retryable unconfigured webhook response | Incorporated as HTTP 503. Bad signatures remain HTTP 400; transaction failures remain retryable HTTP 500. |
| Stripe SDK provider, async boot configuration, Secrets Manager retrieval | Not incorporated. PR #8's single Stripe client, current API version, both-credential gate and existing Beanstalk-provided credentials remain authoritative. No new dependencies or secret retrieval path. |
| Alternate invoice/refund accounting | PR #8 retained: atomic event/payment/CRM writes, first monthly invoice and renewal accounting, partial/full refunds, subscription lifecycle, separate test/live totals and sandbox reconciliation. |
| $10,000 ordinary donation cap | Existing PR #8 $1–$25,000 public donation bounds retained. Presentation alone uses PR #6's $0–$10,000 range. No unrelated donation policy change. |

PR #8's staff origin fix, hostname boundaries, CSRF, host-only secure cookies,
authentication/MFA, public inquiries, publishing, field synchronization and provider
URLs remain intact. No infrastructure or Stripe production settings were changed.

## Safety and reporting behavior

- Status, visit and share operations are POST-only, same-origin validated and
  `Cache-Control: no-store`. They issue no staff cookies and expose no donor PII.
  URLs use the configured public origin. Status limits are 30/minute/IP; visit and
  share share a 30/10-minute/IP allowance, separate from the 5/10-minute form quota.
  These use the existing process-local rate-limiter pattern: limits reset on restart
  and apply per running application instance, not as a global distributed quota.
- Token creation is protected by both the source donation row lock and a unique
  database index across instances. Token creation and celebration claim commit
  together; failed transactions are retryable. Refresh returns the existing token.
- Referrals must match the configured payment mode and source donation mode, be
  backed by a paid donation, and be younger than 30 days. The browser cannot choose
  the analytics mode. Events store mode at ingestion; reports filter event,
  referral and donation modes independently. Expired links still open the donation
  page but create no new tracked visits or attribution.
- Legacy anonymous activity from PR #6 is retained but defaults to test because its
  original runtime mode cannot be proven. Real reporting excludes that activity.
  Pending gifts never count as conversions; refunds reduce referred net revenue;
  renewals contribute revenue without counting as new original referred gifts.
- Thank-you HTML starts with an unconfirmed state even with JavaScript disabled.
  The browser unlocks the sharing experience only after a committed paid-record
  response. A sandbox confirmation and its sharing caption explicitly say test.
  Presentation markup is generated only while the server flag is on and explicitly
  describes a simulation, never a successful real donation.

## Tests retained and adapted

All PR #8 regression tests remain. PR #6's useful scenarios were retained against
the unified implementation rather than copying its SDK-specific mocks:

| PR #6 scenario | Unified coverage |
| --- | --- |
| Amount validation and defaults | `donations.test.mjs`, using the preserved public limit; presentation bounds in `donation-sharing.test.mjs` |
| Duplicate webhook and referral token creation | Existing real PostgreSQL-engine event tests plus concurrent referral status/token uniqueness test |
| Unconfigured webhook / invalid signatures | Hostname HTTP 503 test plus exact-byte HMAC and invalid-signature HTTP tests |
| Delayed payment, async success/retry and failure | Sharing tests apply actual events to the isolated database and assert that pending/failed states cannot celebrate |
| Mid-transaction failure and retry | Existing SQL rollback test covers receipt, donation, payment mapping and CRM writes together |
| Presentation default-off, server gate, $0 support, no writes, normal form retained | API tests plus actual browser form submission and query-flag rejection |

Additional regressions cover old-schema and legacy-referral migrations, retained
financial/referral history, safe duplicate-source aborts, repeated upgrades,
permissions, cross-mode analytics and attribution, expiry, origin rejection,
rate limits, canonical URLs, and actual browser copy-link/visit behavior. Browser
tests use the real public renderer and API with isolated PGlite data, not production
Stripe credentials. The HTTPS browser suite continues testing actual generated
headers for staff login/MFA/logout, admin forms and public inquiries.

## Manual rollout (requires approval)

Use [the updated pgAdmin instructions](donations-pgadmin.md) for the single combined
migration and explicit application/read-only/sequence grants. Do not apply both
branches' schema files independently. Existing duplicate invoices or source tokens
abort safely and need reviewed reconciliation; the migration never deletes them.
Keep expanded tables/columns during application rollback.

Keep Stripe sandbox credentials and leave `PRESENTATION_MODE` unset/off. After an
approved deployment, verify delayed-payment messaging, one-time/monthly Checkout,
signed webhook receipts, refunds, subscription status, staff/CRM test labels and
referral metrics; follow the checklist in the pgAdmin runbook. Presentation can be
tested locally with the flag on, then switched off; this work does not turn it on
in production. Production webhook/CRM verification still requires authenticated
access and deployment approval. Neither PR is merged and no production SQL or
deployment is executed by this reconciliation.
