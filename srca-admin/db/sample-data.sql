-- SRCA sample data (populate script) for the IS 402 database deliverable.
--
-- Run AFTER schema.sql (the create script), on a separate demo database,
-- never on the live one. It fills the tables from the normalization workbook:
--
--   staff_users 10 · businesses 10 · field_entries 36 · entry_workers ~70
--   contacts 32 · inquiries 44 · contact_pillars ~48
--
-- Everything is fictional: people, emails (example.org / srca.example), notes
-- and messages. Sample staff accounts can't sign in (their password_hash is not
-- a real hash). University data is deliberately left out.
--
-- pgAdmin: create a database (e.g. intex_demo), open a Query Tool on it, run
-- schema.sql, then this file. psql:
--   psql -d intex_demo -f srca-admin/db/schema.sql
--   psql -d intex_demo -f srca-admin/db/sample-data.sql
--
-- The whole load is one transaction: it all goes in, or nothing does.

BEGIN;

DO $$
BEGIN
  IF current_database() = 'intex' THEN
    RAISE EXCEPTION 'Refusing to load fake data into the live database "intex". Create a separate database (e.g. intex_demo), run schema.sql there, then this file.';
  END IF;
  IF EXISTS (SELECT 1 FROM staff_users WHERE email LIKE '%@srca.example') THEN
    RAISE EXCEPTION 'Sample data is already loaded in this database (staff @srca.example exist).';
  END IF;
END $$;

-- ── Staff (shared by both processes) ────────────────────────────────────────
-- field = Staff, editor = Manager, admin = Admin. Field staff need a pillar
-- (or all_pillars); others must have neither (constraint staff_pillar_assignment).
INSERT INTO staff_users (email, full_name, role_code, pillar_id, all_pillars, password_hash, must_change_password)
SELECT s.email, s.full_name, s.role_code, p.pillar_id, s.all_pillars, 'sample-account-cannot-sign-in', FALSE
FROM (VALUES
  ('ana.pita@srca.example',      'Ana Pita',      'field',  'Job creation',      FALSE),
  ('ben.tome@srca.example',      'Ben Tome',      'field',  'Job creation',      FALSE),
  ('grace.oti@srca.example',     'Grace Oti',     'field',  'Job creation',      FALSE),
  ('peter.sade@srca.example',    'Peter Sade',    'field',  NULL,                TRUE),
  ('lily.hou@srca.example',      'Lily Hou',      'field',  'Education',         FALSE),
  ('sam.wale@srca.example',      'Sam Wale',      'field',  'Basic human needs', FALSE),
  ('john.kwaimani@srca.example', 'John Kwaimani', 'editor', NULL,                FALSE),
  ('ruth.manu@srca.example',     'Ruth Manu',     'editor', NULL,                FALSE),
  ('mary.liufi@srca.example',    'Mary Liufi',    'admin',  NULL,                FALSE),
  ('david.olo@srca.example',     'David Olo',     'admin',  NULL,                FALSE)
) AS s (email, full_name, role_code, pillar_name, all_pillars)
LEFT JOIN pillars p ON p.pillar_name = s.pillar_name;

-- ── Businesses (the 4 seeded by schema.sql + 6 more) ────────────────────────
INSERT INTO businesses (business_name, pillar_id, province, start_date, is_demo)
SELECT b.name, (SELECT pillar_id FROM pillars WHERE pillar_name = 'Job creation'), b.province, b.start_date, TRUE
FROM (VALUES
  ('Munda Bakery',            'Western',     DATE '2025-03-01'),
  ('Lata Garden Supply',      'Temotu',      DATE '2025-06-15'),
  ('Kirakira Solar Repairs',  'Makira',      DATE '2025-09-01'),
  ('Auki Market Stall Co-op', 'Malaita',     DATE '2026-01-10'),
  ('Buala Carvings',          'Isabel',      DATE '2026-02-20'),
  ('Noro Fish Smokehouse',    'Western',     DATE '2026-04-05')
) AS b (name, province, start_date)
ON CONFLICT (business_name) DO NOTHING;

-- ── Field reports: 36 business reports, Sep–Nov 2026 ────────────────────────
-- Recorded by Job-creation field staff; reviewed by a Manager or Admin unless
-- still pending. Hours come from the people on the report (hours_from = people).
WITH biz AS (
  SELECT business_id, pillar_id, row_number() OVER (ORDER BY business_id) AS n, count(*) OVER () AS total
  FROM businesses WHERE pillar_id = (SELECT pillar_id FROM pillars WHERE pillar_name = 'Job creation')
), recorders AS (
  SELECT user_id, row_number() OVER (ORDER BY user_id) AS n, count(*) OVER () AS total
  FROM staff_users WHERE email IN ('ana.pita@srca.example', 'ben.tome@srca.example', 'grace.oti@srca.example', 'peter.sade@srca.example')
), reviewers AS (
  SELECT user_id, row_number() OVER (ORDER BY user_id) AS n, count(*) OVER () AS total
  FROM staff_users WHERE role_code IN ('editor', 'admin') AND email LIKE '%@srca.example'
), g AS (
  SELECT i, DATE '2026-09-01' + ((i * 5) % 91) AS d FROM generate_series(1, 36) AS i
)
INSERT INTO field_entries (client_id, entry_type, pillar_id, business_id, entry_date, period_month, note,
                           recorded_by, recorded_at, synced_at, last_change_id, hours_from,
                           review_status, reviewed_by, reviewed_at, review_note)
SELECT gen_random_uuid(), 'business_metrics', b.pillar_id, b.business_id, g.d, date_trunc('month', g.d)::date,
       (ARRAY['Steady week of sales', 'New equipment delivered', 'Trained two new workers', 'Rain slowed deliveries',
              'Market day went well', 'Restocked supplies from Honiara', 'Order for school uniforms', 'Repairs finished early',
              'Customer numbers up', 'Cash-book reviewed with staff', 'Power cut for two days', 'First export order'])[1 + (g.i % 12)],
       r.user_id, g.d + TIME '16:30', g.d + TIME '18:00', gen_random_uuid(), 'people',
       s.status,
       CASE WHEN s.status = 'pending' THEN NULL ELSE v.user_id END,
       CASE WHEN s.status = 'pending' THEN NULL ELSE g.d + INTERVAL '2 days' END,
       CASE WHEN s.status = 'rejected' THEN 'Duplicate of an earlier report' END
FROM g
JOIN biz b ON b.n = 1 + (g.i % b.total)
JOIN recorders r ON r.n = 1 + (g.i % r.total)
JOIN reviewers v ON v.n = 1 + (g.i % v.total)
CROSS JOIN LATERAL (SELECT CASE WHEN g.i % 9 = 0 THEN 'rejected' WHEN g.i % 4 = 0 THEN 'pending' ELSE 'approved' END AS status) s;

-- Who worked on each report and their hours: the recorder plus 0–2 colleagues.
INSERT INTO entry_workers (entry_id, user_id, hours)
SELECT e.entry_id, w.user_id, 8 + ((e.entry_id * 7 + w.n * 5) % 33)
FROM field_entries e
JOIN staff_users rec ON rec.user_id = e.recorded_by
CROSS JOIN LATERAL (
  SELECT user_id, row_number() OVER (ORDER BY (user_id = e.recorded_by) DESC, (user_id * 31 + e.entry_id) % 7) AS n
  FROM staff_users
  WHERE email IN ('ana.pita@srca.example', 'ben.tome@srca.example', 'grace.oti@srca.example', 'peter.sade@srca.example')
) w
WHERE rec.email LIKE '%@srca.example' AND w.n <= 1 + (e.entry_id % 3);

-- The report keeps a snapshot of its totals; it must equal its worker rows.
UPDATE field_entries e
SET employees = t.people, hours_worked = t.hours
FROM (SELECT entry_id, count(*) AS people, sum(hours) AS hours FROM entry_workers GROUP BY entry_id) t
WHERE t.entry_id = e.entry_id;

-- ── Contacts: 32 people and organizations (no university contacts) ──────────
WITH g AS (SELECT i FROM generate_series(1, 32) AS i),
owners AS (
  SELECT user_id, row_number() OVER (ORDER BY user_id) AS n, count(*) OVER () AS total
  FROM staff_users WHERE role_code IN ('editor', 'admin') AND email LIKE '%@srca.example'
)
INSERT INTO contacts (contact_type, full_name, email, phone, organization, country, status, owner_user_id,
                      newsletter_opt_in, contact_consent_at, created_at, updated_at)
SELECT t.contact_type,
       f.first || ' ' || l.last,
       lower(f.first || '.' || l.last || g.i || '@example.org'),
       CASE WHEN g.i % 3 = 0 THEN NULL ELSE '+1 555 01' || lpad(g.i::text, 2, '0') END,
       CASE t.contact_type
         WHEN 'funder'   THEN (ARRAY['Ward Family Foundation', 'Pacific Hope Trust', 'Harbor Light Fund'])[1 + g.i % 3]
         WHEN 'business' THEN (ARRAY['Pacific Freight Ltd', 'Island Print Co', 'Reef Telecom'])[1 + g.i % 3]
         WHEN 'volunteer' THEN CASE WHEN g.i % 2 = 0 THEN 'Honiara Youth Club' END
       END,
       (ARRAY['United States', 'Australia', 'New Zealand', 'Solomon Islands', 'Fiji', 'United Kingdom'])[1 + g.i % 6],
       (ARRAY['New', 'Contacted', 'In conversation', 'Partner/Donor', 'Closed'])[1 + g.i % 5],
       CASE WHEN g.i % 5 = 0 THEN NULL ELSE o.user_id END,           -- every 5th contact has no owner yet
       g.i % 2 = 0,
       TIMESTAMPTZ '2026-09-01 09:00+00' + (g.i * INTERVAL '2 days 3 hours'),
       TIMESTAMPTZ '2026-09-01 09:00+00' + (g.i * INTERVAL '2 days 3 hours'),
       TIMESTAMPTZ '2026-09-01 09:00+00' + (g.i * INTERVAL '2 days 3 hours')
FROM g
JOIN owners o ON o.n = 1 + (g.i % o.total)
CROSS JOIN LATERAL (SELECT (ARRAY['donor', 'funder', 'business', 'volunteer', 'other'])[1 + g.i % 5] AS contact_type) t
CROSS JOIN LATERAL (SELECT (ARRAY['Leilani', 'Tom', 'Sina', 'Kevin', 'Rosa', 'Maya', 'Jonah', 'Ella', 'Noah', 'Priya', 'Lucas', 'Hana', 'Owen', 'Talia', 'Felix', 'Ivy'])[1 + g.i % 16] AS first) f
CROSS JOIN LATERAL (SELECT (ARRAY['Ward', 'Harris', 'Toli', 'Ma', 'Ellis', 'Chen', 'Reid', 'Park', 'Fono', 'Shah', 'Gray'])[1 + g.i % 11] AS last) l;

-- Pillars each contact is interested in: one or two.
INSERT INTO contact_pillars (contact_id, pillar_id)
SELECT c.contact_id, p.pillar_id
FROM contacts c
JOIN pillars p ON p.pillar_id IN (1 + c.contact_id % 3, 1 + (c.contact_id + 1) % 3)
WHERE c.email LIKE '%@example.org' AND (p.pillar_id = 1 + c.contact_id % 3 OR c.contact_id % 2 = 0)
ON CONFLICT DO NOTHING;

-- ── Inquiries: every contact sends one; 12 send a second (44 in all) ────────
-- The inquiry type is per inquiry and can differ from the contact type.
WITH c AS (
  SELECT contact_id, contact_type, row_number() OVER (ORDER BY contact_id) AS n
  FROM contacts WHERE email LIKE '%@example.org'
), seq AS (
  SELECT c.*, 1 AS k FROM c
  UNION ALL
  SELECT c.*, 2 AS k FROM c WHERE c.n % 8 IN (1, 3, 6)
)
INSERT INTO inquiries (contact_id, inquiry_type, support_type, interests, message, source_page, received_at, first_response_at)
SELECT s.contact_id,
       CASE WHEN s.k = 2 AND s.contact_type = 'volunteer' THEN 'donor' ELSE s.contact_type END,
       CASE CASE WHEN s.k = 2 AND s.contact_type = 'volunteer' THEN 'donor' ELSE s.contact_type END
         WHEN 'donor'     THEN (ARRAY['One-time gift', 'Monthly giving'])[1 + s.n % 2]
         WHEN 'funder'    THEN 'Grant partnership'
         WHEN 'business'  THEN (ARRAY['Sponsorship', 'Buying from SRCA businesses'])[1 + s.n % 2]
         WHEN 'volunteer' THEN (ARRAY['Tutoring', 'Event help', 'Skills training'])[1 + s.n % 3]
         ELSE 'General question'
       END,
       (SELECT string_agg(p.pillar_name, ', ' ORDER BY p.pillar_id) FROM contact_pillars cp JOIN pillars p USING (pillar_id) WHERE cp.contact_id = s.contact_id),
       CASE CASE WHEN s.k = 2 AND s.contact_type = 'volunteer' THEN 'donor' ELSE s.contact_type END
         WHEN 'donor'     THEN (ARRAY['How can I set up a monthly gift?', 'Where does my donation go?', 'Can I give in memory of a family member?',
                                      'Our club raised money for school books. How do we send it?'])[1 + (s.n + s.k) % 4]
         WHEN 'funder'    THEN (ARRAY['We would like to discuss a grant for 2027.', 'Is there a report on last year''s results?',
                                      'Following up on our call about funding water projects.'])[1 + (s.n + s.k) % 3]
         WHEN 'business'  THEN (ARRAY['Our company wants to sponsor job training.', 'Can we buy products from the businesses you support?',
                                      'We could donate shipping for supplies.'])[1 + (s.n + s.k) % 3]
         WHEN 'volunteer' THEN (ARRAY['Our club can help at the next market day.', 'I would like to tutor students online.',
                                      'I can teach basic bookkeeping to business owners.'])[1 + (s.n + s.k) % 3]
         ELSE (ARRAY['Do you have internships next summer?', 'How can our church group learn more?', 'Following up on my earlier message.'])[1 + (s.n + s.k) % 3]
       END,
       (ARRAY['/contact', '/donate', '/join'])[1 + s.n % 3],
       TIMESTAMPTZ '2026-09-02 10:00+00' + (s.n * INTERVAL '2 days 3 hours') + ((s.k - 1) * INTERVAL '19 days'),
       CASE WHEN (s.n + s.k) % 3 = 0 THEN NULL
            ELSE TIMESTAMPTZ '2026-09-02 10:00+00' + (s.n * INTERVAL '2 days 3 hours') + ((s.k - 1) * INTERVAL '19 days') + INTERVAL '1 day' END
FROM seq s;

-- ── Summary (read-only checks) ──────────────────────────────────────────────
SELECT 'staff_users (sample)' AS table_name, count(*) AS rows FROM staff_users WHERE email LIKE '%@srca.example'
UNION ALL SELECT 'businesses', count(*) FROM businesses
UNION ALL SELECT 'field_entries', count(*) FROM field_entries
UNION ALL SELECT 'entry_workers', count(*) FROM entry_workers
UNION ALL SELECT 'contacts', count(*) FROM contacts
UNION ALL SELECT 'contact_pillars', count(*) FROM contact_pillars
UNION ALL SELECT 'inquiries', count(*) FROM inquiries
UNION ALL SELECT 'reports whose totals differ from their workers (should be 0)',
  count(*) FROM field_entries e
  WHERE e.employees IS DISTINCT FROM (SELECT count(*) FROM entry_workers w WHERE w.entry_id = e.entry_id)
     OR e.hours_worked IS DISTINCT FROM (SELECT sum(hours) FROM entry_workers w WHERE w.entry_id = e.entry_id);

COMMIT;
