// TEMPORARY parity oracle (REARCH-3, mandate §39): the retired
// fold-based assemblies vs the new purpose-built SQL reads, compared
// over the live TEST baseline. This file is the development oracle
// while the fold exists; it is DELETED together with the fold (and the
// workspace RPC) at the end of the rearchitecture — it is test-only
// and never production code.
//
// Comparison rules:
//   - Numbers use a relative tolerance (1e-9): SQL sums are
//     decimal-exact while the retired Go folds accumulated float64s in
//     payload order (order-dependent ulps) — see queries.go.
//   - Ordering that the retired fold left unspecified (item-name
//     aggregation within an invoice) is compared set-wise by splitting
//     the joined string on ', '.
//   - DOCUMENTED INTENTIONAL DIVERGENCE — the monthly trend: the retired
//     MonthlyTrend bucketed rows by MONTH MEMBERSHIP in the range's
//     month set (a partial-month window like Jun 28..Aug 14 leaked the
//     whole calendar months at its edges); the new SQL applies the exact
//     resolved bounds per row (the mandate's governing query principle).
//     Aligned windows (whole months) compare strictly; partial windows
//     assert the subset relationship with exact equality on every fully
//     covered month. Every other surface compares strictly everywhere.
//   - Register parity: the new paginated endpoints are walked to
//     exhaustion (cursor loop) and the concatenated pages are compared
//     with the oracle's full register (order + content).
package analytics

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sort"
	"strings"
	"testing"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/clock"
)

// oracleState is the retired loadWorkspace's composed state (fold +
// outstanding + closing + positions), rebuilt through the old RPC.
type oracleState struct {
	fold        *Fold
	outstanding OutstandingDataset
	closing     *ClosingSnapshot
	isReadOnly  bool
	positions   Positions
	fyLite      *FinancialYearLite
	fyEndValue  string
	fyCtx       financialyear.FYContext
}

// oracleLoad reproduces the retired loadWorkspace(fy, today).
func oracleLoad(ctx context.Context, q db, fyID string) (oracleState, error) {
	var st oracleState
	p, err := loadWorkspacePayload(ctx, q, fyID)
	if err != nil {
		return st, err
	}
	if p.FY == nil {
		return st, errNoFY
	}
	fold := p.fold(fyID)
	st.fold = &fold
	st.outstanding = p.outstanding()
	st.isReadOnly = p.FY.Status == "closed"
	if st.isReadOnly {
		closing, err := LoadClosingSnapshot(ctx, q, fyID)
		if err != nil {
			return st, err
		}
		st.closing = closing
		if closing != nil {
			st.positions = Positions{
				Receivables:    closing.Header.TotalReceivables,
				Payables:       closing.Header.TotalPayables,
				InventoryUnits: closing.Header.ClosingInventoryCount,
				InventoryValue: closing.Header.ClosingInventoryValue,
			}
		}
	} else {
		valuation := InventoryValuationFn(fold.Inventory)
		st.positions = Positions{
			Receivables:    st.outstanding.ReceivablesTotal,
			Payables:       st.outstanding.PayablesTotal,
			InventoryUnits: valuation.Units,
			InventoryValue: valuation.CostValue,
		}
	}
	return st, nil
}

var errNoFY = &oracleError{}

type oracleError struct{}

func (*oracleError) Error() string { return "oracle: fy not found" }

// ── The retired helpers (copied verbatim from the retired service.go) ────────

func partyNameOf(fold *Fold, partyID string) *string {
	for _, p := range fold.Parties {
		if p.ID == partyID {
			return &p.Name
		}
	}
	return nil
}

func displayName(name *string) string {
	if name == nil {
		return "—"
	}
	return *name
}

func billOrDefault(bill *string, fallback string) string {
	if bill == nil {
		return fallback
	}
	return *bill
}

// paymentMethodLabel (the retired REGISTER rule): mode name; else Cash
// for a cash account; else the bank name; else '—'.
func paymentMethodLabel(modeName *string, bankIsCash *bool, bankName *string) string {
	if modeName != nil {
		return *modeName
	}
	if bankIsCash != nil && *bankIsCash {
		return "Cash"
	}
	if bankName != nil {
		return *bankName
	}
	return "—"
}

// ── The retired tab assemblies (copied from the retired service.go) ──────────

func oracleOverview(st oracleState, today string, period Period) *OverviewResponse {
	resp := &OverviewResponse{FY: st.fyCtx, Period: period, Today: today, ReadOnly: st.isReadOnly, Positions: st.positions}
	resp.Kpis = OverviewKpisFn(st.fold, period.DateRange, OverviewPositions{
		Receivables:    st.positions.Receivables,
		Payables:       st.positions.Payables,
		InventoryValue: st.positions.InventoryValue,
	})
	resp.Trend = MonthlyTrend(st.fold.Sales, st.fold.Purchases, st.fold.PaymentsIn, st.fold.PaymentsOut, period.DateRange)
	resp.TopProducts = TopProducts(st.fold.SaleItems, st.fold.Sales, period.DateRange, 5)
	resp.TopCustomers = TopCustomers(st.fold.Sales, period.DateRange, 5)
	return resp
}

func oracleSalesRegister(fold *Fold, r DateRange) []SalesRegisterRow {
	itemsPerSale := map[string]int{}
	for _, item := range fold.SaleItems {
		itemsPerSale[item.SaleID]++
	}
	namesPerSale := map[string][]string{}
	for _, item := range fold.SaleItems {
		if item.Inventory == nil {
			continue
		}
		name := strings.TrimSpace(item.Inventory.Brand + " " + item.Inventory.Model)
		if name == "" {
			continue
		}
		namesPerSale[item.SaleID] = append(namesPerSale[item.SaleID], name)
	}
	register := make([]SalesRegisterRow, 0, len(fold.Sales))
	for _, sal := range ActiveSalesInRange(fold.Sales, r) {
		names := namesPerSale[sal.ID]
		itemName := "—"
		if len(names) > 0 {
			itemName = strings.Join(names, ", ")
		}
		customer := "—"
		if sal.PartyName != nil {
			customer = *sal.PartyName
		}
		state := StateUnpaid
		switch {
		case sal.Due <= 0:
			state = StatePaid
		case sal.Paid > 0:
			state = StatePartial
		}
		register = append(register, SalesRegisterRow{
			ID: sal.ID, Date: DateOnly(sal.Date), BillNumber: sal.BillNumber,
			ItemName: itemName, Customer: customer, Items: itemsPerSale[sal.ID],
			Total: sal.FinalTotal, Paid: sal.Paid, Due: sal.Due, State: string(state),
		})
	}
	sort.SliceStable(register, func(i, j int) bool {
		if register[i].Date != register[j].Date {
			return register[i].Date > register[j].Date
		}
		return register[i].BillNumber > register[j].BillNumber
	})
	return register
}

func oracleSales(st oracleState, today string, period Period) (*SalesResponse, []SalesRegisterRow) {
	fold := st.fold
	resp := &SalesResponse{FY: st.fyCtx, Period: period, Today: today, ReadOnly: st.isReadOnly}
	resp.Metrics = SalesMetricsFn(fold.Sales, period.DateRange)
	resp.Trend = MonthlyTrend(fold.Sales, fold.Purchases, fold.PaymentsIn, fold.PaymentsOut, period.DateRange)
	resp.States = PaymentStateBreakdown(fold.Sales, period.DateRange)
	resp.TopProducts = TopProducts(fold.SaleItems, fold.Sales, period.DateRange, 5)
	resp.TopCustomers = TopCustomers(fold.Sales, period.DateRange, 5)
	resp.TradeIns = TradeInMetricsFn(fold.TradeIns, fold.Sales, period.DateRange)
	resp.Composition = StockCompositionFn(fold.Inventory)
	return resp, oracleSalesRegister(fold, period.DateRange)
}

func oracleMoneyRegister(fold *Fold, r DateRange) []MoneyRegisterRow {
	register := make([]MoneyRegisterRow, 0, len(fold.PaymentsIn)+len(fold.PaymentsOut))
	for _, p := range fold.PaymentsIn {
		if !DateInRange(p.Date, r) {
			continue
		}
		register = append(register, MoneyRegisterRow{
			ID: "in-" + p.ID, Date: DateOnly(p.Date), Direction: "in",
			Party:    displayName(p.PartyName),
			Document: billOrDefault(p.SaleBillNumber, "Unlinked"),
			Method:   paymentMethodLabel(p.ModeName, p.BankIsCash, p.BankName),
			Account:  displayName(p.BankName),
			Amount:   p.Amount,
		})
	}
	for _, p := range fold.PaymentsOut {
		if !DateInRange(p.Date, r) {
			continue
		}
		register = append(register, MoneyRegisterRow{
			ID: "out-" + p.ID, Date: DateOnly(p.Date), Direction: "out",
			Party:    displayName(p.PartyName),
			Document: billOrDefault(p.PurchaseBillNumber, "Unlinked"),
			Method:   paymentMethodLabel(p.ModeName, p.BankIsCash, p.BankName),
			Account:  displayName(p.BankName),
			Amount:   p.Amount,
		})
	}
	sort.SliceStable(register, func(i, j int) bool {
		if register[i].Date != register[j].Date {
			return register[i].Date > register[j].Date
		}
		return register[i].ID < register[j].ID
	})
	return register
}

func oracleMoney(st oracleState, today string, period Period) (*MoneyResponse, []MoneyRegisterRow) {
	fold := st.fold
	isClosed := st.isReadOnly
	ageReference := today
	if isClosed {
		ageReference = DateOnly(st.foldEnd())
	}

	receivableRows := make([]OutstandingLikeRow, 0, len(st.outstanding.Receivables))
	if isClosed {
		if st.closing != nil {
			for _, r := range st.closing.Receivables {
				receivableRows = append(receivableRows, OutstandingLikeRow{
					AgeingRow: AgeingRow{Date: DateOnly(r.SaleDate), Due: r.Amount, Status: "active"},
					PartyID:   r.PartyID,
					PartyName: partyNameOf(fold, r.PartyID),
				})
			}
		}
	} else {
		for _, r := range st.outstanding.Receivables {
			receivableRows = append(receivableRows, OutstandingLikeRow{
				AgeingRow: AgeingRow{Date: DateOnly(r.Date), Due: r.Due, Status: "active"},
				PartyID:   r.PartyID,
				PartyName: r.PartyName,
			})
		}
	}

	resp := &MoneyResponse{
		FY:           st.fyCtx,
		Period:       period,
		Today:        today,
		ReadOnly:     isClosed,
		Positions:    st.positions,
		AgeReference: ageReference,
		Receivables:  st.positions.Receivables,
		Payables:     st.positions.Payables,
	}
	resp.Flows = MoneyMetricsFn(fold.PaymentsIn, fold.PaymentsOut, period.DateRange)
	resp.Trend = MonthlyTrend(fold.Sales, fold.Purchases, fold.PaymentsIn, fold.PaymentsOut, period.DateRange)
	resp.Methods = PaymentMethodBreakdown(fold.PaymentsIn, fold.PaymentsOut, period.DateRange)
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
			PartyID: c.PartyID, Name: c.Name, Due: c.Due,
			InvoiceCount: c.InvoiceCount, Oldest: oldest, AgeDays: ageDays,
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
	sources := make([]payableSource, 0, len(st.outstanding.Payables))
	if isClosed {
		if st.closing != nil {
			for _, r := range st.closing.Payables {
				party := "—"
				if name := partyNameOf(fold, r.PartyID); name != nil {
					party = *name
				}
				sources = append(sources, payableSource{
					key: r.PurchaseID, billNumber: r.BillNumber, party: party,
					due: r.Amount, date: DateOnly(r.PurchaseDate),
				})
			}
		}
	} else {
		for _, r := range st.outstanding.Payables {
			party := "—"
			if r.PartyName != nil {
				party = *r.PartyName
			}
			sources = append(sources, payableSource{
				key: r.PurchaseID, billNumber: r.BillNumber, party: party,
				due: r.Due, date: DateOnly(r.Date),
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
	return resp, oracleMoneyRegister(fold, period.DateRange)
}

// foldEnd returns the FY end date (the closed-year age reference).
func (st oracleState) foldEnd() string {
	return st.fyEndValue
}

// foldFY returns the FY row the retired workspace carried.
func (st oracleState) foldFY() *FinancialYearLite {
	return st.fyLite
}

func oracleInventoryRegister(fold *Fold, today string) []InventoryRegisterRow {
	stock := InStockItems(fold.Inventory)
	register := make([]InventoryRegisterRow, 0, len(stock))
	for _, i := range stock {
		register = append(register, InventoryRegisterRow{
			ID: i.ID, Brand: i.Brand, Model: i.Model, IMEI: i.IMEI, Source: i.Source,
			Acquired: DateOnly(AcquisitionTimestamp(i)),
			AgeDays:  InventoryAge(i, today),
			Cost:     i.PurchasePrice, Selling: i.BaseSellingPrice,
		})
	}
	sort.SliceStable(register, func(i, j int) bool {
		if register[i].AgeDays != register[j].AgeDays {
			return register[i].AgeDays > register[j].AgeDays
		}
		return register[i].Brand < register[j].Brand
	})
	return register
}

func oracleInventory(st oracleState, today string, period Period) (*InventoryResponse, []InventoryRegisterRow) {
	fold := st.fold
	resp := &InventoryResponse{FY: st.fyCtx, Period: period, Today: today}
	resp.Valuation = InventoryValuationFn(fold.Inventory)
	resp.Composition = StockCompositionFn(fold.Inventory)
	resp.Ageing = InventoryAgeingFn(fold.Inventory, today)
	resp.Brands = BrandDistributionFn(fold.Inventory)

	stock := InStockItems(fold.Inventory)
	acquiredCost := 0.0
	for _, i := range stock {
		if DateInRange(DateOnly(AcquisitionTimestamp(i)), period.DateRange) {
			resp.AcquiredInPeriod++
			acquiredCost += i.PurchasePrice
		}
	}
	resp.AcquiredCost = acquiredCost
	return resp, oracleInventoryRegister(fold, today)
}

func oraclePurchaseRegister(fold *Fold, r DateRange) []PurchaseRegisterRow {
	namesPerPurchase := map[string][]string{}
	for _, item := range fold.PurchaseItems {
		if item.Inventory == nil {
			continue
		}
		name := strings.TrimSpace(item.Inventory.Brand + " " + item.Inventory.Model)
		if name == "" {
			continue
		}
		namesPerPurchase[item.PurchaseID] = append(namesPerPurchase[item.PurchaseID], name)
	}
	register := make([]PurchaseRegisterRow, 0, len(fold.Purchases))
	for _, p := range RealPurchasesInRange(fold.Purchases, r) {
		names := namesPerPurchase[p.ID]
		itemName := "—"
		if len(names) > 0 {
			itemName = strings.Join(names, ", ")
		}
		supplier := "—"
		if p.PartyName != nil {
			supplier = *p.PartyName
		}
		state := StateUnpaid
		switch {
		case p.Due <= 0:
			state = StatePaid
		case p.Paid > 0:
			state = StatePartial
		}
		register = append(register, PurchaseRegisterRow{
			ID: p.ID, Date: DateOnly(p.Date), BillNumber: p.BillNumber,
			Supplier: supplier, ItemName: itemName,
			Total: p.Total, Paid: p.Paid, Balance: p.Due, State: string(state),
		})
	}
	sort.SliceStable(register, func(i, j int) bool {
		if register[i].Date != register[j].Date {
			return register[i].Date > register[j].Date
		}
		return register[i].BillNumber > register[j].BillNumber
	})
	return register
}

func oraclePurchase(st oracleState, today string, period Period) (*PurchaseResponse, []PurchaseRegisterRow) {
	resp := &PurchaseResponse{FY: st.fyCtx, Period: period, Today: today, ReadOnly: st.isReadOnly}
	resp.Metrics = PurchasesMetricsFn(st.fold.Purchases, period.DateRange)
	resp.Trend = PurchaseTrend(st.fold.Purchases, period.DateRange)
	return resp, oraclePurchaseRegister(st.fold, period.DateRange)
}

// oracleDashboardData is the retired DeriveDashboard, copied verbatim
// from the retired dashboard.go.
func oracleDashboardData(fold *Fold, outstanding *OutstandingDataset, closing *ClosingSnapshot, isClosedYear bool, today string) DashboardData {
	todayRange := DateRange{From: today, To: today}
	thisMonthRange := DateRange{From: today[0:7] + "-01", To: MonthEnd(today)}

	salesToday := SalesMetricsFn(fold.Sales, todayRange)
	salesThisMonth := SalesMetricsFn(fold.Sales, thisMonthRange)
	purchasesToday := PurchasesMetricsFn(fold.Purchases, todayRange)
	purchasesThisMonth := PurchasesMetricsFn(fold.Purchases, thisMonthRange)
	valuation := InventoryValuationFn(fold.Inventory)

	totalDuesToReceive := outstanding.ReceivablesTotal
	totalPayables := outstanding.PayablesTotal
	if isClosedYear {
		totalDuesToReceive = 0
		totalPayables = 0
		if closing != nil {
			totalDuesToReceive = closing.Header.TotalReceivables
			totalPayables = closing.Header.TotalPayables
		}
	}

	type raw struct {
		kind      string
		bill      *string
		party     *string
		amount    float64
		date      string
		createdAt string
	}
	events := make([]raw, 0, len(fold.Sales)+len(fold.Purchases)+len(fold.PaymentsIn)+len(fold.PaymentsOut))
	for _, s := range fold.Sales {
		events = append(events, raw{"sale", &s.BillNumber, s.PartyName, s.FinalTotal, s.Date, s.CreatedAt})
	}
	for _, p := range fold.Purchases {
		events = append(events, raw{"purchase", &p.BillNumber, p.PartyName, p.Total, p.Date, p.CreatedAt})
	}
	for _, p := range fold.PaymentsIn {
		events = append(events, raw{"payment_in", nil, p.PartyName, p.Amount, p.Date, p.CreatedAt})
	}
	for _, p := range fold.PaymentsOut {
		events = append(events, raw{"payment_out", nil, p.PartyName, p.Amount, p.Date, p.CreatedAt})
	}
	sort.SliceStable(events, func(i, j int) bool {
		if events[i].date != events[j].date {
			return events[i].date > events[j].date
		}
		if events[i].createdAt != events[j].createdAt {
			return events[i].createdAt > events[j].createdAt
		}
		return false
	})
	if len(events) > RecentActivityLimit {
		events = events[:RecentActivityLimit]
	}

	activity := make([]DashboardActivity, 0, len(events))
	for _, e := range events {
		var billNumber *string
		if e.bill != nil {
			value := *e.bill
			billNumber = &value
		}
		var partyName *string
		if e.party != nil {
			value := *e.party
			partyName = &value
		}
		activity = append(activity, DashboardActivity{
			Kind: e.kind, BillNumber: billNumber, PartyName: partyName,
			Amount: e.amount, Date: DateOnly(e.date),
		})
	}

	return DashboardData{
		Metrics: DashboardMetrics{
			InStockCount:           valuation.Units,
			TotalStockValue:        valuation.CostValue,
			TotalStockSellingValue: valuation.SellingValue,
			StockPotentialMargin:   valuation.PotentialMargin,
			TodaySales:             salesToday.TotalSales,
			ThisMonthSales:         salesThisMonth.TotalSales,
			TodayPurchases:         purchasesToday.TotalPurchases,
			ThisMonthPurchases:     purchasesThisMonth.TotalPurchases,
			TotalDuesToReceive:     totalDuesToReceive,
			TotalPayables:          totalPayables,
		},
		RecentActivity: activity,
	}
}

// ── Tolerant deep comparison ─────────────────────────────────────────────────

func toComparable(v any) any {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	var out any
	if err := json.Unmarshal(b, &out); err != nil {
		panic(err)
	}
	return out
}

// assertParity walks two JSON-normalized values: numbers compare with a
// relative tolerance; everything else compares exactly. The ItemName
// fields (joined lists whose within-invoice order the retired fold left
// unspecified) compare set-wise.
func assertParity(t *testing.T, path string, old, new any) {
	t.Helper()
	compareWalk(t, path, toComparable(old), toComparable(new))
}

func compareWalk(t *testing.T, path string, a, b any) {
	t.Helper()
	switch av := a.(type) {
	case map[string]any:
		bv, ok := b.(map[string]any)
		if !ok {
			t.Fatalf("parity %s: type mismatch old=%T(%v) new=%T(%v)", path, a, a, b, b)
			return
		}
		if len(av) != len(bv) {
			t.Fatalf("parity %s: field count old=%d new=%d (%v vs %v)", path, len(av), len(bv), a, b)
		}
		for k, v := range av {
			nv, ok := bv[k]
			if !ok {
				t.Fatalf("parity %s: missing new field %q", path, k)
			}
			compareWalk(t, path+"."+k, v, nv)
		}
	case []any:
		bv, ok := b.([]any)
		if !ok {
			t.Fatalf("parity %s: type mismatch old=%T new=%T", path, a, b)
			return
		}
		if len(av) != len(bv) {
			t.Fatalf("parity %s: length old=%d new=%d (%v vs %v)", path, len(av), len(bv), a, b)
		}
		for i := range av {
			compareWalk(t, fmt.Sprintf("%s[%d]", path, i), av[i], bv[i])
		}
	case float64:
		bf, ok := b.(float64)
		if !ok {
			t.Fatalf("parity %s: type mismatch old=%T new=%T", path, a, b)
			return
		}
		if math.Abs(av-bf) > 1e-9 && math.Abs(av-bf) > 1e-9*math.Max(math.Abs(av), math.Abs(bf)) {
			t.Fatalf("parity %s: number old=%v new=%v", path, av, bf)
		}
	case string:
		bs, ok := b.(string)
		if !ok {
			t.Fatalf("parity %s: type mismatch old=%T new=%T", path, a, b)
			return
		}
		if strings.HasPrefix(path, ".itemName") || strings.HasSuffix(path, ".itemName") || strings.Contains(path, "ItemName") {
			// The within-invoice join order was unspecified in the retired
			// fold — compare the name sets.
			oldSet := strings.Split(av, ", ")
			newSet := strings.Split(bs, ", ")
			sort.Strings(oldSet)
			sort.Strings(newSet)
			if strings.Join(oldSet, "|") != strings.Join(newSet, "|") {
				t.Fatalf("parity %s: item names old=%q new=%q", path, av, bs)
			}
			return
		}
		if av != bs {
			t.Fatalf("parity %s: string old=%q new=%q", path, av, bs)
		}
	case nil:
		if b != nil {
			t.Fatalf("parity %s: old=nil new=%v", path, b)
		}
	case bool:
		bb, ok := b.(bool)
		if !ok || av != bb {
			t.Fatalf("parity %s: bool old=%v new=%v", path, a, b)
		}
	default:
		t.Fatalf("parity %s: unhandled type %T", path, a)
	}
}

// ── The parity test ──────────────────────────────────────────────────────────

func TestOldVsNewParity(t *testing.T) {
	pool := connectAnalyticsPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	today := svc.TodayISO()

	type surfaceCase struct {
		name             string
		fy               string
		preset, from, to string
	}
	cases := []surfaceCase{
		{"open-fy", "2026-04-01", "fy", "", ""},
		{"open-month", "2026-04-01", "month", "", ""},
		{"open-custom", "2026-04-01", "custom", "2026-06-28", "2026-08-14"},
		{"open-custom-one-day", "2026-04-01", "custom", "2026-08-14", "2026-08-14"},
		{"closed-fy", "2025-04-01", "fy", "", ""},
		{"closed-custom-empty", "2025-04-01", "custom", "2026-06-28", "2026-08-14"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			fy := mustAnalyticsFY(t, pool, tc.fy)

			// The oracle state through the OLD RPC.
			st, err := oracleLoad(ctx, pool, fy)
			if err != nil {
				t.Fatal(err)
			}
			// The FY row + end date for the oracle's period resolution and
			// the closed-year age reference.
			var fyEnd string
			if err := pool.QueryRow(ctx, `SELECT end_date::text FROM public.financial_years WHERE id=$1`, fy).Scan(&fyEnd); err != nil {
				t.Fatal(err)
			}
			st.fyEndValue = DateOnly(fyEnd)
			st.fyLite = &FinancialYearLite{}
			if err := pool.QueryRow(ctx, `SELECT id, start_date::text, end_date::text, status FROM public.financial_years WHERE id=$1`, fy).
				Scan(&st.fyLite.ID, &st.fyLite.StartDate, &st.fyLite.EndDate, &st.fyLite.Status); err != nil {
				t.Fatal(err)
			}
			st.fyCtx = financialyear.FYContext{
				ID:        st.fyLite.ID,
				StartDate: st.fyLite.StartDate,
				EndDate:   st.fyLite.EndDate,
				Status:    st.fyLite.Status,
				ReadOnly:  st.fyLite.Status != "open",
				Explicit:  true,
				Label:     fyLabelFromLite(*st.fyLite),
			}

			// The shared period resolution (the same validator the new
			// service uses; the retired fold path used the same ResolvePeriod).
			period, err := svc.resolveRequestPeriod(*st.foldFY(), tc.preset, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}

			// Overview.
			oldOverview := oracleOverview(st, today, period)
			newOverview, err := svc.Overview(ctx, fy, tc.preset, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}
			assertTrendParity(t, "overview", period.DateRange, oldOverview.Trend, newOverview.Trend)
			oldOverview.Trend, newOverview.Trend = nil, nil
			assertParity(t, "overview", oldOverview, newOverview)

			// Sales + register.
			oldSales, oldSalesRegister := oracleSales(st, today, period)
			newSales, err := svc.Sales(ctx, fy, tc.preset, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}
			assertTrendParity(t, "sales", period.DateRange, oldSales.Trend, newSales.Trend)
			oldSales.Trend, newSales.Trend = nil, nil
			assertParity(t, "sales", oldSales, newSales)
			newSalesRegister := walkSalesRegister(t, func(cursor string, limit int) (*SalesRegisterPage, error) {
				return svc.SalesRegister(ctx, fy, tc.preset, tc.from, tc.to, cursor, limit)
			})
			assertParity(t, "sales register", oldSalesRegister, newSalesRegister)

			// Money + register.
			oldMoney, oldMoneyRegister := oracleMoney(st, today, period)
			newMoney, err := svc.Money(ctx, fy, tc.preset, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}
			assertTrendParity(t, "money", period.DateRange, oldMoney.Trend, newMoney.Trend)
			oldMoney.Trend, newMoney.Trend = nil, nil
			assertParity(t, "money", oldMoney, newMoney)
			newMoneyRegister := walkMoneyRegister(t, func(cursor string, limit int) (*MoneyRegisterPage, error) {
				return svc.MoneyRegister(ctx, fy, tc.preset, tc.from, tc.to, cursor, limit)
			})
			assertParity(t, "money register", oldMoneyRegister, newMoneyRegister)

			// Inventory + register.
			oldInventory, oldInventoryRegister := oracleInventory(st, today, period)
			newInventory, err := svc.Inventory(ctx, fy, tc.preset, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}
			assertParity(t, "inventory", oldInventory, newInventory)
			newInventoryRegister := walkInventoryRegister(t, func(cursor string, limit int) (*InventoryRegisterPage, error) {
				return svc.InventoryRegister(ctx, fy, tc.preset, tc.from, tc.to, cursor, limit)
			})
			assertGroupedParity(t, "inventory register", oldInventoryRegister, newInventoryRegister,
				func(r InventoryRegisterRow) string {
					return fmt.Sprintf("%d\x00%s\x00%s", r.AgeDays, r.Brand, r.Acquired)
				},
				func(r InventoryRegisterRow) string { return r.ID })

			// Purchase + register.
			oldPurchase, oldPurchaseRegister := oraclePurchase(st, today, period)
			newPurchase, err := svc.Purchase(ctx, fy, tc.preset, tc.from, tc.to)
			if err != nil {
				t.Fatal(err)
			}
			assertParity(t, "purchase", oldPurchase, newPurchase)
			newPurchaseRegister := walkPurchaseRegister(t, func(cursor string, limit int) (*PurchaseRegisterPage, error) {
				return svc.PurchaseRegister(ctx, fy, tc.preset, tc.from, tc.to, cursor, limit, PurchaseRegisterQuery{})
			})
			assertParity(t, "purchase register", oldPurchaseRegister, newPurchaseRegister)

			// Dashboard.
			oldDashboard := oracleDashboardData(st.fold, &st.outstanding, st.closing, st.isReadOnly, today)
			oldDashboard.FY = st.fyCtx
			newDashboard, err := svc.Dashboard(ctx, fy)
			if err != nil {
				t.Fatal(err)
			}
			assertParity(t, "dashboard", oldDashboard, newDashboard)
		})
	}
}

// walkSalesRegister walks the sales register to exhaustion (page size 2
// so pagination itself is exercised: every cursor advance must continue
// the exact order without duplicates or gaps).
func walkSalesRegister(t *testing.T, fetch func(cursor string, limit int) (*SalesRegisterPage, error)) []SalesRegisterRow {
	t.Helper()
	out := make([]SalesRegisterRow, 0, 16)
	cursor := ""
	for pages := 0; ; pages++ {
		page, err := fetch(cursor, 7)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, page.Items...)
		if !page.Page.HasMore {
			break
		}
		if page.Page.NextCursor == "" || pages > 200 {
			t.Fatal("sales register pagination did not advance")
		}
		cursor = page.Page.NextCursor
	}
	return out
}

func walkMoneyRegister(t *testing.T, fetch func(cursor string, limit int) (*MoneyRegisterPage, error)) []MoneyRegisterRow {
	t.Helper()
	out := make([]MoneyRegisterRow, 0, 16)
	cursor := ""
	for pages := 0; ; pages++ {
		page, err := fetch(cursor, 7)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, page.Items...)
		if !page.Page.HasMore {
			break
		}
		if page.Page.NextCursor == "" || pages > 200 {
			t.Fatal("money register pagination did not advance")
		}
		cursor = page.Page.NextCursor
	}
	return out
}

func walkPurchaseRegister(t *testing.T, fetch func(cursor string, limit int) (*PurchaseRegisterPage, error)) []PurchaseRegisterRow {
	t.Helper()
	out := make([]PurchaseRegisterRow, 0, 16)
	cursor := ""
	for pages := 0; ; pages++ {
		page, err := fetch(cursor, 7)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, page.Items...)
		if !page.Page.HasMore {
			break
		}
		if page.Page.NextCursor == "" || pages > 200 {
			t.Fatal("purchase register pagination did not advance")
		}
		cursor = page.Page.NextCursor
	}
	return out
}

func walkInventoryRegister(t *testing.T, fetch func(cursor string, limit int) (*InventoryRegisterPage, error)) []InventoryRegisterRow {
	t.Helper()
	out := make([]InventoryRegisterRow, 0, 16)
	cursor := ""
	for pages := 0; ; pages++ {
		page, err := fetch(cursor, 7)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, page.Items...)
		if !page.Page.HasMore {
			break
		}
		if page.Page.NextCursor == "" || pages > 200 {
			t.Fatal("inventory register pagination did not advance")
		}
		cursor = page.Page.NextCursor
	}
	return out
}

// assertTrendParity compares the monthly trend: strict equality for
// month-aligned windows; for partial-month windows the documented
// subset relationship (the retired fold leaked whole calendar months at
// the window's edges — see the header note), with strict equality on
// every month the window fully covers.
func assertTrendParity(t *testing.T, label string, r DateRange, old, new []MonthPoint) {
	t.Helper()
	if len(old) != len(new) {
		t.Fatalf("parity %s.trend: length old=%d new=%d", label, len(old), len(new))
	}
	aligned := monthAlignedWindow(r)
	for i := range old {
		o, n := old[i], new[i]
		if o.Month != n.Month {
			t.Fatalf("parity %s.trend[%d]: month old=%q new=%q", label, i, o.Month, n.Month)
		}
		close := func(a, b float64) bool {
			return math.Abs(a-b) <= 1e-9 || math.Abs(a-b) <= 1e-9*math.Max(math.Abs(a), math.Abs(b))
		}
		samePoint := close(o.Sales, n.Sales) && close(o.Purchases, n.Purchases) &&
			close(o.PaymentsIn, n.PaymentsIn) && close(o.PaymentsOut, n.PaymentsOut)
		if aligned {
			if !samePoint {
				t.Fatalf("parity %s.trend[%s]: aligned window old=%+v new=%+v", label, o.Month, o, n)
			}
			continue
		}
		// Partial window: the new bucket is the exact-window subset of the
		// old whole-month bucket; months fully covered by the window match.
		if monthFullyCovered(r, o.Month) {
			if !samePoint {
				t.Fatalf("parity %s.trend[%s]: fully covered month old=%+v new=%+v", label, o.Month, o, n)
			}
			continue
		}
		if n.Sales > o.Sales+1e-9 || n.Purchases > o.Purchases+1e-9 ||
			n.PaymentsIn > o.PaymentsIn+1e-9 || n.PaymentsOut > o.PaymentsOut+1e-9 {
			t.Fatalf("parity %s.trend[%s]: new exceeds the whole-month old (subset violation) old=%+v new=%+v", label, o.Month, o, n)
		}
	}
}

// monthAlignedWindow reports whether the range starts on day 1 and ends
// on the month's last day (every covered month is whole).
func monthAlignedWindow(r DateRange) bool {
	if len(r.From) < 10 || len(r.To) < 10 {
		return false
	}
	if r.From[8:10] != "01" {
		return false
	}
	return r.To == MonthEnd(r.To)
}

// monthFullyCovered reports whether calendar month m lies inside r.
func monthFullyCovered(r DateRange, m string) bool {
	if len(m) != 7 {
		return false
	}
	start := m + "-01"
	end := MonthEnd(start)
	return r.From <= start && r.To >= end
}

// assertGroupedParity compares ordered lists whose ordering BEYOND the
// group key was unspecified in the retired fold (the E2E bulk inserts
// share created_at timestamps, so within-group order was heap order):
// the GROUP SEQUENCE must match exactly and completely; rows inside a
// group compare as an id-sorted multiset.
func assertGroupedParity[T any](t *testing.T, label string, old, new []T, groupKey func(T) string, idOf func(T) string) {
	t.Helper()
	if len(old) != len(new) {
		t.Fatalf("parity %s: length old=%d new=%d", label, len(old), len(new))
	}
	i := 0
	for i < len(old) {
		g := groupKey(old[i])
		var oldRun, newRun []T
		for i < len(old) && groupKey(old[i]) == g {
			oldRun = append(oldRun, old[i])
			i++
		}
		for len(new) > 0 && groupKey(new[0]) == g {
			newRun = append(newRun, new[0])
			new = new[1:]
		}
		if len(newRun) != len(oldRun) {
			t.Fatalf("parity %s: group %q old=%d new=%d rows", label, g, len(oldRun), len(newRun))
		}
		sort.Slice(oldRun, func(a, b int) bool { return idOf(oldRun[a]) < idOf(oldRun[b]) })
		sort.Slice(newRun, func(a, b int) bool { return idOf(newRun[a]) < idOf(newRun[b]) })
		for k := range oldRun {
			compareWalk(t, fmt.Sprintf("%s.group[%s]", label, g), toComparable(oldRun[k]), toComparable(newRun[k]))
		}
	}
	if len(new) != 0 {
		t.Fatalf("parity %s: %d trailing rows in new not present in old", label, len(new))
	}
}
