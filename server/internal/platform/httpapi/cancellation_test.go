// Copyright (c) 2026 developerasaad
// All rights reserved.

// Tests for the client-disconnect cancellation semantics (audit §18 item 5,
// backend half): a canceled request context must surface as a 499-class
// WARN outcome, never as an ERROR 500; genuine errors stay errors.
package httpapi

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/logging"
)

// logEntry is one captured log line.
type logEntry struct {
	level slog.Level
	msg   string
	attrs map[string]any
}

// captureLogger records entries for the httpapi.Logger interface.
type captureLogger struct{ entries []logEntry }

func (l *captureLogger) log(level slog.Level, msg string, args ...any) {
	attrs := make(map[string]any, len(args)/2)
	for i := 0; i+1 < len(args); i += 2 {
		attrs[args[i].(string)] = args[i+1]
	}
	l.entries = append(l.entries, logEntry{level: level, msg: msg, attrs: attrs})
}

func (l *captureLogger) Debug(msg string, args ...any) { l.log(slog.LevelDebug, msg, args...) }
func (l *captureLogger) Info(msg string, args ...any)  { l.log(slog.LevelInfo, msg, args...) }
func (l *captureLogger) Warn(msg string, args ...any)  { l.log(slog.LevelWarn, msg, args...) }
func (l *captureLogger) Error(msg string, args ...any) { l.log(slog.LevelError, msg, args...) }

// captureHandler records slog records (WriteError resolves the logger from
// the request context as a *slog.Logger).
type captureHandler struct{ logger *captureLogger }

func (h captureHandler) Enabled(_ context.Context, _ slog.Level) bool { return true }

func (h captureHandler) Handle(_ context.Context, r slog.Record) error {
	attrs := make(map[string]any, r.NumAttrs())
	r.Attrs(func(a slog.Attr) bool {
		attrs[a.Key] = a.Value.Any()
		return true
	})
	h.logger.entries = append(h.logger.entries, logEntry{level: r.Level, msg: r.Message, attrs: attrs})
	return nil
}

func (h captureHandler) WithAttrs(_ []slog.Attr) slog.Handler { return h }
func (h captureHandler) WithGroup(_ string) slog.Handler      { return h }

// canceledRequest returns a request whose context is already canceled (the
// state net/http produces when the client disconnects mid-request).
func canceledRequest(t *testing.T, logger *captureLogger) *http.Request {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	req := httptest.NewRequest(http.MethodGet, "/api/slow-endpoint", nil)
	return req.WithContext(logging.WithLogger(ctx, slog.New(captureHandler{logger: logger})))
}

// TestWriteErrorClientDisconnectIs499NotError500 pins the cancellation
// contract: a context.Canceled failure (the DB-step wrapper's InternalError
// cause on client disconnect) renders 499 CLIENT_DISCONNECTED and logs at
// WARN — not ERROR 500.
func TestWriteErrorClientDisconnectIs499NotError500(t *testing.T) {
	logger := &captureLogger{}
	req := canceledRequest(t, logger)
	rec := httptest.NewRecorder()

	WriteError(rec, req, apperrors.InternalError().WithCause(context.Canceled))

	if rec.Code != StatusClientClosedRequest {
		t.Fatalf("status = %d, want %d (499-class client disconnect)", rec.Code, StatusClientClosedRequest)
	}
	var body errorBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatalf("response is not valid JSON: %v", err)
	}
	if body.Error.Code != "CLIENT_DISCONNECTED" {
		t.Fatalf("code = %q, want CLIENT_DISCONNECTED", body.Error.Code)
	}
	if len(logger.entries) != 1 {
		t.Fatalf("logged %d entries, want 1: %+v", len(logger.entries), logger.entries)
	}
	entry := logger.entries[0]
	if entry.level != slog.LevelWarn {
		t.Fatalf("log level = %v, want WARN", entry.level)
	}
	// slog normalizes integers to int64 in Attr.Value.Any().
	if entry.msg != "client disconnected" || entry.attrs["status"] != int64(StatusClientClosedRequest) {
		t.Fatalf("unexpected log entry: %+v", entry)
	}
}

// TestWriteErrorGenuineErrorsStayErrors pins the counter-case: a real
// failure (or a canceled context whose error is NOT context.Canceled)
// keeps the ERROR 500 contract.
func TestWriteErrorGenuineErrorsStayErrors(t *testing.T) {
	t.Run("plain failure", func(t *testing.T) {
		logger := &captureLogger{}
		req := httptest.NewRequest(http.MethodGet, "/api/slow-endpoint", nil)
		req = req.WithContext(logging.WithLogger(req.Context(), slog.New(captureHandler{logger: logger})))
		rec := httptest.NewRecorder()

		WriteError(rec, req, errPlain("boom"))

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d, want 500", rec.Code)
		}
		if len(logger.entries) != 1 || logger.entries[0].level != slog.LevelError {
			t.Fatalf("genuine failure must log at ERROR, got %+v", logger.entries)
		}
	})

	t.Run("canceled context with an unrelated error", func(t *testing.T) {
		logger := &captureLogger{}
		req := canceledRequest(t, logger)
		rec := httptest.NewRecorder()

		WriteError(rec, req, errPlain("real database failure"))

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("status = %d, want 500 (not a disconnect-caused error)", rec.Code)
		}
		if len(logger.entries) != 1 || logger.entries[0].level != slog.LevelError {
			t.Fatalf("unrelated failure must log at ERROR, got %+v", logger.entries)
		}
	})
}

// TestAccessLogClientDisconnect pins the request logger: when the request
// context dies mid-handler (client disconnect), the access line reports
// the 499-class outcome at WARN instead of the undeliverable status.
func TestAccessLogClientDisconnect(t *testing.T) {
	logger := &captureLogger{}
	var cancel context.CancelFunc
	handler := accessLog(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusInternalServerError) // never reaches the client
		cancel()
	}))

	ctx, c := context.WithCancel(context.Background())
	cancel = c
	req := httptest.NewRequest(http.MethodGet, "/api/slow-endpoint", nil).WithContext(ctx)
	handler.ServeHTTP(httptest.NewRecorder(), req)

	if len(logger.entries) != 1 {
		t.Fatalf("logged %d entries, want 1: %+v", len(logger.entries), logger.entries)
	}
	entry := logger.entries[0]
	if entry.level != slog.LevelWarn || entry.msg != "client disconnected" {
		t.Fatalf("expected WARN client disconnected, got %+v", entry)
	}
	if entry.attrs["status"] != StatusClientClosedRequest {
		t.Fatalf("access status = %v, want %d", entry.attrs["status"], StatusClientClosedRequest)
	}

	// The normal path keeps logging INFO with the real status.
	logger.entries = nil
	handler2 := accessLog(logger)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	handler2.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/api/things", nil))
	if len(logger.entries) != 1 || logger.entries[0].level != slog.LevelInfo || logger.entries[0].attrs["status"] != http.StatusOK {
		t.Fatalf("normal requests must keep the INFO access line, got %+v", logger.entries)
	}
}
