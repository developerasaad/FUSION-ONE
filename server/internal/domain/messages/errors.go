// Copyright (c) 2026 developerasaad
// All rights reserved.

// The messaging domain's error surface: the reference registry's codes,
// HTTP statuses, and safe public messages (closed set, never leaking
// internals). Retryable flags mirror the reference.
package messages

import (
	apperrors "fusionone.com/server/internal/platform/errors"
)

func invoiceNotFoundError() error {
	return apperrors.New("INVOICE_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"The requested invoice was not found.")
}

func paymentNotFoundError() error {
	return apperrors.New("PAYMENT_NOT_FOUND", 404, apperrors.CategoryNotFound,
		"The requested payment was not found.")
}

func partyPhoneMissingError(context string) *apperrors.Error {
	return apperrors.New("PARTY_PHONE_MISSING", 400, apperrors.CategoryBusinessRule,
		"The "+context+" party does not have a valid Indian mobile number.")
}

func reminderNotEligibleError() *apperrors.Error {
	return apperrors.New("REMINDER_NOT_ELIGIBLE", 409, apperrors.CategoryBusinessRule,
		"This invoice is not eligible for a reminder right now.")
}

func messageJobConflictError() error {
	return apperrors.New("MESSAGE_JOB_CONFLICT", 409, apperrors.CategoryConflict,
		"A message for this document is already in flight.")
}

func messageJobNotRetryableError(message string) error {
	if message == "" {
		message = "This job is not retryable in its current state."
	}
	return apperrors.New("MESSAGE_JOB_NOT_RETRYABLE", 409, apperrors.CategoryConflict, message)
}

func paymentDetailsInvalidError(message string) error {
	return apperrors.New("PAYMENT_DETAILS_INVALID", 400, apperrors.CategoryValidation, message)
}

func paymentDetailsNotConfiguredError() error {
	return apperrors.New("PAYMENT_DETAILS_NOT_CONFIGURED", 409, apperrors.CategoryConfiguration,
		"Payment details are not configured (disabled or incomplete UPI/QR configuration).")
}

func paymentDetailsWindowClosedError(partyID string) error {
	e := apperrors.New("PAYMENT_DETAILS_WINDOW_CLOSED", 409, apperrors.CategoryBusinessRule,
		"The WhatsApp customer service window for this party is closed — payment details are a free-form reply and can only be sent within 24 hours of the customer's last message.")
	if partyID != "" {
		e = e.WithDetail("partyId", partyID)
	}
	return e
}

func qrAssetMissingError(message string) error {
	return apperrors.New("QR_ASSET_MISSING", 409, apperrors.CategoryConfiguration, message)
}

func metaRequestFailedError(message string) error {
	if message == "" {
		message = "The Meta request could not be completed."
	}
	return apperrors.New("META_REQUEST_FAILED", 502, apperrors.CategoryDependency, message).
		WithRetryable(true)
}

func webhookSignatureInvalidError() error {
	return apperrors.New("WEBHOOK_SIGNATURE_INVALID", 401, apperrors.CategoryAuthentication,
		"Webhook signature verification failed.")
}

func storeNotConfiguredError() error {
	return apperrors.New("STORE_NOT_CONFIGURED", 409, apperrors.CategoryConfiguration,
		"Store setup has not been completed yet.")
}

func documentStorageUnavailableError(message string) error {
	return apperrors.New("DOCUMENT_STORAGE_UNAVAILABLE", 502, apperrors.CategoryDependency, message).
		WithRetryable(true)
}
