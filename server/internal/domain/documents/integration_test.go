// Copyright (c) 2026 developerasaad
// All rights reserved.

package documents

import (
	"context"
	"strings"
	"testing"
	"time"

	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
)

// The integration suite runs read-only against the seeded TEST baseline:
// the consolidated one-round-trip compositions and the full render pipeline
// are exercised on real rows (sales with trade-ins and partial payments,
// multi-item purchases, proformas, receipts with invoice context,
// statements with payment histories). No fixtures are created, so there is
// nothing to clean up.

func connectPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := database.Connect(ctx, env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func idByBillNumber(t *testing.T, pool *database.Pool, table, billNumber string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.`+table+` WHERE bill_number = $1`, billNumber).Scan(&id); err != nil {
		t.Fatalf("lookup %s: %v", billNumber, err)
	}
	return id
}

func assertPDF(t *testing.T, doc PreparedDocument, wantName string, minBytes int) {
	t.Helper()
	if doc.FileName != wantName {
		t.Errorf("filename = %q, want %q", doc.FileName, wantName)
	}
	if doc.MimeType != "application/pdf" {
		t.Errorf("mime = %q", doc.MimeType)
	}
	if len(doc.PDF) < minBytes {
		t.Errorf("pdf too small: %d bytes", len(doc.PDF))
	}
	if string(doc.PDF[:5]) != "%PDF-" {
		t.Errorf("not a PDF: %q", doc.PDF[:10])
	}
	if !strings.HasSuffix(string(doc.PDF), "%%EOF\n") {
		t.Error("PDF missing EOF marker")
	}
	if doc.Version == "" {
		t.Error("document carries no canonical version")
	}
}

func TestSaleInvoiceCompositionFromBaseline(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	// The trade-in sale: the consolidated snapshot must resolve the
	// trade-in device identity through the inventory relationship and fold
	// the credit — ONE round trip for the whole input set.
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0003")
	sale, items, tradeIns, store, version, err := svc.loadSaleComposition(ctx, newStageTimings("sale_invoice", saleID), saleID)
	if err != nil {
		t.Fatal(err)
	}
	data := buildSaleInvoiceData(sale, items, tradeIns, store)

	if data.Type != InvoiceSale || data.BillNumber != "SAL-2025-26-0003" {
		t.Errorf("type/bill = %s/%s", data.Type, data.BillNumber)
	}
	if len(items) != 1 {
		t.Fatalf("items = %d, want 1", len(items))
	}
	if *data.Items[0].Qty != 1 {
		t.Errorf("qty = %d", *data.Items[0].Qty)
	}
	if data.Items[0].Rate == nil || *data.Items[0].Rate != data.Subtotal {
		t.Errorf("rate/subtotal mismatch: subtotal=%v", data.Subtotal)
	}
	if len(tradeIns) != 1 {
		t.Fatalf("trade-ins = %d, want 1", len(tradeIns))
	}
	if len(data.TradeIns) != 1 || data.TradeIns[0].Brand == nil || *data.TradeIns[0].Brand == "" {
		t.Fatal("trade-in identity not resolved through inventory")
	}
	if data.TradeInCredit == nil || *data.TradeInCredit != 2500 {
		t.Errorf("trade-in credit = %v", data.TradeInCredit)
	}
	if data.FinalTotal != 17499 || data.Paid != 17499 || data.Due != 0 {
		t.Errorf("totals = %v/%v/%v", data.FinalTotal, data.Paid, data.Due)
	}
	if data.Store == nil || data.Store.Name == nil || *data.Store.Name != "Fusion Gadgets" {
		t.Error("store not loaded")
	}

	// The item-discount fold: rate = base selling price, discount =
	// max(0, base − sold), subtotal = Σ base.
	var expectSubtotal, expectItemDiscount float64
	for _, it := range items {
		base := 0.0
		if it.Inventory != nil && it.Inventory.BaseSellingPrice != nil {
			base = *it.Inventory.BaseSellingPrice
		}
		if base == 0 {
			base = it.SoldPrice
		}
		expectSubtotal += base
		if d := base - it.SoldPrice; d > 0 {
			expectItemDiscount += d
		}
	}
	if data.Subtotal != expectSubtotal {
		t.Errorf("subtotal = %v, want %v", data.Subtotal, expectSubtotal)
	}
	if derefFloat(data.ItemDiscount) != expectItemDiscount {
		t.Errorf("item discount = %v, want %v", data.ItemDiscount, expectItemDiscount)
	}

	// End-to-end render — the entry point must issue the SAME version the
	// direct composition resolved (deterministic digest of the same
	// snapshot).
	doc, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, "SAL-2025-26-0003.pdf", 2000)
	if doc.Version != version {
		t.Errorf("Load version %q != composition version %q", doc.Version, version)
	}
}

func TestPartialPaymentSaleComposition(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0004")
	doc, _, err := svc.LoadSaleInvoice(ctx, saleID, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, "SAL-2025-26-0004.pdf", 2000)

	sale, _, _, _, _, err := svc.loadSaleComposition(ctx, nil, saleID)
	if err != nil {
		t.Fatal(err)
	}
	if sale.Paid != 15000 || sale.Due != 17999 || sale.FinalTotal != 32999 {
		t.Errorf("partial payment sale = %v/%v/%v", sale.FinalTotal, sale.Paid, sale.Due)
	}
}

func TestPurchaseInvoiceCompositionFromBaseline(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	purchaseID := idByBillNumber(t, pool, "purchases", "PUR-2025-26-0001")
	purchase, items, store, _, err := svc.loadPurchaseComposition(ctx, newStageTimings("purchase_bill", purchaseID), purchaseID)
	if err != nil {
		t.Fatal(err)
	}
	data := buildPurchaseInvoiceData(purchase, items, store)

	if data.Type != InvoicePurchase || data.BillNumber != "PUR-2025-26-0001" {
		t.Errorf("type/bill = %s/%s", data.Type, data.BillNumber)
	}
	if len(items) != 3 {
		t.Fatalf("items = %d, want 3", len(items))
	}
	var expectTotal float64
	for _, it := range items {
		expectTotal += it.ItemCost
		if it.Inventory == nil || it.Inventory.Brand == nil {
			t.Fatal("purchase item identity not resolved")
		}
	}
	if data.Subtotal != expectTotal || data.FinalTotal != expectTotal || purchase.Total != expectTotal {
		t.Errorf("totals: subtotal=%v final=%v purchase.total=%v want=%v", data.Subtotal, data.FinalTotal, purchase.Total, expectTotal)
	}
	if data.Paid != 40500 || data.Due != 0 {
		t.Errorf("paid/due = %v/%v", data.Paid, data.Due)
	}

	doc, _, err := svc.LoadPurchaseInvoice(ctx, purchaseID, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, "PUR-2025-26-0001.pdf", 2000)
}

func TestProformaCompositionFromBaseline(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	proformaID := idByBillNumber(t, pool, "proforma_invoices", "PI-2026-27-0001")
	proforma, items, tradeIns, store, _, err := svc.loadProformaComposition(ctx, newStageTimings("proforma_quotation", proformaID), proformaID)
	if err != nil {
		t.Fatal(err)
	}
	// The builder call keeps the test's historical shape (nil trade-ins on
	// this quotation): the composition's trade-ins feed the same builder in
	// the entry points.
	data := buildProformaInvoiceData(proforma, items, tradeIns, store)

	if data.Type != InvoiceProforma || data.BillNumber != "PI-2026-27-0001" {
		t.Errorf("type/bill = %s/%s", data.Type, data.BillNumber)
	}
	if data.Paid != 0 || data.Due != proforma.FinalTotal {
		t.Errorf("proforma paid/due = %v/%v", data.Paid, data.Due)
	}
	if data.Subtotal != proforma.Total {
		t.Errorf("subtotal = %v, want %v", data.Subtotal, proforma.Total)
	}
	if len(items) == 0 || items[0].InventoryItemID == nil {
		t.Fatal("expected an inventory-backed quoted item")
	}
	if data.Items[0].Brand == nil {
		t.Fatal("quoted item identity not resolved")
	}

	doc, _, err := svc.LoadProformaInvoice(ctx, proformaID, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, "PI-2026-27-0001.pdf", 2000)
}

func TestReceiptCompositionFromBaseline(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	// The cross-year collection on the closed-FY sale: full invoice context.
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0004")
	var paymentID string
	if err := pool.QueryRow(ctx,
		`SELECT pi.id FROM public.payments_in pi WHERE pi.sale_id = $1 ORDER BY pi.date LIMIT 1`, saleID).Scan(&paymentID); err != nil {
		t.Fatal(err)
	}
	doc, _, err := svc.LoadPaymentReceipt(ctx, paymentID, PaymentIn, "")
	if err != nil {
		t.Fatal(err)
	}
	wantName := "RCP-IN-20260615-" + strings.ToUpper(strings.ReplaceAll(paymentID, "-", "")[:8]) + ".pdf"
	if doc.FileName != wantName {
		t.Errorf("receipt filename = %q, want %q", doc.FileName, wantName)
	}
	assertPDF(t, doc, doc.FileName, 2000)

	payment, invoice, _, _, err := svc.loadReceiptComposition(ctx, newStageTimings("payment_receipt_in", paymentID), paymentID, PaymentIn)
	if err != nil {
		t.Fatal(err)
	}
	if payment.Amount != 15000 {
		t.Errorf("amount = %v", payment.Amount)
	}
	if invoice == nil || invoice.BillNumber != "SAL-2025-26-0004" || invoice.Paid != 15000 || invoice.Due != 17999 {
		t.Errorf("invoice context = %+v", invoice)
	}
	if invoice.FinalTotal == nil || *invoice.FinalTotal != 32999 {
		t.Errorf("invoice final total = %v", invoice.FinalTotal)
	}
	if invoice.Total != nil {
		t.Errorf("in-direction context must not carry the purchases total key, got %v", *invoice.Total)
	}
	data := buildPaymentReceiptData(PaymentIn, payment, invoice, nil)
	if data.ReceiptNumber != strings.TrimSuffix(wantName, ".pdf") {
		t.Errorf("receipt number = %q", data.ReceiptNumber)
	}
	if data.InvoiceTotal == nil || *data.InvoiceTotal != 32999 {
		t.Errorf("invoice total = %v", data.InvoiceTotal)
	}
	if data.InvoiceDue == nil || *data.InvoiceDue != 17999 {
		t.Errorf("invoice due = %v", data.InvoiceDue)
	}

	// A supplier payment (direction out).
	var outPaymentID string
	if err := pool.QueryRow(ctx,
		`SELECT po.id FROM public.payments_out po ORDER BY po.date LIMIT 1`).Scan(&outPaymentID); err != nil {
		t.Fatal(err)
	}
	doc, _, err = svc.LoadPaymentReceipt(ctx, outPaymentID, PaymentOut, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, doc.FileName, 2000)
	if !strings.HasPrefix(doc.FileName, "RCP-OUT-") {
		t.Errorf("out receipt filename = %q", doc.FileName)
	}

	// The out-direction context must carry the purchases total mapping
	// (Total set, FinalTotal nil — the reference intent).
	outPayment, outInvoice, _, _, err := svc.loadReceiptComposition(ctx, nil, outPaymentID, PaymentOut)
	if err != nil {
		t.Fatal(err)
	}
	if outInvoice == nil || outInvoice.Total == nil || outInvoice.FinalTotal != nil {
		t.Fatalf("out context mapping = %+v", outInvoice)
	}
	if outPayment.PurchaseID == nil || outPayment.SaleID != nil {
		t.Errorf("out payment linkage = sale:%v purchase:%v", outPayment.SaleID, outPayment.PurchaseID)
	}
}

func TestStatementCompositionFromBaseline(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	// A fully-paid sale with two payments: history oldest-first + the
	// PAID IN FULL aggregate state.
	saleID := idByBillNumber(t, pool, "sales", "SAL-2025-26-0002")
	invoice, payments, _, today, _, err := svc.loadStatementComposition(ctx, newStageTimings("payment_statement_in", saleID), saleID, PaymentIn)
	if err != nil {
		t.Fatal(err)
	}
	if len(payments) != 2 {
		t.Fatalf("payments = %d, want 2", len(payments))
	}
	if payments[0].Date > payments[1].Date {
		t.Errorf("payments not oldest-first: %s, %s", payments[0].Date, payments[1].Date)
	}
	if invoice.Paid != 14499 || invoice.Due != 0 || invoice.FinalTotal != 14499 {
		t.Errorf("aggregates = %v/%v/%v", invoice.FinalTotal, invoice.Paid, invoice.Due)
	}
	data := buildPaymentStatementData(PaymentIn, invoice, payments, nil, today)
	if !strings.HasPrefix(data.StatementNumber, "STM-IN-"+strings.ReplaceAll(today, "-", "")) {
		t.Errorf("statement number = %q", data.StatementNumber)
	}
	if data.BalanceDue == nil || *data.BalanceDue != 0 {
		t.Errorf("balance due = %v", data.BalanceDue)
	}

	doc, _, err := svc.LoadPaymentStatement(ctx, saleID, PaymentIn, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, data.StatementNumber+".pdf", 2000)

	// A supplier statement (direction out).
	purchaseID := idByBillNumber(t, pool, "purchases", "PUR-2025-26-0001")
	doc, _, err = svc.LoadPaymentStatement(ctx, purchaseID, PaymentOut, "")
	if err != nil {
		t.Fatal(err)
	}
	assertPDF(t, doc, doc.FileName, 2000)
	if !strings.HasPrefix(doc.FileName, "STM-OUT-") {
		t.Errorf("out statement filename = %q", doc.FileName)
	}
	// The out-direction mapping: final_total = total = purchases.total.
	outInvoice, outPayments, _, _, _, err := svc.loadStatementComposition(ctx, nil, purchaseID, PaymentOut)
	if err != nil {
		t.Fatal(err)
	}
	if outInvoice.FinalTotal != outInvoice.Total {
		t.Errorf("out statement final_total/total = %v/%v", outInvoice.FinalTotal, outInvoice.Total)
	}
	if len(outPayments) == 0 {
		t.Error("out statement payments empty")
	}
}

func TestUnknownAndMalformedIDs(t *testing.T) {
	pool := connectPool(t)
	svc := NewService(pool, nil, nil)
	ctx := context.Background()

	unknown := "00000000-0000-4000-8000-000000000000"
	if _, _, err := svc.LoadSaleInvoice(ctx, unknown, ""); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("unknown sale: %v", err)
	}
	if _, _, err := svc.LoadPurchaseInvoice(ctx, unknown, ""); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("unknown purchase: %v", err)
	}
	if _, _, err := svc.LoadProformaInvoice(ctx, unknown, ""); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("unknown proforma: %v", err)
	}
	if _, _, err := svc.LoadPaymentReceipt(ctx, unknown, PaymentIn, ""); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("unknown payment: %v", err)
	}
	if _, _, err := svc.LoadPaymentStatement(ctx, unknown, PaymentOut, ""); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Errorf("unknown statement invoice: %v", err)
	}
	// Version resolvers: not renderable → (nil, nil), never a hard error.
	if v, err := svc.SaleDocumentVersion(ctx, unknown); err != nil || v != nil {
		t.Errorf("unknown sale version = (%v, %v)", v, err)
	}
	for _, fn := range []func() error{
		func() error { _, _, err := svc.LoadSaleInvoice(ctx, "not-a-uuid", ""); return err },
		func() error { _, _, err := svc.LoadPurchaseInvoice(ctx, "not-a-uuid", ""); return err },
		func() error { _, _, err := svc.LoadProformaInvoice(ctx, "not-a-uuid", ""); return err },
		func() error { _, _, err := svc.LoadPaymentReceipt(ctx, "not-a-uuid", PaymentIn, ""); return err },
		func() error { _, _, err := svc.LoadPaymentStatement(ctx, "not-a-uuid", PaymentIn, ""); return err },
	} {
		if err := fn(); err == nil || !strings.Contains(err.Error(), "valid") {
			t.Errorf("malformed id: %v", err)
		}
	}
}
