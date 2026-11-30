-- Database logins and permissions (least privilege). Run ONCE as the RDS
-- master user, BEFORE db/schema.sql:
--   psql "host=... dbname=srca user=MASTER" -v owner_pw='...' -v app_pw='...' -v ro_pw='...' -f db/roles.sql
-- Store each password in AWS Secrets Manager. The running app uses ONLY srca_app.

CREATE ROLE srca_owner LOGIN PASSWORD :'owner_pw';  -- runs schema.sql; owns the tables
CREATE ROLE srca_app LOGIN PASSWORD :'app_pw';      -- the running website
CREATE ROLE srca_readonly LOGIN PASSWORD :'ro_pw';  -- reports and backup checks

GRANT CONNECT ON DATABASE srca TO srca_owner, srca_app, srca_readonly;
GRANT USAGE, CREATE ON SCHEMA public TO srca_owner;
GRANT USAGE ON SCHEMA public TO srca_app, srca_readonly;

-- Tables srca_owner creates later get these grants automatically.
ALTER DEFAULT PRIVILEGES FOR ROLE srca_owner IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO srca_app;
ALTER DEFAULT PRIVILEGES FOR ROLE srca_owner IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO srca_app;
ALTER DEFAULT PRIVILEGES FOR ROLE srca_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO srca_readonly;
