-- NOT FINAL. The dashboard and CRM export query these tables and columns.
-- They are a guess at the team ERD so the admin code has something to aim at.
-- Reconcile names with the real ERD, then update lib/metrics.js and
-- routes/admin.js (CRM export) to match. (Field app tables are in schema.sql.)

-- contacts:  contact_id, contact_type, full_name, email, phone, organization,
--            country, status, owner_user_id -> staff_users, created_at
-- inquiries: inquiry_id, contact_id -> contacts, status, owner_user_id,
--            received_at, first_response_at
