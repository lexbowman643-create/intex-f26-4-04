# SRCA database ERD

Generated from the live schema by `srca-admin/scripts/generate-erd.js` (32 tables, 56 relationships). Don't edit by hand: rerun `npm run db:erd` after changing `srca-admin/db/schema.sql`.

**How to read it.** Bold columns are required; grey columns allow NULL (also marked "· null"). PK = primary key, FK = foreign key, UK = unique. Line ends use crow's foot notation: a bar means one, a circle means optional (zero), and the three-pronged foot means many. Dashed tables belong to another area and are shown with their key only.

## Overview

Every table, grouped by area. To keep it readable, this view leaves out the links to `staff_users` (who recorded, reviewed or owns a row) and `pillars`; nearly every table has them, and the area diagrams below show each one.

![Overview of all tables by area](erd/0-overview.svg)

## Staff, roles and security

![Staff, roles and security ERD](erd/1-staff-roles-and-security.svg)

| Foreign key | Relationship |
| --- | --- |
| `app_settings.updated_by` | zero or one `staff_users` → zero or many `app_settings` |
| `audit_log.user_id` | zero or one `staff_users` → zero or many `audit_log` |
| `staff_users.pillar_id` | zero or one `pillars` → zero or many `staff_users` |
| `staff_users.role_code` | exactly one `roles` → zero or many `staff_users` |

## Field reporting

![Field reporting ERD](erd/2-field-reporting.svg)

| Foreign key | Relationship |
| --- | --- |
| `businesses.pillar_id` | exactly one `pillars` → zero or many `businesses` |
| `entry_conflicts.entry_id` | exactly one `field_entries` → zero or many `entry_conflicts` |
| `entry_conflicts.incoming_by` | exactly one `staff_users` → zero or many `entry_conflicts` |
| `entry_conflicts.resolved_by` | zero or one `staff_users` → zero or many `entry_conflicts` |
| `entry_photos.entry_id` | exactly one `field_entries` → zero or many `entry_photos` |
| `entry_photos.withdrawn_by` | zero or one `staff_users` → zero or many `entry_photos` |
| `entry_workers.entry_id` | exactly one `field_entries` → zero or many `entry_workers` |
| `entry_workers.user_id` | exactly one `staff_users` → zero or many `entry_workers` |
| `field_entries.business_id` | zero or one `businesses` → zero or many `field_entries` |
| `field_entries.pillar_id` | exactly one `pillars` → zero or many `field_entries` |
| `field_entries.recorded_by` | exactly one `staff_users` → zero or many `field_entries` |
| `field_entries.reviewed_by` | zero or one `staff_users` → zero or many `field_entries` |
| `photo_consents.photo_id` | exactly one `entry_photos` → zero or many `photo_consents` |
| `photo_consents.recorded_by` | exactly one `staff_users` → zero or many `photo_consents` |
| `projects.pillar_id` | exactly one `pillars` → zero or many `projects` |
| `time_shifts.business_id` | exactly one `businesses` → zero or many `time_shifts` |
| `time_shifts.edited_by` | zero or one `staff_users` → zero or many `time_shifts` |
| `time_shifts.user_id` | exactly one `staff_users` → zero or many `time_shifts` |

## CRM and inquiries

![CRM and inquiries ERD](erd/3-crm-and-inquiries.svg)

| Foreign key | Relationship |
| --- | --- |
| `contact_notes.author_user_id` | exactly one `staff_users` → zero or many `contact_notes` |
| `contact_notes.contact_id` | exactly one `contacts` → zero or many `contact_notes` |
| `contact_people.contact_id` | exactly one `contacts` → zero or many `contact_people` |
| `contact_pillars.contact_id` | exactly one `contacts` → zero or many `contact_pillars` |
| `contact_pillars.pillar_id` | exactly one `pillars` → zero or many `contact_pillars` |
| `contacts.completed_by_user_id` | zero or one `staff_users` → zero or many `contacts` |
| `contacts.owner_user_id` | zero or one `staff_users` → zero or many `contacts` |
| `email_outbox.created_by` | zero or one `staff_users` → zero or many `email_outbox` |
| `email_outbox.inquiry_id` | zero or one `inquiries` → zero or many `email_outbox` |
| `inquiries.ai_owner_user_id` | zero or one `staff_users` → zero or many `inquiries` |
| `inquiries.ai_pillar_id` | zero or one `pillars` → zero or many `inquiries` |
| `inquiries.ai_reviewed_by` | zero or one `staff_users` → zero or many `inquiries` |
| `inquiries.contact_id` | exactly one `contacts` → zero or many `inquiries` |
| `triage_overrides.inquiry_id` | exactly one `inquiries` → zero or many `triage_overrides` |
| `triage_overrides.user_id` | exactly one `staff_users` → zero or many `triage_overrides` |

## Site content

![Site content ERD](erd/4-site-content.svg)

| Foreign key | Relationship |
| --- | --- |
| `content_items.business_id` | zero or one `businesses` → zero or many `content_items` |
| `content_items.pillar_id` | zero or one `pillars` → zero or many `content_items` |
| `content_items.withdrawn_by` | zero or one `staff_users` → zero or many `content_items` |
| `content_versions.created_by` | exactly one `staff_users` → zero or many `content_versions` |
| `content_versions.item_id` | exactly one `content_items` → zero or many `content_versions` |
| `content_versions.published_by` | zero or one `staff_users` → zero or many `content_versions` |

## Donations

![Donations ERD](erd/5-donations.svg)

| Foreign key | Relationship |
| --- | --- |
| `donation_charge_refunds.payment_id` | exactly one `donation_payments` → zero or many `donation_charge_refunds` |
| `donation_payments.donation_id` | exactly one `donations` → zero or many `donation_payments` |
| `donation_referrals.created_by_donation_id` | zero or one `donations` → zero or many `donation_referrals` |
| `donations.contact_id` | zero or one `contacts` → zero or many `donations` |
| `donations.referral_id` | zero or one `donation_referrals` → zero or many `donations` |
| `donations.renewal_of` | zero or one `donations` → zero or many `donations` |
| `referral_visits.referral_id` | exactly one `donation_referrals` → zero or many `referral_visits` |
| `share_actions.referral_id` | exactly one `donation_referrals` → zero or many `share_actions` |

## Newsletter

![Newsletter ERD](erd/6-newsletter.svg)

| Foreign key | Relationship |
| --- | --- |
| `newsletter_deliveries.contact_id` | exactly one `contacts` → zero or many `newsletter_deliveries` |
| `newsletter_deliveries.issue_id` | exactly one `newsletter_issues` → zero or many `newsletter_deliveries` |
| `newsletter_issues.approved_by` | zero or one `staff_users` → zero or many `newsletter_issues` |
| `newsletter_issues.created_by` | exactly one `staff_users` → zero or many `newsletter_issues` |
| `newsletter_issues.sent_by` | zero or one `staff_users` → zero or many `newsletter_issues` |
