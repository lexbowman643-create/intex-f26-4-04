# BYU Fall 2026 INTEX — Team 4-04

Project repository for Solomon Rise & Care Association.

## Shared deployment, separate websites

Production serves the charity website at https://srca.4-04.is404.net and staff
operations (including `/app/`) at https://staff.4-04.is404.net.
See [hostname separation and field migration](docs/hostname-separation.md) before rollout.
Both origins are required production environment properties; no new infrastructure or database is needed.

## Local application

Automatic production deployment and rollback: [deployment guide](docs/deployment.md).
Pushes to main run tests, package the apps, and deploy to the existing Beanstalk
environment using GitHub OIDC. Manual dispatch is permitted from main only.

From the repository root, run `npm install`, then `npm start` (PowerShell may
require `npm.cmd`). Open http://localhost:3001: public pages at `/`, staff at
`/admin`, and the offline field app at `/app/`. `PORT` overrides 3001.
Before the first test run, use `npx playwright install chromium` (CI also installs
browser system dependencies). `npm test` runs integration, production-configuration,
and real HTTPS browser form/security checks. `npm run test:unit` runs without a browser.
The existing folder-level preview commands still work. Without database
configuration, development uses the existing demo accounts. Production never does.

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
  fail rather than saving demo data. Invalid production configuration prevents startup.
- Keep secrets in deployment settings/secret storage, never in the bundle.
  Production ignores the development `.env` file.

### After pulling database changes

Deploys never change the database. When a commit changes `srca-admin/db/schema.sql`
(new tables or columns), rerun it once on RDS as `srca_owner`. It is safe to rerun:
everything uses IF NOT EXISTS / ON CONFLICT, and no data is dropped. Until then, pages
that need the new tables show "This page needs a database update" and name the table.

```bash
export PGHOST=YOUR-RDS-ENDPOINT PGPORT=5432 PGDATABASE=intex PGUSER=srca_owner
export PGSSLMODE=verify-full PGSSLROOTCERT="$PWD/certs/global-bundle.pem"
psql -W -v ON_ERROR_STOP=1 --single-transaction -f srca-admin/db/owner-defaults.sql -f srca-admin/db/schema.sql
```

The News publishing feature adds two columns to `content_versions` for versioned
story photos. Apply the schema update before deploying that feature. Existing
published stories with active consent appear in News, with a default photo if
they have no upload.

### Initialize the existing RDS database

The existing AWS setup is complete: all three roles and all ten tables exist.
During setup, assigning default privileges as `postgres` failed. Connecting as
`srca_owner`, assigning its default privileges, and then running schema.sql
succeeded. No rerun or AWS changes are needed for that initialized database.
The steps below document that working order for future initialization.

The application's exact role name is **`srca_app`**. `srca_owner` owns schema
objects and `srca_readonly` is for reports. The following are manual PowerShell
commands, not actions taken by the integration. Run from the repository root
on a machine allowed to reach RDS, with PostgreSQL `psql` installed.
Use the existing database **intex**. roles.sql grants access to the currently
connected database using psql's DBNAME variable. It preserves existing role
names and passwords, creating only missing roles. The same least-privilege
grants remain in place. No RDS instance or database is recreated.

```powershell
$env:PGHOST = 'YOUR-RDS-ENDPOINT'
$env:PGPORT = '5432'
$env:PGDATABASE = 'intex'
$env:PGSSLMODE = 'verify-full'
$env:PGSSLROOTCERT = (Resolve-Path 'certs/global-bundle.pem').Path
$env:PGUSER = 'YOUR-RDS-MASTER-USER'
psql -W -v ON_ERROR_STOP=1 -c "SELECT rolname FROM pg_roles WHERE rolname IN ('srca_owner','srca_app','srca_readonly');"
```

Apply the role/grant script as master. Use the prompts below only for missing
roles; existing passwords are never changed. Prompts keep passwords out of
command arguments, but input is visible on screen:

```powershell
psql -W -v ON_ERROR_STOP=1
```

Inside psql (master password is prompted by `-W`):

```text
\prompt 'Owner password: ' owner_pw
\prompt 'Application password: ' app_pw
\prompt 'Read-only password: ' ro_pw
\i srca-admin/db/roles.sql
\q
```

Reconnect as `srca_owner` and run **owner-defaults.sql before schema.sql**.
Do not run owner-defaults.sql as `postgres`: the RDS master is not the object
owner. Default privileges affect future objects only, so running them after
table creation does not retroactively grant table access. The scripts do not
change existing role passwords or broaden the application's audit permissions.

Run the existing schema as its owner, then create the first administrator using
the application role. The schema also inserts four sample businesses; review
those before launch. Existing tables/data are not dropped. The schema preserves
the application's append-only audit permissions by revoking UPDATE/DELETE there.

```powershell
$env:PGUSER = 'srca_owner'
psql -W -v ON_ERROR_STOP=1 --single-transaction -f srca-admin/db/owner-defaults.sql -f srca-admin/db/schema.sql
$env:PGUSER = 'srca_app'
$appPassword = Read-Host 'Application database password' -AsSecureString
$env:PGPASSWORD = [System.Net.NetworkCredential]::new('', $appPassword).Password
npm.cmd --prefix srca-admin run db:admin -- "Full Name" admin@example.org
Remove-Item Env:PGPASSWORD
```

Alternatively, with owner credentials in environment variables,
`npm --prefix srca-admin run db:setup` runs owner-defaults.sql followed by
schema.sql in one transaction. It rejects a connection using another role.
Clear conflicting RDS_* variables when using PG* variables: RDS_* takes precedence
in the Node scripts. Never run db:demo-users against production.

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
