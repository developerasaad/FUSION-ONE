// Copyright (c) 2026 developerasaad
// All rights reserved.

package authentication

import (
	"net/http"
	"testing"
	"time"
)

func TestCookieConfigFor(t *testing.T) {
	cases := []struct {
		name       string
		production bool
		sameSite   string
		wantName   string
		wantSecure bool
		wantSite   http.SameSite
	}{
		{
			name:       "development lax (the localhost:3000 → localhost:3001 topology)",
			production: false,
			sameSite:   "lax",
			wantName:   developmentCookieName,
			wantSecure: false,
			wantSite:   http.SameSiteLaxMode,
		},
		{
			name:       "production lax (sibling domains, same site)",
			production: true,
			sameSite:   "lax",
			wantName:   productionCookieName,
			wantSecure: true,
			wantSite:   http.SameSiteLaxMode,
		},
		{
			name:       "development none (genuinely cross-site pair: Secure forced)",
			production: false,
			sameSite:   "none",
			wantName:   developmentCookieName,
			wantSecure: true,
			wantSite:   http.SameSiteNoneMode,
		},
		{
			name:       "production none",
			production: true,
			sameSite:   "none",
			wantName:   productionCookieName,
			wantSecure: true,
			wantSite:   http.SameSiteNoneMode,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg := CookieConfigFor(tc.production, tc.sameSite)
			if cfg.Name != tc.wantName {
				t.Errorf("Name = %q, want %q", cfg.Name, tc.wantName)
			}
			if cfg.Secure != tc.wantSecure {
				t.Errorf("Secure = %v, want %v", cfg.Secure, tc.wantSecure)
			}
			if cfg.SameSite != tc.wantSite {
				t.Errorf("SameSite = %v, want %v", cfg.SameSite, tc.wantSite)
			}
		})
	}
}

// TestExpiredCookieConsistentWithSessionCookie verifies the logout (deletion)
// cookie matches the login cookie's Name, Path, Secure, SameSite, and HttpOnly
// attributes. A browser only expires a cookie whose attributes match the one
// it stored; a mismatched attribute (e.g. a different SameSite on logout)
// creates a SECOND cookie instead of deleting the first, leaving the session
// cookie live. MaxAge is the one intentional difference (-1 = delete now vs the
// session lifetime). This covers the cross-origin logout test (mandate §28 /
// §26 "logout cookie deletion attributes consistent with login cookie") for
// every cookie topology (dev/production × lax/none).
func TestExpiredCookieConsistentWithSessionCookie(t *testing.T) {
	cases := []struct {
		name       string
		production bool
		sameSite   string
	}{
		{"development lax", false, "lax"},
		{"production lax", true, "lax"},
		{"development none", false, "none"},
		{"production none", true, "none"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &Handler{cookie: CookieConfigFor(tc.production, tc.sameSite)}
			session := h.sessionCookie("opaque-token", 30*time.Minute)
			expired := h.expiredCookie()
			if expired.Name != session.Name {
				t.Errorf("Name mismatch: expired=%q session=%q (browser would not delete the right cookie)", expired.Name, session.Name)
			}
			if expired.Path != session.Path {
				t.Errorf("Path mismatch: expired=%q session=%q", expired.Path, session.Path)
			}
			if expired.Secure != session.Secure {
				t.Errorf("Secure mismatch: expired=%v session=%v", expired.Secure, session.Secure)
			}
			if expired.SameSite != session.SameSite {
				t.Errorf("SameSite mismatch: expired=%v session=%v", expired.SameSite, session.SameSite)
			}
			if expired.HttpOnly != session.HttpOnly {
				t.Errorf("HttpOnly mismatch: expired=%v session=%v", expired.HttpOnly, session.HttpOnly)
			}
			if expired.MaxAge != -1 {
				t.Errorf("expired MaxAge = %d, want -1 (delete immediately)", expired.MaxAge)
			}
			if session.MaxAge <= 0 {
				t.Errorf("session MaxAge = %d, want a positive lifetime", session.MaxAge)
			}
		})
	}
}
