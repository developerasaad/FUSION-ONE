// Copyright (c) 2026 developerasaad
// All rights reserved.

// Report datasets — the controlled business scenario tests, ported from
// reportsData.test.ts + reportsFixture.ts. Expected values are
// hand-computed (documented inline in the reference); they never reuse the
// application's calculation helpers.
package reports

import (
	"strings"
	"testing"
	"time"

	"fusionone.com/server/internal/domain/analytics"
)

// ── The fixture (the same controlled scenario, as the query-layer data
// shapes; expected values remain hand-computed and never reuse the
// application's calculation helpers) ──────────────────────────────────

const (
	fxToday       = "2026-12-06"
	fxGeneratedAt = "2026-12-06T10:30:00.000Z"
	fxFrom        = "2026-04-01"
	fxTo          = "2027-03-31"
)

var (
	fxFY     = &analytics.FinancialYearLite{ID: "fy1", StartDate: fxFrom, EndDate: fxTo, Status: "open"}
	fxFY2728 = &analytics.FinancialYearLite{ID: "fy2", StartDate: "2027-04-01", EndDate: "2028-03-31", Status: "upcoming"}
	fxPeriod = analytics.Period{Preset: analytics.PresetCustom, DateRange: analytics.DateRange{From: fxFrom, To: fxTo}}
	fxStore  = StoreBranding{Name: strPtr("ABC Mobile Store"), Address: strPtr("12 Market Road"), Phone: strPtr("+919900112233")}
	// Hand-computed as-at positions:
	//   receivables = 31999 + 14500 + 8000 + 2500 = 56999
	//   payables = 51000 + 24000 = 75000
	//   inventoryUnits = 4; inventoryValue = 3000+8000+9500+14500 = 35000
	fxPositions = analytics.Positions{Receivables: 56999, Payables: 75000, InventoryUnits: 4, InventoryValue: 35000}
)

func floatPtr(v float64) *float64 { return &v }

func strPtr(s string) *string { return &s }

func boolPtr(b bool) *bool { return &b }

// FixtureOptions is the fixture's resolvable context (what the override
// closures adjust).
type FixtureOptions struct {
	FY     *analytics.FinancialYearLite
	Period analytics.Period
}

// fxSalesRegister builds the sales register fixture data for a period
// (the register: active invoices; the item sheet: their devices).
func fxSalesRegister(fy *analytics.FinancialYearLite, p analytics.Period) *SalesRegisterData {
	type fxSaleRow struct {
		fyID, id, bill, date, item, customer string
		total, received, balance             float64
		status                               string
		itemIMEI, itemRam, itemColor         string
		itemValue                            float64
	}
	// The scenario: FY 26-27 carries s1..s8 (s4 cancelled); FY 27-28
	// carries s9. Item names join the devices of the invoice.
	scenario := []fxSaleRow{
		{"fy1", "s1", "SAL-2026-27-0001", "2026-10-07", "Samsung Galaxy S22", "Aditya Singh", 35000, 35000, 0, "Paid", "A1", "8/128", "Phantom Black", 35000},
		{"fy1", "s2", "SAL-2026-27-0002", "2026-10-07", "Apple iPhone 13", "Aditya Singh", 31999, 0, 31999, "Unpaid", "A2", "—", "—", 34999},
		{"fy1", "s3", "SAL-2026-27-0003", "2026-09-15", "Realme 12 Pro+", "Aditya Singh", 19500, 5000, 14500, "Partial", "A3", "—", "—", 19500},
		{"fy1", "s5", "SAL-2026-27-0005", "2026-11-20", "Samsung Galaxy S23, Google Pixel 8", "Priya Verma", 60000, 60000, 0, "Paid", "B1", "—", "—", 35000},
		{"fy1", "s6", "SAL-2026-27-0006", "2026-06-20", "Nokia G42", "Aditya Singh", 8000, 0, 8000, "Unpaid", "B8", "—", "—", 8000},
		{"fy1", "s7", "SAL-2026-27-0007", "2026-04-01", "Motorola Moto G84 5G", "Aditya Singh", 15999, 15999, 0, "Paid", "X9", "12/256", "Viva Magenta", 15999},
		{"fy1", "s8", "SAL-2026-27-0008", "2027-03-31", "Realme C55", "Aditya Singh", 2500, 0, 2500, "Unpaid", "X10", "—", "—", 2500},
		// s5's second device (the multi-item join): same invoice row; the
		// item sheet carries it separately below.
		{"fy2", "s9", "SAL-2027-28-0001", "2027-04-01", "—", "Aditya Singh", 5000, 5000, 0, "Paid", "—", "—", "—", 0},
	}
	// s5's item sheet rows: two devices; the register row joins both names.
	d := &SalesRegisterData{}
	for _, s := range scenario {
		if s.fyID != fy.ID || s.date < p.From || s.date > p.To {
			continue
		}
		d.RegisterRows = append(d.RegisterRows, SalesRegisterDocRow{
			Date: s.date, BillNumber: s.bill, ItemName: s.item, Customer: s.customer,
			Total: s.total, Received: s.received, Balance: s.balance, Status: s.status,
		})
		if s.bill == "SAL-2026-27-0005" {
			// The multi-device invoice contributes both item rows.
			d.ItemRows = append(d.ItemRows,
				SaleItemDocRow{BillNumber: s.bill, ItemName: "Samsung Galaxy S23", Imei: "B1", RamRom: "—", Color: "—", SaleValue: 35000},
				SaleItemDocRow{BillNumber: s.bill, ItemName: "Google Pixel 8", Imei: "B5", RamRom: "—", Color: "—", SaleValue: 25000})
		} else if s.itemValue > 0 {
			d.ItemRows = append(d.ItemRows, SaleItemDocRow{
				BillNumber: s.bill, ItemName: strings.SplitN(s.item, ", ", 2)[0],
				Imei: s.itemIMEI, RamRom: s.itemRam, Color: s.itemColor, SaleValue: s.itemValue,
			})
		}
	}
	return d
}

// fxMoneyRegister builds the ledger fixture data for a period.
func fxMoneyRegister(p analytics.Period) *MoneyRegisterData {
	type fxRow struct {
		date, typ, party, refNo, bill, account, mode string
		moneyIn, moneyOut                            *float64
		internal                                     bool
	}
	scenario := []fxRow{
		{"2026-04-01", "Payment In", "Aditya Singh", "RCP-IN-20260401-PI3", "SAL-2026-27-0007", "HDFC Current Account", "UPI", &[]float64{15999}[0], nil, false},
		{"2026-04-01", "Payment Out", "Shree Balaji Mobiles", "RCP-OUT-20260401-PO2", "PUR-2026-27-0005", "HDFC Current Account", "UPI", nil, &[]float64{13500}[0], false},
		{"2026-04-01", "Opening Balance", "—", "—", "—", "Cash", "Cash", &[]float64{20000}[0], nil, true},
		{"2026-06-01-never", "", "", "", "", "", "", nil, nil, false}, // placeholder removed below
		{"2026-10-05", "Payment Out", "Shree Balaji Mobiles", "RCP-OUT-20261005-PO1", "PUR-2026-27-0001", "HDFC Current Account", "UPI", nil, &[]float64{100000}[0], false},
		{"2026-10-07", "Payment In", "Aditya Singh", "RCP-IN-20261007-PI1", "SAL-2026-27-0001", "HDFC Current Account", "UPI", &[]float64{35000}[0], nil, false},
		{"2026-10-09", "Payment In", "Aditya Singh", "RCP-IN-20261009-PI5", "SAL-2026-27-0004", "Cash", "Cash", &[]float64{9999}[0], nil, false},
		{"2026-10-09", "Cancellation Reversal", "Aditya Singh", "—", "SAL-2026-27-0004", "Cash", "Cash", nil, &[]float64{9999}[0], false},
		{"2026-11-03", "Payment In", "Aditya Singh", "RCP-IN-20261103-PI2", "SAL-2026-27-0003", "Cash", "Cash", &[]float64{5000}[0], nil, false},
		{"2026-11-20", "Sale Payment", "Priya Verma", "—", "SAL-2026-27-0005", "HDFC Current Account", "UPI", &[]float64{60000}[0], nil, false},
		{"2026-12-02", "Account Transfer", "—", "—", "—", "HDFC Current Account", "—", nil, &[]float64{15000}[0], true},
		{"2026-12-02", "Account Transfer", "—", "—", "—", "Cash", "Cash", &[]float64{15000}[0], nil, true},
	}
	d := &MoneyRegisterData{}
	for _, r := range scenario {
		if r.date == "" || r.date == "2026-06-01-never" {
			continue
		}
		if r.date < p.From || r.date > p.To {
			continue
		}
		d.Rows = append(d.Rows, MoneyRegisterDocRow{
			Date: r.date, TransactionType: r.typ, Party: r.party, ReferenceNo: r.refNo,
			RelatedBill: r.bill, Account: r.account, PaymentMode: r.mode,
			MoneyIn: r.moneyIn, MoneyOut: r.moneyOut, Internal: r.internal,
		})
		if !r.internal {
			if r.moneyIn != nil {
				d.BusinessIn += *r.moneyIn
			}
			if r.moneyOut != nil {
				d.BusinessOut += *r.moneyOut
			}
		}
	}
	return d
}

// fxInventory builds the registry fixture data (the snapshot lists every
// canonical record; acquisitions filters by each device's own created_at).
func fxInventory() *InventoryData {
	scenario := []InventoryDocRow{
		{Brand: "Samsung", Model: "Galaxy S23", Imei: "B1", RamRom: "—", Color: "—", Acquired: "2026-09-01", Cost: 20000, Source: "purchase", Status: "sold", SaleBill: "SAL-2026-27-0005", SaleDate: "2026-11-20"},
		{Brand: "Vivo", Model: "V25", Imei: "B2", RamRom: "—", Color: "—", Acquired: "2026-10-07", Cost: 3000, Source: "trade_in", Status: "in_stock", SaleBill: "—"},
		{Brand: "Vivo", Model: "V29 5G", Imei: "B7", RamRom: "—", Color: "—", Acquired: "2026-11-15", Cost: 8000, Source: "purchase", Status: "in_stock", SaleBill: "—"},
		{Brand: "Samsung", Model: "Galaxy S22", Imei: "A1", RamRom: "8/128", Color: "Phantom Black", Acquired: "2026-08-01", Cost: 30000, Source: "purchase", Status: "sold", SaleBill: "SAL-2026-27-0001", SaleDate: "2026-10-07"},
		{Brand: "Motorola", Model: "Moto G84 5G", Imei: "X9", RamRom: "12/256", Color: "Viva Magenta", Acquired: "2026-04-01", Cost: 13500, Source: "purchase", Status: "sold", SaleBill: "SAL-2026-27-0007", SaleDate: "2026-04-01"},
		{Brand: "Realme", Model: "C55", Imei: "X10", RamRom: "—", Color: "—", Acquired: "2026-06-18", Cost: 2000, Source: "trade_in", Status: "sold", SaleBill: "SAL-2026-27-0008", SaleDate: "2027-03-31"},
		{Brand: "Samsung", Model: "Galaxy M14", Imei: "X11", RamRom: "6/128", Color: "Arctic Blue", Acquired: "2027-01-15", Cost: 9500, Source: "purchase", Status: "in_stock", SaleBill: "—"},
		{Brand: "Poco", Model: "X6 5G", Imei: "X12", RamRom: "8/256", Color: "Black", Acquired: "2027-01-15", Cost: 14500, Source: "purchase", Status: "in_stock", SaleBill: "—"},
	}
	return &InventoryData{Rows: scenario, InStockUnits: 4, InStockCost: 35000}
}

// fxPurchaseRegister builds the purchase register fixture data for a
// period (real bills only — the virtual PUR-TRD bill and the recovery
// bill are excluded by construction).
func fxPurchaseRegister(p analytics.Period) *PurchaseRegisterData {
	type fxRow struct {
		date, bill, item, supplier string
		total, paid, balance       float64
		status                     string
	}
	scenario := []fxRow{
		{"2026-04-01", "PUR-2026-27-0005", "Motorola Moto G84 5G", "Shree Balaji Mobiles", 13500, 13500, 0, "Paid"},
		{"2026-10-05", "PUR-2026-27-0001", "Samsung Galaxy S22", "Shree Balaji Mobiles", 100000, 100000, 0, "Paid"},
		{"2026-11-10", "PUR-2026-27-0002", "Apple iPhone 13", "Shree Balaji Mobiles", 91000, 40000, 51000, "Partial"},
		{"2027-01-15", "PUR-2026-27-0004", "Samsung Galaxy M14, Poco X6 5G", "Shree Balaji Mobiles", 24000, 0, 24000, "Unpaid"},
	}
	d := &PurchaseRegisterData{}
	for _, r := range scenario {
		if r.date < p.From || r.date > p.To {
			continue
		}
		d.RegisterRows = append(d.RegisterRows, PurchaseDocRow{
			Date: r.date, BillNumber: r.bill, ItemName: r.item, Supplier: r.supplier,
			Total: r.total, Paid: r.paid, Balance: r.balance, Status: r.status,
		})
		if r.bill == "PUR-2026-27-0004" {
			d.ItemRows = append(d.ItemRows,
				PurchaseItemDocRow{BillNumber: r.bill, ItemName: "Samsung Galaxy M14", Imei: "X11", RamRom: "6/128", Color: "Arctic Blue", Cost: floatPtr(9500)},
				PurchaseItemDocRow{BillNumber: r.bill, ItemName: "Poco X6 5G", Imei: "X12", RamRom: "8/256", Color: "Black", Cost: floatPtr(14500)})
		} else {
			name := strings.SplitN(r.item, ", ", 2)[0]
			var imei, ram, color string
			var cost *float64
			switch r.bill {
			case "PUR-2026-27-0001":
				imei, ram, color, cost = "X1", "8/128", "Phantom Black", floatPtr(30000)
			case "PUR-2026-27-0002":
				imei, cost = "X2", floatPtr(28500)
			case "PUR-2026-27-0005":
				imei, ram, color, cost = "X9", "12/256", "Viva Magenta", floatPtr(13500)
			}
			d.ItemRows = append(d.ItemRows, PurchaseItemDocRow{
				BillNumber: r.bill, ItemName: name, Imei: imei, RamRom: ram, Color: color, Cost: cost,
			})
		}
	}
	return d
}

// fxSummary builds the Business Summary fixture data for a period (the
// metrics derive from the same scenario rows, period-filtered).
func fxSummary(p analytics.Period) BusinessSummaryData {
	d := BusinessSummaryData{Positions: fxPositions}
	for _, r := range fxSalesRegister(fxFY, p).RegisterRows {
		d.Sales.TotalSales += r.Total
		d.Sales.InvoiceCount++
	}
	for _, r := range fxPurchaseRegister(p).RegisterRows {
		d.Purchases.TotalPurchases += r.Total
		d.Purchases.BillCount++
	}
	// The money flows are PAYMENTS rows (payment-date attribution), never
	// the ledger's internal movements.
	paymentsIn := []struct {
		date   string
		amount float64
	}{
		{"2026-04-01", 15999}, {"2026-10-07", 35000}, {"2026-10-09", 9999}, {"2026-11-03", 5000}, {"2026-11-20", 60000},
	}
	paymentsOut := []struct {
		date   string
		amount float64
	}{
		{"2026-04-01", 13500}, {"2026-10-05", 100000},
	}
	for _, r := range paymentsIn {
		if r.date >= p.From && r.date <= p.To {
			d.Money.MoneyIn += r.amount
			d.Money.PaymentsInCount++
		}
	}
	for _, r := range paymentsOut {
		if r.date >= p.From && r.date <= p.To {
			d.Money.MoneyOut += r.amount
			d.Money.PaymentsOutCount++
		}
	}
	d.Money.NetMovement = d.Money.MoneyIn - d.Money.MoneyOut
	return d
}

func buildFixture(overrides func(o *FixtureOptions)) (ReportMeta, map[ReportID]ReportDataset) {
	opts := FixtureOptions{FY: fxFY, Period: fxPeriod}
	if overrides != nil {
		overrides(&opts)
	}
	inputs := ReportBuildInputs{
		Store:       fxStore,
		FY:          opts.FY,
		Period:      opts.Period,
		Today:       fxToday,
		GeneratedAt: fxGeneratedAt,
	}
	meta := reportMeta(inputs)
	out := map[ReportID]ReportDataset{}
	out[BusinessSummary] = buildBusinessSummary(fxSummary(opts.Period), inputs)
	out[SalesRegister] = buildSalesRegister(fxSalesRegister(opts.FY, opts.Period), inputs)
	out[MoneyRegister] = buildMoneyRegister(fxMoneyRegister(opts.Period), inputs)
	inv := fxInventory()
	out[InventorySnapshot] = buildInventorySnapshot(inv, inputs)
	acq := &InventoryData{InStockUnits: inv.InStockUnits, InStockCost: inv.InStockCost}
	for _, r := range inv.Rows {
		if r.Acquired >= opts.Period.From && r.Acquired <= opts.Period.To {
			acq.Rows = append(acq.Rows, r)
		}
	}
	out[InventoryAcquisitions] = buildInventoryAcquisitions(acq, inputs)
	out[PurchaseRegister] = buildPurchaseRegister(fxPurchaseRegister(opts.Period), inputs)
	return meta, out
}

func fixtureTable(t *testing.T, ds ReportDataset, sheetIndex int) *TableBlock {
	t.Helper()
	if sheetIndex >= len(ds.Sheets) {
		t.Fatalf("no sheet %d", sheetIndex)
	}
	for _, block := range ds.Sheets[sheetIndex].Blocks {
		if tbl, ok := block.(*TableBlock); ok {
			return tbl
		}
	}
	t.Fatalf("no table block on sheet %d", sheetIndex)
	return nil
}

func fixtureSummary(ds ReportDataset, sheetIndex int, label string) (any, bool) {
	if sheetIndex >= len(ds.Sheets) {
		return nil, false
	}
	for _, block := range ds.Sheets[sheetIndex].Blocks {
		if summary, ok := block.(*SummaryBlock); ok {
			for _, row := range summary.Rows {
				if row.Label == label {
					return row.Value, true
				}
			}
		}
	}
	return nil, false
}

// ── The catalogue ────────────────────────────────────────────────────────────

func TestReportCatalogue(t *testing.T) {
	want := []ReportID{BusinessSummary, SalesRegister, MoneyRegister, InventorySnapshot, InventoryAcquisitions, PurchaseRegister}
	for i, id := range want {
		if Catalogue[i].ID != id {
			t.Errorf("catalogue[%d] = %q, want %q", i, Catalogue[i].ID, id)
		}
	}
	info, _ := ReportInfoOf(InventorySnapshot)
	if info.DateKind != DateKindAsOf {
		t.Error("only the inventory snapshot is an as-of report")
	}
	for _, r := range Catalogue {
		if r.ID != InventorySnapshot && r.DateKind != DateKindPeriod {
			t.Errorf("%q must be a period report", r.ID)
		}
	}
}

// ── Business Summary ─────────────────────────────────────────────────────────

func TestBusinessSummaryFixture(t *testing.T) {
	_, reports := buildFixture(nil)
	ds := reports[BusinessSummary]
	if len(ds.Sheets) != 1 || ds.Sheets[0].Name != "Summary" {
		t.Fatalf("sheets: %+v", ds.Sheets)
	}
	cases := []struct {
		label string
		want  float64
	}{
		{"Sales Value", 172998},       // 35000+31999+19500+60000+8000+15999+2500
		{"Purchase Value", 228500},    // 100000+91000+13500+24000
		{"Payments Received", 125998}, // 35000+5000+15999+60000+9999
		{"Payments Made", 113500},     // 100000+13500
		{"Customer Outstanding", 56999},
		{"Supplier Outstanding", 75000},
		{"In-stock inventory records", 4},
		{"Recorded acquisition cost of in-stock inventory", 35000},
	}
	for _, c := range cases {
		value, ok := fixtureSummary(ds, 0, c.label)
		if !ok {
			t.Fatalf("missing summary row %q", c.label)
		}
		got, num := toFloat(value)
		if !num || got != c.want {
			t.Errorf("%s = %v (%T), want %v", c.label, value, value, c.want)
		}
	}
	// The position note wording (0023).
	var positionNotes string
	for _, block := range ds.Sheets[0].Blocks {
		if s, ok := block.(*SummaryBlock); ok && s.Title == "Current Position" {
			positionNotes = strings.Join(s.Notes, " ")
		}
	}
	if !strings.Contains(positionNotes, "Outstanding balances are the CURRENT position across ALL financial years as of the generation date") {
		t.Errorf("position note: %q", positionNotes)
	}
	if !strings.Contains(positionNotes, "old unpaid invoices stay collectible until settled") {
		t.Errorf("position note: %q", positionNotes)
	}
}

func toFloat(v any) (float64, bool) {
	switch x := v.(type) {
	case float64:
		return x, true
	case int:
		return float64(x), true
	default:
		return 0, false
	}
}

// ── Sales Register ───────────────────────────────────────────────────────────

func TestSalesRegisterFixture(t *testing.T) {
	_, reports := buildFixture(nil)
	ds := reports[SalesRegister]
	if ds.Sheets[0].Name != "Sales Register" || ds.Sheets[1].Name != "Sale Items" {
		t.Fatalf("sheet order: %+v", ds.Sheets)
	}
	register := fixtureTable(t, ds, 0)
	wantHeaders := []string{"Date", "Invoice No.", "Item Name", "Customer", "Total Amount", "Received", "Balance", "Status"}
	for i, h := range wantHeaders {
		if register.Columns[i].Header != h {
			t.Errorf("column %d = %q, want %q", i, register.Columns[i].Header, h)
		}
	}
	if len(register.Rows) != 7 {
		t.Fatalf("register rows = %d, want 7", len(register.Rows))
	}
	var total, received, balance float64
	for _, r := range register.Rows {
		total += r["total"].(float64)
		received += r["received"].(float64)
		balance += r["balance"].(float64)
	}
	if total != 172998 || received != 115999 || balance != 56999 {
		t.Errorf("totals: %v/%v/%v", total, received, balance)
	}
	if received+balance != total {
		t.Error("register must reconcile: received + balance == total")
	}
	// Ordering by business date, then bill number.
	wantOrder := []string{
		"SAL-2026-27-0007", // 2026-04-01
		"SAL-2026-27-0006", // 2026-06-20
		"SAL-2026-27-0003", // 2026-09-15
		"SAL-2026-27-0001", // 2026-10-07 (before 0002, same date)
		"SAL-2026-27-0002",
		"SAL-2026-27-0005", // 2026-11-20
		"SAL-2026-27-0008", // 2027-03-31
	}
	for i, bill := range wantOrder {
		if register.Rows[i]["billNumber"] != bill {
			t.Errorf("row %d bill = %v, want %q", i, register.Rows[i]["billNumber"], bill)
		}
	}
	// Multi-item invoices join readably; the total appears exactly once.
	s5 := map[string]any{}
	for _, r := range register.Rows {
		if r["billNumber"] == "SAL-2026-27-0005" {
			s5 = r
		}
	}
	if s5["itemName"] != "Samsung Galaxy S23, Google Pixel 8" {
		t.Errorf("multi-item join: %v", s5["itemName"])
	}
	sixtyCount := 0
	for _, r := range register.Rows {
		if r["total"] == 60000.0 {
			sixtyCount++
		}
	}
	if sixtyCount != 1 {
		t.Errorf("60000 appears %d times, want exactly 1", sixtyCount)
	}
	// Exclusions.
	for _, r := range register.Rows {
		if r["billNumber"] == "SAL-2026-27-0004" || r["billNumber"] == "SAL-2027-28-0001" {
			t.Errorf("excluded bill rendered: %v", r["billNumber"])
		}
	}

	// The D1 defect by construction: the item sheet total (Σ sold_price)
	// differs from the register total by the trade-in credit/discount —
	// with NO adjustment column anywhere.
	items := fixtureTable(t, ds, 1)
	var itemValue float64
	for _, r := range items.Rows {
		itemValue += r["saleValue"].(float64)
	}
	if itemValue != 175998 {
		t.Errorf("item sheet total = %v, want 175998 (D1: differs from register 172998 by the 3000 credit)", itemValue)
	}
	if itemValue == total {
		t.Error("D1: item sheet total unexpectedly equals the register total")
	}
	for _, col := range items.Columns {
		if strings.Contains(strings.ToLower(col.Header), "credit") || strings.Contains(strings.ToLower(col.Header), "discount") {
			t.Errorf("D1 must be preserved: no adjustment column, found %q", col.Header)
		}
	}
	// Item rows carry identifiers, never invoice totals.
	for _, r := range items.Rows {
		if r["saleValue"] == 60000.0 {
			t.Error("invoice-level amount on item rows")
		}
		if r["itemName"] == "Vivo V29 5G" {
			t.Error("cancelled sale's device must not appear")
		}
	}
}

// ── Money Register ───────────────────────────────────────────────────────────

func TestMoneyRegisterFixture(t *testing.T) {
	_, reports := buildFixture(nil)
	ds := reports[MoneyRegister]
	if len(ds.Sheets) != 1 || ds.Sheets[0].Name != "Money Register" {
		t.Fatalf("sheets: %+v", ds.Sheets)
	}
	table := fixtureTable(t, ds, 0)
	if len(table.Rows) != 11 {
		t.Fatalf("ledger rows = %d, want 11", len(table.Rows))
	}

	byRef := func(ref string) map[string]any {
		for _, r := range table.Rows {
			if r["referenceNo"] == ref {
				return r
			}
		}
		return nil
	}
	// A later payment_in: party from the payment, bill from the sale.
	pi1 := byRef("RCP-IN-20261007-PI1")
	if pi1 == nil {
		t.Fatal("pi1 row missing")
	}
	if pi1["transactionType"] != "Payment In" || pi1["party"] != "Aditya Singh" || pi1["relatedBill"] != "SAL-2026-27-0001" {
		t.Errorf("pi1: %v", pi1)
	}
	if pi1["account"] != "HDFC Current Account" || pi1["paymentMode"] != "UPI" {
		t.Errorf("pi1 account/mode: %v/%v", pi1["account"], pi1["paymentMode"])
	}
	if pi1["moneyIn"] != 35000.0 || pi1["moneyOut"] != nil {
		t.Errorf("pi1 money: %v/%v", pi1["moneyIn"], pi1["moneyOut"])
	}

	// Sale-at-creation payment.
	var salePay map[string]any
	for _, r := range table.Rows {
		if r["transactionType"] == "Sale Payment" {
			salePay = r
		}
	}
	if salePay == nil || salePay["party"] != "Priya Verma" || salePay["relatedBill"] != "SAL-2026-27-0005" {
		t.Errorf("sale payment: %v", salePay)
	}
	if salePay["moneyIn"] != 60000.0 || salePay["referenceNo"] != "\u2014" {
		t.Errorf("sale payment money/ref: %v/%v", salePay["moneyIn"], salePay["referenceNo"])
	}

	// Retained payment + compensating reversal (net zero).
	retained := byRef("RCP-IN-20261009-PI5")
	var reversal map[string]any
	for _, r := range table.Rows {
		if r["transactionType"] == "Cancellation Reversal" {
			reversal = r
		}
	}
	if retained == nil || reversal == nil {
		t.Fatal("retained/reversal rows missing")
	}
	if retained["moneyIn"].(float64)-reversal["moneyOut"].(float64) != 0 {
		t.Errorf("retained − reversal must net zero")
	}
	if reversal["relatedBill"] != "SAL-2026-27-0004" {
		t.Errorf("reversal bill: %v", reversal["relatedBill"])
	}

	// Modeless cash payment.
	cash := byRef("RCP-IN-20261103-PI2")
	if cash == nil || cash["paymentMode"] != "Cash" {
		t.Errorf("cash row: %v", cash)
	}

	// Payment out with its receipt reference.
	po1 := byRef("RCP-OUT-20261005-PO1")
	if po1 == nil || po1["relatedBill"] != "PUR-2026-27-0001" || po1["moneyOut"] != 100000.0 {
		t.Errorf("po1: %v", po1)
	}

	// Internal transfers + opening balances: listed, excluded from totals.
	var moneyIn, moneyOut float64
	for _, r := range table.Rows {
		if r["internal"].(int) == 1 {
			continue
		}
		if v, ok := r["moneyIn"].(float64); ok {
			moneyIn += v
		}
		if v, ok := r["moneyOut"].(float64); ok {
			moneyOut += v
		}
	}
	if moneyIn != 125998 || moneyOut != 123499 {
		t.Errorf("business totals: %v/%v, want 125998/123499", moneyIn, moneyOut)
	}
	net, ok := fixtureSummary(ds, 0, "Net Movement")
	if !ok {
		t.Fatal("Net Movement summary missing")
	}
	if net.(float64) != 2499 {
		t.Errorf("Net Movement = %v, want 2499", net)
	}

	// Period filtering by the actual transaction date.
	_, windowed := buildFixture(func(o *FixtureOptions) {
		o.Period = analytics.Period{Preset: analytics.PresetCustom, DateRange: analytics.DateRange{From: "2026-06-01", To: "2026-10-31"}}
	})
	wRows := fixtureTable(t, windowed[MoneyRegister], 0).Rows
	for _, r := range wRows {
		if r["referenceNo"] == "RCP-IN-20261103-PI2" {
			t.Error("November payment leaked into a June-October window")
		}
		if r["transactionType"] == "Account Transfer" {
			t.Error("December transfer leaked into a June-October window")
		}
	}
}

// ── Inventory Snapshot / Acquisitions ────────────────────────────────────────

func TestInventorySnapshotFixture(t *testing.T) {
	_, reports := buildFixture(nil)
	ds := reports[InventorySnapshot]
	if ds.Sheets[0].Name != "Inventory Register" {
		t.Fatalf("sheets: %+v", ds.Sheets)
	}
	if ds.AsOf != fxToday {
		t.Errorf("AsOf = %q, want %q", ds.AsOf, fxToday)
	}
	table := fixtureTable(t, ds, 0)
	if len(table.Rows) != 8 {
		t.Fatalf("snapshot rows = %d, want 8", len(table.Rows))
	}
	inStock, sold := 0, 0
	var allCost float64
	for _, r := range table.Rows {
		allCost += r["cost"].(float64)
		switch r["status"] {
		case "In Stock":
			inStock++
			if r["saleBill"] != "\u2014" || r["saleDate"] != nil {
				t.Errorf("in-stock record must have honest blanks: %v", r)
			}
		case "Sold":
			sold++
		}
	}
	if inStock != 4 || sold != 4 {
		t.Errorf("status split: %d/%d, want 4/4", inStock, sold)
	}
	if allCost != 100500 {
		t.Errorf("all-records cost = %v, want 100500", allCost)
	}
	// Sold records carry sale references (the fold covers their sales).
	var g84 map[string]any
	for _, r := range table.Rows {
		if r["model"] == "Moto G84 5G" {
			g84 = r
		}
	}
	if g84 == nil || g84["saleBill"] != "SAL-2026-27-0007" {
		t.Errorf("g84 sale ref: %v", g84)
	}
	if d, ok := g84["saleDate"].(time.Time); !ok || d != time.Date(2026, 4, 1, 0, 0, 0, 0, time.UTC) {
		t.Errorf("g84 sale date: %v", g84["saleDate"])
	}
	// The D3 defect by construction: the sale reference resolves only from
	// the FY-scoped fold — for items sold in a different FY there is no
	// global projection. (This fixture's sales are all in FY 26-27, so the
	// resolution succeeds; the live-baseline parity harness covers the
	// cross-FY blank case.)
}

func TestInventoryAcquisitionsFixture(t *testing.T) {
	_, reports := buildFixture(nil)
	ds := reports[InventoryAcquisitions]
	if ds.Sheets[0].Name != "Inventory Acquisitions" {
		t.Fatalf("sheets: %+v", ds.Sheets)
	}
	table := fixtureTable(t, ds, 0)
	if len(table.Rows) != 8 {
		t.Fatalf("acquisition rows = %d, want 8", len(table.Rows))
	}
	if v, ok := fixtureSummary(ds, 0, "Acquired records"); !ok || v.(int) != 8 {
		t.Errorf("Acquired records: %v", v)
	}
	if v, ok := fixtureSummary(ds, 0, "Still in stock"); !ok || v.(int) != 4 {
		t.Errorf("Still in stock: %v", v)
	}
	if v, ok := fixtureSummary(ds, 0, "Already sold"); !ok || v.(int) != 4 {
		t.Errorf("Already sold: %v", v)
	}
	if v, ok := fixtureSummary(ds, 0, "Recorded acquisition cost"); !ok || v.(float64) != 100500 {
		t.Errorf("Recorded acquisition cost: %v", v)
	}

	// Filters by the qualifying acquisition date.
	_, windowed := buildFixture(func(o *FixtureOptions) {
		o.Period = analytics.Period{Preset: analytics.PresetCustom, DateRange: analytics.DateRange{From: "2027-01-01", To: "2027-03-31"}}
	})
	wRows := fixtureTable(t, windowed[InventoryAcquisitions], 0).Rows
	if len(wRows) != 2 {
		t.Fatalf("windowed acquisitions = %d, want 2", len(wRows))
	}
	for _, r := range wRows {
		if r["status"] != "In Stock" {
			t.Errorf("windowed rows must be in stock: %v", r)
		}
		if r["model"] != "Galaxy M14" && r["model"] != "X6 5G" {
			t.Errorf("windowed model: %v", r["model"])
		}
	}
}

// ── Purchase Register ────────────────────────────────────────────────────────

func TestPurchaseRegisterFixture(t *testing.T) {
	_, reports := buildFixture(nil)
	ds := reports[PurchaseRegister]
	if ds.Sheets[0].Name != "Purchase Register" || ds.Sheets[1].Name != "Purchase Items" {
		t.Fatalf("sheet order: %+v", ds.Sheets)
	}
	register := fixtureTable(t, ds, 0)
	if len(register.Rows) != 4 {
		t.Fatalf("register rows = %d, want 4", len(register.Rows))
	}
	var total, paid, balance float64
	byState := map[string]int{}
	for _, r := range register.Rows {
		total += r["total"].(float64)
		paid += r["paid"].(float64)
		balance += r["balance"].(float64)
		byState[r["status"].(string)]++
		if strings.HasPrefix(r["billNumber"].(string), "PUR-TRD-") {
			t.Errorf("virtual bill rendered: %v", r["billNumber"])
		}
		if r["billNumber"] == "PUR-26-27-0006" {
			t.Error("recovery bill (plain numbering, all trade-in items) must be excluded by the relationship rule")
		}
	}
	if total != 228500 || paid != 153500 || balance != 75000 {
		t.Errorf("totals: %v/%v/%v", total, paid, balance)
	}
	if paid+balance != total {
		t.Error("register must reconcile")
	}
	if byState["Paid"] != 2 || byState["Partial"] != 1 || byState["Unpaid"] != 1 {
		t.Errorf("state spectrum: %v", byState)
	}
	// Multi-device bill contributes its total exactly once.
	p4count := 0
	for _, r := range register.Rows {
		if r["total"] == 24000.0 {
			p4count++
		}
		if r["billNumber"] == "PUR-2026-27-0004" && r["itemName"] != "Samsung Galaxy M14, Poco X6 5G" {
			t.Errorf("multi-device join: %v", r["itemName"])
		}
	}
	if p4count != 1 {
		t.Errorf("24000 appears %d times, want 1", p4count)
	}

	// Item sheet: item-level costs only.
	items := fixtureTable(t, ds, 1)
	if len(items.Rows) != 5 {
		t.Fatalf("item rows = %d, want 5", len(items.Rows))
	}
	var cost float64
	for _, r := range items.Rows {
		cost += r["cost"].(float64)
		if r["cost"] == 100000.0 || r["cost"] == 91000.0 || r["cost"] == 24000.0 {
			t.Errorf("bill-level amount on item rows: %v", r["cost"])
		}
		if r["itemName"] == "Vivo V25" {
			t.Error("virtual-bill device must not appear")
		}
	}
	if cost != 96000 {
		t.Errorf("item cost total = %v, want 96000", cost)
	}
}

// ── FY boundary matrix ───────────────────────────────────────────────────────

func TestFYBoundaryMatrix(t *testing.T) {
	fyRange := analytics.DateRange{From: fxFrom, To: fxTo}
	cases := []struct {
		date string
		want bool
	}{
		{"2026-03-31", false},
		{"2026-04-01", true},
		{"2027-03-31", true},
		{"2027-04-01", false},
	}
	for _, c := range cases {
		if got := analytics.DateInRange(c.date, fyRange); got != c.want {
			t.Errorf("DateInRange(%q) = %v, want %v", c.date, got, c.want)
		}
	}

	// The 1 April 2027 record appears when the NEXT financial year is
	// selected — and never the 31 March 2027 record of the previous year.
	range2728 := ResolveExportPeriod(ExportFinancialYear, fxFY2728, analytics.DateRange{}, fxToday)
	if range2728.From != "2027-04-01" || range2728.To != "2028-03-31" {
		t.Errorf("FY 27-28 range: %+v", range2728)
	}
	_, fy2728 := buildFixture(func(o *FixtureOptions) {
		o.Period = analytics.Period{Preset: analytics.PresetCustom, DateRange: range2728}
		o.FY = fxFY2728
	})
	rows := fixtureTable(t, fy2728[SalesRegister], 0).Rows
	hasApr1, hasMar31 := false, false
	for _, r := range rows {
		switch r["billNumber"] {
		case "SAL-2027-28-0001":
			hasApr1 = true
			if d, ok := r["date"].(time.Time); !ok || d != time.Date(2027, 4, 1, 0, 0, 0, 0, time.UTC) {
				t.Errorf("boundary date must be the exact UTC business day: %v", r["date"])
			}
		case "SAL-2026-27-0008":
			hasMar31 = true
		}
	}
	if !hasApr1 || hasMar31 {
		t.Errorf("FY 27-28 register: hasApr1=%v hasMar31=%v (want true/false)", hasApr1, hasMar31)
	}
}

// ── Export period model ──────────────────────────────────────────────────────

func TestResolveExportPeriodPresets(t *testing.T) {
	if got := ResolveExportPeriod(ExportThisMonth, fxFY, analytics.DateRange{}, "2026-12-06"); got.From != "2026-12-01" || got.To != "2026-12-31" {
		t.Errorf("this-month: %+v", got)
	}
	if got := ResolveExportPeriod(ExportLastMonth, fxFY, analytics.DateRange{}, "2026-12-06"); got.From != "2026-11-01" || got.To != "2026-11-30" {
		t.Errorf("last-month: %+v", got)
	}
	// January looks back into the previous calendar YEAR.
	if got := ResolveExportPeriod(ExportLastMonth, fxFY, analytics.DateRange{}, "2027-01-15"); got.From != "2026-12-01" || got.To != "2026-12-31" {
		t.Errorf("last-month over year boundary: %+v", got)
	}
	// Empty windows are representable (never silently widened).
	empty := ResolveExportPeriod(ExportThisMonth, fxFY2728, analytics.DateRange{}, "2026-12-06")
	if empty.From <= empty.To {
		t.Errorf("December 2026 vs FY 27-28 must be empty: %+v", empty)
	}
	outside := ResolveExportPeriod(ExportCustom, fxFY, analytics.DateRange{From: "2026-01-01", To: "2026-03-31"}, fxToday)
	if outside.From <= outside.To {
		t.Errorf("a range entirely before the FY must stay empty: %+v", outside)
	}
	// Inverted custom ranges auto-order.
	if got := ResolveExportPeriod(ExportCustom, fxFY, analytics.DateRange{From: "2026-10-31", To: "2026-10-01"}, fxToday); got.From != "2026-10-01" || got.To != "2026-10-31" {
		t.Errorf("inverted range: %+v", got)
	}
}

// ── Filenames ────────────────────────────────────────────────────────────────

func TestReportFilename(t *testing.T) {
	cases := []struct {
		report ReportID
		asOf   string
		want   string
	}{
		{SalesRegister, "", "ABC-Mobile-Store_Sales_Register_FY2026-2027.xlsx"},
		{MoneyRegister, "", "ABC-Mobile-Store_Money_Register_FY2026-2027.xlsx"},
		{BusinessSummary, "", "ABC-Mobile-Store_Business_Summary_FY2026-2027.xlsx"},
		{PurchaseRegister, "", "ABC-Mobile-Store_Purchase_Register_FY2026-2027.xlsx"},
		{InventoryAcquisitions, "", "ABC-Mobile-Store_Inventory_Acquisitions_FY2026-2027.xlsx"},
		{InventorySnapshot, fxToday, "ABC-Mobile-Store_Inventory_Snapshot_2026-12-06.xlsx"},
	}
	for _, c := range cases {
		info, _ := ReportInfoOf(c.report)
		got := ReportFilename(fxStore, info, fxFY, fxPeriod.DateRange, c.asOf)
		if got != c.want {
			t.Errorf("%s filename = %q, want %q", c.report, got, c.want)
		}
	}
	// Clean (never fictional) without a store.
	noStore := StoreBranding{}
	if got := ReportFilename(noStore, mustInfo(SalesRegister), fxFY, fxPeriod.DateRange, ""); got != "Sales_Register_FY2026-2027.xlsx" {
		t.Errorf("no-store filename = %q", got)
	}
	// Unsafe store names sanitized but recognizable.
	messy := StoreBranding{Name: strPtr("ACME/Phones: Pvt \"Ltd\"")}
	if got := Slug(*messy.Name); got != "ACME-Phones-Pvt-Ltd" {
		t.Errorf("slug = %q", got)
	}
	if got := ReportFilename(messy, mustInfo(MoneyRegister), fxFY, fxPeriod.DateRange, ""); got != "ACME-Phones-Pvt-Ltd_Money_Register_FY2026-2027.xlsx" {
		t.Errorf("messy filename = %q", got)
	}
	// The D4 defect by construction: period reports always embed the FY
	// fragment (never the custom range); snapshots only the As-of date.
	custom := analytics.Period{Preset: analytics.PresetCustom, DateRange: analytics.DateRange{From: "2026-06-28", To: "2026-08-14"}}
	if got := ReportFilename(fxStore, mustInfo(SalesRegister), fxFY, custom.DateRange, ""); got != "ABC-Mobile-Store_Sales_Register_FY2026-2027.xlsx" {
		t.Errorf("D4: custom-period filename = %q (must stay the FY fragment)", got)
	}
	if got := FYFilenameFragment(nil, fxPeriod.DateRange); got != "FY2026-2027" {
		t.Errorf("fy fragment fallback = %q", got)
	}
}

func mustInfo(id ReportID) ReportInfo {
	info, _ := ReportInfoOf(id)
	return info
}

// ── Purchase trend ───────────────────────────────────────────────────────────

// TestPurchaseTrendFixture moved to the analytics package
// (composePurchaseTrend test with synthetic buckets — the SQL bucketing
// is covered by the analytics parity test over the live baseline).

func TestReceiptNumbers(t *testing.T) {
	if got := analytics.ReceiptNumber("pi1", "in", "2026-10-07"); got != "RCP-IN-20261007-PI1" {
		t.Errorf("receipt number = %q", got)
	}
	if got := analytics.ReceiptNumber("1b100000-0000-4000-8000-000000000012", "out", "2026-04-01"); got != "RCP-OUT-20260401-1B100000" {
		t.Errorf("receipt number = %q", got)
	}
}
