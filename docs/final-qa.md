# SRCA final QA report

Date: December 3, 2026. Scope: the implemented public website, staff portal and field PWA; no wishlist expansion, schema changes or redesign.

The isolated application workflows are ready for presentation after deployment of this QA patch. Full hosted operational acceptance remains conditional on the provider and device checks below. This report does not certify every possible input or third-party integration.

## Test isolation and evidence

- Browser automation exercised the actual Express application, forms, sessions and PostgreSQL queries using a disposable PGlite database. All created records used QA names and `.invalid` or `.test` addresses. No population-task records or production schema were changed. Coordination details were requested; no dependency on that task was introduced.
- Email transport was intercepted. The committed regression fixture preserves real outbox behavior while replacing SES transport. AI exercised the documented rules/template fallback. Hosted checks were read-only. No real payments, emails, funding transfers or AI-provider calls occurred.
- Desktop 1440 px and mobile 390 px layouts were checked, with screenshots inspected and touch/GPS/offline browser emulation used for field work. Public image loading included scrolling lazy images into view.
- One full local suite completed with **84 integration/unit checks and 10 browser checks passing**, including Chromium and WebKit. The final expanded conflict regression was then rerun independently and passed. An unrelated machine-specific npm configuration error was removed; npm script discovery subsequently exited cleanly. The runtime ZIP validator passed with 126 files.
- Reproducible regression: `node --test tests/browser-final-qa.test.mjs`. It launches its own disposable server; it does not need RDS, email or payment credentials. Included in `npm run test:browser` and CI.

## Workflows tested and passed

| Area | Browser-verified behavior |
| --- | --- |
| Public pages | Home, About, Get involved, Donate, News, Contact, Accountability, Privacy, Terms and three bundled articles; navigation and mobile menu; inquiry CTA prefills; desktop/mobile layout and image checks. |
| Inquiries | Required-field validation, consent and newsletter opt-in, successful confirmation and persisted CRM record. Existing browser regression also verifies retry input retention, double-submit protection and no-JavaScript submission. |
| Newsletter signup | Standalone signup explicitly reports that it does not subscribe; contact-form opt-in appears in the staff subscriber count. |
| Impact | Approved non-demo field report updates dashboard totals, public business profile and map; keyboard activation reveals the correct marker details. |
| Authentication and permissions | Password plus emailed-code flow with intercepted email; wrong code rejection; admin, manager and field access boundaries; logout. Existing browser coverage verifies expired-session recovery and HTTPS/origin boundaries. |
| CRM | Inquiry review, category approval, template response approval with intercepted delivery, notes, status persistence, export and audit actions. |
| Management | Business/project creation, staff creation and deactivation, university problem/application creation, rubric scores, approval, milestone report and recorded funding release. Funding release here is an application record, not a bank transfer. |
| Publishing | Story consent, draft creation, publication into News, private subsequent drafts, publishing edits, version restoration, consent withdrawal returning public 404 and restoration returning 200. |
| Newsletters | Draft from approved non-demo reporting, citation preservation/removal in the appropriate views, approval, intercepted test/send and recipient completion state. |
| Field PWA | Mobile/touch navigation, report validation, GPS capture, photo consent validation and upload, offline save/reload, reconnect/sync, reviewer status, clock-in/out and staff time-clock visibility. |
| Conflicts | Approval while an offline edit is queued preserves both versions; reload preserves the correction; manager reopening allows Keep mine. Two independent browser stores produce a genuine concurrent-edit conflict; Keep the server’s resolves it explicitly. |
| Exports/audit | Browser CSV download and named audit entries for export, approvals, publishing, time, photo upload and funding records; successful login attribution covered by the new regression. |

Donation amount validation and cancellation were exercised in isolated non-payment mode. Existing tests cover payment-state reconciliation and sharing gates with fixtures. The hosted Donate page shows Stripe sandbox mode, but **an actual Stripe-hosted sandbox transaction/webhook round trip was not performed**; simulated results are not a Stripe certification.

## Confirmed defects fixed

1. **High — offline data loss:** an approval received during offline editing silently replaced unsent changes. Locked responses now retain both copies in the conflict screen, explain the approval lock and require an explicit choice. The service-worker cache version was advanced.
2. **Medium — audit attribution:** session regeneration removed the pending identity before successful-login auditing. The authenticated request now retains the actor.
3. **Medium — calendar dates:** consent and university due dates could display one day early west of UTC. SQL DATE values now remain calendar strings through rendering and consent editing, rather than being converted between time zones.
4. **Low — content label:** corrected “Storys” to “Stories.”
5. **Low — local tooling:** removed a developer-specific Linux npm prefix from repository configuration.

## Remaining issues and acceptance checks

- **High, hosted acceptance:** the supplied production handoff sets `MFA_TEST_MODE=on`. This pass did not change infrastructure. Confirm the current setting, turn off temporary bypass for normal handoff, and verify actual code delivery with designated test recipients.
- **Medium, known product limitation:** standalone newsletter signup does not persist subscriptions. Its notice is accurate; use inquiry-form opt-in in the presentation. No new subscription feature was added.
- **Medium, verification gaps:** actual Stripe sandbox checkout/cancel/recurring payment and webhook delivery; Gemini classification/drafting quality; SES delivery, bounce behavior and receipts; hosted S3 upload and production database persistence under authorized QA accounts. These require isolated provider/account coordination before claiming hosted end-to-end acceptance.
- **Physical device:** installed Android/iOS PWA, real camera and permission prompts, GPS denied/unavailable behavior, airplane mode across app termination/device restart, storage pressure, long disconnects and OS-controlled background synchronization. Browser emulation cannot establish these outcomes.
- **Human:** final presentation rehearsal and content/privacy/consent accuracy review. Public placeholders and historical versus live statistics remain labeled; QA did not invent missing organizational information.

No unresolved functional defect was identified in those isolated workflows at that time. The subsequent targeted hosted pass found performance, contrast, mobile map and content issues. See [targeted remediation and measurements](targeted-qa-remediation.md) and [approval-dependent acceptance plan](acceptance-approval-plan.md) for the current status. Development scope remains frozen; hosted provider, schema, security and physical-device acceptance is still conditional.
