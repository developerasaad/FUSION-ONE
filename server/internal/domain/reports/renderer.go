// Copyright (c) 2026 developerasaad
// All rights reserved.

// The shared workbook renderer — ONE generic engine that draws any report
// dataset as professional worksheets, the exact port of the reference
// features/reports/excel/{renderer,workbook}.ts layout onto excelize:
// the same masthead geometry, block layout, cell styles, row heights,
// column widths, merges, hidden gridlines, and fit-to-width print setup
// with repeated header rows and a page-number footer.
package reports

import (
	"archive/zip"
	"bytes"
	"fmt"
	"io"
	"regexp"
	"strings"
	"time"

	"github.com/xuri/excelize/v2"

	"fusionone.com/server/internal/domain/analytics"
)

// nowISOString is the JS toISOString shape (millisecond precision, Z).
func nowISOString() string {
	return time.Now().UTC().Format("2006-01-02T15:04:05.000") + "Z"
}

// styleCacheKey identifies one distinct cell style combination.
type styleCacheKey struct {
	fontName  string
	size      float64
	bold      bool
	italic    bool
	color     string
	fill      string // "" = none
	borderTop string // style name + color
	borderBot string
	numFmt    string
	hAlign    string
	vAlign    bool
	wrap      bool
}

// renderer holds per-workbook state (the style dedup cache).
type renderer struct {
	file   *excelize.File
	styles map[styleCacheKey]int
	sheet  string
}

// RenderWorkbook composes one report workbook: every sheet of the dataset
// in declared order, each with its own title masthead, records, totals and
// notes. The workbook's file metadata identifies the issuing business.
func RenderWorkbook(meta ReportMeta, dataset ReportDataset) ([]byte, error) {
	f := excelize.NewFile()
	r := &renderer{file: f, styles: map[styleCacheKey]int{}}

	creator := "FUSION ONE Reports"
	if meta.StoreName != nil && *meta.StoreName != "" {
		creator = *meta.StoreName
	}
	// The theme's type family is Calibri (excelize's default; set
	// explicitly so the workbook never drifts).
	_ = f.SetDefaultFont(calibri)
	now := time.Now().UTC().Format("2006-01-02T15:04:05Z")
	if err := f.SetDocProps(&excelize.DocProperties{
		Creator:        creator,
		LastModifiedBy: creator,
		Created:        now,
		Modified:       now,
	}); err != nil {
		return nil, err
	}

	// Create every named sheet in declared order, then drop the default
	// Sheet1 so the sheet order matches the dataset exactly.
	for _, sheet := range dataset.Sheets {
		if _, err := f.NewSheet(sheet.Name); err != nil {
			return nil, err
		}
	}
	if err := f.DeleteSheet("Sheet1"); err != nil {
		return nil, err
	}

	for _, sheet := range dataset.Sheets {
		if err := r.renderSheet(meta, dataset, sheet); err != nil {
			return nil, err
		}
	}

	buf, err := f.WriteToBuffer()
	if err != nil {
		return nil, err
	}
	return patchOOXML(buf.Bytes())
}

// lastModifiedByPattern matches excelize's unprefixed lastModifiedBy
// elements in all three shapes (paired with value, paired empty, and
// self-closing).
var lastModifiedByPattern = regexp.MustCompile(`<lastModifiedBy\s*(/?)\s*>([^<]*)(?:</lastModifiedBy>)?`)

// fontElemPattern matches one <font>…</font> element of xl/styles.xml
// (never the <fonts count="…"> container: a <font> element is <font> or
// <font …> — a leading non-space character rules out <fonts>).
var fontElemPattern = regexp.MustCompile(`(?s)<font(?:\s[^>]*)?>.*?</font>`)

// patchOOXML normalizes the three excelize output quirks that diverge from
// the reference (ExcelJS) conventions on the semantic read level:
//
//   - docProps/core.xml: excelize writes lastModifiedBy without the cp:
//     prefix (ExcelJS's reader rejects the unprefixed form);
//   - xl/worksheets/sheet*.xml: excelize writes showGridLines="false" —
//     the OOXML boolean convention ExcelJS parses is "0";
//   - xl/styles.xml: every font element must carry <name val="…"/> — the
//     renderer sets Font.Family (the name) natively since the v2.11.1
//     upgrade, and the font guard below turns a future serialization
//     regression into a loud failure instead of shipping name-less
//     fonts that read back as null in the reference consumer.
//
// Other entries pass through unchanged.
func patchOOXML(data []byte) ([]byte, error) {
	reader, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, err
	}
	out := &bytes.Buffer{}
	writer := zip.NewWriter(out)
	const cpNS = ` xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"`
	for _, entry := range reader.File {
		header := entry.FileHeader
		target, err := writer.CreateHeader(&header)
		if err != nil {
			_ = writer.Close()
			return nil, err
		}
		src, err := entry.Open()
		if err != nil {
			_ = writer.Close()
			return nil, err
		}
		content, err := io.ReadAll(src)
		_ = src.Close()
		if err != nil {
			_ = writer.Close()
			return nil, err
		}
		isWorksheet := strings.HasPrefix(entry.Name, "xl/worksheets/sheet") && strings.HasSuffix(entry.Name, ".xml")
		switch {
		case entry.Name == "docProps/core.xml":
			content = lastModifiedByPattern.ReplaceAllFunc(content, func(m []byte) []byte {
				// <lastModifiedBy/> or <lastModifiedBy></lastModifiedBy> or
				// <lastModifiedBy>value</lastModifiedBy> → cp-prefixed forms.
				if bytes.HasSuffix(m, []byte("/>")) {
					// self-closing: <lastModifiedBy /> — emit prefixed self-closing.
					return append([]byte("<cp:lastModifiedBy"+cpNS+"/>"), m[0:0]...)
				}
				// Parse the inner value between > and </lastModifiedBy>.
				open := bytes.Index(m, []byte(">"))
				closeIdx := bytes.LastIndex(m, []byte("</lastModifiedBy>"))
				value := m[open+1 : closeIdx]
				result := append([]byte("<cp:lastModifiedBy"+cpNS+">"), value...)
				result = append(result, []byte("</cp:lastModifiedBy>")...)
				return result
			})
		case isWorksheet:
			content = bytes.ReplaceAll(content, []byte(`showGridLines="false"`), []byte(`showGridLines="0"`))
		case entry.Name == "xl/styles.xml":
			// Loud guard, not a patch: every <font> element must carry a
			// <name> child (see the contract above).
			for _, font := range fontElemPattern.FindAll(content, -1) {
				if !bytes.Contains(font, []byte("<name ")) {
					_ = writer.Close()
					return nil, fmt.Errorf("styles.xml font element without <name>: %.80s", font)
				}
			}
		}
		if _, err := target.Write(content); err != nil {
			_ = writer.Close()
			return nil, err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// ── Column formatting ─────────────────────────────────────────────────────────

func numFmtOf(t ColumnType) string {
	switch t {
	case ColMoney:
		return FmtMoney
	case ColInt, ColDays:
		return FmtInt
	case ColDate:
		return FmtDate
	default:
		return ""
	}
}

func alignOf(col ColumnDef) string {
	if col.Align != "" {
		return col.Align
	}
	switch col.Type {
	case ColMoney, ColInt, ColDays:
		return "right"
	case ColDate, ColStatus:
		return "center"
	default:
		return "left"
	}
}

// ── Worksheet geometry ───────────────────────────────────────────────────────

// spanOf is the number of worksheet columns a sheet spans (its widest
// table, at least 3; summary blocks need 4).
func spanOf(sheet ReportSheet) int {
	span := 3
	for _, block := range sheet.Blocks {
		switch b := block.(type) {
		case *TableBlock:
			if len(b.Columns) > span {
				span = len(b.Columns)
			}
		case *SummaryBlock:
			if 4 > span {
				span = 4
			}
		}
	}
	return span
}

// applyWidths applies the column widths of the widest table to the sheet.
func (r *renderer) applyWidths(sheet ReportSheet, span int) error {
	var widest *TableBlock
	for _, block := range sheet.Blocks {
		if t, ok := block.(*TableBlock); ok {
			if widest == nil || len(t.Columns) > len(widest.Columns) {
				widest = t
			}
		}
	}
	widths := make([]float64, span)
	for i := range widths {
		widths[i] = 12
	}
	if widest != nil {
		for i, col := range widest.Columns {
			if i < span {
				widths[i] = float64(col.Width)
			}
		}
	}
	for i, w := range widths {
		colName, err := excelize.ColumnNumberToName(i + 1)
		if err != nil {
			return err
		}
		if err := r.file.SetColWidth(r.sheet, colName, colName, w); err != nil {
			return err
		}
	}
	return nil
}

// ── Cell styles ──────────────────────────────────────────────────────────────

// styleID builds (or reuses) the excelize style id for one cell style.
func (r *renderer) styleID(k styleCacheKey) (int, error) {
	if id, ok := r.styles[k]; ok {
		return id, nil
	}
	s := &excelize.Style{}
	// Font.Family is the font NAME (it serializes <name val="…"/>): every
	// styled font carries it natively — the ExcelJS read contract (a null
	// font name) is satisfied at the source, and patchOOXML's font guard
	// verifies it instead of patching it in after the fact.
	font := &excelize.Font{Family: k.fontName, Size: k.size, Bold: k.bold, Italic: k.italic}
	if k.color != "" {
		font.Color = k.color
	}
	s.Font = font
	if k.fill != "" {
		s.Fill = excelize.Fill{Type: "pattern", Pattern: 1, Color: []string{k.fill}}
	}
	if k.borderTop != "" || k.borderBot != "" {
		s.Border = []excelize.Border{}
		if k.borderTop != "" {
			style := 1
			color := k.borderTop
			if strings.HasPrefix(color, "hair:") {
				color = strings.TrimPrefix(color, "hair:")
				style = 7
			}
			s.Border = append(s.Border, excelize.Border{Type: "top", Color: color, Style: style})
		}
		if k.borderBot != "" {
			style := 1
			color := k.borderBot
			if strings.HasPrefix(color, "hair:") {
				color = strings.TrimPrefix(color, "hair:")
				style = 7
			}
			s.Border = append(s.Border, excelize.Border{Type: "bottom", Color: color, Style: style})
		}
	}
	if k.numFmt != "" {
		fmtCode := k.numFmt
		s.CustomNumFmt = &fmtCode
	}
	if k.hAlign != "" || k.vAlign || k.wrap {
		s.Alignment = &excelize.Alignment{}
		if k.hAlign != "" {
			s.Alignment.Horizontal = k.hAlign
		}
		if k.vAlign {
			s.Alignment.Vertical = "middle"
		}
		if k.wrap {
			s.Alignment.WrapText = true
		}
	}
	id, err := r.file.NewStyle(s)
	if err != nil {
		return 0, err
	}
	r.styles[k] = id
	return id, nil
}

// applyStyle writes a styled cell: value (when non-nil) + style.
func (r *renderer) styledCell(row, col int, value any, k styleCacheKey) error {
	axis, err := excelize.CoordinatesToCellName(col, row)
	if err != nil {
		return err
	}
	if value != nil {
		if err := r.file.SetCellValue(r.sheet, axis, value); err != nil {
			return err
		}
	}
	id, err := r.styleID(k)
	if err != nil {
		return err
	}
	return r.file.SetCellStyle(r.sheet, axis, axis, id)
}

// The theme cells (one constructor per role, mirroring theme.ts).
func kStoreName() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 16, bold: true, color: cSlate900, vAlign: true}
}
func kStoreContact() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 9, color: cSlate500, vAlign: true}
}
func kReportTitle() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 13, bold: true, color: cAccentDk, vAlign: true}
}
func kMetaLine() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 9, color: cSlate500, vAlign: true}
}
func kBlockTitle() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 10.5, bold: true, color: cSlate900, vAlign: true}
}
func kHeader(align string) styleCacheKey {
	return styleCacheKey{
		fontName: calibri, size: 9.5, bold: true, color: cSlate700,
		fill: cSlate100, borderTop: cSlate300, borderBot: cSlate300,
		hAlign: align, vAlign: true, wrap: true,
	}
}
func kBody(align string, wrap bool, numFmt string) styleCacheKey {
	return styleCacheKey{
		fontName: calibri, size: 10, color: cSlate700,
		borderBot: "hair:" + cGridline,
		hAlign:    align, vAlign: true, wrap: wrap, numFmt: numFmt,
	}
}
func kTotalLabel() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 10, bold: true, color: cSlate900, borderTop: cAccent, vAlign: true}
}
func kTotalValue(numFmt string) styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 10, bold: true, color: cSlate900, borderTop: cAccent, hAlign: "right", vAlign: true, numFmt: numFmt}
}
func kSummaryLabel() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 10, color: cSlate500, borderBot: "hair:" + cGridline, vAlign: true}
}
func kSummaryValue(numFmt string) styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 10, bold: true, color: cSlate900, borderBot: "hair:" + cGridline, hAlign: "right", vAlign: true, numFmt: numFmt}
}
func kNote() styleCacheKey {
	return styleCacheKey{fontName: calibri, size: 8, italic: true, color: cSlate400, vAlign: true}
}
func kEmptyState() styleCacheKey {
	return styleCacheKey{
		fontName: calibri, size: 10, italic: true, color: cSlate400,
		borderTop: "hair:" + cGridline, borderBot: "hair:" + cGridline,
		hAlign: "center", vAlign: true,
	}
}

// writeDataCell renders one cell value with the column's type semantics
// (empty text cells show the honest dash; empty typed cells stay blank).
func (r *renderer) writeDataCell(row, col int, value any, column ColumnDef) error {
	isEmpty := value == nil
	display := value
	if isEmpty {
		if column.Type == ColText {
			s := "\u2014"
			display = s
		} else {
			display = nil
		}
	}
	return r.styledCell(row, col, display, kBody(alignOf(column), column.Type == ColText, numFmtOf(column.Type)))
}

// ── The masthead ─────────────────────────────────────────────────────────────

// renderMasthead draws the standard heading block and returns the next
// free row (1-based).
func (r *renderer) renderMasthead(meta ReportMeta, title, asOf string) (int, error) {
	row := 1
	if meta.StoreName != nil {
		if err := r.styledCell(row, 1, strings.ToUpper(*meta.StoreName), kStoreName()); err != nil {
			return 0, err
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.storeName); err != nil {
			return 0, err
		}
		row++
		if meta.StoreAddress != nil || meta.StorePhone != nil {
			contact := contactLine(meta.StoreAddress, meta.StorePhone)
			if err := r.styledCell(row, 1, contact, kStoreContact()); err != nil {
				return 0, err
			}
			if err := r.file.SetRowHeight(r.sheet, row, rowHeight.storeContact); err != nil {
				return 0, err
			}
			row++
		}
	}
	if err := r.styledCell(row, 1, title, kReportTitle()); err != nil {
		return 0, err
	}
	if err := r.file.SetRowHeight(r.sheet, row, rowHeight.reportTitle); err != nil {
		return 0, err
	}
	row++

	when := "Period: " + meta.PeriodLabel
	if asOf != "" {
		when = "As of: " + analytics.FormatDateLabel(asOf)
	}
	metaLine := fmt.Sprintf("%s   \u00b7   Financial Year: %s   \u00b7   Generated: %s", when, meta.FYLabel, formatGeneratedAt(meta.GeneratedAt))
	if err := r.styledCell(row, 1, metaLine, kMetaLine()); err != nil {
		return 0, err
	}
	if err := r.file.SetRowHeight(r.sheet, row, rowHeight.metaLine); err != nil {
		return 0, err
	}
	row += 2 // one blank spacer row after the masthead
	return row, nil
}

// ── Blocks ───────────────────────────────────────────────────────────────────

// renderSummaryBlock renders one summary block; returns the next free row.
func (r *renderer) renderSummaryBlock(block *SummaryBlock, span, startRow int) (int, error) {
	row := startRow
	if block.Title != "" {
		if err := r.styledCell(row, 1, block.Title, kBlockTitle()); err != nil {
			return 0, err
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.blockTitle); err != nil {
			return 0, err
		}
		row++
	}
	for _, entry := range block.Rows {
		if err := r.styledCell(row, 1, entry.Label, kSummaryLabel()); err != nil {
			return 0, err
		}
		value := entry.Value
		if value == nil || value == "" {
			s := "\u2014"
			value = s
		}
		if err := r.styledCell(row, span, value, kSummaryValue(numFmtOf(entry.Type))); err != nil {
			return 0, err
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.data); err != nil {
			return 0, err
		}
		row++
	}
	for _, note := range block.Notes {
		if err := r.styledCell(row, 1, note, kNote()); err != nil {
			return 0, err
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.note); err != nil {
			return 0, err
		}
		row++
	}
	return row, nil
}

// primaryTableInfo drives the print setup.
type primaryTableInfo struct {
	headerRow   int
	columnCount int
	hasRows     bool
}

// renderTableBlock renders one table block; returns the next free row and
// the primary table info.
func (r *renderer) renderTableBlock(block *TableBlock, startRow int) (int, primaryTableInfo, error) {
	row := startRow
	info := primaryTableInfo{columnCount: len(block.Columns)}
	if block.Title != "" {
		if err := r.styledCell(row, 1, block.Title, kBlockTitle()); err != nil {
			return 0, info, err
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.blockTitle); err != nil {
			return 0, info, err
		}
		row++
	}

	// Header row.
	info.headerRow = row
	for i, col := range block.Columns {
		if err := r.styledCell(row, i+1, col.Header, kHeader(alignOf(col))); err != nil {
			return 0, info, err
		}
	}
	if err := r.file.SetRowHeight(r.sheet, row, rowHeight.header); err != nil {
		return 0, info, err
	}
	row++

	// Data rows (or the explicit empty state).
	info.hasRows = len(block.Rows) > 0
	if !info.hasRows {
		from, err := excelize.CoordinatesToCellName(1, row)
		if err != nil {
			return 0, info, err
		}
		to, err := excelize.CoordinatesToCellName(len(block.Columns), row)
		if err != nil {
			return 0, info, err
		}
		if err := r.file.MergeCell(r.sheet, from, to); err != nil {
			return 0, info, err
		}
		if err := r.styledCell(row, 1, "No records in this reporting period.", kEmptyState()); err != nil {
			return 0, info, err
		}
		// ExcelJS applies the master style across the whole merged
		// range — replicate so the slave cells read back styled.
		for i := 2; i <= len(block.Columns); i++ {
			if err := r.styledCell(row, i, nil, kEmptyState()); err != nil {
				return 0, info, err
			}
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.data); err != nil {
			return 0, info, err
		}
		row++
	} else {
		for _, dataRow := range block.Rows {
			for i, col := range block.Columns {
				if err := r.writeDataCell(row, i+1, dataRow[col.Key], col); err != nil {
					return 0, info, err
				}
			}
			row++
		}
	}

	// Totals row (only when there is data and a totalizable column exists).
	if info.hasRows && block.TotalsLabel != "" {
		totalizable := 0
		for _, col := range block.Columns {
			if col.Total {
				totalizable++
			}
		}
		if totalizable > 0 {
			if err := r.styledCell(row, 1, block.TotalsLabel, kTotalLabel()); err != nil {
				return 0, info, err
			}
			for i, col := range block.Columns {
				if i == 0 {
					continue
				}
				if col.Total {
					sum := 0.0
					for _, dataRow := range block.Rows {
						if block.InternalRowKey != "" {
							if v, ok := dataRow[block.InternalRowKey].(int); ok && v != 0 {
								continue
							}
						}
						if v, ok := dataRow[col.Key].(float64); ok {
							sum += v
						}
					}
					if err := r.styledCell(row, i+1, sum, kTotalValue(numFmtOf(col.Type))); err != nil {
						return 0, info, err
					}
				} else {
					// The reference's totalValueCell(null) for
					// non-total columns carries NO numFmt.
					if err := r.styledCell(row, i+1, nil, kTotalValue("")); err != nil {
						return 0, info, err
					}
				}
			}
			if err := r.file.SetRowHeight(r.sheet, row, rowHeight.data); err != nil {
				return 0, info, err
			}
			row++
		}
	}

	// Notes.
	for _, note := range block.Notes {
		if err := r.styledCell(row, 1, note, kNote()); err != nil {
			return 0, info, err
		}
		if err := r.file.SetRowHeight(r.sheet, row, rowHeight.note); err != nil {
			return 0, info, err
		}
		row++
	}

	return row, info, nil
}

// ── Print setup ──────────────────────────────────────────────────────────────

// applyPrintSetup applies the standard print setup: fit-to-width, repeated
// header rows, page-number footer.
func (r *renderer) applyPrintSetup(primary *primaryTableInfo) error {
	orientation := "portrait"
	if primary != nil && primary.columnCount >= 7 {
		orientation = "landscape"
	}
	enable := true
	zero, one, a4 := 0, 1, 9
	if err := r.file.SetPageLayout(r.sheet, &excelize.PageLayoutOptions{
		Size:        &a4, // A4
		Orientation: &orientation,
		FitToWidth:  &one,
		FitToHeight: &zero,
	}); err != nil {
		return err
	}
	if err := r.file.SetSheetProps(r.sheet, &excelize.SheetPropsOptions{FitToPage: &enable}); err != nil {
		return err
	}
	disable := false
	if err := r.file.SetPageMargins(r.sheet, &excelize.PageLayoutMarginsOptions{
		Left:         float64Ptr(0.4),
		Right:        float64Ptr(0.4),
		Top:          float64Ptr(0.55),
		Bottom:       float64Ptr(0.55),
		Header:       float64Ptr(0.2),
		Footer:       float64Ptr(0.25),
		Horizontally: &disable,
	}); err != nil {
		return err
	}
	// Repeat the register header row (and the masthead above it) on every
	// printed page.
	if primary != nil && primary.headerRow > 1 {
		refersTo := fmt.Sprintf("'%s'!$1:$%d", r.sheet, primary.headerRow)
		if err := r.file.SetDefinedName(&excelize.DefinedName{
			Name:     "_xlnm.Print_Titles",
			RefersTo: refersTo,
			Scope:    r.sheet,
		}); err != nil {
			return err
		}
	}
	return r.file.SetHeaderFooter(r.sheet, &excelize.HeaderFooterOptions{OddFooter: "Page &P of &N"})
}

func float64Ptr(v float64) *float64 { return &v }

// ── The sheet renderer ───────────────────────────────────────────────────────

// renderSheet renders ONE report sheet using the standard layout.
func (r *renderer) renderSheet(meta ReportMeta, dataset ReportDataset, sheet ReportSheet) error {
	r.sheet = sheet.Name

	// The worksheet view: ONE normal view with gridlines hidden; no panes,
	// no AutoFilter.
	hide := false
	if err := r.file.SetSheetView(sheet.Name, 0, &excelize.ViewOptions{ShowGridLines: &hide}); err != nil {
		return err
	}

	span := spanOf(sheet)
	if err := r.applyWidths(sheet, span); err != nil {
		return err
	}

	row, err := r.renderMasthead(meta, dataset.Title, dataset.AsOf)
	if err != nil {
		return err
	}

	// The primary register: the FIRST table block (drives print setup).
	var primary *primaryTableInfo
	for _, block := range sheet.Blocks {
		switch b := block.(type) {
		case *TableBlock:
			next, info, err := r.renderTableBlock(b, row)
			if err != nil {
				return err
			}
			if primary == nil {
				primary = &info
			}
			row = next + 1 // one blank row between blocks
		case *SummaryBlock:
			next, err := r.renderSummaryBlock(b, span, row)
			if err != nil {
				return err
			}
			row = next + 1
		}
	}

	return r.applyPrintSetup(primary)
}
