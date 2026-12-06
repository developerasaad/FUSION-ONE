// Users-domain notification delivery: informational application emails
// (account provisioning, setup reminders, administrative reset notices).
// The sender owns the notification semantics — recipients come from the
// committed user rows, subjects/bodies are plain informational text, and
// NO URL secrets ever ride these messages — and delegates the wire
// protocol to the Brevo HTTPS transport (the same transport the security
// code sender uses; one transport, responsibility-specific senders above
// it). It is deliberately synchronous: a failed notification surfaces to
// the operator; there is no queue and no background retry.
package email

import (
	"context"
	"log/slog"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// TextTransport is the transactional-email transport the notification
// sender uses (implemented by the Brevo client's SendText).
type TextTransport interface {
	// SendText sends one provider text email and returns the provider
	// message id.
	SendText(ctx context.Context, to, subject, text string) (string, error)
}

// BrevoNotifications is the production notification sender: synchronous
// text sends through the Brevo transport.
type BrevoNotifications struct {
	transport TextTransport
	log       *slog.Logger
}

// NewBrevoNotifications creates the notification sender. The transport is
// the shared Brevo client (one transport per process; senders above it).
func NewBrevoNotifications(transport TextTransport, log *slog.Logger) *BrevoNotifications {
	if log == nil {
		log = slog.Default()
	}
	return &BrevoNotifications{transport: transport, log: log}
}

// Send delivers one informational message. A nil error means the
// provider ACCEPTED the message for delivery — it does not mean the
// inbox received it; the provider message id is logged for forensics.
func (n *BrevoNotifications) Send(ctx context.Context, message Message) error {
	if n.transport == nil {
		return errTransportNotConfigured()
	}
	messageID, err := n.transport.SendText(ctx, message.To, message.Subject, message.Text)
	if err != nil {
		return err
	}
	n.log.Info("notification email accepted",
		"to", maskEmail(message.To),
		"subject", message.Subject,
		"providerMessageId", messageID)
	return nil
}

// errTransportNotConfigured is the fail-closed unconfigured error.
func errTransportNotConfigured() error {
	return apperrors.New("EMAIL_SENDER_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
		"Email delivery is not configured.")
}
