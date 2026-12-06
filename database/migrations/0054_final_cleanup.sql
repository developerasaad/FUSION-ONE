-- 0054 — Final cleanup: retire the legacy browser/Supabase-Auth surface
-- (FUSION ONE reimplementation, M16)
--
-- The Go server is the ONLY application: the browser talks to it through
-- cookie-session JSON (+ the /api/realtime WebSocket), the legacy Bun
-- backend is retired, and no client uses Supabase Auth, PostgREST, or
-- Storage from the browser. This migration removes the migration-phase
-- database machinery in one forward-only step:
--
--   1. The legacy browser RLS policies (every policy granted to
--      anon/authenticated) and the storage.objects policies that carried
--      the browser's bucket access.
--   2. The users → auth.users foreign key (users_id_fkey): public.users
--      becomes the self-sufficient user table (its email/password columns
--      are the Go auth model since 0041). This unblocks Go-native user
--      invitations and removals.
--   3. The Supabase-Auth integration glue: the on_auth_user_created
--      provisioning trigger + private.handle_new_auth_user, and the 0027
--      supabase_auth_admin cascade objects (they existed only to serve
--      the dropped FK).
--   4. The legacy business RPCs whose Go ports are complete and verified
--      (M5–M13): the sale/purchase/payment/proforma/FY/store/search
--      workflows. The DB-native KEEP set is untouched: the messaging
--      runtime primitives (claim/recover/advance/complete, retry/cancel/
--      poke/upsert_reminder/trigger_reminder, messages_overview,
--      money_text), the bill-number claim helpers (and the FY-label
--      helpers they call), the lock helpers, business_date, the
--      permission guards, the search foundations behind the generated
--      columns, and every trigger family (open-year write guards, FY
--      lifecycle, inventory identity/freeze, phone canonicalization,
--      users invariants, message-ready + realtime NOTIFY).
--   5. The anon/authenticated/service_role table, sequence, and function
--      grants on the application schemas, and the default privileges
--      that regrew them — the final posture is deny-all for the legacy
--      browser roles. The Go runtime role (fusion_app) keeps exactly its
--      established grants; the Supabase Storage API credentials
--      (service_role) keep the platform-managed storage schema access.
--   6. The fusion_executor role (0035) — the legacy Bun messaging
--      runtime's restricted role; the Go runtime uses fusion_app.
--   7. New least-privilege surface for the Go user-management features:
--      INSERT/DELETE on public.users for fusion_app (invitations and
--      removals), behind the existing double-challenge permission model.
--
-- user_type is deliberately KEPT: 0041 made it the foreign-key reference
-- into the roles catalog (the single source of truth for roles — there is
-- no separate role_id column and no sync trigger). The old plan note about
-- dropping it was superseded by that design.
--
-- Idempotence is NOT required (forward-only, recorded by apply.ts), but
-- every drop targets objects that exist per the 0001–0053 history.

-- ═══ 1. Legacy browser RLS policies (public schema) ════════════════════════
-- Every policy granted to anon or authenticated existed to serve the
-- PostgREST browser path. Drop them all, then assert none remain.

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT schemaname, tablename, policyname
      FROM pg_policies
     WHERE schemaname = 'public'
       AND (
         'anon' = ANY (roles::name[])
         OR 'authenticated' = ANY (roles::name[])
       )
  LOOP
    EXECUTE format('DROP POLICY %I ON %I.%I', r.policyname, r.schemaname, r.tablename);
  END LOOP;
END
$$;

-- 0027: the supabase_auth_admin cascade policy (served the FK being
-- dropped below).
DROP POLICY users_auth_admin_cascade_delete ON public.users;

-- Legacy storage.objects policies (the browser's bucket access): the
-- payment-qr and store_assets policies referenced the removed browser
-- auth helpers; all object storage now flows through the Go server's
-- service-role integration.
DROP POLICY payment_qr_read   ON storage.objects;
DROP POLICY payment_qr_insert ON storage.objects;
DROP POLICY payment_qr_delete ON storage.objects;
DROP POLICY store_assets_read   ON storage.objects;
DROP POLICY store_assets_insert ON storage.objects;
DROP POLICY store_assets_update ON storage.objects;
DROP POLICY store_assets_delete ON storage.objects;

-- ═══ 2. users → auth.users decoupling ══════════════════════════════════════

ALTER TABLE public.users DROP CONSTRAINT users_id_fkey;

-- ═══ 3. Supabase-Auth integration glue ═════════════════════════════════════

DROP TRIGGER on_auth_user_created ON auth.users;
DROP FUNCTION private.handle_new_auth_user();

-- 0027's DELETE grant for the auth service's cascade (the FK is gone).
REVOKE DELETE ON TABLE public.users FROM supabase_auth_admin;

-- ═══ 4. Legacy business RPCs (Go ports complete + verified, M5–M13) ════════
-- Signatures from the live catalog. NO CASCADE: any unexpected dependent
-- fails the migration loudly instead of silently widening the drop.

-- Sales / proformas.
DROP FUNCTION public.create_sale(payload jsonb);
DROP FUNCTION public.update_sale(payload jsonb);
DROP FUNCTION public.cancel_sale(p_sale_id uuid);
DROP FUNCTION public.delete_sale(p_sale_id uuid);
DROP FUNCTION public.create_proforma(payload jsonb);
DROP FUNCTION public.update_proforma(payload jsonb);
DROP FUNCTION public.void_proforma(p_proforma_id uuid);

-- Purchases / payments / ledger.
DROP FUNCTION public.create_purchase(payload jsonb);
DROP FUNCTION public.pay_purchase(p_purchase_id uuid, p_amount numeric, p_date date, p_bank_account_id uuid, p_payment_mode_id uuid);
DROP FUNCTION public.receive_payment(p_sale_id uuid, p_amount numeric, p_date date, p_bank_account_id uuid, p_payment_mode_id uuid);
DROP FUNCTION public.create_trade_in_purchase_bill(p_sale_id uuid, p_trade_in_id uuid);
DROP FUNCTION public.add_funds(p_bank_account_id uuid, p_amount numeric, p_date date, p_financial_year_id uuid, p_notes text);
DROP FUNCTION public.transfer_funds(p_from_bank_account_id uuid, p_to_bank_account_id uuid, p_amount numeric, p_date date, p_financial_year_id uuid, p_notes text);

-- Financial-year lifecycle / store onboarding.
DROP FUNCTION public.create_financial_year(p_start_date date, p_end_date date);
DROP FUNCTION public.open_financial_year(p_fy_id uuid);
DROP FUNCTION public.close_financial_year(p_fy_id uuid);
DROP FUNCTION public.get_closing_readiness(p_fy_id uuid);
DROP FUNCTION public.complete_store_setup(payload jsonb);

-- Browser search RPCs (the Go search ports query the generated columns
-- and pg_trgm indexes directly; those foundations stay).
DROP FUNCTION public.search_inventory(p_query text, p_financial_year_id uuid, p_status text, p_limit integer, p_offset integer, p_exclude_ids uuid[]);
DROP FUNCTION public.search_parties(p_query text, p_limit integer, p_offset integer);
DROP FUNCTION public.list_purchase_eligible_items(p_financial_year_id uuid);

-- Auth-coupled helpers + workflow internals only reachable through the
-- dropped RPCs. (is_owner / can_access_app also lose their last policy
-- references in section 1; jsonb_array_len's only callers were the
-- dropped payload RPCs; inventory_lineage_ids was dead since 0022 — the
-- live helper inventory_lineage_documented STAYS; fy_start_year_full /
-- fy_end_year_2 STAY — the bill-number claim helpers call them.)
DROP FUNCTION private.is_owner();
DROP FUNCTION private.can_access_app();
DROP FUNCTION private.jsonb_array_len(v jsonb);
DROP FUNCTION private.inventory_lineage_ids(p_item_ids uuid[]);
DROP FUNCTION private.validate_fy_close(p_fy financial_years);
DROP FUNCTION private.write_fy_closing_record(p_fy financial_years, p_closed_by uuid, p_synthesized boolean);

-- ═══ 5. Legacy grants + default privileges (deny-all browser posture) ══════

-- Table/sequence grants. public.users' column grant to authenticated
-- (display_name UPDATE, 0008) needs its own statement; table-level
-- revokes do not touch column-level grants.
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated, service_role;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated, service_role;
REVOKE UPDATE (display_name) ON public.users FROM authenticated;

-- Function EXECUTE grants, restricted to the application-owned functions
-- (extension-owned catalog objects are left to the platform).
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT n.nspname AS schema, p.proname AS name,
           pg_get_function_identity_arguments(p.oid) AS args
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname IN ('public', 'private')
       AND p.proowner = (SELECT oid FROM pg_roles WHERE rolname = 'postgres')
       AND NOT EXISTS (
             SELECT 1 FROM pg_depend d
              WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM PUBLIC, anon, authenticated, service_role',
                   r.schema, r.name, r.args);
  END LOOP;
END
$$;

-- Schema USAGE granted to the browser/legacy roles by 0031/0033.
REVOKE USAGE ON SCHEMA private FROM authenticated, service_role;

-- Default privileges (postgres grantor, public schema) keep re-granting
-- the legacy roles on every new object — close that path. fusion_app is
-- granted explicitly per migration, as before.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON TABLES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE ALL ON SEQUENCES FROM anon, authenticated, service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated, service_role;

-- ═══ 6. Retire the legacy messaging-runtime role ═══════════════════════════
-- fusion_executor (0035) served the Bun backend's messaging pool. The Go
-- runtime connects as fusion_app (0040+) with its own grants. Hosted
-- Supabase's postgres role is not superuser (it holds only an
-- admin-option membership, which does not confer DROP OWNED rights), so
-- the role's privileges are revoked explicitly — catalog-driven, exactly
-- the grants 0035/0052/0053 made — before the role itself is dropped.

DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT format('REVOKE ALL ON %I.%I FROM fusion_executor', n.nspname, c.relname) AS stmt
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace,
      LATERAL aclexplode(c.relacl) a
      JOIN pg_roles grantee ON grantee.oid = a.grantee
     WHERE grantee.rolname = 'fusion_executor'
       AND c.relkind IN ('r', 'p')
  LOOP
    EXECUTE r.stmt;
  END LOOP;
  FOR r IN
    SELECT format('REVOKE ALL ON FUNCTION %I.%I(%s) FROM fusion_executor',
                   n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) AS stmt
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace,
      LATERAL aclexplode(p.proacl) a
      JOIN pg_roles grantee ON grantee.oid = a.grantee
     WHERE grantee.rolname = 'fusion_executor'
  LOOP
    EXECUTE r.stmt;
  END LOOP;
  EXECUTE 'REVOKE USAGE ON SCHEMA public FROM fusion_executor';
END
$$;

DROP ROLE fusion_executor;

-- ═══ 7. Go user-management surface (invite / remove) ═══════════════════════
-- With the auth.users FK gone, the Go service creates and removes
-- public.users rows directly. Same least-privilege shape as 0041: the
-- permission middleware (first challenge) + private.require_app_permission
-- (second challenge) gate every write.

GRANT INSERT, DELETE ON TABLE public.users TO fusion_app;

CREATE POLICY users_app_insert ON public.users
  FOR INSERT TO fusion_app WITH CHECK (true);
CREATE POLICY users_app_delete ON public.users
  FOR DELETE TO fusion_app USING (true);

-- ═══ 8. Post-migration assertions (fail loudly on anything missed) ═════════

DO $$
DECLARE
  leftover_policies  INTEGER;
  leftover_grants    INTEGER;
  leftover_fk        INTEGER;
  leftover_role      INTEGER;
BEGIN
  SELECT count(*) INTO leftover_policies
    FROM pg_policies
   WHERE schemaname = 'public'
     AND ('anon' = ANY (roles::name[]) OR 'authenticated' = ANY (roles::name[]));

  SELECT count(*) INTO leftover_grants
    FROM information_schema.role_table_grants
   WHERE grantee IN ('anon', 'authenticated')
     AND table_schema = 'public';

  SELECT count(*) INTO leftover_fk
    FROM pg_constraint
   WHERE contype = 'f'
     AND conrelid = 'public.users'::regclass
     AND confrelid = 'auth.users'::regclass;

  SELECT count(*) INTO leftover_role
    FROM pg_roles WHERE rolname = 'fusion_executor';

  IF leftover_policies > 0 THEN
    RAISE EXCEPTION 'CLEANUP_INCOMPLETE: % legacy browser policies remain in public', leftover_policies;
  END IF;
  IF leftover_grants > 0 THEN
    RAISE EXCEPTION 'CLEANUP_INCOMPLETE: % legacy table grants remain in public', leftover_grants;
  END IF;
  IF leftover_fk > 0 THEN
    RAISE EXCEPTION 'CLEANUP_INCOMPLETE: the users→auth.users foreign key remains';
  END IF;
  IF leftover_role > 0 THEN
    RAISE EXCEPTION 'CLEANUP_INCOMPLETE: fusion_executor still exists';
  END IF;
END
$$;
