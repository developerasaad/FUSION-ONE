// Copyright (c) 2026 developerasaad
// All rights reserved.

// The payment-statement document builder — the Prestige statement layout
// (payment-history table with pagination, authoritative totals, balance bar,
// PAID IN FULL badge). A statement represents ALL payments against one
// invoice/bill; aggregates come from the authoritative invoice row. Ported
// from documents/statement.ts.
package documents

import (
	"context"
	"math"

	"fusionone.com/server/internal/platform/pdf"
)

// buildStatement renders a complete payment-statement PDF.
func buildStatement(ctx context.Context, d *pdf.Document, data *StatementData, brand branding) error {

	L := prestigeLayout
	marginX := L.marginX
	isIn := data.Direction == PaymentIn
	balanceDue := 0.0
	if data.BalanceDue != nil {
		balanceDue = *data.BalanceDue
	}
	paidInFull := balanceDue <= 0

	drawPrestigeHeader(d, data.Store, brand)

	metaRows := []metaRow{
		{label: "STATEMENT NO.", value: data.StatementNumber},
		{label: "DATE", value: fmtStatementDate(data.Date)},
	}
	if data.InvoiceNumber != nil {
		label := "INVOICE NO."
		if !isIn {
			label = "BILL NO."
		}
		metaRows = append(metaRows, metaRow{label: label, value: *data.InvoiceNumber})
	}
	drawPartyMetaBlock(d, struct {
		party             *Party
		partyNameFallback string
		label             string
		title             string
		titleSize         float64
		metaRows          []metaRow
	}{
		party:             data.Party,
		partyNameFallback: "Customer",
		label:             receiptPartyLabel(isIn),
		title:             "PAYMENT STATEMENT",
		titleSize:         19,
		metaRows:          metaRows,
	})

	// Payment history table.
	y := L.billingBorderY + 24
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textSecondary)
	d.Text("PAYMENT HISTORY", marginX, y, pdf.TextOptions{CharacterSpacing: 0.9})
	y += 20

	tableRight := L.contentRight
	colDateX := marginX + 12
	colModeX := marginX + 220
	rowH := 17.0

	drawTableHeader := func(headerY float64) float64 {
		d.Rect(marginX, headerY, tableRight-marginX, 18)
		d.FillColor(prestigeColors.black)
		d.Fill()
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.white)
		d.Text("DATE", colDateX, headerY+5.75, pdf.TextOptions{CharacterSpacing: 0.5})
		d.Text("PAYMENT MODE", colModeX, headerY+5.75, pdf.TextOptions{CharacterSpacing: 0.5})
		d.Text("AMOUNT", marginX, headerY+5.75, pdf.TextOptions{Width: tableRight - marginX - 12, Align: "right", CharacterSpacing: 0.5})
		return headerY + 18
	}

	y = drawTableHeader(y)

	if len(data.Payments) == 0 {
		d.Font("Helvetica-Oblique").FontSize(7.1).FillColor(prestigeColors.textSecondary)
		d.Text("No payments recorded yet.", marginX+12, y+10, pdf.TextOptions{})
		y += 30
	} else {
		stripe := false
		for _, p := range data.Payments {
			// Pagination: reserve the footer band; repeat the table header
			// on a fresh page.
			if y+rowH > L.footerBarY-8 {
				d.AddPage()
				y = drawTableHeader(L.marginX + 6)
				stripe = false
			}
			if stripe {
				d.Rect(marginX, y, tableRight-marginX, rowH)
				d.FillColor("#FAFAFA")
				d.Fill()
			}
			stripe = !stripe
			d.Font("Helvetica").FontSize(7.6).FillColor(prestigeColors.textSecondary)
			d.Text(fmtStatementDate(p.Date), colDateX, y+4.75, pdf.TextOptions{})
			mode := "Cash"
			if p.PaymentMode != nil {
				mode = *p.PaymentMode
			}
			d.Text(mode, colModeX, y+4.75, pdf.TextOptions{})
			d.Font("Helvetica-Bold").FontSize(7.6).FillColor(prestigeColors.textPrimary)
			d.Text(formatMoney(p.Amount), marginX, y+4.75, pdf.TextOptions{Width: tableRight - marginX - 12, Align: "right"})
			d.MoveTo(marginX, y+rowH)
			d.LineTo(tableRight, y+rowH)
			d.LineWidth(0.5)
			d.StrokeColor(prestigeColors.border)
			d.Stroke()
			y += rowH
		}
	}

	// Totals (authoritative invoice state), kept clear of the footer band.
	if y+150 > L.footerBarY-8 {
		d.AddPage()
		y = L.marginX + 6
	} else {
		y += 14
	}

	totalsX := L.totalsX
	d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.textSecondary)
	if isIn {
		d.Text("INVOICE AMOUNT", totalsX, y, pdf.TextOptions{Width: 128, Align: "left", CharacterSpacing: 0.5})
	} else {
		d.Text("BILL AMOUNT", totalsX, y, pdf.TextOptions{Width: 128, Align: "left", CharacterSpacing: 0.5})
	}
	d.Font("Helvetica").FontSize(8.25).FillColor(prestigeColors.textPrimary)
	d.Text(optionalMoneyOr(data.InvoiceTotal, "\u2014"), totalsX, y, pdf.TextOptions{Width: L.totalsW - 128, Align: "right"})
	y += L.totalsRowH

	d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.textSecondary)
	d.Text("TOTAL PAID", totalsX, y, pdf.TextOptions{Width: 128, Align: "left", CharacterSpacing: 0.5})
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textPrimary)
	d.Text(optionalMoneyOr(data.TotalPaid, "\u2014"), totalsX, y, pdf.TextOptions{Width: L.totalsW - 128, Align: "right"})
	y += L.totalsRowH

	// Balance bar.
	y += 4
	drawAmountBar(d, struct {
		x, w, top    float64
		label, value string
		valueInset   float64
	}{totalsX, L.totalsW, y, "BALANCE DUE", optionalMoneyOr(data.BalanceDue, "\u2014"), 24})
	y += L.gtBlockH

	// PAID IN FULL badge.
	if paidInFull && data.TotalPaid != nil && *data.TotalPaid > 0 {
		y += 10
		d.Font("Helvetica-Bold").FontSize(9).FillColor("#2D6A35")
		d.Text("PAID IN FULL", totalsX, y, pdf.TextOptions{Width: L.totalsW, Align: "right", CharacterSpacing: 1.125})
		y += 14
	}

	// Signature.
	y = math_Max(y+34, L.billingBorderY+250)
	drawPrestigeSignature(d, data.Store, brand, y)

	drawPrestigeFooter(d, data.Store, "payment statement")
	return nil
}

func optionalMoneyOr(v *float64, or string) string {
	if v == nil {
		return or
	}
	return formatMoney(*v)
}

func math_Max(a, b float64) float64 {
	return math.Max(a, b)
}

// roundWords mirrors Math.round for the amount-in-words line.
func roundWords(v float64) int64 {
	return int64(math.Round(v))
}
