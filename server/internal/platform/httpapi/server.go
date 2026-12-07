// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package httpapi assembles the FUSION ONE HTTP server: the router, the
// cross-cutting middleware (request ids, access logging, panic recovery,
// body limits), the canonical error envelope, and the health endpoints.
// Domain packages mount their routes onto the Router.
package httpapi

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/database"
	"fusionone.com/server/internal/platform/origin"
)

// ServerVersion is the server build version. The default identifies the
// source tree; release builds (scripts/build-linux-amd64.sh) stamp the git
// commit via -ldflags -X.
var ServerVersion = "1.0.0"

// Dependencies carries the platform services the HTTP layer needs.
type Dependencies struct {
	Config *config.Config
	Logger *slog.Logger
	DB     *database.Pool
}

// Health registers the service banner (also serving as the JSON not-found
// catch-all for unknown paths) and the health endpoints. The optional
// readiness probe (nil to skip) is bounded to three seconds.
func Health(router *Router, version string, readiness func(ctx context.Context) error) {
	registerHealth(router, version, readiness)
}

// APINotFound registers the /api/ subtree catch-all so unmatched API paths
// receive the canonical envelope.
func APINotFound(router *Router) {
	router.HandleFunc("/api/", func(w http.ResponseWriter, r *http.Request) {
		WriteError(w, r, notFoundAPI())
	})
}

// Handler wraps the router with the cross-cutting middleware chain. The
// CORS middleware runs OUTERMOST so every response — including API
// 404/405 envelopes, errors, and SSE streams — carries the correct CORS
// metadata for trusted origins.
func Handler(deps Dependencies, router *Router) http.Handler {
	trusted, err := origin.NewTrustedOrigins(strings.Join(deps.Config.AllowedOrigins, ","))
	if err != nil {
		// Configuration validation already rejected invalid origins at
		// boot; this is a belt-and-suspenders hard failure.
		panic("httpapi: invalid allowed origins: " + err.Error())
	}
	return chain(router,
		CORS(trusted),
		recoverPanic(deps.Logger),
		requestID,
		injectLogger(deps.Logger),
		accessLog(deps.Logger),
		bodyLimit(DefaultMaxRequestBodyBytes),
	)
}

// Listen creates the *http.Server with conservative timeouts for the
// small-VM target.
func Listen(deps Dependencies, handler http.Handler) *http.Server {
	return &http.Server{
		Addr:              httpAddr(deps.Config),
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       60 * time.Second,
		WriteTimeout:      120 * time.Second,
		IdleTimeout:       120 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
}
