// Copyright (c) 2026 developerasaad
// All rights reserved.

// The message-job read surface — the browser's history views. The
// reference frontend read message_jobs / message_deliveries /
// message_settings / reminder_settings directly through PostgREST (RLS
// SELECT policies); the cutover frontend consumes this HTTP surface with
// the SAME row shapes (snake_case column names) so the presentation layer
// ports unchanged. Reads are messages.read-gated — exactly the rows every
// app user could already see.
package messages

import (
	"context"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// jobView is one message_jobs row as the frontend consumes it — the
// PostgREST column set minus the executor-private lease bookkeeping
// (claimed_by / claimed_at / claim_expires_at / updated_at), which the
// reference browser client never rendered.
type jobView struct {
	ID                string    `json:"id"`
	JobType           string    `json:"job_type"`
	TriggerSource     string    `json:"trigger_source"`
	SaleID            *string   `json:"sale_id"`
	PurchaseID        *string   `json:"purchase_id"`
	ProformaID        *string   `json:"proforma_id"`
	PaymentInID       *string   `json:"payment_in_id"`
	PaymentOutID      *string   `json:"payment_out_id"`
	RecipientWaID     *string   `json:"recipient_wa_id"`
	Status            string    `json:"status"`
	RunAt             time.Time `json:"run_at"`
	Attempts          int       `json:"attempts"`
	MaxAttempts       int       `json:"max_attempts"`
	LastErrorCategory *string   `json:"last_error_category"`
	LastErrorCode     *string   `json:"last_error_code"`
	LastErrorMessage  *string   `json:"last_error_message"`
	// ProductError is the normal-UI projection of the error facts: the
	// stable product-level code + safe text (raw provider detail stays in
	// the fields above for Message History / operators).
	ProductError *productErrorView `json:"product_error,omitempty"`
	CreatedAt    time.Time         `json:"created_at"`
	StartedAt    *time.Time        `json:"started_at"`
	SubmittedAt  *time.Time        `json:"submitted_at"`
	CompletedAt  *time.Time        `json:"completed_at"`
}

// deliveryView is one message_deliveries row (attempt timeline).
type deliveryView struct {
	ID                 string     `json:"id"`
	JobID              string     `json:"job_id"`
	AttemptNumber      int        `json:"attempt_number"`
	LocalCorrelationID string     `json:"local_correlation_id"`
	Recipient          string     `json:"recipient"`
	PhoneNumberID      *string    `json:"phone_number_id"`
	LogicalTemplateKey *string    `json:"logical_template_key"`
	MetaTemplateName   *string    `json:"meta_template_name"`
	MetaMediaID        *string    `json:"meta_media_id"`
	DocumentFilename   *string    `json:"document_filename"`
	Wamid              *string    `json:"wamid"`
	Status             string     `json:"status"`
	MetaErrorCode      *string    `json:"meta_error_code"`
	MetaErrorType      *string    `json:"meta_error_type"`
	MetaErrorMessage   *string    `json:"meta_error_message"`
	SubmittedAt        *time.Time `json:"submitted_at"`
	SentAt             *time.Time `json:"sent_at"`
	DeliveredAt        *time.Time `json:"delivered_at"`
	ReadAt             *time.Time `json:"read_at"`
	FailedAt           *time.Time `json:"failed_at"`
	CreatedAt          time.Time  `json:"created_at"`
}

// jobViewColumns mirrors jobView over jobColumns minus the lease columns.
const jobViewColumns = `id, job_type, trigger_source, sale_id, purchase_id, proforma_id,
        payment_in_id, payment_out_id, recipient_wa_id, status, run_at, attempts, max_attempts,
        last_error_category, last_error_code, last_error_message,
        created_at, started_at, submitted_at, completed_at`

func jobToView(j *MessageJobRow) jobView {
	return jobView{
		ID: j.ID, JobType: j.JobType, TriggerSource: j.TriggerSource,
		SaleID: j.SaleID, PurchaseID: j.PurchaseID, ProformaID: j.ProformaID,
		PaymentInID: j.PaymentInID, PaymentOutID: j.PaymentOutID, RecipientWaID: j.RecipientWaID,
		Status: j.Status, RunAt: j.RunAt, Attempts: j.Attempts, MaxAttempts: j.MaxAttempts,
		LastErrorCategory: j.LastErrorCategory, LastErrorCode: j.LastErrorCode, LastErrorMessage: j.LastErrorMessage,
		ProductError: productErrorFromFacts(j.Status, j.LastErrorCategory, j.LastErrorCode, j.LastErrorMessage),
		CreatedAt:    j.CreatedAt, StartedAt: j.StartedAt, SubmittedAt: j.SubmittedAt, CompletedAt: j.CompletedAt,
	}
}

func deliveryToView(d DeliveryRow) deliveryView {
	return deliveryView{
		ID: d.ID, JobID: d.JobID, AttemptNumber: d.AttemptNumber,
		LocalCorrelationID: d.LocalCorrelationID, Recipient: d.Recipient,
		PhoneNumberID: d.PhoneNumberID, LogicalTemplateKey: d.LogicalTemplateKey,
		MetaTemplateName: d.MetaTemplateName, MetaMediaID: d.MetaMediaID,
		DocumentFilename: d.DocumentFilename, Wamid: d.Wamid, Status: d.Status,
		MetaErrorCode: d.MetaErrorCode, MetaErrorType: d.MetaErrorType, MetaErrorMessage: d.MetaErrorMessage,
		SubmittedAt: d.SubmittedAt, SentAt: d.SentAt, DeliveredAt: d.DeliveredAt,
		ReadAt: d.ReadAt, FailedAt: d.FailedAt, CreatedAt: d.CreatedAt,
	}
}

// scanJobViews scans a full-row collection into views.
func scanJobViews(rows pgx.Rows) ([]jobView, error) {
	defer rows.Close()
	out := []jobView{}
	for rows.Next() {
		var j MessageJobRow
		err := rows.Scan(&j.ID, &j.JobType, &j.TriggerSource, &j.SaleID, &j.PurchaseID, &j.ProformaID,
			&j.PaymentInID, &j.PaymentOutID, &j.RecipientWaID, &j.Status, &j.RunAt, &j.Attempts, &j.MaxAttempts,
			&j.LastErrorCategory, &j.LastErrorCode, &j.LastErrorMessage,
			&j.CreatedAt, &j.StartedAt, &j.SubmittedAt, &j.CompletedAt)
		if err != nil {
			return nil, err
		}
		out = append(out, jobToView(&j))
	}
	return out, rows.Err()
}

// JobsFilter is the message-jobs list query: status chips, keyset
// pagination (created_at strictly before), an optional size bound, and an
// optional document-reference filter (exactly one of the five reference
// columns).
type JobsFilter struct {
	Statuses  []string
	Before    *time.Time
	Limit     int
	RefColumn string // sale_id | purchase_id | proforma_id | payment_in_id | payment_out_id | ""
	RefValue  string
}

// validJobStatuses are the seven job states the frontend can filter by.
var validJobStatuses = map[string]bool{
	StatusPending: true, StatusProcessing: true, StatusAwaitingDelivery: true,
	StatusSucceeded: true, StatusFailed: true, StatusCancelled: true, StatusAmbiguous: true,
}

// validJobRefColumns are the document-reference filter columns.
var validJobRefColumns = map[string]bool{
	"sale_id": true, "purchase_id": true, "proforma_id": true, "payment_in_id": true, "payment_out_id": true,
}

// ReadMessageSettings exposes the auto-send switches (the settings GET
// route; the reference browser read the singleton row directly).
func (s *Service) ReadMessageSettings(ctx context.Context) (MessageSettings, error) {
	return loadMessageSettings(ctx, s.pool)
}

// ReadReminderConfig exposes one reminder configuration (nil when absent).
func (s *Service) ReadReminderConfig(ctx context.Context, saleID string) (*ReminderConfig, error) {
	return s.getReminderConfig(ctx, saleID)
}

// ListMessageJobs reads the job register newest-first with the frontend's
// filter/pagination semantics (status chips, strict keyset on created_at,
// bounded page size, document-reference scope).
func (s *Service) ListMessageJobs(ctx context.Context, filter JobsFilter) ([]jobView, error) {
	where := []string{"TRUE"}
	args := []any{}

	for _, status := range filter.Statuses {
		if !validJobStatuses[status] {
			return nil, apperrors.RequestInvalid().WithMessage("Unknown message job status filter.")
		}
	}
	if len(filter.Statuses) > 0 {
		where = append(where, "status = ANY($1)")
		args = append(args, filter.Statuses)
	}
	if filter.Before != nil {
		where = append(where, "created_at < $"+strconv.Itoa(len(args)+1))
		args = append(args, *filter.Before)
	}
	if filter.RefColumn != "" {
		if !validJobRefColumns[filter.RefColumn] {
			return nil, apperrors.RequestInvalid().WithMessage("Unknown message job reference filter.")
		}
		where = append(where, "\""+filter.RefColumn+"\" = $"+strconv.Itoa(len(args)+1))
		args = append(args, filter.RefValue)
	}

	limit := filter.Limit
	if limit <= 0 || limit > 200 {
		limit = 50
	}

	rows, err := s.pool.Query(ctx, `
                SELECT `+jobViewColumns+`
                FROM public.message_jobs
                WHERE `+strings.Join(where, " AND ")+`
                ORDER BY created_at DESC
                LIMIT `+strconv.Itoa(limit), args...)
	if err != nil {
		return nil, dbStep("message_jobs.list", err, "The message history could not be read.")
	}
	return scanJobViews(rows)
}

// ReadMessageJob loads one job with its full delivery-attempt timeline
// (attempts ascending). A missing job is a 404 for the route.
func (s *Service) ReadMessageJob(ctx context.Context, jobID string) (jobView, []deliveryView, error) {
	var j MessageJobRow
	err := s.pool.QueryRow(ctx, `
                SELECT `+jobViewColumns+`
                FROM public.message_jobs WHERE id = $1`, jobID).
		Scan(&j.ID, &j.JobType, &j.TriggerSource, &j.SaleID, &j.PurchaseID, &j.ProformaID,
			&j.PaymentInID, &j.PaymentOutID, &j.RecipientWaID, &j.Status, &j.RunAt, &j.Attempts, &j.MaxAttempts,
			&j.LastErrorCategory, &j.LastErrorCode, &j.LastErrorMessage,
			&j.CreatedAt, &j.StartedAt, &j.SubmittedAt, &j.CompletedAt)
	if err != nil {
		if err == pgx.ErrNoRows {
			return jobView{}, nil, apperrors.New("API_NOT_FOUND", 404, apperrors.CategoryNotFound,
				"Message job not found.")
		}
		return jobView{}, nil, dbStep("message_jobs.get", err, "The message job could not be read.")
	}

	rows, err := s.pool.Query(ctx, `
                SELECT `+deliveryColumns+`
                FROM public.message_deliveries WHERE job_id = $1
                ORDER BY attempt_number`, jobID)
	if err != nil {
		return jobView{}, nil, dbStep("message_deliveries.list", err, "The delivery history could not be read.")
	}
	rawDeliveries, err := scanDeliveries(rows)
	if err != nil {
		return jobView{}, nil, dbStep("message_deliveries.scan", err, "The delivery history could not be read.")
	}
	deliveries := make([]deliveryView, 0, len(rawDeliveries))
	for _, d := range rawDeliveries {
		deliveries = append(deliveries, deliveryToView(d))
	}
	return jobToView(&j), deliveries, nil
}
