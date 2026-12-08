// Copyright (c) 2026 developerasaad
// All rights reserved.

// The analytics integration suite: the metric surfaces and the dashboard
// over the SEEDED TEST baseline, verified against the independently
// audit-confirmed oracle values (Report 02's DB-computed expectations for
// the deterministic manifest — sales 73,497 / purchases 59,000 / payments
// 98,398+70,000 / receivables 32,998 / payables 54,500 / frozen closing
// 57,899-65,500-3-40,300). Read-only: no fixtures created, nothing to
// clean up.
package analytics

import (
	"context"
	"strings"
	"testing"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/database"
)

func integrationPool(t *testing.T) *database.Pool {
	t.Helper()
	return connectAnalyticsPool(t)
}

func fyID(t *testing.T, pool *database.Pool, start string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE start_date::text = $1`, start).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func TestOverviewAgainstBaseline(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))

	// Open year FY 26-27, full-FY period: the audit-verified oracle set.
	overview, err := svc.Overview(ctx, fyID(t, pool, "2026-04-01"), "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	want := OverviewKpis{
		Sales: 73497, Purchases: 59000, PaymentsIn: 98398, PaymentsOut: 70000,
		Receivables: 32998, Payables: 54500, InventoryValue: 41000,
		TradeInValue: 8000, InvoiceCount: 3, AverageInvoiceValue: 24499,
	}
	if overview.Kpis != want {
		t.Errorf("overview kpis:\n got %+v\nwant %+v", overview.Kpis, want)
	}
	if overview.Positions.InventoryUnits != 4 {
		t.Errorf("position units = %d, want 4", overview.Positions.InventoryUnits)
	}
	if overview.ReadOnly {
		t.Error("FY 26-27 must not be read-only")
	}
	// The business trend symbols (audit-verified).
	trendByMonth := map[string]MonthPoint{}
	for _, p := range overview.Trend {
		trendByMonth[p.Month] = p
	}
	if p := trendByMonth["2026-05"]; p.Purchases != 50500 {
		t.Errorf("May purchases trend = %v, want 50500", p.Purchases)
	}
	if p := trendByMonth["2026-06"]; p.Sales != 18499 {
		t.Errorf("Jun sales trend = %v, want 18499", p.Sales)
	}
	if p := trendByMonth["2026-08"]; p.Sales != 39999 {
		t.Errorf("Aug sales trend = %v, want 39999", p.Sales)
	}
	if p := trendByMonth["2026-09"]; p.Sales != 14999 {
		t.Errorf("Sep sales trend = %v, want 14999", p.Sales)
	}
	if p := trendByMonth["2026-10"]; p.Purchases != 8500 {
		t.Errorf("Oct purchases trend = %v, want 8500", p.Purchases)
	}
	// Cross-FY collections attributed by payment date (audit-verified).
	if p := trendByMonth["2026-07"]; p.PaymentsIn != 24900 {
		t.Errorf("Jul payments-in trend = %v, want 24900 (the cross-FY collection)", p.PaymentsIn)
	}
	// A-1 preserved by construction: the Receivables secondary stat is the
	// PERIOD invoice count (3), not the receivable-invoice count (2).
	if overview.Kpis.InvoiceCount != 3 {
		t.Errorf("A-1: invoiceCount = %d, want the period count 3", overview.Kpis.InvoiceCount)
	}

	// Top customers / products (audit-verified).
	if len(overview.TopProducts) == 0 || overview.TopProducts[0].Brand != "Samsung" {
		t.Errorf("top products: %+v", overview.TopProducts)
	}
	if len(overview.TopCustomers) == 0 || overview.TopCustomers[0].Name != "Rahul Sharma" || overview.TopCustomers[0].Revenue != 39999 {
		t.Errorf("top customers: %+v", overview.TopCustomers)
	}

	// Closed year FY 25-26: the frozen closing record positions (A-2
	// preserved by construction — the frozen values under now-style data).
	overview26, err := svc.Overview(ctx, fyID(t, pool, "2025-04-01"), "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if overview26.Kpis.Sales != 113597 || overview26.Kpis.Purchases != 130500 ||
		overview26.Kpis.PaymentsIn != 73197 || overview26.Kpis.PaymentsOut != 65000 {
		t.Errorf("closed-year flows: %+v", overview26.Kpis)
	}
	if overview26.Kpis.Receivables != 57899 || overview26.Kpis.Payables != 65500 || overview26.Kpis.InventoryValue != 40300 {
		t.Errorf("closed-year frozen positions: %+v", overview26.Kpis)
	}
	if !overview26.ReadOnly {
		t.Error("FY 25-26 must be read-only")
	}
	if overview26.Positions.InventoryUnits != 3 {
		t.Errorf("closing inventory count = %d, want 3", overview26.Positions.InventoryUnits)
	}
}

func TestSalesSurfaceAgainstBaseline(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	fy27 := fyID(t, pool, "2026-04-01")

	sales, err := svc.Sales(ctx, fy27, "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	// Audit-verified: total/count/average/paid/outstanding/highest.
	if sales.Metrics.TotalSales != 73497 || sales.Metrics.InvoiceCount != 3 ||
		sales.Metrics.AverageInvoiceValue != 24499 || sales.Metrics.PaidSales != 58498 ||
		sales.Metrics.OutstandingSales != 14999 || sales.Metrics.HighestSale != 39999 {
		t.Errorf("sales metrics: %+v", sales.Metrics)
	}
	if sales.Metrics.CancelledCount != 0 {
		t.Errorf("cancelled count = %d, want 0 (FY 26-27 carries no cancelled sale)", sales.Metrics.CancelledCount)
	}
	// Payment-state split: Paid 33,498 + Partial 39,999, Unpaid 0.
	if sales.States[0].Value != 33498 || sales.States[1].Value != 39999 || sales.States[2].Count != 0 {
		t.Errorf("state split: %+v", sales.States)
	}
	// Trade-in performance: 1 device, 8,000 credits.
	if sales.TradeIns.Received != 1 || sales.TradeIns.Value != 8000 {
		t.Errorf("trade-in performance: %+v", sales.TradeIns)
	}
	// Stock composition: Regular 33,000 (80%) + Trade-in 8,000 (20%).
	if sales.Composition.RegularValue != 33000 || sales.Composition.TradeInValue != 8000 {
		t.Errorf("composition: %+v", sales.Composition)
	}
	// The register (the separate paginated read; full period page).
	register, err := svc.SalesRegister(ctx, fy27, "fy", "", "", "", 25)
	if err != nil {
		t.Fatal(err)
	}
	if len(register.Items) != 3 {
		t.Fatalf("register rows = %d, want 3", len(register.Items))
	}
	if register.Items[0].BillNumber != "SAL-2026-27-0003" {
		t.Errorf("newest register row: %+v (date desc)", register.Items[0])
	}
	if register.Items[0].State != "paid" {
		t.Errorf("SAL-0003 state: %q, want paid", register.Items[0].State)
	}
	if register.Page.HasMore {
		t.Error("the full-FY register page must not report more pages")
	}
	// The partial invoice: SAL-2026-27-0002 (39,999, 25,000 received).
	partial := false
	for _, row := range register.Items {
		if row.BillNumber == "SAL-2026-27-0002" {
			partial = row.State == "partial" && row.Total == 39999 && row.Paid == 25000 && row.Due == 14999
		}
	}
	if !partial {
		t.Error("SAL-2026-27-0002 must render as partial 39,999/25,000/14,999")
	}

	// Closed year: live fold paid includes post-close collections (95,598).
	sales26, err := svc.Sales(ctx, fyID(t, pool, "2025-04-01"), "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if sales26.Metrics.TotalSales != 113597 || sales26.Metrics.PaidSales != 95598 || sales26.Metrics.OutstandingSales != 17999 {
		t.Errorf("closed-year sales metrics: %+v", sales26.Metrics)
	}
}

func TestMoneySurfaceAgainstBaseline(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	fy27 := fyID(t, pool, "2026-04-01")

	money, err := svc.Money(ctx, fy27, "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	// Flows: 98,398 in (5) / 70,000 out (2) / net 28,398.
	if money.Flows.MoneyIn != 98398 || money.Flows.MoneyOut != 70000 || money.Flows.NetMovement != 28398 {
		t.Errorf("flows: %+v", money.Flows)
	}
	// Ageing (as-of, cross-FY): the two outstanding receivables are the
	// FIXED baseline facts SAL-2026-27-0002 (14,999, 2026-08-14) and the
	// FY 25-26 invoice SAL-2025-26-0004 (17,999, 2026-01-25). Their
	// buckets derive from the live today — compute the expectations from
	// those two rows directly (the retired fold's outstanding loader no
	// longer exists; migration 0071 dropped the fold by design).
	type outstandingRow struct {
		Due  float64
		Date string
	}
	outstanding := []outstandingRow{{Due: 14999, Date: "2026-08-14"}, {Due: 17999, Date: "2026-01-25"}}
	wantBuckets := make([]AgeingBucket, len(AgeingBuckets))
	for i, label := range AgeingBuckets {
		wantBuckets[i] = AgeingBucket{Label: label}
	}
	for _, r := range outstanding {
		age := DaysBetween(DateOnly(r.Date), money.Today)
		idx := 3
		switch {
		case age <= 30:
			idx = 0
		case age <= 60:
			idx = 1
		case age <= 90:
			idx = 2
		}
		wantBuckets[idx].Count++
		wantBuckets[idx].Amount += r.Due
	}
	if len(outstanding) != 2 {
		t.Fatalf("outstanding receivables = %d, want 2", len(outstanding))
	}
	for i := range wantBuckets {
		if money.Ageing[i] != wantBuckets[i] {
			t.Errorf("ageing bucket %d: got %+v, want %+v", i, money.Ageing[i], wantBuckets[i])
		}
	}
	// The 90+ bucket always holds the FY 25-26 invoice (17,999).
	if wantBuckets[3].Amount < 17999 {
		t.Errorf("90+ amount = %v, want at least 17,999", wantBuckets[3].Amount)
	}
	// Methods table: UPI in 98,398 / out 40,000; NEFT out 30,000.
	var upi, neft *PaymentMethodRow
	for i := range money.Methods {
		switch money.Methods[i].Label {
		case "UPI":
			upi = &money.Methods[i]
		case "NEFT":
			neft = &money.Methods[i]
		}
	}
	if upi == nil || upi.MoneyIn != 98398 || upi.MoneyOut != 40000 {
		t.Errorf("UPI method row: %+v", upi)
	}
	if neft == nil || neft.MoneyOut != 30000 {
		t.Errorf("NEFT method row: %+v", neft)
	}
	// Outstanding customers: 2 parties.
	if len(money.OutstandingRows) != 2 {
		t.Fatalf("outstanding customers = %d, want 2", len(money.OutstandingRows))
	}
	// Outstanding payables: 3 bills, sorted by age desc.
	if len(money.OutstandingPurchases) != 3 {
		t.Fatalf("outstanding payables = %d, want 3", len(money.OutstandingPurchases))
	}
	if money.OutstandingPurchases[0].AgeDays < money.OutstandingPurchases[2].AgeDays {
		t.Error("payables must be sorted by age descending")
	}
	// Payment register rows in period (the separate paginated read).
	moneyRegister, err := svc.MoneyRegister(ctx, fy27, "fy", "", "", "", 25)
	if err != nil {
		t.Fatal(err)
	}
	if len(moneyRegister.Items) != 7 {
		t.Errorf("payment register rows = %d, want 7 (5 in + 2 out)", len(moneyRegister.Items))
	}
	if moneyRegister.Page.HasMore {
		t.Error("the full-FY register page must not report more pages")
	}

	// Closed year: frozen ageing at the close boundary (61-90d bucket).
	money26, err := svc.Money(ctx, fyID(t, pool, "2025-04-01"), "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if money26.AgeReference != "2026-03-31" {
		t.Errorf("closed-year age reference = %q, want the FY end date", money26.AgeReference)
	}
	if money26.Ageing[2].Count != 2 || money26.Ageing[2].Amount != 57899 {
		t.Errorf("closed-year 61-90 bucket: %+v (frozen, aged at year end)", money26.Ageing[2])
	}
}

func TestInventorySurfaceAgainstBaseline(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))

	inventory, err := svc.Inventory(ctx, fyID(t, pool, "2026-04-01"), "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	// Audit-verified: 4 units / 41,000 cost / 51,997 selling.
	if inventory.Valuation.Units != 4 || inventory.Valuation.CostValue != 41000 || inventory.Valuation.SellingValue != 51997 {
		t.Errorf("valuation: %+v", inventory.Valuation)
	}
	// Composition: Regular 33,000 (80%) + Trade-in 8,000 (20%).
	if inventory.Composition.RegularValue != 33000 || inventory.Composition.TradeInValue != 8000 {
		t.Errorf("composition: %+v", inventory.Composition)
	}
	// Trade-in stock value 8,000 (1 unit); fresh stock (reseeded baseline)
	// ages within the first buckets.
	inventoryRegister, err := svc.InventoryRegister(ctx, fyID(t, pool, "2026-04-01"), "fy", "", "", "", 25)
	if err != nil {
		t.Fatal(err)
	}
	if len(inventoryRegister.Items) != 4 {
		t.Fatalf("register rows = %d, want 4 (in-stock only)", len(inventoryRegister.Items))
	}
	for _, row := range inventoryRegister.Items {
		if row.AgeDays < 0 || row.AgeDays > 400 {
			t.Errorf("implausible stock age: %+v", row)
		}
	}
	if inventory.Ageing.Aged90Plus.Count != 0 {
		t.Errorf("90+ stock = %d, want 0 on the fresh baseline", inventory.Ageing.Aged90Plus.Count)
	}
}

func TestPurchaseSurfaceAgainstBaseline(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	fy27 := fyID(t, pool, "2026-04-01")

	purchase, err := svc.Purchase(ctx, fy27, "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	// Audit-verified: 59,000 / 2 real bills / 40,000 paid / 19,000
	// outstanding; the virtual PUR-TRD bill excluded.
	if purchase.Metrics.TotalPurchases != 59000 || purchase.Metrics.BillCount != 2 ||
		purchase.Metrics.PaidPurchases != 40000 || purchase.Metrics.OutstandingPurchases != 19000 {
		t.Errorf("purchase metrics: %+v", purchase.Metrics)
	}
	purchaseRegister, err := svc.PurchaseRegister(ctx, fy27, "fy", "", "", "", 25, PurchaseRegisterQuery{})
	if err != nil {
		t.Fatal(err)
	}
	if len(purchaseRegister.Items) != 2 {
		t.Fatalf("register rows = %d, want 2", len(purchaseRegister.Items))
	}
	for _, row := range purchaseRegister.Items {
		if row.BillNumber == "PUR-TRD-2026-27-0003" {
			t.Error("the virtual PUR-TRD bill must be excluded from the register")
		}
	}
	if purchaseRegister.Items[0].BillNumber != "PUR-2026-27-0001" {
		t.Errorf("newest register row: %+v", purchaseRegister.Items[0])
	}
	if purchaseRegister.Items[0].State != "unpaid" {
		t.Errorf("PUR-0001 state: %q, want unpaid", purchaseRegister.Items[0].State)
	}
	partialP := false
	for _, row := range purchaseRegister.Items {
		if row.BillNumber == "PUR-2026-27-0002" {
			partialP = row.State == "partial" && row.Total == 50500 && row.Paid == 40000 && row.Balance == 10500
		}
	}
	if !partialP {
		t.Error("PUR-2026-27-0002 must render as partial 50,500/40,000/10,500")
	}

	// Closed year: 3 real bills, 130,500 / 95,000 / 35,500.
	purchase26, err := svc.Purchase(ctx, fyID(t, pool, "2025-04-01"), "fy", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if purchase26.Metrics.TotalPurchases != 130500 || purchase26.Metrics.PaidPurchases != 95000 || purchase26.Metrics.OutstandingPurchases != 35500 {
		t.Errorf("closed-year purchase metrics: %+v", purchase26.Metrics)
	}
	if purchase26.Metrics.BillCount != 3 {
		t.Errorf("closed-year bill count = %d, want 3", purchase26.Metrics.BillCount)
	}
}

func TestDashboardAgainstBaseline(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	fy27 := fyID(t, pool, "2026-04-01")
	fy25 := fyID(t, pool, "2025-04-01")

	// ── summary — open year, FY-to-date (validity window: the seeded
	// activity ends 2026-10-02, so FYTD equals the whole-year totals for
	// any today up to the FY end) ─────────────────────────────────────────
	summary, err := svc.DashboardSummary(ctx, fy27, "fy")
	if err != nil {
		t.Fatal(err)
	}
	if summary.Period.Preset != PresetFY || summary.Period.From != "2026-04-01" {
		t.Errorf("summary period: %+v", summary.Period)
	}
	if summary.Sales.Total != 73497 || summary.Sales.Phones != 3 {
		t.Errorf("summary sales: %+v", summary.Sales)
	}
	if summary.Purchases.Total != 59000 || summary.Purchases.Phones != 3 {
		t.Errorf("summary purchases: %+v", summary.Purchases)
	}
	if summary.Sales.Today == nil || summary.Purchases.Today == nil {
		t.Error("current-mode summary must report today values")
	}
	if *summary.Sales.Today > summary.Sales.Total || *summary.Purchases.Today > summary.Purchases.Total {
		t.Error("today figures must be bounded by the period totals")
	}
	if summary.Receivables.Basis != BasisCurrent || *summary.Receivables.Amount != 32998 || *summary.Receivables.Documents != 2 {
		t.Errorf("summary receivables: %+v", summary.Receivables)
	}
	if summary.Payables.Basis != BasisCurrent || *summary.Payables.Amount != 54500 || *summary.Payables.Documents != 3 {
		t.Errorf("summary payables: %+v", summary.Payables)
	}
	if summary.ReadOnly || summary.FY.Status != "open" {
		t.Error("FY 26-27 must be current mode")
	}

	// ── summary — closed year: whole-FY activity + frozen positions, no
	// today values, genuine closing basis ─────────────────────────────────
	summary2526, err := svc.DashboardSummary(ctx, fy25, "")
	if err != nil {
		t.Fatal(err)
	}
	if summary2526.Period.Preset != PresetFY || summary2526.Period.From != "2025-04-01" || summary2526.Period.To != "2026-03-31" {
		t.Errorf("historical summary period: %+v", summary2526.Period)
	}
	if summary2526.Sales.Total != 113597 || summary2526.Sales.Phones != 5 {
		t.Errorf("historical summary sales: %+v", summary2526.Sales)
	}
	if summary2526.Purchases.Total != 130500 || summary2526.Purchases.Phones != 7 {
		t.Errorf("historical summary purchases: %+v", summary2526.Purchases)
	}
	if summary2526.Sales.Today != nil || summary2526.Purchases.Today != nil {
		t.Error("historical mode must omit today values")
	}
	if summary2526.Receivables.Basis != BasisClosing || *summary2526.Receivables.Amount != 57899 || *summary2526.Receivables.Documents != 2 {
		t.Errorf("historical receivables: %+v", summary2526.Receivables)
	}
	if summary2526.Payables.Basis != BasisClosing || *summary2526.Payables.Amount != 65500 || *summary2526.Payables.Documents != 1 {
		t.Errorf("historical payables: %+v", summary2526.Payables)
	}
	if !summary2526.ReadOnly {
		t.Error("closed year must be read-only")
	}

	// Invalid period is strictly rejected.
	if _, err := svc.DashboardSummary(ctx, fy27, "quarter"); err == nil {
		t.Error("quarter must be rejected by the dashboard period contract")
	}

	// ── business activity — open year, FY-to-date, monthly buckets ───────
	business, err := svc.DashboardBusinessActivity(ctx, fy27, "fy", "business")
	if err != nil {
		t.Fatal(err)
	}
	if business.Granularity != "monthly" || len(business.BucketIDs) != 9 || business.BucketIDs[0] != "2026-04" || business.BucketIDs[8] != "2026-12" {
		t.Errorf("business buckets: %v (%s)", business.BucketIDs, business.Granularity)
	}
	if len(business.Series) != 2 || business.Series[0].Key != "sales" || business.Series[1].Key != "purchases" {
		t.Fatalf("business series: %+v", business.Series)
	}
	if business.Series[0].Total != 73497 || business.Series[1].Total != 59000 {
		t.Errorf("business totals: %+v", business.Series)
	}
	if got := business.Series[0].Values[2]; got != 18499 { // 2026-06
		t.Errorf("sales[2026-06] = %v, want 18499", got)
	}
	if got := business.Series[1].Values[1]; got != 50500 { // 2026-05
		t.Errorf("purchases[2026-05] = %v, want 50500", got)
	}
	if got := business.Series[1].Values[6]; got != 8500 { // 2026-10
		t.Errorf("purchases[2026-10] = %v, want 8500", got)
	}

	// Month-to-date resolves DAILY buckets over the elapsed month only
	// (from the month start through today — never future dates).
	mtd, err := svc.DashboardBusinessActivity(ctx, fy27, "month", "business")
	if err != nil {
		t.Fatal(err)
	}
	if mtd.Granularity != "daily" {
		t.Errorf("MTD granularity = %q, want daily", mtd.Granularity)
	}
	if len(mtd.BucketIDs) == 0 || mtd.BucketIDs[0] != mtd.Period.From || mtd.BucketIDs[len(mtd.BucketIDs)-1] != mtd.Period.To {
		t.Errorf("MTD buckets must span the elapsed month: %v..%v (%v..%v)",
			mtd.BucketIDs[0], mtd.BucketIDs[len(mtd.BucketIDs)-1], mtd.Period.From, mtd.Period.To)
	}
	if len(mtd.BucketIDs) > 31 {
		t.Errorf("MTD buckets = %d, want ≤ 31", len(mtd.BucketIDs))
	}
	for i, id := range mtd.BucketIDs {
		if i > 0 && id <= mtd.BucketIDs[i-1] {
			t.Errorf("MTD buckets must be chronological and unique: %v", mtd.BucketIDs)
			break
		}
	}
	if len(mtd.Series[0].Values) != len(mtd.BucketIDs) {
		t.Errorf("series values must align with the buckets")
	}

	// The payments view computes only the payment series.
	payments, err := svc.DashboardBusinessActivity(ctx, fy27, "fy", "payments")
	if err != nil {
		t.Fatal(err)
	}
	if len(payments.Series) != 2 || payments.Series[0].Key != "received" || payments.Series[1].Key != "paid_out" {
		t.Fatalf("payments series: %+v", payments.Series)
	}
	if payments.Series[0].Total != 98398 || payments.Series[1].Total != 70000 {
		t.Errorf("payments totals: %+v", payments.Series)
	}
	if got := payments.Series[0].Values[2]; got != 33499 { // 2026-06
		t.Errorf("received[2026-06] = %v, want 33499", got)
	}

	// Historical year: the whole FY's monthly buckets.
	business2526, err := svc.DashboardBusinessActivity(ctx, fy25, "", "business")
	if err != nil {
		t.Fatal(err)
	}
	if len(business2526.BucketIDs) != 12 || business2526.BucketIDs[0] != "2025-04" || business2526.BucketIDs[11] != "2026-03" {
		t.Errorf("historical buckets: %v", business2526.BucketIDs)
	}
	if business2526.Series[0].Total != 113597 || business2526.Series[1].Total != 130500 {
		t.Errorf("historical totals: %+v", business2526.Series)
	}

	// Invalid view is strictly rejected.
	if _, err := svc.DashboardBusinessActivity(ctx, fy27, "fy", "trends"); err == nil {
		t.Error("invalid view must be rejected")
	}

	// ── payment overview — current basis (open year) ─────────────────────
	overviewSales, err := svc.DashboardPaymentOverview(ctx, fy27, "fy", "sales")
	if err != nil {
		t.Fatal(err)
	}
	if overviewSales.Basis != BasisCurrent || overviewSales.Kind != "sales" {
		t.Fatalf("overview basis: %+v", overviewSales)
	}
	if *overviewSales.TotalPayable != 73497 || *overviewSales.PaidAmount != 58498 || *overviewSales.OutstandingAmount != 14999 {
		t.Errorf("overview sales amounts: %+v", overviewSales)
	}
	if *overviewSales.PaidPercentage != 79.59 {
		t.Errorf("paid percentage = %v, want 79.59", *overviewSales.PaidPercentage)
	}
	if overviewSales.State != "partial" || overviewSales.InvoiceCounts != (PaymentOverviewCounts{Total: 3, Paid: 2, Partial: 1, Unpaid: 0}) {
		t.Errorf("overview sales state/counts: %+v / %+v", overviewSales.State, overviewSales.InvoiceCounts)
	}

	overviewPurch, err := svc.DashboardPaymentOverview(ctx, fy27, "fy", "purchases")
	if err != nil {
		t.Fatal(err)
	}
	if *overviewPurch.TotalPayable != 59000 || *overviewPurch.PaidAmount != 40000 || *overviewPurch.OutstandingAmount != 19000 {
		t.Errorf("overview purchases amounts: %+v", overviewPurch)
	}
	if *overviewPurch.PaidPercentage != 67.8 || overviewPurch.State != "partial" {
		t.Errorf("overview purchases percentage/state: %v / %s", *overviewPurch.PaidPercentage, overviewPurch.State)
	}
	if overviewPurch.InvoiceCounts != (PaymentOverviewCounts{Total: 2, Paid: 0, Partial: 1, Unpaid: 1}) {
		t.Errorf("overview purchases counts: %+v", overviewPurch.InvoiceCounts)
	}

	// ── payment overview — historical basis (frozen closing evidence,
	// immune to the later cross-year payments that changed live balances) ─
	overviewSales2526, err := svc.DashboardPaymentOverview(ctx, fy25, "", "sales")
	if err != nil {
		t.Fatal(err)
	}
	if overviewSales2526.Basis != BasisClosing {
		t.Fatalf("historical basis: %+v", overviewSales2526)
	}
	if *overviewSales2526.TotalPayable != 113597 || *overviewSales2526.PaidAmount != 55698 || *overviewSales2526.OutstandingAmount != 57899 {
		t.Errorf("historical sales settlement: %+v", overviewSales2526)
	}
	if *overviewSales2526.PaidPercentage != 49.03 || overviewSales2526.State != "partial" {
		t.Errorf("historical percentage/state: %v / %s", *overviewSales2526.PaidPercentage, overviewSales2526.State)
	}
	if overviewSales2526.InvoiceCounts != (PaymentOverviewCounts{Total: 5, Paid: 3, Partial: 1, Unpaid: 1}) {
		t.Errorf("historical sales counts: %+v", overviewSales2526.InvoiceCounts)
	}

	overviewPurch2526, err := svc.DashboardPaymentOverview(ctx, fy25, "", "purchases")
	if err != nil {
		t.Fatal(err)
	}
	if *overviewPurch2526.TotalPayable != 130500 || *overviewPurch2526.PaidAmount != 65000 || *overviewPurch2526.OutstandingAmount != 65500 {
		t.Errorf("historical purchases settlement: %+v", overviewPurch2526)
	}
	if *overviewPurch2526.PaidPercentage != 49.81 {
		t.Errorf("historical purchases percentage = %v, want 49.81", *overviewPurch2526.PaidPercentage)
	}
	if overviewPurch2526.InvoiceCounts != (PaymentOverviewCounts{Total: 3, Paid: 2, Partial: 0, Unpaid: 1}) {
		t.Errorf("historical purchases counts: %+v", overviewPurch2526.InvoiceCounts)
	}

	// Invalid kind is strictly rejected.
	if _, err := svc.DashboardPaymentOverview(ctx, fy27, "fy", "meter"); err == nil {
		t.Error("invalid kind must be rejected")
	}

	// ── stock — current basis: one position, source composition ──────────
	stock, err := svc.DashboardStock(ctx, fy27)
	if err != nil {
		t.Fatal(err)
	}
	if stock.Basis != BasisCurrent {
		t.Fatalf("stock basis: %+v", stock)
	}
	if *stock.TotalUnits != 4 || *stock.RegularUnits != 3 || *stock.TradeInUnits != 1 {
		t.Errorf("stock units: %+v", stock)
	}
	if *stock.CostValue != 41000 || *stock.SellingValue != 51997 || *stock.PotentialMargin != 10997 {
		t.Errorf("stock values: %+v", stock)
	}
	if *stock.RegularShare != 75 || *stock.TradeInShare != 25 {
		t.Errorf("stock shares: %+v", stock)
	}

	// ── stock — historical basis: the frozen closing snapshot; no listed
	// selling prices exist in the snapshot, so those stay unavailable ──────
	stock2526, err := svc.DashboardStock(ctx, fy25)
	if err != nil {
		t.Fatal(err)
	}
	if stock2526.Basis != BasisClosing {
		t.Fatalf("historical stock basis: %+v", stock2526)
	}
	if *stock2526.TotalUnits != 3 || *stock2526.RegularUnits != 3 || *stock2526.TradeInUnits != 0 {
		t.Errorf("historical stock units: %+v", stock2526)
	}
	if *stock2526.CostValue != 40300 {
		t.Errorf("historical stock value: %+v", stock2526)
	}
	if stock2526.SellingValue != nil || stock2526.PotentialMargin != nil {
		t.Error("historical selling value/margin must be unavailable, not substituted")
	}

	// ── recent activity — stable identifiers, virtual exclusion,
	// distinguished cancellations, device counts ───────────────────────────
	recent, err := svc.DashboardRecentActivity(ctx, fy27)
	if err != nil {
		t.Fatal(err)
	}
	if len(recent.Records) != 5 {
		t.Fatalf("recent activity = %d records, want 5", len(recent.Records))
	}
	first := recent.Records[0]
	if first.Kind != "purchase" || first.BillNumber == nil || *first.BillNumber != "PUR-2026-27-0001" {
		t.Errorf("latest event: %+v", first)
	}
	if first.PartyName == nil || *first.PartyName != "Galaxy Traders" || first.Amount != 8500 || first.Date != "2026-10-02" {
		t.Errorf("latest event identity: %+v", first)
	}
	if first.Status == nil || *first.Status != "active" || first.Devices == nil || *first.Devices != 1 {
		t.Errorf("latest event status/devices: %+v", first)
	}
	seen := map[string]bool{}
	for _, r := range recent.Records {
		if r.BillNumber != nil && strings.HasPrefix(*r.BillNumber, "PUR-TRD-") {
			t.Errorf("virtual acquisition bill must not appear in recent activity: %+v", r)
		}
		if seen[r.RecordID] {
			t.Errorf("duplicate record id: %s", r.RecordID)
		}
		seen[r.RecordID] = true
		if r.Kind == "payment_in" || r.Kind == "payment_out" {
			if r.Devices != nil || r.Status != nil {
				t.Errorf("payments must not fabricate status/devices: %+v", r)
			}
		}
		if r.RecordID == "" || r.Date == "" {
			t.Errorf("record must carry a stable identity: %+v", r)
		}
	}

	recent2526, err := svc.DashboardRecentActivity(ctx, fy25)
	if err != nil {
		t.Fatal(err)
	}
	if len(recent2526.Records) != 5 {
		t.Fatalf("historical recent activity = %d records, want 5", len(recent2526.Records))
	}
	if recent2526.Records[0].Kind != "sale" || *recent2526.Records[0].BillNumber != "SAL-2025-26-0006" || recent2526.Records[0].Amount != 4200 {
		t.Errorf("historical latest event: %+v", recent2526.Records[0])
	}
}

func TestPeriodValidation(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	fy27 := fyID(t, pool, "2026-04-01")

	// Invalid preset.
	if _, err := svc.Overview(ctx, fy27, "bogus", "", ""); err == nil {
		t.Error("invalid preset must 400")
	}
	// Malformed custom dates (the shape check; calendar-invalid but
	// shape-correct values pass through like the reference's URL codec).
	if _, err := svc.Sales(ctx, fy27, "custom", "2026/10/07", ""); err == nil {
		t.Error("malformed custom date must 400")
	}
	// Unknown FY.
	if _, err := svc.Money(ctx, "00000000-0000-4000-8000-000000000000", "fy", "", ""); err == nil {
		t.Error("unknown FY must 404")
	}
	if _, err := svc.Overview(ctx, "not-a-uuid", "fy", "", ""); err == nil {
		t.Error("malformed FY must 400")
	}
	// Quarter preset resolves.
	overview, err := svc.Overview(ctx, fy27, "quarter", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if overview.Period.Preset != PresetQuarter || overview.Period.From == "" {
		t.Errorf("quarter period: %+v", overview.Period)
	}
	// The clock is IST-bound: today is always a valid date.
	if overview.Today != clock.ISODate(clock.System{}.BusinessDate()) {
		t.Errorf("today = %q (IST mismatch)", overview.Today)
	}
}
