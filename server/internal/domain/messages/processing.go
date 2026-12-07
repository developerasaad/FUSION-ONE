// Copyright (c) 2026 developerasaad
// All rights reserved.

// Webhook processing — the runtime's asynchronous processing of the durable
// event inbox. Internal routing: status → delivery-state reducer (wamid /
// biz_opaque correlation); inbound → the payment-details request path
// (Pay Now quick reply + the narrow deterministic text commands); echo →
// acknowledged, never customer input; account/coexistence → integration
// telemetry refresh. Ported from webhook/process.ts.
//
// EXACT DISPATCH + REAL LEASE: intake signals the ids it just committed;
// the processor claims each event atomically (status guard + claim-owner
// completion) with a real claim lease. Duplicate signals are harmless; a
// crashed processor's events recover through lease expiry.
package messages

import (
	"context"
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// Webhook event processing bounds.
const (
	maxEventAttempts = 3
	eventQueueLimit  = 1024
	discoveryBatch   = 100
)

// inboxEventRow is one durable inbox row.
type inboxEventRow struct {
	ID        string
	DedupeKey string
	EventType string
	Wamid     string
	Sender    string
	Payload   map[string]any
	Status    string
	Attempts  int
}

// WebhookProcessor processes the durable inbox with exact dispatch + a
// real lease. Safe for concurrent use.
type WebhookProcessor struct {
	service *Service

	mu       sync.Mutex
	queue    []string
	queued   map[string]bool
	inflight map[string]bool
	stopping bool

	stopOnce sync.Once
	stopDone chan struct{}
}

// NewWebhookProcessor creates the processor.
func NewWebhookProcessor(service *Service) *WebhookProcessor {
	return &WebhookProcessor{
		service:  service,
		queued:   map[string]bool{},
		inflight: map[string]bool{},
		stopDone: make(chan struct{}),
	}
}

// SignalEvents signals just-committed event ids (from intake or recovery
// discovery). Duplicate signals are harmless — the atomic claim
// arbitrates.
func (p *WebhookProcessor) SignalEvents(ids []string) {
	if len(ids) == 0 {
		return
	}
	p.mu.Lock()
	if p.stopping {
		p.mu.Unlock()
		return
	}
	for _, id := range ids {
		if p.inflight[id] || p.queued[id] {
			continue
		}
		if len(p.queued) >= eventQueueLimit {
			break
		}
		p.queue = append(p.queue, id)
		p.queued[id] = true
	}
	p.mu.Unlock()
	p.pump()
}

func (p *WebhookProcessor) concurrency() int {
	c := p.service.tuning.WebhookEventConcurrency
	if c < 1 {
		c = 1
	}
	return c
}

func (p *WebhookProcessor) pump() {
	for {
		p.mu.Lock()
		if p.stopping || len(p.inflight) >= p.concurrency() || len(p.queue) == 0 {
			p.mu.Unlock()
			return
		}
		next := p.queue[0]
		p.queue = p.queue[1:]
		delete(p.queued, next)
		p.mu.Unlock()
		go p.launch(next)
	}
}

// launch claims EXACTLY one event and processes it.
func (p *WebhookProcessor) launch(eventID string) {
	s := p.service
	leaseSeconds := int(s.tuning.WebhookEventLease.Seconds())
	if leaseSeconds < 5 {
		leaseSeconds = 5
	}

	event, err := s.claimWebhookEvent(context.Background(), eventID, leaseSeconds)
	if err != nil {
		s.log.Error("Webhook event claim failed", "eventId", eventID, "cause", err.Error())
		p.afterLaunch(nil)
		return
	}
	if event == nil {
		p.afterLaunch(nil) // another instance claimed it / already processed
		return
	}
	p.mu.Lock()
	p.inflight[event.ID] = true
	p.mu.Unlock()

	processErr := processOneEvent(s, event)
	if processErr == nil {
		completeErr := s.completeWebhookEvent(context.Background(), event.ID)
		if completeErr != nil {
			s.log.Warn("Failed to mark webhook event processed", "eventId", event.ID, "cause", completeErr.Error())
		}
	} else {
		s.failWebhookEvent(context.Background(), event, processErr)
	}
	p.afterLaunch(event)
}

// afterLaunch clears the in-flight slot and pumps the queue.
func (p *WebhookProcessor) afterLaunch(event *inboxEventRow) {
	var id string
	if event != nil {
		id = event.ID
	}
	p.mu.Lock()
	if id != "" {
		delete(p.inflight, id)
	}
	done := false
	if p.stopping && len(p.inflight) == 0 {
		done = true
	}
	p.mu.Unlock()
	if done {
		p.stopOnce.Do(func() { close(p.stopDone) })
	}
	p.pump()
}

// Stop gracefully waits (bounded ≤8s) for in-flight events.
func (p *WebhookProcessor) Stop() {
	p.mu.Lock()
	if p.stopping {
		p.mu.Unlock()
		return
	}
	p.stopping = true
	idle := len(p.inflight) == 0
	p.mu.Unlock()
	if idle {
		p.stopOnce.Do(func() { close(p.stopDone) })
		return
	}
	p.service.log.Info("Webhook processor stopping — bounded wait for in-flight events")
	select {
	case <-p.stopDone:
	case <-time.After(8 * time.Second):
	}
	p.service.log.Info("Webhook processor stopped")
}

// claimWebhookEvent claims one event atomically (status guard).
func (s *Service) claimWebhookEvent(ctx context.Context, eventID string, leaseSeconds int) (*inboxEventRow, error) {
	row := s.pool.QueryRow(ctx, `
		UPDATE public.message_webhook_events
		SET status = 'processing', claimed_by = $1, claimed_at = now(),
		    claim_expires_at = now() + make_interval(secs => $2::int)
		WHERE id = $3 AND status = 'received' AND attempts < $4
		RETURNING id::text, dedupe_key, event_type,
		          COALESCE(wamid, ''), COALESCE(sender_wa_id, ''),
		          normalized_payload::text, status, attempts`,
		WorkerID(), leaseSeconds, eventID, maxEventAttempts)
	var event inboxEventRow
	var payloadText string
	err := row.Scan(&event.ID, &event.DedupeKey, &event.EventType, &event.Wamid, &event.Sender, &payloadText, &event.Status, &event.Attempts)
	if err != nil {
		if isNoRows(err) {
			return nil, nil
		}
		return nil, err
	}
	event.Payload = decodePayloadMap(payloadText)
	return &event, nil
}

// completeWebhookEvent completes — claim-owner guarded (an expired lease
// taken over by another instance means THIS worker no longer owns the
// outcome).
func (s *Service) completeWebhookEvent(ctx context.Context, eventID string) error {
	ct, err := s.pool.Exec(ctx, `
		UPDATE public.message_webhook_events
		SET status = 'processed', processed_at = now(),
		    claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL
		WHERE id = $1 AND claimed_by = $2`, eventID, WorkerID())
	if err != nil {
		return err
	}
	if ct.RowsAffected() == 0 {
		return errNotOwner
	}
	return nil
}

var errNotOwner = &webhookClaimOwnerError{}

type webhookClaimOwnerError struct{}

func (webhookClaimOwnerError) Error() string { return "webhook event no longer owned by this worker" }

// failWebhookEvent records a failure: attempts+1 with dead-lettering at
// the bound.
func (s *Service) failWebhookEvent(ctx context.Context, event *inboxEventRow, processErr error) {
	attempts := event.Attempts + 1
	failed := attempts >= maxEventAttempts
	message := boundedText(processErr.Error(), 500)
	status := "received"
	if failed {
		status = "failed"
	}
	_, err := s.pool.Exec(ctx, `
		UPDATE public.message_webhook_events
		SET status = $2, attempts = $3, last_error = $4,
		    claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL
		WHERE id = $1 AND claimed_by = $5`,
		event.ID, status, attempts, boundedText(message+formatEventDiagnostics(processErr), 500), WorkerID())
	if err != nil {
		s.log.Warn("Failed to record webhook event failure", "eventId", event.ID, "cause", err.Error())
	}
	s.log.Warn("Webhook event processing failed",
		"eventId", event.ID, "eventType", event.EventType, "dedupeKey", event.DedupeKey,
		"attempts", attempts, "failed", failed, "cause", message)
}

// formatEventDiagnostics renders one bounded operator line for the inbox
// row's last_error from an AppError's details.
func formatEventDiagnostics(err error) string {
	detail, ok := err.(interface{ Details() map[string]string })
	if !ok {
		return ""
	}
	d := detail.Details()
	parts := []string{}
	if v, ok := d["step"]; ok {
		parts = append(parts, v)
	}
	if v, ok := d["pgCode"]; ok && v != "" {
		parts = append(parts, "pg "+v)
	}
	if v, ok := d["pgMessage"]; ok {
		parts = append(parts, boundedText(v, 200))
	}
	if v, ok := d["deliveryId"]; ok {
		parts = append(parts, "delivery "+v)
	}
	if v, ok := d["jobId"]; ok {
		parts = append(parts, "job "+v)
	}
	if v, ok := d["targetStatus"]; ok {
		parts = append(parts, "target "+v)
	}
	if len(parts) == 0 {
		return ""
	}
	return " [" + strings.Join(parts, "; ") + "]"
}

// RecoverAndDiscover resets genuinely expired processing claims back to
// received, then discovers every received-but-unprocessed event and
// signals it. Returns the ids that were recovered/discovered.
func (p *WebhookProcessor) RecoverAndDiscover(ctx context.Context) (recovered, discovered []string) {
	s := p.service
	rows, err := s.pool.Query(ctx, `
		UPDATE public.message_webhook_events
		SET status = 'received', claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL
		WHERE status = 'processing' AND claim_expires_at < now()
		RETURNING id::text`)
	if err != nil {
		s.log.Error("Webhook inbox recovery failed", "cause", err.Error())
	} else {
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err == nil {
				recovered = append(recovered, id)
			}
		}
		rows.Close()
		if len(recovered) > 0 {
			s.log.Warn("Recovered expired webhook-event processing claims", "count", len(recovered))
		}
	}

	waiting, err := s.pool.Query(ctx, `
		SELECT id::text FROM public.message_webhook_events
		WHERE status = 'received' AND attempts < $1
		ORDER BY received_at ASC
		LIMIT $2`, maxEventAttempts, discoveryBatch)
	if err != nil {
		s.log.Error("Webhook inbox discovery failed", "cause", err.Error())
		return recovered, discovered
	}
	for waiting.Next() {
		var id string
		if err := waiting.Scan(&id); err == nil {
			discovered = append(discovered, id)
		}
	}
	waiting.Close()
	p.SignalEvents(discovered)
	return recovered, discovered
}

// ─── Event routing ──────────────────────────────────────────────────────────

// processOneEvent routes one claimed event.
func processOneEvent(s *Service, event *inboxEventRow) error {
	switch event.EventType {
	case EventStatus:
		return processStatusEvent(s, event)
	case EventInboundButton:
		return processInboundButton(s, event)
	case EventInboundInteractive:
		// Interactive replies have no payment-details meaning (the old
		// payment-method chooser is gone); acknowledged and ignored.
		return nil
	case EventInboundText:
		return processInboundText(s, event)
	case EventEcho:
		// Business-App echo: acknowledged minimally, NEVER customer input,
		// never activates any payment flow.
		return nil
	case EventAccountUpdate, EventCoexistence:
		return processAccountEvent(s, event)
	default:
		return nil
	}
}

// processStatusEvent routes a status event to the delivery reducer.
func processStatusEvent(s *Service, event *inboxEventRow) error {
	status, _ := event.Payload["status"].(string)
	wamid := event.Wamid
	if status == "" || wamid == "" {
		return nil
	}
	timestamp, _ := event.Payload["timestamp"].(string)
	bizOpaque, _ := event.Payload["bizOpaqueCallbackData"].(string)

	// Defensive normalization: inbox rows persisted BEFORE the ISO fix
	// carry Meta's raw UNIX epoch-seconds strings — PostgreSQL rejects
	// those as timestamptz inputs (22008). Normalize every time; the
	// helper passes ISO strings through unchanged.
	eventTimestamp := ToISOEventTimestamp(timestamp)

	// Correlation: primary by wamid; fallback by biz_opaque callback data
	// (free-form payment responses).
	delivery, err := s.findDeliveryByWamid(context.Background(), wamid)
	if err != nil {
		return err
	}
	if delivery == nil && bizOpaque != "" {
		delivery, err = s.findDeliveryByCorrelation(context.Background(), bizOpaque)
		if err != nil {
			return err
		}
		if delivery != nil && delivery.Wamid == nil {
			// Reconcile the ambiguous attempt: the status callback proves
			// Meta accepted this exact attempt.
			if _, err := s.advanceTrackedDelivery(event, delivery, DeliveryAccepted, eventTimestamp, wamid, nil); err != nil {
				return err
			}
		}
	}
	if delivery == nil {
		// A status for a message we do not track (e.g. sent manually from
		// the Business App in coexistence). Acknowledged and dropped.
		s.log.Debug("Status webhook for an untracked message — dropped", "wamid", wamid, "status", status)
		return nil
	}

	// Map Meta statuses to the reducer's vocabulary ('played' and unknown
	// statuses: ignored).
	reducerStatus := ""
	switch status {
	case "sent":
		reducerStatus = DeliverySent
	case "delivered":
		reducerStatus = DeliveryDelivered
	case "read":
		reducerStatus = DeliveryRead
	case "failed":
		reducerStatus = DeliveryFailed
	}
	if reducerStatus == "" {
		return nil
	}

	var deliveryErr *deliveryErrorInput
	if reducerStatus == DeliveryFailed {
		if errPayload, ok := event.Payload["error"].(map[string]any); ok {
			deliveryErr = &deliveryErrorInput{}
			if code, ok := errPayload["code"].(string); ok {
				c := code
				deliveryErr.Code = &c
			}
			if title, ok := errPayload["title"].(string); ok {
				t := title
				deliveryErr.Type = &t
			}
			if msg, ok := errPayload["message"].(string); ok {
				m := msg
				deliveryErr.Message = &m
			}
		}
	}

	result, err := s.advanceTrackedDelivery(event, delivery, reducerStatus, eventTimestamp, wamid, deliveryErr)
	if err != nil {
		return err
	}
	s.log.Info("Delivery status webhook processed",
		"eventId", event.ID, "deliveryId", delivery.ID, "status", reducerStatus,
		"updated", result.Updated, "jobStatus", result.JobStatus)
	return nil
}

// advanceTrackedDelivery advances one delivery with correlation context.
func (s *Service) advanceTrackedDelivery(event *inboxEventRow, delivery *DeliveryRow, targetStatus, eventTimestamp, wamid string, deliveryErr *deliveryErrorInput) (advanceResult, error) {
	result, err := s.advanceDelivery(context.Background(), delivery.ID, targetStatus, eventTimestamp, wamid, deliveryErr)
	if err != nil {
		s.log.Error("Delivery reducer failed",
			"eventId", event.ID, "deliveryId", delivery.ID, "jobId", delivery.JobID,
			"targetStatus", targetStatus, "wamid", wamid, "cause", err.Error())
	}
	return result, err
}

// processInboundButton routes an inbound button tap.
func processInboundButton(s *Service, event *inboxEventRow) error {
	sender := event.Sender
	if sender == "" {
		return nil
	}
	buttonPayload, _ := event.Payload["buttonPayload"].(string)
	contextWamid, _ := event.Payload["contextWamid"].(string)

	// Template quick reply: the Pay Now button. Machine logic keys off the
	// PAYLOAD ONLY — never the display text. The button means "send me my
	// CURRENT payment details": the originating invoice is NOT
	// reconstructed — the CURRENT sender identity is resolved at execution
	// time (an old Pay Now button still returns current information).
	if buttonPayload == PayNowActionPayload {
		outcome, err := s.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
			RecipientPhone: sender,
			Source:         "pay_now",
			ContextWamid:   contextWamid,
		})
		if err != nil {
			return err
		}
		s.log.Info("Pay Now button webhook processed",
			"eventId", event.ID, "sender", sender, "outcome", outcome.Kind, "jobId", outcome.JobID)
	}
	// Other buttons: unrelated customer activity — ignored (no chatbot).
	return nil
}

// processInboundText routes an inbound text message.
func processInboundText(s *Service, event *inboxEventRow) error {
	sender := event.Sender
	paymentAlias, _ := event.Payload["paymentAlias"].(string)
	if sender == "" || paymentAlias == "" {
		// Random customer chat: acknowledged and discarded — no chatbot, no
		// auto-response, no storage.
		return nil
	}
	// A deterministic payment-details command — the SAME domain path as
	// Pay Now (suppressed requests are acknowledged without a reply
	// message; the suppression is recorded internally).
	outcome, err := s.requestPaymentDetails(context.Background(), PaymentDetailsRequestInput{
		RecipientPhone: sender,
		Source:         "inbound_alias",
	})
	if err != nil {
		return err
	}
	s.log.Info("Payment details command webhook processed",
		"eventId", event.ID, "sender", sender, "alias", paymentAlias, "outcome", outcome.Kind, "jobId", outcome.JobID)
	return nil
}

// processAccountEvent refreshes safe integration metadata (never secrets).
func processAccountEvent(s *Service, event *inboxEventRow) error {
	var accountStatus string
	if update, ok := event.Payload["accountUpdate"].(map[string]any); ok {
		if ev, ok := update["event"].(string); ok {
			accountStatus = ev
		}
	}
	if err := s.refreshAccountStatus(context.Background(), accountStatus); err != nil {
		return err
	}
	return nil
}

// decodePayloadMap decodes a stored normalized_payload JSON text.
func decodePayloadMap(text string) map[string]any {
	out := map[string]any{}
	if text == "" {
		return out
	}
	var parsed map[string]any
	if err := json.Unmarshal([]byte(text), &parsed); err == nil {
		return parsed
	}
	return out
}

// ─── The process's ONE webhook processor (wired by the runtime) ─────────────

var (
	processorMu            sync.RWMutex
	activeWebhookProcessor *WebhookProcessor
)

// SetWebhookProcessor wires the singleton processor (explicit lifecycle).
func SetWebhookProcessor(processor *WebhookProcessor) {
	processorMu.Lock()
	defer processorMu.Unlock()
	activeWebhookProcessor = processor
}

// GetWebhookProcessor returns the wired processor (nil when unwired — the
// recovery loop is the fallback).
func GetWebhookProcessor() *WebhookProcessor {
	processorMu.RLock()
	defer processorMu.RUnlock()
	return activeWebhookProcessor
}

// signalWebhookEvents signals just-committed event ids to the processor
// (safe no-op before the runtime wires it — the recovery loop is the
// fallback). Never fails the caller.
func signalWebhookEvents(ids []string) {
	defer func() {
		_ = recover() // Never fail the caller (intake route / recovery).
	}()
	if p := GetWebhookProcessor(); p != nil {
		p.SignalEvents(ids)
	}
}
