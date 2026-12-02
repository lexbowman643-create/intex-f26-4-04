BEGIN;
SET LOCAL search_path = public, pg_catalog;
SET LOCAL lock_timeout = '5s';

ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS all_pillars BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE staff_users DROP CONSTRAINT IF EXISTS field_staff_have_pillar;
DO $$ BEGIN
  ALTER TABLE staff_users ADD CONSTRAINT staff_pillar_assignment CHECK (
    (role_code = 'field' AND ((pillar_id IS NOT NULL) <> all_pillars))
    OR (role_code <> 'field' AND pillar_id IS NULL AND NOT all_pillars)
  );
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE businesses ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE;
-- Mark the four exact fictional examples inserted by the previous schema.
UPDATE businesses b SET is_demo = TRUE FROM pillars p
WHERE p.pillar_id = b.pillar_id AND p.pillar_name = 'Job creation'
  AND (b.business_name, b.province) IN (
    ('Auki Poultry Co-op', 'Malaita'), ('Gizo Sewing Works', 'Western'),
    ('Honiara Coconut Oil', 'Guadalcanal'), ('Tulagi Boat Repair', 'Central')
  );

COMMIT;
