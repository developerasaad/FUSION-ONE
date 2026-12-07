// Copyright (c) 2026 developerasaad
// All rights reserved.

package documents

import (
	"testing"
)

// Oracle values captured from the reference implementation (bun running
// backend/src/documents) — these tests pin the exact Prestige formatting
// behavior.
func TestNumberToWords(t *testing.T) {
	cases := []struct {
		in   int64
		want string
	}{
		{0, "Zero Rupees Only"},
		{1, "One Rupees Only"},
		{100, "One Hundred Rupees Only"},
		{999, "Nine Hundred Ninety Nine Rupees Only"},
		{1000, "One Thousand Rupees Only"},
		{59999, "Fifty Nine Thousand Nine Hundred Ninety Nine Rupees Only"},
		{100000, "One Lakh Rupees Only"},
		{999999, "Nine Lakh Ninety Nine Thousand Nine Hundred Ninety Nine Rupees Only"},
		{10000000, "One Crore Rupees Only"},
		{12345678, "One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight Rupees Only"},
		{12535677, "One Crore Twenty Five Lakh Thirty Five Thousand Six Hundred Seventy Seven Rupees Only"},
		{304998, "Three Lakh Four Thousand Nine Hundred Ninety Eight Rupees Only"},
	}
	for _, c := range cases {
		if got := numberToWords(c.in); got != c.want {
			t.Errorf("numberToWords(%d) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestFormatMoney(t *testing.T) {
	cases := []struct {
		in   float64
		want string
	}{
		{0, "0.00 Rs."},
		{590, "590.00 Rs."},
		{1000, "1,000.00 Rs."},
		{18500, "18,500.00 Rs."},
		{59999, "59,999.00 Rs."},
		{100000, "1,00,000.00 Rs."},
		{1234567.89, "12,34,567.89 Rs."},
		{12345678.5, "1,23,45,678.50 Rs."},
		{12535677, "1,25,35,677.00 Rs."},
		// V8 formats the shortest decimal then rounds half-up — the
		// adversarial half-cent cases match the reference exactly.
		{0.005, "0.01 Rs."},
		{1.005, "1.01 Rs."},
	}
	for _, c := range cases {
		if got := formatMoney(c.in); got != c.want {
			t.Errorf("formatMoney(%v) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestBuildReceiptNumber(t *testing.T) {
	got := buildReceiptNumber("a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d", PaymentIn, "2026-04-01")
	if got != "RCP-IN-20260401-A1B2C3D4" {
		t.Errorf("receipt number = %q", got)
	}
	got = buildReceiptNumber("a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d", PaymentOut, "2026-03-03")
	if got != "RCP-OUT-20260303-A1B2C3D4" {
		t.Errorf("receipt number = %q", got)
	}
}

func TestBuildStatementNumber(t *testing.T) {
	got := buildStatementNumber("a1b2c3d4-e5f6-4a5b-8c9d-0e1f2a3b4c5d", PaymentIn, "2026-04-01")
	if got != "STM-IN-20260401-A1B2C3D4" {
		t.Errorf("statement number = %q", got)
	}
}

func TestFmtStatementDate(t *testing.T) {
	cases := []struct {
		in, want string
	}{
		{"2026-04-01", "01 Apr 2026"},
		{"2026-12-31", "31 Dec 2026"},
		{"", ""},
		{"not-a-date", "not-a-date"},
	}
	for _, c := range cases {
		if got := fmtStatementDate(c.in); got != c.want {
			t.Errorf("fmtStatementDate(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestItemTextHelpers(t *testing.T) {
	ram, color := "8/256", "Black"
	imei := "490154203237518"
	if got := subLineTextOf(ram, color, imei, false); got != "8/256 \u2022 Black \u2022 IMEI: 490154203237518" {
		t.Errorf("subLine = %q", got)
	}
	if got := subLineTextOf("", color, imei, false); got != "Black \u2022 IMEI: 490154203237518" {
		t.Errorf("subLine = %q", got)
	}
	if got := subLineTextOf("", "", imei, true); got != "IMEI: 490154203237518" {
		t.Errorf("subLine = %q", got)
	}
	if got := subLineTextOf("", "", "", true); got != "" {
		t.Errorf("subLine = %q", got)
	}
	if got := descriptionText("", "Apple", "iPhone 15"); got != "Apple iPhone 15" {
		t.Errorf("desc = %q", got)
	}
	if got := descriptionText("Screen guard", "Apple", "iPhone 15"); got != "Screen guard" {
		t.Errorf("desc = %q", got)
	}
	if got := descriptionText("", "", ""); got != "" {
		t.Errorf("desc = %q", got)
	}
}

func TestInvoiceAndBillingTitles(t *testing.T) {
	if invoiceTitle(InvoiceSale) != "TAX INVOICE" || invoiceTitle(InvoicePurchase) != "PURCHASE BILL" || invoiceTitle(InvoiceProforma) != "QUOTATION" {
		t.Error("invoice titles")
	}
	if billingLabel(InvoiceSale) != "BILL TO" || billingLabel(InvoiceProforma) != "BILL TO" || billingLabel(InvoicePurchase) != "RECEIVED FROM" {
		t.Error("billing labels")
	}
}

func TestTradeInAmountText(t *testing.T) {
	qty, rate, credit := 2, 0.0, 8500.0
	ti := &TradeIn{Qty: &qty, Rate: &rate, CreditValue: &credit}
	if got := tradeInAmountText(ti); got != "17,000.00 Rs." {
		t.Errorf("tradeInAmountText = %q", got)
	}
}
