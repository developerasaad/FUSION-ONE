// Copyright (c) 2026 developerasaad
// All rights reserved.

// The metric layer's unit tests for the SURVIVING pure functions — the
// fold-based Fn family (SalesMetricsFn, PurchasesMetricsFn, MoneyMetricsFn,
// InventoryValuationFn, TradeInMetricsFn, Rankings, OverviewKpisFn and the
// row shapes) retired with migration 0071 and the parity machinery: the
// metric computation now lives in the purpose-built SQL (queries.go). The
// date/bucketing/customer-ranking canons below pin the pure functions that
// remain in production.
package analytics

import (
	"testing"
)

var fyRange = DateRange{From: "2026-04-01", To: "2027-03-31"}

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

func TestReceivablesAgeingAndCustomers(t *testing.T) {
	today := "2026-12-06"
	// The outstanding rows (fixed facts: date, due, status) and their party
	// identities — the same canon the retired fold-based test pinned.
	rows := []AgeingRow{
		{Date: "2026-12-06", Due: 10000, Status: "active"},
		{Date: "2026-11-06", Due: 5000, Status: "active"},
		{Date: "2026-10-01", Due: 6000, Status: "active"},
		{Date: "2026-08-01", Due: 4000, Status: "active"},
		{Date: "2026-07-01", Due: 0, Status: "active"}, // settled
		{Date: "2026-05-01", Due: 4000, Status: "cancelled"},
	}
	like := []OutstandingLikeRow{
		{AgeingRow: rows[0], PartyID: "pa", PartyName: strPtr("Aditya")},
		{AgeingRow: rows[1], PartyID: "pb", PartyName: strPtr("Priya")},
		{AgeingRow: rows[2], PartyID: "pc", PartyName: strPtr("Chandra")},
		{AgeingRow: rows[3], PartyID: "pd", PartyName: strPtr("Deepak")},
		{AgeingRow: rows[4], PartyID: "pe", PartyName: strPtr("Esha")},
		{AgeingRow: rows[5], PartyID: "pf", PartyName: strPtr("Farhan")},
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

func TestReceiptNumber(t *testing.T) {
	got := ReceiptNumber("0f4d84c2-665d-4a72-b25b-2d80f5d34c6d", "in", "2026-06-15")
	want := "RCP-IN-20260615-0F4D84C2"
	if got != want {
		t.Errorf("ReceiptNumber = %q, want %q", got, want)
	}
}
