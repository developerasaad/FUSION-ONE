// Copyright (c) 2026 developerasaad
// All rights reserved.

// The alerts unit tests — the pure display/lifecycle vocabulary: severity
// ordering, display composition from structured context (never stale),
// the cursor codec, money rendering, and the civil-day arithmetic.
package alerts

import (
	"encoding/base64"
	"testing"
	"time"
)

func TestSeverityRank(t *testing.T) {
	if severityRank(SeverityCritical) >= severityRank(SeverityWarning) {
		t.Error("critical must rank before warning")
	}
	if severityRank(SeverityWarning) >= severityRank(SeverityInfo) {
		t.Error("warning must rank before info")
	}
	if severityRank(SeverityInfo) != 2 {
		t.Errorf("info rank = %d", severityRank(SeverityInfo))
	}
}

func TestGroupCatalog(t *testing.T) {
	for _, key := range []string{
		"overdue-receivables", "overdue-payables", "old-inventory",
		"aging-trade-in-stock", "zero-stock", "old-proformas", "fy-ended",
		"fy-closing-blocked", "failed-message-jobs", "ambiguous-message-jobs",
		"user-setup-pending", "security-incidents", "integration-incidents",
	} {
		if !groupExists(key) {
			t.Errorf("catalog missing %s", key)
		}
		if GroupTitle(key) == key {
			t.Errorf("catalog has no title for %s", key)
		}
		if groupAction(key) == "" {
			t.Errorf("catalog has no action for %s", key)
		}
	}
	if groupExists("nonexistent") {
		t.Error("unknown group must not exist")
	}
	// The sensitive (owner-only) groups.
	for _, key := range []string{"user-setup-pending", "security-incidents", "integration-incidents"} {
		if !groupSensitive(key) {
			t.Errorf("%s must be sensitive", key)
		}
	}
	for _, key := range []string{"overdue-receivables", "old-inventory", "fy-ended"} {
		if groupSensitive(key) {
			t.Errorf("%s must not be sensitive", key)
		}
	}
}

// The composed display must reflect the CURRENT business date and the
// effective severity — a 31-day-old invoice is "outstanding for 31 days"
// whenever it is read, never a stale snapshot.
func TestComposeOverdueReceivable(t *testing.T) {
	amt := 5000.0
	r := alertRow{
		Type:      "overdue_receivable",
		Effective: "warning",
		Amount:    &amt,
		Context:   []byte(`{"bill_number":"SAL-2026-27-0001","party_name":"Aditya Singh","anchor_date":"2026-10-07","overdue_days":30}`),
	}
	title, message := r.compose("2026-11-06")
	if title != "Overdue Receivable" {
		t.Errorf("title = %q", title)
	}
	want := "SAL-2026-27-0001 (Aditya Singh) — 5,000.00 Rs. outstanding for 30 days."
	if message != want {
		t.Errorf("message = %q want %q", message, want)
	}

	// Escalated (effective critical): the title carries the 90+ marker.
	r.Effective = "critical"
	title, _ = r.compose("2027-01-01")
	if title != "Overdue Receivable (90+ days)" {
		t.Errorf("escalated title = %q", title)
	}

	// Days advance with the read date — never stale.
	_, message = r.compose("2027-01-06")
	want2 := "SAL-2026-27-0001 (Aditya Singh) — 5,000.00 Rs. outstanding for 91 days."
	if message != want2 {
		t.Errorf("aged message = %q want %q", message, want2)
	}

	// Missing party name falls back to "customer" (the legacy canon).
	r.Context = []byte(`{"bill_number":"SAL-1","anchor_date":"2026-10-07"}`)
	_, message = r.compose("2026-11-06")
	if message != "SAL-1 (customer) — 5,000.00 Rs. outstanding for 30 days." {
		t.Errorf("fallback message = %q", message)
	}
}

func TestComposeInventoryAging(t *testing.T) {
	r := alertRow{
		Type:    "old_inventory",
		Context: []byte(`{"brand":"Samsung","model":"Galaxy S22","imei":"111","anchor_date":"2026-09-01","aging_days":90}`),
	}
	title, message := r.compose("2026-11-30")
	if title != "Old Inventory (90+ days)" {
		t.Errorf("title = %q", title)
	}
	if message != "Samsung Galaxy S22 (IMEI 111) — in stock for 90 days." {
		t.Errorf("message = %q", message)
	}

	r2 := alertRow{
		Type:    "aging_trade_in_stock",
		Context: []byte(`{"brand":"Apple","model":"iPhone 11","imei":"222","anchor_date":"2026-10-06"}`),
	}
	title, message = r2.compose("2026-12-06")
	if title != "Aging Trade-In Stock (60+ days)" {
		t.Errorf("title = %q", title)
	}
	if message != "Apple iPhone 11 (IMEI 222) — received on trade-in, unsold for 61 days." {
		t.Errorf("message = %q", message)
	}
}

func TestComposeMessaging(t *testing.T) {
	r := alertRow{
		Type:      "message_job_failed",
		Effective: "warning",
		Context:   []byte(`{"label":"Invoice","target":"SAL-1","job_type":"invoice_send"}`),
	}
	title, message := r.compose("2026-12-06")
	if title != "Invoice Delivery Failed" {
		t.Errorf("title = %q", title)
	}
	if message != "Invoice for SAL-1 could not be delivered on WhatsApp." {
		t.Errorf("message = %q", message)
	}

	r2 := alertRow{
		Type:    "message_job_ambiguous",
		Context: []byte(`{"label":"Payment Receipt","job_type":"receipt"}`),
	}
	_, m2 := r2.compose("2026-12-06")
	if m2 != "Payment Receipt has an ambiguous delivery outcome — delivery could not be confirmed. Verify in Message History before resending." {
		t.Errorf("ambiguous message = %q", m2)
	}
}

func TestComposeUserAndFY(t *testing.T) {
	r := alertRow{Type: "user_setup_pending",
		Context: []byte(`{"email":"new.staff@fusionone.test","deadline_days":7,"anchor_date":"2026-11-01"}`)}
	_, m := r.compose("2026-11-08")
	if m != "new.staff@fusionone.test was invited but has not completed account setup within 7 days of provisioning." {
		t.Errorf("setup message = %q", m)
	}

	r2 := alertRow{Type: "fy_ended",
		Context: []byte(`{"start_date":"2026-04-01","end_date":"2027-03-31"}`)}
	title, m2 := r2.compose("2027-04-02")
	if title != "Financial Year Ended" {
		t.Errorf("title = %q", title)
	}
	if m2 != "FY 1 Apr 2026 to 31 Mar 2027 ended on 31 Mar 2027. Review its closing readiness and close it — the next financial year opens through the year-open transition when its start date arrives." {
		t.Errorf("message = %q", m2)
	}
}

func TestActionFor(t *testing.T) {
	id := "9b7f6e2a-1111-2222-3333-444455556666"
	at := "sale"
	r := alertRow{ActionType: &at, ActionID: &id}
	a := r.actionFor()
	if a.Type != "sale" || a.ID == nil || *a.ID != id || a.Label != "View invoice" {
		t.Errorf("action = %+v", a)
	}
	if (&alertRow{}).actionFor() != nil {
		t.Error("no action type must yield nil")
	}
}

func TestItemsCursorRoundTrip(t *testing.T) {
	opened := "2026-11-08T09:00:00Z"
	cursor := encodeItemsCursor("critical", opened, "id-1")
	rank, gotOpened, id, ok := decodeItemsCursor(cursor)
	if !ok || rank != 0 || gotOpened != opened || id != "id-1" {
		t.Fatalf("round trip: %d %q %q %v", rank, gotOpened, id, ok)
	}
	// Opaque: no readable inputs.
	decoded, _ := base64.RawURLEncoding.DecodeString(cursor)
	if len(decoded) == 0 || string(decoded) == "critical" {
		t.Error("cursor must be opaque encoding, not plaintext")
	}
	// First page: the empty cursor.
	if rank, _, _, ok := decodeItemsCursor(""); !ok || rank != -1 {
		t.Errorf("empty cursor: %d %v", rank, ok)
	}
	// Malformed cursors are client errors.
	for _, bad := range []string{"not-base64!!!", "only-one-part", "critical\x00x"} {
		if _, _, _, ok := decodeItemsCursor(cursor[:len(cursor)/2] + bad[:3]); ok {
			t.Errorf("malformed cursor accepted: %q", bad)
		}
	}
	if _, _, _, ok := decodeItemsCursor(encodeItemsCursor("bogus", "x", "y")); ok {
		t.Error("unknown severity must be rejected")
	}
}

func TestFormatMoneyIN(t *testing.T) {
	cases := []struct {
		in   float64
		want string
	}{
		{5000, "5,000.00"},
		{35500, "35,500.00"},
		{1234567.5, "12,34,567.50"},      // Indian grouping
		{12345678.995, "1,23,45,679.00"}, // round half-up carries
		{0, "0.00"},
		{-150.25, "-150.25"},
	}
	for _, c := range cases {
		if got := formatMoneyIN(c.in); got != c.want {
			t.Errorf("formatMoneyIN(%v) = %q want %q", c.in, got, c.want)
		}
	}
}

func TestFormatAmountText(t *testing.T) {
	if got := formatAmountText("54500.00"); got != "54,500.00 Rs." {
		t.Errorf("formatAmountText = %q", got)
	}
	if got := formatAmountText("1234567.50"); got != "12,34,567.50 Rs." {
		t.Errorf("formatAmountText = %q", got)
	}
	if got := formatAmountText("-99.99"); got != "-99.99 Rs." {
		t.Errorf("formatAmountText = %q", got)
	}
}

func TestDaysBetween(t *testing.T) {
	if daysBetween("2026-10-07", "2026-11-06") != 30 {
		t.Error("30-day span")
	}
	if daysBetween("2026-11-06", "2026-10-07") != -30 {
		t.Error("negative span")
	}
	// Year boundary.
	if daysBetween("2026-12-31", "2027-01-01") != 1 {
		t.Error("year boundary")
	}
	// Leap year.
	if daysBetween("2024-02-28", "2024-03-01") != 2 {
		t.Error("leap year")
	}
	if daysBetween("2023-02-28", "2023-03-01") != 1 {
		t.Error("non-leap year")
	}
}

func TestShortDate(t *testing.T) {
	if shortDate("2026-04-01") != "1 Apr 2026" {
		t.Errorf("shortDate = %q", shortDate("2026-04-01"))
	}
}

func TestSensitiveDomain(t *testing.T) {
	if !sensitiveDomain(DomainUsers) || !sensitiveDomain(DomainIntegrations) {
		t.Error("users + integrations are sensitive")
	}
	if sensitiveDomain(DomainSales) || sensitiveDomain(DomainMessaging) {
		t.Error("business domains are not sensitive")
	}
}

func TestTodayISO(t *testing.T) {
	// A fixed IST instant: 2026-11-08 03:00 IST is 2026-11-07 21:30 UTC.
	fixed := time.Date(2026, 11, 7, 21, 30, 0, 0, time.UTC)
	if got := todayISO(fixedClock{fixed}); got != "2026-11-08" {
		t.Errorf("todayISO = %q (IST date expected)", got)
	}
}

type fixedClock struct{ t time.Time }

func (f fixedClock) BusinessDate() time.Time { return f.t }
