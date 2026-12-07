// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Message Dispatcher — the ONE centralized work-dispatch component and
// the authoritative outbound gatekeeper. It handles work that is already
// known to be ready; it does NOT scan, and it is NOT the recovery
// mechanism. Ported from dispatch.ts.
//
//	signal(job) ──► eligible + not paused ──► lane capacity? ──► claim EXACT job ──► execute
//	     │                                              ▲
//	     └── (no capacity: queued, FIFO,                │
//	          bounded; deduplicated)  ───────────────────┘ slot freed
//
// WORKER ELIGIBILITY: a backend instance without complete Meta SEND
// configuration starts NO dispatcher admission at all — zero outbound
// claims, ever. Eligibility is frozen per process from the configuration
// (the environment authority).
//
// PROVIDER-WIDE AUTH PAUSE: a definitive worker-wide Meta failure pauses
// NEW claims on this process. The current job is preserved (released, not
// failed); sibling jobs stay pending; an operator fixes credentials and
// restarts (or an explicit successful health check resumes).
package messages

import (
	"sync"
	"time"
)

// signalQueueLimit bounds remembered-but-unstarted signals per lane (the
// recovery loop re-discovers anything dropped beyond this bound).
const signalQueueLimit = 512

// signal is the job-ready wake-up metadata (enough to route without a DB
// round trip).
type signal struct {
	ID      string
	JobType string
}

// laneState is the ONE standard execution lane's bookkeeping (every
// outbound job — invoices, reminders, receipts, statements and
// payment_details — is normal outbound work with the same
// claim/concurrency/ownership semantics).
type laneState struct {
	inflight  map[string]bool
	queued    []string
	queuedSet map[string]bool
}

// DispatcherDeps carries the dispatcher's injected dependencies.
type DispatcherDeps struct {
	ClaimExactJob func(jobID string) (*MessageJobRow, error)
	RunClaimedJob func(job *MessageJobRow, lane LaneName, signalToClaimMs int64) RunClaimedJobResult
	Eligible      bool
}

// MessageDispatcher is the outbound work dispatcher.
type MessageDispatcher struct {
	service *Service
	deps    DispatcherDeps

	mu           sync.Mutex
	stopping     bool
	pausedReason string
	lane         laneState
	stopOnce     sync.Once
	stopDone     chan struct{}
}

// NewMessageDispatcher creates the dispatcher.
func NewMessageDispatcher(service *Service, deps DispatcherDeps) *MessageDispatcher {
	return &MessageDispatcher{
		service:  service,
		deps:     deps,
		lane:     laneState{inflight: map[string]bool{}, queuedSet: map[string]bool{}},
		stopDone: make(chan struct{}),
	}
}

// Start logs the dispatcher state.
func (d *MessageDispatcher) Start() {
	if !d.deps.Eligible {
		d.service.log.Warn("Message dispatcher DISABLED: Meta SEND capability incomplete — this instance claims ZERO outbound jobs (webhook processing and recovery remain active)",
			"missingConfiguration", d.service.Capabilities().MissingConfiguration)
		return
	}
	d.service.log.Info("Message dispatcher started",
		"standardConcurrency", d.service.tuning.StandardConcurrency, "workerId", WorkerID())
}

// CanClaim reports whether this process may currently claim outbound work
// (eligible, not paused, not shutting down — the recovery loop's due-scan
// gate).
func (d *MessageDispatcher) CanClaim() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.deps.Eligible && d.pausedReason == "" && !d.stopping
}

// Pause stops NEW claims immediately (worker-wide provider failure).
// In-flight executions finish; preserved jobs stay pending; the recovery
// due-scan is gated off until resume/restart.
func (d *MessageDispatcher) Pause(reason string) {
	d.mu.Lock()
	if d.pausedReason == reason {
		d.mu.Unlock()
		return
	}
	previous := d.pausedReason
	d.pausedReason = reason
	d.mu.Unlock()
	d.service.log.Error("Message dispatcher PAUSED — definitive worker-wide failure; new outbound claims stopped (fix configuration and restart, or run a successful integration health sync)",
		"pausedReason", reason, "previousPause", previous)
}

// Resume: explicit successful health verification resumes claiming.
func (d *MessageDispatcher) Resume() bool {
	d.mu.Lock()
	if d.pausedReason == "" {
		d.mu.Unlock()
		return false
	}
	reason := d.pausedReason
	d.pausedReason = ""
	d.mu.Unlock()
	d.service.log.Info("Message dispatcher RESUMED — successful integration health verification", "resumedFrom", reason)
	go d.drainQueue()
	return true
}

// IsPaused reports the pause state.
func (d *MessageDispatcher) IsPaused() bool {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.pausedReason != ""
}

// PausedFor reports the pause reason.
func (d *MessageDispatcher) PausedFor() string {
	d.mu.Lock()
	defer d.mu.Unlock()
	return d.pausedReason
}

// IsEligible reports the frozen eligibility.
func (d *MessageDispatcher) IsEligible() bool { return d.deps.Eligible }

// Signal reports a job became ready (LISTEN notification, local commit,
// recovery discovery). Duplicate signals are harmless — the atomic claim
// arbitrates. Never fails the caller.
func (d *MessageDispatcher) Signal(sig signal) {
	d.mu.Lock()
	if d.stopping || !d.deps.Eligible || d.pausedReason != "" {
		d.mu.Unlock()
		return
	}
	if d.lane.inflight[sig.ID] || d.lane.queuedSet[sig.ID] {
		d.mu.Unlock()
		return // dedup
	}
	if len(d.lane.inflight) >= d.concurrencyLocked() {
		if len(d.lane.queuedSet) >= signalQueueLimit {
			d.mu.Unlock()
			return // recovery re-discovers it
		}
		d.lane.queued = append(d.lane.queued, sig.ID)
		d.lane.queuedSet[sig.ID] = true
		d.mu.Unlock()
		return
	}
	d.mu.Unlock()
	go d.launch(sig.ID, time.Now())
}

// Stop gracefully shuts down: stop launching; wait bounded (≤8s) for
// in-flight work.
func (d *MessageDispatcher) Stop() {
	d.mu.Lock()
	if d.stopping {
		d.mu.Unlock()
		return
	}
	d.stopping = true
	idle := len(d.lane.inflight) == 0
	d.mu.Unlock()
	if idle {
		d.stopOnce.Do(func() { close(d.stopDone) })
	}
	d.service.log.Info("Message dispatcher stopping — bounded wait for in-flight executions")
	select {
	case <-d.stopDone:
	case <-time.After(8 * time.Second):
	}
	d.service.log.Info("Message dispatcher stopped")
}

// launch claims exactly one due job by id and executes it on a free slot.
func (d *MessageDispatcher) launch(jobID string, signalled time.Time) {
	job, err := d.deps.ClaimExactJob(jobID)
	if err != nil {
		d.service.log.Error("Exact job claim failed", "jobId", jobID, "cause", err.Error())
		return
	}
	if job == nil {
		return // another instance claimed it / not pending+due anymore
	}

	d.mu.Lock()
	d.lane.inflight[job.ID] = true
	d.mu.Unlock()

	signalToClaimMs := time.Since(signalled).Milliseconds()
	// One job's failure never blocks the lane.
	func() {
		defer func() {
			if rec := recover(); rec != nil {
				d.service.log.Error("Message job execution panic", "jobId", job.ID, "panic", rec)
			}
		}()
		d.deps.RunClaimedJob(job, LaneStandard, signalToClaimMs)
	}()

	d.mu.Lock()
	delete(d.lane.inflight, job.ID)
	stopping := d.stopping
	d.mu.Unlock()
	d.drainQueue()
	if stopping {
		d.maybeResolveStop()
	}
}

// drainQueue moves queued signals onto freed slots (only while claimable).
func (d *MessageDispatcher) drainQueue() {
	for {
		d.mu.Lock()
		if d.stopping || d.pausedReason != "" || !d.deps.Eligible {
			d.mu.Unlock()
			return
		}
		if len(d.lane.inflight) >= d.concurrencyLocked() || len(d.lane.queued) == 0 {
			d.mu.Unlock()
			return
		}
		next := d.lane.queued[0]
		d.lane.queued = d.lane.queued[1:]
		delete(d.lane.queuedSet, next)
		d.mu.Unlock()
		go d.launch(next, time.Now())
	}
}

func (d *MessageDispatcher) maybeResolveStop() {
	d.mu.Lock()
	idle := len(d.lane.inflight) == 0
	d.mu.Unlock()
	if idle {
		d.stopOnce.Do(func() { close(d.stopDone) })
	}
}

// concurrencyLocked resolves the lane concurrency (≥1).
func (d *MessageDispatcher) concurrencyLocked() int {
	c := d.service.tuning.StandardConcurrency
	if c < 1 {
		c = 1
	}
	return c
}

// ─── The process's ONE dispatcher (wired by the runtime) ────────────────────

var (
	dispatcherMu     sync.RWMutex
	activeDispatcher *MessageDispatcher
)

// SetDispatcher wires the singleton dispatcher (explicit lifecycle; nil
// when this process is not eligible for outbound work).
func SetDispatcher(dispatcher *MessageDispatcher) {
	dispatcherMu.Lock()
	defer dispatcherMu.Unlock()
	activeDispatcher = dispatcher
}

// GetDispatcher returns the wired dispatcher (nil when unwired).
func GetDispatcher() *MessageDispatcher {
	dispatcherMu.RLock()
	defer dispatcherMu.RUnlock()
	return activeDispatcher
}

// signalJobReady wakes the dispatcher for a just-committed ready job. Safe
// to call from anywhere: never fails the operation that created the job
// (the LISTEN notification + recovery loop are the fallbacks — a local
// signal only removes the notification round-trip latency).
func signalJobReady(s *Service, sig signal) {
	defer func() {
		_ = recover() // A failed wake-up must never fail the caller.
	}()
	if d := GetDispatcher(); d != nil {
		d.Signal(sig)
	}
}
