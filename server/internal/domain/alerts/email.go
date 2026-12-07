// Copyright (c) 2026 developerasaad
// All rights reserved.

// The durable administrator-email delivery worker: the bounded outbox
// executor for alert_email_deliveries. Every pass (a short ticker —
// never a business-data scan) it:
//
//  1. recovers expired delivery claims (crashed workers) and sweeps the
//     idempotency-window failures,
//  2. enqueues due delayed user-setup emails (the outbox's OWN due-work —
//     alerts is alert-system state, not business data),
//  3. claims a small due batch (SKIP LOCKED + lease, fenced by
//     claimed_by + attempts-at-claim) and sends it through the canonical
//     email.Sender (Resend templates; the development log outbox when
//     unconfigured),
//  4. occasionally runs the retention cleanup.
//
// EXECUTION SAFETY (the mandate's batch/lease discipline): the lease is
// sized to the WHOLE sequential batch (batch × per-send timeout +
// margin), and each item re-checks its remaining lease before its
// provider call — a later claimed delivery can never begin execution
// with an already-expired lease.
//
// LOOP PREVENTION (the invariant): this worker NEVER opens alerts and
// NEVER enqueues emails from its own failures. A provider outage records
// terminal-failure rows in the outbox (last_error / status='failed')
// and structured logs — nothing else. There is no code path from an
// email-delivery failure to a new alert or a new email, so an alert
// email about email failing cannot exist.
package alerts

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"

	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/platform/database"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// Outbox tuning: the batch, the per-send provider timeout, and the lease
// derived from them (a sequential batch must never outrun its lease).
const (
	outboxBatch        = 5
	outboxSendTimeout  = 15 * time.Second
	outboxLeaseSeconds = 90 // >= batch × sendTimeout + margin
)

// EmailWorker is the outbox executor.
type EmailWorker struct {
	pool      *database.Pool
	sender    email.Sender
	log       *slog.Logger
	appOrigin string
	workerID  string
	interval  time.Duration
	batch     int
	sendTTL   time.Duration
	lease     int

	stopOnce sync.Once
	cancel   context.CancelFunc
	done     chan struct{}
}

// NewEmailWorker creates the outbox executor. The sender is the canonical
// email.Sender (the Resend-backed template sender in production, the log
// outbox in development). appOrigin is the application origin passed to
// the outbox's own due-work sweep (user-setup reminders) and never
// appears in message bodies — the published templates own presentation.
func NewEmailWorker(pool *database.Pool, sender email.Sender, logger *slog.Logger, appOrigin string) *EmailWorker {
	if logger == nil {
		logger = slog.Default()
	}
	return &EmailWorker{
		pool:      pool,
		sender:    sender,
		log:       logger,
		appOrigin: appOrigin,
		workerID:  fmt.Sprintf("alerts-%s-%d-%d", hostname(), os.Getpid(), time.Now().UnixNano()&0xffff),
		interval:  15 * time.Second,
		batch:     outboxBatch,
		sendTTL:   outboxSendTimeout,
		lease:     outboxLeaseSeconds,
		done:      make(chan struct{}),
	}
}

// Start launches the worker loop (returns immediately).
func (w *EmailWorker) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	go w.loop(ctx)
	w.log.Info("alert email worker started",
		"workerId", w.workerID, "intervalMs", w.interval.Milliseconds(),
		"batch", w.batch, "leaseSeconds", w.lease)
}

// Stop terminates the loop and waits for the in-flight pass.
func (w *EmailWorker) Stop() {
	w.stopOnce.Do(func() {
		if w.cancel != nil {
			w.cancel()
		}
		<-w.done
		w.log.Info("alert email worker stopped", "workerId", w.workerID)
	})
}

func (w *EmailWorker) loop(ctx context.Context) {
	defer close(w.done)
	// A small first delay so boot ordering (messaging runtime, branding
	// prewarm) is never contended by the outbox.
	select {
	case <-ctx.Done():
		return
	case <-time.After(3 * time.Second):
	}
	pass := 0
	ticker := time.NewTicker(w.interval)
	defer ticker.Stop()
	for {
		w.runPass(ctx, pass)
		pass++
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// claimedOutboxRow is one fenced outbox claim: the template intent plus
// the fencing token (attempts-at-claim) the completion must echo back.
type claimedOutboxRow struct {
	ID             string
	Recipient      string
	TemplateAlias  string
	TemplateVars   []byte
	IdempotencyKey string
	Attempts       int
	MaxAttempts    int
	ClaimExpiresAt time.Time
}

// runPass executes one bounded outbox pass.
func (w *EmailWorker) runPass(ctx context.Context, pass int) {
	// 1. Recover expired claims (crashed workers) + idempotency-window
	//    failures (never blindly retried past the 24-hour key retention).
	var recovered int
	if err := w.pool.QueryRow(ctx,
		`SELECT private.recover_expired_alert_emails()`).Scan(&recovered); err != nil {
		w.log.Error("alert email recovery failed", "cause", err.Error())
	} else if recovered > 0 {
		w.log.Warn("alert email claims recovered after lease expiry", "count", recovered)
	}

	// 2. Due delayed user-setup emails (the origin is the worker's own
	//    configured application origin).
	var enqueuedSetup int
	if err := w.pool.QueryRow(ctx,
		`SELECT private.enqueue_due_user_setup_emails($1)`, w.appOrigin).Scan(&enqueuedSetup); err != nil {
		w.log.Error("alert email due-work enqueue failed", "cause", err.Error())
	} else if enqueuedSetup > 0 {
		w.log.Info("alert email due-work enqueued (user setup)",
			"count", enqueuedSetup)
	}

	// 3. Claim and send a bounded due batch (fenced claims).
	rows, err := w.pool.Query(ctx,
		`SELECT * FROM private.claim_due_alert_emails($1, $2, $3)`,
		w.workerID, w.lease, w.batch)
	if err != nil {
		w.log.Error("alert email claim failed", "cause", err.Error())
		return
	}
	var batch []claimedOutboxRow
	for rows.Next() {
		var r claimedOutboxRow
		if err := rows.Scan(&r.ID, &r.Recipient, &r.TemplateAlias, &r.TemplateVars,
			&r.IdempotencyKey, &r.Attempts, &r.MaxAttempts, &r.ClaimExpiresAt); err != nil {
			rows.Close()
			w.log.Error("alert email claim scan failed", "cause", err.Error())
			return
		}
		batch = append(batch, r)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		w.log.Error("alert email claim rows failed", "cause", err.Error())
		return
	}

	delivered, retried, failed := 0, 0, 0
	for _, r := range batch {
		// Lease discipline: an item whose remaining lease cannot cover one
		// bounded send never begins execution — it is returned untouched
		// (retry at the earliest next pass; the fencing contract makes the
		// release safe).
		if !w.leaseCoversSend(r.ClaimExpiresAt) {
			if _, err := w.pool.Exec(ctx,
				`SELECT private.complete_alert_email($1, $2, $3, 'retry', NULL, 0, $4)`,
				r.ID, w.workerID, r.Attempts, "lease exhausted before execution"); err != nil {
				w.log.Error("alert email lease-release failed", "deliveryId", r.ID, "cause", err.Error())
			}
			continue
		}
		outcome, providerID, sendErr := w.sendOne(ctx, r)
		if _, err := w.pool.Exec(ctx,
			`SELECT private.complete_alert_email($1, $2, $3, $4, $5, $6, $7)`,
			r.ID, w.workerID, r.Attempts, outcome, nullIfEmpty(providerID),
			retryAfterSeconds(sendErr), sendErrText(sendErr)); err != nil {
			w.log.Error("alert email completion failed",
				"deliveryId", r.ID, "outcome", outcome, "cause", err.Error())
			continue
		}
		switch outcome {
		case "delivered":
			delivered++
			w.log.Info("alert email accepted by provider",
				"deliveryId", r.ID, "template", r.TemplateAlias, "attempt", r.Attempts)
		case "retry":
			retried++
			w.log.Warn("alert email delivery failed — retry scheduled",
				"deliveryId", r.ID, "attempt", r.Attempts, "maxAttempts", r.MaxAttempts,
				"cause", sendErrText(sendErr))
		case "fail":
			failed++
			w.log.Error("alert email delivery FAILED TERMINALLY",
				"deliveryId", r.ID, "attempt", r.Attempts, "maxAttempts", r.MaxAttempts,
				"cause", sendErrText(sendErr))
		}
	}

	// 4. Occasional retention cleanup (roughly hourly at the 15s cadence).
	if pass%240 == 23 {
		var cleaned int
		if err := w.pool.QueryRow(ctx,
			`SELECT private.cleanup_alert_retention()`).Scan(&cleaned); err != nil {
			w.log.Error("alert retention cleanup failed", "cause", err.Error())
		} else if cleaned > 0 {
			w.log.Info("alert retention cleanup executed", "deleted", cleaned)
		}
	}

	if len(batch) > 0 {
		w.log.Info("alert email pass complete",
			"claimed", len(batch), "delivered", delivered,
			"retried", retried, "failed", failed,
			"recoveredClaims", recovered, "enqueuedSetup", enqueuedSetup)
	}
}

// sendOne performs one provider send and classifies the outcome:
// delivered | retry (transient — bounded exponential backoff, extended
// by the provider's Retry-After, in SQL) | fail (a definite provider
// rejection: invalid credentials/recipient/template, unverified domain).
func (w *EmailWorker) sendOne(ctx context.Context, r claimedOutboxRow) (outcome, providerID string, err error) {
	intent, intentErr := email.NewOutboxDelivery(r.Recipient, r.TemplateAlias, r.TemplateVars, r.IdempotencyKey)
	if intentErr != nil {
		// A malformed stored intent is a terminal configuration defect.
		return "fail", "", intentErr
	}
	sendCtx, cancel := context.WithTimeout(ctx, w.sendTTL)
	defer cancel()
	acceptanceID, sendErr := w.sender.Send(sendCtx, intent)
	if sendErr == nil {
		return "delivered", acceptanceID, nil
	}
	if appErr := apperrors.As(sendErr); appErr != nil && appErr.Code == "EMAIL_SENDER_REJECTED" {
		return "fail", "", sendErr
	}
	return "retry", "", sendErr
}

// retryAfterSeconds surfaces a provider-advertised retry delay when one
// was honored (the completion extends the backoff to it, capped in SQL).
func retryAfterSeconds(sendErr error) int {
	if appErr := apperrors.As(sendErr); appErr != nil && appErr.Details != nil {
		if raw, ok := appErr.Details["retryAfterSeconds"]; ok {
			var seconds int
			if _, err := fmt.Sscanf(raw, "%d", &seconds); err == nil {
				return seconds
			}
		}
	}
	return 0
}

// sendErrText clips the error for storage.
func sendErrText(err error) string {
	if err == nil {
		return ""
	}
	s := err.Error()
	if len(s) > 500 {
		s = s[:500]
	}
	return s
}

// leaseCoversSend reports whether the remaining lease can cover one
// bounded provider send (plus margin) — an item that cannot finish within
// its lease never begins execution.
func (w *EmailWorker) leaseCoversSend(claimExpiresAt time.Time) bool {
	return time.Until(claimExpiresAt) >= w.sendTTL+2*time.Second
}

// hostname is the best-effort machine name for the worker id.
func hostname() string {
	h, err := os.Hostname()
	if err != nil || h == "" {
		return "unknown"
	}
	if len(h) > 24 {
		h = h[:24]
	}
	return h
}

// nullIfEmpty keeps NULL semantics for empty provider ids.
func nullIfEmpty(v string) any {
	if v == "" {
		return nil
	}
	return v
}
