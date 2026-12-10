// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package sales owns the sales-invoice and quotation domains: sale creation
// in both modes (normal — items with prices; proforma conversion — commercial
// content loaded from the quotation) with hidden PUR-TRD trade-in acquisition
// bills, price/date/discount editing, cancellation (payment reversal plus the
// trade-in graph reversal), deletion, and the proforma lifecycle (create /
// update / void). One document = one transaction: the financial-year
// serialization point, validation, inventory effects, payment/ledger rows,
// and the transactional auto-send intent all commit or roll back together
// (the create_sale / update_sale / cancel_sale / delete_sale / create_proforma /
// update_proforma / void_proforma ports, migrations 0010/0022/0023/0028).
package sales

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/keyset"
)

// Service implements the sales + proformas domain.
type Service struct {
	pool *database.Pool
	fy   *financialyear.Resolver
}

// NewService creates the sales service. The resolver owns effective-FY
// resolution for the list endpoints (absent fy → the open year) and for
// create-paths that may default to the open year.
func NewService(pool *database.Pool, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, fy: fy}
}

// ─────────────────────────────────────────────────────────────────────────────
// Reads (sales)
// ─────────────────────────────────────────────────────────────────────────────

// PartyEmbed is the joined party summary the bill surfaces carry (the detail
// page also uses the address; the list simply carries it along).
type PartyEmbed struct {
	Name    string  `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

// Record is one sale row (the product's sales contract).
type Record struct {
	ID              string      `json:"id"`
	BillNumber      string      `json:"bill_number"`
	PartyID         string      `json:"party_id"`
	Party           *PartyEmbed `json:"parties"`
	Total           float64     `json:"total"`
	Discount        float64     `json:"discount"`
	TradeInCredit   float64     `json:"trade_in_credit"`
	FinalTotal      float64     `json:"final_total"`
	Paid            float64     `json:"paid"`
	Due             float64     `json:"due"`
	BankAccountID   string      `json:"bank_account_id"`
	PaymentModeID   *string     `json:"payment_mode_id"`
	Date            string      `json:"date"`
	FinancialYearID string      `json:"financial_year_id"`
	Status          string      `json:"status"`
	ProformaID      *string     `json:"proforma_id"`
	CreatedAt       time.Time   `json:"created_at"`
}

const recordColumns = `s.id, s.bill_number, s.party_id, s.total, s.discount,
       s.trade_in_credit, s.final_total, s.paid, s.due, s.bank_account_id,
       s.payment_mode_id, s.date, s.financial_year_id, s.status, s.proforma_id,
       s.created_at`

const partyColumns = `pt.name, pt.number, pt.address`

func scanRecord(scanner interface{ Scan(...any) error }) (Record, error) {
	var r Record
	var date time.Time
	var partyName string
	var partyNumber, partyAddress *string
	if err := scanner.Scan(&r.ID, &r.BillNumber, &r.PartyID, &r.Total, &r.Discount,
		&r.TradeInCredit, &r.FinalTotal, &r.Paid, &r.Due, &r.BankAccountID,
		&r.PaymentModeID, &date, &r.FinancialYearID, &r.Status, &r.ProformaID,
		&r.CreatedAt, &partyName, &partyNumber, &partyAddress); err != nil {
		return Record{}, err
	}
	r.Date = date.Format("2006-01-02")
	r.Party = &PartyEmbed{Name: partyName, Number: partyNumber, Address: partyAddress}
	return r, nil
}

// ListOptions carries one sales-list page request's explicit user intent:
// search text, an optional party scope (the party detail tabs), and the
// page position. The financial year is NOT client-owned context — the
// effective year is resolved server-side.
type ListOptions struct {
	PartyID string
	Search  string
	Limit   int
	Cursor  string
}

// SalesPage is the bounded, server-paginated sales list: one page of
// records, the continuation state, and the FY context the page was read
// under (so the client can label what it is showing without any prior
// FY discovery).
type SalesPage struct {
	Items []Record                `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// salesCursor decodes the list's keyset position (date, created_at, id —
// the list's ORDER BY, descending).
func salesCursor(cursor string) (date, createdAt, id string, ok bool) {
	parts, ok := keyset.Decode(cursor, 3)
	if !ok || parts == nil {
		return "", "", "", ok
	}
	return parts[0], parts[1], parts[2], true
}

// ListPage returns one bounded page of the effective financial year's
// sales, newest bill date first. explicitFY is the OPTIONAL user intent:
// absent → the server-resolved open year; a closed year id → the explicit
// historical context (read-only). Search matches the bill number or the
// party name (case-insensitive substring).
func (s *Service) ListPage(ctx context.Context, explicitFY string, opts ListOptions) (*SalesPage, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	if opts.PartyID != "" && !uuidPattern.MatchString(opts.PartyID) {
		return nil, requestInvalid("party_id must be a valid id.")
	}
	limit := keyset.ClampLimit("", opts.Limit, keyset.MinLimit, keyset.MaxLimit)
	cDate, cCreated, cID, ok := salesCursor(opts.Cursor)
	if !ok {
		return nil, requestInvalid("The sales cursor is invalid.")
	}

	args := []any{eff.FinancialYear.ID, uuidOrNull(opts.PartyID)}
	search := keyset.SanitizeSearch(opts.Search)
	if search != "" {
		args = append(args, "%"+keyset.EscapeLike(search)+"%")
	} else {
		args = append(args, nil)
	}
	keysetPred := ""
	if cDate != "" {
		if _, err := time.Parse("2006-01-02", cDate); err != nil {
			return nil, requestInvalid("The sales cursor is invalid.")
		}
		args = append(args, cDate, cCreated, cID)
		keysetPred = ` AND (s.date, s.created_at, s.id) < ($4::date, $5::timestamptz, $6::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT `+recordColumns+`, `+partyColumns+`
                  FROM public.sales s
                  LEFT JOIN public.parties pt ON pt.id = s.party_id
                 WHERE s.financial_year_id = $1
                   AND ($2::uuid IS NULL OR s.party_id = $2::uuid)
                   AND ($3::text IS NULL OR s.bill_number ILIKE $3::text OR pt.name ILIKE $3::text)`+
		keysetPred+`
                 ORDER BY s.date DESC, s.created_at DESC, s.id
                 LIMIT $`+fmt.Sprint(len(args)), args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	out := make([]Record, 0, limit)
	fetched := 0
	for rows.Next() {
		r, err := scanRecord(rows)
		if err != nil {
			return nil, internal(err)
		}
		fetched++
		if len(out) < limit {
			out = append(out, r)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	var page keyset.PageInfo
	if fetched > limit && len(out) > 0 {
		last := out[len(out)-1]
		page = keyset.Finalize(fetched, limit,
			last.Date, last.CreatedAt.UTC().Format(time.RFC3339Nano), last.ID)
	}
	return &SalesPage{Items: out, Page: page, FY: eff.Context()}, nil
}

// ItemEmbed is the device summary nested in a sale's line item.
type ItemEmbed struct {
	Brand            string   `json:"brand"`
	Model            string   `json:"model"`
	Imei             string   `json:"imei"`
	RamRom           *string  `json:"ram_rom"`
	Color            *string  `json:"color"`
	BaseSellingPrice *float64 `json:"base_selling_price"`
}

// Item is one sale line: the recorded price snapshot plus its device.
type Item struct {
	ID              string     `json:"id"`
	SoldPrice       float64    `json:"sold_price"`
	InventoryItemID string     `json:"inventory_item_id"`
	InventoryItem   *ItemEmbed `json:"inventory_items"`
}

// TradeInEmbed is the trade-in device summary nested in a sale's trade-in row.
type TradeInEmbed struct {
	ID     string  `json:"id"`
	Brand  string  `json:"brand"`
	Model  string  `json:"model"`
	Imei   string  `json:"imei"`
	RamRom *string `json:"ram_rom"`
	Color  *string `json:"color"`
	Status *string `json:"status"`
}

// TradeIn is one trade-in row: the transactional relationship (credit, MRP)
// plus the physical device identity through inventory.
type TradeIn struct {
	ID              string        `json:"id"`
	InventoryItemID string        `json:"inventory_item_id"`
	CreditValue     float64       `json:"credit_value"`
	Mrp             *float64      `json:"mrp"`
	InventoryItem   *TradeInEmbed `json:"inventory_items"`
}

// Aggregate is the full decoded sale aggregate (ONE consolidated
// statement): the record with its party embed, the line items, the
// trade-ins, and the record's OWN financial-year context. It backs both
// the compact read-only detail view and the editable representation —
// the response contracts differ, the underlying composition is one.
type Aggregate struct {
	Sale     *Record                    `json:"sale"`
	Items    []Item                     `json:"items"`
	TradeIns []TradeIn                  `json:"trade_ins"`
	FY       financialyear.FYContext    `json:"fy"`
	OpenFY   bool                       `json:"-"`
	Document *documents.DocumentVersion `json:"document,omitempty"`
}

// SaleCounts are the aggregate counts the read-only surface needs for its
// dialogs and capability rules (the full arrays stay on the editable
// representation only).
type SaleCounts struct {
	Items           int `json:"items"`
	TradeIns        int `json:"trade_ins"`
	TradeInsInStock int `json:"trade_ins_in_stock"`
}

// SaleActions is the authoritative action-capability surface computed by
// the server from the resource state, the record's FY state, the payment
// state, and the business invariants (never from client-side reasoning).
// Presentation only — every action endpoint independently revalidates.
type SaleActions struct {
	Edit           bool `json:"edit"`
	Cancel         bool `json:"cancel"`
	Delete         bool `json:"delete"`
	ReceivePayment bool `json:"receive_payment"`
	Payments       bool `json:"payments"`
	Reminder       bool `json:"reminder"`
}

// SaleView is the compact read-only detail page contract: the record,
// the counts the visible dialogs need, the authoritative capabilities,
// the record's FY context, and (when the document service is wired) the
// canonical document version for the client PDF cache.
type SaleView struct {
	Sale     *Record                    `json:"sale"`
	Counts   SaleCounts                 `json:"counts"`
	Actions  SaleActions                `json:"actions"`
	FY       financialyear.FYContext    `json:"fy"`
	Document *documents.DocumentVersion `json:"document"`
}

// SaleEditView is the editable representation loaded ONLY on the Edit
// route (line items, trade-ins, and editable document fields — the
// compact detail never carries these).
type SaleEditView struct {
	Sale     *Record                 `json:"sale"`
	Items    []Item                  `json:"items"`
	TradeIns []TradeIn               `json:"trade_ins"`
	FY       financialyear.FYContext `json:"fy"`
}

// loadAggregate loads the complete sale aggregate in ONE consolidated
// statement (the documents-domain snapshot pattern applied to the detail
// read: sale + party, items + devices, trade-ins + devices, the record's
// FY row, and whether an open year exists for cross-year collection).
func (s *Service) loadAggregate(ctx context.Context, saleID string) (*Aggregate, error) {
	if !uuidPattern.MatchString(saleID) {
		return nil, saleNotFound()
	}
	var raw json.RawMessage
	err := s.pool.QueryRow(ctx, `
                SELECT jsonb_build_object(
                        'sale', jsonb_build_object(
                                'id', s.id, 'bill_number', s.bill_number, 'party_id', s.party_id,
                                'parties', CASE WHEN pt.id IS NULL THEN NULL
                                        ELSE jsonb_build_object('name', pt.name, 'number', pt.number, 'address', pt.address) END,
                                'total', s.total, 'discount', s.discount, 'trade_in_credit', s.trade_in_credit,
                                'final_total', s.final_total, 'paid', s.paid, 'due', s.due,
                                'bank_account_id', s.bank_account_id, 'payment_mode_id', s.payment_mode_id,
                                'date', to_char(s.date, 'YYYY-MM-DD'),
                                'financial_year_id', s.financial_year_id, 'status', s.status,
                                'proforma_id', s.proforma_id),
                        'items', COALESCE((
                                SELECT jsonb_agg(jsonb_build_object(
                                        'id', si.id, 'sold_price', si.sold_price,
                                        'inventory_item_id', si.inventory_item_id,
                                        'inventory_items', jsonb_build_object(
                                                'brand', i.brand, 'model', i.model, 'imei', i.imei,
                                                'ram_rom', i.ram_rom, 'color', i.color,
                                                'base_selling_price', i.base_selling_price)))
                                  FROM public.sale_items si
                                  JOIN public.inventory_items i ON i.id = si.inventory_item_id
                                 WHERE si.sale_id = s.id), '[]'::jsonb),
                        'trade_ins', COALESCE((
                                SELECT jsonb_agg(jsonb_build_object(
                                        'id', t.id, 'inventory_item_id', t.inventory_item_id,
                                        'credit_value', t.credit_value, 'mrp', t.mrp,
                                        'inventory_items', jsonb_build_object(
                                                'id', i2.id, 'brand', i2.brand, 'model', i2.model,
                                                'imei', i2.imei, 'ram_rom', i2.ram_rom, 'color', i2.color,
                                                'status', i2.status)))
                                  FROM public.trade_ins t
                                  JOIN public.inventory_items i2 ON i2.id = t.inventory_item_id
                                 WHERE t.sale_id = s.id), '[]'::jsonb),
                        'fy', jsonb_build_object(
                                'id', fy.id,
                                'start_date', to_char(fy.start_date, 'YYYY-MM-DD'),
                                'end_date', to_char(fy.end_date, 'YYYY-MM-DD'),
                                'status', fy.status,
                                'label', to_char(fy.start_date, 'YYYY') || '-' || to_char(fy.end_date, 'YY')),
                        'open_fy_exists', EXISTS (SELECT 1 FROM public.financial_years WHERE status = 'open')
                )
                  FROM public.sales s
                  LEFT JOIN public.parties pt ON pt.id = s.party_id
                  JOIN public.financial_years fy ON fy.id = s.financial_year_id
                 WHERE s.id = $1`, saleID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, saleNotFound()
	}
	if err != nil {
		return nil, internal(err)
	}
	var agg Aggregate
	if err := json.Unmarshal(raw, &agg); err != nil {
		return nil, internal(err)
	}
	if agg.Sale == nil {
		return nil, saleNotFound()
	}
	agg.FY.ReadOnly = agg.FY.Status != "open"
	var flag struct {
		OpenFYExists bool `json:"open_fy_exists"`
	}
	if err := json.Unmarshal(raw, &flag); err != nil {
		return nil, internal(err)
	}
	agg.OpenFY = flag.OpenFYExists
	return &agg, nil
}

// View returns the compact read-only sale detail surface: record, counts,
// authoritative capabilities, and the record's FY context — never the
// full editor arrays.
func (s *Service) View(ctx context.Context, saleID string) (*SaleView, error) {
	agg, err := s.loadAggregate(ctx, saleID)
	if err != nil {
		return nil, err
	}
	counts := SaleCounts{Items: len(agg.Items), TradeIns: len(agg.TradeIns)}
	for _, ti := range agg.TradeIns {
		if ti.InventoryItem != nil && ti.InventoryItem.Status != nil && *ti.InventoryItem.Status == "in_stock" {
			counts.TradeInsInStock++
		}
	}
	active := agg.Sale.Status == "active"
	fyOpen := agg.FY.Status == "open"
	view := &SaleView{
		Sale:   agg.Sale,
		Counts: counts,
		Actions: SaleActions{
			Edit:           fyOpen && active,
			Cancel:         fyOpen && active,
			Delete:         fyOpen && active && agg.Sale.Paid == 0 && counts.TradeIns == counts.TradeInsInStock,
			ReceivePayment: active && agg.Sale.Due > 0 && agg.OpenFY,
			Payments:       active,
			Reminder:       true,
		},
		FY:       agg.FY,
		Document: agg.Document,
	}
	return view, nil
}

// EditView returns the complete editable representation (the Edit route
// only): the record, the line items with their devices, the trade-ins,
// and the FY context.
func (s *Service) EditView(ctx context.Context, saleID string) (*SaleEditView, error) {
	agg, err := s.loadAggregate(ctx, saleID)
	if err != nil {
		return nil, err
	}
	return &SaleEditView{Sale: agg.Sale, Items: agg.Items, TradeIns: agg.TradeIns, FY: agg.FY}, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Create (the create_sale port, 0028 — both modes)
// ─────────────────────────────────────────────────────────────────────────────

// SaleItemInput is one sale line. Normal mode carries the device and its
// sold price; proforma-conversion mode carries the quoted-line fulfillment
// (proforma_item_id + inventory_item_id) — the price comes from the quoted
// value, server-enforced.
type SaleItemInput struct {
	InventoryItemID string   `json:"inventory_item_id"`
	SoldPrice       *float64 `json:"sold_price"`
	ProformaItemID  string   `json:"proforma_item_id"`
}

// TradeInInput is one physical trade-in device received during the sale. The
// device identity lives in inventory; the credit/MRP are the transactional
// facts.
type TradeInInput struct {
	Brand       string   `json:"brand"`
	Model       string   `json:"model"`
	Imei        string   `json:"imei"`
	RamRom      string   `json:"ram_rom"`
	Color       string   `json:"color"`
	CreditValue *float64 `json:"credit_value"`
	Mrp         *float64 `json:"mrp"`
}

// CreateInput is the sale payload. ProformaID non-empty selects conversion
// mode: party, discount, and the quoted items/prices then come from the
// database — the payload carries only the conversion-time decisions (the
// fulfillment mapping, the trade-ins received, and the payment). Totals are
// ignored — the server computes the authoritative money.
type CreateInput struct {
	ProformaID      string          `json:"proforma_id"`
	FinancialYearID string          `json:"financial_year_id"`
	PartyID         string          `json:"party_id"`
	Date            string          `json:"date"`
	Discount        *float64        `json:"discount"`
	Paid            *float64        `json:"paid"`
	BankAccountID   string          `json:"bank_account_id"`
	PaymentModeID   string          `json:"payment_mode_id"`
	Items           []SaleItemInput `json:"items"`
	TradeIns        []TradeInInput  `json:"trade_ins"`
}

// CreateResult is the create outcome (the RPC's return shape).
type CreateResult struct {
	SaleID     string `json:"sale_id"`
	BillNumber string `json:"bill_number"`
}

// resolvedItem is a mode-normalized sale line: the device plus its
// server-authoritative price.
type resolvedItem struct {
	InventoryItemID string
	SoldPrice       float64
}

// quotedLine is one proforma_invoice_items row (conversion mode).
type quotedLine struct {
	ID              string
	Qty             int
	InventoryItemID *string
	Value           float64
}

// Create records one sale in a single transaction. Normal mode prices the
// payload's devices; conversion mode locks the quotation and prices every
// line at its quoted value. Both share the common invariants: the FY
// serialization point (claim_sale_bill_number — lock + counter), date and
// reference validation, the double-sell and availability guards (devices
// locked FOR UPDATE), the trade-in identity/IMEI guards, server-computed
// money, the hidden PUR-TRD acquisition bills, the payment split, the
// quotation flip, and the transactional auto-send intent.
func (s *Service) Create(ctx context.Context, actorID string, input CreateInput) (CreateResult, error) {
	conversion := input.ProformaID != ""

	// Shape guards the reference RPC got from casts: these must be valid
	// UUIDs for the payload to be processable at all.
	if conversion && !uuidPattern.MatchString(input.ProformaID) {
		return CreateResult{}, requestInvalid("A valid proforma is required.")
	}
	if !conversion {
		if input.FinancialYearID != "" && !uuidPattern.MatchString(input.FinancialYearID) {
			return CreateResult{}, requestInvalid("A valid financial year is required.")
		}
		if !uuidPattern.MatchString(input.PartyID) {
			return CreateResult{}, requestInvalid("A valid customer is required.")
		}
		if len(input.Items) == 0 {
			return CreateResult{}, saleRejected("A sale requires at least one item")
		}
	}
	if !uuidPattern.MatchString(input.BankAccountID) {
		return CreateResult{}, requestInvalid("A valid bank account is required.")
	}
	if input.PaymentModeID != "" && !uuidPattern.MatchString(input.PaymentModeID) {
		return CreateResult{}, requestInvalid("A valid payment mode is required.")
	}
	for i := range input.Items {
		if !uuidPattern.MatchString(input.Items[i].InventoryItemID) {
			return CreateResult{}, requestInvalid("A valid inventory item is required on every sale line.")
		}
		if conversion {
			if !uuidPattern.MatchString(input.Items[i].ProformaItemID) {
				return CreateResult{}, requestInvalid("A valid quoted item is required on every sale line.")
			}
			continue
		}
		if input.Items[i].SoldPrice == nil || math.IsNaN(*input.Items[i].SoldPrice) ||
			math.IsInf(*input.Items[i].SoldPrice, 0) {
			return CreateResult{}, requestInvalid("A sold price is required on every sale line.")
		}
	}

	// The effective FY for a normal (non-conversion) create: explicit
	// intent when supplied, else the server-resolved open year. Resolved
	// BEFORE the transaction (the claim re-validates under the
	// serialization lock, so a racing close still fails safely).
	defaultFYID := ""
	if !conversion && input.FinancialYearID == "" {
		eff, err := s.fy.ResolveEffective(ctx, "")
		if err != nil {
			return CreateResult{}, err
		}
		defaultFYID = eff.FinancialYear.ID
	}

	var result CreateResult
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "sales.create"); err != nil {
			return err
		}

		// 1. MODE RESOLUTION: proforma conversion loads the commercial
		// content from the database; normal mode takes it from the payload.
		var fyID, partyID string
		discount := 0.0
		if input.Discount != nil {
			discount = *input.Discount
		}
		var proformaID *string
		resolved := make([]resolvedItem, 0, len(input.Items))
		total := 0.0

		if conversion {
			proformaID = &input.ProformaID
			var pStatus string
			err := tx.QueryRow(ctx, `
                                SELECT status, party_id, financial_year_id, discount
                                  FROM public.proforma_invoices
                                 WHERE id = $1
                                   FOR UPDATE`, input.ProformaID).
				Scan(&pStatus, &partyID, &fyID, &discount)
			if errors.Is(err, pgx.ErrNoRows) {
				return saleRejected("Proforma not found")
			}
			if err != nil {
				return internal(err)
			}
			if pStatus != "active" {
				return saleRejected(fmt.Sprintf(
					"Only an active proforma can be converted (current status: %s)", pStatus))
			}

			// Every quoted line must be fulfilled exactly once, by the right
			// device, at the QUOTED value (server-enforced price snapshot).
			rows, err := tx.Query(ctx, `
                                SELECT id, qty, inventory_item_id, value
                                  FROM public.proforma_invoice_items
                                 WHERE proforma_invoice_id = $1
                                 ORDER BY id`, input.ProformaID)
			if err != nil {
				return internal(err)
			}
			quoted := make(map[string]quotedLine)
			for rows.Next() {
				var q quotedLine
				if err := rows.Scan(&q.ID, &q.Qty, &q.InventoryItemID, &q.Value); err != nil {
					rows.Close()
					return internal(err)
				}
				quoted[q.ID] = q
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return internal(err)
			}
			rows.Close()

			if len(quoted) == 0 {
				return saleRejected("Proforma has no items to convert")
			}
			if len(input.Items) != len(quoted) {
				return saleRejected(fmt.Sprintf(
					"Every quoted item must be fulfilled to convert the proforma (expected %d, got %d)",
					len(quoted), len(input.Items)))
			}
			// Coverage must be one-to-one: each quoted line fulfilled
			// exactly once.
			seenQuotes := make(map[string]bool, len(input.Items))
			for _, item := range input.Items {
				seenQuotes[item.ProformaItemID] = true
			}
			if len(seenQuotes) != len(quoted) {
				return saleRejected("Each quoted item must be fulfilled exactly once")
			}
			// Validate each fulfillment against its quoted line.
			for _, item := range input.Items {
				// A quoted line of another proforma (or any other
				// unknown id) is not a line of THIS one — the
				// reference's NOT FOUND branch, checked before
				// the qty and substitution guards.
				q, ok := quoted[item.ProformaItemID]
				if !ok {
					return saleRejected(fmt.Sprintf(
						"Quoted item %s does not belong to this proforma", item.ProformaItemID))
				}
				if q.Qty != 1 {
					return saleRejected("Quoted lines with a quantity other than 1 cannot be converted — edit the quotation first")
				}
				if q.InventoryItemID != nil && *q.InventoryItemID != item.InventoryItemID {
					return saleRejected("Quoted device cannot be substituted with another inventory item")
				}
				resolved = append(resolved, resolvedItem{
					InventoryItemID: item.InventoryItemID,
					SoldPrice:       q.Value,
				})
				total += q.Value
			}
		} else {
			partyID = input.PartyID
			if input.FinancialYearID != "" {
				fyID = input.FinancialYearID
			} else {
				fyID = defaultFYID
			}
			for _, item := range input.Items {
				if *item.SoldPrice < 0 {
					return saleRejected("Sold price cannot be negative")
				}
				resolved = append(resolved, resolvedItem{
					InventoryItemID: item.InventoryItemID,
					SoldPrice:       *item.SoldPrice,
				})
				total += *item.SoldPrice
			}
		}

		// 2. The serialization point: lock the FY row and consume the sale
		// bill number atomically (only when the year is open — nothing is
		// consumed otherwise). A failed transaction rolls the counter back.
		var claimedNumber *string
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT bill_number, fy_status, fy_start, fy_end
                          FROM private.claim_sale_bill_number($1)`, fyID).
			Scan(&claimedNumber, &fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		// FY status + date-in-FY validation under the held lock (the
		// create context's exact texts).
		if fyStatus == "closed" {
			return saleRejected("Cannot operate on a closed financial year")
		}
		if fyStatus != "open" {
			return saleRejected("This financial year has not been opened yet")
		}
		billNumber := *claimedNumber
		billDate, err := parseDate(input.Date)
		if err != nil {
			return requestInvalid("A valid sale date is required.")
		}
		if billDate.Before(fyStart) || billDate.After(fyEnd) {
			return saleRejected(fmt.Sprintf("Date must be within the financial year (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}

		// 3. Reference validation (party, bank, payment mode) + discount.
		var exists bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.parties WHERE id = $1)`, partyID).Scan(&exists); err != nil {
			return internal(err)
		}
		if !exists {
			return saleRejected("Customer not found")
		}
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.bank_accounts WHERE id = $1)`, input.BankAccountID).Scan(&exists); err != nil {
			return internal(err)
		}
		if !exists {
			return saleRejected("Bank account not found")
		}
		if input.PaymentModeID != "" {
			if err := tx.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM public.payment_modes WHERE id = $1)`, input.PaymentModeID).Scan(&exists); err != nil {
				return internal(err)
			}
			if !exists {
				return saleRejected("Payment mode not found")
			}
		}
		if discount < 0 {
			return saleRejected("Discount cannot be negative")
		}

		// 4. Each device can only be sold once (checked before availability
		// so the error names the actual problem).
		deviceIDs := make([]string, 0, len(resolved))
		seenDevices := make(map[string]bool, len(resolved))
		for _, it := range resolved {
			if seenDevices[it.InventoryItemID] {
				return saleRejected("The same device cannot be sold twice")
			}
			seenDevices[it.InventoryItemID] = true
			deviceIDs = append(deviceIDs, it.InventoryItemID)
		}

		// 5. All devices to sell must currently be in stock (globally —
		// canonical devices: the acquisition year does not restrict the sale
		// year). The rows are locked FOR UPDATE: a competing sale of the
		// same device serializes here and then observes status='sold'.
		rows, err := tx.Query(ctx, `
                        SELECT id, status FROM public.inventory_items
                         WHERE id = ANY($1::uuid[])
                         ORDER BY id
                         FOR UPDATE`, deviceIDs)
		if err != nil {
			return internal(err)
		}
		inStock := 0
		for rows.Next() {
			var id, status string
			if err := rows.Scan(&id, &status); err != nil {
				rows.Close()
				return internal(err)
			}
			if status == "in_stock" {
				inStock++
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return internal(err)
		}
		rows.Close()
		if inStock != len(deviceIDs) {
			return saleRejected("One or more selected items are no longer available in stock.")
		}

		// 6. Trade-in devices: real identity, valid IMEI, no duplicates.
		for _, ti := range input.TradeIns {
			missing := ""
			switch {
			case strings.TrimSpace(ti.Brand) == "":
				missing = "brand"
			case strings.TrimSpace(ti.Model) == "":
				missing = "model"
			case strings.TrimSpace(ti.Imei) == "":
				missing = "IMEI"
			case strings.TrimSpace(ti.RamRom) == "":
				missing = "RAM/ROM"
			case strings.TrimSpace(ti.Color) == "":
				missing = "color"
			}
			if missing != "" {
				return saleRejected(fmt.Sprintf("Trade-in %s is required", missing))
			}
			if !imeiPattern.MatchString(ti.Imei) {
				return saleRejected(fmt.Sprintf(
					"Trade-in IMEI %s is invalid: it must be exactly 15 digits", ti.Imei))
			}
			if ti.CreditValue != nil && *ti.CreditValue < 0 {
				return saleRejected("Trade-in credit value cannot be negative")
			}
			if ti.Mrp != nil && *ti.Mrp < 0 {
				return saleRejected("Trade-in MRP cannot be negative")
			}
		}
		if len(input.TradeIns) > 0 {
			// No duplicate IMEI within the payload.
			seenImeis := make(map[string]bool, len(input.TradeIns))
			for _, ti := range input.TradeIns {
				if seenImeis[ti.Imei] {
					return saleRejected(fmt.Sprintf("Duplicate trade-in IMEI in the request: %s", ti.Imei))
				}
				seenImeis[ti.Imei] = true
			}
			// No trade-in IMEI already in stock anywhere.
			imeis := make([]string, 0, len(input.TradeIns))
			for _, ti := range input.TradeIns {
				imeis = append(imeis, ti.Imei)
			}
			var dupImei string
			err := tx.QueryRow(ctx, `
                                SELECT imei FROM public.inventory_items
                                 WHERE imei = ANY($1::text[])
                                   AND status = 'in_stock'
                                 LIMIT 1`, imeis).Scan(&dupImei)
			if err == nil {
				return saleRejected(fmt.Sprintf("Trade-In IMEI %s already in stock in the system.", dupImei))
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return internal(err)
			}
		}

		// 7. Server-computed money (never client arithmetic). Every value
		// is normalized to exact cents BEFORE derivation and comparison so
		// a computed double is never compared against a parsed double at
		// ulp distance (roundMoney — the B-1 correction).
		credit := 0.0
		for _, ti := range input.TradeIns {
			if ti.CreditValue != nil {
				credit += *ti.CreditValue
			}
		}
		total = roundMoney(total)
		discount = roundMoney(discount)
		credit = roundMoney(credit)
		finalTotal := roundMoney(total - discount - credit)
		if finalTotal < 0 {
			finalTotal = 0
		}
		paid := 0.0
		if input.Paid != nil {
			paid = *input.Paid
		}
		paid = roundMoney(paid)
		if paid < 0 {
			return saleRejected("Paid amount cannot be negative")
		}
		if paid > finalTotal {
			return saleRejected("Paid amount cannot exceed the final total")
		}
		due := roundMoney(finalTotal - paid)
		if due < 0 {
			due = 0
		}

		// 8. The sale row.
		var saleID string
		err = tx.QueryRow(ctx, `
                        INSERT INTO public.sales
                               (bill_number, party_id, total, discount, trade_in_credit, final_total,
                                paid, due, bank_account_id, payment_mode_id, date, financial_year_id,
                                status, proforma_id)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'active', $13)
                        RETURNING id`,
			billNumber, partyID, total, discount, credit, finalTotal, paid, due,
			input.BankAccountID, uuidOrNull(input.PaymentModeID), billDate, fyID, proformaID).
			Scan(&saleID)
		if err != nil {
			return mapSalesError(err)
		}

		// 9. The line items + the inventory effect.
		for _, it := range resolved {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.sale_items (sale_id, inventory_item_id, sold_price)
                                VALUES ($1, $2, $3)`, saleID, it.InventoryItemID, it.SoldPrice); err != nil {
				return mapSalesError(err)
			}
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.inventory_items SET status = 'sold'
                         WHERE id = ANY($1::uuid[])`, deviceIDs); err != nil {
			return mapSalesError(err)
		}

		// 10. Trade-ins: ONE inventory identity per physical device; the
		// trade_in row records the transactional relationship only. Each
		// device's acquisition is documented by a hidden PUR-TRD bill
		// (total = paid = the credit, due 0 — no payment/ledger rows).
		tradedInDeviceIDs := []string{}
		for _, ti := range input.TradeIns {
			tiCredit := 0.0
			if ti.CreditValue != nil {
				tiCredit = *ti.CreditValue
			}
			var trdNumber *string
			var trdStatus string
			var trdStart, trdEnd time.Time
			if err := tx.QueryRow(ctx, `
                                SELECT bill_number, fy_status, fy_start, fy_end
                                  FROM private.claim_tradein_bill_number($1)`, fyID).
				Scan(&trdNumber, &trdStatus, &trdStart, &trdEnd); err != nil {
				return mapFyHelperError(err)
			}
			if trdNumber == nil {
				// The year cannot have closed mid-transaction (the sale's
				// own claim holds the lock); this is the defensive mirror.
				if trdStatus == "closed" {
					return saleRejected("Cannot operate on a closed financial year")
				}
				return saleRejected("This financial year has not been opened yet")
			}
			var purchaseID string
			if err := tx.QueryRow(ctx, `
                                INSERT INTO public.purchases
                                       (bill_number, party_id, total, paid, due, bank_account_id,
                                        date, financial_year_id, status)
                                VALUES ($1, $2, $3, $3, 0, $4, $5, $6, 'active')
                                RETURNING id`,
				*trdNumber, partyID, tiCredit, input.BankAccountID, billDate, fyID).Scan(&purchaseID); err != nil {
				return mapSalesError(err)
			}
			// The physical device: its identity lives HERE (inventory),
			// nowhere else. The identity-validation trigger fires on this
			// insert (the Go-side guards ran first with the flow's texts).
			var deviceID string
			if err := tx.QueryRow(ctx, `
                                INSERT INTO public.inventory_items
                                       (brand, model, imei, ram_rom, color, purchase_price, base_selling_price,
                                        status, source, financial_year_id)
                                VALUES ($1, $2, $3, $4, $5, $6, $6, 'in_stock', 'trade_in', $7)
                                RETURNING id`,
				strings.TrimSpace(ti.Brand), strings.TrimSpace(ti.Model), ti.Imei,
				strings.TrimSpace(ti.RamRom), strings.TrimSpace(ti.Color), tiCredit, fyID).
				Scan(&deviceID); err != nil {
				return mapSalesError(err)
			}
			// item_cost = credit value (the trade-in line's recorded cost —
			// identical to the device's purchase_price, snapshotted on the
			// bill).
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
                                VALUES ($1, $2, $3)`, purchaseID, deviceID, tiCredit); err != nil {
				return mapSalesError(err)
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.trade_ins (sale_id, inventory_item_id, credit_value, mrp)
                                VALUES ($1, $2, $3, $4)`, saleID, deviceID, tiCredit, ti.Mrp); err != nil {
				return mapSalesError(err)
			}
			tradedInDeviceIDs = append(tradedInDeviceIDs, deviceID)
		}

		// 11. Payment-at-creation (canonical accounting path, unchanged).
		if paid > 0 {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.account_transactions
                                       (bank_account_id, payment_mode_id, type, amount, date,
                                        reference_type, reference_id, financial_year_id)
                                VALUES ($1, $2, 'credit', $3, $4, 'sale', $5, $6)`,
				input.BankAccountID, uuidOrNull(input.PaymentModeID), paid, billDate,
				saleID, fyID); err != nil {
				return mapSalesError(err)
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.payments_in
                                       (sale_id, party_id, amount, bank_account_id, payment_mode_id,
                                        date, financial_year_id)
                                VALUES ($1, $2, $3, $4, $5, $6, $7)`,
				saleID, partyID, paid, input.BankAccountID,
				uuidOrNull(input.PaymentModeID), billDate, fyID); err != nil {
				return mapSalesError(err)
			}
		}

		// 12. Proforma conversion completes atomically with the sale.
		if conversion {
			if _, err := tx.Exec(ctx, `
                                UPDATE public.proforma_invoices SET status = 'converted'
                                 WHERE id = $1`, input.ProformaID); err != nil {
				return mapSalesError(err)
			}
		}

		// 13. The transactional auto-send intent (0028 behavior).
		if _, err := tx.Exec(ctx,
			`SELECT private.create_auto_invoice_job('sale', $1)`, saleID); err != nil {
			return mapSalesError(err)
		}

		// 14. Alert maintenance (the alerts architecture, migration 0067):
		// the sale's receivable eligibility, the sold devices' aging
		// resolution, the received trade-in devices' aging eligibility,
		// the converted proforma's resolution, and the store-wide stock
		// condition -- all inside THIS transaction (commit together or
		// not at all).
		if _, err := tx.Exec(ctx, `SELECT private.maintain_sale_alert($1)`, saleID); err != nil {
			return mapSalesError(err)
		}
		if len(deviceIDs) > 0 {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`, deviceIDs); err != nil {
				return mapSalesError(err)
			}
		}
		if len(tradedInDeviceIDs) > 0 {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`, tradedInDeviceIDs); err != nil {
				return mapSalesError(err)
			}
		}
		if conversion {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_proforma_alert($1)`, input.ProformaID); err != nil {
				return mapSalesError(err)
			}
		}
		if _, err := tx.Exec(ctx, `SELECT private.maintain_zero_stock_alert()`); err != nil {
			return mapSalesError(err)
		}

		result = CreateResult{SaleID: saleID, BillNumber: billNumber}
		return nil
	})
	if err != nil {
		return CreateResult{}, err
	}
	return result, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Update (the update_sale port, 0023)
// ─────────────────────────────────────────────────────────────────────────────

// UpdateItemInput re-prices one existing sale line.
type UpdateItemInput struct {
	SaleItemID string   `json:"sale_item_id"`
	SoldPrice  *float64 `json:"sold_price"`
}

// UpdateInput is the edit payload: items can only be re-priced, never added
// or removed (the count must match the sale's lines exactly).
type UpdateInput struct {
	SaleID   string            `json:"sale_id"`
	Date     string            `json:"date"`
	Discount *float64          `json:"discount"`
	Items    []UpdateItemInput `json:"items"`
}

// Update re-prices an active sale and recomputes its totals against the
// recorded trade-in credit; the new final total may never drop below the
// already-received payment.
func (s *Service) Update(ctx context.Context, actorID string, input UpdateInput) error {
	if !uuidPattern.MatchString(input.SaleID) {
		return saleNotFound()
	}
	billDate, err := parseDate(input.Date)
	if err != nil {
		return requestInvalid("A valid sale date is required.")
	}
	for _, item := range input.Items {
		if !uuidPattern.MatchString(item.SaleItemID) {
			return requestInvalid("A valid sale item is required on every line.")
		}
		if item.SoldPrice == nil || math.IsNaN(*item.SoldPrice) || math.IsInf(*item.SoldPrice, 0) {
			return requestInvalid("A sold price is required on every line.")
		}
	}
	discount := 0.0
	if input.Discount != nil {
		discount = *input.Discount
	}

	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "sales.update"); err != nil {
			return err
		}

		// 1. Lock the sale; validate status.
		var status, saleFYID string
		err := tx.QueryRow(ctx, `
                        SELECT status, financial_year_id FROM public.sales
                         WHERE id = $1 FOR UPDATE`, input.SaleID).Scan(&status, &saleFYID)
		if errors.Is(err, pgx.ErrNoRows) {
			return saleRejected("Sale not found")
		}
		if err != nil {
			return internal(err)
		}
		if status != "active" {
			return saleRejected("Only an active sale can be edited")
		}

		// 2. Lock the year (no counter consumed — edits never issue numbers).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end
                          FROM private.lock_financial_year($1)`, saleFYID).
			Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return saleRejected("Cannot edit a sale in a closed financial year")
		}
		if fyStatus != "open" {
			return saleRejected("This financial year has not been opened yet")
		}

		// 3. Date within the year + discount.
		if billDate.Before(fyStart) || billDate.After(fyEnd) {
			return saleRejected(fmt.Sprintf("Date must be within the financial year (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}
		if discount < 0 {
			return saleRejected("Discount cannot be negative")
		}

		// 4. Every item must be priced — no additions or removals.
		var itemCount int
		if err := tx.QueryRow(ctx,
			`SELECT count(*) FROM public.sale_items WHERE sale_id = $1`, input.SaleID).
			Scan(&itemCount); err != nil {
			return internal(err)
		}
		if len(input.Items) != itemCount {
			return saleRejected("The sale items cannot be added or removed here — every item must be priced")
		}

		// 5. Per-line: membership + non-negative price; the new total.
		total := 0.0
		for _, item := range input.Items {
			var exists bool
			if err := tx.QueryRow(ctx, `
                                SELECT EXISTS (SELECT 1 FROM public.sale_items
                                                WHERE id = $1 AND sale_id = $2)`,
				item.SaleItemID, input.SaleID).Scan(&exists); err != nil {
				return internal(err)
			}
			if !exists {
				return saleRejected(fmt.Sprintf("Sale item %s does not belong to this sale", item.SaleItemID))
			}
			if *item.SoldPrice < 0 {
				return saleRejected("Sold price cannot be negative")
			}
			total += *item.SoldPrice
		}

		// 6. Recompute against the recorded trade-in credit and paid amount.
		// The amounts are formatted through public.money_text exactly as the
		// reference does.
		var tradeInCredit, salePaid float64
		if err := tx.QueryRow(ctx,
			`SELECT trade_in_credit, paid FROM public.sales WHERE id = $1`, input.SaleID).
			Scan(&tradeInCredit, &salePaid); err != nil {
			return internal(err)
		}
		final := roundMoney(roundMoney(total) - roundMoney(discount) - roundMoney(tradeInCredit))
		if final < 0 {
			final = 0
		}
		salePaid = roundMoney(salePaid)
		if final < salePaid {
			finalText, err := moneyText(ctx, tx, final)
			if err != nil {
				return internal(err)
			}
			paidText, err := moneyText(ctx, tx, salePaid)
			if err != nil {
				return internal(err)
			}
			return saleRejected(fmt.Sprintf(
				"New total (%s Rs.) cannot be less than the already-received payment (%s Rs.).",
				finalText, paidText))
		}
		due := roundMoney(final - salePaid)
		if due < 0 {
			due = 0
		}

		// 7. Apply: the line prices, then the header.
		for _, item := range input.Items {
			if _, err := tx.Exec(ctx, `
                                UPDATE public.sale_items SET sold_price = $2 WHERE id = $1`,
				item.SaleItemID, *item.SoldPrice); err != nil {
				return mapSalesError(err)
			}
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.sales
                           SET date = $2, discount = $3, total = $4, final_total = $5, due = $6
                         WHERE id = $1`,
			input.SaleID, billDate, discount, total, final, due); err != nil {
			return mapSalesError(err)
		}

		// Alert maintenance (0067): the re-priced receivable (due, and the
		// aging thresholds when the bill date moved) -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_sale_alert($1)`, input.SaleID); err != nil {
			return mapSalesError(err)
		}
		return nil
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// Cancel (the cancel_sale port, 0023)
// ─────────────────────────────────────────────────────────────────────────────

// ResoldTradeIn is one trade-in device of a cancelled sale that was resold
// meanwhile — its hidden acquisition bill is cancelled (not deleted) and the
// device stays with its new owner.
type ResoldTradeIn struct {
	ID              string   `json:"id"`
	SaleID          string   `json:"sale_id"`
	InventoryItemID string   `json:"inventory_item_id"`
	Brand           string   `json:"brand"`
	Model           string   `json:"model"`
	Imei            string   `json:"imei"`
	RamRom          *string  `json:"ram_rom"`
	Color           *string  `json:"color"`
	CreditValue     float64  `json:"credit_value"`
	Mrp             *float64 `json:"mrp"`
	PurchaseID      *string  `json:"purchase_id"`
	Status          string   `json:"status"`
}

// CancelResult is the cancel outcome: the resold trade-ins the caller must
// be warned about.
type CancelResult struct {
	Resold []ResoldTradeIn `json:"resold"`
}

// Cancel reverses an active sale: the bill is marked cancelled (the number
// stays as history), sold devices return to stock, every payment_in row is
// reversed by a debit ledger row dated the clamped cancellation date, and
// each trade-in graph is either fully deleted (device still in stock) or its
// hidden acquisition bill is cancelled (device resold meanwhile).
func (s *Service) Cancel(ctx context.Context, actorID string, saleID string) (CancelResult, error) {
	if !uuidPattern.MatchString(saleID) {
		return CancelResult{}, saleNotFound()
	}
	var result CancelResult
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "sales.cancel"); err != nil {
			return err
		}

		// 1. Lock the sale; validate status.
		var status, saleFYID string
		err := tx.QueryRow(ctx, `
                        SELECT status, financial_year_id FROM public.sales
                         WHERE id = $1 FOR UPDATE`, saleID).Scan(&status, &saleFYID)
		if errors.Is(err, pgx.ErrNoRows) {
			return saleRejected("Sale not found")
		}
		if err != nil {
			return internal(err)
		}
		if status != "active" {
			return saleRejected("Only an active sale can be cancelled")
		}

		// 2. Lock the year (no counter consumed).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end
                          FROM private.lock_financial_year($1)`, saleFYID).
			Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return saleRejected("Cannot cancel a sale in a closed financial year")
		}
		if fyStatus != "open" {
			return saleRejected("This financial year has not been opened yet")
		}

		// 3. The payment-reversal ledger rows belong to the sale's financial
		// year, so their date must lie within that year: the cancellation
		// date (the authoritative business date) clamped into the year's
		// inclusive bounds. With a normal clock (inside the year) this is
		// exactly the business date.
		var reversalDate time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT GREATEST($1::date, LEAST(private.business_date(), $2::date))`,
			fyStart, fyEnd).Scan(&reversalDate); err != nil {
			return internal(err)
		}

		// 4. Mark cancelled (the bill number stays as history).
		if _, err := tx.Exec(ctx,
			`UPDATE public.sales SET status = 'cancelled' WHERE id = $1`, saleID); err != nil {
			return mapSalesError(err)
		}

		// 5. Return sold inventory to stock.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.inventory_items SET status = 'in_stock'
                         WHERE id IN (SELECT inventory_item_id FROM public.sale_items WHERE sale_id = $1)`,
			saleID); err != nil {
			return mapSalesError(err)
		}

		// 6. Reverse payment_in entries (debit rows, dated the clamped
		//    cancellation date, referencing the sale; no payment mode —
		//    exactly the reference's column list).
		payRows, err := tx.Query(ctx,
			`SELECT amount, bank_account_id FROM public.payments_in WHERE sale_id = $1`, saleID)
		if err != nil {
			return internal(err)
		}
		type payRow struct {
			Amount float64
			Bank   string
		}
		payments := make([]payRow, 0)
		for payRows.Next() {
			var p payRow
			if err := payRows.Scan(&p.Amount, &p.Bank); err != nil {
				payRows.Close()
				return internal(err)
			}
			payments = append(payments, p)
		}
		if err := payRows.Err(); err != nil {
			payRows.Close()
			return internal(err)
		}
		payRows.Close()
		for _, p := range payments {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.account_transactions
                                       (bank_account_id, type, amount, date, reference_type, reference_id,
                                        financial_year_id)
                                VALUES ($1, 'debit', $2, $3, 'sale_cancelled', $4, $5)`,
				p.Bank, p.Amount, reversalDate, saleID, saleFYID); err != nil {
				return mapSalesError(err)
			}
		}

		// 7. Trade-ins: reverse the linked hidden purchase when the device
		// is still in stock; otherwise cancel the purchase (resold case).
		// Device identity is read through the inventory relationship.
		tiRows, err := tx.Query(ctx, `
                        SELECT t.id, t.inventory_item_id, t.credit_value, t.mrp,
                               i.brand, i.model, i.imei, i.ram_rom, i.color, i.status AS item_status
                          FROM public.trade_ins t
                          JOIN public.inventory_items i ON i.id = t.inventory_item_id
                         WHERE t.sale_id = $1
                         ORDER BY t.id`, saleID)
		if err != nil {
			return internal(err)
		}
		type tiRow struct {
			ID              string
			InventoryItemID string
			CreditValue     float64
			Mrp             *float64
			Brand           string
			Model           string
			Imei            string
			RamRom          *string
			Color           *string
			ItemStatus      string
		}
		tradeIns := make([]tiRow, 0)
		for tiRows.Next() {
			var ti tiRow
			if err := tiRows.Scan(&ti.ID, &ti.InventoryItemID, &ti.CreditValue, &ti.Mrp,
				&ti.Brand, &ti.Model, &ti.Imei, &ti.RamRom, &ti.Color, &ti.ItemStatus); err != nil {
				tiRows.Close()
				return internal(err)
			}
			tradeIns = append(tradeIns, ti)
		}
		if err := tiRows.Err(); err != nil {
			tiRows.Close()
			return internal(err)
		}
		tiRows.Close()

		resold := make([]ResoldTradeIn, 0)
		for _, ti := range tradeIns {
			var purchaseID *string
			err := tx.QueryRow(ctx, `
                                SELECT p.purchase_id FROM public.purchase_items p
                                 WHERE p.inventory_item_id = $1
                                 ORDER BY p.purchase_id
                                 LIMIT 1`, ti.InventoryItemID).Scan(&purchaseID)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return internal(err)
			}

			if ti.ItemStatus == "in_stock" {
				// Full reversal: the trade_in row first (it references the
				// inventory item), then the acquisition mapping/purchase,
				// then the device.
				if _, err := tx.Exec(ctx,
					`DELETE FROM public.trade_ins WHERE id = $1`, ti.ID); err != nil {
					return mapSalesError(err)
				}
				if purchaseID != nil {
					if _, err := tx.Exec(ctx,
						`DELETE FROM public.purchase_items WHERE purchase_id = $1`, *purchaseID); err != nil {
						return mapSalesError(err)
					}
					if _, err := tx.Exec(ctx,
						`DELETE FROM public.purchases WHERE id = $1`, *purchaseID); err != nil {
						return mapSalesError(err)
					}
				}
				if _, err := tx.Exec(ctx,
					`DELETE FROM public.inventory_items WHERE id = $1`, ti.InventoryItemID); err != nil {
					return mapSalesError(err)
				}
			} else {
				if purchaseID != nil {
					if _, err := tx.Exec(ctx,
						`UPDATE public.purchases SET status = 'cancelled' WHERE id = $1`, *purchaseID); err != nil {
						return mapSalesError(err)
					}
				}
				resold = append(resold, ResoldTradeIn{
					ID:              ti.ID,
					SaleID:          saleID,
					InventoryItemID: ti.InventoryItemID,
					Brand:           ti.Brand,
					Model:           ti.Model,
					Imei:            ti.Imei,
					RamRom:          ti.RamRom,
					Color:           ti.Color,
					CreditValue:     ti.CreditValue,
					Mrp:             ti.Mrp,
					PurchaseID:      purchaseID,
					Status:          ti.ItemStatus,
				})
			}
		}
		// Alert maintenance (0067): the cancelled sale's receivable
		// resolves; the restocked devices regain aging eligibility; the
		// deleted trade-in devices' aging alerts resolve; the resold
		// hidden bills' (never-open) payables stay quiet; the store-wide
		// stock condition recomputes -- all in THIS transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_sale_alert($1)`, saleID); err != nil {
			return mapSalesError(err)
		}
		var cancelDeviceIDs []string
		if err := tx.QueryRow(ctx, `
                        SELECT coalesce(array_agg(inventory_item_id), '{}')
                          FROM public.sale_items WHERE sale_id = $1`, saleID).Scan(&cancelDeviceIDs); err != nil {
			return mapSalesError(err)
		}
		if len(cancelDeviceIDs) > 0 {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`, cancelDeviceIDs); err != nil {
				return mapSalesError(err)
			}
		}
		deletedDeviceIDs := make([]string, 0, len(tradeIns))
		for _, ti := range tradeIns {
			if ti.ItemStatus == "in_stock" {
				deletedDeviceIDs = append(deletedDeviceIDs, ti.InventoryItemID)
			}
		}
		if len(deletedDeviceIDs) > 0 {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`, deletedDeviceIDs); err != nil {
				return mapSalesError(err)
			}
		}
		if _, err := tx.Exec(ctx, `SELECT private.maintain_zero_stock_alert()`); err != nil {
			return mapSalesError(err)
		}
		result = CancelResult{Resold: resold}
		return nil
	})
	if err != nil {
		return CancelResult{}, err
	}
	return result, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Delete (the delete_sale port, 0023)
// ─────────────────────────────────────────────────────────────────────────────

// Delete permanently removes an unpaid, un-resold active sale: its whole
// trade-in graph (trade_in rows, hidden acquisition bills, the still-in-stock
// devices), the sale lines, and the bill itself — and re-activates the
// originating quotation (if any) whose sale graph no longer exists.
func (s *Service) Delete(ctx context.Context, actorID string, saleID string) error {
	if !uuidPattern.MatchString(saleID) {
		return saleNotFound()
	}
	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "sales.delete"); err != nil {
			return err
		}

		// 1. Lock the sale; the guard set reads in the reference's order.
		var status, saleFYID string
		var paid float64
		var proformaID *string
		err := tx.QueryRow(ctx, `
                        SELECT status, financial_year_id, paid, proforma_id
                          FROM public.sales WHERE id = $1 FOR UPDATE`, saleID).
			Scan(&status, &saleFYID, &paid, &proformaID)
		if errors.Is(err, pgx.ErrNoRows) {
			return saleRejected("Sale not found")
		}
		if err != nil {
			return internal(err)
		}
		if status != "active" {
			return saleRejected("Only an active sale can be deleted")
		}

		// 2. Lock the year (no counter consumed).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end
                          FROM private.lock_financial_year($1)`, saleFYID).
			Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return saleRejected("Cannot delete a sale in a closed financial year")
		}
		if fyStatus != "open" {
			return saleRejected("This financial year has not been opened yet")
		}

		// 3. Payment guards: no money may have moved against this bill.
		if paid > 0 {
			return saleRejected("Cannot delete: payment has already been received.")
		}
		var hasPayments bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.payments_in WHERE sale_id = $1)`, saleID).
			Scan(&hasPayments); err != nil {
			return internal(err)
		}
		if hasPayments {
			return saleRejected("Cannot delete: payment records exist for this sale.")
		}

		// 4. No trade-in device may have been resold meanwhile.
		var resoldCount int
		if err := tx.QueryRow(ctx, `
                        SELECT count(*) FROM public.trade_ins t
                          JOIN public.inventory_items i ON i.id = t.inventory_item_id
                         WHERE t.sale_id = $1
                           AND i.status IS DISTINCT FROM 'in_stock'`, saleID).Scan(&resoldCount); err != nil {
			return internal(err)
		}
		if resoldCount > 0 {
			return saleRejected("Cannot delete: trade-in device has already been resold.")
		}

		// 5. FK-safe deletion of the trade-in graphs: relationship rows
		// before the rows they reference. No lucky ordering required.
		tiRows, err := tx.Query(ctx, `
                        SELECT t.id, t.inventory_item_id FROM public.trade_ins t
                         WHERE t.sale_id = $1 ORDER BY t.id`, saleID)
		if err != nil {
			return internal(err)
		}
		type tiRef struct {
			ID              string
			InventoryItemID string
		}
		tradeIns := make([]tiRef, 0)
		for tiRows.Next() {
			var ti tiRef
			if err := tiRows.Scan(&ti.ID, &ti.InventoryItemID); err != nil {
				tiRows.Close()
				return internal(err)
			}
			tradeIns = append(tradeIns, ti)
		}
		if err := tiRows.Err(); err != nil {
			tiRows.Close()
			return internal(err)
		}
		tiRows.Close()
		for _, ti := range tradeIns {
			var purchaseID *string
			err := tx.QueryRow(ctx, `
                                SELECT p.purchase_id FROM public.purchase_items p
                                 WHERE p.inventory_item_id = $1
                                 ORDER BY p.purchase_id
                                 LIMIT 1`, ti.InventoryItemID).Scan(&purchaseID)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return internal(err)
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.trade_ins WHERE id = $1`, ti.ID); err != nil {
				return mapSalesError(err)
			}
			if purchaseID != nil {
				if _, err := tx.Exec(ctx,
					`DELETE FROM public.purchase_items WHERE purchase_id = $1`, *purchaseID); err != nil {
					return mapSalesError(err)
				}
				if _, err := tx.Exec(ctx,
					`DELETE FROM public.purchases WHERE id = $1`, *purchaseID); err != nil {
					return mapSalesError(err)
				}
			}
			if _, err := tx.Exec(ctx,
				`DELETE FROM public.inventory_items WHERE id = $1`, ti.InventoryItemID); err != nil {
				return mapSalesError(err)
			}
		}

		// 6. Restock the sold devices; remove the sale graph.
		var deleteDeviceIDs []string
		if err := tx.QueryRow(ctx, `
                        SELECT coalesce(array_agg(inventory_item_id), '{}')
                          FROM public.sale_items WHERE sale_id = $1`, saleID).Scan(&deleteDeviceIDs); err != nil {
			return mapSalesError(err)
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.inventory_items SET status = 'in_stock'
                         WHERE id IN (SELECT inventory_item_id FROM public.sale_items WHERE sale_id = $1)`,
			saleID); err != nil {
			return mapSalesError(err)
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.sale_items WHERE sale_id = $1`, saleID); err != nil {
			return mapSalesError(err)
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.sales WHERE id = $1`, saleID); err != nil {
			return mapSalesError(err)
		}

		// 7. The originating proforma (if any) becomes convertible again:
		// its sale graph no longer exists, so 'converted' would be a lie.
		if proformaID != nil {
			if _, err := tx.Exec(ctx, `
                                UPDATE public.proforma_invoices SET status = 'active'
                                 WHERE id = $1 AND status = 'converted'`, *proformaID); err != nil {
				return mapSalesError(err)
			}
		}

		// Alert maintenance (0067): the deleted sale's receivable and its
		// deleted trade-in graphs resolve (source deleted); the restocked
		// devices regain aging eligibility; the re-activated proforma's
		// old-quotation eligibility recomputes (it may be past its
		// threshold -- the maintain helper's visible_at handles it); the
		// stock condition recomputes -- all in THIS transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_sale_alert($1)`, saleID); err != nil {
			return mapSalesError(err)
		}
		if len(deleteDeviceIDs) > 0 {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`, deleteDeviceIDs); err != nil {
				return mapSalesError(err)
			}
		}
		if proformaID != nil {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_proforma_alert($1)`, *proformaID); err != nil {
				return mapSalesError(err)
			}
		}
		if _, err := tx.Exec(ctx, `SELECT private.maintain_zero_stock_alert()`); err != nil {
			return mapSalesError(err)
		}
		return nil
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// Validation + error mapping (the shared domain pattern)
// ─────────────────────────────────────────────────────────────────────────────

var (
	uuidPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)
	imeiPattern = regexp.MustCompile(`^[0-9]{15}$`)
)

func parseDate(value string) (time.Time, error) {
	return time.Parse("2006-01-02", value)
}

func uuidOrNull(value string) any {
	if value == "" {
		return nil
	}
	return value
}

// requirePermission runs the PostgreSQL-side permission guard (second
// challenge) inside the transaction.
func requirePermission(tx pgx.Tx, ctx context.Context, permission string) error {
	_, err := tx.Exec(ctx, "SELECT private.require_app_permission($1)", permission)
	if err != nil {
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "42501" {
			return apperrors.New("API_PERMISSION_DENIED", 403, apperrors.CategoryAuthorization,
				"You do not have permission to perform this action.")
		}
		return internal(err)
	}
	return nil
}

// saleRejected is a sale-flow business-rule rejection (the reference's P0001
// texts pass through verbatim — the UI surfaces them directly).
func saleRejected(message string) error {
	return apperrors.New("SALE_RULE_VIOLATION", 422, apperrors.CategoryBusinessRule, message)
}

// proformaRejected is the quotation-lifecycle sibling.
func proformaRejected(message string) error {
	return apperrors.New("PROFORMA_RULE_VIOLATION", 422, apperrors.CategoryBusinessRule, message)
}

func saleNotFound() error {
	return apperrors.New("SALE_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This sale does not exist.")
}

func proformaNotFound() error {
	return apperrors.New("PROFORMA_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This quotation does not exist.")
}

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// roundMoney normalizes a float64 money value to exact cents (2 decimal
// places) before any derivation or boundary comparison. The JSON wire
// parses decimals into float64 and unrounded float arithmetic can drift
// by 1 ulp (e.g. 200.50-100.20 = 100.29999999999999716 while the same
// value typed as 100.30 parses to 100.30000000000000426) — an exact-total
// payment would then be spuriously rejected by the boundary check.
// Rounding BOTH sides of every money comparison to cents makes the
// boundary exact by construction (the independent financial review's
// B-1 correction).
func roundMoney(v float64) float64 {
	return math.Round(v*100) / 100
}

// moneyText formats an amount exactly like the reference update_sale does
// (public.money_text — the product's canonical money rendering).
func moneyText(ctx context.Context, tx pgx.Tx, value float64) (string, error) {
	var text string
	if err := tx.QueryRow(ctx, `SELECT public.money_text($1::numeric)`, value).Scan(&text); err != nil {
		return "", err
	}
	return text, nil
}

// mapFyHelperError translates the claim/lock helpers' P0001 into the
// friendly not-found error.
func mapFyHelperError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "P0001" && pgErr.Message == "Financial year not found" {
		return apperrors.New("FINANCIAL_YEAR_NOT_FOUND", 404, apperrors.CategoryNotFound,
			"Financial year not found")
	}
	return internal(err)
}

// mapSalesError converts database guards into friendly errors: the in-stock
// IMEI unique index, the inventory identity trigger, and FK violations on
// the referenced party/bank/mode rows.
func mapSalesError(err error) error {
	if err == nil {
		return nil
	}
	if apperrors.As(err) != nil {
		return err
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23505":
			if pgErr.ConstraintName == "idx_unique_imei_in_stock" {
				return saleRejected(extractImei(pgErr.Message) +
					" is already in stock in the database.")
			}
		case "23514":
			// The identity-validation trigger's messages are already the
			// friendly product texts.
			return saleRejected(pgErr.Message)
		case "23503":
			return requestInvalid("The selected customer, bank account, or payment mode does not exist.")
		}
	}
	return internal(err)
}

// extractImei pulls the offending IMEI out of a unique-index violation
// detail ("Key (imei)=(…) already exists").
func extractImei(detail string) string {
	start := strings.Index(detail, "=(")
	end := strings.Index(detail, ")")
	if start >= 0 && end > start+2 {
		return detail[start+2 : end]
	}
	return "This IMEI"
}
