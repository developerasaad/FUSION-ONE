// Copyright (c) 2026 developerasaad
// All rights reserved.

// The message job executor — the ONE execution implementation for every
// trigger path. There is no second send pipeline. Ported from
// core/executor.ts.
//
// Execution sequence (business document jobs):
//  1. crash-recovery inspection (in-flight provider attempts → ambiguous)
//  2. CHEAP PRECONDITIONS: template contract + registry approval for the
//     job's candidate template keys — BEFORE any document work (a blocked
//     template never costs a PDF composition; mandate §29)
//  3. compose from CURRENT authoritative state (composer — recipient and
//     business applicability validated from the same consolidated
//     snapshot; no extra round trips)
//  4. resolve the APPROVED template for the key actually selected
//     (registry; missing → safe failure)
//  5. Meta media upload → media id
//  6. create + commit the delivery attempt ATOMICALLY in the durable
//     `submitting` state (duplicate-send safety; no transaction held
//     across the Meta call)
//  7. FINAL pre-submission revalidation (race safety) — cancel/recompose
//  8. THE Meta /messages call (the single transport call)
//  9. outcome mapping: wamid → awaiting_delivery; definite rejection →
//     central classification; pre-transmission failure → retry; anything
//     unprovable → ambiguous (never auto-retried)
//
// payment_details jobs compose from CURRENT payment settings + party
// resolution + outstanding dues and send ONE free-form image message (QR
// by link + compact caption) inside the customer-service window, with the
// same delivery-attempt safety.
package messages

import (
	"context"
	"fmt"
	"sync"
	"time"

	"fusionone.com/server/internal/integrations/meta"

	"fusionone.com/server/internal/domain/alerts"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ExecutionOutcomeKind discriminates one execution's outcome.
type ExecutionOutcomeKind string

const (
	OutcomeSubmitted ExecutionOutcomeKind = "submitted"
	OutcomeSuccess   ExecutionOutcomeKind = "success"
	OutcomeRetry     ExecutionOutcomeKind = "retry"
	OutcomeFail      ExecutionOutcomeKind = "fail"
	OutcomeCancel    ExecutionOutcomeKind = "cancel"
	OutcomeAmbiguous ExecutionOutcomeKind = "ambiguous"
	OutcomeRelease   ExecutionOutcomeKind = "release"
)

// executionError is the structured error carried on failure outcomes.
type executionError struct {
	Category string
	Code     string
	Message  string
}

// executionOutcome is one execution's result.
type executionOutcome struct {
	Outcome    ExecutionOutcomeKind
	DeliveryID string
	Wamid      string
	Reason     string // cancel reason
	Error      *executionError
}

// TERMINAL_CATEGORIES: the JOB ITSELF is permanently unsendable. The
// worker keeps processing other jobs.
var terminalCategories = map[string]bool{
	"recipient_permanent":           true,
	"template_configuration":        true,
	"invalid_request":               true,
	"business_data":                 true,
	"service_window_expired":        true,
	"payment_details_configuration": true,
}

// WORKER_WIDE_CATEGORIES: the message is fine, but THIS WORKER cannot send
// anything right now. Such jobs are PRESERVED (released back to pending
// without consuming the attempt budget) and the dispatcher pauses new
// claims.
var workerWideCategories = map[string]bool{
	"authentication":        true,
	"account_configuration": true,
	"not_configured":        true,
}

// maxRecompositions bounds recomposition attempts when the pre-submit
// guard detects a mutable-state change (bounded, never an infinite loop).
const maxRecompositions = 2

// qrSignedURLTTLSeconds is the signed-URL lifetime for the Meta
// image-by-link send: Meta fetches the image when processing the send
// request; 24h is a generous margin. The URL is transient — never
// persisted, never logged.
const qrSignedURLTTLSeconds = 24 * 60 * 60

// ─── Phase timings (one structured line per execution) ──────────────────────

type phaseTimings struct {
	start time.Time
	last  time.Time
	mu    sync.Mutex
	marks []struct {
		name string
		ms   int64
	}
}

func newPhaseTimings() *phaseTimings {
	now := time.Now()
	return &phaseTimings{start: now, last: now}
}

func (p *phaseTimings) mark(name string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	now := time.Now()
	p.marks = append(p.marks, struct {
		name string
		ms   int64
	}{name, now.Sub(p.last).Milliseconds()})
	p.last = now
}

func (p *phaseTimings) snapshot() map[string]int64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := map[string]int64{}
	for _, m := range p.marks {
		out[m.name] = m.ms
	}
	out["totalMs"] = time.Since(p.start).Milliseconds()
	return out
}

// ExecuteMessageJob executes one claimed job end-to-end (composition →
// Meta → outcome), logging one phases line per execution (pure timings —
// no payloads, no message content).
func (s *Service) ExecuteMessageJob(job *MessageJobRow) (executionOutcome, error) {
	timings := newPhaseTimings()
	s.log.Info("Message job execution starting",
		"jobId", job.ID, "jobType", job.JobType, "trigger", job.TriggerSource,
		"attempt", job.Attempts, "maxAttempts", job.MaxAttempts, "workerId", WorkerID())

	outcome, err := s.executeDispatch(job, timings)
	// One structured phases line per execution (also on failure paths).
	s.log.Info("Message job execution phases",
		"jobId", job.ID, "jobType", job.JobType, "trigger", job.TriggerSource,
		"workerId", WorkerID(), "phases", timings.snapshot())
	return outcome, err
}

func (s *Service) executeDispatch(job *MessageJobRow, timings *phaseTimings) (executionOutcome, error) {
	// 1. Crash-recovery inspection: a surviving in-flight provider attempt
	//    means a previous process may have crossed the Meta boundary — the
	//    job must NOT blindly resend.
	inFlight, err := s.hasInFlightProviderAttempt(context.Background(), job.ID)
	if err != nil {
		return executionOutcome{}, err
	}
	timings.mark("recoveryInspectionMs")
	if inFlight != nil {
		s.log.Warn("Job re-execution blocked by in-flight provider attempt — ambiguous",
			"jobId", job.ID, "deliveryId", inFlight.ID, "deliveryStatus", inFlight.Status)
		return executionOutcome{
			Outcome:    OutcomeAmbiguous,
			DeliveryID: inFlight.ID,
			Error: &executionError{
				Category: "ambiguous",
				Code:     "in_flight_attempt",
				Message:  "A previous delivery attempt for this job may already have reached Meta (crash before wamid persisted). Retry explicitly if a duplicate is acceptable.",
			},
		}, nil
	}

	if !s.sender.IsConfigured() {
		// RUNTIME INVARIANT VIOLATION: the dispatcher admitted this job
		// while the process lacks SEND capability. This is NOT an ordinary
		// business failure — the job is RELEASED back to pending (without
		// consuming the attempt budget) and the claim boundary pauses the
		// dispatcher so no sibling jobs are consumed by the same broken
		// invariant.
		return executionOutcome{
			Outcome: OutcomeRelease,
			Error: &executionError{
				Category: "runtime_invariant",
				Code:     "META_NOT_CONFIGURED",
				Message:  "Runtime invariant violation: this worker claimed an outbound job without Meta SEND configuration. The job was preserved; outbound claiming is paused on this instance.",
			},
		}, nil
	}

	switch job.JobType {
	case JobTypeInvoiceSend:
		invoiceType := "proforma"
		invoiceID := ""
		switch {
		case job.SaleID != nil:
			invoiceType, invoiceID = "sale", *job.SaleID
		case job.PurchaseID != nil:
			invoiceType, invoiceID = "purchase", *job.PurchaseID
		case job.ProformaID != nil:
			invoiceType, invoiceID = "proforma", *job.ProformaID
		}
		return s.executeBusinessDocumentJob(job, func() (composedMessage, error) {
			return s.composeInvoiceMessage(context.Background(), invoiceType, invoiceID)
		}, timings)
	case JobTypeReminder:
		saleID := ""
		if job.SaleID != nil {
			saleID = *job.SaleID
		}
		return s.executeBusinessDocumentJob(job, func() (composedMessage, error) {
			return s.composeReminderMessage(context.Background(), saleID)
		}, timings)
	case JobTypeReceipt:
		paymentID := ""
		direction := "out"
		if job.PaymentInID != nil {
			paymentID, direction = *job.PaymentInID, "in"
		} else if job.PaymentOutID != nil {
			paymentID = *job.PaymentOutID
		}
		return s.executeBusinessDocumentJob(job, func() (composedMessage, error) {
			return s.composeReceiptMessage(context.Background(), paymentID, direction)
		}, timings)
	case JobTypeStatement:
		invoiceID := ""
		direction := "out"
		if job.SaleID != nil {
			invoiceID, direction = *job.SaleID, "in"
		} else if job.PurchaseID != nil {
			invoiceID = *job.PurchaseID
		}
		return s.executeBusinessDocumentJob(job, func() (composedMessage, error) {
			return s.composeStatementMessage(context.Background(), invoiceID, direction)
		}, timings)
	case JobTypePaymentDetails:
		recipient := ""
		if job.RecipientWaID != nil {
			recipient = *job.RecipientWaID
		}
		return s.executePaymentDetailsJob(job, recipient, timings)
	default:
		return executionOutcome{
			Outcome: OutcomeFail,
			Error:   &executionError{Category: "business_data", Code: "UNKNOWN_JOB_TYPE", Message: "unknown job type: " + job.JobType},
		}, nil
	}
}

// ─── Business document jobs (invoice / reminder / receipt / statement) ──────

// candidateTemplateKeys returns every logical template key a job could
// possibly compose under, from the job row alone (no business reads): the
// sale family has two variants (the Pay-Now button) whose selection needs
// CURRENT business state, so both remain candidates for the pre-compose
// gate; every other job type's key is deterministic.
func candidateTemplateKeys(job *MessageJobRow) []string {
	switch job.JobType {
	case JobTypeInvoiceSend:
		switch {
		case job.SaleID != nil:
			return []string{KeySaleInvoice, KeySaleInvoicePayable}
		case job.PurchaseID != nil:
			return []string{KeyPurchaseBill}
		default:
			return []string{KeyProformaQuotation}
		}
	case JobTypeReminder:
		return []string{KeyPaymentReminder, KeyPaymentReminderPayable}
	case JobTypeReceipt:
		if job.PaymentInID != nil {
			return []string{KeyPaymentReceived}
		}
		return []string{KeyPaymentSent}
	case JobTypeStatement:
		if job.SaleID != nil {
			return []string{KeyPaymentStatementIn}
		}
		return []string{KeyPaymentStatementOut}
	}
	return nil
}

// validateTemplateContract enforces the cheap provider-INDEPENDENT
// precondition before any expensive document composition: every candidate
// logical key must exist in the canonical application manifest (a
// compile-time contract violation otherwise — this can never depend on
// Meta's remote state, mandate §39: no preflight, Meta's own send
// response is the authority on template availability).
func validateTemplateContract(job *MessageJobRow) error {
	for _, key := range candidateTemplateKeys(job) {
		if _, ok := TemplateManifest[key]; !ok {
			return fmt.Errorf("template contract violation: logical key %q is not in the canonical manifest", key)
		}
	}
	return nil
}

func (s *Service) executeBusinessDocumentJob(job *MessageJobRow, compose func() (composedMessage, error), timings *phaseTimings) (executionOutcome, error) {
	// 2. CHEAP PRECONDITIONS FIRST: the application's template CONTRACT
	// (canonical manifest membership — a pure in-memory check) is
	// validated BEFORE any document work. Meta's own response to the send
	// is the authority on template availability (mandate §39 — no remote
	// preflight, no local approval mirror): a missing/unapproved template
	// surfaces as a terminal template_configuration failure classified
	// from Meta's answer. The recipient and business applicability are
	// validated inside the composition (their facts come from the same
	// consolidated snapshot — no extra round trips on the happy path), and
	// the FINAL pre-submission revalidation below remains the
	// authoritative race safety net.
	if err := validateTemplateContract(job); err != nil {
		timings.mark("templatePrecheckFailedMs")
		return executionOutcome{
			Outcome: OutcomeFail,
			Error: &executionError{
				Category: "template_configuration",
				Code:     "WHATSAPP_TEMPLATE_MISSING",
				Message:  "The message template contract is misconfigured for this message type.",
			},
		}, nil
	}
	timings.mark("templatePrecheckMs")

	// 3-4. Compose from CURRENT state (bounded recomposition on race):
	// state load/validate + business PDF generation.
	composed, err := compose()
	if err != nil {
		timings.mark("composeFailedMs")
		return mapCompositionError(err), nil
	}
	timings.mark("composeStatePdfMs")

	// 5. The canonical template contract for the key actually selected
	// — the Meta name comes from the source-controlled manifest; Meta's
	// response to the send below is the authority on its availability.
	template, ok := TemplateManifest[composed.LogicalTemplateKey]
	if !ok {
		timings.mark("templateResolveFailedMs")
		return executionOutcome{
			Outcome: OutcomeFail,
			Error: &executionError{
				Category: "template_configuration",
				Code:     "WHATSAPP_TEMPLATE_MISSING",
				Message:  "The template " + composed.LogicalTemplateKey + " is not in the canonical manifest.",
			},
		}, nil
	}
	timings.mark("templateResolveMs")

	// 5. Meta media upload.
	upload := s.sender.UploadDocument(context.Background(), composed.Document.PDF, composed.Document.FileName)
	timings.mark("mediaUploadMs")
	if !upload.OK {
		return mapTransportFailureUpload(upload), nil
	}
	mediaID := upload.Data.ID

	// 6. Create + commit the pre-call delivery attempt ATOMICALLY in the
	// durable `submitting` state (duplicate-send safety: committed BEFORE
	// the network call; no transaction held across it).
	metaTemplateName := template.MetaTemplateName
	attempt, err := s.createDeliveryAttempt(context.Background(), job.ID, attemptInput{
		Recipient:          composed.Recipient,
		LogicalTemplateKey: &composed.LogicalTemplateKey,
		MetaTemplateName:   &metaTemplateName,
		MetaMediaID:        &mediaID,
		DocumentFilename:   &composed.Document.FileName,
	})
	if err != nil {
		return executionOutcome{}, err
	}
	timings.mark("attemptCommitMs")

	// 7. FINAL pre-submission revalidation (race safety) — ONE focused
	// fingerprint query per round.
	for round := 0; round < maxRecompositions; round++ {
		mismatch, err := s.revalidateBeforeSubmission(context.Background(), composed)
		if err != nil {
			return executionOutcome{}, err
		}
		timings.mark("finalRevalidationMs")
		if mismatch == "" {
			break
		}

		s.log.Warn("Pre-submission revalidation detected a state change",
			"jobId", job.ID, "deliveryId", attempt.ID, "round", round, "mismatch", mismatch)

		// Recompose from CURRENT state (bounded); if the new state cancels
		// eligibility entirely, cancel the job.
		recomposed, composeErr := compose()
		if composeErr != nil {
			outcome := mapCompositionError(composeErr)
			code := "REVALIDATION_FAILED"
			if outcome.Outcome == OutcomeCancel {
				code = "CANCELLED"
			}
			s.markDeliveryFailedPreSend(context.Background(), attempt.ID, code, mismatch)
			return outcome, nil
		}
		// A template switch means the old attempt's media/plan is stale —
		// mark it failed pre-send and rebuild.
		if recomposed.LogicalTemplateKey != composed.LogicalTemplateKey {
			s.markDeliveryFailedPreSend(context.Background(), attempt.ID, "RECOMPOSED",
				"template changed to "+recomposed.LogicalTemplateKey+" after revalidation")
			return s.executeBusinessDocumentJobInner(job, recomposed, timings)
		}
		composed = recomposed
	}

	// 8. THE Meta /messages call (the ONE send tail — also used by the
	// recomposition path). The quick-reply button component is supplied for
	// payable templates — Meta rejects template sends that omit it with
	// HTTP 400 / code 100 "Invalid parameter". The payload is the stable
	// machine action payload per the official quick-reply contract — never
	// the button's display text; inbound matching keys off the echoed
	// payload.
	return s.submitTemplateMessage(job, attempt, composed, template, timings)
}

// submitTemplateMessage is the ONE send tail for business-document jobs:
// the single authoritative construction of the outgoing template payload
// (header + body + the hasPayButton quick-reply component with the machine
// action payload), wamid persistence and outcome mapping. Used by both the
// first-pass and the recomposition path — the payload rule exists exactly
// once.
func (s *Service) submitTemplateMessage(job *MessageJobRow, attempt *DeliveryRow, composed composedMessage, template TemplateManifestEntry, timings *phaseTimings) (executionOutcome, error) {
	input := meta.SendTemplateInput{
		To:               composed.Recipient,
		TemplateName:     template.MetaTemplateName,
		Language:         template.Language,
		DocumentMediaID:  deref(attempt.MetaMediaID),
		DocumentFilename: composed.Document.FileName,
		BodyParameters:   composed.BodyParameters,
	}
	if template.HasPayButton {
		input.QuickReplyPayloads = []string{PayNowActionPayload}
	}
	send := s.sender.SendTemplate(context.Background(), input)
	timings.mark("messagesRequestMs")

	if send.OK {
		recorded, _, err := s.recordDeliveryWamid(context.Background(), attempt.ID, send.Data.Wamid)
		if err != nil {
			return executionOutcome{}, err
		}
		timings.mark("wamidPersistMs")
		if !recorded {
			// The wamid already belongs to another attempt — ambiguous.
			s.markDeliveryAmbiguous(context.Background(), attempt.ID, "wamid attributed to another delivery attempt")
			return ambiguousOutcome(attempt.ID, "wamid_conflict", "Meta returned a wamid already tracked by another attempt."), nil
		}
		s.log.Info("Meta accepted the message — awaiting delivery evidence",
			"jobId", job.ID, "deliveryId", attempt.ID, "wamid", send.Data.Wamid)
		return executionOutcome{Outcome: OutcomeSubmitted, DeliveryID: attempt.ID, Wamid: send.Data.Wamid}, nil
	}
	return mapSendFailure(s, attempt.ID, send), nil
}

// executeBusinessDocumentJobInner is the recomposition inner path: a fresh
// attempt for the recomposed message (the stale attempt was already marked
// failed pre-send).
func (s *Service) executeBusinessDocumentJobInner(job *MessageJobRow, composed composedMessage, timings *phaseTimings) (executionOutcome, error) {
	template, ok := TemplateManifest[composed.LogicalTemplateKey]
	if !ok {
		return executionOutcome{
			Outcome: OutcomeFail,
			Error: &executionError{
				Category: "template_configuration",
				Code:     "WHATSAPP_TEMPLATE_MISSING",
				Message:  "The template " + composed.LogicalTemplateKey + " is not in the canonical manifest.",
			},
		}, nil
	}
	upload := s.sender.UploadDocument(context.Background(), composed.Document.PDF, composed.Document.FileName)
	timings.mark("recomposedUploadMs")
	if !upload.OK {
		return mapTransportFailureUpload(upload), nil
	}
	metaTemplateName := template.MetaTemplateName
	attempt, err := s.createDeliveryAttempt(context.Background(), job.ID, attemptInput{
		Recipient:          composed.Recipient,
		LogicalTemplateKey: &composed.LogicalTemplateKey,
		MetaTemplateName:   &metaTemplateName,
		MetaMediaID:        &upload.Data.ID,
		DocumentFilename:   &composed.Document.FileName,
	})
	if err != nil {
		return executionOutcome{}, err
	}
	timings.mark("recomposedAttemptMs")

	// One final revalidation on the recomposed state.
	mismatch, err := s.revalidateBeforeSubmission(context.Background(), composed)
	if err != nil {
		return executionOutcome{}, err
	}
	if mismatch != "" {
		s.markDeliveryFailedPreSend(context.Background(), attempt.ID, "CANCELLED", mismatch)
		return executionOutcome{Outcome: OutcomeCancel, Reason: mismatch}, nil
	}
	return s.submitTemplateMessage(job, attempt, composed, template, timings)
}

// ─── Payment details jobs (ONE free-form image message in the window) ──────

func (s *Service) executePaymentDetailsJob(job *MessageJobRow, recipient string, timings *phaseTimings) (executionOutcome, error) {
	if recipient == "" {
		return executionOutcome{
			Outcome: OutcomeFail,
			Error:   &executionError{Category: "business_data", Code: "UNKNOWN_RECIPIENT", Message: "payment_details job carries no recipient"},
		}, nil
	}

	// 1. Compose from CURRENT state (settings, party resolution, dues,
	//    service window) — the job carries intent only, never a snapshot.
	composed := s.composePaymentDetailsMessage(context.Background(), recipient)
	timings.mark("composeValidateMs")

	if !composed.OK {
		switch composed.Reason {
		case "not_configured":
			// Capability-local configuration failure — the JOB fails, never
			// the Meta worker (unrelated messaging continues).
			return executionOutcome{
				Outcome: OutcomeFail,
				Error: &executionError{
					Category: "payment_details_configuration",
					Code:     "PAYMENT_DETAILS_NOT_CONFIGURED",
					Message:  composed.Message,
				},
			}, nil
		case "window_closed":
			return executionOutcome{
				Outcome: OutcomeFail,
				Error: &executionError{
					Category: "service_window_expired",
					Code:     "PAYMENT_DETAILS_WINDOW_CLOSED",
					Message:  composed.Message,
				},
			}, nil
		default:
			// lookup_failed: transient read failure — never send possibly
			// misleading financial information; bounded retry.
			return executionOutcome{
				Outcome: OutcomeRetry,
				Error: &executionError{
					Category: "transient",
					Code:     "PAYMENT_DETAILS_LOOKUP_FAILED",
					Message:  composed.Message,
				},
			}, nil
		}
	}
	message := composed.Composed
	s.log.Info("Payment details message composed from current state",
		"jobId", job.ID, "workerId", WorkerID(), "recipient", recipient,
		"knownParty", message.KnownParty, "visibleInvoiceCount", message.VisibleInvoiceCount,
		"totalOutstanding", message.TotalOutstanding)

	// 2. Resolve the transient QR URL from the CURRENT stored object. A
	//    missing object is a configuration failure (terminal, never
	//    endlessly retried); storage unavailability is transient. The URL
	//    itself is never logged or persisted.
	qr := s.resolveQrUrlTransient(context.Background(), message.QrStoragePath)
	timings.mark("qrUrlMs")
	if !qr.OK {
		if qr.Missing {
			return executionOutcome{
				Outcome: OutcomeFail,
				Error: &executionError{
					Category: "payment_details_configuration",
					Code:     "QR_ASSET_MISSING",
					Message:  qr.Message,
				},
			}, nil
		}
		return executionOutcome{
			Outcome: OutcomeRetry,
			Error:   &executionError{Category: "transient", Code: "QR_URL_UNAVAILABLE", Message: qr.Message},
		}, nil
	}

	// 3. Durable `submitting` attempt committed BEFORE the network call.
	attempt, err := s.createDeliveryAttempt(context.Background(), job.ID, attemptInput{
		Recipient: recipient,
	})
	if err != nil {
		return executionOutcome{}, err
	}
	timings.mark("attemptCommitMs")

	// 4. THE Meta /messages call — ONE free-form image message (QR by link
	//    + compact caption) inside the customer-service window.
	send := s.sender.SendImageByLink(context.Background(), meta.SendImageByLinkInput{
		To:                    recipient,
		ImageLink:             qr.URL,
		Caption:               message.Caption,
		BizOpaqueCallbackData: attempt.LocalCorrelationID,
	})
	timings.mark("messagesRequestMs")

	if send.OK {
		recorded, _, err := s.recordDeliveryWamid(context.Background(), attempt.ID, send.Data.Wamid)
		if err != nil {
			return executionOutcome{}, err
		}
		timings.mark("wamidPersistMs")
		if !recorded {
			s.markDeliveryAmbiguous(context.Background(), attempt.ID, "wamid attributed to another delivery attempt")
			return ambiguousOutcome(attempt.ID, "wamid_conflict", "Meta returned a wamid already tracked by another attempt."), nil
		}
		s.log.Info("Payment details message accepted — awaiting delivery evidence",
			"jobId", job.ID, "deliveryId", attempt.ID, "wamid", send.Data.Wamid,
			"knownParty", message.KnownParty, "visibleInvoiceCount", message.VisibleInvoiceCount)
		return executionOutcome{Outcome: OutcomeSubmitted, DeliveryID: attempt.ID, Wamid: send.Data.Wamid}, nil
	}
	return mapSendFailure(s, attempt.ID, send), nil
}

// resolveQrUrlTransient resolves the QR URL with the send-time TTL.
func (s *Service) resolveQrUrlTransient(ctx context.Context, storagePath string) qrURL {
	return s.resolveQrURL(ctx, storagePath, qrSignedURLTTLSeconds)
}

// ─── Execute + persist + log (the dispatcher's run callback) ────────────────

// RunClaimedJobResult is the persisted outcome summary.
type RunClaimedJobResult struct {
	Outcome    ExecutionOutcomeKind
	Status     string
	Error      *executionError
	DeliveryID string
	Wamid      string
}

// RunClaimedJob executes + persists one claimed job's outcome — the
// dispatcher's run callback and the OWNING BOUNDARY for worker-wide failure
// handling: a 'release' outcome (runtime invariant or definitive
// provider-wide authentication failure) pauses the dispatcher's NEW claims
// on this process while the job itself returns safely to pending.
func (s *Service) RunClaimedJob(job *MessageJobRow, lane LaneName, signalToClaimMs int64) RunClaimedJobResult {
	execution, err := s.ExecuteMessageJob(job)
	if err != nil {
		s.log.Error("Message job execution error", "jobId", job.ID, "cause", err.Error())
		return RunClaimedJobResult{Outcome: execution.Outcome, Status: "superseded", Error: execution.Error}
	}
	return s.persistOutcome(job, execution, lane, signalToClaimMs)
}

func (s *Service) persistOutcome(job *MessageJobRow, execution executionOutcome, lane LaneName, signalToClaimMs int64) RunClaimedJobResult {
	// Worker-wide failure: pause NEW outbound claims immediately (in-flight
	// executions finish; the preserved job returns to pending below).
	if execution.Outcome == OutcomeRelease && execution.Error != nil {
		if paused := GetDispatcher(); paused != nil {
			paused.Pause(execution.Error.Category + ":" + execution.Error.Code + " — " + execution.Error.Message)
		}
		// Alerts (0067): a worker-wide provider failure is the
		// integration-incident signal — open (or refresh) the outage
		// condition and enqueue the administrator email (best effort:
		// the release outcome below is the owning operation).
		if alertErr := alerts.OpenIntegrationIncident(context.Background(), s.pool.Pool,
			"whatsapp", execution.Error.Category, execution.Error.Code, execution.Error.Message); alertErr != nil {
			s.log.Error("integration incident alert failed",
				"category", execution.Error.Category, "code", execution.Error.Code, "cause", alertErr.Error())
		}
	}

	// Persist the outcome through the transactional RPC.
	var errCat, errCode, errMsg *string
	if execution.Error != nil {
		c, k, m := execution.Error.Category, execution.Error.Code, execution.Error.Message
		errCat, errCode, errMsg = &c, &k, &m
	}
	updated, status, err := s.completeMessageJob(context.Background(), job.ID, string(execution.Outcome), errCat, errCode, errMsg)
	if err != nil {
		s.log.Error("Failed to persist the message job outcome", "jobId", job.ID, "cause", err.Error())
		return RunClaimedJobResult{Outcome: execution.Outcome, Status: "superseded", Error: execution.Error}
	}

	ref := jobRef(job)
	correlation := []any{
		"jobId", job.ID, "jobType", job.JobType, "trigger", job.TriggerSource,
		"workerId", WorkerID(), "lane", string(lane),
		"attempt", job.Attempts, "maxAttempts", job.MaxAttempts,
		"ref", string(ref.RefType) + ":" + ref.RefID,
	}
	if signalToClaimMs >= 0 {
		correlation = append(correlation, "signalToClaimMs", signalToClaimMs)
	}

	if !updated {
		s.log.Warn("Message job outcome could not be persisted (job moved on)",
			append(correlation, "outcome", string(execution.Outcome), "reason", "not processing anymore")...)
		return RunClaimedJobResult{Outcome: execution.Outcome, Status: "superseded", Error: execution.Error, DeliveryID: execution.DeliveryID, Wamid: execution.Wamid}
	}

	switch execution.Outcome {
	case OutcomeSubmitted:
		s.log.Info("Message job submitted — awaiting delivery evidence",
			append(correlation, "deliveryId", execution.DeliveryID, "wamid", execution.Wamid)...)
	case OutcomeSuccess:
		s.log.Info("Message job succeeded", correlation...)
	case OutcomeRetry:
		s.log.Warn("Message job failed — retry scheduled", append(correlation, "error", execution.Error.Message)...)
	case OutcomeCancel:
		s.log.Info("Message job cancelled — business operation no longer applies",
			append(correlation, "reason", execution.Reason)...)
	case OutcomeAmbiguous:
		s.log.Warn("Message job AMBIGUOUS — submission may have crossed the Meta boundary; no automatic retry",
			append(correlation, "deliveryId", execution.DeliveryID, "error", execution.Error.Message)...)
	case OutcomeRelease:
		s.log.Error("Message job PRESERVED — worker-wide failure (runtime invariant or provider-wide auth); outbound claims paused on this instance",
			append(correlation, "error", execution.Error.Message)...)
	default:
		s.log.Error("Message job failed terminally", append(correlation, "error", derefErrText(execution.Error))...)
	}

	return RunClaimedJobResult{
		Outcome:    execution.Outcome,
		Status:     status,
		Error:      execution.Error,
		DeliveryID: execution.DeliveryID,
		Wamid:      execution.Wamid,
	}
}

func derefErrText(e *executionError) string {
	if e == nil {
		return ""
	}
	return e.Message
}

// ─── Outcome mapping helpers ────────────────────────────────────────────────

// mapCompositionError maps a composition failure to an outcome.
func mapCompositionError(err error) executionOutcome {
	if appErr := apperrors.As(err); appErr != nil {
		cancelCodes := map[string]bool{
			"INVOICE_NOT_FOUND":     true,
			"PAYMENT_NOT_FOUND":     true,
			"REMINDER_NOT_ELIGIBLE": true,
		}
		if cancelCodes[appErr.Code] {
			return executionOutcome{Outcome: OutcomeCancel, Reason: appErr.Message}
		}
		return executionOutcome{
			Outcome: OutcomeFail,
			Error:   &executionError{Category: "business_data", Code: appErr.Code, Message: appErr.Message},
		}
	}
	return executionOutcome{
		Outcome: OutcomeFail,
		Error:   &executionError{Category: "business_data", Code: "COMPOSITION_FAILED", Message: err.Error()},
	}
}

// sendFailureKind is the transport failure view used by mapSendFailure.
type sendFailureKind struct {
	kind       string // not_configured | meta_rejection | network_pre_transmission | network_ambiguous
	classified *meta.ClassifiedError
	message    string
}

// mapSendFailure maps a failed /messages call onto the outcome + delivery
// row evidence.
func mapSendFailure(s *Service, attemptID string, failure any) executionOutcome {
	sf := asSendFailure(failure)
	if sf.kind == "meta_rejection" {
		// One operator-readable line that preserves Meta's validation
		// diagnostics on the delivery row and the job error.
		formatted := meta.FormatClassifiedError(*sf.classified)
		s.markDeliveryMetaRejection(context.Background(), attemptID, sf.classified.Code, "", formatted)
		execErr := &executionError{
			Category: string(sf.classified.Category),
			Code:     sf.classified.Code,
			Message:  formatted,
		}
		// Central classification → action.
		if workerWideCategories[string(sf.classified.Category)] {
			// Definitive provider-wide authentication/account failure: THIS
			// job is not at fault — preserve it and let the claim boundary
			// pause the dispatcher.
			return executionOutcome{Outcome: OutcomeRelease, Error: execErr}
		}
		if terminalCategories[string(sf.classified.Category)] {
			return executionOutcome{Outcome: OutcomeFail, Error: execErr}
		}
		return executionOutcome{Outcome: OutcomeRetry, Error: execErr}
	}

	if sf.kind == "not_configured" {
		// Runtime invariant violation: an eligible dispatcher somehow
		// reached an executor without SEND configuration. Preserve the
		// intent; the claim boundary pauses the dispatcher.
		s.markDeliveryFailedPreSend(context.Background(), attemptID, "META_NOT_CONFIGURED",
			"Runtime invariant violation: the worker lost Meta SEND configuration.")
		return executionOutcome{
			Outcome: OutcomeRelease,
			Error: &executionError{
				Category: "runtime_invariant",
				Code:     "META_NOT_CONFIGURED",
				Message:  "Runtime invariant violation: this worker claimed an outbound job without Meta SEND configuration. The job was preserved; outbound claiming is paused on this instance.",
			},
		}
	}

	if sf.kind == "network_pre_transmission" {
		// Provably never sent — safe retry (a fresh attempt happens on the
		// next execution; this attempt records the abandoned submission).
		s.markDeliveryFailedPreSend(context.Background(), attemptID, "NETWORK_PRE_TRANSMISSION", sf.message)
		return executionOutcome{
			Outcome: OutcomeRetry,
			Error:   &executionError{Category: "transient", Code: "NETWORK_PRE_TRANSMISSION", Message: sf.message},
		}
	}

	// Ambiguous: the request MAY have crossed the Meta boundary. NO
	// automatic retry — a later correlated webhook can reconcile.
	s.markDeliveryAmbiguous(context.Background(), attemptID, sf.message)
	return ambiguousOutcome(attemptID, "NETWORK_AMBIGUOUS", sf.message)
}

// asSendFailure adapts a meta result into the failure view.
func asSendFailure(failure any) sendFailureKind {
	switch r := failure.(type) {
	case meta.Result[meta.SendResult]:
		switch r.Kind {
		case meta.FailureMetaRejection:
			return sendFailureKind{kind: "meta_rejection", classified: r.Classified}
		case meta.FailureNotConfigured:
			return sendFailureKind{kind: "not_configured"}
		case meta.FailureNetworkPreTransmit:
			return sendFailureKind{kind: "network_pre_transmission", message: r.Message}
		default:
			return sendFailureKind{kind: "network_ambiguous", message: r.Message}
		}
	}
	return sendFailureKind{kind: "network_ambiguous", message: "unprovable transport outcome"}
}

// mapTransportFailureUpload maps a failed media upload onto the outcome
// (no attempt exists yet).
func mapTransportFailureUpload(upload meta.Result[struct{ ID string }]) executionOutcome {
	switch upload.Kind {
	case meta.FailureMetaRejection:
		classified := upload.Classified
		formatted := meta.FormatClassifiedError(*classified)
		execErr := &executionError{Category: string(classified.Category), Code: classified.Code, Message: formatted}
		if workerWideCategories[string(classified.Category)] {
			// Worker-wide provider failure on a media upload: preserve the
			// job; the claim boundary pauses the dispatcher.
			return executionOutcome{Outcome: OutcomeRelease, Error: execErr}
		}
		if terminalCategories[string(classified.Category)] {
			return executionOutcome{Outcome: OutcomeFail, Error: execErr}
		}
		return executionOutcome{Outcome: OutcomeRetry, Error: execErr}
	case meta.FailureNetworkPreTransmit:
		return executionOutcome{
			Outcome: OutcomeRetry,
			Error:   &executionError{Category: "transient", Code: "NETWORK_PRE_TRANSMISSION", Message: upload.Message},
		}
	default:
		if upload.Kind == meta.FailureNotConfigured {
			return executionOutcome{
				Outcome: OutcomeRelease,
				Error: &executionError{
					Category: "runtime_invariant",
					Code:     "META_NOT_CONFIGURED",
					Message:  "Runtime invariant violation: this worker claimed an outbound job without Meta SEND configuration. The job was preserved; outbound claiming is paused on this instance.",
				},
			}
		}
		return ambiguousOutcome("", "NETWORK_AMBIGUOUS", orDefault(upload.Message, "unprovable transport outcome"))
	}
}

func ambiguousOutcome(deliveryID, code, message string) executionOutcome {
	out := executionOutcome{
		Outcome: OutcomeAmbiguous,
		Error:   &executionError{Category: "ambiguous", Code: code, Message: message},
	}
	if deliveryID != "" {
		out.DeliveryID = deliveryID
	}
	return out
}

func deref(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}
