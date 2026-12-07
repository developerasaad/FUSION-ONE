// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package analytics owns the analytics cluster: the FY-scoped fold (the one
// business dataset every metric surface derives from), the pure metric
// layer, the cross-FY outstanding and frozen-closing position datasets,
// and the dashboard derivation. The semantics are ported one-for-one from
// the reference product's calculation layer (features/analytics +
// features/dashboard): the same queries, the same folds, the same
// ordering, the same rounding — so the Go surfaces and the reference
// agree by construction. (The operational attention feed is the alerts
// domain — server/internal/domain/alerts — since migration 0067.)
package analytics

// ── Period model (features/analytics/types.ts + period.ts) ──────────────────

// DateRange is a resolved, FY-clamped inclusive business date range.
type DateRange struct {
	From string `json:"from"`
	To   string `json:"to"`
}

// PeriodPreset records HOW an analytics range was chosen.
type PeriodPreset string

const (
	PresetFY      PeriodPreset = "fy"
	PresetMonth   PeriodPreset = "month"
	PresetQuarter PeriodPreset = "quarter"
	PresetCustom  PeriodPreset = "custom"
)

// Period is the shared Analytics filter model: the preset plus the
// authoritative resolved bounds (already clamped into the selected FY).
type Period struct {
	Preset PeriodPreset `json:"preset"`
	DateRange
}

// ── Financial-year lite (detector + position input) ─────────────────────────

// ── The frozen closing record (closed-year positions) ────────────────────────

// ClosingHeader is the frozen closing-record header of a closed year.
type ClosingHeader struct {
	ID                    string  `json:"id"`
	FinancialYearID       string  `json:"financial_year_id"`
	ClosedAt              string  `json:"closed_at"`
	ClosedBy              *string `json:"closed_by"`
	TotalReceivables      float64 `json:"total_receivables"`
	TotalPayables         float64 `json:"total_payables"`
	ClosingInventoryCount int     `json:"closing_inventory_count"`
	ClosingInventoryValue float64 `json:"closing_inventory_value"`
	BlockingErrorCount    int     `json:"blocking_error_count"`
	WarningCount          int     `json:"warning_count"`
	InfoCount             int     `json:"info_count"`
	SaleCounter           int     `json:"sale_counter"`
	PurchaseCounter       int     `json:"purchase_counter"`
	ProformaCounter       int     `json:"proforma_counter"`
	Synthesized           bool    `json:"synthesized"`
}

// ClosingAccountBalance is one frozen per-account closing balance.
type ClosingAccountBalance struct {
	BankAccountID string  `json:"bank_account_id"`
	Balance       float64 `json:"balance"`
}

// ClosingReceivableRow is one frozen receivable at the closing boundary.
type ClosingReceivableRow struct {
	SaleID     string  `json:"sale_id"`
	PartyID    string  `json:"party_id"`
	BillNumber string  `json:"bill_number"`
	SaleDate   string  `json:"sale_date"`
	Amount     float64 `json:"amount"`
}

// ClosingPayableRow is one frozen payable at the closing boundary.
type ClosingPayableRow struct {
	PurchaseID   string  `json:"purchase_id"`
	PartyID      string  `json:"party_id"`
	BillNumber   string  `json:"bill_number"`
	PurchaseDate string  `json:"purchase_date"`
	Amount       float64 `json:"amount"`
}

// ClosingInventoryRow is one frozen inventory position row.
type ClosingInventoryRow struct {
	InventoryItemID string  `json:"inventory_item_id"`
	Brand           string  `json:"brand"`
	Model           string  `json:"model"`
	IMEI            string  `json:"imei"`
	RAMROM          *string `json:"ram_rom"`
	Color           *string `json:"color"`
	PurchasePrice   float64 `json:"purchase_price"`
	SnapshotValue   float64 `json:"snapshot_value"`
	Source          string  `json:"source"`
	Status          string  `json:"status"`
	AcquisitionFYID *string `json:"acquisition_fy_id"`
}

// ClosingSnapshot is the frozen closing record of one financial year.
type ClosingSnapshot struct {
	Header          ClosingHeader           `json:"header"`
	AccountBalances []ClosingAccountBalance `json:"accountBalances"`
	Receivables     []ClosingReceivableRow  `json:"receivables"`
	Payables        []ClosingPayableRow     `json:"payables"`
	Inventory       []ClosingInventoryRow   `json:"inventory"`
}

// Positions are the as-at position figures (service.go).

// FinancialYearLite is the FY subset the workspace, positions and notice
// detectors consume.
type FinancialYearLite struct {
	ID        string `json:"id"`
	StartDate string `json:"start_date"`
	EndDate   string `json:"end_date"`
	Status    string `json:"status"` // open | closed | upcoming
}
