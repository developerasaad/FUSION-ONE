// Security-email delivery: the ONE component authentication uses to send
// security mail (verification codes). It owns the security semantics —
// purposes, code/parameter shaping, template selection — and delegates
// the wire protocol to a transactional-email transport (Brevo). It is
// deliberately synchronous: a user-initiated resend is the retry
// mechanism; there is NO queue, NO background retry, NO delayed resend.
//
// The template itself lives in the Brevo account (created by the
// operator); the application passes only the template id and parameters
// — it never constructs email bodies, links, or reset URLs.
package email

import (
	"context"
	"fmt"
	"log/slog"
)

// SecurityEmailPurpose names why a security email is being sent. The
// purpose shapes the human-readable text parameter rendered by the
// provider template.
type SecurityEmailPurpose string

const (
	SecurityPurposeOnboarding    SecurityEmailPurpose = "onboarding"
	SecurityPurposeLoginMFA      SecurityEmailPurpose = "sign-in"
	SecurityPurposePasswordReset SecurityEmailPurpose = "password reset"
	SecurityPurposeEmailChange   SecurityEmailPurpose = "email change"
	SecurityPurposeStepUp        SecurityEmailPurpose = "security confirmation"
)

// SecurityCodeEmail is one security/OTP email.
type SecurityCodeEmail struct {
	To             string
	Code           string
	Purpose        SecurityEmailPurpose
	ExpiresMinutes int
}

// TemplateTransport is the transactional-email transport the security
// delivery component uses (implemented by the Brevo client).
type TemplateTransport interface {
	// SendTemplate sends one provider template email and returns the
	// provider message id.
	SendTemplate(ctx context.Context, to string, templateID int64, params map[string]string) (string, error)
}

// SecurityCodeSender delivers security emails. Implementations: the
// Brevo-backed production sender and the development capture sender.
type SecurityCodeSender interface {
	SendSecurityCode(ctx context.Context, mail SecurityCodeEmail) error
}

// BrevoSecurityCodes is the production security-email delivery component:
// synchronous template sends through the Brevo transport.
type BrevoSecurityCodes struct {
	transport  TemplateTransport
	templateID int64
	log        *slog.Logger
}

// NewBrevoSecurityCodes creates the security delivery component. The
// template id is the operator-configured Brevo security template (one
// reusable template for every auth purpose — the purpose rides as a
// parameter, mirroring the one-template WhatsApp arrangement).
func NewBrevoSecurityCodes(transport TemplateTransport, templateID int64, log *slog.Logger) *BrevoSecurityCodes {
	if log == nil {
		log = slog.Default()
	}
	return &BrevoSecurityCodes{transport: transport, templateID: templateID, log: log}
}

// SendSecurityCode delivers one code synchronously. The code value is
// passed to the provider only; it is never logged and never included in
// an audit event. The primary template parameter is OTP_CODE — the
// placeholder name the operator's Brevo template renders
// ({{ params.OTP_CODE }}); purpose/expiresIn are secondary parameters
// available to richer templates and ignored by minimal ones.
func (s *BrevoSecurityCodes) SendSecurityCode(ctx context.Context, mail SecurityCodeEmail) error {
	messageID, err := s.transport.SendTemplate(ctx, mail.To, s.templateID, map[string]string{
		"OTP_CODE":  mail.Code,
		"purpose":   string(mail.Purpose),
		"expiresIn": fmt.Sprintf("%d", mail.ExpiresMinutes),
	})
	if err != nil {
		return err
	}
	// Delivery ACCEPTANCE recorded with the provider message id (no code,
	// no recipient address in the log line).
	s.log.Info("security email accepted by provider",
		"purpose", string(mail.Purpose),
		"providerMessageId", messageID)
	return nil
}

// DevOutboxSecurityCodes is the development security-email delivery: the
// same synchronous contract, but the message lands in the development
// log outbox instead of a provider (GLM holds no Brevo credentials).
type DevOutboxSecurityCodes struct {
	log func(format string, args ...any)
}

// NewDevOutboxSecurityCodes creates the development outbox sender.
func NewDevOutboxSecurityCodes(log func(format string, args ...any)) *DevOutboxSecurityCodes {
	return &DevOutboxSecurityCodes{log: log}
}

// SendSecurityCode records the security email in the development log.
func (s *DevOutboxSecurityCodes) SendSecurityCode(_ context.Context, mail SecurityCodeEmail) error {
	s.log("dev outbox security email → to=%s purpose=%s expiresMinutes=%d code=%s",
		maskEmail(mail.To), string(mail.Purpose), mail.ExpiresMinutes, mail.Code)
	return nil
}

// maskEmail masks the local part of an address for development logs
// (operational visibility without full disclosure).
func maskEmail(address string) string {
	at := -1
	for i := 0; i < len(address); i++ {
		if address[i] == '@' {
			at = i
			break
		}
	}
	if at <= 0 {
		return "***"
	}
	local := address[:at]
	if len(local) <= 2 {
		return local[:1] + "***" + address[at:]
	}
	return local[:2] + "***" + address[at:]
}
