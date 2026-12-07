// Copyright (c) 2026 developerasaad
// All rights reserved.

package financialyear

import (
	"context"
	"errors"
	"regexp"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ── The canonical effective-FY resolution (one mechanism, every domain) ─────
//
// ARCHITECTURE (the backend-authoritative data architecture): the frontend
// expresses intent — a route id, a search, or an EXPLICIT historical
// financial-year id — and Go owns the implicit business context. For every
// FY-scoped read the effective financial year is resolved HERE, exactly
// once, by one mechanism:
//
//   fy absent   → the single OPEN year (financial_year.status = 'open').
//                 Never the calendar date: a year whose nominal end date
//                 has passed but whose database status remains open IS the
//                 operating year until the legitimate lifecycle transition
//                 occurs. No open year → the typed NO_OPEN_FY state.
//   fy present  → validated UUID → verified to exist → lifecycle-checked:
//                 open (explicit normal context), closed (explicit
//                 historical, read-only), upcoming (REJECTED — an upcoming
//                 year is never a working or browsing context).
//
// Writes never consult this resolver for authority: they resolve the FY
// from the resource row and lock it (lock_financial_year /
// lock_fy_covering_date) exactly as before. The resolver is for READS and
// for create-paths that may default to the open year.
//
// Consumers must treat the resolved context as read-only information; the
// `Explicit` flag distinguishes a user-supplied historical context from the
// server's default so surfaces can label what is being shown.

// uuidPatternText is the shared UUID shape (kept local so the resolver has
// no dependency on any other domain's internals).
var resolverUUIDPattern = regexp.MustCompile(`^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$`)

// EffectiveFY is the resolved read context for one FY-scoped request.
type EffectiveFY struct {
	FinancialYear FinancialYear
	// Explicit is true when the user supplied the id (deliberate
	// historical browsing); false when the server resolved the open year.
	Explicit bool
}

// IsReadOnly reports whether this context rejects writes (a closed year is
// a read-only historical view; the open year accepts ordinary business).
func (e EffectiveFY) IsReadOnly() bool {
	return e.FinancialYear.Status != "open"
}

// Resolver is the one canonical effective-FY mechanism. It is a separate
// small type (not a Service method) so read-heavy domains can depend on
// resolution without dragging in lifecycle dependencies.
type Resolver struct {
	pool *database.Pool
}

// NewResolver creates the canonical resolver.
func NewResolver(pool *database.Pool) *Resolver {
	return &Resolver{pool: pool}
}

// ResolveEffective resolves the effective financial year for a read.
//
//	explicitFY == "" → the single open year (NO_OPEN_FY when none exists);
//	explicitFY  set  → validated, existing, and lifecycle-checked.
func (r *Resolver) ResolveEffective(ctx context.Context, explicitFY string) (EffectiveFY, error) {
	if explicitFY == "" {
		return r.resolveOpen(ctx)
	}
	if !resolverUUIDPattern.MatchString(explicitFY) {
		return EffectiveFY{}, apperrors.New("FY_INVALID", 400, apperrors.CategoryValidation,
			"fy must be a valid financial year id.")
	}
	fy, err := scanFY(r.pool.QueryRow(ctx,
		`SELECT `+fyColumns+` FROM public.financial_years WHERE id = $1`, explicitFY))
	if errors.Is(err, pgx.ErrNoRows) {
		return EffectiveFY{}, apperrors.New("FY_NOT_FOUND", 404, apperrors.CategoryNotFound,
			"No financial year exists with that id.")
	}
	if err != nil {
		return EffectiveFY{}, apperrors.InternalError().WithCause(err)
	}
	if fy.Status == "upcoming" {
		return EffectiveFY{}, apperrors.New("FY_UPCOMING", 422, apperrors.CategoryBusinessRule,
			"An upcoming financial year cannot be viewed as a working or historical context.")
	}
	return EffectiveFY{FinancialYear: fy, Explicit: true}, nil
}

// openYearLookup is the resolver's open-year row lookup (a package seam:
// tests substitute it to exercise the no-open-year mapping without
// touching the shared seeded ladder, which the lifecycle guards make
// un-scratchable from application roles).
var openYearLookup = func(ctx context.Context, p *database.Pool) (FinancialYear, error) {
	return scanFY(p.QueryRow(ctx,
		`SELECT `+fyColumns+` FROM public.financial_years WHERE status = 'open' ORDER BY start_date LIMIT 1`))
}

// resolveOpen resolves the single open year — the operating year by
// definition (status-based, never date-based). The one-open-year invariant
// is database-guarded (lifecycle triggers); ORDER BY start_date keeps the
// resolution deterministic under any historical anomaly.
func (r *Resolver) resolveOpen(ctx context.Context) (EffectiveFY, error) {
	fy, err := openYearLookup(ctx, r.pool)
	if errors.Is(err, pgx.ErrNoRows) {
		return EffectiveFY{}, apperrors.New("NO_OPEN_FY", 409, apperrors.CategoryBusinessRule,
			"No financial year is currently open. Open a year to continue.")
	}
	if err != nil {
		return EffectiveFY{}, apperrors.InternalError().WithCause(err)
	}
	return EffectiveFY{FinancialYear: fy, Explicit: false}, nil
}

// FYContext is the wire shape every FY-scoped read echoes so the client
// can label exactly what it is showing (and derive read-only mode) without
// any prior FY discovery request.
type FYContext struct {
	ID        string `json:"id"`
	StartDate string `json:"start_date"`
	EndDate   string `json:"end_date"`
	Status    string `json:"status"`
	ReadOnly  bool   `json:"readOnly"`
	// Explicit is true when this context was the user's deliberate
	// historical selection (absent/false = the server-resolved open year).
	Explicit bool   `json:"explicit,omitempty"`
	Label    string `json:"label"`
}

// Context converts the resolved year into its wire echo.
func (e EffectiveFY) Context() FYContext {
	return FYContext{
		ID:        e.FinancialYear.ID,
		StartDate: e.FinancialYear.StartDate,
		EndDate:   e.FinancialYear.EndDate,
		Status:    e.FinancialYear.Status,
		ReadOnly:  e.IsReadOnly(),
		Explicit:  e.Explicit,
		Label:     e.FinancialYear.Label(),
	}
}
