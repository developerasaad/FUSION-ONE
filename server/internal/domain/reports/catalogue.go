// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package reports owns the Excel report cluster: the catalogue, the export
// period model, the dataset assembly, the shared workbook renderer, the
// filename convention, and the export endpoints. Ported one-for-one from
// the reference features/reports/** — the same catalogue, the same
// column orders/widths, the same notes, the same exclusion semantics.
package reports

// ReportID identifies one catalogue report.
type ReportID string

const (
	BusinessSummary       ReportID = "business-summary"
	SalesRegister         ReportID = "sales-register"
	MoneyRegister         ReportID = "money-register"
	InventorySnapshot     ReportID = "inventory-snapshot"
	InventoryAcquisitions ReportID = "inventory-acquisitions"
	PurchaseRegister      ReportID = "purchase-register"
)

// DateKind: 'period' reports are dated by a range; 'as-of' by a snapshot day.
type DateKind string

const (
	DateKindPeriod DateKind = "period"
	DateKindAsOf   DateKind = "as-of"
)

// ReportInfo is one catalogue entry: identity, naming and date semantics.
type ReportInfo struct {
	ID           ReportID
	Title        string
	FilenameSlug string
	DateKind     DateKind
}

// Catalogue is the complete report catalogue, in tab order.
var Catalogue = []ReportInfo{
	{BusinessSummary, "Business Summary", "Business_Summary", DateKindPeriod},
	{SalesRegister, "Sales Register", "Sales_Register", DateKindPeriod},
	{MoneyRegister, "Money Register", "Money_Register", DateKindPeriod},
	{InventorySnapshot, "Current Inventory Snapshot", "Inventory_Snapshot", DateKindAsOf},
	{InventoryAcquisitions, "Inventory Acquisitions", "Inventory_Acquisitions", DateKindPeriod},
	{PurchaseRegister, "Purchase Register", "Purchase_Register", DateKindPeriod},
}

var catalogueByID = map[ReportID]ReportInfo{
	BusinessSummary:       Catalogue[0],
	SalesRegister:         Catalogue[1],
	MoneyRegister:         Catalogue[2],
	InventorySnapshot:     Catalogue[3],
	InventoryAcquisitions: Catalogue[4],
	PurchaseRegister:      Catalogue[5],
}

// ReportInfoOf looks a report up by id.
func ReportInfoOf(id ReportID) (ReportInfo, bool) {
	info, ok := catalogueByID[id]
	return info, ok
}
