// Copyright (c) 2026 developerasaad
// All rights reserved.

// The reports query layer (REARCH-3): every detail report reads the
// authoritative tables directly with the ACTUAL requested filters
// (period pushdown — a one-day report never touches the rest of the
// FY); aggregate reports reuse the analytics query layer via
// analytics.LoadReportAggregates/LoadReportPosition. The generic
// analytics_workspace fold (and its redundant second full scan) is gone
// from the export path.
//
// Parity contract (pinned by the fixture/unit suites and the annotations):
//   - Register rows: active documents only; real purchases only (the vpg
//     virtual-acquisition rule, inlined below); periods exact.
//   - The money register is the authoritative account ledger with the
//     retired label rules (LedgerTransactionType mapping, receipt
//     numbering, internal-movement exclusion from totals).
//   - Sale references on inventory rows resolve to the earliest active
//     sale of the selected FY that sold the device (the retired
//     fold-scoped saleRefByItem order: sale date, bill, sale id).
//   - Item-name aggregation within one bill joins the devices in
//     inventory-item-id order (a deterministic instance of the retired
//     fold order, which was unspecified within a bill).
package reports

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// vpgR is the virtual-acquisition rule as a LATERAL join for the reports
// queries (mirrors analytics.vpg / IsVirtualAcquisition).
const vpgR = `
  JOIN LATERAL (
    SELECT (pu.bill_number LIKE 'PUR-TRD-%')
        OR (SELECT count(*) > 0 AND COALESCE(bool_and(rii.source = 'trade_in'), false)
              FROM public.purchase_items rpi
              JOIN public.inventory_items rii ON rii.id = rpi.inventory_item_id
             WHERE rpi.purchase_id = pu.id)
           AS virtual
  ) vpg ON true`

// stmt is one statement of a report read (the reports-local twin of
// analytics.readStmt).
type stmt struct {
	name string
	sql  string
	args []any
	scan func(rows pgx.Rows) error
}

// runReportRead executes the statements sequentially on ONE pinned
// connection inside a REPEATABLE READ read-only transaction (the same
// model as the analytics surface reads).
func runReportRead(ctx context.Context, pool *database.Pool, stmts []*stmt) error {
	if len(stmts) == 0 {
		return nil
	}
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return apperrors.InternalError().WithCause(fmt.Errorf("acquire read connection: %w", err))
	}
	defer conn.Release()
	tx, err := conn.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return apperrors.InternalError().WithCause(fmt.Errorf("begin read transaction: %w", err))
	}
	committed := false
	defer func() {
		if !committed {
			_ = tx.Rollback(ctx)
		}
	}()
	for _, st := range stmts {
		rows, err := tx.Query(ctx, st.sql, st.args...)
		if err != nil {
			return apperrors.InternalError().WithCause(fmt.Errorf("%s: %w", st.name, err))
		}
		err = st.scan(rows)
		rows.Close()
		if err != nil {
			return apperrors.InternalError().WithCause(fmt.Errorf("%s: %w", st.name, err))
		}
		if err := rows.Err(); err != nil {
			return apperrors.InternalError().WithCause(fmt.Errorf("%s: %w", st.name, err))
		}
	}
	if err := tx.Commit(ctx); err != nil {
		return apperrors.InternalError().WithCause(fmt.Errorf("commit read transaction: %w", err))
	}
	committed = true
	return nil
}

// onlyOne wraps a single-row scan.
func onlyOne(fn func(row pgx.Row) error) func(rows pgx.Rows) error {
	return func(rows pgx.Rows) error {
		if !rows.Next() {
			return fmt.Errorf("expected one row")
		}
		return fn(rows)
	}
}

// ── Sales Register ───────────────────────────────────────────────────────────

// SalesRegisterDocRow is one register-sheet row (the query result shape
// the builder maps onto the workbook columns).
type SalesRegisterDocRow struct {
	Date       string
	BillNumber string
	ItemName   string
	Customer   string
	Total      float64
	Received   float64
	Balance    float64
	Status     string
}

// SaleItemDocRow is one item-sheet row.
type SaleItemDocRow struct {
	BillNumber string
	ItemName   string
	Imei       string
	RamRom     string
	Color      string
	SaleValue  float64
}

// SalesRegisterData is the sales register report's loaded data.
type SalesRegisterData struct {
	RegisterRows []SalesRegisterDocRow
	ItemRows     []SaleItemDocRow
}

// LoadSalesRegister loads the register sheet (active invoices of the
// period; date ASC, bill ASC — the retired byDateThenDocument order) and
// the per-device item sheet (bill ASC, device name ASC), both with the
// period pushed into SQL.
func LoadSalesRegister(ctx context.Context, pool *database.Pool, fyID, from, to string) (*SalesRegisterData, error) {
	out := &SalesRegisterData{}
	err := runReportRead(ctx, pool, []*stmt{{
		name: "sales register sheet",
		sql: `
                SELECT s.date::text AS date, s.bill_number,
                       COALESCE(pt.name, '—') AS customer,
                       s.final_total AS total, s.paid AS received, s.due AS balance,
                       CASE WHEN s.due <= 0 THEN 'Paid' WHEN s.paid > 0 THEN 'Partial' ELSE 'Unpaid' END AS status,
                       COALESCE(agg.item_name, '—') AS item_name
                  FROM public.sales s
                  LEFT JOIN public.parties pt ON pt.id = s.party_id
                  LEFT JOIN LATERAL (
                    SELECT COALESCE(string_agg(
                           CASE WHEN btrim(ii.brand || ' ' || ii.model) <> '' THEN btrim(ii.brand || ' ' || ii.model) END,
                           ', ' ORDER BY si.inventory_item_id), '—') AS item_name
                      FROM public.sale_items si
                      LEFT JOIN public.inventory_items ii ON ii.id = si.inventory_item_id
                     WHERE si.sale_id = s.id
                  ) agg ON true
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date
                 ORDER BY s.date ASC, s.bill_number ASC`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r SalesRegisterDocRow
				if err := rows.Scan(&r.Date, &r.BillNumber, &r.Customer, &r.Total,
					&r.Received, &r.Balance, &r.Status, &r.ItemName); err != nil {
					return err
				}
				out.RegisterRows = append(out.RegisterRows, r)
			}
			return nil
		},
	}, {
		name: "sales register item sheet",
		sql: `
                SELECT s.bill_number,
                       COALESCE(NULLIF(btrim(ii.brand || ' ' || ii.model), ''), '—') AS item_name,
                       COALESCE(NULLIF(btrim(ii.imei), ''), '—') AS imei,
                       COALESCE(NULLIF(btrim(ii.ram_rom), ''), '—') AS ram_rom,
                       COALESCE(NULLIF(btrim(ii.color), ''), '—') AS color,
                       si.sold_price AS sale_value
                  FROM public.sale_items si
                  JOIN public.sales s ON s.id = si.sale_id
                  LEFT JOIN public.inventory_items ii ON ii.id = si.inventory_item_id
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date
                 ORDER BY s.bill_number ASC,
                          COALESCE(NULLIF(btrim(ii.brand || ' ' || ii.model), ''), '—') ASC`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r SaleItemDocRow
				if err := rows.Scan(&r.BillNumber, &r.ItemName, &r.Imei, &r.RamRom, &r.Color, &r.SaleValue); err != nil {
					return err
				}
				out.ItemRows = append(out.ItemRows, r)
			}
			return nil
		},
	}})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ── Money Register ───────────────────────────────────────────────────────────

// MoneyRegisterDocRow is one ledger row (the authoritative account ledger).
type MoneyRegisterDocRow struct {
	Date            string
	TransactionType string
	Party           string
	ReferenceNo     string
	RelatedBill     string
	Account         string
	PaymentMode     string
	MoneyIn         *float64
	MoneyOut        *float64
	Internal        bool
}

// MoneyRegisterData is the money register report's loaded data (the
// period totals come from the same filtered set).
type MoneyRegisterData struct {
	Rows        []MoneyRegisterDocRow
	BusinessIn  float64
	BusinessOut float64
}

// ledgerTypeSQL is the retired LedgerTransactionType mapping in SQL.
const ledgerTypeSQL = `CASE t.reference_type
        WHEN 'transfer' THEN 'Account Transfer'
        WHEN 'opening_balance' THEN 'Opening Balance'
        WHEN 'add_funds' THEN 'Funds Added'
        WHEN 'sale_cancelled' THEN 'Cancellation Reversal'
        WHEN 'sale' THEN 'Sale Payment'
        WHEN 'purchase' THEN 'Purchase Payment'
        WHEN 'payment_in' THEN 'Payment In'
        ELSE 'Payment Out' END`

// receiptNoSQL derives the deterministic receipt number of a payment
// movement (RCP-{IN|OUT}-{YYYYMMDD}-{id8}) — the SAME convention the
// receipt documents use.
const receiptNoSQL = `CASE
        WHEN t.reference_type = 'payment_in' THEN
                'RCP-IN-' || to_char(t.date, 'YYYYMMDD') || left(replace(upper(t.reference_id::text), '-', ''), 8)
        WHEN t.reference_type = 'payment_out' THEN
                'RCP-OUT-' || to_char(t.date, 'YYYYMMDD') || left(replace(upper(t.reference_id::text), '-', ''), 8)
        ELSE '—' END`

// LoadMoneyRegister loads the authoritative account ledger
// period-filtered with the retired label rules. Internal account
// transfers and opening-balance entries are listed but excluded from the
// business totals.
func LoadMoneyRegister(ctx context.Context, pool *database.Pool, fyID, from, to string) (*MoneyRegisterData, error) {
	out := &MoneyRegisterData{}
	rowsSQL := `
                SELECT t.date::text AS date,` + ledgerTypeSQL + ` AS transaction_type,
                       CASE
                         WHEN t.reference_type = 'payment_in'  THEN COALESCE(ppi.name, '—')
                         WHEN t.reference_type = 'payment_out' THEN COALESCE(ppo.name, '—')
                         WHEN t.reference_type IN ('sale', 'sale_cancelled') THEN COALESCE(pslp.name, '—')
                         WHEN t.reference_type = 'purchase' THEN COALESCE(ppup.name, '—')
                         ELSE '—'
                       END AS party,` + "\n" + receiptNoSQL + ` AS reference_no,
                       CASE
                         WHEN t.reference_type = 'payment_in'  THEN COALESCE(psl2.bill_number, '—')
                         WHEN t.reference_type = 'payment_out' THEN COALESCE(ppu2.bill_number, '—')
                         WHEN t.reference_type IN ('sale', 'sale_cancelled') THEN COALESCE(psl.bill_number, '—')
                         WHEN t.reference_type = 'purchase' THEN COALESCE(ppu.bill_number, '—')
                         ELSE '—'
                       END AS related_bill,
                       COALESCE(ba.name, '—') AS account,
                       COALESCE(pm.name, CASE WHEN ba.is_cash THEN 'Cash' ELSE '—' END) AS payment_mode,
                       CASE WHEN t.type = 'credit' THEN t.amount ELSE NULL END AS money_in,
                       CASE WHEN t.type = 'debit'  THEN t.amount ELSE NULL END AS money_out,
                       (t.reference_type IN ('transfer', 'opening_balance')) AS internal
                  FROM public.account_transactions t
                  LEFT JOIN public.bank_accounts ba ON ba.id = t.bank_account_id
                  LEFT JOIN public.payment_modes pm ON pm.id = t.payment_mode_id
                  LEFT JOIN public.payments_in pin ON pin.id = t.reference_id
                  LEFT JOIN public.payments_out pout ON pout.id = t.reference_id
                  LEFT JOIN public.parties ppi ON ppi.id = pin.party_id
                  LEFT JOIN public.parties ppo ON ppo.id = pout.party_id
                  LEFT JOIN public.sales psl ON psl.id = t.reference_id
                  LEFT JOIN public.parties pslp ON pslp.id = psl.party_id
                  LEFT JOIN public.purchases ppu ON ppu.id = t.reference_id
                  LEFT JOIN public.parties ppup ON ppup.id = ppu.party_id
                  LEFT JOIN public.sales psl2 ON psl2.id = pin.sale_id
                  LEFT JOIN public.purchases ppu2 ON ppu2.id = pout.purchase_id
                 WHERE t.financial_year_id = $1::uuid
                   AND t.date >= $2::date AND t.date <= $3::date
                 ORDER BY t.date ASC,` + "\n" + ledgerTypeSQL + ` ASC,
                       CASE
                         WHEN t.reference_type = 'payment_in'  THEN COALESCE(psl2.bill_number, '—')
                         WHEN t.reference_type = 'payment_out' THEN COALESCE(ppu2.bill_number, '—')
                         WHEN t.reference_type IN ('sale', 'sale_cancelled') THEN COALESCE(psl.bill_number, '—')
                         WHEN t.reference_type = 'purchase' THEN COALESCE(ppu.bill_number, '—')
                         ELSE '—'
                       END ASC`
	err := runReportRead(ctx, pool, []*stmt{{
		name: "money register rows",
		sql:  rowsSQL,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r MoneyRegisterDocRow
				if err := rows.Scan(&r.Date, &r.TransactionType, &r.Party, &r.ReferenceNo,
					&r.RelatedBill, &r.Account, &r.PaymentMode, &r.MoneyIn, &r.MoneyOut, &r.Internal); err != nil {
					return err
				}
				out.Rows = append(out.Rows, r)
			}
			return nil
		},
	}, {
		name: "money register totals",
		sql: `
                SELECT COALESCE(sum(t.amount) FILTER (WHERE t.type = 'credit' AND t.reference_type NOT IN ('transfer', 'opening_balance')), 0),
                       COALESCE(sum(t.amount) FILTER (WHERE t.type = 'debit' AND t.reference_type NOT IN ('transfer', 'opening_balance')), 0)
                  FROM public.account_transactions t
                 WHERE t.financial_year_id = $1::uuid
                   AND t.date >= $2::date AND t.date <= $3::date`,
		args: []any{fyID, from, to},
		scan: onlyOne(func(row pgx.Row) error {
			return row.Scan(&out.BusinessIn, &out.BusinessOut)
		}),
	}})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ── Inventory (Snapshot + Acquisitions) ──────────────────────────────────────

// InventoryDocRow is one inventory report row (both reports share the
// sheet shape; the sale reference is the FY-scoped earliest active sale
// that sold the device — the retired fold-scoped resolution).
type InventoryDocRow struct {
	Brand    string
	Model    string
	Imei     string
	RamRom   string
	Color    string
	Acquired string
	Cost     float64
	Source   string
	Status   string
	SaleBill string
	SaleDate string
}

// InventoryData carries the rows plus the current in-stock valuation
// (the snapshot report's summary block).
type InventoryData struct {
	Rows         []InventoryDocRow
	InStockUnits int
	InStockCost  float64
}

// inventorySelect is the shared projection: every canonical device with
// its earliest active sale of the selected FY.
const inventorySelect = `
        SELECT inv.brand, inv.model, inv.imei,
               COALESCE(inv.ram_rom, ''), COALESCE(inv.color, ''),
               inv.created_at::date::text AS acquired,
               inv.purchase_price AS cost,
               inv.source, inv.status,
               COALESCE(sr.bill_number, '—') AS sale_bill,
               COALESCE(sr.date::text, '') AS sale_date
          FROM public.inventory_items inv
          LEFT JOIN LATERAL (
            SELECT s.bill_number, s.date
              FROM public.sale_items si
              JOIN public.sales s ON s.id = si.sale_id
             WHERE si.inventory_item_id = inv.id
               AND s.status = 'active'
               AND s.financial_year_id = $1::uuid
             ORDER BY s.date ASC, s.bill_number ASC, s.id ASC
             LIMIT 1
          ) sr ON true`

const inventoryOrder = `
         ORDER BY inv.created_at::date ASC, (inv.brand || ' ' || inv.model) ASC`

func scanInventoryRows(rows pgx.Rows, out *[]InventoryDocRow) error {
	for rows.Next() {
		var r InventoryDocRow
		if err := rows.Scan(&r.Brand, &r.Model, &r.Imei, &r.RamRom, &r.Color,
			&r.Acquired, &r.Cost, &r.Source, &r.Status, &r.SaleBill, &r.SaleDate); err != nil {
			return err
		}
		*out = append(*out, r)
	}
	return nil
}

// LoadInventorySnapshot loads the whole global registry (as-of; devices
// are canonical records that persist across FY boundaries) plus the
// current in-stock valuation.
func LoadInventorySnapshot(ctx context.Context, pool *database.Pool, fyID string) (*InventoryData, error) {
	out := &InventoryData{}
	err := runReportRead(ctx, pool, []*stmt{{
		name: "inventory snapshot rows",
		sql:  inventorySelect + inventoryOrder,
		args: []any{fyID},
		scan: func(rows pgx.Rows) error {
			return scanInventoryRows(rows, &out.Rows)
		},
	}, {
		name: "inventory snapshot valuation",
		sql: `
                SELECT count(*), COALESCE(sum(inv.purchase_price), 0)
                  FROM public.inventory_items inv
                 WHERE inv.status = 'in_stock'`,
		args: nil,
		scan: onlyOne(func(row pgx.Row) error {
			return row.Scan(&out.InStockUnits, &out.InStockCost)
		}),
	}})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// LoadInventoryAcquisitions loads the devices whose OWN acquisition
// timestamp falls in the period (a canonical device counts at its OWN
// created_at — never double-counted) plus the current in-stock valuation.
// The period filter is a WHERE restriction (NOT part of the lateral join's
// ON clause: a LEFT JOIN's ON condition only gates the joined side, so an
// appended AND after `sr ON true` filtered nothing and returned every
// device for every period).
func LoadInventoryAcquisitions(ctx context.Context, pool *database.Pool, fyID, from, to string) (*InventoryData, error) {
	out := &InventoryData{}
	err := runReportRead(ctx, pool, []*stmt{{
		name: "inventory acquisitions rows",
		sql: inventorySelect + `
                  WHERE inv.created_at::date >= $2::date AND inv.created_at::date <= $3::date` + inventoryOrder,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			return scanInventoryRows(rows, &out.Rows)
		},
	}, {
		name: "inventory acquisitions valuation",
		sql: `
                SELECT count(*), COALESCE(sum(inv.purchase_price), 0)
                  FROM public.inventory_items inv
                 WHERE inv.status = 'in_stock'`,
		args: nil,
		scan: onlyOne(func(row pgx.Row) error {
			return row.Scan(&out.InStockUnits, &out.InStockCost)
		}),
	}})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// ── Purchase Register ────────────────────────────────────────────────────────

// PurchaseDocRow is one register-sheet row (real bills only).
type PurchaseDocRow struct {
	Date       string
	BillNumber string
	ItemName   string
	Supplier   string
	Total      float64
	Paid       float64
	Balance    float64
	Status     string
}

// PurchaseItemDocRow is one item-sheet row.
type PurchaseItemDocRow struct {
	BillNumber string
	ItemName   string
	Imei       string
	RamRom     string
	Color      string
	Cost       *float64
}

// PurchaseRegisterData is the purchase register report's loaded data.
type PurchaseRegisterData struct {
	RegisterRows []PurchaseDocRow
	ItemRows     []PurchaseItemDocRow
}

// LoadPurchaseRegister loads the register sheet (real bills of the
// period; date ASC, bill ASC) and the per-device item sheet with the
// bill-line cost snapshot (item_cost).
func LoadPurchaseRegister(ctx context.Context, pool *database.Pool, fyID, from, to string) (*PurchaseRegisterData, error) {
	out := &PurchaseRegisterData{}
	err := runReportRead(ctx, pool, []*stmt{{
		name: "purchase register sheet",
		sql: `
                SELECT pu.date::text AS date, pu.bill_number,
                       COALESCE(pt.name, '—') AS supplier,
                       COALESCE(agg.item_name, '—') AS item_name,
                       pu.total, pu.paid, pu.due,
                       CASE WHEN pu.due <= 0 THEN 'Paid' WHEN pu.paid > 0 THEN 'Partial' ELSE 'Unpaid' END AS status
                  FROM public.purchases pu` + vpgR + `
                  LEFT JOIN public.parties pt ON pt.id = pu.party_id
                  LEFT JOIN LATERAL (
                    SELECT COALESCE(string_agg(
                           CASE WHEN btrim(ii.brand || ' ' || ii.model) <> '' THEN btrim(ii.brand || ' ' || ii.model) END,
                           ', ' ORDER BY pi.inventory_item_id), '—') AS item_name
                      FROM public.purchase_items pi
                      LEFT JOIN public.inventory_items ii ON ii.id = pi.inventory_item_id
                     WHERE pi.purchase_id = pu.id
                  ) agg ON true
                 WHERE pu.financial_year_id = $1::uuid
                   AND pu.status = 'active'
                   AND NOT vpg.virtual
                   AND pu.date >= $2::date AND pu.date <= $3::date
                 ORDER BY pu.date ASC, pu.bill_number ASC`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r PurchaseDocRow
				if err := rows.Scan(&r.Date, &r.BillNumber, &r.Supplier, &r.ItemName,
					&r.Total, &r.Paid, &r.Balance, &r.Status); err != nil {
					return err
				}
				out.RegisterRows = append(out.RegisterRows, r)
			}
			return nil
		},
	}, {
		name: "purchase register item sheet",
		sql: `
                SELECT pu.bill_number,
                       COALESCE(NULLIF(btrim(ii.brand || ' ' || ii.model), ''), '—') AS item_name,
                       COALESCE(NULLIF(btrim(ii.imei), ''), '—') AS imei,
                       COALESCE(NULLIF(btrim(ii.ram_rom), ''), '—') AS ram_rom,
                       COALESCE(NULLIF(btrim(ii.color), ''), '—') AS color,
                       pi.item_cost
                  FROM public.purchase_items pi
                  JOIN public.purchases pu ON pu.id = pi.purchase_id` + vpgR + `
                  LEFT JOIN public.inventory_items ii ON ii.id = pi.inventory_item_id
                 WHERE pu.financial_year_id = $1::uuid
                   AND pu.status = 'active'
                   AND NOT vpg.virtual
                   AND pu.date >= $2::date AND pu.date <= $3::date
                 ORDER BY pu.bill_number ASC,
                          COALESCE(NULLIF(btrim(ii.brand || ' ' || ii.model), ''), '—') ASC`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r PurchaseItemDocRow
				if err := rows.Scan(&r.BillNumber, &r.ItemName, &r.Imei, &r.RamRom, &r.Color, &r.Cost); err != nil {
					return err
				}
				out.ItemRows = append(out.ItemRows, r)
			}
			return nil
		},
	}})
	if err != nil {
		return nil, err
	}
	return out, nil
}
