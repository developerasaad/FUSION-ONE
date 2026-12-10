// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"net/http"

	"fusionone.com/server/internal/platform/origin"

	apperrors "fusionone.com/server/internal/platform/errors"
)

// OriginValidation returns the unsafe-request Origin/Referer enforcement
// (CSRF defense-in-depth on top of SameSite cookies), driven by the SAME
// trusted-origin authority as the CORS middleware (platform/origin), plus
// the FIRST-PARTY NATIVE client seam (origin.FirstPartyClient — the
// X-FusionOne-Client marker, unreachable for browser-mediated requests by
// CORS preflight construction).
//
// Safe methods pass through. Unsafe methods must demonstrate a trusted
// frontend by EITHER of exactly two routes:
//
//   - a browser/Tauri origin: an Origin header (or Referer origin) exactly
//     matching a configured origin (browsers attach Origin themselves and
//     a page cannot script it); or
//   - the first-party native client identity: the canonical marker header
//     with an accepted platform value (the React Native transport attaches
//     it centrally on every unsafe method; browsers cannot attach it
//     without a preflight grant the server never gives — see the security
//     analysis on origin.FirstPartyClient).
//
// Requests demonstrating NEITHER are rejected — the check fails closed.
// The marker is not a credential: every authentication and authorization
// gate still runs after and independently of this middleware. When no
// origins are configured the check is disabled — only acceptable in
// development, and the caller logs that loudly.
func OriginValidation(trusted *origin.TrustedOrigins) func(http.HandlerFunc) http.HandlerFunc {
	return func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if trusted.Empty() || isSafeMethod(r.Method) || trusted.RequestTrusted(r) || origin.FirstPartyClient(r) {
				next(w, r)
				return
			}
			WriteError(w, r, originRejected())
		}
	}
}

func isSafeMethod(method string) bool {
	return method == http.MethodGet || method == http.MethodHead || method == http.MethodOptions
}

func originRejected() *apperrors.Error {
	return apperrors.New("CSRF_ORIGIN_REJECTED", 403, apperrors.CategoryAuthorization,
		"Request blocked: the request did not originate from the application.")
}
