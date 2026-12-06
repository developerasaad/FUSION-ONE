// Package brevo is the Brevo HTTPS transactional-email transport. It owns
// exactly the provider boundary — HTTP authentication, request/response
// serialization, provider timeouts, provider error normalization, and
// provider message-ID extraction — and NOTHING about authentication,
// OTPs, onboarding, or any other application semantics (those live in
// the security-email delivery component above this transport).
//
// API contract (Brevo v3 transactional email):
//
//	POST {endpoint}/v3/smtp/email
//	  api-key: <API key>            (header, never logged, never serialized)
//	  content-type: application/json
//	  { "sender": {"name": …, "email": …},
//	    "to": [{"email": …}],
//	    "templateId": <int>,
//	    "params": {…} }
//	→ 201 { "messageId": "<2026…@smtp-relay…>" }
//
// Errors normalize to two shapes: a permanent provider rejection (4xx —
// the request will not succeed on retry) and transient unavailability
// (5xx / network / timeout — a later attempt may succeed). The API key
// never appears in any error, log line, or detail value.
package brevo

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// DefaultEndpoint is the Brevo v3 production API root.
const DefaultEndpoint = "https://api.brevo.com"

// Config is the Brevo transport configuration snapshot (the environment
// is the only configuration authority).
type Config struct {
	// APIKey is the Brevo account API key (server-side only).
	APIKey string

	// SenderEmail and SenderName are the verified sending identity.
	SenderEmail string
	SenderName  string

	// Endpoint overrides the API root (deterministic fake-server tests).
	// Empty → DefaultEndpoint.
	Endpoint string

	// RequestTimeout bounds each provider call (default 15s — synchronous
	// auth-email sends must not hold a request forever, but delivery
	// acceptance can legitimately take a few seconds).
	RequestTimeout time.Duration
}

// Configured reports whether the transport has its required credentials.
func (c Config) Configured() bool {
	return c.APIKey != "" && c.SenderEmail != ""
}

// Client is the Brevo transport client. One per process; safe for
// concurrent use.
type Client struct {
	cfg    Config
	client *http.Client
}

// NewClient creates the transport client.
func NewClient(cfg Config) *Client {
	timeout := cfg.RequestTimeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	return &Client{cfg: cfg, client: &http.Client{Timeout: timeout}}
}

// Config exposes the configuration snapshot.
func (c *Client) Config() Config { return c.cfg }

// Configured reports the credential truth.
func (c *Client) Configured() bool { return c != nil && c.cfg.Configured() }

// SendTemplate performs one transactional template send and returns the
// provider message id (the delivery-acceptance token recorded by the
// caller where useful). The template itself lives in the Brevo account —
// the application never constructs email bodies or links for security
// mail. A nil error means Brevo ACCEPTED the message for delivery — it
// does not mean the inbox received it.
func (c *Client) SendTemplate(ctx context.Context, to string, templateID int64, params map[string]string) (string, error) {
	if !c.Configured() {
		return "", errNotConfigured()
	}
	if to == "" || templateID == 0 {
		return "", apperrors.RequestInvalid().WithMessage("A recipient and template id are required.")
	}
	payload := map[string]any{
		"sender": map[string]string{
			"email": c.cfg.SenderEmail,
		},
		"to":         []map[string]string{{"email": to}},
		"templateId": templateID,
	}
	if c.cfg.SenderName != "" {
		payload["sender"].(map[string]string)["name"] = c.cfg.SenderName
	}
	if len(params) > 0 {
		payload["params"] = params
	}
	return c.post(ctx, payload)
}

// SendText performs one transactional text send (no template — the
// subject and body are supplied directly) and returns the provider
// message id. This is the primitive the users-domain notification sender
// rides; it carries the same transport guarantees (HTTPS, api-key
// header, timeouts, error normalization). The application never uses it
// for security/OTP mail — that path is template-only by design.
func (c *Client) SendText(ctx context.Context, to, subject, text string) (string, error) {
	if !c.Configured() {
		return "", errNotConfigured()
	}
	if to == "" || subject == "" || text == "" {
		return "", apperrors.RequestInvalid().WithMessage("A recipient, subject, and body are required.")
	}
	payload := map[string]any{
		"sender": map[string]string{
			"email": c.cfg.SenderEmail,
		},
		"to":          []map[string]string{{"email": to}},
		"subject":     subject,
		"textContent": text,
	}
	if c.cfg.SenderName != "" {
		payload["sender"].(map[string]string)["name"] = c.cfg.SenderName
	}
	return c.post(ctx, payload)
}

// post serializes and performs one /v3/smtp/email request and normalizes
// the provider outcome (message id on acceptance; permanent rejection or
// transient unavailability otherwise). The API key never appears in any
// error, log line, or detail value.
func (c *Client) post(ctx context.Context, payload map[string]any) (string, error) {
	endpoint := c.cfg.Endpoint
	if endpoint == "" {
		endpoint = DefaultEndpoint
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", apperrors.InternalError().WithCause(err)
	}

	req, reqErr := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(endpoint, "/")+"/v3/smtp/email", bytes.NewReader(body))
	if reqErr != nil {
		return "", apperrors.InternalError().WithCause(reqErr)
	}
	req.Header.Set("api-key", c.cfg.APIKey)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, doErr := c.client.Do(req)
	if doErr != nil {
		return "", transient("Brevo email delivery is currently unreachable.", doErr)
	}
	defer resp.Body.Close()
	raw, readErr := io.ReadAll(io.LimitReader(resp.Body, 64<<10))
	if readErr != nil {
		return "", transient("Brevo returned an unreadable response.", readErr)
	}

	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		messageID := extractMessageID(raw)
		if messageID == "" {
			// 2xx without a message id: acceptance cannot be proven.
			return "", transient("Brevo accepted the request but returned no message id.", nil)
		}
		return messageID, nil
	}
	if resp.StatusCode >= 400 && resp.StatusCode < 500 {
		return "", apperrors.New("EMAIL_SENDER_REJECTED", 502, apperrors.CategoryProvider,
			"The email provider rejected the send.").WithCause(fmt.Errorf("brevo: HTTP %d: %s", resp.StatusCode, clip(raw)))
	}
	return "", transient("The email provider is currently unavailable.", fmt.Errorf("brevo: HTTP %d: %s", resp.StatusCode, clip(raw)))
}

// extractMessageID pulls the messageId out of a 2xx response body.
func extractMessageID(raw []byte) string {
	var parsed struct {
		MessageID string `json:"messageId"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return ""
	}
	return parsed.MessageID
}

// clip bounds provider error detail kept in logs.
func clip(raw []byte) string {
	text := strings.TrimSpace(string(raw))
	if len(text) > 200 {
		text = text[:200]
	}
	return text
}

// transient builds the transient-unavailability error.
func transient(message string, cause error) error {
	return apperrors.New("EMAIL_SENDER_UNAVAILABLE", 502, apperrors.CategoryDependency, message).WithCause(cause)
}

// errNotConfigured is the fail-closed unconfigured error.
func errNotConfigured() error {
	return apperrors.New("EMAIL_SENDER_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
		"Email delivery is not configured.").WithDetail("reason", "BREVO_API_KEY missing")
}
