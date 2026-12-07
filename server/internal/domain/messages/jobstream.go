// Copyright (c) 2026 developerasaad
// All rights reserved.

// The manual-send job observation stream — GET /api/message/jobs/{jobId}/stream.
//
// SSE carries asynchronous operation feedback, never normal data: this is
// the ONE browser-facing stream, opened by a surface that just created (or
// reused) a durable message job and needs its terminal outcome. The stream
// is authorized exactly like the jobs history reads (messages.read — the
// same rows every app user can already see), authenticated by the normal
// HttpOnly session cookie, and never carries credentials or message bodies:
// the payload is the minimal semantic status.
//
// Durability model: PostgreSQL is the source of truth. Every connection —
// initial or reconnecting — first reads the job's CURRENT committed state
// and emits it immediately; the loop then re-observes the durable row on a
// short tick and emits only changes, so a missed wake-up can never leave a
// client stale (there is no notify dependency to miss) and any instance can
// observe work committed by any other instance. The stream finishes cleanly
// when the job reaches a terminal state (succeeded / failed / cancelled /
// ambiguous), when the client disconnects, or when the server shuts down.
package messages

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"time"

	"fusionone.com/server/internal/platform/httpapi"
	"fusionone.com/server/internal/platform/sse"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// jobStreamTiming bounds the observation loop. The tick is the latency at
// which a committed state change becomes visible to the waiting browser; it
// costs one focused primary-key read per open stream per tick.
type jobStreamTiming struct {
	Tick          time.Duration // re-observation interval (default 1500ms)
	Keepalive     time.Duration // proxy keepalive comment interval (default 15s)
	ReadBudget    time.Duration // per-tick read timeout (default 5s)
	MaxReadErrors int           // consecutive failed ticks before the stream ends
}

// defaultJobStreamTiming is the production observation cadence.
func defaultJobStreamTiming() jobStreamTiming {
	return jobStreamTiming{
		Tick:          1500 * time.Millisecond,
		Keepalive:     15 * time.Second,
		ReadBudget:    5 * time.Second,
		MaxReadErrors: 3,
	}
}

// jobStatusRead is the focused durable-state read the stream observes.
type jobStatusRead struct {
	Status            string
	LastErrorCategory *string
	LastErrorCode     *string
	LastErrorMessage  *string
}

// readJobStatus loads exactly the observation fields of one job
// (found=false when the id matches no row).
func (s *Service) readJobStatus(ctx context.Context, jobID string) (jobStatusRead, bool, error) {
	var read jobStatusRead
	err := s.pool.QueryRow(ctx, `
                SELECT status, last_error_category, last_error_code, last_error_message
                FROM public.message_jobs WHERE id = $1`, jobID).
		Scan(&read.Status, &read.LastErrorCategory, &read.LastErrorCode, &read.LastErrorMessage)
	if err != nil {
		if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			return read, false, err
		}
		if isNoRows(err) {
			return read, false, nil
		}
		return read, false, dbStep("message_jobs.status_select", err, "The message job status could not be read.")
	}
	return read, true, nil
}

// jobStatusEvent is the minimal semantic SSE payload (no ids beyond the
// observed job, no recipient data, no provider payloads, no secrets).
type jobStatusEvent struct {
	JobID            string  `json:"jobId"`
	Status           string  `json:"status"`
	LastErrorCode    *string `json:"lastErrorCode,omitempty"`
	LastErrorMessage *string `json:"lastErrorMessage,omitempty"`
	// ProductCode/ProductMessage are the normal-UI projection (mandate
	// §35): the stable product vocabulary + safe text; the raw fields
	// above remain for operator diagnostics.
	ProductCode    *string `json:"productCode,omitempty"`
	ProductMessage *string `json:"productMessage,omitempty"`
}

func jobStatusEventFromRead(jobID string, read jobStatusRead) jobStatusEvent {
	event := jobStatusEvent{JobID: jobID, Status: read.Status}
	// Failure detail is meaningful terminal feedback (an actionable reason);
	// transient states stay bare.
	if isTerminalJobStatus(read.Status) {
		event.LastErrorCode = read.LastErrorCode
		event.LastErrorMessage = read.LastErrorMessage
		if product := productErrorFromFacts(read.Status, read.LastErrorCategory, read.LastErrorCode, read.LastErrorMessage); product != nil {
			event.ProductCode = &product.Code
			event.ProductMessage = &product.Message
		}
	}
	return event
}

// isTerminalJobStatus reports whether a durable job status ends the
// observation (the job state machine has no further transitions).
func isTerminalJobStatus(status string) bool {
	switch status {
	case StatusSucceeded, StatusFailed, StatusCancelled, StatusAmbiguous:
		return true
	}
	return false
}

// streamJob serves GET /api/message/jobs/{jobId}/stream — the manual-send
// observation stream (see the file comment for the durability model).
func (h *Handler) streamJob(w http.ResponseWriter, r *http.Request) {
	jobID, err := requireUUID(r.PathValue("jobId"), "job")
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}

	// Authorization precedes the subscription: the permission middleware
	// authenticated the session and enforced messages.read; the job must
	// also exist (a 404 BEFORE any stream bytes, so a bad id can never open
	// a stream).
	readCtx, cancelRead := context.WithTimeout(r.Context(), h.streamTiming.ReadBudget)
	current, found, err := h.service.readJobStatus(readCtx, jobID)
	cancelRead()
	if err != nil {
		httpapi.WriteError(w, r, err)
		return
	}
	if !found {
		httpapi.WriteError(w, r, apperrors.New("API_NOT_FOUND", 404, apperrors.CategoryNotFound, "Message job not found."))
		return
	}

	stream, err := sse.Begin(w, h.streams)
	if err != nil {
		switch {
		case errors.Is(err, sse.ErrCapacity):
			httpapi.WriteError(w, r, apperrors.New("SSE_CAPACITY_REACHED", http.StatusServiceUnavailable, apperrors.CategoryDependency,
				"Too many live update streams are open. Let an in-flight send finish and try again.").WithRetryable(true))
		case errors.Is(err, sse.ErrClosed):
			httpapi.WriteError(w, r, apperrors.New("SERVER_SHUTTING_DOWN", http.StatusServiceUnavailable, apperrors.CategoryRuntimeInvariant,
				"The server is shutting down; please retry once it is back."))
		default:
			// The client vanished before the first flush — nothing to answer.
			return
		}
		return
	}
	defer stream.Finish()

	emit := func(event jobStatusEvent) error {
		payload, marshalErr := json.Marshal(event)
		if marshalErr != nil {
			return marshalErr
		}
		return stream.WriteEvent("status", payload)
	}

	// The current durable state is ALWAYS sent first: a reconnecting client
	// repairs its view from PostgreSQL, not from a missed event history.
	last := current.Status
	if err := emit(jobStatusEventFromRead(jobID, current)); err != nil {
		return // client gone
	}
	if isTerminalJobStatus(current.Status) {
		return
	}

	timing := h.streamTiming
	ticker := time.NewTicker(timing.Tick)
	defer ticker.Stop()
	readErrors := 0
	for {
		select {
		case <-r.Context().Done():
			return // client disconnected
		case <-stream.Done():
			return // graceful shutdown
		case <-ticker.C:
			readCtx, cancelRead := context.WithTimeout(r.Context(), timing.ReadBudget)
			current, found, err := h.service.readJobStatus(readCtx, jobID)
			cancelRead()
			if err != nil {
				readErrors++
				// Transient read trouble does not end an otherwise healthy
				// observation; sustained database failure does (the client
				// reconnects and re-reads current state).
				if readErrors >= timing.MaxReadErrors {
					return
				}
				continue
			}
			readErrors = 0
			if !found {
				// The row disappeared (retention cleanup); nothing more to
				// observe — finish cleanly without an event.
				return
			}
			if current.Status != last {
				if err := emit(jobStatusEventFromRead(jobID, current)); err != nil {
					return
				}
				last = current.Status
				if isTerminalJobStatus(current.Status) {
					return
				}
				continue
			}
			if err := stream.WriteKeepalive(timing.Keepalive); err != nil {
				return // client gone (write timeout)
			}
		}
	}
}
