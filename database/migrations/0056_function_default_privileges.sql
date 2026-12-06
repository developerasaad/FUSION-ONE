-- 0056 — Function default privileges, database-wide (M16 follow-up)
--
-- 0054/0055 tried to close the default-privilege regrowth path with
-- schema-scoped statements. Verified empirically on this PostgreSQL 17
-- (Supabase): the SCHEMA-SCOPED "ALTER DEFAULT PRIVILEGES ... IN SCHEMA s
-- REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC" is a NO-OP for the implicit
-- built-in PUBLIC grant (no pg_default_acl entry is recorded and new
-- functions still get NULL proacl = PUBLIC EXECUTE), while the
-- DATABASE-WIDE form below works: new functions created by postgres
-- default to owner-only EXECUTE (proacl = {postgres=X/postgres}).
--
-- Every application function gets its runtime grants EXPLICITLY per
-- migration (fusion_app etc.), so the restrictive default is exactly the
-- final system's posture.

ALTER DEFAULT PRIVILEGES FOR ROLE postgres
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
