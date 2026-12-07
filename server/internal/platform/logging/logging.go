// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package logging configures the server's structured logger.
//
// Production emits JSON on stderr; development emits readable text. The
// logger never receives secrets by construction: call sites log identities
// and codes, not credentials, tokens, or message payloads.
package logging

import (
	"context"
	"log/slog"
	"os"
)

// ServiceName identifies this service in every log line.
const ServiceName = "fusionone-server"

// New creates the root logger for the given environment and level.
func New(env, level string) *slog.Logger {
	var lvl slog.Level
	switch level {
	case "debug":
		lvl = slog.LevelDebug
	case "warn":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}

	opts := &slog.HandlerOptions{Level: lvl}
	var handler slog.Handler
	if env == "production" {
		handler = slog.NewJSONHandler(os.Stderr, opts)
	} else {
		handler = slog.NewTextHandler(os.Stderr, opts)
	}

	return slog.New(handler).With(slog.String("service", ServiceName))
}

// FromContext returns the logger stored in ctx, falling back to the default
// logger when none is present.
func FromContext(ctx context.Context) *slog.Logger {
	if logger, ok := ctx.Value(loggerKey{}).(*slog.Logger); ok && logger != nil {
		return logger
	}
	return slog.Default()
}

// WithLogger stores logger in ctx.
func WithLogger(ctx context.Context, logger *slog.Logger) context.Context {
	return context.WithValue(ctx, loggerKey{}, logger)
}

type loggerKey struct{}
