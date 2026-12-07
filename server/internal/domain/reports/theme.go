// Copyright (c) 2026 developerasaad
// All rights reserved.

// The workbook theme — the ONE styling vocabulary for every report sheet.
// Ported from features/reports/excel/theme.ts: the slate palette + the
// indigo accent, the Calibri type scale, the money/date/int number
// formats, and the standard row heights.
package reports

import (
	"fmt"
	"strings"
	"time"
)

// Palette (slate scale + the app's single indigo accent), ARGB.
const (
	cAccent   = "4F46E5"
	cAccentDk = "312E81"
	cSlate900 = "0F172A"
	cSlate700 = "334155"
	cSlate500 = "64748B"
	cSlate400 = "94A3B8"
	cSlate300 = "CBD5E1"
	cSlate200 = "E2E8F0"
	cSlate100 = "F1F5F9"
	cWhite    = "FFFFFF"
	cGridline = cSlate200
)

// Number formats (exact strings from the reference theme).
const (
	FmtMoney = "\"\u20B9\"#,##0.00;[Red]-\"\u20B9\"#,##0.00"
	FmtInt   = "#,##0"
	FmtDays  = "#,##0"
	FmtDate  = "dd mmm yyyy"
)

// RowHeight is the standard row heights (points).
var rowHeight = struct {
	storeName    float64
	storeContact float64
	reportTitle  float64
	metaLine     float64
	blockTitle   float64
	header       float64
	data         float64
	note         float64
}{
	24, 13, 19, 13, 16, 20, 15, 12,
}

// calibriFont is the theme's font family.
const calibri = "Calibri"

// formatGeneratedAt formats an ISO timestamp for the "Generated" meta line
// — the reference's en-IN convention: "30 Oct 2026, 2:45 pm".
func formatGeneratedAt(iso string) string {
	t, err := time.Parse(time.RFC3339, iso)
	if err != nil {
		// Millisecond variants and other shapes: try a couple more layouts.
		for _, layout := range []string{"2006-01-02T15:04:05.000Z", "2006-01-02T15:04:05Z", "2006-01-02"} {
			if t, err = time.Parse(layout, iso); err == nil {
				break
			}
		}
		if err != nil {
			return iso
		}
	}
	hour := t.Hour()
	suffix := "am"
	h12 := hour % 12
	if h12 == 0 {
		h12 = 12
	}
	if hour >= 12 {
		suffix = "pm"
	}
	return fmt.Sprintf("%d %s %d, %d:%02d %s",
		t.Day(), monthsShortOf(t.Month()), t.Year(), h12, t.Minute(), suffix)
}

var monthsShort = [12]string{"Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"}

func monthsShortOf(m time.Month) string { return monthsShort[int(m)-1] }

// contactLine joins the store address and phone the masthead way:
// "address  ·  phone" (two spaces around the middot).
func contactLine(address, phone *string) string {
	parts := []string{}
	if address != nil && *address != "" {
		parts = append(parts, *address)
	}
	if phone != nil && *phone != "" {
		parts = append(parts, *phone)
	}
	return strings.Join(parts, "  \u00b7  ")
}
