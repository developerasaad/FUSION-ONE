// Copyright (c) 2026 developerasaad
// All rights reserved.

// Delivery attempts — the provider delivery model. Execution/job state and
// provider delivery state are different concepts: a job can have multiple
// attempts only when genuinely safe and justified; attempt history is
// preserved, never overwritten. Ported from core/deliveries.ts.
//
// THE DUPLICATE-SEND SAFETY SEQUENCE (before every /messages call):
//  1. ONE atomic INSERT persists the unique attempt row directly in the
//     durable `submitting` state (monotonic attempt_number computed inside
//     the statement; unique local correlation id)
//  2. COMMIT
//  3. THEN make the network request
//
// No PostgreSQL transaction is held around the Meta network call.
package messages

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"time"

	"github.com/jackc/pgx/v5"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// Delivery statuses.
const (
	DeliveryPreparing  = "preparing"
	DeliverySubmitting = "submitting"
	DeliveryAccepted   = "accepted"
	DeliverySent       = "sent"
	DeliveryDelivered  = "delivered"
	DeliveryRead       = "read"
	DeliveryFailed     = "failed"
	DeliveryAmbiguous  = "ambiguous"
)

// DeliveryRow is one message_deliveries row.
type DeliveryRow struct {
	ID                 string
	JobID              string
	AttemptNumber      int
	LocalCorrelationID string
	Recipient          string
	PhoneNumberID      *string
	LogicalTemplateKey *string
	MetaTemplateName   *string
	MetaMediaID        *string
	DocumentFilename   *string
	Wamid              *string
	Status             string
	MetaErrorCode      *string
	MetaErrorType      *string
	MetaErrorMessage   *string
	SubmittedAt        *time.Time
	SentAt             *time.Time
	DeliveredAt        *time.Time
	ReadAt             *time.Time
	FailedAt           *time.Time
	CreatedAt          time.Time
}

const deliveryColumns = `id, job_id, attempt_number, local_correlation_id, recipient,
        phone_number_id, logical_template_key, meta_template_name, meta_media_id, document_filename,
        wamid, status, meta_error_code, meta_error_type, meta_error_message,
        submitted_at, sent_at, delivered_at, read_at, failed_at, created_at`

func scanDelivery(row pgx.Row) (*DeliveryRow, error) {
	var d DeliveryRow
	err := row.Scan(&d.ID, &d.JobID, &d.AttemptNumber, &d.LocalCorrelationID, &d.Recipient,
		&d.PhoneNumberID, &d.LogicalTemplateKey, &d.MetaTemplateName, &d.MetaMediaID, &d.DocumentFilename,
		&d.Wamid, &d.Status, &d.MetaErrorCode, &d.MetaErrorType, &d.MetaErrorMessage,
		&d.SubmittedAt, &d.SentAt, &d.DeliveredAt, &d.ReadAt, &d.FailedAt, &d.CreatedAt)
	if err != nil {
		return nil, err
	}
	return &d, nil
}

func scanDeliveries(rows pgx.Rows) ([]DeliveryRow, error) {
	out := []DeliveryRow{}
	for rows.Next() {
		var d DeliveryRow
		err := rows.Scan(&d.ID, &d.JobID, &d.AttemptNumber, &d.LocalCorrelationID, &d.Recipient,
			&d.PhoneNumberID, &d.LogicalTemplateKey, &d.MetaTemplateName, &d.MetaMediaID, &d.DocumentFilename,
			&d.Wamid, &d.Status, &d.MetaErrorCode, &d.MetaErrorType, &d.MetaErrorMessage,
			&d.SubmittedAt, &d.SentAt, &d.DeliveredAt, &d.ReadAt, &d.FailedAt, &d.CreatedAt)
		if err != nil {
			return nil, err
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

// newCorrelationID generates the unique local correlation id (random UUID
// form; echoed by Meta as biz_opaque_callback_data on free-form sends).
func newCorrelationID() string {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "cid-" + hex.EncodeToString(buf) // still unique-ish; rand failure is near-fatal anyway
	}
	buf[6] = (buf[6] & 0x0f) | 0x40
	buf[8] = (buf[8] & 0x3f) | 0x80
	return formatUUID(buf)
}

func formatUUID(b []byte) string {
	return hex.EncodeToString(b[0:4]) + "-" + hex.EncodeToString(b[4:6]) + "-" +
		hex.EncodeToString(b[6:8]) + "-" + hex.EncodeToString(b[8:10]) + "-" + hex.EncodeToString(b[10:16])
}

// attemptInput carries the pre-call attempt facts.
type attemptInput struct {
	Recipient          string
	LogicalTemplateKey *string
	MetaTemplateName   *string
	MetaMediaID        *string
	DocumentFilename   *string
}

// createDeliveryAttempt creates + commits the pre-call delivery attempt in
// ONE atomic statement: the next monotonic attempt number is computed
// under the statement's row scope (single-writer per job is guaranteed by
// the claim lease); the row lands directly in `submitting` — durably
// BEFORE the provider call.
func (s *Service) createDeliveryAttempt(ctx context.Context, jobID string, input attemptInput) (*DeliveryRow, error) {
	correlation := newCorrelationID()
	row := s.pool.QueryRow(ctx, `
                INSERT INTO public.message_deliveries (
                        job_id, attempt_number, local_correlation_id, recipient,
                        logical_template_key, meta_template_name, meta_media_id, document_filename,
                        status
                )
                SELECT $1,
                       COALESCE((SELECT max(attempt_number) + 1 FROM public.message_deliveries WHERE job_id = $1), 1),
                       $2, $3, $4, $5, $6, $7, 'submitting'
                RETURNING `+deliveryColumns,
		jobID, correlation, input.Recipient, input.LogicalTemplateKey, input.MetaTemplateName,
		input.MetaMediaID, input.DocumentFilename)
	attempt, err := scanDelivery(row)
	if err != nil {
		return nil, apperrors.InternalError().
			WithMessage("Failed to create the delivery attempt.").
			WithDetail("step", "message_deliveries.insert").
			WithCause(err)
	}
	return attempt, nil
}

// recordDeliveryWamid persists the wamid Meta returned. One wamid belongs
// to at most one attempt — a collision means Meta is echoing a message we
// already track: keep the ORIGINAL attribution and report the conflict.
func (s *Service) recordDeliveryWamid(ctx context.Context, deliveryID, wamid string) (recorded bool, conflictingID string, err error) {
	_, err = s.pool.Exec(ctx, `
                UPDATE public.message_deliveries
                SET wamid = $2, status = 'accepted', submitted_at = now(), updated_at = now()
                WHERE id = $1`, deliveryID, wamid)
	if err != nil {
		if isUniqueViolation(err) {
			// Unique violation on wamid: another attempt already owns it.
			rows, qErr := s.pool.Query(ctx, `SELECT `+deliveryColumns+` FROM public.message_deliveries WHERE wamid = $1`, wamid)
			if qErr != nil {
				return false, "", qErr
			}
			defer rows.Close()
			deliveries, scanErr := scanDeliveries(rows)
			if scanErr != nil {
				return false, "", scanErr
			}
			var ownerID string
			if len(deliveries) > 0 {
				ownerID = deliveries[0].ID
			}
			s.log.Warn("wamid already attributed to another delivery attempt",
				"deliveryId", deliveryID, "wamid", wamid, "ownerDeliveryId", ownerID)
			return false, ownerID, nil
		}
		var appErr *apperrors.Error
		_ = appErr
		return false, "", apperrors.InternalError().
			WithDetail("step", "message_deliveries.record_wamid").WithCause(err)
	}
	return true, "", nil
}

// markDeliveryFailedPreSend marks an attempt definitively failed BEFORE
// any transmission (the pre-send guard cancelled it, or composition failed
// before the call). Best-effort: never fails the caller.
func (s *Service) markDeliveryFailedPreSend(ctx context.Context, deliveryID string, reasonCode, reasonMessage string) {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.message_deliveries
                SET status = 'failed', failed_at = now(),
                    meta_error_code = $2, meta_error_message = $3, updated_at = now()
                WHERE id = $1`, deliveryID, reasonCode, boundedText(reasonMessage, 1000))
	if err != nil {
		s.log.Warn("Failed to mark delivery failed (pre-send)", "deliveryId", deliveryID, "cause", err.Error())
	}
}

// markDeliveryAmbiguous marks an attempt AMBIGUOUS (possible boundary
// crossing — no auto retry). Best-effort: never fails the caller.
func (s *Service) markDeliveryAmbiguous(ctx context.Context, deliveryID, message string) {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.message_deliveries
                SET status = 'ambiguous', meta_error_message = $2, updated_at = now()
                WHERE id = $1`, deliveryID, boundedText(message, 1000))
	if err != nil {
		s.log.Warn("Failed to mark delivery ambiguous", "deliveryId", deliveryID, "cause", err.Error())
	}
}

// markDeliveryMetaRejection records a definite Meta rejection on the
// attempt (terminal or retryable — the caller classifies). Best-effort.
func (s *Service) markDeliveryMetaRejection(ctx context.Context, deliveryID string, code, errType, message string) {
	_, err := s.pool.Exec(ctx, `
                UPDATE public.message_deliveries
                SET status = 'failed', failed_at = now(),
                    meta_error_code = $2, meta_error_type = $3, meta_error_message = $4, updated_at = now()
                WHERE id = $1`, deliveryID, code, nullIfEmpty(errType), boundedText(message, 1000))
	if err != nil {
		s.log.Warn("Failed to mark delivery meta rejection", "deliveryId", deliveryID, "cause", err.Error())
	}
}

// advanceDelivery advances a delivery through the monotonic reducer
// (webhook-driven). The RPC owns regression protection, job coupling, and
// reminder counting.
type advanceResult struct {
	Updated   bool
	OldStatus string
	NewStatus string
	JobStatus string
}

func (s *Service) advanceDelivery(ctx context.Context, deliveryID, status string, eventTimestamp, wamid string, deliveryError *deliveryErrorInput) (advanceResult, error) {
	var result struct {
		Updated   bool   `json:"updated"`
		OldStatus string `json:"old_status"`
		NewStatus string `json:"new_status"`
		JobStatus string `json:"job_status"`
	}
	var raw []byte
	var errJSON any
	if deliveryError != nil {
		errJSON = map[string]any{
			"code":    deliveryError.Code,
			"type":    deliveryError.Type,
			"message": deliveryError.Message,
		}
	}
	var errArg any
	if errJSON != nil {
		errArg = errJSON
	}
	err := s.pool.QueryRow(ctx, `SELECT public.advance_message_delivery($1, $2, $3, $4, $5)`,
		deliveryID, status, nullIfEmpty(eventTimestamp), nullIfEmpty(wamid), errArg).
		Scan(&raw)
	if err != nil {
		return advanceResult{}, apperrors.InternalError().
			WithMessage("Failed to advance the delivery state.").
			WithDetail("step", "advance_message_delivery").
			WithDetail("rpc", "advance_message_delivery").
			WithDetail("deliveryId", deliveryID).
			WithDetail("targetStatus", status).
			WithCause(err)
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return advanceResult{}, apperrors.InternalError().
			WithMessage("Failed to advance the delivery state.").
			WithDetail("step", "advance_message_delivery.parse").
			WithCause(err)
	}
	return advanceResult{
		Updated:   result.Updated,
		OldStatus: result.OldStatus,
		NewStatus: result.NewStatus,
		JobStatus: result.JobStatus,
	}, nil
}

// deliveryErrorInput is the reducer's error payload.
type deliveryErrorInput struct {
	Code    *string
	Type    *string
	Message *string
}

// findDeliveryByWamid finds the attempt that owns a wamid.
func (s *Service) findDeliveryByWamid(ctx context.Context, wamid string) (*DeliveryRow, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+deliveryColumns+` FROM public.message_deliveries WHERE wamid = $1`, wamid)
	if err != nil {
		return nil, dbStep("message_deliveries.by_wamid", err, "The delivery could not be read.")
	}
	defer rows.Close()
	deliveries, scanErr := scanDeliveries(rows)
	if scanErr != nil {
		return nil, dbStep("message_deliveries.by_wamid_scan", scanErr, "The delivery could not be read.")
	}
	if len(deliveries) == 0 {
		return nil, nil
	}
	d := deliveries[0]
	return &d, nil
}

// findDeliveryByCorrelation finds a delivery by its local correlation id
// (echoed by Meta as biz_opaque_callback_data on free-form status
// callbacks).
func (s *Service) findDeliveryByCorrelation(ctx context.Context, correlationID string) (*DeliveryRow, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+deliveryColumns+` FROM public.message_deliveries WHERE local_correlation_id = $1`, correlationID)
	if err != nil {
		return nil, dbStep("message_deliveries.by_correlation", err, "The delivery could not be read.")
	}
	defer rows.Close()
	deliveries, scanErr := scanDeliveries(rows)
	if scanErr != nil {
		return nil, dbStep("message_deliveries.by_correlation_scan", scanErr, "The delivery could not be read.")
	}
	if len(deliveries) == 0 {
		return nil, nil
	}
	d := deliveries[0]
	return &d, nil
}

// listDeliveriesForJob lists all attempts of a job (history view +
// crash-recovery inspection).
func (s *Service) listDeliveriesForJob(ctx context.Context, jobID string) ([]DeliveryRow, error) {
	rows, err := s.pool.Query(ctx, `SELECT `+deliveryColumns+` FROM public.message_deliveries WHERE job_id = $1 ORDER BY attempt_number`, jobID)
	if err != nil {
		return nil, dbStep("message_deliveries.list", err, "The delivery history could not be read.")
	}
	defer rows.Close()
	return scanDeliveries(rows)
}

// hasInFlightProviderAttempt is the CRASH RECOVERY INSPECTION: before
// re-executing a claimed job, check for surviving provider attempts in
// flight or beyond. If the previous process died AFTER Meta accepted but
// BEFORE the wamid write, the job must NOT blindly resend.
func (s *Service) hasInFlightProviderAttempt(ctx context.Context, jobID string) (*DeliveryRow, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT `+deliveryColumns+` FROM public.message_deliveries
                WHERE job_id = $1
                  AND status IN ('submitting', 'accepted', 'sent', 'delivered', 'read', 'ambiguous')
                ORDER BY attempt_number DESC
                LIMIT 1`, jobID)
	if err != nil {
		return nil, dbStep("message_deliveries.in_flight", err, "The delivery inspection could not be read.")
	}
	defer rows.Close()
	deliveries, scanErr := scanDeliveries(rows)
	if scanErr != nil {
		return nil, dbStep("message_deliveries.in_flight_scan", scanErr, "The delivery inspection could not be read.")
	}
	if len(deliveries) == 0 {
		return nil, nil
	}
	d := deliveries[0]
	return &d, nil
}
