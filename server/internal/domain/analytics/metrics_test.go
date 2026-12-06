// The metric layer's unit tests — ported from the reference vitest suite
// (analyticsMetrics.test.ts): the CANON (cancellation correctness,
// business dates, virtual-acquisition exclusion, canonical-device ageing,
// stored-due balances, bucketing) pinned at the pure-function level.
package analytics

import (
	"testing"
)

var fyRange = DateRange{From: "2026-04-01", To: "2027-03-31"}

func mkSale(partial SaleRow) SaleRow {
	s := SaleRow{
		ID: "s1", BillNumber: "SAL-2026-27-0001", Date: "2026-10-07", PartyID: "p1",
		PartyName: strPtr("Aditya Singh"), Total: 10000, Discount: 0, TradeInCredit: 0,
		FinalTotal: 10000, Paid: 10000, Due: 0, Status: "active",
		CreatedAt: "2026-10-07T10:00:00Z",
	}
	if partial.ID != "" {
		s.ID = partial.ID
	}
	if partial.BillNumber != "" {
		s.BillNumber = partial.BillNumber
	}
	if partial.Date != "" {
		s.Date = partial.Date
	}
	if partial.PartyID != "" {
		s.PartyID = partial.PartyID
	}
	if partial.PartyName != nil {
		s.PartyName = partial.PartyName
	}
	if partial.Total != 0 {
		s.Total = partial.Total
	}
	if partial.Discount != 0 {
		s.Discount = partial.Discount
	}
	if partial.TradeInCredit != 0 {
		s.TradeInCredit = partial.TradeInCredit
	}
	if partial.FinalTotal != 0 {
		s.FinalTotal = partial.FinalTotal
	}
	if partial.Paid != 0 {
		s.Paid = partial.Paid
	}
	if partial.Due != 0 {
		s.Due = partial.Due
	}
	if partial.Status != "" {
		s.Status = partial.Status
	}
	return s
}

func mkPurchase(partial PurchaseRow) PurchaseRow {
	p := PurchaseRow{
		ID: "pu1", BillNumber: "PUR-2026-27-0001", Date: "2026-10-07", PartyID: "p2",
		PartyName: strPtr("Shree Balaji Mobiles"), Total: 50000, Paid: 50000, Due: 0,
		Status: "active", CreatedAt: "2026-10-07T10:00:00Z",
	}
	if partial.ID != "" {
		p.ID = partial.ID
	}
	if partial.BillNumber != "" {
		p.BillNumber = partial.BillNumber
	}
	if partial.Date != "" {
		p.Date = partial.Date
	}
	if partial.PartyID != "" {
		p.PartyID = partial.PartyID
	}
	if partial.PartyName != nil {
		p.PartyName = partial.PartyName
	}
	if partial.Total != 0 {
		p.Total = partial.Total
	}
	if partial.Paid != 0 {
		p.Paid = partial.Paid
	}
	if partial.Due != 0 {
		p.Due = partial.Due
	}
	if partial.Status != "" {
		p.Status = partial.Status
	}
	if partial.IsVirtual {
		p.IsVirtual = true
	}
	return p
}

func mkItem(partial InventoryRow) InventoryRow {
	i := InventoryRow{
		ID: "i1", Brand: "Samsung", Model: "Galaxy S22", IMEI: "111111111111111",
		RAMROM: strPtr("8/128"), PurchasePrice: 20000, BaseSellingPrice: 25000,
		Status: "in_stock", Source: "purchase", CreatedAt: "2026-09-01T00:00:00Z",
		FinancialYearID: "fy1",
	}
	if partial.ID != "" {
		i.ID = partial.ID
	}
	if partial.Brand != "" {
		i.Brand = partial.Brand
	}
	if partial.Model != "" {
		i.Model = partial.Model
	}
	if partial.PurchasePrice != 0 {
		i.PurchasePrice = partial.PurchasePrice
	}
	if partial.BaseSellingPrice != 0 {
		i.BaseSellingPrice = partial.BaseSellingPrice
	}
	if partial.Status != "" {
		i.Status = partial.Status
	}
	if partial.Source != "" {
		i.Source = partial.Source
	}
	if partial.CreatedAt != "" {
		i.CreatedAt = partial.CreatedAt
	}
	return i
}

func strPtr(s string) *string { return &s }

func TestDateInRangeInclusive(t *testing.T) {
	cases := []struct {
		date string
		want bool
	}{
		{"2026-10-07", true},
		{"2026-04-01", true},
		{"2027-03-31", true},
		{"2026-03-31", false},
		{"2027-04-01", false},
		// PostgREST DATE strings sometimes carry a time part — normalized.
		{"2026-10-07T00:00:00.000Z", true},
	}
	for _, c := range cases {
		if got := DateInRange(c.date, fyRange); got != c.want {
			t.Errorf("DateInRange(%q) = %v, want %v", c.date, got, c.want)
		}
	}
}

func TestMonthsInRange(t *testing.T) {
	months := MonthsInRange(fyRange)
	if len(months) != 12 {
		t.Fatalf("FY months = %d, want 12", len(months))
	}
	if months[0] != "2026-04" || months[11] != "2027-03" {
		t.Errorf("months bounds = %q..%q, want 2026-04..2027-03", months[0], months[11])
	}
	if got := MonthsInRange(DateRange{From: "2027-04-01", To: "2026-04-01"}); len(got) != 0 {
		t.Errorf("inverted range months = %d, want 0", len(got))
	}
}

func TestDaysBetween(t *testing.T) {
	cases := []struct {
		a, b string
		want int
	}{
		{"2026-09-07", "2026-10-07", 30},
		{"2026-10-07", "2026-10-07", 0},
		{"2026-10-07", "2026-09-07", -30},
	}
	for _, c := range cases {
		if got := DaysBetween(c.a, c.b); got != c.want {
			t.Errorf("DaysBetween(%q, %q) = %d, want %d", c.a, c.b, got, c.want)
		}
	}
}

func TestIsVirtualAcquisition(t *testing.T) {
	trade := func() []PurchaseItemRow {
		return []PurchaseItemRow{
			{Inventory: &PurchaseItemInventory{Source: "trade_in"}},
			{Inventory: &PurchaseItemInventory{Source: "trade_in"}},
		}
	}
	real := func() []PurchaseItemRow {
		return []PurchaseItemRow{
			{Inventory: &PurchaseItemInventory{Source: "purchase"}},
			{Inventory: &PurchaseItemInventory{Source: "purchase"}},
		}
	}
	if !IsVirtualAcquisition("PUR-TRD-2026-27-0002", nil) {
		t.Error("PUR-TRD- bill number must be virtual regardless of items")
	}
	if !IsVirtualAcquisition("PUR-2026-27-0006", trade()) {
		t.Error("recovery bill (all items trade-in sourced) must be virtual")
	}
	if IsVirtualAcquisition("PUR-2026-27-0001", real()) {
		t.Error("real supplier purchase must not be virtual")
	}
	if IsVirtualAcquisition("PUR-2026-27-0001", nil) {
		t.Error("empty item list must not be virtual")
	}
}

func TestSalesMetricsFn(t *testing.T) {
	sales := []SaleRow{
		mkSale(SaleRow{ID: "s1", BillNumber: "A", FinalTotal: 12000, Paid: 12000, Date: "2026-10-01"}),
		mkSale(SaleRow{ID: "s2", BillNumber: "B", FinalTotal: 8000, Paid: 3000, Due: 5000, Date: "2026-10-05", TradeInCredit: 2000, Discount: 500}),
		mkSale(SaleRow{ID: "s3", BillNumber: "C", FinalTotal: 999, Paid: 999, Date: "2026-11-02"}),
		// Cancelled: kept in the DB with paid/due values — MUST be excluded.
		mkSale(SaleRow{ID: "s4", BillNumber: "D", FinalTotal: 5000, Paid: 1000, Due: 4000, Date: "2026-10-09", Status: "cancelled"}),
		// Outside the period.
		mkSale(SaleRow{ID: "s5", BillNumber: "E", FinalTotal: 7000, Paid: 7000, Date: "2026-03-31"}),
	}
	period := DateRange{From: "2026-10-01", To: "2026-10-31"}

	m := SalesMetricsFn(sales, period)
	if m.InvoiceCount != 2 || m.TotalSales != 20000 || m.AverageInvoiceValue != 10000 {
		t.Errorf("sales aggregates: %+v", m)
	}
	if m.PaidSales != 15000 || m.OutstandingSales != 5000 || m.HighestSale != 12000 {
		t.Errorf("sales money aggregates: %+v", m)
	}
	if m.TradeInCredit != 2000 || m.Discount != 500 {
		t.Errorf("trade-in/discount aggregates: %+v", m)
	}
	if m.CancelledCount != 1 {
		t.Errorf("cancelledCount = %d, want 1", m.CancelledCount)
	}

	states := PaymentStateBreakdown(sales, period)
	if states[0].Count != 1 || states[0].Value != 12000 {
		t.Errorf("paid bucket: %+v", states[0])
	}
	if states[1].Count != 1 || states[1].Value != 8000 {
		t.Errorf("partial bucket: %+v", states[1])
	}
	if states[2].Count != 0 {
		t.Errorf("unpaid bucket: %+v", states[2])
	}

	trend := MonthlyTrend(sales, nil, nil, nil, DateRange{From: "2026-10-01", To: "2026-11-30"})
	if len(trend) != 2 || trend[0].Month != "2026-10" || trend[1].Month != "2026-11" {
		t.Fatalf("trend months: %+v", trend)
	}
	if trend[0].Sales != 20000 || trend[1].Sales != 999 {
		t.Errorf("trend sales: %+v", trend)
	}
}

func TestPurchasesMetricsFn(t *testing.T) {
	purchases := []PurchaseRow{
		mkPurchase(PurchaseRow{ID: "r1", BillNumber: "PUR-2026-27-0001", Total: 100000, Paid: 100000, Date: "2026-10-01"}),
		mkPurchase(PurchaseRow{ID: "r2", BillNumber: "PUR-2026-27-0002", Total: 91000, Paid: 91000, Date: "2026-10-01"}),
		mkPurchase(PurchaseRow{ID: "v1", BillNumber: "PUR-TRD-2026-27-0003", Total: 3000, Paid: 3000, Date: "2026-10-05", IsVirtual: true}),
		mkPurchase(PurchaseRow{ID: "v2", BillNumber: "PUR-2026-27-0006", Total: 4000, Paid: 4000, Date: "2026-10-06", IsVirtual: true}),
		mkPurchase(PurchaseRow{ID: "c1", BillNumber: "PUR-TRD-2026-27-0004", Total: 2500, Paid: 2500, Date: "2026-10-07", Status: "cancelled", IsVirtual: true}),
	}
	period := DateRange{From: "2026-10-01", To: "2026-10-31"}
	m := PurchasesMetricsFn(purchases, period)
	if m.BillCount != 2 || m.TotalPurchases != 191000 || m.PaidPurchases != 191000 || m.OutstandingPurchases != 0 {
		t.Errorf("purchase aggregates: %+v", m)
	}
	// The exclusion count covers EVERY internal acquisition record dated
	// in the period — including the cancelled one.
	if m.VirtualBillCount != 3 {
		t.Errorf("virtualBillCount = %d, want 3", m.VirtualBillCount)
	}

	// Out-of-period internal records are not counted.
	withOut := append(append([]PurchaseRow{}, purchases...),
		mkPurchase(PurchaseRow{ID: "v-out", BillNumber: "PUR-2026-27-0099", Total: 1000, Paid: 1000, Date: "2026-11-02", IsVirtual: true}))
	if got := PurchasesMetricsFn(withOut, period).VirtualBillCount; got != 3 {
		t.Errorf("scoped virtualBillCount = %d, want 3", got)
	}
}

func TestMoneyMetricsAndMethods(t *testing.T) {
	paymentsIn := []PaymentInRow{
		{ID: "pi1", PartyName: strPtr("A"), Amount: 30000, Date: "2026-10-07", BankAccountID: "b1", PaymentModeID: strPtr("m1"), BankName: strPtr("HDFC"), BankIsCash: boolPtr(false), ModeName: strPtr("UPI")},
		{ID: "pi2", PartyName: strPtr("B"), Amount: 22000, Date: "2026-10-07", BankAccountID: "b2", BankName: strPtr("Cash"), BankIsCash: boolPtr(true)},
		{ID: "pi3", PartyName: strPtr("C"), Amount: 5000, Date: "2026-11-01", BankAccountID: "b1", PaymentModeID: strPtr("m2"), BankName: strPtr("HDFC"), BankIsCash: boolPtr(false), ModeName: strPtr("Card")},
	}
	paymentsOut := []PaymentOutRow{
		{ID: "po1", PartyName: strPtr("S"), Amount: 100000, Date: "2026-10-07", BankAccountID: "b1", PaymentModeID: strPtr("m1"), BankName: strPtr("HDFC"), BankIsCash: boolPtr(false), ModeName: strPtr("UPI")},
	}
	period := DateRange{From: "2026-10-01", To: "2026-10-31"}
	m := MoneyMetricsFn(paymentsIn, paymentsOut, period)
	if m.MoneyIn != 52000 || m.MoneyOut != 100000 || m.NetMovement != -48000 {
		t.Errorf("money flows: %+v", m)
	}
	if m.PaymentsInCount != 2 || m.PaymentsOutCount != 1 {
		t.Errorf("money counts: %+v", m)
	}

	methods := PaymentMethodBreakdown(paymentsIn, paymentsOut, period)
	upi, cash := false, false
	for _, r := range methods {
		switch r.Label {
		case "UPI":
			upi = r.MoneyIn == 30000 && r.MoneyOut == 100000
		case "Cash":
			cash = r.MoneyIn == 22000
		case "Card":
			t.Error("Card payment is outside the range and must not appear")
		}
	}
	if !upi || !cash {
		t.Errorf("method breakdown: %+v", methods)
	}
}

func boolPtr(b bool) *bool { return &b }

func TestReceivablesAgeingAndCustomers(t *testing.T) {
	today := "2026-12-06"
	sales := []SaleRow{
		mkSale(SaleRow{PartyID: "pa", PartyName: strPtr("Aditya"), FinalTotal: 10000, Due: 10000, Date: "2026-12-06"}),
		mkSale(SaleRow{PartyID: "pb", PartyName: strPtr("Priya"), FinalTotal: 8000, Paid: 3000, Due: 5000, Date: "2026-11-06"}),
		mkSale(SaleRow{PartyID: "pc", PartyName: strPtr("Chandra"), FinalTotal: 6000, Due: 6000, Date: "2026-10-01"}),
		mkSale(SaleRow{PartyID: "pd", PartyName: strPtr("Deepak"), FinalTotal: 4000, Due: 4000, Date: "2026-08-01"}),
		mkSale(SaleRow{PartyID: "pe", PartyName: strPtr("Esha"), FinalTotal: 2000, Paid: 2000, Date: "2026-07-01"}),
		mkSale(SaleRow{PartyID: "pf", PartyName: strPtr("Farhan"), FinalTotal: 5000, Paid: 1000, Due: 4000, Date: "2026-05-01", Status: "cancelled"}),
	}
	rows := make([]AgeingRow, 0, len(sales))
	like := make([]OutstandingLikeRow, 0, len(sales))
	for _, s := range sales {
		rows = append(rows, AgeingRow{Date: s.Date, Due: s.Due, Status: s.Status})
		like = append(like, OutstandingLikeRow{
			AgeingRow: AgeingRow{Date: s.Date, Due: s.Due, Status: s.Status},
			PartyID:   s.PartyID, PartyName: s.PartyName,
		})
	}

	buckets := ReceivablesAgeing(rows, today)
	wantLabels := []string{"0\u201330 days", "31\u201360 days", "61\u201390 days", "90+ days"}
	for i, label := range wantLabels {
		if buckets[i].Label != label {
			t.Fatalf("bucket %d label = %q, want %q", i, buckets[i].Label, label)
		}
	}
	if buckets[0].Count != 2 || buckets[0].Amount != 15000 {
		t.Errorf("0-30 bucket: %+v", buckets[0])
	}
	if buckets[1].Count != 0 {
		t.Errorf("31-60 bucket: %+v", buckets[1])
	}
	if buckets[2].Count != 1 {
		t.Errorf("61-90 bucket: %+v", buckets[2])
	}
	if buckets[3].Count != 1 || buckets[3].Amount != 4000 {
		t.Errorf("90+ bucket: %+v", buckets[3])
	}

	customers := OutstandingCustomers(like, -1)
	if len(customers) != 4 {
		t.Fatalf("outstanding customers = %d, want 4", len(customers))
	}
	if customers[0].PartyID != "pa" || customers[0].Due != 10000 {
		t.Errorf("top customer: %+v", customers[0])
	}
	for _, c := range customers {
		if c.PartyID == "pe" || c.PartyID == "pf" {
			t.Errorf("settled/cancelled party must not appear: %+v", c)
		}
	}
}

func TestInventoryValuationAndAgeing(t *testing.T) {
	today := "2026-12-06"
	acquired := mkItem(InventoryRow{ID: "acquired", CreatedAt: "2026-06-01T00:00:00Z", Status: "in_stock"})
	fresh := mkItem(InventoryRow{ID: "fresh", CreatedAt: "2026-12-01T00:00:00Z", Brand: "Apple", PurchasePrice: 28500, BaseSellingPrice: 34999})
	recent := mkItem(InventoryRow{ID: "recent", CreatedAt: "2026-11-20T00:00:00Z", Brand: "Samsung", PurchasePrice: 26000, BaseSellingPrice: 30999})
	tradeInOld := mkItem(InventoryRow{ID: "ti-old", CreatedAt: "2026-09-01T00:00:00Z", Source: "trade_in", PurchasePrice: 4000, BaseSellingPrice: 4000, Brand: "Vivo"})
	sold := mkItem(InventoryRow{ID: "sold", Status: "sold", CreatedAt: "2026-05-01T00:00:00Z"})
	inventory := []InventoryRow{acquired, fresh, recent, tradeInOld, sold}

	v := InventoryValuationFn(inventory)
	if v.Units != 4 || v.CostValue != 78500 || v.SellingValue != 94998 {
		t.Errorf("valuation: %+v", v)
	}
	if v.PotentialMargin != v.SellingValue-v.CostValue {
		t.Errorf("margin: %+v", v)
	}

	if got := InventoryAge(acquired, today); got != 188 {
		t.Errorf("age(acquired) = %d, want 188", got)
	}
	if got := InventoryAge(fresh, today); got != 5 {
		t.Errorf("age(fresh) = %d, want 5", got)
	}
	if got := InventoryAge(recent, today); got != 16 {
		t.Errorf("age(recent) = %d, want 16", got)
	}

	ageing := InventoryAgeingFn(inventory, today)
	if ageing.Buckets[3].Count != 2 || ageing.Buckets[0].Count != 2 {
		t.Errorf("ageing buckets: %+v", ageing.Buckets)
	}
	if ageing.Aged90Plus.Count != 2 {
		t.Errorf("aged90Plus: %+v", ageing.Aged90Plus)
	}
	if ageing.TradeInAged60Plus.Count != 1 {
		t.Errorf("tradeInAged60Plus: %+v", ageing.TradeInAged60Plus)
	}
	if ageing.AverageAgeDays != 76 { // round((188+16+5+96)/4) = round(76.25) = 76
		t.Errorf("averageAgeDays = %d, want 76", ageing.AverageAgeDays)
	}
	if ageing.OldestAgeDays != 188 {
		t.Errorf("oldestAgeDays = %d, want 188", ageing.OldestAgeDays)
	}

	composition := StockCompositionFn(inventory)
	if composition.RegularUnits != 3 || composition.TradeInUnits != 1 || composition.TradeInValue != 4000 {
		t.Errorf("composition: %+v", composition)
	}
	brands := BrandDistributionFn(inventory)
	if brands[0].Brand != "Samsung" || brands[0].Count != 2 {
		t.Errorf("brand distribution: %+v", brands)
	}
	if len(InStockItems(inventory)) != 4 {
		t.Errorf("in-stock count = %d, want 4", len(InStockItems(inventory)))
	}
}

func TestTradeInMetricsFn(t *testing.T) {
	sales := []SaleRow{
		mkSale(SaleRow{ID: "s1", Date: "2026-10-05"}),
		mkSale(SaleRow{ID: "s2", Date: "2026-10-20"}),
		mkSale(SaleRow{ID: "s3", Date: "2026-11-01"}),
		mkSale(SaleRow{ID: "s4", Date: "2026-10-25", Status: "cancelled"}),
	}
	tradeIns := []TradeInRow{
		{ID: "t1", SaleID: "s1", CreditValue: 3000, Inventory: &TradeInInventory{Status: "sold", Source: "trade_in"}},
		{ID: "t2", SaleID: "s2", CreditValue: 4000, Inventory: &TradeInInventory{Status: "in_stock", Source: "trade_in"}},
		// Belongs to a cancelled sale — excluded.
		{ID: "t3", SaleID: "s4", CreditValue: 5000, Inventory: &TradeInInventory{Status: "in_stock", Source: "trade_in"}},
	}
	m := TradeInMetricsFn(tradeIns, sales, DateRange{From: "2026-10-01", To: "2026-10-31"})
	if m.Received != 2 || m.Value != 7000 || m.SoldSinceReceipt != 1 || m.StillInStock != 1 {
		t.Errorf("trade-in metrics: %+v", m)
	}
}

func TestRankings(t *testing.T) {
	sales := []SaleRow{
		mkSale(SaleRow{ID: "s1", PartyID: "p1", PartyName: strPtr("Aditya"), FinalTotal: 30000, Date: "2026-10-01"}),
		mkSale(SaleRow{ID: "s2", PartyID: "p1", PartyName: strPtr("Aditya"), FinalTotal: 20000, Paid: 5000, Due: 15000, Date: "2026-10-02"}),
		mkSale(SaleRow{ID: "s3", PartyID: "p2", PartyName: strPtr("Priya"), FinalTotal: 10000, Date: "2026-10-03"}),
		mkSale(SaleRow{ID: "s4", PartyID: "p3", PartyName: strPtr("Rahul"), FinalTotal: 1, Date: "2026-10-04", Status: "cancelled"}),
	}
	saleItems := []SaleItemRow{
		{SaleID: "s1", SoldPrice: 30000, Inventory: &SaleItemInventory{ID: "i1", Brand: "Samsung", Model: "S22", Status: "sold", Source: "purchase"}},
		{SaleID: "s1", SoldPrice: 0, Inventory: &SaleItemInventory{ID: "i2", Brand: "Samsung", Model: "S22", Status: "sold", Source: "purchase"}},
		{SaleID: "s2", SoldPrice: 20000, Inventory: &SaleItemInventory{ID: "i3", Brand: "Apple", Model: "iPhone 13", Status: "sold", Source: "purchase"}},
		// Item of the cancelled sale — excluded.
		{SaleID: "s4", SoldPrice: 1, Inventory: &SaleItemInventory{ID: "i4", Brand: "Junk", Model: "X", Status: "in_stock", Source: "purchase"}},
	}
	r := DateRange{From: "2026-10-01", To: "2026-10-31"}

	products := SalesProductBreakdown(saleItems, sales, r)
	if len(products) != 2 {
		t.Fatalf("products = %+v", products)
	}
	if products[0].Brand != "Samsung" || products[0].Model != "S22" || products[0].Units != 2 || products[0].Revenue != 30000 {
		t.Errorf("top product: %+v", products[0])
	}
	if len(TopProducts(saleItems, sales, r, 1)) != 1 {
		t.Error("topProducts limit")
	}

	customers := TopCustomers(sales, r, 5)
	if customers[0].Name != "Aditya" || customers[0].InvoiceCount != 2 || customers[0].Revenue != 50000 || customers[0].Due != 15000 {
		t.Errorf("top customer: %+v", customers[0])
	}
	for _, c := range customers {
		if c.Name == "Rahul" {
			t.Errorf("cancelled-sale party must not appear: %+v", c)
		}
	}
}

func TestOverviewKpisFn(t *testing.T) {
	fold := &Fold{
		Sales: []SaleRow{
			mkSale(SaleRow{FinalTotal: 30000, Paid: 20000, Due: 10000, TradeInCredit: 3000, Date: "2026-10-01"}),
			mkSale(SaleRow{FinalTotal: 10000, Paid: 10000, Date: "2026-10-02"}),
		},
		Purchases: []PurchaseRow{
			mkPurchase(PurchaseRow{Total: 91000, Paid: 91000, Date: "2026-10-01"}),
			mkPurchase(PurchaseRow{BillNumber: "PUR-TRD-2026-27-0003", Total: 3000, Paid: 3000, IsVirtual: true}),
		},
		PaymentsIn: []PaymentInRow{
			{ID: "pi", PartyName: strPtr("A"), Amount: 20000, Date: "2026-10-01", BankAccountID: "b", BankName: strPtr("Cash"), BankIsCash: boolPtr(true)},
		},
		PaymentsOut: []PaymentOutRow{
			{ID: "po", PartyName: strPtr("B"), Amount: 91000, Date: "2026-10-01", BankAccountID: "b", BankName: strPtr("Cash"), BankIsCash: boolPtr(true)},
		},
	}

	positions := OverviewPositions{Receivables: 10000, Payables: 0, InventoryValue: 20000}
	kpis := OverviewKpisFn(fold, DateRange{From: "2026-10-01", To: "2026-10-31"}, positions)
	if kpis.Sales != 40000 || kpis.Purchases != 91000 {
		t.Errorf("flows: %+v", kpis)
	}
	if kpis.PaymentsIn != 20000 || kpis.PaymentsOut != 91000 {
		t.Errorf("payments: %+v", kpis)
	}
	if kpis.Receivables != 10000 || kpis.Payables != 0 || kpis.InventoryValue != 20000 {
		t.Errorf("positions: %+v", kpis)
	}
	if kpis.TradeInValue != 3000 || kpis.InvoiceCount != 2 || kpis.AverageInvoiceValue != 20000 {
		t.Errorf("derivations: %+v", kpis)
	}
}

func TestReceiptNumber(t *testing.T) {
	got := ReceiptNumber("0f4d84c2-665d-4a72-b25b-2d80f5d34c6d", "in", "2026-06-15")
	want := "RCP-IN-20260615-0F4D84C2"
	if got != want {
		t.Errorf("ReceiptNumber = %q, want %q", got, want)
	}
}
