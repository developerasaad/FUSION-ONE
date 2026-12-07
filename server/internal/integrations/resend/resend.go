// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package resend is the Resend HTTPS transactional-email transport. It owns
// exactly the provider boundary — HTTP authentication, request/response
// serialization, provider timeouts, provider error classification, and
// provider acceptance-ID extraction — and NOTHING about authentication,
// OTPs, onboarding, alerts, or any other application semantics (those live
// in the canonical email-delivery boundary above this transport).
//
// API contract (verified against the official Resend API reference):
//
//	POST {endpoint}/emails
//	  Authorization: Bearer <RESEND_API_KEY>
//	  Content-Type: application/json
//	  Idempotency-Key: <delivery-identity>     (optional; 1–256 chars;
//	                                             deduplicated for 24 hours)
//	  { "to": ["user@example.com"],
//	    "template": { "id": "<template id or alias>",
//	                  "variables": { "KEY": "value" | number } } }
//	→ 200 { "id": "<email id>" }               (the acceptance id)
//
// When a template is supplied, html/text/react are FORBIDDEN — the
// published template owns presentation, subject and sender defaults.
// Variables render through {{{KEY}}} placeholders; a variable the template
// declares without a fallback and the request omits is a validation error.
//
// Error classification follows the documented Resend error schema:
//
//	400 invalid_idempotency_key / validation_error     → REJECTED (permanent)
//	401 validation_error ("API key is invalid")        → REJECTED (permanent)
//	403 validation_error (domain not verified …)        → REJECTED (permanent)
//	404 not_found / 405 method_not_allowed             → REJECTED (permanent)
//	422 missing_required_field / invalid_parameter …  → REJECTED (permanent)
//	409 invalid_idempotent_request                     → REJECTED (permanent)
//	409 concurrent_idempotent_requests                 → UNAVAILABLE (retry later)
//	429 rate_limit_exceeded                            → RATE_LIMITED (Retry-After)
//	429 daily_quota_exceeded / monthly_quota_exceeded   → QUOTA (bounded backoff)
//	500 application_error / 503 dns_lookup_failed /
//	    service_unavailable                            → UNAVAILABLE (transient)
//	network / timeout / cancellation                    → UNAVAILABLE (uncertain)
//	2xx without an acceptance id                        → UNAVAILABLE (uncertain:
//	                                                     the email may have been
//	                                                     accepted — never claim
//	                                                     it was not sent)
//
// The API key never appears in any error, log line, or detail value; raw
// provider response bodies are clipped and kept only as internal causes.
package resend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// DefaultEndpoint is the Resend production API root.
const DefaultEndpoint = "https://api.resend.com"

// IdempotencyWindow is Resend's documented idempotency-key retention: a
// key reused within 24 hours replays the original response instead of
// sending a duplicate. Retrying a logical send after this window expires
// is NOT deduplicated — callers must treat such retries as new sends.
const IdempotencyWindow = 24 * time.Hour

// maxKeyLength is the documented Idempotency-Key length bound.
const maxKeyLength = 256

// maxBodyRead bounds one provider response body read (defensive; the
// documented error bodies are tiny).
const maxBodyRead = 64 << 10

// clipLength bounds provider response text kept in internal error causes.
const clipLength = 200

// Config is the Resend transport configuration snapshot (the environment
// is the only configuration authority).
type Config struct {
	// APIKey is the Resend sending-only API key (server-side only;
	// restricted to the sending scope by the operator).
	APIKey string

	// Endpoint overrides the API root for deterministic fake-server tests.
	// Empty → DefaultEndpoint.
	Endpoint string

	// RequestTimeout bounds each provider call (default 15s — synchronous
	// auth-email sends must not hold a request forever, but acceptance can
	// legitimately take a few seconds; the durable alert worker bounds its
	// own per-send contexts and must size its lease to the batch).
	RequestTimeout time.Duration
}

// Configured reports whether the transport has its required credential.
func (c Config) Configured() bool { return c.APIKey != "" }

// Variables are one template send's typed variables: string or number
// values keyed by the template's variable names. Go maps marshal with
// sorted keys, so identical variable sets serialize byte-identically —
// required for stable idempotency payloads across retries.
type Variables map[string]any

// Validate checks the variable set: keys non-empty and bounded, values
// only string or number (the shapes the Resend template contract
// supports). Failing validation is an application bug, never a provider
// condition.
func (v Variables) Validate() error {
	for key, value := range v {
		if key == "" || len(key) > 128 {
			return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
				"The email intent is malformed (bad variable name).")
		}
		switch value.(type) {
		case string, int, int64, float64:
		default:
			return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
				"The email intent is malformed (variables must be strings or numbers).")
		}
	}
	return nil
}

// Client is the Resend transport client. One per process; safe for
// concurrent use (one shared connection-reusing HTTP client, no mutable
// state on the send path).
type Client struct {
	cfg    Config
	client *http.Client
}

// NewClient creates the transport client. The HTTP client disables
// redirect following (the API never legitimately redirects — refusing
// to follow prevents credential forwarding through a hostile redirect)
// and reuses connections through the default transport.
func NewClient(cfg Config) *Client {
	timeout := cfg.RequestTimeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	return &Client{cfg: cfg, client: &http.Client{
		Timeout: timeout,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}}
}

// Config exposes the configuration snapshot.
func (c *Client) Config() Config { return c.cfg }

// Configured reports the credential truth.
func (c *Client) Configured() bool { return c != nil && c.cfg.Configured() }

// SendTemplate performs one template send and returns the provider
// acceptance id (the Resend email id). A nil error means Resend ACCEPTED
// the message for delivery — it does not mean the inbox received it. The
// idempotency key is the delivery identity: retrying one logical send
// reuses the same key; an intentional new email uses a new key.
func (c *Client) SendTemplate(ctx context.Context, to, templateID string, variables Variables, idempotencyKey string) (string, error) {
	if !c.Configured() {
		return "", errNotConfigured()
	}
	if to == "" || templateID == "" {
		return "", apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"A recipient and template are required.")
	}
	if len(idempotencyKey) == 0 || len(idempotencyKey) > maxKeyLength {
		return "", apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"A delivery identity (idempotency key) is required (1–256 characters).")
	}
	if err := variables.Validate(); err != nil {
		return "", err
	}

	payload := map[string]any{
		"to": []string{to},
		"template": map[string]any{
			"id": templateID,
		},
	}
	if len(variables) > 0 {
		payload["template"].(map[string]any)["variables"] = map[string]any(variables)
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", apperrors.InternalError().WithCause(err)
	}

	endpoint := c.cfg.Endpoint
	if endpoint == "" {
		endpoint = DefaultEndpoint
	}
	req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(endpoint, "/")+"/emails", bytes.NewReader(body))
	if reqErr != nil {
		return "", apperrors.InternalError().WithCause(reqErr)
	}
	req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	req.Header.Set("Idempotency-Key", idempotencyKey)

	resp, doErr := c.client.Do(req)
	if doErr != nil {
		// Context cancellation is deliberate; everything else is an
		// uncertain transport outcome (the email may have been accepted).
		if errors.Is(ctx.Err(), context.Canceled) {
			return "", unavailable("The email send was cancelled.", doErr)
		}
		return "", unavailable("Resend is currently unreachable.", doErr)
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, maxBodyRead))
	if readErr != nil {
		return "", unavailable("Resend returned an unreadable response.", readErr)
	}

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		acceptanceID := extractAcceptanceID(raw)
		if acceptanceID == "" {
			// 2xx without an acceptance id: acceptance cannot be proven and
			// non-delivery cannot be claimed either — an uncertain outcome.
			return "", unavailable("Resend accepted the request but returned no email id.", nil)
		}
		return acceptanceID, nil
	}
	return "", classifyProviderError(resp, raw)
}

// classifyProviderError maps a documented Resend error response onto the
// application's stable provider-error codes. The provider's error name
// rides only as a safe detail value; the API key, idempotency key
// contents and request body never appear in errors or logs.
func classifyProviderError(resp *http.Response, raw []byte) error {
	status := resp.StatusCode
	name, _ := parseErrorBody(raw)
	cause := fmt.Errorf("resend: HTTP %d %s: %s", status, name, clip(raw))

	switch {
	case status == 400, status == 401, status == 403, status == 404, status == 405, status == 422:
		// Definite provider rejection: invalid credentials, invalid
		// recipient/variables, missing/unpublished template, unverified
		// sending domain, malformed idempotency key. Retrying the same
		// request cannot succeed.
		return rejected("The email provider rejected the send.").WithCause(cause).
			WithDetail("provider", "resend").WithDetail("providerError", name).
			WithOperatorAction("Check the Resend configuration: API key, published template aliases and the verified sending domain.")
	case status == 409 && name == "concurrent_idempotent_requests":
		// Another request with the same idempotency key is in flight —
		// retry the SAME intent later (the key stays stable).
		return unavailable("The email provider is still processing the same send.", cause).
			WithDetail("provider", "resend").WithDetail("providerError", name)
	case status == 409:
		// invalid_idempotent_request (key reused with a modified payload)
		// or resource_locked: a definite conflict of our retry discipline.
		return rejected("The email provider rejected a conflicting idempotent send.").WithCause(cause).
			WithDetail("provider", "resend").WithDetail("providerError", name)
	case status == 429:
		retryAfter := parseRetryAfter(resp)
		if name == "daily_quota_exceeded" || name == "monthly_quota_exceeded" {
			return quota("The email provider's sending quota is exhausted.").WithCause(cause).
				WithDetail("provider", "resend").WithDetail("providerError", name).
				WithOperatorAction("The quota resets at its documented boundary (daily: UTC midnight; monthly: plan cycle); upgrade the plan if this recurs.")
		}
		return rateLimited("The email provider is rate limiting requests.").WithCause(cause).
			WithDetail("provider", "resend").WithDetail("providerError", name).
			WithDetail("retryAfterSeconds", strconv.Itoa(retryAfter))
	case status >= 500:
		return unavailable("The email provider is currently unavailable.", cause).
			WithDetail("provider", "resend").WithDetail("providerError", name)
	default:
		// Unexpected status: treat as uncertain provider unavailability —
		// not proof of rejection, not proof of non-delivery.
		return unavailable("The email provider returned an unexpected response.", cause).
			WithDetail("provider", "resend").WithDetail("providerError", name)
	}
}

// extractAcceptanceID pulls the email id out of a 2xx response body.
func extractAcceptanceID(raw []byte) string {
	var parsed struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return ""
	}
	return parsed.ID
}

// parseErrorBody extracts the documented error name and message. Unknown
// shapes degrade to empty values (classification stays status-driven).
func parseErrorBody(raw []byte) (name, message string) {
	var parsed struct {
		Name    string `json:"name"`
		Message string `json:"message"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", ""
	}
	return parsed.Name, parsed.Message
}

// parseRetryAfter reads the Retry-After header (delay-seconds or
// HTTP-date), clamped to [0, 3600].
func parseRetryAfter(resp *http.Response) int {
	raw := strings.TrimSpace(resp.Header.Get("Retry-After"))
	if raw == "" {
		return 0
	}
	if seconds, err := strconv.Atoi(raw); err == nil {
		return clampSeconds(seconds)
	}
	if when, err := http.ParseTime(raw); err == nil {
		return clampSeconds(int(time.Until(when).Seconds()))
	}
	return 0
}

func clampSeconds(seconds int) int {
	if seconds < 0 {
		return 0
	}
	if seconds > 3600 {
		return 3600
	}
	return seconds
}

// clip bounds provider error text kept in internal causes.
func clip(raw []byte) string {
	text := strings.TrimSpace(string(raw))
	if len(text) > clipLength {
		text = text[:clipLength]
	}
	return text
}

// rejected builds the permanent-rejection error.
func rejected(message string) *apperrors.Error {
	return apperrors.New("EMAIL_SENDER_REJECTED", 502, apperrors.CategoryProvider, message)
}

// unavailable builds the transient-unavailability error.
func unavailable(message string, cause error) *apperrors.Error {
	return apperrors.New("EMAIL_SENDER_UNAVAILABLE", 502, apperrors.CategoryDependency, message).WithCause(cause)
}

// rateLimited builds the transient rate-limit error.
func rateLimited(message string) *apperrors.Error {
	return apperrors.New("EMAIL_SENDER_RATE_LIMITED", 429, apperrors.CategoryProviderRateLimit, message).WithRetryable(true)
}

// quota builds the quota-exhaustion error.
func quota(message string) *apperrors.Error {
	return apperrors.New("EMAIL_SENDER_QUOTA", 429, apperrors.CategoryProviderRateLimit, message).WithRetryable(true)
}

// errNotConfigured is the fail-closed unconfigured error.
func errNotConfigured() error {
	return apperrors.New("EMAIL_SENDER_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
		"Email delivery is not configured.").WithDetail("reason", "RESEND_API_KEY missing")
}
