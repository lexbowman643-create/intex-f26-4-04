-- Run connected as srca_owner, BEFORE schema.sql. Safe to repeat.
-- These grants apply to future objects created by srca_owner, not existing ones.
DO $$ BEGIN
  IF current_user <> 'srca_owner' THEN
    RAISE EXCEPTION 'Run owner-defaults.sql as srca_owner before schema.sql';
  END IF;
END $$;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO srca_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO srca_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT ON TABLES TO srca_readonly;
