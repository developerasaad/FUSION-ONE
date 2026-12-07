// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"net/http"
	"strings"

	"fusionone.com/server/internal/platform/origin"
)

// The CORS contract for the FUSION ONE API. The frontend and the backend
// are separate origins: the browser needs explicit, credentialled
// cross-origin permission for every request class (JSON, uploads,
// downloads, SSE). This middleware is the ONE central implementation —
// domain handlers never set CORS headers themselves.
//
// Authority: the SAME TrustedOrigins set that drives the unsafe-request
// Origin/CSRF validation (origin.go). An origin trusted for CORS is
// trusted for CSRF and vice versa; the two can never drift apart.
//
// Strictness rules (mandate §11–§14):
//   - Access-Control-Allow-Origin echoes the EXACT incoming origin, only
//     when it is trusted — never "*", never substrings, never subdomains.
//   - Access-Control-Allow-Credentials: true — cookie sessions must ride
//     cross-origin requests.
//   - Vary: Origin on every response (the response differs by Origin;
//     without Vary an intermediary cache could poison cross-origin
//     clients).
//   - Preflight (OPTIONS + Access-Control-Request-Method) is answered
//     centrally, without invoking any business handler, with the methods
//     and headers the API actually uses.
//   - Disallowed origins receive no CORS permission; the browser blocks
//     the response. Non-browser clients are unaffected by CORS (the CSRF
//     origin check remains the server-side gate for unsafe methods).
const (
	// corsAllowMethods are the HTTP methods the API routes actually
	// register (GET, POST, PUT, DELETE — plus OPTIONS itself for
	// preflight). HEAD is served by GET handlers.
	corsAllowMethods = "GET, POST, PUT, DELETE, OPTIONS"
	// corsAllowHeaders are the request headers the frontend actually
	// sends beyond the CORS-safelisted set (Accept is safelisted;
	// If-None-Match is the PDF ETag revalidation header).
	corsAllowHeaders = "Content-Type, If-None-Match"
	// corsExposeHeaders are the response headers cross-origin browser
	// code must be able to read: the PDF ETag validator, download
	// filenames, the canonical document version, and the request
	// correlation id used in error diagnostics.
	corsExposeHeaders = "ETag, Content-Disposition, X-Request-ID, X-Document-Version"
)

// CORS returns the central credentialled CORS middleware for the trusted
// origins. It wraps the ENTIRE handler chain (outermost) so every response
// — including API 404/405 envelopes and errors — carries the correct CORS
// metadata for allowed origins.
func CORS(trusted *origin.TrustedOrigins) middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			// The response depends on the request's Origin header: mark
			// every response Vary: Origin (append, never clobber).
			varyOrigin(w)

			origin := r.Header.Get("Origin")
			if origin == "" || !trusted.Allows(origin) {
				// No Origin (same-origin navigation, server-to-server) or
				// an untrusted origin: grant no CORS permission. The
				// request still flows — CORS is a browser-read gate, not
				// an authentication layer; the CSRF origin check enforces
				// unsafe methods separately.
				next.ServeHTTP(w, r)
				return
			}

			// Trusted origin: grant the exact credentialled permission.
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")

			// Preflight: answer centrally — no business handler, no
			// authenticated state, no body.
			if r.Method == http.MethodOptions && r.Header.Get("Access-Control-Request-Method") != "" {
				w.Header().Set("Access-Control-Allow-Methods", corsAllowMethods)
				w.Header().Set("Access-Control-Allow-Headers", corsAllowHeaders)
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}

			// Actual cross-origin request (GET/POST/.../SSE): expose the
			// headers the frontend reads, then run the normal chain.
			w.Header().Set("Access-Control-Expose-Headers", corsExposeHeaders)
			next.ServeHTTP(w, r)
		})
	}
}

// varyOrigin appends Origin to the response's Vary header (idempotent).
func varyOrigin(w http.ResponseWriter) {
	existing := w.Header().Get("Vary")
	if existing == "" {
		w.Header().Set("Vary", "Origin")
		return
	}
	for _, part := range strings.Split(existing, ",") {
		if strings.EqualFold(strings.TrimSpace(part), "Origin") {
			return
		}
	}
	w.Header().Set("Vary", existing+", Origin")
}
