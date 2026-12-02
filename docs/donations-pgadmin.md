# Production donation migration using pgAdmin

Apply this migration to the existing `intex` database before deploying the new
application. No new infrastructure is needed. Keep the existing sandbox Stripe
key and sandbox endpoint signing secret. This procedure has not been run against
production by this change.

## Safety and compatibility review

The combined migration adds six donation columns, five tables and indexes, plus
mode classification on the three referral/analytics tables. It does not drop columns,
delete records, change donation IDs, rewrite webhook receipts, or change test/live
flags. Legacy invoice identifiers are copied, leaving the old identifier intact.
Previously recorded full refunds receive their original amount as the refunded
balance; reconcile historical partial refunds from Stripe after deployment.

It includes PR #6's referral tables and PR #8's payment accounting in ONE
`donation-upgrade.sql`; the canonical schema and full production migration include
the same block. If the earlier PR #8 migration was already applied, rerun this
combined file. Existing referral tokens, visits, shares and attribution are kept.
The new source-donation unique index aborts safely if old duplicate tokens exist.
Referral mode is backfilled from the source donation. Legacy anonymous visits and
shares have no trustworthy execution-mode provenance, so they default to test and
are excluded from real reporting. They are preserved, not silently counted as real.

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
   Check `SELECT to_regclass('public.donation_referrals');`. If it is non-null,
   also run and save the following existing-referral preflight (skip it if absent):

   ```sql
   SELECT created_by_donation_id, array_agg(referral_id), count(*)
   FROM public.donation_referrals WHERE created_by_donation_id IS NOT NULL
   GROUP BY created_by_donation_id HAVING count(*) > 1;
   SELECT count(*) AS referral_tokens FROM public.donation_referrals;
   SELECT count(*) AS referral_visits FROM public.referral_visits;
   SELECT count(*) AS sharing_actions FROM public.share_actions;
   ```

   Stop if duplicate source donations appear. Preserve all rows and investigate
   their attribution before a separately reviewed correction; this migration
   intentionally does not choose or delete duplicate tokens.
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
     public.donation_charge_refunds, public.donation_referrals,
     public.referral_visits, public.share_actions TO srca_app;
   GRANT SELECT ON public.donation_payments,
     public.donation_charge_refunds, public.donation_referrals,
     public.referral_visits, public.share_actions TO srca_readonly;
   GRANT USAGE, SELECT ON SEQUENCE public.donation_referrals_referral_id_seq,
     public.referral_visits_visit_id_seq, public.share_actions_share_id_seq TO srca_app;
   SELECT count(*) AS donations, sum(amount_cents) AS gross_cents,
          count(*) FILTER (WHERE is_test) AS test_rows FROM public.donations;
   SELECT count(*) AS event_receipts FROM public.donation_events;
   SELECT column_name, data_type, is_nullable, column_default
   FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'donations'
     AND column_name IN ('provider_invoice_id', 'refunded_cents',
       'subscription_status', 'subscription_event_created', 'referral_id', 'success_viewed_at');
   SELECT indexname, indexdef FROM pg_indexes
   WHERE schemaname = 'public' AND indexname IN
     ('donations_invoice_unique', 'donation_referrals_source_unique');
   SELECT name, has_table_privilege('srca_app', name, 'SELECT')
     AND has_table_privilege('srca_app', name, 'INSERT')
     AND has_table_privilege('srca_app', name, 'UPDATE')
     AND has_table_privilege('srca_app', name, 'DELETE') AS app_access,
     has_table_privilege('srca_readonly', name, 'SELECT') AS reporting_access
   FROM (VALUES ('public.donation_payments'), ('public.donation_charge_refunds'),
     ('public.donation_referrals'), ('public.referral_visits'), ('public.share_actions')) objects(name);
   SELECT name, has_sequence_privilege('srca_app', name, 'USAGE')
     AND has_sequence_privilege('srca_app', name, 'SELECT') AS sequence_access
   FROM (VALUES ('public.donation_referrals_referral_id_seq'),
     ('public.referral_visits_visit_id_seq'), ('public.share_actions_share_id_seq')) objects(name);
   SELECT count(*) AS referral_tokens FROM public.donation_referrals;
   SELECT count(*) AS referral_visits FROM public.referral_visits;
   SELECT count(*) AS sharing_actions FROM public.share_actions;
   SELECT r.referral_id FROM public.donation_referrals r
   JOIN public.donations d ON d.donation_id = r.created_by_donation_id
   WHERE r.is_test IS DISTINCT FROM d.is_test;
   SELECT donation_id, provider_payment_id, provider_invoice_id
   FROM public.donations WHERE left(provider_payment_id, 3) = 'in_';
   ```

   Confirm all six donation columns and both unique indexes exist, all permission
   checks are true, mode-mismatch query is empty, referral counts are preserved,
   and copied invoice identifiers match. Counts and gross cents must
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
   sandbox credentials. Leave `PRESENTATION_MODE` unset or `off`. Never paste
   credentials into PRs or logs.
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
   Confirm pending/unknown/refunded sessions never show payment success or sharing.
   After a confirmed sandbox payment, open two tabs: both must show the same referral
   link and only one should celebrate. Copy/share the link, visit it, and complete
   another sandbox gift. Only Test referral activity should increase. Check that
   share counts are labeled actions initiated, not published posts.
5. Inspect application errors and failed Stripe deliveries. A Checkout redirect
   alone is not evidence of persistence. Reconcile earlier affected sandbox gifts
   with the documented helper, preserving original event receipts. If verification
   fails, stop rollout and investigate or restore the recorded application version;
   retain the expanded database schema and all financial history.
