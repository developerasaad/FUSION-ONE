// Copyright (c) 2026 developerasaad
// All rights reserved.

package financialyear

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/domain/alerts"
	"fusionone.com/server/internal/platform/audit"
	"fusionone.com/server/internal/platform/clock"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// Service implements the financial-year lifecycle.
type Service struct {
	pool  *database.Pool
	clock clock.Clock
}

// NewService creates the financial-year service. The clock is the
// authoritative business-date source; every lifecycle transaction also
// installs it as the transaction-local fusionone.business_date session
// override so the database-side guards (triggers) decide against exactly
// the same date.
func NewService(pool *database.Pool, clock clock.Clock) *Service {
	return &Service{pool: pool, clock: clock}
}

// FinancialYear is one ladder row.
type FinancialYear struct {
	ID              string     `json:"id"`
	StartDate       string     `json:"start_date"`
	EndDate         string     `json:"end_date"`
	Status          string     `json:"status"`
	ClosedAt        *time.Time `json:"closed_at"`
	ClosedBy        *string    `json:"closed_by"`
	SaleCounter     int        `json:"sale_counter"`
	PurchaseCounter int        `json:"purchase_counter"`
	ProformaCounter int        `json:"proforma_counter"`
}

// StartYearFull returns the four-digit start year ("2026").
func (fy FinancialYear) StartYearFull() string {
	if len(fy.StartDate) >= 4 {
		return fy.StartDate[:4]
	}
	return fy.StartDate
}

// EndYear2 returns the zero-padded two-digit end year ("27").
func (fy FinancialYear) EndYear2() string {
	if len(fy.EndDate) >= 4 {
		year := fy.EndDate[:4]
		if len(year) == 4 {
			two := year[2:]
			if len(two) == 2 {
				return two
			}
		}
	}
	return fy.EndDate
}

// Label returns the display label ("2026-27").
func (fy FinancialYear) Label() string {
	return fy.StartYearFull() + "-" + fy.EndYear2()
}

const fyColumns = `id, start_date::text, end_date::text, status, closed_at, closed_by,
        sale_counter, purchase_counter, proforma_counter`

func scanFY(scanner interface{ Scan(dest ...any) error }) (FinancialYear, error) {
	var fy FinancialYear
	err := scanner.Scan(&fy.ID, &fy.StartDate, &fy.EndDate, &fy.Status, &fy.ClosedAt, &fy.ClosedBy,
		&fy.SaleCounter, &fy.PurchaseCounter, &fy.ProformaCounter)
	return fy, err
}

// List returns the ladder ordered by start date.
func (s *Service) List(ctx context.Context) ([]FinancialYear, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+fyColumns+` FROM public.financial_years ORDER BY start_date`)
	if err != nil {
		return nil, internal(err)
	}
	defer rows.Close()

	years := make([]FinancialYear, 0)
	for rows.Next() {
		fy, err := scanFY(rows)
		if err != nil {
			return nil, internal(err)
		}
		years = append(years, fy)
	}
	return years, rows.Err()
}

// Create adds a strictly UPCOMING year (owner-only via the fy.manage
// permission, enforced by both Go and the transaction-side guard). Indian
// financial-year shape enforced: 1 April start, exact one-year span.
func (s *Service) Create(ctx context.Context, actorID, startDate, endDate string) (string, error) {
	if startDate == "" || endDate == "" {
		return "", requestInvalid("Start date and end date are required.")
	}
	if startDate >= endDate {
		return "", requestInvalid("Start date must be earlier than end date.")
	}
	start, err := time.Parse("2006-01-02", startDate)
	if err != nil {
		return "", requestInvalid("Start date must be a valid date.")
	}
	end, err := time.Parse("2006-01-02", endDate)
	if err != nil {
		return "", requestInvalid("End date must be a valid date.")
	}
	if start.Month() != time.April || start.Day() != 1 {
		return "", requestInvalid("An Indian financial year starts on 1 April.")
	}
	if !end.Equal(start.AddDate(1, 0, 0).AddDate(0, 0, -1)) {
		return "", requestInvalid("The financial year must span exactly one year (1 April to 31 March).")
	}

	var id string
	err = s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "fy.manage"); err != nil {
			return err
		}
		if err := establishBusinessDate(tx, ctx, s.clock.BusinessDate()); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `
                        INSERT INTO public.financial_years (start_date, end_date, status)
                        VALUES ($1, $2, 'upcoming')
                        RETURNING id`, start, end).Scan(&id)
	})
	if err != nil {
		return "", mapDatabaseError(err)
	}
	return id, nil
}

// OpenResult is the year-transition outcome (contract preserved).
type OpenResult struct {
	FinancialYearID string `json:"financial_year_id"`
	Status          string `json:"status"`
	AccountsApplied int    `json:"accounts_applied"`
	AlreadyOpen     bool   `json:"already_open"`
}

// Open performs the year transition: the start date must have arrived, the
// predecessor must be CLOSED with an authoritative closing record, and no
// other year may be open. Opening balances are applied idempotently from
// the predecessor's closing record and the store pointer moves atomically.
// Idempotent for an already-open year.
func (s *Service) Open(ctx context.Context, actorID, fyID string) (OpenResult, error) {
	var result OpenResult
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "fy.manage"); err != nil {
			return err
		}
		if err := establishBusinessDate(tx, ctx, s.clock.BusinessDate()); err != nil {
			return err
		}

		// Serialize every opening attempt (transaction-scoped advisory lock,
		// the same key the SQL RPC used).
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext('fusionone:open_financial_year'))`); err != nil {
			return err
		}

		fy, err := lockYear(tx, ctx, fyID)
		if err != nil {
			return err
		}

		// Idempotent: opening an already-open year is a no-op.
		if fy.Status == "open" {
			result = OpenResult{FinancialYearID: fy.ID, Status: "open", AccountsApplied: 0, AlreadyOpen: true}
			return nil
		}
		if fy.Status != "upcoming" {
			return conflict("FY_NOT_UPCOMING", "Only an upcoming financial year can be opened.")
		}

		businessDate := s.clock.BusinessDate()
		if businessDate.Format("2006-01-02") < fy.StartDate {
			return conflict("FY_START_NOT_ARRIVED",
				fmt.Sprintf("The financial year cannot be opened before its start date (%s) has arrived.", fy.StartDate))
		}

		// The preceding year must be CLOSED with an authoritative closing
		// record (an expired-but-unclosed year never silently lets the next
		// one open).
		var pred FinancialYear
		predFound := false
		err = tx.QueryRow(ctx,
			`SELECT `+fyColumns+` FROM public.financial_years WHERE end_date = $1::date - 1`, fy.StartDate).
			Scan(&pred.ID, &pred.StartDate, &pred.EndDate, &pred.Status, &pred.ClosedAt, &pred.ClosedBy,
				&pred.SaleCounter, &pred.PurchaseCounter, &pred.ProformaCounter)
		if err == nil {
			predFound = true
		} else if !errors.Is(err, pgx.ErrNoRows) {
			return err
		}
		if predFound {
			if pred.Status != "closed" {
				return conflict("FY_PREDECESSOR_NOT_CLOSED",
					fmt.Sprintf("Close financial year %s first — the preceding year must be closed before this one can open.", pred.Label()))
			}
			var hasRecord bool
			if err := tx.QueryRow(ctx,
				`SELECT EXISTS (SELECT 1 FROM public.financial_year_closings WHERE financial_year_id = $1)`, pred.ID).
				Scan(&hasRecord); err != nil {
				return err
			}
			if !hasRecord {
				return conflict("FY_PREDECESSOR_NO_CLOSING_RECORD",
					"The preceding financial year has no closing record — it requires an audited correction before this year can open.")
			}
		}

		// Single-open recheck under the advisory lock (the partial unique
		// index remains the race-proof backstop).
		var otherOpen bool
		if err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM public.financial_years WHERE status = 'open' AND id <> $1)`, fy.ID).
			Scan(&otherOpen); err != nil {
			return err
		}
		if otherOpen {
			return conflict("FY_ALREADY_OPEN_CONFLICT",
				"Another financial year is already open — close it before opening this one.")
		}

		// Activate the year FIRST, then apply the opening balances derived
		// from the predecessor's finalized closing record (idempotent:
		// balances are applied only when none exist yet; the write guards
		// see the new year as open for its own opening-balance rows).
		if _, err := tx.Exec(ctx,
			`UPDATE public.financial_years SET status = 'open' WHERE id = $1`, fy.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.store SET active_financial_year_id = $1
                         WHERE active_financial_year_id IS DISTINCT FROM $1`, fy.ID); err != nil {
			return err
		}

		accountsApplied := 0
		if predFound {
			var hasOpening bool
			if err := tx.QueryRow(ctx, `
                                SELECT EXISTS (SELECT 1 FROM public.account_transactions
                                                WHERE financial_year_id = $1 AND reference_type = 'opening_balance')`, fy.ID).
				Scan(&hasOpening); err != nil {
				return err
			}
			if !hasOpening {
				tag, err := tx.Exec(ctx, `
                                        INSERT INTO public.account_transactions (
                                                bank_account_id, payment_mode_id, type, amount, date,
                                                reference_type, reference_id, financial_year_id, notes
                                        )
                                        SELECT cab.bank_account_id, NULL,
                                               CASE WHEN cab.balance > 0 THEN 'credit' ELSE 'debit' END,
                                               abs(cab.balance), $2::date,
                                               'opening_balance', $3, $1,
                                               'Opening balance carried forward from FY ' || $4 || '-' || $5
                                          FROM public.closing_account_balances cab
                                          JOIN public.financial_year_closings c ON c.id = cab.closing_id
                                         WHERE c.financial_year_id = $3 AND cab.balance <> 0`,
					fy.ID, fy.StartDate, pred.ID, pred.StartYearFull(), pred.EndYear2())
				if err != nil {
					return err
				}
				accountsApplied = int(tag.RowsAffected())
			}
		}

		// Alert maintenance (0067): an open year becomes subject to the
		// ended-but-still-open condition (visible from end date + 1 day).
		if _, err := tx.Exec(ctx, `SELECT private.maintain_fy_ended_alert($1)`, fy.ID); err != nil {
			return err
		}
		result = OpenResult{FinancialYearID: fy.ID, Status: "open", AccountsApplied: accountsApplied, AlreadyOpen: false}
		return nil
	})
	if err != nil {
		return OpenResult{}, mapDatabaseError(err)
	}
	return result, nil
}

// Close finalizes an open year: the full validation reruns inside the
// transaction (preview and final close share ONE implementation — the lock
// plus rerun close the TOCTOU window), the immutable closing record is
// persisted, the year is frozen, and the next year is prepared strictly as
// UPCOMING.
func (s *Service) Close(ctx context.Context, actorID, fyID string) (CloseSummary, error) {
	var summary CloseSummary
	var closeBlockers []Finding
	var closeFYStart, closeFYEnd string
	err := s.pool.WithUserTransaction(ctx, actorID, func(tx pgx.Tx) error {
		if err := requirePermission(tx, ctx, "fy.manage"); err != nil {
			return err
		}
		if err := establishBusinessDate(tx, ctx, s.clock.BusinessDate()); err != nil {
			return err
		}

		fy, err := lockYear(tx, ctx, fyID)
		if err != nil {
			return err
		}
		if fy.Status == "closed" {
			return conflict("FY_ALREADY_CLOSED", "This financial year is already closed.")
		}
		if fy.Status != "open" {
			return conflict("FY_NOT_OPEN", "Only an open financial year can be closed.")
		}

		// The year must actually have ended.
		businessDate := s.clock.BusinessDate()
		if businessDate.Format("2006-01-02") <= fy.EndDate {
			return conflict("FY_NOT_ENDED",
				fmt.Sprintf("This financial year ends on %s — it cannot be closed before the end date has passed.", fy.EndDate))
		}

		findings, err := validateClose(ctx, tx, fy)
		if err != nil {
			return err
		}
		blocking, warnings, info := countFindings(findings)
		if blocking > 0 {
			firstMessage := ""
			for _, f := range findings {
				if f.Severity == "blocking" {
					firstMessage = f.Message
					closeBlockers = append(closeBlockers, f)
				}
			}
			closeFYStart = fy.StartDate
			closeFYEnd = fy.EndDate
			return conflict("FY_BLOCKING_FINDINGS",
				fmt.Sprintf("Cannot close: %d blocking issue(s) must be resolved first (first issue: %s)", blocking, firstMessage))
		}

		// Persist the authoritative closing record, then freeze the year.
		summary, err = writeClosingRecord(ctx, tx, fy, actorID, false)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `
                        UPDATE public.financial_years
                           SET status = 'closed', closed_at = now(), closed_by = nullif($2, '')::uuid
                         WHERE id = $1`, fy.ID, actorID); err != nil {
			return err
		}

		// Prepare the next financial year strictly as UPCOMING
		// (find-or-create; opening happens only through Open).
		var nextStart, nextEnd string
		if err := tx.QueryRow(ctx, `
                        SELECT (end_date + 1)::text, (((end_date + 1) + interval '1 year')::date - 1)::text
                          FROM public.financial_years WHERE id = $1`, fy.ID).Scan(&nextStart, &nextEnd); err != nil {
			return err
		}
		var nextID string
		err = tx.QueryRow(ctx,
			`SELECT id FROM public.financial_years WHERE start_date = $1::date`, nextStart).Scan(&nextID)
		if errors.Is(err, pgx.ErrNoRows) {
			if err := tx.QueryRow(ctx, `
                                INSERT INTO public.financial_years (start_date, end_date, status)
                                VALUES ($1::date, $2::date, 'upcoming')
                                RETURNING id`, nextStart, nextEnd).Scan(&nextID); err != nil {
				return err
			}
		} else if err != nil {
			return err
		}
		summary.NextFinancialYearID = nextID

		// Alert maintenance (0067): the closed year's ended-condition and
		// any recorded closing blockers resolve -- same transaction.
		if _, err := tx.Exec(ctx, `SELECT private.maintain_fy_ended_alert($1)`, fy.ID); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, $2)`,
			"fy_closing_blocked:"+fy.ID, "closed"); err != nil {
			return err
		}
		return audit.Record(tx, ctx, actorID, "fy.closed", "financial_year", fy.ID,
			map[string]string{"closing_id": summary.ClosingID, "warnings": fmt.Sprint(warnings), "info": fmt.Sprint(info)})
	})
	if err != nil {
		// Alert maintenance (0067): the failed close attempt is the
		// authoritative record of payment/ledger/reconciliation blockers
		// (the business transaction rolled back; the alert records the
		// actual attempt in its own transaction -- no email, in-app only).
		if len(closeBlockers) > 0 {
			codes := make([]string, 0, len(closeBlockers))
			for _, f := range closeBlockers {
				codes = append(codes, f.Code)
			}
			if blockAlert := alerts.FYClosingBlocked(context.Background(), s.pool,
				fyID, closeFYStart, closeFYEnd, len(closeBlockers), codes); blockAlert != nil {
				slog.Error("failed to record the closing-blocker alert",
					"fyId", fyID, "cause", blockAlert.Error())
			}
		}
		return CloseSummary{}, mapDatabaseError(err)
	}
	return summary, nil
}

// ClosingReadiness is the shared read-only review: for an OPEN year the
// live validation plus close eligibility; for a CLOSED year the PERSISTED
// closing record (the closing-record viewer). The response shape is the
// product contract the closing-review UI renders.
type ClosingReadiness struct {
	FY                 map[string]any  `json:"fy"`
	Status             string          `json:"status"`
	CanClose           bool            `json:"can_close"`
	CloseBlockedReason *string         `json:"close_blocked_reason"`
	Findings           []Finding       `json:"findings"`
	Summary            *map[string]int `json:"summary,omitempty"`
	BusinessDate       *string         `json:"business_date,omitempty"`
	ClosingRecord      *ClosingRecord  `json:"closing_record,omitempty"`
}

// Readiness runs the review for one year.
func (s *Service) Readiness(ctx context.Context, fyID string) (ClosingReadiness, error) {
	var readiness ClosingReadiness
	err := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		fy, err := scanFY(tx.QueryRow(ctx,
			`SELECT `+fyColumns+` FROM public.financial_years WHERE id = $1`, fyID))
		if errors.Is(err, pgx.ErrNoRows) {
			return notFound()
		}
		if err != nil {
			return internal(err)
		}
		readiness.FY = map[string]any{
			"id": fy.ID, "start_date": fy.StartDate, "end_date": fy.EndDate, "status": fy.Status,
		}

		if fy.Status == "closed" {
			record, err := persistedClosingRecord(ctx, tx, fy.ID)
			if errors.Is(err, pgx.ErrNoRows) {
				return conflict("FY_CLOSED_NO_CLOSING_RECORD",
					"This financial year is closed but has no closing record — an audited correction is required.")
			}
			if err != nil {
				return internal(err)
			}
			findings, err := persistedFindings(ctx, tx, record.ID)
			if err != nil {
				return internal(err)
			}
			readiness.Status = "closed"
			readiness.CanClose = false
			readiness.Findings = findings
			readiness.ClosingRecord = &record
			return nil
		}

		if fy.Status != "open" {
			return conflict("FY_READINESS_INVALID_STATE",
				"Readiness review applies to an open or closed financial year.")
		}

		findings, err := validateClose(ctx, tx, fy)
		if err != nil {
			return internal(err)
		}
		blocking, warnings, info := countFindings(findings)

		// Close eligibility: the year must have ended and no blocking
		// finding may exist.
		canClose := false
		var reason *string
		businessDate := s.clock.BusinessDate().Format("2006-01-02")
		if businessDate <= fy.EndDate {
			message := fmt.Sprintf("This financial year ends on %s — it cannot be closed before the end date has passed", fy.EndDate)
			reason = &message
		} else if blocking > 0 {
			message := fmt.Sprintf("%d blocking issue(s) must be resolved before closing", blocking)
			reason = &message
		} else {
			canClose = true
		}

		readiness.Status = "open"
		readiness.CanClose = canClose
		readiness.CloseBlockedReason = reason
		readiness.Findings = findings
		summary := map[string]int{"blocking": blocking, "warnings": warnings, "info": info}
		readiness.Summary = &summary
		readiness.BusinessDate = &businessDate

		// Alert maintenance (0067): a clean review resolves a stale
		// closing-blocker alert (the data issues were fixed; the alert
		// no longer reflects reality). Same transaction as the review.
		if canClose {
			if _, err := tx.Exec(ctx, `SELECT private.resolve_alert($1, $2)`,
				"fy_closing_blocked:"+fy.ID, "readiness_clean"); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return ClosingReadiness{}, mapDatabaseError(err)
	}
	return readiness, nil
}

// lockYear loads a year under FOR UPDATE.
func lockYear(tx pgx.Tx, ctx context.Context, fyID string) (FinancialYear, error) {
	fy, err := scanFY(tx.QueryRow(ctx,
		`SELECT `+fyColumns+` FROM public.financial_years WHERE id = $1 FOR UPDATE`, fyID))
	if errors.Is(err, pgx.ErrNoRows) {
		return fy, notFound()
	}
	return fy, err
}

// establishBusinessDate installs the Go business date as the
// transaction-local fusionone.business_date override so database-side
// guards (triggers) evaluate the same day the service decided on.
func establishBusinessDate(tx pgx.Tx, ctx context.Context, businessDate time.Time) error {
	if _, err := tx.Exec(ctx, `SELECT set_config('fusionone.business_date', $1, true)`,
		clock.ISODate(businessDate)); err != nil {
		return fmt.Errorf("establish business date: %w", err)
	}
	return nil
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

func notFound() error {
	return apperrors.New("FY_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"This financial year does not exist.")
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

// mapDatabaseError converts constraint/trigger outcomes from the
// database-native guards into friendly errors.
func mapDatabaseError(err error) error {
	if err == nil {
		return nil
	}
	if apperrors.As(err) != nil {
		return err
	}
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23P01": // exclusion_violation — fy_no_overlap
			return conflict("FY_OVERLAPS", "The new financial year overlaps an existing one.")
		case "23505": // one_open_financial_year partial unique
			if pgErr.ConstraintName == "one_open_financial_year" {
				return conflict("FY_ALREADY_OPEN_CONFLICT",
					"Another financial year is already open — close it before opening this one.")
			}
		case "P0001": // RAISE from the lifecycle write guard
			message := pgErr.Message
			switch {
			case strings.Contains(message, "cannot be opened before its start date"):
				return conflict("FY_START_NOT_ARRIVED", message)
			case strings.Contains(message, "cannot be reopened"):
				return conflict("FY_ALREADY_CLOSED", message)
			}
		}
	}
	return internal(err)
}
