-- ─────────────────────────────────────────────────────────────────────────────
-- 0021 — Financial-year lifecycle, closing records, and readiness review.
--
-- The first migration of the COMPLETE FINANCIAL YEAR AND ACCOUNTING SYSTEM
-- REFACTOR (target design: docs/analysis/FY_REFACTOR_TARGET_ARCHITECTURE.md).
--
-- WHAT CHANGES
--   1. Three-state lifecycle: financial_years.status ∈ {upcoming, open,
--      closed} (replacing active|closed). Legacy 'active' rows become 'open'
--      when their start date has arrived (business date), else 'upcoming'.
--      New audit columns closed_at / closed_by on every closed year.
--   2. One authoritative business date: private.business_date()
--      (Asia/Kolkata), overridable for deterministic tests through the
--      fusionone.business_date session GUC.
--   3. Normalized, immutable closing records: financial_year_closings +
--      closing_account_balances / closing_receivables / closing_payables /
--      closing_inventory_items / closing_validation_results. One closing per
--      financial year (UNIQUE). Read-only for app users under RLS; written
--      only by the close RPC (owner) — and, for years closed before this
--      refactor, by the explicit, marker-carrying synthesis below.
--   4. One shared validation implementation — private.validate_fy_close —
--      used by BOTH the read-only readiness review (get_closing_readiness)
--      and the final close (rerun inside the transaction), so preview and
--      final close can never disagree.
--   5. The lifecycle RPCs: create_financial_year (upcoming years only,
--      Indian-FY shape, owner-only), open_financial_year (the transition
--      process: start date arrived, predecessor closed with a closing
--      record, single-open recheck under an advisory lock, idempotent
--      opening balances derived from the predecessor's closing record,
--      store default pointer switched atomically), close_financial_year
--      (owner-only, year must have ended, blocking validations rerun
--      transactionally, full snapshot written, next FY prepared strictly
--      as upcoming — NO inventory copying, NO opening balances here).
--   6. financial_years becomes SELECT-only for ordinary app users under
--      RLS (owner-only writes); every lifecycle mutation flows through the
--      owner-checked RPCs.
--   7. complete_store_setup creates the bootstrap FY as 'open'.
--
-- WHAT DOES NOT CHANGE (yet — 0022/0023/0024 follow)
--   Inventory remains per-FY until 0022 canonicalizes devices; payments
--   keep bill-side FY attribution until 0023; closed-year write triggers
--   arrive in 0024.
--
-- NO PRODUCTION STEP: this migration is applied to TEST only (canonical
-- runner). Production promotion is a separately authorized operation.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── 1. Lifecycle status model ──────────────────────────────────────────────

-- The authoritative business date (Asia/Kolkata). Deterministic tests
-- override it per session: SET fusionone.business_date = '2027-04-05';
CREATE OR REPLACE FUNCTION private.business_date()
RETURNS date
LANGUAGE sql
STABLE
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('fusionone.business_date', true), '')::date,
    (now() AT TIME ZONE 'Asia/Kolkata')::date
  )
$$;

REVOKE EXECUTE ON FUNCTION private.business_date() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.business_date() TO authenticated, service_role;

-- Three-state conversion, in the only safe order: (1) drop the legacy
-- 2-state constraint, (2) convert the rows, (3) add the 3-state constraint.
-- (The conversion UPDATE itself is safe without any constraint: 'closed'
-- stays, 'active' becomes 'open'/'upcoming' by the business date.)
ALTER TABLE public.financial_years DROP CONSTRAINT IF EXISTS financial_years_status_check;

-- Convert legacy rows (single statement, conversion decided by the business
-- date). closed_at stays NULL for legacy-closed years (the original close
-- time is unknown — never fabricated); the synthesized closing records in
-- §6 carry the explicit synthesized markers instead.
UPDATE public.financial_years
   SET status = CASE
                  WHEN status = 'closed' THEN 'closed'
                  WHEN start_date <= private.business_date() THEN 'open'
                  ELSE 'upcoming'
                END
 WHERE status <> 'closed';

-- Constraint name follows the table-defined convention (0002 created it
-- unnamed; the catalog name is financial_years_status_check).
ALTER TABLE public.financial_years
  ADD CONSTRAINT financial_years_status_check
  CHECK (status IN ('upcoming', 'open', 'closed'));

ALTER TABLE public.financial_years ADD COLUMN closed_at TIMESTAMPTZ;
ALTER TABLE public.financial_years ADD COLUMN closed_by UUID
  REFERENCES public.users(id) ON DELETE SET NULL;

-- ─── 2. Closing record tables (normalized, one per financial year) ─────────

CREATE TABLE public.financial_year_closings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  financial_year_id UUID NOT NULL UNIQUE REFERENCES public.financial_years(id),
  closed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  -- Normalized summary figures (queryable without unfolding the details).
  total_receivables NUMERIC(12, 2) NOT NULL DEFAULT 0,
  total_payables NUMERIC(12, 2) NOT NULL DEFAULT 0,
  closing_inventory_count INTEGER NOT NULL DEFAULT 0,
  closing_inventory_value NUMERIC(12, 2) NOT NULL DEFAULT 0,
  blocking_error_count INTEGER NOT NULL DEFAULT 0,
  warning_count INTEGER NOT NULL DEFAULT 0,
  info_count INTEGER NOT NULL DEFAULT 0,
  -- Document counters frozen at close.
  sale_counter INTEGER NOT NULL,
  purchase_counter INTEGER NOT NULL,
  proforma_counter INTEGER NOT NULL,
  -- True only for records synthesized by THIS migration for years that were
  -- closed before the closing-record system existed (explicit marker; the
  -- validation rows carry the derivation notes).
  synthesized BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.closing_account_balances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES public.financial_year_closings(id) ON DELETE CASCADE,
  bank_account_id UUID NOT NULL REFERENCES public.bank_accounts(id),
  -- Signed closing balance (credit − debit) of the account for the closed FY.
  balance NUMERIC(12, 2) NOT NULL
);

CREATE TABLE public.closing_receivables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES public.financial_year_closings(id) ON DELETE CASCADE,
  sale_id UUID NOT NULL REFERENCES public.sales(id),
  party_id UUID NOT NULL REFERENCES public.parties(id),
  bill_number TEXT NOT NULL,
  sale_date DATE NOT NULL,
  -- Amount outstanding at close (current due frozen at the closing boundary).
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0)
);

CREATE TABLE public.closing_payables (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES public.financial_year_closings(id) ON DELETE CASCADE,
  purchase_id UUID NOT NULL REFERENCES public.purchases(id),
  party_id UUID NOT NULL REFERENCES public.parties(id),
  bill_number TEXT NOT NULL,
  purchase_date DATE NOT NULL,
  amount NUMERIC(12, 2) NOT NULL CHECK (amount > 0)
);

CREATE TABLE public.closing_inventory_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES public.financial_year_closings(id) ON DELETE CASCADE,
  inventory_item_id UUID NOT NULL REFERENCES public.inventory_items(id),
  -- Frozen device identity + valuation at the closing boundary.
  brand TEXT NOT NULL,
  model TEXT NOT NULL,
  imei TEXT NOT NULL,
  ram_rom TEXT,
  color TEXT,
  purchase_price NUMERIC(12, 2) NOT NULL,
  snapshot_value NUMERIC(12, 2) NOT NULL,
  source TEXT NOT NULL,
  status TEXT NOT NULL,
  acquisition_fy_id UUID REFERENCES public.financial_years(id)
);

CREATE TABLE public.closing_validation_results (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  closing_id UUID NOT NULL REFERENCES public.financial_year_closings(id) ON DELETE CASCADE,
  severity TEXT NOT NULL CHECK (severity IN ('blocking', 'warning', 'info')),
  code TEXT NOT NULL,
  message TEXT NOT NULL,
  detail JSONB
);

CREATE INDEX idx_closing_account_balances_closing ON public.closing_account_balances(closing_id);
CREATE INDEX idx_closing_receivables_closing ON public.closing_receivables(closing_id);
CREATE INDEX idx_closing_receivables_party ON public.closing_receivables(party_id);
CREATE INDEX idx_closing_payables_closing ON public.closing_payables(closing_id);
CREATE INDEX idx_closing_payables_party ON public.closing_payables(party_id);
CREATE INDEX idx_closing_inventory_closing ON public.closing_inventory_items(closing_id);
CREATE INDEX idx_closing_validation_closing ON public.closing_validation_results(closing_id);
CREATE INDEX idx_fy_closings_fy ON public.financial_year_closings(financial_year_id);

ALTER TABLE public.financial_year_closings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.closing_account_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.closing_receivables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.closing_payables ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.closing_inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.closing_validation_results ENABLE ROW LEVEL SECURITY;

-- Closing records are READ-ONLY history for every app user; only the owner
-- (through the close RPC, which runs as the invoking owner) may write them.
-- No DELETE policy exists at all — a finalized closing record is never
-- deletable through the API.
CREATE POLICY "closing_read" ON public.financial_year_closings
  FOR SELECT TO authenticated USING (private.can_access_app());
CREATE POLICY "closing_owner_insert" ON public.financial_year_closings
  FOR INSERT TO authenticated WITH CHECK (private.is_owner());
CREATE POLICY "closing_owner_update" ON public.financial_year_closings
  FOR UPDATE TO authenticated USING (private.is_owner()) WITH CHECK (private.is_owner());

CREATE POLICY "closing_details_read" ON public.closing_account_balances
  FOR SELECT TO authenticated USING (private.can_access_app());
CREATE POLICY "closing_details_owner_insert" ON public.closing_account_balances
  FOR INSERT TO authenticated WITH CHECK (private.is_owner());

CREATE POLICY "closing_details_read" ON public.closing_receivables
  FOR SELECT TO authenticated USING (private.can_access_app());
CREATE POLICY "closing_details_owner_insert" ON public.closing_receivables
  FOR INSERT TO authenticated WITH CHECK (private.is_owner());

CREATE POLICY "closing_details_read" ON public.closing_payables
  FOR SELECT TO authenticated USING (private.can_access_app());
CREATE POLICY "closing_details_owner_insert" ON public.closing_payables
  FOR INSERT TO authenticated WITH CHECK (private.is_owner());

CREATE POLICY "closing_details_read" ON public.closing_inventory_items
  FOR SELECT TO authenticated USING (private.can_access_app());
CREATE POLICY "closing_details_owner_insert" ON public.closing_inventory_items
  FOR INSERT TO authenticated WITH CHECK (private.is_owner());

CREATE POLICY "closing_details_read" ON public.closing_validation_results
  FOR SELECT TO authenticated USING (private.can_access_app());
CREATE POLICY "closing_details_owner_insert" ON public.closing_validation_results
  FOR INSERT TO authenticated WITH CHECK (private.is_owner());

-- ─── 3. The ONE shared closing validation (preview AND final close) ─────────

-- Read-only validation of a financial year's closing readiness. Returns a
-- JSONB array of findings: {severity, code, message, detail}. Severity
-- classes per the specification: BLOCKING errors (material integrity),
-- WARNINGS (review required, not necessarily blocking), INFO (visible
-- facts — ordinary outstanding invoices never block closure).
CREATE OR REPLACE FUNCTION private.validate_fy_close(p_fy public.financial_years)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  findings jsonb := '[]'::jsonb;
  v_bad record;
  v_count integer;
  v_total numeric;
  v_bal numeric;
  v_proforma record;
  v_gap record;
  v_acct record;
BEGIN
  -- ── BLOCKING: sales arithmetic ────────────────────────────────────────────
  FOR v_bad IN
    SELECT s.bill_number,
           s.total,
           COALESCE((SELECT SUM(si.sold_price) FROM public.sale_items si WHERE si.sale_id = s.id), 0) AS item_sum,
           s.final_total,
           GREATEST(0, s.total - s.discount - s.trade_in_credit) AS expected_final,
           s.paid + s.due AS paid_due_sum
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND (
         COALESCE((SELECT SUM(si.sold_price) FROM public.sale_items si WHERE si.sale_id = s.id), 0) IS DISTINCT FROM s.total
         OR GREATEST(0, s.total - s.discount - s.trade_in_credit) IS DISTINCT FROM s.final_total
         OR (s.paid + s.due) IS DISTINCT FROM s.final_total
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'SALE_ARITHMETIC',
      'message', format('Sale %s: stored totals disagree with their items or paid/due split', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'total', v_bad.total, 'item_sum', v_bad.item_sum,
                                   'final_total', v_bad.final_total, 'expected_final', v_bad.expected_final,
                                   'paid_plus_due', v_bad.paid_due_sum));
  END LOOP;

  -- paid must equal the sum of its payment rows (every sale — cancelled
  -- sales retain their payments by design).
  FOR v_bad IN
    SELECT s.bill_number, s.paid,
           COALESCE((SELECT SUM(pi.amount) FROM public.payments_in pi WHERE pi.sale_id = s.id), 0) AS paid_sum
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND s.paid IS DISTINCT FROM COALESCE((SELECT SUM(pi.amount) FROM public.payments_in pi WHERE pi.sale_id = s.id), 0)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'SALE_PAID_MISMATCH',
      'message', format('Sale %s: paid amount disagrees with its payment records', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'paid', v_bad.paid, 'payments_sum', v_bad.paid_sum));
  END LOOP;

  -- ── BLOCKING: purchase arithmetic ─────────────────────────────────────────
  FOR v_bad IN
    SELECT p.bill_number, p.total,
           COALESCE((SELECT SUM(pi.item_cost) FROM public.purchase_items pi WHERE pi.purchase_id = p.id), 0) AS item_sum,
           p.paid + p.due AS paid_due_sum
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id
       AND (
         COALESCE((SELECT SUM(pi.item_cost) FROM public.purchase_items pi WHERE pi.purchase_id = p.id), 0) IS DISTINCT FROM p.total
         OR (p.paid + p.due) IS DISTINCT FROM p.total
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PURCHASE_ARITHMETIC',
      'message', format('Purchase %s: stored totals disagree with its item costs or paid/due split', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'total', v_bad.total, 'item_cost_sum', v_bad.item_sum,
                                   'paid_plus_due', v_bad.paid_due_sum));
  END LOOP;

  FOR v_bad IN
    SELECT p.bill_number, p.paid,
           COALESCE((SELECT SUM(po.amount) FROM public.payments_out po WHERE po.purchase_id = p.id), 0) AS paid_sum,
           p.bill_number LIKE 'PUR-TRD-%' AS is_barter,
           EXISTS (
             SELECT 1
               FROM public.purchase_items pi
               JOIN public.purchase_items pi2 ON pi2.inventory_item_id = pi.inventory_item_id
               JOIN public.purchases p2 ON p2.id = pi2.purchase_id
              WHERE pi.purchase_id = p.id
                AND p2.bill_number LIKE 'PUR-TRD-%'
                AND p2.status = 'cancelled'
           ) AS is_recovery
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id
       AND p.paid > 0
       AND p.paid IS DISTINCT FROM COALESCE((SELECT SUM(po.amount) FROM public.payments_out po WHERE po.purchase_id = p.id), 0)
  LOOP
    IF v_bad.is_barter THEN
      -- PUR-TRD bills settle by exchange credit — no cash trail by design.
      NULL;
    ELSIF v_bad.is_recovery THEN
      findings := findings || jsonb_build_object(
        'severity', 'warning', 'code', 'RECOVERY_CREDIT_SETTLED',
        'message', format('Purchase %s is settled by trade-in credit with no cash trail (recovery purchase)', v_bad.bill_number),
        'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'paid', v_bad.paid));
    ELSE
      findings := findings || jsonb_build_object(
        'severity', 'blocking', 'code', 'PURCHASE_PAID_MISMATCH',
        'message', format('Purchase %s: paid amount disagrees with its payment records', v_bad.bill_number),
        'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'paid', v_bad.paid, 'payments_sum', v_bad.paid_sum));
    END IF;
  END LOOP;

  -- ── BLOCKING: payment ↔ ledger pairing (both directions) ──────────────────
  FOR v_bad IN
    SELECT 'in' AS direction, pi.id AS payment_id, pi.amount,
           (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type IN ('payment_in', 'sale') AND t.reference_id = pi.id) AS ledger_rows
      FROM public.payments_in pi
     WHERE pi.financial_year_id = p_fy.id
       AND (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id)
           <> 1
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_PAIRING',
      'message', 'A payment received in this year does not pair exactly with its ledger entry',
      'detail', jsonb_build_object('direction', v_bad.direction, 'payment_id', v_bad.payment_id,
                                   'amount', v_bad.amount, 'ledger_rows', v_bad.ledger_rows));
  END LOOP;

  FOR v_bad IN
    SELECT 'out' AS direction, po.id AS payment_id, po.amount,
           (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) AS ledger_rows
      FROM public.payments_out po
     WHERE po.financial_year_id = p_fy.id
       AND (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id)
           <> 1
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_PAIRING',
      'message', 'A payment made in this year does not pair exactly with its ledger entry',
      'detail', jsonb_build_object('direction', v_bad.direction, 'payment_id', v_bad.payment_id,
                                   'amount', v_bad.amount, 'ledger_rows', v_bad.ledger_rows));
  END LOOP;

  -- Ledger rows referencing payments must match amount/type/date/bank.
  FOR v_bad IN
    SELECT t.reference_type, t.reference_id, t.amount AS ledger_amount, t.type AS ledger_type,
           t.bank_account_id AS ledger_bank,
           CASE t.reference_type WHEN 'payment_in' THEN pi.amount WHEN 'payment_out' THEN po.amount END AS payment_amount,
           CASE t.reference_type WHEN 'payment_in' THEN pi.bank_account_id WHEN 'payment_out' THEN po.bank_account_id END AS payment_bank
      FROM public.account_transactions t
      LEFT JOIN public.payments_in pi ON t.reference_type = 'payment_in' AND pi.id = t.reference_id
      LEFT JOIN public.payments_out po ON t.reference_type = 'payment_out' AND po.id = t.reference_id
     WHERE t.financial_year_id = p_fy.id
       AND t.reference_type IN ('payment_in', 'payment_out')
       AND (
         (t.reference_type = 'payment_in' AND pi.id IS NULL)
         OR (t.reference_type = 'payment_out' AND po.id IS NULL)
         OR t.amount IS DISTINCT FROM COALESCE(pi.amount, po.amount)
         OR t.bank_account_id IS DISTINCT FROM COALESCE(pi.bank_account_id, po.bank_account_id)
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_MISMATCH',
      'message', 'A ledger entry for a payment disagrees with the payment record (amount or account)',
      'detail', jsonb_build_object('reference_type', v_bad.reference_type, 'reference_id', v_bad.reference_id,
                                   'ledger_amount', v_bad.ledger_amount, 'payment_amount', v_bad.payment_amount));
  END LOOP;

  -- ── BLOCKING: every dated row lies inside its own financial year ──────────
  FOR v_bad IN
    SELECT 'sales' AS table_name, s.bill_number AS ref, s.date AS row_date, s.financial_year_id
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND (s.date < p_fy.start_date OR s.date > p_fy.end_date)
    UNION ALL
    SELECT 'purchases', p.bill_number, p.date, p.financial_year_id
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id
       AND (p.date < p_fy.start_date OR p.date > p_fy.end_date)
    UNION ALL
    SELECT 'payments_in', pi.id::text, pi.date, pi.financial_year_id
      FROM public.payments_in pi
     WHERE pi.financial_year_id = p_fy.id
       AND (pi.date < p_fy.start_date OR pi.date > p_fy.end_date)
    UNION ALL
    SELECT 'payments_out', po.id::text, po.date, po.financial_year_id
      FROM public.payments_out po
     WHERE po.financial_year_id = p_fy.id
       AND (po.date < p_fy.start_date OR po.date > p_fy.end_date)
    UNION ALL
    SELECT 'account_transactions', t.id::text, t.date, t.financial_year_id
      FROM public.account_transactions t
     WHERE t.financial_year_id = p_fy.id
       AND (t.date < p_fy.start_date OR t.date > p_fy.end_date)
    UNION ALL
    SELECT 'account_fund_entries', f.id::text, f.date, f.financial_year_id
      FROM public.account_fund_entries f
     WHERE f.financial_year_id = p_fy.id
       AND (f.date < p_fy.start_date OR f.date > p_fy.end_date)
    UNION ALL
    SELECT 'account_transfers', tr.id::text, tr.date, tr.financial_year_id
      FROM public.account_transfers tr
     WHERE tr.financial_year_id = p_fy.id
       AND (tr.date < p_fy.start_date OR tr.date > p_fy.end_date)
    UNION ALL
    SELECT 'proforma_invoices', pr.bill_number, pr.date, pr.financial_year_id
      FROM public.proforma_invoices pr
     WHERE pr.financial_year_id = p_fy.id
       AND (pr.date < p_fy.start_date OR pr.date > p_fy.end_date)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'DATE_OUT_OF_FY',
      'message', format('A %s row is dated outside its financial year', v_bad.table_name),
      'detail', jsonb_build_object('table', v_bad.table_name, 'reference', v_bad.ref, 'row_date', v_bad.row_date));
  END LOOP;

  -- Payments must never be dated before their own bill.
  FOR v_bad IN
    SELECT pi.id::text AS ref, pi.date, s.bill_number, s.date AS bill_date
      FROM public.payments_in pi JOIN public.sales s ON s.id = pi.sale_id
     WHERE pi.financial_year_id = p_fy.id AND pi.date < s.date
    UNION ALL
    SELECT po.id::text, po.date, p.bill_number, p.date
      FROM public.payments_out po JOIN public.purchases p ON p.id = po.purchase_id
     WHERE po.financial_year_id = p_fy.id AND po.date < p.date
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_BEFORE_BILL',
      'message', 'A payment is dated before its own bill',
      'detail', jsonb_build_object('payment_id', v_bad.ref, 'payment_date', v_bad.date,
                                   'bill_number', v_bad.bill_number, 'bill_date', v_bad.bill_date));
  END LOOP;

  -- ── BLOCKING: counters equal the highest used bill number ─────────────────
  FOR v_bad IN
    SELECT 'sale' AS counter_name, p_fy.sale_counter AS counter_value,
           COALESCE(max((regexp_match(s.bill_number, '(\d{4})$'))[1]::integer), 0) AS max_used
      FROM public.sales s WHERE s.financial_year_id = p_fy.id
    UNION ALL
    SELECT 'purchase', p_fy.purchase_counter,
           COALESCE(max((regexp_match(p.bill_number, '(\d{4})$'))[1]::integer), 0)
      FROM public.purchases p WHERE p.financial_year_id = p_fy.id
    UNION ALL
    SELECT 'proforma', p_fy.proforma_counter,
           COALESCE(max((regexp_match(pr.bill_number, '(\d{4})$'))[1]::integer), 0)
      FROM public.proforma_invoices pr WHERE pr.financial_year_id = p_fy.id
  LOOP
    IF v_bad.counter_value < v_bad.max_used THEN
      findings := findings || jsonb_build_object(
        'severity', 'blocking', 'code', 'COUNTER_DRIFT',
        'message', format('The %s counter is below the highest used bill number', v_bad.counter_name),
        'detail', jsonb_build_object('counter', v_bad.counter_name, 'counter_value', v_bad.counter_value,
                                     'max_used', v_bad.max_used));
    END IF;
  END LOOP;

  -- ── BLOCKING: every sold device is backed by a sale item ──────────────────
  SELECT count(*) INTO v_count
    FROM public.inventory_items i
   WHERE i.status = 'sold'
     AND NOT EXISTS (SELECT 1 FROM public.sale_items si WHERE si.inventory_item_id = i.id);
  IF v_count > 0 THEN
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'SOLD_UNBACKED',
      'message', format('%s sold device(s) have no sale record backing their status', v_count),
      'detail', jsonb_build_object('count', v_count));
  END IF;

  -- ── Active-sale trade-in credit must be backed by trade_ins rows ──────────
  FOR v_bad IN
    SELECT s.bill_number, s.trade_in_credit,
           COALESCE((SELECT SUM(t.credit_value) FROM public.trade_ins t WHERE t.sale_id = s.id), 0) AS backed_credit
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND s.status = 'active'
       AND s.trade_in_credit > 0
       AND s.trade_in_credit IS DISTINCT FROM COALESCE((SELECT SUM(t.credit_value) FROM public.trade_ins t WHERE t.sale_id = s.id), 0)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'TRADE_IN_CREDIT_UNBACKED',
      'message', format('Sale %s carries trade-in credit that is not backed by its trade-in records', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'credit', v_bad.trade_in_credit,
                                   'backed_credit', v_bad.backed_credit));
  END LOOP;

  -- Cancelled sales retaining unbacked credit: warning (documented legacy
  -- behavior — the reversal branches delete the trade-in graph).
  FOR v_bad IN
    SELECT s.bill_number, s.trade_in_credit
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id
       AND s.status = 'cancelled'
       AND s.trade_in_credit > 0
       AND NOT EXISTS (SELECT 1 FROM public.trade_ins t WHERE t.sale_id = s.id)
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'warning', 'code', 'CANCELLED_CREDIT_RETAINED',
      'message', format('Cancelled sale %s retains trade-in credit with no trade-in records', v_bad.bill_number),
      'detail', jsonb_build_object('bill_number', v_bad.bill_number, 'credit', v_bad.trade_in_credit));
  END LOOP;

  -- ── WARNING: open proformas (reviewed, never auto-converted) ──────────────
  FOR v_proforma IN
    SELECT pr.bill_number, pr.date, pr.final_total, pt.name AS party_name
      FROM public.proforma_invoices pr
      LEFT JOIN public.parties pt ON pt.id = pr.party_id
     WHERE pr.financial_year_id = p_fy.id AND pr.status = 'active'
     ORDER BY pr.date, pr.bill_number
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'warning', 'code', 'OPEN_PROFORMA',
      'message', format('Proforma %s is still open — review it before closing (it is never converted automatically)', v_proforma.bill_number),
      'detail', jsonb_build_object('bill_number', v_proforma.bill_number, 'date', v_proforma.date,
                                   'final_total', v_proforma.final_total, 'party', v_proforma.party_name));
  END LOOP;

  -- ── WARNING: negative closing account balances ────────────────────────────
  FOR v_acct IN
    SELECT ba.id, ba.name,
           COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) AS balance
      FROM public.bank_accounts ba
      LEFT JOIN public.account_transactions t
        ON t.bank_account_id = ba.id AND t.financial_year_id = p_fy.id
     GROUP BY ba.id, ba.name
    HAVING COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) < 0
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'warning', 'code', 'NEGATIVE_ACCOUNT_BALANCE',
      'message', format('Account %s closes with a negative balance — verify it is a real overdraft', v_acct.name),
      'detail', jsonb_build_object('account_id', v_acct.id, 'account', v_acct.name, 'balance', v_acct.balance));
  END LOOP;

  -- ── INFO: outstanding invoices and bills (NEVER blocking by themselves) ───
  SELECT count(*), COALESCE(sum(s.due), 0) INTO v_count, v_total
    FROM public.sales s
   WHERE s.financial_year_id = p_fy.id AND s.status = 'active' AND s.due > 0;
  findings := findings || jsonb_build_object(
    'severity', 'info', 'code', 'RECEIVABLES_SUMMARY',
    'message', format('%s outstanding customer invoice(s) totalling Rs. %s — preserved as closing receivables (does not block closure)',
                      v_count, v_total::text),
    'detail', jsonb_build_object('count', v_count, 'total', v_total));

  SELECT count(*), COALESCE(sum(p.due), 0) INTO v_count, v_total
    FROM public.purchases p
   WHERE p.financial_year_id = p_fy.id AND p.status = 'active' AND p.due > 0;
  findings := findings || jsonb_build_object(
    'severity', 'info', 'code', 'PAYABLES_SUMMARY',
    'message', format('%s outstanding supplier bill(s) totalling Rs. %s — preserved as closing payables (does not block closure)',
                      v_count, v_total::text),
    'detail', jsonb_build_object('count', v_count, 'total', v_total));

  -- ── INFO: closing inventory position ──────────────────────────────────────
  SELECT count(*), COALESCE(sum(i.purchase_price), 0) INTO v_count, v_total
    FROM public.inventory_items i
   WHERE i.status = 'in_stock' AND i.financial_year_id = p_fy.id;
  findings := findings || jsonb_build_object(
    'severity', 'info', 'code', 'INVENTORY_SUMMARY',
    'message', format('%s device(s) in stock at cost Rs. %s — frozen as the closing inventory snapshot',
                      v_count, v_total::text),
    'detail', jsonb_build_object('count', v_count, 'value', v_total));

  -- ── INFO: bill-number gaps from deleted bills (cosmetic, recorded) ────────
  FOR v_gap IN
    SELECT 'sale' AS kind, n.gap
      FROM generate_series(1, p_fy.sale_counter) AS n(gap)
     WHERE NOT EXISTS (SELECT 1 FROM public.sales s
                        WHERE s.financial_year_id = p_fy.id
                          AND s.bill_number = 'SAL-' || public.fy_start_year_full(p_fy) || '-' || public.fy_end_year_2(p_fy) || '-' || lpad(n.gap::text, 4, '0'))
    UNION ALL
    SELECT 'proforma', n.gap
      FROM generate_series(1, p_fy.proforma_counter) AS n(gap)
     WHERE NOT EXISTS (SELECT 1 FROM public.proforma_invoices pr
                        WHERE pr.financial_year_id = p_fy.id
                          AND pr.bill_number = 'PI-' || public.fy_start_year_full(p_fy) || '-' || public.fy_end_year_2(p_fy) || '-' || lpad(n.gap::text, 4, '0'))
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'info', 'code', 'BILL_NUMBER_GAP',
      'message', format('Bill number gap: %s %s was consumed by a deleted document (cosmetic)', v_gap.kind, v_gap.gap),
      'detail', jsonb_build_object('kind', v_gap.kind, 'gap', v_gap.gap));
  END LOOP;

  RETURN findings;
END;
$$;

REVOKE EXECUTE ON FUNCTION private.validate_fy_close(public.financial_years) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.validate_fy_close(public.financial_years) TO authenticated, service_role;

-- ─── 4. Closing-record computation (shared by close RPC and synthesis) ──────

-- Computes the closing position from authoritative data and WRITES the full
-- normalized closing record (header, account balances, receivables,
-- payables, inventory snapshot, validation results). Returns the closing
-- summary as JSONB. Read-only with respect to everything EXCEPT the closing
-- tables themselves. The caller owns transactionality and locking.
CREATE OR REPLACE FUNCTION private.write_fy_closing_record(
  p_fy public.financial_years,
  p_closed_by uuid,
  p_synthesized boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  findings jsonb;
  v_closing_id uuid;
  v_count integer;
  v_total numeric;
  v_blocking integer := 0;
  v_warnings integer := 0;
  v_info integer := 0;
  f record;
  v_acct record;
BEGIN
  findings := private.validate_fy_close(p_fy);
  FOR f IN SELECT * FROM jsonb_to_recordset(findings)
             AS x(severity text, code text, message text, detail jsonb)
  LOOP
    IF f.severity = 'blocking' THEN v_blocking := v_blocking + 1;
    ELSIF f.severity = 'warning' THEN v_warnings := v_warnings + 1;
    ELSE v_info := v_info + 1;
    END IF;
  END LOOP;

  INSERT INTO public.financial_year_closings (
    financial_year_id, closed_by, synthesized,
    blocking_error_count, warning_count, info_count,
    sale_counter, purchase_counter, proforma_counter
  ) VALUES (
    p_fy.id, p_closed_by, p_synthesized,
    v_blocking, v_warnings, v_info,
    p_fy.sale_counter, p_fy.purchase_counter, p_fy.proforma_counter
  )
  RETURNING id INTO v_closing_id;

  -- Account balances (the authoritative closing balances).
  FOR v_acct IN
    SELECT ba.id AS bank_account_id,
           COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) AS balance
      FROM public.bank_accounts ba
      LEFT JOIN public.account_transactions t
        ON t.bank_account_id = ba.id AND t.financial_year_id = p_fy.id
     GROUP BY ba.id
  LOOP
    INSERT INTO public.closing_account_balances (closing_id, bank_account_id, balance)
      VALUES (v_closing_id, v_acct.bank_account_id, v_acct.balance);
  END LOOP;

  -- Receivables: outstanding active sales of the closing year, frozen at
  -- their current due (the closing boundary position).
  INSERT INTO public.closing_receivables (closing_id, sale_id, party_id, bill_number, sale_date, amount)
    SELECT v_closing_id, s.id, s.party_id, s.bill_number, s.date, s.due
      FROM public.sales s
     WHERE s.financial_year_id = p_fy.id AND s.status = 'active' AND s.due > 0;

  -- Payables: symmetric.
  INSERT INTO public.closing_payables (closing_id, purchase_id, party_id, bill_number, purchase_date, amount)
    SELECT v_closing_id, p.id, p.party_id, p.bill_number, p.date, p.due
      FROM public.purchases p
     WHERE p.financial_year_id = p_fy.id AND p.status = 'active' AND p.due > 0;

  -- Inventory position: the in-stock devices of the closing year, frozen
  -- (identity + cost basis). 0022 canonicalizes devices globally; from then
  -- on this set is the whole current stock.
  INSERT INTO public.closing_inventory_items (
    closing_id, inventory_item_id, brand, model, imei, ram_rom, color,
    purchase_price, snapshot_value, source, status, acquisition_fy_id
  )
    SELECT v_closing_id, i.id, i.brand, i.model, i.imei, i.ram_rom, i.color,
           i.purchase_price, i.purchase_price, i.source, i.status, i.financial_year_id
      FROM public.inventory_items i
     WHERE i.status = 'in_stock' AND i.financial_year_id = p_fy.id;

  -- Validation results (the full review, persisted with the record).
  FOR f IN SELECT * FROM jsonb_to_recordset(findings)
             AS x(severity text, code text, message text, detail jsonb)
  LOOP
    INSERT INTO public.closing_validation_results (closing_id, severity, code, message, detail)
      VALUES (v_closing_id, f.severity, f.code, f.message, f.detail);
  END LOOP;

  -- Refresh the header totals from the persisted details.
  SELECT count(*), COALESCE(sum(amount), 0) INTO v_count, v_total
    FROM public.closing_receivables WHERE closing_id = v_closing_id;
  UPDATE public.financial_year_closings SET total_receivables = v_total WHERE id = v_closing_id;

  SELECT count(*), COALESCE(sum(amount), 0) INTO v_count, v_total
    FROM public.closing_payables WHERE closing_id = v_closing_id;
  UPDATE public.financial_year_closings SET total_payables = v_total WHERE id = v_closing_id;

  SELECT count(*), COALESCE(sum(snapshot_value), 0) INTO v_count, v_total
    FROM public.closing_inventory_items WHERE closing_id = v_closing_id;
  UPDATE public.financial_year_closings
     SET closing_inventory_count = v_count, closing_inventory_value = v_total
   WHERE id = v_closing_id;

  RETURN jsonb_build_object(
    'closing_id', v_closing_id,
    'blocking', v_blocking,
    'warnings', v_warnings,
    'info', v_info,
    'total_receivables', (SELECT total_receivables FROM public.financial_year_closings WHERE id = v_closing_id),
    'total_payables', (SELECT total_payables FROM public.financial_year_closings WHERE id = v_closing_id),
    'closing_inventory_count', (SELECT closing_inventory_count FROM public.financial_year_closings WHERE id = v_closing_id),
    'closing_inventory_value', (SELECT closing_inventory_value FROM public.financial_year_closings WHERE id = v_closing_id)
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION private.write_fy_closing_record(public.financial_years, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.write_fy_closing_record(public.financial_years, uuid, boolean) TO authenticated, service_role;

-- ─── 5. The lifecycle RPCs ──────────────────────────────────────────────────

-- Readiness review (read-only). For an OPEN year: the live validation plus
-- close eligibility. For a CLOSED year with a closing record: the PERSISTED
-- record (the closing-record viewer). Any authorized app user may review.
CREATE OR REPLACE FUNCTION public.get_closing_readiness(p_fy_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
  fy public.financial_years;
  findings jsonb;
  v_blocking integer := 0;
  v_warnings integer := 0;
  v_info integer := 0;
  f record;
  closing_rec record;
  can_close boolean := false;
  close_blocked_reason text := NULL;
BEGIN
  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;

  IF fy.status = 'closed' THEN
    SELECT * INTO closing_rec FROM public.financial_year_closings WHERE financial_year_id = fy.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'This financial year is closed but has no closing record';
    END IF;
    RETURN jsonb_build_object(
      'fy', jsonb_build_object('id', fy.id, 'start_date', fy.start_date, 'end_date', fy.end_date, 'status', fy.status),
      'status', 'closed',
      'can_close', false,
      'findings', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                     'severity', severity, 'code', code, 'message', message, 'detail', detail
                   ) ORDER BY CASE severity WHEN 'blocking' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, code), '[]'::jsonb)
                     FROM public.closing_validation_results WHERE closing_id = closing_rec.id),
      'closing_record', to_jsonb(closing_rec)
    );
  END IF;

  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'Readiness review applies to an open or closed financial year';
  END IF;

  findings := private.validate_fy_close(fy);
  FOR f IN SELECT * FROM jsonb_to_recordset(findings)
             AS x(severity text, code text, message text, detail jsonb)
  LOOP
    IF f.severity = 'blocking' THEN v_blocking := v_blocking + 1;
    ELSIF f.severity = 'warning' THEN v_warnings := v_warnings + 1;
    ELSE v_info := v_info + 1;
    END IF;
  END LOOP;

  -- Close eligibility: the year must have ended (business date past its end
  -- date) and no blocking finding may exist.
  IF private.business_date() <= fy.end_date THEN
    close_blocked_reason := format('This financial year ends on %s — it cannot be closed before the end date has passed', fy.end_date);
  ELSIF v_blocking > 0 THEN
    close_blocked_reason := format('%s blocking issue(s) must be resolved before closing', v_blocking);
  ELSE
    can_close := true;
  END IF;

  RETURN jsonb_build_object(
    'fy', jsonb_build_object('id', fy.id, 'start_date', fy.start_date, 'end_date', fy.end_date, 'status', fy.status),
    'status', 'open',
    'can_close', can_close,
    'close_blocked_reason', close_blocked_reason,
    'findings', findings,
    'summary', jsonb_build_object('blocking', v_blocking, 'warnings', v_warnings, 'info', v_info),
    'business_date', private.business_date()
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.get_closing_readiness(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_closing_readiness(uuid) TO authenticated, service_role;

-- Create a financial year (owner-only). The year is created UPCOMING and can
-- be opened only through open_financial_year once its start date has arrived
-- and the transition requirements are satisfied. Indian financial-year shape
-- is enforced: 1 April start, 31 March end, exactly one year span.
CREATE OR REPLACE FUNCTION public.create_financial_year(
  p_start_date date,
  p_end_date date
) RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  fy_id uuid;
BEGIN
  IF NOT private.is_owner() THEN
    RAISE EXCEPTION 'Owner access is required to create a financial year';
  END IF;
  IF p_start_date IS NULL OR p_end_date IS NULL THEN
    RAISE EXCEPTION 'Start date and end date are required';
  END IF;
  IF p_start_date >= p_end_date THEN
    RAISE EXCEPTION 'Start date must be earlier than end date';
  END IF;
  IF date_part('month', p_start_date) <> 4 OR date_part('day', p_start_date) <> 1 THEN
    RAISE EXCEPTION 'An Indian financial year starts on 1 April';
  END IF;
  IF p_end_date <> ((p_start_date + interval '1 year')::date - 1) THEN
    RAISE EXCEPTION 'The financial year must span exactly one year (1 April to 31 March)';
  END IF;

  BEGIN
    INSERT INTO public.financial_years (start_date, end_date, status)
      VALUES (p_start_date, p_end_date, 'upcoming')
      RETURNING id INTO fy_id;
  EXCEPTION
    WHEN exclusion_violation THEN
      RAISE EXCEPTION 'The new financial year overlaps an existing one';
  END;

  RETURN fy_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_financial_year(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_financial_year(date, date) TO authenticated, service_role;

-- The year-transition process (owner-only). Idempotent for an already-open
-- year; concurrency-safe through an advisory lock + row lock + status
-- precondition; the store default pointer is switched atomically with the
-- opening balances.
CREATE OR REPLACE FUNCTION public.open_financial_year(p_fy_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  fy public.financial_years;
  pred public.financial_years;
  pred_found boolean;
  accounts_applied integer := 0;
BEGIN
  IF NOT private.is_owner() THEN
    RAISE EXCEPTION 'Owner access is required to open a financial year';
  END IF;

  -- Serialize every opening attempt (transaction-scoped advisory lock).
  PERFORM pg_advisory_xact_lock(hashtext('fusionone:open_financial_year'));

  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;

  -- Idempotent: opening an already-open year is a no-op.
  IF fy.status = 'open' THEN
    RETURN jsonb_build_object('financial_year_id', fy.id, 'status', 'open', 'accounts_applied', 0, 'already_open', true);
  END IF;

  IF fy.status <> 'upcoming' THEN
    RAISE EXCEPTION 'Only an upcoming financial year can be opened';
  END IF;

  IF private.business_date() < fy.start_date THEN
    RAISE EXCEPTION 'The financial year cannot be opened before its start date (%) has arrived', fy.start_date;
  END IF;

  -- The preceding year must be CLOSED with an authoritative closing record
  -- (an expired-but-unclosed year never silently lets the next one open).
  SELECT * INTO pred FROM public.financial_years WHERE end_date = fy.start_date - 1;
  pred_found := FOUND;
  IF pred_found THEN
    IF pred.status <> 'closed' THEN
      RAISE EXCEPTION 'Close financial year % first — the preceding year must be closed before this one can open',
        public.fy_start_year_full(pred) || '-' || public.fy_end_year_2(pred);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.financial_year_closings WHERE financial_year_id = pred.id) THEN
      RAISE EXCEPTION 'The preceding financial year has no closing record — it requires an audited correction before this year can open';
    END IF;
  END IF;

  -- Single-open recheck under the advisory lock.
  IF EXISTS (SELECT 1 FROM public.financial_years WHERE status = 'open' AND id <> fy.id) THEN
    RAISE EXCEPTION 'Another financial year is already open — close it before opening this one';
  END IF;

  -- Activate the year FIRST, then apply the opening balances derived from
  -- the predecessor's finalized closing record. Everything is one
  -- transaction: a failure in the balance application rolls the activation
  -- back with it. Activation precedes the inserts so the closed-year write
  -- triggers (0024) see the new year as open for its own opening-balance
  -- rows (idempotent: balances are applied only when none exist yet).
  UPDATE public.financial_years SET status = 'open' WHERE id = fy.id;
  UPDATE public.store SET active_financial_year_id = fy.id
   WHERE active_financial_year_id IS DISTINCT FROM fy.id;

  IF pred_found
     AND NOT EXISTS (
       SELECT 1 FROM public.account_transactions
        WHERE financial_year_id = fy.id AND reference_type = 'opening_balance'
     ) THEN
    WITH ins AS (
      INSERT INTO public.account_transactions (
        bank_account_id, payment_mode_id, type, amount, date,
        reference_type, reference_id, financial_year_id, notes
      )
      SELECT cab.bank_account_id, NULL,
             CASE WHEN cab.balance > 0 THEN 'credit' ELSE 'debit' END,
             abs(cab.balance), fy.start_date,
             'opening_balance', pred.id, fy.id,
             'Opening balance carried forward from FY ' || public.fy_start_year_full(pred) || '-' || public.fy_end_year_2(pred)
        FROM public.closing_account_balances cab
        JOIN public.financial_year_closings c ON c.id = cab.closing_id
       WHERE c.financial_year_id = pred.id AND cab.balance <> 0
      RETURNING 1
    )
    SELECT count(*) INTO accounts_applied FROM ins;
  END IF;

  RETURN jsonb_build_object(
    'financial_year_id', fy.id,
    'status', 'open',
    'accounts_applied', accounts_applied,
    'already_open', false
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.open_financial_year(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.open_financial_year(uuid) TO authenticated, service_role;

-- Close a financial year (owner-only). Atomic, idempotent-by-status, with
-- the full validation rerun inside the transaction, the complete closing
-- record persisted, and the next year prepared strictly as UPCOMING.
CREATE OR REPLACE FUNCTION public.close_financial_year(p_fy_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  fy public.financial_years;
  findings jsonb;
  v_blocking integer := 0;
  v_first_blocking text := NULL;
  f record;
  summary jsonb;
  next_start date;
  next_fy_id uuid;
BEGIN
  IF NOT private.is_owner() THEN
    RAISE EXCEPTION 'Owner access is required to close a financial year';
  END IF;

  SELECT * INTO fy FROM public.financial_years WHERE id = p_fy_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Financial year not found';
  END IF;
  IF fy.status = 'closed' THEN
    RAISE EXCEPTION 'This financial year is already closed';
  END IF;
  IF fy.status <> 'open' THEN
    RAISE EXCEPTION 'Only an open financial year can be closed';
  END IF;

  -- The year must actually have ended.
  IF private.business_date() <= fy.end_date THEN
    RAISE EXCEPTION 'This financial year ends on % — it cannot be closed before the end date has passed', fy.end_date;
  END IF;

  -- Rerun the complete validation inside the transaction (preview and final
  -- close use the SAME rules; the lock + this rerun close the TOCTOU window).
  findings := private.validate_fy_close(fy);
  FOR f IN SELECT * FROM jsonb_to_recordset(findings)
             AS x(severity text, code text, message text, detail jsonb)
  LOOP
    IF f.severity = 'blocking' THEN
      v_blocking := v_blocking + 1;
      IF v_first_blocking IS NULL THEN
        v_first_blocking := f.message;
      END IF;
    END IF;
  END LOOP;
  IF v_blocking > 0 THEN
    RAISE EXCEPTION 'Cannot close: % blocking issue(s) must be resolved first (first issue: %)',
      v_blocking, v_first_blocking;
  END IF;

  -- Persist the authoritative closing record (single source for every
  -- future opening position and historical report).
  summary := private.write_fy_closing_record(fy, auth.uid(), false);

  -- Freeze the year.
  UPDATE public.financial_years
     SET status = 'closed', closed_at = now(), closed_by = auth.uid()
   WHERE id = fy.id;

  -- Prepare the next financial year strictly as UPCOMING (find-or-create;
  -- opening happens only through open_financial_year).
  next_start := fy.end_date + 1;
  SELECT id INTO next_fy_id FROM public.financial_years WHERE start_date = next_start;
  IF next_fy_id IS NULL THEN
    INSERT INTO public.financial_years (start_date, end_date, status)
      VALUES (next_start, (next_start + interval '1 year')::date - 1, 'upcoming')
      RETURNING id INTO next_fy_id;
  END IF;

  RETURN summary || jsonb_build_object('next_financial_year_id', next_fy_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.close_financial_year(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.close_financial_year(uuid) TO authenticated, service_role;

-- ─── 6. Closing records for years closed BEFORE this refactor ───────────────
-- Years closed by the pre-refactor close RPC have no closing record. This
-- synthesis derives one from the live data with EXPLICIT markers — nothing
-- is fabricated: the derivation (live ledgers, current dues, current stock
-- of the closed year) is recorded in the validation rows, and the header is
-- flagged synthesized=true. Such years are historical already; the record
-- makes their position queryable and the next year's opening derivable.

DO $$
DECLARE
  fy_id uuid;
  fy_row public.financial_years;
  summary jsonb;
  closing_id uuid;
BEGIN
  FOR fy_id IN
    SELECT id FROM public.financial_years
     WHERE status = 'closed'
       AND NOT EXISTS (SELECT 1 FROM public.financial_year_closings WHERE financial_year_id = financial_years.id)
  LOOP
    SELECT * INTO fy_row FROM public.financial_years WHERE id = fy_id;
    summary := private.write_fy_closing_record(fy_row, NULL, true);
    closing_id := (summary->>'closing_id')::uuid;
    INSERT INTO public.closing_validation_results (closing_id, severity, code, message, detail)
      VALUES (closing_id, 'info', 'SYNTHESIZED_CLOSING_RECORD',
              'Closing record synthesized by migration 0021 from live data: this year was closed before the closing-record system existed. Balances derive from the closing year''s ledger; receivables/payables from the current due columns; inventory from the year''s in-stock devices. The original closing time and actor are unknown and are deliberately not fabricated.',
              jsonb_build_object('synthesized_by', '0021_fy_lifecycle_and_closing.sql'));
    RAISE NOTICE 'synthesized closing record for FY % (% to %)', fy_row.id, fy_row.start_date, fy_row.end_date;
  END LOOP;
END
$$;

-- ─── 7. financial_years RLS: read for app users, writes owner-only ─────────

DROP POLICY IF EXISTS "app_user_access" ON public.financial_years;

CREATE POLICY "financial_years_read" ON public.financial_years
  FOR SELECT TO authenticated
  USING (private.can_access_app());

CREATE POLICY "financial_years_owner_insert" ON public.financial_years
  FOR INSERT TO authenticated
  WITH CHECK (private.is_owner());

CREATE POLICY "financial_years_owner_update" ON public.financial_years
  FOR UPDATE TO authenticated
  USING (private.is_owner())
  WITH CHECK (private.is_owner());
-- Deliberately NO DELETE policy: a financial year is never deletable
-- through the API (history is permanent).

-- ─── 8. complete_store_setup: bootstrap year opens directly ─────────────────
-- Byte-preserved body from 0003 except the marked status value (the first
-- year is the bootstrap year: no predecessor exists, so it is created open
-- directly; every later year goes through the upcoming → open transition).

CREATE OR REPLACE FUNCTION public.complete_store_setup(payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
AS $$
DECLARE
  v_name        TEXT := NULLIF(trim(payload->>'name'), '');
  v_phone       TEXT := NULLIF(trim(payload->>'phone'), '');
  v_address     TEXT := NULLIF(payload->>'address', '');
  v_email       TEXT := NULLIF(payload->>'email', '');
  v_website     TEXT := NULLIF(payload->>'website', '');
  v_gstin       TEXT := NULLIF(payload->>'gstin', '');
  v_logo_url    TEXT := NULLIF(payload->>'logo_url', '');
  v_bank_name   TEXT := NULLIF(trim(payload->>'bank_name'), '');
  v_fy_start    DATE := NULLIF(payload->>'fy_start', '')::date;
  v_fy_end      DATE := NULLIF(payload->>'fy_end', '')::date;
  v_modes       TEXT[] := COALESCE(
                           (SELECT array_agg(DISTINCT m)
                              FROM jsonb_array_elements_text(payload->'payment_modes') AS m
                             WHERE NULLIF(trim(m), '') IS NOT NULL),
                           ARRAY[]::TEXT[]
                         );
  v_store_id    UUID;
  v_bank_id     UUID;
  v_fy_id       UUID;
BEGIN
  -- Fail closed on role: only the (single) owner may set up the store.
  IF NOT private.is_owner() THEN
    RAISE EXCEPTION 'Owner access is required to set up the store';
  END IF;

  -- Validations (the wizard's rules, enforced again server-side).
  IF v_name IS NULL OR v_phone IS NULL THEN
    RAISE EXCEPTION 'Store Name and Phone are required.';
  END IF;
  IF v_bank_name IS NULL THEN
    RAISE EXCEPTION 'First Bank Account Name is required.';
  END IF;
  IF v_fy_start IS NULL OR v_fy_end IS NULL THEN
    RAISE EXCEPTION 'Start Date and End Date are required.';
  END IF;
  IF v_fy_start >= v_fy_end THEN
    RAISE EXCEPTION 'Start Date must be earlier than End Date.';
  END IF;

  -- Repeat setup must never create a second store.
  IF EXISTS (SELECT 1 FROM public.store) THEN
    RAISE EXCEPTION 'Store setup has already been completed.';
  END IF;

  -- 1. The one store row (singleton = 1 by default).
  INSERT INTO public.store (
    name, address, phone, email, website, gstin, logo_url, onboarding_complete
  ) VALUES (
    v_name, v_address, v_phone, v_email, v_website, v_gstin, v_logo_url, true
  )
  RETURNING id INTO v_store_id;

  -- 2. Cash account + the first bank account.
  INSERT INTO public.bank_accounts (name, is_cash) VALUES ('Cash', true);
  INSERT INTO public.bank_accounts (name, is_cash)
    VALUES (v_bank_name, false)
    RETURNING id INTO v_bank_id;

  -- 3. Payment modes for the first bank account.
  IF array_length(v_modes, 1) > 0 THEN
    INSERT INTO public.payment_modes (bank_account_id, name)
      SELECT v_bank_id, m FROM unnest(v_modes) AS m;
  END IF;

  -- 4. First financial year — the bootstrap year (no predecessor), created
  --    open directly (0021: was 'active').
  INSERT INTO public.financial_years (
    start_date, end_date, status, sale_counter, purchase_counter, proforma_counter
  ) VALUES (
    v_fy_start, v_fy_end, 'open', 0, 0, 0
  )
  RETURNING id INTO v_fy_id;

  -- 5. Active financial year + onboarding complete — same transaction.
  UPDATE public.store
     SET active_financial_year_id = v_fy_id,
         onboarding_complete = true
   WHERE id = v_store_id;

  RETURN jsonb_build_object(
    'store_id', v_store_id,
    'financial_year_id', v_fy_id
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.complete_store_setup(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.complete_store_setup(jsonb) TO authenticated, service_role;
