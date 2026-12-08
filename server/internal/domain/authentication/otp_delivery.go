// Copyright (c) 2026 developerasaad
// All rights reserved.

// OTP delivery boundary: production delivers through the ONE canonical
// email sender (the Resend published-template transport); development
// captures the same real generated codes in memory for GLM/tests. The
// boundary is synchronous by design — auth OTPs never ride the durable
// business messaging pipeline (message_jobs) and are never queued or
// retried asynchronously (a user-initiated resend is the retry mechanism).
// Email is the ONLY authentication transport: Meta/WhatsApp serves
// business messaging exclusively and is never an OTP channel.
package authentication

import (
	"context"

	"fusionone.com/server/internal/integrations/email"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// OTPDelivery is the OTP delivery boundary: production delivers through
// Resend (the one canonical email sender); development captures the
// same real generated codes in memory for GLM/tests.
type OTPDelivery interface {
	// Deliver delivers one code to the exact email destination.
	// expiryMinutes is the ACTUAL remaining validity of the challenge
	// (never a fresh lifetime for a re-delivered code with less time
	// left). deliveryID is the durable identity of THIS individual send
	// intent — the provider idempotency key base; a retry of one intent
	// reuses it, an intentional new email gets a new one. The returned
	// string is the provider acceptance id ("" when none).
	Deliver(ctx context.Context, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error)
}

// productionOTPDelivery delivers through the live provider.
type productionOTPDelivery struct {
	email email.Sender
}

func (d *productionOTPDelivery) Deliver(ctx context.Context, destination, code, purposeLabel string, expiryMinutes int, deliveryID string) (string, error) {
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
}

// NewProductionOTPDelivery wires the production delivery boundary (the
// one canonical email sender).
func NewProductionOTPDelivery(emailSender email.Sender) OTPDelivery {
	return &productionOTPDelivery{email: emailSender}
}
