// Copyright (c) 2026 developerasaad
// All rights reserved.

// The invoice document builder — the Prestige invoice layout (items table,
// trade-ins, summary/totals) over the shared blocks. Pure rendering: receives
// InvoiceData, never touches the database. Ported from documents/invoice.ts.
package documents

import (
	"context"
	"math"

	"fusionone.com/server/internal/platform/pdf"
)

// buildInvoice renders a complete invoice PDF (the reference buildInvoice).
func buildInvoice(ctx context.Context, d *pdf.Document, data *InvoiceData, brand branding) error {

	L := prestigeLayout
	currentY := 0.0
	pageW := L.pageW
	pageH := L.pageH
	marginX := L.marginX

	// Pagination.
	checkPageBreak := func(neededHeight float64) bool {
		if currentY+neededHeight > pageH-L.bottomMargin {
			remainingSpace := pageH - L.bottomMargin - currentY
			if remainingSpace > 20 {
				d.Font("Helvetica-Oblique").FontSize(10).FillColor(prestigeColors.textLight)
				d.Text("Continued on next page...", marginX, currentY+15, pdf.TextOptions{Width: pageW - marginX*2, Align: "center"})
			}
			d.AddPage()
			currentY = marginX
			return true
		}
		return false
	}

	// Items table.
	drawTableHeader := func() {
		checkPageBreak(30)
		d.Rect(marginX, currentY, pageW-marginX*2, L.tableHeaderH)
		d.FillColor(prestigeColors.black)
		d.Fill()
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.white)
		for _, c := range []struct {
			col    column
			header string
		}{
			{L.colIdx, prestigeTableHeaders.idx},
			{L.colDesc, prestigeTableHeaders.desc},
			{L.colQty, prestigeTableHeaders.qty},
			{L.colRate, prestigeTableHeaders.rate},
			{L.colDiscount, prestigeTableHeaders.discount},
			{L.colAmount, prestigeTableHeaders.amount},
		} {
			d.Text(c.header, c.col.x, currentY+7.5, pdf.TextOptions{Width: c.col.w, Align: c.col.align, CharacterSpacing: 0.6})
		}
		currentY += L.tableHeaderH
	}

	drawRow := func(itemDesc, itemSub string, qty int, rate, discount *float64, amount string, idx int, isLast bool, isTradeIn bool) {
		txtColor := prestigeColors.textPrimary
		if isTradeIn {
			txtColor = prestigeColors.tradeInText
		}
		d.Font("Helvetica-Bold").FontSize(7.1)
		descHeight := d.HeightOfString(itemDesc, pdf.TextOptions{Width: L.colDesc.w})
		subHeight := 0.0
		if itemSub != "" {
			d.Font("Helvetica").FontSize(6.375)
			subHeight = d.HeightOfString(itemSub, pdf.TextOptions{Width: L.colDesc.w})
		}
		subGap := 0.0
		if itemSub != "" {
			subGap = 2.25
		}
		rowHeight := math.Max(30, descHeight+subHeight+subGap+L.rowPadV*2+L.rowFudge)

		if checkPageBreak(rowHeight) {
			drawTableHeader()
		}

		if isTradeIn {
			d.Rect(marginX, currentY, pageW-marginX*2, rowHeight)
			d.FillColor(prestigeColors.tradeInBg)
			d.Fill()
		}

		yOffset := currentY + L.rowPadV

		d.Font("Helvetica").FontSize(7.1).FillColor(txtColor)
		d.Text(intToStr(idx+1), L.colIdx.x, yOffset, pdf.TextOptions{Width: L.colIdx.w, Align: L.colIdx.align})

		d.Font("Helvetica-Bold").FillColor(txtColor)
		d.Text(itemDesc, L.colDesc.x, yOffset, pdf.TextOptions{Width: L.colDesc.w, Align: L.colDesc.align})
		if itemSub != "" {
			d.Font("Helvetica").FontSize(6.375)
			if isTradeIn {
				d.FillColor(prestigeColors.tradeInSub)
			} else {
				d.FillColor(prestigeColors.textSecondary)
			}
			d.Text(itemSub, L.colDesc.x, yOffset+descHeight+2.25, pdf.TextOptions{Width: L.colDesc.w, Align: L.colDesc.align})
		}

		d.Font("Helvetica").FontSize(7.1).FillColor(txtColor)
		// Prestige qty: trade-ins omit a falsy qty entirely; otherwise
		// item.qty || 1.
		qtyText := ""
		if !(isTradeIn && qty == 0) {
			if qty == 0 {
				qty = 1
			}
			qtyText = intToStr(qty)
		}
		d.Text(qtyText, L.colQty.x, yOffset, pdf.TextOptions{Width: L.colQty.w, Align: L.colQty.align})

		if !isTradeIn {
			rateVal := 0.0
			if rate != nil {
				rateVal = *rate
			}
			d.Text(formatMoney(rateVal), L.colRate.x, yOffset, pdf.TextOptions{Width: L.colRate.w, Align: L.colRate.align})
			discVal := 0.0
			if discount != nil {
				discVal = *discount
			}
			discText := "\u2014"
			if discVal > 0 {
				discText = "\u2013 " + formatMoney(discVal)
			}
			d.Text(discText, L.colDiscount.x, yOffset, pdf.TextOptions{Width: L.colDiscount.w, Align: L.colDiscount.align})
		}
		d.Text(amount, L.colAmount.x, yOffset, pdf.TextOptions{Width: L.colAmount.w, Align: L.colAmount.align})

		currentY += rowHeight
		if !isLast {
			d.MoveTo(marginX, currentY)
			d.LineTo(L.contentRight, currentY)
			d.LineWidth(0.75)
			if isTradeIn {
				d.StrokeColor(prestigeColors.tradeInBorder)
			} else {
				d.StrokeColor(prestigeColors.border)
			}
			d.Stroke()
		}
	}

	// Page 1: header + billing.
	drawPrestigeHeader(d, data.Store, brand)
	drawPartyMetaBlock(d, struct {
		party             *Party
		partyNameFallback string
		label             string
		title             string
		titleSize         float64
		metaRows          []metaRow
	}{
		party:             data.Party,
		partyNameFallback: "Cash Customer",
		label:             billingLabel(data.Type),
		title:             invoiceTitle(data.Type),
		titleSize:         21,
		metaRows: []metaRow{
			{label: "INVOICE NO.", value: data.BillNumber},
			{label: "DATE", value: data.Date},
		},
	})

	// Items.
	currentY = L.itemsLabelY
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textSecondary)
	d.Text("ITEMS PURCHASED", marginX, currentY, pdf.TextOptions{CharacterSpacing: 0.9})
	currentY = L.tableHeaderY

	drawTableHeader()
	for idx := range data.Items {
		item := &data.Items[idx]
		isLast := idx == len(data.Items)-1
		desc := descriptionText(deref(item.Description), deref(item.Brand), deref(item.Model))
		sub := subLineTextOf(deref(item.RAMROM), deref(item.Color), deref(item.IMEI), false)
		qty := derefIntOr(item.Qty, 1)
		rate := item.Rate
		if rate == nil {
			rate = item.Price
		}
		drawRow(desc, sub, qty, rate, item.Discount, itemAmountText(item), idx, isLast, false)
	}

	// Trade-ins.
	if len(data.TradeIns) > 0 {
		currentY += 12
		checkPageBreak(40)
		d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.tradeInText)
		d.Text("TRADE-IN", marginX, currentY, pdf.TextOptions{CharacterSpacing: 0.9})
		currentY += 18

		d.Rect(marginX, currentY, pageW-marginX*2, L.tableHeaderH)
		d.FillColor(prestigeColors.tradeInBg)
		d.Fill()
		d.MoveTo(marginX, currentY)
		d.LineTo(L.contentRight, currentY)
		d.LineWidth(1.125)
		d.StrokeColor(prestigeColors.tradeInText)
		d.Stroke()
		d.Font("Helvetica-Bold").FontSize(6.75).FillColor(prestigeColors.tradeInText)
		for _, c := range []struct {
			col    column
			header string
		}{
			{L.colIdx, prestigeTradeInHeaders.idx},
			{L.colDesc, prestigeTradeInHeaders.desc},
			{L.colQty, prestigeTradeInHeaders.qty},
			{L.colAmount, prestigeTradeInHeaders.amount},
		} {
			d.Text(c.header, c.col.x, currentY+7.5, pdf.TextOptions{Width: c.col.w, Align: c.col.align, CharacterSpacing: 0.6})
		}
		currentY += L.tableHeaderH

		for idx := range data.TradeIns {
			item := &data.TradeIns[idx]
			isLast := idx == len(data.TradeIns)-1
			desc := descriptionText(deref(item.Description), deref(item.Brand), deref(item.Model))
			sub := subLineTextOf("", "", deref(item.IMEI), true)
			qty := derefIntOr(item.Qty, 1)
			drawRow(desc, sub, qty, item.Rate, nil, tradeInAmountText(item), idx, isLast, true)
		}
	}

	// Summary (notes left, totals right) — reserve space so the totals block
	// + signature are never cut off.
	checkPageBreak(250)

	currentY += 15
	summaryTopY := currentY
	d.MoveTo(0, summaryTopY)
	d.LineTo(pageW, summaryTopY)
	d.LineWidth(0.75)
	d.StrokeColor(prestigeColors.border)
	d.Stroke()
	currentY = summaryTopY + L.summaryPadTop

	// Left column — amount in words + terms.
	notesW := 240.0
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textLight)
	d.Text("AMOUNT IN WORDS", marginX, currentY, pdf.TextOptions{CharacterSpacing: 0.9})
	d.Font("Helvetica-Oblique").FontSize(7.1).FillColor(prestigeColors.textPrimary)
	wordsText := numberToWords(int64(math.Round(data.FinalTotal)))
	d.Text(wordsText, marginX, currentY+14, pdf.TextOptions{Width: notesW})
	wordsH := d.HeightOfString(wordsText, pdf.TextOptions{Width: notesW})

	termsY := currentY + 14 + wordsH + 15
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textLight)
	d.Text("TERMS & CONDITIONS", marginX, termsY, pdf.TextOptions{CharacterSpacing: 0.9})
	termsY += 12
	d.Font("Helvetica").FontSize(6.375).FillColor(prestigeColors.textSecondary)
	d.Text("1. Goods once sold will not be taken back or exchanged.", marginX, termsY, pdf.TextOptions{})
	d.Text("2. Warranty as per manufacturer terms.", marginX, termsY+10.8, pdf.TextOptions{})
	d.Text("3. Thank you for doing business with us.", marginX, termsY+21.6, pdf.TextOptions{})

	// Right column — totals box (flush to the right margin).
	rightCol := L.totalsX
	totalsW := L.totalsW
	totY := currentY + 4.5

	addTotal := func(label, val string, bold bool) {
		if bold {
			d.Font("Helvetica-Bold").FontSize(7.1).FillColor(prestigeColors.textPrimary)
		} else {
			d.Font("Helvetica").FontSize(7.1).FillColor(prestigeColors.textSecondary)
		}
		d.Text(label, rightCol, totY, pdf.TextOptions{})
		if bold {
			d.Font("Helvetica-Bold").FillColor(prestigeColors.textPrimary)
		} else {
			d.Font("Helvetica").FillColor(prestigeColors.textPrimary)
		}
		d.Text(val, rightCol, totY, pdf.TextOptions{Width: totalsW, Align: "right"})
		totY += L.totalsRowH
	}

	// Prestige: 'Product Discount' only when BOTH additional and item
	// discounts exist.
	itemDiscount := derefFloat(data.ItemDiscount)
	additionalDiscount := derefFloat(data.AdditionalDiscount)

	addTotal("Subtotal", formatMoney(data.Subtotal), false)
	if additionalDiscount > 0 && itemDiscount > 0 {
		addTotal("Product Discount", "\u2013 "+formatMoney(itemDiscount), false)
	}
	if additionalDiscount > 0 {
		addTotal("Additional Discount", "\u2013 "+formatMoney(additionalDiscount), false)
	}
	if derefFloat(data.Discount) > 0 {
		addTotal("Total Discount", "\u2013 "+formatMoney(derefFloat(data.Discount)), true)
	}
	if derefFloat(data.TradeInCredit) > 0 {
		addTotal("Trade-In Deduction", "\u2013 "+formatMoney(derefFloat(data.TradeInCredit)), false)
	}

	// Grand total (black bar, gold value).
	totY += 4.5
	drawAmountBar(d, struct {
		x, w, top    float64
		label, value string
		valueInset   float64
	}{rightCol, totalsW, totY, "GRAND TOTAL", formatMoney(data.FinalTotal), 12})
	totY += L.gtBlockH

	if data.Type != InvoiceProforma {
		totY += 6
		d.MoveTo(rightCol, totY)
		d.LineTo(rightCol+totalsW, totY)
		d.LineWidth(0.75)
		d.StrokeColor(prestigeColors.border)
		d.Stroke()
		totY += 6
		addTotal("Amount Received", formatMoney(data.Paid), false)
		addTotal("Balance Due", formatMoney(data.Due), true)
	}

	// Signature.
	currentY = math.Max(currentY+110, totY+20)
	checkPageBreak(60)
	drawPrestigeSignature(d, data.Store, brand, currentY)

	// Footer on ALL buffered pages.
	drawPrestigeFooter(d, data.Store, "invoice")
	return nil
}

func intToStr(v int) string {
	if v == 0 {
		return "0"
	}
	neg := v < 0
	if neg {
		v = -v
	}
	var buf [20]byte
	i := len(buf)
	for v > 0 {
		i--
		buf[i] = byte('0' + v%10)
		v /= 10
	}
	if neg {
		i--
		buf[i] = '-'
	}
	return string(buf[i:])
}
