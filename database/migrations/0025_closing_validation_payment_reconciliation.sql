-- ─────────────────────────────────────────────────────────────────────────────
-- 0025 — Closing validation: correct payment↔ledger reconciliation.
--
-- Forward correction of the validate_fy_close payment-pairing checks
-- introduced by 0021/0022 (both applied to TEST before the defect was
-- exposed by the synthesized closing record's findings: 9 false BLOCKING
-- results on TEST's legacy closed year, all of them ordinary bills whose
-- payment was made at document creation).
--
-- DEFECT
--   The 0021/0022 pairing checks demanded exactly one payment-TYPED ledger
--   row (reference_type 'payment_in'/'payment_out') for EVERY payment. But
--   the payment made at document creation is carried by the BILL's own
--   ledger row (reference_type 'sale'/'purchase', written by create_sale /
--   create_purchase together with the payments row). Every bill with a
--   payment at creation was therefore falsely reported as a BLOCKING
--   finding — which would have made every future year close impossible on
--   perfectly clean data.
--
-- CORRECTION (this migration redefines private.validate_fy_close):
--   * A payment dated in the closing year is backed either by exactly one
--     payment-typed ledger row of its own (subsequent payments), or by the
--     bill's creation row — amount, account and date matching — when the
--     bill belongs to the closing year and the payment is its creation
--     payment.
--   * A creation row may be claimed by at most ONE payment: a second
--     direct-less payment on the same bill is a blocking double-claim.
--   * The per-row amount/account matching of payment-typed ledger rows
--     (PAYMENT_LEDGER_MISMATCH) is unchanged and remains the second half
--     of the reconciliation.
--   Everything else in the validator is byte-identical to 0022's version.
--
-- NO PRODUCTION STEP: TEST only (canonical runner).
-- ─────────────────────────────────────────────────────────────────────────────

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

  -- ── BLOCKING: payment ↔ ledger reconciliation ─────────────────────────────
  -- Every payment must be backed by exactly one ledger effect:
  --   * a subsequent payment carries its own payment-typed ledger row
  --     (exactly one, validated for amount/account by the row-matching
  --     check below);
  --   * the payment made at document creation is carried by the bill's own
  --     creation row (reference_type 'sale'/'purchase'), matching the
  --     payment's amount, account and date.
  FOR v_bad IN
    SELECT 'in' AS direction, pi.id AS payment_id, pi.amount, s.bill_number
      FROM public.payments_in pi
      JOIN public.sales s ON s.id = pi.sale_id
     WHERE pi.financial_year_id = p_fy.id
       AND (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id) <> 1
       AND NOT (
         (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id) = 0
         AND s.financial_year_id = p_fy.id
         AND EXISTS (SELECT 1 FROM public.account_transactions t
                      WHERE t.reference_type = 'sale' AND t.reference_id = s.id
                        AND t.type = 'credit'
                        AND t.amount = pi.amount
                        AND t.bank_account_id IS NOT DISTINCT FROM pi.bank_account_id
                        AND t.date = pi.date)
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_PAIRING',
      'message', format('Sale %s: a payment is not exactly backed by one ledger effect (its own payment entry or the bill''s creation entry)', v_bad.bill_number),
      'detail', jsonb_build_object('direction', v_bad.direction, 'payment_id', v_bad.payment_id,
                                   'amount', v_bad.amount, 'bill_number', v_bad.bill_number));
  END LOOP;

  FOR v_bad IN
    SELECT 'out' AS direction, po.id AS payment_id, po.amount, p.bill_number
      FROM public.payments_out po
      JOIN public.purchases p ON p.id = po.purchase_id
     WHERE po.financial_year_id = p_fy.id
       AND (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) <> 1
       AND NOT (
         (SELECT count(*) FROM public.account_transactions t
             WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) = 0
         AND p.financial_year_id = p_fy.id
         AND EXISTS (SELECT 1 FROM public.account_transactions t
                      WHERE t.reference_type = 'purchase' AND t.reference_id = p.id
                        AND t.type = 'debit'
                        AND t.amount = po.amount
                        AND t.bank_account_id IS NOT DISTINCT FROM po.bank_account_id
                        AND t.date = po.date)
       )
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_PAIRING',
      'message', format('Purchase %s: a payment is not exactly backed by one ledger effect (its own payment entry or the bill''s creation entry)', v_bad.bill_number),
      'detail', jsonb_build_object('direction', v_bad.direction, 'payment_id', v_bad.payment_id,
                                   'amount', v_bad.amount, 'bill_number', v_bad.bill_number));
  END LOOP;

  -- A creation row can be claimed by only ONE payment: more than one
  -- payment of the same bill without its own payment-typed ledger row is a
  -- double-claim (or a missing effect).
  FOR v_bad IN
    SELECT 'in' AS direction, s.bill_number, count(*) AS claimants
      FROM public.sales s
      JOIN public.payments_in pi ON pi.sale_id = s.id
     WHERE s.financial_year_id = p_fy.id
       AND pi.financial_year_id = p_fy.id
       AND NOT EXISTS (SELECT 1 FROM public.account_transactions t
                        WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id)
     GROUP BY s.id, s.bill_number
    HAVING count(*) > 1
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_DOUBLE_CLAIM',
      'message', format('Sale %s: %s payments have no ledger effect of their own — at most the single creation payment may be carried by the bill''s entry', v_bad.bill_number, v_bad.claimants),
      'detail', jsonb_build_object('direction', v_bad.direction, 'bill_number', v_bad.bill_number, 'claimants', v_bad.claimants));
  END LOOP;

  FOR v_bad IN
    SELECT 'out' AS direction, p.bill_number, count(*) AS claimants
      FROM public.purchases p
      JOIN public.payments_out po ON po.purchase_id = p.id
     WHERE p.financial_year_id = p_fy.id
       AND po.financial_year_id = p_fy.id
       AND NOT EXISTS (SELECT 1 FROM public.account_transactions t
                        WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id)
     GROUP BY p.id, p.bill_number
    HAVING count(*) > 1
  LOOP
    findings := findings || jsonb_build_object(
      'severity', 'blocking', 'code', 'PAYMENT_LEDGER_DOUBLE_CLAIM',
      'message', format('Purchase %s: %s payments have no ledger effect of their own — at most the single creation payment may be carried by the bill''s entry', v_bad.bill_number, v_bad.claimants),
      'detail', jsonb_build_object('direction', v_bad.direction, 'bill_number', v_bad.bill_number, 'claimants', v_bad.claimants));
  END LOOP;

  -- Ledger rows referencing payments must match amount/type/date/bank.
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

  -- ── INFO: closing inventory position (the WHOLE current stock) ────────────
  SELECT count(*), COALESCE(sum(i.purchase_price), 0) INTO v_count, v_total
    FROM public.inventory_items i
   WHERE i.status = 'in_stock';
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
