# Donation sandbox rollout and recovery

This change keeps the existing Beanstalk application, PostgreSQL database, and
public/staff hostname boundaries. It does not enable live payments or provision
infrastructure. Do not deploy before the additive database migration is applied.

PR #6's referral/sharing and presentation features have been reconciled into
PR #8. See [the reconciliation record](donation-pr-reconciliation.md) for the
incorporation map, security changes, test mapping and intentional exclusions.

## What changed

- Both `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are required for Stripe
  Checkout. With neither set, the existing clearly labelled demo remains. With
  partial/invalid configuration, checkout is unavailable instead of creating an
  unverifiable payment. Environment settings are read at process startup.
- Stripe API calls use version `2025-03-31.basil`, a bounded timeout, and mode
  validation. Checkout keeps idempotency keys and configured public return URLs.
  This rollout uses sandbox keys only; no live keys or provider settings changed.
- The event receipt, donation, payment mapping, refund total, and CRM writes are
  committed in ONE PostgreSQL transaction. Any failure returns a retryable error
  and rolls back the event receipt too. Repeated event IDs and repeated invoice
  objects cannot create extra gifts. Different events for one payment preserve
  existing refunds and never downgrade paid gifts to failed.
- `invoice.paid` books BOTH the first monthly gift and renewals. Checkout merely
  links the subscription. Invoice IDs and PaymentIntent IDs have separate storage;
  invoice payments support multiple payments, pagination, and older event shapes.
  Failed invoices remain visible and can become paid on a later successful retry.
- Charge-refund totals are cumulative per charge, so partial/full refunds and
  duplicate/stale notifications do not double-subtract. Partial refunds retain
  paid status with an explicit refunded amount; full refunds have refunded status.
  Totals show payment amounts less recorded refunds, grouped by original paid date.
  Subscription lifecycle events maintain the active-subscription count.
- Test gifts have explicit labels on public pages, staff donation rows, exports,
  dashboard totals and CRM history. Test and real totals remain separate. Financial
  history retains the existing admin-only `donations.view` permission. New test
  contacts stay `New`; existing contact details/status are not overwritten.
- The thank-you URL alone never marks a donation paid. Only verified events do.

## Existing database upgrade (manual, before deployment)

For exact pgAdmin Query Tool steps, transaction handling, grants, checks and
rollback guidance, see [the production migration runbook](donations-pgadmin.md).

Using the existing owner connection and CA configuration documented in the main
README, run from this checkout:

```text
psql -W -v ON_ERROR_STOP=1 --single-transaction -f srca-admin/db/owner-defaults.sql -f srca-admin/db/donation-upgrade.sql
```

This adds invoice/refund/subscription columns, two payment/refund mapping tables,
and referral, visit and sharing-action tables with test/live classification.
The normal full `schema.sql` and `migrate-production.sql` also include the
upgrade. Owner default grants must be established BEFORE creating the tables.
No database reset or data deletion is required. Re-running the upgrade is safe.
Legacy invoice IDs are copied into the invoice column; the old column is retained
for compatibility until payment reconciliation supplies the actual PaymentIntent. Legacy recorded
full-refund balances remain excluded from net totals until reconciled with Stripe.

The unique invoice index intentionally fails if historic duplicate invoice rows
exist. Inspect and reconcile those records; do not silently delete financial data:

```sql
SELECT provider_invoice_id, array_agg(donation_id), count(*)
FROM donations WHERE provider_invoice_id IS NOT NULL
GROUP BY provider_invoice_id HAVING count(*) > 1;
```

If the transaction rolled back, inspect legacy `provider_payment_id LIKE 'in_%'`
instead. Keep a database backup according to the existing operational procedure.

## Stripe sandbox endpoint

Keep sandbox credentials and the existing endpoint:
`https://srca.4-04.is404.net/api/public/stripe/webhook`.
Verify that its event subscriptions include:

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.async_payment_failed`
- `checkout.session.expired`
- `invoice.paid`
- `invoice.payment_failed`
- `charge.refunded`
- `customer.subscription.created`
- `customer.subscription.updated`
- `customer.subscription.deleted`

The webhook retains raw-body signature verification and requires no browser
session or CSRF token. Other public form submissions retain their origin checks.
Sandbox events are rejected if their mode disagrees with the configured key.
Unknown refund payment mappings return an error for retry rather than silently
acknowledging an unrecorded refund. If the account receives unrelated payments,
investigate unmatched events instead of assuming they are SRCA donations.

## Sandbox verification

The initial production probe returned the local demo checkout. After the owner
confirmed configuration, a fresh browser check successfully created Stripe
`cs_test_` sessions on the production public hostname:

- One-time $1: hosted Checkout showed Sandbox; Stripe's 4242 test card completed
  checkout and redirected to `/donate/thanks` with a test session ID. The test
  identity was `SRCA Sandbox Verification`, `srca-sandbox-verification@example.invalid`.
- Monthly $1: hosted Checkout showed Sandbox and "$1.00 per month". This session
  was left unpaid; no recurring subscription was started.
- Additional incomplete test/demo sessions from diagnostic probes remain pending.

No live payment was enabled or attempted. No authenticated AWS/Stripe management
or staff session was available to inspect delivery receipts or production records.
The successful Checkout redirect is not proof of webhook persistence. The code
fixes and additive migration have not been deployed by this work.

From an authorized environment containing the sandbox credentials and existing
database connection, this helper verifies Stripe's sandbox balance response and
creates one $1 one-time and one $1 monthly pending TEST session:

```text
node srca-admin/scripts/verify-stripe-sandbox.js
```

The helper refuses live keys and never submits card data. Open the returned
`cs_test_` Checkout URLs; confirm Stripe displays its test/sandbox indicator.
Use Stripe's documented test card, never a real card. After completion:

1. Confirm webhook delivery is HTTP 200 in Stripe Workbench, including invoice.paid
   for the first monthly gift. Do not count the browser redirect as confirmation.
2. Check `/admin/donations?view=test`, dashboard Test gifts, and the linked CRM
   contact. Real totals must remain unchanged.
3. Redeliver the same event and confirm a duplicate acknowledgement with no new gift.
4. Using Stripe sandbox tooling, exercise a renewal, failed-then-paid invoice,
   partial refund, full refund, and subscription cancellation. Check net amounts,
   PaymentIntent mapping, and active subscriptions. Do not create live payments.

Checkout creation and one-time sandbox completion have been verified. Production
webhook delivery, refund/renewal scenarios and staff/CRM persistence remain pending
authenticated verification and approved deployment of the new code/migration.

## Repair earlier sandbox records

Old code could commit an event ID before the donation write. Ordinary redelivery
of that already-committed ID remains a duplicate. Do not delete event history to
work around it. After migration, an authorized operator can reconcile ONE sandbox
donation from Stripe's current Checkout/invoice/payment/charge state:

```text
node srca-admin/scripts/reconcile-donation.js DONATION_ID
```

This helper refuses live records/keys, writes separate deterministic reconciliation
receipts, preserves original webhook receipts and does not send Stripe mutations.
Run it for affected original gifts and renewal rows. Rows with neither a provider
session nor an invoice ID need manual investigation; this helper cannot infer a
missing provider identity. Legacy duplicate invoice rows must be resolved before
the unique-index migration. Keep unrelated financial records intact.

## Automated verification

`npm test` includes the real HTTPS browser suite and an isolated PGlite PostgreSQL
engine for donation transactions. Donation tests cover schema reruns, credential
gating, Checkout parameters/mode, signatures/raw HTTP bodies, rollback/retry,
concurrent duplicate events, invoice-before-Checkout ordering, object-level
deduplication, failed invoices, partial/full/stale refunds, multi-payment pagination,
subscription cancellation, sandbox reconciliation, dashboard and CRM rendering.
No test uses real credentials, sends email, or changes production data.

Provider references: [Stripe webhooks](https://docs.stripe.com/webhooks),
[invoice/payment mapping changes](https://docs.stripe.com/changelog/basil/2025-03-31/add-support-for-multiple-partial-payments-on-invoices).
