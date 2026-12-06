-- ─────────────────────────────────────────────────────────────────────────────
-- 0043 — Read access for the financial-year closing validation (M5 follow-up).
--
-- 0042 granted the store/financial-year tables but not the business tables
-- the closing validation reads. private.validate_fy_close — now ported to
-- the Go financial-year service — must read every FY-carrying business
-- table (bills, line items, payments, ledger rows, proformas, trade-ins,
-- inventory) plus parties (the open-proforma warning shows the party
-- name). This migration grants fusion_app exactly that read surface:
-- SELECT-only, RLS permissive (business data is shared across active app
-- users in this product; write paths stay permission-gated per domain and
-- arrive with their own milestones).
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

-- ═══ 1. RLS policies (read-only, TO fusion_app) ═══════════════════════════════

CREATE POLICY sales_app_read ON public.sales
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY sale_items_app_read ON public.sale_items
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY purchases_app_read ON public.purchases
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY purchase_items_app_read ON public.purchase_items
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY payments_in_app_read ON public.payments_in
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY payments_out_app_read ON public.payments_out
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY account_fund_entries_app_read ON public.account_fund_entries
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY account_transfers_app_read ON public.account_transfers
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY proforma_invoices_app_read ON public.proforma_invoices
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY proforma_invoice_items_app_read ON public.proforma_invoice_items
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY proforma_trade_ins_app_read ON public.proforma_trade_ins
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY trade_ins_app_read ON public.trade_ins
  FOR SELECT TO fusion_app USING (true);
CREATE POLICY inventory_items_app_read ON public.inventory_items
  FOR SELECT TO fusion_app USING (true);
-- Guarded: the policy may already exist from the other migration (identical
-- definition) — fresh replays (e.g. new Supabase projects) must stay idempotent.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
     WHERE schemaname = 'public' AND tablename = 'parties'
       AND policyname = 'parties_app_read'
  ) THEN
CREATE POLICY parties_app_read ON public.parties
  FOR SELECT TO fusion_app USING (true);
  END IF;
END
$$;

-- ═══ 2. Table privileges (SELECT only) ════════════════════════════════════════

GRANT SELECT ON TABLE
  public.sales,
  public.sale_items,
  public.purchases,
  public.purchase_items,
  public.payments_in,
  public.payments_out,
  public.account_fund_entries,
  public.account_transfers,
  public.proforma_invoices,
  public.proforma_invoice_items,
  public.proforma_trade_ins,
  public.trade_ins,
  public.inventory_items,
  public.parties
TO fusion_app;
