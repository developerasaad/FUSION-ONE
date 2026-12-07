// Copyright (c) 2026 developerasaad
// All rights reserved.

// The periodic reconciliation loop — the Message Runtime's safety net.
// Normal interactive flow NEVER waits for it (durable commit → LISTEN →
// exact dispatch); this loop only handles: recovering expired
// message-job claim leases; discovering due pending jobs whose
// notification was missed; scheduled reminders/retries becoming due;
// recovering stranded webhook events; stale awaiting_delivery
// reconciliation; low-frequency retention cleanup. Ported from
// recovery.ts.
package messages

import (
	"context"
	"sync"
	"time"
)

// Retention horizons (operator-debug value; never user-visible history).
const (
	processedEventRetentionDays = 14
	failedEventRetentionDays    = 90
	retentionInterval           = time.Hour
	// dueDiscoveryBatch is the due-job discovery batch.
	dueDiscoveryBatch = 50
)

// RecoveryLoop is the periodic reconciliation loop.
type RecoveryLoop struct {
	service   *Service
	processor *WebhookProcessor
	interval  time.Duration

	mu               sync.Mutex
	running          bool
	stopping         bool
	lastRetentionRun time.Time

	ticker *time.Ticker
	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// NewRecoveryLoop creates the loop.
func NewRecoveryLoop(service *Service, processor *WebhookProcessor, interval time.Duration) *RecoveryLoop {
	if interval < 5*time.Second {
		interval = 5 * time.Second
	}
	return &RecoveryLoop{service: service, processor: processor, interval: interval}
}

// Start begins the periodic reconciliation; the first pass runs ~1.5s
// after boot (restart recovery).
func (r *RecoveryLoop) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	r.mu.Lock()
	if r.stopping {
		r.mu.Unlock()
		cancel()
		return
	}
	r.cancel = cancel
	r.ticker = time.NewTicker(r.interval)
	r.mu.Unlock()

	r.wg.Add(2)
	go func() {
		defer r.wg.Done()
		select {
		case <-time.After(1500 * time.Millisecond):
		case <-ctx.Done():
			return
		}
		r.Reconcile(ctx)
	}()
	go func() {
		defer r.wg.Done()
		for {
			select {
			case <-ctx.Done():
				return
			case <-r.ticker.C:
				r.Reconcile(context.Background())
			}
		}
	}()
	r.service.log.Info("Message recovery loop started", "intervalMs", r.interval.Milliseconds())
}

// Stop terminates the loop and waits (bounded) for a running pass.
func (r *RecoveryLoop) Stop() {
	r.mu.Lock()
	r.stopping = true
	cancel := r.cancel
	ticker := r.ticker
	r.mu.Unlock()
	if ticker != nil {
		ticker.Stop()
	}
	if cancel != nil {
		cancel()
	}
	r.wg.Wait()
	r.service.log.Info("Message recovery loop stopped")
}

// Reconcile runs ONE reconciliation pass. Safe to run concurrently on
// multiple instances (every operation is atomic/conditional).
func (r *RecoveryLoop) Reconcile(ctx context.Context) {
	r.mu.Lock()
	if r.running || r.stopping {
		r.mu.Unlock()
		return
	}
	r.running = true
	r.mu.Unlock()
	defer func() {
		r.mu.Lock()
		r.running = false
		r.mu.Unlock()
	}()

	s := r.service

	// 1. Recover expired message-job claim leases (in-flight provider
	//    attempts → ambiguous; exhausted → failed; else pending+backoff).
	recovered, err := s.recoverExpiredMessageJobs(ctx)
	if err != nil {
		s.log.Error("Message recovery reconciliation failed (recover step)", "cause", err.Error())
		return
	}
	if len(recovered) > 0 {
		jobs := make([]any, 0, len(recovered)*3)
		for _, j := range recovered {
			jobs = append(jobs, j.ID, j.Status, j.Attempts)
		}
		s.log.Warn("Recovered expired message job claims", "count", len(recovered), "jobs", jobs)
	}

	// 2. Discover due pending jobs (missed-notification safety net +
	//    scheduled work becoming due) → signal the dispatcher. The
	//    outbound scan is SKIPPED entirely while no claim-capable
	//    dispatcher exists (unconfigured or auth-paused worker): an
	//    ineligible process performs ZERO outbound discovery, while
	//    webhook recovery below keeps running.
	if d := GetDispatcher(); d != nil && d.CanClaim() {
		rows, err := s.pool.Query(ctx, `
			SELECT id::text, job_type FROM public.message_jobs
			WHERE status = 'pending' AND run_at <= now() AND attempts < max_attempts
			ORDER BY run_at ASC
			LIMIT $1`, dueDiscoveryBatch)
		if err != nil {
			s.log.Error("Due-job discovery failed", "cause", err.Error())
		} else {
			type dueJob struct {
				ID      string
				JobType string
			}
			due := []dueJob{}
			for rows.Next() {
				var j dueJob
				if err := rows.Scan(&j.ID, &j.JobType); err == nil {
					due = append(due, j)
				}
			}
			rows.Close()
			for _, j := range due {
				signalJobReady(s, signal{ID: j.ID, JobType: j.JobType})
			}
		}
	}

	// 3. Stale awaiting_delivery reconciliation: no webhook evidence
	//    within the conservative window → ambiguous (operator attention).
	//    NEVER auto-resend; a legitimate later delivered/read callback
	//    still heals the job through the monotonic reducer.
	staleSeconds := int(s.tuning.StaleAwaitingDelivery.Seconds())
	staleRows, err := s.pool.Query(ctx, `
		UPDATE public.message_jobs
		SET status = 'ambiguous', completed_at = now(),
		    last_error_category = 'ambiguous',
		    last_error_code = 'STALE_AWAITING_DELIVERY',
		    last_error_message = 'no delivery evidence within the stale-awaiting window — needs operator attention (a later delivered/read callback can still heal this job)',
		    updated_at = now()
		WHERE status = 'awaiting_delivery'
		  AND submitted_at < now() - make_interval(secs => $1::int)
		RETURNING id::text`, staleSeconds)
	if err != nil {
		s.log.Error("Stale awaiting reconciliation failed", "cause", err.Error())
	} else {
		stale := []string{}
		for staleRows.Next() {
			var id string
			if err := staleRows.Scan(&id); err == nil {
				stale = append(stale, id)
			}
		}
		staleRows.Close()
		if len(stale) > 0 {
			s.log.Warn("Reconciled stale awaiting_delivery jobs to ambiguous (no webhook evidence; later callbacks can still heal them)",
				"count", len(stale), "staleAwaitingSeconds", staleSeconds)
		}
	}

	// 4. Webhook inbox recovery + discovery → signal the processor.
	if r.processor != nil {
		r.processor.RecoverAndDiscover(ctx)
	}

	// 5. Retention cleanup (time-gated, low frequency).
	r.mu.Lock()
	due := time.Since(r.lastRetentionRun) > retentionInterval
	if due {
		r.lastRetentionRun = time.Now()
	}
	r.mu.Unlock()
	if due {
		r.retentionCleanup(ctx)
	}

}

// retentionCleanup is the bounded retention pass (best-effort).
func (r *RecoveryLoop) retentionCleanup(ctx context.Context) {
	s := r.service
	deleted := 0
	processed, err := s.pool.Exec(ctx, `
		WITH deleted AS (
			DELETE FROM public.message_webhook_events
			WHERE status = 'processed'
			  AND processed_at < now() - make_interval(days => $1::int)
			RETURNING 1
		) SELECT count(*) FROM deleted`, processedEventRetentionDays)
	if err == nil {
		deleted += int(processed.RowsAffected())
	} else {
		s.log.Warn("Message-system retention cleanup failed (best-effort)", "cause", err.Error())
	}
	failed, err := s.pool.Exec(ctx, `
		WITH deleted AS (
			DELETE FROM public.message_webhook_events
			WHERE status = 'failed'
			  AND received_at < now() - make_interval(days => $1::int)
			RETURNING 1
		) SELECT count(*) FROM deleted`, failedEventRetentionDays)
	if err == nil {
		deleted += int(failed.RowsAffected())
	} else {
		s.log.Warn("Message-system retention cleanup failed (best-effort)", "cause", err.Error())
	}
	if deleted > 0 {
		s.log.Info("Message-system retention cleanup executed", "deleted", deleted)
	}
}
