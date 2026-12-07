// Copyright (c) 2026 developerasaad
// All rights reserved.

// The purpose-built real-time query layer (REARCH-3).
//
// Every analytics surface reads PostgreSQL directly with purpose-built
// aggregate/bounded SQL: filtering, FY scoping, period pushdown,
// grouping, ranking and bounding happen IN THE DATABASE; Go only
// orchestrates (effective-FY resolution, period parsing/clamping, small
// response composition, API serialization). The generic
// analytics_workspace fold is gone from these paths.
//
// Parity contract with the retired fold (pinned by the parity tests and
// the annotations below):
//   - Active/real/virtual qualifiers replicate the Go metric canon
//     exactly: sales/purchases metrics count ONLY status='active';
//     purchase aggregates exclude virtual acquisition bills (hidden
//     PUR-TRD trade-in bills and all-trade-in recovery bills) via the
//     same rule as IsVirtualAcquisition (metrics.go), expressed in SQL
//     as the vpg LATERAL below; virtual BILL COUNTS keep the old
//     status-unfiltered semantics.
//   - All flow metrics use the BUSINESS DATE (the date column), never
//     created_at; payments are attributed to the payment-date FY
//     (financial_year_id), exactly like the old fold collections.
//   - Positions are as-at: current cross-FY outstanding for an open
//     year; the frozen closing record for a closed year (unchanged).
//   - Inventory valuation/composition/ageging operate on the GLOBAL
//     in-stock set (status='in_stock'), never the lifetime registry.
//   - Method labels: the methods breakdown uses the metrics.go rule
//     ('Other' final fallback); the money REGISTER rows use the
//     service.go rule ('—' final fallback) — both preserved exactly.
//   - Aggregates: SQL sums are decimal-exact over NUMERIC(12,2) and
//     convert to float64 once; the retired Go folds accumulated
//     float64s in payload order (order-dependent ulps). Parity
//     comparisons use a small numeric tolerance for this reason.
//   - Tie ordering the old fold left unspecified (item-name aggregation
//     within one invoice, payment collection order within a date) is
//     given a deterministic instance here; those orderings were never
//     contractual.
package analytics

import (
	"context"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/domain/financialyear"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/keyset"
)

// vpg is the virtual-acquisition rule as a LATERAL join: a purchase is
// virtual iff its bill uses the hidden PUR-TRD- numbering OR it has at
// least one item and every item references trade-in-sourced inventory.
// Mirrors IsVirtualAcquisition (metrics.go) exactly, including the
// zero-items-is-not-virtual case (count(*) > 0 guards it).
const vpg = `
  JOIN LATERAL (
    SELECT (pu.bill_number LIKE 'PUR-TRD-%')
        OR (SELECT count(*) > 0 AND COALESCE(bool_and(ii.source = 'trade_in'), false)
              FROM public.purchase_items ppi
              JOIN public.inventory_items ii ON ii.id = ppi.inventory_item_id
             WHERE ppi.purchase_id = pu.id)
           AS virtual
  ) vpg ON true`

// ── Surface reads ─────────────────────────────────────────────────────────────
//
// One pinned REPEATABLE READ read-only transaction per surface request.

// readStmt is one statement of a batched read.
type readStmt struct {
	name string
	sql  string
	args []any
	scan func(rows pgx.Rows) error
}

// runReadBatch executes the statements sequentially on ONE pinned
// connection inside a single REPEATABLE READ transaction: every statement
// of a surface observes the same snapshot (the retired one-RPC reads were
// single-statement, single-snapshot by construction; this preserves that
// consistency model). Read-only REPEATABLE READ never fails on write
// conflicts in PostgreSQL. Each statement uses pgx's standard
// single-statement extended-protocol path — the same path every existing
// domain query uses (no multi-result pipelines).
func (s *Service) runReadBatch(ctx context.Context, stmts []*readStmt) error {
	if len(stmts) == 0 {
		return nil
	}
	conn, err := s.pool.Acquire(ctx)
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

// single wraps a single-row scan (aggregate statements always return a
// row; FILTER columns are coalesced in SQL).
func single(fn func(row pgx.Row) error) func(rows pgx.Rows) error {
	return func(rows pgx.Rows) error {
		if !rows.Next() {
			return fmt.Errorf("expected one row")
		}
		if err := fn(rows); err != nil {
			return err
		}
		return nil
	}
}

// ── Effective-FY resolution for surfaces ─────────────────────────────────────

// resolveSurfaceFY validates and resolves the request FY. Absent fy →
// the canonical resolver (open year); explicit fy → shape check, one
// direct read, lifecycle check. The typed error contract matches the
// retired loadWorkspace exactly (FY_INVALID / FY_NOT_FOUND / NO_OPEN_FY
// on the open-year-vanished race / FY_UPCOMING).
func (s *Service) resolveSurfaceFY(ctx context.Context, explicitFY string) (FinancialYearLite, financialyear.FYContext, bool, error) {
	var lite FinancialYearLite
	buildContext := func(explicit bool) financialyear.FYContext {
		return financialyear.FYContext{
			ID:        lite.ID,
			StartDate: lite.StartDate,
			EndDate:   lite.EndDate,
			Status:    lite.Status,
			ReadOnly:  lite.Status != "open",
			Explicit:  explicit,
			Label:     fyLabelFromLite(lite),
		}
	}

	if explicitFY == "" {
		eff, err := s.fy.ResolveEffective(ctx, "")
		if err != nil {
			return lite, financialyear.FYContext{}, false, err
		}
		// Re-read by id through the same single-statement path so every
		// surface composes identically (and the vanished-open-year race
		// maps to NO_OPEN_FY like the retired payload-based path did).
		err = s.pool.QueryRow(ctx, `
                        SELECT id, start_date::text, end_date::text, status
                          FROM public.financial_years WHERE id = $1`,
			eff.FinancialYear.ID).Scan(&lite.ID, &lite.StartDate, &lite.EndDate, &lite.Status)
		if err != nil {
			return lite, financialyear.FYContext{}, false,
				apperrors.New("NO_OPEN_FY", 409, apperrors.CategoryBusinessRule,
					"No financial year is currently open. Open a year to continue.")
		}
		if lite.Status == "upcoming" { // unreachable in practice; guarded for shape parity
			return lite, financialyear.FYContext{}, false,
				apperrors.New("FY_UPCOMING", 422, apperrors.CategoryBusinessRule,
					"An upcoming financial year cannot be viewed as a working or historical context.")
		}
		return lite, buildContext(false), false, nil
	}

	if !fyIDPattern.MatchString(explicitFY) {
		return lite, financialyear.FYContext{}, true, apperrors.New("FY_INVALID", 400, apperrors.CategoryValidation,
			"fy must be a valid financial year id.")
	}
	err := s.pool.QueryRow(ctx, `
                SELECT id, start_date::text, end_date::text, status
                  FROM public.financial_years WHERE id = $1::uuid`, explicitFY).
		Scan(&lite.ID, &lite.StartDate, &lite.EndDate, &lite.Status)
	if err != nil {
		if err.Error() == "no rows in result set" {
			return lite, financialyear.FYContext{}, true, apperrors.New("FY_NOT_FOUND", 404, apperrors.CategoryNotFound,
				"No financial year exists with that id.")
		}
		return lite, financialyear.FYContext{}, true, apperrors.InternalError().WithCause(err)
	}
	if lite.Status == "upcoming" {
		return lite, financialyear.FYContext{}, true, apperrors.New("FY_UPCOMING", 422, apperrors.CategoryBusinessRule,
			"An upcoming financial year cannot be viewed as a working or historical context.")
	}
	return lite, buildContext(true), true, nil
}

// surface is the resolved shared state of one surface request (the
// retired Workspace, without the fold: FY context + as-at positions).
type surface struct {
	FY         FinancialYearLite
	FYContext  financialyear.FYContext
	IsReadOnly bool
	Today      string
	Closing    *ClosingSnapshot
	// ClosingNames resolves party ids to display names for closed-year
	// position rows (the retired fold directory lookup).
	ClosingNames map[string]*string
	Positions    Positions
}

// surfaceBatch carries one surface request's shared statements and
// results so the caller composes ONE read batch (one round trip, one
// REPEATABLE READ snapshot) for the whole surface: the shared statements
// (closing snapshot for a closed year; outstanding totals + valuation
// for an open year's positions) ride with the surface's own statements.
type surfaceBatch struct {
	su             *surface
	needPositions  bool
	stmts          []*readStmt
	outstandingRec float64
	outstandingPay float64
	valuation      InventoryValuation
	closing        *ClosingSnapshot
}

// outstandingTotalsStmt folds the CURRENT cross-FY outstanding position
// totals (open-year as-at view).
func outstandingTotalsStmt(rec, pay *float64) *readStmt {
	return &readStmt{
		name: "outstanding totals",
		sql: `
                SELECT (SELECT COALESCE(sum(s.due), 0) FROM public.sales s
                         WHERE s.status = 'active' AND s.due > 0) AS receivables,
                       (SELECT COALESCE(sum(pu.due), 0) FROM public.purchases pu
                                 WHERE pu.status = 'active' AND pu.due > 0) AS payables`,
		args: nil,
		scan: single(func(row pgx.Row) error {
			return row.Scan(rec, pay)
		}),
	}
}

// closingSnapshotStmt loads the frozen closing record of a closed year
// (SQL NULL when no record exists — nil snapshot, positions stay zero).
func closingSnapshotStmt(fyID string, out **ClosingSnapshot) *readStmt {
	return &readStmt{
		name: "closing snapshot",
		sql:  `SELECT public.financial_year_closing_snapshot($1)`,
		args: []any{fyID},
		scan: single(func(row pgx.Row) error {
			var raw *[]byte
			if err := row.Scan(&raw); err != nil {
				return err
			}
			if raw == nil {
				return nil
			}
			snap, err := decodeClosingSnapshot(*raw)
			if err != nil {
				return err
			}
			*out = snap
			return nil
		}),
	}
}

// beginSurface resolves the FY and prepares the shared statements the
// surface's read batch must carry. needPositions selects the as-at
// position statements (closed year: the frozen closing record; open
// year: the current cross-FY outstanding totals + live valuation).
func (s *Service) beginSurface(ctx context.Context, explicitFY, today string, needPositions bool) (*surfaceBatch, error) {
	lite, fyCtx, _, err := s.resolveSurfaceFY(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	su := &surface{FY: lite, FYContext: fyCtx, IsReadOnly: lite.Status == "closed", Today: today}
	b := &surfaceBatch{su: su, needPositions: needPositions}
	if !needPositions {
		return b, nil
	}
	if su.IsReadOnly {
		b.stmts = append(b.stmts, closingSnapshotStmt(lite.ID, &b.closing))
	} else {
		b.stmts = append(b.stmts,
			outstandingTotalsStmt(&b.outstandingRec, &b.outstandingPay),
			inventoryValuationStmt(&b.valuation))
	}
	return b, nil
}

// finishSurface assembles the surface state after the read batch: the
// as-at positions (frozen closing header for a closed year — zeros when
// no record exists, never live values; current cross-FY outstanding +
// live valuation for an open year), plus the party-name directory for
// closed-year position rows (the retired fold directory lookup, bounded
// to the ids that occur).
func (s *Service) finishSurface(ctx context.Context, b *surfaceBatch) error {
	su := b.su
	if !b.needPositions {
		return nil
	}
	if su.IsReadOnly {
		su.Closing = b.closing
		if b.closing != nil {
			su.Positions = Positions{
				Receivables:    b.closing.Header.TotalReceivables,
				Payables:       b.closing.Header.TotalPayables,
				InventoryUnits: b.closing.Header.ClosingInventoryCount,
				InventoryValue: b.closing.Header.ClosingInventoryValue,
			}
			ids := make([]string, 0, len(b.closing.Receivables)+len(b.closing.Payables))
			for _, r := range b.closing.Receivables {
				ids = append(ids, r.PartyID)
			}
			for _, r := range b.closing.Payables {
				ids = append(ids, r.PartyID)
			}
			if len(ids) > 0 {
				names, err := s.partyNames(ctx, ids)
				if err != nil {
					return err
				}
				su.ClosingNames = names
			}
		}
		return nil
	}
	b.valuation.PotentialMargin = b.valuation.SellingValue - b.valuation.CostValue
	su.Positions = Positions{
		Receivables:    b.outstandingRec,
		Payables:       b.outstandingPay,
		InventoryUnits: b.valuation.Units,
		InventoryValue: b.valuation.CostValue,
	}
	return nil
}

// partyNames resolves a bounded set of party ids to display names
// (missing rows absent from the map — the callers' fallbacks apply).
func (s *Service) partyNames(ctx context.Context, ids []string) (map[string]*string, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT id, name FROM public.parties WHERE id = ANY($1::uuid[])`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make(map[string]*string, len(ids))
	for rows.Next() {
		var id string
		var name *string
		if err := rows.Scan(&id, &name); err != nil {
			return nil, err
		}
		out[id] = name
	}
	return out, rows.Err()
}

// ── Metric queries (one statement each; composed per surface) ───────────────

// salesMetricsStmt folds the period sales aggregates in SQL, including
// the whole-FY cancelled count (status-unfiltered, exactly like the
// retired fold's CancelledCount). Average is derived in Go (identical
// arithmetic: total / count).
func salesMetricsStmt(fyID, from, to string, out *SalesMetrics) *readStmt {
	return &readStmt{
		name: "sales metrics",
		sql: `
                SELECT count(*)                                   AS invoice_count,
                       COALESCE(sum(s.final_total), 0)            AS total_sales,
                       COALESCE(sum(s.paid), 0)                   AS paid_sales,
                       COALESCE(sum(s.due), 0)                    AS outstanding_sales,
                       COALESCE(max(s.final_total), 0)            AS highest_sale,
                       COALESCE(sum(s.trade_in_credit), 0)        AS trade_in_credit,
                       COALESCE(sum(s.discount), 0)               AS discount,
                       (SELECT count(*) FROM public.sales c
                         WHERE c.financial_year_id = $1::uuid AND c.status = 'cancelled') AS cancelled_count
                  FROM public.sales s
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date`,
		args: []any{fyID, from, to},
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out.InvoiceCount, &out.TotalSales, &out.PaidSales,
				&out.OutstandingSales, &out.HighestSale, &out.TradeInCredit,
				&out.Discount, &out.CancelledCount)
		}),
	}
}

// purchasesMetricsStmt folds the period purchase aggregates (real bills
// only) plus the virtual bill count. One scan over the FY's
// period-dated purchases: the real aggregates FILTER on active ∧ ¬virtual
// (the vpg rule); the virtual count keeps the old status-unfiltered
// semantics over the same date window.
func purchasesMetricsStmt(fyID, from, to string, out *PurchasesMetrics) *readStmt {
	return &readStmt{
		name: "purchases metrics",
		sql: `
                SELECT count(*) FILTER (WHERE pu.status = 'active' AND NOT vpg.virtual)                     AS bill_count,
                       COALESCE(sum(pu.total) FILTER (WHERE pu.status = 'active' AND NOT vpg.virtual), 0)    AS total_purchases,
                       COALESCE(sum(pu.paid)  FILTER (WHERE pu.status = 'active' AND NOT vpg.virtual), 0)    AS paid_purchases,
                       COALESCE(sum(pu.due)   FILTER (WHERE pu.status = 'active' AND NOT vpg.virtual), 0)    AS outstanding_purchases,
                       count(*) FILTER (WHERE vpg.virtual)                                                   AS virtual_bill_count
                  FROM public.purchases pu` + vpg + `
                 WHERE pu.financial_year_id = $1::uuid
                   AND pu.date >= $2::date AND pu.date <= $3::date`,
		args: []any{fyID, from, to},
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out.BillCount, &out.TotalPurchases, &out.PaidPurchases,
				&out.OutstandingPurchases, &out.VirtualBillCount)
		}),
	}
}

// moneyFlowsStmt folds the period payment flows (payments attributed to
// the payment-date FY, exactly like the retired fold collections).
func moneyFlowsStmt(fyID, from, to string, out *MoneyMetrics) *readStmt {
	return &readStmt{
		name: "money flows",
		sql: `
                SELECT
                  (SELECT COALESCE(sum(pi.amount), 0) FROM public.payments_in pi
                    WHERE pi.financial_year_id = $1::uuid AND pi.date >= $2::date AND pi.date <= $3::date) AS money_in,
                  (SELECT count(*) FROM public.payments_in pi
                    WHERE pi.financial_year_id = $1::uuid AND pi.date >= $2::date AND pi.date <= $3::date) AS payments_in_count,
                  (SELECT COALESCE(sum(po.amount), 0) FROM public.payments_out po
                    WHERE po.financial_year_id = $1::uuid AND po.date >= $2::date AND po.date <= $3::date) AS money_out,
                  (SELECT count(*) FROM public.payments_out po
                    WHERE po.financial_year_id = $1::uuid AND po.date >= $2::date AND po.date <= $3::date) AS payments_out_count`,
		args: []any{fyID, from, to},
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out.MoneyIn, &out.PaymentsInCount, &out.MoneyOut, &out.PaymentsOutCount)
		}),
	}
}

// monthlyTrendStmt buckets the period into per-month points in SQL
// (bounded: ≤ 12 buckets for any FY-clamped window). The month skeleton
// (every intersecting month, in order, zero-filled) is composed in Go —
// identical to the retired MonthlyTrend assembly.
func monthlyTrendStmt(fyID, from, to string, out *map[string]trendRow) *readStmt {
	return &readStmt{
		name: "monthly trend",
		sql: `
                SELECT t.month AS month,
                       COALESCE(sum(t.sales), 0)        AS sales,
                       COALESCE(sum(t.purchases), 0)    AS purchases,
                       COALESCE(sum(t.payments_in), 0)  AS payments_in,
                       COALESCE(sum(t.payments_out), 0) AS payments_out
                  FROM (
                    SELECT to_char(s.date, 'YYYY-MM') AS month, sum(s.final_total) AS sales, 0::numeric AS purchases, 0::numeric AS payments_in, 0::numeric AS payments_out
                      FROM public.sales s
                     WHERE s.financial_year_id = $1::uuid AND s.status = 'active' AND s.date >= $2::date AND s.date <= $3::date
                     GROUP BY 1
                    UNION ALL
                    SELECT to_char(pu.date, 'YYYY-MM'), 0::numeric, sum(pu.total), 0::numeric, 0::numeric
                      FROM public.purchases pu` + vpg + `
                     WHERE pu.financial_year_id = $1::uuid AND pu.status = 'active' AND NOT vpg.virtual AND pu.date >= $2::date AND pu.date <= $3::date
                     GROUP BY 1
                    UNION ALL
                    SELECT to_char(pi.date, 'YYYY-MM'), 0::numeric, 0::numeric, sum(pi.amount), 0::numeric
                      FROM public.payments_in pi
                     WHERE pi.financial_year_id = $1::uuid AND pi.date >= $2::date AND pi.date <= $3::date
                     GROUP BY 1
                    UNION ALL
                    SELECT to_char(po.date, 'YYYY-MM'), 0::numeric, 0::numeric, 0::numeric, sum(po.amount)
                      FROM public.payments_out po
                     WHERE po.financial_year_id = $1::uuid AND po.date >= $2::date AND po.date <= $3::date
                     GROUP BY 1
                  ) t
                 GROUP BY t.month`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			buckets := make(map[string]trendRow)
			for rows.Next() {
				var r trendRow
				if err := rows.Scan(&r.month, &r.sales, &r.purchases, &r.paymentsIn, &r.paymentsOut); err != nil {
					return err
				}
				buckets[r.month] = r
			}
			*out = buckets
			return nil
		},
	}
}

// trendRow is one SQL trend bucket (sparse; the skeleton is Go-side).
type trendRow struct {
	month       string
	sales       float64
	purchases   float64
	paymentsIn  float64
	paymentsOut float64
}

// composeTrend builds the zero-filled month skeleton in MonthsInRange
// order over the sparse SQL buckets (the retired MonthlyTrend output).
func composeTrend(r DateRange, buckets map[string]trendRow) []MonthPoint {
	months := MonthsInRange(r)
	points := make([]MonthPoint, 0, len(months))
	for _, m := range months {
		b := buckets[m]
		points = append(points, MonthPoint{
			Month:       m,
			Sales:       b.sales,
			Purchases:   b.purchases,
			PaymentsIn:  b.paymentsIn,
			PaymentsOut: b.paymentsOut,
		})
	}
	return points
}

// purchaseTrendStmt buckets the period's REAL purchase value: monthly
// buckets ('YYYY-MM') or daily buckets ('YYYY-MM-DD') as selected (the
// interval adapts at more than two months, like the retired fold).
func purchaseTrendStmt(fyID, from, to string, monthly bool, out *map[string]float64) *readStmt {
	bucket := `to_char(pu.date, 'YYYY-MM') AS bucket`
	if !monthly {
		bucket = `pu.date::text AS bucket`
	}
	return &readStmt{
		name: "purchase trend",
		sql: `
                SELECT ` + bucket + `, COALESCE(sum(pu.total), 0) AS value
                  FROM public.purchases pu` + vpg + `
                 WHERE pu.financial_year_id = $1::uuid
                   AND pu.status = 'active'
                   AND NOT vpg.virtual
                   AND pu.date >= $2::date AND pu.date <= $3::date
                 GROUP BY 1`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			buckets := make(map[string]float64)
			for rows.Next() {
				var k string
				var v float64
				if err := rows.Scan(&k, &v); err != nil {
					return err
				}
				buckets[k] = v
			}
			*out = buckets
			return nil
		},
	}
}

// paymentStatesStmt splits active in-range sales by the paid/partial/unpaid
// vocabulary. The fixed 3-bucket order (always all three, zero-filled) is
// composed in Go — identical to the retired PaymentStateBreakdown.
func paymentStatesStmt(fyID, from, to string, out *map[PaymentState]PaymentStateBucket) *readStmt {
	return &readStmt{
		name: "payment states",
		sql: `
                SELECT CASE WHEN s.due <= 0 THEN 'paid' WHEN s.paid > 0 THEN 'partial' ELSE 'unpaid' END AS state,
                       count(*)                        AS count,
                       COALESCE(sum(s.final_total), 0) AS value
                  FROM public.sales s
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date
                 GROUP BY 1`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			buckets := map[PaymentState]PaymentStateBucket{}
			for rows.Next() {
				var state string
				var b PaymentStateBucket
				if err := rows.Scan(&state, &b.Count, &b.Value); err != nil {
					return err
				}
				b.State = PaymentState(state)
				buckets[b.State] = b
			}
			*out = buckets
			return nil
		},
	}
}

// topProductsStmt ranks products by period revenue in SQL and returns
// only the top N (ranking parity: revenue DESC, units DESC, key ASC; the
// key is brand|model with the 'Unknown' defaults of the retired fold).
func topProductsStmt(fyID, from, to string, limit int, out *[]RankedProduct) *readStmt {
	return &readStmt{
		name: "top products",
		sql: `
                SELECT COALESCE(inv.brand, 'Unknown')   AS brand,
                       COALESCE(inv.model, 'Unknown')   AS model,
                       count(*)                         AS units,
                       COALESCE(sum(si.sold_price), 0)  AS revenue
                  FROM public.sale_items si
                  JOIN public.sales s ON s.id = si.sale_id
                  LEFT JOIN public.inventory_items inv ON inv.id = si.inventory_item_id
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date
                 GROUP BY 1, 2
                 ORDER BY revenue DESC, units DESC, (COALESCE(inv.brand, 'Unknown') || '|' || COALESCE(inv.model, 'Unknown')) ASC
                 LIMIT $4`,
		args: []any{fyID, from, to, limit},
		scan: func(rows pgx.Rows) error {
			list := make([]RankedProduct, 0, limit)
			for rows.Next() {
				var p RankedProduct
				if err := rows.Scan(&p.Brand, &p.Model, &p.Units, &p.Revenue); err != nil {
					return err
				}
				p.Key = p.Brand + "|" + p.Model
				list = append(list, p)
			}
			*out = list
			return nil
		},
	}
}

// topCustomersStmt ranks customers by period revenue in SQL and returns
// only the top N (ranking parity: revenue DESC, invoice count DESC, name
// ASC; 'Unknown' when the party has no usable name).
func topCustomersStmt(fyID, from, to string, limit int, out *[]RankedCustomer) *readStmt {
	return &readStmt{
		name: "top customers",
		sql: `
                SELECT s.party_id                                  AS party_id,
                       COALESCE(NULLIF(pt.name, ''), 'Unknown')     AS name,
                       count(*)                                     AS invoice_count,
                       COALESCE(sum(s.final_total), 0)              AS revenue,
                       COALESCE(sum(s.due), 0)                      AS due
                  FROM public.sales s
                  LEFT JOIN public.parties pt ON pt.id = s.party_id
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date
                 GROUP BY s.party_id, COALESCE(NULLIF(pt.name, ''), 'Unknown')
                 ORDER BY revenue DESC, invoice_count DESC, name ASC
                 LIMIT $4`,
		args: []any{fyID, from, to, limit},
		scan: func(rows pgx.Rows) error {
			list := make([]RankedCustomer, 0, limit)
			for rows.Next() {
				var c RankedCustomer
				if err := rows.Scan(&c.PartyID, &c.Name, &c.InvoiceCount, &c.Revenue, &c.Due); err != nil {
					return err
				}
				list = append(list, c)
			}
			*out = list
			return nil
		},
	}
}

// tradeInsStmt folds trade-in performance for the period (dated by the
// parent sale; device statuses are read as current, exactly like the
// retired fold). Trade-ins whose device row is missing count toward
// received/value only.
func tradeInsStmt(fyID, from, to string, out *TradeInMetrics) *readStmt {
	return &readStmt{
		name: "trade-in performance",
		sql: `
                SELECT count(*)                                 AS received,
                       COALESCE(sum(ti.credit_value), 0)         AS value,
                       count(*) FILTER (WHERE inv.status = 'sold')     AS sold_since_receipt,
                       count(*) FILTER (WHERE inv.status = 'in_stock') AS still_in_stock
                  FROM public.trade_ins ti
                  JOIN public.sales s ON s.id = ti.sale_id
                  LEFT JOIN public.inventory_items inv ON inv.id = ti.inventory_item_id
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date`,
		args: []any{fyID, from, to},
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out.Received, &out.Value, &out.SoldSinceReceipt, &out.StillInStock)
		}),
	}
}

// stockCompositionStmt folds the current-stock source composition
// (global in-stock set; 'trade_in' vs everything else = regular).
func stockCompositionStmt(out *StockComposition) *readStmt {
	return &readStmt{
		name: "stock composition",
		sql: `
                SELECT count(*) FILTER (WHERE inv.source <> 'trade_in')                            AS regular_units,
                       COALESCE(sum(inv.purchase_price) FILTER (WHERE inv.source <> 'trade_in'), 0) AS regular_value,
                       count(*) FILTER (WHERE inv.source = 'trade_in')                              AS trade_in_units,
                       COALESCE(sum(inv.purchase_price) FILTER (WHERE inv.source = 'trade_in'), 0)  AS trade_in_value
                  FROM public.inventory_items inv
                 WHERE inv.status = 'in_stock'`,
		args: nil,
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out.RegularUnits, &out.RegularValue, &out.TradeInUnits, &out.TradeInValue)
		}),
	}
}

// inventoryValuationStmt folds the current in-stock valuation (global).
func inventoryValuationStmt(out *InventoryValuation) *readStmt {
	return &readStmt{
		name: "stock valuation",
		sql: `
                SELECT count(*)                                AS units,
                       COALESCE(sum(inv.purchase_price), 0)     AS cost_value,
                       COALESCE(sum(inv.base_selling_price), 0) AS selling_value
                  FROM public.inventory_items inv
                 WHERE inv.status = 'in_stock'`,
		args: nil,
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out.Units, &out.CostValue, &out.SellingValue)
		}),
	}
}

// inventoryAgeingStmt folds the current-stock ageing: buckets by days
// since acquisition (GREATEST(...,0) mirrors the retired clamp), the
// average (rounded half away from zero), the oldest age, and the
// 90+/trade-in-60+ counters. The age reference is the caller's (today
// for the current position; the FY end for a closed year).
func inventoryAgeingStmt(today string, out *InventoryAgeing) *readStmt {
	return &readStmt{
		name: "stock ageing",
		sql: `
                WITH stock AS (
                  SELECT inv.purchase_price, inv.source,
                         GREATEST(($1::date - inv.created_at::date), 0) AS age
                    FROM public.inventory_items inv
                   WHERE inv.status = 'in_stock'
                )
                SELECT count(*) FILTER (WHERE age <= 30)                     AS b0_count,
                       COALESCE(sum(purchase_price) FILTER (WHERE age <= 30), 0)                     AS b0_amount,
                       count(*) FILTER (WHERE age > 30 AND age <= 60)        AS b1_count,
                       COALESCE(sum(purchase_price) FILTER (WHERE age > 30 AND age <= 60), 0)        AS b1_amount,
                       count(*) FILTER (WHERE age > 60 AND age <= 90)        AS b2_count,
                       COALESCE(sum(purchase_price) FILTER (WHERE age > 60 AND age <= 90), 0)        AS b2_amount,
                       count(*) FILTER (WHERE age > 90)                      AS b3_count,
                       COALESCE(sum(purchase_price) FILTER (WHERE age > 90), 0)                       AS b3_amount,
                       count(*) AS units,
                       COALESCE(sum(age), 0) AS total_age,
                       COALESCE(max(age), 0) AS oldest_age_days,
                       count(*) FILTER (WHERE age >= 90) AS aged90_count,
                       COALESCE(sum(purchase_price) FILTER (WHERE age >= 90), 0) AS aged90_value,
                       count(*) FILTER (WHERE source = 'trade_in' AND age >= 60) AS ti60_count,
                       COALESCE(sum(purchase_price) FILTER (WHERE source = 'trade_in' AND age >= 60), 0) AS ti60_value
                  FROM stock`,
		args: []any{today},
		scan: single(func(row pgx.Row) error {
			var units int
			var totalAge float64
			var b [4]AgeingBucket
			if err := row.Scan(
				&b[0].Count, &b[0].Amount,
				&b[1].Count, &b[1].Amount,
				&b[2].Count, &b[2].Amount,
				&b[3].Count, &b[3].Amount,
				&units, &totalAge, &out.OldestAgeDays,
				&out.Aged90Plus.Count, &out.Aged90Plus.Value,
				&out.TradeInAged60Plus.Count, &out.TradeInAged60Plus.Value,
			); err != nil {
				return err
			}
			for i, label := range AgeingBuckets {
				b[i].Label = label
			}
			out.Buckets = b[:]
			if units > 0 {
				out.AverageAgeDays = roundFloat(totalAge / float64(units))
			}
			return nil
		}),
	}
}

// roundFloat lives in metrics.go during the parity period (the shared
// Math.round helper); at the fold's retirement it moves here with the
// other surviving primitives.

// brandDistributionStmt folds the in-stock brand distribution (count
// DESC, brand ASC — the retired ranking).
func brandDistributionStmt(out *[]BrandDistributionRow) *readStmt {
	return &readStmt{
		name: "brand distribution",
		sql: `
                SELECT inv.brand       AS brand,
                       count(*)         AS count,
                       COALESCE(sum(inv.purchase_price), 0)     AS cost_value,
                       COALESCE(sum(inv.base_selling_price), 0) AS selling_value
                  FROM public.inventory_items inv
                 WHERE inv.status = 'in_stock'
                 GROUP BY inv.brand
                 ORDER BY count DESC, inv.brand ASC`,
		args: nil,
		scan: func(rows pgx.Rows) error {
			list := []BrandDistributionRow{}
			for rows.Next() {
				var r BrandDistributionRow
				if err := rows.Scan(&r.Brand, &r.Count, &r.CostValue, &r.SellingValue); err != nil {
					return err
				}
				list = append(list, r)
			}
			*out = list
			return nil
		},
	}
}

// acquiredInPeriodStmt folds the period acquisition flow over the
// current in-stock set (a canonical device counts at its OWN created_at,
// rendered with the session timezone — the same rendering the retired
// fold's created_at::text carried).
func acquiredInPeriodStmt(from, to string, count *int, cost *float64) *readStmt {
	return &readStmt{
		name: "acquired in period",
		sql: `
                SELECT count(*), COALESCE(sum(inv.purchase_price), 0)
                  FROM public.inventory_items inv
                 WHERE inv.status = 'in_stock'
                   AND inv.created_at::date >= $1::date AND inv.created_at::date <= $2::date`,
		args: []any{from, to},
		scan: single(func(row pgx.Row) error {
			return row.Scan(count, cost)
		}),
	}
}

// paymentMethodsStmt breaks the period payments down by method label
// (the metrics.go rule: mode name; else Cash for a cash account; else
// the bank name; else 'Other') ordered by total movement, label ASC.
func paymentMethodsStmt(fyID, from, to string, out *[]PaymentMethodRow) *readStmt {
	return &readStmt{
		name: "payment methods",
		sql: `
                SELECT t.label AS label,
                       COALESCE(sum(t.money_in), 0)  AS money_in,
                       COALESCE(sum(t.money_out), 0) AS money_out
                  FROM (
                    SELECT COALESCE(pm.name, CASE WHEN ba.is_cash THEN 'Cash' ELSE COALESCE(ba.name, 'Other') END) AS label,
                           sum(pi.amount) AS money_in, 0::numeric AS money_out
                      FROM public.payments_in pi
                      LEFT JOIN public.payment_modes pm ON pm.id = pi.payment_mode_id
                      LEFT JOIN public.bank_accounts ba ON ba.id = pi.bank_account_id
                     WHERE pi.financial_year_id = $1::uuid AND pi.date >= $2::date AND pi.date <= $3::date
                     GROUP BY 1
                    UNION ALL
                    SELECT COALESCE(pm.name, CASE WHEN ba.is_cash THEN 'Cash' ELSE COALESCE(ba.name, 'Other') END),
                           0::numeric, sum(po.amount)
                      FROM public.payments_out po
                      LEFT JOIN public.payment_modes pm ON pm.id = po.payment_mode_id
                      LEFT JOIN public.bank_accounts ba ON ba.id = po.bank_account_id
                     WHERE po.financial_year_id = $1::uuid AND po.date >= $2::date AND po.date <= $3::date
                     GROUP BY 1
                  ) t
                 GROUP BY t.label
                 ORDER BY (COALESCE(sum(t.money_in), 0) + COALESCE(sum(t.money_out), 0)) DESC, t.label ASC`,
		args: []any{fyID, from, to},
		scan: func(rows pgx.Rows) error {
			list := []PaymentMethodRow{}
			for rows.Next() {
				var r PaymentMethodRow
				if err := rows.Scan(&r.Label, &r.MoneyIn, &r.MoneyOut); err != nil {
					return err
				}
				list = append(list, r)
			}
			*out = list
			return nil
		},
	}
}

// receivablesAgeingStmt buckets the CURRENT cross-FY outstanding
// receivables by age (open-year view; the reference is today). The fixed
// 4-bucket order is composed in Go.
func receivablesAgeingStmt(reference string, out *map[int]AgeingBucket) *readStmt {
	return &readStmt{
		name: "receivables ageing",
		sql: `
                SELECT CASE
                         WHEN ($1::date - s.date) <= 30 THEN 0
                         WHEN ($1::date - s.date) <= 60 THEN 1
                         WHEN ($1::date - s.date) <= 90 THEN 2
                         ELSE 3
                       END AS bucket,
                       count(*)               AS count,
                       COALESCE(sum(s.due), 0) AS amount
                  FROM public.sales s
                 WHERE s.status = 'active' AND s.due > 0
                 GROUP BY 1`,
		args: []any{reference},
		scan: func(rows pgx.Rows) error {
			buckets := map[int]AgeingBucket{}
			for rows.Next() {
				var idx int
				var b AgeingBucket
				if err := rows.Scan(&idx, &b.Count, &b.Amount); err != nil {
					return err
				}
				buckets[idx] = b
			}
			*out = buckets
			return nil
		},
	}
}

// outstandingCustomersStmt ranks the CURRENT outstanding receivables per
// customer in SQL (ranking parity: due DESC, name ASC, 'Unknown' when no
// usable name; unbounded like the retired fold — a ranked as-at position
// view, bounded by the distinct party count).
func outstandingCustomersStmt(out *[]OutstandingCustomer) *readStmt {
	return &readStmt{
		name: "outstanding customers",
		sql: `
                SELECT s.party_id                                  AS party_id,
                       COALESCE(NULLIF(pt.name, ''), 'Unknown')     AS name,
                       COALESCE(sum(s.due), 0)                     AS due,
                       count(*)                                     AS invoice_count,
                       min(s.date)::text                            AS oldest
                  FROM public.sales s
                  LEFT JOIN public.parties pt ON pt.id = s.party_id
                 WHERE s.status = 'active' AND s.due > 0
                 GROUP BY s.party_id, COALESCE(NULLIF(pt.name, ''), 'Unknown')
                 ORDER BY due DESC, name ASC`,
		args: nil,
		scan: func(rows pgx.Rows) error {
			list := []OutstandingCustomer{}
			for rows.Next() {
				var c OutstandingCustomer
				var oldest string
				if err := rows.Scan(&c.PartyID, &c.Name, &c.Due, &c.InvoiceCount, &oldest); err != nil {
					return err
				}
				c.OldestDate = &oldest
				list = append(list, c)
			}
			*out = list
			return nil
		},
	}
}

// outstandingPayablesStmt lists the CURRENT outstanding payables in SQL
// (ordered by bill date ASC — the retired list was sorted by age DESC,
// which is date ASC; ties within a date were unspecified). Party labels
// use the '—' fallback of the retired payable list (NOT 'Unknown').
func outstandingPayablesStmt(out *[]payableRow) *readStmt {
	return &readStmt{
		name: "outstanding payables",
		sql: `
                SELECT pu.id AS purchase_id, pu.bill_number, COALESCE(pt.name, '—') AS party,
                       pu.due, pu.date::text AS date
                  FROM public.purchases pu
                  LEFT JOIN public.parties pt ON pt.id = pu.party_id
                 WHERE pu.status = 'active' AND pu.due > 0
                 ORDER BY pu.date ASC`,
		args: nil,
		scan: func(rows pgx.Rows) error {
			list := []payableRow{}
			for rows.Next() {
				var p payableRow
				if err := rows.Scan(&p.purchaseID, &p.billNumber, &p.party, &p.due, &p.date); err != nil {
					return err
				}
				list = append(list, p)
			}
			*out = list
			return nil
		},
	}
}

// payableRow is one current outstanding payable bill (the SQL shape of
// the retired OutstandingPayable collection rows the Money tab needs).
type payableRow struct {
	purchaseID string
	billNumber string
	party      string
	due        float64
	date       string
}

// recentActivityStmt returns the latest business events bounded IN SQL:
// per-source latest-N CTEs, UNION ALL, final ORDER BY (business date
// DESC, created_at DESC) and LIMIT — never the whole FY history. The
// tie order (source rank, then the source's deterministic key) is a
// deterministic instance of the retired fold's stable sort, whose ties
// beyond (date, created_at) were unspecified. All fold rows participated
// in the old merge (cancelled sales and virtual PUR-TRD bills included,
// status never filtered) — preserved exactly here.
func recentActivityStmt(fyID string, limit int, out *[]DashboardActivity) *readStmt {
	return &readStmt{
		name: "recent activity",
		sql: `
                WITH recent AS (
                  SELECT * FROM (
                    SELECT 0 AS rank, 'sale'::text AS kind, s.bill_number AS bill, pt.name AS party_name,
                           s.final_total AS amount, s.date AS date, s.created_at AS created_at, s.bill_number AS tie
                      FROM public.sales s
                      LEFT JOIN public.parties pt ON pt.id = s.party_id
                     WHERE s.financial_year_id = $1::uuid
                     ORDER BY s.date DESC, s.created_at DESC, s.bill_number ASC
                     LIMIT $2
                  ) q1
                  UNION ALL
                  SELECT * FROM (
                    SELECT 1, 'purchase'::text, pu.bill_number, pt.name, pu.total, pu.date, pu.created_at, pu.bill_number
                      FROM public.purchases pu
                      LEFT JOIN public.parties pt ON pt.id = pu.party_id
                     WHERE pu.financial_year_id = $1::uuid
                     ORDER BY pu.date DESC, pu.created_at DESC, pu.bill_number ASC
                     LIMIT $2
                  ) q2
                  UNION ALL
                  SELECT * FROM (
                    SELECT 2, 'payment_in'::text, NULL::text, pt.name, pi.amount, pi.date, pi.created_at, 'in-' || pi.id::text
                      FROM public.payments_in pi
                      LEFT JOIN public.parties pt ON pt.id = pi.party_id
                     WHERE pi.financial_year_id = $1::uuid
                     ORDER BY pi.date DESC, pi.created_at DESC, 'in-' || pi.id::text ASC
                     LIMIT $2
                  ) q3
                  UNION ALL
                  SELECT * FROM (
                    SELECT 3, 'payment_out'::text, NULL::text, pt.name, po.amount, po.date, po.created_at, 'out-' || po.id::text
                      FROM public.payments_out po
                      LEFT JOIN public.parties pt ON pt.id = po.party_id
                     WHERE po.financial_year_id = $1::uuid
                     ORDER BY po.date DESC, po.created_at DESC, 'out-' || po.id::text ASC
                     LIMIT $2
                  ) q4
                )
                SELECT kind, bill, party_name, amount, date::text AS date
                  FROM recent
                 ORDER BY date DESC, created_at DESC, rank ASC, tie ASC
                 LIMIT $2`,
		args: []any{fyID, limit},
		scan: func(rows pgx.Rows) error {
			list := make([]DashboardActivity, 0, limit)
			for rows.Next() {
				var a DashboardActivity
				var bill, party *string
				if err := rows.Scan(&a.Kind, &bill, &party, &a.Amount, &a.Date); err != nil {
					return err
				}
				a.BillNumber = bill
				a.PartyName = party
				list = append(list, a)
			}
			*out = list
			return nil
		},
	}
}

// dashboardSalesStmt folds today's and this-month's sales in one scan
// (the calendar month, unclamped — rows outside the FY don't exist under
// the FY filter, exactly like the retired fold's FY scope).
func dashboardSalesStmt(fyID, today, monthStart, monthEnd string, out *[2]float64) *readStmt {
	return &readStmt{
		name: "dashboard sales",
		sql: `
                SELECT COALESCE(sum(s.final_total) FILTER (WHERE s.date = $2::date), 0)                          AS today_sales,
                       COALESCE(sum(s.final_total) FILTER (WHERE s.date >= $3::date AND s.date <= $4::date), 0)   AS month_sales
                  FROM public.sales s
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND (s.date = $2::date OR (s.date >= $3::date AND s.date <= $4::date))`,
		args: []any{fyID, today, monthStart, monthEnd},
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out[0], &out[1])
		}),
	}
}

// dashboardPurchasesStmt folds today's and this-month's REAL purchase
// value in one scan (virtual acquisition bills excluded via vpg).
func dashboardPurchasesStmt(fyID, today, monthStart, monthEnd string, out *[2]float64) *readStmt {
	return &readStmt{
		name: "dashboard purchases",
		sql: `
                SELECT COALESCE(sum(pu.total) FILTER (WHERE pu.date = $2::date), 0)                          AS today_purchases,
                       COALESCE(sum(pu.total) FILTER (WHERE pu.date >= $3::date AND pu.date <= $4::date), 0)  AS month_purchases
                  FROM public.purchases pu` + vpg + `
                 WHERE pu.financial_year_id = $1::uuid
                   AND pu.status = 'active'
                   AND NOT vpg.virtual
                   AND (pu.date = $2::date OR (pu.date >= $3::date AND pu.date <= $4::date))`,
		args: []any{fyID, today, monthStart, monthEnd},
		scan: single(func(row pgx.Row) error {
			return row.Scan(&out[0], &out[1])
		}),
	}
}

// composeStates builds the fixed 3-bucket order (paid, partial, unpaid;
// always present, zero-filled) over the sparse SQL buckets.
func composeStates(buckets map[PaymentState]PaymentStateBucket) []PaymentStateBucket {
	out := make([]PaymentStateBucket, 0, 3)
	for _, state := range []PaymentState{StatePaid, StatePartial, StateUnpaid} {
		b, ok := buckets[state]
		if !ok {
			b = PaymentStateBucket{State: state}
		}
		out = append(out, b)
	}
	return out
}

// composeAgeing builds the fixed 4-bucket order over sparse SQL buckets.
func composeAgeing(buckets map[int]AgeingBucket) []AgeingBucket {
	out := make([]AgeingBucket, 0, 4)
	for i, label := range AgeingBuckets {
		b, ok := buckets[i]
		if !ok {
			b = AgeingBucket{}
		}
		b.Label = label
		out = append(out, b)
	}
	return out
}

// ── The canonical paginated register contracts ───────────────────────────────
//
// ONE register contract per analytics surface (mandate §19): bounded
// keyset pages in the established {items, page, fy, period} envelope;
// summary metrics and detailed records are separate read concerns.

// resolveRegisterPeriod resolves the FY + period for a register request
// (the same validation as the tab endpoints; registers never need the
// position statements).
func (s *Service) resolveRegisterPeriod(ctx context.Context, fyID, presetRaw, from, to string) (*surface, Period, error) {
	b, err := s.beginSurface(ctx, fyID, s.TodayISO(), false)
	if err != nil {
		return nil, Period{}, err
	}
	period, err := s.resolveRequestPeriod(b.su.FY, presetRaw, from, to)
	if err != nil {
		return nil, Period{}, err
	}
	return b.su, period, nil
}

func badRegisterCursor(name string) error {
	return apperrors.New("CURSOR_INVALID", 400, apperrors.CategoryValidation,
		"The "+name+" register cursor is invalid.")
}

// SalesRegisterPage is the paginated sales register (active invoices of
// the period; order: business date DESC, bill number DESC — the retired
// register's order, now bounded).
type SalesRegisterPage struct {
	FY     financialyear.FYContext `json:"fy"`
	Period Period                  `json:"period"`
	Items  []SalesRegisterRow      `json:"items"`
	Page   keyset.PageInfo         `json:"page"`
}

// SalesRegister returns one bounded page of the period's active sales
// register. Item names are aggregated per invoice in SQL (a deterministic
// instance of the retired order, which was unspecified within an
// invoice); item counts cover every item of the invoice.
func (s *Service) SalesRegister(ctx context.Context, fyID, presetRaw, from, to, cursor string, limit int) (*SalesRegisterPage, error) {
	su, period, err := s.resolveRegisterPeriod(ctx, fyID, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	lim := keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, badRegisterCursor("sales register")
	}
	pred := ""
	args := []any{su.FY.ID, period.From, period.To}
	if parts != nil {
		if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
			return nil, badRegisterCursor("sales register")
		}
		args = append(args, parts[0], parts[1])
		pred = ` AND (s.date < $4::date OR (s.date = $4::date AND s.bill_number < $5::text))`
	}
	args = append(args, lim+1)

	items := make([]SalesRegisterRow, 0, lim)
	stmt := &readStmt{
		name: "sales register page",
		sql: `
                SELECT s.id AS id, s.date::text AS date, s.bill_number AS bill_number,
                       COALESCE(pt.name, '—') AS customer,
                       s.final_total AS total, s.paid AS paid, s.due AS due,
                       CASE WHEN s.due <= 0 THEN 'paid' WHEN s.paid > 0 THEN 'partial' ELSE 'unpaid' END AS state,
                       COALESCE(agg.items, 0) AS items,
                       COALESCE(agg.item_name, '—') AS item_name
                  FROM public.sales s
                  LEFT JOIN public.parties pt ON pt.id = s.party_id
                  LEFT JOIN LATERAL (
                    SELECT count(*) AS items,
                           COALESCE(string_agg(
                             CASE WHEN btrim(ii.brand || ' ' || ii.model) <> '' THEN btrim(ii.brand || ' ' || ii.model) END,
                             ', ' ORDER BY si.inventory_item_id), '—') AS item_name
                      FROM public.sale_items si
                      LEFT JOIN public.inventory_items ii ON ii.id = si.inventory_item_id
                     WHERE si.sale_id = s.id
                  ) agg ON true
                 WHERE s.financial_year_id = $1::uuid
                   AND s.status = 'active'
                   AND s.date >= $2::date AND s.date <= $3::date` + pred + `
                 ORDER BY s.date DESC, s.bill_number DESC
                 LIMIT $` + strconv.Itoa(len(args)),
		args: args,
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r SalesRegisterRow
				if err := rows.Scan(&r.ID, &r.Date, &r.BillNumber, &r.Customer,
					&r.Total, &r.Paid, &r.Due, &r.State, &r.Items, &r.ItemName); err != nil {
					return err
				}
				items = append(items, r)
			}
			return nil
		},
	}
	if err := s.runReadBatch(ctx, []*readStmt{stmt}); err != nil {
		return nil, err
	}
	page := keyset.PageInfo{}
	if len(items) > lim {
		last := items[lim-1]
		page = keyset.Finalize(len(items), lim, last.Date, last.BillNumber)
		items = items[:lim]
	}
	return &SalesRegisterPage{FY: su.FYContext, Period: period, Items: items, Page: page}, nil
}

// MoneyRegisterPage is the paginated money register (merged in/out
// payments of the period; order: business date DESC, register id ASC —
// the retired register's deterministic order, now bounded).
type MoneyRegisterPage struct {
	FY     financialyear.FYContext `json:"fy"`
	Period Period                  `json:"period"`
	Items  []MoneyRegisterRow      `json:"items"`
	Page   keyset.PageInfo         `json:"page"`
}

// MoneyRegister returns one bounded page of the period's merged payment
// register. The keyset is global (date, register id); the cursor
// predicate applies per source with the source-prefixed id comparison.
// Method labels use the retired register rule ('—' final fallback).
func (s *Service) MoneyRegister(ctx context.Context, fyID, presetRaw, from, to, cursor string, limit int) (*MoneyRegisterPage, error) {
	su, period, err := s.resolveRegisterPeriod(ctx, fyID, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	lim := keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, badRegisterCursor("money register")
	}
	predIn, predOut := "", ""
	args := []any{su.FY.ID, period.From, period.To}
	if parts != nil {
		if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
			return nil, badRegisterCursor("money register")
		}
		args = append(args, parts[0], parts[1], lim+1)
		predIn = ` AND (pi.date < $4::date OR (pi.date = $4::date AND ('in-' || pi.id::text) > $5::text))`
		predOut = ` AND (po.date < $4::date OR (po.date = $4::date AND ('out-' || po.id::text) > $5::text))`
	} else {
		args = append(args, lim+1)
	}
	limitIdx := strconv.Itoa(len(args))

	items := make([]MoneyRegisterRow, 0, lim)
	stmt := &readStmt{
		name: "money register page",
		sql: `
                SELECT * FROM (
                  SELECT 'in-' || pi.id::text AS id, pi.date::text AS date, 'in'::text AS direction,
                          COALESCE(pt.name, '—') AS party,
                          COALESCE(sl.bill_number, 'Unlinked') AS document,
                          COALESCE(pm.name, CASE WHEN ba.is_cash THEN 'Cash' ELSE COALESCE(ba.name, '—') END) AS method,
                          COALESCE(ba.name, '—') AS account,
                          pi.amount AS amount
                     FROM public.payments_in pi
                     LEFT JOIN public.parties pt ON pt.id = pi.party_id
                     LEFT JOIN public.sales sl ON sl.id = pi.sale_id
                     LEFT JOIN public.bank_accounts ba ON ba.id = pi.bank_account_id
                     LEFT JOIN public.payment_modes pm ON pm.id = pi.payment_mode_id
                    WHERE pi.financial_year_id = $1::uuid
                      AND pi.date >= $2::date AND pi.date <= $3::date` + predIn + `
                  UNION ALL
                  SELECT 'out-' || po.id::text, po.date::text, 'out'::text,
                          COALESCE(pt.name, '—'),
                          COALESCE(pu.bill_number, 'Unlinked'),
                          COALESCE(pm.name, CASE WHEN ba.is_cash THEN 'Cash' ELSE COALESCE(ba.name, '—') END),
                          COALESCE(ba.name, '—'),
                          po.amount
                     FROM public.payments_out po
                     LEFT JOIN public.parties pt ON pt.id = po.party_id
                     LEFT JOIN public.purchases pu ON pu.id = po.purchase_id
                     LEFT JOIN public.bank_accounts ba ON ba.id = po.bank_account_id
                     LEFT JOIN public.payment_modes pm ON pm.id = po.payment_mode_id
                    WHERE po.financial_year_id = $1::uuid
                      AND po.date >= $2::date AND po.date <= $3::date` + predOut + `
                ) u
                 ORDER BY u.date DESC, u.id ASC
                 LIMIT $` + limitIdx,
		args: args,
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r MoneyRegisterRow
				if err := rows.Scan(&r.ID, &r.Date, &r.Direction, &r.Party, &r.Document, &r.Method, &r.Account, &r.Amount); err != nil {
					return err
				}
				items = append(items, r)
			}
			return nil
		},
	}
	if err := s.runReadBatch(ctx, []*readStmt{stmt}); err != nil {
		return nil, err
	}
	page := keyset.PageInfo{}
	if len(items) > lim {
		last := items[lim-1]
		page = keyset.Finalize(len(items), lim, last.Date, last.ID)
		items = items[:lim]
	}
	return &MoneyRegisterPage{FY: su.FYContext, Period: period, Items: items, Page: page}, nil
}

// PurchaseRegisterFacets carries the register's filter option lists
// (distinct suppliers of the period's real register rows, '—' excluded,
// name ASC — the retired client-side options).
type PurchaseRegisterFacets struct {
	Suppliers []string `json:"suppliers"`
}

// PurchaseRegisterTotals carries the working-set aggregates for the
// CURRENT filter combination (the retired client-side footer sums).
type PurchaseRegisterTotals struct {
	Count   int     `json:"count"`
	Total   float64 `json:"total"`
	Paid    float64 `json:"paid"`
	Balance float64 `json:"balance"`
}

// PurchaseRegisterPage is the paginated purchase register (real bills of
// the period; interactive search/supplier/status/sort, all evaluated in
// SQL with bounded keyset pages).
type PurchaseRegisterPage struct {
	FY     financialyear.FYContext `json:"fy"`
	Period Period                  `json:"period"`
	Items  []PurchaseRegisterRow   `json:"items"`
	Facets PurchaseRegisterFacets  `json:"facets"`
	Totals PurchaseRegisterTotals  `json:"totals"`
	Page   keyset.PageInfo         `json:"page"`
}

// purchase register sort modes (the retired client-side SortKey
// vocabulary; orderings replicated server-side).
const (
	purchaseSortNewest      = "newest"       // date DESC, bill DESC
	purchaseSortOldest      = "oldest"       // date ASC, bill ASC
	purchaseSortAmountHigh  = "amount-high"  // total DESC, bill ASC
	purchaseSortAmountLow   = "amount-low"   // total ASC, bill ASC
	purchaseSortBalanceHigh = "balance-high" // due DESC, bill ASC
)

// PurchaseRegisterQuery carries the purchase register's interactive
// filter intent (search over the bill/supplier/item-name haystack;
// supplier by display name; status by the paid/partial/unpaid state).
type PurchaseRegisterQuery struct {
	Search   string
	Supplier string
	Status   string
	Sort     string
}

// PurchaseRegister returns one bounded page of the period's real
// purchase register with the requested filters, the facet list and the
// filtered working-set totals.
func (s *Service) PurchaseRegister(ctx context.Context, fyID, presetRaw, from, to, cursor string, limit int, q PurchaseRegisterQuery) (*PurchaseRegisterPage, error) {
	su, period, err := s.resolveRegisterPeriod(ctx, fyID, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	lim := keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)

	sort := q.Sort
	if sort == "" {
		sort = purchaseSortNewest
	}
	switch sort {
	case purchaseSortNewest, purchaseSortOldest, purchaseSortAmountHigh, purchaseSortAmountLow, purchaseSortBalanceHigh:
	default:
		return nil, apperrors.New("SORT_INVALID", 400, apperrors.CategoryValidation,
			"sort must be one of newest, oldest, amount-high, amount-low, balance-high.")
	}
	status := q.Status
	switch status {
	case "", "paid", "partial", "unpaid":
	default:
		return nil, apperrors.New("STATUS_INVALID", 400, apperrors.CategoryValidation,
			"status must be one of paid, partial, unpaid.")
	}
	search := keyset.SanitizeSearch(q.Search)
	supplier := keyset.SanitizeSearch(q.Supplier)

	// Cursor: (sort value, bill number). The value is a date text for the
	// date modes and a decimal string for the amount/balance modes.
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, badRegisterCursor("purchase register")
	}
	pred := ""
	args := []any{su.FY.ID, period.From, period.To}
	if parts != nil {
		var value any
		switch sort {
		case purchaseSortNewest, purchaseSortOldest:
			if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
				return nil, badRegisterCursor("purchase register")
			}
			value = parts[0]
		default:
			v, err := strconv.ParseFloat(parts[0], 64)
			if err != nil {
				return nil, badRegisterCursor("purchase register")
			}
			value = v
		}
		args = append(args, value, parts[1])
		switch sort {
		case purchaseSortNewest:
			pred = ` AND (pu.date < $4::date OR (pu.date = $4::date AND pu.bill_number < $5::text))`
		case purchaseSortOldest:
			pred = ` AND (pu.date > $4::date OR (pu.date = $4::date AND pu.bill_number > $5::text))`
		case purchaseSortAmountHigh:
			pred = ` AND (pu.total < $4::numeric OR (pu.total = $4::numeric AND pu.bill_number > $5::text))`
		case purchaseSortAmountLow:
			pred = ` AND (pu.total > $4::numeric OR (pu.total = $4::numeric AND pu.bill_number > $5::text))`
		case purchaseSortBalanceHigh:
			pred = ` AND (pu.due < $4::numeric OR (pu.due = $4::numeric AND pu.bill_number > $5::text))`
		}
	}

	// Fixed filters: the interactive working-set predicates. Each
	// statement owns its own argument list (the page carries the cursor
	// and limit parameters; the totals and facets statements do not), so
	// the filter fragments are rendered per statement.
	renderFilters := func(dst *[]any) string {
		sqlText := ""
		if supplier != "" {
			*dst = append(*dst, supplier)
			sqlText += fmt.Sprintf(" AND COALESCE(pt.name, '—') = $%d::text", len(*dst))
		}
		if status != "" {
			*dst = append(*dst, status)
			sqlText += fmt.Sprintf(" AND (CASE WHEN pu.due <= 0 THEN 'paid' WHEN pu.paid > 0 THEN 'partial' ELSE 'unpaid' END) = $%d::text", len(*dst))
		}
		if search != "" {
			*dst = append(*dst, strings.ToLower(search))
			sqlText += fmt.Sprintf(" AND strpos(lower(pu.bill_number || ' ' || COALESCE(pt.name, '—') || ' ' || COALESCE(agg.item_name, '—')), $%d::text) > 0", len(*dst))
		}
		return sqlText
	}

	pageArgs := append([]any{}, args...) // fy, from, to, [cursor pair]
	pageFilters := renderFilters(&pageArgs)
	pageArgs = append(pageArgs, lim+1)

	totalArgs := []any{su.FY.ID, period.From, period.To}
	totalFilters := renderFilters(&totalArgs)

	facetArgs := []any{su.FY.ID, period.From, period.To}

	order := ""
	switch sort {
	case purchaseSortNewest:
		order = ` ORDER BY pu.date DESC, pu.bill_number DESC`
	case purchaseSortOldest:
		order = ` ORDER BY pu.date ASC, pu.bill_number ASC`
	case purchaseSortAmountHigh:
		order = ` ORDER BY pu.total DESC, pu.bill_number ASC`
	case purchaseSortAmountLow:
		order = ` ORDER BY pu.total ASC, pu.bill_number ASC`
	case purchaseSortBalanceHigh:
		order = ` ORDER BY pu.due DESC, pu.bill_number ASC`
	}

	baseJoin := `
		  FROM public.purchases pu` + vpg + `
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
		   AND pu.date >= $2::date AND pu.date <= $3::date`

	items := make([]PurchaseRegisterRow, 0, lim)
	var totals PurchaseRegisterTotals
	var suppliers []string
	stmts := []*readStmt{{
		name: "purchase register page",
		sql: `
		SELECT pu.id AS id, pu.date::text AS date, pu.bill_number AS bill_number,
		       COALESCE(pt.name, '—') AS supplier,
		       COALESCE(agg.item_name, '—') AS item_name,
		       pu.total AS total, pu.paid AS paid, pu.due AS balance,
		       CASE WHEN pu.due <= 0 THEN 'paid' WHEN pu.paid > 0 THEN 'partial' ELSE 'unpaid' END AS state` +
			baseJoin + pageFilters + pred + order + `
		 LIMIT $` + strconv.Itoa(len(pageArgs)),
		args: pageArgs,
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r PurchaseRegisterRow
				if err := rows.Scan(&r.ID, &r.Date, &r.BillNumber, &r.Supplier, &r.ItemName,
					&r.Total, &r.Paid, &r.Balance, &r.State); err != nil {
					return err
				}
				items = append(items, r)
			}
			return nil
		},
	}, {
		name: "purchase register totals",
		sql: `
		SELECT count(*), COALESCE(sum(pu.total), 0), COALESCE(sum(pu.paid), 0), COALESCE(sum(pu.due), 0)` +
			baseJoin + totalFilters,
		args: totalArgs,
		scan: single(func(row pgx.Row) error {
			return row.Scan(&totals.Count, &totals.Total, &totals.Paid, &totals.Balance)
		}),
	}, {
		name: "purchase register facets",
		sql: `
		SELECT DISTINCT COALESCE(pt.name, '—') AS supplier` + baseJoin + `
		   AND COALESCE(pt.name, '—') <> '—'
		 ORDER BY supplier ASC`,
		args: facetArgs,
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var name string
				if err := rows.Scan(&name); err != nil {
					return err
				}
				suppliers = append(suppliers, name)
			}
			return nil
		},
	}}

	if err := s.runReadBatch(ctx, stmts); err != nil {
		return nil, err
	}
	page := keyset.PageInfo{}
	if len(items) > lim {
		last := items[lim-1]
		var value string
		switch sort {
		case purchaseSortNewest, purchaseSortOldest:
			value = last.Date
		case purchaseSortAmountHigh, purchaseSortAmountLow:
			value = strconv.FormatFloat(last.Total, 'f', -1, 64)
		case purchaseSortBalanceHigh:
			value = strconv.FormatFloat(last.Balance, 'f', -1, 64)
		}
		page = keyset.Finalize(len(items), lim, value, last.BillNumber)
		items = items[:lim]
	}
	return &PurchaseRegisterPage{
		FY: su.FYContext, Period: period, Items: items,
		Facets: PurchaseRegisterFacets{Suppliers: suppliers},
		Totals: totals,
		Page:   page,
	}, nil
}

// InventoryRegisterPage is the paginated inventory register (current
// in-stock devices; order: age DESC, brand ASC, created_at ASC, id ASC —
// the retired register's order (age desc, brand asc) with deterministic
// tie instances, now bounded).
type InventoryRegisterPage struct {
	FY     financialyear.FYContext `json:"fy"`
	Period Period                  `json:"period"`
	Items  []InventoryRegisterRow  `json:"items"`
	Page   keyset.PageInfo         `json:"page"`
}

// InventoryRegister returns one bounded page of the current in-stock
// register. The age is measured from the device's own acquisition
// timestamp with the retired GREATEST(...,0) clamp; the acquired date
// uses the session rendering (the same rendering the retired fold's
// created_at::text carried).
func (s *Service) InventoryRegister(ctx context.Context, fyID, presetRaw, from, to, cursor string, limit int) (*InventoryRegisterPage, error) {
	su, period, err := s.resolveRegisterPeriod(ctx, fyID, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	lim := keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	today := su.Today

	parts, ok := keyset.Decode(cursor, 4)
	if !ok {
		return nil, badRegisterCursor("inventory register")
	}
	pred := ""
	args := []any{today}
	if parts != nil {
		if _, err := strconv.Atoi(parts[0]); err != nil {
			return nil, badRegisterCursor("inventory register")
		}
		if _, err := time.Parse(time.RFC3339Nano, parts[2]); err != nil {
			return nil, badRegisterCursor("inventory register")
		}
		args = append(args, parts[0], parts[1], parts[2], parts[3])
		// The flat disjunction of the keyset order (age DESC, brand ASC,
		// created_at ASC, id ASC): rows that come AFTER the cursor.
		pred = ` WHERE (q.age_days < $2::int
		            OR (q.age_days = $2::int AND q.brand > $3::text)
		            OR (q.age_days = $2::int AND q.brand = $3::text AND q.created_at > $4::timestamptz)
		            OR (q.age_days = $2::int AND q.brand = $3::text AND q.created_at = $4::timestamptz AND q.id > $5::uuid))`
	}
	args = append(args, lim+1)

	items := make([]InventoryRegisterRow, 0, lim)
	createdAt := make([]time.Time, 0, lim) // parallel to items — the cursor's third component
	stmt := &readStmt{
		name: "inventory register page",
		sql: `
		SELECT * FROM (
		  SELECT inv.id AS id, inv.brand, inv.model, inv.imei, inv.source,
		         inv.created_at::date::text AS acquired,
		         inv.created_at AS created_at,
		         GREATEST(($1::date - inv.created_at::date), 0) AS age_days,
		         inv.purchase_price AS cost, inv.base_selling_price AS selling
		    FROM public.inventory_items inv
		   WHERE inv.status = 'in_stock'
		) q` + pred + `
		 ORDER BY q.age_days DESC, q.brand ASC, q.created_at ASC, q.id ASC
		 LIMIT $` + strconv.Itoa(len(args)),
		args: args,
		scan: func(rows pgx.Rows) error {
			for rows.Next() {
				var r InventoryRegisterRow
				var ts time.Time
				if err := rows.Scan(&r.ID, &r.Brand, &r.Model, &r.IMEI, &r.Source,
					&r.Acquired, &ts, &r.AgeDays, &r.Cost, &r.Selling); err != nil {
					return err
				}
				items = append(items, r)
				createdAt = append(createdAt, ts)
			}
			return nil
		},
	}
	if err := s.runReadBatch(ctx, []*readStmt{stmt}); err != nil {
		return nil, err
	}
	page := keyset.PageInfo{}
	if len(items) > lim {
		last := items[lim-1]
		lastTS := createdAt[lim-1]
		page = keyset.Finalize(len(items), lim,
			strconv.Itoa(last.AgeDays), last.Brand,
			lastTS.UTC().Format(time.RFC3339Nano), last.ID)
		items = items[:lim]
	}
	return &InventoryRegisterPage{FY: su.FYContext, Period: period, Items: items, Page: page}, nil
}
