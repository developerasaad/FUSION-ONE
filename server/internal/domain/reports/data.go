// Copyright (c) 2026 developerasaad
// All rights reserved.

// Normalized report data — the ONE assembly point between the shared
// business truth and the workbook renderer. Ported from
// features/reports/data.ts: `BuildReportDatasets` folds the analytics
// dataset plus the validated export period into plain report datasets;
// the renderer is a pure function of this data and performs NO business
// calculations of its own.
package reports

import (
	"sort"
	"strings"
	"time"

	"fusionone.com/server/internal/domain/analytics"
)

// ── Report model ─────────────────────────────────────────────────────────────

// ColumnType drives number formats + alignment.
type ColumnType string

const (
	ColDate   ColumnType = "date"
	ColText   ColumnType = "text"
	ColMoney  ColumnType = "money"
	ColInt    ColumnType = "int"
	ColDays   ColumnType = "days"
	ColStatus ColumnType = "status"
)

// ColumnDef declares one table column.
type ColumnDef struct {
	Key    string
	Header string
	Width  int
	Type   ColumnType
	Align  string // "" | left | right | center
	Total  bool
}

// ReportRow is one table row: a cell value map. Values are string,
// float64, time.Time (real dates) or nil (honest blanks).
type ReportRow map[string]any

// TableBlock is a register-style table block.
type TableBlock struct {
	Title          string
	Columns        []ColumnDef
	Rows           []ReportRow
	TotalsLabel    string
	InternalRowKey string // truthy row key excluded from totals
	Notes          []string
}

// SummaryEntry is one key/value row of a summary block.
type SummaryEntry struct {
	Label string
	Value any
	Type  ColumnType
}

// SummaryBlock is a key/value summary block.
type SummaryBlock struct {
	Title string
	Rows  []SummaryEntry
	Notes []string
}

// ReportSheet is one worksheet of a report.
type ReportSheet struct {
	Name   string
	Blocks []any // *TableBlock | *SummaryBlock
}

// ReportDataset is one report's full dataset.
type ReportDataset struct {
	ID     ReportID
	Title  string
	Sheets []ReportSheet
	// AsOf is the explicit As-of date of snapshot reports.
	AsOf string
}

// ReportMeta is the shared workbook metadata (masthead lines).
type ReportMeta struct {
	StoreName    *string
	StoreAddress *string
	StorePhone   *string
	FYLabel      string
	PeriodLabel  string
	From         string
	To           string
	GeneratedAt  string
}

// StoreBranding is the authoritative store configuration for branding.
type StoreBranding struct {
	Name    *string
	Address *string
	Phone   *string
}

// ── Shared helpers ───────────────────────────────────────────────────────────

// invoiceStatus mirrors the app's invoice-status vocabulary.
func invoiceStatus(paid, due float64) string {
	if due <= 0 {
		return "Paid"
	}
	if paid > 0 {
		return "Partial"
	}
	return "Unpaid"
}

// excelDate converts 'YYYY-MM-DD' to a UTC-midnight real Excel date.
func excelDate(value string) time.Time {
	v := analytics.DateOnly(value)
	if len(v) < 10 {
		return time.Time{}
	}
	y := atoiYear(v[0:4])
	m := atoiYear(v[5:7])
	d := atoiYear(v[8:10])
	if y == 0 || m == 0 || d == 0 {
		return time.Time{}
	}
	return time.Date(y, time.Month(m), d, 0, 0, 0, 0, time.UTC)
}

// excelDateOrNil is excelDate with the honest-blank contract (nil for
// missing values; a zero time stays nil).
func excelDateOrNil(value string) any {
	if value == "" {
		return nil
	}
	t := excelDate(value)
	if t.IsZero() {
		return nil
	}
	return t
}

func atoiYear(s string) int {
	n := 0
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return n
		}
		n = n*10 + int(s[i]-'0')
	}
	return n
}

// dateKeyOf is the sort key of a date cell (UTC-exact, nil-safe).
func dateKeyOf(value any) string {
	if t, ok := value.(time.Time); ok && !t.IsZero() {
		return t.Format("2006-01-02")
	}
	return "9999-99-99"
}

// byDateThenDocument orders register rows: business date, then document no.
func byDateThenDocument(aDate, bDate any, aDoc, bDoc string) bool {
	ka, kb := dateKeyOf(aDate), dateKeyOf(bDate)
	if ka != kb {
		return ka < kb
	}
	return aDoc < bDoc
}

// itemNameOf is the readable device name ("brand model"), honest fallbacks.
func itemNameOf(brand, model string) string {
	name := strings.TrimSpace(brand + " " + model)
	if name == "" {
		return "\u2014"
	}
	return name
}

// ramRomLabel is the human RAM/Storage label.
func ramRomLabel(value *string) string {
	if value == nil {
		return "\u2014"
	}
	if strings.TrimSpace(*value) == "" {
		return "\u2014"
	}
	return *value
}

// trimmedOrDash: trimmed value or the honest dash.
func trimmedOrDash(value *string) string {
	if value == nil {
		return "\u2014"
	}
	if strings.TrimSpace(*value) == "" {
		return "\u2014"
	}
	return *value
}

// ── The semantics notes (verbatim from the reference) ────────────────────────

const saleExclusionNote = "Cancelled invoices are excluded from this register and its totals; their retained payments and the compensating cancellation entries appear in the Money Register."

const purchaseExclusionNote = "Cancelled bills and internal trade-in acquisition and recovery bills are excluded \u2014 no money moves for those acquisitions."

const positionNote = "Outstanding balances are the CURRENT position across ALL financial years as of the generation date (old unpaid invoices stay collectible until settled); the reporting period does not change them."

const inventoryAsOfNote = "The As of date marks when this snapshot was taken. Devices are canonical physical records that persist across financial-year boundaries; the snapshot lists the selected scope with each device\u2019s acquisition year and current status."

const acquisitionNote = "Acquisition dates are each device\u2019s own acquisition timestamp (one canonical record per physical device \u2014 never double-counted). An item acquired in the period may already have been sold \u2014 its current status is shown."

const moneyInternalNote = "Totals cover business movements only. Internal account transfers and opening-balance entries are listed for completeness but are not business-wide receipts or payments."

const moneyReversalNote = "Cancellation Reversal rows refund the retained payments of cancelled sales, so a cancelled sale\u2019s retained payment and its reversal net to zero."

func orDash(v string) string {
	if strings.TrimSpace(v) == "" {
		return "\u2014"
	}
	return v
}

// sourceLabel is the human source label.
func sourceLabel(source string) string {
	if source == "trade_in" {
		return "Trade-In"
	}
	return "Purchase"
}

// statusLabel is the human status label.
func statusLabel(status string) string {
	if status == "in_stock" {
		return "In Stock"
	}
	return "Sold"
}

// ── Report assembly (the per-report builders; the renderer receives
// already-correct datasets and performs NO business calculations) ──────

// ReportBuildInputs carries one export's resolved context.
type ReportBuildInputs struct {
	Store       StoreBranding
	FY          *analytics.FinancialYearLite
	Period      analytics.Period
	Today       string
	GeneratedAt string
}

// reportMeta builds the shared masthead.
func reportMeta(in ReportBuildInputs) ReportMeta {
	generatedAt := in.GeneratedAt
	today := in.Today
	if generatedAt == "" {
		generatedAt = nowISOString()
	}
	if today == "" {
		today = generatedAt[0:10]
	}
	return ReportMeta{
		StoreName:    trimmedPtr(in.Store.Name),
		StoreAddress: trimmedPtr(in.Store.Address),
		StorePhone:   trimmedPtr(in.Store.Phone),
		FYLabel:      analytics.FYLabel(in.FY),
		PeriodLabel:  analytics.PeriodLabel(in.Period),
		From:         in.Period.From,
		To:           in.Period.To,
		GeneratedAt:  generatedAt,
	}
}

func newDataset(id ReportID, sheets []ReportSheet) ReportDataset {
	info, _ := ReportInfoOf(id)
	return ReportDataset{ID: id, Title: info.Title, Sheets: sheets}
}

// ── Business Summary (aggregate report — the analytics query layer) ──

// BusinessSummaryData is the loaded aggregate + position data.
type BusinessSummaryData struct {
	Sales     analytics.SalesMetrics
	Purchases analytics.PurchasesMetrics
	Money     analytics.MoneyMetrics
	Positions analytics.Positions
}

func buildBusinessSummary(d BusinessSummaryData, in ReportBuildInputs) ReportDataset {
	return newDataset(BusinessSummary, []ReportSheet{{
		Name: "Summary",
		Blocks: []any{
			&SummaryBlock{
				Title: "Period Activity",
				Rows: []SummaryEntry{
					{Label: "Sales Value", Value: d.Sales.TotalSales, Type: ColMoney},
					{Label: "Purchase Value", Value: d.Purchases.TotalPurchases, Type: ColMoney},
					{Label: "Payments Received", Value: d.Money.MoneyIn, Type: ColMoney},
					{Label: "Payments Made", Value: d.Money.MoneyOut, Type: ColMoney},
					{Label: "Sales Invoices", Value: d.Sales.InvoiceCount, Type: ColInt},
					{Label: "Purchase Bills", Value: d.Purchases.BillCount, Type: ColInt},
				},
				Notes: []string{
					"Sales Value and Purchase Value cover documents dated within the selected period; Payments Received and Payments Made cover payment movements dated within the period.",
					purchaseExclusionNote,
				},
			},
			&SummaryBlock{
				Title: "Current Position",
				Rows: []SummaryEntry{
					{Label: "Customer Outstanding", Value: d.Positions.Receivables, Type: ColMoney},
					{Label: "Supplier Outstanding", Value: d.Positions.Payables, Type: ColMoney},
				},
				Notes: []string{positionNote},
			},
			&SummaryBlock{
				Title: "Current Inventory Summary",
				Rows: []SummaryEntry{
					{Label: "In-stock inventory records", Value: d.Positions.InventoryUnits, Type: ColInt},
					{Label: "Recorded acquisition cost of in-stock inventory", Value: d.Positions.InventoryValue, Type: ColMoney},
				},
				Notes: []string{
					"Inventory counts are record counts \u2014 one record per device; no quantities are reported.",
					inventoryAsOfNote,
				},
			},
		},
	}})
}

// ── Sales Register (detail report — direct period-filtered reads) ────

func buildSalesRegister(d *SalesRegisterData, in ReportBuildInputs) ReportDataset {
	registerRows := make([]ReportRow, 0, len(d.RegisterRows))
	for _, r := range d.RegisterRows {
		registerRows = append(registerRows, ReportRow{
			"date":       excelDateOrNil(r.Date),
			"billNumber": r.BillNumber,
			"itemName":   r.ItemName,
			"customer":   r.Customer,
			"total":      r.Total,
			"received":   r.Received,
			"balance":    r.Balance,
			"status":     r.Status,
		})
	}
	sort.SliceStable(registerRows, func(i, j int) bool {
		return byDateThenDocument(registerRows[i]["date"], registerRows[j]["date"],
			registerRows[i]["billNumber"].(string), registerRows[j]["billNumber"].(string))
	})

	itemRows := make([]ReportRow, 0, len(d.ItemRows))
	for _, r := range d.ItemRows {
		itemRows = append(itemRows, ReportRow{
			"billNumber": r.BillNumber,
			"itemName":   r.ItemName,
			"imei":       r.Imei,
			"ramRom":     r.RamRom,
			"color":      r.Color,
			"saleValue":  r.SaleValue,
		})
	}
	sort.SliceStable(itemRows, func(i, j int) bool {
		a, b := itemRows[i], itemRows[j]
		if a["billNumber"].(string) != b["billNumber"].(string) {
			return a["billNumber"].(string) < b["billNumber"].(string)
		}
		return a["itemName"].(string) < b["itemName"].(string)
	})

	return newDataset(SalesRegister, []ReportSheet{
		{
			Name: "Sales Register",
			Blocks: []any{&TableBlock{
				Columns: []ColumnDef{
					{Key: "date", Header: "Date", Width: 12, Type: ColDate},
					{Key: "billNumber", Header: "Invoice No.", Width: 19, Type: ColText},
					{Key: "itemName", Header: "Item Name", Width: 38, Type: ColText},
					{Key: "customer", Header: "Customer", Width: 20, Type: ColText},
					{Key: "total", Header: "Total Amount", Width: 14, Type: ColMoney, Align: "right", Total: true},
					{Key: "received", Header: "Received", Width: 13, Type: ColMoney, Align: "right", Total: true},
					{Key: "balance", Header: "Balance", Width: 13, Type: ColMoney, Align: "right", Total: true},
					{Key: "status", Header: "Status", Width: 10, Type: ColStatus, Align: "center"},
				},
				Rows:        registerRows,
				TotalsLabel: "Total",
				Notes:       []string{saleExclusionNote},
			}},
		},
		{
			Name: "Sale Items",
			Blocks: []any{&TableBlock{
				Columns: []ColumnDef{
					{Key: "billNumber", Header: "Invoice No.", Width: 19, Type: ColText},
					{Key: "itemName", Header: "Item Name", Width: 32, Type: ColText},
					{Key: "imei", Header: "IMEI", Width: 18, Type: ColText},
					{Key: "ramRom", Header: "RAM/Storage", Width: 13, Type: ColText, Align: "center"},
					{Key: "color", Header: "Color", Width: 14, Type: ColText},
					{Key: "saleValue", Header: "Sale Value", Width: 14, Type: ColMoney, Align: "right", Total: true},
				},
				Rows:        itemRows,
				TotalsLabel: "Total Item Value",
				Notes: []string{
					"Each row is one device sold. Sale Value is the item-level amount; invoice-level totals appear exactly once on the Sales Register sheet.",
					saleExclusionNote,
				},
			}},
		},
	})
}

// ── Money Register (detail report — the authoritative ledger) ────────

func buildMoneyRegister(d *MoneyRegisterData, in ReportBuildInputs) ReportDataset {
	rows := make([]ReportRow, 0, len(d.Rows))
	for _, r := range d.Rows {
		var moneyIn, moneyOut any
		if r.MoneyIn != nil {
			moneyIn = *r.MoneyIn
		}
		if r.MoneyOut != nil {
			moneyOut = *r.MoneyOut
		}
		rows = append(rows, ReportRow{
			"date":            excelDateOrNil(r.Date),
			"transactionType": r.TransactionType,
			"party":           r.Party,
			"referenceNo":     r.ReferenceNo,
			"relatedBill":     r.RelatedBill,
			"account":         r.Account,
			"paymentMode":     r.PaymentMode,
			"moneyIn":         moneyIn,
			"moneyOut":        moneyOut,
			"internal":        map[bool]int{true: 1, false: 0}[r.Internal],
		})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		a, b := rows[i], rows[j]
		ka, kb := dateKeyOf(a["date"]), dateKeyOf(b["date"])
		if ka != kb {
			return ka < kb
		}
		if a["transactionType"].(string) != b["transactionType"].(string) {
			return a["transactionType"].(string) < b["transactionType"].(string)
		}
		return a["relatedBill"].(string) < b["relatedBill"].(string)
	})

	return newDataset(MoneyRegister, []ReportSheet{{
		Name: "Money Register",
		Blocks: []any{
			&TableBlock{
				Columns: []ColumnDef{
					{Key: "date", Header: "Date", Width: 12, Type: ColDate},
					{Key: "transactionType", Header: "Transaction Type", Width: 20, Type: ColText},
					{Key: "party", Header: "Party", Width: 20, Type: ColText},
					{Key: "referenceNo", Header: "Reference No.", Width: 26, Type: ColText},
					{Key: "relatedBill", Header: "Related Bill", Width: 19, Type: ColText},
					{Key: "account", Header: "Account", Width: 20, Type: ColText},
					{Key: "paymentMode", Header: "Payment Mode", Width: 14, Type: ColText},
					{Key: "moneyIn", Header: "Money In", Width: 14, Type: ColMoney, Align: "right", Total: true},
					{Key: "moneyOut", Header: "Money Out", Width: 14, Type: ColMoney, Align: "right", Total: true},
				},
				Rows:           rows,
				TotalsLabel:    "Total (business movements)",
				InternalRowKey: "internal",
				Notes:          []string{moneyInternalNote, moneyReversalNote},
			},
			&SummaryBlock{
				Title: "Period Totals",
				Rows: []SummaryEntry{
					{Label: "Money In (business movements)", Value: d.BusinessIn, Type: ColMoney},
					{Label: "Money Out (business movements)", Value: d.BusinessOut, Type: ColMoney},
					{Label: "Net Movement", Value: d.BusinessIn - d.BusinessOut, Type: ColMoney},
				},
				Notes: []string{"Virtual trade-in credits never appear here \u2014 no account movement exists for them."},
			},
		},
	}})
}

// ── Inventory (Snapshot + Acquisitions — detail reports) ─────────────

var inventoryColumns = []ColumnDef{
	{Key: "brand", Header: "Brand", Width: 13, Type: ColText},
	{Key: "model", Header: "Model", Width: 22, Type: ColText},
	{Key: "imei", Header: "IMEI", Width: 18, Type: ColText},
	{Key: "ramRom", Header: "RAM/Storage", Width: 13, Type: ColText, Align: "center"},
	{Key: "color", Header: "Color", Width: 14, Type: ColText},
	{Key: "acquired", Header: "Acquisition Date", Width: 16, Type: ColDate},
	{Key: "cost", Header: "Acquisition Cost", Width: 15, Type: ColMoney, Align: "right", Total: true},
	{Key: "source", Header: "Source", Width: 11, Type: ColText, Align: "center"},
	{Key: "status", Header: "Current Status", Width: 14, Type: ColStatus, Align: "center"},
	{Key: "saleBill", Header: "Sale Invoice No.", Width: 19, Type: ColText},
	{Key: "saleDate", Header: "Sale Date", Width: 12, Type: ColDate},
}

func inventoryRows(d *InventoryData) []ReportRow {
	rows := make([]ReportRow, 0, len(d.Rows))
	for _, i := range d.Rows {
		var saleDate any
		if i.SaleDate != "" {
			saleDate = excelDateOrNil(i.SaleDate)
		}
		rows = append(rows, ReportRow{
			"brand":    orDash(i.Brand),
			"model":    orDash(i.Model),
			"imei":     trimmedOrDash(&i.Imei),
			"ramRom":   ramRomLabel(&i.RamRom),
			"color":    trimmedOrDash(&i.Color),
			"acquired": excelDateOrNil(i.Acquired),
			"cost":     i.Cost,
			"source":   sourceLabel(i.Source),
			"status":   statusLabel(i.Status),
			"saleBill": i.SaleBill,
			"saleDate": saleDate,
		})
	}
	sort.SliceStable(rows, func(i, j int) bool {
		ka, kb := dateKeyOf(rows[i]["acquired"]), dateKeyOf(rows[j]["acquired"])
		if ka != kb {
			return ka < kb
		}
		return rows[i]["brand"].(string)+" "+rows[i]["model"].(string) <
			rows[j]["brand"].(string)+" "+rows[j]["model"].(string)
	})
	return rows
}

func buildInventorySnapshot(d *InventoryData, in ReportBuildInputs) ReportDataset {
	rows := inventoryRows(d)
	dataset := newDataset(InventorySnapshot, []ReportSheet{{
		Name: "Inventory Register",
		Blocks: []any{
			&TableBlock{
				Columns:     inventoryColumns,
				Rows:        rows,
				TotalsLabel: "Total Acquisition Cost (all records)",
				Notes: []string{
					"Each row is one inventory record \u2014 no quantities are reported.",
					inventoryAsOfNote,
				},
			},
			&SummaryBlock{
				Title: "Current Inventory Valuation",
				Rows: []SummaryEntry{
					{Label: "In-stock inventory records", Value: d.InStockUnits, Type: ColInt},
					{Label: "Recorded acquisition cost of in-stock inventory", Value: d.InStockCost, Type: ColMoney},
				},
				Notes: []string{
					"The valuation is the recorded acquisition cost of in-stock records \u2014 it is not a market value, selling value or profit measure.",
				},
			},
		},
	}})
	dataset.AsOf = in.Today
	return dataset
}

func buildInventoryAcquisitions(d *InventoryData, in ReportBuildInputs) ReportDataset {
	rows := inventoryRows(d)

	totalCost := 0.0
	inStock, sold := 0, 0
	for _, r := range rows {
		if v, ok := r["cost"].(float64); ok {
			totalCost += v
		}
		if r["status"] == "In Stock" {
			inStock++
		} else if r["status"] == "Sold" {
			sold++
		}
	}

	return newDataset(InventoryAcquisitions, []ReportSheet{{
		Name: "Inventory Acquisitions",
		Blocks: []any{
			&TableBlock{
				Columns:     inventoryColumns,
				Rows:        rows,
				TotalsLabel: "Total Acquisition Cost",
				Notes:       []string{acquisitionNote},
			},
			&SummaryBlock{
				Title: "Acquisitions in Period",
				Rows: []SummaryEntry{
					{Label: "Acquired records", Value: len(rows), Type: ColInt},
					{Label: "Still in stock", Value: inStock, Type: ColInt},
					{Label: "Already sold", Value: sold, Type: ColInt},
					{Label: "Recorded acquisition cost", Value: totalCost, Type: ColMoney},
				},
				Notes: []string{"Counts are record counts \u2014 one record per device; no quantities are reported."},
			},
		},
	}})
}

// ── Purchase Register (detail report — real bills only) ──────────────

func buildPurchaseRegister(d *PurchaseRegisterData, in ReportBuildInputs) ReportDataset {
	registerRows := make([]ReportRow, 0, len(d.RegisterRows))
	for _, r := range d.RegisterRows {
		registerRows = append(registerRows, ReportRow{
			"date":       excelDateOrNil(r.Date),
			"billNumber": r.BillNumber,
			"itemName":   r.ItemName,
			"supplier":   r.Supplier,
			"total":      r.Total,
			"paid":       r.Paid,
			"balance":    r.Balance,
			"status":     r.Status,
		})
	}
	sort.SliceStable(registerRows, func(i, j int) bool {
		return byDateThenDocument(registerRows[i]["date"], registerRows[j]["date"],
			registerRows[i]["billNumber"].(string), registerRows[j]["billNumber"].(string))
	})

	itemRows := make([]ReportRow, 0, len(d.ItemRows))
	for _, r := range d.ItemRows {
		var cost any
		if r.Cost != nil {
			cost = *r.Cost
		}
		itemRows = append(itemRows, ReportRow{
			"billNumber": r.BillNumber,
			"itemName":   r.ItemName,
			"imei":       r.Imei,
			"ramRom":     r.RamRom,
			"color":      r.Color,
			"cost":       cost,
		})
	}
	sort.SliceStable(itemRows, func(i, j int) bool {
		a, b := itemRows[i], itemRows[j]
		if a["billNumber"].(string) != b["billNumber"].(string) {
			return a["billNumber"].(string) < b["billNumber"].(string)
		}
		return a["itemName"].(string) < b["itemName"].(string)
	})

	return newDataset(PurchaseRegister, []ReportSheet{
		{
			Name: "Purchase Register",
			Blocks: []any{&TableBlock{
				Columns: []ColumnDef{
					{Key: "date", Header: "Date", Width: 12, Type: ColDate},
					{Key: "billNumber", Header: "Purchase Bill No.", Width: 21, Type: ColText},
					{Key: "itemName", Header: "Item Name", Width: 38, Type: ColText},
					{Key: "supplier", Header: "Supplier", Width: 20, Type: ColText},
					{Key: "total", Header: "Total Amount", Width: 14, Type: ColMoney, Align: "right", Total: true},
					{Key: "paid", Header: "Paid", Width: 13, Type: ColMoney, Align: "right", Total: true},
					{Key: "balance", Header: "Balance", Width: 13, Type: ColMoney, Align: "right", Total: true},
					{Key: "status", Header: "Status", Width: 10, Type: ColStatus, Align: "center"},
				},
				Rows:        registerRows,
				TotalsLabel: "Total",
				Notes:       []string{purchaseExclusionNote},
			}},
		},
		{
			Name: "Purchase Items",
			Blocks: []any{&TableBlock{
				Columns: []ColumnDef{
					{Key: "billNumber", Header: "Purchase Bill No.", Width: 21, Type: ColText},
					{Key: "itemName", Header: "Item Name", Width: 32, Type: ColText},
					{Key: "imei", Header: "IMEI", Width: 18, Type: ColText},
					{Key: "ramRom", Header: "RAM/Storage", Width: 13, Type: ColText, Align: "center"},
					{Key: "color", Header: "Color", Width: 14, Type: ColText},
					{Key: "cost", Header: "Acquisition Cost", Width: 15, Type: ColMoney, Align: "right", Total: true},
				},
				Rows:        itemRows,
				TotalsLabel: "Total Item Cost",
				Notes: []string{
					"Each row is one acquired device. Acquisition Cost is the item-level cost; bill-level totals appear exactly once on the Purchase Register sheet.",
					purchaseExclusionNote,
				},
			}},
		},
	})
}

// trimmedPtr trims a string pointer; empty becomes nil.
func trimmedPtr(v *string) *string {
	if v == nil {
		return nil
	}
	t := strings.TrimSpace(*v)
	if t == "" {
		return nil
	}
	return &t
}
