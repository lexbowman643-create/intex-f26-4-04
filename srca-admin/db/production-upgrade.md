# Production PostgreSQL upgrade

Run [verify-production.sql](verify-production.sql) in the pgAdmin Query Tool while
connected to the intended database. Run the whole script. It uses a read-only
transaction and reports missing or different tables, columns, constraints,
indexes, sequences, owners, and effective privileges. An empty result means
the required checks passed. Retired-table rows are informational. Inspect
differences in constraint or index text before acting on them, since PostgreSQL
versions can display equivalent definitions differently.

## What to verify

| Area | Required schema and access |
| --- | --- |
| Admin and field baseline | Auth, sessions, audit, businesses, entries, photos, consent, and conflicts. These are prerequisites for the upgrade script. |
| Admin features | `app_settings`, `projects`, business coordinates and description, CRM contacts, inquiries, notes, people, pillars, triage overrides, and email outbox. Newsletter consent and confirmation fields are added to the existing `contacts` table; there is no separate subscriber database. |
| Content and consent | `content_items`, `content_versions`, both story photo columns, and `entry_photos.withdrawn_by`. |
| Donations | `donations` and `donation_events`, with the keys and indexes in the current schema. Facebook sign-in was removed: `staff_identities` and `facebook_deletion_requests` are dropped. |
| Field reporting | `entry_workers`, `time_shifts`, their keys and indexes, and `field_entries.hours_from`. Legacy reports retain their totals. Existing reports with named worker rows are tagged `people`. |
| CRM AI | Expanded `inquiries_ai_source_check`, three review columns, five draft columns, and their constraints. Existing AI suggestions with no review status are tagged `approved` to match the previous workflow. |
| Permissions | `srca_owner` owns the application objects. `srca_app` needs normal application DML and sequence access, with append-only audit writes. `srca_readonly` needs table reads. Check database and schema permissions separately using the findings and `roles.sql`. |

## Apply after review

Rehearse [migrate-production.sql](migrate-production.sql) on a restored
backup, re-run verification, and resolve remaining differences before scheduling
the production change. Run the migration as `srca_owner` on the existing
INTEX database. It is transactional and has a five-second lock timeout.
If pgAdmin reports an error, issue `ROLLBACK;` and inspect the error before
retrying. The script creates missing feature objects, refreshes the AI source
check, backfills status labels, and repairs application grants. It assumes
existing tables have the expected owner and compatible definitions. A
partially created table or a conflicting custom constraint may need a
targeted repair based on verification results.

Newsletter signups use the existing contacts table and approved-newsletter
audience. The migration adds consent, confirmation, token-expiry, and existing
unsubscribe fields, then backfills consent/confirmation dates for current
opt-ins. Run and verify this migration before deploying the application code.

## Destructive changes for separate review

- The canonical `schema.sql` drops `milestones`, `application_scores`,
  `rubric_criteria`, `university_applications`, `university_problems`, and
  `donor_updates`. The migration preserves all six tables. Export and review
  their data before approving any cleanup.
- The canonical schema deactivates legacy `viewer` accounts, changes their
  role to `editor`, and deletes the `viewer` role row. Review those accounts
  separately. The migration preserves their current state.
- Business reports no longer use the revenue field in the app. PostgreSQL
  still stores it in `field_entries.monthly_revenue_sbd`. Keep that data.
- The CRM fix applies to future sends. Review old failed or unconfigured
  outbox entries against the inquiry history before correcting old response
  timestamps or draft statuses. A contact may have been answered separately.
