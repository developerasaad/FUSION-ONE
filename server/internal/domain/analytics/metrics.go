// Copyright (c) 2026 developerasaad
// All rights reserved.

// The shared analytics primitives and response types (REARCH-3): the
// surviving pure helpers (date math, ageing folds for the closed-year
// path, the receipt numbering) plus every metric RESPONSE type the
// purpose-built queries fill. The retired fold metric functions live in
// the test-only parity machinery (parity_machinery_test.go).
package analytics

import (
	"fmt"
	"sort"
	"strings"
)

// ── Range primitives ─────────────────────────────────────────────────────────

// MonthsInRange lists the months (YYYY-MM) intersecting a range, in order.
func MonthsInRange(r DateRange) []string {
	if r.From > r.To {
		return nil
	}
	out := []string{}
	fromYM := atoi(r.From[0:4])*12 + atoi(r.From[5:7]) - 1
	toYM := atoi(r.To[0:4])*12 + atoi(r.To[5:7]) - 1
	for ym := fromYM; ym <= toYM; ym++ {
		y := ym / 12
		m := ym%12 + 1
		out = append(out, fmt.Sprintf("%04d-%02d", y, m))
	}
	return out
}

// DaysBetween is the whole days between two YYYY-MM-DD dates (b − a).
func DaysBetween(a, b string) int {
	da := dateUTCDays(DateOnly(a))
	db := dateUTCDays(DateOnly(b))
	return db - da
}

// dateUTCDays converts YYYY-MM-DD to days since the Unix epoch (civil-days
// algorithm; equivalent to Date.UTC(y, m-1, d)/86400000).
func dateUTCDays(d string) int {
	if len(d) < 10 {
		return 0
	}
	y := atoi(d[0:4])
	m := atoi(d[5:7])
	day := atoi(d[8:10])
	yy := y
	if m <= 2 {
		yy--
	}
	era := yy / 400
	yoe := yy - era*400
	mp := (m + 9) % 12
	doy := (153*mp+2)/5 + day - 1
	doe := yoe*365 + yoe/4 - yoe/100 + doy
	return era*146097 + doe - 719468
}

// ── Virtual acquisition rule (shared canon for purchases) ───────────────────

// ── Sales metrics ────────────────────────────────────────────────────────────

// SalesMetrics are the period-scoped sales aggregates.
type SalesMetrics struct {
	TotalSales          float64 `json:"totalSales"`
	InvoiceCount        int     `json:"invoiceCount"`
	AverageInvoiceValue float64 `json:"averageInvoiceValue"`
	PaidSales           float64 `json:"paidSales"`
	OutstandingSales    float64 `json:"outstandingSales"`
	HighestSale         float64 `json:"highestSale"`
	TradeInCredit       float64 `json:"tradeInCredit"`
	Discount            float64 `json:"discount"`
	CancelledCount      int     `json:"cancelledCount"`
}

// MonthPoint is one month point of the business trend.
type MonthPoint struct {
	Month       string  `json:"month"` // YYYY-MM
	Sales       float64 `json:"sales"`
	Purchases   float64 `json:"purchases"`
	PaymentsIn  float64 `json:"paymentsIn"`
	PaymentsOut float64 `json:"paymentsOut"`
}

// ── Payment-state breakdown ──────────────────────────────────────────────────

// PaymentState is the paid/partial/unpaid vocabulary.
type PaymentState string

const (
	StatePaid    PaymentState = "paid"
	StatePartial PaymentState = "partial"
	StateUnpaid  PaymentState = "unpaid"
)

// PaymentStateBucket is one paid/partial/unpaid slice.
type PaymentStateBucket struct {
	State PaymentState `json:"state"`
	Count int          `json:"count"`
	Value float64      `json:"value"`
}

// ── Product / customer rankings ──────────────────────────────────────────────

// RankedProduct is a brand+model composite with units and revenue.
type RankedProduct struct {
	Key     string  `json:"key"`
	Brand   string  `json:"brand"`
	Model   string  `json:"model"`
	Units   int     `json:"units"`
	Revenue float64 `json:"revenue"`
}

// RankedCustomer is one customer's period aggregate.
type RankedCustomer struct {
	PartyID      string  `json:"partyId"`
	Name         string  `json:"name"`
	InvoiceCount int     `json:"invoiceCount"`
	Revenue      float64 `json:"revenue"`
	Due          float64 `json:"due"`
}

// ── Purchase metrics ─────────────────────────────────────────────────────────

// PurchasesMetrics are the period-scoped purchase aggregates (real bills only).
type PurchasesMetrics struct {
	TotalPurchases       float64 `json:"totalPurchases"`
	BillCount            int     `json:"billCount"`
	AverageBillValue     float64 `json:"averageBillValue"`
	PaidPurchases        float64 `json:"paidPurchases"`
	OutstandingPurchases float64 `json:"outstandingPurchases"`
	// VirtualBillCount counts internal trade-in acquisition and recovery
	// records DATED in the range (status deliberately NOT filtered).
	VirtualBillCount int `json:"virtualBillCount"`
}

// PurchaseTrendPoint is one bucket of the purchase-value trend.
type PurchaseTrendPoint struct {
	Label string  `json:"label"` // "Apr 2026" monthly / "12 Oct 2026" daily
	Value float64 `json:"value"`
}

func dayLabel(day string) string {
	value := DateOnly(day)
	if len(value) < 10 {
		return value
	}
	return fmt.Sprintf("%d %s %s", atoi(value[8:10]), monthsShort[atoi(value[5:7])-1], value[0:4])
}

func nextDay(day string) string {
	d := dateUTCDays(DateOnly(day)) + 1
	return daysToDate(d)
}

func daysToDate(days int) string {
	// Civil-from-days (Howard Hinnant), then format.
	z := days + 719468
	era := z / 146097
	doe := z - era*146097
	yoe := (doe - doe/1460 + doe/36524 - doe/146096) / 365
	y := yoe + era*400
	doy := doe - (365*yoe + yoe/4 - yoe/100)
	mp := (5*doy + 2) / 153
	d := doy - (153*mp+2)/5 + 1
	m := mp + 3
	if mp >= 10 {
		m = mp - 9
		y++
	}
	return fmt.Sprintf("%04d-%02d-%02d", y, m, d)
}

// ── Money ledger semantics (the Money Register's shared truth) ──────────────

// ReceiptNumber derives the deterministic receipt identifier of a payment
// movement — the SAME convention the receipt documents use
// (RCP-{IN|OUT}-{YYYYMMDD}-{id8}).
func ReceiptNumber(paymentID, direction, date string) string {
	compactDate := strings.ReplaceAll(DateOnly(date), "-", "")
	id8 := strings.ToUpper(strings.ReplaceAll(paymentID, "-", ""))
	if len(id8) > 8 {
		id8 = id8[:8]
	}
	tag := "OUT"
	if direction == "in" {
		tag = "IN"
	}
	return fmt.Sprintf("RCP-%s-%s-%s", tag, compactDate, id8)
}

// ── Money (payments) metrics ─────────────────────────────────────────────────

// MoneyMetrics are the period payment-flow aggregates.
type MoneyMetrics struct {
	MoneyIn          float64 `json:"moneyIn"`
	MoneyOut         float64 `json:"moneyOut"`
	NetMovement      float64 `json:"netMovement"`
	PaymentsInCount  int     `json:"paymentsInCount"`
	PaymentsOutCount int     `json:"paymentsOutCount"`
}

// ── Receivables / payables ageing (position views) ───────────────────────────

// AgeingBucket is one ageing slice of an as-of position view.
type AgeingBucket struct {
	Label  string  `json:"label"`
	Count  int     `json:"count"`
	Amount float64 `json:"amount"`
}

// AgeingBuckets is the fixed ageing vocabulary, in order.
var AgeingBuckets = [4]string{"0\u201330 days", "31\u201360 days", "61\u201390 days", "90+ days"}

// AgeingRow is the structural input of the ageing and outstanding-customer
// folds (any as-of receivable shape maps onto it).
type AgeingRow struct {
	Date   string  `json:"date"`
	Due    float64 `json:"due"`
	Status string  `json:"status"`
}

// OutstandingLikeRow extends AgeingRow with the party fields the
// outstanding-customer ranking needs.
type OutstandingLikeRow struct {
	AgeingRow
	PartyID   string  `json:"party_id"`
	PartyName *string `json:"party_name"`
}

// ReceivablesAgeing buckets outstanding (active, due > 0) invoices by days
// since the bill's business date; today is passed in (purity).
func ReceivablesAgeing(rows []AgeingRow, today string) []AgeingBucket {
	buckets := make([]AgeingBucket, len(AgeingBuckets))
	for i, label := range AgeingBuckets {
		buckets[i] = AgeingBucket{Label: label}
	}
	for _, s := range rows {
		if s.Status != "active" {
			continue
		}
		if s.Due <= 0 {
			continue
		}
		age := DaysBetween(DateOnly(s.Date), today)
		idx := 3
		switch {
		case age <= 30:
			idx = 0
		case age <= 60:
			idx = 1
		case age <= 90:
			idx = 2
		}
		buckets[idx].Count++
		buckets[idx].Amount += s.Due
	}
	return buckets
}

// OutstandingCustomer is one customer's current outstanding aggregate.
type OutstandingCustomer struct {
	PartyID      string  `json:"partyId"`
	Name         string  `json:"name"`
	Due          float64 `json:"due"`
	InvoiceCount int     `json:"invoiceCount"`
	OldestDate   *string `json:"oldestDate"`
}

// OutstandingCustomers ranks customers by outstanding receivable (active
// invoices with due > 0). limit < 0 means unbounded.
func OutstandingCustomers(rows []OutstandingLikeRow, limit int) []OutstandingCustomer {
	acc := make(map[string]*OutstandingCustomer)
	for _, s := range rows {
		if s.Status != "active" {
			continue
		}
		if s.Due <= 0 {
			continue
		}
		row := acc[s.PartyID]
		if row == nil {
			name := "Unknown"
			if s.PartyName != nil && *s.PartyName != "" {
				name = *s.PartyName
			}
			row = &OutstandingCustomer{PartyID: s.PartyID, Name: name}
			acc[s.PartyID] = row
		}
		row.Due += s.Due
		row.InvoiceCount++
		date := DateOnly(s.Date)
		if row.OldestDate == nil || date < *row.OldestDate {
			row.OldestDate = &date
		}
	}
	out := make([]OutstandingCustomer, 0, len(acc))
	for _, row := range acc {
		out = append(out, *row)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Due != out[j].Due {
			return out[i].Due > out[j].Due
		}
		return out[i].Name < out[j].Name
	})
	if limit >= 0 && len(out) > limit {
		return out[:limit]
	}
	return out
}

// ── Inventory metrics ────────────────────────────────────────────────────────

// InventoryValuation is the current stock valuation (the dashboard's rule).
type InventoryValuation struct {
	Units           int     `json:"units"`
	CostValue       float64 `json:"costValue"`
	SellingValue    float64 `json:"sellingValue"`
	PotentialMargin float64 `json:"potentialMargin"`
}

// InventoryAgeing is the current-stock ageing summary.
type InventoryAgeing struct {
	Buckets           []AgeingBucket `json:"buckets"`
	AverageAgeDays    int            `json:"averageAgeDays"`
	OldestAgeDays     int            `json:"oldestAgeDays"`
	Aged90Plus        agedCounter    `json:"aged90Plus"`
	TradeInAged60Plus agedCounter    `json:"tradeInAged60Plus"`
}

type agedCounter struct {
	Count int     `json:"count"`
	Value float64 `json:"value"`
}

// roundFloat rounds half away from zero to an integer (Math.round).
func roundFloat(x float64) int {
	if x < 0 {
		return int(x - 0.5)
	}
	return int(x + 0.5)
}

// BrandDistributionRow is one in-stock brand's units and values.
type BrandDistributionRow struct {
	Brand        string  `json:"brand"`
	Count        int     `json:"count"`
	CostValue    float64 `json:"costValue"`
	SellingValue float64 `json:"sellingValue"`
}

// StockComposition is the regular vs trade-in split of current stock.
type StockComposition struct {
	RegularUnits int     `json:"regularUnits"`
	RegularValue float64 `json:"regularValue"`
	TradeInUnits int     `json:"tradeInUnits"`
	TradeInValue float64 `json:"tradeInValue"`
}

// ── Trade-in metrics ─────────────────────────────────────────────────────────

// TradeInMetrics is the trade-in performance for the period. A trade-in's
// receipt date is its originating SALE's business date.
type TradeInMetrics struct {
	Received         int     `json:"received"`
	Value            float64 `json:"value"`
	SoldSinceReceipt int     `json:"soldSinceReceipt"`
	StillInStock     int     `json:"stillInStock"`
}

// ── Payment method breakdown ─────────────────────────────────────────────────

// PaymentMethodRow is one method's in/out movements.
type PaymentMethodRow struct {
	Label    string  `json:"label"`
	MoneyIn  float64 `json:"moneyIn"`
	MoneyOut float64 `json:"moneyOut"`
}

// ── Overview assembly ────────────────────────────────────────────────────────

// OverviewKpis is the Overview KPI assembly.
type OverviewKpis struct {
	Sales               float64 `json:"sales"`
	Purchases           float64 `json:"purchases"`
	PaymentsIn          float64 `json:"paymentsIn"`
	PaymentsOut         float64 `json:"paymentsOut"`
	Receivables         float64 `json:"receivables"`
	Payables            float64 `json:"payables"`
	InventoryValue      float64 `json:"inventoryValue"`
	TradeInValue        float64 `json:"tradeInValue"`
	InvoiceCount        int     `json:"invoiceCount"`
	AverageInvoiceValue float64 `json:"averageInvoiceValue"`
}
