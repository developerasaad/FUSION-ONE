-- 0027: auth-service user-profile cascade (GRANT + RLS policy) ──────────────
--
-- ROOT CAUSE FIXED HERE
--   Supabase Auth (GoTrue) deletes auth.users rows using its own
--   supabase_auth_admin database role. public.users.id references
--   auth.users(id) ON DELETE CASCADE, but that role held NEITHER the
--   DELETE privilege on public.users NOR any RLS policy covering it
--   (RLS is enabled on public.users; its policies are scoped to the
--   authenticated role only). Deleting an auth user that still had its
--   application profile row therefore failed inside the FK cascade with
--   "permission denied" — surfaced as HTTP 500 from the Admin API.
--
--   Observed impact:
--     * TEST reset (reset-test.ts) intermittently failed on auth-user
--       deletion whenever public.users still contained the owner row.
--     * Supabase dashboard user deletion fails the same way.
--     * backend user-management removal flows (admin.auth.admin.deleteUser)
--       return 500 for any user whose public.users profile exists — the
--       code comment claiming "public.users follows via FK cascade" was
--       wrong until this migration.
--
-- FIX (least privilege: scoped to the auth service's own role only)
--   Grant supabase_auth_admin exactly the DELETE privilege and an RLS
--   DELETE policy on public.users. No application role (anon /
--   authenticated / service_role) gains anything; the policy is reachable
--   only through the auth service's own database connection, and it can
--   only fire as part of deleting the corresponding auth.users row.
--
--   Companion requirement (discovered while hardening the TEST reset):
--   financial_years.closed_by and financial_year_closings.closed_by
--   reference public.users ON DELETE SET NULL — nulling the closing actor
--   requires UPDATE privileges on those closed-year audit tables, which the
--   auth service's role deliberately does not hold (and the 0024 write
--   guard would reject such updates regardless). Deleting an auth user
--   whose account has closed a financial year therefore still fails inside
--   the cascade unless those referencing rows are removed first — the
--   closing audit trail is protected rather than silently erased. Full
--   data resets must wipe business data BEFORE deleting auth users
--   (reset-test.ts does); ordinary user removal only ever targets managed
--   users, who cannot close years (owner-only operation), so the app flows
--   stay clean.
--
--   Note for isolated restore drills: environments that stub Supabase
--   platform roles must also create supabase_auth_admin for this
--   migration to apply.

GRANT DELETE ON public.users TO supabase_auth_admin;

CREATE POLICY users_auth_admin_cascade_delete ON public.users
  FOR DELETE
  TO supabase_auth_admin
  USING (true);

-- Bookkeeping note: no schema_migrations INSERT here — the canonical
-- runner (apply.ts) records this file in schema_migrations itself.
