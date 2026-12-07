// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"context"
	"net/http"
	"time"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// registerHealth mounts the service banner (also serving as the JSON
// not-found catch-all for unknown paths) and the health endpoints. The
// optional readiness probe (nil to skip) is bounded to three seconds.
func registerHealth(router *Router, version string, readiness func(ctx context.Context) error) {
	router.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" && (r.Method == http.MethodGet || r.Method == http.MethodHead) {
			writeJSON(w, http.StatusOK, map[string]string{
				"service": "fusionone-server",
				"version": version,
				"status":  "running",
			})
			return
		}
		WriteError(w, r, apperrors.NotFound())
	})

	router.Handle(http.MethodGet, "/health/live", func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{
			"status":    "alive",
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
		})
	})

	router.Handle(http.MethodGet, "/health/ready", func(w http.ResponseWriter, r *http.Request) {
		if readiness != nil {
			ctx, cancel := context.WithTimeout(r.Context(), 3*time.Second)
			defer cancel()
			if err := readiness(ctx); err != nil {
				writeJSON(w, http.StatusServiceUnavailable, map[string]string{
					"status":    "unavailable",
					"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
				})
				return
			}
		}
		writeJSON(w, http.StatusOK, map[string]string{
			"status":    "ready",
			"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
		})
	})
}
