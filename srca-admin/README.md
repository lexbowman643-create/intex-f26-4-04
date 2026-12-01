# SRCA admin site and field app

One Node server for Solomon Rise & Care Association staff:

- **Field app** at `/app/`: an installable mobile web app (PWA) that field staff use to record business results with or without signal. Business metrics is the first entry type.
- **Admin site** at `/admin`: sign-in with two-step verification (MFA), four roles, staff accounts, field entries list, dashboard, audit log and CSV export. Other screens are placeholders that already enforce their permissions.

Both use the same sign-in, roles and audit log.

Express + EJS, Node 20+.

## Run locally (WSL)

```sh
cd srca-admin
npm install
npm run dev
```

Open http://localhost:3001 (admin site) or http://localhost:3001/app/ (field app). With no database settings the site runs on in-memory demo data that resets on restart:

| Email | Role |
| --- | --- |
| admin@srca.test | Admin |
| editor@srca.test | Editor |
| field@srca.test | Field staff (Job creation) |
| viewer@srca.test | Viewer (board) |

All demo accounts use the password `srca-demo-password`. On first sign-in, each one walks through MFA setup: scan the QR code with Google Authenticator or Microsoft Authenticator. Restarting the server resets everything, including MFA.

## Field app

Sign in as `field@srca.test` and you land in the app (on a phone, Chrome offers "Add to Home screen"). After one online sign-in:

- **Works with no signal.** The service worker (`field-app/sw.js`) keeps the app's files on the phone; entries and photos are saved in IndexedDB first.
- **Sends automatically** when signal returns: on reconnect, every 30 s while anything is waiting, when the app is reopened, and through Android Background Sync even if the app is closed.
- **No duplicates.** Every entry has a phone-made ID (UNIQUE in the database) and every change a change ID, so a resent entry or a lost reply never creates a second copy.
- **No silent overwrites.** Entries carry a version number. If the server's copy changed since the phone last saw it, both versions are kept and the person picks one on the "Choose a version" screen.
- **Photos** are shrunk on the phone to about 100 KB (1280 px JPEG, which also strips camera metadata), then uploaded in 64 KB pieces that resume where they stopped. The full-size copy is deleted from the phone once uploaded.
- **Consent:** for each photo the person says whether people are shown. Each person needs a name and a consent tick; under-18s also need a parent or guardian's name. The server checks this again.
- **GPS** is captured automatically; if the phone can't get a fix, the entry still saves and shows "No location".
- **First load is about 50 KB**, against the 1 MB limit. No framework, system fonts only.
- **30-day sign-in** for app sessions, because field staff can be offline for weeks. Anything recorded after it expires stays on the phone until they sign in again.
- **Shared phones:** only the signed-in person's entries are sent; sign-out is blocked until everything is sent, then their entries are removed from the phone.

Acceptance test (automated in headless Chrome, passed 5 runs in a row): 10 entries with 11 photos recorded in airplane mode, then reconnected on a deliberately bad connection. The first sync reply was lost and every third photo piece was cut off. The admin site then showed exactly 10 entries and all 11 photos, byte-for-byte, and a two-phone edit produced a conflict that was resolved without losing either version.

| Path | Purpose |
| --- | --- |
| `field-app/index.html`, `app.css`, `app.js` | Screens: home, new/edit report, my entries, entry detail, choose a version |
| `field-app/sync.js` | Phone storage and the sync engine (shared by page and service worker) |
| `field-app/sw.js` | Offline files and background sync. Change `VERSION` to ship an update |
| `routes/api.js` | JSON API for the app (`/api/app/...`) |
| `lib/entries.js` | Validation, saving, duplicate and conflict rules |
| `lib/photos.js` | Resumable photo storage |

## Roles

Defined in `lib/permissions.js`, the single source of truth. The menu and the server checks both read it.

| Can… | Admin | Editor | Field staff | Viewer |
| --- | :-: | :-: | :-: | :-: |
| See headline totals | ✓ | ✓ | ✓ (own pillar) | ✓ |
| See work queue counts | ✓ | ✓ | ✓ (own pillar) | |
| Work inquiries and contacts (CRM) | ✓ | ✓ | | |
| Record field entries | ✓ | ✓ | ✓ | |
| View field entries | ✓ | ✓ | ✓ (own pillar) | |
| Approve field entries (self-approval allowed, logged) | ✓ | ✓ | | |
| Draft content | ✓ | ✓ | ✓ (stories) | |
| Publish content, manage photo consent | ✓ | ✓ | | |
| Draft donor updates | ✓ | ✓ | | |
| Review university applications, release funds | ✓ | | | |
| Export CSV, manage staff, audit log, settings, hard delete | ✓ | | | |

Why there are four roles instead of three: most SRCA staff are field staff, who must record results without being able to publish or see donor data. None of the client's three roles fit them.

## Local demo sign-in and temporary hosted testing

Calvin's one-click demo buttons and warning banner remain on by default for local
development. Set `DEV_LOGIN=off` to use the normal local password/MFA flow.
With `NODE_ENV=production`, passwordless demo login is always disabled, even if
`DEV_LOGIN=on`. Production also refuses the demo-user seeding command.

For temporary hosted testing only, explicitly set `MFA_TEST_MODE=on` in the
Beanstalk environment properties. Only the exact value `on` enables it. Users
must still enter a valid password for an active account, and temporary passwords
must still be changed. MFA enrollment/challenge is skipped, a warning banner is
shown, and `auth.mfaTestBypass` is recorded in the audit log. Existing MFA secrets,
accounts and database records are not reset. Existing roles/permissions apply.

Before judging or client handoff, remove `MFA_TEST_MODE` or set it to `off` and
allow the environment update to restart all instances. Normal MFA is the default.
Sessions created with the testing bypass are invalidated on their next request
once the flag is disabled; users must then sign in with password and MFA. Confirm
the warning has disappeared and a fresh password login requires MFA. Do not rely
on `DEV_LOGIN=off` to disable this separate hosted testing mode.

## Security features

- Passwords hashed with scrypt; 12+ characters; temporary passwords must be replaced at first sign-in.
- MFA with TOTP (authenticator apps work offline); codes can't be reused.
- Rate limiting on password and code entry; 5 wrong codes ends the sign-in attempt.
- Session ID regenerated at each sign-in step; cookie is HttpOnly, SameSite=Lax, Secure in production, 8-hour idle timeout.
- The user and role are re-read on every request, so deactivating someone or changing their role takes effect on their next click.
- CSRF token on every form; security headers and a strict content security policy (helmet); HTTP→HTTPS redirect in production.
- Every permission is checked on the server, and denied attempts are logged.
- Audit log of sign-ins, account changes, denied access and exports; the app's DB role should get INSERT/SELECT only on `audit_log`.
- Lockout guards: admins can't remove their own admin access, and the last active admin can't be removed.
- CSV export guards against spreadsheet formula injection.

## Photo storage

- **On AWS:** set `PHOTO_BUCKET` (and `AWS_REGION`) as environment properties. Each upload piece is stored as its own small object under `photos/tmp/<id>/`, so it doesn't matter which Beanstalk server receives it. When the last piece arrives, the pieces are joined into `photos/<id>.jpg` and deleted. Credentials come from the instance profile; no keys anywhere. The instance profile needs `s3:GetObject`, `s3:PutObject` and `s3:DeleteObject` on `arn:aws:s3:::BUCKET/photos/*`, plus `s3:ListBucket` on `arn:aws:s3:::BUCKET` limited to the `photos/` prefix.
- **On a laptop:** leave `PHOTO_BUCKET` unset and photos go to `uploads/`.
- Tested against a local S3 imitation (s3rver) and on disk: the acceptance test passes both ways.

## Database

Two modes, chosen at startup:

- **Demo mode** (no `PG*`/`RDS_*` settings): in-memory demo data that resets on restart.
- **Database mode** (settings present): everything goes to PostgreSQL, and errors are shown, never hidden. Tables the CRM team hasn't created yet (contacts, inquiries) show "—" on the dashboard.

Settings come from environment variables, or from a `.env` file in development (`cp .env.example .env`).

| File / command | Purpose |
| --- | --- |
| `db/roles.sql` | Run as master connected to `intex`: preserves existing roles/passwords, creates missing `srca_owner`, `srca_app`, `srca_readonly` roles, and applies the same least-privilege grants |
| `db/owner-defaults.sql` | Run as `srca_owner` before schema.sql; assigns default table/sequence grants without changing roles or passwords |
| `npm run db:setup` | Runs owner-defaults.sql then schema.sql in one transaction as `srca_owner`; safe to repeat |
| `npm run db:admin -- "Full Name" email` | Creates the first real admin and prints a temporary password |
| `npm run db:demo-users` | Adds the four demo accounts (refused when `DEV_LOGIN=off`) |
| `db/assumed-tables.sql` | Columns the dashboard and CRM export expect from the CRM tables (not built yet) |

Database roles and grants:
Use `PGDATABASE=intex` locally or `RDS_DB_NAME=intex` on Beanstalk; no database
creation is required. Include the repository's `certs/global-bundle.pem` and set
`PGSSLROOTCERT=/var/app/current/certs/global-bundle.pem` on Beanstalk. See the
[root README](../README.md#initialize-the-existing-rds-database) for initialization
commands and CA maintenance. Run roles.sql through psql as master, then reconnect
as srca_owner and run owner-defaults.sql before schema.sql. The existing AWS
database already completed this sequence; no reinitialization is needed.

- `srca_owner`: CONNECT; USAGE + CREATE on schema `public`; owns all tables. Used only for `db:setup`.
- `srca_app`: CONNECT; USAGE on schema; SELECT/INSERT/UPDATE/DELETE on tables and USAGE/SELECT on sequences, except **UPDATE and DELETE revoked on `audit_log`** (append-only). Cannot create or alter tables.
- `srca_readonly`: CONNECT; USAGE on schema; SELECT on tables.

Tested against PostgreSQL 16 with these roles: the admin and role tests, plus the offline acceptance test (4 runs, 23/23 each).

## Files

| Path | Purpose |
| --- | --- |
| `server.js` | App setup: security headers, sessions, routes |
| `lib/permissions.js` | Roles and who can do what |
| `lib/screens.js` | Menu and placeholder screen list |
| `lib/middleware.js` | Load user, `requirePermission`, CSRF |
| `lib/totp.js`, `lib/passwords.js` | MFA codes and password hashing |
| `lib/users.js`, `lib/audit.js`, `lib/metrics.js` | Data access (SQL with demo fallback) |
| `routes/auth.js` | Sign-in, MFA, my account |
| `routes/users.js` | Staff account management |
| `routes/admin.js` | Dashboard, field entries, photos, exports, audit log, placeholders |

## Adding a screen

1. Add it to `lib/screens.js` with the permission it needs (add a new permission to `lib/permissions.js` if none fits).
2. Set `built: true` and add a route guarded by `requirePermission('...')`.
3. For pillar-limited data, filter SQL with `pillarScope(req.user)`.

## Known gaps

- No app PIN yet for the 30-day sign-in on a lost phone; an admin can deactivate the account, which takes effect at the next sync.
- An entry recorded on another phone can't be edited if it has photos (edit it on the phone that took them).
- No "send photos only on Wi-Fi" setting yet.
- App icons are placeholders until the brand is done.
- Approve/reject in the admin site is next.
- MFA secrets are stored as plain text; encrypt them with a key from Secrets Manager before launch.
- New staff get a temporary password from an admin until SRCA's email domain can send invitation links.
- No recovery codes yet: a lost phone means an admin resets MFA.
- Business-day counting ignores Solomon Islands and US public holidays.
