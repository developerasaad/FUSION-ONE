// Copyright (c) 2026 developerasaad
// All rights reserved.

package documents

import (
	"context"
	"encoding/json"
	"os"
	"testing"

	"fusionone.com/server/internal/platform/pdf"
)

// visualFixtureSet is the shared fixtures.json shape (the reference TS
// document data contracts, snake_case).
type visualFixtureSet struct {
	Invoices []struct {
		Name string          `json:"name"`
		Data json.RawMessage `json:"data"`
	} `json:"invoices"`
	Receipts []struct {
		Name string          `json:"name"`
		Data json.RawMessage `json:"data"`
	} `json:"receipts"`
	Statements []struct {
		Name string          `json:"name"`
		Data json.RawMessage `json:"data"`
	} `json:"statements"`
}

type fixtureStore struct {
	Name         *string `json:"name"`
	Address      *string `json:"address"`
	Phone        *string `json:"phone"`
	Email        *string `json:"email"`
	Website      *string `json:"website"`
	GSTIN        *string `json:"gstin"`
	LogoURL      *string `json:"logo_url"`
	SignatureURL *string `json:"signature_url"`
}

type fixtureParty struct {
	Name    *string `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

type fixtureInvoice struct {
	Type               string            `json:"type"`
	Store              *fixtureStore     `json:"store"`
	BillNumber         string            `json:"bill_number"`
	Date               string            `json:"date"`
	Party              *fixtureParty     `json:"party"`
	Items              []fixtureLineItem `json:"items"`
	Subtotal           float64           `json:"subtotal"`
	ItemDiscount       *float64          `json:"item_discount"`
	AdditionalDiscount *float64          `json:"additional_discount"`
	Discount           *float64          `json:"discount"`
	TradeInCredit      *float64          `json:"trade_in_credit"`
	FinalTotal         float64           `json:"final_total"`
	Paid               float64           `json:"paid"`
	Due                float64           `json:"due"`
	TradeIns           []fixtureTradeIn  `json:"trade_ins"`
}

type fixtureLineItem struct {
	Brand       *string  `json:"brand"`
	Model       *string  `json:"model"`
	IMEI        *string  `json:"imei"`
	RAMROM      *string  `json:"ram_rom"`
	Color       *string  `json:"color"`
	Price       *float64 `json:"price"`
	Description *string  `json:"description"`
	Qty         *int     `json:"qty"`
	Rate        *float64 `json:"rate"`
	Discount    *float64 `json:"discount"`
	Value       *float64 `json:"value"`
}

type fixtureTradeIn struct {
	Brand       *string  `json:"brand"`
	Model       *string  `json:"model"`
	IMEI        *string  `json:"imei"`
	CreditValue *float64 `json:"credit_value"`
	MRP         *float64 `json:"mrp"`
	Description *string  `json:"description"`
	Qty         *int     `json:"qty"`
	Rate        *float64 `json:"rate"`
	Value       *float64 `json:"value"`
}

type fixtureReceipt struct {
	Direction     string        `json:"direction"`
	Store         *fixtureStore `json:"store"`
	ReceiptNumber string        `json:"receipt_number"`
	Date          string        `json:"date"`
	Party         *fixtureParty `json:"party"`
	Amount        float64       `json:"amount"`
	PaymentMode   *string       `json:"payment_mode"`
	BankAccount   *string       `json:"bank_account"`
	InvoiceNumber *string       `json:"invoice_number"`
	InvoiceDate   *string       `json:"invoice_date"`
	InvoiceTotal  *float64      `json:"invoice_total"`
	InvoicePaid   *float64      `json:"invoice_paid"`
	InvoiceDue    *float64      `json:"invoice_due"`
}

type fixtureStatement struct {
	Direction       string                    `json:"direction"`
	Store           *fixtureStore             `json:"store"`
	StatementNumber string                    `json:"statement_number"`
	Date            string                    `json:"date"`
	Party           *fixtureParty             `json:"party"`
	InvoiceNumber   *string                   `json:"invoice_number"`
	InvoiceDate     *string                   `json:"invoice_date"`
	InvoiceTotal    *float64                  `json:"invoice_total"`
	Payments        []fixtureStatementPayment `json:"payments"`
	TotalPaid       *float64                  `json:"total_paid"`
	BalanceDue      *float64                  `json:"balance_due"`
}

type fixtureStatementPayment struct {
	Date        string  `json:"date"`
	Amount      float64 `json:"amount"`
	PaymentMode *string `json:"payment_mode"`
}

func (s *fixtureStore) toStore() *Store {
	if s == nil {
		return nil
	}
	return &Store{
		Name: s.Name, Address: s.Address, Phone: s.Phone, Email: s.Email,
		Website: s.Website, GSTIN: s.GSTIN, LogoURL: s.LogoURL, SignatureURL: s.SignatureURL,
	}
}

func (p *fixtureParty) toParty() *Party {
	if p == nil {
		return nil
	}
	return &Party{Name: p.Name, Number: p.Number, Address: p.Address}
}

// TestVisualRegressionRender renders every fixture through the Go Prestige
// renderer so the harness can compare against the reference renders. Skipped
// unless FUSIONONE_VISUAL_REGRESSION is set (the harness needs bun for the
// reference side).
func TestVisualRegressionRender(t *testing.T) {
	if os.Getenv("FUSIONONE_VISUAL_REGRESSION") == "" {
		t.Skip("set FUSIONONE_VISUAL_REGRESSION=1 to render the visual fixture set")
	}
	dir := os.Getenv("FUSIONONE_VISUAL_DIR")
	if dir == "" {
		dir = "/home/z/my-project/.ztmp/m11-visual"
	}
	raw, err := os.ReadFile(dir + "/fixtures.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixtures visualFixtureSet
	if err := json.Unmarshal(raw, &fixtures); err != nil {
		t.Fatal(err)
	}
	outDir := dir + "/go"
	if err := os.MkdirAll(outDir, 0o755); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()

	for _, f := range fixtures.Invoices {
		var data fixtureInvoice
		if err := json.Unmarshal(f.Data, &data); err != nil {
			t.Fatalf("%s: %v", f.Name, err)
		}
		buf, err := generatePdf(ctx, func(d *pdf.Document) error {
			return buildInvoice(ctx, d, data.toInvoiceData(), branding{})
		})
		if err != nil {
			t.Fatalf("%s: %v", f.Name, err)
		}
		if err := os.WriteFile(outDir+"/"+f.Name+".pdf", buf, 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s.pdf: %d bytes", f.Name, len(buf))
	}
	for _, f := range fixtures.Receipts {
		var data fixtureReceipt
		if err := json.Unmarshal(f.Data, &data); err != nil {
			t.Fatalf("%s: %v", f.Name, err)
		}
		buf, err := generatePdf(ctx, func(d *pdf.Document) error {
			return buildReceipt(ctx, d, data.toReceiptData(), branding{})
		})
		if err != nil {
			t.Fatalf("%s: %v", f.Name, err)
		}
		if err := os.WriteFile(outDir+"/"+f.Name+".pdf", buf, 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s.pdf: %d bytes", f.Name, len(buf))
	}
	for _, f := range fixtures.Statements {
		var data fixtureStatement
		if err := json.Unmarshal(f.Data, &data); err != nil {
			t.Fatalf("%s: %v", f.Name, err)
		}
		buf, err := generatePdf(ctx, func(d *pdf.Document) error {
			return buildStatement(ctx, d, data.toStatementData(), branding{})
		})
		if err != nil {
			t.Fatalf("%s: %v", f.Name, err)
		}
		if err := os.WriteFile(outDir+"/"+f.Name+".pdf", buf, 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("%s.pdf: %d bytes", f.Name, len(buf))
	}
}

func (f *fixtureInvoice) toInvoiceData() *InvoiceData {
	items := make([]LineItem, 0, len(f.Items))
	for _, it := range f.Items {
		items = append(items, LineItem{
			Brand: it.Brand, Model: it.Model, IMEI: it.IMEI, RAMROM: it.RAMROM,
			Color: it.Color, Price: it.Price, Description: it.Description,
			Qty: it.Qty, Rate: it.Rate, Discount: it.Discount, Value: it.Value,
		})
	}
	tradeIns := make([]TradeIn, 0, len(f.TradeIns))
	for _, ti := range f.TradeIns {
		tradeIns = append(tradeIns, TradeIn{
			Brand: ti.Brand, Model: ti.Model, IMEI: ti.IMEI, CreditValue: ti.CreditValue,
			MRP: ti.MRP, Description: ti.Description, Qty: ti.Qty, Rate: ti.Rate, Value: ti.Value,
		})
	}
	return &InvoiceData{
		Type: InvoiceType(f.Type), Store: f.Store.toStore(), BillNumber: f.BillNumber,
		Date: f.Date, Party: f.Party.toParty(), Items: items, Subtotal: f.Subtotal,
		ItemDiscount: f.ItemDiscount, AdditionalDiscount: f.AdditionalDiscount,
		Discount: f.Discount, TradeInCredit: f.TradeInCredit,
		FinalTotal: f.FinalTotal, Paid: f.Paid, Due: f.Due, TradeIns: tradeIns,
	}
}

func (f *fixtureReceipt) toReceiptData() *ReceiptData {
	return &ReceiptData{
		Direction: PaymentDirection(f.Direction), Store: f.Store.toStore(),
		ReceiptNumber: f.ReceiptNumber, Date: f.Date, Party: f.Party.toParty(),
		Amount: f.Amount, PaymentMode: f.PaymentMode, BankAccount: f.BankAccount,
		InvoiceNumber: f.InvoiceNumber, InvoiceDate: f.InvoiceDate,
		InvoiceTotal: f.InvoiceTotal, InvoicePaid: f.InvoicePaid, InvoiceDue: f.InvoiceDue,
	}
}

func (f *fixtureStatement) toStatementData() *StatementData {
	payments := make([]StatementPaymentEntry, 0, len(f.Payments))
	for _, p := range f.Payments {
		payments = append(payments, StatementPaymentEntry{Date: p.Date, Amount: p.Amount, PaymentMode: p.PaymentMode})
	}
	return &StatementData{
		Direction: PaymentDirection(f.Direction), Store: f.Store.toStore(),
		StatementNumber: f.StatementNumber, Date: f.Date, Party: f.Party.toParty(),
		InvoiceNumber: f.InvoiceNumber, InvoiceDate: f.InvoiceDate,
		InvoiceTotal: f.InvoiceTotal, Payments: payments,
		TotalPaid: f.TotalPaid, BalanceDue: f.BalanceDue,
	}
}
