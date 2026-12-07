// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package email is the ONE canonical mail-delivery capability. A delivery
// is a recipient, a template alias, typed template variables and a
// delivery identity (the provider idempotency key); a successful
// submission returns the provider acceptance id. Presentation — HTML,
// plain text, subject lines, sender defaults, branding — is owned by
// published Resend templates; this package owns the intent: purpose,
// recipient selection, business/security data, the template contracts and
// the delivery identity.
//
// Business domains never construct provider payloads: they call one of
// the typed constructors below (NewSecurityVerification, NewAccountSetup,
// …), which validate centrally and produce one canonical Delivery. The
// transport (integrations/resend) knows nothing about authentication, OTP
// policy, user provisioning or Alert business conditions.
package email

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"fusionone.com/server/internal/integrations/resend"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ── The canonical template catalogue (application-owned contracts) ──────────
//
// One alias per application email purpose; Resend owns the presentation
// behind each published template. The catalogue defines the required
// inputs — never HTML or email presentation. The operator publishes each
// template in the Resend dashboard with these exact aliases and variables.
const (
	// TemplateSecurityVerification — every OTP purpose (one reusable
	// template; the purpose rides as a variable, mirroring the
	// one-template WhatsApp arrangement).
	TemplateSecurityVerification = "security-verification"
	// TemplateAccountSetup — a newly provisioned account's setup pointer.
	TemplateAccountSetup = "account-setup"
	// TemplateAccountSetupReminder — a pending account-activation reminder.
	TemplateAccountSetupReminder = "account-setup-reminder"
	// TemplatePasswordResetNotification — an administrative reset notice.
	TemplatePasswordResetNotification = "password-reset-notification"
	// TemplateSecurityAlert — security incidents (owner-gant oversight,
	// suspicious sign-ins …).
	TemplateSecurityAlert = "security-alert"
	// TemplateSystemAlert — system and integration incidents (message
	// delivery interruptions, recoveries, consolidated failures …).
	TemplateSystemAlert = "system-alert"
)

// Delivery is one canonical email intent: recipient, template alias,
// typed variables, and the delivery identity (the idempotency key —
// retrying one logical send reuses the same key; an intentional new email
// uses a new key; OTP values and personal data never enter keys).
type Delivery struct {
	To             string
	Template       string
	Variables      resend.Variables
	IdempotencyKey string
}

// Sender delivers one intent and returns the provider acceptance id.
// Implementations: the Resend-backed production sender (sender_resend.go)
// and the development log outbox. A nil error with an acceptance id
// means the provider ACCEPTED the message — it does not mean the inbox
// received it.
type Sender interface {
	Send(ctx context.Context, delivery Delivery) (acceptanceID string, err error)
}

// ── Centralized validation (the ONE place intent shape is enforced) ───────────

var addressPattern = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
var urlPattern = regexp.MustCompile(`^https?://[^\s/$.?#][^\s]*$`)

// requireIntent enforces the shared shape: a plausible recipient address,
// a non-empty template and a bounded delivery identity.
func requireIntent(to, template, key string) error {
	if to == "" || len(to) > 320 || !addressPattern.MatchString(to) {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"A valid recipient email address is required.")
	}
	if template == "" {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"A template alias is required.")
	}
	if k := len(key); k == 0 || k > 256 {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"A delivery identity (1–256 characters) is required.")
	}
	return nil
}

// requireText enforces a non-empty bounded string variable.
func requireText(name, value string, max int) error {
	if value == "" {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"The email template variable "+name+" is required.")
	}
	if len(value) > max {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"The email template variable "+name+" is too long.")
	}
	return nil
}

// requireURL enforces an http(s) application URL variable — the STATIC
// route discipline: no query strings, no fragments, no secrets ever ride
// these values (the catalogue's APP_URL values are static routes only).
func requireURL(name, value string) error {
	if !urlPattern.MatchString(value) || len(value) > 500 || strings.ContainsAny(value, "?#") {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"The email template variable "+name+" must be a static http(s) URL.")
	}
	return nil
}

// ── Typed constructors (one per catalogue entry) ──────────────────────────────

// NewSecurityVerification builds the OTP email intent.
// security-verification: OTP_CODE (the code), PURPOSE (the human purpose
// label, e.g. "Sign in"), EXPIRY_MINUTES (the ACTUAL remaining validity
// of the challenge — never a fresh five minutes for a re-delivered code
// with less time left).
func NewSecurityVerification(to, code, purpose string, expiryMinutes int, deliveryIdentity string) (Delivery, error) {
	if err := requireIntent(to, TemplateSecurityVerification, deliveryIdentity); err != nil {
		return Delivery{}, err
	}
	if err := requireText("OTP_CODE", code, 16); err != nil {
		return Delivery{}, err
	}
	if err := requireText("PURPOSE", purpose, 120); err != nil {
		return Delivery{}, err
	}
	if expiryMinutes < 1 || expiryMinutes > 60 {
		return Delivery{}, apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"The template variable EXPIRY_MINUTES must be between 1 and 60.")
	}
	return Delivery{
		To:             to,
		Template:       TemplateSecurityVerification,
		Variables:      resend.Variables{"OTP_CODE": code, "PURPOSE": purpose, "EXPIRY_MINUTES": expiryMinutes},
		IdempotencyKey: deliveryIdentity,
	}, nil
}

// NewAccountSetup builds the account-provisioning notification intent.
// account-setup: APP_URL (the STATIC account-setup route — no tokens, no
// secrets in any URL).
func NewAccountSetup(to, appURL, deliveryIdentity string) (Delivery, error) {
	return simpleURLIntent(TemplateAccountSetup, to, appURL, deliveryIdentity)
}

// NewAccountSetupReminder builds the pending-activation reminder intent.
// account-setup-reminder: APP_URL.
func NewAccountSetupReminder(to, appURL, deliveryIdentity string) (Delivery, error) {
	return simpleURLIntent(TemplateAccountSetupReminder, to, appURL, deliveryIdentity)
}

// NewPasswordResetNotification builds the administrative reset-notice
// intent. password-reset-notification: APP_URL (the static sign-in route
// where the user chooses Forgot password — the flow itself is the
// OTP-based recovery, never a tokenized link).
func NewPasswordResetNotification(to, appURL, deliveryIdentity string) (Delivery, error) {
	return simpleURLIntent(TemplatePasswordResetNotification, to, appURL, deliveryIdentity)
}

func simpleURLIntent(template, to, appURL, deliveryIdentity string) (Delivery, error) {
	if err := requireIntent(to, template, deliveryIdentity); err != nil {
		return Delivery{}, err
	}
	if err := requireURL("APP_URL", appURL); err != nil {
		return Delivery{}, err
	}
	return Delivery{
		To:             to,
		Template:       template,
		Variables:      resend.Variables{"APP_URL": appURL},
		IdempotencyKey: deliveryIdentity,
	}, nil
}

// NewSecurityAlert builds the security-incident email intent.
// security-alert: TITLE, MESSAGE (the dynamic incident facts and
// description — the complete business facts, never a reconstructed email
// layout), APP_URL.
func NewSecurityAlert(to, title, message, appURL, deliveryIdentity string) (Delivery, error) {
	return alertIntent(TemplateSecurityAlert, to, title, message, appURL, deliveryIdentity)
}

// NewSystemAlert builds the system/integration-incident email intent.
// system-alert: TITLE, MESSAGE, APP_URL.
func NewSystemAlert(to, title, message, appURL, deliveryIdentity string) (Delivery, error) {
	return alertIntent(TemplateSystemAlert, to, title, message, appURL, deliveryIdentity)
}

func alertIntent(template, to, title, message, appURL, deliveryIdentity string) (Delivery, error) {
	if err := requireIntent(to, template, deliveryIdentity); err != nil {
		return Delivery{}, err
	}
	if err := requireText("TITLE", title, 200); err != nil {
		return Delivery{}, err
	}
	if err := requireText("MESSAGE", message, 4000); err != nil {
		return Delivery{}, err
	}
	if err := requireURL("APP_URL", appURL); err != nil {
		return Delivery{}, err
	}
	return Delivery{
		To:       to,
		Template: template,
		Variables: resend.Variables{
			"TITLE":   title,
			"MESSAGE": message,
			"APP_URL": appURL,
		},
		IdempotencyKey: deliveryIdentity,
	}, nil
}

// ── The development log outbox (dev-only delivery substitute) ────────────────

// LogSender is the development outbox: intents are logged (template,
// masked recipient, variables — OTP codes included, this is the dev
// capture contract) and never leave the machine.
type LogSender struct {
	log func(format string, args ...any)
}

// NewLogSender creates the development outbox.
func NewLogSender(log func(format string, args ...any)) *LogSender {
	return &LogSender{log: log}
}

// Send records the intent in the development log and returns a synthetic
// acceptance id (no provider was involved).
func (s *LogSender) Send(_ context.Context, delivery Delivery) (string, error) {
	pairs := make([]string, 0, len(delivery.Variables))
	for key, value := range delivery.Variables {
		pairs = append(pairs, key+"="+toString(value))
	}
	s.log("dev outbox email → to=%s template=%s idempotencyKey=%s %s",
		MaskEmail(delivery.To), delivery.Template, delivery.IdempotencyKey,
		strings.Join(pairs, " "))
	return "dev-outbox", nil
}

func toString(value any) string {
	if s, ok := value.(string); ok {
		return s
	}
	return fmt.Sprintf("%v", value)
}

// MaskEmail masks the local part of an address for development logs
// (operational visibility without full disclosure).
func MaskEmail(address string) string {
	at := strings.IndexByte(address, '@')
	if at <= 0 {
		return "***"
	}
	local := address[:at]
	if len(local) <= 2 {
		return local[:1] + "***" + address[at:]
	}
	return local[:2] + "***" + address[at:]
}

// NewOutboxDelivery rebuilds one durable-outbox delivery from its stored
// intent (the template alias, the JSON-encoded variables, the stable
// delivery identity). The enqueue path validated the intent once; this
// constructor re-validates centrally so a corrupted or hand-edited row
// can never produce an unvalidated provider payload.
func NewOutboxDelivery(to, templateAlias string, variablesJSON []byte, idempotencyKey string) (Delivery, error) {
	if err := requireIntent(to, templateAlias, idempotencyKey); err != nil {
		return Delivery{}, err
	}
	variables := make(resend.Variables)
	if len(variablesJSON) > 0 {
		if err := json.Unmarshal(variablesJSON, &variables); err != nil {
			return Delivery{}, apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
				"The stored email intent is malformed.")
		}
	}
	if err := variables.Validate(); err != nil {
		return Delivery{}, err
	}
	return Delivery{To: to, Template: templateAlias, Variables: variables, IdempotencyKey: idempotencyKey}, nil
}
