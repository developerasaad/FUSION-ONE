// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Prestige shared document theme — the single source of truth for the
// visual design of every FUSION ONE document, ported from the reference
// documents/theme.ts (pure data + pure functions; no I/O, no business math).
package documents

import (
	"fmt"
	"math"
	"strconv"
	"strings"
)

// prestigeColors is the Prestige design palette.
var prestigeColors = struct {
	black, gold, white                                string
	textPrimary, textSecondary, textLight             string
	border                                            string
	tradeInBg, tradeInText, tradeInSub, tradeInBorder string
}{
	black:         "#111111",
	gold:          "#C9A227",
	white:         "#FFFFFF",
	textPrimary:   "#111111",
	textSecondary: "#6B7280",
	textLight:     "#9CA3AF",
	border:        "#E5E7EB",
	tradeInBg:     "#F6FBF6",
	tradeInText:   "#2D6A35",
	tradeInSub:    "#4B8B55",
	tradeInBorder: "#D1EAD4",
}

// prestigeLayout holds the calibrated layout constants (points).
var prestigeLayout = struct {
	pageW, pageH, marginX, bottomMargin, contentRight        float64
	goldBarH, headerStartY, headerBorderY                    float64
	billingLabelY, billingBorderY                            float64
	itemsLabelY, tableHeaderY, tableHeaderH                  float64
	colIdx, colDesc, colQty, colRate, colDiscount, colAmount column
	rowPadV, rowFudge                                        float64
	summaryPadTop, totalsX, totalsW, totalsRowH, gtBlockH    float64
	sigBlockW                                                float64
	footerH, footerBarY                                      float64
}{
	pageW:          595.28,
	pageH:          841.89,
	marginX:        33,
	bottomMargin:   40,
	contentRight:   595.28 - 33,
	goldBarH:       2.25,
	headerStartY:   18.25,
	headerBorderY:  71.3,
	billingLabelY:  71.3 + 24,
	billingBorderY: 190.7,
	itemsLabelY:    190.7 + 15,
	tableHeaderY:   225.3,
	tableHeaderH:   21.75,
	colIdx:         column{42, 25.56, "left"},
	colDesc:        column{67.56, 224.96, "left"},
	colQty:         column{292.52, 46.02, "center"},
	colRate:        column{330, 90.35, "right"},
	colDiscount:    column{395, 81.59, "right"},
	colAmount:      column{465, 88.28, "right"},
	rowPadV:        10.5,
	rowFudge:       8,
	summaryPadTop:  21,
	totalsX:        329.4,
	totalsW:        232.88,
	totalsRowH:     18.5,
	gtBlockH:       30,
	sigBlockW:      142.5,
	footerH:        24,
	footerBarY:     841.89 - 24,
}

type column struct {
	x, w  float64
	align string
}

// prestigeIcons are the gold contact icons (SVG paths, 24-unit viewBox
// scaled to 10pt).
var prestigeIcons = struct{ phone, email, mapPin string }{
	phone:  "M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z",
	email:  "M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2zM22 6 12 13 2 6",
	mapPin: "M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0zM15 10a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
}

// prestigeTableHeaders are the items-table column headers.
var prestigeTableHeaders = struct{ idx, desc, qty, rate, discount, amount string }{
	idx: "#", desc: "ITEM DESCRIPTION", qty: "QTY", rate: "RATE (MRP)", discount: "DISCOUNT", amount: "AMOUNT",
}

// prestigeTradeInHeaders are the trade-in table column headers.
var prestigeTradeInHeaders = struct{ idx, desc, qty, amount string }{
	idx: "#", desc: "DESCRIPTION", qty: "QTY", amount: "AMOUNT",
}

// invoiceTitle is the big title in the billing meta column, per invoice type.
func invoiceTitle(t InvoiceType) string {
	switch t {
	case InvoiceProforma:
		return "QUOTATION"
	case InvoiceSale:
		return "TAX INVOICE"
	default:
		return "PURCHASE BILL"
	}
}

// billingLabel is the party column label, per invoice type.
func billingLabel(t InvoiceType) string {
	if t == InvoicePurchase {
		return "RECEIVED FROM"
	}
	return "BILL TO"
}

// formatMoney is the Prestige money format: en-IN grouping with exactly two
// decimals, suffixed " Rs." (the reference's fmt helper). V8's
// toLocaleString formats the double's SHORTEST decimal representation and
// rounds that decimal half-up — replicated here so adversarial values
// (e.g. 1.005) match the reference exactly.
func formatMoney(n float64) string {
	return formatIndianGrouping(n) + " Rs."
}

// formatIndianGrouping formats with Indian digit grouping (last 3, then
// groups of 2) and exactly two decimals — identical to
// Number.toLocaleString('en-IN', {minimumFractionDigits: 2, maximumFractionDigits: 2})
// over the shortest-decimal representation.
func formatIndianGrouping(v float64) string {
	if math.IsNaN(v) || math.IsInf(v, 0) || math.Abs(v) >= 1e15 {
		// Outside the numeric(12,2) domain documents carry; fall back to
		// binary rounding so output stays well-defined.
		return groupIndianFromParts(int64(math.Round(v)), frac2Binary(v))
	}
	neg := v < 0
	s := strconv.FormatFloat(v, 'f', -1, 64)
	whole, frac := roundShortestTo2(s)
	if neg && whole == "0" && frac == "00" {
		neg = false
	}
	prefix := ""
	if neg {
		prefix = "-"
	}
	return prefix + groupIndianFromParts(parseInt64(whole), frac)
}

// roundShortestTo2 rounds a shortest-decimal string to two places,
// half-away-from-zero (the ICU display contract).
func roundShortestTo2(s string) (string, string) {
	s = strings.TrimPrefix(s, "-")
	dot := strings.IndexByte(s, '.')
	if dot == -1 {
		return s, "00"
	}
	whole := s[:dot]
	frac := s[dot+1:]
	if len(frac) <= 2 {
		for len(frac) < 2 {
			frac += "0"
		}
		return whole, frac
	}
	keep := frac[:2]
	rest := frac[2:]
	roundUp := rest[0] >= '5'
	if roundUp {
		// Increment the 2-digit fraction with carry into the whole part.
		f, _ := strconv.ParseUint(keep, 10, 64)
		f++
		if f == 100 {
			f = 0
			w, _ := strconv.ParseUint(whole, 10, 64)
			w++
			whole = strconv.FormatUint(w, 10)
		}
		keep = fmt.Sprintf("%02d", f)
	}
	return whole, keep
}

func groupIndianFromParts(whole int64, frac string) string {
	digits := fmt.Sprintf("%d", whole)
	var groups []string
	if len(digits) > 3 {
		head := digits[:len(digits)-3]
		digits = digits[len(digits)-3:]
		for len(head) > 0 {
			start := len(head) - 2
			if start < 0 {
				start = 0
			}
			groups = append([]string{head[start:]}, groups...)
			head = head[:start]
		}
	}
	groups = append(groups, digits)
	return strings.Join(groups, ",") + "." + frac
}

func frac2Binary(v float64) string {
	cents := math.Abs(v)*100 + 0.5
	return fmt.Sprintf("%02d", int64(cents)%100)
}

func parseInt64(s string) int64 {
	v, _ := strconv.ParseInt(s, 10, 64)
	return v
}

// descriptionText is the item's display name: the free-text description or
// "brand model".
func descriptionText(desc, brand, model string) string {
	if desc != "" {
		return desc
	}
	return strings.TrimSpace(brand + " " + model)
}

// subLineText is the secondary line: 'ram • color • IMEI: x' for items,
// 'IMEI: x' for trade-ins.
func subLineTextOf(ramROM, color, imei string, isTradeIn bool) string {
	if isTradeIn {
		if imei != "" {
			return "IMEI: " + imei
		}
		return ""
	}
	parts := make([]string, 0, 3)
	if ramROM != "" {
		parts = append(parts, ramROM)
	}
	if color != "" {
		parts = append(parts, color)
	}
	if imei != "" {
		parts = append(parts, "IMEI: "+imei)
	}
	return strings.Join(parts, " \u2022 ")
}

// itemAmountText is a line item's amount-column text (value falling back to
// price).
func itemAmountText(item *LineItem) string {
	v := derefFloat(item.Value)
	if v == 0 {
		v = derefFloat(item.Price)
	}
	return formatMoney(v)
}

// tradeInAmountText is a trade-in's amount-column text (qty × rate, rate
// falling back to credit value).
func tradeInAmountText(item *TradeIn) string {
	qty := float64(derefIntOr(item.Qty, 1))
	rate := derefFloat(item.Rate)
	if rate == 0 {
		rate = derefFloat(item.CreditValue)
	}
	return formatMoney(qty * rate)
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func derefFloat(f *float64) float64 {
	if f == nil {
		return 0
	}
	return *f
}

// derefIntOr mirrors the JS `item.qty || 1` coercion.
func derefIntOr(i *int, or int) int {
	if i == nil {
		return or
	}
	return *i
}
