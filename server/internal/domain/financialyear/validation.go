// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package financialyear owns the financial-year ladder: creation, the
// upcoming → open transition, the closing process, and the closing-record
// review. Lifecycle semantics are ported from the finalized SQL RPCs
// (migrations 0021/0025) as explicit Go transactions; PostgreSQL keeps the
// irreducible hard truth (non-overlap exclusion, single-open partial unique
// index, lifecycle write guards, immutability of finalized closing records).
package financialyear

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// Finding is one closing-validation result. The shape (severity/code/
// message/detail) is the product contract the closing-review UI renders;
// severity classes: blocking (material integrity — prevents close),
// warning (review required), info (visible facts — outstanding balances
// never block closure).
type Finding struct {
	Severity string         `json:"severity"`
	Code     string         `json:"code"`
	Message  string         `json:"message"`
	Detail   map[string]any `json:"detail,omitempty"`
}

// validateClose runs the ONE shared closing validation (used by both the
// read-only readiness review and the final close, so preview and final can
// never disagree). Each check family is an explicit SQL query; rows only
// exist when the invariant is violated.
func validateClose(ctx context.Context, tx pgx.Tx, fy FinancialYear) ([]Finding, error) {
	findings := make([]Finding, 0)

	// ── BLOCKING: sales arithmetic ─────────────────────────────────────────
	rows, err := tx.Query(ctx, `
                SELECT s.bill_number, s.total,
                       COALESCE((SELECT SUM(si.sold_price) FROM public.sale_items si WHERE si.sale_id = s.id), 0),
                       s.final_total,
                       GREATEST(0, s.total - s.discount - s.trade_in_credit),
                       s.paid + s.due
                  FROM public.sales s
                 WHERE s.financial_year_id = $1
                   AND (
                     COALESCE((SELECT SUM(si.sold_price) FROM public.sale_items si WHERE si.sale_id = s.id), 0) IS DISTINCT FROM s.total
                     OR GREATEST(0, s.total - s.discount - s.trade_in_credit) IS DISTINCT FROM s.final_total
                     OR (s.paid + s.due) IS DISTINCT FROM s.final_total
                   )`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill string
		var total, itemSum, finalTotal, expectedFinal, paidDue float64
		if err := rows.Scan(&bill, &total, &itemSum, &finalTotal, &expectedFinal, &paidDue); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "SALE_ARITHMETIC",
			Message: fmt.Sprintf("Sale %s: stored totals disagree with their items or paid/due split", bill),
			Detail:  map[string]any{"bill_number": bill, "total": total, "item_sum": itemSum, "final_total": finalTotal, "expected_final": expectedFinal, "paid_plus_due": paidDue},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	rows, err = tx.Query(ctx, `
                SELECT s.bill_number, s.paid,
                       COALESCE((SELECT SUM(pi.amount) FROM public.payments_in pi WHERE pi.sale_id = s.id), 0)
                  FROM public.sales s
                 WHERE s.financial_year_id = $1
                   AND s.paid IS DISTINCT FROM COALESCE((SELECT SUM(pi.amount) FROM public.payments_in pi WHERE pi.sale_id = s.id), 0)`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill string
		var paid, paidSum float64
		if err := rows.Scan(&bill, &paid, &paidSum); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "SALE_PAID_MISMATCH",
			Message: fmt.Sprintf("Sale %s: paid amount disagrees with its payment records", bill),
			Detail:  map[string]any{"bill_number": bill, "paid": paid, "payments_sum": paidSum},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── BLOCKING: purchase arithmetic ──────────────────────────────────────
	rows, err = tx.Query(ctx, `
                SELECT p.bill_number, p.total,
                       COALESCE((SELECT SUM(pi.item_cost) FROM public.purchase_items pi WHERE pi.purchase_id = p.id), 0),
                       p.paid + p.due
                  FROM public.purchases p
                 WHERE p.financial_year_id = $1
                   AND (
                     COALESCE((SELECT SUM(pi.item_cost) FROM public.purchase_items pi WHERE pi.purchase_id = p.id), 0) IS DISTINCT FROM p.total
                     OR (p.paid + p.due) IS DISTINCT FROM p.total
                   )`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill string
		var total, itemSum, paidDue float64
		if err := rows.Scan(&bill, &total, &itemSum, &paidDue); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PURCHASE_ARITHMETIC",
			Message: fmt.Sprintf("Purchase %s: stored totals disagree with its item costs or paid/due split", bill),
			Detail:  map[string]any{"bill_number": bill, "total": total, "item_cost_sum": itemSum, "paid_plus_due": paidDue},
		})
	}
	rows.Close()

	// Paid vs payment records; barter (PUR-TRD) settles by exchange credit,
	// recovery bills downgrade to a warning.
	rows, err = tx.Query(ctx, `
                SELECT p.bill_number, p.paid,
                       COALESCE((SELECT SUM(po.amount) FROM public.payments_out po WHERE po.purchase_id = p.id), 0),
                       p.bill_number LIKE 'PUR-TRD-%',
                       EXISTS (
                         SELECT 1
                           FROM public.purchase_items pi
                           JOIN public.purchase_items pi2 ON pi2.inventory_item_id = pi.inventory_item_id
                           JOIN public.purchases p2 ON p2.id = pi2.purchase_id
                          WHERE pi.purchase_id = p.id
                            AND p2.bill_number LIKE 'PUR-TRD-%'
                            AND p2.status = 'cancelled'
                       )
                  FROM public.purchases p
                 WHERE p.financial_year_id = $1
                   AND p.paid > 0
                   AND p.paid IS DISTINCT FROM COALESCE((SELECT SUM(po.amount) FROM public.payments_out po WHERE po.purchase_id = p.id), 0)`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill string
		var paid, paidSum float64
		var isBarter, isRecovery bool
		if err := rows.Scan(&bill, &paid, &paidSum, &isBarter, &isRecovery); err != nil {
			rows.Close()
			return nil, err
		}
		switch {
		case isBarter:
			// Settles by exchange credit — no cash trail by design.
		case isRecovery:
			findings = append(findings, Finding{
				Severity: "warning", Code: "RECOVERY_CREDIT_SETTLED",
				Message: fmt.Sprintf("Purchase %s is settled by trade-in credit with no cash trail (recovery purchase)", bill),
				Detail:  map[string]any{"bill_number": bill, "paid": paid},
			})
		default:
			findings = append(findings, Finding{
				Severity: "blocking", Code: "PURCHASE_PAID_MISMATCH",
				Message: fmt.Sprintf("Purchase %s: paid amount disagrees with its payment records", bill),
				Detail:  map[string]any{"bill_number": bill, "paid": paid, "payments_sum": paidSum},
			})
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── BLOCKING: payment ↔ ledger reconciliation ─────────────────────────
	// Every payment must be backed by exactly one ledger effect: a
	// subsequent payment carries its own payment-typed ledger row; the
	// payment made at document creation is carried by the bill's creation
	// row (amount/account/date matching).
	rows, err = tx.Query(ctx, `
                SELECT s.bill_number, pi.id, pi.amount
                  FROM public.payments_in pi
                  JOIN public.sales s ON s.id = pi.sale_id
                 WHERE pi.financial_year_id = $1
                   AND (SELECT count(*) FROM public.account_transactions t
                         WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id) <> 1
                   AND NOT (
                     (SELECT count(*) FROM public.account_transactions t
                         WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id) = 0
                     AND s.financial_year_id = $1
                     AND EXISTS (SELECT 1 FROM public.account_transactions t
                                  WHERE t.reference_type = 'sale' AND t.reference_id = s.id
                                    AND t.type = 'credit'
                                    AND t.amount = pi.amount
                                    AND t.bank_account_id IS NOT DISTINCT FROM pi.bank_account_id
                                    AND t.date = pi.date)
                   )`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill, paymentID string
		var amount float64
		if err := rows.Scan(&bill, &paymentID, &amount); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PAYMENT_LEDGER_PAIRING",
			Message: fmt.Sprintf("Sale %s: a payment is not exactly backed by one ledger effect (its own payment entry or the bill's creation entry)", bill),
			Detail:  map[string]any{"direction": "in", "payment_id": paymentID, "amount": amount, "bill_number": bill},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	rows, err = tx.Query(ctx, `
                SELECT p.bill_number, po.id, po.amount
                  FROM public.payments_out po
                  JOIN public.purchases p ON p.id = po.purchase_id
                 WHERE po.financial_year_id = $1
                   AND (SELECT count(*) FROM public.account_transactions t
                         WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) <> 1
                   AND NOT (
                     (SELECT count(*) FROM public.account_transactions t
                         WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id) = 0
                     AND p.financial_year_id = $1
                     AND EXISTS (SELECT 1 FROM public.account_transactions t
                                  WHERE t.reference_type = 'purchase' AND t.reference_id = p.id
                                    AND t.type = 'debit'
                                    AND t.amount = po.amount
                                    AND t.bank_account_id IS NOT DISTINCT FROM po.bank_account_id
                                    AND t.date = po.date)
                   )`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill, paymentID string
		var amount float64
		if err := rows.Scan(&bill, &paymentID, &amount); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PAYMENT_LEDGER_PAIRING",
			Message: fmt.Sprintf("Purchase %s: a payment is not exactly backed by one ledger effect (its own payment entry or the bill's creation entry)", bill),
			Detail:  map[string]any{"direction": "out", "payment_id": paymentID, "amount": amount, "bill_number": bill},
		})
	}
	rows.Close()

	// A creation row may be claimed by at most ONE payment.
	rows, err = tx.Query(ctx, `
                SELECT 'in' AS direction, s.bill_number, count(*)
                  FROM public.sales s
                  JOIN public.payments_in pi ON pi.sale_id = s.id
                 WHERE s.financial_year_id = $1
                   AND pi.financial_year_id = $1
                   AND NOT EXISTS (SELECT 1 FROM public.account_transactions t
                                    WHERE t.reference_type = 'payment_in' AND t.reference_id = pi.id)
                 GROUP BY s.id, s.bill_number
                HAVING count(*) > 1`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var direction, bill string
		var claimants int
		if err := rows.Scan(&direction, &bill, &claimants); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PAYMENT_LEDGER_DOUBLE_CLAIM",
			Message: fmt.Sprintf("Sale %s: %d payments have no ledger effect of their own — at most the single creation payment may be carried by the bill's entry", bill, claimants),
			Detail:  map[string]any{"direction": direction, "bill_number": bill, "claimants": claimants},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	rows, err = tx.Query(ctx, `
                SELECT 'out' AS direction, p.bill_number, count(*)
                  FROM public.purchases p
                  JOIN public.payments_out po ON po.purchase_id = p.id
                 WHERE p.financial_year_id = $1
                   AND po.financial_year_id = $1
                   AND NOT EXISTS (SELECT 1 FROM public.account_transactions t
                                    WHERE t.reference_type = 'payment_out' AND t.reference_id = po.id)
                 GROUP BY p.id, p.bill_number
                HAVING count(*) > 1`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var direction, bill string
		var claimants int
		if err := rows.Scan(&direction, &bill, &claimants); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PAYMENT_LEDGER_DOUBLE_CLAIM",
			Message: fmt.Sprintf("Purchase %s: %d payments have no ledger effect of their own — at most the single creation payment may be carried by the bill's entry", bill, claimants),
			Detail:  map[string]any{"direction": direction, "bill_number": bill, "claimants": claimants},
		})
	}
	rows.Close()

	// Ledger rows referencing payments must match amount/account.
	rows, err = tx.Query(ctx, `
                SELECT t.reference_type, t.reference_id, t.amount,
                       CASE t.reference_type WHEN 'payment_in' THEN pi.amount WHEN 'payment_out' THEN po.amount END
                  FROM public.account_transactions t
                  LEFT JOIN public.payments_in pi ON t.reference_type = 'payment_in' AND pi.id = t.reference_id
                  LEFT JOIN public.payments_out po ON t.reference_type = 'payment_out' AND po.id = t.reference_id
                 WHERE t.financial_year_id = $1
                   AND t.reference_type IN ('payment_in', 'payment_out')
                   AND (
                     (t.reference_type = 'payment_in' AND pi.id IS NULL)
                     OR (t.reference_type = 'payment_out' AND po.id IS NULL)
                     OR t.amount IS DISTINCT FROM COALESCE(pi.amount, po.amount)
                     OR t.bank_account_id IS DISTINCT FROM COALESCE(pi.bank_account_id, po.bank_account_id)
                   )`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var referenceType, referenceID string
		var ledgerAmount float64
		// The referenced payment may be MISSING (the dangling-reference
		// case this check exists to report): the CASE column is then NULL,
		// so the payment amount scans as nullable — never a crash before
		// the finding can be recorded.
		var paymentAmount *float64
		if err := rows.Scan(&referenceType, &referenceID, &ledgerAmount, &paymentAmount); err != nil {
			rows.Close()
			return nil, err
		}
		detail := map[string]any{"reference_type": referenceType, "reference_id": referenceID, "ledger_amount": ledgerAmount}
		if paymentAmount != nil {
			detail["payment_amount"] = *paymentAmount
		} else {
			detail["payment_missing"] = true
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PAYMENT_LEDGER_MISMATCH",
			Message: "A ledger entry for a payment disagrees with the payment record (amount or account)",
			Detail:  detail,
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── BLOCKING: every dated row lies inside its own financial year ──────
	rows, err = tx.Query(ctx, `
                SELECT 'sales' AS table_name, s.bill_number AS ref, s.date::text
                  FROM public.sales s
                 WHERE s.financial_year_id = $1 AND (s.date < $2 OR s.date > $3)
                UNION ALL
                SELECT 'purchases', p.bill_number, p.date::text
                  FROM public.purchases p
                 WHERE p.financial_year_id = $1 AND (p.date < $2 OR p.date > $3)
                UNION ALL
                SELECT 'payments_in', pi.id::text, pi.date::text
                  FROM public.payments_in pi
                 WHERE pi.financial_year_id = $1 AND (pi.date < $2 OR pi.date > $3)
                UNION ALL
                SELECT 'payments_out', po.id::text, po.date::text
                  FROM public.payments_out po
                 WHERE po.financial_year_id = $1 AND (po.date < $2 OR po.date > $3)
                UNION ALL
                SELECT 'account_transactions', t.id::text, t.date::text
                  FROM public.account_transactions t
                 WHERE t.financial_year_id = $1 AND (t.date < $2 OR t.date > $3)
                UNION ALL
                SELECT 'account_fund_entries', f.id::text, f.date::text
                  FROM public.account_fund_entries f
                 WHERE f.financial_year_id = $1 AND (f.date < $2 OR f.date > $3)
                UNION ALL
                SELECT 'account_transfers', tr.id::text, tr.date::text
                  FROM public.account_transfers tr
                 WHERE tr.financial_year_id = $1 AND (tr.date < $2 OR tr.date > $3)
                UNION ALL
                SELECT 'proforma_invoices', pr.bill_number, pr.date::text
                  FROM public.proforma_invoices pr
                 WHERE pr.financial_year_id = $1 AND (pr.date < $2 OR pr.date > $3)`, fy.ID, fy.StartDate, fy.EndDate)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var tableName, ref string
		var rowDate string
		if err := rows.Scan(&tableName, &ref, &rowDate); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "DATE_OUT_OF_FY",
			Message: fmt.Sprintf("A %s row is dated outside its financial year", tableName),
			Detail:  map[string]any{"table": tableName, "reference": ref, "row_date": rowDate},
		})
	}
	rows.Close()

	// Payments must never be dated before their own bill.
	rows, err = tx.Query(ctx, `
                SELECT pi.id::text, pi.date::text, s.bill_number, s.date::text
                  FROM public.payments_in pi JOIN public.sales s ON s.id = pi.sale_id
                 WHERE pi.financial_year_id = $1 AND pi.date < s.date
                UNION ALL
                SELECT po.id::text, po.date::text, p.bill_number, p.date::text
                  FROM public.payments_out po JOIN public.purchases p ON p.id = po.purchase_id
                 WHERE po.financial_year_id = $1 AND po.date < p.date`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var paymentID, paymentDate, bill, billDate string
		if err := rows.Scan(&paymentID, &paymentDate, &bill, &billDate); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "PAYMENT_BEFORE_BILL",
			Message: "A payment is dated before its own bill",
			Detail:  map[string]any{"payment_id": paymentID, "payment_date": paymentDate, "bill_number": bill, "bill_date": billDate},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── BLOCKING: counters equal the highest used bill number ─────────────
	rows, err = tx.Query(ctx, `
                SELECT 'sale' AS counter_name, $2::int AS counter_value,
                       COALESCE(max((regexp_match(s.bill_number, '(\d{4})$'))[1]::integer), 0)
                  FROM public.sales s WHERE s.financial_year_id = $1
                UNION ALL
                SELECT 'purchase', $3::int,
                       COALESCE(max((regexp_match(p.bill_number, '(\d{4})$'))[1]::integer), 0)
                  FROM public.purchases p WHERE p.financial_year_id = $1
                UNION ALL
                SELECT 'proforma', $4::int,
                       COALESCE(max((regexp_match(pr.bill_number, '(\d{4})$'))[1]::integer), 0)
                  FROM public.proforma_invoices pr WHERE pr.financial_year_id = $1`, fy.ID, fy.SaleCounter, fy.PurchaseCounter, fy.ProformaCounter)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var counterName string
		var counterValue, maxUsed int
		if err := rows.Scan(&counterName, &counterValue, &maxUsed); err != nil {
			rows.Close()
			return nil, err
		}
		if counterValue < maxUsed {
			findings = append(findings, Finding{
				Severity: "blocking", Code: "COUNTER_DRIFT",
				Message: fmt.Sprintf("The %s counter is below the highest used bill number", counterName),
				Detail:  map[string]any{"counter": counterName, "counter_value": counterValue, "max_used": maxUsed},
			})
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── BLOCKING: every sold device is backed by a sale item ──────────────
	var unbacked int
	if err := tx.QueryRow(ctx, `
                SELECT count(*)
                  FROM public.inventory_items i
                 WHERE i.status = 'sold'
                   AND NOT EXISTS (SELECT 1 FROM public.sale_items si WHERE si.inventory_item_id = i.id)`).Scan(&unbacked); err != nil {
		return nil, err
	}
	if unbacked > 0 {
		findings = append(findings, Finding{
			Severity: "blocking", Code: "SOLD_UNBACKED",
			Message: fmt.Sprintf("%d sold device(s) have no sale record backing their status", unbacked),
			Detail:  map[string]any{"count": unbacked},
		})
	}

	// ── Trade-in credit backing ────────────────────────────────────────────
	rows, err = tx.Query(ctx, `
                SELECT s.bill_number, s.trade_in_credit,
                       COALESCE((SELECT SUM(t.credit_value) FROM public.trade_ins t WHERE t.sale_id = s.id), 0)
                  FROM public.sales s
                 WHERE s.financial_year_id = $1
                   AND s.status = 'active'
                   AND s.trade_in_credit > 0
                   AND s.trade_in_credit IS DISTINCT FROM COALESCE((SELECT SUM(t.credit_value) FROM public.trade_ins t WHERE t.sale_id = s.id), 0)`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill string
		var credit, backed float64
		if err := rows.Scan(&bill, &credit, &backed); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "blocking", Code: "TRADE_IN_CREDIT_UNBACKED",
			Message: fmt.Sprintf("Sale %s carries trade-in credit that is not backed by its trade-in records", bill),
			Detail:  map[string]any{"bill_number": bill, "credit": credit, "backed_credit": backed},
		})
	}
	rows.Close()

	// Cancelled sales retaining unbacked credit: warning (documented legacy
	// behavior — the reversal branches delete the trade-in graph).
	rows, err = tx.Query(ctx, `
                SELECT s.bill_number, s.trade_in_credit
                  FROM public.sales s
                 WHERE s.financial_year_id = $1
                   AND s.status = 'cancelled'
                   AND s.trade_in_credit > 0
                   AND NOT EXISTS (SELECT 1 FROM public.trade_ins t WHERE t.sale_id = s.id)`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill string
		var credit float64
		if err := rows.Scan(&bill, &credit); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "warning", Code: "CANCELLED_CREDIT_RETAINED",
			Message: fmt.Sprintf("Cancelled sale %s retains trade-in credit with no trade-in records", bill),
			Detail:  map[string]any{"bill_number": bill, "credit": credit},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── WARNING: open proformas (reviewed, never auto-converted) ──────────
	rows, err = tx.Query(ctx, `
                SELECT pr.bill_number, pr.date::text, pr.final_total, pt.name
                  FROM public.proforma_invoices pr
                  LEFT JOIN public.parties pt ON pt.id = pr.party_id
                 WHERE pr.financial_year_id = $1 AND pr.status = 'active'
                 ORDER BY pr.date, pr.bill_number`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var bill, date string
		var finalTotal float64
		var partyName *string
		if err := rows.Scan(&bill, &date, &finalTotal, &partyName); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "warning", Code: "OPEN_PROFORMA",
			Message: fmt.Sprintf("Proforma %s is still open — review it before closing (it is never converted automatically)", bill),
			Detail:  map[string]any{"bill_number": bill, "date": date, "final_total": finalTotal, "party": partyName},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── WARNING: negative closing account balances ────────────────────────
	rows, err = tx.Query(ctx, `
                SELECT ba.id, ba.name,
                       COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0)
                  FROM public.bank_accounts ba
                  LEFT JOIN public.account_transactions t
                    ON t.bank_account_id = ba.id AND t.financial_year_id = $1
                 GROUP BY ba.id, ba.name
                HAVING COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0) < 0`, fy.ID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var accountID, name string
		var balance float64
		if err := rows.Scan(&accountID, &name, &balance); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "warning", Code: "NEGATIVE_ACCOUNT_BALANCE",
			Message: fmt.Sprintf("Account %s closes with a negative balance — verify it is a real overdraft", name),
			Detail:  map[string]any{"account_id": accountID, "account": name, "balance": balance},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	// ── INFO: outstanding invoices and bills (never blocking) ─────────────
	var recvCount int
	var recvTotal float64
	if err := tx.QueryRow(ctx, `
                SELECT count(*), COALESCE(sum(s.due), 0)
                  FROM public.sales s
                 WHERE s.financial_year_id = $1 AND s.status = 'active' AND s.due > 0`, fy.ID).Scan(&recvCount, &recvTotal); err != nil {
		return nil, err
	}
	findings = append(findings, Finding{
		Severity: "info", Code: "RECEIVABLES_SUMMARY",
		Message: fmt.Sprintf("%d outstanding customer invoice(s) totalling Rs. %s — preserved as closing receivables (does not block closure)", recvCount, moneyText(recvTotal)),
		Detail:  map[string]any{"count": recvCount, "total": recvTotal},
	})

	var payCount int
	var payTotal float64
	if err := tx.QueryRow(ctx, `
                SELECT count(*), COALESCE(sum(p.due), 0)
                  FROM public.purchases p
                 WHERE p.financial_year_id = $1 AND p.status = 'active' AND p.due > 0`, fy.ID).Scan(&payCount, &payTotal); err != nil {
		return nil, err
	}
	findings = append(findings, Finding{
		Severity: "info", Code: "PAYABLES_SUMMARY",
		Message: fmt.Sprintf("%d outstanding supplier bill(s) totalling Rs. %s — preserved as closing payables (does not block closure)", payCount, moneyText(payTotal)),
		Detail:  map[string]any{"count": payCount, "total": payTotal},
	})

	// ── INFO: closing inventory position (the whole current stock) ────────
	var invCount int
	var invTotal float64
	if err := tx.QueryRow(ctx, `
                SELECT count(*), COALESCE(sum(i.purchase_price), 0)
                  FROM public.inventory_items i
                 WHERE i.status = 'in_stock'`).Scan(&invCount, &invTotal); err != nil {
		return nil, err
	}
	findings = append(findings, Finding{
		Severity: "info", Code: "INVENTORY_SUMMARY",
		Message: fmt.Sprintf("%d device(s) in stock at cost Rs. %s — frozen as the closing inventory snapshot", invCount, moneyText(invTotal)),
		Detail:  map[string]any{"count": invCount, "value": invTotal},
	})

	// ── INFO: bill-number gaps from deleted bills (cosmetic, recorded) ────
	rows, err = tx.Query(ctx, `
                SELECT 'sale' AS kind, n.gap::int
                  FROM generate_series(1, $2) AS n(gap)
                 WHERE NOT EXISTS (SELECT 1 FROM public.sales s
                                    WHERE s.financial_year_id = $1
                                      AND s.bill_number = 'SAL-' || $3 || '-' || $4 || '-' || lpad(n.gap::text, 4, '0'))
                UNION ALL
                SELECT 'proforma', n.gap::int
                  FROM generate_series(1, $5) AS n(gap)
                 WHERE NOT EXISTS (SELECT 1 FROM public.proforma_invoices pr
                                    WHERE pr.financial_year_id = $1
                                      AND pr.bill_number = 'PI-' || $3 || '-' || $4 || '-' || lpad(n.gap::text, 4, '0'))`,
		fy.ID, fy.SaleCounter, fy.StartYearFull(), fy.EndYear2(), fy.ProformaCounter)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var kind string
		var gap int
		if err := rows.Scan(&kind, &gap); err != nil {
			rows.Close()
			return nil, err
		}
		findings = append(findings, Finding{
			Severity: "info", Code: "BILL_NUMBER_GAP",
			Message: fmt.Sprintf("Bill number gap: %s %d was consumed by a deleted document (cosmetic)", kind, gap),
			Detail:  map[string]any{"kind": kind, "gap": gap},
		})
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}

	return findings, nil
}

// moneyText formats an amount with two decimals (the reference
// money_text/nicety of the SQL findings messages).
func moneyText(n float64) string {
	return fmt.Sprintf("%.2f", n)
}
