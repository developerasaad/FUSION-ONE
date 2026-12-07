// Copyright (c) 2026 developerasaad
// All rights reserved.

package authorization

import (
	"context"
	"net/http"
	"strings"
	"time"

	"fusionone.com/server/internal/platform/httpapi"
)

// authContextKey carries the authenticated session and user on the request
// context.
type authContextKey struct{}

// Authenticated is the per-request authentication state.
type Authenticated struct {
	Session *Session
	User    *User
	// Authentication provenance (every live session was created through
	// password + OTP MFA).
	AuthMethod           string     // "password_mfa"
	MFAChannel           string     // "email" | "whatsapp" (diagnostics/audit only)
	MFAVerifiedAt        *time.Time // when the login OTP was verified
	RecentVerificationAt *time.Time // the trusted recent-proof-of-identity timestamp (sensitive-operation gate)
}

// FromRequest returns the authenticated state, or nil when the request is
// unauthenticated.
func FromRequest(r *http.Request) *Authenticated {
	auth, _ := r.Context().Value(authContextKey{}).(*Authenticated)
	return auth
}

// RequireSession returns a middleware that rejects requests without a
// valid session. Handlers read the authenticated state with FromRequest.
func RequireSession(sessions *SessionService) func(http.HandlerFunc) http.HandlerFunc {
	return requireAuth(sessions, "")
}

// RequirePermission returns a middleware that additionally requires the
// authenticated user's role to carry the given permission. The permission
// is resolved live from PostgreSQL role_permissions (never from browser
// claims) — in the same single round trip as the session validation.
func RequirePermission(sessions *SessionService, permission string) func(http.HandlerFunc) http.HandlerFunc {
	return requireAuth(sessions, permission)
}

// requireAuth is the shared authentication gate: one database round trip
// resolves the session, the user, and (when permission is non-empty) the
// permission, rejecting the request with the canonical error otherwise.
func requireAuth(sessions *SessionService, permission string) func(http.HandlerFunc) http.HandlerFunc {
	return func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			sess, user, provenance, err := sessions.resolve(r.Context(), sessionCookie(r), permission)
			if err != nil {
				httpapi.WriteError(w, r, err)
				return
			}
			ctx := context.WithValue(r.Context(), authContextKey{}, &Authenticated{
				Session:              sess,
				User:                 user,
				AuthMethod:           provenance.AuthMethod,
				MFAChannel:           provenance.MFAChannel,
				MFAVerifiedAt:        provenance.MFAVerifiedAt,
				RecentVerificationAt: provenance.RecentVerificationAt,
			})
			next(w, r.WithContext(ctx))
		}
	}
}

// OptionalSession returns a middleware that resolves the session when a
// valid session cookie is present and passes it to the handler through
// FromRequest — without ever rejecting the request. For endpoints that act
// on the current session when one exists but must stay idempotent without
// one (logout): an absent, expired, or invalid cookie still reaches the
// handler, exactly like an unauthenticated request.
func OptionalSession(sessions *SessionService) func(http.HandlerFunc) http.HandlerFunc {
	return func(next http.HandlerFunc) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			if raw := sessionCookie(r); raw != "" {
				if sess, user, provenance, err := sessions.resolve(r.Context(), raw, ""); err == nil {
					ctx := context.WithValue(r.Context(), authContextKey{}, &Authenticated{
						Session:              sess,
						User:                 user,
						AuthMethod:           provenance.AuthMethod,
						MFAChannel:           provenance.MFAChannel,
						MFAVerifiedAt:        provenance.MFAVerifiedAt,
						RecentVerificationAt: provenance.RecentVerificationAt,
					})
					r = r.WithContext(ctx)
				}
			}
			next(w, r)
		}
	}
}

// sessionCookie reads the session token from the request cookie.
func sessionCookie(r *http.Request) string {
	// Cookie names are configurable for the dev HTTP preview; accept both
	// the production __Host- name and the dev fallback.
	for _, name := range []string{"__Host-fusion_session", "fusion_session"} {
		if c, err := r.Cookie(name); err == nil && c.Value != "" {
			return c.Value
		}
	}
	return ""
}

// ClientIP returns a best-effort client address for rate limiting and
// attribution (first X-Forwarded-For hop, else RemoteAddr).
func ClientIP(r *http.Request) string {
	if fwd := r.Header.Get("X-Forwarded-For"); fwd != "" {
		if i := strings.IndexByte(fwd, ','); i >= 0 {
			return strings.TrimSpace(fwd[:i])
		}
		return strings.TrimSpace(fwd)
	}
	if i := strings.LastIndexByte(r.RemoteAddr, ':'); i > 0 {
		return r.RemoteAddr[:i]
	}
	return r.RemoteAddr
}
