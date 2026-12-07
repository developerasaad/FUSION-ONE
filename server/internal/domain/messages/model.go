// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package messages implements the FUSION ONE messaging runtime: the
// durable message-job model, the dispatcher/executor pipeline, the webhook
// intake + processor, payment details, templates, reminders, and the
// periodic recovery loop — the Go port of the reference runtime
// (src/messages/**), preserving its behavioral contracts:
//
//   - PostgreSQL IS the durable queue: run_at, FOR UPDATE SKIP LOCKED
//     claiming through the existing atomic RPCs, lease expiry recovery,
//     bounded attempts, partial-unique idempotency indexes.
//   - "Never blindly resend": in-flight-attempt inspection, ambiguous
//     outcomes, the 24-hour payment-details dedupe, wamid uniqueness.
//   - "Compose from CURRENT state": no snapshots in jobs; revalidation
//     fingerprints; bounded recomposition.
//   - Fail closed: unconfigured capabilities report the exact missing
//     variable NAMES, never values; webhook security is verified over the
//     RAW body bytes.
package messages

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"os"
	"sync"
	"time"
)

// Job types (message_jobs.job_type).
const (
	JobTypeInvoiceSend    = "invoice_send"
	JobTypeReminder       = "reminder"
	JobTypeReceipt        = "receipt"
	JobTypeStatement      = "statement"
	JobTypePaymentDetails = "payment_details"
)

// Job statuses (message_jobs.status).
const (
	StatusPending          = "pending"
	StatusProcessing       = "processing"
	StatusAwaitingDelivery = "awaiting_delivery"
	StatusSucceeded        = "succeeded"
	StatusFailed           = "failed"
	StatusCancelled        = "cancelled"
	StatusAmbiguous        = "ambiguous"
)

// Trigger sources.
const (
	TriggerManual    = "manual"
	TriggerAutomatic = "automatic"
	TriggerSystem    = "system"
)

// MessageJobRow is one durable message job (the full row contract).
type MessageJobRow struct {
	ID                string
	JobType           string
	TriggerSource     string
	SaleID            *string
	PurchaseID        *string
	ProformaID        *string
	PaymentInID       *string
	PaymentOutID      *string
	RecipientWaID     *string
	Status            string
	RunAt             time.Time
	Attempts          int
	MaxAttempts       int
	ClaimedBy         *string
	ClaimedAt         *time.Time
	ClaimExpiresAt    *time.Time
	LastErrorCategory *string
	LastErrorCode     *string
	LastErrorMessage  *string
	CreatedAt         time.Time
	StartedAt         *time.Time
	SubmittedAt       *time.Time
	CompletedAt       *time.Time
	UpdatedAt         time.Time
}

// JobRefType is the business-object reference kind.
type JobRefType string

const (
	RefSale       JobRefType = "sale"
	RefPurchase   JobRefType = "purchase"
	RefProforma   JobRefType = "proforma"
	RefPaymentIn  JobRefType = "payment_in"
	RefPaymentOut JobRefType = "payment_out"
	RefRecipient  JobRefType = "recipient"
)

// JobRef is the business-object reference of a job (correlation logging).
type JobRef struct {
	RefType JobRefType
	RefID   string
}

// jobRef resolves the reference of a job ("" when it has none).
func jobRef(job *MessageJobRow) JobRef {
	switch {
	case job.SaleID != nil:
		return JobRef{RefSale, *job.SaleID}
	case job.PurchaseID != nil:
		return JobRef{RefPurchase, *job.PurchaseID}
	case job.ProformaID != nil:
		return JobRef{RefProforma, *job.ProformaID}
	case job.PaymentInID != nil:
		return JobRef{RefPaymentIn, *job.PaymentInID}
	case job.PaymentOutID != nil:
		return JobRef{RefPaymentOut, *job.PaymentOutID}
	case job.RecipientWaID != nil:
		return JobRef{RefRecipient, *job.RecipientWaID}
	}
	return JobRef{}
}

// LaneName is the execution lane. ONE standard lane: every outbound job
// (including payment_details) is normal outbound work with the same
// claim/concurrency/ownership semantics.
type LaneName string

const LaneStandard LaneName = "standard"

// laneForJobType maps any job type onto the standard lane.
func laneForJobType(string) LaneName { return LaneStandard }

// ─── Per-process worker identity ────────────────────────────────────────────

var (
	workerOnce  sync.Once
	workerValue string
)

// WorkerID returns the stable per-process worker identity
// (messages-<hostname>-<pid>-<uuid8>): ONE worker id per process — the
// runtime, dispatcher, webhook processor and every job-execution log line
// attribute work to the same identity.
func WorkerID() string {
	workerOnce.Do(func() {
		buf := make([]byte, 4)
		if _, err := rand.Read(buf); err != nil {
			// crypto/rand failure is effectively fatal for uniqueness; fall
			// back to a process-derived suffix rather than panicking.
			fmt.Fprintf(os.Stderr, "worker-id rand failure: %v\n", err)
			workerValue = fmt.Sprintf("messages-%s-%d-fallback1", hostLabel(), os.Getpid())
			return
		}
		workerValue = fmt.Sprintf("messages-%s-%d-%s", hostLabel(), os.Getpid(), hex.EncodeToString(buf))
	})
	return workerValue
}

func hostLabel() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "unknown-host"
	}
	if len(h) > 48 {
		h = h[:48]
	}
	return h
}

// resetWorkerIDForTest recomputes the identity (test isolation only).
func resetWorkerIDForTest() {
	workerOnce = sync.Once{}
	workerValue = ""
}

// nullIfEmpty is the package-wide empty-string to nil mapper (DB NULL
// bindings and JSON null payload values): "" maps to nil, any other
// string passes through unchanged.
func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}
