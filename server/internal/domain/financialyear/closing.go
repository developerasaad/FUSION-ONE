// Copyright (c) 2026 developerasaad
// All rights reserved.

package financialyear

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5"
)

// CloseSummary is the result of the closing process and the persisted
// closing-record viewer payload (field names preserved from the product's
// closing-review contract).
type CloseSummary struct {
	ClosingID             string  `json:"closing_id"`
	Blocking              int     `json:"blocking"`
	Warnings              int     `json:"warnings"`
	Info                  int     `json:"info"`
	TotalReceivables      float64 `json:"total_receivables"`
	TotalPayables         float64 `json:"total_payables"`
	ClosingInventoryCount int     `json:"closing_inventory_count"`
	ClosingInventoryValue float64 `json:"closing_inventory_value"`
	Synthesized           bool    `json:"synthesized,omitempty"`
	NextFinancialYearID   string  `json:"next_financial_year_id,omitempty"`
}

// ClosingRecord is the persisted closing record (header) for a closed year.
type ClosingRecord struct {
	ID                    string    `json:"id"`
	FinancialYearID       string    `json:"financial_year_id"`
	ClosedAt              time.Time `json:"closed_at"`
	ClosedBy              *string   `json:"closed_by"`
	TotalReceivables      float64   `json:"total_receivables"`
	TotalPayables         float64   `json:"total_payables"`
	ClosingInventoryCount int       `json:"closing_inventory_count"`
	ClosingInventoryValue float64   `json:"closing_inventory_value"`
	BlockingErrorCount    int       `json:"blocking_error_count"`
	WarningCount          int       `json:"warning_count"`
	InfoCount             int       `json:"info_count"`
	SaleCounter           int       `json:"sale_counter"`
	PurchaseCounter       int       `json:"purchase_counter"`
	ProformaCounter       int       `json:"proforma_counter"`
	Synthesized           bool      `json:"synthesized"`
}

// writeClosingRecord computes the closing position from authoritative data
// and writes the full normalized closing record: header, per-account
// balances, receivables, payables, whole-stock inventory snapshot, and the
// validation findings. The caller owns transactionality and locking. Header
// totals are refreshed in SQL from the persisted details so no numeric
// value round-trips through Go.
func writeClosingRecord(ctx context.Context, tx pgx.Tx, fy FinancialYear, closedBy string, synthesized bool) (CloseSummary, error) {
	findings, err := validateClose(ctx, tx, fy)
	if err != nil {
		return CloseSummary{}, err
	}
	blocking, warnings, info := countFindings(findings)

	var closingID string
	err = tx.QueryRow(ctx, `
		INSERT INTO public.financial_year_closings (
			financial_year_id, closed_by, synthesized,
			blocking_error_count, warning_count, info_count,
			sale_counter, purchase_counter, proforma_counter
		) VALUES ($1, nullif($2, '')::uuid, $3, $4, $5, $6, $7, $8, $9)
		RETURNING id`,
		fy.ID, closedBy, synthesized, blocking, warnings, info,
		fy.SaleCounter, fy.PurchaseCounter, fy.ProformaCounter).Scan(&closingID)
	if err != nil {
		return CloseSummary{}, err
	}

	// Account balances (the authoritative closing balances).
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.closing_account_balances (closing_id, bank_account_id, balance)
		SELECT $1, ba.id,
		       COALESCE(sum(CASE WHEN t.type = 'credit' THEN t.amount ELSE -t.amount END), 0)
		  FROM public.bank_accounts ba
		  LEFT JOIN public.account_transactions t
		    ON t.bank_account_id = ba.id AND t.financial_year_id = $2
		 GROUP BY ba.id`, closingID, fy.ID); err != nil {
		return CloseSummary{}, err
	}

	// Receivables: outstanding active sales of the closing year, frozen at
	// their current due (the closing boundary position).
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.closing_receivables (closing_id, sale_id, party_id, bill_number, sale_date, amount)
		SELECT $1, s.id, s.party_id, s.bill_number, s.date, s.due
		  FROM public.sales s
		 WHERE s.financial_year_id = $2 AND s.status = 'active' AND s.due > 0`, closingID, fy.ID); err != nil {
		return CloseSummary{}, err
	}

	// Payables: symmetric.
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.closing_payables (closing_id, purchase_id, party_id, bill_number, purchase_date, amount)
		SELECT $1, p.id, p.party_id, p.bill_number, p.date, p.due
		  FROM public.purchases p
		 WHERE p.financial_year_id = $2 AND p.status = 'active' AND p.due > 0`, closingID, fy.ID); err != nil {
		return CloseSummary{}, err
	}

	// Inventory position: the whole current stock (canonical device
	// registry), frozen (identity + cost basis) with acquisition-FY
	// provenance.
	if _, err := tx.Exec(ctx, `
		INSERT INTO public.closing_inventory_items (
			closing_id, inventory_item_id, brand, model, imei, ram_rom, color,
			purchase_price, snapshot_value, source, status, acquisition_fy_id
		)
		SELECT $1, i.id, i.brand, i.model, i.imei, i.ram_rom, i.color,
		       i.purchase_price, i.purchase_price, i.source, i.status, i.financial_year_id
		  FROM public.inventory_items i
		 WHERE i.status = 'in_stock'`, closingID); err != nil {
		return CloseSummary{}, err
	}

	// Validation results (the full review, persisted with the record).
	for _, f := range findings {
		if _, err := tx.Exec(ctx, `
			INSERT INTO public.closing_validation_results (closing_id, severity, code, message, detail)
			VALUES ($1, $2, $3, $4, $5)`,
			closingID, f.Severity, f.Code, f.Message, f.Detail); err != nil {
			return CloseSummary{}, err
		}
	}

	// Refresh the header totals from the persisted details (SQL-computed).
	var summary CloseSummary
	err = tx.QueryRow(ctx, `
		UPDATE public.financial_year_closings c
		   SET total_receivables = (SELECT COALESCE(sum(amount), 0) FROM public.closing_receivables WHERE closing_id = c.id),
		       total_payables    = (SELECT COALESCE(sum(amount), 0) FROM public.closing_payables WHERE closing_id = c.id),
		       closing_inventory_count = (SELECT count(*) FROM public.closing_inventory_items WHERE closing_id = c.id),
		       closing_inventory_value = (SELECT COALESCE(sum(snapshot_value), 0) FROM public.closing_inventory_items WHERE closing_id = c.id)
		 WHERE c.id = $1
		RETURNING total_receivables, total_payables, closing_inventory_count, closing_inventory_value`,
		closingID).Scan(&summary.TotalReceivables, &summary.TotalPayables,
		&summary.ClosingInventoryCount, &summary.ClosingInventoryValue)
	if err != nil {
		return CloseSummary{}, err
	}

	summary.ClosingID = closingID
	summary.Blocking = blocking
	summary.Warnings = warnings
	summary.Info = info
	summary.Synthesized = synthesized
	return summary, nil
}

// countFindings tallies findings by severity class.
func countFindings(findings []Finding) (blocking, warnings, info int) {
	for _, f := range findings {
		switch f.Severity {
		case "blocking":
			blocking++
		case "warning":
			warnings++
		default:
			info++
		}
	}
	return blocking, warnings, info
}

// persistedClosingRecord loads the finalized closing record header for a
// closed year (the closing-record viewer).
func persistedClosingRecord(ctx context.Context, tx pgx.Tx, fyID string) (ClosingRecord, error) {
	var record ClosingRecord
	var closedBy *string
	err := tx.QueryRow(ctx, `
		SELECT id, financial_year_id, closed_at, closed_by,
		       total_receivables, total_payables,
		       closing_inventory_count, closing_inventory_value,
		       blocking_error_count, warning_count, info_count,
		       sale_counter, purchase_counter, proforma_counter, synthesized
		  FROM public.financial_year_closings
		 WHERE financial_year_id = $1`, fyID).Scan(
		&record.ID, &record.FinancialYearID, &record.ClosedAt, &closedBy,
		&record.TotalReceivables, &record.TotalPayables,
		&record.ClosingInventoryCount, &record.ClosingInventoryValue,
		&record.BlockingErrorCount, &record.WarningCount, &record.InfoCount,
		&record.SaleCounter, &record.PurchaseCounter, &record.ProformaCounter,
		&record.Synthesized)
	record.ClosedBy = closedBy
	return record, err
}

// persistedFindings loads the validation findings stored with a finalized
// closing record, ordered by severity then code (the review display order).
func persistedFindings(ctx context.Context, tx pgx.Tx, closingID string) ([]Finding, error) {
	rows, err := tx.Query(ctx, `
		SELECT severity, code, message, detail
		  FROM public.closing_validation_results
		 WHERE closing_id = $1
		 ORDER BY CASE severity WHEN 'blocking' THEN 1 WHEN 'warning' THEN 2 ELSE 3 END, code`, closingID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	findings := make([]Finding, 0)
	for rows.Next() {
		var f Finding
		var detail map[string]any
		if err := rows.Scan(&f.Severity, &f.Code, &f.Message, &detail); err != nil {
			return nil, err
		}
		f.Detail = detail
		findings = append(findings, f)
	}
	return findings, rows.Err()
}
