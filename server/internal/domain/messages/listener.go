// Copyright (c) 2026 developerasaad
// All rights reserved.

// The job-ready LISTEN connection — one dedicated long-lived PostgreSQL
// session (NOT from the pool) holding LISTEN message_job_ready. The
// transactional trigger emits pg_notify exactly when a message_jobs row
// becomes due-now pending, so any LISTENing backend instance can dispatch
// that exact job immediately. Ported from db/listener.ts.
//
// The notification is ONLY a wake signal: message_jobs remains the durable
// source of truth; a lost notification is healed by the periodic recovery
// loop (and by the reconnect-triggered immediate reconciliation).
//
// Reconnect policy: capped exponential backoff (1s → 30s); after every
// successful (re)connect the caller runs a reconciliation because
// notifications may have been missed while disconnected.
package messages

import (
	"context"
	"encoding/json"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
)

// JobReadyChannel is the notification channel.
const JobReadyChannel = "message_job_ready"

// ListenerEvents is the observer interface.
type ListenerEvents interface {
	// OnSignal delivers one job-ready wake-up.
	OnSignal(sig signal)
	// OnReconnected is called after every successful (re)connect — run
	// reconciliation.
	OnReconnected()
}

// JobReadyListener is the dedicated LISTEN session.
type JobReadyListener struct {
	service *Service
	events  ListenerEvents
	dsn     string

	mu             sync.Mutex
	stopping       bool
	reconnectTimer *time.Timer
	backoff        time.Duration

	reconnects    atomic.Int64
	connectedFlag atomic.Bool

	cancel context.CancelFunc
	wg     sync.WaitGroup
}

// NewJobReadyListener creates the listener.
func NewJobReadyListener(service *Service, events ListenerEvents, dsn string) *JobReadyListener {
	return &JobReadyListener{
		service: service,
		events:  events,
		dsn:     dsn,
		backoff: time.Second,
	}
}

// Connected reports whether the LISTEN session is currently established.
func (l *JobReadyListener) Connected() bool {
	return l.connectedFlag.Load()
}

// Start begins listening (runs the connect loop on a goroutine).
func (l *JobReadyListener) Start() {
	ctx, cancel := context.WithCancel(context.Background())
	l.mu.Lock()
	if l.stopping {
		l.mu.Unlock()
		cancel()
		return
	}
	l.cancel = cancel
	l.stopping = false
	l.mu.Unlock()
	l.wg.Add(1)
	go l.connectLoop(ctx)
}

// Stop terminates the listener.
func (l *JobReadyListener) Stop() {
	l.mu.Lock()
	l.stopping = true
	if l.reconnectTimer != nil {
		l.reconnectTimer.Stop()
		l.reconnectTimer = nil
	}
	cancel := l.cancel
	l.cancel = nil
	l.connectedFlag.Store(false)
	l.mu.Unlock()
	if cancel != nil {
		cancel()
	}
	l.wg.Wait()
	l.service.log.Info("Job-ready listener stopped")
}

// The connect loop: connect → LISTEN → wait for notifications; reconnect
// with capped exponential backoff on any failure.
func (l *JobReadyListener) connectLoop(ctx context.Context) {
	defer l.wg.Done()
	for {
		if l.isStopping() || ctx.Err() != nil {
			return
		}
		if err := l.establish(ctx); err != nil {
			if ctx.Err() != nil || l.isStopping() {
				return
			}
			l.service.log.Warn("Job-ready listener connect failed — retrying", "cause", err.Error())
			if !l.sleepBackoff(ctx) {
				return
			}
			continue
		}
		// establish returns only when the connection dropped.
		if ctx.Err() != nil || l.isStopping() {
			return
		}
		if !l.sleepBackoff(ctx) {
			return
		}
	}
}

// establish connects, LISTENs, and blocks until the connection dies.
func (l *JobReadyListener) establish(ctx context.Context) error {
	conn, err := pgx.Connect(ctx, l.dsn)
	if err != nil {
		return err
	}
	defer func() {
		closeCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = conn.Close(closeCtx)
		cancel()
	}()

	if _, err := conn.Exec(ctx, "LISTEN "+JobReadyChannel); err != nil {
		return err
	}
	l.connectedFlag.Store(true)
	l.mu.Lock()
	l.backoff = time.Second
	reconnects := l.reconnects.Add(1)
	l.mu.Unlock()
	if reconnects == 1 {
		l.service.log.Info("Job-ready listener connected", "channel", JobReadyChannel, "workerId", WorkerID())
	} else {
		l.service.log.Warn("Job-ready listener reconnected — running reconciliation (notifications may have been missed)",
			"channel", JobReadyChannel, "reconnects", reconnects)
		go l.events.OnReconnected()
	}

	for {
		notification, err := conn.WaitForNotification(ctx)
		if err != nil {
			l.connectedFlag.Store(false)
			if ctx.Err() != nil || l.isStopping() {
				return nil
			}
			l.service.log.Warn("Job-ready listener connection error — reconnecting", "cause", err.Error())
			return nil
		}
		if notification.Channel != JobReadyChannel || notification.Payload == "" {
			continue
		}
		// Payload: {"id":…, "jobType":…} — malformed payloads are ignored
		// (recovery covers it).
		sig, ok := parseJobReadyPayload(notification.Payload)
		if !ok {
			l.service.log.Warn("Malformed job-ready notification payload — ignored (recovery covers it)", "channel", notification.Channel)
			continue
		}
		l.events.OnSignal(sig)
	}
}

// sleepBackoff waits the current backoff, doubling up to the 30s cap.
func (l *JobReadyListener) sleepBackoff(ctx context.Context) bool {
	l.mu.Lock()
	delay := l.backoff
	if delay > 30*time.Second {
		delay = 30 * time.Second
	}
	l.backoff *= 2
	if l.backoff > 30*time.Second {
		l.backoff = 30 * time.Second
	}
	l.mu.Unlock()
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (l *JobReadyListener) isStopping() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.stopping
}

// parseJobReadyPayload parses the trigger's notification payload.
func parseJobReadyPayload(payload string) (signal, bool) {
	var parsed struct {
		ID      string `json:"id"`
		JobType string `json:"jobType"`
	}
	if err := json.Unmarshal([]byte(payload), &parsed); err != nil {
		return signal{}, false
	}
	if parsed.ID == "" || parsed.JobType == "" {
		return signal{}, false
	}
	return signal{ID: parsed.ID, JobType: parsed.JobType}, true
}
