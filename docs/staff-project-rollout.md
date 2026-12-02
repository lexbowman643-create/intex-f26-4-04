# Staff accounts and field projects

## Before deployment

The production staff project migration has already been applied and verified. The migration steps below are for databases that have not received it.

1. Rehearse on a restored database copy and verify the four legacy sample rows identified by name, pillar and province in `srca-admin/db/staff-project-upgrade.sql`. The migration marks these shipped fictional samples as demo data and leaves their reports intact.
2. Apply `srca-admin/db/staff-project-upgrade.sql` as the schema owner before releasing the application. Run the entire file as one transaction. Existing staff retain their restrictions. New field accounts explicitly store either an assigned pillar or the all-pillar grant. Managers and admins derive cross-pillar access from their existing roles.
3. Review the active reporting catalog at **Settings → Field reporting projects** and add verified SRCA projects there. The older **Projects** list feeds the public map and is separate from the field-report references. Recording still uses the original report IDs, so queued reports and photo uploads can continue.

Manager approval requires a different reviewer on reports the manager submitted. Admin override follows the existing audit trail. Managers keep CRM, inquiry completion metrics, content publishing and operational reporting access. Financial, account and security settings keep their existing admin restrictions.

## Fictional demonstration data

Point the local app at a dedicated, non-production PostgreSQL database whose name ends in `_demo`. Apply the schema or migration first, then use:

```powershell
npm --prefix srca-admin run db:demo-projects
npm --prefix srca-admin run db:demo-projects -- --retire
```

Seeding is repeatable. Retiring removes flagged projects from pickers by deactivating them and retains their history. Demo targets and their reports are excluded from public impact, the map and live dashboard aggregates. Staff can still review demo reports in the field-entry list, where they are labeled **Demo**. A report cannot move between real and demonstration projects. Stripe donations and webhooks do not use this catalog.

## Stripe sandbox branding

1. In the Stripe account picker, select **Switch to sandbox** and open the SRCA sandbox configured by the app's test keys.
2. Go to **Settings → Branding → Checkout** and upload the full-color SRCA logo as a closely cropped PNG. Trim the transparent margin around the existing design, keep its aspect ratio and leave a small, even margin. The source is `srca-website/public/srca-full-logo.png`.
3. Set the **background** to `#F4EBDD` and **buttons** to `#214B3B`. Select the rounded shape and the closest available typography in the preview. Save and inspect desktop and mobile previews.
4. Start a fresh one-time donation from the sandbox-connected site. Verify the hosted session is a test session, confirm the logo contrast and mission description, then finish with Stripe's sandbox card `4242 4242 4242 4242`, a future expiry and any valid-format CVC. Confirm the payment and webhook in Stripe, verify it appears under **Test gifts**, and repeat for a monthly gift if validating subscriptions.

The app pins Stripe API version `2025-03-31.basil`. It sets the donation title and description using Checkout line-item product data and inherits colors, logo, and typography from the selected Stripe account. Save sandbox branding before validating it. Review production branding independently before using it for live payments.
