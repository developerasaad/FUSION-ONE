// OTP delivery boundary: production delivers through the security-email
// sender (Brevo HTTPS) and the ONE WhatsApp sender; development captures
// the same real generated codes in memory for GLM/tests. The boundary is
// synchronous by design — auth OTPs never ride the durable business
// messaging pipeline (message_jobs).
package authentication

import (
	"context"

	"fusionone.com/server/internal/integrations/email"
	"fusionone.com/server/internal/integrations/meta"
	apperrors "fusionone.com/server/internal/platform/errors"
)

// OTPDelivery is the OTP delivery boundary: production delivers through
// Brevo (email) and the ONE WhatsApp sender; development captures the
// same real generated codes in memory for GLM/tests.
type OTPDelivery interface {
	// Deliver delivers one code. The returned string is the provider
	// message id ("" when none).
	Deliver(ctx context.Context, channel, destination, code, purposeLabel string) (string, error)
}

// productionOTPDelivery delivers through the live providers.
type productionOTPDelivery struct {
	email    email.SecurityCodeSender
	whatsapp *meta.Sender
	template func() (name, language string)
}

func (d *productionOTPDelivery) Deliver(ctx context.Context, channel, destination, code, purposeLabel string) (string, error) {
	switch channel {
	case "email":
		if d.email == nil {
			return "", apperrors.New("OTP_DELIVERY_UNAVAILABLE", 503, apperrors.CategoryDependency,
				"Email delivery is not configured.")
		}
		if err := d.email.SendSecurityCode(ctx, email.SecurityCodeEmail{
			To: destination, Code: code,
			Purpose:        email.SecurityEmailPurpose(purposeLabel),
			ExpiresMinutes: int(otpCodeLifetime.Minutes()),
		}); err != nil {
			return "", err
		}
		return "", nil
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
func NewProductionOTPDelivery(emailSender email.SecurityCodeSender, whatsapp *meta.Sender, template func() (name, language string)) OTPDelivery {
	return &productionOTPDelivery{email: emailSender, whatsapp: whatsapp, template: template}
}
