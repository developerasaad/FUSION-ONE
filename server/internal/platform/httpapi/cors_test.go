// Copyright (c) 2026 developerasaad
// All rights reserved.

package httpapi

import (
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"

	"fusionone.com/server/internal/platform/config"
	"fusionone.com/server/internal/platform/origin"
)

// testLogger returns a quiet logger for middleware-chain tests.
func testLogger() *slog.Logger {
	return slog.New(slog.DiscardHandler)
}

// corsTestServer builds the real middleware chain (CORS outermost, exactly
// as httpapi.Handler wires it) around a trivial echo handler.
func corsTestServer(t *testing.T, origins string) http.Handler {
	t.Helper()
	trusted, err := origin.NewTrustedOrigins(origins)
	if err != nil {
		t.Fatalf("test trusted origins: %v", err)
	}
	var handler http.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Document-Version", "v1")
		w.Header().Set("ETag", `"v1"`)
		w.Header().Set("Content-Disposition", `attachment; filename="a.pdf"`)
		w.WriteHeader(http.StatusOK)
	})
	handler = chain(handler, CORS(trusted))
	return handler
}

func TestCORSPreflightAllowedOrigins(t *testing.T) {
	server := corsTestServer(t, "http://localhost:3000,https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai")
	for _, origin := range []string{
		"http://localhost:3000",
		"https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai",
	} {
		for _, method := range []string{http.MethodGet, http.MethodPost, http.MethodPut, http.MethodDelete} {
			r := httptest.NewRequest(http.MethodOptions, "/api/sales", nil)
			r.Header.Set("Origin", origin)
			r.Header.Set("Access-Control-Request-Method", method)
			r.Header.Set("Access-Control-Request-Headers", "content-type")
			w := httptest.NewRecorder()
			server.ServeHTTP(w, r)

			if w.Code != http.StatusNoContent {
				t.Errorf("preflight %s from %s: status %d, want 204 (no business handler may run)", method, origin, w.Code)
			}
			if got := w.Header().Get("Access-Control-Allow-Origin"); got != origin {
				t.Errorf("preflight %s from %s: Allow-Origin = %q, want the exact origin", method, origin, got)
			}
			if got := w.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
				t.Errorf("preflight from %s: Allow-Credentials = %q, want true", origin, got)
			}
			if got := w.Header().Get("Vary"); got != "Origin" {
				t.Errorf("preflight from %s: Vary = %q, want Origin", origin, got)
			}
			if methods := w.Header().Get("Access-Control-Allow-Methods"); methods != "GET, POST, PUT, DELETE, OPTIONS" {
				t.Errorf("Allow-Methods = %q", methods)
			}
			if headers := w.Header().Get("Access-Control-Allow-Headers"); headers != "Content-Type, If-None-Match" {
				t.Errorf("Allow-Headers = %q", headers)
			}
			if w.Body.Len() != 0 {
				t.Errorf("preflight must not carry a body, got %q", w.Body.String())
			}
		}
	}
}

func TestCORSPreflightDisallowedOrigins(t *testing.T) {
	server := corsTestServer(t, "http://localhost:3000,https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai")
	disallowed := []string{
		"https://evil.example",
		"http://localhost:3002",  // different port = different origin
		"https://localhost:3000", // different scheme = different origin
		// Suffix/prefix lookalikes.
		"https://evil-preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai",
		"https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai.evil.com",
	}
	for _, origin := range disallowed {
		r := httptest.NewRequest(http.MethodOptions, "/api/sales", nil)
		r.Header.Set("Origin", origin)
		r.Header.Set("Access-Control-Request-Method", http.MethodPost)
		w := httptest.NewRecorder()
		server.ServeHTTP(w, r)

		if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
			t.Errorf("disallowed origin %q: Allow-Origin = %q, want none", origin, got)
		}
		if got := w.Header().Get("Access-Control-Allow-Credentials"); got != "" {
			t.Errorf("disallowed origin %q: Allow-Credentials = %q, want none", origin, got)
		}
		if got := w.Header().Get("Access-Control-Allow-Methods"); got != "" {
			t.Errorf("disallowed origin %q: Allow-Methods granted: %q", origin, got)
		}
	}
}

func TestCORSActualRequestAllowedOrigin(t *testing.T) {
	server := corsTestServer(t, "http://localhost:3000")
	r := httptest.NewRequest(http.MethodGet, "/api/documents/sale/1", nil)
	r.Header.Set("Origin", "http://localhost:3000")
	w := httptest.NewRecorder()
	server.ServeHTTP(w, r)

	if w.Code != http.StatusOK {
		t.Fatalf("status %d, want 200 (CORS must not block actual requests)", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:3000" {
		t.Errorf("Allow-Origin = %q, want the exact origin", got)
	}
	if got := w.Header().Get("Access-Control-Allow-Credentials"); got != "true" {
		t.Errorf("Allow-Credentials = %q, want true", got)
	}
	if got := w.Header().Get("Vary"); got != "Origin" {
		t.Errorf("Vary = %q, want Origin", got)
	}
	// The headers the frontend must be able to READ cross-origin.
	exposed := w.Header().Get("Access-Control-Expose-Headers")
	for _, want := range []string{"ETag", "Content-Disposition", "X-Request-ID", "X-Document-Version"} {
		found := false
		for _, part := range splitComma(exposed) {
			if part == want {
				found = true
				break
			}
		}
		if !found {
			t.Errorf("Expose-Headers %q must include %s", exposed, want)
		}
	}
}

func TestCORSActualRequestDisallowedAndNoOrigin(t *testing.T) {
	server := corsTestServer(t, "http://localhost:3000")

	// Disallowed origin: the request still executes (CORS is a browser-read
	// gate; the CSRF layer is the server-side enforcement) but receives NO
	// CORS permission headers — the browser blocks the response.
	r := httptest.NewRequest(http.MethodGet, "/api/sales", nil)
	r.Header.Set("Origin", "https://evil.example")
	w := httptest.NewRecorder()
	server.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d, want 200 (server-side execution is unchanged)", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "" {
		t.Errorf("Allow-Origin = %q, want none", got)
	}
	if got := w.Header().Get("Access-Control-Expose-Headers"); got != "" {
		t.Errorf("Expose-Headers = %q, want none", got)
	}
	if got := w.Header().Get("Vary"); got != "Origin" {
		t.Errorf("Vary = %q, want Origin on every response", got)
	}

	// No Origin header (same-origin navigation, server-to-server): no CORS
	// headers, normal execution.
	r = httptest.NewRequest(http.MethodGet, "/api/sales", nil)
	w = httptest.NewRecorder()
	server.ServeHTTP(w, r)
	if w.Code != http.StatusOK || w.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("no-Origin request: status %d Allow-Origin %q", w.Code, w.Header().Get("Access-Control-Allow-Origin"))
	}
}

func TestCORSWildcardNeverUsed(t *testing.T) {
	server := corsTestServer(t, "http://localhost:3000")
	r := httptest.NewRequest(http.MethodOptions, "/api/sales", nil)
	r.Header.Set("Origin", "http://localhost:3000")
	r.Header.Set("Access-Control-Request-Method", http.MethodPost)
	w := httptest.NewRecorder()
	server.ServeHTTP(w, r)
	if got := w.Header().Get("Access-Control-Allow-Origin"); got == "*" || got == "" {
		t.Errorf("Allow-Origin = %q — wildcards are forbidden and the exact origin is required", got)
	}
}

func TestCORSConfigIntegration(t *testing.T) {
	// The full Handler wiring (as used by main) builds the authority from
	// the configuration's AllowedOrigins.
	cfg := &config.Config{AllowedOrigins: []string{"http://localhost:3000"}}
	router := NewRouter()
	router.Handle(http.MethodGet, "/api/ping", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})
	handler := Handler(Dependencies{Config: cfg, Logger: testLogger()}, router)

	r := httptest.NewRequest(http.MethodGet, "/api/ping", nil)
	r.Header.Set("Origin", "http://localhost:3000")
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d", w.Code)
	}
	if got := w.Header().Get("Access-Control-Allow-Origin"); got != "http://localhost:3000" {
		t.Errorf("Allow-Origin = %q", got)
	}
	if got := w.Header().Get("X-Request-ID"); got == "" {
		t.Error("X-Request-ID must still be set by the inner middleware chain")
	}
}

func TestCSRFOriginValidationMatrix(t *testing.T) {
	trusted, err := origin.NewTrustedOrigins("http://localhost:3000,https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai")
	if err != nil {
		t.Fatalf("NewTrustedOrigins: %v", err)
	}
	check := OriginValidation(trusted)
	pass := func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }
	wrapped := check(pass)

	do := func(method, originHeader, referer string) int {
		r := httptest.NewRequest(method, "/api/sales", nil)
		if originHeader != "" {
			r.Header.Set("Origin", originHeader)
		}
		if referer != "" {
			r.Header.Set("Referer", referer)
		}
		w := httptest.NewRecorder()
		wrapped(w, r)
		return w.Code
	}

	// Safe methods always pass.
	if got := do(http.MethodGet, "https://evil.example", ""); got != http.StatusOK {
		t.Errorf("GET from untrusted origin: %d, want 200 (safe method)", got)
	}
	// Allowed origin: passes the origin layer (auth/permission continue).
	for _, origin := range []string{"http://localhost:3000", "https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai"} {
		if got := do(http.MethodPost, origin, ""); got != http.StatusOK {
			t.Errorf("POST from trusted %s: %d, want 200", origin, got)
		}
	}
	// Disallowed origins: rejected.
	for _, origin := range []string{
		"https://evil.example",
		"http://localhost:3002",
		"https://evil-preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai",
		"https://preview-chat-55f63164-9333-41aa-b012-8687e80ca634.space-z.ai.evil.com",
	} {
		if got := do(http.MethodPost, origin, ""); got != http.StatusForbidden {
			t.Errorf("POST from untrusted %s: %d, want 403", origin, got)
		}
	}
	// Referer fallback: trusted referer passes, untrusted fails.
	if got := do(http.MethodPost, "", "http://localhost:3000/sales"); got != http.StatusOK {
		t.Errorf("POST with trusted Referer: %d, want 200", got)
	}
	if got := do(http.MethodPost, "", "https://evil.example/"); got != http.StatusForbidden {
		t.Errorf("POST with untrusted Referer: %d, want 403", got)
	}
	// Neither header: fail closed.
	if got := do(http.MethodPost, "", ""); got != http.StatusForbidden {
		t.Errorf("POST without Origin/Referer: %d, want 403 (fail closed)", got)
	}
	// PUT and DELETE behave like POST.
	for _, method := range []string{http.MethodPut, http.MethodDelete} {
		if got := do(method, "https://evil.example", ""); got != http.StatusForbidden {
			t.Errorf("%s from untrusted origin: %d, want 403", method, got)
		}
		if got := do(method, "http://localhost:3000", ""); got != http.StatusOK {
			t.Errorf("%s from trusted origin: %d, want 200", method, got)
		}
	}
}

func TestCSRFDisabledWhenNoOriginsConfigured(t *testing.T) {
	// Development-only: an empty authority disables the check (the boot
	// logs a loud warning); nothing is trusted, nothing is rejected.
	empty, err := origin.NewTrustedOrigins("")
	if err != nil {
		t.Fatalf("NewTrustedOrigins: %v", err)
	}
	wrapped := OriginValidation(empty)(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) })
	r := httptest.NewRequest(http.MethodPost, "/api/sales", nil)
	w := httptest.NewRecorder()
	wrapped(w, r)
	if w.Code != http.StatusOK {
		t.Errorf("status %d, want 200 (disabled check)", w.Code)
	}
}

func splitComma(s string) []string {
	var out []string
	current := ""
	for _, c := range s {
		if c == ',' {
			out = append(out, current)
			current = ""
			continue
		}
		if c != ' ' {
			current += string(c)
		}
	}
	if current != "" {
		out = append(out, current)
	}
	return out
}

// TestCSRFNativeClientIdentity is the native-transport seam regression of
// the unsafe-method gate: a request carrying the FIRST-PARTY NATIVE client
// marker (origin.FirstPartyClient) passes exactly like a trusted-origin
// request, while every non-first-party variant still fails closed. The
// marker is the React Native transport's ONLY gate credential — the gate
// must never regress back to rejecting the native app (the operator's
// HTTP 403 CSRF_ORIGIN_REJECTED login failure class).
func TestCSRFNativeClientIdentity(t *testing.T) {
	trusted, err := origin.NewTrustedOrigins("http://localhost:3000")
	if err != nil {
		t.Fatalf("NewTrustedOrigins: %v", err)
	}
	check := OriginValidation(trusted)
	pass := func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusOK) }
	wrapped := check(pass)

	do := func(method, clientIdentity string) int {
		r := httptest.NewRequest(method, "/api/auth/login", nil)
		if clientIdentity != "" {
			r.Header.Set(origin.ClientIdentityHeader, clientIdentity)
		}
		w := httptest.NewRecorder()
		wrapped(w, r)
		return w.Code
	}

	// The first-party native platforms pass the gate on every unsafe
	// method WITHOUT any Origin/Referer header (the native transport
	// sends neither — that is the defect being corrected).
	for _, platform := range []string{"android", "ios"} {
		for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
			if got := do(method, platform); got != http.StatusOK {
				t.Errorf("%s with first-party client %q: %d, want 200", method, platform, got)
			}
		}
	}

	// Values outside the closed vocabulary are NOT first-party clients.
	for _, value := range []string{"web", "browser", "Android", "native", "electron"} {
		if got := do(http.MethodPost, value); got != http.StatusForbidden {
			t.Errorf("POST with client identity %q: %d, want 403 (closed vocabulary)", value, got)
		}
	}

	// A marker request may also carry an Origin header (the transport
	// sends the marker alone, but composition must be safe): browsers
	// cannot construct this request — custom headers require a preflight
	// grant the server never gives — so the Origin value on a
	// marker-bearing request carries no browser evidence and the
	// marker's classification decides.
	r := httptest.NewRequest(http.MethodPost, "/api/auth/login", nil)
	r.Header.Set(origin.ClientIdentityHeader, "android")
	r.Header.Set("Origin", "https://evil.example")
	w := httptest.NewRecorder()
	wrapped(w, r)
	if w.Code != http.StatusOK {
		t.Errorf("POST first-party client + untrusted Origin: %d, want 200 (browsers cannot attach the marker)", w.Code)
	}

	// No marker, no Origin/Referer: STILL fails closed (the correction
	// must not weaken the browser gate for everyone else).
	if got := do(http.MethodPost, ""); got != http.StatusForbidden {
		t.Errorf("POST without any first-party evidence: %d, want 403 (fail closed unchanged)", got)
	}

	// Safe methods keep passing without any evidence.
	if got := do(http.MethodGet, ""); got != http.StatusOK {
		t.Errorf("GET without evidence: %d, want 200 (safe method)", got)
	}
}

// TestCORSNeverGrantsClientIdentityHeader pins the BROWSER DEFENSE of the
// native client seam: the CORS preflight answer must NEVER list the
// client-identity header in Access-Control-Allow-Headers (and never use a
// wildcard). A hostile page can only attach custom headers when the
// preflight grants them; without the grant the browser blocks the actual
// request, so browser-mediated requests keep the full Origin requirement
// and the marker stays native-only by construction.
func TestCORSNeverGrantsClientIdentityHeader(t *testing.T) {
	server := corsTestServer(t, "http://localhost:3000")

	// A trusted-origin preflight explicitly REQUESTING the marker header:
	// the answer must keep the fixed allowlist without it.
	r := httptest.NewRequest(http.MethodOptions, "/api/sales", nil)
	r.Header.Set("Origin", "http://localhost:3000")
	r.Header.Set("Access-Control-Request-Method", http.MethodPost)
	r.Header.Set("Access-Control-Request-Headers", "content-type, x-fusionone-client")
	w := httptest.NewRecorder()
	server.ServeHTTP(w, r)

	if got := w.Header().Get("Access-Control-Allow-Headers"); got != "Content-Type, If-None-Match" {
		t.Errorf("Allow-Headers = %q, want the fixed allowlist without the client-identity header", got)
	}
	if got := w.Header().Get("Access-Control-Allow-Headers"); got == "*" {
		t.Errorf("Allow-Headers must never be a wildcard, got %q", got)
	}

	// The actual-request path (a trusted-origin fetch a browser could
	// construct) must not echo any permission for the marker either:
	// permission headers are only granted on preflight answers, and the
	// marker is never among them (asserted above).
	r = httptest.NewRequest(http.MethodPost, "/api/sales", nil)
	r.Header.Set("Origin", "http://localhost:3000")
	w = httptest.NewRecorder()
	server.ServeHTTP(w, r)
	if got := w.Header().Get("Access-Control-Allow-Headers"); got != "" {
		t.Errorf("actual-request Allow-Headers = %q, want none (preflight-only permission)", got)
	}
}
