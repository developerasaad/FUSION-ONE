// Copyright (c) 2026 developerasaad
// All rights reserved.

// Durable message jobs — the ONE server-side orchestration model.
// PostgreSQL IS the durable queue: run_at, FOR UPDATE SKIP LOCKED claiming
// through the existing atomic RPCs, lease expiry recovery, bounded
// attempts, partial-unique idempotency indexes, and dispatcher signalling
// after every due-now commit. Ported from core/jobs.ts.
//
// Manual/auto dedup: a manual send REUSES an equivalent active job (pulling
// run_at forward), returns the in-flight state when already processing/
// awaiting, and only creates a fresh intent after a previous send reached a
// terminal state (a deliberate intentional resend).
package messages

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// createJobResult is the INSERT … RETURNING outcome (unique violation on a
// partial-unique index means an equivalent ACTIVE job exists).
type createJobResult struct {
	Created bool
	Reason  string // "conflict" when an active equivalent exists
	Job     *MessageJobRow
}

// jobColumns is the full row projection used everywhere.
const jobColumns = `id, job_type, trigger_source, sale_id, purchase_id, proforma_id,
        payment_in_id, payment_out_id, recipient_wa_id, status, run_at, attempts, max_attempts,
        claimed_by, claimed_at, claim_expires_at, last_error_category, last_error_code,
        last_error_message, created_at, started_at, submitted_at, completed_at, updated_at`

// scanJob scans one full row.
func scanJob(row pgx.Row) (*MessageJobRow, error) {
	var j MessageJobRow
	err := row.Scan(&j.ID, &j.JobType, &j.TriggerSource, &j.SaleID, &j.PurchaseID, &j.ProformaID,
		&j.PaymentInID, &j.PaymentOutID, &j.RecipientWaID, &j.Status, &j.RunAt, &j.Attempts, &j.MaxAttempts,
		&j.ClaimedBy, &j.ClaimedAt, &j.ClaimExpiresAt, &j.LastErrorCategory, &j.LastErrorCode,
		&j.LastErrorMessage, &j.CreatedAt, &j.StartedAt, &j.SubmittedAt, &j.CompletedAt, &j.UpdatedAt)
	if err != nil {
		return nil, err
	}
	return &j, nil
}

// scanJobs scans a row collection.
func scanJobs(rows pgx.Rows) ([]*MessageJobRow, error) {
	out := []*MessageJobRow{}
	for rows.Next() {
		var j MessageJobRow
		err := rows.Scan(&j.ID, &j.JobType, &j.TriggerSource, &j.SaleID, &j.PurchaseID, &j.ProformaID,
			&j.PaymentInID, &j.PaymentOutID, &j.RecipientWaID, &j.Status, &j.RunAt, &j.Attempts, &j.MaxAttempts,
			&j.ClaimedBy, &j.ClaimedAt, &j.ClaimExpiresAt, &j.LastErrorCategory, &j.LastErrorCode,
			&j.LastErrorMessage, &j.CreatedAt, &j.StartedAt, &j.SubmittedAt, &j.CompletedAt, &j.UpdatedAt)
		if err != nil {
			return nil, err
		}
		out = append(out, &j)
	}
	return out, rows.Err()
}

// ─── Creation ───────────────────────────────────────────────────────────────

// insertJob inserts one job. run_at is intentionally ABSENT from caller
// values: the column default (DB now()) is the only trustworthy due-now
// source. A unique violation on a partial-unique index loads the active
// equivalent job for callers (create-or-reuse).
func (s *Service) insertJob(ctx context.Context, values map[string]any) (createJobResult, error) {
	// Deterministic column order.
	order := []string{"job_type", "trigger_source", "sale_id", "purchase_id", "proforma_id", "payment_in_id", "payment_out_id", "recipient_wa_id"}
	cols := []string{}
	vals := []any{}
	for _, k := range order {
		if v, ok := values[k]; ok && !isNil(v) {
			cols = append(cols, `"`+k+`"`)
			vals = append(vals, v)
		}
	}
	placeholders := ""
	for i := range cols {
		if i > 0 {
			placeholders += ", "
		}
		placeholders += placeholder(i + 1)
	}
	rows, err := s.pool.Query(ctx,
		`INSERT INTO public.message_jobs (`+quoteJoin(cols)+`)
                 VALUES (`+placeholders+`)
                 RETURNING `+jobColumns, vals...)
	if err == nil {
		jobs, scanErr := scanJobs(rows)
		rows.Close()
		if scanErr != nil {
			if isUniqueViolation(scanErr) {
				// pgx surfaces execution errors at scan time on this path —
				// the unique violation still routes to the conflict loader.
				return s.loadActiveEquivalent(ctx, values)
			}
			return createJobResult{}, dbStep("message_jobs.insert_scan", scanErr, "Failed to create the message job.")
		}
		if len(jobs) == 0 {
			return createJobResult{}, dbStep("message_jobs.insert_empty", errors.New("no rows returned"), "Failed to create the message job.")
		}
		job := jobs[0]
		s.log.Info("Message job created",
			"jobId", job.ID, "jobType", job.JobType, "trigger", job.TriggerSource, "runAt", job.RunAt)
		// Durable row COMMITTED → the transactional trigger already emitted
		// pg_notify; ALSO signal locally so dispatch skips the notification
		// round-trip (duplicate wake-ups are harmless — the atomic claim
		// arbitrates).
		signalJobReady(s, signal{ID: job.ID, JobType: job.JobType})
		return createJobResult{Created: true, Job: job}, nil
	}
	rows.Close()

	if isUniqueViolation(err) {
		return s.loadActiveEquivalent(ctx, values)
	}
	return createJobResult{}, dbStep("message_jobs.insert", err, "Failed to create the message job.")
}

func isNil(v any) bool {
	if v == nil {
		return true
	}
	return false
}

func quoteJoin(cols []string) string {
	out := ""
	for i, c := range cols {
		if i > 0 {
			out += ", "
		}
		out += c
	}
	return out
}

// loadActiveEquivalent loads the active equivalent job after a partial-
// unique conflict (create-or-reuse): pending/processing/awaiting only,
// latest first.
func (s *Service) loadActiveEquivalent(ctx context.Context, values map[string]any) (createJobResult, error) {
	var filterCols []string
	var filterVals []any
	filterCols = append(filterCols, "job_type")
	filterVals = append(filterVals, values["job_type"])
	for _, key := range []string{"sale_id", "purchase_id", "proforma_id", "payment_in_id", "payment_out_id"} {
		if v, ok := values[key]; ok && !isNil(v) {
			filterCols = append(filterCols, `"`+key+`"`)
			filterVals = append(filterVals, v)
		}
	}
	where := ""
	for i, c := range filterCols {
		if i > 0 {
			where += " AND "
		}
		where += c + " = " + placeholder(i+1)
	}
	conflictRows, qErr := s.pool.Query(ctx,
		`SELECT `+jobColumns+` FROM public.message_jobs
		 WHERE `+where+` AND status IN ('pending', 'processing', 'awaiting_delivery')
		 ORDER BY created_at DESC LIMIT 1`, filterVals...)
	if qErr != nil {
		return createJobResult{}, dbStep("message_jobs.select_conflict", qErr, "Failed to load the conflicting message job.")
	}
	jobs, scanErr := scanJobs(conflictRows)
	conflictRows.Close()
	if scanErr != nil {
		return createJobResult{}, dbStep("message_jobs.select_conflict_scan", scanErr, "Failed to scan the conflicting message job.")
	}
	var job *MessageJobRow
	if len(jobs) > 0 {
		job = jobs[0]
	}
	return createJobResult{Created: false, Reason: "conflict", Job: job}, nil
}

// InvoiceRef identifies the invoice a message belongs to.
type InvoiceRef struct {
	Kind string // "sale" | "purchase" | "proforma"
	ID   string
}

func (r InvoiceRef) values() map[string]any {
	switch r.Kind {
	case "sale":
		return map[string]any{"sale_id": r.ID}
	case "purchase":
		return map[string]any{"purchase_id": r.ID}
	default:
		return map[string]any{"proforma_id": r.ID}
	}
}

// createOrReuseInvoiceJob is the manual-send entry: create OR REUSE. When
// an equivalent ACTIVE job exists:
//   - pending → reuse it, pull run_at forward to now, mark manual trigger;
//   - processing / awaiting_delivery → reuse it in flight (no duplicate).
//
// A later request after a terminal state creates a fresh intentional send.
func (s *Service) createOrReuseInvoiceJob(ctx context.Context, ref InvoiceRef, trigger string) (createJobResult, bool /*reused*/, error) {
	values := map[string]any{"job_type": JobTypeInvoiceSend, "trigger_source": trigger}
	for k, v := range ref.values() {
		values[k] = v
	}
	direct, err := s.insertJob(ctx, values)
	if err != nil {
		return direct, false, err
	}
	if direct.Created {
		return direct, false, nil
	}

	// An active equivalent job exists. Pending → pull forward to the
	// DATABASE now (client clocks drift — the poke RPC is the authority).
	if direct.Job != nil && direct.Job.Status == StatusPending {
		poked, pokeErr := s.pokeMessageJobRow(ctx, direct.Job.ID, trigger)
		if pokeErr == nil && poked != nil {
			s.log.Info("Message job reused for manual send (pulled forward)", "jobId", poked.ID, "ref", ref.ID)
			// Due NOW by the DB clock → wake the dispatcher locally.
			signalJobReady(s, signal{ID: poked.ID, JobType: poked.JobType})
			return createJobResult{Created: false, Reason: "conflict", Job: poked}, true, nil
		}
		if pokeErr != nil {
			s.log.Warn("poke_message_job reuse pull-forward failed — returning in-flight state",
				"jobId", direct.Job.ID, "cause", pokeErr.Error())
		}
	}
	return direct, true, nil
}

// pokeMessageJobRow wraps public.poke_message_job (run_at → DB now).
func (s *Service) pokeMessageJobRow(ctx context.Context, jobID, trigger string) (*MessageJobRow, error) {
	rows, err := s.pool.Query(ctx, `SELECT * FROM public.poke_message_job($1, $2)`, jobID, trigger)
	if err != nil {
		return nil, dbStep("poke_message_job", err, "Failed to pull the message job forward.")
	}
	defer rows.Close()
	// The RPC returns message_jobs (table column order).
	jobs, scanErr := scanJobsStar(rows)
	if scanErr != nil {
		return nil, dbStep("poke_message_job.scan", scanErr, "Failed to pull the message job forward.")
	}
	if len(jobs) == 0 {
		return nil, nil
	}
	return jobs[0], nil
}

// scanJobStar scans one row in TABLE column order (the order `SELECT *`
// and the SETOF message_jobs RPCs return: status before run_at,
// recipient_wa_id last).
func scanJobStar(row pgx.Row) (*MessageJobRow, error) {
	var j MessageJobRow
	err := row.Scan(&j.ID, &j.JobType, &j.TriggerSource, &j.SaleID, &j.PurchaseID, &j.ProformaID,
		&j.PaymentInID, &j.PaymentOutID, &j.Status, &j.RunAt, &j.Attempts, &j.MaxAttempts,
		&j.ClaimedBy, &j.ClaimedAt, &j.ClaimExpiresAt, &j.LastErrorCategory, &j.LastErrorCode,
		&j.LastErrorMessage, &j.CreatedAt, &j.StartedAt, &j.SubmittedAt, &j.CompletedAt, &j.UpdatedAt,
		&j.RecipientWaID)
	if err != nil {
		return nil, err
	}
	return &j, nil
}

// scanJobsStar scans a row collection in TABLE column order.
func scanJobsStar(rows pgx.Rows) ([]*MessageJobRow, error) {
	out := []*MessageJobRow{}
	for rows.Next() {
		var j MessageJobRow
		if err := rows.Scan(&j.ID, &j.JobType, &j.TriggerSource, &j.SaleID, &j.PurchaseID, &j.ProformaID,
			&j.PaymentInID, &j.PaymentOutID, &j.Status, &j.RunAt, &j.Attempts, &j.MaxAttempts,
			&j.ClaimedBy, &j.ClaimedAt, &j.ClaimExpiresAt, &j.LastErrorCategory, &j.LastErrorCode,
			&j.LastErrorMessage, &j.CreatedAt, &j.StartedAt, &j.SubmittedAt, &j.CompletedAt, &j.UpdatedAt,
			&j.RecipientWaID); err != nil {
			return nil, err
		}
		out = append(out, &j)
	}
	return out, rows.Err()
}

// createReceiptJob is a manual payment-receipt job (automatic receipt jobs
// are born inside the receive_payment/pay_purchase transactions).
func (s *Service) createReceiptJob(ctx context.Context, paymentID string, direction string) (createJobResult, error) {
	values := map[string]any{"job_type": JobTypeReceipt, "trigger_source": TriggerManual}
	if direction == "in" {
		values["payment_in_id"] = paymentID
	} else {
		values["payment_out_id"] = paymentID
	}
	return s.insertJob(ctx, values)
}

// createStatementJob is a manual payment-statement job (statements are
// ALWAYS manual).
func (s *Service) createStatementJob(ctx context.Context, invoiceID string, direction string) (createJobResult, error) {
	values := map[string]any{"job_type": JobTypeStatement, "trigger_source": TriggerManual}
	if direction == "in" {
		values["sale_id"] = invoiceID
	} else {
		values["purchase_id"] = invoiceID
	}
	return s.insertJob(ctx, values)
}

// ─── Claim / recovery / completion (atomic RPCs) ────────────────────────────

// claimExactJob claims EXACTLY one due job by id (the dispatcher entry).
// Returns nil when another instance won the claim or the job is not
// pending+due.
func (s *Service) claimExactJob(ctx context.Context, jobID string) (*MessageJobRow, error) {
	leaseSeconds := int(s.tuning.JobLease.Seconds())
	if leaseSeconds < 30 {
		leaseSeconds = 30
	}
	rows, err := s.pool.Query(ctx, `SELECT * FROM public.claim_due_message_jobs($1, 1, $2, $3)`,
		WorkerID(), leaseSeconds, jobID)
	if err != nil {
		return nil, dbStep("claim_due_message_jobs(exact)", err, "Failed to claim the message job.")
	}
	defer rows.Close()
	jobs, scanErr := scanJobsStar(rows)
	if scanErr != nil {
		return nil, dbStep("claim_due_message_jobs.scan", scanErr, "Failed to claim the message job.")
	}
	if len(jobs) == 0 {
		return nil, nil
	}
	return jobs[0], nil
}

// claimDueMessageJobs claims a due batch (recovery/tests only — normal
// dispatch claims exact jobs when execution capacity exists).
func (s *Service) claimDueMessageJobs(ctx context.Context, batch int) ([]*MessageJobRow, error) {
	leaseSeconds := int(s.tuning.JobLease.Seconds())
	if leaseSeconds < 30 {
		leaseSeconds = 30
	}
	rows, err := s.pool.Query(ctx, `SELECT * FROM public.claim_due_message_jobs($1, $2, $3, NULL)`,
		WorkerID(), batch, leaseSeconds)
	if err != nil {
		return nil, dbStep("claim_due_message_jobs", err, "Failed to claim message jobs.")
	}
	defer rows.Close()
	jobs, scanErr := scanJobsStar(rows)
	if scanErr != nil {
		return nil, dbStep("claim_due_message_jobs.scan", scanErr, "Failed to claim message jobs.")
	}
	return jobs, nil
}

// recoveredJob is one expired-claim recovery outcome.
type recoveredJob struct {
	ID       string
	Status   string
	Attempts int
}

// recoverExpiredMessageJobs wraps the recovery RPC.
func (s *Service) recoverExpiredMessageJobs(ctx context.Context) ([]recoveredJob, error) {
	rows, err := s.pool.Query(ctx, `SELECT * FROM public.recover_expired_message_jobs()`)
	if err != nil {
		return nil, dbStep("recover_expired_message_jobs", err, "Failed to recover expired message jobs.")
	}
	defer rows.Close()
	out := []recoveredJob{}
	for rows.Next() {
		var r recoveredJob
		if err := rows.Scan(&r.ID, &r.Status, &r.Attempts); err != nil {
			return nil, dbStep("recover_expired_message_jobs.scan", err, "Failed to recover expired message jobs.")
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// completeMessageJob persists a job execution outcome. Outcomes:
// 'submitted' → awaiting_delivery; 'success'; 'retry' (backoff, bounded by
// max_attempts — exhausted retries terminate failed/RETRY_EXHAUSTED);
// 'release' (worker-wide failure — back to pending WITHOUT consuming the
// claim's attempt); 'fail'; 'cancel'; 'ambiguous' (no auto retry).
func (s *Service) completeMessageJob(ctx context.Context, jobID, outcome string, errCat, errCode, errMsg *string) (bool /*updated*/, string /*status*/, error) {
	var raw []byte
	row := s.pool.QueryRow(ctx, `SELECT public.complete_message_job($1, $2, $3, $4, $5)`,
		jobID, outcome, errCat, errCode, truncateTo(errMsg, 2000))
	if err := row.Scan(&raw); err != nil {
		return false, "", dbStep("complete_message_job", err, "Failed to persist the message job outcome.")
	}
	var result struct {
		Updated bool   `json:"updated"`
		Status  string `json:"status"`
		Reason  string `json:"reason"`
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return false, "", dbStep("complete_message_job.parse", err, "Failed to persist the message job outcome.")
	}
	return result.Updated, result.Status, nil
}

func truncateTo(v *string, max int) *string {
	if v == nil {
		return nil
	}
	if len(*v) > max {
		c := (*v)[:max]
		return &c
	}
	return v
}

// retryMessageJob is the owner-only explicit retry of a failed/ambiguous/
// cancelled job.
func (s *Service) retryMessageJob(ctx context.Context, jobID string) (bool, string, error) {
	var updated bool
	var status string
	err := s.pool.QueryRow(ctx, `SELECT (r->>'updated')::boolean, r->>'status' FROM public.retry_message_job($1) r`, jobID).
		Scan(&updated, &status)
	if err != nil {
		return false, "", dbStep("retry_message_job", err, "Failed to retry the message job.")
	}
	if updated {
		// The RPC's UPDATE (failed → pending, run_at=now) fired the notify
		// trigger; signal locally too for the immediate claim opportunity.
		signalJobReady(s, signal{ID: jobID, JobType: "unknown"})
	}
	return updated, status, nil
}

// cancelMessageJob is the user cancellation of a PENDING job.
func (s *Service) cancelMessageJob(ctx context.Context, jobID string) (bool, string, error) {
	var updated bool
	var status string
	err := s.pool.QueryRow(ctx, `SELECT (r->>'updated')::boolean, r->>'status' FROM public.cancel_message_job($1) r`, jobID).
		Scan(&updated, &status)
	if err != nil {
		return false, "", dbStep("cancel_message_job", err, "Failed to cancel the message job.")
	}
	return updated, status, nil
}

// ─── Reminder configuration (RPC-backed, atomic with reconciliation) ────────

// ReminderConfig is the reminder_settings row contract.
type ReminderConfig struct {
	SaleID         string  `json:"sale_id"`
	Enabled        bool    `json:"enabled"`
	FrequencyDays  int     `json:"frequency_days"`
	MaxReminders   int     `json:"max_reminders"`
	RemindersSent  int     `json:"reminders_sent"`
	LastReminderAt *string `json:"last_reminder_at"`
}

// ReminderConfigResult is the upsert RPC's composite result.
type ReminderConfigResult struct {
	Config        ReminderConfig `json:"config"`
	JobCreated    bool           `json:"job_created"`
	JobsCancelled int            `json:"jobs_cancelled"`
	SaleStatus    string         `json:"sale_status"`
	SaleDue       float64        `json:"sale_due"`
}

// upsertReminderConfig wraps the RPC (atomic with job reconciliation);
// maps its known failures to the reference error codes. The composite
// result (nested config record) is scanned as JSONB.
func (s *Service) upsertReminderConfig(ctx context.Context, saleID string, enabled bool, frequencyDays, maxReminders int) (ReminderConfigResult, error) {
	var raw []byte
	err := s.pool.QueryRow(ctx,
		`SELECT public.upsert_reminder_config($1, $2, $3, $4)::jsonb`,
		saleID, enabled, frequencyDays, maxReminders).Scan(&raw)
	if err != nil {
		return ReminderConfigResult{}, mapReminderError(err)
	}
	var result ReminderConfigResult
	if err := json.Unmarshal(raw, &result); err != nil {
		return ReminderConfigResult{}, dbStep("upsert_reminder_config.parse", err, "Failed to save the reminder configuration.")
	}
	return result, nil
}

// mapReminderError maps upsert/trigger RPC failures to API error codes.
func mapReminderError(err error) error {
	msg := err.Error()
	if strings.Contains(msg, "frequency_days") {
		return apperrors.RequestInvalid().WithMessage("Reminder frequency must be between 1 and 365 days.")
	}
	if strings.Contains(msg, "max_reminders") {
		return apperrors.RequestInvalid().WithMessage("Maximum reminders must be between 1 and 50.")
	}
	if strings.Contains(msg, "Sale not found") {
		return invoiceNotFoundError()
	}
	return dbStep("upsert_reminder_config", err, "Failed to save the reminder configuration.")
}

// getReminderConfig reads one reminder config row (nil when absent).
func (s *Service) getReminderConfig(ctx context.Context, saleID string) (*ReminderConfig, error) {
	var cfg ReminderConfig
	var lastReminderAt *time.Time
	err := s.pool.QueryRow(ctx,
		`SELECT sale_id, enabled, frequency_days, max_reminders, reminders_sent, last_reminder_at
                 FROM public.reminder_settings WHERE sale_id = $1`, saleID).
		Scan(&cfg.SaleID, &cfg.Enabled, &cfg.FrequencyDays, &cfg.MaxReminders, &cfg.RemindersSent, &lastReminderAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return nil, nil
		}
		return nil, dbStep("reminder_settings.select", err, "The reminder configuration could not be read.")
	}
	if lastReminderAt != nil {
		iso := lastReminderAt.UTC().Format(time.RFC3339Nano)
		cfg.LastReminderAt = &iso
	}
	return &cfg, nil
}

// triggerReminderNow is the manual "send a reminder now" — pulls the
// scheduled job forward to NOW (or creates the single correct intent when
// no chain is configured).
func (s *Service) triggerReminderNow(ctx context.Context, saleID string) (*MessageJobRow, error) {
	var raw []byte
	err := s.pool.QueryRow(ctx, `SELECT public.trigger_reminder_now($1)::jsonb`, saleID).Scan(&raw)
	if err != nil {
		return nil, mapTriggerError(err)
	}
	job, parseErr := parseTriggerReminderResult(raw)
	if parseErr != nil {
		return nil, parseErr
	}
	s.log.Info("Reminder triggered for immediate delivery", "jobId", job.ID, "saleId", saleID, "runAt", job.RunAt)
	// run_at = now() (DB clock) — the RPC fired the notify trigger; also
	// wake the dispatcher locally.
	signalJobReady(s, signal{ID: job.ID, JobType: job.JobType})
	return job, nil
}

// parseTriggerReminderResult extracts the nested job row from the RPC's
// {"job": …} result (the fields the callers need).
func parseTriggerReminderResult(raw []byte) (*MessageJobRow, error) {
	var parsed struct {
		Job struct {
			ID          string  `json:"id"`
			JobType     string  `json:"job_type"`
			Trigger     string  `json:"trigger_source"`
			SaleID      *string `json:"sale_id"`
			Status      string  `json:"status"`
			RunAt       string  `json:"run_at"`
			Attempts    int     `json:"attempts"`
			MaxAttempts int     `json:"max_attempts"`
		} `json:"job"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return nil, dbStep("trigger_reminder_now.parse", err, "Failed to trigger the reminder.")
	}
	if parsed.Job.ID == "" {
		return nil, dbStep("trigger_reminder_now.empty", errors.New("no job returned"), "Failed to trigger the reminder.")
	}
	j := parsed.Job
	runAt, runAtErr := time.Parse(time.RFC3339Nano, j.RunAt)
	if runAtErr != nil {
		runAt = time.Now()
	}
	return &MessageJobRow{
		ID: j.ID, JobType: j.JobType, TriggerSource: j.Trigger, SaleID: j.SaleID,
		Status: j.Status, RunAt: runAt, Attempts: j.Attempts, MaxAttempts: j.MaxAttempts,
	}, nil
}

func mapTriggerError(err error) error {
	msg := err.Error()
	if strings.Contains(msg, "Sale not found") {
		return invoiceNotFoundError()
	}
	if strings.Contains(msg, "not eligible") {
		return reminderNotEligibleError()
	}
	return dbStep("trigger_reminder_now", err, "Failed to trigger the reminder.")
}

// ─── Queries (server-side consumers + tests) ────────────────────────────────

// getMessageJob loads one job (nil when absent).
func (s *Service) getMessageJob(ctx context.Context, jobID string) (*MessageJobRow, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+jobColumns+` FROM public.message_jobs WHERE id = $1`, jobID)
	if err != nil {
		return nil, dbStep("message_jobs.get", err, "The message job could not be read.")
	}
	defer rows.Close()
	jobs, scanErr := scanJobs(rows)
	if scanErr != nil {
		return nil, dbStep("message_jobs.get_scan", scanErr, "The message job could not be read.")
	}
	if len(jobs) == 0 {
		return nil, nil
	}
	return jobs[0], nil
}

// getJobWithDeliveries loads one job plus its attempt history (the retry
// route's eligibility read).
func (s *Service) getJobWithDeliveries(ctx context.Context, jobID string) (*MessageJobRow, []DeliveryRow, error) {
	job, err := s.getMessageJob(ctx, jobID)
	if err != nil {
		return nil, nil, err
	}
	if job == nil {
		return nil, nil, nil
	}
	deliveries, err := s.listDeliveriesForJob(ctx, jobID)
	if err != nil {
		return nil, nil, err
	}
	return job, deliveries, nil
}

func isUniqueViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23505"
}
