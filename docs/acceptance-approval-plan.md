# Remaining approval and acceptance plan

No action in this plan has been executed merely because it is documented. The user explicitly reserved production writes, external provider calls, credential/security changes, merging and deployment for approval.

## Content cleanup

Approve only content item **1**, **Test Content**, `/post/test-web-address`: in Site content choose **Take off the public site**. Preserve all versions and unrelated/demo records. Verify News no longer lists it, its public URL returns 404, and its history is still present. No direct SQL deletion is needed.

## Fictional provider evaluation

Approve at most 54 classification requests using the existing configured provider/model and the committed fictional evaluation dataset, with a proposed **$2 maximum budget** after confirming the actual model/tier rates fit that budget. Provision the credential through an approved environment/secret mechanism, never chat, command arguments or Git. No real inquiry text is sent. Run `scripts/evaluate-triage.mjs --provider --approved-external --output=<evidence-path>` only after approval. Stop if the configured model is unavailable or pricing cannot be confirmed; switching models needs a separate decision. Report all rule fallbacks separately and actual token usage. Draft-response quality is not established by a classification test.

## Hosted accounts, SES and Stripe

The existing admin browser session permits current read-only review; it is not a designated disposable QA identity. Provide/designate an existing QA account, authorized recipient inbox, and permission for a bounded set of labeled synthetic records before hosted persistence/photo tests. Account creation and any email sent to a recipient require approval. Do not assume the displayed sender address is the approved recipient.

For SES: approve one delivery check to the designated inbox, then login-code delivery to the designated administrator inbox. Confirm SES verified identities, production/sandbox limits, outbox status and actual receipt. Bounce testing can use the SES simulator after approval. Do not send messages to real donors.

For Stripe: approve sandbox-only one-time and monthly test checkout plus cancellation/webhook processing using Stripe test payment data and the designated inbox. Verify test mode again, the application record, signed webhook reconciliation and any expected receipt. Do not charge a real card. Recurring test subscriptions must be canceled after verification. This creates hosted test records and can send emails, so it is not covered by read-only authorization.

## MFA transition without administrator lockout

1. Confirm a named active administrator has a known working password, access to its registered inbox, and no unexpected forced-password-change requirement. Do not change credentials as part of this check.
2. While bypass remains enabled, verify real SES delivery to the designated inbox and ensure AWS console access remains available for recovery. Local full-MFA tests already cover code expiry, one-use rules, attempt limits and session invalidation.
3. Agree a brief maintenance window and an explicitly authorized rollback operator/procedure. **Existing sessions created under bypass will be invalidated when bypass is turned off; keeping an admin tab open is not a recovery mechanism.**
4. Only after explicit approval set `MFA_TEST_MODE=off` (or remove it), wait for the environment update, then use a fresh browser context for password plus delivered code. Verify admin access and logout/login again without logging codes.
5. If delivery/authentication fails, the authorized AWS operator follows the preapproved rollback. Restoring bypass weakens security and requires that explicit recovery authorization. Investigate before repeating; do not create an undocumented permanent bypass.

## Credentials, obsolete configuration and database security

- Previously exposed Gemini key: create replacement, update the approved secret/config reference, validate only with approved fictional calls, then revoke the exposed credential. Do not print either value. Key rotation and configuration reload require approval.
- Remove obsolete `FACEBOOK_APP_ID` and `FACEBOOK_APP_SECRET` only after confirming no active consumer. Do not remove ordinary Facebook sharing links or drop database tables under this task.
- RDS: first confirm the application security-group path and the team's normalization/admin access requirements. Propose removing the unrestricted TCP 5432 source while retaining app-SG ingress. If a temporary administrative IP is essential, obtain its exact approved /32 and expiry. Separately schedule conversion to private-only access with a verified administrative path; do not risk disrupting the application or normalization session.
- Review current role attributes/table/sequence/default privileges with `scripts/review-db-permissions.sql`. No password hashes or record data are selected. Prepare a minimal privilege diff for approval; do not grant broad privileges or run migrations speculatively.
- Backups: one-day retention is currently enabled. Propose a longer retention period and an isolated restore drill with cost/cleanup approval. Do not overwrite production or interpret configured retention as a successful restore test.
- Hosted newsletter schema is incomplete. Reconcile only the needed objects in a separate reviewed change coordinated with normalization; no schema migration is included in this application release.

## Coordinated release

Review the draft PR and passing checks; obtain explicit merge/deploy approval. Production deployment is automatically triggered by a push/merge to `main`, so merge approval must also cover that automatic deployment. Do not merge merely because CI passes. Record the previous application version, watch the existing pipeline, then verify version/health and targeted public changes. No production configuration or database migration is bundled into this release. The already deployed photo commit is the base, not a duplicate patch.

## Physical and human acceptance

Installed Android/iOS PWA: camera and gallery chooser behavior; cancel/remove previews; consent; permissions; ten photo entries offline through app termination/device restart; reconnect/resume; storage pressure and OS background scheduling. Use labeled isolated data or explicitly approved hosted records. Screen-reader traversal and unresolved image/SVG contrast judgment, content/consent accuracy and client acceptance require human review. No blanket rerun of completed local CRM/publishing/offline workflows is needed.
