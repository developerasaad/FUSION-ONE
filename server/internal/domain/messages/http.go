// Copyright (c) 2026 developerasaad
// All rights reserved.

// The /api/message/* route family — ONE HTTP namespace for the entire
// Message System, ported from routes.ts onto the Go permission model:
//
//	messages.read / messages.send → any authenticated app user
//	  (the reference's RequireAppAccess);
//	messages.manage → owner-only (the reference's requireOwner).
//
// The ONLY publicly reachable endpoints (outside the session model) are
// the exact Meta webhook pair, which fail closed on unset secrets.
//
// Manual sends: authenticated backend API → create-or-reuse the durable
// intent → the transactional notify trigger + local dispatcher signal wake
// the runtime → return the job identity/state. The HTTP request NEVER
// waits for Meta delivery and NEVER calls Meta itself.
package messages

import (
	"encoding/json"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/sse"

	apperrors "fusionone.com/server/internal/platform/errors"
)

var uuidPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

func requireUUID(value string, label string) (string, error) {
	if !uuidPattern.MatchString(value) {
		return "", apperrors.RequestInvalid().WithMessage("A valid " + label + " id is required.")
	}
	return value, nil
}

// sendResponseBody is the standard manual-send response: the durable
// intent identity + state.
func sendResponseBody(job *MessageJobRow, created bool) map[string]any {
	if job == nil {
		return map[string]any{
			"success": true,
			"created": false,
			"message": "A message for this document is already in flight.",
		}
	}
	message := "A message for this document is already in flight; its current state is shown."
	if created {
		message = "Message queued for delivery."
	}
	return map[string]any{
		"success": true,
		"jobId":   job.ID,
		"status":  job.Status,
		"created": created,
		"message": message,
	}
}

// Handler serves the messaging HTTP API.
type Handler struct {
	runtime      *Runtime
	service      *Service
	permissions  map[string]func(http.HandlerFunc) http.HandlerFunc
	streams      *sse.Registry
	streamTiming jobStreamTiming
}

// NewHandler creates the messaging handler. streams is the process-wide
// SSE registry the job observation endpoint subscribes through (a private
// bounded registry is created when nil, e.g. in narrow handler tests).
func NewHandler(runtime *Runtime, service *Service, permissions map[string]func(http.HandlerFunc) http.HandlerFunc, streams *sse.Registry) *Handler {
	if streams == nil {
		streams = sse.NewRegistry(sse.DefaultMaxStreams)
	}
	return &Handler{
		runtime:      runtime,
		service:      service,
		permissions:  permissions,
		streams:      streams,
		streamTiming: defaultJobStreamTiming(),
	}
}

func (h *Handler) permission(key string, handler http.HandlerFunc) http.HandlerFunc {
	if mw, ok := h.permissions[key]; ok {
		return mw(handler)
	}
	// Fail closed: an unknown permission key is a wiring bug — refuse to
	// mount the route ungated instead of silently exposing it (the same
	// discipline the analytics router enforces).
	panic("permission middleware not wired for key: " + key)
}

// RegisterRoutes mounts the messaging endpoints. The webhook pair is
// PUBLIC (Meta calls it without a session and without an Origin header);
// every other route is permission-gated and origin-checked through wrap.
func (h *Handler) RegisterRoutes(router *httpapi.Router, wrap func(http.HandlerFunc) http.HandlerFunc) {
	// ─── PUBLIC META WEBHOOK ───────────────────────────────────────────────
	// GET — Meta verification (fail-closed 403 when unset/invalid).
	router.Handle(http.MethodGet, WebhookPath, h.webhookGet)
	// POST — signed webhook delivery: raw-body HMAC → normalize → durable
	// batched dedupe/persist → signal the exact inserted ids → 200. A
	// persistence failure answers 503 so Meta retries (never a false 200).
	router.Handle(http.MethodPost, WebhookPath, h.webhookPost)

	// ─── OVERVIEW / STATUS / SETTINGS ──────────────────────────────────────
	router.Handle(http.MethodGet, "/api/message/overview", h.permission("messages.read", h.overview))
	router.Handle(http.MethodGet, "/api/status", h.permission("messages.read", h.status))
	router.Handle(http.MethodPut, "/api/message/settings", wrap(h.permission("messages.manage", h.putSettings)))
	router.Handle(http.MethodGet, "/api/message/settings", h.permission("messages.read", h.getSettings))

	// ─── JOBS (history reads any app user; retry owner-only; cancel any app user) ──
	router.Handle(http.MethodGet, "/api/message/jobs", h.permission("messages.read", h.listJobs))
	router.Handle(http.MethodGet, "/api/message/jobs/{jobId}", h.permission("messages.read", h.getJob))
	// The manual-send observation stream (SSE) — asynchronous terminal
	// feedback for a durable job; same authorization as the job reads.
	router.Handle(http.MethodGet, "/api/message/jobs/{jobId}/stream", h.permission("messages.read", h.streamJob))
	router.Handle(http.MethodPost, "/api/message/jobs/{jobId}/retry", wrap(h.permission("messages.manage", h.retryJob)))
	router.Handle(http.MethodPost, "/api/message/jobs/{jobId}/cancel", wrap(h.permission("messages.send", h.cancelJob)))

	// ─── SEND (durable intent + transactional wake-up; never inline Meta) ──
	router.Handle(http.MethodPost, "/api/message/send/sale/{saleId}", wrap(h.permission("messages.send", h.sendSale)))
	router.Handle(http.MethodPost, "/api/message/send/purchase/{purchaseId}", wrap(h.permission("messages.send", h.sendPurchase)))
	router.Handle(http.MethodPost, "/api/message/send/proforma/{proformaId}", wrap(h.permission("messages.send", h.sendProforma)))
	router.Handle(http.MethodPost, "/api/message/send/payment-in/{paymentId}/receipt", wrap(h.permission("messages.send", h.sendReceiptIn)))
	router.Handle(http.MethodPost, "/api/message/send/payment-out/{paymentId}/receipt", wrap(h.permission("messages.send", h.sendReceiptOut)))
	router.Handle(http.MethodPost, "/api/message/send/sale/{saleId}/statement", wrap(h.permission("messages.send", h.sendStatementIn)))
	router.Handle(http.MethodPost, "/api/message/send/purchase/{purchaseId}/statement", wrap(h.permission("messages.send", h.sendStatementOut)))

	// ─── REMINDERS (PUT config, send-now) ──────────────────────────────────
	router.Handle(http.MethodGet, "/api/message/reminder/{saleId}", h.permission("messages.read", h.getReminderConfig))
	router.Handle(http.MethodPut, "/api/message/reminder/{saleId}", wrap(h.permission("messages.send", h.putReminder)))
	router.Handle(http.MethodPost, "/api/message/reminder/{saleId}/send-now", wrap(h.permission("messages.send", h.sendReminderNow)))

	// ─── PAYMENT DETAILS (owner-only) ──────────────────────────────────────
	router.Handle(http.MethodGet, "/api/message/payment-details", h.permission("messages.manage", h.getPaymentDetails))
	router.Handle(http.MethodPut, "/api/message/payment-details", wrap(h.permission("messages.manage", h.putPaymentDetails)))
	router.Handle(http.MethodPost, "/api/message/payment-details/qr", wrap(h.permission("messages.manage", h.uploadQr)))
	router.Handle(http.MethodPost, "/api/message/payment-details/send", wrap(h.permission("messages.manage", h.sendPaymentDetails)))

	// ─── INTEGRATION HEALTH SYNC (owner-only) ──────────────────────────────
	router.Handle(http.MethodPost, "/api/message/integration/whatsapp/sync", wrap(h.permission("messages.manage", h.syncIntegration)))
}

// ─── Webhook pair ───────────────────────────────────────────────────────────

func (h *Handler) webhookGet(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	challenge := h.service.verifyWebhookVerification(query.Get("hub.mode"), query.Get("hub.verify_token"), query.Get("hub.challenge"))
	if challenge == "" {
		http.Error(w, "Forbidden", http.StatusForbidden)
		return
	}
	// Echo the EXACT challenge as plain text.
	w.Header().Set("Content-Type", "text/plain")
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, challenge)
}

func (h *Handler) webhookPost(w http.ResponseWriter, r *http.Request) {
	// Bound the body at the webhook route's own cap (raw bytes for HMAC).
	maxBytes := h.service.tuning.WebhookMaxBodyBytes
	if maxBytes < 1024 {
		maxBytes = 1 << 20
	}
	raw, err := io.ReadAll(io.LimitReader(r.Body, maxBytes+1))
	if err != nil {
		http.Error(w, "Bad Request", http.StatusBadRequest)
		return
	}
	if len(raw) == 0 || len(raw) > int(maxBytes) {
		http.Error(w, "Bad Request", http.StatusBadRequest)
		return
	}
	if !h.service.verifyWebhookSignature(raw, r.Header.Get("X-Hub-Signature-256")) {
		h.service.log.Warn("Webhook POST rejected: invalid or missing signature", "path", WebhookPath, "bytes", len(raw))
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}

	events := NormalizeWebhookBody(raw)
	if len(events) > 0 {
		result, persistErr := h.service.PersistWebhookEvents(r.Context(), events)
		if persistErr != nil {
			// Durable persistence failed: acknowledge NOTHING. Meta retries
			// the delivery; the dedupe key makes the retry idempotent.
			h.service.log.Error("Webhook event persistence FAILED — answering 503 so Meta retries",
				"path", WebhookPath, "eventCount", len(events), "cause", persistErr.Error())
			http.Error(w, "Unable to persist events", http.StatusServiceUnavailable)
			return
		}
		// Exact dispatch of the just-committed events (local signal after
		// commit; the recovery loop covers process death between them).
		signalWebhookEvents(result.InsertedIDs)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.WriteString(w, "OK")
}

// ─── Overview / status / settings ───────────────────────────────────────────

func (h *Handler) overview(w http.ResponseWriter, r *http.Request) {
	overview, err := h.service.messagesOverview(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, overview)
}

func (h *Handler) status(w http.ResponseWriter, r *http.Request) {
	if h.runtime == nil {
		httpapi.WriteError(w, r, apperrors.New("SERVER_NOT_READY", 503, apperrors.CategoryConfiguration,
			"The messaging runtime is not available on this server."))
		return
	}
	facts := h.runtime.Facts()
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{
		"server": map[string]any{
			"state":     "running",
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
			"requestId": httpapi.RequestIDFromContext(r.Context()),
		},
		"messaging": facts,
	})
}

func (h *Handler) putSettings(w http.ResponseWriter, r *http.Request) {
	var body struct {
		AutoSendSale       *bool `json:"autoSendSale"`
		AutoSendPurchase   *bool `json:"autoSendPurchase"`
		AutoSendProforma   *bool `json:"autoSendProforma"`
		AutoSendReceiptIn  *bool `json:"autoSendReceiptIn"`
		AutoSendReceiptOut *bool `json:"autoSendReceiptOut"`
	}
	if err := decodeStrictJSON(r, &body); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("The settings update requires only auto-send booleans (at least one)."))
		return
	}
	if body.AutoSendSale == nil && body.AutoSendPurchase == nil && body.AutoSendProforma == nil &&
		body.AutoSendReceiptIn == nil && body.AutoSendReceiptOut == nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("At least one settings field is required."))
		return
	}
	saved, err := h.service.UpdateMessageSettings(r.Context(), SettingsPatch{
		AutoSendSale: body.AutoSendSale, AutoSendPurchase: body.AutoSendPurchase, AutoSendProforma: body.AutoSendProforma,
		AutoSendReceiptIn: body.AutoSendReceiptIn, AutoSendReceiptOut: body.AutoSendReceiptOut,
	})
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{
		"settings": map[string]any{
			"autoSendSale":       saved.AutoSendSale,
			"autoSendPurchase":   saved.AutoSendPurchase,
			"autoSendProforma":   saved.AutoSendProforma,
			"autoSendReceiptIn":  saved.AutoSendReceiptIn,
			"autoSendReceiptOut": saved.AutoSendReceiptOut,
		},
	})
}

// ─── Jobs ───────────────────────────────────────────────────────────────────

func (h *Handler) retryJob(w http.ResponseWriter, r *http.Request) {
	jobID, err := requireUUID(r.PathValue("jobId"), "job")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	var body struct {
		Confirm *bool `json:"confirm"`
	}
	if err := decodeStrictJSON(r, &body); err != nil || body.Confirm == nil || *body.Confirm != true {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage(`Retry requires explicit confirmation (send { "confirm": true }).`))
		return
	}
	job, deliveries, err := h.service.getJobWithDeliveries(r.Context(), jobID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if job == nil {
		httpapi.WriteError(w, r, apperrors.New("API_NOT_FOUND", 404, apperrors.CategoryNotFound, "Message job not found."))
		return
	}
	if job.Status == StatusAmbiguous {
		h.service.log.Warn("Owner retry of an AMBIGUOUS message job (explicit confirmation; duplicate risk accepted)",
			"jobId", jobID, "attempts", len(deliveries))
	}
	if job.Status != StatusFailed && job.Status != StatusAmbiguous && job.Status != StatusCancelled {
		httpapi.WriteError(w, r, messageJobNotRetryableError("This job is not retryable in its current state ("+job.Status+")."))
		return
	}
	updated, status, err := h.service.retryMessageJob(r.Context(), jobID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if !updated {
		httpapi.WriteError(w, r, messageJobNotRetryableError(""))
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"success": true, "jobId": jobID, "status": status})
}

func (h *Handler) cancelJob(w http.ResponseWriter, r *http.Request) {
	jobID, err := requireUUID(r.PathValue("jobId"), "job")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	updated, status, err := h.service.cancelMessageJob(r.Context(), jobID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if !updated {
		httpapi.WriteError(w, r, messageJobNotRetryableError("Only pending jobs can be cancelled."))
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"success": true, "jobId": jobID, "status": status})
}

// ─── Sends ──────────────────────────────────────────────────────────────────

func (h *Handler) sendInvoice(kind string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := requireUUID(r.PathValue(kind+"Id"), kind)
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		result, _, err := h.service.createOrReuseInvoiceJob(r.Context(), InvoiceRef{Kind: kind, ID: id}, TriggerManual)
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		if result.Created || result.Job != nil {
			httpapi.WriteJSON(w, statusForCreated(result.Created), sendResponseBody(result.Job, result.Created))
			return
		}
		httpapi.WriteError(w, r, messageJobConflictError())
	}
}

func statusForCreated(created bool) int {
	if created {
		return http.StatusAccepted
	}
	return http.StatusOK
}

func (h *Handler) sendSale(w http.ResponseWriter, r *http.Request) { h.sendInvoice("sale")(w, r) }
func (h *Handler) sendPurchase(w http.ResponseWriter, r *http.Request) {
	h.sendInvoice("purchase")(w, r)
}
func (h *Handler) sendProforma(w http.ResponseWriter, r *http.Request) {
	h.sendInvoice("proforma")(w, r)
}

func (h *Handler) sendReceipt(direction string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		paymentID, err := requireUUID(r.PathValue("paymentId"), "payment")
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		result, err := h.service.createReceiptJob(r.Context(), paymentID, direction)
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		if result.Created || result.Job != nil {
			httpapi.WriteJSON(w, statusForCreated(result.Created), sendResponseBody(result.Job, result.Created))
			return
		}
		httpapi.WriteError(w, r, messageJobConflictError())
	}
}

func (h *Handler) sendReceiptIn(w http.ResponseWriter, r *http.Request)  { h.sendReceipt("in")(w, r) }
func (h *Handler) sendReceiptOut(w http.ResponseWriter, r *http.Request) { h.sendReceipt("out")(w, r) }

func (h *Handler) sendStatement(direction string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		key := "saleId"
		if direction == "out" {
			key = "purchaseId"
		}
		invoiceID, err := requireUUID(r.PathValue(key), key)
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		result, err := h.service.createStatementJob(r.Context(), invoiceID, direction)
		if err != nil {
			httpapi.WriteError(w, r, err)
			return
		}
		if result.Created || result.Job != nil {
			httpapi.WriteJSON(w, statusForCreated(result.Created), sendResponseBody(result.Job, result.Created))
			return
		}
		httpapi.WriteError(w, r, messageJobConflictError())
	}
}

func (h *Handler) sendStatementIn(w http.ResponseWriter, r *http.Request) {
	h.sendStatement("in")(w, r)
}
func (h *Handler) sendStatementOut(w http.ResponseWriter, r *http.Request) {
	h.sendStatement("out")(w, r)
}

// ─── Reminders ──────────────────────────────────────────────────────────────

func (h *Handler) putReminder(w http.ResponseWriter, r *http.Request) {
	saleID, err := requireUUID(r.PathValue("saleId"), "sale")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	var body struct {
		Enabled       *bool `json:"enabled"`
		FrequencyDays *int  `json:"frequencyDays"`
		MaxReminders  *int  `json:"maxReminders"`
	}
	if err := decodeStrictJSON(r, &body); err != nil || body.Enabled == nil || body.FrequencyDays == nil || body.MaxReminders == nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Reminder settings require enabled, frequencyDays (1-365) and maxReminders (1-50)."))
		return
	}
	if *body.FrequencyDays < 1 || *body.FrequencyDays > 365 || *body.MaxReminders < 1 || *body.MaxReminders > 50 {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Reminder settings require enabled, frequencyDays (1-365) and maxReminders (1-50)."))
		return
	}
	result, err := h.service.upsertReminderConfig(r.Context(), saleID, *body.Enabled, *body.FrequencyDays, *body.MaxReminders)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{
		"success":       true,
		"config":        result.Config,
		"jobCreated":    result.JobCreated,
		"jobsCancelled": result.JobsCancelled,
		"saleStatus":    result.SaleStatus,
		"saleDue":       result.SaleDue,
	})
}

func (h *Handler) sendReminderNow(w http.ResponseWriter, r *http.Request) {
	saleID, err := requireUUID(r.PathValue("saleId"), "sale")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	job, err := h.service.triggerReminderNow(r.Context(), saleID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusAccepted, map[string]any{"success": true, "jobId": job.ID, "status": job.Status})
}

// ─── Payment details (owner-only) ───────────────────────────────────────────

func (h *Handler) getPaymentDetails(w http.ResponseWriter, r *http.Request) {
	view, err := h.service.readPaymentDetailsView(r.Context(), 300)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"paymentDetails": view})
}

func (h *Handler) putPaymentDetails(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Enabled       *bool   `json:"enabled"`
		UpiID         *string `json:"upiId"`
		QrStoragePath *string `json:"qrStoragePath"`
	}
	if err := decodeStrictJSON(r, &body); err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Invalid payment details configuration."))
		return
	}
	if body.UpiID != nil && len(*body.UpiID) > 128 {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Invalid payment details configuration."))
		return
	}
	if body.QrStoragePath != nil && len(*body.QrStoragePath) > 256 {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("Invalid payment details configuration."))
		return
	}
	view, err := h.service.updatePaymentDetails(r.Context(), PaymentDetailsPatch{
		Enabled: body.Enabled, UpiID: body.UpiID, QrStoragePath: body.QrStoragePath,
	})
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"paymentDetails": view})
}

func (h *Handler) sendPaymentDetails(w http.ResponseWriter, r *http.Request) {
	var body struct {
		PartyID *string `json:"partyId"`
	}
	if err := decodeStrictJSON(r, &body); err != nil || body.PartyID == nil || !uuidPattern.MatchString(*body.PartyID) {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid partyId is required."))
		return
	}
	partyID := *body.PartyID
	var number *string
	err := h.service.pool.QueryRow(r.Context(),
		`SELECT number FROM public.parties WHERE id = $1`, partyID).Scan(&number)
	if err != nil {
		if isNoRows(err) {
			httpapi.WriteError(w, r, apperrors.New("PARTY_NOT_FOUND", 404, apperrors.CategoryNotFound, "The requested party was not found."))
			return
		}
		httpapi.WriteError(w, r, dbStep("parties.select_number", err, "The party could not be read."))
		return
	}
	recipient := ""
	if number != nil {
		recipient = *number
	}
	outcome, err := h.service.requestPaymentDetails(r.Context(), PaymentDetailsRequestInput{
		RecipientPhone: recipient,
		Source:         "manual",
	})
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	switch outcome.Kind {
	case "created":
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"success": true,
			"outcome": "created",
			"jobId":   outcome.JobID,
			"message": "Payment details queued for delivery.",
		})
	case "suppressed":
		var lastSentAt *string
		if outcome.LastActivityAt != "" {
			lastSentAt = &outcome.LastActivityAt
		}
		httpapi.WriteJSON(w, http.StatusOK, map[string]any{
			"success":    true,
			"outcome":    "suppressed",
			"message":    "Payment details were already sent within the last 24 hours.",
			"lastSentAt": lastSentAt,
		})
	case "window_closed":
		httpapi.WriteError(w, r, paymentDetailsWindowClosedError(partyID))
	case "invalid_recipient":
		httpapi.WriteError(w, r, partyPhoneMissingError("party").WithDetail("partyId", partyID))
	default:
		httpapi.WriteError(w, r, paymentDetailsNotConfiguredError())
	}
}

// ─── Integration health sync ────────────────────────────────────────────────

func (h *Handler) syncIntegration(w http.ResponseWriter, r *http.Request) {
	result, err := h.service.syncIntegrationHealth(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	// A SUCCESSFUL verification is the explicit safe resume mechanism for a
	// dispatcher paused by a provider-wide auth failure.
	if !result.NotConfigured {
		if d := GetDispatcher(); d != nil {
			d.Resume()
		}
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{
		"success":       true,
		"notConfigured": result.NotConfigured,
		"health":        result.Health,
	})
}

// ─── History reads (settings / jobs / reminder config) ─────────────────────

func (h *Handler) getSettings(w http.ResponseWriter, r *http.Request) {
	settings, err := h.service.ReadMessageSettings(r.Context())
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"settings": settingsView(settings)})
}

func settingsView(s MessageSettings) map[string]any {
	return map[string]any{
		"autoSendSale":       s.AutoSendSale,
		"autoSendPurchase":   s.AutoSendPurchase,
		"autoSendProforma":   s.AutoSendProforma,
		"autoSendReceiptIn":  s.AutoSendReceiptIn,
		"autoSendReceiptOut": s.AutoSendReceiptOut,
	}
}

func (h *Handler) listJobs(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	filter := JobsFilter{Limit: 50}

	if raw := query.Get("statuses"); raw != "" {
		for _, status := range strings.Split(raw, ",") {
			if status != "" {
				filter.Statuses = append(filter.Statuses, status)
			}
		}
	}
	if raw := query.Get("before"); raw != "" {
		before, err := time.Parse(time.RFC3339Nano, raw)
		if err != nil {
			httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("The before parameter must be an RFC3339 timestamp."))
			return
		}
		filter.Before = &before
	}
	if raw := query.Get("limit"); raw != "" {
		limit, err := strconv.Atoi(raw)
		if err != nil || limit < 1 || limit > 200 {
			httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("The limit parameter must be between 1 and 200."))
			return
		}
		filter.Limit = limit
	}
	// Exactly one document-reference filter (sale/purchase/proforma/payment).
	refColumns := []string{"sale_id", "purchase_id", "proforma_id", "payment_in_id", "payment_out_id"}
	for _, column := range refColumns {
		if value := query.Get(column); value != "" {
			if !uuidPattern.MatchString(value) {
				httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A valid reference id is required."))
				return
			}
			filter.RefColumn = column
			filter.RefValue = value
			break
		}
	}

	jobs, err := h.service.ListMessageJobs(r.Context(), filter)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if jobs == nil {
		jobs = []jobView{}
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"jobs": jobs})
}

func (h *Handler) getJob(w http.ResponseWriter, r *http.Request) {
	jobID, err := requireUUID(r.PathValue("jobId"), "job")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	job, deliveries, err := h.service.ReadMessageJob(r.Context(), jobID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"job": job, "deliveries": deliveries})
}

func (h *Handler) getReminderConfig(w http.ResponseWriter, r *http.Request) {
	saleID, err := requireUUID(r.PathValue("saleId"), "sale")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	config, err := h.service.ReadReminderConfig(r.Context(), saleID)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"config": config})
}

// uploadQr receives the QR image (multipart part "file") and makes it the
// configured asset in one step — upload, settings update through the
// verified path, superseded-object cleanup, and compensation on failure.
func (h *Handler) uploadQr(w http.ResponseWriter, r *http.Request) {
	file, header, err := r.FormFile("file")
	if err != nil {
		httpapi.WriteError(w, r, apperrors.RequestInvalid().WithMessage("A QR image file is required."))
		return
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, qrUploadMaxBytes+1))
	if err != nil {
		httpapi.WriteError(w, r, apperrors.InternalError().WithCause(err))
		return
	}
	contentType := ""
	if header != nil {
		contentType = header.Header.Get("Content-Type")
	}
	view, err := h.service.uploadPaymentQr(r.Context(), data, contentType)
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	httpapi.WriteJSON(w, http.StatusOK, map[string]any{"paymentDetails": view})
}

// decodeStrictJSON decodes a JSON object body; empty bodies decode as an
// empty object (matching the reference's undefined-tolerance) but malformed
// JSON is an error.
func decodeStrictJSON(r *http.Request, v any) error {
	body, err := io.ReadAll(r.Body)
	if err != nil {
		return err
	}
	if len(strings.TrimSpace(string(body))) == 0 {
		return nil
	}
	return json.Unmarshal(body, v)
}
