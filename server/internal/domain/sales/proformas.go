// Copyright (c) 2026 developerasaad
// All rights reserved.

package sales

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"fusionone.com/server/internal/domain/documents"
	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/keyset"
	"github.com/jackc/pgx/v5"
)

// ─────────────────────────────────────────────────────────────────────────────
// Reads (proformas)
// ─────────────────────────────────────────────────────────────────────────────

// ProformaPartyEmbed is the joined party summary the quotation surfaces
// carry (the detail page also uses the id and address).
type ProformaPartyEmbed struct {
	ID      string  `json:"id"`
	Name    string  `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

// ProformaRecord is one quotation row (the product's proformas contract).
type ProformaRecord struct {
	ID              string              `json:"id"`
	BillNumber      string              `json:"bill_number"`
	PartyID         string              `json:"party_id"`
	Party           *ProformaPartyEmbed `json:"parties"`
	Total           float64             `json:"total"`
	Discount        float64             `json:"discount"`
	TradeInCredit   float64             `json:"trade_in_credit"`
	FinalTotal      float64             `json:"final_total"`
	Date            string              `json:"date"`
	FinancialYearID string              `json:"financial_year_id"`
	Status          string              `json:"status"`
	CreatedAt       time.Time           `json:"created_at"`
}

const proformaColumns = `p.id, p.bill_number, p.party_id, p.total, p.discount,
       p.trade_in_credit, p.final_total, p.date, p.financial_year_id,
       p.status, p.created_at`

const proformaPartyColumns = `pt.id, pt.name, pt.number, pt.address`

func scanProforma(scanner interface{ Scan(...any) error }) (ProformaRecord, error) {
	var r ProformaRecord
	var date time.Time
	var partyID, partyName string
	var partyNumber, partyAddress *string
	if err := scanner.Scan(&r.ID, &r.BillNumber, &r.PartyID, &r.Total, &r.Discount,
		&r.TradeInCredit, &r.FinalTotal, &date, &r.FinancialYearID,
		&r.Status, &r.CreatedAt, &partyID, &partyName, &partyNumber, &partyAddress); err != nil {
		return ProformaRecord{}, err
	}
	r.Date = date.Format("2006-01-02")
	r.Party = &ProformaPartyEmbed{ID: partyID, Name: partyName, Number: partyNumber, Address: partyAddress}
	return r, nil
}

// ProformasPage is the bounded, server-paginated proformas list.
type ProformasPage struct {
	Items []ProformaRecord        `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// ListProformasPage returns one bounded page of the effective financial
// year's quotations, newest first. explicitFY is optional user intent
// (absent → the open year; closed-year id → historical context).
// Search matches the quotation number or the party name.
func (s *Service) ListProformasPage(ctx context.Context, explicitFY, search string, limit int, cursor string) (*ProformasPage, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 3)
	if !ok {
		return nil, requestInvalid("The proformas cursor is invalid.")
	}
	args := []any{eff.FinancialYear.ID}
	sanitized := keyset.SanitizeSearch(search)
	if sanitized != "" {
		args = append(args, "%"+keyset.EscapeLike(sanitized)+"%")
	} else {
		args = append(args, nil)
	}
	keysetPred := ""
	if parts != nil {
		if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
			return nil, requestInvalid("The proformas cursor is invalid.")
		}
		args = append(args, parts[0], parts[1], parts[2])
		keysetPred = ` AND (p.date, p.created_at, p.id) < ($3::date, $4::timestamptz, $5::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT `+proformaColumns+`, `+proformaPartyColumns+`
                  FROM public.proforma_invoices p
                  LEFT JOIN public.parties pt ON pt.id = p.party_id
                 WHERE p.financial_year_id = $1
                   AND ($2::text IS NULL OR p.bill_number ILIKE $2::text OR pt.name ILIKE $2::text)`+
		keysetPred+`
                 ORDER BY p.date DESC, p.created_at DESC, p.id
                 LIMIT $`+fmt.Sprint(len(args)), args...)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	out := make([]ProformaRecord, 0, limit)
	fetched := 0
	for rows.Next() {
		p, err := scanProforma(rows)
		if err != nil {
			return nil, internal(err)
		}
		fetched++
		if len(out) < limit {
			out = append(out, p)
		}
	}
	if err := rows.Err(); err != nil {
		return nil, internal(err)
	}
	page := keyset.PageInfo{}
	if fetched > limit && len(out) > 0 {
		last := out[len(out)-1]
		page = keyset.Finalize(fetched, limit, last.Date, last.CreatedAt.UTC().Format(time.RFC3339Nano), last.ID)
	}
	return &ProformasPage{Items: out, Page: page, FY: eff.Context()}, nil
}

// ProformaItemEmbed is the quoted device summary nested in a quotation line.
type ProformaItemEmbed struct {
	ID               string   `json:"id"`
	Brand            string   `json:"brand"`
	Model            string   `json:"model"`
	Imei             string   `json:"imei"`
	RamRom           *string  `json:"ram_rom"`
	Color            *string  `json:"color"`
	BaseSellingPrice *float64 `json:"base_selling_price"`
	Status           *string  `json:"status"`
}

// ProformaItem is one quoted line: qty/rate/value plus the quoted device.
type ProformaItem struct {
	ID              string             `json:"id"`
	Description     *string            `json:"description"`
	Qty             int                `json:"qty"`
	Rate            float64            `json:"rate"`
	Discount        float64            `json:"discount"`
	Value           float64            `json:"value"`
	InventoryItemID *string            `json:"inventory_item_id"`
	InventoryItem   *ProformaItemEmbed `json:"inventory_items"`
}

// ProformaTradeIn is one proposed trade-in line of the quotation.
type ProformaTradeIn struct {
	ID          string  `json:"id"`
	Description string  `json:"description"`
	Qty         *int    `json:"qty"`
	Rate        float64 `json:"rate"`
	Value       float64 `json:"value"`
}

// ConvertedSale is the sale a quotation was converted into (the
// lifecycle link the detail surface renders; nil while unconverted).
type ConvertedSale struct {
	ID         string `json:"id"`
	BillNumber string `json:"bill_number"`
	Status     string `json:"status"`
}

// ProformaDetail is the single-quotation surface.
type ProformaDetail struct {
	Proforma      *ProformaRecord            `json:"proforma"`
	Items         []ProformaItem             `json:"items"`
	TradeIns      []ProformaTradeIn          `json:"trade_ins"`
	ConvertedSale *ConvertedSale             `json:"converted_sale"`
	Store         json.RawMessage            `json:"store"`
	Document      *documents.DocumentVersion `json:"document"`
}

// ProformaAggregate is the decoded quotation aggregate (ONE consolidated
// statement): the record, the quoted lines with their devices, the
// proposed trade-ins, the converted-sale link, and the record's OWN FY
// context.
type ProformaAggregate struct {
	Proforma      *ProformaRecord         `json:"proforma"`
	Items         []ProformaItem          `json:"items"`
	TradeIns      []ProformaTradeIn       `json:"trade_ins"`
	ConvertedSale *ConvertedSale          `json:"converted_sale"`
	FY            financialyear.FYContext `json:"fy"`
}

// ProformaCounts back the read-only surface's dialogs.
type ProformaCounts struct {
	Items    int `json:"items"`
	TradeIns int `json:"trade_ins"`
}

// ProformaActions is the authoritative quotation action surface.
type ProformaActions struct {
	Convert bool `json:"convert"`
	Edit    bool `json:"edit"`
	Void    bool `json:"void"`
}

// ProformaView is the compact read-only quotation detail contract.
type ProformaView struct {
	Proforma      *ProformaRecord            `json:"proforma"`
	Counts        ProformaCounts             `json:"counts"`
	Actions       ProformaActions            `json:"actions"`
	ConvertedSale *ConvertedSale             `json:"converted_sale"`
	FY            financialyear.FYContext    `json:"fy"`
	Document      *documents.DocumentVersion `json:"document"`
}

// ProformaEditView is the editable representation (the Edit route only).
type ProformaEditView struct {
	Proforma *ProformaRecord         `json:"proforma"`
	Items    []ProformaItem          `json:"items"`
	TradeIns []ProformaTradeIn       `json:"trade_ins"`
	FY       financialyear.FYContext `json:"fy"`
}

// loadProformaAggregate loads the complete quotation aggregate in ONE
// consolidated statement.
func (s *Service) loadProformaAggregate(ctx context.Context, proformaID string) (*ProformaAggregate, error) {
	if !uuidPattern.MatchString(proformaID) {
		return nil, proformaNotFound()
	}
	var raw json.RawMessage
	err := s.pool.QueryRow(ctx, `
                SELECT jsonb_build_object(
                        'proforma', (
                                SELECT jsonb_build_object(
                                        'id', p.id, 'bill_number', p.bill_number, 'party_id', p.party_id,
                                        'parties', CASE WHEN pt.id IS NULL THEN NULL
                                                ELSE jsonb_build_object('id', pt.id, 'name', pt.name, 'number', pt.number, 'address', pt.address) END,
                                        'total', p.total, 'discount', p.discount, 'trade_in_credit', p.trade_in_credit,
                                        'final_total', p.final_total, 'date', to_char(p.date, 'YYYY-MM-DD'),
                                        'financial_year_id', p.financial_year_id, 'status', p.status,
                                        'created_at', to_char(p.created_at, 'YYYY-MM-DD"T"HH24:MI:SS.USZ'))
                                  FROM public.proforma_invoices p
                                  LEFT JOIN public.parties pt ON pt.id = p.party_id
                                 WHERE p.id = $1),
                        'items', COALESCE((
                                SELECT jsonb_agg(jsonb_build_object(
                                        'id', pi.id, 'description', pi.description, 'qty', pi.qty,
                                        'rate', pi.rate, 'discount', pi.discount, 'value', pi.value,
                                        'inventory_item_id', pi.inventory_item_id,
                                        'inventory_items', CASE WHEN i.id IS NULL THEN NULL
                                                ELSE jsonb_build_object('id', i.id, 'brand', i.brand, 'model', i.model,
                                                        'imei', i.imei, 'ram_rom', i.ram_rom, 'color', i.color,
                                                        'base_selling_price', i.base_selling_price, 'status', i.status) END))
                                  FROM public.proforma_invoice_items pi
                                  LEFT JOIN public.inventory_items i ON i.id = pi.inventory_item_id
                                 WHERE pi.proforma_invoice_id = $1), '[]'::jsonb),
                        'trade_ins', COALESCE((
                                SELECT jsonb_agg(jsonb_build_object(
                                        'id', ptid.id, 'description', ptid.description, 'qty', ptid.qty,
                                        'rate', ptid.rate, 'value', ptid.value))
                                  FROM public.proforma_trade_ins ptid
                                 WHERE ptid.proforma_invoice_id = $1), '[]'::jsonb),
                        'converted_sale', (
                                SELECT jsonb_build_object('id', cs.id, 'bill_number', cs.bill_number, 'status', cs.status)
                                  FROM public.sales cs
                                 WHERE cs.proforma_id = $1
                                 ORDER BY cs.created_at DESC LIMIT 1),
                        'fy', (SELECT jsonb_build_object(
                                        'id', fy.id,
                                        'start_date', to_char(fy.start_date, 'YYYY-MM-DD'),
                                        'end_date', to_char(fy.end_date, 'YYYY-MM-DD'),
                                        'status', fy.status,
                                        'label', to_char(fy.start_date, 'YYYY') || '-' || to_char(fy.end_date, 'YY'))
                                  FROM public.financial_years fy
                                 WHERE fy.id = (SELECT financial_year_id FROM public.proforma_invoices WHERE id = $1))
                )`, proformaID).Scan(&raw)
	if err != nil {
		return nil, internal(err)
	}
	var agg ProformaAggregate
	if err := json.Unmarshal(raw, &agg); err != nil {
		return nil, internal(err)
	}
	if agg.Proforma == nil {
		return nil, proformaNotFound()
	}
	agg.FY.ReadOnly = agg.FY.Status != "open"
	return &agg, nil
}

// ViewProforma returns the compact read-only quotation surface: record,
// counts, authoritative capabilities, the converted-sale link, and the
// record's FY context.
func (s *Service) ViewProforma(ctx context.Context, proformaID string) (*ProformaView, error) {
	agg, err := s.loadProformaAggregate(ctx, proformaID)
	if err != nil {
		return nil, err
	}
	active := agg.Proforma.Status == "active"
	fyOpen := agg.FY.Status == "open"
	return &ProformaView{
		Proforma: agg.Proforma,
		Counts:   ProformaCounts{Items: len(agg.Items), TradeIns: len(agg.TradeIns)},
		Actions: ProformaActions{
			Convert: active && fyOpen,
			Edit:    active && fyOpen,
			Void:    active && fyOpen,
		},
		ConvertedSale: agg.ConvertedSale,
		FY:            agg.FY,
	}, nil
}

// EditProformaView returns the complete editable quotation representation
// (the Edit route only).
func (s *Service) EditProformaView(ctx context.Context, proformaID string) (*ProformaEditView, error) {
	agg, err := s.loadProformaAggregate(ctx, proformaID)
	if err != nil {
		return nil, err
	}
	return &ProformaEditView{Proforma: agg.Proforma, Items: agg.Items, TradeIns: agg.TradeIns, FY: agg.FY}, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// CreateProforma (the create_proforma port, 0023/0028)
// ─────────────────────────────────────────────────────────────────────────────

// ProformaItemInput is one quoted line: a REAL in-stock device of the whole
// current stock plus the quoted rate.
type ProformaItemInput struct {
	InventoryItemID string   `json:"inventory_item_id"`
	Rate            *float64 `json:"rate"`
}

// ProformaTradeInInput is one proposed trade-in (a free-text allowance line).
type ProformaTradeInInput struct {
	Description string   `json:"description"`
	Qty         *int     `json:"qty"`
	Rate        *float64 `json:"rate"`
}

// CreateProformaInput is the quotation payload. Totals are ignored — the
// server computes them from the lines.
type CreateProformaInput struct {
	FinancialYearID string                 `json:"financial_year_id"`
	PartyID         string                 `json:"party_id"`
	Date            string                 `json:"date"`
	Discount        *float64               `json:"discount"`
	Items           []ProformaItemInput    `json:"items"`
	TradeIns        []ProformaTradeInInput `json:"trade_ins"`
}

// ProformaCreateResult is the create outcome (the RPC's return shape).
type ProformaCreateResult struct {
	ProformaID string `json:"proforma_id"`
	BillNumber string `json:"bill_number"`
}

// CreateProforma records one quotation in a single transaction: the FY
// serialization point (claim_proforma_bill_number), the reference/date/
// discount/line guards, the in-stock availability of every quoted device,
// the header + line + trade-in writes, and the recompute of the totals.
func (s *Service) CreateProforma(ctx context.Context, actorID string, input CreateProformaInput) (ProformaCreateResult, error) {
	// Shape guards the reference RPC got from casts.
	if input.FinancialYearID != "" && !uuidPattern.MatchString(input.FinancialYearID) {
		return ProformaCreateResult{}, requestInvalid("A valid financial year is required.")
	}
	if !uuidPattern.MatchString(input.PartyID) {
		return ProformaCreateResult{}, requestInvalid("A valid customer is required.")
	}
	for _, item := range input.Items {
		if !uuidPattern.MatchString(item.InventoryItemID) {
			return ProformaCreateResult{}, requestInvalid("A valid inventory item is required on every quoted line.")
		}
	}

	// The effective FY: explicit intent when supplied, else the open
	// year (server-authoritative default). The claim re-validates under
	// the serialization lock, so a racing close still fails safely.
	fyID := input.FinancialYearID
	if fyID == "" {
		eff, err := s.fy.ResolveEffective(ctx, "")
		if err != nil {
			return ProformaCreateResult{}, err
		}
		fyID = eff.FinancialYear.ID
	}

	var result ProformaCreateResult
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "proformas.create"); err != nil {
			return err
		}

		// 1. The serialization point: lock the FY row and consume the
		// quotation number atomically (only when the year is open).
		var claimedNumber *string
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT bill_number, fy_status, fy_start, fy_end
                          FROM private.claim_proforma_bill_number($1)`, fyID).
			Scan(&claimedNumber, &fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return proformaRejected("Cannot operate on a closed financial year")
		}
		if fyStatus != "open" {
			return proformaRejected("This financial year has not been opened yet")
		}
		billNumber := *claimedNumber
		billDate, err := parseDate(input.Date)
		if err != nil {
			return requestInvalid("A valid quotation date is required.")
		}
		if billDate.Before(fyStart) || billDate.After(fyEnd) {
			return proformaRejected(fmt.Sprintf("Date must be within the financial year (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}

		// 2. Reference + discount + line-count guards.
		var exists bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.parties WHERE id = $1)`, input.PartyID).Scan(&exists); err != nil {
			return internal(err)
		}
		if !exists {
			return proformaRejected("Customer not found")
		}
		discount := 0.0
		if input.Discount != nil {
			discount = *input.Discount
		}
		if discount < 0 {
			return proformaRejected("Discount cannot be negative")
		}
		if len(input.Items) == 0 {
			return proformaRejected("A quotation needs at least one item")
		}

		// 3. Every line needs a device and a non-negative rate.
		for _, item := range input.Items {
			if item.Rate == nil || math.IsNaN(*item.Rate) || math.IsInf(*item.Rate, 0) || *item.Rate < 0 {
				return proformaRejected("Each quoted item needs an inventory item and a non-negative rate")
			}
		}

		// 4. Quoted devices are REAL in-stock devices of the whole current
		// stock (canonical devices: any acquisition year — the year of the
		// quotation does not restrict the year the device entered stock).
		deviceIDs := make([]string, 0, len(input.Items))
		for _, item := range input.Items {
			deviceIDs = append(deviceIDs, item.InventoryItemID)
		}
		var notInStock int
		if err := tx.QueryRow(ctx, `
                        SELECT count(*) FROM unnest($1::uuid[]) AS x
                         WHERE NOT EXISTS (
                               SELECT 1 FROM public.inventory_items i
                                WHERE i.id = x AND i.status = 'in_stock')`, deviceIDs).
			Scan(&notInStock); err != nil {
			return internal(err)
		}
		if notInStock > 0 {
			return proformaRejected("One or more quoted items are no longer available in stock.")
		}

		// 5. No device quoted twice.
		seenDevices := make(map[string]bool, len(input.Items))
		for _, item := range input.Items {
			if seenDevices[item.InventoryItemID] {
				return proformaRejected("The same device cannot be quoted twice")
			}
			seenDevices[item.InventoryItemID] = true
		}

		// 6. Proposed trade-ins: description required, non-negative rate,
		// whole-number quantity of at least 1.
		for _, ti := range input.TradeIns {
			if strings.TrimSpace(ti.Description) == "" {
				return proformaRejected("Trade-in description is required")
			}
			rate := 0.0
			if ti.Rate != nil {
				rate = *ti.Rate
			}
			if rate < 0 {
				return proformaRejected("Trade-in rate cannot be negative")
			}
			if ti.Qty != nil && *ti.Qty < 1 {
				return proformaRejected("Trade-in quantity must be a whole number of at least 1")
			}
		}

		// 7. The header (placeholder totals — recomputed below in the same
		// transaction, exactly like the reference).
		var proformaID string
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.proforma_invoices
                               (bill_number, party_id, total, discount, trade_in_credit, final_total,
                                date, financial_year_id, status)
                        VALUES ($1, $2, 0, 0, 0, 0, $3, $4, 'active')
                        RETURNING id`,
			billNumber, input.PartyID, billDate, fyID).Scan(&proformaID); err != nil {
			return mapSalesError(err)
		}

		// 8. The quoted lines (qty 1, value = rate — the preserved snapshot).
		for _, item := range input.Items {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.proforma_invoice_items
                                       (proforma_invoice_id, inventory_item_id, description, qty, rate, discount, value)
                                VALUES ($1, $2, NULL, 1, $3, 0, $3)`,
				proformaID, item.InventoryItemID, *item.Rate); err != nil {
				return mapSalesError(err)
			}
		}
		total := 0.0
		for _, item := range input.Items {
			total += *item.Rate
		}

		// 9. The proposed trade-ins (qty defaults to 1; value = qty × rate).
		credit := 0.0
		for _, ti := range input.TradeIns {
			qty := 1
			if ti.Qty != nil {
				qty = *ti.Qty
			}
			rate := 0.0
			if ti.Rate != nil {
				rate = *ti.Rate
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.proforma_trade_ins
                                       (proforma_invoice_id, description, qty, rate, value)
                                VALUES ($1, $2, $3, $4, $5)`,
				proformaID, ti.Description, qty, rate, float64(qty)*rate); err != nil {
				return mapSalesError(err)
			}
			credit += float64(qty) * rate
		}

		// 10. Recompute the header totals.
		final := total - discount - credit
		if final < 0 {
			final = 0
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.proforma_invoices
                           SET total = $2, discount = $3, trade_in_credit = $4, final_total = $5
                         WHERE id = $1`,
			proformaID, total, discount, credit, final); err != nil {
			return mapSalesError(err)
		}

		// 11. The transactional auto-send intent (0028 behavior).
		if _, err := tx.Exec(ctx,
			`SELECT private.create_auto_invoice_job('proforma', $1)`, proformaID); err != nil {
			return mapSalesError(err)
		}

		// 12. Alert maintenance (0067): register the old-quotation
		// eligibility (visible from date + 30 days) -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_proforma_alert($1)`, proformaID); err != nil {
			return mapSalesError(err)
		}

		result = ProformaCreateResult{ProformaID: proformaID, BillNumber: billNumber}
		return nil
	})
	if err != nil {
		return ProformaCreateResult{}, err
	}
	return result, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// UpdateProforma (the update_proforma port, 0023)
// ─────────────────────────────────────────────────────────────────────────────

// UpdateProformaInput re-states a quotation's commercial content wholesale.
type UpdateProformaInput struct {
	ProformaID string                 `json:"proforma_id"`
	PartyID    string                 `json:"party_id"`
	Date       string                 `json:"date"`
	Discount   *float64               `json:"discount"`
	Items      []ProformaItemInput    `json:"items"`
	TradeIns   []ProformaTradeInInput `json:"trade_ins"`
}

// UpdateProforma replaces an active quotation's lines and proposed trade-ins
// wholesale (same transaction) and recomputes the header totals. The guard
// order mirrors the reference exactly: the combined line check fires before
// the duplicate-device and empty-items checks.
func (s *Service) UpdateProforma(ctx context.Context, actorID string, input UpdateProformaInput) error {
	if !uuidPattern.MatchString(input.ProformaID) {
		return proformaNotFound()
	}
	if !uuidPattern.MatchString(input.PartyID) {
		return requestInvalid("A valid customer is required.")
	}
	billDate, err := parseDate(input.Date)
	if err != nil {
		return requestInvalid("A valid quotation date is required.")
	}
	for _, item := range input.Items {
		if !uuidPattern.MatchString(item.InventoryItemID) {
			return requestInvalid("A valid inventory item is required on every quoted line.")
		}
	}

	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "proformas.update"); err != nil {
			return err
		}

		// 1. Lock the quotation; validate status.
		var pStatus, pFYID string
		err := tx.QueryRow(ctx, `
                        SELECT status, financial_year_id FROM public.proforma_invoices
                         WHERE id = $1 FOR UPDATE`, input.ProformaID).Scan(&pStatus, &pFYID)
		if errors.Is(err, pgx.ErrNoRows) {
			return proformaRejected("Proforma not found")
		}
		if err != nil {
			return internal(err)
		}
		if pStatus != "active" {
			return proformaRejected(fmt.Sprintf(
				"Only an active proforma can be edited (current status: %s)", pStatus))
		}

		// 2. Lock the year (no counter consumed).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end
                          FROM private.lock_financial_year($1)`, pFYID).
			Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return proformaRejected("Cannot edit a proforma in a closed financial year")
		}
		if fyStatus != "open" {
			return proformaRejected("This financial year has not been opened yet")
		}

		// 3. Date within the year, party, discount.
		if billDate.Before(fyStart) || billDate.After(fyEnd) {
			return proformaRejected(fmt.Sprintf("Date must be within the financial year (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}
		var exists bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.parties WHERE id = $1)`, input.PartyID).Scan(&exists); err != nil {
			return internal(err)
		}
		if !exists {
			return proformaRejected("Customer not found")
		}
		discount := 0.0
		if input.Discount != nil {
			discount = *input.Discount
		}
		if discount < 0 {
			return proformaRejected("Discount cannot be negative")
		}

		// 4. The combined line check (the update flow's single text: a bad
		// rate, a missing device, or an unavailable device all surface the
		// availability message — the reference's exact ordering).
		badLines := 0
		var checkIDs []string
		for _, item := range input.Items {
			if item.Rate == nil || math.IsNaN(*item.Rate) || math.IsInf(*item.Rate, 0) || *item.Rate < 0 {
				badLines++
				continue
			}
			checkIDs = append(checkIDs, item.InventoryItemID)
		}
		if len(checkIDs) > 0 {
			var notInStock int
			if err := tx.QueryRow(ctx, `
                                SELECT count(*) FROM unnest($1::uuid[]) AS x
                                 WHERE NOT EXISTS (
                                       SELECT 1 FROM public.inventory_items i
                                        WHERE i.id = x AND i.status = 'in_stock')`, checkIDs).
				Scan(&notInStock); err != nil {
				return internal(err)
			}
			badLines += notInStock
		}
		if badLines > 0 {
			return proformaRejected("One or more quoted items are no longer available in stock.")
		}

		// 5. No device quoted twice.
		seenDevices := make(map[string]bool, len(input.Items))
		for _, item := range input.Items {
			if seenDevices[item.InventoryItemID] {
				return proformaRejected("The same device cannot be quoted twice")
			}
			seenDevices[item.InventoryItemID] = true
		}

		// 6. The empty-items guard comes AFTER the checks above (the
		// reference's exact ordering).
		if len(input.Items) == 0 {
			return proformaRejected("A quotation needs at least one item")
		}

		// 7. Proposed trade-ins.
		for _, ti := range input.TradeIns {
			if strings.TrimSpace(ti.Description) == "" {
				return proformaRejected("Trade-in description is required")
			}
			rate := 0.0
			if ti.Rate != nil {
				rate = *ti.Rate
			}
			if rate < 0 {
				return proformaRejected("Trade-in rate cannot be negative")
			}
			if ti.Qty != nil && *ti.Qty < 1 {
				return proformaRejected("Trade-in quantity must be a whole number of at least 1")
			}
		}

		// 8. Replace lines + proposed trade-ins wholesale (same transaction).
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.proforma_invoice_items WHERE proforma_invoice_id = $1`, input.ProformaID); err != nil {
			return mapSalesError(err)
		}
		if _, err := tx.Exec(ctx,
			`DELETE FROM public.proforma_trade_ins WHERE proforma_invoice_id = $1`, input.ProformaID); err != nil {
			return mapSalesError(err)
		}
		total := 0.0
		for _, item := range input.Items {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.proforma_invoice_items
                                       (proforma_invoice_id, inventory_item_id, description, qty, rate, discount, value)
                                VALUES ($1, $2, NULL, 1, $3, 0, $3)`,
				input.ProformaID, item.InventoryItemID, *item.Rate); err != nil {
				return mapSalesError(err)
			}
			total += *item.Rate
		}
		credit := 0.0
		for _, ti := range input.TradeIns {
			qty := 1
			if ti.Qty != nil {
				qty = *ti.Qty
			}
			rate := 0.0
			if ti.Rate != nil {
				rate = *ti.Rate
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.proforma_trade_ins
                                       (proforma_invoice_id, description, qty, rate, value)
                                VALUES ($1, $2, $3, $4, $5)`,
				input.ProformaID, ti.Description, qty, rate, float64(qty)*rate); err != nil {
				return mapSalesError(err)
			}
			credit += float64(qty) * rate
		}

		// 9. Recompute + the header update.
		final := total - discount - credit
		if final < 0 {
			final = 0
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.proforma_invoices
                           SET party_id = $2, date = $3, discount = $4,
                               total = $5, trade_in_credit = $6, final_total = $7
                         WHERE id = $1`,
			input.ProformaID, input.PartyID, billDate, discount, total, credit, final); err != nil {
			return mapSalesError(err)
		}

		// Alert maintenance (0067): the re-stated quotation (thresholds
		// recompute when the date moved) -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_proforma_alert($1)`, input.ProformaID); err != nil {
			return mapSalesError(err)
		}
		return nil
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// VoidProforma (the void_proforma port, 0023)
// ─────────────────────────────────────────────────────────────────────────────

// VoidProforma retires an active quotation (status 'void'). Nothing else is
// touched — the quoted devices stay in stock for other sales.
func (s *Service) VoidProforma(ctx context.Context, actorID string, proformaID string) error {
	if !uuidPattern.MatchString(proformaID) {
		return proformaNotFound()
	}
	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "proformas.void"); err != nil {
			return err
		}

		// 1. Lock the quotation; validate status.
		var pStatus, pFYID string
		err := tx.QueryRow(ctx, `
                        SELECT status, financial_year_id FROM public.proforma_invoices
                         WHERE id = $1 FOR UPDATE`, proformaID).Scan(&pStatus, &pFYID)
		if errors.Is(err, pgx.ErrNoRows) {
			return proformaRejected("Proforma not found")
		}
		if err != nil {
			return internal(err)
		}
		if pStatus != "active" {
			return proformaRejected(fmt.Sprintf(
				"Only an active proforma can be voided (current status: %s)", pStatus))
		}

		// 2. Lock the year (no counter consumed).
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT fy_status, fy_start, fy_end
                          FROM private.lock_financial_year($1)`, pFYID).
			Scan(&fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return proformaRejected("Cannot void a proforma in a closed financial year")
		}
		if fyStatus != "open" {
			return proformaRejected("This financial year has not been opened yet")
		}

		// 3. Void.
		if _, err := tx.Exec(ctx,
			`UPDATE public.proforma_invoices SET status = 'void' WHERE id = $1`, proformaID); err != nil {
			return mapSalesError(err)
		}

		// Alert maintenance (0067): the voided quotation's old-proforma
		// condition resolves -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_proforma_alert($1)`, proformaID); err != nil {
			return mapSalesError(err)
		}
		return nil
	})
}
