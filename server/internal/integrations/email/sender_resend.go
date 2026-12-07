// Copyright (c) 2026 developerasaad
// All rights reserved.

// The production email sender: the canonical Delivery intent over the
// Resend HTTPS transport. One transport client per process; senders above
// it. Sender identity, subject lines and presentation live in the
// published Resend templates — nothing of them is duplicated here.
package email

import (
	"context"
	"log/slog"

	"fusionone.com/server/internal/integrations/resend"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// ResendSender is the production email-delivery component: typed template
// intents delivered synchronously through the Resend transport. It is
// deliberately synchronous — a user-initiated resend is the retry
// mechanism for authentication mail; the durable alert outbox owns its
// own bounded retry discipline. No automatic retries here: retry
// ownership stays with the application delivery workflows.
type ResendSender struct {
	transport Transport
	log       *slog.Logger
}

// Transport is the provider transport the sender uses (implemented by
// the Resend client; faked in tests).
type Transport interface {
	// SendTemplate sends one provider template email with the delivery
	// identity and returns the provider acceptance id.
	SendTemplate(ctx context.Context, to, templateID string, variables resend.Variables, idempotencyKey string) (string, error)
}

// NewResendSender creates the production sender over the shared
// transport.
func NewResendSender(transport Transport, log *slog.Logger) *ResendSender {
	if log == nil {
		log = slog.Default()
	}
	return &ResendSender{transport: transport, log: log}
}

// Send delivers one intent. A nil error means the provider ACCEPTED the
// message for delivery — it does not mean the inbox received it; the
// acceptance id is logged for forensics (masked recipient, no variable
// values — an OTP code never reaches a log line here).
func (s *ResendSender) Send(ctx context.Context, delivery Delivery) (string, error) {
	if s.transport == nil {
		return "", errTransportNotConfigured()
	}
	acceptanceID, err := s.transport.SendTemplate(ctx, delivery.To, delivery.Template, delivery.Variables, delivery.IdempotencyKey)
	if err != nil {
		return "", err
	}
	s.log.Info("email accepted by provider",
		"to", MaskEmail(delivery.To),
		"template", delivery.Template,
		"provider", "resend",
		"acceptanceId", acceptanceID)
	return acceptanceID, nil
}

// errTransportNotConfigured is the fail-closed unconfigured error.
func errTransportNotConfigured() error {
	return apperrors.New("EMAIL_SENDER_NOT_CONFIGURED", 503, apperrors.CategoryDependency,
		"Email delivery is not configured.")
}
