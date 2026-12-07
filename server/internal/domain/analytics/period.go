// Copyright (c) 2026 developerasaad
// All rights reserved.

// The analytics period model — the ONE shared filter resolution reused by
// every metric surface and (with the export preset mapping) the Excel
// reports. Ported from features/analytics/period.ts: a period is always
// resolved against the SELECTED financial year and clamped into its bounds;
// boundaries are inclusive on both ends; an empty window (from > to) is
// representable and intentionally kept.
package analytics

import "fmt"

var monthsShort = [12]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}

// DateInRange is TRUE when a business date falls inside the inclusive range.
func DateInRange(date string, r DateRange) bool {
	d := DateOnly(date)
	return d >= r.From && d <= r.To
}

// DateOnly normalizes any date-ish value to its YYYY-MM-DD part.
func DateOnly(value string) string {
	if len(value) < 10 {
		return value[:len(value)]
	}
	return value[:10]
}

// MonthEnd returns the last calendar day (YYYY-MM-DD) of d's month.
func MonthEnd(d string) string {
	y := atoi(d[0:4])
	m := atoi(d[5:7])
	last := daysInMonth(y, m)
	return fmt.Sprintf("%s-%02d", d[0:7], last)
}

func daysInMonth(y, m int) int {
	switch m {
	case 1, 3, 5, 7, 8, 10, 12:
		return 31
	case 4, 6, 9, 11:
		return 30
	default: // February
		if y%4 == 0 && (y%100 != 0 || y%400 == 0) {
			return 29
		}
		return 28
	}
}

func monthStart(d string) string { return d[0:7] + "-01" }

func quarterBounds(d string) DateRange {
	y := atoi(d[0:4])
	m := atoi(d[5:7])
	q := (m - 1) / 3
	fromMonth := q*3 + 1
	toMonth := fromMonth + 2
	lastDay := daysInMonth(y, toMonth)
	return DateRange{
		From: fmt.Sprintf("%04d-%02d-01", y, fromMonth),
		To:   fmt.Sprintf("%04d-%02d-%02d", y, toMonth, lastDay),
	}
}

// lowerBound is the intersection lower bound: never earlier than the FY start.
func lowerBound(value, fyStart string) string {
	if value > fyStart {
		return value
	}
	return fyStart
}

// upperBound is the intersection upper bound: never later than the FY end.
func upperBound(value, fyEnd string) string {
	if value < fyEnd {
		return value
	}
	return fyEnd
}

func atoi(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return n
		}
		n = n*10 + int(s[i]-'0')
	}
	return n
}

// ResolvePeriod resolves a preset into the authoritative FY-clamped period.
// "This Month" / "This Quarter" / "Custom" are INTERSECTED with the FY
// window; when the intersection is empty the period resolves empty
// (from > to) and metric surfaces show their empty-period states.
func ResolvePeriod(preset PeriodPreset, fy *FinancialYearLite, custom DateRange, today string) Period {
	fyStart, fyEnd := "", ""
	if fy != nil {
		fyStart = DateOnly(fy.StartDate)
		fyEnd = DateOnly(fy.EndDate)
	}
	from, to := fyStart, fyEnd
	if fy != nil {
		switch preset {
		case PresetMonth:
			from = lowerBound(monthStart(today), fyStart)
			to = upperBound(MonthEnd(today), fyEnd)
		case PresetQuarter:
			q := quarterBounds(today)
			from = lowerBound(q.From, fyStart)
			to = upperBound(q.To, fyEnd)
		case PresetCustom:
			cFrom := DateOnly(custom.From)
			if cFrom == "" {
				cFrom = fyStart
			}
			cTo := DateOnly(custom.To)
			if cTo == "" {
				cTo = fyEnd
			}
			from = lowerBound(cFrom, fyStart)
			to = upperBound(cTo, fyEnd)
		}
	}
	return Period{Preset: preset, DateRange: DateRange{From: from, To: to}}
}

// IsEmptyPeriod is TRUE when the resolved window contains no possible
// business dates.
func IsEmptyPeriod(p Period) bool { return p.From > p.To }

// FormatDateLabel renders "12 Oct 2026" from a YYYY-MM-DD value.
func FormatDateLabel(d string) string {
	value := DateOnly(d)
	if len(value) < 10 {
		return value
	}
	y := value[0:4]
	m := atoi(value[5:7])
	day := atoi(value[8:10])
	if y == "" || m < 1 || m > 12 || day == 0 {
		return value
	}
	return fmt.Sprintf("%d %s %s", day, monthsShort[m-1], y)
}

// PeriodLabel is the human label for a period (used by pages and reports).
func PeriodLabel(p Period) string {
	if IsEmptyPeriod(p) {
		return "No matching dates in this financial year"
	}
	if p.From == p.To {
		return FormatDateLabel(p.From)
	}
	return FormatDateLabel(p.From) + " \u2013 " + FormatDateLabel(p.To)
}

// FYLabel renders the app's FY label convention ("FY 2026–2027").
func FYLabel(fy *FinancialYearLite) string {
	if fy == nil {
		return "\u2014"
	}
	return fmt.Sprintf("FY %s\u2013%s", fy.StartDate[0:4], fy.EndDate[0:4])
}

// MonthLabel renders the short month label ("Apr 2026") for chart axes.
func MonthLabel(month string) string {
	if len(month) < 7 {
		return month
	}
	y := month[0:4]
	m := atoi(month[5:7])
	if y == "" || m < 1 || m > 12 {
		return month
	}
	return fmt.Sprintf("%s %d", monthsShort[m-1], atoi(y))
}
