-- Database logins and permissions (least privilege). Run as the RDS
-- master user, BEFORE owner-defaults.sql and schema.sql (run those as srca_owner):
--   psql "host=... dbname=intex user=MASTER" -v ON_ERROR_STOP=1 -f db/roles.sql
-- Supply owner_pw/app_pw/ro_pw with psql \prompt for missing roles only.
-- Existing roles and passwords are preserved. No database is created.
-- Store each password in AWS Secrets Manager. The running app uses ONLY srca_app.

SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_owner') AS owner_exists,
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') AS app_exists,
       EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_readonly') AS readonly_exists
\gset
\if :owner_exists
\else
CREATE ROLE srca_owner LOGIN PASSWORD :'owner_pw';  -- runs schema.sql; owns the tables
\endif
\if :app_exists
\else
CREATE ROLE srca_app LOGIN PASSWORD :'app_pw';      -- the running website
\endif
\if :readonly_exists
\else
CREATE ROLE srca_readonly LOGIN PASSWORD :'ro_pw';  -- reports and backup checks
\endif

-- DBNAME is psql's current connection database; quote it as an identifier.
GRANT CONNECT ON DATABASE :"DBNAME" TO srca_owner, srca_app, srca_readonly;
GRANT USAGE, CREATE ON SCHEMA public TO srca_owner;
GRANT USAGE ON SCHEMA public TO srca_app, srca_readonly;

-- Reconnect as srca_owner and run owner-defaults.sql BEFORE schema.sql.
-- The RDS master (postgres) cannot assign another role's default privileges.
