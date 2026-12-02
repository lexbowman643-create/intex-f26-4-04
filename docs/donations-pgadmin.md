# Production donation migration using pgAdmin

Apply this migration to the existing `intex` database before deploying the new
application. No new infrastructure is needed. Keep the existing sandbox Stripe
key and sandbox endpoint signing secret. This procedure has not been run against
production by this change.

## Safety and compatibility review

The migration adds four columns, two tables and indexes. It does not drop columns,
delete records, change donation IDs, rewrite webhook receipts, or change test/live
flags. Legacy invoice identifiers are copied, leaving the old identifier intact.
Previously recorded full refunds receive their original amount as the refunded
balance; reconcile historical partial refunds from Stripe after deployment.

Old application code can still use the expanded schema. The new application also
recognizes legacy renewal rows written after migration. Avoid deliberately running
old and new webhook processors concurrently: the old processor does not implement
the new transaction and invoice uniqueness guarantees. Application rollback is
schema-compatible, but restores the old accounting defects; it is not a financial
reconciliation strategy. Keep the expanded schema during rollback.

ALTER TABLE and the unique-index build take locks. Use a quiet maintenance window;
the timeouts below abort rather than wait indefinitely. Duplicate historical
invoice IDs cause the entire transaction to fail, preserving all records. Do not
delete financial rows to force the migration through. Investigate duplicate IDs
and agree on a reconciliation before retrying. Back up using the existing database
backup procedure before beginning.

## Exact Query Tool procedure

1. Connect pgAdmin to the existing production server using its existing TLS/CA
   settings, select database `intex`, and open Query Tool as `srca_owner`. Use one
   Query Tool connection for all steps. Do not run the full schema or seed scripts.
2. Run this preflight and save the results with the deployment record:

   ```sql
   SELECT current_database(), current_user;
   SELECT count(*) AS donations, sum(amount_cents) AS gross_cents,
          count(*) FILTER (WHERE is_test) AS test_rows FROM public.donations;
   SELECT count(*) AS event_receipts FROM public.donation_events;
   SELECT provider_payment_id, array_agg(donation_id) AS donation_ids
   FROM public.donations
   WHERE provider = 'stripe' AND left(provider_payment_id, 3) = 'in_'
   GROUP BY provider_payment_id HAVING count(*) > 1;
   ```

   Stop if the database/user differ from `intex`/`srca_owner`, or duplicates appear.
3. Start an explicit transaction. Execute this exact block:

   ```sql
   BEGIN;
   SET LOCAL search_path = public;
   SET LOCAL lock_timeout = '5s';
   SET LOCAL statement_timeout = '60s';
   DO $$ BEGIN
     IF current_database() <> 'intex' OR current_user <> 'srca_owner' THEN
       RAISE EXCEPTION 'Expected intex database and srca_owner role';
     END IF;
   END $$;
   ```

4. In that SAME Query Tool connection, replace the editor text with the entire
   contents of [`owner-defaults.sql`](../srca-admin/db/owner-defaults.sql), and
   execute it. Then replace the editor text with the entire contents of
   [`donation-upgrade.sql`](../srca-admin/db/donation-upgrade.sql), and execute it.
   These are plain SQL files, with no psql commands. Do not commit between files.
5. Execute these explicit grants and verification queries in the same transaction.
   Explicit grants also repair permissions if the new tables already existed:

   ```sql
   GRANT SELECT, INSERT, UPDATE, DELETE ON public.donation_payments,
     public.donation_charge_refunds TO srca_app;
   GRANT SELECT ON public.donation_payments,
     public.donation_charge_refunds TO srca_readonly;
   SELECT count(*) AS donations, sum(amount_cents) AS gross_cents,
          count(*) FILTER (WHERE is_test) AS test_rows FROM public.donations;
   SELECT count(*) AS event_receipts FROM public.donation_events;
   SELECT column_name, data_type, is_nullable, column_default
   FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'donations'
     AND column_name IN ('provider_invoice_id', 'refunded_cents',
       'subscription_status', 'subscription_event_created');
   SELECT indexname, indexdef FROM pg_indexes
   WHERE schemaname = 'public' AND indexname = 'donations_invoice_unique';
   SELECT has_table_privilege('srca_app', 'public.donation_payments',
     'SELECT,INSERT,UPDATE,DELETE') AS payments_access,
     has_table_privilege('srca_app', 'public.donation_charge_refunds',
     'SELECT,INSERT,UPDATE,DELETE') AS refunds_access;
   SELECT donation_id, provider_payment_id, provider_invoice_id
   FROM public.donations WHERE left(provider_payment_id, 3) = 'in_';
   ```

   Confirm all four columns and the unique index exist, both permission checks
   are true, and copied invoice identifiers match. Counts and gross cents must
   not decrease; concurrent old-application traffic may increase counts before
   the migration acquires its locks. Investigate unexpected differences.
6. If every statement succeeded and checks pass, execute `COMMIT;` immediately.
   On ANY SQL error, timeout or failed check, execute `ROLLBACK;` immediately.
   Do not leave this transaction open while investigating: it holds table locks.
   A failed transaction must be rolled back before retrying the entire procedure.

The migration can be rerun. Do not remove columns or tables on application rollback:
they may contain new payment/refund records. Never restore an old backup over newer
financial records as a routine rollback.

## Deployment and verification after approval

Pushing this feature branch and opening its PR do not deploy. **Merging into `main`
triggers the existing production deployment workflow.** Keep the PR unmerged until
the migration is committed and deployment is approved. Record the existing
Beanstalk application version for application rollback; no infrastructure change
is required.

1. Confirm CI passes, the migration is committed, and both Stripe secrets remain
   sandbox credentials. Never paste credentials into PRs or logs.
2. After approved deployment, verify the requested version and healthy environment
   in the existing deployment workflow. Both hosts' `/health` must return `200 ok`.
   Public `/login`, `/app/` and `/api/app/session` must return 404. Staff `/login`
   and `/app/` must return 200; unauthenticated staff `/api/app/session` returns 401.
3. In an actual browser, verify staff login, MFA, an authorized admin form and
   logout. Confirm same-origin submissions succeed and cookies remain Secure,
   HttpOnly, SameSite=Lax and host-only. Submit an identifiable public inquiry and
   verify its CRM entry. Check field login/sync and the documented hostname
   migration in [hostname-separation.md](hostname-separation.md).
4. Follow [the sandbox verification steps](donations.md#sandbox-verification):
   complete one-time and monthly test gifts, verify signed webhook HTTP 200,
   staff Test gifts and CRM history, and unchanged real-donation totals. Confirm
   the first monthly invoice creates only one gift. Redeliver a webhook and verify
   no duplicate record. Exercise renewal, failed-then-paid invoice, partial/full
   refund and subscription cancellation using Stripe sandbox tools only.
5. Inspect application errors and failed Stripe deliveries. A Checkout redirect
   alone is not evidence of persistence. Reconcile earlier affected sandbox gifts
   with the documented helper, preserving original event receipts. If verification
   fails, stop rollout and investigate or restore the recorded application version;
   retain the expanded database schema and all financial history.
