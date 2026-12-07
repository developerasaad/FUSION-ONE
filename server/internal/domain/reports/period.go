// Copyright (c) 2026 developerasaad
// All rights reserved.

// The export period model — the validated, FY-clamped, inclusive range the
// report export resolves. Ported from features/reports/exportPeriod.ts:
// This Month / Last Month / Financial Year / Custom Period, all intersected
// with the selected FY; boundaries inclusive on both ends.
package reports

import (
	"fmt"

	"fusionone.com/server/internal/domain/analytics"
)

// ExportPreset is the export dialog's preset vocabulary.
type ExportPreset string

const (
	ExportThisMonth     ExportPreset = "this-month"
	ExportLastMonth     ExportPreset = "last-month"
	ExportFinancialYear ExportPreset = "financial-year"
	ExportCustom        ExportPreset = "custom"
)

// ParseExportPreset validates a preset value; "" resolves to the default
// (financial-year). Returns false for unknown values.
func ParseExportPreset(raw string) (ExportPreset, bool) {
	switch raw {
	case "", "this-month":
		return ExportThisMonth, true
	case "last-month":
		return ExportLastMonth, true
	case "financial-year":
		return ExportFinancialYear, true
	case "custom":
		return ExportCustom, true
	default:
		return "", false
	}
}

// lastMonthBounds is the previous calendar month of today, as a range.
func lastMonthBounds(today string) analytics.DateRange {
	y := analytics.DateOnly(today)
	year := atoi4(y[0:4])
	month := atoi4(y[5:7]) - 1
	if month < 1 {
		month = 12
		year--
	}
	return analytics.DateRange{
		From: fmt.Sprintf("%04d-%02d-01", year, month),
		To:   analytics.MonthEnd(fmt.Sprintf("%04d-%02d-15", year, month)),
	}
}

func atoi4(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return n
		}
		n = n*10 + int(s[i]-'0')
	}
	return n
}

// ResolveExportPeriod resolves a preset (+ custom bounds) into the
// authoritative, FY-clamped, inclusive export range. An empty window
// (from > to) is representable — callers reject it.
func ResolveExportPeriod(preset ExportPreset, fy *analytics.FinancialYearLite, custom analytics.DateRange, today string) analytics.DateRange {
	fyStart, fyEnd := "1900-01-01", "2999-12-31"
	if fy != nil {
		if v := analytics.DateOnly(fy.StartDate); v != "" {
			fyStart = v
		}
		if v := analytics.DateOnly(fy.EndDate); v != "" {
			fyEnd = v
		}
	}
	from, to := fyStart, fyEnd
	switch preset {
	case ExportThisMonth:
		from = lowerBound2(today[0:7]+"-01", fyStart)
		to = upperBound2(analytics.MonthEnd(today), fyEnd)
	case ExportLastMonth:
		lm := lastMonthBounds(today)
		from = lowerBound2(lm.From, fyStart)
		to = upperBound2(lm.To, fyEnd)
	case ExportCustom:
		cFrom := analytics.DateOnly(custom.From)
		if cFrom == "" {
			cFrom = fyStart
		}
		cTo := analytics.DateOnly(custom.To)
		if cTo == "" {
			cTo = fyEnd
		}
		// Auto-order the pair — an inverted range is never useful.
		if cTo < cFrom {
			cFrom, cTo = cTo, cFrom
		}
		from = lowerBound2(cFrom, fyStart)
		to = upperBound2(cTo, fyEnd)
	}
	return analytics.DateRange{From: from, To: to}
}

func lowerBound2(value, fyStart string) string {
	if value > fyStart {
		return value
	}
	return fyStart
}

func upperBound2(value, fyEnd string) string {
	if value < fyEnd {
		return value
	}
	return fyEnd
}
