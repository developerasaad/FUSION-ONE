// Copyright (c) 2026 developerasaad
// All rights reserved.

// The payment-receipt document builder — the Prestige receipt layout over
// the shared blocks. The receipt represents the payment that actually
// occurred: the amount is the payment record's amount; invoice figures are
// contextual reference lines only. One page by construction. Ported from
// documents/receipt.ts.
package documents

import (
	"context"

	"fusionone.com/server/internal/platform/pdf"
)

// buildReceipt renders a complete payment-receipt PDF.
func buildReceipt(ctx context.Context, d *pdf.Document, data *ReceiptData, brand branding) error {

	L := prestigeLayout
	pageW := L.pageW
	marginX := L.marginX
	isIn := data.Direction == PaymentIn

	drawPrestigeHeader(d, data.Store, brand)

	metaRows := []metaRow{
		{label: "RECEIPT NO.", value: data.ReceiptNumber},
		{label: "DATE", value: data.Date},
	}
	if data.InvoiceNumber != nil {
		metaRows = append(metaRows, metaRow{label: "INVOICE NO.", value: *data.InvoiceNumber})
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
		title:             "PAYMENT RECEIPT",
		titleSize:         21,
		metaRows:          metaRows,
	})

	// Payment details.
	y := L.billingBorderY + 24
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textSecondary)
	d.Text("PAYMENT DETAILS", marginX, y, pdf.TextOptions{CharacterSpacing: 0.9})
	y += 20

	detailRow := func(label string, value *string, bold bool) {
		if value == nil {
			return
		}
		if bold {
			d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textPrimary)
		} else {
			d.Font("Helvetica").FontSize(8.25).FillColor(prestigeColors.textSecondary)
		}
		d.Text(label, marginX, y, pdf.TextOptions{})
		if bold {
			d.Font("Helvetica-Bold").FillColor(prestigeColors.textPrimary)
		} else {
			d.Font("Helvetica").FillColor(prestigeColors.textPrimary)
		}
		d.Text(*value, marginX, y, pdf.TextOptions{Width: pageW - marginX*2, Align: "right"})
		y += 17
	}

	paymentAmount := formatMoney(data.Amount)
	paymentMode := "Cash"
	if data.PaymentMode != nil {
		paymentMode = *data.PaymentMode
	}
	detailRow("Payment Amount", &paymentAmount, true)
	detailRow("Payment Mode", &paymentMode, false)
	detailRow("Account", data.BankAccount, false)
	detailRow("Invoice Total", optionalMoney(data.InvoiceTotal), false)
	totalOnInvoiceLabel := "Total Received on Invoice"
	if !isIn {
		totalOnInvoiceLabel = "Total Paid on Invoice"
	}
	detailRow(totalOnInvoiceLabel, optionalMoney(data.InvoicePaid), false)
	detailRow("Balance Due", optionalMoney(data.InvoiceDue), false)

	// Amount bar.
	y += 6
	drawAmountBar(d, struct {
		x, w, top    float64
		label, value string
		valueInset   float64
	}{marginX, pageW - marginX*2, y, receiptBarLabel(isIn), formatMoney(data.Amount), 24})
	y += L.gtBlockH

	// Amount in words.
	y += 18
	d.Font("Helvetica-Bold").FontSize(8.25).FillColor(prestigeColors.textLight)
	d.Text("AMOUNT IN WORDS", marginX, y, pdf.TextOptions{CharacterSpacing: 0.9})
	d.Font("Helvetica-Oblique").FontSize(7.1).FillColor(prestigeColors.textPrimary)
	d.Text(numberToWords(roundWords(data.Amount)), marginX, y+14, pdf.TextOptions{Width: 320})

	// Signature.
	y = math_Max(y+70, L.billingBorderY+250)
	drawPrestigeSignature(d, data.Store, brand, y)

	drawPrestigeFooter(d, data.Store, "payment receipt")
	return nil
}

func receiptPartyLabel(isIn bool) string {
	if isIn {
		return "RECEIVED FROM"
	}
	return "PAID TO"
}

func receiptBarLabel(isIn bool) string {
	if isIn {
		return "AMOUNT RECEIVED"
	}
	return "AMOUNT PAID"
}

func optionalMoney(v *float64) *string {
	if v == nil {
		return nil
	}
	s := formatMoney(*v)
	return &s
}
