// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package errors defines the FUSION ONE application error model.
//
// One small semantic error type carries everything a caller or operator
// needs: a stable machine code, a safe user-facing message, the HTTP
// status, retryability, operator guidance for known infrastructure
// problems, and safe detail values. Underlying causes are kept internal
// and are logged, never serialized to clients.
package errors

import (
	stderrors "errors"
	"fmt"
)

// Category classifies an error semantically for logging and diagnostics.
type Category string

const (
	CategoryValidation        Category = "VALIDATION"
	CategoryAuthentication    Category = "AUTHENTICATION"
	CategoryAuthorization     Category = "AUTHORIZATION"
	CategoryNotFound          Category = "NOT_FOUND"
	CategoryConflict          Category = "CONFLICT"
	CategoryBusinessRule      Category = "BUSINESS_RULE"
	CategoryConfiguration     Category = "CONFIGURATION"
	CategoryDependency        Category = "DEPENDENCY"
	CategoryDatabase          Category = "DATABASE"
	CategoryNetwork           Category = "NETWORK"
	CategoryRuntimeInvariant  Category = "RUNTIME_INVARIANT"
	CategoryInternal          Category = "INTERNAL"
	CategoryProvider          Category = "PROVIDER"
	CategoryProviderAuth      Category = "PROVIDER_AUTHENTICATION"
	CategoryProviderRateLimit Category = "PROVIDER_RATE_LIMIT"
	CategoryRequestTooLarge   Category = "REQUEST_TOO_LARGE"
	CategoryMethodNotAllowed  Category = "METHOD_NOT_ALLOWED"
	CategoryRetryExhausted    Category = "RETRY_EXHAUSTED"
	CategoryAmbiguous         Category = "AMBIGUOUS"
)

// Error is the application error type. Construct it with New (or one of the
// code constants below); customize with the With* methods.
type Error struct {
	// Code is the stable machine-readable error code (e.g. PARTY_NOT_FOUND).
	Code string
	// Category is the semantic classification used in logs.
	Category Category
	// Message is the safe user-facing message.
	Message string
	// HTTPStatus is the response status for this error.
	HTTPStatus int
	// Retryable tells clients whether repeating the request may succeed.
	Retryable bool
	// OperatorAction is safe guidance for known infrastructure problems.
	OperatorAction string
	// Details carries additional safe, non-sensitive values.
	Details map[string]string

	cause error
}

// Error implements the error interface with the code and message.
func (e *Error) Error() string {
	if e.cause != nil {
		return fmt.Sprintf("%s: %s (cause: %v)", e.Code, e.Message, e.cause)
	}
	return fmt.Sprintf("%s: %s", e.Code, e.Message)
}

// Unwrap exposes the internal cause to errors.Is/errors.As chains.
func (e *Error) Unwrap() error { return e.cause }

// WithRetryable marks the error as retryable for clients.
func (e *Error) WithRetryable(retryable bool) *Error {
	e.Retryable = retryable
	return e
}

// WithOperatorAction attaches safe operator guidance.
func (e *Error) WithOperatorAction(action string) *Error {
	e.OperatorAction = action
	return e
}

// WithDetail attaches one safe detail value.
func (e *Error) WithDetail(key, value string) *Error {
	if e.Details == nil {
		e.Details = make(map[string]string)
	}
	e.Details[key] = value
	return e
}

// WithCause attaches an internal cause (logged, never serialized).
func (e *Error) WithCause(cause error) *Error {
	e.cause = cause
	return e
}

// WithMessage overrides the safe message (contextual refinement).
func (e *Error) WithMessage(message string) *Error {
	e.Message = message
	return e
}

// New creates an application error from a code definition.
func New(code string, httpStatus int, category Category, message string) *Error {
	return &Error{
		Code:       code,
		Category:   category,
		Message:    message,
		HTTPStatus: httpStatus,
	}
}

// As extracts the application error from err, returning nil when err is
// not an application error.
func As(err error) *Error {
	var appErr *Error
	if stderrors.As(err, &appErr) {
		return appErr
	}
	return nil
}

// Is reports whether err is an application error with the given code.
func Is(err error, code string) bool {
	appErr := As(err)
	return appErr != nil && appErr.Code == code
}

// Well-known general-purpose error definitions. Domain-specific codes are
// declared by their owning packages.
var (
	// InternalError is the safe fallback for unexpected failures. The real
	// cause is logged with the request id.
	InternalError = func() *Error {
		return New("SERVER_INTERNAL_ERROR", 500, CategoryInternal, "An unexpected error occurred. Please try again.")
	}

	NotFound = func() *Error {
		return New("API_NOT_FOUND", 404, CategoryNotFound, "The requested resource was not found.")
	}

	MethodNotAllowed = func() *Error {
		return New("API_METHOD_NOT_ALLOWED", 405, CategoryMethodNotAllowed, "The HTTP method is not allowed for this resource.")
	}

	RequestInvalid = func() *Error {
		return New("API_REQUEST_INVALID", 400, CategoryValidation, "The request is invalid.")
	}

	RequestTooLarge = func() *Error {
		return New("API_REQUEST_TOO_LARGE", 413, CategoryRequestTooLarge, "The request body is too large.")
	}

	// DatabaseSchemaOutdated is the startup schema-compatibility failure.
	// The server never repairs or migrates the schema itself.
	DatabaseSchemaOutdated = func() *Error {
		return New("DATABASE_SCHEMA_OUTDATED", 503, CategoryConfiguration,
			"The database schema is not compatible with this server version. Apply the pending database migrations and restart.")
	}

	DatabaseUnavailable = func() *Error {
		return New("DATABASE_UNAVAILABLE", 503, CategoryDependency, "The database is currently unavailable.")
	}
)
