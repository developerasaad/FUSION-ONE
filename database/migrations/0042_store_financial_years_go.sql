-- ─────────────────────────────────────────────────────────────────────────────
-- 0042 — Store + financial-years domains for the Go server (M5).
--
-- Grants the fusion_app runtime role everything the Go store and
-- financial-year services need, behind a real second authorization
-- challenge:
--   * lifecycle-critical tables (store, financial_years, closing records,
--     bank_accounts, payment_modes, and the account_transactions
--     opening-balance path) get RLS policies that resolve the
--     transaction-local actor (app.user_id) → role → permission and fail
--     closed — a direct database writer without the matching permission
--     cannot mutate them even though the Go layer already checks first;
--   * private.has_app_permission(text) is the boolean sibling of
--     private.require_app_permission: RLS policies need OR-safe boolean
--     results (an exception inside a policy would abort statements that a
--     sibling policy should allow), while the Go services keep calling the
--     raising variant for clear operator-facing errors;
--   * trigger/guard functions fire as the acting role, so fusion_app needs
--     EXECUTE on the financial-year lifecycle guard, the closed-year write
--     guard, the business-date helper, and the store-phone canonicalizer.
--
-- Permissions added: store.read, store.write, fy.read, fy.manage.
-- Owner receives all four; the user role receives store.read + fy.read
-- (every active app user reads the store and the year ladder; lifecycle
-- mutations are owner-only, matching the current product).
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('store.read',  'Read the store profile and financial-year pointer'),
  ('store.write', 'Update the store profile and run first-time store setup'),
  ('fy.read',     'Read the financial-year ladder and closing reviews'),
  ('fy.manage',   'Create, open, and close financial years');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('store.read', 'store.write', 'fy.read', 'fy.manage');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('store.read', 'fy.read');

-- ═══ 2. Boolean permission resolver for RLS policies ════════════════════════
-- Same resolution as private.require_app_permission but returns false
-- instead of raising, so multiple permissive policies combine with OR
-- semantics. Fails closed: no transaction-local actor, inactive user, or
-- missing grant ⇒ false.

CREATE FUNCTION private.has_app_permission(p_permission text)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user uuid;
BEGIN
  BEGIN
    v_user := nullif(current_setting('app.user_id', true), '')::uuid;
  EXCEPTION WHEN others THEN
    RETURN false;
  END;
  IF v_user IS NULL THEN
    RETURN false;
  END IF;
  RETURN EXISTS (
    SELECT 1
      FROM public.users u
      JOIN public.role_permissions rp ON rp.role_key = u.user_type
      JOIN public.permissions p ON p.key = rp.permission_key
     WHERE u.id = v_user
       AND u.status = 'active'
       AND p.key = p_permission
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.has_app_permission(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.has_app_permission(text) TO fusion_app;

-- ═══ 3. fusion_app RLS policies ═════════════════════════════════════════════
-- Legacy `TO authenticated` policies stay untouched for the old browser
-- path. Policies below are additive and scoped TO fusion_app only.

-- store: shared read (every active app user, mirroring the old
-- can_access_app read policy); writes require store.write.
CREATE POLICY store_app_read ON public.store
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY store_app_insert ON public.store
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('store.write'));
CREATE POLICY store_app_update ON public.store
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('store.write'))
  WITH CHECK (private.has_app_permission('store.write'));

-- financial_years: shared read; lifecycle writes require fy.manage. The
-- trg_fy_lifecycle_guard trigger (closed years permanent, no deletes, no
-- premature opening) fires for fusion_app too — see the EXECUTE grants in §5.
CREATE POLICY financial_years_app_read ON public.financial_years
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY financial_years_app_insert ON public.financial_years
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));
CREATE POLICY financial_years_app_update ON public.financial_years
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('fy.manage'))
  WITH CHECK (private.has_app_permission('fy.manage'));

-- Closing records: shared read (the closing-review viewer); the close
-- transaction writes them under fy.manage. The header total refresh after
-- the detail inserts is an UPDATE while the year is still open.
CREATE POLICY financial_year_closings_app_read ON public.financial_year_closings
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY financial_year_closings_app_insert ON public.financial_year_closings
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));
CREATE POLICY financial_year_closings_app_update ON public.financial_year_closings
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('fy.manage'))
  WITH CHECK (private.has_app_permission('fy.manage'));

CREATE POLICY closing_account_balances_app_read ON public.closing_account_balances
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY closing_account_balances_app_insert ON public.closing_account_balances
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));

CREATE POLICY closing_receivables_app_read ON public.closing_receivables
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY closing_receivables_app_insert ON public.closing_receivables
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));

CREATE POLICY closing_payables_app_read ON public.closing_payables
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY closing_payables_app_insert ON public.closing_payables
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));

CREATE POLICY closing_inventory_items_app_read ON public.closing_inventory_items
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY closing_inventory_items_app_insert ON public.closing_inventory_items
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));

CREATE POLICY closing_validation_results_app_read ON public.closing_validation_results
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY closing_validation_results_app_insert ON public.closing_validation_results
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));

-- bank_accounts / payment_modes: shared read; the first-time store setup
-- creates them under store.write. (Full account management arrives with the
-- payments/accounts milestone, which adds its own policies.)
CREATE POLICY bank_accounts_app_read ON public.bank_accounts
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY bank_accounts_app_insert ON public.bank_accounts
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('store.write'));

CREATE POLICY payment_modes_app_read ON public.payment_modes
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY payment_modes_app_insert ON public.payment_modes
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('store.write'));

-- account_transactions: the financial-year opening transition writes
-- opening-balance rows under fy.manage. The later payments/accounts
-- milestone adds its own INSERT/UPDATE policies — RLS permissive policies
-- combine with OR, so each milestone scopes exactly its own writes.
CREATE POLICY account_transactions_app_read ON public.account_transactions
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY account_transactions_app_fy_opening ON public.account_transactions
  FOR INSERT TO fusion_app WITH CHECK (private.has_app_permission('fy.manage'));

-- ═══ 4. Table privileges for fusion_app ══════════════════════════════════════

GRANT SELECT ON TABLE
  public.store,
  public.financial_years,
  public.financial_year_closings,
  public.closing_account_balances,
  public.closing_receivables,
  public.closing_payables,
  public.closing_inventory_items,
  public.closing_validation_results,
  public.bank_accounts,
  public.payment_modes,
  public.account_transactions
TO fusion_app;

GRANT INSERT, UPDATE ON TABLE
  public.store,
  public.financial_years,
  public.financial_year_closings
TO fusion_app;

GRANT INSERT ON TABLE
  public.closing_account_balances,
  public.closing_receivables,
  public.closing_payables,
  public.closing_inventory_items,
  public.closing_validation_results,
  public.bank_accounts,
  public.payment_modes,
  public.account_transactions
TO fusion_app;

-- ═══ 5. Trigger / guard function EXECUTE grants ═════════════════════════════
-- Trigger functions run with the acting role's privileges: every guard the
-- Go lifecycle transactions fire through needs EXECUTE for fusion_app.

GRANT EXECUTE ON FUNCTION
  private.business_date(),
  private.enforce_fy_lifecycle(),
  private.enforce_open_year_for_write(),
  private.store_phone_canonical(),
  private.try_normalize_phone_in(text)
TO fusion_app;
