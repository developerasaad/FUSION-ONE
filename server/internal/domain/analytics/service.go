// Copyright (c) 2026 developerasaad
// All rights reserved.

// The analytics service — the five tab surfaces + the dashboard, each a
// purpose-built real-time SQL read over authoritative business data
// (REARCH-3). Go orchestrates: effective-FY resolution, period
// parsing/clamping, small response composition, API serialization. The
// generic analytics_workspace fold no longer participates in any surface
// (see queries.go for the parity contract).
package analytics

import (
	"context"
	"regexp"
	"sort"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

var fyIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
var datePattern = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)

// Service implements the analytics cluster.
type Service struct {
	pool  *database.Pool
	clock clock.Clock
	fy    *financialyear.Resolver
}

// NewService creates the analytics service. The clock provides the
// business date (Asia/Kolkata) every period resolution and ageing fold;
// the resolver is the one canonical effective-FY mechanism (an absent fy
// resolves the open year server-side — the frontend never discovers the
// working year before asking for data).
func NewService(pool *database.Pool, c clock.Clock, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, clock: c, fy: fy}
}

// Positions are the as-at position figures.
type Positions struct {
	Receivables    float64 `json:"receivables"`
	Payables       float64 `json:"payables"`
	InventoryUnits int     `json:"inventoryUnits"`
	InventoryValue float64 `json:"inventoryValue"`
}

// TodayISO returns the current business date in IST (YYYY-MM-DD).
func (s *Service) TodayISO() string { return clock.ISODate(s.clock.BusinessDate()) }

// parsePreset validates the period preset (absent -> fy).
func parsePreset(raw string) (PeriodPreset, bool) {
	switch raw {
	case "", "fy":
		return PresetFY, true
	case "month":
		return PresetMonth, true
	case "quarter":
		return PresetQuarter, true
	case "custom":
		return PresetCustom, true
	default:
		return "", false
	}
}

// parseCustomRange validates the custom from/to pair (YYYY-MM-DD).
func parseCustomRange(from, to string) (DateRange, error) {
	if from == "" && to == "" {
		return DateRange{}, nil
	}
	if from != "" && !datePattern.MatchString(from) {
		return DateRange{}, apperrors.New("PERIOD_INVALID", 400, apperrors.CategoryValidation,
			"The custom period from date must be YYYY-MM-DD.")
	}
	if to != "" && !datePattern.MatchString(to) {
		return DateRange{}, apperrors.New("PERIOD_INVALID", 400, apperrors.CategoryValidation,
			"The custom period to date must be YYYY-MM-DD.")
	}
	return DateRange{From: from, To: to}, nil
}

// resolveRequestPeriod validates the request params and resolves the
// FY-clamped period; the concrete bounds are then pushed into every SQL
// statement of the surface (period filtering happens in PostgreSQL).
func (s *Service) resolveRequestPeriod(fy FinancialYearLite, presetRaw, from, to string) (Period, error) {
	preset, ok := parsePreset(presetRaw)
	if !ok {
		return Period{}, apperrors.New("PERIOD_INVALID", 400, apperrors.CategoryValidation,
			"period must be one of fy, month, quarter, custom.")
	}
	custom, err := parseCustomRange(from, to)
	if err != nil {
		return Period{}, err
	}
	return ResolvePeriod(preset, &fy, custom, s.TodayISO()), nil
}

// fyLabelFromLite renders the FY label ("2026-27" — the
// financialyear.Label convention) for the context echo.
func fyLabelFromLite(fy FinancialYearLite) string {
	if len(fy.StartDate) >= 4 && len(fy.EndDate) >= 4 {
		end := fy.EndDate[0:4]
		if len(end) == 4 {
			return fy.StartDate[0:4] + "-" + end[2:]
		}
	}
	return fy.StartDate + "-" + fy.EndDate
}

// ── Tab register row shapes (the paginated register contracts) ───────────────

// SalesRegisterRow is one row of the sales register page.
type SalesRegisterRow struct {
	ID         string  `json:"id"`
	Date       string  `json:"date"`
	BillNumber string  `json:"billNumber"`
	ItemName   string  `json:"itemName"`
	Customer   string  `json:"customer"`
	Items      int     `json:"items"`
	Total      float64 `json:"total"`
	Paid       float64 `json:"paid"`
	Due        float64 `json:"due"`
	State      string  `json:"state"`
}

// MoneyRegisterRow is one row of the money register page.
type MoneyRegisterRow struct {
	ID        string  `json:"id"`
	Date      string  `json:"date"`
	Direction string  `json:"direction"` // in | out
	Party     string  `json:"party"`
	Document  string  `json:"document"`
	Method    string  `json:"method"`
	Account   string  `json:"account"`
	Amount    float64 `json:"amount"`
}

// OutstandingCustomerRow is one ranked outstanding customer.
type OutstandingCustomerRow struct {
	PartyID      string  `json:"partyId"`
	Name         string  `json:"name"`
	Due          float64 `json:"due"`
	InvoiceCount int     `json:"invoiceCount"`
	Oldest       string  `json:"oldest"`
	AgeDays      int     `json:"ageDays"`
}

// OutstandingPurchaseRow is one outstanding payable bill with its age.
type OutstandingPurchaseRow struct {
	Key        string  `json:"key"`
	BillNumber string  `json:"billNumber"`
	Party      string  `json:"party"`
	Due        float64 `json:"due"`
	Date       string  `json:"date"`
	AgeDays    int     `json:"ageDays"`
}

// PurchaseRegisterRow is one row of the purchase register page.
type PurchaseRegisterRow struct {
	ID         string  `json:"id"`
	Date       string  `json:"date"`
	BillNumber string  `json:"billNumber"`
	Supplier   string  `json:"supplier"`
	ItemName   string  `json:"itemName"`
	Total      float64 `json:"total"`
	Paid       float64 `json:"paid"`
	Balance    float64 `json:"balance"`
	State      string  `json:"state"`
}

// InventoryRegisterRow is one row of the inventory register page.
type InventoryRegisterRow struct {
	ID       string  `json:"id"`
	Brand    string  `json:"brand"`
	Model    string  `json:"model"`
	IMEI     string  `json:"imei"`
	Source   string  `json:"source"`
	Acquired string  `json:"acquired"`
	AgeDays  int     `json:"ageDays"`
	Cost     float64 `json:"cost"`
	Selling  float64 `json:"selling"`
}

// ── Overview ─────────────────────────────────────────────────────────────────

// OverviewResponse is the Overview tab surface.
type OverviewResponse struct {
	FY           financialyear.FYContext `json:"fy"`
	Period       Period                  `json:"period"`
	Today        string                  `json:"today"`
	ReadOnly     bool                    `json:"readOnly"`
	Positions    Positions               `json:"positions"`
	Kpis         OverviewKpis            `json:"kpis"`
	Trend        []MonthPoint            `json:"trend"`
	TopProducts  []RankedProduct         `json:"topProducts"`
	TopCustomers []RankedCustomer        `json:"topCustomers"`
}

// Overview assembles the Overview tab: period-flow KPIs (sales, real
// purchases, payment flows) beside the as-at positions, the monthly
// trend, and the top-5 products/customers — one batched read.
func (s *Service) Overview(ctx context.Context, fyID, presetRaw, from, to string) (*OverviewResponse, error) {
	today := s.TodayISO()
	b, err := s.beginSurface(ctx, fyID, today, true)
	if err != nil {
		return nil, err
	}
	period, err := s.resolveRequestPeriod(b.su.FY, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	var sales SalesMetrics
	var purchases PurchasesMetrics
	var money MoneyMetrics
	var trendBuckets map[string]trendRow
	var topProd []RankedProduct
	var topCust []RankedCustomer
	if err := s.runReadBatch(ctx, append(b.stmts,
		salesMetricsStmt(b.su.FY.ID, period.From, period.To, &sales),
		purchasesMetricsStmt(b.su.FY.ID, period.From, period.To, &purchases),
		moneyFlowsStmt(b.su.FY.ID, period.From, period.To, &money),
		monthlyTrendStmt(b.su.FY.ID, period.From, period.To, &trendBuckets),
		topProductsStmt(b.su.FY.ID, period.From, period.To, 5, &topProd),
		topCustomersStmt(b.su.FY.ID, period.From, period.To, 5, &topCust),
	)); err != nil {
		return nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	finalizeAverages(&sales, &purchases)
	money.NetMovement = money.MoneyIn - money.MoneyOut

	resp := &OverviewResponse{
		FY:        b.su.FYContext,
		Period:    period,
		Today:     today,
		ReadOnly:  b.su.IsReadOnly,
		Positions: b.su.Positions,
	}
	resp.Kpis = OverviewKpis{
		Sales:               sales.TotalSales,
		Purchases:           purchases.TotalPurchases,
		PaymentsIn:          money.MoneyIn,
		PaymentsOut:         money.MoneyOut,
		Receivables:         b.su.Positions.Receivables,
		Payables:            b.su.Positions.Payables,
		InventoryValue:      b.su.Positions.InventoryValue,
		TradeInValue:        sales.TradeInCredit,
		InvoiceCount:        sales.InvoiceCount,
		AverageInvoiceValue: sales.AverageInvoiceValue,
	}
	resp.Trend = composeTrend(period.DateRange, trendBuckets)
	resp.TopProducts = topProd
	resp.TopCustomers = topCust
	return resp, nil
}

// finalizeAverages applies the retired fold's average arithmetic
// (total / count; zero when empty). A nil pointer skips that surface.
func finalizeAverages(sales *SalesMetrics, purchases *PurchasesMetrics) {
	if sales != nil && sales.InvoiceCount > 0 {
		sales.AverageInvoiceValue = sales.TotalSales / float64(sales.InvoiceCount)
	}
	if purchases != nil && purchases.BillCount > 0 {
		purchases.AverageBillValue = purchases.TotalPurchases / float64(purchases.BillCount)
	}
}

// ── Sales ────────────────────────────────────────────────────────────────────

// SalesResponse is the Sales tab surface (summary metrics; the register
// is the separate paginated read — see SalesRegister).
type SalesResponse struct {
	FY           financialyear.FYContext `json:"fy"`
	Period       Period                  `json:"period"`
	Today        string                  `json:"today"`
	ReadOnly     bool                    `json:"readOnly"`
	Metrics      SalesMetrics            `json:"metrics"`
	Trend        []MonthPoint            `json:"trend"`
	States       []PaymentStateBucket    `json:"states"`
	TopProducts  []RankedProduct         `json:"topProducts"`
	TopCustomers []RankedCustomer        `json:"topCustomers"`
	TradeIns     TradeInMetrics          `json:"tradeIns"`
	Composition  StockComposition        `json:"composition"`
}

// Sales assembles the Sales tab: period metrics (active invoices), the
// monthly trend, the payment-state split, top-5 products/customers,
// trade-in performance, and the current-stock composition — one batched
// read.
func (s *Service) Sales(ctx context.Context, fyID, presetRaw, from, to string) (*SalesResponse, error) {
	today := s.TodayISO()
	b, err := s.beginSurface(ctx, fyID, today, false)
	if err != nil {
		return nil, err
	}
	period, err := s.resolveRequestPeriod(b.su.FY, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	var metrics SalesMetrics
	var trendBuckets map[string]trendRow
	var stateBuckets map[PaymentState]PaymentStateBucket
	var topProd []RankedProduct
	var topCust []RankedCustomer
	var tradeIns TradeInMetrics
	var composition StockComposition
	if err := s.runReadBatch(ctx, append(b.stmts,
		salesMetricsStmt(b.su.FY.ID, period.From, period.To, &metrics),
		monthlyTrendStmt(b.su.FY.ID, period.From, period.To, &trendBuckets),
		paymentStatesStmt(b.su.FY.ID, period.From, period.To, &stateBuckets),
		topProductsStmt(b.su.FY.ID, period.From, period.To, 5, &topProd),
		topCustomersStmt(b.su.FY.ID, period.From, period.To, 5, &topCust),
		tradeInsStmt(b.su.FY.ID, period.From, period.To, &tradeIns),
		stockCompositionStmt(&composition),
	)); err != nil {
		return nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	finalizeAverages(&metrics, nil)

	return &SalesResponse{
		FY:           b.su.FYContext,
		Period:       period,
		Today:        today,
		ReadOnly:     b.su.IsReadOnly,
		Metrics:      metrics,
		Trend:        composeTrend(period.DateRange, trendBuckets),
		States:       composeStates(stateBuckets),
		TopProducts:  topProd,
		TopCustomers: topCust,
		TradeIns:     tradeIns,
		Composition:  composition,
	}, nil
}

// ── Money ────────────────────────────────────────────────────────────────────

// MoneyResponse is the Money tab surface (flows, methods, ageing and the
// as-at outstanding views; the payment register is the separate
// paginated read — see MoneyRegister).
type MoneyResponse struct {
	FY                   financialyear.FYContext  `json:"fy"`
	Period               Period                   `json:"period"`
	Today                string                   `json:"today"`
	ReadOnly             bool                     `json:"readOnly"`
	Positions            Positions                `json:"positions"`
	AgeReference         string                   `json:"ageReference"`
	Flows                MoneyMetrics             `json:"flows"`
	Trend                []MonthPoint             `json:"trend"`
	Methods              []PaymentMethodRow       `json:"methods"`
	Ageing               []AgeingBucket           `json:"ageing"`
	OutstandingRows      []OutstandingCustomerRow `json:"outstandingRows"`
	OutstandingPurchases []OutstandingPurchaseRow `json:"outstandingPurchases"`
	Receivables          float64                  `json:"receivables"`
	Payables             float64                  `json:"payables"`
}

// Money assembles the Money tab. Flows/methods/trend are period reads;
// the ageing and outstanding views are AS-AT: the current cross-FY
// outstanding for an open year (SQL), or the frozen closing record for a
// closed year (frozen rows folded in Go exactly like the retired path,
// with ageing frozen at the FY end boundary).
func (s *Service) Money(ctx context.Context, fyID, presetRaw, from, to string) (*MoneyResponse, error) {
	today := s.TodayISO()
	b, err := s.beginSurface(ctx, fyID, today, true)
	if err != nil {
		return nil, err
	}
	period, err := s.resolveRequestPeriod(b.su.FY, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	isClosed := b.su.IsReadOnly
	// Ageing reference: TODAY for the current position; the closing
	// boundary for a closed year (its frozen position must not keep ageing).
	ageReference := today
	if isClosed {
		ageReference = DateOnly(b.su.FY.EndDate)
	}

	var flows MoneyMetrics
	var trendBuckets map[string]trendRow
	var methods []PaymentMethodRow
	var ageingBuckets map[int]AgeingBucket
	var outstandingCust []OutstandingCustomer
	var payables []payableRow

	stmts := append(b.stmts,
		moneyFlowsStmt(b.su.FY.ID, period.From, period.To, &flows),
		monthlyTrendStmt(b.su.FY.ID, period.From, period.To, &trendBuckets),
		paymentMethodsStmt(b.su.FY.ID, period.From, period.To, &methods),
	)
	if !isClosed {
		stmts = append(stmts,
			receivablesAgeingStmt(today, &ageingBuckets),
			outstandingCustomersStmt(&outstandingCust),
			outstandingPayablesStmt(&payables),
		)
	}
	if err := s.runReadBatch(ctx, stmts); err != nil {
		return nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	flows.NetMovement = flows.MoneyIn - flows.MoneyOut

	resp := &MoneyResponse{
		FY:           b.su.FYContext,
		Period:       period,
		Today:        today,
		ReadOnly:     isClosed,
		Positions:    b.su.Positions,
		AgeReference: ageReference,
		Receivables:  b.su.Positions.Receivables,
		Payables:     b.su.Positions.Payables,
	}
	resp.Flows = flows
	resp.Trend = composeTrend(period.DateRange, trendBuckets)
	resp.Methods = methods

	if !isClosed {
		// Open year: the as-at views came from SQL (cross-FY outstanding).
		resp.Ageing = composeAgeing(ageingBuckets)
		outstandingRows := make([]OutstandingCustomerRow, 0, len(outstandingCust))
		for _, c := range outstandingCust {
			oldest := ""
			ageDays := 0
			if c.OldestDate != nil {
				oldest = *c.OldestDate
				ageDays = DaysBetween(oldest, today)
			}
			outstandingRows = append(outstandingRows, OutstandingCustomerRow{
				PartyID:      c.PartyID,
				Name:         c.Name,
				Due:          c.Due,
				InvoiceCount: c.InvoiceCount,
				Oldest:       oldest,
				AgeDays:      ageDays,
			})
		}
		resp.OutstandingRows = outstandingRows

		outstandingPurchases := make([]OutstandingPurchaseRow, 0, len(payables))
		for _, p := range payables {
			outstandingPurchases = append(outstandingPurchases, OutstandingPurchaseRow{
				Key: p.purchaseID, BillNumber: p.billNumber, Party: p.party,
				Due: p.due, Date: p.date,
				AgeDays: DaysBetween(p.date, ageReference),
			})
		}
		sort.SliceStable(outstandingPurchases, func(i, j int) bool {
			return outstandingPurchases[i].AgeDays > outstandingPurchases[j].AgeDays
		})
		resp.OutstandingPurchases = outstandingPurchases
		return resp, nil
	}

	// Closed year: the frozen closing record is the as-at position. The
	// frozen rows are folded in Go exactly like the retired path (bounded
	// by the record's own size); party names resolve through the bounded
	// closing-name directory.
	var receivableRows []OutstandingLikeRow
	if b.su.Closing != nil {
		for _, r := range b.su.Closing.Receivables {
			var name *string
			if b.su.ClosingNames != nil {
				name = b.su.ClosingNames[r.PartyID]
			}
			receivableRows = append(receivableRows, OutstandingLikeRow{
				AgeingRow: AgeingRow{Date: DateOnly(r.SaleDate), Due: r.Amount, Status: "active"},
				PartyID:   r.PartyID,
				PartyName: name,
			})
		}
	}
	resp.Ageing = ReceivablesAgeing(rowsOf(receivableRows), ageReference)

	ranked := OutstandingCustomers(receivableRows, -1)
	outstandingRows := make([]OutstandingCustomerRow, 0, len(ranked))
	for _, c := range ranked {
		oldest := ""
		ageDays := 0
		if c.OldestDate != nil {
			oldest = *c.OldestDate
			ageDays = DaysBetween(oldest, today)
		}
		outstandingRows = append(outstandingRows, OutstandingCustomerRow{
			PartyID:      c.PartyID,
			Name:         c.Name,
			Due:          c.Due,
			InvoiceCount: c.InvoiceCount,
			Oldest:       oldest,
			AgeDays:      ageDays,
		})
	}
	resp.OutstandingRows = outstandingRows

	type payableSource struct {
		key        string
		billNumber string
		party      string
		due        float64
		date       string
	}
	sources := make([]payableSource, 0, len(b.su.Closing.Payables))
	if b.su.Closing != nil {
		for _, r := range b.su.Closing.Payables {
			party := "—"
			if b.su.ClosingNames != nil {
				if name := b.su.ClosingNames[r.PartyID]; name != nil {
					party = *name
				}
			}
			sources = append(sources, payableSource{
				key: r.PurchaseID, billNumber: r.BillNumber, party: party,
				due: r.Amount, date: DateOnly(r.PurchaseDate),
			})
		}
	}
	outstandingPurchases := make([]OutstandingPurchaseRow, 0, len(sources))
	for _, p := range sources {
		outstandingPurchases = append(outstandingPurchases, OutstandingPurchaseRow{
			Key: p.key, BillNumber: p.billNumber, Party: p.party, Due: p.due, Date: p.date,
			AgeDays: DaysBetween(p.date, ageReference),
		})
	}
	sort.SliceStable(outstandingPurchases, func(i, j int) bool {
		return outstandingPurchases[i].AgeDays > outstandingPurchases[j].AgeDays
	})
	resp.OutstandingPurchases = outstandingPurchases
	return resp, nil
}

// rowsOf adapts the outstanding-like rows to the ageing input shape.
func rowsOf(rows []OutstandingLikeRow) []AgeingRow {
	out := make([]AgeingRow, 0, len(rows))
	for _, r := range rows {
		out = append(out, r.AgeingRow)
	}
	return out
}

// ── Inventory ────────────────────────────────────────────────────────────────

// InventoryResponse is the Inventory tab surface (global as-of; the
// register is the separate paginated read — see InventoryRegister).
type InventoryResponse struct {
	FY               financialyear.FYContext `json:"fy"`
	Period           Period                  `json:"period"`
	Today            string                  `json:"today"`
	Valuation        InventoryValuation      `json:"valuation"`
	Composition      StockComposition        `json:"composition"`
	Ageing           InventoryAgeing         `json:"ageing"`
	Brands           []BrandDistributionRow  `json:"brands"`
	AcquiredInPeriod int                     `json:"acquiredInPeriod"`
	AcquiredCost     float64                 `json:"acquiredCost"`
}

// Inventory assembles the Inventory tab: the global as-of valuation,
// composition and ageing of the CURRENT in-stock set, the brand
// distribution, and the period acquisition flow. The FY context scopes
// the period only (current stock is global by design).
func (s *Service) Inventory(ctx context.Context, fyID, presetRaw, from, to string) (*InventoryResponse, error) {
	today := s.TodayISO()
	b, err := s.beginSurface(ctx, fyID, today, false)
	if err != nil {
		return nil, err
	}
	period, err := s.resolveRequestPeriod(b.su.FY, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	var valuation InventoryValuation
	var composition StockComposition
	var ageing InventoryAgeing
	var brands []BrandDistributionRow
	var acquiredCount int
	var acquiredCost float64
	if err := s.runReadBatch(ctx, append(b.stmts,
		inventoryValuationStmt(&valuation),
		stockCompositionStmt(&composition),
		inventoryAgeingStmt(today, &ageing),
		brandDistributionStmt(&brands),
		acquiredInPeriodStmt(period.From, period.To, &acquiredCount, &acquiredCost),
	)); err != nil {
		return nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	valuation.PotentialMargin = valuation.SellingValue - valuation.CostValue

	return &InventoryResponse{
		FY:               b.su.FYContext,
		Period:           period,
		Today:            today,
		Valuation:        valuation,
		Composition:      composition,
		Ageing:           ageing,
		Brands:           brands,
		AcquiredInPeriod: acquiredCount,
		AcquiredCost:     acquiredCost,
	}, nil
}

// ── Purchase ─────────────────────────────────────────────────────────────────

// PurchaseResponse is the Purchase tab surface (real bills only; the
// register is the separate paginated read — see PurchaseRegister).
type PurchaseResponse struct {
	FY       financialyear.FYContext `json:"fy"`
	Period   Period                  `json:"period"`
	Today    string                  `json:"today"`
	ReadOnly bool                    `json:"readOnly"`
	Metrics  PurchasesMetrics        `json:"metrics"`
	Trend    []PurchaseTrendPoint    `json:"trend"`
}

// Purchase assembles the Purchase tab: real-bill period metrics (virtual
// acquisition bills excluded via the vpg rule) and the value trend
// (monthly buckets for more than two months, daily otherwise).
func (s *Service) Purchase(ctx context.Context, fyID, presetRaw, from, to string) (*PurchaseResponse, error) {
	today := s.TodayISO()
	b, err := s.beginSurface(ctx, fyID, today, false)
	if err != nil {
		return nil, err
	}
	period, err := s.resolveRequestPeriod(b.su.FY, presetRaw, from, to)
	if err != nil {
		return nil, err
	}
	var metrics PurchasesMetrics
	var trendBuckets map[string]float64
	monthly := len(MonthsInRange(period.DateRange)) > 2
	if err := s.runReadBatch(ctx, append(b.stmts,
		purchasesMetricsStmt(b.su.FY.ID, period.From, period.To, &metrics),
		purchaseTrendStmt(b.su.FY.ID, period.From, period.To, monthly, &trendBuckets),
	)); err != nil {
		return nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	if metrics.BillCount > 0 {
		metrics.AverageBillValue = metrics.TotalPurchases / float64(metrics.BillCount)
	}

	return &PurchaseResponse{
		FY:       b.su.FYContext,
		Period:   period,
		Today:    today,
		ReadOnly: b.su.IsReadOnly,
		Metrics:  metrics,
		Trend:    composePurchaseTrend(period.DateRange, monthly, trendBuckets),
	}, nil
}

// periodRawAdapter removed (passthrough was redundant).

// purchaseTrendStmt lives in queries.go (pgx-scanning layer).

// composePurchaseTrend builds the bucket skeleton with the retired labels
// ('Apr 2026' monthly / '12 Oct 2026' daily), zero-filled in order.
func composePurchaseTrend(r DateRange, monthly bool, buckets map[string]float64) []PurchaseTrendPoint {
	out := []PurchaseTrendPoint{}
	if monthly {
		for _, m := range MonthsInRange(r) {
			out = append(out, PurchaseTrendPoint{Label: MonthLabel(m), Value: buckets[m]})
		}
		return out
	}
	// Daily buckets across the (short) range, inclusive of both ends
	// (guard 400 like the retired fold).
	days := []string{}
	if r.From <= r.To {
		cursor := r.From
		guard := 0
		for cursor <= r.To && guard < 400 {
			days = append(days, cursor)
			cursor = nextDay(cursor)
			guard++
		}
	}
	for _, d := range days {
		out = append(out, PurchaseTrendPoint{Label: dayLabel(d), Value: buckets[d]})
	}
	return out
}

// ── Dashboard ────────────────────────────────────────────────────────────────

// Dashboard serves the dashboard: today/this-month flows, the global
// in-stock valuation, the as-at outstanding position, and the bounded
// recent-activity preview — one batched read.
func (s *Service) Dashboard(ctx context.Context, fyID string) (*DashboardData, error) {
	today := s.TodayISO()
	b, err := s.beginSurface(ctx, fyID, today, true)
	if err != nil {
		return nil, err
	}
	monthStart := today[0:7] + "-01"
	monthEnd := MonthEnd(today)

	var valuation InventoryValuation
	var salesSums [2]float64
	var purchSums [2]float64
	var activity []DashboardActivity
	if err := s.runReadBatch(ctx, append(b.stmts,
		inventoryValuationStmt(&valuation),
		dashboardSalesStmt(b.su.FY.ID, today, monthStart, monthEnd, &salesSums),
		dashboardPurchasesStmt(b.su.FY.ID, today, monthStart, monthEnd, &purchSums),
		recentActivityStmt(b.su.FY.ID, RecentActivityLimit, &activity),
	)); err != nil {
		return nil, err
	}
	if err := s.finishSurface(ctx, b); err != nil {
		return nil, apperrors.InternalError().WithCause(err)
	}
	valuation.PotentialMargin = valuation.SellingValue - valuation.CostValue

	return &DashboardData{
		FY: b.su.FYContext,
		Metrics: DashboardMetrics{
			InStockCount:           valuation.Units,
			TotalStockValue:        valuation.CostValue,
			TotalStockSellingValue: valuation.SellingValue,
			StockPotentialMargin:   valuation.PotentialMargin,
			TodaySales:             salesSums[0],
			ThisMonthSales:         salesSums[1],
			TodayPurchases:         purchSums[0],
			ThisMonthPurchases:     purchSums[1],
			TotalDuesToReceive:     b.su.Positions.Receivables,
			TotalPayables:          b.su.Positions.Payables,
		},
		RecentActivity: activity,
	}, nil
}
