// The workbook renderer's self-contained structural tests (over the
// fixture fold): sheet order, masthead geometry, header order, totals row,
// the empty-state merge, and the static-values-only contract. The full
// cell-level parity against the reference renderer runs in the harness
// (database/tools/reports-parity).
package reports

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/xuri/excelize/v2"

	"fusionone.com/server/internal/domain/analytics"
)

// renderFixtureToFile renders one fixture report and opens it.
func renderFixtureToFile(t *testing.T, id ReportID, period analytics.DateRange) *excelize.File {
	t.Helper()
	meta, reports := buildFixture(func(o *FixtureOptions) {
		if period.From != "" {
			o.Period = analytics.Period{Preset: analytics.PresetCustom, DateRange: period}
		}
	})
	ds := reports[id]
	data, err := RenderWorkbook(meta, ds)
	if err != nil {
		t.Fatalf("render: %v", err)
	}
	path := filepath.Join(t.TempDir(), string(id)+".xlsx")
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
	opened, err := excelize.OpenFile(path)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	t.Cleanup(func() { _ = opened.Close() })
	return opened
}

func TestRenderedWorkbookStructure(t *testing.T) {
	// The sales register over the fixture's full FY period.
	opened := renderFixtureToFile(t, SalesRegister, analytics.DateRange{})
	sheets := opened.GetSheetList()
	if strings.Join(sheets, "|") != "Sales Register|Sale Items" {
		t.Errorf("sheet order: %v", sheets)
	}
	rows, err := opened.GetRows("Sales Register")
	if err != nil {
		t.Fatal(err)
	}
	// Masthead geometry: store name, contact, title, meta, blank, header.
	if len(rows) < 6 || rows[0][0] != "ABC MOBILE STORE" {
		t.Fatalf("masthead row 1: %v", rows[0])
	}
	if !strings.Contains(rows[1][0], "12 Market Road") || !strings.Contains(rows[1][0], "+919900112233") {
		t.Errorf("contact row: %q", rows[1][0])
	}
	if rows[2][0] != "Sales Register" {
		t.Errorf("title row: %q", rows[2][0])
	}
	if !strings.Contains(rows[3][0], "Period: 1 Apr 2026") || !strings.Contains(rows[3][0], "FY 2026\u20132027") {
		t.Errorf("meta row: %q", rows[3][0])
	}
	if got := strings.Join(rows[5], "|"); got != "Date|Invoice No.|Item Name|Customer|Total Amount|Received|Balance|Status" {
		t.Errorf("header row: %q", got)
	}
	// 7 data rows + totals row present.
	if len(rows) < 14 {
		t.Fatalf("rows = %d, want at least 14", len(rows))
	}
	foundTotal := false
	for _, row := range rows {
		if len(row) > 0 && row[0] == "Total" {
			foundTotal = true
		}
	}
	if !foundTotal {
		t.Error("totals row label missing")
	}

	// Empty period: header retained, merged banner, no fake rows.
	empty := renderFixtureToFile(t, SalesRegister, analytics.DateRange{From: "2026-01-01", To: "2026-02-28"})
	merges, err := empty.GetMergeCells("Sales Register")
	if err != nil {
		t.Fatal(err)
	}
	merged := false
	for _, m := range merges {
		if m.GetStartAxis() == "A7" && m.GetEndAxis() == "H7" {
			merged = true
		}
	}
	if !merged {
		t.Errorf("empty-state merge A7:H7 missing: %+v", merges)
	}
	rowsEmpty, _ := empty.GetRows("Sales Register")
	if len(rowsEmpty) < 7 || !strings.Contains(rowsEmpty[6][0], "No records in this reporting period.") {
		t.Errorf("empty-state banner: %v", rowsEmpty)
	}
	// No fake data rows and no totals row — the notes may follow.
	if len(rowsEmpty) < 8 || !strings.Contains(rowsEmpty[7][0], "Cancelled invoices are excluded") {
		t.Errorf("the exclusion note must follow the banner: %v", rowsEmpty)
	}
	for _, row := range rowsEmpty {
		if len(row) > 0 && row[0] == "Total" {
			t.Error("empty registers must not carry a totals row")
		}
	}
}

func TestRenderedSnapshotMasthead(t *testing.T) {
	opened := renderFixtureToFile(t, InventorySnapshot, analytics.DateRange{})
	rows, err := opened.GetRows("Inventory Register")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(rows[3][0], "As of: 6 Dec 2026") {
		t.Errorf("snapshot masthead must carry the As-of line: %q", rows[3][0])
	}
	if strings.Contains(rows[3][0], "Period:") {
		t.Errorf("snapshot masthead must never carry a period: %q", rows[3][0])
	}
}
