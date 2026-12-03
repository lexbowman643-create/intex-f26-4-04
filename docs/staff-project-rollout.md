# Staff accounts and field projects

## Before deployment

The production staff project migration has already been applied and verified. The migration steps below are for databases that have not received it.

1. Rehearse on a restored database copy and verify the four legacy sample rows identified by name, pillar and province in `srca-admin/db/staff-project-upgrade.sql`. The migration marks these shipped fictional samples as demo data and leaves their reports intact.
2. Apply `srca-admin/db/staff-project-upgrade.sql` as the schema owner before releasing the application. Run the entire file as one transaction. Existing staff retain their restrictions. New field accounts explicitly store either an assigned pillar or the all-pillar grant. Managers and admins derive cross-pillar access from their existing roles.
3. Review the active reporting catalog at **Businesses** and add verified SRCA projects there. The older **Projects** list has no field-report association. The map shows province-level reporting areas from eligible approved business reports with catalog coordinates. Recording still uses the original report IDs, so queued reports and photo uploads can continue.

Manager approval requires a different reviewer on reports the manager submitted. Admin override follows the existing audit trail. Managers keep CRM, inquiry completion metrics, content publishing and operational reporting access. Financial, account and security settings keep their existing admin restrictions.

## Academic sample data

Calvin’s normalization sample dataset remains in `srca-admin/db/sample-data.sql` for an isolated database as documented in the file. The app uses one workflow for active reporting targets. The legacy database flag is retained for compatibility. Public pages and newsletter emails disclose that academic reporting can include fictional records.

## Stripe sandbox branding

1. In the Stripe account picker, select **Switch to sandbox** and open the SRCA sandbox configured by the app's test keys.
2. Go to **Settings → Branding → Checkout** and upload the full-color SRCA logo as a closely cropped PNG. Trim the transparent margin around the existing design, keep its aspect ratio and leave a small, even margin. The source is `srca-website/public/srca-full-logo.png`.
3. Set the **background** to `#F4EBDD` and **buttons** to `#214B3B`. Select the rounded shape and the closest available typography in the preview. Save and inspect desktop and mobile previews.
4. Start a fresh one-time donation from the sandbox-connected site. Verify the hosted session is a test session, confirm the logo contrast and mission description, then finish with Stripe's sandbox card `4242 4242 4242 4242`, a future expiry and any valid-format CVC. Confirm the payment and webhook in Stripe, verify it appears under **Test gifts**, and repeat for a monthly gift if validating subscriptions.

The app pins Stripe API version `2025-03-31.basil`. It sets the donation title and description using Checkout line-item product data and inherits colors, logo, and typography from the selected Stripe account. Save sandbox branding before validating it. Review production branding independently before using it for live payments.
