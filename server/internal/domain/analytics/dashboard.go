// Copyright (c) 2026 developerasaad
// All rights reserved.

// The dashboard section contracts (the progressive read architecture):
// the dashboard is five independently loaded, bounded sections — summary,
// business_activity, payment_overview, stock and recent_activity — each a
// purpose-built real-time SQL read over authoritative business data,
// selected and computed per section (READ-01/READ-02: resolving one
// section never computes the other sections' workloads). Go orchestrates
// effective-FY resolution, period resolution, small response composition
// and API serialization; every financial figure is backend-authoritative.
// The superseded monolithic combined response (one batch computing
// everything at once) was retired when its only consumer (the frontend
// dashboard page) migrated to these section reads.
package analytics

import (
	"context"
	"math"
	"time"

	"fusionone.com/server/internal/domain/financialyear"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ── Shared response context ─────────────────────────────────────────────────

// DashboardContext is the shared metadata envelope every dashboard section
// response carries: the resolved FY (echo), the business date, the
// resolved period (or the section's scope bounds), read-only mode and the
// snapshot timestamp of the composition.
type DashboardContext struct {
	FY         financialyear.FYContext `json:"fy"`
	Today      string                  `json:"today"`
	Period     Period                  `json:"period"`
	ReadOnly   bool                    `json:"readOnly"`
	SnapshotAt string                  `json:"snapshotAt"`
}

// dashboardSnapshotAt stamps one response composition.
func dashboardSnapshotAt() string { return time.Now().UTC().Format(time.RFC3339) }

// ── Dashboard period model (deliberately limited vs. Analytics) ─────────────

// The dashboard period presets. Current financial year: "month" (month to
// date, the default) or "fy" (FY to date). A historical financial year
// always resolves to the entire closed year; the preset is then not part
// of the request contract. Custom ranges, quarters and comparisons belong
// to Analytics, not the dashboard.
const (
	// DashboardPresetMonth is month-to-date (current FY only).
	DashboardPresetMonth = "month"
	// DashboardPresetFY is FY-to-date (current FY) or the whole year (historical).
	DashboardPresetFY = "fy"
)

// Dashboard view and kind selectors (fixed, typed; never client-defined).
const (
	DashboardViewBusiness  = "business" // sales + purchases series
	DashboardViewPayments  = "payments" // received + paid out series
	DashboardKindSales     = "sales"
	DashboardKindPurchases = "purchases"
)

// Settlement / position bases reported by section responses.
const (
	// BasisCurrent: live authoritative figures (open year).
	BasisCurrent = "current"
	// BasisClosing: frozen evidence from a genuine closing record.
	BasisClosing = "closing"
	// BasisSynthesized: reconstructed closing evidence (flagged as such).
	BasisSynthesized = "synthesized"
	// BasisMissing: no closing record exists — historical figures unavailable.
	BasisMissing = "missing"
)

// resolveDashboardPeriod resolves the dashboard's period intent against
// the selected financial year. An open year clamps the elapsed window
// (month-to-date: month start..today; FY-to-date: FY start..today — never
// future dates); a closed year always resolves to the entire year.
func resolveDashboardPeriod(fy FinancialYearLite, presetRaw, today string) (Period, error) {
	fyStart, fyEnd := DateOnly(fy.StartDate), DateOnly(fy.EndDate)
	if fy.Status != "open" {
		return Period{Preset: PresetFY, DateRange: DateRange{From: fyStart, To: fyEnd}}, nil
	}
	switch presetRaw {
	case "", DashboardPresetMonth:
		from := monthStart(today)
		if from < fyStart {
			from = fyStart
		}
		return Period{Preset: PresetMonth, DateRange: DateRange{From: from, To: today}}, nil
	case DashboardPresetFY:
		to := today
		if to > fyEnd {
			to = fyEnd
		}
		return Period{Preset: PresetFY, DateRange: DateRange{From: fyStart, To: to}}, nil
	default:
		return Period{}, apperrors.New("PERIOD_INVALID", 400, apperrors.CategoryValidation,
			"The dashboard period must be \"month\" or \"fy\".")
	}
}

// parseDashboardView validates the business-activity view (default business).
func parseDashboardView(raw string) (string, error) {
	switch raw {
	case "":
		return DashboardViewBusiness, nil
	case DashboardViewBusiness, DashboardViewPayments:
		return raw, nil
	default:
		return "", apperrors.New("VIEW_INVALID", 400, apperrors.CategoryValidation,
			"The business activity view must be \"business\" or \"payments\".")
	}
}

// parseDashboardKind validates the payment-overview kind (default sales).
func parseDashboardKind(raw string) (string, error) {
	switch raw {
	case "":
		return DashboardKindSales, nil
	case DashboardKindSales, DashboardKindPurchases:
		return raw, nil
	default:
		return "", apperrors.New("KIND_INVALID", 400, apperrors.CategoryValidation,
			"The payment overview kind must be \"sales\" or \"purchases\".")
	}
}

// closingBasis reports the frozen-evidence basis of a closed year:
// "closing" (genuine record), "synthesized" (reconstructed record, shown
// as such) or "missing" (no record — historical figures unavailable,
// never zero-substituted).
func (s *Service) closingBasis(ctx context.Context, fyID string) (string, error) {
	var synthesized bool
	err := s.pool.QueryRow(ctx,
		`SELECT synthesized FROM public.financial_year_closings WHERE financial_year_id = $1::uuid`,
		fyID).Scan(&synthesized)
	if err != nil {
		if err.Error() == "no rows in result set" {
			return BasisMissing, nil
		}
		return "", apperrors.InternalError().WithCause(err)
	}
	if synthesized {
		return BasisSynthesized, nil
	}
	return BasisClosing, nil
}

// ── Section: summary (the four headline metric cards) ───────────────────────

// SummaryMetric is one activity headline: the period total, the actual
// device count and (current mode only) today's amount — null in
// historical mode, where "today" has no meaning.
type SummaryMetric struct {
	Total  float64  `json:"total"`
	Phones int      `json:"phones"`
	Today  *float64 `json:"today"`
}

// SummaryPosition is one outstanding position headline: amount, document
// count and the position basis. Historical basis "missing" reports null
// figures (data unavailable), never zero-substituted.
type SummaryPosition struct {
	Amount    *float64 `json:"amount"`
	Documents *int     `json:"documents"`
	Basis     string   `json:"basis"`
}

// DashboardSummaryData is the summary section response.
type DashboardSummaryData struct {
	DashboardContext
	Sales       SummaryMetric   `json:"sales"`
	Purchases   SummaryMetric   `json:"purchases"`
	Receivables SummaryPosition `json:"receivables"`
	Payables    SummaryPosition `json:"payables"`
}

// summarySalesSums / summaryPurchasesSums are the SQL scan shapes.
type summarySalesSums struct {
	total  float64
	phones int
	today  float64
}
type summaryPurchasesSums struct {
	total  float64
	phones int
	today  float64
}

// DashboardSummary serves the four headline cards: period sales and
// commercial purchases with actual device counts (+ today in current
// mode), and the outstanding receivable/payable positions — the current
// cross-FY as-at position for an open year, the frozen closing record for
// a historical year. Exactly the statements this section needs run.
func (s *Service) DashboardSummary(ctx context.Context, explicitFY, periodRaw string) (*DashboardSummaryData, error) {
	today := s.TodayISO()
	lite, fyCtx, _, err := s.resolveSurfaceFY(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	period, err := resolveDashboardPeriod(lite, periodRaw, today)
	if err != nil {
		return nil, err
	}
	isClosed := lite.Status != "open"
	data := &DashboardSummaryData{
		DashboardContext: DashboardContext{
			FY: fyCtx, Today: today, Period: period, ReadOnly: isClosed, SnapshotAt: dashboardSnapshotAt(),
		},
	}

	if !isClosed {
		var sales summarySalesSums
		var purch summaryPurchasesSums
		var outstanding outstandingPositionSums
		if err := s.runReadBatch(ctx, []*readStmt{
			outstandingPositionStmt(&outstanding),
			summarySalesStmt(lite.ID, period.From, period.To, today, &sales),
			summaryPurchasesStmt(lite.ID, period.From, period.To, today, &purch),
		}); err != nil {
			return nil, err
		}
		todaySales, todayPurch := sales.today, purch.today
		data.Sales = SummaryMetric{Total: sales.total, Phones: sales.phones, Today: &todaySales}
		data.Purchases = SummaryMetric{Total: purch.total, Phones: purch.phones, Today: &todayPurch}
		rec, recCount := outstanding.receivables, outstanding.receivableDocs
		pay, payCount := outstanding.payables, outstanding.payableDocs
		data.Receivables = SummaryPosition{Amount: &rec, Documents: &recCount, Basis: BasisCurrent}
		data.Payables = SummaryPosition{Amount: &pay, Documents: &payCount, Basis: BasisCurrent}
		return data, nil
	}

	// Historical year: the whole-FY activity totals (immutable) plus the
	// frozen closing positions. No today values exist in historical mode.
	basis, err := s.closingBasis(ctx, lite.ID)
	if err != nil {
		return nil, err
	}
	var sales summarySalesSums
	var purch summaryPurchasesSums
	var recAmount, payAmount float64
	var recCount, payCount int
	stmts := []*readStmt{
		summarySalesStmt(lite.ID, period.From, period.To, "", &sales),
		summaryPurchasesStmt(lite.ID, period.From, period.To, "", &purch),
	}
	if basis != BasisMissing {
		stmts = append(stmts,
			closingReceivablesStmt(lite.ID, &recAmount, &recCount),
			closingPayablesStmt(lite.ID, &payAmount, &payCount),
		)
	}
	if err := s.runReadBatch(ctx, stmts); err != nil {
		return nil, err
	}
	data.Sales = SummaryMetric{Total: sales.total, Phones: sales.phones}
	data.Purchases = SummaryMetric{Total: purch.total, Phones: purch.phones}
	if basis == BasisMissing {
		data.Receivables = SummaryPosition{Basis: BasisMissing}
		data.Payables = SummaryPosition{Basis: BasisMissing}
	} else {
		data.Receivables = SummaryPosition{Amount: &recAmount, Documents: &recCount, Basis: basis}
		data.Payables = SummaryPosition{Amount: &payAmount, Documents: &payCount, Basis: basis}
	}
	return data, nil
}

// ── Section: business_activity (the one graph card) ──────────────────────────

// ActivitySeries is one financial series of the business-activity graph:
// key, label, the authoritative period total and one value per bucket
// (zero-filled, chronological).
type ActivitySeries struct {
	Key    string    `json:"key"`
	Label  string    `json:"label"`
	Total  float64   `json:"total"`
	Values []float64 `json:"values"`
}

// BusinessActivityData is the business-activity section response: the
// selected view's two series over chronological, zero-filled buckets.
type BusinessActivityData struct {
	DashboardContext
	View        string           `json:"view"`
	Granularity string           `json:"granularity"` // daily | monthly
	BucketIDs   []string         `json:"bucketIds"`   // YYYY-MM-DD | YYYY-MM
	Points      []string         `json:"points"`      // display labels
	Series      []ActivitySeries `json:"series"`
}

// DashboardBusinessActivity serves the graph card's selected view. The
// business view computes only sales + purchases; the payments view
// computes only received + paid out (payment-date FY attribution). Daily
// buckets for month-to-date (≤31, elapsed only), monthly buckets for
// FY-to-date and historical years (≤12). Zero-filled in order; no future
// buckets; totals authoritative.
func (s *Service) DashboardBusinessActivity(ctx context.Context, explicitFY, periodRaw, viewRaw string) (*BusinessActivityData, error) {
	today := s.TodayISO()
	lite, fyCtx, _, err := s.resolveSurfaceFY(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	period, err := resolveDashboardPeriod(lite, periodRaw, today)
	if err != nil {
		return nil, err
	}
	view, err := parseDashboardView(viewRaw)
	if err != nil {
		return nil, err
	}
	isClosed := lite.Status != "open"
	monthly := !(period.Preset == PresetMonth && !isClosed)

	var arms []trendArm
	if view == DashboardViewBusiness {
		arms = []trendArm{trendSales, trendPurchases}
	} else {
		arms = []trendArm{trendPaymentsIn, trendPaymentsOut}
	}
	var buckets map[string]trendRow
	if err := s.runReadBatch(ctx, []*readStmt{
		financialTrendStmt(lite.ID, period.From, period.To, monthly, arms, &buckets),
	}); err != nil {
		return nil, err
	}

	ids := monthBucketIDs(period.DateRange)
	granularity := "monthly"
	if !monthly {
		ids = dayBucketIDs(period.DateRange)
		granularity = "daily"
	}
	points := make([]string, len(ids))
	for i, id := range ids {
		if monthly {
			points[i] = MonthLabel(id)
		} else {
			points[i] = dayLabel(id)
		}
	}

	var series []ActivitySeries
	addSeries := func(key, label string, values []float64) {
		total := 0.0
		for _, v := range values {
			total += v
		}
		series = append(series, ActivitySeries{Key: key, Label: label, Total: total, Values: values})
	}
	pick := func(get func(trendRow) float64) []float64 {
		out := make([]float64, len(ids))
		for i, id := range ids {
			out[i] = get(buckets[id])
		}
		return out
	}
	if view == DashboardViewBusiness {
		addSeries("sales", "Sales", pick(func(r trendRow) float64 { return r.sales }))
		addSeries("purchases", "Purchases", pick(func(r trendRow) float64 { return r.purchases }))
	} else {
		addSeries("received", "Received", pick(func(r trendRow) float64 { return r.paymentsIn }))
		addSeries("paid_out", "Paid out", pick(func(r trendRow) float64 { return r.paymentsOut }))
	}

	return &BusinessActivityData{
		DashboardContext: DashboardContext{
			FY: fyCtx, Today: today, Period: period, ReadOnly: isClosed, SnapshotAt: dashboardSnapshotAt(),
		},
		View:        view,
		Granularity: granularity,
		BucketIDs:   ids,
		Points:      points,
		Series:      series,
	}, nil
}

// monthBucketIDs / dayBucketIDs enumerate the period's bucket identifiers
// (chronological, inclusive; daily guarded like the purchase trend).
func monthBucketIDs(r DateRange) []string { return MonthsInRange(r) }

func dayBucketIDs(r DateRange) []string {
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
	return days
}

// ── Section: payment_overview (settlement of the period's invoices) ─────────

// PaymentOverviewCounts classifies the invoice population by canonical
// settlement state. Zero-payable documents (fully covered by trade-in
// credit, etc.) count under paid — they require no monetary payment —
// and are reported separately so counts reconcile visibly.
type PaymentOverviewCounts struct {
	Total       int `json:"total"`
	Paid        int `json:"paid"`
	Partial     int `json:"partial"`
	Unpaid      int `json:"unpaid"`
	ZeroPayable int `json:"zeroPayable"`
}

// PaymentOverviewData is the payment-overview section response: the
// amount-based settlement of the period's invoice population. The
// percentage is amount-based (paid / payable × 100) and null when no
// payable amount exists; basis "missing" reports null figures.
type PaymentOverviewData struct {
	DashboardContext
	Kind              string                `json:"kind"`
	Basis             string                `json:"basis"`
	TotalPayable      *float64              `json:"totalPayable"`
	PaidAmount        *float64              `json:"paidAmount"`
	OutstandingAmount *float64              `json:"outstandingAmount"`
	PaidPercentage    *float64              `json:"paidPercentage"`
	InvoiceCounts     PaymentOverviewCounts `json:"invoiceCounts"`
	State             string                `json:"state"`
}

// settlementSums is the settlement aggregate scan shape (one population,
// one scan: counts + monetary totals).
type settlementSums struct {
	counts      PaymentOverviewCounts
	payable     float64
	paidAmount  float64
	outstanding float64
}

// classifySettlement derives the semantic state and the amount-based
// percentage from the exact aggregates. A zero denominator never
// fabricates a percentage; a tiny outstanding amount is never labeled
// fully settled; invalid reconciliation is reported, not clamped.
func classifySettlement(sums settlementSums) (state string, pct *float64) {
	if sums.counts.Total == 0 {
		return "empty", nil
	}
	if sums.payable == 0 {
		return "no_payment_required", nil
	}
	value := sums.paidAmount / sums.payable * 100
	value = math.Round(value*100) / 100
	if math.Abs(sums.paidAmount+sums.outstanding-sums.payable) > 0.01 {
		return "inconsistent", &value
	}
	if sums.outstanding > 0 {
		if sums.paidAmount == 0 {
			return "unpaid", &value
		}
		return "partial", &value
	}
	return "paid", &value
}

// DashboardPaymentOverview serves the settlement card. Current basis: the
// live settlement of the period's invoice population (sales, or
// commercial purchases with virtual acquisition bills excluded).
// Historical basis: settlement frozen at close — the closed year's
// authoritative invoice amounts against its closing records (never the
// live balances, which later cross-year payments have legally changed).
func (s *Service) DashboardPaymentOverview(ctx context.Context, explicitFY, periodRaw, kindRaw string) (*PaymentOverviewData, error) {
	today := s.TodayISO()
	lite, fyCtx, _, err := s.resolveSurfaceFY(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	period, err := resolveDashboardPeriod(lite, periodRaw, today)
	if err != nil {
		return nil, err
	}
	kind, err := parseDashboardKind(kindRaw)
	if err != nil {
		return nil, err
	}
	isClosed := lite.Status != "open"

	data := &PaymentOverviewData{
		DashboardContext: DashboardContext{
			FY: fyCtx, Today: today, Period: period, ReadOnly: isClosed, SnapshotAt: dashboardSnapshotAt(),
		},
		Kind:  kind,
		Basis: BasisCurrent,
	}

	var sums settlementSums
	if !isClosed {
		var stmt *readStmt
		if kind == DashboardKindSales {
			stmt = invoiceSettlementSalesStmt(lite.ID, period.From, period.To, &sums)
		} else {
			stmt = invoiceSettlementPurchasesStmt(lite.ID, period.From, period.To, &sums)
		}
		if err := s.runReadBatch(ctx, []*readStmt{stmt}); err != nil {
			return nil, err
		}
	} else {
		basis, err := s.closingBasis(ctx, lite.ID)
		if err != nil {
			return nil, err
		}
		data.Basis = basis
		if basis == BasisMissing {
			data.State = "unavailable"
			return data, nil
		}
		var stmt *readStmt
		if kind == DashboardKindSales {
			stmt = closingSettlementSalesStmt(lite.ID, &sums)
		} else {
			stmt = closingSettlementPurchasesStmt(lite.ID, &sums)
		}
		if err := s.runReadBatch(ctx, []*readStmt{stmt}); err != nil {
			return nil, err
		}
	}

	state, pct := classifySettlement(sums)
	payable, paid, outstanding := sums.payable, sums.paidAmount, sums.outstanding
	data.TotalPayable = &payable
	data.PaidAmount = &paid
	data.OutstandingAmount = &outstanding
	data.PaidPercentage = pct
	data.InvoiceCounts = sums.counts
	data.State = state
	return data, nil
}

// ── Section: stock ───────────────────────────────────────────────────────────

// StockOverviewData is the stock section response: the mobile-retail
// stock position — units, regular/trade-in composition, cost value and,
// where evidence exists, the listed selling value and potential margin.
// Historical basis reads the frozen closing inventory snapshot only; the
// closing snapshot carries no selling prices, so those figures are null
// (unavailable) rather than substituted from present-day prices.
type StockOverviewData struct {
	DashboardContext
	Basis           string   `json:"basis"`
	TotalUnits      *int     `json:"totalUnits"`
	RegularUnits    *int     `json:"regularUnits"`
	TradeInUnits    *int     `json:"tradeInUnits"`
	CostValue       *float64 `json:"costValue"`
	SellingValue    *float64 `json:"sellingValue"`
	PotentialMargin *float64 `json:"potentialMargin"`
	RegularShare    *float64 `json:"regularShare"`
	TradeInShare    *float64 `json:"tradeInShare"`
}

// DashboardStock serves the stock card. Current basis: one scan folds the
// global in-stock set into units, source composition, cost value and
// listed selling value (potential margin = selling − cost). Historical
// basis: the frozen closing inventory snapshot (count, composition,
// recorded value); missing closing evidence reports null figures.
func (s *Service) DashboardStock(ctx context.Context, explicitFY string) (*StockOverviewData, error) {
	today := s.TodayISO()
	lite, fyCtx, _, err := s.resolveSurfaceFY(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	isClosed := lite.Status != "open"
	fyBounds := Period{Preset: PresetFY, DateRange: DateRange{From: DateOnly(lite.StartDate), To: DateOnly(lite.EndDate)}}
	data := &StockOverviewData{
		DashboardContext: DashboardContext{
			FY: fyCtx, Today: today, Period: fyBounds, ReadOnly: isClosed, SnapshotAt: dashboardSnapshotAt(),
		},
	}

	if !isClosed {
		var stock stockSectionSums
		if err := s.runReadBatch(ctx, []*readStmt{stockSectionStmt(&stock)}); err != nil {
			return nil, err
		}
		data.Basis = BasisCurrent
		units, regular, tradeIn := stock.units, stock.regularUnits, stock.tradeInUnits
		cost, selling := stock.costValue, stock.sellingValue
		margin := selling - cost
		data.TotalUnits = &units
		data.RegularUnits = &regular
		data.TradeInUnits = &tradeIn
		data.CostValue = &cost
		data.SellingValue = &selling
		data.PotentialMargin = &margin
		if stock.units > 0 {
			regularShare := math.Round(float64(stock.regularUnits)/float64(stock.units)*10000) / 100
			tradeShare := math.Round(float64(stock.tradeInUnits)/float64(stock.units)*10000) / 100
			data.RegularShare = &regularShare
			data.TradeInShare = &tradeShare
		}
		return data, nil
	}

	basis, err := s.closingBasis(ctx, lite.ID)
	if err != nil {
		return nil, err
	}
	data.Basis = basis
	if basis == BasisMissing {
		return data, nil
	}
	var stock closingStockSums
	if err := s.runReadBatch(ctx, []*readStmt{closingStockStmt(lite.ID, &stock)}); err != nil {
		return nil, err
	}
	units, regular, tradeIn := stock.units, stock.regularUnits, stock.tradeInUnits
	value := stock.value
	data.TotalUnits = &units
	data.RegularUnits = &regular
	data.TradeInUnits = &tradeIn
	data.CostValue = &value
	if stock.units > 0 {
		regularShare := math.Round(float64(stock.regularUnits)/float64(stock.units)*10000) / 100
		tradeShare := math.Round(float64(stock.tradeInUnits)/float64(stock.units)*10000) / 100
		data.RegularShare = &regularShare
		data.TradeInShare = &tradeShare
	}
	return data, nil
}

// ── Section: recent_activity ────────────────────────────────────────────────

// DashboardActivityRecord is one recent-activity record: a stable record
// identifier, the document/party identity, amount, business date, the
// document status (cancelled documents are distinguished, never presented
// as normal completed transactions) and the device quantity where
// applicable (never fabricated for payments).
type DashboardActivityRecord struct {
	RecordID   string  `json:"recordId"`
	Kind       string  `json:"kind"`
	BillNumber *string `json:"billNumber"`
	PartyName  *string `json:"partyName"`
	Amount     float64 `json:"amount"`
	Date       string  `json:"date"`
	Status     *string `json:"status"`
	Devices    *int    `json:"devices"`
}

// RecentActivityData is the recent-activity section response.
type RecentActivityData struct {
	DashboardContext
	Records []DashboardActivityRecord `json:"records"`
}

// RecentActivityLimit is how many events the preview shows.
const RecentActivityLimit = 5

// DashboardRecentActivity serves the bounded activity preview: the latest
// business events of the selected financial year (its own scope,
// independent of the activity-period filter), ordered and limited in
// PostgreSQL with a deterministic tie-breaker. Virtual acquisition bills
// are excluded from ordinary commercial purchase activity; cancelled
// documents are distinguished by status; cross-year payments settling
// older invoices appear under their own payment-date year.
func (s *Service) DashboardRecentActivity(ctx context.Context, explicitFY string) (*RecentActivityData, error) {
	today := s.TodayISO()
	lite, fyCtx, _, err := s.resolveSurfaceFY(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	isClosed := lite.Status != "open"
	fyBounds := Period{Preset: PresetFY, DateRange: DateRange{From: DateOnly(lite.StartDate), To: DateOnly(lite.EndDate)}}

	var records []DashboardActivityRecord
	if err := s.runReadBatch(ctx, []*readStmt{
		recentActivityStmt(lite.ID, RecentActivityLimit, &records),
	}); err != nil {
		return nil, err
	}
	return &RecentActivityData{
		DashboardContext: DashboardContext{
			FY: fyCtx, Today: today, Period: fyBounds, ReadOnly: isClosed, SnapshotAt: dashboardSnapshotAt(),
		},
		Records: records,
	}, nil
}
