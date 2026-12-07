// Copyright (c) 2026 developerasaad
// All rights reserved.

// The report filename convention — the sanitized store name, the report
// name and the financial year (or the As-of date for snapshots). Ported
// from features/reports/export.ts.
package reports

import (
	"regexp"
	"strings"

	"fusionone.com/server/internal/domain/analytics"
)

var slugNonAlnum = regexp.MustCompile(`[^a-zA-Z0-9]+`)
var slugEdge = regexp.MustCompile(`^-+|-+$`)

// Slug sanitizes a label for filenames.
func Slug(value string) string {
	s := slugNonAlnum.ReplaceAllString(value, "-")
	s = slugEdge.ReplaceAllString(s, "")
	if len(s) > 60 {
		s = s[:60]
	}
	return s
}

// FYFilenameFragment renders "FY2026-2027" from the FY's own start/end
// years (the period bounds as the honest fallback).
func FYFilenameFragment(fy *analytics.FinancialYearLite, period analytics.DateRange) string {
	start, end := period.From, period.To
	if fy != nil {
		start, end = fy.StartDate, fy.EndDate
	}
	return "FY" + start[0:4] + "-" + end[0:4]
}

// ReportFilename renders the canonical report filename, e.g.
// "Fusion-Gadgets_Sales_Register_FY2026-2027.xlsx". Snapshot reports carry
// the As-of date instead of the financial year. When no store name is
// configured the filename stays clean.
func ReportFilename(store StoreBranding, info ReportInfo, fy *analytics.FinancialYearLite, period analytics.DateRange, asOf string) string {
	storePart := ""
	if store.Name != nil && strings.TrimSpace(*store.Name) != "" {
		storePart = Slug(*store.Name)
	}
	when := FYFilenameFragment(fy, period)
	if info.DateKind == DateKindAsOf && asOf != "" {
		if len(asOf) >= 10 {
			when = asOf[0:10]
		} else {
			when = asOf
		}
	}
	parts := []string{}
	if storePart != "" {
		parts = append(parts, storePart)
	}
	parts = append(parts, info.FilenameSlug, when)
	return strings.Join(parts, "_") + ".xlsx"
}
