-- 0055 — Default privileges for the private schema (M16 follow-up)
--
-- 0054 closed the default-privilege regrowth path for the public schema
-- only. The private schema never had default ACLs recorded either — but
-- PostgreSQL's implicit EXECUTE-to-PUBLIC applies to any future function
-- created there, and 0054 already revoked legacy-role USAGE on private,
-- so this is defense-in-depth: record an explicit restrictive default so
-- future private-schema functions are non-PUBLIC by default (the runtime
-- role gets explicit per-function grants, as every migration does).

ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA private
  REVOKE EXECUTE ON FUNCTIONS FROM anon, authenticated, service_role;
