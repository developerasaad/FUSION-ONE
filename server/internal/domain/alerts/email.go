// The durable administrator-email delivery worker: the bounded outbox
// executor for alert_email_deliveries. Every pass (a short ticker —
// never a business-data scan) it:
//
//  1. recovers expired delivery claims (crashed workers),
//  2. enqueues due delayed user-setup emails (the outbox's OWN
//     due-work — alerts is alert-system state, not business data),
//  3. claims a small due batch (SKIP LOCKED + lease) and sends it
//     through the production Brevo transport (or the development log
//     outbox — whatever email.Sender is wired),
//  4. occasionally runs the retention cleanup.
//
// LOOP PREVENTION (the invariant): this worker NEVER opens alerts and
// NEVER enqueues emails from its own failures. A Brevo outage records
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

// EmailWorker is the outbox executor.
type EmailWorker struct {
	pool      *database.Pool
	sender    email.Sender
	log       *slog.Logger
	appOrigin string
	workerID  string
	interval  time.Duration
	batch     int

	stopOnce sync.Once
	cancel   context.CancelFunc
	done     chan struct{}
}

// NewEmailWorker creates the outbox executor. The sender is the shared
// production transport (the Brevo-backed sender in production, the log
// outbox in development). appOrigin is appended to every email body as
// the safe direct application link (never a deep, tokenized URL).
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
		batch:     5,
		done:      make(chan struct{}),
	}
}

// Start launches the worker loop (returns immediately).
func (w *EmailWorker) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	w.cancel = cancel
	go w.loop(ctx)
	w.log.Info("alert email worker started",
		"workerId", w.workerID, "intervalMs", w.interval.Milliseconds())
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

// runPass executes one bounded outbox pass.
func (w *EmailWorker) runPass(ctx context.Context, pass int) {
	// 1. Recover expired claims (crashed workers).
	var recovered int
	if err := w.pool.QueryRow(ctx,
		`SELECT private.recover_expired_alert_emails()`).Scan(&recovered); err != nil {
		w.log.Error("alert email recovery failed", "cause", err.Error())
	} else if recovered > 0 {
		w.log.Warn("alert email claims recovered after lease expiry", "count", recovered)
	}

	// 2. Due delayed user-setup emails.
	var enqueuedSetup int
	if err := w.pool.QueryRow(ctx,
		`SELECT private.enqueue_due_user_setup_emails()`).Scan(&enqueuedSetup); err != nil {
		w.log.Error("alert email due-work enqueue failed", "cause", err.Error())
	} else if enqueuedSetup > 0 {
		w.log.Info("alert email due-work enqueued (user setup)",
			"count", enqueuedSetup)
	}

	// 3. Claim and send a bounded due batch.
	type claimedRow struct {
		ID          string
		Recipient   string
		Subject     string
		Body        string
		Attempts    int
		MaxAttempts int
	}
	rows, err := w.pool.Query(ctx,
		`SELECT * FROM private.claim_due_alert_emails($1, $2, $3)`,
		w.workerID, 90, w.batch)
	if err != nil {
		w.log.Error("alert email claim failed", "cause", err.Error())
		return
	}
	var batch []claimedRow
	for rows.Next() {
		var r claimedRow
		if err := rows.Scan(&r.ID, &r.Recipient, &r.Subject, &r.Body, &r.Attempts, &r.MaxAttempts); err != nil {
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
		outcome, providerID, sendErr := w.sendOne(ctx, r.Recipient, r.Subject, r.Body)
		if _, err := w.pool.Exec(ctx,
			`SELECT private.complete_alert_email($1, $2, $3, $4)`,
			r.ID, outcome, providerID, sendErrText(sendErr)); err != nil {
			w.log.Error("alert email completion failed",
				"deliveryId", r.ID, "outcome", outcome, "cause", err.Error())
			continue
		}
		switch outcome {
		case "delivered":
			delivered++
			w.log.Info("alert email delivered",
				"deliveryId", r.ID, "recipient", maskEmail(r.Recipient), "attempt", r.Attempts)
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
// delivered | retry (transient — bounded exponential backoff in SQL) |
// fail (permanent provider rejection).
func (w *EmailWorker) sendOne(ctx context.Context, to, subject, body string) (outcome, providerID string, err error) {
	full := body
	if w.appOrigin != "" {
		full = body + "\n\nOpen FUSION ONE: " + w.appOrigin
	}
	sendCtx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	sendErr := w.sender.Send(sendCtx, email.Message{To: to, Subject: subject, Text: full})
	if sendErr == nil {
		return "delivered", "", nil
	}
	if appErr := apperrors.As(sendErr); appErr != nil && appErr.Code == "EMAIL_SENDER_REJECTED" {
		return "fail", "", sendErr
	}
	return "retry", "", sendErr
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

// maskEmail keeps recipients out of logs.
func maskEmail(emailAddr string) string {
	at := -1
	for i := 0; i < len(emailAddr); i++ {
		if emailAddr[i] == '@' {
			at = i
			break
		}
	}
	if at <= 0 {
		return "***"
	}
	local := emailAddr[:at]
	if len(local) <= 2 {
		return local[:1] + "***" + emailAddr[at:]
	}
	return local[:2] + "***" + emailAddr[at:]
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
