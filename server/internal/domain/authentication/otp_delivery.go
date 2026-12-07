// Copyright (c) 2026 developerasaad
// All rights reserved.

// OTP delivery boundary: production delivers through the ONE canonical
// email sender (Resend published-template transport) and the ONE WhatsApp
// sender; development captures the same real generated codes in memory
// for GLM/tests. The boundary is synchronous by design — auth OTPs never
// ride the durable business messaging pipeline (message_jobs) and are
// never queued or retried asynchronously (a user-initiated resend is the
// retry mechanism).
package authentication

import (
	"context"

	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/integrations/meta"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// OTPDelivery is the OTP delivery boundary: production delivers through
// Resend (email) and the ONE WhatsApp sender; development captures the
// same real generated codes in memory for GLM/tests.
type OTPDelivery interface {
	// Deliver delivers one code. expiryMinutes is the ACTUAL remaining
	// validity of the challenge (never a fresh lifetime for a redelivered
	// code with less time left). deliveryID is the durable identity of
	// THIS individual send intent — the provider idempotency key base; a
	// retry of one intent reuses it, an intentional new email gets a new
	// one. The returned string is the provider acceptance id ("" when
	// none).
	Deliver(ctx context.Context, channel, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error)
}

// productionOTPDelivery delivers through the live providers.
type productionOTPDelivery struct {
	email    email.Sender
	whatsapp *meta.Sender
	template func() (name, language string)
}

func (d *productionOTPDelivery) Deliver(ctx context.Context, channel, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error) {
	switch channel {
	case "email":
		if d.email == nil {
			return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 503, apperrors.CategoryDependency,
				"Email delivery is not configured.")
		}
		// The delivery identity is the individual send intent — the OTP
		// value and personal data never enter the key.
		intent, err := email.NewSecurityVerification(destination, code, purposeLabel, expiryMinutes, "otp:"+deliveryID)
		if err != nil {
			return "", err
		}
		return d.email.Send(ctx, intent)
	case "whatsapp":
		if d.whatsapp == nil || !d.whatsapp.IsConfigured() {
			return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 503, apperrors.CategoryDependency,
				"WhatsApp delivery is not configured.")
		}
		name, language := d.template()
		res := d.whatsapp.SendAuthOTP(ctx, meta.AuthOTPInput{
			To: destination, TemplateName: name, Language: language, Code: code,
		})
		if !res.OK {
			return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 502, apperrors.CategoryDependency,
				"The code could not be sent right now. Try again in a few minutes.").WithDetail("kind", string(res.Kind))
		}
		return res.Data.Wamid, nil
	default:
		return "", apperrors.InternalError().WithDetail("channel", channel)
	}
}

// NewProductionOTPDelivery wires the production delivery boundary.
func NewProductionOTPDelivery(emailSender email.Sender, whatsapp *meta.Sender, template func() (name, language string)) OTPDelivery {
	return &productionOTPDelivery{email: emailSender, whatsapp: whatsapp, template: template}
}
