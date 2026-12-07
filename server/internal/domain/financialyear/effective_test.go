// Copyright (c) 2026 developerasaad
// All rights reserved.

package financialyear

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5"

	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// TestResolveEffective pins the canonical effective-FY resolution — the
// ONE mechanism every FY-scoped read uses (mandate §5):
//
//	absent fy      → the single OPEN year (status-based, never
//	                 calendar-based); NO_OPEN_FY when none exists;
//	explicit open  → the same year, Explicit=true;
//	explicit closed→ the historical read-only context, Explicit=true;
//	explicit upcoming → REJECTED (FY_UPCOMING);
//	unknown id     → FY_NOT_FOUND;
//	malformed id   → FY_INVALID.
func TestResolveEffective(t *testing.T) {
	pool := connectPool(t)
	ctx := context.Background()
	resolver := NewResolver(pool)

	// Baseline expectations from the seeded ladder.
	open := fyByStatus(t, pool, "open")
	closed := fyByStatus(t, pool, "closed")
	upcoming := fyByStatus(t, pool, "upcoming")

	// 1. Absent fy resolves the OPEN year (not by date — a year whose end
	//    date has passed but whose status is open remains the operating
	//    year; that state is exercised by the seeded ladder itself).
	got, err := resolver.ResolveEffective(ctx, "")
	if err != nil {
		t.Fatalf("default resolution: %v", err)
	}
	if got.FinancialYear.ID != open.ID {
		t.Fatalf("default must resolve the open year %s, got %s", open.ID, got.FinancialYear.ID)
	}
	if got.Explicit {
		t.Fatal("the default resolution must not be marked explicit")
	}
	if got.IsReadOnly() {
		t.Fatal("the open year must not be read-only")
	}
	echo := got.Context()
	if echo.ID != open.ID || echo.ReadOnly || echo.Status != "open" || echo.Label == "" {
		t.Fatalf("context echo must describe the open year: %+v", echo)
	}

	// 2. Explicit open year: same year, explicit.
	got, err = resolver.ResolveEffective(ctx, open.ID)
	if err != nil {
		t.Fatalf("explicit open: %v", err)
	}
	if got.FinancialYear.ID != open.ID || !got.Explicit {
		t.Fatalf("explicit open must resolve explicitly, got %+v", got)
	}

	// 3. Explicit closed year: the historical read-only context.
	got, err = resolver.ResolveEffective(ctx, closed.ID)
	if err != nil {
		t.Fatalf("explicit closed: %v", err)
	}
	if got.FinancialYear.ID != closed.ID || !got.Explicit || !got.IsReadOnly() {
		t.Fatalf("explicit closed must be the read-only historical context, got %+v", got)
	}
	if !got.Context().ReadOnly {
		t.Fatal("the closed-year echo must carry readOnly=true")
	}

	// 4. Explicit upcoming year is rejected with the typed error.
	if _, err = resolver.ResolveEffective(ctx, upcoming.ID); !apperrors.Is(err, "FY_UPCOMING") {
		t.Fatalf("upcoming year must be FY_UPCOMING, got %v", err)
	}

	// 5. Unknown but well-formed id → FY_NOT_FOUND.
	if _, err = resolver.ResolveEffective(ctx, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "FY_NOT_FOUND") {
		t.Fatalf("unknown year must be FY_NOT_FOUND, got %v", err)
	}

	// 6. Malformed ids → FY_INVALID.
	for _, bad := range []string{"not-a-uuid", "12345", "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzzX"} {
		if _, err = resolver.ResolveEffective(ctx, bad); !apperrors.Is(err, "FY_INVALID") {
			t.Fatalf("malformed fy %q must be FY_INVALID, got %v", bad, err)
		}
	}
}

// TestResolveEffectiveNoOpenYear pins the typed NO_OPEN_FY operational
// state. The seeded ladder's one open year is un-scratchable from
// application roles (RLS blocks the UPDATE for non-fy.manage actors and
// the lifecycle trigger makes a closed year permanent), so the no-row
// path is exercised through the openYearLookup seam: the resolver must
// map an empty ladder to the typed operational error, never to a silent
// fallback (a closed year must never silently become the operating
// context).
func TestResolveEffectiveNoOpenYear(t *testing.T) {
	pool := connectPool(t)
	resolver := NewResolver(pool)

	original := openYearLookup
	openYearLookup = func(ctx context.Context, p *database.Pool) (FinancialYear, error) {
		return FinancialYear{}, pgx.ErrNoRows
	}
	t.Cleanup(func() { openYearLookup = original })

	if _, err := resolver.ResolveEffective(context.Background(), ""); !apperrors.Is(err, "NO_OPEN_FY") {
		t.Fatalf("no-open-year state must be NO_OPEN_FY, got %v", err)
	}
}
