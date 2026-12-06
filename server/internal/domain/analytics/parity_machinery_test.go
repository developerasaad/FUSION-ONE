// PARITY MACHINERY (test-only — REARCH-3): the retired analytics fold,
// verbatim. This file exists EXCLUSIVELY as the old-side engine of the
// parity oracle (parity_oracle_test.go): it loads the retired
// public.analytics_workspace(fy_id) RPC and reproduces the pre-REARCH-3
// in-Go derivations. It is never linked into production code; when
// migration 0071 (DROP FUNCTION) is applied, this file — the parity
// oracle — and workspace_test.go are deleted together.
package analytics

import (
	"context"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/jackc/pgx/v5"
)

// ── The fold row shapes (the retired workspace projections) ─────────────────

// SaleRow mirrors the sales projection: business date, money columns as
// NUMERIC-derived floats, party name resolved through the relationship.
type SaleRow struct {
	ID            string  `json:"id"`
	BillNumber    string  `json:"bill_number"`
	Date          string  `json:"date"`
	PartyID       string  `json:"party_id"`
	PartyName     *string `json:"party_name"`
	Total         float64 `json:"total"`
	Discount      float64 `json:"discount"`
	TradeInCredit float64 `json:"trade_in_credit"`
	FinalTotal    float64 `json:"final_total"`
	Paid          float64 `json:"paid"`
	Due           float64 `json:"due"`
	Status        string  `json:"status"` // active | cancelled
	CreatedAt     string  `json:"created_at"`
	ProformaID    *string `json:"proforma_id"`
}

// PurchaseRow mirrors the purchases projection; IsVirtual is derived once by
// the fold via the shared virtual-acquisition rule.
type PurchaseRow struct {
	ID         string  `json:"id"`
	BillNumber string  `json:"bill_number"`
	Date       string  `json:"date"`
	PartyID    string  `json:"party_id"`
	PartyName  *string `json:"party_name"`
	Total      float64 `json:"total"`
	Paid       float64 `json:"paid"`
	Due        float64 `json:"due"`
	Status     string  `json:"status"` // active | cancelled
	CreatedAt  string  `json:"created_at"`
	IsVirtual  bool    `json:"is_virtual"`
}

// SaleItemInventory is the device identity embedded on a sale item.
type SaleItemInventory struct {
	ID               string  `json:"id"`
	Brand            string  `json:"brand"`
	Model            string  `json:"model"`
	IMEI             string  `json:"imei"`
	RAMROM           *string `json:"ram_rom"`
	Color            *string `json:"color"`
	BaseSellingPrice float64 `json:"base_selling_price"`
	PurchasePrice    float64 `json:"purchase_price"`
	Status           string  `json:"status"`
	Source           string  `json:"source"`
}

// SaleItemRow mirrors the sale_items embed under the parent sale.
type SaleItemRow struct {
	SaleID    string             `json:"sale_id"`
	SoldPrice float64            `json:"sold_price"`
	Inventory *SaleItemInventory `json:"inventory_items"`
}

// PurchaseItemInventory is the device identity embedded on a purchase item
// (the acquisition-cost projection).
type PurchaseItemInventory struct {
	ID            string  `json:"id"`
	Brand         string  `json:"brand"`
	Model         string  `json:"model"`
	IMEI          string  `json:"imei"`
	RAMROM        *string `json:"ram_rom"`
	Color         *string `json:"color"`
	PurchasePrice float64 `json:"purchase_price"`
	Source        string  `json:"source"`
}

// PurchaseItemRow mirrors the purchase_items embed under the parent bill.
type PurchaseItemRow struct {
	PurchaseID string                 `json:"purchase_id"`
	ItemCost   *float64               `json:"item_cost"`
	Inventory  *PurchaseItemInventory `json:"inventory_items"`
}

// PaymentInRow mirrors the payments_in projection with its relationships.
type PaymentInRow struct {
	ID             string  `json:"id"`
	SaleID         *string `json:"sale_id"`
	PartyID        string  `json:"party_id"`
	PartyName      *string `json:"party_name"`
	Amount         float64 `json:"amount"`
	Date           string  `json:"date"`
	CreatedAt      string  `json:"created_at"`
	BankAccountID  string  `json:"bank_account_id"`
	PaymentModeID  *string `json:"payment_mode_id"`
	SaleBillNumber *string `json:"sale_bill_number"`
	BankName       *string `json:"bank_name"`
	BankIsCash     *bool   `json:"bank_is_cash"`
	ModeName       *string `json:"mode_name"`
}

// PaymentOutRow mirrors the payments_out projection.
type PaymentOutRow struct {
	ID                 string  `json:"id"`
	PurchaseID         *string `json:"purchase_id"`
	PartyID            string  `json:"party_id"`
	PartyName          *string `json:"party_name"`
	Amount             float64 `json:"amount"`
	Date               string  `json:"date"`
	CreatedAt          string  `json:"created_at"`
	BankAccountID      string  `json:"bank_account_id"`
	PaymentModeID      *string `json:"payment_mode_id"`
	PurchaseBillNumber *string `json:"purchase_bill_number"`
	BankName           *string `json:"bank_name"`
	BankIsCash         *bool   `json:"bank_is_cash"`
	ModeName           *string `json:"mode_name"`
}

// InventoryRow mirrors the GLOBAL canonical-device registry projection
// (no FY filter — one row per physical device across all years).
type InventoryRow struct {
	ID               string  `json:"id"`
	Brand            string  `json:"brand"`
	Model            string  `json:"model"`
	IMEI             string  `json:"imei"`
	RAMROM           *string `json:"ram_rom"`
	Color            *string `json:"color"`
	PurchasePrice    float64 `json:"purchase_price"`
	BaseSellingPrice float64 `json:"base_selling_price"`
	Status           string  `json:"status"` // in_stock | sold
	Source           string  `json:"source"` // purchase | trade_in
	CreatedAt        string  `json:"created_at"`
	FinancialYearID  string  `json:"financial_year_id"`
}

// TradeInInventory is the device identity embedded on a trade-in row.
type TradeInInventory struct {
	ID     string `json:"id"`
	Brand  string `json:"brand"`
	Model  string `json:"model"`
	IMEI   string `json:"imei"`
	Status string `json:"status"`
	Source string `json:"source"`
}

// TradeInRow mirrors the trade_ins embed under the parent sale.
type TradeInRow struct {
	ID              string            `json:"id"`
	SaleID          string            `json:"sale_id"`
	InventoryItemID string            `json:"inventory_item_id"`
	CreditValue     float64           `json:"credit_value"`
	MRP             *float64          `json:"mrp"`
	Inventory       *TradeInInventory `json:"inventory_items"`
}

// ProformaRow mirrors the proforma_invoices projection.
type ProformaRow struct {
	ID         string  `json:"id"`
	BillNumber string  `json:"bill_number"`
	Date       string  `json:"date"`
	Status     string  `json:"status"` // active | converted | void
	FinalTotal float64 `json:"final_total"`
	PartyID    string  `json:"party_id"`
	PartyName  *string `json:"party_name"`
}

// AccountTransactionRow mirrors the account_transactions projection (the
// authoritative account ledger — the Money Register source).
type AccountTransactionRow struct {
	ID              string  `json:"id"`
	BankAccountID   string  `json:"bank_account_id"`
	PaymentModeID   *string `json:"payment_mode_id"`
	Type            string  `json:"type"` // credit | debit
	Amount          float64 `json:"amount"`
	Date            string  `json:"date"`
	ReferenceType   string  `json:"reference_type"`
	ReferenceID     string  `json:"reference_id"`
	Notes           *string `json:"notes"`
	TransferGroupID *string `json:"transfer_group_id"`
	CreatedAt       string  `json:"created_at"`
}

// BankAccountRef is a bank account directory entry.
type BankAccountRef struct {
	ID     string `json:"id"`
	Name   string `json:"name"`
	IsCash bool   `json:"is_cash"`
}

// PaymentModeRef is a payment mode directory entry.
type PaymentModeRef struct {
	ID            string `json:"id"`
	Name          string `json:"name"`
	BankAccountID string `json:"bank_account_id"`
}

// PartyRef is a party directory entry (name/number for customer-facing use).
type PartyRef struct {
	ID     string  `json:"id"`
	Name   string  `json:"name"`
	Number *string `json:"number"`
}

// Fold is the FY-scoped analytics dataset (the retired workspace payload).
type Fold struct {
	FYID                string                  `json:"fyId"`
	Sales               []SaleRow               `json:"sales"`
	Purchases           []PurchaseRow           `json:"purchases"`
	SaleItems           []SaleItemRow           `json:"saleItems"`
	PurchaseItems       []PurchaseItemRow       `json:"purchaseItems"`
	PaymentsIn          []PaymentInRow          `json:"paymentsIn"`
	PaymentsOut         []PaymentOutRow         `json:"paymentsOut"`
	AccountTransactions []AccountTransactionRow `json:"accountTransactions"`
	Inventory           []InventoryRow          `json:"inventory"`
	TradeIns            []TradeInRow            `json:"tradeIns"`
	Proformas           []ProformaRow           `json:"proformas"`
	BankAccounts        []BankAccountRef        `json:"bankAccounts"`
	PaymentModes        []PaymentModeRef        `json:"paymentModes"`
	Parties             []PartyRef              `json:"parties"`
}

// workspacePayload is the analytics_workspace() RPC payload: the FY row
// (null when the id matches no financial year), the 13 fold collections
// (the embedded Fold's JSON keys; FYID is stamped in Go by the loader),
// and the two current-outstanding collections. Zero-row aggregations
// arrive as JSON null and decode to nil slices.
type workspacePayload struct {
	FY *FinancialYearLite `json:"fy"`
	Fold
	OutstandingReceivables []OutstandingReceivable `json:"outstandingReceivables"`
	OutstandingPayables    []OutstandingPayable    `json:"outstandingPayables"`
}

// OutstandingReceivable is one cross-FY outstanding customer invoice.
type OutstandingReceivable struct {
	SaleID          string  `json:"sale_id"`
	BillNumber      string  `json:"bill_number"`
	PartyID         string  `json:"party_id"`
	PartyName       *string `json:"party_name"`
	Date            string  `json:"date"`
	FinancialYearID string  `json:"financial_year_id"`
	FinalTotal      float64 `json:"final_total"`
	Paid            float64 `json:"paid"`
	Due             float64 `json:"due"`
}

// OutstandingPayable is one cross-FY outstanding supplier bill.
type OutstandingPayable struct {
	PurchaseID      string  `json:"purchase_id"`
	BillNumber      string  `json:"bill_number"`
	PartyID         string  `json:"party_id"`
	PartyName       *string `json:"party_name"`
	Date            string  `json:"date"`
	FinancialYearID string  `json:"financial_year_id"`
	Total           float64 `json:"total"`
	Paid            float64 `json:"paid"`
	Due             float64 `json:"due"`
}

// OutstandingDataset is the cross-FY current-outstanding dataset (as-of).
type OutstandingDataset struct {
	Receivables      []OutstandingReceivable `json:"receivables"`
	Payables         []OutstandingPayable    `json:"payables"`
	ReceivablesTotal float64                 `json:"receivablesTotal"`
	PayablesTotal    float64                 `json:"payablesTotal"`
}

// ── The retired loaders (verbatim) ──────────────────────────────────────────

// LoadFold loads the FY-scoped analytics dataset through the retired RPC.
func LoadFold(ctx context.Context, q db, fyID string) (Fold, error) {
	p, err := loadWorkspacePayload(ctx, q, fyID)
	if err != nil {
		return Fold{}, err
	}
	return p.fold(fyID), nil
}

// loadWorkspacePayload runs the analytics_workspace() RPC and decodes the
// payload: the FY row, the 13 fold collections, and the two
// current-outstanding collections, all in ONE round trip. fyID may be
// nil (LoadOutstanding's FY-independent call): the FY-scoped collections
// then read empty; the FY-independent collections are unaffected.
func loadWorkspacePayload(ctx context.Context, q db, fyID any) (*workspacePayload, error) {
	var raw json.RawMessage
	if err := q.QueryRow(ctx, `SELECT public.analytics_workspace($1)`, fyID).Scan(&raw); err != nil {
		return nil, err
	}
	var p workspacePayload
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil, err
	}
	return &p, nil
}

// fold applies the loader's in-Go derivations to the decoded payload: the
// FY stamp and the shared virtual-acquisition rule, derived once per bill
// from the decoded purchase items.
func (p *workspacePayload) fold(fyID string) Fold {
	fold := p.Fold
	fold.FYID = fyID
	itemsByPurchase := map[string][]PurchaseItemRow{}
	for _, item := range fold.PurchaseItems {
		itemsByPurchase[item.PurchaseID] = append(itemsByPurchase[item.PurchaseID], item)
	}
	for i := range fold.Purchases {
		fold.Purchases[i].IsVirtual = IsVirtualAcquisition(
			fold.Purchases[i].BillNumber, itemsByPurchase[fold.Purchases[i].ID])
	}
	return fold
}

// LoadOutstanding loads all outstanding customer invoices and supplier
// bills across every financial year (active documents with due > 0) —
// the FY-independent collections of one analytics_workspace() round trip
// (fy NULL: only the FY-independent parts of the payload are consumed).
func LoadOutstanding(ctx context.Context, q db) (OutstandingDataset, error) {
	p, err := loadWorkspacePayload(ctx, q, nil)
	if err != nil {
		return OutstandingDataset{}, err
	}
	return p.outstanding(), nil
}

// outstanding assembles the current-outstanding dataset from the decoded
// payload: the two collections plus the totals — the same Go summation
// over the decoded rows the pre-RPC loader performed, in payload order.
func (p *workspacePayload) outstanding() OutstandingDataset {
	out := OutstandingDataset{
		Receivables: p.OutstandingReceivables,
		Payables:    p.OutstandingPayables,
	}
	for _, r := range out.Receivables {
		out.ReceivablesTotal += r.Due
	}
	for _, r := range out.Payables {
		out.PayablesTotal += r.Due
	}
	return out
}

// ── The retired pure metric functions (verbatim) ───────────────────────────

// IsVirtualAcquisition is TRUE for virtual trade-in acquisition bills:
// every line item references trade-in-sourced inventory, OR the bill uses
// the hidden PUR-TRD- numbering.
func IsVirtualAcquisition(billNumber string, items []PurchaseItemRow) bool {
	if strings.HasPrefix(billNumber, "PUR-TRD-") {
		return true
	}
	if len(items) == 0 {
		return false
	}
	for _, i := range items {
		if i.Inventory == nil || i.Inventory.Source != "trade_in" {
			return false
		}
	}
	return true
}

// ActiveSalesInRange filters active sales whose business date falls in the
// range (THE sales scope).
func ActiveSalesInRange(sales []SaleRow, r DateRange) []SaleRow {
	out := make([]SaleRow, 0, len(sales))
	for _, s := range sales {
		if s.Status == "active" && DateInRange(s.Date, r) {
			out = append(out, s)
		}
	}
	return out
}

// SalesMetricsFn folds the period sales aggregates.
func SalesMetricsFn(sales []SaleRow, r DateRange) SalesMetrics {
	rows := ActiveSalesInRange(sales, r)
	var m SalesMetrics
	for _, s := range rows {
		total := s.FinalTotal
		m.TotalSales += total
		m.PaidSales += s.Paid
		m.OutstandingSales += s.Due
		m.TradeInCredit += s.TradeInCredit
		m.Discount += s.Discount
		if total > m.HighestSale {
			m.HighestSale = total
		}
	}
	m.InvoiceCount = len(rows)
	if rowsLen := len(rows); rowsLen > 0 {
		m.AverageInvoiceValue = m.TotalSales / float64(rowsLen)
	}
	for _, s := range sales {
		if s.Status == "cancelled" {
			m.CancelledCount++
		}
	}
	return m
}

// MonthlyTrend is the monthly business trend over the range — one point per
// intersecting month. Sales use final_total; purchases use total of REAL
// purchases only (virtual acquisition bills excluded).
func MonthlyTrend(sales []SaleRow, purchases []PurchaseRow, paymentsIn []PaymentInRow, paymentsOut []PaymentOutRow, r DateRange) []MonthPoint {
	months := MonthsInRange(r)
	points := make([]MonthPoint, 0, len(months))
	index := make(map[string]*MonthPoint, len(months))
	for _, m := range months {
		p := MonthPoint{Month: m}
		points = append(points, p)
		index[m] = &points[len(points)-1]
	}
	for _, s := range sales {
		if s.Status != "active" {
			continue
		}
		if p := index[DateOnly(s.Date)[0:7]]; p != nil {
			p.Sales += s.FinalTotal
		}
	}
	for _, pu := range purchases {
		if pu.Status != "active" || pu.IsVirtual {
			continue
		}
		if p := index[DateOnly(pu.Date)[0:7]]; p != nil {
			p.Purchases += pu.Total
		}
	}
	for _, pi := range paymentsIn {
		if p := index[DateOnly(pi.Date)[0:7]]; p != nil {
			p.PaymentsIn += pi.Amount
		}
	}
	for _, po := range paymentsOut {
		if p := index[DateOnly(po.Date)[0:7]]; p != nil {
			p.PaymentsOut += po.Amount
		}
	}
	return points
}

// PaymentStateBreakdown splits active sales in range by the invoice-status
// semantics (paid: due ≤ 0; partial: paid > 0 and due > 0; unpaid otherwise).
func PaymentStateBreakdown(sales []SaleRow, r DateRange) []PaymentStateBucket {
	rows := ActiveSalesInRange(sales, r)
	acc := map[PaymentState]*PaymentStateBucket{
		StatePaid:    {State: StatePaid},
		StatePartial: {State: StatePartial},
		StateUnpaid:  {State: StateUnpaid},
	}
	for _, s := range rows {
		var state PaymentState
		switch {
		case s.Due <= 0:
			state = StatePaid
		case s.Paid > 0:
			state = StatePartial
		default:
			state = StateUnpaid
		}
		acc[state].Count++
		acc[state].Value += s.FinalTotal
	}
	return []PaymentStateBucket{*acc[StatePaid], *acc[StatePartial], *acc[StateUnpaid]}
}

// SalesProductBreakdown is the full product sales breakdown for a range —
// Σ sold_price over items of active sales in range.
func SalesProductBreakdown(saleItems []SaleItemRow, sales []SaleRow, r DateRange) []RankedProduct {
	saleIndex := make(map[string]SaleRow, len(sales))
	for _, s := range sales {
		if s.Status == "active" && DateInRange(s.Date, r) {
			saleIndex[s.ID] = s
		}
	}
	acc := make(map[string]RankedProduct)
	for _, item := range saleItems {
		if _, ok := saleIndex[item.SaleID]; !ok {
			continue
		}
		brand, model := "Unknown", "Unknown"
		if item.Inventory != nil {
			brand, model = item.Inventory.Brand, item.Inventory.Model
		}
		key := brand + "|" + model
		row := acc[key]
		row.Key = key
		row.Brand = brand
		row.Model = model
		row.Units++
		row.Revenue += item.SoldPrice
		acc[key] = row
	}
	out := make([]RankedProduct, 0, len(acc))
	for _, row := range acc {
		out = append(out, row)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Revenue != out[j].Revenue {
			return out[i].Revenue > out[j].Revenue
		}
		if out[i].Units != out[j].Units {
			return out[i].Units > out[j].Units
		}
		return out[i].Key < out[j].Key
	})
	return out
}

// TopProducts returns the top products by revenue (default limit 5).
func TopProducts(saleItems []SaleItemRow, sales []SaleRow, r DateRange, limit int) []RankedProduct {
	if limit <= 0 {
		limit = 5
	}
	all := SalesProductBreakdown(saleItems, sales, r)
	if len(all) > limit {
		return all[:limit]
	}
	return all
}

// TopCustomers ranks customers by revenue from active sales in range
// (default limit 5).
func TopCustomers(sales []SaleRow, r DateRange, limit int) []RankedCustomer {
	if limit <= 0 {
		limit = 5
	}
	acc := make(map[string]RankedCustomer)
	for _, s := range ActiveSalesInRange(sales, r) {
		name := "Unknown"
		if s.PartyName != nil && *s.PartyName != "" {
			name = *s.PartyName
		}
		row := acc[s.PartyID]
		row.PartyID = s.PartyID
		row.Name = name
		row.InvoiceCount++
		row.Revenue += s.FinalTotal
		row.Due += s.Due
		acc[s.PartyID] = row
	}
	out := make([]RankedCustomer, 0, len(acc))
	for _, row := range acc {
		out = append(out, row)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Revenue != out[j].Revenue {
			return out[i].Revenue > out[j].Revenue
		}
		if out[i].InvoiceCount != out[j].InvoiceCount {
			return out[i].InvoiceCount > out[j].InvoiceCount
		}
		return out[i].Name < out[j].Name
	})
	if len(out) > limit {
		return out[:limit]
	}
	return out
}

// RealPurchasesInRange filters active, REAL purchases whose business date
// falls in the range.
func RealPurchasesInRange(purchases []PurchaseRow, r DateRange) []PurchaseRow {
	out := make([]PurchaseRow, 0, len(purchases))
	for _, p := range purchases {
		if p.Status == "active" && !p.IsVirtual && DateInRange(p.Date, r) {
			out = append(out, p)
		}
	}
	return out
}

// PurchasesMetricsFn folds the period purchase aggregates.
func PurchasesMetricsFn(purchases []PurchaseRow, r DateRange) PurchasesMetrics {
	rows := RealPurchasesInRange(purchases, r)
	var m PurchasesMetrics
	for _, p := range rows {
		m.TotalPurchases += p.Total
		m.PaidPurchases += p.Paid
		m.OutstandingPurchases += p.Due
	}
	m.BillCount = len(rows)
	if len(rows) > 0 {
		m.AverageBillValue = m.TotalPurchases / float64(len(rows))
	}
	for _, p := range purchases {
		if p.IsVirtual && DateInRange(p.Date, r) {
			m.VirtualBillCount++
		}
	}
	return m
}

// PurchaseTrend is the purchase-value trend over the range — the same
// qualifying-purchase rules as the summary cards and the register.
func PurchaseTrend(purchases []PurchaseRow, r DateRange) []PurchaseTrendPoint {
	months := MonthsInRange(r)
	monthly := len(months) > 2
	acc := make(map[string]float64)
	for _, p := range RealPurchasesInRange(purchases, r) {
		var key string
		if monthly {
			key = DateOnly(p.Date)[0:7]
		} else {
			key = DateOnly(p.Date)
		}
		acc[key] += p.Total
	}
	if monthly {
		out := make([]PurchaseTrendPoint, 0, len(months))
		for _, m := range months {
			out = append(out, PurchaseTrendPoint{Label: MonthLabel(m), Value: acc[m]})
		}
		return out
	}
	days := []string{}
	if r.From <= r.To {
		cursor := r.From
		guard := 0
		for cursor <= r.To && guard < 400 {
			days = append(days, cursor)
			cursor = nextDay(cursor)
			guard++
		}
	}
	out := make([]PurchaseTrendPoint, 0, len(days))
	for _, d := range days {
		out = append(out, PurchaseTrendPoint{Label: dayLabel(d), Value: acc[d]})
	}
	return out
}

// MoneyMetricsFn folds the payment flows dated in the range.
func MoneyMetricsFn(paymentsIn []PaymentInRow, paymentsOut []PaymentOutRow, r DateRange) MoneyMetrics {
	var m MoneyMetrics
	for _, p := range paymentsIn {
		if !DateInRange(p.Date, r) {
			continue
		}
		m.MoneyIn += p.Amount
		m.PaymentsInCount++
	}
	for _, p := range paymentsOut {
		if !DateInRange(p.Date, r) {
			continue
		}
		m.MoneyOut += p.Amount
		m.PaymentsOutCount++
	}
	m.NetMovement = m.MoneyIn - m.MoneyOut
	return m
}

// InStockItems filters the in-stock subset (current stock position).
func InStockItems(inventory []InventoryRow) []InventoryRow {
	out := make([]InventoryRow, 0, len(inventory))
	for _, i := range inventory {
		if i.Status == "in_stock" {
			out = append(out, i)
		}
	}
	return out
}

// InventoryValuationFn folds the in-stock valuation over the GLOBAL set.
func InventoryValuationFn(inventory []InventoryRow) InventoryValuation {
	var v InventoryValuation
	for _, i := range InStockItems(inventory) {
		v.Units++
		v.CostValue += i.PurchasePrice
		v.SellingValue += i.BaseSellingPrice
	}
	v.PotentialMargin = v.SellingValue - v.CostValue
	return v
}

// AcquisitionTimestamp is the acquisition timestamp of a canonical row — its
// OWN created_at (one row per physical device persists across year bounds).
func AcquisitionTimestamp(item InventoryRow) string { return item.CreatedAt }

// InventoryAge is the age in whole days of a row from its acquisition.
func InventoryAge(item InventoryRow, today string) int {
	age := DaysBetween(DateOnly(AcquisitionTimestamp(item)), today)
	if age < 0 {
		return 0
	}
	return age
}

// InventoryAgeingFn folds the ageing of the CURRENT stock: buckets by days
// since acquisition, average age, and the 90+/60+ problem counters.
func InventoryAgeingFn(inventory []InventoryRow, today string) InventoryAgeing {
	var a InventoryAgeing
	buckets := make([]AgeingBucket, len(AgeingBuckets))
	for i, label := range AgeingBuckets {
		buckets[i] = AgeingBucket{Label: label}
	}
	totalAge := 0
	rows := InStockItems(inventory)
	for _, i := range rows {
		age := InventoryAge(i, today)
		value := i.PurchasePrice
		totalAge += age
		if age > a.OldestAgeDays {
			a.OldestAgeDays = age
		}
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
		buckets[idx].Amount += value
		if age >= 90 {
			a.Aged90Plus.Count++
			a.Aged90Plus.Value += value
		}
		if i.Source == "trade_in" && age >= 60 {
			a.TradeInAged60Plus.Count++
			a.TradeInAged60Plus.Value += value
		}
	}
	a.Buckets = buckets
	if len(rows) > 0 {
		a.AverageAgeDays = roundFloat(float64(totalAge) / float64(len(rows)))
	}
	return a
}

// BrandDistributionFn folds the in-stock brand distribution, largest first.
func BrandDistributionFn(inventory []InventoryRow) []BrandDistributionRow {
	acc := make(map[string]*BrandDistributionRow)
	for _, i := range InStockItems(inventory) {
		row := acc[i.Brand]
		if row == nil {
			row = &BrandDistributionRow{Brand: i.Brand}
			acc[i.Brand] = row
		}
		row.Count++
		row.CostValue += i.PurchasePrice
		row.SellingValue += i.BaseSellingPrice
	}
	out := make([]BrandDistributionRow, 0, len(acc))
	for _, row := range acc {
		out = append(out, *row)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if out[i].Count != out[j].Count {
			return out[i].Count > out[j].Count
		}
		return out[i].Brand < out[j].Brand
	})
	return out
}

// StockCompositionFn folds the current-stock composition.
func StockCompositionFn(inventory []InventoryRow) StockComposition {
	var out StockComposition
	for _, i := range InStockItems(inventory) {
		if i.Source == "trade_in" {
			out.TradeInUnits++
			out.TradeInValue += i.PurchasePrice
		} else {
			out.RegularUnits++
			out.RegularValue += i.PurchasePrice
		}
	}
	return out
}

// TradeInMetricsFn folds trade-in performance over the period. A trade-in's
// receipt date is its originating SALE's business date.
func TradeInMetricsFn(tradeIns []TradeInRow, sales []SaleRow, r DateRange) TradeInMetrics {
	saleIndex := make(map[string]SaleRow, len(sales))
	for _, s := range sales {
		if s.Status == "active" {
			saleIndex[s.ID] = s
		}
	}
	var m TradeInMetrics
	for _, ti := range tradeIns {
		sale, ok := saleIndex[ti.SaleID]
		if !ok || !DateInRange(sale.Date, r) {
			continue
		}
		m.Received++
		m.Value += ti.CreditValue
		if ti.Inventory != nil {
			switch ti.Inventory.Status {
			case "sold":
				m.SoldSinceReceipt++
			case "in_stock":
				m.StillInStock++
			}
		}
	}
	return m
}

// PaymentMethodBreakdown analyzes payments by the actual supported modes.
func PaymentMethodBreakdown(paymentsIn []PaymentInRow, paymentsOut []PaymentOutRow, r DateRange) []PaymentMethodRow {
	acc := make(map[string]*PaymentMethodRow)
	inLabel := func(p PaymentInRow) string { return methodLabel(p.ModeName, p.BankName, p.BankIsCash) }
	outLabel := func(p PaymentOutRow) string { return methodLabel(p.ModeName, p.BankName, p.BankIsCash) }
	for _, p := range paymentsIn {
		if !DateInRange(p.Date, r) {
			continue
		}
		label := inLabel(p)
		row := acc[label]
		if row == nil {
			row = &PaymentMethodRow{Label: label}
			acc[label] = row
		}
		row.MoneyIn += p.Amount
	}
	for _, p := range paymentsOut {
		if !DateInRange(p.Date, r) {
			continue
		}
		label := outLabel(p)
		row := acc[label]
		if row == nil {
			row = &PaymentMethodRow{Label: label}
			acc[label] = row
		}
		row.MoneyOut += p.Amount
	}
	out := make([]PaymentMethodRow, 0, len(acc))
	for _, row := range acc {
		out = append(out, *row)
	}
	sort.SliceStable(out, func(i, j int) bool {
		ti := out[i].MoneyIn + out[i].MoneyOut
		tj := out[j].MoneyIn + out[j].MoneyOut
		if ti != tj {
			return ti > tj
		}
		return out[i].Label < out[j].Label
	})
	return out
}

func methodLabel(modeName, bankName *string, bankIsCash *bool) string {
	if modeName != nil {
		return *modeName
	}
	if bankIsCash != nil && *bankIsCash {
		return "Cash"
	}
	if bankName != nil {
		return *bankName
	}
	return "Other"
}

// OverviewKpisFn assembles the Overview KPIs — period flows from the fold
// beside the as-at positions.
func OverviewKpisFn(fold *Fold, r DateRange, positions OverviewPositions) OverviewKpis {
	sales := SalesMetricsFn(fold.Sales, r)
	purchases := PurchasesMetricsFn(fold.Purchases, r)
	money := MoneyMetricsFn(fold.PaymentsIn, fold.PaymentsOut, r)
	return OverviewKpis{
		Sales:               sales.TotalSales,
		Purchases:           purchases.TotalPurchases,
		PaymentsIn:          money.MoneyIn,
		PaymentsOut:         money.MoneyOut,
		Receivables:         positions.Receivables,
		Payables:            positions.Payables,
		InventoryValue:      positions.InventoryValue,
		TradeInValue:        sales.TradeInCredit,
		InvoiceCount:        sales.InvoiceCount,
		AverageInvoiceValue: sales.AverageInvoiceValue,
	}
}

// OverviewPositions are the as-at positions fed into the Overview KPIs.
type OverviewPositions struct {
	Receivables    float64 `json:"receivables"`
	Payables       float64 `json:"payables"`
	InventoryValue float64 `json:"inventoryValue"`
}

// LedgerTransactionType is the business-readable type of one ledger movement
// (the Money Register rows — kept here with the retired fold machinery; the
// production reports query implements the same mapping in SQL).
func LedgerTransactionType(referenceType string) string {
	switch referenceType {
	case "transfer":
		return "Account Transfer"
	case "opening_balance":
		return "Opening Balance"
	case "add_funds":
		return "Funds Added"
	case "sale_cancelled":
		return "Cancellation Reversal"
	case "sale":
		return "Sale Payment"
	case "purchase":
		return "Purchase Payment"
	case "payment_in":
		return "Payment In"
	default:
		return "Payment Out"
	}
}

// IsInternalLedgerMovement is TRUE for internal account operations.
func IsInternalLedgerMovement(referenceType string) bool {
	return referenceType == "transfer" || referenceType == "opening_balance"
}

// Silence unused-fmt when machinery subsets are trimmed later.
var _ = fmt.Sprintf
var _ = pgx.ErrNoRows
