-- ─────────────────────────────────────────────────────────────────────────────
-- 0047 — Purchases domain for the Go server (M8).
--
-- Grants the fusion_app runtime role the purchase write surface:
-- bill creation (Type A existing-device linkage + Type B new devices),
-- subsequent payments (pay_purchase), and trade-in recovery bills.
-- Reads were already granted by 0043 (SELECT on purchases, purchase_items,
-- payments_out, sales, trade_ins, inventory_items, parties).
--
-- Targeted SECURITY DEFINER guards (the mandate's "genuinely-DB-native
-- things — targeted guards"):
--   private.claim_purchase_bill_number(fy) — THE serialization point of the
--     reference create_purchase: FOR UPDATE on the FY row + the atomic
--     counter consumption + the canonical PUR-<start>-<end>-<n> format.
--     Lifted behind a definer guard because the fusion_app UPDATE policy on
--     financial_years is fy.manage-gated (owner-only, matching the product's
--     lifecycle authorization), while bill creation is a staff-capable
--     action (purchases.create). In the reference the counter UPDATE ran
--     under the browser's owner-only RLS policy, so staff sessions silently
--     skipped the increment (a latent duplicate-bill-number defect); the Go
--     port preserves the product INVARIANT instead — sequential numbers,
--     exactly one per successful bill, for every authorized actor. Failed
--     transactions still consume nothing (rollback restores the counter).
--   private.lock_fy_covering_date(date) — the pay-flow serialization
--     against a concurrent year close (the reference pay_purchase's
--     FOR UPDATE on the FY covering the payment date).
--
-- Permissions added: purchases.read, purchases.create, purchases.pay
-- (owner + user — the shared-business-data model of the current product).
--
-- Transactional auto-send intent helpers (private.create_auto_invoice_job /
-- private.create_auto_receipt_job, 0028) are called by the Go transactions
-- verbatim — the messaging RUNTIME stays M13; the intent arming is part of
-- the purchase/pay flows' observable behavior.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('purchases.read',   'Read purchase bills and their line items'),
  ('purchases.create', 'Record supplier purchase bills (new devices and existing-device linkage)'),
  ('purchases.pay',    'Record payments against supplier purchase bills');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('purchases.read', 'purchases.create', 'purchases.pay');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('purchases.read', 'purchases.create', 'purchases.pay');

-- ═══ 2. Targeted SECURITY DEFINER guards ═════════════════════════════════════

CREATE OR REPLACE FUNCTION private.claim_purchase_bill_number(p_fy_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  fy public.financial_years%ROWTYPE;
BEGIN
  -- The reference create_purchase's opening FOR UPDATE: every bill for a
  -- financial year serializes here (create vs create, create vs close).
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  UPDATE public.financial_years
     SET purchase_counter = fy.purchase_counter + 1
   WHERE id = p_fy_id;
  RETURN 'PUR-' || public.fy_start_year_full(fy) || '-' || public.fy_end_year_2(fy)
         || '-' || lpad((fy.purchase_counter + 1)::text, 4, '0');
END;
$$;

COMMENT ON FUNCTION private.claim_purchase_bill_number(uuid) IS
  'Atomic purchase bill-number claim: locks the FY row, consumes exactly one counter, returns the canonical PUR-… number. Called inside the Go purchase/recovery transactions; rollback restores the counter.';

CREATE OR REPLACE FUNCTION private.lock_fy_covering_date(p_date date)
RETURNS TABLE(fy_id uuid, fy_status text, fy_start date, fy_end date)
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT f.id, f.status, f.start_date, f.end_date
    FROM public.financial_years f
   WHERE p_date >= f.start_date AND p_date <= f.end_date
   ORDER BY f.start_date
   LIMIT 1
   FOR UPDATE OF f
$$;

COMMENT ON FUNCTION private.lock_fy_covering_date(date) IS
  'Locks the financial year covering a payment date (the reference pay_purchase serialization against a concurrent year close). Returns the row for the caller transaction to validate.';

-- ═══ 3. fusion_app RLS policies ══════════════════════════════════════════════
-- Permissive policies OR-combine with the 0043 read policies. No DELETE
-- anywhere (bills are permanent history; PUR-TRD cancellations are the
-- sale-flow's own writes, M9).

CREATE POLICY purchases_app_insert ON public.purchases
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('purchases.create'));

-- pay_purchase's only purchase mutation is the paid/due split — the table
-- privilege below is column-scoped to exactly those two columns.
CREATE POLICY purchases_app_update ON public.purchases
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('purchases.pay'))
  WITH CHECK (private.has_app_permission('purchases.pay'));

CREATE POLICY purchase_items_app_insert ON public.purchase_items
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('purchases.create'));

-- payments_out / account_transactions rows are written by BOTH flows:
-- creation-time paid (purchases.create) and later payments (purchases.pay).
CREATE POLICY payments_out_app_insert ON public.payments_out
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('purchases.create')
              OR private.has_app_permission('purchases.pay'));

CREATE POLICY account_transactions_app_purchase_insert ON public.account_transactions
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('purchases.create')
              OR private.has_app_permission('purchases.pay'));

-- ═══ 4. Table privileges ═════════════════════════════════════════════════════

GRANT INSERT ON TABLE public.purchases TO fusion_app;
GRANT UPDATE (paid, due) ON TABLE public.purchases TO fusion_app;
GRANT INSERT ON TABLE public.purchase_items TO fusion_app;
GRANT INSERT ON TABLE public.payments_out TO fusion_app;
GRANT INSERT ON TABLE public.account_transactions TO fusion_app;

-- ═══ 5. Function EXECUTE ═════════════════════════════════════════════════════

GRANT EXECUTE ON FUNCTION
  private.claim_purchase_bill_number(uuid),
  private.lock_fy_covering_date(date),
  private.create_auto_invoice_job(text, uuid),
  private.create_auto_receipt_job(text, uuid),
  private.inventory_lineage_documented(uuid[]),
  public.fy_start_year_full(public.financial_years),
  public.fy_end_year_2(public.financial_years)
TO fusion_app;
