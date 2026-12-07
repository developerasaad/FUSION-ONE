// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package purchases owns the supplier purchase-bill domain: bill creation
// with mixed line types (Type A — existing-device linkage; Type B — new
// devices), subsequent payments, and trade-in recovery bills. One bill =
// one transaction: the financial-year serialization point, validation,
// inventory effects, payment/ledger rows, and the transactional auto-send
// intent all commit or roll back together (the create_purchase /
// pay_purchase / create_trade_in_purchase_bill ports, migrations
// 0020/0022/0023/0028).
package purchases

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

// Service implements the purchase-bill domain.
type Service struct {
	pool *database.Pool
	fy   *financialyear.Resolver
}

// NewService creates the purchases service.
func NewService(pool *database.Pool, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, fy: fy}
}

// ─────────────────────────────────────────────────────────────────────────────
// Reads
// ─────────────────────────────────────────────────────────────────────────────

// PartyEmbed is the joined party summary the bill surfaces carry.
type PartyEmbed struct {
	Name    string  `json:"name"`
	Number  *string `json:"number"`
	Address *string `json:"address"`
}

// Record is one purchase bill row (the product's purchases contract).
type Record struct {
	ID              string      `json:"id"`
	BillNumber      string      `json:"bill_number"`
	PartyID         string      `json:"party_id"`
	Party           *PartyEmbed `json:"parties"`
	Total           float64     `json:"total"`
	Paid            float64     `json:"paid"`
	Due             float64     `json:"due"`
	BankAccountID   string      `json:"bank_account_id"`
	PaymentModeID   *string     `json:"payment_mode_id"`
	Date            string      `json:"date"`
	FinancialYearID string      `json:"financial_year_id"`
	Status          string      `json:"status"`
	CreatedAt       time.Time   `json:"created_at"`
}

const recordColumns = `p.id, p.bill_number, p.party_id, p.total, p.paid, p.due,
       p.bank_account_id, p.payment_mode_id, p.date, p.financial_year_id,
       p.status, p.created_at`

const partyColumns = `pt.name, pt.number, pt.address`

func scanRecord(scanner interface{ Scan(...any) error }) (Record, error) {
	var r Record
	var date time.Time
	var partyName string
	var partyNumber, partyAddress *string
	if err := scanner.Scan(&r.ID, &r.BillNumber, &r.PartyID, &r.Total, &r.Paid, &r.Due,
		&r.BankAccountID, &r.PaymentModeID, &date, &r.FinancialYearID,
		&r.Status, &r.CreatedAt, &partyName, &partyNumber, &partyAddress); err != nil {
		return Record{}, err
	}
	r.Date = date.Format("2006-01-02")
	r.Party = &PartyEmbed{Name: partyName, Number: partyNumber, Address: partyAddress}
	return r, nil
}

// ListOptions carries one purchases-list page request's explicit intent.
type ListOptions struct {
	PartyID string
	Search  string
	Limit   int
	Cursor  string
}

// PurchasesPage is the bounded, server-paginated purchases list.
type PurchasesPage struct {
	Items []Record                `json:"items"`
	Page  keyset.PageInfo         `json:"page"`
	FY    financialyear.FYContext `json:"fy"`
}

// ListPage returns one bounded page of the effective financial year's
// purchase bills, newest bill date first. explicitFY is optional user
// intent (absent → the open year; closed-year id → historical context).
// Search matches the bill number or the party name.
func (s *Service) ListPage(ctx context.Context, explicitFY string, opts ListOptions) (*PurchasesPage, error) {
	eff, err := s.fy.ResolveEffective(ctx, explicitFY)
	if err != nil {
		return nil, err
	}
	if opts.PartyID != "" && !uuidPattern.MatchString(opts.PartyID) {
		return nil, requestInvalid("party_id must be a valid id.")
	}
	limit := keyset.ClampLimit("", opts.Limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(opts.Cursor, 3)
	if !ok {
		return nil, requestInvalid("The purchases cursor is invalid.")
	}
	args := []any{eff.FinancialYear.ID, uuidOrNull(opts.PartyID)}
	search := keyset.SanitizeSearch(opts.Search)
	if search != "" {
		args = append(args, "%"+keyset.EscapeLike(search)+"%")
	} else {
		args = append(args, nil)
	}
	keysetPred := ""
	if parts != nil {
		if _, err := time.Parse("2006-01-02", parts[0]); err != nil {
			return nil, requestInvalid("The purchases cursor is invalid.")
		}
		args = append(args, parts[0], parts[1], parts[2])
		keysetPred = ` AND (p.date, p.created_at, p.id) < ($4::date, $5::timestamptz, $6::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT `+recordColumns+`, `+partyColumns+`
                  FROM public.purchases p
                  LEFT JOIN public.parties pt ON pt.id = p.party_id
                 WHERE p.financial_year_id = $1
                   AND ($2::uuid IS NULL OR p.party_id = $2::uuid)
                   AND ($3::text IS NULL OR p.bill_number ILIKE $3::text OR pt.name ILIKE $3::text)`+
		keysetPred+`
                 ORDER BY p.date DESC, p.created_at DESC, p.id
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
	page := keyset.PageInfo{}
	if fetched > limit && len(out) > 0 {
		last := out[len(out)-1]
		page = keyset.Finalize(fetched, limit, last.Date, last.CreatedAt.UTC().Format(time.RFC3339Nano), last.ID)
	}
	return &PurchasesPage{Items: out, Page: page, FY: eff.Context()}, nil
}

// ItemEmbed is the device summary nested in a bill's line item.
type ItemEmbed struct {
	Brand         string   `json:"brand"`
	Model         string   `json:"model"`
	Imei          string   `json:"imei"`
	RamRom        *string  `json:"ram_rom"`
	Color         *string  `json:"color"`
	PurchasePrice *float64 `json:"purchase_price"`
	Status        *string  `json:"status"`
}

// Item is one bill line: the recorded cost snapshot plus its device.
type Item struct {
	ID            string     `json:"id"`
	ItemCost      *float64   `json:"item_cost"`
	InventoryItem *ItemEmbed `json:"inventory_items"`
}

// PurchaseView is the compact read-only purchase detail contract: the
// record, the line count, the authoritative capabilities, the record's FY
// context, and the canonical document version (client PDF-cache
// validator) when the document service is wired.
type PurchaseView struct {
	Purchase *Record                    `json:"purchase"`
	Items    int                        `json:"items"`
	Actions  PurchaseActions            `json:"actions"`
	FY       financialyear.FYContext    `json:"fy"`
	Document *documents.DocumentVersion `json:"document"`
}

// PurchaseActions is the authoritative bill action surface.
type PurchaseActions struct {
	Pay      bool `json:"pay"`
	Payments bool `json:"payments"`
}

// View returns the compact read-only purchase bill surface (ONE
// consolidated statement).
func (s *Service) View(ctx context.Context, purchaseID string) (*PurchaseView, error) {
	if !uuidPattern.MatchString(purchaseID) {
		return nil, notFound()
	}
	var raw json.RawMessage
	err := s.pool.QueryRow(ctx, `
                SELECT jsonb_build_object(
                        'purchase', jsonb_build_object(
                                'id', p.id, 'bill_number', p.bill_number, 'party_id', p.party_id,
                                'parties', CASE WHEN pt.id IS NULL THEN NULL
                                        ELSE jsonb_build_object('name', pt.name, 'number', pt.number, 'address', pt.address) END,
                                'total', p.total, 'paid', p.paid, 'due', p.due,
                                'bank_account_id', p.bank_account_id, 'payment_mode_id', p.payment_mode_id,
                                'date', to_char(p.date, 'YYYY-MM-DD'),
                                'financial_year_id', p.financial_year_id, 'status', p.status),
                        'items', (SELECT count(*) FROM public.purchase_items pi WHERE pi.purchase_id = p.id),
                        'fy', jsonb_build_object(
                                'id', fy.id,
                                'start_date', to_char(fy.start_date, 'YYYY-MM-DD'),
                                'end_date', to_char(fy.end_date, 'YYYY-MM-DD'),
                                'status', fy.status,
                                'label', to_char(fy.start_date, 'YYYY') || '-' || to_char(fy.end_date, 'YY')),
                        'open_fy_exists', EXISTS (SELECT 1 FROM public.financial_years WHERE status = 'open')
                )
                  FROM public.purchases p
                  LEFT JOIN public.parties pt ON pt.id = p.party_id
                  JOIN public.financial_years fy ON fy.id = p.financial_year_id
                 WHERE p.id = $1`, purchaseID).Scan(&raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, notFound()
	}
	if err != nil {
		return nil, internal(err)
	}
	var decoded struct {
		Purchase *Record                 `json:"purchase"`
		Items    int                     `json:"items"`
		FY       financialyear.FYContext `json:"fy"`
		OpenFY   bool                    `json:"open_fy_exists"`
	}
	if err := json.Unmarshal(raw, &decoded); err != nil {
		return nil, internal(err)
	}
	if decoded.Purchase == nil {
		return nil, notFound()
	}
	decoded.FY.ReadOnly = decoded.FY.Status != "open"
	active := decoded.Purchase.Status == "active"
	return &PurchaseView{
		Purchase: decoded.Purchase,
		Items:    decoded.Items,
		Actions: PurchaseActions{
			Pay:      active && decoded.Purchase.Due > 0 && decoded.OpenFY,
			Payments: active,
		},
		FY: decoded.FY,
	}, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Create (the create_purchase port)
// ─────────────────────────────────────────────────────────────────────────────

// LineInput is one bill line. A line carrying InventoryItemID is a Type A
// existing-device linkage (identity comes from the inventory record; only
// the confirmed cost is entered); a line without it is a Type B new-device
// description. The distinction is explicit, never inferred.
type LineInput struct {
	InventoryItemID  string   `json:"inventory_item_id"`
	Brand            string   `json:"brand"`
	Model            string   `json:"model"`
	Imei             string   `json:"imei"`
	RamRom           string   `json:"ram_rom"`
	Color            string   `json:"color"`
	PurchasePrice    *float64 `json:"purchase_price"`
	BaseSellingPrice *float64 `json:"base_selling_price"`
}

// CreateInput is the bill payload. Total/Due are ignored — the server
// computes the authoritative total from the lines (the RPC contract).
type CreateInput struct {
	PartyID         string      `json:"party_id"`
	Date            string      `json:"date"`
	BankAccountID   string      `json:"bank_account_id"`
	PaymentModeID   string      `json:"payment_mode_id"`
	FinancialYearID string      `json:"financial_year_id"`
	Paid            *float64    `json:"paid"`
	Items           []LineInput `json:"items"`
}

// CreateResult is the create outcome (the RPC's return shape).
type CreateResult struct {
	PurchaseID string `json:"purchase_id"`
	BillNumber string `json:"bill_number"`
}

// Create records one supplier bill in a single transaction: the FY
// serialization point (claim_purchase_bill_number — lock + counter), status
// and date validation under the lock, per-line validation, duplicate and
// eligibility guards, inventory effects (Type A links + updates the
// authoritative cost, Type B creates devices), the payment split, and the
// transactional auto-send intent.
func (s *Service) Create(ctx context.Context, actorID string, input CreateInput) (CreateResult, error) {
	// Shape guards the reference RPC got from casts: these must be valid
	// UUIDs for the payload to be processable at all.
	if !uuidPattern.MatchString(input.PartyID) {
		return CreateResult{}, requestInvalid("A valid supplier is required.")
	}
	if !uuidPattern.MatchString(input.BankAccountID) {
		return CreateResult{}, requestInvalid("A valid bank account is required.")
	}
	if input.FinancialYearID != "" && !uuidPattern.MatchString(input.FinancialYearID) {
		return CreateResult{}, requestInvalid("A valid financial year is required.")
	}
	if input.PaymentModeID != "" && !uuidPattern.MatchString(input.PaymentModeID) {
		return CreateResult{}, requestInvalid("A valid payment mode is required.")
	}
	if len(input.Items) == 0 {
		return CreateResult{}, purchaseRejected("A purchase requires at least one item")
	}

	// The effective FY: explicit intent when supplied, else the
	// server-resolved open year (the claim re-validates under the
	// serialization lock, so a racing close still fails safely).
	fyID := input.FinancialYearID
	if fyID == "" {
		eff, ferr := s.fy.ResolveEffective(ctx, "")
		if ferr != nil {
			return CreateResult{}, ferr
		}
		fyID = eff.FinancialYear.ID
	}

	var result CreateResult
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "purchases.create"); err != nil {
			return err
		}

		// 1. The serialization point: lock the FY row and consume the bill
		// number atomically (only when the year is open — nothing is
		// consumed otherwise). A failed transaction rolls the counter back.
		var claimedNumber *string
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT bill_number, fy_status, fy_start, fy_end
                          FROM private.claim_purchase_bill_number($1)`, fyID).
			Scan(&claimedNumber, &fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		// 2. FY status + date-in-FY validation under the held lock (the
		// create context's exact texts).
		if fyStatus == "closed" {
			return purchaseRejected("Cannot operate on a closed financial year")
		}
		if fyStatus != "open" {
			return purchaseRejected("This financial year has not been opened yet")
		}
		billNumber := *claimedNumber
		billDate, err := parseDate(input.Date)
		if err != nil {
			return requestInvalid("A valid bill date is required.")
		}
		if billDate.Before(fyStart) || billDate.After(fyEnd) {
			return purchaseRejected(fmt.Sprintf("Date must be within the financial year (%s to %s)",
				fyStart.Format("2006-01-02"), fyEnd.Format("2006-01-02")))
		}

		// 3. Per-line validation (fail before any write).
		for i, line := range input.Items {
			n := i + 1
			if line.InventoryItemID != "" {
				if line.PurchasePrice == nil || math.IsNaN(*line.PurchasePrice) ||
					math.IsInf(*line.PurchasePrice, 0) || *line.PurchasePrice < 0 {
					return purchaseRejected(fmt.Sprintf("Purchase price on item %d must be a non-negative amount", n))
				}
				if !uuidPattern.MatchString(line.InventoryItemID) {
					return purchaseRejected(fmt.Sprintf("Item %d references an invalid inventory item", n))
				}
				continue
			}
			if strings.TrimSpace(line.Brand) == "" {
				return purchaseRejected(fmt.Sprintf("Brand is required on item %d", n))
			}
			if strings.TrimSpace(line.Model) == "" {
				return purchaseRejected(fmt.Sprintf("Model is required on item %d", n))
			}
			if !imeiPattern.MatchString(strings.TrimSpace(line.Imei)) {
				return purchaseRejected(fmt.Sprintf("IMEI on item %d is invalid: it must be exactly 15 digits", n))
			}
			if strings.TrimSpace(line.RamRom) == "" {
				return purchaseRejected(fmt.Sprintf("RAM/ROM is required on item %d", n))
			}
			if strings.TrimSpace(line.Color) == "" {
				return purchaseRejected(fmt.Sprintf("Color is required on item %d", n))
			}
			if line.PurchasePrice == nil || math.IsNaN(*line.PurchasePrice) ||
				math.IsInf(*line.PurchasePrice, 0) || *line.PurchasePrice < 0 {
				return purchaseRejected(fmt.Sprintf("Purchase price on item %d must be a non-negative amount", n))
			}
			if line.BaseSellingPrice == nil || math.IsNaN(*line.BaseSellingPrice) ||
				math.IsInf(*line.BaseSellingPrice, 0) || *line.BaseSellingPrice < 0 {
				return purchaseRejected(fmt.Sprintf("Base selling price on item %d must be a non-negative amount", n))
			}
		}

		// 4. No duplicate existing-device reference within the payload.
		seenDevices := make(map[string]bool)
		for _, line := range input.Items {
			if line.InventoryItemID == "" {
				continue
			}
			if seenDevices[line.InventoryItemID] {
				return purchaseRejected("The same existing device cannot be added to a purchase twice")
			}
			seenDevices[line.InventoryItemID] = true
		}

		// 5. No duplicate IMEI within the payload's new-device lines.
		seenImeis := make(map[string]bool)
		for _, line := range input.Items {
			if line.InventoryItemID != "" {
				continue
			}
			imei := strings.TrimSpace(line.Imei)
			if seenImeis[imei] {
				return purchaseRejected(fmt.Sprintf("Duplicate IMEI %s in the request", imei))
			}
			seenImeis[imei] = true
		}

		// 6. Type A: lock every referenced device and revalidate (after the
		// FY lock — the race-proof ordering).
		existingIDs := make([]string, 0, len(input.Items))
		for _, line := range input.Items {
			if line.InventoryItemID != "" {
				existingIDs = append(existingIDs, line.InventoryItemID)
			}
		}
		type deviceRow struct {
			Line   int
			ID     string
			Source string
			Imei   string
		}
		devices := make([]deviceRow, 0, len(existingIDs))
		for i, line := range input.Items {
			if line.InventoryItemID == "" {
				continue
			}
			var d deviceRow
			d.Line = i + 1
			err := tx.QueryRow(ctx, `
                                SELECT id, source, imei FROM public.inventory_items
                                 WHERE id = $1 FOR UPDATE`, line.InventoryItemID).Scan(&d.ID, &d.Source, &d.Imei)
			if errors.Is(err, pgx.ErrNoRows) {
				return purchaseRejected(fmt.Sprintf("Item %d: the selected inventory device no longer exists.", d.Line))
			}
			if err != nil {
				return internal(err)
			}
			if d.Source != "purchase" {
				return purchaseRejected(fmt.Sprintf(
					"Item %d (IMEI %s) was acquired through a trade-in and cannot be added to a supplier purchase.",
					d.Line, d.Imei))
			}
			var documented bool
			if err := tx.QueryRow(ctx,
				`SELECT private.inventory_lineage_documented(ARRAY[$1::uuid])`, d.ID).Scan(&documented); err != nil {
				return internal(err)
			}
			if documented {
				return purchaseRejected(fmt.Sprintf(
					"Item %d (IMEI %s): its acquisition has already been recorded or is no longer eligible. Remove it from this bill and refresh the page.",
					d.Line, d.Imei))
			}
			devices = append(devices, d)
		}

		// 7. Resolved IMEI set (referenced devices' IMEIs + new-device
		// payload IMEIs) — no cross-type duplicates.
		resolved := make([]string, 0, len(input.Items))
		for _, d := range devices {
			resolved = append(resolved, d.Imei)
		}
		for _, line := range input.Items {
			if line.InventoryItemID == "" && strings.TrimSpace(line.Imei) != "" {
				resolved = append(resolved, strings.TrimSpace(line.Imei))
			}
		}
		counts := make(map[string]int)
		for _, imei := range resolved {
			counts[imei]++
			if counts[imei] > 1 {
				return purchaseRejected(fmt.Sprintf("Duplicate IMEI %s in the request", imei))
			}
		}

		// 8. No IMEI already in stock, except the referenced devices
		// themselves (a line may document exactly the row it references).
		if len(resolved) > 0 {
			var dupImei string
			err := tx.QueryRow(ctx, `
                                SELECT imei FROM public.inventory_items
                                 WHERE imei = ANY($1::text[])
                                   AND status = 'in_stock'
                                   AND NOT (id = ANY($2::uuid[]))
                                 LIMIT 1`, resolved, existingIDsOrEmpty(existingIDs)).Scan(&dupImei)
			if err == nil {
				return purchaseRejected(fmt.Sprintf("IMEI %s is already in stock in the database.", dupImei))
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return internal(err)
			}
		}

		// 9. Server-authoritative totals (sum over BOTH line types).
		total := 0.0
		for _, line := range input.Items {
			total += *line.PurchasePrice
		}
		paid := 0.0
		if input.Paid != nil {
			paid = *input.Paid
		}
		if paid < 0 {
			return purchaseRejected("Paid amount cannot be negative")
		}
		if paid > total {
			return purchaseRejected("Paid amount cannot exceed the purchase total")
		}

		// 10. The bill row.
		var purchaseID string
		err = tx.QueryRow(ctx, `
                        INSERT INTO public.purchases
                               (bill_number, party_id, total, paid, due, bank_account_id,
                                payment_mode_id, date, financial_year_id, status)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'active')
                        RETURNING id`,
			billNumber, input.PartyID, total, paid, total-paid, input.BankAccountID,
			uuidOrNull(input.PaymentModeID), billDate, fyID).Scan(&purchaseID)
		if err != nil {
			return mapPurchasesError(err)
		}

		// 11a. Type A lines: the linkage without a new inventory row; the
		// device's authoritative acquisition cost becomes the confirmed
		// bill cost. Status, identity, acquisition year, and sale
		// relationships are untouched.
		for _, line := range input.Items {
			if line.InventoryItemID == "" {
				continue
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
                                VALUES ($1, $2, $3)`, purchaseID, line.InventoryItemID, *line.PurchasePrice); err != nil {
				return mapPurchasesError(err)
			}
			if _, err := tx.Exec(ctx, `
                                UPDATE public.inventory_items SET purchase_price = $2 WHERE id = $1`,
				line.InventoryItemID, *line.PurchasePrice); err != nil {
				return mapPurchasesError(err)
			}
		}

		// 11b. Type B lines: one inventory row per new device (the
		// database's identity-validation trigger fires on these inserts).
		newDeviceIDs := []string{}
		for _, line := range input.Items {
			if line.InventoryItemID != "" {
				continue
			}
			var deviceID string
			err := tx.QueryRow(ctx, `
                                INSERT INTO public.inventory_items
                                       (brand, model, imei, ram_rom, color, purchase_price,
                                        base_selling_price, status, source, financial_year_id)
                                VALUES ($1, $2, $3, $4, $5, $6, $7, 'in_stock', 'purchase', $8)
                                RETURNING id`,
				strings.TrimSpace(line.Brand), strings.TrimSpace(line.Model), strings.TrimSpace(line.Imei),
				strings.TrimSpace(line.RamRom), strings.TrimSpace(line.Color),
				*line.PurchasePrice, *line.BaseSellingPrice, fyID).Scan(&deviceID)
			if err != nil {
				return mapPurchasesError(err)
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
                                VALUES ($1, $2, $3)`, purchaseID, deviceID, *line.PurchasePrice); err != nil {
				return mapPurchasesError(err)
			}
			newDeviceIDs = append(newDeviceIDs, deviceID)
		}

		// 12. The payment split at creation (no fictitious money when 0).
		if paid > 0 {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.account_transactions
                                       (bank_account_id, payment_mode_id, type, amount, date,
                                        reference_type, reference_id, financial_year_id)
                                VALUES ($1, $2, 'debit', $3, $4, 'purchase', $5, $6)`,
				input.BankAccountID, uuidOrNull(input.PaymentModeID), paid, billDate,
				purchaseID, fyID); err != nil {
				return mapPurchasesError(err)
			}
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.payments_out
                                       (purchase_id, party_id, amount, bank_account_id, payment_mode_id,
                                        date, financial_year_id)
                                VALUES ($1, $2, $3, $4, $5, $6, $7)`,
				purchaseID, input.PartyID, paid, input.BankAccountID,
				uuidOrNull(input.PaymentModeID), billDate, input.FinancialYearID); err != nil {
				return mapPurchasesError(err)
			}
		}

		// 13. The transactional auto-send intent (0028 behavior).
		if _, err := tx.Exec(ctx,
			`SELECT private.create_auto_invoice_job('purchase', $1)`, purchaseID); err != nil {
			return mapPurchasesError(err)
		}

		// 14. Alert maintenance (0067): the payable eligibility (visible
		// from bill date + 30 days; virtual PUR-TRD/recovery bills carry
		// due 0 and stay quiet), the new devices' aging eligibility, and
		// the store-wide stock condition -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_purchase_alert($1)`, purchaseID); err != nil {
			return mapPurchasesError(err)
		}
		if len(newDeviceIDs) > 0 {
			if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`, newDeviceIDs); err != nil {
				return mapPurchasesError(err)
			}
		}
		if _, err := tx.Exec(ctx, `SELECT private.maintain_zero_stock_alert()`); err != nil {
			return mapPurchasesError(err)
		}

		result = CreateResult{PurchaseID: purchaseID, BillNumber: billNumber}
		return nil
	})
	if err != nil {
		return CreateResult{}, err
	}
	return result, nil
}

// ─────────────────────────────────────────────────────────────────────────────
// Pay (the pay_purchase port, 0023)
// ─────────────────────────────────────────────────────────────────────────────

// PayInput is one subsequent payment against a bill.
type PayInput struct {
	PurchaseID    string   `json:"purchase_id"`
	Amount        *float64 `json:"amount"`
	Date          string   `json:"date"`
	BankAccountID string   `json:"bank_account_id"`
	PaymentModeID string   `json:"payment_mode_id"`
}

// Pay records a subsequent supplier payment. The bill row is locked, the
// payment's own date must resolve to an OPEN year (cross-year settlement:
// a closed-year bill is payable from the open year), and the payment +
// ledger rows land in the payment date's year.
func (s *Service) Pay(ctx context.Context, actorID string, input PayInput) error {
	if !uuidPattern.MatchString(input.PurchaseID) {
		return notFound()
	}
	if input.Amount == nil || math.IsNaN(*input.Amount) || math.IsInf(*input.Amount, 0) || *input.Amount <= 0 {
		return purchaseRejected("Enter a payment amount greater than zero")
	}
	if input.Date == "" {
		return purchaseRejected("Payment date is required")
	}
	payDate, err := parseDate(input.Date)
	if err != nil {
		return requestInvalid("A valid payment date is required.")
	}
	if !uuidPattern.MatchString(input.BankAccountID) {
		return requestInvalid("A valid bank account is required.")
	}
	if input.PaymentModeID != "" && !uuidPattern.MatchString(input.PaymentModeID) {
		return requestInvalid("A valid payment mode is required.")
	}

	return s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "purchases.pay"); err != nil {
			return err
		}

		// 1. Lock the bill; validate status and amount-under-due.
		var paid, due float64
		var partyID, status string
		var billDate time.Time
		err := tx.QueryRow(ctx, `
                        SELECT paid, due, party_id, date, status
                          FROM public.purchases WHERE id = $1 FOR UPDATE`, input.PurchaseID).
			Scan(&paid, &due, &partyID, &billDate, &status)
		if errors.Is(err, pgx.ErrNoRows) {
			return purchaseRejected("Purchase not found")
		}
		if err != nil {
			return internal(err)
		}
		if status != "active" {
			return purchaseRejected("This purchase is cancelled — payments can no longer be made against it")
		}
		if *input.Amount > due {
			return purchaseRejected("Cannot exceed due amount")
		}

		// 2. Lock the FY covering the payment date (the close-vs-payment
		// serialization point) and validate its state.
		var payFYID, payFYStatus string
		err = tx.QueryRow(ctx,
			`SELECT fy_id, fy_status FROM private.lock_fy_covering_date($1)`, payDate).
			Scan(&payFYID, &payFYStatus)
		if errors.Is(err, pgx.ErrNoRows) {
			return purchaseRejected(fmt.Sprintf("No financial year covers the payment date %s",
				payDate.Format("2006-01-02")))
		}
		if err != nil {
			return internal(err)
		}
		if payFYStatus == "closed" {
			return purchaseRejected(fmt.Sprintf(
				"The payment date %s falls in a closed financial year — payments can only be recorded in the open year",
				payDate.Format("2006-01-02")))
		}
		if payFYStatus != "open" {
			return purchaseRejected(fmt.Sprintf(
				"The payment date %s falls in a financial year that has not been opened yet",
				payDate.Format("2006-01-02")))
		}
		if payDate.Before(billDate) {
			return purchaseRejected(fmt.Sprintf("Payment date cannot be before the bill date (%s)",
				billDate.Format("2006-01-02")))
		}
		var businessDate time.Time
		if err := tx.QueryRow(ctx, `SELECT private.business_date()`).Scan(&businessDate); err != nil {
			return internal(err)
		}
		if payDate.After(businessDate) {
			return purchaseRejected("Payment date cannot be in the future")
		}

		// 3. The split, the payment row, and its 1:1 ledger pairing.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.purchases SET paid = paid + $2, due = due - $2
                         WHERE id = $1`, input.PurchaseID, *input.Amount); err != nil {
			return mapPurchasesError(err)
		}
		var paymentID string
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.payments_out
                               (purchase_id, party_id, amount, bank_account_id, payment_mode_id,
                                date, financial_year_id)
                        VALUES ($1, $2, $3, $4, $5, $6, $7)
                        RETURNING id`,
			input.PurchaseID, partyID, *input.Amount, input.BankAccountID,
			uuidOrNull(input.PaymentModeID), payDate, payFYID).Scan(&paymentID); err != nil {
			return mapPurchasesError(err)
		}
		if _, err := tx.Exec(ctx, `
                        INSERT INTO public.account_transactions
                               (bank_account_id, payment_mode_id, type, amount, date,
                                reference_type, reference_id, financial_year_id)
                        VALUES ($1, $2, 'debit', $3, $4, 'payment_out', $5, $6)`,
			input.BankAccountID, uuidOrNull(input.PaymentModeID), *input.Amount,
			payDate, paymentID, payFYID); err != nil {
			return mapPurchasesError(err)
		}

		// 4. The automatic receipt intent (Payment Out switch).
		if _, err := tx.Exec(ctx,
			`SELECT private.create_auto_receipt_job('out', $1)`, paymentID); err != nil {
			return mapPurchasesError(err)
		}

		// Alert maintenance (0067): the settled payable (amount updates;
		// resolves at due 0) -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_purchase_alert($1)`, input.PurchaseID); err != nil {
			return mapPurchasesError(err)
		}
		return nil
	})
}

// ─────────────────────────────────────────────────────────────────────────────
// Recovery bills (the create_trade_in_purchase_bill port, 0022)
// ─────────────────────────────────────────────────────────────────────────────

// RecoveryInput identifies the cancelled sale's trade-in device whose
// re-acquisition is being documented on a real supplier bill.
type RecoveryInput struct {
	SaleID    string `json:"sale_id"`
	TradeInID string `json:"trade_in_id"`
}

// CreateTradeInBill records the recovery bill for one resold trade-in
// device: a regular PUR-… bill in the SALE's financial year (which must
// still be open), total = paid = the trade-in credit, due = 0, the bill
// date clamped into the sale's year, and the SAME device linked as its
// second acquisition. No payment or ledger rows — whether cash actually
// changed hands is untracked (documented product semantics).
func (s *Service) CreateTradeInBill(ctx context.Context, actorID string, input RecoveryInput) (string, error) {
	if !uuidPattern.MatchString(input.SaleID) {
		return "", purchaseRejected("Sale not found")
	}
	if !uuidPattern.MatchString(input.TradeInID) {
		return "", purchaseRejected("Trade-in not found")
	}

	var billNumber string
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "purchases.create"); err != nil {
			return err
		}

		// The cancelled sale (party, bank account, and the year the
		// recovery bill belongs to).
		var partyID, bankAccountID, saleFYID string
		err := tx.QueryRow(ctx, `
                        SELECT party_id, bank_account_id, financial_year_id
                          FROM public.sales WHERE id = $1`, input.SaleID).
			Scan(&partyID, &bankAccountID, &saleFYID)
		if errors.Is(err, pgx.ErrNoRows) {
			return purchaseRejected("Sale not found")
		}
		if err != nil {
			return internal(err)
		}

		var creditValue float64
		var deviceID string
		err = tx.QueryRow(ctx, `
                        SELECT credit_value, inventory_item_id
                          FROM public.trade_ins WHERE id = $1`, input.TradeInID).
			Scan(&creditValue, &deviceID)
		if errors.Is(err, pgx.ErrNoRows) {
			return purchaseRejected("Trade-in not found")
		}
		if err != nil {
			return internal(err)
		}

		// Lock the sale's year and consume the bill number atomically (only
		// when open — the reference's FOR UPDATE ordering).
		var claimedNumber *string
		var fyStatus string
		var fyStart, fyEnd time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT bill_number, fy_status, fy_start, fy_end
                          FROM private.claim_purchase_bill_number($1)`, saleFYID).
			Scan(&claimedNumber, &fyStatus, &fyStart, &fyEnd); err != nil {
			return mapFyHelperError(err)
		}
		if fyStatus == "closed" {
			return purchaseRejected("Cannot create a recovery bill in a closed financial year")
		}
		if fyStatus != "open" {
			return purchaseRejected("This financial year has not been opened yet")
		}
		billNumber = *claimedNumber

		// The bill date: the business date clamped into the sale's year
		// (0019 — every dated row lies within its own FY).
		var billDate time.Time
		if err := tx.QueryRow(ctx, `
                        SELECT GREATEST($1::date, LEAST(private.business_date(), $2::date))`,
			fyStart, fyEnd).Scan(&billDate); err != nil {
			return internal(err)
		}

		var purchaseID string
		err = tx.QueryRow(ctx, `
                        INSERT INTO public.purchases
                               (bill_number, party_id, total, paid, due, bank_account_id,
                                date, financial_year_id, status)
                        VALUES ($1, $2, $3, $3, 0, $4, $5, $6, 'active')
                        RETURNING id`,
			billNumber, partyID, creditValue, bankAccountID, billDate, saleFYID).Scan(&purchaseID)
		if err != nil {
			return mapPurchasesError(err)
		}
		if _, err := tx.Exec(ctx, `
                        INSERT INTO public.purchase_items (purchase_id, inventory_item_id, item_cost)
                        VALUES ($1, $2, $3)`, purchaseID, deviceID, creditValue); err != nil {
			return mapPurchasesError(err)
		}
		return nil
	})
	if err != nil {
		return "", err
	}
	return billNumber, nil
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

func existingIDsOrEmpty(ids []string) []string {
	if len(ids) == 0 {
		return []string{}
	}
	return ids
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

// purchaseRejected is a business-rule rejection (the reference's P0001
// texts pass through verbatim — the UI surfaces them directly).
func purchaseRejected(message string) error {
	return apperrors.New("PURCHASE_RULE_VIOLATION", 422, apperrors.CategoryBusinessRule, message)
}

func notFound() error {
	return apperrors.New("PURCHASE_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This purchase bill does not exist.")
}

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// mapFyHelperError translates the claim helper's P0001 into the friendly
// not-found error.
func mapFyHelperError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "P0001" && pgErr.Message == "Financial year not found" {
		return apperrors.New("FINANCIAL_YEAR_NOT_FOUND", 404, apperrors.CategoryNotFound,
			"Financial year not found")
	}
	return internal(err)
}

// mapPurchasesError converts database guards into friendly errors: the
// in-stock IMEI unique index, the inventory identity trigger, and FK
// violations on the referenced party/bank/mode rows.
func mapPurchasesError(err error) error {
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
				return purchaseRejected(extractImei(pgErr.Message) +
					" is already in stock in the database.")
			}
		case "23514":
			// The identity-validation trigger's messages are already the
			// friendly product texts.
			return purchaseRejected(pgErr.Message)
		case "23503":
			return requestInvalid("The selected supplier, bank account, or payment mode does not exist.")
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
