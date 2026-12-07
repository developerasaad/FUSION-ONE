// Copyright (c) 2026 developerasaad
// All rights reserved.

// Payment details — the ONE reusable UPI payment-details capability.
// Every source of intent converges on ONE backend operation:
// requestPaymentDetails(recipient). Request time owns ONLY: recipient
// normalization, configuration availability, per-recipient serialization,
// the 24-hour duplicate rule and durable job creation. Composition and
// sending are execution-time responsibilities — the job carries intent,
// never a snapshot. Ported from payments/payment-details.ts.
package messages

import (
	"context"
	"errors"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"fusionone.com/server/internal/integrations/objectstorage"
)

// PaymentDetailsAliases is the narrow exact-alias set (trim → lowercase →
// collapse whitespace → exact lookup). No fuzzy matching, no NLP, no
// conversation state.
var PaymentDetailsAliases = []string{
	"qr",
	"qr code",
	"send qr",
	"upi",
	"upi id",
	"payment",
	"payment details",
	"pay now",
}

var aliasSet = map[string]bool{}
var whitespaceRun = regexp.MustCompile(`\s+`)

func init() {
	for _, a := range PaymentDetailsAliases {
		aliasSet[a] = true
	}
}

// NormalizeAliasText normalizes alias text: trim, lowercase, collapse
// whitespace.
func NormalizeAliasText(text string) string {
	return whitespaceRun.ReplaceAllString(strings.ToLower(strings.TrimSpace(text)), " ")
}

// MatchPaymentDetailsAlias is the deterministic alias lookup ("" = not a
// payment-details command).
func MatchPaymentDetailsAlias(text string) string {
	normalized := NormalizeAliasText(text)
	if aliasSet[normalized] {
		return normalized
	}
	return ""
}

// upiIDPattern is a reasonable UPI VPA syntax: <handle>@<psp> —
// deliberately NOT a narrow PSP whitelist.
var upiIDPattern = regexp.MustCompile(`^[\w.\-]{2,64}@[a-zA-Z]{2,32}$`)

// ValidateUpiId validates a UPI ID for the configuration save path.
func ValidateUpiId(upiID string) (ok bool, problem string) {
	trimmed := strings.TrimSpace(upiID)
	if trimmed == "" {
		return false, "A UPI ID is required."
	}
	if !upiIDPattern.MatchString(trimmed) {
		return false, "The UPI ID format is invalid (expected something like fusiongadget@upi)."
	}
	return true, ""
}

// The payment-QR namespace addresses the private payment-QR objects for
// the ACTIVE storage provider (R2: the fusionone-private bucket with the
// payment-qr/ key prefix; transitional Supabase: the dedicated
// payment-qr bucket). The wiring passes the location to NewService; the
// durable message_settings row stores the bare business key
// (qr-<uuid>.<ext>).

// qrURL is the short-lived signed URL resolution outcome.
type qrURL struct {
	OK      bool
	URL     string
	Missing bool
	Message string
}

// resolveQrURL resolves a short-lived signed URL for the stored QR object
// (server-side storage only; the bucket is private). Presigning is a PURE
// COMPUTATION on R2 — it cannot prove the object exists — so existence is
// verified with Head first and the URL is then presigned for the
// known-present object. The URL is ephemeral — returned to the caller for
// the immediate Meta image-by-link send (or the owner preview) and NEVER
// persisted or logged. A missing object is a configuration failure
// (QR_ASSET_MISSING); anything else is transient storage unavailability.
func (s *Service) resolveQrURL(ctx context.Context, storagePath string, ttlSeconds int) qrURL {
	if s.storage == nil || !s.storage.Configured() {
		return qrURL{Message: "Server-side storage access is not configured."}
	}
	key := s.qr.Key(storagePath)
	if _, err := s.storage.Head(ctx, s.qr.Bucket, key); err != nil {
		if errors.Is(err, objectstorage.ErrObjectNotFound) {
			return qrURL{Missing: true, Message: "The QR object " + storagePath + " does not exist in storage."}
		}
		return qrURL{Message: err.Error()}
	}
	url, err := s.storage.PresignGet(ctx, s.qr.Bucket, key, time.Duration(ttlSeconds)*time.Second)
	if err != nil {
		return qrURL{Message: err.Error()}
	}
	return qrURL{OK: true, URL: url}
}

// removeQrObject removes a superseded QR object after the settings update
// committed (upload → save path → clean old — the replacement sequence).
// Best-effort: the object is orphaned, not harmful, when removal fails.
func (s *Service) removeQrObject(ctx context.Context, storagePath string) {
	if s.storage == nil || !s.storage.Configured() {
		return
	}
	if err := s.storage.Delete(ctx, s.qr.Bucket, s.qr.Key(storagePath)); err != nil {
		s.log.Warn("Failed to remove the superseded QR object (best-effort)", "cause", err.Error())
	}
}

// lastInboundWithinWindow reads the last customer inbound within the
// service window from the durable webhook inbox (sender_wa_id +
// received_at, database time). Echoes are a different event type and never
// count as customer input. Returns "" when no inbound exists in the
// window (window closed).
func (s *Service) lastInboundWithinWindow(ctx context.Context, recipient string, windowHours int) (string, error) {
	if windowHours <= 0 {
		windowHours = 24
	}
	var lastInbound *string
	err := s.pool.QueryRow(ctx, `
                SELECT max(received_at)::text AS last_inbound_at
                FROM public.message_webhook_events
                WHERE sender_wa_id = $1
                  AND event_type IN ('inbound_button', 'inbound_interactive', 'inbound_text', 'unhandled')
                  AND received_at >= now() - make_interval(hours => $2::int)`,
		recipient, windowHours).Scan(&lastInbound)
	if err != nil {
		return "", dbStep("webhook_events.last_inbound", err, "The service window could not be read.")
	}
	if lastInbound == nil {
		return "", nil
	}
	return *lastInbound, nil
}

// ─── The ONE authoritative request path ─────────────────────────────────────

// PaymentDetailsOutcome discriminates the request outcome.
type PaymentDetailsOutcome struct {
	Kind           string // created | suppressed | not_configured | window_closed | invalid_recipient
	JobID          string
	LastActivityAt string
	LastInboundAt  string
}

// PaymentDetailsRequestInput is one request.
type PaymentDetailsRequestInput struct {
	RecipientPhone string
	Source         string // pay_now | inbound_alias | manual
	ContextWamid   string
}

// requestPaymentDetails is the single entry every source converges on:
// normalize recipient → check configuration availability → serialize per
// recipient (advisory lock) → 24h duplicate rule → create exactly one
// durable payment_details job. It does NOT compose the message, resolve
// the QR URL or call Meta — those are execution-time responsibilities.
func (s *Service) requestPaymentDetails(ctx context.Context, input PaymentDetailsRequestInput) (PaymentDetailsOutcome, error) {
	recipient := normalizeIndianPhone(input.RecipientPhone)
	if recipient == "" {
		s.log.Info("Payment details request with an invalid recipient — ignored", "source", input.Source)
		return PaymentDetailsOutcome{Kind: "invalid_recipient"}, nil
	}

	// Configuration availability BEFORE any durable work: an unconfigured
	// capability must not create jobs or send messages.
	settings, err := loadMessageSettings(ctx, s.pool)
	if err != nil {
		return PaymentDetailsOutcome{}, err
	}
	if !paymentDetailsConfigured(settings) {
		s.log.Warn("Payment details request rejected: capability not configured (disabled or incomplete)",
			"recipient", recipient, "source", input.Source)
		return PaymentDetailsOutcome{Kind: "not_configured"}, nil
	}

	// Manual owner requests are checked against the service window upfront
	// (accurate policy error instead of a doomed job). Customer-initiated
	// requests OPEN the window by definition.
	if input.Source == "manual" {
		lastInbound, err := s.lastInboundWithinWindow(ctx, recipient, 24)
		if err != nil {
			return PaymentDetailsOutcome{}, err
		}
		if lastInbound == "" {
			s.log.Info("Manual payment details request outside the customer service window — rejected",
				"recipient", recipient)
			return PaymentDetailsOutcome{Kind: "window_closed", LastInboundAt: ""}, nil
		}
	}

	// Per-recipient serialization + duplicate rule + job creation, ONE
	// transaction (concurrency-safe: two simultaneous requests for the same
	// recipient create at most one job).
	type txResult struct {
		Created    bool
		JobID      string
		ActivityAt string
	}
	var result txResult
	txErr := s.pool.WithTransaction(ctx, func(tx pgx.Tx) error {
		// Transaction-scoped advisory lock keyed by the normalized
		// recipient — deterministic derivation, released at commit/rollback.
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, recipient); err != nil {
			return dbStep("payment_details.advisory_lock", err, "The payment details request could not be processed.")
		}

		// The 24-hour duplicate rule (database time is authoritative):
		//  - ACTIVE work (pending / processing / awaiting_delivery) always
		//    suppresses — the message is still coming;
		//  - accepted/completed/ambiguous sends suppress for 24h from the
		//    authoritative submission/transition time;
		//  - definite failures before any possible provider acceptance and
		//    cancellations never consume the cooldown.
		var existingID string
		var activityAt *string
		err := tx.QueryRow(ctx, `
                        SELECT id, COALESCE(submitted_at, updated_at, created_at)::text AS activity_at
                        FROM public.message_jobs
                        WHERE job_type = 'payment_details'
                          AND recipient_wa_id = $1
                          AND (
                            status IN ('pending', 'processing', 'awaiting_delivery')
                            OR (
                              status IN ('succeeded', 'ambiguous')
                              AND COALESCE(submitted_at, updated_at) >= now() - interval '24 hours'
                            )
                          )
                        ORDER BY created_at DESC
                        LIMIT 1`, recipient).Scan(&existingID, &activityAt)
		if err != nil {
			if !isNoRows(err) {
				return dbStep("payment_details.dedupe_select", err, "The payment details request could not be processed.")
			}
		}
		if existingID != "" {
			result = txResult{Created: false, JobID: existingID, ActivityAt: derefString(activityAt)}
			return nil
		}

		var insertedID string
		trigger := TriggerSystem
		if input.Source == "manual" {
			trigger = TriggerManual
		}
		if err := tx.QueryRow(ctx, `
                        INSERT INTO public.message_jobs (job_type, trigger_source, recipient_wa_id)
                        VALUES ('payment_details', $1, $2)
                        RETURNING id::text`, trigger, recipient).Scan(&insertedID); err != nil {
			return dbStep("payment_details.insert", err, "The payment details job could not be created.")
		}
		result = txResult{Created: true, JobID: insertedID}
		return nil
	})
	if txErr != nil {
		return PaymentDetailsOutcome{}, txErr
	}

	if !result.Created {
		s.log.Info("Payment details request suppressed by the 24-hour duplicate rule",
			"recipient", recipient, "source", input.Source, "existingJobId", result.JobID)
		return PaymentDetailsOutcome{Kind: "suppressed", JobID: result.JobID, LastActivityAt: result.ActivityAt}, nil
	}

	s.log.Info("Payment details job created",
		"recipient", recipient, "source", input.Source, "jobId", result.JobID, "contextWamid", input.ContextWamid)
	// Durable row COMMITTED → wake the dispatcher locally (the
	// transactional notify trigger is the fallback; duplicate wake-ups are
	// harmless).
	signalJobReady(s, signal{ID: result.JobID, JobType: JobTypePaymentDetails})
	return PaymentDetailsOutcome{Kind: "created", JobID: result.JobID}, nil
}

func derefString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}

// ─── Execution-time current-state composition ───────────────────────────────

// OutstandingInvoice is one outstanding invoice row.
type OutstandingInvoice struct {
	ID         string
	BillNumber string
	Due        float64
}

// partyResolution is the recipient-to-party resolution outcome.
type partyResolution struct {
	Kind       string // unique | unknown | ambiguous
	PartyID    string
	MatchCount int
}

// resolvePartyByRecipient resolves the recipient against CURRENT party
// data by exact national number (the last 10 digits of every stored Indian
// mobile). Privacy: only a UNIQUE match may expose account information;
// ambiguity is logged safely (counts only) and treated as unknown.
func (s *Service) resolvePartyByRecipient(ctx context.Context, recipient string) (partyResolution, error) {
	nationalNumber := recipient[2:] // 91XXXXXXXXXX → XXXXXXXXXX
	rows, err := s.pool.Query(ctx, `
                SELECT DISTINCT p.id::text
                FROM public.parties p
                WHERE right(regexp_replace(p.number, '\D', '', 'g'), 10) = $1`, nationalNumber)
	if err != nil {
		return partyResolution{}, dbStep("parties.resolve_recipient", err, "The party lookup failed.")
	}
	defer rows.Close()
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return partyResolution{}, dbStep("parties.resolve_recipient_scan", err, "The party lookup failed.")
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		return partyResolution{}, dbStep("parties.resolve_recipient_rows", err, "The party lookup failed.")
	}
	if len(ids) == 1 {
		return partyResolution{Kind: "unique", PartyID: ids[0]}, nil
	}
	if len(ids) == 0 {
		return partyResolution{Kind: "unknown"}, nil
	}
	s.log.Warn("Ambiguous party resolution for payment details — generic payment information only",
		"recipient", recipient, "matchCount", len(ids))
	return partyResolution{Kind: "ambiguous", MatchCount: len(ids)}, nil
}

// loadOutstandingInvoices reads CURRENT outstanding invoices for a
// uniquely resolved party: active sales with a positive amount due, oldest
// outstanding first (the authoritative accounting data).
func (s *Service) loadOutstandingInvoices(ctx context.Context, partyID string) ([]OutstandingInvoice, error) {
	rows, err := s.pool.Query(ctx, `
                SELECT s.id::text, s.bill_number, s.due
                FROM public.sales s
                WHERE s.party_id = $1 AND s.status = 'active' AND s.due > 0
                ORDER BY s.date ASC, s.created_at ASC`, partyID)
	if err != nil {
		return nil, dbStep("sales.outstanding", err, "The outstanding dues lookup failed.")
	}
	defer rows.Close()
	out := []OutstandingInvoice{}
	for rows.Next() {
		var inv OutstandingInvoice
		if err := rows.Scan(&inv.ID, &inv.BillNumber, &inv.Due); err != nil {
			return nil, dbStep("sales.outstanding_scan", err, "The outstanding dues lookup failed.")
		}
		out = append(out, inv)
	}
	return out, rows.Err()
}

// maxVisibleInvoices caps the individual invoice rows in the caption
// (compact payment assistance, not a statement).
const maxVisibleInvoices = 3

// ComposePaymentDetailsCaption builds the compact caption contract:
//
//	Pay by UPI — scan QR or use:
//	fusiongadget@upi
//
//	Outstanding
//	SAL-0007 · ₹4,250
//	...
//	+2 more · ₹1,920
//	Total · ₹8,870
//
// QR and UPI ID are ONE UPI destination (never presented as separate
// methods). Visible rows cap at 3; `+N more` carries the hidden sum; the
// Total is always the sum of ALL outstanding invoices. nil invoices =
// unknown/ambiguous sender → header only (generic payment information, no
// account claims).
func ComposePaymentDetailsCaption(upiID string, invoices []OutstandingInvoice, hasInvoices bool) string {
	header := "Pay by UPI — scan QR or use:\n" + strings.TrimSpace(upiID)
	if !hasInvoices {
		// Unknown or ambiguous sender: generic payment information only.
		return header
	}
	if len(invoices) == 0 {
		return header + "\n\nNo outstanding invoices."
	}
	visible := invoices
	hidden := []OutstandingInvoice{}
	if len(invoices) > maxVisibleInvoices {
		visible = invoices[:maxVisibleInvoices]
		hidden = invoices[maxVisibleInvoices:]
	}
	total := 0.0
	for _, inv := range invoices {
		total += inv.Due
	}
	hiddenSum := 0.0
	for _, inv := range hidden {
		hiddenSum += inv.Due
	}

	lines := []string{header, "", "Outstanding"}
	for _, inv := range visible {
		lines = append(lines, inv.BillNumber+" · ₹"+money(inv.Due))
	}
	if len(hidden) > 0 {
		lines = append(lines, "+"+strconv.Itoa(len(hidden))+" more · ₹"+money(hiddenSum))
	}
	lines = append(lines, "Total · ₹"+money(total))
	return strings.Join(lines, "\n")
}

// ComposedPaymentDetails is the fully-composed execution-time message.
type ComposedPaymentDetails struct {
	Recipient           string
	Caption             string
	QrStoragePath       string
	KnownParty          bool
	VisibleInvoiceCount int
	TotalOutstanding    float64
}

// ComposePaymentDetailsResult is the composition outcome.
type ComposePaymentDetailsResult struct {
	OK       bool
	Message  string
	Reason   string // not_configured | window_closed | lookup_failed
	Composed *ComposedPaymentDetails
}

// composePaymentDetailsMessage composes the payment-details message from
// CURRENT backend state (the job carries only the recipient): current
// payment settings → service window re-check → party resolution → current
// outstanding → compact caption.
func (s *Service) composePaymentDetailsMessage(ctx context.Context, recipient string) ComposePaymentDetailsResult {
	settings, err := loadMessageSettings(ctx, s.pool)
	if err != nil {
		return ComposePaymentDetailsResult{Reason: "lookup_failed", Message: "The settings lookup failed; the job will be retried."}
	}
	if !paymentDetailsConfigured(settings) {
		return ComposePaymentDetailsResult{
			Reason:  "not_configured",
			Message: "Payment details are not configured (disabled or incomplete UPI/QR configuration).",
		}
	}

	// Service window at execution time (DB time; the triggering inbound may
	// be older than 24h after retry delays).
	lastInbound, err := s.lastInboundWithinWindow(ctx, recipient, 24)
	if err != nil {
		return ComposePaymentDetailsResult{Reason: "lookup_failed", Message: "The service window lookup failed; the job will be retried."}
	}
	if lastInbound == "" {
		return ComposePaymentDetailsResult{
			Reason:  "window_closed",
			Message: "The customer service window closed before the payment details message could be sent.",
		}
	}

	// Party resolution (unique → dues; unknown/ambiguous → generic only).
	resolution, err := s.resolvePartyByRecipient(ctx, recipient)
	if err != nil {
		s.log.Error("Payment details state lookup failed — retrying", "step", "party lookup", "cause", err.Error())
		return ComposePaymentDetailsResult{Reason: "lookup_failed", Message: "The party lookup failed; the job will be retried."}
	}

	var invoices []OutstandingInvoice
	hasInvoices := false
	if resolution.Kind == "unique" {
		invoices, err = s.loadOutstandingInvoices(ctx, resolution.PartyID)
		if err != nil {
			s.log.Error("Payment details state lookup failed — retrying", "step", "outstanding lookup", "cause", err.Error())
			return ComposePaymentDetailsResult{Reason: "lookup_failed", Message: "The outstanding dues lookup failed; the job will be retried."}
		}
		hasInvoices = true
	}

	upiID := ""
	if settings.PaymentUpiID != nil {
		upiID = *settings.PaymentUpiID
	}
	qrPath := ""
	if settings.PaymentQrStoragePath != nil {
		qrPath = *settings.PaymentQrStoragePath
	}
	caption := ComposePaymentDetailsCaption(upiID, invoices, hasInvoices)
	visible := len(invoices)
	if visible > maxVisibleInvoices {
		visible = maxVisibleInvoices
	}
	total := 0.0
	for _, inv := range invoices {
		total += inv.Due
	}
	return ComposePaymentDetailsResult{
		OK: true,
		Composed: &ComposedPaymentDetails{
			Recipient:           recipient,
			Caption:             caption,
			QrStoragePath:       strings.TrimSpace(qrPath),
			KnownParty:          resolution.Kind == "unique",
			VisibleInvoiceCount: visible,
			TotalOutstanding:    total,
		},
	}
}

// ─── Owner-facing settings read/save (owner-only routes) ────────────────────

// PaymentDetailsView is the owner-facing representation (never internal
// storage credentials). The preview URL is a short-lived signed URL
// resolved server-side from the CURRENT stored object.
type PaymentDetailsView struct {
	Enabled      bool    `json:"enabled"`
	UpiID        *string `json:"upiId"`
	QrConfigured bool    `json:"qrConfigured"`
	QrPreviewURL *string `json:"qrPreviewUrl"`
	UpdatedAt    *string `json:"updatedAt"`
}

// readPaymentDetailsView builds the owner view.
func (s *Service) readPaymentDetailsView(ctx context.Context, previewTTLSeconds int) (PaymentDetailsView, error) {
	if previewTTLSeconds <= 0 {
		previewTTLSeconds = 300
	}
	var enabled bool
	var upiID *string
	var qrPath *string
	var updatedAt *string
	err := s.pool.QueryRow(ctx, `
                SELECT payment_details_enabled, payment_upi_id, payment_qr_storage_path, updated_at::text
                FROM public.message_settings WHERE singleton = 1`).
		Scan(&enabled, &upiID, &qrPath, &updatedAt)
	if err != nil {
		if isNoRows(err) {
			return PaymentDetailsView{}, nil
		}
		return PaymentDetailsView{}, dbStep("message_settings.payment_view", err, "The payment details configuration could not be read.")
	}

	view := PaymentDetailsView{Enabled: enabled, UpiID: upiID, UpdatedAt: updatedAt}
	path := ""
	if qrPath != nil {
		path = strings.TrimSpace(*qrPath)
	}
	view.QrConfigured = path != ""
	if path != "" {
		url := s.resolveQrURL(ctx, path, previewTTLSeconds)
		// A missing object surfaces as configured-but-unresolvable: the
		// owner sees the configuration problem, not a broken preview.
		if url.OK {
			u := url.URL
			view.QrPreviewURL = &u
		}
	}
	return view, nil
}

// PaymentDetailsPatch is the atomic save input (present fields only; nil
// strings clear the stored values).
type PaymentDetailsPatch struct {
	Enabled       *bool
	UpiID         *string
	QrStoragePath *string
}

// updatePaymentDetails atomically saves the payment-details configuration:
// when ENABLED, a valid UPI ID and a QR storage path are both required
// (the DB CHECK is the second line of defense); a provided qrStoragePath
// must reference an EXISTING object (verified server-side) — settings
// never point at a failed upload; after a successful path switch the
// superseded object is removed (upload → save → clean old).
func (s *Service) updatePaymentDetails(ctx context.Context, patch PaymentDetailsPatch) (PaymentDetailsView, error) {
	var current struct {
		Enabled bool
		UpiID   *string
		QrPath  *string
	}
	err := s.pool.QueryRow(ctx, `
                SELECT payment_details_enabled, payment_upi_id, payment_qr_storage_path
                FROM public.message_settings WHERE singleton = 1`).
		Scan(&current.Enabled, &current.UpiID, &current.QrPath)
	if err != nil {
		if isNoRows(err) {
			// Fresh database: reads as defaults (a missing row is not an
			// error for the save path — the upsert below creates it).
			current.Enabled = false
		} else {
			return PaymentDetailsView{}, dbStep("message_settings.payment_current", err, "The payment details configuration could not be read.")
		}
	}

	wantsEnabled := current.Enabled
	if patch.Enabled != nil {
		wantsEnabled = *patch.Enabled
	}
	effectiveUpi := derefTrim(current.UpiID)
	if patch.UpiID != nil {
		effectiveUpi = strings.TrimSpace(*patch.UpiID)
	}
	effectiveQrPath := derefTrim(current.QrPath)
	if patch.QrStoragePath != nil {
		effectiveQrPath = strings.TrimSpace(*patch.QrStoragePath)
	}

	// Validate the resulting configuration BEFORE touching the DB. ENABLING
	// requires a valid UPI ID; while disabled the field may be cleared, but
	// any non-empty value is still syntax-checked (typos must not be
	// stored).
	if wantsEnabled || effectiveUpi != "" {
		ok, problem := ValidateUpiId(effectiveUpi)
		if !ok {
			return PaymentDetailsView{}, paymentDetailsInvalidError(problem)
		}
	}
	if wantsEnabled && effectiveQrPath == "" {
		return PaymentDetailsView{}, paymentDetailsInvalidError("Upload a QR image before enabling payment details.")
	}

	// A newly provided QR path must reference an existing object.
	if patch.QrStoragePath != nil && effectiveQrPath != "" {
		probe := s.resolveQrURL(ctx, effectiveQrPath, 10)
		if !probe.OK {
			if probe.Missing {
				return PaymentDetailsView{}, paymentDetailsInvalidError("The uploaded QR image could not be found in storage. Please try uploading it again.")
			}
			return PaymentDetailsView{}, documentStorageUnavailableError("Storage is temporarily unavailable while verifying the QR image. Please try again.")
		}
	}

	// Upsert the singleton (dynamic patch — only provided fields change).
	upsertErr := s.upsertPaymentDetailsRow(ctx, patch, wantsEnabled, effectiveUpi, effectiveQrPath)
	if upsertErr != nil {
		return PaymentDetailsView{}, upsertErr
	}

	// Settings committed — now clean the superseded object (never before).
	previousPath := derefTrim(current.QrPath)
	if previousPath != "" && previousPath != effectiveQrPath {
		s.removeQrObject(ctx, previousPath)
	}

	s.log.Info("Payment details settings updated",
		"enabled", wantsEnabled, "qrReplaced", previousPath != effectiveQrPath && previousPath != "")

	// Read back through the standard view (fresh preview URL).
	return s.readPaymentDetailsView(ctx, 300)
}

func derefTrim(v *string) string {
	if v == nil {
		return ""
	}
	return strings.TrimSpace(*v)
}

// upsertPaymentDetailsRow persists the patch (message_settings upsert with
// the DB CHECK message_settings_payment_shape as the second line).
func (s *Service) upsertPaymentDetailsRow(ctx context.Context, patch PaymentDetailsPatch, wantsEnabled bool, effectiveUpi, effectiveQrPath string) error {
	columns := []string{}
	var params []any
	if patch.Enabled != nil {
		columns = append(columns, "payment_details_enabled")
		params = append(params, wantsEnabled)
	}
	if patch.UpiID != nil {
		columns = append(columns, "payment_upi_id")
		params = append(params, nullIfEmpty(effectiveUpi))
	}
	if patch.QrStoragePath != nil {
		columns = append(columns, "payment_qr_storage_path")
		params = append(params, nullIfEmpty(effectiveQrPath))
	}
	if len(columns) == 0 {
		return paymentDetailsInvalidError("At least one payment-details field is required.")
	}
	// Params layout: [$1..$3 = the three INSERT-side values (used only
	// when the singleton row does not exist yet), $4.. = the patch
	// values for the ON CONFLICT UPDATE side.
	setClause := ""
	for i, c := range columns {
		if i > 0 {
			setClause += ", "
		}
		setClause += `"` + c + `" = ` + placeholder(i+4)
	}
	insertArgs := []any{wantsEnabled, nullIfEmpty(effectiveUpi), nullIfEmpty(effectiveQrPath)}
	insertArgs = append(insertArgs, params...)
	_, err := s.pool.Exec(ctx, `
                INSERT INTO public.message_settings (
                        auto_send_sale, auto_send_purchase, auto_send_proforma,
                        auto_send_receipt_in, auto_send_receipt_out,
                        payment_details_enabled, payment_upi_id, payment_qr_storage_path
                ) VALUES (false, false, false, false, false, $1, $2, $3)
                ON CONFLICT (singleton) DO UPDATE
                  SET `+setClause+`, updated_at = now()`, insertArgs...)
	if err != nil {
		if isCheckViolation(err, "message_settings_payment_shape") {
			return paymentDetailsInvalidError("Payment details cannot be enabled without a UPI ID and a QR image.")
		}
		return dbStep("payment_details.update", err, "The payment details configuration could not be saved.")
	}
	return nil
}

func isCheckViolation(err error, constraint string) bool {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		return pgErr.Code == "23514" && strings.Contains(pgErr.ConstraintName, constraint)
	}
	return false
}
