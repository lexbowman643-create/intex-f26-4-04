# BYU Fall 2026 INTEX — Team 4-04

Project repository for Solomon Rise & Care Association.

## Shared deployment, separate websites

Production serves the charity website at https://srca.4-04.is404.net and staff
operations (including `/app/`) at https://staff.4-04.is404.net.
See [hostname separation](docs/hostname-separation.md) before rollout.
Both origins are required production environment properties; no new infrastructure or database is needed.

## Local application

Automatic production deployment and rollback: [deployment guide](docs/deployment.md).
Pushes to main run tests, package the apps, and deploy to the existing Beanstalk
environment using GitHub OIDC. Manual dispatch is permitted from main only.

From the repository root, run `npm install`, then `npm start` (PowerShell may
require `npm.cmd`). Open http://localhost:3001: public pages at `/`, staff at
`/admin`, and the offline field app at `/app/`. `PORT` overrides 3001.
Before the first test run, use `npx playwright install chromium webkit` (CI also installs
browser system dependencies). `npm test` runs integration, production-configuration,
and real HTTPS browser form/security checks. `npm run test:unit` runs without a browser.
The existing folder-level preview commands still work. Without database
configuration, local development can use in-memory fixtures with password sign-in. Production requires PostgreSQL.

The deployment entry point is `srca-admin/server.js`. Bundle the repository
contents with the root package.json/package-lock.json and both application
folders and `certs/`. Exclude `.git`, `.env` files, node_modules, and local uploads.
Root installation installs admin dependencies from its existing lockfile.
No build step or second Node process is needed.

### Production configuration

- `NODE_ENV=production`, `SESSION_SECRET`, and the database settings below.
- Generate a secret with `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
  Production requires at least 64 hexadecimal characters and rejects obviously
  repetitive values. Use cryptographic randomness; validation cannot prove entropy.
- Database: `RDS_HOSTNAME`, `RDS_PORT`, `RDS_DB_NAME=intex`, `RDS_USERNAME=srca_app`,
  `RDS_PASSWORD` (or corresponding PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD).
- The official public AWS RDS CA bundle is included as `certs/global-bundle.pem`
  from https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem. Set
  `PGSSLROOTCERT=/var/app/current/certs/global-bundle.pem` on Beanstalk.
  Keep it current when AWS rotates certificates. TLS verifies both the server
  certificate and hostname. `PGSSL=off` is permitted only outside production.
  See [AWS RDS TLS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html).
- Set `PHOTO_BUCKET` and `AWS_REGION`, with the instance role's S3 permissions
  described in srca-admin/README.md. Local uploads are not durable on Beanstalk.
- Configure HTTPS and the load balancer health-check path `/health` (HTTP 200).
  This is liveness only: it bypasses redirects, sessions and database queries.
  Database outages leave public pages/health available; staff database operations
  return an error rather than saving records to temporary storage. Invalid production configuration prevents startup.
- Keep secrets in deployment settings/secret storage, never in the bundle.
  Production ignores the development `.env` file.

### Database maintenance

The production application uses the existing PostgreSQL database. Application deployments do not apply SQL. Treat `srca-admin/db/schema.sql` as initialization for an empty database. It contains migration-era cleanup statements, so replaying it against populated RDS is unsafe. Review and coordinate any narrowly scoped upgrade with the database owner before applying it. The operational unification uses existing tables and columns.

### Staff workflows and metric definitions

| Measure | Source and action |
| --- | --- |
| People served | Sum of recorded service encounters on approved reports in scope. A repeat encounter may count again. Staff select **People served** for pillar-only activity or enter a count on a business report. |
| Active businesses | Count of active business rows in scope. **Businesses** manages names, locations, pillars and activation. A business appears on the map once it has coordinates and an eligible approved business report. |
| Total employees | One identity per active Staff account in scope. Add or deactivate that account in **Staff accounts**. Manager and Admin roles are excluded. The database has no roster for workers without Staff accounts. |
| Approved field entries | Every approved report in the same scope as the filtered **Field entries** page. Review, rejection and reopening change the totals immediately. |
| Field review progress | Approved plus rejected reports divided by all submitted reports in scope. Pending reports remain in the denominator. Empty populations have no percentage. |
| Inquiry completion | Completed contacts divided by unarchived contacts with a non-spam inquiry. Duration runs from the first qualifying inquiry to recorded completion. Open work uses New, Contacted and In conversation. |
| Donations and donors | One history of all confirmed gifts, including renewals and historical providers. Confirmed USD amounts less refunds form the net total. Identified donors are distinct normalized donor email identities, with a linked contact as fallback. Refunds adjust net value; the confirmed transaction stays in history. Status and dates filter both the history and CSV. Stripe accepts sandbox credentials only. |

The dashboard links to the records behind its headline totals. The reports and inquiry completion panels show observed progress without assuming target values. Historical November 2026 figures are managed in **Site Content → Historical impact figures**, separately from field reports. Public business counts use the latest eligible approved report for each active business. The map groups eligible activity by province. Names, exact locations, report months and per-business worker counts stay in the staff portal. Public worker counts are report snapshots, so a person can appear in more than one snapshot and those figures differ from the employee roster. Public service encounters use the same approved-report calculation as the global staff total. The legacy Projects table has no report link, so it does not drive map pins.

CRM classification and draft replies use minimized inputs and retain human review. Newsletter figures are rendered from approved cited reports, with AI used to select source IDs and a deterministic fallback when unavailable. Outbound prototype communications require an exact address in `PROTOTYPE_MAIL_RECIPIENTS`. Staff sign-in codes use the configured staff email flow. Consent and archive rules still apply.

See the [admin guide](srca-admin/README.md), [payment safeguards](docs/donations.md), and [deployment and rollback](docs/deployment.md).

## IS 404 pull request workflow

1. Update your local `main` and create a branch for your task, such as `feature/donation-form`.
2. Commit and push to that branch, then open a pull request targeting `main`. Describe the change and how you tested it.
3. Ask a teammate to review. Address feedback and merge through GitHub after approval.
4. Save the URL of at least one pull request merged into `main` for the IS 404 submission.

## Secrets

Store credentials in local environment files or the deployment platform’s secret settings. Before staging files, check that local `.env` files are ignored. Any committed `.env.example` should contain placeholders only.

## SRCA university partnership scope

SRCA consolidated university partnerships and student project proposals into the
general Contact form and the staff CRM. Visitors can choose **University
partnership or student project**, include their program and describe their proposal.
Staff can filter **Inquiries & contacts** by that category and use the existing
assignment, review, notes, reply and completion workflow.

The project board, applications, rubric scoring and milestone funding workflows
are retired. Historical records remain in their existing tables. The inquiry flow
uses the existing university category and program field, so this change requires
no database migration.
