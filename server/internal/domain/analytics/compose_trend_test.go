// Copyright (c) 2026 developerasaad
// All rights reserved.

// The purchase-trend composition unit test (moved from the reports
// fixture — the trend is the analytics Purchase tab's concern; the SQL
// bucketing is covered by the parity test over the live baseline).
package analytics

import (
	"testing"
)

func TestComposePurchaseTrendFixture(t *testing.T) {
	fyRange := DateRange{From: "2026-04-01", To: "2027-03-31"}
	// The SQL buckets for the reference scenario (sparse — the skeleton
	// fills all 12 months in order, zero-filled).
	buckets := map[string]float64{"2026-04": 13500, "2026-10": 100000, "2026-11": 91000, "2027-01": 24000}
	points := composePurchaseTrend(fyRange, true, buckets)
	if len(points) != 12 {
		t.Fatalf("trend points = %d, want 12", len(points))
	}
	if points[0].Label != "Apr 2026" || points[11].Label != "Mar 2027" {
		t.Errorf("trend labels: %q..%q", points[0].Label, points[11].Label)
	}
	byLabel := map[string]float64{}
	var sum float64
	for _, p := range points {
		byLabel[p.Label] = p.Value
		sum += p.Value
	}
	if byLabel["Apr 2026"] != 13500 || byLabel["Oct 2026"] != 100000 || byLabel["Nov 2026"] != 91000 || byLabel["Jan 2027"] != 24000 {
		t.Errorf("trend buckets: %v", byLabel)
	}
	if byLabel["Dec 2026"] != 0 {
		t.Errorf("December recovery bill must be excluded: %v", byLabel["Dec 2026"])
	}
	if sum != 228500 {
		t.Errorf("trend sum = %v, want 228500 (real bills only)", sum)
	}

	// A short window (<= 2 months) composes daily buckets, inclusive ends.
	daily := composePurchaseTrend(DateRange{From: "2026-10-05", To: "2026-10-07"}, false, map[string]float64{"2026-10-05": 100000})
	if len(daily) != 3 || daily[0].Label != "5 Oct 2026" || daily[2].Label != "7 Oct 2026" {
		t.Fatalf("daily trend: %+v", daily)
	}
	if daily[0].Value != 100000 || daily[1].Value != 0 {
		t.Errorf("daily values: %+v", daily)
	}
}
