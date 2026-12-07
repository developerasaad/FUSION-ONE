// Copyright (c) 2026 developerasaad
// All rights reserved.

package errors

import (
	stderrors "errors"
	"fmt"
	"testing"
)

func TestErrorCarriesSemanticFields(t *testing.T) {
	base := New("PARTY_PHONE_ALREADY_IN_USE", 409, CategoryConflict, "This phone number is already assigned to another party.")
	err := base.
		WithRetryable(false).
		WithOperatorAction("Use a different phone number.").
		WithDetail("field", "number").
		WithCause(fmt.Errorf("unique violation 23505"))

	if err.Code != "PARTY_PHONE_ALREADY_IN_USE" {
		t.Errorf("Code = %q", err.Code)
	}
	if err.HTTPStatus != 409 {
		t.Errorf("HTTPStatus = %d", err.HTTPStatus)
	}
	if err.Category != CategoryConflict {
		t.Errorf("Category = %q", err.Category)
	}
	if err.Details["field"] != "number" {
		t.Errorf("Details[field] = %q", err.Details["field"])
	}
	if err.Unwrap() == nil {
		t.Error("cause should be preserved for logging")
	}
	if !Is(err, "PARTY_PHONE_ALREADY_IN_USE") {
		t.Error("Is should match the code")
	}
	if Is(err, "OTHER_CODE") {
		t.Error("Is must not match a different code")
	}
}

func TestAsUnwrapsThroughWrappers(t *testing.T) {
	appErr := New("API_REQUEST_INVALID", 400, CategoryValidation, "The request is invalid.")
	wrapped := fmt.Errorf("handler: %w", appErr)

	extracted := As(wrapped)
	if extracted == nil || extracted.Code != "API_REQUEST_INVALID" {
		t.Fatalf("As should extract the application error, got %v", extracted)
	}
	if As(stderrors.New("plain")) != nil {
		t.Error("As must return nil for non-application errors")
	}
}

func TestWithMessageOverridesSafely(t *testing.T) {
	err := New("API_REQUEST_INVALID", 400, CategoryValidation, "The request is invalid.").
		WithMessage("A payment mode is required for non-cash accounts.")
	if err.Message != "A payment mode is required for non-cash accounts." {
		t.Errorf("Message = %q", err.Message)
	}
}

func TestErrorStringIncludesCodeAndMessage(t *testing.T) {
	err := New("CODE", 500, CategoryInternal, "message")
	if got := err.Error(); got != "CODE: message" {
		t.Errorf("Error() = %q", got)
	}
}
