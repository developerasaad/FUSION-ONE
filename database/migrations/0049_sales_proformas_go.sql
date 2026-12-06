-- ─────────────────────────────────────────────────────────────────────────────
-- 0049 — Sales + proformas domain for the Go server (M9).
--
-- Grants the fusion_app runtime role the sales/proformas write surface:
-- sale creation (normal + proforma-conversion modes, with hidden PUR-TRD
-- trade-in acquisition bills), sale editing, cancellation (payment reversal
-- + trade-in graph reversal), deletion, and quotation lifecycle (create /
-- update / void). Reads were already granted by 0043 (SELECT on sales,
-- sale_items, trade_ins, payments_in, proforma_invoices, proforma_invoice_
-- items, proforma_trade_ins, purchases, purchase_items, inventory_items,
-- parties).
--
-- Targeted SECURITY DEFINER guards (the 0047/0048 pattern):
--   private.claim_sale_bill_number(fy)      — SAL-… numbers, sale_counter.
--   private.claim_proforma_bill_number(fy)  — PI-… numbers, proforma_counter.
--   private.claim_tradein_bill_number(fy)   — PUR-TRD-… numbers,
--     purchase_counter (the hidden acquisition bills of create_sale).
--   private.lock_financial_year(fy)         — the update/cancel/delete/void
--     serialization: FOR UPDATE on the FY row WITHOUT consuming a counter
--     (the reference's later-flow locks; the claim helpers above are the
--     create-flow locks).
-- All four validate the year's state and consume counters ONLY when open
-- (0048's fix), so a failed transaction rolls everything back.
--
-- The sale-flow reversal DELETEs (cancel/delete of a still-in-stock trade-in
-- device's graph) are the ONLY inventory deletions in the product — they
-- supersede 0046's "no DELETE" note for these flows. Bills stay permanent
-- history everywhere else.
--
-- Permissions added: sales.read, sales.create, sales.update, sales.cancel,
-- sales.delete, proformas.read, proformas.create, proformas.update,
-- proformas.void (owner + user — the shared-business-data model of the
-- current product).
--
-- Transactional auto-send intent (private.create_auto_invoice_job, 0028) is
-- called by the Go transactions verbatim ('sale' / 'proforma') — the
-- messaging RUNTIME stays M13; the intent arming is part of the flows'
-- observable behavior.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. Permission catalog ═══════════════════════════════════════════════════

INSERT INTO public.permissions (key, description) VALUES
  ('sales.read',      'Read sales invoices and their line items'),
  ('sales.create',    'Record sales invoices (including proforma conversions and trade-ins)'),
  ('sales.update',    'Edit prices, dates, and discounts of active sales'),
  ('sales.cancel',    'Cancel sales (reverses payments and restocks devices)'),
  ('sales.delete',    'Permanently delete unpaid sales and their trade-in graphs'),
  ('proformas.read',  'Read quotations (proforma invoices)'),
  ('proformas.create','Create quotations'),
  ('proformas.update','Edit active quotations'),
  ('proformas.void',  'Void active quotations');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'owner', key
  FROM public.permissions
 WHERE key IN ('sales.read', 'sales.create', 'sales.update', 'sales.cancel', 'sales.delete',
               'proformas.read', 'proformas.create', 'proformas.update', 'proformas.void');

INSERT INTO public.role_permissions (role_key, permission_key)
SELECT 'user', key
  FROM public.permissions
 WHERE key IN ('sales.read', 'sales.create', 'sales.update', 'sales.cancel', 'sales.delete',
               'proformas.read', 'proformas.create', 'proformas.update', 'proformas.void');

-- ═══ 2. Targeted SECURITY DEFINER guards (the 0048 pattern) ══════════════════
-- Lock FOR UPDATE → read state → increment ONLY when open → return the bill
-- number plus the year state. DROP first (CREATE OR REPLACE cannot change a
-- composite return type).

DROP FUNCTION IF EXISTS private.claim_sale_bill_number(uuid);

CREATE OR REPLACE FUNCTION private.claim_sale_bill_number(p_fy_id uuid)
RETURNS TABLE(bill_number text, fy_status text, fy_start date, fy_end date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  fy public.financial_years%ROWTYPE;
BEGIN
  -- The reference create_sale's common FOR UPDATE: every sale (and every
  -- competing close) for a financial year serializes here.
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;

  IF fy.status = 'open' THEN
    UPDATE public.financial_years
       SET sale_counter = fy.sale_counter + 1
     WHERE id = p_fy_id;
    bill_number := 'SAL-' || public.fy_start_year_full(fy) || '-' || public.fy_end_year_2(fy)
                   || '-' || lpad((fy.sale_counter + 1)::text, 4, '0');
  ELSE
    -- Nothing consumed: the caller (already holding the row lock for the
    -- rest of its transaction) raises the context-specific rejection.
    bill_number := NULL;
  END IF;
  fy_status := fy.status;
  fy_start := fy.start_date;
  fy_end := fy.end_date;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION private.claim_sale_bill_number(uuid) IS
  'Atomic sale bill-number claim: locks the FY row, consumes exactly one sale_counter ONLY when the year is open, returns the canonical SAL-… number plus the year state. Called inside the Go sale transactions; failed transactions roll the counter back.';

DROP FUNCTION IF EXISTS private.claim_proforma_bill_number(uuid);

CREATE OR REPLACE FUNCTION private.claim_proforma_bill_number(p_fy_id uuid)
RETURNS TABLE(bill_number text, fy_status text, fy_start date, fy_end date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  fy public.financial_years%ROWTYPE;
BEGIN
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;

  IF fy.status = 'open' THEN
    UPDATE public.financial_years
       SET proforma_counter = fy.proforma_counter + 1
     WHERE id = p_fy_id;
    bill_number := 'PI-' || public.fy_start_year_full(fy) || '-' || public.fy_end_year_2(fy)
                   || '-' || lpad((fy.proforma_counter + 1)::text, 4, '0');
  ELSE
    bill_number := NULL;
  END IF;
  fy_status := fy.status;
  fy_start := fy.start_date;
  fy_end := fy.end_date;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION private.claim_proforma_bill_number(uuid) IS
  'Atomic proforma bill-number claim: locks the FY row, consumes exactly one proforma_counter ONLY when the year is open, returns the canonical PI-… number plus the year state. Called inside the Go proforma transactions; failed transactions roll the counter back.';

DROP FUNCTION IF EXISTS private.claim_tradein_bill_number(uuid);

CREATE OR REPLACE FUNCTION private.claim_tradein_bill_number(p_fy_id uuid)
RETURNS TABLE(bill_number text, fy_status text, fy_start date, fy_end date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  fy public.financial_years%ROWTYPE;
BEGIN
  -- The hidden PUR-TRD acquisition bills of create_sale continue the
  -- purchase counter (preserved numbering: first bill = counter + 1). The
  -- FY row is already locked by the sale's own claim in the same
  -- transaction; this re-lock is a no-op and keeps the helper
  -- self-sufficient.
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;

  IF fy.status = 'open' THEN
    UPDATE public.financial_years
       SET purchase_counter = fy.purchase_counter + 1
     WHERE id = p_fy_id;
    bill_number := 'PUR-TRD-' || public.fy_start_year_full(fy) || '-' || public.fy_end_year_2(fy)
                   || '-' || lpad((fy.purchase_counter + 1)::text, 4, '0');
  ELSE
    bill_number := NULL;
  END IF;
  fy_status := fy.status;
  fy_start := fy.start_date;
  fy_end := fy.end_date;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION private.claim_tradein_bill_number(uuid) IS
  'Atomic trade-in acquisition bill-number claim: locks the FY row, consumes exactly one purchase_counter ONLY when the year is open, returns the canonical PUR-TRD-… number plus the year state. Called once per trade-in device inside the Go sale transactions; failed transactions roll the counters back.';

DROP FUNCTION IF EXISTS private.lock_financial_year(uuid);

CREATE OR REPLACE FUNCTION private.lock_financial_year(p_fy_id uuid)
RETURNS TABLE(fy_status text, fy_start date, fy_end date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  fy public.financial_years%ROWTYPE;
BEGIN
  -- The reference update_sale / cancel_sale / delete_sale /
  -- update_proforma / void_proforma FOR UPDATE on the sale's year: the
  -- serialization against a concurrent close. No counter is consumed —
  -- these flows never issue bill numbers.
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  fy_status := fy.status;
  fy_start := fy.start_date;
  fy_end := fy.end_date;
  RETURN NEXT;
END;
$$;

COMMENT ON FUNCTION private.lock_financial_year(uuid) IS
  'Locks a financial year row (FOR UPDATE) without consuming any counter — the update/cancel/delete/void serialization against a concurrent year close. Returns the year state for the caller transaction to validate.';

-- ═══ 3. fusion_app RLS policies ══════════════════════════════════════════════
-- Permissive policies OR-combine with the 0043 read policies and the
-- 0046/0047 write policies. The sale-flow DELETEs are the product's only
-- reversals-through-deletion (cancel/delete of a still-in-stock trade-in
-- device's hidden acquisition graph); everything else is status history.

-- Sales: one UPDATE policy covers edit (prices) and the status flips of
-- cancel/delete — the permission split is enforced route-side and by the
-- per-flow second challenge (require_app_permission).
CREATE POLICY sales_app_insert ON public.sales
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));
CREATE POLICY sales_app_update ON public.sales
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('sales.update')
         OR private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'))
  WITH CHECK (private.has_app_permission('sales.update')
              OR private.has_app_permission('sales.cancel')
              OR private.has_app_permission('sales.delete'));
CREATE POLICY sales_app_delete ON public.sales
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('sales.delete'));

CREATE POLICY sale_items_app_insert ON public.sale_items
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));
CREATE POLICY sale_items_app_update ON public.sale_items
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('sales.update'))
  WITH CHECK (private.has_app_permission('sales.update'));
CREATE POLICY sale_items_app_delete ON public.sale_items
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('sales.delete'));

CREATE POLICY trade_ins_app_insert ON public.trade_ins
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));
CREATE POLICY trade_ins_app_delete ON public.trade_ins
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'));

-- payments_in: creation-time payment only (subsequent payments are the
-- payments milestone's own surface).
CREATE POLICY payments_in_app_insert ON public.payments_in
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));

-- purchases: the sale flow writes the hidden PUR-TRD acquisition bills
-- (INSERT under sales.create) and reverses them — status flip on the resold
-- branch (sales.cancel/sales.delete), full deletion on the in-stock branch.
CREATE POLICY purchases_app_sale_insert ON public.purchases
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));
CREATE POLICY purchases_app_status_update ON public.purchases
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'))
  WITH CHECK (private.has_app_permission('sales.cancel')
              OR private.has_app_permission('sales.delete'));
CREATE POLICY purchases_app_sale_delete ON public.purchases
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'));

CREATE POLICY purchase_items_app_sale_insert ON public.purchase_items
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));
CREATE POLICY purchase_items_app_sale_delete ON public.purchase_items
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'));

-- inventory_items: the sale flow adds trade-in devices (INSERT), flips
-- device status in_stock↔sold (UPDATE — the 0046 inventory.update policy
-- already covers manual edits; this policy scopes the sale-flow
-- transitions), and deletes a still-in-stock trade-in device on full
-- reversal — the ONLY deletions in the product (supersedes 0046's
-- "no DELETE" note for the sale flows).
CREATE POLICY inventory_items_app_sale_insert ON public.inventory_items
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create'));
CREATE POLICY inventory_items_app_sale_update ON public.inventory_items
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('sales.create')
         OR private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'))
  WITH CHECK (private.has_app_permission('sales.create')
              OR private.has_app_permission('sales.cancel')
              OR private.has_app_permission('sales.delete'));
CREATE POLICY inventory_items_app_sale_delete ON public.inventory_items
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('sales.cancel')
         OR private.has_app_permission('sales.delete'));

-- proforma_invoices: conversion (sales.create) and delete-reactivation
-- (sales.delete) write the status column besides the owner-flow edits.
CREATE POLICY proforma_invoices_app_insert ON public.proforma_invoices
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('proformas.create'));
CREATE POLICY proforma_invoices_app_update ON public.proforma_invoices
  FOR UPDATE TO fusion_app
  USING (private.has_app_permission('proformas.update')
         OR private.has_app_permission('proformas.void')
         OR private.has_app_permission('sales.create')
         OR private.has_app_permission('sales.delete'))
  WITH CHECK (private.has_app_permission('proformas.update')
              OR private.has_app_permission('proformas.void')
              OR private.has_app_permission('sales.create')
              OR private.has_app_permission('sales.delete'));

CREATE POLICY proforma_invoice_items_app_insert ON public.proforma_invoice_items
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('proformas.create')
              OR private.has_app_permission('proformas.update'));
CREATE POLICY proforma_invoice_items_app_delete ON public.proforma_invoice_items
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('proformas.update'));

CREATE POLICY proforma_trade_ins_app_insert ON public.proforma_trade_ins
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('proformas.create')
              OR private.has_app_permission('proformas.update'));
CREATE POLICY proforma_trade_ins_app_delete ON public.proforma_trade_ins
  FOR DELETE TO fusion_app
  USING (private.has_app_permission('proformas.update'));

-- account_transactions: creation payments (credit, 'sale') and cancel-time
-- reversals (debit, 'sale_cancelled'). The 0042/0047 policies cover the
-- fy-opening and purchase flows.
CREATE POLICY account_transactions_app_sale_insert ON public.account_transactions
  FOR INSERT TO fusion_app
  WITH CHECK (private.has_app_permission('sales.create')
              OR private.has_app_permission('sales.cancel'));

-- ═══ 4. Table privileges ═════════════════════════════════════════════════════
-- INSERT on purchases / purchase_items / inventory_items (trade-in devices)
-- and account_transactions was already granted by 0046/0047/0042 — the
-- hidden PUR-TRD bills and ledger rows ride those privileges; the policies
-- above gate them for the sale flows.

GRANT INSERT ON TABLE
  public.sales,
  public.sale_items,
  public.trade_ins,
  public.payments_in,
  public.proforma_invoices,
  public.proforma_invoice_items,
  public.proforma_trade_ins
TO fusion_app;

GRANT UPDATE ON TABLE
  public.sales,
  public.sale_items,
  public.proforma_invoices
TO fusion_app;

-- The sale flow's only purchase mutation beyond the pay split is the resold
-- branch's status flip — column-scoped exactly like 0047's paid/due grant.
GRANT UPDATE (status) ON TABLE public.purchases TO fusion_app;

GRANT DELETE ON TABLE
  public.sales,
  public.sale_items,
  public.trade_ins,
  public.purchase_items,
  public.purchases,
  public.inventory_items,
  public.proforma_invoice_items,
  public.proforma_trade_ins
TO fusion_app;

-- ═══ 5. Function EXECUTE ═════════════════════════════════════════════════════

GRANT EXECUTE ON FUNCTION
  private.claim_sale_bill_number(uuid),
  private.claim_proforma_bill_number(uuid),
  private.claim_tradein_bill_number(uuid),
  private.lock_financial_year(uuid),
  private.create_auto_invoice_job(text, uuid),
  public.fy_start_year_full(public.financial_years),
  public.fy_end_year_2(public.financial_years),
  public.money_text(numeric),
  private.business_date()
TO fusion_app;
