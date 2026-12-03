-- Read-only metadata review. Does not read application records, hashes or secrets.
BEGIN READ ONLY;
SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolreplication,
       rolbypassrls, rolcanlogin
FROM pg_roles WHERE rolname IN ('srca_app', 'srca_owner');
SELECT grantee, table_schema, table_name, privilege_type
FROM information_schema.role_table_grants
WHERE grantee IN ('srca_app', 'srca_owner') ORDER BY 1, 2, 3, 4;
SELECT grantee, object_schema, object_name, object_type, privilege_type
FROM information_schema.role_usage_grants
WHERE grantee IN ('srca_app', 'srca_owner') ORDER BY 1, 2, 3;
SELECT r.rolname AS owner, n.nspname AS schema, a.defaclobjtype, a.defaclacl::text
FROM pg_default_acl a JOIN pg_roles r ON r.oid = a.defaclrole
LEFT JOIN pg_namespace n ON n.oid = a.defaclnamespace
WHERE r.rolname IN ('srca_app', 'srca_owner');
SELECT n.nspname AS schema, c.relname AS sequence,
       has_sequence_privilege('srca_app', c.oid, 'USAGE') AS app_usage,
       has_sequence_privilege('srca_app', c.oid, 'SELECT') AS app_select,
       has_sequence_privilege('srca_app', c.oid, 'UPDATE') AS app_update
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE c.relkind = 'S' AND n.nspname = 'public' ORDER BY c.relname;
ROLLBACK;
