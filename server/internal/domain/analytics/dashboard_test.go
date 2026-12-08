// Copyright (c) 2026 developerasaad
// All rights reserved.

// Unit tests for the dashboard section contract: period resolution
// (month-to-date / FY-to-date / historical whole-year, strict validation),
// view/kind selector validation, and the settlement-state classifier
// (zero denominators never fabricate percentages; tiny outstanding
// balances are never labeled fully settled; invalid reconciliation is
// reported, not clamped).
package analytics

import "testing"

func TestResolveDashboardPeriodOpenYear(t *testing.T) {
	fy := FinancialYearLite{StartDate: "2026-04-01", EndDate: "2027-03-31", Status: "open"}
	today := "2026-12-09"

	// Default and "month": month-to-date — elapsed only, never future dates.
	p, err := resolveDashboardPeriod(fy, "", today)
	if err != nil {
		t.Fatal(err)
	}
	if p.Preset != PresetMonth || p.From != "2026-12-01" || p.To != "2026-12-09" {
		t.Errorf("default period: %+v", p)
	}
	p, err = resolveDashboardPeriod(fy, "month", today)
	if err != nil {
		t.Fatal(err)
	}
	if p.Preset != PresetMonth || p.From != "2026-12-01" || p.To != "2026-12-09" {
		t.Errorf("month period: %+v", p)
	}

	// A month that begins before the FY start clamps to the FY start.
	early := FinancialYearLite{StartDate: "2026-12-05", EndDate: "2027-03-31", Status: "open"}
	p, err = resolveDashboardPeriod(early, "month", "2026-12-09")
	if err != nil {
		t.Fatal(err)
	}
	if p.From != "2026-12-05" || p.To != "2026-12-09" {
		t.Errorf("clamped month period: %+v", p)
	}

	// FY-to-date: the FY start through today.
	p, err = resolveDashboardPeriod(fy, "fy", today)
	if err != nil {
		t.Fatal(err)
	}
	if p.Preset != PresetFY || p.From != "2026-04-01" || p.To != "2026-12-09" {
		t.Errorf("fy period: %+v", p)
	}

	// Analytics presets are rejected: no quarters, custom ranges, comparisons.
	if _, err := resolveDashboardPeriod(fy, "quarter", today); err == nil {
		t.Error("quarter must be rejected")
	}
	if _, err := resolveDashboardPeriod(fy, "custom", today); err == nil {
		t.Error("custom must be rejected")
	}
}

func TestResolveDashboardPeriodClosedYear(t *testing.T) {
	fy := FinancialYearLite{StartDate: "2025-04-01", EndDate: "2026-03-31", Status: "closed"}

	// A historical year always resolves to the entire year regardless of
	// the preset intent.
	for _, preset := range []string{"", "month", "fy"} {
		p, err := resolveDashboardPeriod(fy, preset, "2026-12-09")
		if err != nil {
			t.Fatalf("preset %q: %v", preset, err)
		}
		if p.Preset != PresetFY || p.From != "2025-04-01" || p.To != "2026-03-31" {
			t.Errorf("historical period (preset %q): %+v", preset, p)
		}
	}
}

func TestParseDashboardSelectors(t *testing.T) {
	if v, err := parseDashboardView(""); err != nil || v != DashboardViewBusiness {
		t.Errorf("default view: %v %v", v, err)
	}
	if v, err := parseDashboardView("payments"); err != nil || v != DashboardViewPayments {
		t.Errorf("payments view: %v %v", v, err)
	}
	if _, err := parseDashboardView("trends"); err == nil {
		t.Error("invalid view must be rejected")
	}
	if k, err := parseDashboardKind(""); err != nil || k != DashboardKindSales {
		t.Errorf("default kind: %v %v", k, err)
	}
	if k, err := parseDashboardKind("purchases"); err != nil || k != DashboardKindPurchases {
		t.Errorf("purchases kind: %v %v", k, err)
	}
	if _, err := parseDashboardKind("meter"); err == nil {
		t.Error("invalid kind must be rejected")
	}
}

func TestClassifySettlementStates(t *testing.T) {
	cases := []struct {
		name  string
		sums  settlementSums
		state string
		pct   *float64 // nil = must be nil
	}{
		{"no invoices — empty", settlementSums{}, "empty", nil},
		{"invoices but no payable amount", settlementSums{
			counts: PaymentOverviewCounts{Total: 2, Paid: 2, ZeroPayable: 2}}, "no_payment_required", nil},
		{"fully settled", settlementSums{
			counts:  PaymentOverviewCounts{Total: 2, Paid: 2},
			payable: 1000, paidAmount: 1000, outstanding: 0}, "paid", f(100)},
		{"partial", settlementSums{
			counts:  PaymentOverviewCounts{Total: 2, Paid: 1, Partial: 1},
			payable: 1000, paidAmount: 350, outstanding: 650}, "partial", f(35)},
		{"unpaid", settlementSums{
			counts:  PaymentOverviewCounts{Total: 1, Unpaid: 1},
			payable: 1000, outstanding: 1000}, "unpaid", f(0)},
		{"tiny outstanding is not fully settled", settlementSums{
			counts:  PaymentOverviewCounts{Total: 1, Partial: 1},
			payable: 100, paidAmount: 99.99, outstanding: 0.01}, "partial", f(99.99)},
		{"invalid reconciliation is reported", settlementSums{
			counts:  PaymentOverviewCounts{Total: 1, Partial: 1},
			payable: 100, paidAmount: 60, outstanding: 50}, "inconsistent", f(60)},
	}
	for _, tc := range cases {
		state, pct := classifySettlement(tc.sums)
		if state != tc.state {
			t.Errorf("%s: state = %q, want %q", tc.name, state, tc.state)
		}
		if tc.pct == nil {
			if pct != nil {
				t.Errorf("%s: percentage = %v, want nil", tc.name, *pct)
			}
			continue
		}
		if pct == nil || *pct != *tc.pct {
			t.Errorf("%s: percentage = %v, want %v", tc.name, pct, *tc.pct)
		}
	}
}

func f(v float64) *float64 { return &v }
