// Copyright (c) 2026 developerasaad
// All rights reserved.

// Document data builders — map the composition rows into the canonical
// document models. The business math is preserved EXACTLY as it renders in
// the reference: per-line qty = 1, rate = base selling price (fallback
// sold price) for sales, discount = max(0, base − sold), displayed subtotal
// = Σ base selling price (NOT sales.total), item_discount = Σ line
// discounts, discount = item + additional, trade-in rate = credit value.
// Ported from documents/builders.ts.
package documents

import (
	"fmt"
	"strings"
)

// n mirrors the reference coercion Number(v) || 0.
func n(v *float64) float64 {
	if v == nil {
		return 0
	}
	return *v
}

// buildSaleInvoiceData composes a sale invoice from the composition rows.
func buildSaleInvoiceData(sale saleRow, items []saleItemRow, tradeIns []tradeInRow, store *Store) InvoiceData {
	mappedItems := make([]LineItem, 0, len(items))
	for _, line := range items {
		inv := line.Inventory
		var base float64
		if inv != nil {
			base = n(inv.BaseSellingPrice)
			if base == 0 {
				base = line.SoldPrice
			}
		} else {
			base = line.SoldPrice
		}
		sold := line.SoldPrice
		discount := base - sold
		if discount < 0 {
			discount = 0
		}
		qty := 1
		item := LineItem{Qty: &qty, Rate: &base, Discount: &discount, Value: &sold}
		if inv != nil {
			item.Brand = inv.Brand
			item.Model = inv.Model
			item.IMEI = inv.IMEI
			item.RAMROM = inv.RAMROM
			item.Color = inv.Color
		}
		mappedItems = append(mappedItems, item)
	}

	itemDiscount := 0.0
	subtotal := 0.0
	for i := range mappedItems {
		itemDiscount += n(mappedItems[i].Discount)
		subtotal += n(mappedItems[i].Rate)
	}
	additionalDiscount := sale.Discount

	// Trade-in device identity resolves through the inventory relationship.
	mappedTradeIns := make([]TradeIn, 0, len(tradeIns))
	for _, ti := range tradeIns {
		qty := 1
		t := TradeIn{
			Qty:         &qty,
			Rate:        &ti.CreditValue,
			CreditValue: &ti.CreditValue,
			MRP:         ti.MRP,
		}
		if ti.Inventory != nil {
			t.Brand = ti.Inventory.Brand
			t.Model = ti.Inventory.Model
			t.IMEI = ti.Inventory.IMEI
		}
		mappedTradeIns = append(mappedTradeIns, t)
	}

	totalDiscount := itemDiscount + additionalDiscount
	return InvoiceData{
		Type:               InvoiceSale,
		Store:              store,
		BillNumber:         sale.BillNumber,
		Date:               sale.Date,
		Party:              sale.Party,
		Items:              mappedItems,
		Subtotal:           subtotal,
		ItemDiscount:       &itemDiscount,
		AdditionalDiscount: &additionalDiscount,
		Discount:           &totalDiscount,
		TradeInCredit:      &sale.TradeInCredit,
		FinalTotal:         sale.FinalTotal,
		Paid:               sale.Paid,
		Due:                sale.Due,
		TradeIns:           mappedTradeIns,
	}
}

// buildPurchaseInvoiceData composes a purchase bill — each line's recorded
// cost is the bill's own item_cost snapshot (never the device's current
// price).
func buildPurchaseInvoiceData(purchase purchaseRow, items []purchaseItemRow, store *Store) InvoiceData {
	mappedItems := make([]LineItem, 0, len(items))
	for _, line := range items {
		price := line.ItemCost
		qty := 1
		item := LineItem{Qty: &qty, Rate: &price, Value: &price}
		if line.Inventory != nil {
			item.Brand = line.Inventory.Brand
			item.Model = line.Inventory.Model
			item.IMEI = line.Inventory.IMEI
			item.RAMROM = line.Inventory.RAMROM
			item.Color = line.Inventory.Color
		}
		mappedItems = append(mappedItems, item)
	}
	return InvoiceData{
		Type:       InvoicePurchase,
		Store:      store,
		BillNumber: purchase.BillNumber,
		Date:       purchase.Date,
		Party:      purchase.Party,
		Items:      mappedItems,
		Subtotal:   purchase.Total,
		FinalTotal: purchase.Total,
		Paid:       purchase.Paid,
		Due:        purchase.Due,
	}
}

// buildProformaInvoiceData composes a quotation — a quoted line is either an
// inventory-backed quotation or a legacy free-text line.
func buildProformaInvoiceData(proforma proformaRow, items []proformaItemRow, tradeIns []proformaTradeInRow, store *Store) InvoiceData {
	mappedItems := make([]LineItem, 0, len(items))
	for _, line := range items {
		if line.InventoryItemID != nil && line.Inventory != nil {
			qty := line.Qty
			rate := line.Rate
			discount := n(line.Discount)
			value := line.Value
			mappedItems = append(mappedItems, LineItem{
				Brand:    line.Inventory.Brand,
				Model:    line.Inventory.Model,
				IMEI:     line.Inventory.IMEI,
				RAMROM:   line.Inventory.RAMROM,
				Color:    line.Inventory.Color,
				Qty:      &qty,
				Rate:     &rate,
				Discount: &discount,
				Value:    &value,
			})
		} else {
			qty := line.Qty
			rate := line.Rate
			discount := n(line.Discount)
			value := line.Value
			mappedItems = append(mappedItems, LineItem{
				Description: line.Description,
				Qty:         &qty,
				Rate:        &rate,
				Discount:    &discount,
				Value:       &value,
			})
		}
	}

	mappedTradeIns := make([]TradeIn, 0, len(tradeIns))
	for _, ti := range tradeIns {
		qty := ti.Qty
		if qty == 0 {
			qty = 1
		}
		rate := ti.Rate
		value := ti.Value
		mappedTradeIns = append(mappedTradeIns, TradeIn{
			Description: ti.Description,
			Qty:         &qty,
			Rate:        &rate,
			Value:       &value,
		})
	}

	additionalDiscount := proforma.Discount
	due := proforma.FinalTotal
	return InvoiceData{
		Type:               InvoiceProforma,
		Store:              store,
		BillNumber:         proforma.BillNumber,
		Date:               proforma.Date,
		Party:              proforma.Party,
		Items:              mappedItems,
		Subtotal:           proforma.Total,
		AdditionalDiscount: &additionalDiscount,
		Discount:           &additionalDiscount,
		TradeInCredit:      &proforma.TradeInCredit,
		FinalTotal:         proforma.FinalTotal,
		Paid:               0,
		Due:                due,
		TradeIns:           mappedTradeIns,
	}
}

// buildReceiptNumber derives the deterministic receipt identifier:
// RCP-{IN|OUT}-{YYYYMMDD}-{id prefix}.
func buildReceiptNumber(paymentID string, direction PaymentDirection, date string) string {
	compactDate := strings.ReplaceAll(date, "-", "")
	prefix := strings.ToUpper(strings.ReplaceAll(paymentID, "-", ""))
	if len(prefix) > 8 {
		prefix = prefix[:8]
	}
	return fmt.Sprintf("RCP-%s-%s-%s", directionLabel(direction), compactDate, prefix)
}

func directionLabel(direction PaymentDirection) string {
	if direction == PaymentIn {
		return "IN"
	}
	return "OUT"
}

// buildPaymentReceiptData composes a receipt: the payment is the subject;
// invoice figures are contextual reference only.
func buildPaymentReceiptData(direction PaymentDirection, payment paymentRow, invoice *receiptInvoiceContext, store *Store) ReceiptData {
	var invoiceNumber, invoiceDate *string
	var invoiceTotal, invoicePaid, invoiceDue *float64
	if invoice != nil {
		invoiceNumber = &invoice.BillNumber
		invoiceDate = &invoice.Date
		if invoice.FinalTotal != nil {
			v := *invoice.FinalTotal
			invoiceTotal = &v
		} else if invoice.Total != nil {
			v := *invoice.Total
			invoiceTotal = &v
		}
		paid := invoice.Paid
		invoicePaid = &paid
		due := invoice.Due
		invoiceDue = &due
	}
	return ReceiptData{
		Direction:     direction,
		Store:         store,
		ReceiptNumber: buildReceiptNumber(payment.ID, direction, payment.Date),
		Date:          payment.Date,
		Party:         payment.Party,
		Amount:        payment.Amount,
		PaymentMode:   payment.PaymentMode,
		BankAccount:   payment.BankAccount,
		InvoiceNumber: invoiceNumber,
		InvoiceDate:   invoiceDate,
		InvoiceTotal:  invoiceTotal,
		InvoicePaid:   invoicePaid,
		InvoiceDue:    invoiceDue,
	}
}

// buildStatementNumber derives the deterministic statement identifier:
// STM-{IN|OUT}-{YYYYMMDD}-{invoice prefix}.
func buildStatementNumber(invoiceID string, direction PaymentDirection, date string) string {
	compactDate := strings.ReplaceAll(date, "-", "")
	prefix := strings.ToUpper(strings.ReplaceAll(invoiceID, "-", ""))
	if len(prefix) > 8 {
		prefix = prefix[:8]
	}
	return fmt.Sprintf("STM-%s-%s-%s", directionLabel(direction), compactDate, prefix)
}

// buildPaymentStatementData composes a statement: the FULL payment history
// (oldest first, including the creation-time payment) with authoritative
// aggregates — never recomputed from the payment list.
func buildPaymentStatementData(direction PaymentDirection, invoice statementInvoiceRow, payments []StatementPaymentEntry, store *Store, today string) StatementData {
	invoiceTotal := invoice.FinalTotal
	if direction == PaymentOut {
		invoiceTotal = invoice.Total
	}
	totalPaid := invoice.Paid
	balanceDue := invoice.Due
	invoiceNumber := invoice.BillNumber
	invoiceDate := invoice.Date
	return StatementData{
		Direction:       direction,
		Store:           store,
		StatementNumber: buildStatementNumber(invoice.ID, direction, today),
		Date:            today,
		Party:           invoice.Party,
		InvoiceNumber:   &invoiceNumber,
		InvoiceDate:     &invoiceDate,
		InvoiceTotal:    &invoiceTotal,
		Payments:        payments,
		TotalPaid:       &totalPaid,
		BalanceDue:      &balanceDue,
	}
}
