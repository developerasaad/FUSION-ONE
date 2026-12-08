// Copyright (c) 2026 developerasaad
// All rights reserved.

// The durable administrator-email delivery worker: the bounded outbox
// executor for alert_email_deliveries. Every pass (a short ticker —
// never a business-data scan) it:
//
//  1. recovers expired delivery claims (crashed workers) and sweeps the
//     first-attempt-anchored idempotency-window failures,
//  2. enqueues due pending-account oversight notifications (the outbox's
//     OWN due-work — alerts state, not business data; system-alert
//     TITLE/MESSAGE incident facts, no application URL anywhere),
//  3. claims a small due batch (SKIP LOCKED + lease, fenced by
//     claimed_by + attempts-at-claim) and sends it through the canonical
//     email.Sender (Resend templates; the development log outbox when
//     unconfigured),
//  4. occasionally runs the retention cleanup.
//
// EXECUTION SAFETY (the batch/lease discipline): the lease is sized to
// the WHOLE sequential batch (batch × per-send timeout + margin), each
// item re-checks its remaining lease before its provider call — a later
// claimed delivery can never begin execution with an already-expired
// lease — and each item RE-VERIFIES the idempotency deadline (the
// immutable first-attempt anchor + the effective 23h window) before
// submission: the deadline is enforced at claim time AND at send time.
//
// OUTCOME SEMANTICS (truthful states, per the contract):
//
//	accepted        — the provider ACCEPTED (acceptance id recorded; NOT
//	                  inbox delivery);
//	retry           — a DEFINITE transient refusal (rate/quota): bounded
//	                  backoff, nothing was accepted;
//	retry_uncertain — an UNCERTAIN outcome (timeout / interrupted
//	                  request / malformed success): same backoff, with
//	                  the uncertainty latched — an exhausted or
//	                  window-expired uncertain row is QUARANTINED, never
//	                  silently duplicated;
//	fail            — a definite permanent rejection (terminal);
//	window_expired  — the deadline re-check before submission found the
//	                  idempotency window gone: quarantined with
//	                  uncertainty, failed otherwise.
//
// A malformed stored intent is a terminal configuration failure.
//
// LOOP PREVENTION (the invariant): this worker NEVER opens alerts and
// NEVER enqueues emails from its own failures. A provider outage records
// terminal-failure rows in the outbox (last_error / status='failed') and
// structured logs — nothing else. There is no code path from an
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

// outboxWindowMargin is the safety margin the worker requires BEFORE
// submitting: the remaining idempotency window must cover the bounded
// send (plus slack) — the deadline is re-verified immediately before
// the external request, never merely at claim time. Together with the
// SQL-side 23h effective window (one hour inside the provider's 24-hour
// key retention) a request can never straddle the deadline mid-flight.
const outboxWindowMargin = 2 * time.Minute

// outboxWindow is the effective idempotency window the deadline check
// uses (mirrors the SQL-side 23h window).
const outboxWindow = 23 * time.Hour

// EmailWorker is the outbox executor.
type EmailWorker struct {
	pool     *database.Pool
	sender   email.Sender
	log      *slog.Logger
	workerID string
	interval time.Duration
	batch    int
	sendTTL  time.Duration
	lease    int

	stopOnce sync.Once
	cancel   context.CancelFunc
	done     chan struct{}
}

// NewEmailWorker creates the outbox executor. The sender is the canonical
// email.Sender (the Resend-backed template sender in production, the log
// outbox in development). The worker knows NO application origin: the
// link-free template contracts carry no URLs anywhere.
func NewEmailWorker(pool *database.Pool, sender email.Sender, logger *slog.Logger) *EmailWorker {
	if logger == nil {
		logger = slog.Default()
	}
	return &EmailWorker{
		pool:     pool,
		sender:   sender,
		log:      logger,
		workerID: fmt.Sprintf("alerts-%s-%d-%d", hostname(), os.Getpid(), time.Now().UnixNano()&0xffff),
		interval: 15 * time.Second,
		batch:    outboxBatch,
		sendTTL:  outboxSendTimeout,
		lease:    outboxLeaseSeconds,
		done:     make(chan struct{}),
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

// claimedOutboxRow is one fenced outbox claim: the template intent, the
// fencing token (attempts-at-claim) the completion must echo back, and
// the immutable first-attempt anchor for the deadline re-check.
type claimedOutboxRow struct {
	ID               string
	Recipient        string
	TemplateAlias    string
	TemplateVars     []byte
	IdempotencyKey   string
	Attempts         int
	MaxAttempts      int
	FirstAttemptedAt *time.Time
	ClaimExpiresAt   time.Time
}

// runPass executes one bounded outbox pass.
func (w *EmailWorker) runPass(ctx context.Context, pass int) {
	// 1. Recover expired claims (crashed workers) + first-attempt-anchored
	//    idempotency-window failures (never blindly retried past the
	//    provider's key retention).
	var recovered int
	if err := w.pool.QueryRow(ctx,
		`SELECT private.recover_expired_alert_emails()`).Scan(&recovered); err != nil {
		w.log.Error("alert email recovery failed", "cause", err.Error())
	} else if recovered > 0 {
		w.log.Warn("alert email claims recovered after lease expiry", "count", recovered)
	}

	// 2. Due pending-account oversight notifications (the outbox's own
	//    due-work; system-alert incident facts — no application URL).
	var enqueuedSetup int
	if err := w.pool.QueryRow(ctx,
		`SELECT private.enqueue_due_user_setup_emails()`).Scan(&enqueuedSetup); err != nil {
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
			&r.IdempotencyKey, &r.Attempts, &r.MaxAttempts, &r.FirstAttemptedAt, &r.ClaimExpiresAt); err != nil {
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

	accepted, retried, failed, quarantined := 0, 0, 0, 0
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
		case "accepted":
			accepted++
			w.log.Info("alert email accepted by provider",
				"deliveryId", r.ID, "template", r.TemplateAlias, "attempt", r.Attempts)
		case "retry", "retry_uncertain":
			retried++
			w.log.Warn("alert email delivery failed — retry scheduled",
				"deliveryId", r.ID, "attempt", r.Attempts, "maxAttempts", r.MaxAttempts,
				"cause", sendErrText(sendErr))
		case "fail":
			failed++
			w.log.Error("alert email delivery FAILED TERMINALLY",
				"deliveryId", r.ID, "attempt", r.Attempts, "maxAttempts", r.MaxAttempts,
				"cause", sendErrText(sendErr))
		case "window_expired":
			quarantined++
			w.log.Warn("alert email idempotency window expired before submission — outcome recorded",
				"deliveryId", r.ID, "attempt", r.Attempts)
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
			"claimed", len(batch), "accepted", accepted,
			"retried", retried, "failed", failed, "windowExpired", quarantined,
			"recoveredClaims", recovered, "enqueuedSetup", enqueuedSetup)
	}
}

// sendOne performs one provider send and classifies the outcome:
// accepted | retry (definite transient refusal) | retry_uncertain
// (uncertain outcome — the unresolved acceptance latches) | fail
// (definite permanent rejection) | window_expired (the deadline
// re-verification failed before submission — the provider was never
// called). A malformed stored intent is a terminal configuration
// failure.
func (w *EmailWorker) sendOne(ctx context.Context, r claimedOutboxRow) (outcome, providerID string, err error) {
	intent, intentErr := email.NewOutboxDelivery(r.Recipient, r.TemplateAlias, r.TemplateVars, r.IdempotencyKey)
	if intentErr != nil {
		// A malformed stored intent is a terminal configuration defect.
		return "fail", "", intentErr
	}
	// The idempotency deadline is RE-VERIFIED before submission (never
	// merely at claim time): the remaining window must cover one bounded
	// send plus the safety margin.
	if !w.windowCoversSend(r.FirstAttemptedAt) {
		return "window_expired", "", nil
	}
	sendCtx, cancel := context.WithTimeout(ctx, w.sendTTL)
	defer cancel()
	acceptanceID, sendErr := w.sender.Send(sendCtx, intent)
	if sendErr == nil {
		return "accepted", acceptanceID, nil
	}
	if appErr := apperrors.As(sendErr); appErr != nil && appErr.Code == "EMAIL_SENDER_REJECTED" {
		return "fail", "", sendErr
	}
	if appErr := apperrors.As(sendErr); appErr != nil {
		switch appErr.Code {
		case "EMAIL_SENDER_RATE_LIMITED", "EMAIL_SENDER_QUOTA":
			// A definite refusal with the provider's own retry guidance —
			// nothing was accepted, no uncertainty latches.
			return "retry", "", sendErr
		}
	}
	// Unavailable / timeout / network-interrupted / malformed-success
	// classes: the outcome is UNCERTAIN (a potentially accepted request
	// that may still land) — the uncertainty latches and a later definite
	// error never erases it.
	return "retry_uncertain", "", sendErr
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

// windowCoversSend reports whether the remaining idempotency window (from
// the IMMUTABLE first attempt) can cover one bounded provider send plus
// the safety margin. A row with no first-attempt witness is never sent
// (the claim side already refuses it; the check is fail-closed anyway).
func (w *EmailWorker) windowCoversSend(firstAttemptedAt *time.Time) bool {
	if firstAttemptedAt == nil {
		return false
	}
	return time.Since(*firstAttemptedAt) <= outboxWindow-outboxWindowMargin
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
