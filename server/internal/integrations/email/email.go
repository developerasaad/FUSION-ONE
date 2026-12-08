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
// The six contracts are LINK-FREE: no template variable carries an
// application URL, and the typed constructors never accept one. The
// runtime application owns business data, template contracts and
// delivery identity; Resend owns published template rendering.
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
	"sort"
	"strings"

	"fusionone.com/server/internal/integrations/resend"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ── The canonical template catalogue (application-owned contracts) ──────────
//
// One alias per application email purpose; Resend owns the presentation
// behind each published template. The catalogue defines the required
// inputs — never HTML or email presentation. The operator publishes each
// template with these exact aliases and variables; every contract is
// link-free (no APP_URL, no links, no buttons anywhere).
const (
	// TemplateSecurityVerification — every OTP purpose (one reusable
	// template; the purpose rides as a variable).
	TemplateSecurityVerification = "security-verification"
	// TemplateAccountSetup — a newly provisioned account's setup pointer.
	TemplateAccountSetup = "account-setup"
	// TemplateAccountSetupReminder — a pending account-activation reminder
	// delivered DIRECTLY to the pending user.
	TemplateAccountSetupReminder = "account-setup-reminder"
	// TemplatePasswordResetNotification — an administrative reset notice.
	TemplatePasswordResetNotification = "password-reset-notification"
	// TemplateSecurityAlert — security incidents (owner-grant oversight,
	// suspicious sign-ins …).
	TemplateSecurityAlert = "security-alert"
	// TemplateSystemAlert — system and integration incidents (message
	// delivery interruptions, recoveries, consolidated failures, pending
	// account oversight …).
	TemplateSystemAlert = "system-alert"
)

// variableKind is the type discipline of one template variable.
type variableKind int

const (
	kindString variableKind = iota
	kindNumber
)

// templateContract is one catalogue entry's exact variable contract.
type templateContract struct {
	variables map[string]variableKind // required variables in exact set
	allowNone bool                    // true when the contract is the EMPTY set
}

// catalogue is the exact contract of every published template: the
// complete variable set each alias accepts — nothing more, nothing less.
// An APP_URL variable is structurally absent from every contract.
var catalogue = map[string]templateContract{
	TemplateSecurityVerification: {variables: map[string]variableKind{
		"OTP_CODE":       kindString,
		"PURPOSE":        kindString,
		"EXPIRY_MINUTES": kindNumber,
	}},
	TemplateAccountSetup:              {allowNone: true},
	TemplateAccountSetupReminder:      {allowNone: true},
	TemplatePasswordResetNotification: {allowNone: true},
	TemplateSecurityAlert: {variables: map[string]variableKind{
		"TITLE":   kindString,
		"MESSAGE": kindString,
	}},
	TemplateSystemAlert: {variables: map[string]variableKind{
		"TITLE":   kindString,
		"MESSAGE": kindString,
	}},
}

// validateContract enforces the exact catalogue membership and variable
// set: unknown template aliases, missing required variables, unexpected
// extra variables, wrong value types, and any APP_URL payload in a new
// active intent are rejected. Templates without dynamic variables accept
// EXACTLY the empty object.
func validateContract(template string, variables resend.Variables) error {
	contract, ok := catalogue[template]
	if !ok {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"Unknown email template alias.")
	}
	want := make([]string, 0, len(contract.variables))
	for name := range contract.variables {
		want = append(want, name)
	}
	sort.Strings(want)
	got := make([]string, 0, len(variables))
	for name := range variables {
		got = append(got, name)
	}
	sort.Strings(got)
	if strings.Join(want, ",") != strings.Join(got, ",") {
		return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
			"The email template "+template+" requires exactly the variables: "+strings.Join(want, ", ")).
			WithDetail("expected", strings.Join(want, ",")).
			WithDetail("received", strings.Join(got, ","))
	}
	for name, kind := range contract.variables {
		value := variables[name]
		switch kind {
		case kindString:
			if _, ok := value.(string); !ok {
				return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
					"The email template variable "+name+" must be a string.")
			}
		case kindNumber:
			switch value.(type) {
			case int, int64, float64:
			default:
				return apperrors.New("EMAIL_INTENT_INVALID", 400, apperrors.CategoryValidation,
					"The email template variable "+name+" must be a number.")
			}
		}
	}
	return nil
}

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
// means the provider ACCEPTED the message — it does NOT mean the inbox
// received it.
type Sender interface {
	Send(ctx context.Context, delivery Delivery) (acceptanceID string, err error)
}

// ── Centralized validation (the ONE place intent shape is enforced) ───────────

var addressPattern = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)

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
// account-setup: no dynamic variables — the published template carries
// the complete instruction to open FUSION ONE and complete email
// verification and password setup (link-free by contract).
func NewAccountSetup(to, deliveryIdentity string) (Delivery, error) {
	return simpleIntent(TemplateAccountSetup, to, deliveryIdentity)
}

// NewAccountSetupReminder builds the pending-activation reminder intent
// (delivered directly to the pending user).
// account-setup-reminder: no dynamic variables.
func NewAccountSetupReminder(to, deliveryIdentity string) (Delivery, error) {
	return simpleIntent(TemplateAccountSetupReminder, to, deliveryIdentity)
}

// NewPasswordResetNotification builds the administrative reset-notice
// intent. password-reset-notification: no dynamic variables — the
// published template states that a reset was REQUESTED and how to
// complete it through the OTP flow (link-free by contract).
func NewPasswordResetNotification(to, deliveryIdentity string) (Delivery, error) {
	return simpleIntent(TemplatePasswordResetNotification, to, deliveryIdentity)
}

func simpleIntent(template, to, deliveryIdentity string) (Delivery, error) {
	if err := requireIntent(to, template, deliveryIdentity); err != nil {
		return Delivery{}, err
	}
	return Delivery{
		To:             to,
		Template:       template,
		Variables:      resend.Variables{},
		IdempotencyKey: deliveryIdentity,
	}, nil
}

// NewSecurityAlert builds the security-incident email intent.
// security-alert: TITLE, MESSAGE — the complete incident facts, never a
// reconstructed email layout, never a link.
func NewSecurityAlert(to, title, message, deliveryIdentity string) (Delivery, error) {
	return alertIntent(TemplateSecurityAlert, to, title, message, deliveryIdentity)
}

// NewSystemAlert builds the system/integration-incident email intent.
// system-alert: TITLE, MESSAGE.
func NewSystemAlert(to, title, message, deliveryIdentity string) (Delivery, error) {
	return alertIntent(TemplateSystemAlert, to, title, message, deliveryIdentity)
}

// htmlEscaper neutralizes HTML metacharacters in interpolated incident
// facts: the published alert templates render variables RAW (Resend's
// triple-stash), and MESSAGE/TITLE embed user-derived facts (account
// addresses) — escaping at this boundary keeps raw HTML out of the
// administrator's inbox.
var htmlEscaper = strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&#34;", "'", "&#39;")

func escapeAlertText(v string) string { return htmlEscaper.Replace(v) }

func alertIntent(template, to, title, message, deliveryIdentity string) (Delivery, error) {
	if err := requireIntent(to, template, deliveryIdentity); err != nil {
		return Delivery{}, err
	}
	if err := requireText("TITLE", title, 200); err != nil {
		return Delivery{}, err
	}
	if err := requireText("MESSAGE", message, 4000); err != nil {
		return Delivery{}, err
	}
	return Delivery{
		To:       to,
		Template: template,
		Variables: resend.Variables{
			"TITLE":   escapeAlertText(title),
			"MESSAGE": escapeAlertText(message),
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
	sort.Strings(pairs)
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
// constructor re-validates centrally — catalogue membership, the exact
// variable set, value types, and the link-free discipline (an APP_URL
// payload in an active intent can never produce a provider payload) — so
// a corrupted, hand-edited or legacy row can never send.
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
	if err := validateContract(templateAlias, variables); err != nil {
		return Delivery{}, err
	}
	// The alert templates render variables RAW; their TITLE/MESSAGE facts
	// may embed user-derived text — escape them at this boundary.
	if templateAlias == TemplateSecurityAlert || templateAlias == TemplateSystemAlert {
		for _, name := range []string{"TITLE", "MESSAGE"} {
			if v, ok := variables[name].(string); ok {
				variables[name] = escapeAlertText(v)
			}
		}
	}
	return Delivery{To: to, Template: templateAlias, Variables: variables, IdempotencyKey: idempotencyKey}, nil
}
