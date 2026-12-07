// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"context"
	stderrors "errors"
	"net/http"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// StatusClientClosedRequest is the nginx-style 4xx outcome for a client
// that disconnected before the response was delivered (not an HTTP
// standard code, but the established convention for aborted requests).
const StatusClientClosedRequest = 499

// errorBody is the canonical error response envelope.
type errorBody struct {
	Error errorPayload `json:"error"`
}

type errorPayload struct {
	Code      string `json:"code"`
	Message   string `json:"message"`
	RequestID string `json:"requestId"`
}

// WriteError renders err using the canonical error contract. Application
// errors keep their code/message/status; anything else collapses to a safe
// SERVER_INTERNAL_ERROR. Internal causes and details are logged, never
// serialized. A client disconnect (canceled request context surfacing as
// context.Canceled through the handler/DB layers) is a normal navigation
// event, not a server fault: it is reported as the 499-class outcome at
// WARN instead of a spurious ERROR 500 (audit §18 item 5).
func WriteError(w http.ResponseWriter, r *http.Request, err error) {
	if r.Context().Err() == context.Canceled && stderrors.Is(err, context.Canceled) {
		loggerFromRequest(r).Warn("client disconnected",
			"requestId", RequestIDFromContext(r.Context()),
			"code", "CLIENT_DISCONNECTED",
			"status", StatusClientClosedRequest,
		)
		writeJSON(w, StatusClientClosedRequest, errorBody{Error: errorPayload{
			Code:      "CLIENT_DISCONNECTED",
			Message:   "The client closed the connection before the request completed.",
			RequestID: RequestIDFromContext(r.Context()),
		}})
		return
	}

	appErr := apperrors.As(err)
	if appErr == nil {
		appErr = apperrors.InternalError().WithCause(err)
	}

	logFields := []any{
		"requestId", RequestIDFromContext(r.Context()),
		"code", appErr.Code,
		"category", string(appErr.Category),
		"status", appErr.HTTPStatus,
	}
	if appErr.Retryable {
		logFields = append(logFields, "retryable", true)
	}
	if appErr.OperatorAction != "" {
		logFields = append(logFields, "operatorAction", appErr.OperatorAction)
	}
	for key, value := range appErr.Details {
		logFields = append(logFields, "detail."+key, value)
	}
	if appErr.Unwrap() != nil {
		logFields = append(logFields, "cause", appErr.Unwrap().Error())
	}

	if appErr.HTTPStatus >= 500 {
		loggerFromRequest(r).Error("request failed", logFields...)
	} else {
		loggerFromRequest(r).Info("request rejected", logFields...)
	}

	writeJSON(w, appErr.HTTPStatus, errorBody{Error: errorPayload{
		Code:      appErr.Code,
		Message:   appErr.Message,
		RequestID: RequestIDFromContext(r.Context()),
	}})
}

// WriteJSON renders a successful JSON response.
func WriteJSON(w http.ResponseWriter, status int, value any) {
	writeJSON(w, status, value)
}

// loggerFromRequest returns the request-scoped logger (or the default).
func loggerFromRequest(r *http.Request) Logger {
	return requestLogger(r.Context())
}
