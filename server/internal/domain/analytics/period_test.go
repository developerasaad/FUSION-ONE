// Copyright (c) 2026 developerasaad
// All rights reserved.

// The period model's unit tests — ported from analyticsPeriod.test.ts:
// preset resolution against the FY, clamping, empty-period representability,
// and the label conventions.
package analytics

import "testing"

var testFY = FinancialYearLite{ID: "fy1", StartDate: "2026-04-01", EndDate: "2027-03-31", Status: "open"}

func TestResolvePeriodFY(t *testing.T) {
	p := ResolvePeriod(PresetFY, &testFY, DateRange{}, "2026-10-08")
	if p.Preset != PresetFY || p.From != "2026-04-01" || p.To != "2027-03-31" {
		t.Errorf("fy preset: %+v", p)
	}
}

func TestResolvePeriodMonth(t *testing.T) {
	p := ResolvePeriod(PresetMonth, &testFY, DateRange{}, "2026-10-08")
	if p.From != "2026-10-01" || p.To != "2026-10-31" {
		t.Errorf("month preset: %+v", p)
	}
}

func TestResolvePeriodQuarter(t *testing.T) {
	p := ResolvePeriod(PresetQuarter, &testFY, DateRange{}, "2026-10-08")
	if p.From != "2026-10-01" || p.To != "2026-12-31" {
		t.Errorf("quarter preset: %+v", p)
	}
	// Q1 of the FY (Apr–Jun) with today inside it.
	q2 := ResolvePeriod(PresetQuarter, &testFY, DateRange{}, "2026-05-15")
	if q2.From != "2026-04-01" || q2.To != "2026-06-30" {
		t.Errorf("Q1 preset: %+v", q2)
	}
}

func TestResolvePeriodCustomClamped(t *testing.T) {
	p := ResolvePeriod(PresetCustom, &testFY, DateRange{From: "2026-01-01", To: "2027-12-31"}, "2026-10-08")
	if p.From != "2026-04-01" || p.To != "2027-03-31" {
		t.Errorf("custom clamp: %+v", p)
	}
}

func TestResolvePeriodEmptyWindow(t *testing.T) {
	futureFY := FinancialYearLite{ID: "fy2", StartDate: "2027-04-01", EndDate: "2028-03-31", Status: "open"}
	p := ResolvePeriod(PresetMonth, &futureFY, DateRange{}, "2026-10-08")
	if !IsEmptyPeriod(p) || p.From <= p.To {
		t.Errorf("empty window must be representable: %+v", p)
	}
}

func TestResolvePeriodWithoutFY(t *testing.T) {
	p := ResolvePeriod(PresetMonth, nil, DateRange{}, "2026-10-08")
	if p.From != "" || p.To != "" {
		t.Errorf("null FY falls back to empty bounds: %+v", p)
	}
}

func TestPeriodLabels(t *testing.T) {
	if got := FormatDateLabel("2026-10-07"); got != "7 Oct 2026" {
		t.Errorf("formatDateLabel = %q", got)
	}
	if got := PeriodLabel(Period{Preset: PresetFY, DateRange: fyRange}); got != "1 Apr 2026 \u2013 31 Mar 2027" {
		t.Errorf("periodLabel = %q", got)
	}
	if got := PeriodLabel(Period{Preset: PresetCustom, DateRange: DateRange{From: "2026-10-07", To: "2026-10-07"}}); got != "7 Oct 2026" {
		t.Errorf("single-day label = %q", got)
	}
	if got := PeriodLabel(Period{Preset: PresetMonth, DateRange: DateRange{From: "2026-11-01", To: "2026-10-01"}}); got != "No matching dates in this financial year" {
		t.Errorf("empty label = %q", got)
	}
	if got := FYLabel(&testFY); got != "FY 2026\u20132027" {
		t.Errorf("fyLabel = %q", got)
	}
	if got := FYLabel(nil); got != "\u2014" {
		t.Errorf("fyLabel(nil) = %q", got)
	}
	if got := MonthLabel("2026-04"); got != "Apr 2026" {
		t.Errorf("monthLabel = %q", got)
	}
}

func TestMonthEnd(t *testing.T) {
	if got := MonthEnd("2026-10-08"); got != "2026-10-31" {
		t.Errorf("MonthEnd = %q", got)
	}
	if got := MonthEnd("2027-02-10"); got != "2027-02-28" {
		t.Errorf("MonthEnd (non-leap) = %q", got)
	}
	if got := MonthEnd("2024-02-10"); got != "2024-02-29" {
		t.Errorf("MonthEnd (leap) = %q", got)
	}
}
