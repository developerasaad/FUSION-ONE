// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package documents renders the FUSION ONE business documents (invoices,
// payment receipts, payment statements) — the Prestige design ported from
// the reference renderer with pixel-level fidelity.
package documents

// InvoiceType is the invoice flavor: a sale, a purchase bill, or a proforma
// quotation.
type InvoiceType string

const (
	InvoiceSale     InvoiceType = "sale"
	InvoicePurchase InvoiceType = "purchase"
	InvoiceProforma InvoiceType = "proforma"
)

// PaymentDirection is the money direction of a receipt or statement.
type PaymentDirection string

const (
	PaymentIn  PaymentDirection = "in"
	PaymentOut PaymentDirection = "out"
)

// Store is the store's branding/contact snapshot used by every document.
// The json tags are the canonical snapshot's store block (version input +
// decode target) — render-affecting store facts only.
type Store struct {
	Name         *string `json:"name"`
	Address      *string `json:"address"`
	Phone        *string `json:"phone"`
	Email        *string `json:"email"`
	Website      *string `json:"website"`
	GSTIN        *string `json:"gstin"`
	LogoURL      *string `json:"logo_url"`
	SignatureURL *string `json:"signature_url"`
	LogoKey      *string `json:"logo_key"`
	SignatureKey *string `json:"signature_key"`
}

// Party is the counterparty embed (customer or supplier) — the party facts
// used in document output.
type Party struct {
	Name    *string `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

// LineItem is one invoice line — either an inventory-backed device quote or
// a free-text description.
type LineItem struct {
	Brand       *string
	Model       *string
	IMEI        *string
	RAMROM      *string
	Color       *string
	Price       *float64
	Description *string
	Qty         *int
	Rate        *float64
	Discount    *float64
	Value       *float64
}

// TradeIn is one trade-in line (inventory-backed on sales, free text on
// proformas).
type TradeIn struct {
	Brand       *string
	Model       *string
	IMEI        *string
	CreditValue *float64
	MRP         *float64
	Description *string
	Qty         *int
	Rate        *float64
	Value       *float64
}

// InvoiceData is the canonical invoice composition the renderer consumes.
type InvoiceData struct {
	Type               InvoiceType
	Store              *Store
	BillNumber         string
	Date               string
	Party              *Party
	Items              []LineItem
	Subtotal           float64
	ItemDiscount       *float64
	AdditionalDiscount *float64
	Discount           *float64
	TradeInCredit      *float64
	FinalTotal         float64
	Paid               float64
	Due                float64
	TradeIns           []TradeIn
}

// ReceiptData is the canonical payment-receipt composition — the receipt
// represents the payment that actually occurred; invoice figures are
// contextual reference only.
type ReceiptData struct {
	Direction     PaymentDirection
	Store         *Store
	ReceiptNumber string
	Date          string
	Party         *Party
	Amount        float64
	PaymentMode   *string
	BankAccount   *string
	InvoiceNumber *string
	InvoiceDate   *string
	InvoiceTotal  *float64
	InvoicePaid   *float64
	InvoiceDue    *float64
}

// StatementPaymentEntry is one row of a statement's payment history.
type StatementPaymentEntry struct {
	Date        string  `json:"date"`
	Amount      float64 `json:"amount"`
	PaymentMode *string `json:"payment_mode"`
}

// StatementData is the canonical payment-statement composition — the full
// payment history of one invoice/bill with authoritative aggregates.
type StatementData struct {
	Direction       PaymentDirection
	Store           *Store
	StatementNumber string
	Date            string
	Party           *Party
	InvoiceNumber   *string
	InvoiceDate     *string
	InvoiceTotal    *float64
	Payments        []StatementPaymentEntry
	TotalPaid       *float64
	BalanceDue      *float64
}

// DocumentKind identifies which document a prepared asset is.
type DocumentKind string

const (
	KindInvoice   DocumentKind = "invoice"
	KindReceipt   DocumentKind = "receipt"
	KindStatement DocumentKind = "statement"
)

// PreparedDocument is the standardized output every document renders into
// (the messaging runtime's send-time media contract). Version is the
// canonical document version the artifact was rendered under — identical
// bytes are guaranteed only within one version.
type PreparedDocument struct {
	PDF      []byte
	FileName string
	MimeType string
	Version  string

	// BrandingDegraded marks an artifact rendered while a CONFIGURED
	// branding asset temporarily failed to load (fail-soft, imageless).
	// Degraded artifacts are never stored in the server PDF cache and are
	// never canonical: the HTTP layer signals them so clients do not
	// durable-cache them under the canonical version.
	BrandingDegraded bool
}
