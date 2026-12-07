// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package store owns the store singleton: the business profile every
// document and message renders, the active financial-year pointer, and the
// first-time onboarding setup that bootstraps the store, the Cash and
// first bank accounts, the payment modes, and the open bootstrap financial
// year in one transaction.
package store

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/integrations/objectstorage"
	"fusionone.com/server/internal/platform/audit"
	"fusionone.com/server/internal/platform/brandingcache"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// Service implements the store domain.
type Service struct {
	pool       *database.Pool
	clock      clock.Clock
	storage    objectstorage.Storage
	branding   objectstorage.Location
	brandCache *brandingcache.Assets
}

// NewService creates the store service. The storage boundary may be nil —
// asset uploads then fail closed (STORE_ASSETS_UNAVAILABLE); every other
// operation is storage-independent. The branding location addresses the
// public branding namespace for the active provider. The branding cache
// (optional) receives upload-time priming so the first render after an
// upload never re-downloads the just-written asset.
func NewService(pool *database.Pool, clock clock.Clock, storage objectstorage.Storage, brandingLocation objectstorage.Location, brandCache *brandingcache.Assets) *Service {
	return &Service{pool: pool, clock: clock, storage: storage, branding: brandingLocation, brandCache: brandCache}
}

// Record is the store row. The branding identity is the immutable object
// key (logo_key/signature_key); the browser-facing URLs
// (logo_url/signature_url) are DERIVED from the key and never read back
// from the historical URL columns (those remain as inert migration
// history). Field names match the API contract.
type Record struct {
	ID                    string    `json:"id"`
	Name                  string    `json:"name"`
	Address               *string   `json:"address"`
	Phone                 string    `json:"phone"`
	Email                 *string   `json:"email"`
	Website               *string   `json:"website"`
	Gstin                 *string   `json:"gstin"`
	LogoURL               *string   `json:"logo_url"`
	SignatureURL          *string   `json:"signature_url"`
	OnboardingComplete    bool      `json:"onboarding_complete"`
	ActiveFinancialYearID *string   `json:"active_financial_year_id"`
	CreatedAt             time.Time `json:"created_at"`

	// LogoKey/SignatureKey are the durable provider-neutral branding
	// object keys (not serialized — the browser receives resolved URLs).
	LogoKey      *string `json:"-"`
	SignatureKey *string `json:"-"`
}

const storeColumns = `id, name, address, phone, email, website, gstin, logo_url, signature_url,
        logo_key, signature_key, onboarding_complete, active_financial_year_id, created_at`

func scanStore(scanner interface{ Scan(dest ...any) error }) (Record, error) {
	var record Record
	err := scanner.Scan(&record.ID, &record.Name, &record.Address, &record.Phone, &record.Email,
		&record.Website, &record.Gstin, &record.LogoURL, &record.SignatureURL,
		&record.LogoKey, &record.SignatureKey,
		&record.OnboardingComplete, &record.ActiveFinancialYearID, &record.CreatedAt)
	return record, err
}

// resolveBrandingURLs derives the browser-facing branding URLs from the
// durable object keys. A missing key yields NO branding (the historical
// URL columns are never consulted — the one-time storage migration moved
// every persisted reference onto the keys).
func (s *Service) resolveBrandingURLs(record *Record) {
	resolve := func(key *string, url **string) {
		if key == nil || *key == "" {
			*url = nil
			return
		}
		if resolved := s.ResolveBrandingURL(*key); resolved != "" {
			*url = &resolved
			return
		}
		*url = nil
	}
	resolve(record.LogoKey, &record.LogoURL)
	resolve(record.SignatureKey, &record.SignatureURL)
}

// Read returns the singleton store row (or the zero record when no store
// exists yet — the frontend's onboarding gate reads exactly this state).
func (s *Service) Read(ctx context.Context) (Record, error) {
	record, err := scanStore(s.pool.QueryRow(ctx,
		`SELECT `+storeColumns+` FROM public.store WHERE singleton = 1`))
	if errors.Is(err, pgx.ErrNoRows) {
		return Record{}, nil
	}
	if err != nil {
		return Record{}, internal(err)
	}
	s.resolveBrandingURLs(&record)
	return record, nil
}

// Update applies a profile patch. Only the provided fields change (nil =
// leave unchanged). Owner-only: the Go permission gate runs first and
// private.require_app_permission('store.write') re-verifies inside the
// transaction; the store_phone_canonical trigger keeps the phone
// soft-canonicalized server-side.
func (s *Service) Update(ctx context.Context, actorID string, patch ProfilePatch) (Record, error) {
	if patch.Name != nil && strings.TrimSpace(*patch.Name) == "" {
		return Record{}, requestInvalid("Store name cannot be empty.")
	}
	if patch.Phone != nil && strings.TrimSpace(*patch.Phone) == "" {
		return Record{}, requestInvalid("Store phone cannot be empty.")
	}

	var record Record
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "store.write"); err != nil {
			return err
		}
		if err := validateBrandingKeys(patch.LogoKey, patch.SignatureKey); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
                        UPDATE public.store SET
                                name    = COALESCE($1, name),
                                address = COALESCE($2, address),
                                phone   = COALESCE($3, phone),
                                email   = COALESCE($4, email),
                                website = COALESCE($5, website),
                                gstin   = COALESCE($6, gstin),
                                logo_url = COALESCE($7, logo_url),
                                signature_url = COALESCE($8, signature_url),
                                logo_key = COALESCE($9, logo_key),
                                signature_key = COALESCE($10, signature_key)
                        WHERE singleton = 1`,
			patch.Name, patch.Address, patch.Phone, patch.Email,
			patch.Website, patch.Gstin, patch.LogoURL, patch.SignatureURL,
			patch.LogoKey, patch.SignatureKey)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return conflict("STORE_NOT_FOUND", "Store setup has not been completed yet.")
		}
		record, err = scanStore(tx.QueryRow(ctx, `SELECT `+storeColumns+` FROM public.store WHERE singleton = 1`))
		return err
	})
	if err != nil {
		return Record{}, mapDatabaseError(err)
	}
	s.resolveBrandingURLs(&record)
	return record, nil
}

// ProfilePatch is the set of updatable profile fields. nil = unchanged.
// The branding key fields (logo_key/signature_key) are the durable
// provider-neutral object keys from the upload endpoint; the historical
// URL fields remain writable for schema compatibility but are never read
// for resolution (resolveBrandingURLs derives URLs from the keys only).
type ProfilePatch struct {
	Name         *string `json:"name"`
	Address      *string `json:"address"`
	Phone        *string `json:"phone"`
	Email        *string `json:"email"`
	Website      *string `json:"website"`
	Gstin        *string `json:"gstin"`
	LogoURL      *string `json:"logo_url"`
	SignatureURL *string `json:"signature_url"`
	LogoKey      *string `json:"logo_key"`
	SignatureKey *string `json:"signature_key"`
}

// validateBrandingKeys rejects malformed branding keys (defense in depth:
// the upload endpoint is the only legitimate key source).
func validateBrandingKeys(keys ...*string) error {
	for _, key := range keys {
		if key == nil || *key == "" {
			continue
		}
		if !ValidBrandingKey(*key) {
			return requestInvalid("The branding asset reference is invalid.")
		}
	}
	return nil
}

// SetupPayload is the first-time onboarding wizard payload.
type SetupPayload struct {
	Name         string   `json:"name"`
	Phone        string   `json:"phone"`
	Address      string   `json:"address"`
	Email        string   `json:"email"`
	Website      string   `json:"website"`
	Gstin        string   `json:"gstin"`
	LogoURL      string   `json:"logo_url"`
	LogoKey      string   `json:"logo_key"`
	SignatureKey string   `json:"signature_key"`
	BankName     string   `json:"bank_name"`
	PaymentModes []string `json:"payment_modes"`
	FYStart      string   `json:"fy_start"`
	FYEnd        string   `json:"fy_end"`
}

// CompleteSetup bootstraps a fresh installation in ONE transaction: the
// singleton store, the Cash account plus the first bank account, the
// payment modes, and the bootstrap financial year created OPEN (the one
// year allowed to open without a predecessor), with the active-year
// pointer and onboarding flag set atomically. A second setup is refused.
func (s *Service) CompleteSetup(ctx context.Context, actorID string, payload SetupPayload) (storeID, fyID string, err error) {
	name := strings.TrimSpace(payload.Name)
	phone := strings.TrimSpace(payload.Phone)
	bankName := strings.TrimSpace(payload.BankName)

	if name == "" || phone == "" {
		return "", "", requestInvalid("Store Name and Phone are required.")
	}
	if bankName == "" {
		return "", "", requestInvalid("First Bank Account Name is required.")
	}
	if payload.FYStart == "" || payload.FYEnd == "" {
		return "", "", requestInvalid("Start Date and End Date are required.")
	}
	fyStart, err := time.Parse("2006-01-02", payload.FYStart)
	if err != nil {
		return "", "", requestInvalid("Start Date must be a valid date.")
	}
	fyEnd, err := time.Parse("2006-01-02", payload.FYEnd)
	if err != nil {
		return "", "", requestInvalid("End Date must be a valid date.")
	}
	if !fyStart.Before(fyEnd) {
		return "", "", requestInvalid("Start Date must be earlier than End Date.")
	}

	// Payment modes: deduplicated, trimmed, non-empty only.
	modes := make([]string, 0, len(payload.PaymentModes))
	seen := make(map[string]bool)
	for _, mode := range payload.PaymentModes {
		trimmed := strings.TrimSpace(mode)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		modes = append(modes, trimmed)
	}

	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "store.write"); err != nil {
			return err
		}
		if err := establishBusinessDate(tx, ctx, s.clock.BusinessDate()); err != nil {
			return err
		}

		// Repeat setup must never create a second store.
		var exists bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM public.store)`).Scan(&exists); err != nil {
			return err
		}
		if exists {
			return conflict("STORE_SETUP_COMPLETED", "Store setup has already been completed.")
		}
		if payload.LogoKey != "" && !ValidBrandingKey(payload.LogoKey) {
			return requestInvalid("The branding asset reference is invalid.")
		}
		if payload.SignatureKey != "" && !ValidBrandingKey(payload.SignatureKey) {
			return requestInvalid("The branding asset reference is invalid.")
		}

		// 1. The one store row (singleton = 1 by default).
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.store (name, address, phone, email, website, gstin, logo_url, logo_key, signature_key, onboarding_complete)
                        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
                        RETURNING id`,
			name, nullIfEmpty(payload.Address), phone, nullIfEmpty(payload.Email),
			nullIfEmpty(payload.Website), nullIfEmpty(payload.Gstin), nullIfEmpty(payload.LogoURL),
			nullIfEmpty(payload.LogoKey), nullIfEmpty(payload.SignatureKey)).
			Scan(&storeID); err != nil {
			return err
		}

		// 2. Cash account + the first bank account.
		if _, err := tx.Exec(ctx, `INSERT INTO public.bank_accounts (name, is_cash) VALUES ('Cash', true)`); err != nil {
			return err
		}
		var bankID string
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.bank_accounts (name, is_cash) VALUES ($1, false) RETURNING id`,
			bankName).Scan(&bankID); err != nil {
			return err
		}

		// 3. Payment modes for the first bank account.
		for _, mode := range modes {
			if _, err := tx.Exec(ctx, `
                                INSERT INTO public.payment_modes (bank_account_id, name) VALUES ($1, $2)`,
				bankID, mode); err != nil {
				return err
			}
		}

		// 4. The bootstrap financial year — created open directly (no
		// predecessor exists; every later year goes through the upcoming →
		// open transition).
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.financial_years (start_date, end_date, status, sale_counter, purchase_counter, proforma_counter)
                        VALUES ($1, $2, 'open', 0, 0, 0)
                        RETURNING id`, fyStart, fyEnd).Scan(&fyID); err != nil {
			return mapBootstrapError(err)
		}

		// 4b. Alert maintenance (0067): the bootstrap year is OPEN, so it
		// registers the ended-but-still-open eligibility like any Open.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_fy_ended_alert($1)`, fyID); err != nil {
			return err
		}

		// 5. Active financial year + onboarding complete — same transaction.
		if _, err := tx.Exec(ctx, `
                        UPDATE public.store SET active_financial_year_id = $1, onboarding_complete = true
                         WHERE id = $2`, fyID, storeID); err != nil {
			return err
		}

		return audit.Record(tx, ctx, actorID, "store.setup_completed", "store", storeID,
			map[string]string{"financial_year_id": fyID, "bank": bankName})
	})
	if err != nil {
		return "", "", mapDatabaseError(err)
	}
	return storeID, fyID, nil
}

// mapBootstrapError converts the lifecycle guard's rejection of a
// future-dated bootstrap year into a friendly error.
func mapBootstrapError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "P0001" &&
		strings.Contains(pgErr.Message, "cannot be opened before its start date") {
		return requestInvalid("The first financial year cannot start in the future — the bootstrap year opens immediately.")
	}
	return err
}

// establishBusinessDate installs the Go business date as the
// transaction-local fusionone.business_date override so the database-side
// lifecycle guard agrees with the service's decision.
func establishBusinessDate(tx pgx.Tx, ctx context.Context, businessDate time.Time) error {
	if _, err := tx.Exec(ctx, `SELECT set_config('fusionone.business_date', $1, true)`,
		clock.ISODate(businessDate)); err != nil {
		return fmt.Errorf("establish business date: %w", err)
	}
	return nil
}

func nullIfEmpty(value string) *string {
	if value == "" {
		return nil
	}
	return &value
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

func requestInvalid(message string) error {
	return apperrors.New("API_REQUEST_INVALID", 400, apperrors.CategoryValidation, message)
}

func conflict(code, message string) error {
	return apperrors.New(code, 409, apperrors.CategoryConflict, message)
}

func internal(err error) error {
	return apperrors.InternalError().WithCause(err)
}

// mapDatabaseError converts constraint/trigger outcomes into friendly
// errors, passing application errors through.
func mapDatabaseError(err error) error {
	if err == nil {
		return nil
	}
	if apperrors.As(err) != nil {
		return err
	}
	return internal(err)
}
