-- 0040 — Go server runtime role (fusion_app)
--
-- The FUSION ONE Go server (see /server) is the sole production application
-- backend. Its runtime database credential is this deliberately restricted
-- role — NOT the migration owner, NOT superuser, NOT BYPASSRLS:
--   * LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS
--   * no DDL capability of any kind (schema evolution happens exclusively
--     through database/tools/apply.ts with the migration credential)
--   * table/function access is granted incrementally by the domain
--     migrations that need it (the pattern proven by fusion_executor in
--     0035, minus the BYPASSRLS escape hatch)
--
-- Because the runtime role does NOT bypass RLS, every RLS-enabled table it
-- must touch also receives an explicit permissive policy scoped TO
-- fusion_app in the domain migration that grants the table. Tables without
-- such a policy remain inaccessible to the runtime by default (fail-closed).
--
-- Business tables today carry Supabase browser-era policies (TO
-- authenticated, driven by private.can_access_app()). Those stay untouched
-- until the frontend cutover removes the last direct browser consumer; the
-- new fusion_app policies are additive.
--
-- Set the login password out-of-band (credentials never live in the repo):
--   bun run set-role-password.ts            # reads ROLE/FUSIONONE_ROLE_PASSWORD
-- then point the server's FUSIONONE_DB_URL at this role's pooler string:
--   postgresql://fusion_app.<project-ref>:<password>@<pooler-host>:5432/postgres

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fusion_app') THEN
    CREATE ROLE fusion_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;

GRANT CONNECT ON DATABASE postgres TO fusion_app;
GRANT USAGE ON SCHEMA public TO fusion_app;

-- Startup schema compatibility check (read-only; the server never migrates).
GRANT SELECT ON TABLE public.schema_migrations TO fusion_app;
