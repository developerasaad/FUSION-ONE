// Copyright (c) 2026 developerasaad
// All rights reserved.

// Package origin holds the ONE trusted-frontend-origin authority shared by
// the CORS middleware and the unsafe-request Origin/CSRF validation (they
// must never drift apart). It is deliberately dependency-free so both the
// configuration loader and the HTTP platform layer can use it without
// import cycles.
//
// Identity is scheme + host + port, matched EXACTLY after normalization:
// no wildcards, no substring matching, no subdomain inference.
// http://localhost:3000 and http://localhost:3001 are different origins.
package origin

import (
	"fmt"
	"net/http"
	"net/url"
	"strings"
)

// TrustedOrigins is the parsed set of allowed frontend origins.
type TrustedOrigins struct {
	// origins are the normalized origins (lowercase scheme and host,
	// port explicit-or-absent as configured).
	origins []string
	// set enables exact membership checks.
	set map[string]struct{}
}

// NewTrustedOrigins parses comma-separated lists of exact origins. Each
// entry must be a bare origin: http/https scheme, non-empty host, and no
// path, query, fragment, or userinfo. Invalid entries are rejected with a
// descriptive error (configuration must fail loudly, never silently drop).
// Duplicate entries (after normalization) are collapsed. An empty result
// is valid (development only — grants no trust).
func NewTrustedOrigins(raw ...string) (*TrustedOrigins, error) {
	seen := make(map[string]struct{})
	var origins []string
	for _, entry := range raw {
		for _, part := range strings.Split(entry, ",") {
			value := strings.TrimSpace(part)
			if value == "" {
				continue
			}
			normalized, err := NormalizeOrigin(value)
			if err != nil {
				return nil, err
			}
			if _, dup := seen[normalized]; dup {
				continue
			}
			seen[normalized] = struct{}{}
			origins = append(origins, normalized)
		}
	}
	if len(origins) == 0 {
		return &TrustedOrigins{}, nil
	}
	return &TrustedOrigins{origins: origins, set: seen}, nil
}

// NormalizeOrigin validates and normalizes one origin to
// lowercase-scheme://lowercase-host form (the host keeps its explicit port
// when configured; Origin headers always carry non-default ports).
func NormalizeOrigin(value string) (string, error) {
	u, err := url.Parse(value)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return "", fmt.Errorf("invalid allowed origin %q: must be an origin like https://app.example.com", value)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return "", fmt.Errorf("invalid allowed origin %q: scheme must be http or https", value)
	}
	if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		return "", fmt.Errorf("invalid allowed origin %q: must be a bare origin (no path, query, fragment, or credentials)", value)
	}
	if strings.Contains(u.Host, "*") {
		return "", fmt.Errorf("invalid allowed origin %q: wildcard hosts are not supported (exact origins only)", value)
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host), nil
}

// Origins returns the configured origins (normalized).
func (t *TrustedOrigins) Origins() []string {
	if t == nil {
		return nil
	}
	return append([]string(nil), t.origins...)
}

// Empty reports whether no origins are configured. An empty authority
// disables the origin check (development only — the caller logs that
// loudly) and grants no CORS permission.
func (t *TrustedOrigins) Empty() bool {
	return t == nil || len(t.origins) == 0
}

// Allows reports whether one Origin header value is trusted (exact match
// after normalization). Malformed values are never trusted.
func (t *TrustedOrigins) Allows(value string) bool {
	if t == nil || t.set == nil || value == "" {
		return false
	}
	normalized, err := NormalizeOrigin(value)
	if err != nil {
		return false
	}
	_, ok := t.set[normalized]
	return ok
}

// RequestTrusted reports whether an unsafe-method request demonstrably
// originated from a trusted frontend: the Origin header (preferred) or the
// Referer origin must match a trusted origin exactly. Requests carrying
// neither header are NOT trusted — the check fails closed.
func (t *TrustedOrigins) RequestTrusted(r *http.Request) bool {
	if t == nil || t.set == nil {
		return false
	}
	if value := r.Header.Get("Origin"); value != "" {
		return t.Allows(value)
	}
	if referer := r.Header.Get("Referer"); referer != "" {
		if u, err := url.Parse(referer); err == nil && u.Scheme != "" && u.Host != "" {
			return t.Allows(u.Scheme + "://" + u.Host)
		}
	}
	return false
}

// ClientIdentityHeader is the canonical request header through which the
// FIRST-PARTY NATIVE application transports (the Android/iOS React Native
// clients built from this repository) identify themselves on unsafe
// methods: the native transport seam of the trusted-frontend authority.
const ClientIdentityHeader = "X-FusionOne-Client"

// firstPartyClientValues is the CLOSED vocabulary of accepted
// ClientIdentityHeader values — one per first-party native platform
// (React Native's Platform.OS). Anything else is not a first-party
// native client and is rejected.
var firstPartyClientValues = map[string]struct{}{
	"android": {},
	"ios":     {},
}

// FirstPartyClient reports whether the request carries the FIRST-PARTY
// NATIVE client identity marker on the canonical header with an accepted
// platform value.
//
// WHY THIS EXISTS (the native CSRF seam, decided against the four-lens
// evaluation the correction mandate requires):
//
//  1. Browser threat model. The unsafe-method Origin check exists to stop
//     hostile SITES driving the user's BROWSER (ambient cookie authority).
//     A native application is not a browser-mediated requester; for
//     non-browser clients the Origin header carries no evidence at all —
//     any HTTP client can set it to any value, and such clients hold none
//     of the user's browser cookies, so CSRF does not apply to them. The
//     previous seam (the native transport declaring the API origin, with
//     the operator registering that origin in FUSIONONE_ALLOWED_ORIGINS)
//     therefore provided zero security while requiring a per-environment
//     allowlist entry kept in lockstep with the API base — the exact
//     operational coupling that produced the operator's 403
//     CSRF_ORIGIN_REJECTED login failure on a correctly built app.
//
//  2. CORS preflight enforcement (why browsers cannot forge this marker).
//     A page may only attach non-safelisted request headers when the
//     server's preflight answer lists them in Access-Control-Allow-Headers
//     (or "*"; this API never uses a wildcard). This API's preflight
//     allowlist is exactly "Content-Type, If-None-Match" — the marker is
//     NEVER granted, so a hostile site cannot construct a fetch that
//     carries it (and fetch mode "no-cors" forbids custom headers
//     entirely). Browser-mediated requests keep the FULL Origin
//     requirement; the marker is unreachable for them.
//
//  3. Cookie semantics. The marker is NOT a credential and NOT proof of
//     authentication: the HttpOnly opaque server-owned fusion_session
//     cookie remains the ONLY authentication. Session validation,
//     expiry, revocation and every authorization gate run AFTER and
//     independently of this check — a marker-bearing request without a
//     valid session is still rejected 401.
//
//  4. Native session transport. React Native's fetch persists and
//     re-attaches the session cookie through the platform cookie store and
//     attaches this marker centrally in its ONE transport adapter on
//     every unsafe method; no per-screen or per-domain wiring exists, so
//     login, OTP verification and resend, every authenticated mutation,
//     uploads and downloads, document acquisition, password and email
//     management, and logout all ride the same seam.
//
// Non-browser attackers can forge this header exactly as they could forge
// an Origin; CSRF protection never defended against them (they hold no
// ambient cookies), so the security posture is unchanged for the threat
// the gate addresses while the operator-side origin configuration becomes
// purely a browser/Tauri concern.
func FirstPartyClient(r *http.Request) bool {
	value := r.Header.Get(ClientIdentityHeader)
	if value == "" {
		return false
	}
	_, ok := firstPartyClientValues[value]
	return ok
}
