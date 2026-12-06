// Package email is the narrow mail delivery capability. Application
// email rides the Brevo HTTPS transport in production; development
// without Brevo logs messages to the server log (a dev outbox) so local
// flows remain testable. Security/OTP codes use the dedicated
// SecurityCodeSender (security.go) above the same Brevo transport.
package email

import (
	"context"
)

// Message is one outgoing informational email (users-domain
// notifications: provisioning, resend, administrative reset notices).
// Security/OTP codes do NOT use this path — they go through
// SecurityCodeSender so the code never rides a generic message.
type Message struct {
	To      string
	Subject string
	Text    string
}

// Sender delivers informational messages (the users-domain notification
// sender). Production: the Brevo-backed sender (notifications.go).
// Development: the log outbox below.
type Sender interface {
	Send(ctx context.Context, message Message) error
}

// LogSender is the development outbox: messages are logged (subject, to,
// body) and never leave the machine.
type LogSender struct {
	log func(format string, args ...any)
}

// NewLogSender creates the development outbox.
func NewLogSender(log func(format string, args ...any)) *LogSender {
	return &LogSender{log: log}
}

// Send records the message in the log.
func (s *LogSender) Send(_ context.Context, message Message) error {
	s.log("dev outbox email → to=%s subject=%q\n%s", maskEmail(message.To), message.Subject, message.Text)
	return nil
}
