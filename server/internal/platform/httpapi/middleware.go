// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"log/slog"
	"net/http"
	"runtime"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
	"fusionone.com/server/internal/platform/logging"
)

// DefaultMaxRequestBodyBytes bounds request bodies for unsafe methods:
// 12 MiB gives the 10 MiB document cap its multipart framing headroom
// (the document handlers enforce the real file-part limit while
// streaming); JSON APIs stay far below this.
const DefaultMaxRequestBodyBytes = 12 << 20

// Logger is the minimal logging surface middleware needs (satisfied by
// *slog.Logger).
type Logger interface {
	Debug(msg string, args ...any)
	Info(msg string, args ...any)
	Warn(msg string, args ...any)
	Error(msg string, args ...any)
}

// middleware wraps an http.Handler with cross-cutting behavior.
type middleware func(next http.Handler) http.Handler

// chain applies middlewares left-to-right (first listed runs outermost).
func chain(handler http.Handler, middlewares ...middleware) http.Handler {
	for i := len(middlewares) - 1; i >= 0; i-- {
		handler = middlewares[i](handler)
	}
	return handler
}

// requestIDKey is the context key for the per-request correlation id.
type requestIDKey struct{}

// NewRequestID generates a fresh request correlation id (req_ + 16 hex).
func NewRequestID() string {
	buf := make([]byte, 8)
	if _, err := rand.Read(buf); err != nil {
		// crypto/rand failure is effectively fatal for a request id;
		// fall back to a timestamp-derived value rather than panicking.
		return "req_" + hex.EncodeToString([]byte(time.Now().Format("150405.000000000")))
	}
	return "req_" + hex.EncodeToString(buf)
}

// RequestIDFromContext returns the request correlation id.
func RequestIDFromContext(ctx context.Context) string {
	if id, ok := ctx.Value(requestIDKey{}).(string); ok {
		return id
	}
	return ""
}

func withRequestID(ctx context.Context, id string) context.Context {
	return context.WithValue(ctx, requestIDKey{}, id)
}

// requestID assigns a correlation id, exposes it on the response, and
// stores it in the request context.
func requestID(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := NewRequestID()
		w.Header().Set("x-request-id", id)
		next.ServeHTTP(w, r.WithContext(withRequestID(r.Context(), id)))
	})
}

// recoverPanic converts handler panics into a safe 500 response. The stack
// is logged internally; nothing sensitive is exposed.
func recoverPanic(logger Logger) middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			defer func() {
				if rec := recover(); rec != nil {
					buf := make([]byte, 8192)
					n := runtime.Stack(buf, false)
					logger.Error("handler panic",
						"requestId", RequestIDFromContext(r.Context()),
						"method", r.Method,
						"path", r.URL.Path,
						"panic", rec,
						"stack", string(buf[:n]),
					)
					WriteError(w, r, apperrors.InternalError())
				}
			}()
			next.ServeHTTP(w, r)
		})
	}
}

// accessLog logs one line per request after completion. Health probes are
// logged at debug level to keep the info stream signal-dense. A canceled
// request context means the client disconnected mid-request (net/http
// cancels the context on connection close): the outcome is reported as the
// nginx-style 499 at WARN — never as the undeliverable status the handler
// happened to write, and never as an error (audit §18 item 5).
func accessLog(logger Logger) middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			start := time.Now()
			recorder := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
			next.ServeHTTP(recorder, r)
			duration := time.Since(start)

			attrs := []any{
				"requestId", RequestIDFromContext(r.Context()),
				"method", r.Method,
				"path", r.URL.Path,
				"durationMs", duration.Milliseconds(),
			}
			switch {
			case isHealthPath(r.URL.Path):
				logger.Debug("request", append(attrs, "status", recorder.status)...)
			case r.Context().Err() == context.Canceled:
				logger.Warn("client disconnected", append(attrs, "status", StatusClientClosedRequest)...)
			default:
				logger.Info("request", append(attrs, "status", recorder.status)...)
			}
		})
	}
}

// bodyLimit bounds request bodies for unsafe methods before handlers run.
func bodyLimit(maxBytes int64) middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Body != nil && r.Method != http.MethodGet && r.Method != http.MethodHead {
				r.Body = http.MaxBytesReader(w, r.Body, maxBytes)
			}
			next.ServeHTTP(w, r)
		})
	}
}

func isHealthPath(path string) bool {
	return path == "/health/live" || path == "/health/ready"
}

// statusRecorder captures the response status for access logging. It
// delegates everything else to the wrapped writer.
type statusRecorder struct {
	http.ResponseWriter
	status      int
	wroteHeader bool
}

// Unwrap reaches the underlying writer so http.NewResponseController can
// access its extended capabilities (Flush, SetWriteDeadline) through this
// wrapper — required by streaming responses (SSE) that must extend the
// server-wide write timeout.
func (r *statusRecorder) Unwrap() http.ResponseWriter {
	return r.ResponseWriter
}

func (r *statusRecorder) WriteHeader(status int) {
	if !r.wroteHeader {
		r.status = status
		r.wroteHeader = true
	}
	r.ResponseWriter.WriteHeader(status)
}

// writeJSON writes a JSON response body with the given status.
func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}

// injectLogger makes the server logger available to handlers through the
// request context.
func injectLogger(logger Logger) middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if slogLogger, ok := logger.(*slog.Logger); ok {
				r = r.WithContext(logging.WithLogger(r.Context(), slogLogger))
			}
			next.ServeHTTP(w, r)
		})
	}
}

// requestLogger returns the request-scoped logger (or the slog default).
func requestLogger(ctx context.Context) Logger {
	return logging.FromContext(ctx)
}

// ensure slog.Logger satisfies Logger at compile time.
var _ Logger = (*slog.Logger)(nil)
