// Copyright (c) 2026 developerasaad
// All rights reserved.

// The reports integration suite: the six exports over the SEEDED TEST
// baseline for both financial years, verified against SQL-derived and
// audit-confirmed oracle values — register totals, the D1/D2/D3/D4 defect
// preservation, exclusion semantics, and the exact filenames. Read-only:
// no fixtures created, nothing to clean up.
package reports

import (
	"context"
	"strings"
	"testing"

	"fusionone.com/server/internal/domain/analytics"
	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

func connectReportsPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	pool, err := database.Connect(context.Background(), env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func integrationPool(t *testing.T) *database.Pool {
	t.Helper()
	return connectReportsPool(t)
}

func fyIDA(t *testing.T, pool *database.Pool, start string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.financial_years WHERE start_date::text = $1`, start).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func mustExport(t *testing.T, pool *database.Pool, id ReportID, fyStart, preset, from, to string) (ExportedReport, ReportDataset) {
	t.Helper()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	report, meta, dataset, err := svc.ExportForHarness(context.Background(), id, fyIDA(t, pool, fyStart), preset, from, to, clock.ISODate(clock.System{}.BusinessDate()), "")
	if err != nil {
		t.Fatalf("%s export: %v", id, err)
	}
	_ = meta
	if len(report.Bytes) < 4 || string(report.Bytes[:2]) != "PK" {
		t.Fatalf("%s: not a zip workbook", id)
	}
	return report, dataset
}

func summaryValueOf(ds ReportDataset, label string) (float64, bool, bool) {
	v, ok := summaryOf(ds, label)
	if !ok {
		return 0, false, false
	}
	switch x := v.(type) {
	case float64:
		return x, true, true
	case int:
		return float64(x), true, true
	default:
		return 0, true, false
	}
}

func summaryOf(ds ReportDataset, label string) (any, bool) {
	for _, sheet := range ds.Sheets {
		for _, block := range sheet.Blocks {
			if summary, ok := block.(*SummaryBlock); ok {
				for _, row := range summary.Rows {
					if row.Label == label {
						return row.Value, true
					}
				}
			}
		}
	}
	return nil, false
}

func TestSalesRegisterExportBaseline(t *testing.T) {
	pool := integrationPool(t)
	report, ds := mustExport(t, pool, SalesRegister, "2026-04-01", "financial-year", "", "")

	if report.Filename != "Fusion-Gadgets_Sales_Register_FY2026-2027.xlsx" {
		t.Errorf("filename = %q", report.Filename)
	}
	if ds.Sheets[0].Name != "Sales Register" || ds.Sheets[1].Name != "Sale Items" {
		t.Fatalf("sheets: %+v", ds.Sheets)
	}

	register := ds.Sheets[0].Blocks[0].(*TableBlock)
	items := ds.Sheets[1].Blocks[0].(*TableBlock)

	// SQL-oracle register totals (3 active sales in FY 26-27).
	if len(register.Rows) != 3 {
		t.Fatalf("register rows = %d, want 3", len(register.Rows))
	}
	var total, received, balance float64
	for _, r := range register.Rows {
		total += r["total"].(float64)
		received += r["received"].(float64)
		balance += r["balance"].(float64)
	}
	if total != 73497 || received != 58498 || balance != 14999 {
		t.Errorf("register totals: %v/%v/%v, want 73497/58498/14999", total, received, balance)
	}

	// The item sheet: 3 devices, Σ sold_price = 81,497 — D1 preserved:
	// the 8,000 trade-in credit gap (register 73,497 vs items 81,497)
	// appears in no column and no note.
	if len(items.Rows) != 3 {
		t.Fatalf("item rows = %d, want 3", len(items.Rows))
	}
	var itemTotal float64
	for _, r := range items.Rows {
		itemTotal += r["saleValue"].(float64)
	}
	if itemTotal != 81497 {
		t.Errorf("item sheet total = %v, want 81497", itemTotal)
	}
	if itemTotal == total {
		t.Error("D1: the sheets must NOT reconcile on the baseline (the 8,000 credit)")
	}
	if itemTotal-total != 8000 {
		t.Errorf("D1 gap = %v, want exactly the 8,000 credit", itemTotal-total)
	}

	// Empty-period export: banner, headers retained, no totals row.
	_, emptyDS := mustExport(t, pool, SalesRegister, "2026-04-01", "custom", "2026-11-01", "2026-11-30")
	emptyRegister := emptyDS.Sheets[0].Blocks[0].(*TableBlock)
	if len(emptyRegister.Rows) != 0 || emptyRegister.TotalsLabel == "" {
		t.Errorf("empty register must carry no rows: %+v", emptyRegister)
	}
}

func TestMoneyRegisterExportBaseline(t *testing.T) {
	pool := integrationPool(t)
	report, ds := mustExport(t, pool, MoneyRegister, "2026-04-01", "financial-year", "", "")
	if report.Filename != "Fusion-Gadgets_Money_Register_FY2026-2027.xlsx" {
		t.Errorf("filename = %q", report.Filename)
	}

	table := ds.Sheets[0].Blocks[0].(*TableBlock)
	// 9 ledger rows (2 opening balances + 2 later payments in + 1 payment
	// out + 1 purchase payment + 3 sale-at-creation payments).
	if len(table.Rows) != 9 {
		t.Fatalf("ledger rows = %d, want 9", len(table.Rows))
	}
	var businessIn, businessOut float64
	openingCount := 0
	for _, r := range table.Rows {
		if r["internal"].(int) == 1 {
			openingCount++
			continue
		}
		if v, ok := r["moneyIn"].(float64); ok {
			businessIn += v
		}
		if v, ok := r["moneyOut"].(float64); ok {
			businessOut += v
		}
	}
	if openingCount != 2 {
		t.Errorf("internal rows = %d, want 2 (opening balances)", openingCount)
	}
	if businessIn != 98398 || businessOut != 70000 {
		t.Errorf("business totals: %v/%v, want 98398/70000", businessIn, businessOut)
	}
	if v, ok := summaryOf(ds, "Net Movement"); !ok || v.(float64) != 28398 {
		t.Errorf("Net Movement = %v, want 28398", v)
	}

	// Closed year FY 25-26: 15 ledger rows; Funds Added included in
	// business movements; transfers and openings excluded.
	_, ds26 := mustExport(t, pool, MoneyRegister, "2025-04-01", "financial-year", "", "")
	table26 := ds26.Sheets[0].Blocks[0].(*TableBlock)
	if len(table26.Rows) != 15 {
		t.Fatalf("closed-year ledger rows = %d, want 15", len(table26.Rows))
	}
	var in26, out26 float64
	var fundsAdded, transfers, openings int
	for _, r := range table26.Rows {
		switch r["transactionType"] {
		case "Funds Added":
			fundsAdded++
		case "Account Transfer":
			transfers++
		case "Opening Balance":
			openings++
		}
		if r["internal"].(int) == 1 {
			continue
		}
		if v, ok := r["moneyIn"].(float64); ok {
			in26 += v
		}
		if v, ok := r["moneyOut"].(float64); ok {
			out26 += v
		}
	}
	reversals := 0
	for _, r := range table26.Rows {
		if r["transactionType"] == "Cancellation Reversal" {
			reversals++
		}
	}
	if fundsAdded != 1 || transfers != 2 || openings != 0 || reversals != 2 {
		t.Errorf("FY 25-26 ledger classes: funds=%d transfers=%d openings=%d reversals=%d", fundsAdded, transfers, openings, reversals)
	}
	if in26 != 573197 || out26 != 82499 {
		t.Errorf("FY 25-26 business totals: %v/%v, want 573197/82499 (Funds Added included)", in26, out26)
	}
}

func TestBusinessSummaryExportBaseline(t *testing.T) {
	pool := integrationPool(t)
	report, ds := mustExport(t, pool, BusinessSummary, "2026-04-01", "financial-year", "", "")
	if report.Filename != "Fusion-Gadgets_Business_Summary_FY2026-2027.xlsx" {
		t.Errorf("filename = %q", report.Filename)
	}
	want := map[string]float64{
		"Sales Value": 73497, "Purchase Value": 59000,
		"Payments Received": 98398, "Payments Made": 70000,
		"Sales Invoices": 3, "Purchase Bills": 2,
		"Customer Outstanding": 32998, "Supplier Outstanding": 54500,
		"In-stock inventory records": 4, "Recorded acquisition cost of in-stock inventory": 41000,
	}
	for label, wantValue := range want {
		got, ok, _ := summaryValueOf(ds, label)
		if !ok {
			t.Fatalf("missing %q", label)
		}
		if got != wantValue {
			t.Errorf("%s = %v, want %v", label, got, wantValue)
		}
	}

	// Closed year: D2 preserved — the frozen closing record under the
	// "Current Position" heading whose note claims the current position.
	_, ds26 := mustExport(t, pool, BusinessSummary, "2025-04-01", "financial-year", "", "")
	frozen := map[string]float64{
		"Customer Outstanding": 57899, "Supplier Outstanding": 65500,
		"In-stock inventory records": 3, "Recorded acquisition cost of in-stock inventory": 40300,
	}
	for label, wantValue := range frozen {
		got, ok, _ := summaryValueOf(ds26, label)
		if !ok {
			t.Fatalf("closed-year missing %q", label)
		}
		if got != wantValue {
			t.Errorf("D2: closed-year %s = %v, want the frozen %v", label, got, wantValue)
		}
	}
	// The note still claims CURRENT (D2 by construction).
	var positionNote string
	for _, block := range ds26.Sheets[0].Blocks {
		if s, ok := block.(*SummaryBlock); ok && s.Title == "Current Position" {
			positionNote = s.Notes[0]
		}
	}
	if !contains(positionNote, "CURRENT position across ALL financial years as of the generation date") {
		t.Errorf("D2 note: %q", positionNote)
	}
	// Closed-year period activity (5 invoices, 3 bills).
	if v, _, _ := summaryValueOf(ds26, "Sales Invoices"); v != 5 {
		t.Errorf("closed-year invoices = %v, want 5", v)
	}
	if v, _, _ := summaryValueOf(ds26, "Purchase Bills"); v != 3 {
		t.Errorf("closed-year bills = %v, want 3", v)
	}
	if v, _, _ := summaryValueOf(ds26, "Payments Received"); v != 73197 {
		t.Errorf("closed-year payments in = %v, want 73197", v)
	}
}

func TestInventoryExportsBaseline(t *testing.T) {
	pool := integrationPool(t)
	today := clock.ISODate(clock.System{}.BusinessDate())
	report, ds := mustExport(t, pool, InventorySnapshot, "2026-04-01", "", "", "")

	// D4: snapshot filenames carry the As-of date, never the FY.
	wantName := "Fusion-Gadgets_Inventory_Snapshot_" + today + ".xlsx"
	if report.Filename != wantName {
		t.Errorf("filename = %q, want %q (D4)", report.Filename, wantName)
	}
	if ds.AsOf != today {
		t.Errorf("AsOf = %q, want %q", ds.AsOf, today)
	}

	table := ds.Sheets[0].Blocks[0].(*TableBlock)
	if len(table.Rows) != 12 {
		t.Fatalf("snapshot rows = %d, want 12", len(table.Rows))
	}
	sold, soldBlank, inStock := 0, 0, 0
	var allCost float64
	for _, r := range table.Rows {
		allCost += r["cost"].(float64)
		switch r["status"] {
		case "Sold":
			sold++
			if r["saleBill"] == "\u2014" {
				soldBlank++
			}
		case "In Stock":
			inStock++
		}
	}
	if sold != 8 || inStock != 4 {
		t.Errorf("status split: sold=%d in-stock=%d, want 8/4", sold, inStock)
	}
	// D3: the 5 devices sold in FY 25-26 carry blank sale references.
	if soldBlank != 5 {
		t.Errorf("D3: blank sale refs = %d, want 5", soldBlank)
	}
	if allCost != 200000 {
		t.Errorf("all-records cost = %v, want 200000", allCost)
	}
	if v, _, _ := summaryValueOf(ds, "In-stock inventory records"); v != 4 {
		t.Errorf("valuation records = %v, want 4", v)
	}
	if v, _, _ := summaryValueOf(ds, "Recorded acquisition cost of in-stock inventory"); v != 41000 {
		t.Errorf("valuation cost = %v, want 41000", v)
	}

	// Acquisitions (FY 26-27): created_at attribution — all 12 devices
	// (the reseed created_at lands inside FY 26-27), 4 still in stock.
	acqReport, acqDS := mustExport(t, pool, InventoryAcquisitions, "2026-04-01", "financial-year", "", "")
	if acqReport.Filename != "Fusion-Gadgets_Inventory_Acquisitions_FY2026-2027.xlsx" {
		t.Errorf("acquisitions filename = %q", acqReport.Filename)
	}
	if v, _, _ := summaryValueOf(acqDS, "Acquired records"); v != 12 {
		t.Errorf("acquired records = %v, want 12", v)
	}
	if v, _, _ := summaryValueOf(acqDS, "Still in stock"); v != 4 {
		t.Errorf("still in stock = %v, want 4", v)
	}
	if v, _, _ := summaryValueOf(acqDS, "Already sold"); v != 8 {
		t.Errorf("already sold = %v, want 8", v)
	}
	if v, _, _ := summaryValueOf(acqDS, "Recorded acquisition cost"); v != 200000 {
		t.Errorf("acquisition cost = %v, want 200000", v)
	}

	// Closed-year acquisitions: empty (created_at attribution).
	_, acqDS26 := mustExport(t, pool, InventoryAcquisitions, "2025-04-01", "financial-year", "", "")
	acqTable := acqDS26.Sheets[0].Blocks[0].(*TableBlock)
	if len(acqTable.Rows) != 0 {
		t.Errorf("closed-year acquisitions = %d rows, want 0 (empty state)", len(acqTable.Rows))
	}
	if v, _, _ := summaryValueOf(acqDS26, "Acquired records"); v != 0 {
		t.Errorf("closed-year acquired = %v, want 0", v)
	}
}

func TestPurchaseRegisterExportBaseline(t *testing.T) {
	pool := integrationPool(t)
	report, ds := mustExport(t, pool, PurchaseRegister, "2026-04-01", "financial-year", "", "")
	if report.Filename != "Fusion-Gadgets_Purchase_Register_FY2026-2027.xlsx" {
		t.Errorf("filename = %q", report.Filename)
	}

	register := ds.Sheets[0].Blocks[0].(*TableBlock)
	items := ds.Sheets[1].Blocks[0].(*TableBlock)
	if len(register.Rows) != 2 {
		t.Fatalf("register rows = %d, want 2", len(register.Rows))
	}
	var total, paid, balance float64
	for _, r := range register.Rows {
		total += r["total"].(float64)
		paid += r["paid"].(float64)
		balance += r["balance"].(float64)
		if r["billNumber"] == "PUR-TRD-2026-27-0003" {
			t.Error("the virtual PUR-TRD bill must be excluded")
		}
	}
	if total != 59000 || paid != 40000 || balance != 19000 {
		t.Errorf("register totals: %v/%v/%v, want 59000/40000/19000", total, paid, balance)
	}
	// The purchase side reconciles (no D1): Σ item costs = Σ bill totals.
	var itemCost float64
	for _, r := range items.Rows {
		itemCost += r["cost"].(float64)
	}
	if len(items.Rows) != 3 {
		t.Fatalf("item rows = %d, want 3", len(items.Rows))
	}
	if itemCost != total {
		t.Errorf("purchase items total = %v, want %v (purchase side reconciles)", itemCost, total)
	}

	// Closed year: 3 real bills; PUR-2025-26-0005 (the recovery bill,
	// plain numbering) excluded by the all-trade-in rule.
	_, ds26 := mustExport(t, pool, PurchaseRegister, "2025-04-01", "financial-year", "", "")
	register26 := ds26.Sheets[0].Blocks[0].(*TableBlock)
	if len(register26.Rows) != 3 {
		t.Fatalf("closed-year register rows = %d, want 3", len(register26.Rows))
	}
	for _, r := range register26.Rows {
		if r["billNumber"] == "PUR-2025-26-0005" {
			t.Error("the recovery bill (all trade-in items, plain numbering) must be excluded")
		}
	}
	var total26 float64
	for _, r := range register26.Rows {
		total26 += r["total"].(float64)
	}
	if total26 != 130500 {
		t.Errorf("closed-year register total = %v, want 130500", total26)
	}
}

func TestExportValidation(t *testing.T) {
	pool := integrationPool(t)
	ctx := context.Background()
	svc := NewService(pool, clock.System{}, financialyear.NewResolver(pool))
	fy27 := fyIDA(t, pool, "2026-04-01")

	// Unknown report id.
	if _, _, _, err := svc.ExportForHarness(ctx, "no-such-report", fy27, "financial-year", "", "", "", ""); err == nil {
		t.Error("unknown report must 404")
	}
	// Empty window rejected (a custom range entirely before the FY
	// intersects to empty — it never silently widens).
	if _, _, _, err := svc.ExportForHarness(ctx, SalesRegister, fy27, "custom", "2026-01-01", "2026-03-31", "", ""); err == nil {
		t.Error("a preset with no dates in the FY must be rejected")
	}
	// Bad preset.
	if _, _, _, err := svc.ExportForHarness(ctx, SalesRegister, fy27, "bogus", "", "", "", ""); err == nil {
		t.Error("bad preset must 400")
	}
	// Missing FY.
	if _, _, _, err := svc.ExportForHarness(ctx, SalesRegister, "not-a-uuid", "financial-year", "", "", "", ""); err == nil {
		t.Error("malformed FY must 400")
	}
	if _, _, _, err := svc.ExportForHarness(ctx, SalesRegister, "00000000-0000-4000-8000-000000000000", "financial-year", "", "", "", ""); err == nil {
		t.Error("unknown FY must 404")
	}
	// Custom range auto-orders and clamps.
	report, _, _, err := svc.ExportForHarness(ctx, SalesRegister, fy27, "custom", "2027-04-15", "2026-06-28", "2026-06-01", "")
	if err != nil {
		t.Fatal(err)
	}
	_ = report
}

func contains(haystack, needle string) bool { return strings.Contains(haystack, needle) }

// The analytics import keeps the shared types honest.
var _ = analytics.Period{}
