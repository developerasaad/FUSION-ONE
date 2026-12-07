// Copyright (c) 2026 developerasaad
// All rights reserved.

package financialyear

import (
	"context"
	"os"
	"strings"
	"testing"
	"time"

	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

const (
	ownerEmail = "owner.e2e@fusionone.test"
	staffEmail = "staff.e2e@fusionone.test"
)

func connectPool(t *testing.T) *database.Pool {
	t.Helper()
	env := config.ReadEnvFile("../../../.env")
	if env["SUPABASE_DB_URL"] == "" {
		t.Fatal("server/.env must define SUPABASE_DB_URL for integration tests")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	pool, err := database.Connect(ctx, env["SUPABASE_DB_URL"])
	if err != nil {
		t.Fatalf("connect: %v", err)
	}
	t.Cleanup(pool.Close)
	return pool
}

func userIDByEmail(t *testing.T, pool *database.Pool, emailAddr string) string {
	t.Helper()
	var id string
	if err := pool.QueryRow(context.Background(),
		`SELECT id FROM public.users WHERE email = $1`, emailAddr).Scan(&id); err != nil {
		t.Fatalf("load user %s: %v", emailAddr, err)
	}
	return id
}

func fyByStatus(t *testing.T, pool *database.Pool, status string) FinancialYear {
	t.Helper()
	fy, err := scanFY(pool.QueryRow(context.Background(),
		`SELECT `+fyColumns+` FROM public.financial_years WHERE status = $1`, status))
	if err != nil {
		t.Fatalf("load %s financial year: %v", status, err)
	}
	return fy
}

// systemService returns a service on the real business clock.
func systemService(t *testing.T) (*Service, *database.Pool, string, string) {
	t.Helper()
	pool := connectPool(t)
	service := NewService(pool, clock.System{})
	return service, pool, userIDByEmail(t, pool, ownerEmail), userIDByEmail(t, pool, staffEmail)
}

// TestLadderReads verifies the read-only surface against the seeded TEST
// baseline without mutating it: the ladder, the closed-year persisted
// record viewer, and the open-year live review.
func TestLadderReads(t *testing.T) {
	service, _, _, _ := systemService(t)
	ctx := context.Background()

	// 1. The seeded ladder: FY 2025-26 CLOSED, 2026-27 OPEN, 2027-28
	//    UPCOMING, ordered by start date.
	years, err := service.List(ctx)
	if err != nil {
		t.Fatalf("list: %v", err)
	}
	if len(years) != 3 {
		t.Fatalf("expected the 3-year seeded ladder, got %d years", len(years))
	}
	wantStatuses := []string{"closed", "open", "upcoming"}
	for i, want := range wantStatuses {
		if years[i].Status != want {
			t.Fatalf("year %d: expected status %s, got %s", i, want, years[i].Status)
		}
	}
	if years[1].StartDate != "2026-04-01" || years[1].EndDate != "2027-03-31" {
		t.Fatalf("open year range mismatch: %s..%s", years[1].StartDate, years[1].EndDate)
	}
	if years[1].Label() != "2026-27" {
		t.Fatalf("label mismatch: %s", years[1].Label())
	}

	// 2. Closed-year readiness: the PERSISTED closing record (viewer mode).
	closed := years[0]
	closedReview, err := service.Readiness(ctx, closed.ID)
	if err != nil {
		t.Fatalf("closed readiness: %v", err)
	}
	if closedReview.Status != "closed" || closedReview.CanClose {
		t.Fatalf("closed review must report status=closed can_close=false, got %+v", closedReview)
	}
	if closedReview.ClosingRecord == nil {
		t.Fatal("closed review must carry the persisted closing record")
	}
	record := closedReview.ClosingRecord
	if record.FinancialYearID != closed.ID || record.SaleCounter != closed.SaleCounter {
		t.Fatalf("closing record does not match the closed year: %+v", record)
	}
	if len(closedReview.Findings) == 0 {
		t.Fatal("closed review must carry the persisted findings")
	}
	for _, finding := range closedReview.Findings {
		switch finding.Severity {
		case "blocking", "warning", "info":
		default:
			t.Fatalf("unexpected severity %q", finding.Severity)
		}
	}

	// 3. Open-year readiness: the live review — cannot close yet (the end
	//    date has not passed), findings and summary present.
	open := years[1]
	openReview, err := service.Readiness(ctx, open.ID)
	if err != nil {
		t.Fatalf("open readiness: %v", err)
	}
	if openReview.Status != "open" || openReview.CanClose {
		t.Fatalf("open review must report can_close=false before the end date, got %+v", openReview)
	}
	if openReview.CloseBlockedReason == nil ||
		!strings.Contains(*openReview.CloseBlockedReason, "cannot be closed before the end date") {
		t.Fatalf("expected the end-date block reason, got %+v", openReview.CloseBlockedReason)
	}
	if openReview.Summary == nil {
		t.Fatal("open review must carry the summary counts")
	}
	if (*openReview.Summary)["info"] < 3 {
		t.Fatalf("expected at least the three info summaries, got %+v", openReview.Summary)
	}
	if openReview.BusinessDate == nil {
		t.Fatal("open review must carry the business date")
	}

	// 4. Upcoming-year readiness is a state error; unknown id is 404.
	upcoming := years[2]
	if _, err := service.Readiness(ctx, upcoming.ID); !apperrors.Is(err, "FY_READINESS_INVALID_STATE") {
		t.Fatalf("upcoming readiness must be a state error, got %v", err)
	}
	if _, err := service.Readiness(ctx, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "FY_NOT_FOUND") {
		t.Fatalf("unknown year must be FY_NOT_FOUND, got %v", err)
	}
}

// TestCreateRejections covers the side-effect-free create validations and
// the owner-only guard against the shared baseline.
func TestCreateRejections(t *testing.T) {
	service, _, ownerID, staffID := systemService(t)
	ctx := context.Background()

	// Owner-only: a staff actor is denied by the PostgreSQL second
	// challenge.
	if _, err := service.Create(ctx, staffID, "2099-04-01", "2100-03-31"); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff creating a year must hit the permission guard, got %v", err)
	}

	// Overlap with the open year (the same 2026-27 range).
	if _, err := service.Create(ctx, ownerID, "2026-04-01", "2027-03-31"); !apperrors.Is(err, "FY_OVERLAPS") {
		t.Fatalf("overlapping range must be FY_OVERLAPS, got %v", err)
	}

	// Indian-FY shape: not a 1 April start.
	if _, err := service.Create(ctx, ownerID, "2099-05-01", "2100-03-31"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("non-April start must be rejected, got %v", err)
	}
	// Not an exact one-year span.
	if _, err := service.Create(ctx, ownerID, "2099-04-01", "2101-03-31"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("two-year span must be rejected, got %v", err)
	}
	// End before start.
	if _, err := service.Create(ctx, ownerID, "2099-04-01", "2099-03-31"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("reversed range must be rejected, got %v", err)
	}
	// Missing dates.
	if _, err := service.Create(ctx, ownerID, "", "2100-03-31"); !apperrors.Is(err, "API_REQUEST_INVALID") {
		t.Fatalf("missing start must be rejected, got %v", err)
	}

	// The rejections must have consumed nothing: still exactly 3 years.
	years, err := service.List(ctx)
	if err != nil {
		t.Fatalf("list after rejections: %v", err)
	}
	if len(years) != 3 {
		t.Fatalf("rejections must leave the ladder untouched, got %d years", len(years))
	}
}

// TestOpenAndCloseRejections covers the lifecycle rejections and the
// owner-only guard against the shared baseline (no mutations).
func TestOpenAndCloseRejections(t *testing.T) {
	service, pool, ownerID, staffID := systemService(t)
	ctx := context.Background()
	open := fyByStatus(t, pool, "open")
	upcoming := fyByStatus(t, pool, "upcoming")
	closed := fyByStatus(t, pool, "closed")

	// Owner-only guards (PostgreSQL second challenge).
	if _, err := service.Open(ctx, staffID, upcoming.ID); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff opening must hit the permission guard, got %v", err)
	}
	if _, err := service.Close(ctx, staffID, open.ID); !apperrors.Is(err, "API_PERMISSION_DENIED") {
		t.Fatalf("staff closing must hit the permission guard, got %v", err)
	}

	// Opening an already-open year is idempotent.
	result, err := service.Open(ctx, ownerID, open.ID)
	if err != nil {
		t.Fatalf("idempotent open: %v", err)
	}
	if !result.AlreadyOpen || result.Status != "open" || result.FinancialYearID != open.ID {
		t.Fatalf("idempotent open result mismatch: %+v", result)
	}

	// Opening an upcoming year before its start date is rejected.
	if _, err := service.Open(ctx, ownerID, upcoming.ID); !apperrors.Is(err, "FY_START_NOT_ARRIVED") {
		t.Fatalf("premature open must be FY_START_NOT_ARRIVED, got %v", err)
	}

	// Closing the open year before its end date is rejected.
	if _, err := service.Close(ctx, ownerID, open.ID); !apperrors.Is(err, "FY_NOT_ENDED") {
		t.Fatalf("premature close must be FY_NOT_ENDED, got %v", err)
	}

	// Closing an already-closed year is rejected.
	if _, err := service.Close(ctx, ownerID, closed.ID); !apperrors.Is(err, "FY_ALREADY_CLOSED") {
		t.Fatalf("double close must be FY_ALREADY_CLOSED, got %v", err)
	}

	// Unknown year: 404 on both paths.
	if _, err := service.Open(ctx, ownerID, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "FY_NOT_FOUND") {
		t.Fatalf("open unknown year must be FY_NOT_FOUND, got %v", err)
	}
	if _, err := service.Close(ctx, ownerID, "00000000-0000-0000-0000-000000000000"); !apperrors.Is(err, "FY_NOT_FOUND") {
		t.Fatalf("close unknown year must be FY_NOT_FOUND, got %v", err)
	}

	// The store pointer never moved.
	var activeID string
	if err := pool.QueryRow(ctx, `SELECT active_financial_year_id::text FROM public.store`).Scan(&activeID); err != nil {
		t.Fatalf("store pointer: %v", err)
	}
	if activeID != open.ID {
		t.Fatalf("store pointer must still reference the open year, got %s", activeID)
	}
}

// TestFullLifecycle exercises the complete close → open transition with an
// injected business clock. It MUTATES the shared ladder (closes the open
// year, opens the next), so it runs ONLY when explicitly requested:
//
//	FUSIONONE_LIFECYCLE_TEST=1 go test ./internal/domain/financialyear \
//	  -run TestFullLifecycle -v
//
// Standard procedure (restores the baseline afterwards):
//
//  1. bun run reset-test.ts && bun run seed-test-baseline.ts   (database/tools)
//  2. FUSIONONE_LIFECYCLE_TEST=1 go test ./internal/domain/financialyear -run TestFullLifecycle -v
//  3. bun run reset-test.ts && bun run seed-test-baseline.ts   (restore)
func TestFullLifecycle(t *testing.T) {
	if os.Getenv("FUSIONONE_LIFECYCLE_TEST") != "1" {
		t.Skip("set FUSIONONE_LIFECYCLE_TEST=1 (see the procedure in this test's comment)")
	}
	pool := connectPool(t)
	ctx := context.Background()
	ownerID := userIDByEmail(t, pool, ownerEmail)

	// Precondition: the standard seeded ladder.
	open := fyByStatus(t, pool, "open")
	upcoming := fyByStatus(t, pool, "upcoming")
	if open.StartDate != "2026-04-01" || upcoming.StartDate != "2027-04-01" {
		t.Fatalf("expected the seeded 2026-27 open / 2027-28 upcoming ladder, got %s..%s / %s..%s",
			open.StartDate, open.EndDate, upcoming.StartDate, upcoming.EndDate)
	}

	// A clock parked just after the open year's end date.
	afterEnd := clock.Fixed(time.Date(2027, 4, 15, 10, 0, 0, 0, clock.IST))
	service := NewService(pool, afterEnd)

	// 1. Readiness with the injected clock: the year has ended and can
	//    close when no blocking finding exists.
	review, err := service.Readiness(ctx, open.ID)
	if err != nil {
		t.Fatalf("readiness: %v", err)
	}
	if review.CanClose {
		// Proceed — this is the expected clean-data path.
	} else if review.CloseBlockedReason != nil && strings.Contains(*review.CloseBlockedReason, "blocking") {
		t.Fatalf("seeded data must not carry blocking findings: %s", *review.CloseBlockedReason)
	} else {
		t.Fatalf("expected can_close=true with the clock past the end date, got %+v", review.CloseBlockedReason)
	}

	// 2. Create a far-future upcoming year first (success path; the final
	//    reset wipes it).
	createdID, err := service.Create(ctx, ownerID, "2099-04-01", "2100-03-31")
	if err != nil {
		t.Fatalf("create: %v", err)
	}
	created, err := scanFY(pool.QueryRow(ctx,
		`SELECT `+fyColumns+` FROM public.financial_years WHERE id = $1`, createdID))
	if err != nil {
		t.Fatalf("load created year: %v", err)
	}
	if created.Status != "upcoming" || created.SaleCounter != 0 {
		t.Fatalf("created year must be strictly upcoming with zero counters: %+v", created)
	}

	// 3. Close the open year: the validation reruns transactionally, the
	//    immutable closing record is persisted, the year freezes, and the
	//    next year is found (not duplicated).
	summary, err := service.Close(ctx, ownerID, open.ID)
	if err != nil {
		t.Fatalf("close: %v", err)
	}
	if summary.ClosingID == "" || summary.Blocking != 0 {
		t.Fatalf("close summary mismatch: %+v", summary)
	}
	if summary.NextFinancialYearID != upcoming.ID {
		t.Fatalf("close must reuse the existing next year %s, got %s", upcoming.ID, summary.NextFinancialYearID)
	}
	frozen, err := scanFY(pool.QueryRow(ctx,
		`SELECT `+fyColumns+` FROM public.financial_years WHERE id = $1`, open.ID))
	if err != nil {
		t.Fatalf("reload closed year: %v", err)
	}
	if frozen.Status != "closed" || frozen.ClosedAt == nil || frozen.ClosedBy == nil || *frozen.ClosedBy != ownerID {
		t.Fatalf("closed year must carry status/closed_at/closed_by: %+v", frozen)
	}
	// The closing record is persisted with the frozen counters and the
	// receivables/payables from the seeded outstanding data.
	var recordCount int
	if err := pool.QueryRow(ctx,
		`SELECT count(*) FROM public.financial_year_closings WHERE financial_year_id = $1`, open.ID).
		Scan(&recordCount); err != nil || recordCount != 1 {
		t.Fatalf("expected exactly one closing record, got %d (%v)", recordCount, err)
	}
	if summary.TotalReceivables <= 0 {
		t.Fatalf("seeded data must carry outstanding receivables, got %+v", summary)
	}

	// 4. Open the next year: the predecessor is closed with a record, the
	//    start date has arrived (injected clock), and the opening balances
	//    derive from the closing record.
	openResult, err := service.Open(ctx, ownerID, upcoming.ID)
	if err != nil {
		t.Fatalf("open: %v", err)
	}
	if openResult.AlreadyOpen || openResult.Status != "open" {
		t.Fatalf("open result mismatch: %+v", openResult)
	}
	if openResult.AccountsApplied == 0 {
		t.Fatal("expected opening balances applied from the closing record")
	}
	// Verify the opening-balance ledger rows and the store pointer.
	var openingRows int
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.account_transactions
                 WHERE financial_year_id = $1 AND reference_type = 'opening_balance'`, upcoming.ID).
		Scan(&openingRows); err != nil {
		t.Fatalf("opening rows: %v", err)
	}
	if openingRows != openResult.AccountsApplied {
		t.Fatalf("opening rows %d != accounts applied %d", openingRows, openResult.AccountsApplied)
	}
	var notes string
	if err := pool.QueryRow(ctx, `
                SELECT notes FROM public.account_transactions
                 WHERE financial_year_id = $1 AND reference_type = 'opening_balance' LIMIT 1`, upcoming.ID).
		Scan(&notes); err != nil {
		t.Fatalf("opening note: %v", err)
	}
	if !strings.Contains(notes, "FY 2026-27") {
		t.Fatalf("opening note must carry the predecessor label, got %q", notes)
	}
	var activeID string
	if err := pool.QueryRow(ctx, `SELECT active_financial_year_id::text FROM public.store`).Scan(&activeID); err != nil {
		t.Fatalf("store pointer: %v", err)
	}
	if activeID != upcoming.ID {
		t.Fatalf("store pointer must move to the new year, got %s", activeID)
	}

	// 5. Opening is idempotent under the same conditions.
	again, err := service.Open(ctx, ownerID, upcoming.ID)
	if err != nil {
		t.Fatalf("idempotent open: %v", err)
	}
	if !again.AlreadyOpen || again.AccountsApplied != 0 {
		t.Fatalf("idempotent open mismatch: %+v", again)
	}
	// And the opening balances were not duplicated.
	var openingAfter int
	if err := pool.QueryRow(ctx, `
                SELECT count(*) FROM public.account_transactions
                 WHERE financial_year_id = $1 AND reference_type = 'opening_balance'`, upcoming.ID).
		Scan(&openingAfter); err != nil {
		t.Fatalf("opening rows after idempotent open: %v", err)
	}
	if openingAfter != openingRows {
		t.Fatalf("idempotent open must not duplicate opening balances: %d -> %d", openingRows, openingAfter)
	}

	// 6. The closed-year readiness now serves the PERSISTED record.
	closedReview, err := service.Readiness(ctx, open.ID)
	if err != nil {
		t.Fatalf("closed readiness: %v", err)
	}
	if closedReview.Status != "closed" || closedReview.ClosingRecord == nil {
		t.Fatalf("closed review must serve the persisted record: %+v", closedReview)
	}
	if closedReview.ClosingRecord.TotalReceivables != summary.TotalReceivables {
		t.Fatalf("persisted receivables %v != close summary %v",
			closedReview.ClosingRecord.TotalReceivables, summary.TotalReceivables)
	}

	// 7. A far-future year cannot open before its start date (this check
	//    fires first). A next-year open while its predecessor is still
	//    open is rejected by the predecessor rule (the check order mirrors
	//    the reference RPC), and the single-open invariant itself is
	//    enforced by the race-proof partial unique index.
	if _, err := service.Open(ctx, ownerID, createdID); !apperrors.Is(err, "FY_START_NOT_ARRIVED") {
		t.Fatalf("premature open must be FY_START_NOT_ARRIVED, got %v", err)
	}
	nextYearService := NewService(pool, clock.Fixed(time.Date(2028, 4, 15, 10, 0, 0, 0, clock.IST)))
	nextYearID, err := nextYearService.Create(ctx, ownerID, "2028-04-01", "2029-03-31")
	if err != nil {
		t.Fatalf("create next-next year: %v", err)
	}
	if _, err := nextYearService.Open(ctx, ownerID, nextYearID); !apperrors.Is(err, "FY_PREDECESSOR_NOT_CLOSED") {
		t.Fatalf("opening over an open predecessor must be rejected, got %v", err)
	}
	var singleOpenIndex bool
	if err := pool.QueryRow(ctx, `
                SELECT EXISTS (SELECT 1 FROM pg_indexes
                 WHERE schemaname = 'public' AND indexname = 'one_open_financial_year')`).
		Scan(&singleOpenIndex); err != nil || !singleOpenIndex {
		t.Fatalf("the one_open_financial_year partial unique index must exist (%v)", err)
	}
}
