# Solomon Rise & Care Association

BYU Fall 2026 INTEX · Team 4-04. This academic prototype gives SRCA a public presence for education, basic human needs and job creation, a staff portal, and an offline field app.

- [Public website](https://srca.4-04.is404.net)
- [Staff portal](https://staff.4-04.is404.net/admin)
- [Field app](https://staff.4-04.is404.net/app/)

## Features and roles

| User | What to do |
| --- | --- |
| Visitor or donor | Explore the pillars, news and province-level impact. Use Donate for a simulated Stripe checkout or Contact to send an inquiry and opt into the newsletter. |
| University partner | Choose **University partnership or student project** in Contact, then enter the program and proposal. Staff handle the request in the CRM. |
| Staff / field worker | Sign in online once. In the field app, clock in or out where assigned, record business metrics or a people-served entry, and attach photos with consent. Reconnect and check pending uploads. |
| Manager | Use **Field entries** to approve, reject or resolve conflicts. Assign and follow up on inquiries in **Inquiries & contacts**, review AI suggestions, and publish eligible site content. |
| Admin | Manage staff access, businesses, donations, exports, audit logs and service settings. Review newsletter drafts and control sending. |

Donor and partner are public visitor personas. The three staff permission levels are Admin, Manager and Staff.

## Using the results

Approved reports feed public impact aggregates by province. Exact locations, business names and business-level worker counts stay with staff. People served counts recorded encounters, and repeat encounters can count again. Active Staff accounts drive the internal employee count. Historical November 2026 figures are managed under **Site content → Historical impact figures**. The standalone newsletter form is a prototype. Use the Contact opt-in to record a subscription. See the [staff and field guide](srca-admin/README.md) for detailed instructions.

## Architecture and build decisions

One Node.js/Express deployment serves the public site and the EJS staff portal on separate hostnames. The installable field app caches assets, queues entries and photos locally, and syncs with duplicate and conflict checks. Elastic Beanstalk runs the server, RDS PostgreSQL stores operational data, and S3 stores photos.

- **CRM**. We built a small CRM around pillar assignments, field data and contact deduplication. Configuring a general CRM would add integration work, and a paid CRM would add recurring fees and administration. University proposals use the existing inquiry workflow. The dedicated board, scoring and milestone workflow was retired.
- **Site content**. We built draft and publish workflows around consent and approved reports. A configured CMS could speed up generic editing but would still need those integrations. A paid CMS would add another service to maintain.
- **Email and payments**. SES handles email delivery, which avoids running a mail server or adopting a separate marketing suite. The app owns templates and approvals. Stripe hosts sandbox checkout so the app does not process card details. Gemini can assist with triage and draft replies and select approved records for newsletters. Staff review outputs and the app has local fallbacks.

## Setup and maintenance

Use Node.js 24. From the root run `npm ci` and `npm start`. Open `http://localhost:3001`, `/admin` or `/app/`. Without PostgreSQL, local fixtures support a subset of workflows. Production requires PostgreSQL, separate public and staff origins, and secrets provided through the deployment environment.

Pushes to `main` run validation and can deploy through GitHub Actions using AWS OIDC. Check `/health` on both hosts for process liveness, then verify a database-backed staff screen separately. Application deployments do not apply SQL. Treat `schema.sql` as empty-database initialization and use the [production database upgrade guide](srca-admin/db/production-upgrade.md) for an existing database.

[Deployment and rollback](docs/deployment.md) · [Hostnames and callbacks](docs/hostname-separation.md) · [Stripe safeguards](docs/donations.md) · [Android packaging](docs/android-app.md)

## Security and testing

Production code uses server-side role checks, password and emailed-code sign-in by default, rate limits, secure cookies, CSRF protection, audit logs and PostgreSQL TLS with certificate and hostname validation. Never commit credentials. Confirm that hosted MFA test mode is off and that actual code delivery works before operational use. Verify consent before publishing photos or stories.

Run `npm run test:unit` for non-browser tests. Install Chromium and WebKit with `npx playwright install chromium webkit` and run `npm test` for integration and browser checks. See [documented QA](docs/final-qa.md) and the [acceptance plan](docs/acceptance-approval-plan.md) for physical-device sync and client workflow verification.

## Ownership, costs and limitations

The INTEX team maintains the demo. SRCA should own and control the production cloud, DNS, repository, email, payments and AI accounts at handoff. Transfer access through the providers and confirm a billing owner. AWS planning estimate is **$55–$75/month before credits** for a low-traffic deployment with one EC2 instance, one RDS instance and an ALB. Actual invoices and provider charges vary. AI billing is unverified and Stripe is sandbox-only.

The team confirmed the IS 402 normalization workbook is complete. Confirm hosted schema and grants separately. Backup retention and restore testing, account ownership, live email and MFA, device testing, and client privacy, accessibility and governance acceptance are tracked as operational handoff items. Fictional records and simulated donations are labeled for the academic demo.
