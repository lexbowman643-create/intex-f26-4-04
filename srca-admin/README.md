# SRCA admin site and field app

One Node server for Solomon Rise & Care Association staff:

- **Field app** at `/app/`: an installable mobile web app (PWA) that field staff use to record business results with or without signal. Business metrics is the first entry type.
- **Admin site** at `/admin`: sign-in with two-step verification (a 6-digit code emailed at every sign-in), three roles (Admin, Manager, Staff), and these screens:
  - **Dashboard:** headline results and work waiting.
  - **Inquiries & contacts:** lite CRM, fed by the public inquiry form.
  - **Field entries:** approve or reject, and resolve sync conflicts.
  - **Time clock:** every shift Staff clocked in the field app, hours by person, and corrections (Managers and Admins; each change needs a reason and is audited).
  - **Site content:** drafts, publishing and version history.
  - **Photos & consent:** consent records and withdrawal.
  - **Newsletter:** AI selects approved, non-demo numeric reports for locally rendered drafts; staff approve; Admins send to subscribers.
  - **University projects:** problems for student teams, applications scored on a rubric, and milestone funding.
  - **Admin tools:** staff accounts, exports, audit log and settings.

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
| editor@srca.test | Manager |
| field@srca.test | Staff (Job creation) |

All demo accounts use the password `srca-demo-password`. After the password, the app emails a 6-digit code. Locally, without `MAIL_FROM`, the code is printed in the server log instead (look for `[sign-in]`). Restarting the server resets everything.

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

| Can… | Admin | Manager | Staff |
| --- | :-: | :-: | :-: |
| See headline totals | ✓ | ✓ | ✓ (own pillar) |
| See work queue counts | ✓ | ✓ | ✓ (own pillar) |
| Work inquiries and contacts (CRM) | ✓ | ✓ | |
| Record field entries | ✓ | ✓ | ✓ |
| View field entries | ✓ | ✓ | ✓ (own pillar) |
| Approve field entries (self-approval allowed, logged) | ✓ | ✓ | |
| Clock in and out (field app) | | | ✓ (own pillar's businesses) |
| Correct, add or delete shifts (Time clock) | ✓ | ✓ | |
| Draft content | ✓ | ✓ | ✓ (stories) |
| Publish content, manage photo consent | ✓ | ✓ | |
| Export CSV, manage staff, audit log, settings, hard delete | ✓ | | |

Admins control access, money and exports. Managers run the CRM and university board, publish content, and record and review field work. Staff record results and draft stories in their assigned pillar or all pillars when explicitly granted. University inquiries can become applications on the project board.

## Local demo sign-in and temporary hosted testing

Calvin's one-click demo buttons and warning banner remain on by default for local
development. Set `DEV_LOGIN=off` to use the normal local password + email code flow.
With `NODE_ENV=production`, passwordless demo login is always disabled, even if
`DEV_LOGIN=on`. Production also refuses the demo-user seeding command.

For temporary hosted testing only, explicitly set `MFA_TEST_MODE=on` in the
Beanstalk environment properties. Only the exact value `on` enables it. Users
must still enter a valid password for an active account, and temporary passwords
must still be changed. The emailed code step is skipped, a warning banner is
shown, and `auth.mfaTestBypass` is recorded in the audit log. Accounts and
database records are not reset. Existing roles/permissions apply.

Before judging or client handoff, remove `MFA_TEST_MODE` or set it to `off` and
allow the environment update to restart all instances. The emailed code is the default.
Sessions created with the testing bypass are invalidated on their next request
once the flag is disabled; users must then sign in with password and email code. Confirm
the warning has disappeared and a fresh password login asks for the code. Do not rely
on `DEV_LOGIN=off` to disable this separate hosted testing mode.

## Security features

- Passwords hashed with scrypt; 12+ characters; temporary passwords must be replaced at first sign-in.
- Two-step sign-in by email: after the password, a 6-digit code is emailed. It works once, for 10 minutes; a new one can be sent every 30 seconds, 5 per sign-in. Only a salted hash is kept, in the session; the outbox stores the email with the code hidden. Production needs `MAIL_FROM` (SES): without working email nobody can finish signing in, so check it before turning `MFA_TEST_MODE` off.
- Rate limiting on password and code entry; 5 wrong codes ends the sign-in attempt.
- Session ID regenerated at each sign-in step; cookie is HttpOnly, SameSite=Lax, Secure in production, 8-hour idle timeout.
- The user and role are re-read on every request, so deactivating someone or changing their role takes effect on their next click.
- CSRF token on every form; security headers and a strict content security policy (helmet); HTTP→HTTPS redirect in production.
- Every permission is checked on the server, and denied attempts are logged.
- Audit log of sign-ins, account changes, denied access and exports; the app's DB role should get INSERT/SELECT only on `audit_log`.
- Lockout guards: admins can't remove their own admin access, and the last active admin can't be removed.
- CSV export guards against spreadsheet formula injection.

## Admin screens

The CRM, content, consent, donations and settings screens store their data only in PostgreSQL. In demo mode (no database) they show a page explaining how to connect one.

| Screen | Who | What it does |
| --- | --- | --- |
| Inquiries & contacts | Manager, Admin | One contact per email (repeat submitters merged). Inquiries come from the public form. Filters: type, status, pillar, owner, search. Status pipeline New → Contacted → In conversation → Partner/Donor → Closed. Notes, extra people, owner, a flag after 5 business days with no reply, spam view, archive. AI category suggestion (type, pillar, likely value, spam, owner) and a draft reply, both waiting for staff approval; changes to the suggestion are logged in `triage_overrides` for the accuracy report. Admins: CSV export (Exports) and permanent delete (type the email to confirm). |
| Field entries | Manager, Admin review; Staff view their pillar | Approve, or reject with a note the field worker sees in the app. Self-approval allowed and flagged in the audit log. Sync conflicts screen: both versions side by side. |
| Site content | Manager, Admin publish; Staff draft stories only | Pages, pillar pages, business profiles, stories. Every save is a new version; publish any version; restore old versions as drafts; take off the public site. Stories need recorded consent before publishing. |
| Photos & consent | Manager, Admin | Every photo and story with who consented and when; children view; withdraw (off the public site immediately) and restore. Paged, with small copies of each photo. |
| Newsletter | Manager, Admin draft and approve; only Admins send | Pick a period and click **Write draft with AI**. Gemini selects approved, non-demo business-metrics records in the chosen period. Only safe entry IDs, employee positions and hours are sent. The application renders each statistic from its cited record; model prose is ignored. Notes, business names and published story text are excluded, even when approved. Every figure cites `[entry N]`; approval is blocked until every citation is an approved entry. **Send me a test**, then an Admin sends to contacts who ticked the newsletter box on the inquiry form (archived contacts skipped). Citations are removed and every email has an unsubscribe link (`/api/public/newsletter/unsubscribe`, signed per contact). Each subscriber gets an issue once; an interrupted send carries on without duplicates. |
| University projects | Manager, Admin; only Admins release money | Post problems for student teams. Applications come from the public API or are added from a "University or student project" inquiry (button on the inquiry). Each reviewer scores the rubric; approve or reject; plan milestones; record each progress report; an Admin then releases that milestone's money (audited). |
| Settings | Admin | Businesses and projects (with map locations) that the field app lists; auto-reply text; AI on/off; shows whether AI and email are configured. |

### Public endpoints (for the public website)

Mounted before sessions, so visitors get no cookie. Protected by a same-site Origin check, a honeypot field and a rate limit of 5 posts per 10 minutes per address, per form.

| Endpoint | Purpose |
| --- | --- |
| `POST /api/public/inquiries` | The contact form (already wired up in `srca-website`). Works with or without JavaScript. |
| `GET /api/public/results` | Headline results from **approved** entries only, with an `asOf` date, plus each business's latest numbers and map location |
| `GET /api/public/content/:slug` | Published text for a page / pillar / business / story (withdrawn or consent-less stories return 404) |
| `GET /api/public/photos/:id` | A photo from an approved entry with consent intact (withdrawn → 404) |
| `GET /api/public/university-problems` | Open problems for student teams |
| `POST /api/public/university-applications` | A student team's application to an open problem |
| `GET`/`POST /api/public/newsletter/unsubscribe` | The unsubscribe link in newsletters (the GET shows a button; only the POST unsubscribes) |

### AI (documented for the client)

- **Service:** Google's Gemini API (`generateContent`), called from `lib/ai.js`. The key goes in `GEMINI_API_KEY` (Secrets Manager → Beanstalk environment property); `GEMINI_MODEL` overrides the default Flash model. If no Gemini key is set, `ANTHROPIC_API_KEY` (Claude) is used instead.
- **What it does, and how staff approve it:**
  - *Category suggestion:* when an inquiry arrives, the AI suggests its type, pillar, likely value, spam flag and an owner. **Nothing on the record changes until a staff member approves it** on the contact page (they can adjust any field first, or dismiss it). Changes from the suggestion are logged in `triage_overrides`.
  - *Draft reply:* a first reply is drafted at the same time (not for likely spam). It waits in the contact's reply box; **nothing is sent until a staff member edits it and clicks Approve and send**, or they discard it. *Redo the draft* asks for a new one.
  - The standard auto-reply ("thanks, we got your message", Settings) is a fixed template and still goes out straight away; it isn't AI-written.
  - Waiting items show on the dashboard ("AI categories and draft replies to approve") and with a *To approve* badge and filter on Inquiries & contacts.
- **Data sent:**
  - Inquiry free text is processed by local keyword rules only. The provider receives fixed type, pillar, value and spam categories, not messages, names, organizations, giving-range text, contact details, addresses or staff signatures.
  - Newsletter inputs are an allowlist of numeric record IDs, employee positions and hours from approved, non-demo business-metrics reports. No notes, stories, photos, names or locations are sent. These safeguards apply to both Gemini and the Claude fallback.
- **If the service is unavailable** (no key, switched off in Settings, slow over 20 s, or erroring), both features fall back to keyword rules and a template, labelled "Rules" in the UI, and still wait for approval.
- **Monthly cost:** fill in from Google's current Gemini pricing (a free tier exists for low volume) × expected volume, which is a few hundred short requests a month at SRCA's scale.
- **Accuracy:** run the 30+ sample inquiries through the form. The CRM page shows how many suggestions staff changed (`triage_overrides`).

### Email

Every email (auto-reply, staff notification, reply) is written to `email_outbox` and shown on the contact. To deliver, set `MAIL_FROM` to an SES-verified address on SRCA's domain, with SPF, DKIM and DMARC set up, and give the instance role `ses:SendEmail`. Without it, emails stay in the outbox marked "not sent: email not set up".

## Donations

The public Donate page (`/donate`) offers a preset or custom amount, one-time or monthly, and where the gift goes (where needed most, education, basic human needs, job creation). Donors finish on **Stripe Checkout**, Stripe's hosted payment page, so card details never reach SRCA's server.

- **Before Stripe is connected (now):** the Donate button opens a clearly labelled **demo checkout**, with no card fields and nothing charged. Demo gifts are recorded and marked *test*, so the whole flow (Donations screen, CRM link) can be demonstrated.
- **Admin → Donations** (admins only): totals (this month, all time, monthly donors), the list linked to CRM contacts, status filters, and a CSV export (audited). Test and real gifts are never mixed.
- Paid gifts are matched to a CRM contact by email; a new real donor gets *Partner/Donor* status; a new test donor stays *New*. Test gifts are labelled in the CRM donation history.
- **Webhook** `POST /api/public/stripe/webhook`: checks Stripe's signature (and rejects anything older than 5 minutes), applies each event once even if Stripe resends it, and handles `checkout.session.completed`, `checkout.session.async_payment_succeeded/failed`, `checkout.session.expired`, `invoice.paid` (initial monthly gifts and renewals) and `charge.refunded`.
- Tables: `donations`, `donation_events`, `donation_payments`, `donation_charge_refunds`. Apply the [donation upgrade](../docs/donations.md) before deploying.

**Connecting SRCA's Stripe account (when ready):**
1. SRCA creates a Stripe account at stripe.com (SRCA should own it, not a student). Stripe asks for the organization's legal and bank details before live payouts, but **test mode works straight away**.
2. Stripe dashboard → **Developers → API keys**: copy the **Secret key** (`sk_test_…` in test mode).
3. **Developers → Webhooks → Add endpoint**:
   - URL: `https://srca.4-04.is404.net/api/public/stripe/webhook`
   - Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `invoice.paid`, `invoice.payment_failed`, `charge.refunded`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`

   Then copy its **Signing secret** (`whsec_…`).
4. Beanstalk environment properties: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (secrets via Secrets Manager) and `PUBLIC_BASE_URL=https://srca.4-04.is404.net`.
5. Test with Stripe's test card `4242 4242 4242 4242` (any future date, any CVC). Gifts show on Donations as *test*.
6. **Keep this rollout in sandbox mode.** Live payments require a separately approved rollout. See [verification and recovery](../docs/donations.md).

To switch providers later (e.g. PayPal or a donation platform), only `lib/donations.js` changes: `startCheckout()` and the webhook handler.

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
| `lib/screens.js` | Menu (one entry per screen, with its permission) |
| `lib/middleware.js` | Load user, `requirePermission`, CSRF |
| `lib/email-code.js`, `lib/passwords.js` | Emailed sign-in codes and password hashing |
| `lib/users.js`, `lib/audit.js`, `lib/metrics.js` | Data access (SQL with demo fallback) |
| `routes/auth.js` | Sign-in, email code, my account |
| `routes/users.js` | Staff account management |
| `routes/admin.js` | Dashboard, field entries (review, conflicts), photos, exports, audit log |
| `routes/crm.js`, `lib/crm.js` | Inquiries & contacts |
| `routes/content.js`, `lib/content.js` | Site content, versions, public results |
| `routes/media.js`, `lib/media.js` | Photos & consent |
| `routes/settings.js`, `lib/catalog.js`, `lib/settings.js` | Settings |
| `routes/public-api.js` | Public endpoints used by the website |
| `lib/ai.js`, `lib/mailer.js` | Gemini (or Claude) API with rules fallback; email outbox + SES |

## Adding a screen

1. Add it to `lib/screens.js` with the permission it needs (add a new permission to `lib/permissions.js` if none fits).
2. Add a route file guarded by `requirePermission('...')` (and `requireDatabase` if it only works with PostgreSQL), and mount it in `server.js`.
3. For pillar-limited data, filter SQL with `pillarScope(req.user)`.

## Known gaps

- No app PIN yet for the 30-day sign-in on a lost phone; an admin can deactivate the account, which takes effect at the next sync.
- An entry recorded on another phone can't be edited if it has photos (edit it on the phone that took them).
- No "send photos only on Wi-Fi" setting yet.
- App icons are placeholders until the brand is done.
- The public pages still show hard-coded text and results. They need to read `/api/public/results` and `/api/public/content/:slug` (public-site work).
- The field app records business metrics only; visit, people-served and story entry types (and choosing a project) are next.
- Bulk CSV import of existing donors isn't built.
- New staff get a temporary password from an admin until SRCA's email domain can send invitation links.
- Two-step sign-in is only as strong as the staff member's email account: staff should use an inbox with its own two-step sign-in. If someone loses access to their email, an admin changes the address on Staff accounts.
- Business-day counting ignores Solomon Islands and US public holidays.

## Time clock

- **Field app → Clock in:** Staff pick the business and tap *Clock in*, then *Clock out* when they finish. Works without signal (saved on the phone, sent later). Staff can't change a shift once it's recorded.
- **Business reports** no longer ask for employees or hours. The server fills them in from finished shifts at that business in the report's month (Solomon Islands time): each person and their total hours (`entry_workers`), with the count and sum on the report. When a shift arrives, or a manager corrects, adds or deletes one, every report for that business and month is recalculated.
- **Admin → Time clock** (Managers, Admins): filter by month, business and person; hours by person; shifts over 12 hours are flagged; correct a shift, add a missed one or delete one. Each change asks for a reason, which goes in the audit log with the before and after times. Phones pick up corrections on their next sync.
- Tables: `time_shifts`, plus `field_entries.hours_from` (`clock`, `people` or `typed` for older reports). Rerun `schema.sql` after pulling.


### AI source safeguards and limitations

Newsletter AI selects/orders existing source IDs; unknown or duplicate IDs cause the deterministic template fallback. All generated numeric report statements are rendered locally from the selected record, with `[entry N]` linked to the authenticated source in the existing review screen. No cross-report totals or unique-beneficiary claims are generated. Stories alone do not produce a draft because published prose is not verified structured field data. Staff can still edit, approve and send; citation eligibility checks reject demo, pending and rejected records. Human-authored edits require human fact-checking: citation existence does not prove an edited sentence. Existing saved drafts are not rewritten and should be reviewed under these safeguards.

Reply drafts are intentionally less personalized because Gemini cannot read the original inquiry. Staff can add context locally before approval; signatures are appended locally. Local rules continue to classify raw inquiry text without transmitting it. Numeric report accuracy still depends on staff review; safe IDs are pseudonymous, not a claim of formal anonymization. No new dependencies, schema changes or AI request persistence are introduced.
