// Copyright (c) 2026 developerasaad
// All rights reserved.

// The Message System runtime facade — ONE cohesive runtime owned by the
// server process: the dispatcher, the job-ready LISTEN connection, the
// webhook processor, and the periodic recovery loop. A modular monolith:
// no internal HTTP, no second queue. Ported from runtime.ts, adapted to
// the Go server's always-available database boundary (the DB is required
// for the whole server; messaging never has a separate connection).
//
// CAPABILITY-AWARE STARTUP:
//
//	SEND capability VALID   → additionally the Dispatcher (the outbound
//	                          gatekeeper), the LISTEN wake-up path, and the
//	                          immediate startup due-work reconciliation.
//	SEND capability ABSENT  → NO dispatcher, NO LISTEN, NO outbound due
//	                          scan: this instance claims ZERO outbound
//	                          jobs and the exact missing variable NAMES are
//	                          logged and reported (status stays truthful).
//	Webhook processing + recovery ALWAYS run (inbound provider events must
//	keep processing even while outbound sending is unavailable); the
//	template registry rows + the integration telemetry singleton are
//	ensured idempotently (non-fatal).
package messages

import (
	"context"
	"sync/atomic"
)

// RuntimeFacts is the safe factual runtime status (facts, never inferred
// state) consumed by /api/status.
type RuntimeFacts struct {
	WorkerID                string  `json:"workerId"`
	OutboundWorkerEnabled   bool    `json:"outboundWorkerEnabled"`
	ProviderAuthPaused      bool    `json:"providerAuthPaused"`
	PausedReason            *string `json:"pausedReason"`
	DispatcherRunning       bool    `json:"dispatcherRunning"`
	ListenerConnected       bool    `json:"listenerConnected"`
	SchedulerRunning        bool    `json:"schedulerRunning"`
	RecoveryRunning         bool    `json:"recoveryRunning"`
	WebhookProcessorRunning bool    `json:"webhookProcessorRunning"`
	SendConfigured          bool    `json:"sendConfigured"`
	WebhookConfigured       bool    `json:"webhookConfigured"`
	MessageDbConfigured     bool    `json:"messageDbConfigured"`
	MessageDbReachable      *bool   `json:"messageDbReachable"`
	Note                    string  `json:"note,omitempty"`
}

// Runtime wires the messaging runtime components.
type Runtime struct {
	service *Service
	dsn     string // LISTEN connection DSN (same database as the pool)

	started     atomic.Bool
	dbReachable atomic.Bool

	dispatcher *MessageDispatcher
	listener   *JobReadyListener
	recovery   *RecoveryLoop
	processor  *WebhookProcessor
}

// NewRuntime creates the runtime facade.
func NewRuntime(service *Service, listenDSN string) *Runtime {
	return &Runtime{service: service, dsn: listenDSN}
}

// Start boots the runtime (idempotent).
func (rt *Runtime) Start(ctx context.Context) {
	if !rt.started.CompareAndSwap(false, true) {
		return
	}
	s := rt.service

	// The DB probe (fail-closed identity log; the pool already verified
	// connectivity at boot — this records the boundary for operators).
	if err := s.pool.Ping(ctx); err != nil {
		rt.dbReachable.Store(false)
		s.log.Error("Message DB boundary NOT reachable — messaging will fail until the database answers", "cause", err.Error())
	} else {
		rt.dbReachable.Store(true)
		s.log.Info("Message DB boundary reachable")
	}

	// The webhook processor (exact event dispatch + real lease) — inbound
	// processing is INDEPENDENT of outbound SEND eligibility.
	rt.processor = NewWebhookProcessor(s)
	SetWebhookProcessor(rt.processor)

	// The recovery loop (expired claims + webhook recovery + stale
	// awaiting + retention + due-job discovery when outbound-eligible).
	// Its due-scan self-gates on dispatcher claimability, so starting it
	// unconditionally is safe and keeps inbound reconciliation alive.
	rt.recovery = NewRecoveryLoop(s, rt.processor, s.tuning.PollInterval)

	// Outbound admission — ONLY with complete Meta SEND configuration.
	if s.sender.IsConfigured() {
		rt.dispatcher = NewMessageDispatcher(s, DispatcherDeps{
			ClaimExactJob: func(jobID string) (*MessageJobRow, error) {
				return s.claimExactJob(context.Background(), jobID)
			},
			RunClaimedJob: func(job *MessageJobRow, lane LaneName, signalToClaimMs int64) RunClaimedJobResult {
				return s.RunClaimedJob(job, lane, signalToClaimMs)
			},
			Eligible: true,
		})
		rt.dispatcher.Start()
	} else {
		s.log.Warn("Outbound worker DISABLED: Meta SEND capability incomplete — ZERO outbound claims on this instance; jobs remain pending until a configured worker starts (webhook processing and recovery stay active)",
			"missingConfiguration", s.Capabilities().MissingConfiguration)
	}
	// Publish the CURRENT truth: a configured dispatcher, or explicitly
	// none (restarts under a different configuration freeze must never
	// leave a stale singleton visible to routes/recovery).
	SetDispatcher(rt.dispatcher)

	// The LISTEN connection (transactional job-ready wake-ups) — only
	// meaningful while an outbound dispatcher exists. After every
	// reconnect, reconcile immediately (missed notifications).
	if rt.dispatcher != nil {
		events := &runtimeListenerEvents{rt: rt}
		rt.listener = NewJobReadyListener(s, events, rt.dsn)
		rt.listener.Start()
	}

	rt.recovery.Start()

	// Durable singleton state (idempotent). A failed ensure is never
	// fatal — the next boot retries, and every write path is upsert-safe.
	if err := s.ensureIntegrationSingleton(ctx); err != nil {
		s.log.Warn("Integration telemetry singleton could not be ensured at boot", "cause", err.Error())
	}

	listenerOk := rt.listener != nil
	s.log.Info("Message System runtime started",
		"workerId", WorkerID(), "listener", listenerOk,
		"outboundWorker", boolLabel(s.sender.IsConfigured()))
}

// runtimeListenerEvents adapts listener callbacks to the runtime.
type runtimeListenerEvents struct {
	rt *Runtime
}

func (e *runtimeListenerEvents) OnSignal(sig signal) {
	if d := GetDispatcher(); d != nil {
		d.Signal(sig)
	}
}

func (e *runtimeListenerEvents) OnReconnected() {
	if e.rt.recovery != nil {
		e.rt.recovery.Reconcile(context.Background())
	}
}

func boolLabel(v bool) string {
	if v {
		return "enabled"
	}
	return "disabled"
}

// Stop shuts the runtime down gracefully.
func (rt *Runtime) Stop() {
	if rt.dispatcher != nil {
		rt.dispatcher.Stop()
	}
	if rt.processor != nil {
		rt.processor.Stop()
	}
	if rt.listener != nil {
		rt.listener.Stop()
	}
	if rt.recovery != nil {
		rt.recovery.Stop()
	}
	rt.started.Store(false)
	SetDispatcher(nil)
	SetWebhookProcessor(nil)
	rt.service.log.Info("Message System runtime stopped")
}

// Facts is the centralized factual status source: independent facts,
// never inferred or hardcoded. No secrets — variable NAMES only.
func (rt *Runtime) Facts() RuntimeFacts {
	s := rt.service
	caps := s.Capabilities()
	var dispatcherClaimable bool
	var paused bool
	var pausedReason *string
	if rt.dispatcher != nil {
		dispatcherClaimable = rt.dispatcher.CanClaim()
		paused = rt.dispatcher.IsPaused()
		if reason := rt.dispatcher.PausedFor(); reason != "" {
			pausedReason = &reason
		}
	}
	reachable := rt.dbReachable.Load()
	facts := RuntimeFacts{
		WorkerID:              WorkerID(),
		OutboundWorkerEnabled: dispatcherClaimable,
		ProviderAuthPaused:    paused,
		PausedReason:          pausedReason,
		DispatcherRunning:     rt.dispatcher != nil,
		ListenerConnected:     rt.listener != nil && rt.listener.Connected(),
		// The recovery loop IS the scheduler loop (one bounded timer owning
		// both duties); the outbound scheduler duty is live only while a
		// claim-capable dispatcher exists.
		SchedulerRunning:        rt.recovery != nil && dispatcherClaimable,
		RecoveryRunning:         rt.recovery != nil,
		WebhookProcessorRunning: rt.processor != nil,
		SendConfigured:          caps.Send,
		WebhookConfigured:       caps.Webhook,
		// The Go server's database boundary is required for the whole
		// process (verified at boot); messaging shares it.
		MessageDbConfigured: true,
		MessageDbReachable:  &reachable,
	}
	if !caps.Send {
		facts.Note = "Outbound sending is unconfigured on this instance; the webhook endpoints fail closed and jobs remain pending until a configured worker starts."
	}
	return facts
}
