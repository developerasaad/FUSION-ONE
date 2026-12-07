// Copyright (c) 2026 developerasaad
// All rights reserved.

// Document composition loading — the canonical document snapshots every
// document endpoint and messaging composer consumes (P5/Phase 3a): ONE
// consolidated round trip per composition (see snapshot.go), issuing the
// backend-owned canonical document version. The row shapes are the JSON
// decode targets of the snapshot statements — the same values the previous
// per-table PostgREST-compatible scans produced, feeding the same builders,
// so the rendered output is unchanged.
package documents

import (
	"context"
	"log/slog"
	"regexp"
	"time"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/brandingcache"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

// Service implements the documents domain: composition loads + rendering.
type Service struct {
	pool   *database.Pool
	now    func() string // statement composition date (UTC YYYY-MM-DD)
	log    *slog.Logger
	pdfs   *pdfRenderer          // bounded generated-PDF cache + single-flight (Phase 3b)
	assets *brandingcache.Assets // branding image cache (immutable identities, singleflight, backoff)
}

// NewService creates the documents service. A nil logger falls back to
// the default slog logger (matching the messaging domain's convention);
// a nil branding cache yields an isolated default instance (tests).
func NewService(pool *database.Pool, log *slog.Logger, assets *brandingcache.Assets) *Service {
	if log == nil {
		log = slog.Default()
	}
	if assets == nil {
		assets = brandingcache.NewAssets(nil, objectstorage.Location{}, brandingcache.Options{})
	}
	return &Service{pool: pool, now: func() string { return time.Now().UTC().Format("2006-01-02") }, log: log, pdfs: newPdfRenderer(), assets: assets}
}

// ── Composition row shapes (the snapshot JSON decode targets; the same
// values the previous per-table scans produced) ─────────────────────────

// inventoryEmbed is the device identity resolved through the inventory
// relationship (the single source of truth).
type inventoryEmbed struct {
	Brand            *string  `json:"brand"`
	Model            *string  `json:"model"`
	IMEI             *string  `json:"imei"`
	RAMROM           *string  `json:"ram_rom"`
	Color            *string  `json:"color"`
	BaseSellingPrice *float64 `json:"base_selling_price"`
	PurchasePrice    *float64 `json:"purchase_price"`
}

type saleRow struct {
	BillNumber    string  `json:"bill_number"`
	Date          string  `json:"date"`
	Discount      float64 `json:"discount"`
	TradeInCredit float64 `json:"trade_in_credit"`
	FinalTotal    float64 `json:"final_total"`
	Paid          float64 `json:"paid"`
	Due           float64 `json:"due"`
	Party         *Party  `json:"party"`
}

type saleItemRow struct {
	SoldPrice float64         `json:"sold_price"`
	Inventory *inventoryEmbed `json:"inventory"`
}

type tradeInRow struct {
	CreditValue float64         `json:"credit_value"`
	MRP         *float64        `json:"mrp"`
	Inventory   *inventoryEmbed `json:"inventory"`
}

type purchaseRow struct {
	BillNumber string  `json:"bill_number"`
	Date       string  `json:"date"`
	Total      float64 `json:"total"`
	Paid       float64 `json:"paid"`
	Due        float64 `json:"due"`
	Party      *Party  `json:"party"`
}

type purchaseItemRow struct {
	ItemCost  float64         `json:"item_cost"`
	Inventory *inventoryEmbed `json:"inventory"`
}

type proformaRow struct {
	BillNumber    string  `json:"bill_number"`
	Date          string  `json:"date"`
	Total         float64 `json:"total"`
	Discount      float64 `json:"discount"`
	TradeInCredit float64 `json:"trade_in_credit"`
	FinalTotal    float64 `json:"final_total"`
	Party         *Party  `json:"party"`
}

type proformaItemRow struct {
	Description     *string         `json:"description"`
	Qty             int             `json:"qty"`
	Rate            float64         `json:"rate"`
	Discount        *float64        `json:"discount"`
	Value           float64         `json:"value"`
	InventoryItemID *string         `json:"inventory_item_id"`
	Inventory       *inventoryEmbed `json:"inventory"`
}

type proformaTradeInRow struct {
	Description *string `json:"description"`
	Qty         int     `json:"qty"`
	Rate        float64 `json:"rate"`
	Value       float64 `json:"value"`
}

type paymentRow struct {
	ID          string  `json:"id"`
	Amount      float64 `json:"amount"`
	Date        string  `json:"date"`
	SaleID      *string `json:"sale_id"`
	PurchaseID  *string `json:"purchase_id"`
	Party       *Party  `json:"party"`
	BankAccount *string `json:"bank_account"`
	PaymentMode *string `json:"payment_mode"`
}

// receiptInvoiceContext is the linked invoice of a receipt (context only).
type receiptInvoiceContext struct {
	BillNumber string   `json:"bill_number"`
	Date       string   `json:"date"`
	FinalTotal *float64 `json:"final_total"`
	Total      *float64 `json:"total"`
	Paid       float64  `json:"paid"`
	Due        float64  `json:"due"`
}

type statementInvoiceRow struct {
	ID         string  `json:"id"`
	BillNumber string  `json:"bill_number"`
	Date       string  `json:"date"`
	FinalTotal float64 `json:"final_total"`
	Total      float64 `json:"total"`
	Paid       float64 `json:"paid"`
	Due        float64 `json:"due"`
	Party      *Party  `json:"party"`
}

// ── Load entry points (HTTP render path) ───────────────────────────────────

// LoadSaleInvoice composes and renders a sale invoice document. A
// non-empty ifNoneMatch (the request's If-None-Match validator) that
// matches the CURRENT canonical version returns notModified=true with
// zero rendering — the version is resolved fresh from the snapshot.
func (s *Service) LoadSaleInvoice(ctx context.Context, saleID, ifNoneMatch string) (doc PreparedDocument, notModified bool, err error) {
	if !uuidPattern.MatchString(saleID) {
		return PreparedDocument{}, false, requestInvalid("id must be a valid sale id.")
	}
	t := newStageTimings("sale_invoice", saleID)
	ctx = withStageTimings(ctx, t)
	defer func() { t.finish(s.log, err) }()

	sale, items, tradeIns, store, version, err := s.loadSaleComposition(ctx, t, saleID)
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if ifNoneMatchMatches(ifNoneMatch, version) {
		t.setNotModified()
		return PreparedDocument{Version: version}, true, nil
	}
	modelStart := time.Now()
	data := buildSaleInvoiceData(sale, items, tradeIns, store)
	t.addModel(time.Since(modelStart))
	doc, cacheHit, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: "sale_invoice", id: saleID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareInvoiceDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if cacheHit {
		t.setCacheHit()
	}
	t.setPDFBytes(len(doc.PDF))
	return doc, false, nil
}

// LoadPurchaseInvoice composes and renders a purchase bill document
// (see LoadSaleInvoice for the ifNoneMatch revalidation contract).
func (s *Service) LoadPurchaseInvoice(ctx context.Context, purchaseID, ifNoneMatch string) (doc PreparedDocument, notModified bool, err error) {
	if !uuidPattern.MatchString(purchaseID) {
		return PreparedDocument{}, false, requestInvalid("id must be a valid purchase id.")
	}
	t := newStageTimings("purchase_bill", purchaseID)
	ctx = withStageTimings(ctx, t)
	defer func() { t.finish(s.log, err) }()

	purchase, items, store, version, err := s.loadPurchaseComposition(ctx, t, purchaseID)
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if ifNoneMatchMatches(ifNoneMatch, version) {
		t.setNotModified()
		return PreparedDocument{Version: version}, true, nil
	}
	modelStart := time.Now()
	data := buildPurchaseInvoiceData(purchase, items, store)
	t.addModel(time.Since(modelStart))
	doc, cacheHit, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: "purchase_bill", id: purchaseID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareInvoiceDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if cacheHit {
		t.setCacheHit()
	}
	t.setPDFBytes(len(doc.PDF))
	return doc, false, nil
}

// LoadProformaInvoice composes and renders a proforma quotation
// document (see LoadSaleInvoice for the ifNoneMatch contract).
func (s *Service) LoadProformaInvoice(ctx context.Context, proformaID, ifNoneMatch string) (doc PreparedDocument, notModified bool, err error) {
	if !uuidPattern.MatchString(proformaID) {
		return PreparedDocument{}, false, requestInvalid("id must be a valid proforma id.")
	}
	t := newStageTimings("proforma_quotation", proformaID)
	ctx = withStageTimings(ctx, t)
	defer func() { t.finish(s.log, err) }()

	proforma, items, tradeIns, store, version, err := s.loadProformaComposition(ctx, t, proformaID)
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if ifNoneMatchMatches(ifNoneMatch, version) {
		t.setNotModified()
		return PreparedDocument{Version: version}, true, nil
	}
	modelStart := time.Now()
	data := buildProformaInvoiceData(proforma, items, tradeIns, store)
	t.addModel(time.Since(modelStart))
	doc, cacheHit, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: "proforma_quotation", id: proformaID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareInvoiceDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if cacheHit {
		t.setCacheHit()
	}
	t.setPDFBytes(len(doc.PDF))
	return doc, false, nil
}

// LoadPaymentReceipt composes and renders a payment receipt document
// (see LoadSaleInvoice for the ifNoneMatch contract).
func (s *Service) LoadPaymentReceipt(ctx context.Context, paymentID string, direction PaymentDirection, ifNoneMatch string) (doc PreparedDocument, notModified bool, err error) {
	if !uuidPattern.MatchString(paymentID) {
		return PreparedDocument{}, false, requestInvalid("id must be a valid payment id.")
	}
	if direction != PaymentIn && direction != PaymentOut {
		return PreparedDocument{}, false, requestInvalid("direction must be 'in' or 'out'.")
	}
	kind := "payment_receipt_in"
	if direction == PaymentOut {
		kind = "payment_receipt_out"
	}
	t := newStageTimings(kind, paymentID)
	ctx = withStageTimings(ctx, t)
	defer func() { t.finish(s.log, err) }()

	payment, invoice, store, version, err := s.loadReceiptComposition(ctx, t, paymentID, direction)
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if ifNoneMatchMatches(ifNoneMatch, version) {
		t.setNotModified()
		return PreparedDocument{Version: version}, true, nil
	}
	modelStart := time.Now()
	data := buildPaymentReceiptData(direction, payment, invoice, store)
	t.addModel(time.Since(modelStart))
	doc, cacheHit, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: kind, id: paymentID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareReceiptDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if cacheHit {
		t.setCacheHit()
	}
	t.setPDFBytes(len(doc.PDF))
	return doc, false, nil
}

// LoadPaymentStatement composes and renders a payment statement
// document (see LoadSaleInvoice for the ifNoneMatch contract).
func (s *Service) LoadPaymentStatement(ctx context.Context, invoiceID string, direction PaymentDirection, ifNoneMatch string) (doc PreparedDocument, notModified bool, err error) {
	if !uuidPattern.MatchString(invoiceID) {
		return PreparedDocument{}, false, requestInvalid("id must be a valid invoice id.")
	}
	if direction != PaymentIn && direction != PaymentOut {
		return PreparedDocument{}, false, requestInvalid("direction must be 'in' or 'out'.")
	}
	kind := "payment_statement_in"
	if direction == PaymentOut {
		kind = "payment_statement_out"
	}
	t := newStageTimings(kind, invoiceID)
	ctx = withStageTimings(ctx, t)
	defer func() { t.finish(s.log, err) }()

	invoice, payments, store, today, version, err := s.loadStatementComposition(ctx, t, invoiceID, direction)
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if ifNoneMatchMatches(ifNoneMatch, version) {
		t.setNotModified()
		return PreparedDocument{Version: version}, true, nil
	}
	modelStart := time.Now()
	data := buildPaymentStatementData(direction, invoice, payments, store, today)
	t.addModel(time.Since(modelStart))
	doc, cacheHit, err := s.pdfs.render(ctx,
		pdfCacheKey{kind: kind, id: invoiceID, version: version},
		func(ctx context.Context) (PreparedDocument, error) {
			brand := loadBranding(ctx, data.Store, s.assets)
			d, rerr := prepareStatementDocument(ctx, &data, brand)
			if rerr != nil {
				return PreparedDocument{}, rerr
			}
			d.Version = version
			d.BrandingDegraded = brand.degraded
			return d, nil
		})
	if err != nil {
		return PreparedDocument{}, false, err
	}
	if cacheHit {
		t.setCacheHit()
	}
	t.setPDFBytes(len(doc.PDF))
	return doc, false, nil
}

// ── Canonical version resolution (no rendering) ─────────────────────────────

// SaleDocumentVersion resolves the CURRENT canonical version of one sale
// invoice document without rendering it (one snapshot round trip + digest).
// Returns a nil DocumentVersion — without error — when the document is not
// currently renderable (unknown id, store not configured); hard failures
// surface as errors. Detail responses express the nil case as document:null.
func (s *Service) SaleDocumentVersion(ctx context.Context, saleID string) (*DocumentVersion, error) {
	if !uuidPattern.MatchString(saleID) {
		return nil, requestInvalid("id must be a valid sale id.")
	}
	_, _, _, _, version, err := s.loadSaleComposition(ctx, nil, saleID)
	return versionOrNil(err, version)
}

// PurchaseDocumentVersion resolves the current version of a purchase bill.
func (s *Service) PurchaseDocumentVersion(ctx context.Context, purchaseID string) (*DocumentVersion, error) {
	if !uuidPattern.MatchString(purchaseID) {
		return nil, requestInvalid("id must be a valid purchase id.")
	}
	_, _, _, version, err := s.loadPurchaseComposition(ctx, nil, purchaseID)
	return versionOrNil(err, version)
}

// ProformaDocumentVersion resolves the current version of a proforma
// quotation.
func (s *Service) ProformaDocumentVersion(ctx context.Context, proformaID string) (*DocumentVersion, error) {
	if !uuidPattern.MatchString(proformaID) {
		return nil, requestInvalid("id must be a valid proforma id.")
	}
	_, _, _, _, version, err := s.loadProformaComposition(ctx, nil, proformaID)
	return versionOrNil(err, version)
}

// versionOrNil maps the composition outcome of a version resolution: not
// renderable (unknown document, store not configured) → (nil, nil); hard
// failures → (nil, err).
func versionOrNil(err error, version string) (*DocumentVersion, error) {
	if err != nil {
		if apperrors.Is(err, "INVOICE_NOT_FOUND") || apperrors.Is(err, "PAYMENT_NOT_FOUND") ||
			apperrors.Is(err, "STORE_NOT_CONFIGURED") {
			return nil, nil
		}
		return nil, err
	}
	if version == "" {
		return nil, nil
	}
	return &DocumentVersion{Version: version}, nil
}

// ── Helpers ────────────────────────────────────────────────────────────────

func invoiceNotFound() error {
	return apperrors.New("INVOICE_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This invoice does not exist.")
}

func paymentNotFound() error {
	return apperrors.New("PAYMENT_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This payment does not exist.")
}

// storeNotConfigured mirrors the previous loadStoreRow's missing-row error.
func storeNotConfigured() error {
	return apperrors.New("STORE_NOT_CONFIGURED", 409, apperrors.CategoryConfiguration,
		"Store setup has not been completed yet.")
}

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// renderFailed maps a PDF generation failure (the reference
// INVOICE_PDF_GENERATION_FAILED family).
func renderFailed(err error) error {
	return apperrors.New("DOCUMENT_RENDER_FAILED", 500, apperrors.CategoryInternal,
		"The document could not be generated.").WithCause(err)
}
