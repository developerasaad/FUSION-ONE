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
