// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package inventory owns the device registry: the canonical one-row-per-
// device model (0022) — identity, economics, live status and acquisition
// provenance. Manual entry (Add Item) creates in_stock purchase-sourced
// devices in the open year; edits keep identity and prices live while the
// database freezes the identity of sold devices.
package inventory

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/domain/financialyear"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/keyset"
)

// Service implements the device registry.
type Service struct {
	pool *database.Pool
	fy   *financialyear.Resolver
}

// NewService creates the inventory service.
func NewService(pool *database.Pool, fy *financialyear.Resolver) *Service {
	return &Service{pool: pool, fy: fy}
}

// Record is one device row (the product's inventory contract: identity,
// economics, state, provenance — the acquisition year is metadata, never
// an operating scope).
type Record struct {
	ID               string    `json:"id"`
	Brand            string    `json:"brand"`
	Model            string    `json:"model"`
	Imei             string    `json:"imei"`
	RamRom           *string   `json:"ram_rom"`
	Color            *string   `json:"color"`
	PurchasePrice    float64   `json:"purchase_price"`
	BaseSellingPrice float64   `json:"base_selling_price"`
	Status           string    `json:"status"`
	Source           string    `json:"source"`
	FinancialYearID  string    `json:"financial_year_id"`
	CreatedAt        time.Time `json:"created_at"`
}

// recordColumns is the canonical column list shared by every read.
const recordColumns = `id, brand, model, imei, ram_rom, color, purchase_price,
       base_selling_price, status, source, financial_year_id, created_at`

func scanRecord(scanner interface{ Scan(...any) error }) (Record, error) {
	var r Record
	if err := scanner.Scan(&r.ID, &r.Brand, &r.Model, &r.Imei, &r.RamRom, &r.Color,
		&r.PurchasePrice, &r.BaseSellingPrice, &r.Status, &r.Source,
		&r.FinancialYearID, &r.CreatedAt); err != nil {
		return Record{}, err
	}
	return r, nil
}

// InventoryPage is the bounded, server-paginated global stock list. The
// FY echo carries the OPTIONAL acquisition-year filter when one was
// applied (the current-stock list itself is global by design).
type InventoryPage struct {
	Items  []Record                 `json:"items"`
	Page   keyset.PageInfo          `json:"page"`
	Filter *financialyear.FYContext `json:"filter,omitempty"`
}

// ListPage returns one bounded page of the global current stock (every
// device row, whatever its acquisition year), newest first, optionally
// narrowed by an explicit acquisition-year filter (user intent, never a
// global scope) and an exact-IMEI status filter.
func (s *Service) ListPage(ctx context.Context, fyFilter, status string, limit int, cursor string) (*InventoryPage, error) {
	if fyFilter != "" {
		if _, err := s.fy.ResolveEffective(ctx, fyFilter); err != nil {
			return nil, err
		}
	}
	limit = keyset.ClampLimit("", limit, keyset.MinLimit, keyset.MaxLimit)
	parts, ok := keyset.Decode(cursor, 2)
	if !ok {
		return nil, requestInvalid("The inventory cursor is invalid.")
	}
	args := []any{uuidOrNull(fyFilter)}
	if status != "" {
		args = append(args, status)
	} else {
		args = append(args, nil)
	}
	keysetPred := ""
	if parts != nil {
		if _, err := time.Parse(time.RFC3339Nano, parts[0]); err != nil {
			return nil, requestInvalid("The inventory cursor is invalid.")
		}
		args = append(args, parts[0], parts[1])
		keysetPred = ` AND (created_at, id) < ($3::timestamptz, $4::uuid)`
	}
	args = append(args, limit+1)

	rows, err := s.pool.Query(ctx, `
                SELECT `+recordColumns+`
                  FROM public.inventory_items
                 WHERE ($1::uuid IS NULL OR financial_year_id = $1::uuid)
                   AND ($2::text IS NULL OR status = $2::text)`+keysetPred+`
                 ORDER BY created_at DESC, id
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
		page = keyset.Finalize(fetched, limit, last.CreatedAt.UTC().Format(time.RFC3339Nano), last.ID)
	}
	result := &InventoryPage{Items: out, Page: page}
	if fyFilter != "" {
		if eff, err := s.fy.ResolveEffective(ctx, fyFilter); err == nil {
			ctxEcho := eff.Context()
			result.Filter = &ctxEcho
		}
	}
	return result, nil
}

// ListByImei returns the exact-IMEI matches (the entry form's duplicate
// pre-check: a trimmed IMEI string, matched verbatim across every year —
// the identity is globally unique in practice and the check is a friendly
// pre-submit guard ahead of the database's own identity validation).
func (s *Service) ListByImei(ctx context.Context, imei string) ([]Record, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT `+recordColumns+`
                  FROM public.inventory_items
                 WHERE imei = $1
                 ORDER BY created_at DESC`, imei)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	items := make([]Record, 0)
	for rows.Next() {
		r, err := scanRecord(rows)
		if err != nil {
			return nil, internal(err)
		}
		items = append(items, r)
	}
	return items, rows.Err()
}

// Get returns one device by id.
func (s *Service) Get(ctx context.Context, itemID string) (Record, error) {
	r, err := scanRecord(s.pool.QueryRow(ctx, `
                SELECT `+recordColumns+`
                  FROM public.inventory_items
                 WHERE id = $1`, itemID))
	if errors.Is(err, pgx.ErrNoRows) {
		return Record{}, notFound()
	}
	if err != nil {
		return Record{}, internal(err)
	}
	return r, nil
}

// CreateInput is a new manually-entered device (the Add Item form).
// RamRom is a nullable string: empty trims to NULL like the database
// trigger (the form itself always sends a validated N/M value).
type CreateInput struct {
	Brand            string   `json:"brand"`
	Model            string   `json:"model"`
	Imei             string   `json:"imei"`
	RamRom           *string  `json:"ram_rom"`
	Color            string   `json:"color"`
	PurchasePrice    *float64 `json:"purchase_price"`
	BaseSellingPrice *float64 `json:"base_selling_price"`
}

// Create adds one device through the manual-entry path: status in_stock,
// source purchase (the documented modeling convention — manual stock is
// distinguishable from bill-backed stock only by the absence of a
// purchase_items row), acquisition year = the open year (the write always
// targets the open year, whatever year the UI is viewing; the database
// trigger rejects any other target as the backstop).
func (s *Service) Create(ctx context.Context, actorID string, input CreateInput) (Record, error) {
	brand, err := requiredText(input.Brand, "Brand is required.")
	if err != nil {
		return Record{}, err
	}
	model, err := requiredText(input.Model, "Model is required.")
	if err != nil {
		return Record{}, err
	}
	imei, err := validateImei(input.Imei)
	if err != nil {
		return Record{}, err
	}
	ramRom, err := validateRamRom(input.RamRom)
	if err != nil {
		return Record{}, err
	}
	color, err := requiredText(input.Color, "Color is required.")
	if err != nil {
		return Record{}, err
	}
	if err := validatePrice(input.PurchasePrice, "Enter a valid purchase price."); err != nil {
		return Record{}, err
	}
	if err := validatePrice(input.BaseSellingPrice, "Enter a valid selling price."); err != nil {
		return Record{}, err
	}

	var record Record
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "inventory.create"); err != nil {
			return err
		}
		// The manual-entry path always targets the open year.
		var openYearID string
		if err := tx.QueryRow(ctx,
			`SELECT id FROM public.financial_years WHERE status = 'open'`).Scan(&openYearID); err != nil {
			if errors.Is(err, pgx.ErrNoRows) {
				return noOpenYear()
			}
			return err
		}
		// Friendly duplicate pre-check before the unique index fires (the
		// partial index is the race-proof backstop).
		var dupID string
		err := tx.QueryRow(ctx,
			`SELECT id FROM public.inventory_items WHERE imei = $1 AND status = 'in_stock' LIMIT 1`,
			imei).Scan(&dupID)
		if err == nil {
			return imeiInStock()
		}
		if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		r, err := scanRecord(tx.QueryRow(ctx, `
                        INSERT INTO public.inventory_items
                               (brand, model, imei, ram_rom, color, purchase_price,
                                base_selling_price, status, source, financial_year_id)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, 'in_stock', 'purchase', $8)
                        RETURNING `+recordColumns,
			brand, model, imei, ramRom, color, *input.PurchasePrice, *input.BaseSellingPrice, openYearID))
		if err != nil {
			return err
		}
		// Alert maintenance (0067): the new device's aging eligibility
		// (visible from acquisition + 90 days) and the store-wide stock
		// condition -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`,
			[]string{r.ID}); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SELECT private.maintain_zero_stock_alert()`); err != nil {
			return err
		}
		record = r
		return nil
	})
	if err != nil {
		return Record{}, mapInventoryError(err)
	}
	return record, nil
}

// UpdateInput patches one device. nil fields are unchanged. Identity
// fields may change only while the device is in stock (the database
// freezes the identity of sold devices); prices stay editable either
// way. RamRom "" clears to NULL.
type UpdateInput struct {
	Brand            *string  `json:"brand"`
	Model            *string  `json:"model"`
	Imei             *string  `json:"imei"`
	RamRom           *string  `json:"ram_rom"`
	Color            *string  `json:"color"`
	PurchasePrice    *float64 `json:"purchase_price"`
	BaseSellingPrice *float64 `json:"base_selling_price"`
}

// Update applies the patch to one device. The SET list carries only the
// present fields, so the database's identity-validation trigger fires
// exactly when imei/ram_rom are being written — the same semantics the
// original UPDATE's column list produced.
func (s *Service) Update(ctx context.Context, actorID, itemID string, input UpdateInput) (Record, error) {
	brand, err := patchText(input.Brand, "Brand cannot be empty.")
	if err != nil {
		return Record{}, err
	}
	model, err := patchText(input.Model, "Model cannot be empty.")
	if err != nil {
		return Record{}, err
	}
	var imei *string
	if input.Imei != nil {
		trimmed, err := validateImei(*input.Imei)
		if err != nil {
			return Record{}, err
		}
		imei = &trimmed
	}
	ramRom, err := patchRamRom(input.RamRom)
	if err != nil {
		return Record{}, err
	}
	color, err := patchText(input.Color, "Color cannot be empty.")
	if err != nil {
		return Record{}, err
	}
	if err := validatePatchPrice(input.PurchasePrice, "Enter a valid purchase price."); err != nil {
		return Record{}, err
	}
	if err := validatePatchPrice(input.BaseSellingPrice, "Enter a valid selling price."); err != nil {
		return Record{}, err
	}

	var record Record
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "inventory.update"); err != nil {
			return err
		}
		sets := make([]string, 0, 7)
		args := []any{itemID}
		set := func(column string, value any) {
			args = append(args, value)
			sets = append(sets, fmt.Sprintf("%s = $%d", column, len(args)))
		}
		if brand != nil {
			set("brand", *brand)
		}
		if model != nil {
			set("model", *model)
		}
		if imei != nil {
			set("imei", *imei)
		}
		if ramRom != nil {
			if *ramRom == "" {
				sets = append(sets, "ram_rom = NULL")
			} else {
				set("ram_rom", *ramRom)
			}
		}
		if color != nil {
			set("color", *color)
		}
		if input.PurchasePrice != nil {
			set("purchase_price", *input.PurchasePrice)
		}
		if input.BaseSellingPrice != nil {
			set("base_selling_price", *input.BaseSellingPrice)
		}
		if len(sets) == 0 {
			// Nothing to change — return the current row (404 when absent).
			r, err := scanRecord(tx.QueryRow(ctx, `
                                SELECT `+recordColumns+` FROM public.inventory_items WHERE id = $1`, itemID))
			if errors.Is(err, pgx.ErrNoRows) {
				return notFound()
			}
			if err != nil {
				return err
			}
			record = r
			return nil
		}

		// Friendly duplicate pre-check, only when the IMEI is being changed.
		if imei != nil {
			var dupID string
			err := tx.QueryRow(ctx, `
                                SELECT id FROM public.inventory_items
                                 WHERE imei = $1 AND status = 'in_stock' AND id <> $2 LIMIT 1`,
				*imei, itemID).Scan(&dupID)
			if err == nil {
				return imeiInStock()
			}
			if !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}

		r, err := scanRecord(tx.QueryRow(ctx, `
                        UPDATE public.inventory_items SET `+strings.Join(sets, ", ")+`
                         WHERE id = $1
                         RETURNING `+recordColumns, args...))
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return err
		}

		// Alert maintenance (0067): refresh the device's aging alert
		// context (brand/model/imei/purchase price display) -- same
		// transaction. Status and acquisition date never change here, so
		// eligibility itself is stable.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_inventory_alerts($1::uuid[])`,
			[]string{itemID}); err != nil {
			return err
		}
		record = r
		return nil
	})
	if err != nil {
		return Record{}, mapInventoryError(err)
	}
	return record, nil
}

// ── Field validation (the form contracts, mirrored server-side) ─────────────

var imeiPattern = regexp.MustCompile(`^[0-9]{15}$`)
var ramRomPattern = regexp.MustCompile(`^[0-9]+/[0-9]+$`)

// Shared retrieval-normalization patterns (the private.search_norm /
// private.search_tokens character classes, used by the search port).
var nonAlphanumeric = regexp.MustCompile(`[^a-zA-Z0-9]`)
var nonAlphanumericRun = regexp.MustCompile(`[^a-zA-Z0-9]+`)
var nonDigits = regexp.MustCompile(`[^0-9]`)

// uuidOrNull maps an optional filter value to a nullable SQL argument.
func uuidOrNull(value string) any {
	if value == "" {
		return nil
	}
	return value
}

// validateImei trims and enforces exactly 15 digits — the database
// trigger's exact contract (Luhn deliberately not enforced).
func validateImei(value string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if !imeiPattern.MatchString(trimmed) {
		return "", imeiInvalid(trimmed)
	}
	return trimmed, nil
}

func imeiInvalid(value string) error {
	return apperrors.New("INVENTORY_IMEI_INVALID", 400, apperrors.CategoryValidation,
		"IMEI "+quote(value)+" is invalid: it must be exactly 15 digits (no spaces, +, hyphens or letters).")
}

func ramRomInvalid(value string) error {
	return apperrors.New("INVENTORY_RAM_ROM_INVALID", 400, apperrors.CategoryValidation,
		"RAM/ROM "+quote(value)+" is invalid: expected RAM/ROM with numeric values, e.g. 8/128 or 12/256.")
}

// validateRamRom trims; empty/nil clears to NULL; otherwise N/M with
// numeric components — the database trigger's exact contract.
func validateRamRom(value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil, nil
	}
	if !ramRomPattern.MatchString(trimmed) {
		return nil, ramRomInvalid(trimmed)
	}
	return &trimmed, nil
}

// patchRamRom validates an update's RAM/ROM: nil unchanged, "" clears to
// NULL, otherwise a valid N/M value.
func patchRamRom(value *string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		empty := ""
		return &empty, nil
	}
	if !ramRomPattern.MatchString(trimmed) {
		return nil, ramRomInvalid(trimmed)
	}
	return &trimmed, nil
}

// requiredText trims; empty is the friendly field-required error.
func requiredText(value, message string) (string, error) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return "", requestInvalid(message)
	}
	return trimmed, nil
}

// patchText trims an update field: nil unchanged; empty rejected (these
// fields never clear through the manual path); otherwise the trimmed
// value.
func patchText(value *string, message string) (*string, error) {
	if value == nil {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*value)
	if trimmed == "" {
		return nil, requestInvalid(message)
	}
	return &trimmed, nil
}

// validatePrice requires a present, well-formed non-negative number
// (the create contract: prices are mandatory).
func validatePrice(value *float64, message string) error {
	if value == nil {
		return requestInvalid(message)
	}
	if math.IsNaN(*value) || math.IsInf(*value, 0) || *value < 0 {
		return requestInvalid(message)
	}
	return nil
}

// validatePatchPrice validates a price only when the patch carries it.
func validatePatchPrice(value *float64, message string) error {
	if value == nil {
		return nil
	}
	return validatePrice(value, message)
}

// quote renders a value inside double quotes for friendly messages.
func quote(value string) string {
	return `"` + value + `"`
}

// ── Error helpers (the shared domain pattern) ───────────────────────────────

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

func notFound() error {
	return apperrors.New("INVENTORY_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This device does not exist.")
}

func noOpenYear() error {
	return apperrors.New("INVENTORY_NO_OPEN_YEAR", 409, apperrors.CategoryBusinessRule,
		"No financial year is currently open. A device can only enter stock in an open financial year.")
}

func imeiInStock() error {
	return apperrors.New("INVENTORY_IMEI_ALREADY_IN_STOCK", 409, apperrors.CategoryConflict,
		"This IMEI is already in stock.")
}

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// mapInventoryError converts the database guards' semantic outcomes into
// friendly errors: the in-stock IMEI unique index, the identity-validation
// trigger, the sold-identity freeze and the open-year guard.
func mapInventoryError(err error) error {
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
				return imeiInStock()
			}
		case "23514":
			// The identity-validation trigger's messages are already the
			// friendly product texts — pass them through under the right code.
			if strings.Contains(pgErr.Message, "IMEI") {
				return apperrors.New("INVENTORY_IMEI_INVALID", 400, apperrors.CategoryValidation, pgErr.Message)
			}
			if strings.Contains(pgErr.Message, "RAM/ROM") {
				return apperrors.New("INVENTORY_RAM_ROM_INVALID", 400, apperrors.CategoryValidation, pgErr.Message)
			}
		default:
			if strings.Contains(pgErr.Message, "Cannot change the identity of a sold device") {
				return apperrors.New("INVENTORY_SOLD_IDENTITY_LOCKED", 409, apperrors.CategoryConflict,
					"Cannot change the identity of a sold device. Identity fields are locked once a device is sold.")
			}
			if strings.Contains(pgErr.Message, "can only enter stock in an open financial year") {
				return noOpenYear()
			}
		}
	}
	return internal(err)
}
